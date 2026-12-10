import { MAX_PAINT_LAYERS_BY_TIER } from '../core/constants';
import type {
  BackupRestoreResult,
  PatternAsset,
  StickerAsset,
  StoredArtworkMeta,
  StudioCommand,
  StudioPreferences,
} from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import type { ReplayArtworkMeta } from '../render/replay-player';
import { capturePersistTiles, type TileCoord, WarmNotebookCache } from '../render/tile-store';
import { parseAndValidateStudioBackup, serializeStudioBackup } from '../storage/backup-codec';
import { savePreferences } from '../storage/prefs-store';
import type { StudioDatabase } from '../storage/studio-db';

const SNAPSHOT_DEBOUNCE_MS = 2500;

interface ArtworkSessionState {
  revision: number;
  commandCursor: number;
  thumbnailRevision: number;
  baseRestoredCursor: number;
}

function isCustomAssetRef(id: string): boolean {
  if (id.startsWith('stk-')) return false;
  if (id.startsWith('pat-') && !id.startsWith('custom-pat-')) return false;
  return true;
}

/**
 * Coordinates incremental `256x256` tile persistence (`artwork_tiles`), O(1) Undo deltas,
 * warm RAM notebook caching for instant Draw<->Color switches, non-blocking JPEG thumbnails,
 * lazy custom asset hydration, and atomic JSON backups.
 */
export class ArtworkSessionManager {
  readonly warmCache = new WarmNotebookCache();
  private snapshotTimer = 0;
  private snapshotEpoch = 0;
  private flushingCount = 0;
  private customAssetsHydrated = false;
  private customHydrationPromise: Promise<void> | null = null;
  private stateByArtwork = new Map<string, ArtworkSessionState>();
  private persistTail: Promise<void> = Promise.resolve();
  private pendingAssetSaves = new Set<Promise<unknown>>();
  private customPatternsById = new Map<string, PatternAsset>();

  constructor(
    private db: StudioDatabase,
    private stack: CanvasStack
  ) {}

  setArtworkState(
    artworkId: string,
    revision: number,
    commandCursor: number,
    thumbnailRevision: number
  ): void {
    this.stateByArtwork.set(artworkId, {
      revision,
      commandCursor,
      thumbnailRevision,
      baseRestoredCursor: commandCursor,
    });
  }

  hasArtworkState(artworkId: string): boolean {
    return this.stateByArtwork.has(artworkId);
  }

  getArtworkCommandCursor(artworkId: string): number {
    return this.stateByArtwork.get(artworkId)?.commandCursor ?? 0;
  }

  trackAssetSave(promise: Promise<unknown>, patternAsset?: PatternAsset): void {
    if (patternAsset) this.customPatternsById.set(patternAsset.id, patternAsset);
    const tracked = promise.catch(() => undefined);
    this.pendingAssetSaves.add(tracked);
    void tracked.finally(() => {
      this.pendingAssetSaves.delete(tracked);
    });
  }

  private enqueuePersist<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.persistTail.then(fn, fn);
    this.persistTail = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async flushPendingPersistence(): Promise<void> {
    let guard = 0;
    while (guard < 8) {
      guard += 1;
      const tail = this.persistTail;
      const assets = Array.from(this.pendingAssetSaves);
      await Promise.all([tail, ...assets]);
      if (this.persistTail === tail && this.pendingAssetSaves.size === 0) break;
    }
  }

  private getInitialSnapshotSafe() {
    const dims = this.stack.getDimensions();
    return (
      this.stack.getInitialSnapshot?.() ?? {
        width: dims.width,
        height: dims.height,
        paperId: this.stack.getActivePaper(),
        coloringSheetId: this.stack.getActiveColoringPageId(),
      }
    );
  }

  private getOrInitState(artworkId: string): ArtworkSessionState {
    let st = this.stateByArtwork.get(artworkId);
    if (!st) {
      st = { revision: 0, commandCursor: 0, thumbnailRevision: 0, baseRestoredCursor: 0 };
      this.stateByArtwork.set(artworkId, st);
    }
    return st;
  }

  private registerStickerOrColoring(asset: StickerAsset): void {
    if (asset.id.startsWith('custom-coloring-')) {
      this.stack.registerCustomColoringAsset(asset);
    } else {
      this.stack.registerCustomSticker(asset);
    }
  }

  async hydrateCustomAssets(): Promise<void> {
    this.customAssetsHydrated = true;
    try {
      const [stickers, patterns] = await Promise.all([
        this.db.listVisibleStickers(),
        this.db.listVisiblePatterns(),
      ]);
      for (const s of stickers) this.registerStickerOrColoring(s);
      const prevPat = this.stack.getActivePatternId();
      for (const p of patterns) {
        this.customPatternsById.set(p.id, p);
        this.stack.setActivePattern(p.id, p);
      }
      this.stack.setActivePattern(prevPat);
    } catch {
      // Ignore in storage-restricted contexts
    }
  }

  async ensureCustomAssetsHydrated(): Promise<void> {
    if (this.customAssetsHydrated) return;
    if (!this.customHydrationPromise) {
      this.customHydrationPromise = this.hydrateCustomAssets().finally(() => {
        this.customHydrationPromise = null;
      });
    }
    return this.customHydrationPromise;
  }

  async hydrateAssetsForIds(
    coloringSheetId?: string | null,
    referencedAssetIds?: readonly string[]
  ): Promise<void> {
    const stickerIds = new Set<string>();
    const patternIds = new Set<string>();
    if (coloringSheetId?.startsWith('custom-coloring-')) stickerIds.add(coloringSheetId);
    for (const id of referencedAssetIds ?? []) {
      if (!isCustomAssetRef(id)) continue;
      if (id.startsWith('custom-pat-')) patternIds.add(id);
      else stickerIds.add(id);
    }

    const missingStickers = [...stickerIds].filter((id) => !this.stack.stickers.getCustomAsset(id));
    const missingPatterns = [...patternIds].filter((id) => !this.stack.customPatternTiles.has(id));
    if (missingStickers.length === 0 && missingPatterns.length === 0) return;

    await Promise.all([
      ...missingStickers.map(async (id) => {
        try {
          const asset = await this.db.getStickerAsset(id);
          if (asset) this.registerStickerOrColoring(asset);
        } catch {
          // Non-fatal
        }
      }),
      ...missingPatterns.map(async (id) => {
        try {
          const pat = await this.db.getPatternAsset(id);
          if (pat) {
            this.customPatternsById.set(pat.id, pat);
            const prev = this.stack.getActivePatternId();
            this.stack.setActivePattern(pat.id, pat);
            this.stack.setActivePattern(prev);
          }
        } catch {
          // Non-fatal
        }
      }),
    ]);
  }

  async hydrateAssetsForCommands(
    commands: readonly StudioCommand[],
    coloringSheetId?: string | null,
    referencedAssetIds?: readonly string[]
  ): Promise<void> {
    const ids = new Set<string>(referencedAssetIds ?? []);
    if (coloringSheetId?.startsWith('custom-coloring-')) ids.add(coloringSheetId);
    for (const cmd of commands) {
      if (cmd.kind === 'place_sticker') ids.add(cmd.instance.assetId);
      else if (cmd.kind === 'set_coloring' && cmd.pageId?.startsWith('custom-coloring-')) {
        ids.add(cmd.pageId);
      } else if (cmd.kind === 'pattern_fill' || (cmd.kind === 'stroke' && cmd.patternId)) {
        const pid = cmd.kind === 'pattern_fill' ? cmd.patternId : cmd.patternId;
        if (pid) ids.add(pid);
      }
    }
    await this.hydrateAssetsForIds(coloringSheetId, Array.from(ids));
  }

  private collectReferencedAssets(cmds?: readonly StudioCommand[]): string[] {
    const refs = new Set<string>();
    for (const inst of this.stack.stickers.getInstances()) {
      if (isCustomAssetRef(inst.assetId)) refs.add(inst.assetId);
    }
    const pat = this.stack.getActivePatternId();
    if (pat && isCustomAssetRef(pat)) refs.add(pat);
    for (const cmd of cmds ?? []) {
      if (cmd.kind === 'place_sticker' && isCustomAssetRef(cmd.instance.assetId)) {
        refs.add(cmd.instance.assetId);
      } else if (cmd.kind === 'pattern_fill' && isCustomAssetRef(cmd.patternId)) {
        refs.add(cmd.patternId);
      } else if (cmd.kind === 'stroke' && cmd.patternId && isCustomAssetRef(cmd.patternId)) {
        refs.add(cmd.patternId);
      }
    }
    return Array.from(refs);
  }

  persistCommand(
    artworkId: string,
    cmdOrCmds: StudioCommand | readonly StudioCommand[],
    prefs: StudioPreferences
  ): Promise<number> {
    const inputCmds = Array.isArray(cmdOrCmds) ? [...cmdOrCmds] : [cmdOrCmds as StudioCommand];
    const dims = this.stack.getDimensions();
    const delta = this.stack.consumeLastMutationDelta();
    const allCmds =
      delta.prependCommands && delta.prependCommands.length > 0
        ? [...delta.prependCommands, ...inputCmds]
        : inputCmds;
    this.warmCache.invalidate(artworkId);

    const layerCount = MAX_PAINT_LAYERS_BY_TIER[prefs.tier];
    const paperId = this.stack.getActivePaper();
    const coloringSheetId = this.stack.getActiveColoringPageId() ?? undefined;
    const coloringLayout = this.stack.getColoringPlacementLayout?.() ?? undefined;
    const initialSnap = this.getInitialSnapshotSafe();
    const activeLayerIndex = this.stack.getActiveLayerIndex();
    const layers = this.stack.getLayerMetaSnapshots();
    const lineArtVisible = this.stack.isLineArtVisible();
    const stickers = this.stack.stickers.getInstances().map((s) => ({ ...s }));
    const referencedAssetIds = this.collectReferencedAssets(allCmds);
    const startEpoch = this.snapshotEpoch;
    const tilesPromise: Promise<{
      upserts: Awaited<ReturnType<CanvasStack['captureAllPersistTiles']>>;
      deletes: TileCoord[];
    }> = delta.replaceAllTiles
      ? this.stack.captureAllPersistTiles(artworkId).then((upserts) => ({ upserts, deletes: [] }))
      : delta.dirtyPersistTiles.length > 0
        ? capturePersistTiles(
            this.stack.getLayerCanvases(),
            delta.dirtyPersistTiles,
            artworkId,
            dims.width,
            dims.height
          )
        : Promise.resolve({ upserts: [], deletes: [] });

    return this.enqueuePersist(async () => {
      const tileChanges = await tilesPromise;
      const st = this.getOrInitState(artworkId);
      const seq = st.commandCursor;
      const appendCmds = allCmds.map((c, idx) => ({ seq: seq + idx, seed: 1337, cmd: c }));
      const nextCursor = seq + appendCmds.length;
      const nextRev = st.revision + 1;
      const payload = {
        artworkId,
        revision: nextRev,
        commandCursor: nextCursor,
        width: dims.width,
        height: dims.height,
        layerCount,
        paperId,
        coloringSheetId,
        coloringLayout,
        initialWidth: initialSnap.width,
        initialHeight: initialSnap.height,
        initialPaperId: initialSnap.paperId,
        initialColoringSheetId: initialSnap.coloringSheetId,
        initialColoringLayout: initialSnap.coloringLayout,
        activeLayerIndex,
        layers,
        lineArtVisible,
        stickers,
        referencedAssetIds,
        upserts: tileChanges.upserts,
        deletes: tileChanges.deletes,
        replaceAllTiles: delta.replaceAllTiles,
        truncateFromSeq: seq,
        appendCmd: appendCmds.length === 1 ? appendCmds[0] : undefined,
        appendCmds,
      };
      try {
        await this.db.commitArtworkDelta(payload);
      } catch {
        await this.db.commitArtworkDelta(payload);
      }
      st.commandCursor = nextCursor;
      st.revision = nextRev;

      if (this.flushingCount === 0 && this.snapshotEpoch === startEpoch) {
        this.scheduleSnapshotSave(artworkId, prefs);
      }
      return nextCursor;
    });
  }

  persistUndoRedoOrReorder(artworkId: string, prefs: StudioPreferences): Promise<number> {
    const dims = this.stack.getDimensions();
    const delta = this.stack.consumeLastMutationDelta();
    this.warmCache.invalidate(artworkId);

    const layerCount = MAX_PAINT_LAYERS_BY_TIER[prefs.tier];
    const paperId = this.stack.getActivePaper();
    const coloringSheetId = this.stack.getActiveColoringPageId() ?? undefined;
    const coloringLayout = this.stack.getColoringPlacementLayout?.() ?? undefined;
    const initialSnap = this.getInitialSnapshotSafe();
    const activeLayerIndex = this.stack.getActiveLayerIndex();
    const layers = this.stack.getLayerMetaSnapshots();
    const lineArtVisible = this.stack.isLineArtVisible();
    const stickers = this.stack.stickers.getInstances().map((s) => ({ ...s }));
    const referencedAssetIds = this.collectReferencedAssets();
    const tilesPromise = delta.replaceAllTiles
      ? this.stack
          .captureAllPersistTiles(artworkId)
          .then((upserts) => ({ upserts, deletes: [] as TileCoord[] }))
      : delta.dirtyPersistTiles.length > 0
        ? capturePersistTiles(
            this.stack.getLayerCanvases(),
            delta.dirtyPersistTiles,
            artworkId,
            dims.width,
            dims.height
          )
        : Promise.resolve({ upserts: [], deletes: [] });

    return this.enqueuePersist(async () => {
      const tileChanges = await tilesPromise;
      const st = this.getOrInitState(artworkId);
      const seq = st.commandCursor;
      const prepend = delta.prependCommands ?? [];
      const nextCursor = Math.max(0, seq + delta.commandCursorDelta + prepend.length);
      const nextRev = st.revision + 1;
      const baseMeta = {
        artworkId,
        revision: nextRev,
        commandCursor: nextCursor,
        width: dims.width,
        height: dims.height,
        layerCount,
        paperId,
        coloringSheetId,
        coloringLayout,
        initialWidth: initialSnap.width,
        initialHeight: initialSnap.height,
        initialPaperId: initialSnap.paperId,
        initialColoringSheetId: initialSnap.coloringSheetId,
        initialColoringLayout: initialSnap.coloringLayout,
        activeLayerIndex,
        layers,
        lineArtVisible,
        stickers,
        referencedAssetIds,
        upserts: tileChanges.upserts,
        deletes: tileChanges.deletes,
        replaceAllTiles: delta.replaceAllTiles,
      };
      if (prepend.length > 0) {
        const appendCmds = prepend.map((c, idx) => ({ seq: seq + idx, seed: 1337, cmd: c }));
        const fullDelta = { ...baseMeta, truncateFromSeq: seq, appendCmds };
        try {
          await this.db.commitArtworkDelta(fullDelta);
        } catch {
          await this.db.commitArtworkDelta(fullDelta);
        }
      } else {
        try {
          await this.db.commitUndoDelta(baseMeta);
        } catch {
          await this.db.commitUndoDelta(baseMeta);
        }
      }
      st.commandCursor = nextCursor;
      st.revision = nextRev;

      this.scheduleSnapshotSave(artworkId, prefs);
      return nextCursor;
    });
  }

  async stashActiveToWarmCache(
    artworkId: string,
    prefs: StudioPreferences,
    storedCommandCount: number
  ): Promise<void> {
    const dims = this.stack.getDimensions();
    const st = this.getOrInitState(artworkId);
    const tiles = await this.stack.captureAllPersistTiles(artworkId);
    const now = Date.now();
    const emptyBuf = new ArrayBuffer(0);
    const meta: StoredArtworkMeta = {
      id: artworkId,
      createdAt: now,
      updatedAt: now,
      width: dims.width,
      height: dims.height,
      layerCount: this.stack.getLayerCount(),
      paperId: this.stack.getActivePaper(),
      coloringSheetId: this.stack.getActiveColoringPageId() ?? undefined,
      coloringLayout: this.stack.getColoringPlacementLayout?.() ?? undefined,
      referencedAssetIds: this.collectReferencedAssets(),
      thumbnailBytes: emptyBuf,
      compositeBytes: emptyBuf,
      activeLayerIndex: this.stack.getActiveLayerIndex(),
      layers: this.stack.getLayerMetaSnapshots(),
      lineArtVisible: this.stack.isLineArtVisible(),
      stickers: [...this.stack.stickers.getInstances()],
      commandCursor: storedCommandCount,
      revision: st.revision,
      thumbnailRevision: st.thumbnailRevision,
    };
    this.warmCache.put({
      artworkId,
      meta,
      tiles,
      storedCommandCount,
      revision: st.revision,
    });
    if (st.revision !== st.thumbnailRevision || st.thumbnailRevision === 0) {
      this.scheduleSnapshotSave(artworkId, prefs);
    }
  }

  materializeTilesForArtwork(
    artworkId: string,
    _prefs: StudioPreferences,
    commandCount: number
  ): Promise<void> {
    const dims = this.stack.getDimensions();
    const layerCount = this.stack.getLayerCount();
    const paperId = this.stack.getActivePaper();
    const coloringSheetId = this.stack.getActiveColoringPageId() ?? undefined;
    const coloringLayout = this.stack.getColoringPlacementLayout?.() ?? undefined;
    const activeLayerIndex = this.stack.getActiveLayerIndex();
    const layers = this.stack.getLayerMetaSnapshots();
    const lineArtVisible = this.stack.isLineArtVisible();
    const stickers = this.stack.stickers.getInstances().map((s) => ({ ...s }));
    const referencedAssetIds = this.collectReferencedAssets();
    const tilesPromise = this.stack.captureAllPersistTiles(artworkId);

    return this.enqueuePersist(async () => {
      const cur = this.stateByArtwork.get(artworkId);
      if (cur && cur.revision > 0) return;
      const tiles = await tilesPromise;
      const latest = this.stateByArtwork.get(artworkId);
      if (latest && latest.revision > 0) return;
      this.setArtworkState(artworkId, 1, commandCount, latest?.thumbnailRevision ?? 0);
      await this.db.commitUndoDelta({
        artworkId,
        revision: 1,
        commandCursor: commandCount,
        width: dims.width,
        height: dims.height,
        layerCount,
        paperId,
        coloringSheetId,
        coloringLayout,
        activeLayerIndex,
        layers,
        lineArtVisible,
        stickers,
        referencedAssetIds,
        upserts: tiles,
        deletes: [],
        replaceAllTiles: true,
      });
    });
  }

  cancelPendingSnapshot(): void {
    window.clearTimeout(this.snapshotTimer);
    this.snapshotTimer = 0;
    this.snapshotEpoch += 1;
  }

  scheduleSnapshotSave(artworkId: string, prefs: StudioPreferences): void {
    this.cancelPendingSnapshot();
    const epoch = this.snapshotEpoch;
    this.snapshotTimer = window.setTimeout(() => {
      if (epoch !== this.snapshotEpoch) return;
      if (this.stack.getActiveStrokeCount() > 0) {
        this.scheduleSnapshotSave(artworkId, prefs);
        return;
      }
      void this.flushSnapshotNow(artworkId, prefs);
    }, SNAPSHOT_DEBOUNCE_MS);
  }

  async flushSnapshotNow(artworkId: string, prefs: StudioPreferences): Promise<void> {
    window.clearTimeout(this.snapshotTimer);
    this.snapshotTimer = 0;
    const st = this.getOrInitState(artworkId);
    if (st.revision > 0 && st.revision === st.thumbnailRevision) return;
    const targetRev = Math.max(1, st.revision);
    const epoch = ++this.snapshotEpoch;
    this.flushingCount += 1;
    try {
      const snaps = await this.stack.captureSnapshotBuffers();
      if (!snaps || epoch !== this.snapshotEpoch) return;
      if (st.revision === 0) {
        const dims = this.stack.getDimensions();
        await this.db.saveArtworkSnapshot(
          artworkId,
          snaps.thumbnailBytes,
          snaps.compositeBytes,
          this.stack.getActivePaper(),
          {
            width: dims.width,
            height: dims.height,
            layerCount: MAX_PAINT_LAYERS_BY_TIER[prefs.tier],
            coloringSheetId: this.stack.getActiveColoringPageId() ?? undefined,
            coloringLayout: this.stack.getColoringPlacementLayout?.() ?? undefined,
            referencedAssetIds: this.collectReferencedAssets(),
          }
        );
        st.thumbnailRevision = 0;
      } else {
        await this.db.saveArtworkThumbnail(artworkId, snaps.thumbnailBytes, targetRev);
        st.thumbnailRevision = targetRev;
      }
    } catch {
      // Non-fatal in private browsing without IDB
    } finally {
      this.flushingCount = Math.max(0, this.flushingCount - 1);
    }
  }

  async enforceStorageQuotaGuard(): Promise<void> {
    try {
      await this.db.purgeExpiredDeletedArtworks(7 * 24 * 3600 * 1000);
      const est = await this.db.getStorageEstimate();
      if (est.ratio > 0.8) {
        await this.db.purgeExpiredDeletedArtworks(0);
      }
    } catch {
      // Non-fatal fallback
    }
  }

  async loadReplayPayload(artworkId: string): Promise<{
    replay: NonNullable<Awaited<ReturnType<StudioDatabase['getReplay']>>>;
    meta: ReplayArtworkMeta;
  } | null> {
    await this.flushPendingPersistence();
    const [replay, artMeta] = await Promise.all([
      this.db.getReplay(artworkId),
      this.db.getArtworkMeta(artworkId),
    ]);
    if (!replay) return null;

    const stickerIds = new Set<string>();
    const patternIds = new Set<string>();
    if (artMeta?.coloringSheetId?.startsWith('custom-coloring-')) stickerIds.add(artMeta.coloringSheetId);
    for (const id of artMeta?.referencedAssetIds ?? []) {
      if (!isCustomAssetRef(id)) continue;
      if (id.startsWith('custom-pat-')) patternIds.add(id);
      else stickerIds.add(id);
    }
    for (const cmd of replay.commands) {
      if (cmd.kind === 'place_sticker' && isCustomAssetRef(cmd.instance.assetId)) {
        stickerIds.add(cmd.instance.assetId);
      } else if (cmd.kind === 'set_coloring' && cmd.pageId?.startsWith('custom-coloring-')) {
        stickerIds.add(cmd.pageId);
      } else if (cmd.kind === 'pattern_fill' && isCustomAssetRef(cmd.patternId)) {
        patternIds.add(cmd.patternId);
      } else if (cmd.kind === 'stroke' && cmd.patternId && isCustomAssetRef(cmd.patternId)) {
        patternIds.add(cmd.patternId);
      }
    }

    const [customStickers, customPatterns] = await Promise.all([
      Promise.all(
        [...stickerIds].map(async (id) => {
          const fromDb = await this.db.getStickerAsset(id).catch(() => null);
          return fromDb ?? this.stack.stickers.getCustomAsset(id) ?? null;
        })
      ),
      Promise.all(
        [...patternIds].map(async (id) => {
          const fromDb = await this.db.getPatternAsset(id).catch(() => null);
          return fromDb ?? this.customPatternsById.get(id) ?? null;
        })
      ),
    ]);

    return {
      replay,
      meta: {
        width: artMeta?.width,
        height: artMeta?.height,
        paperId: artMeta?.paperId,
        coloringSheetId: artMeta?.coloringSheetId,
        coloringLayout: artMeta?.coloringLayout,
        initialWidth: artMeta?.initialWidth,
        initialHeight: artMeta?.initialHeight,
        initialPaperId: artMeta?.initialPaperId,
        initialColoringSheetId: artMeta?.initialColoringSheetId,
        initialColoringLayout: artMeta?.initialColoringLayout,
        layerCount: artMeta?.layerCount,
        customStickers: customStickers.filter((s): s is StickerAsset => s !== null),
        customPatterns: customPatterns.filter((p): p is PatternAsset => p !== null),
      },
    };
  }

  async buildReplayForOpen(
    artworkId: string,
    liveCommands?: readonly StudioCommand[],
    restoredFromTiles = false
  ): Promise<{
    replay: NonNullable<Awaited<ReturnType<StudioDatabase['getReplay']>>>;
    meta: ReplayArtworkMeta;
  } | null> {
    const payload = await this.loadReplayPayload(artworkId);
    const live = liveCommands ?? [];
    const st = this.stateByArtwork.get(artworkId);
    let cmds: StudioCommand[] | null = null;
    if (!restoredFromTiles && live.length > 0) {
      cmds = [...live];
    } else if (restoredFromTiles && live.length > 0) {
      if (!payload) {
        cmds = [...live];
      } else {
        const base = st?.baseRestoredCursor ?? payload.replay.commands.length;
        const expected = st?.commandCursor ?? base + live.length;
        if (
          payload.replay.commands.length < expected ||
          base + live.length > payload.replay.commands.length
        ) {
          cmds = [...payload.replay.commands.slice(0, base), ...live];
        }
      }
    }
    if (!cmds) return payload;

    const dims = this.stack.getDimensions();
    const initialSnap = this.getInitialSnapshotSafe();
    const stickerIds = new Set<string>();
    const patternIds = new Set<string>();
    const coloringId = this.stack.getActiveColoringPageId() ?? undefined;
    if (coloringId?.startsWith('custom-coloring-')) stickerIds.add(coloringId);
    if (initialSnap.coloringSheetId?.startsWith('custom-coloring-')) {
      stickerIds.add(initialSnap.coloringSheetId);
    }
    for (const id of this.collectReferencedAssets()) {
      if (id.startsWith('custom-pat-')) patternIds.add(id);
      else stickerIds.add(id);
    }
    for (const cmd of cmds) {
      if (cmd.kind === 'place_sticker' && isCustomAssetRef(cmd.instance.assetId)) {
        stickerIds.add(cmd.instance.assetId);
      } else if (cmd.kind === 'set_coloring' && cmd.pageId?.startsWith('custom-coloring-')) {
        stickerIds.add(cmd.pageId);
      } else if (
        (cmd.kind === 'pattern_fill' || cmd.kind === 'stroke') &&
        cmd.patternId &&
        isCustomAssetRef(cmd.patternId)
      ) {
        patternIds.add(cmd.patternId);
      }
    }
    const [customStickers, customPatterns] = await Promise.all([
      Promise.all(
        [...stickerIds].map(async (id) => {
          return (
            this.stack.stickers.getCustomAsset(id) ??
            this.stack.coloring.getCustomAsset(id) ??
            (await this.db.getStickerAsset(id).catch(() => null))
          );
        })
      ),
      Promise.all(
        [...patternIds].map(async (id) => {
          return this.customPatternsById.get(id) ?? (await this.db.getPatternAsset(id).catch(() => null));
        })
      ),
    ]);
    return {
      replay: { artworkId, seed: payload?.replay.seed ?? 1337, commands: cmds },
      meta: {
        width: dims.width,
        height: dims.height,
        paperId: this.stack.getActivePaper(),
        coloringSheetId: coloringId,
        coloringLayout: this.stack.getColoringPlacementLayout() ?? undefined,
        initialWidth: payload?.meta.initialWidth ?? initialSnap.width,
        initialHeight: payload?.meta.initialHeight ?? initialSnap.height,
        initialPaperId: payload?.meta.initialPaperId ?? initialSnap.paperId,
        initialColoringSheetId:
          payload?.meta.initialColoringSheetId !== undefined
            ? payload.meta.initialColoringSheetId
            : initialSnap.coloringSheetId,
        initialColoringLayout: payload?.meta.initialColoringLayout ?? initialSnap.coloringLayout,
        layerCount: this.stack.getLayerCount(),
        customStickers: customStickers.filter((s): s is StickerAsset => s !== null),
        customPatterns: customPatterns.filter((p): p is PatternAsset => p !== null),
      },
    };
  }

  async exportBackupJson(prefs: StudioPreferences): Promise<string> {
    await this.flushPendingPersistence();
    const records = await this.db.exportAllRecords();
    return serializeStudioBackup({
      preferences: prefs,
      artworks: records.artworks,
      replays: records.replays,
      stickers: records.stickers,
      patterns: records.patterns,
    });
  }

  async importBackupJson(
    jsonText: string,
    onApplyPreferences: (prefs: StudioPreferences) => void
  ): Promise<BackupRestoreResult> {
    const parsed = parseAndValidateStudioBackup(jsonText);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error, artworks: 0, stickers: 0, patterns: 0 };
    }
    this.cancelPendingSnapshot();
    await this.flushPendingPersistence();
    this.cancelPendingSnapshot();
    this.warmCache.clear();
    this.stateByArtwork.clear();
    await this.db.replaceAllRecordsAtomic({
      artworks: parsed.artworks,
      replays: parsed.replays,
      stickers: parsed.stickers,
      patterns: parsed.patterns,
      preferences: parsed.preferences,
    });
    savePreferences(parsed.preferences);
    onApplyPreferences(parsed.preferences);
    await this.hydrateCustomAssets();
    return {
      ok: true,
      artworks: parsed.artworks.length,
      stickers: parsed.stickers.length,
      patterns: parsed.patterns.length,
    };
  }
}
