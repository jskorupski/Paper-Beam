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
import {
  buildReplayForOpenOp,
  collectCustomAssetIds,
  isCustomAssetRef,
  loadReplayPayloadOp,
} from './artwork-asset-refs';

const SNAPSHOT_DEBOUNCE_MS = 2500;

interface ArtworkSessionState {
  revision: number;
  commandCursor: number;
  thumbnailRevision: number;
  baseRestoredCursor: number;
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

  deleteArtworkState(artworkId: string): void {
    this.warmCache.invalidate(artworkId);
    this.stateByArtwork.delete(artworkId);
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
      this.customAssetsHydrated = true;
      if (stickers.length > 0) this.stack.redraw();
    } catch {
      this.customAssetsHydrated = false;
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
    referencedAssetIds?: readonly string[],
    initialColoringSheetId?: string | null
  ): Promise<void> {
    const { stickerIds, patternIds } = collectCustomAssetIds({
      coloringSheetId,
      initialColoringSheetId,
      referencedAssetIds,
    });

    const missingStickers = [...stickerIds].filter(
      (id) => !this.stack.stickers.getCustomAsset(id) && !this.stack.coloring.getCustomAsset(id)
    );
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
    referencedAssetIds?: readonly string[],
    initialColoringSheetId?: string | null
  ): Promise<void> {
    const { stickerIds, patternIds } = collectCustomAssetIds({
      commands,
      coloringSheetId,
      initialColoringSheetId,
      referencedAssetIds,
    });
    const combined = new Set<string>([...stickerIds, ...patternIds]);
    await this.hydrateAssetsForIds(coloringSheetId, Array.from(combined), initialColoringSheetId);
  }

  private collectReferencedAssets(cmds?: readonly StudioCommand[]): string[] {
    const refs = new Set<string>();
    for (const inst of this.stack.stickers.getInstances()) {
      if (isCustomAssetRef(inst.assetId)) refs.add(inst.assetId);
    }
    const pat = this.stack.getActivePatternId();
    if (pat && isCustomAssetRef(pat)) refs.add(pat);
    const activeColoring = this.stack.getActiveColoringPageId();
    if (activeColoring?.startsWith('custom-coloring-')) refs.add(activeColoring);
    const initSnap = this.getInitialSnapshotSafe();
    if (initSnap.coloringSheetId?.startsWith('custom-coloring-')) refs.add(initSnap.coloringSheetId);
    const { stickerIds, patternIds } = collectCustomAssetIds({ commands: cmds });
    for (const id of stickerIds) refs.add(id);
    for (const id of patternIds) refs.add(id);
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

    const layerCount = Math.max(MAX_PAINT_LAYERS_BY_TIER[prefs.tier], this.stack.getLayerCount());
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
      if (this.pendingAssetSaves.size > 0) {
        await Promise.all(Array.from(this.pendingAssetSaves));
      }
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
    const src = this.stack.getPersistSnapshotSource?.();
    const dims = src ? { width: src.width, height: src.height } : this.stack.getDimensions();
    const delta = this.stack.consumeLastMutationDelta();
    this.warmCache.invalidate(artworkId);

    const layerCount = Math.max(MAX_PAINT_LAYERS_BY_TIER[prefs.tier], this.stack.getLayerCount());
    const paperId = this.stack.getActivePaper();
    const coloringSheetId = this.stack.getActiveColoringPageId() ?? undefined;
    const coloringLayout = src
      ? src.coloringLayout
      : (this.stack.getColoringPlacementLayout?.() ?? undefined);
    const initialSnap = this.getInitialSnapshotSafe();
    const activeLayerIndex = this.stack.getActiveLayerIndex();
    const layers = this.stack.getLayerMetaSnapshots();
    const lineArtVisible = this.stack.isLineArtVisible();
    const stickers = (src ? src.stickers : this.stack.stickers.getInstances()).map((s) => ({ ...s }));
    const referencedAssetIds = this.collectReferencedAssets();
    const tilesPromise: Promise<{
      upserts: Awaited<ReturnType<CanvasStack['captureAllPersistTiles']>>;
      deletes: TileCoord[];
    }> = src?.captureTiles
      ? src.captureTiles(artworkId, delta.dirtyPersistTiles, delta.replaceAllTiles)
      : delta.replaceAllTiles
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
      if (this.pendingAssetSaves.size > 0) {
        await Promise.all(Array.from(this.pendingAssetSaves));
      }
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
    const initialSnap = this.getInitialSnapshotSafe();
    const st = this.getOrInitState(artworkId);
    const tiles = await this.stack.captureAllPersistTiles(artworkId);
    const now = Date.now();
    const emptyBuf = new ArrayBuffer(0);
    const layerCount = Math.max(MAX_PAINT_LAYERS_BY_TIER[prefs.tier], this.stack.getLayerCount());
    const paperId = this.stack.getActivePaper();
    const coloringSheetId = this.stack.getActiveColoringPageId() ?? undefined;
    const coloringLayout = this.stack.getColoringPlacementLayout?.() ?? undefined;
    const referencedAssetIds = this.collectReferencedAssets();
    const meta: StoredArtworkMeta = {
      id: artworkId,
      createdAt: now,
      updatedAt: now,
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
      referencedAssetIds,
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
      this.cancelPendingSnapshot();
      const snaps = await this.stack.captureSnapshotBuffers();
      if (snaps) {
        void this.enqueuePersist(async () => {
          const cur = this.getOrInitState(artworkId);
          if (cur.revision > 0) {
            if (cur.revision === cur.thumbnailRevision) return;
            await this.db.saveArtworkThumbnail(artworkId, snaps.thumbnailBytes, cur.revision);
            cur.thumbnailRevision = cur.revision;
          } else {
            await this.db.saveArtworkSnapshot(
              artworkId,
              snaps.thumbnailBytes,
              snaps.compositeBytes,
              paperId,
              {
                width: dims.width,
                height: dims.height,
                layerCount,
                coloringSheetId,
                coloringLayout,
                referencedAssetIds,
              }
            );
            cur.thumbnailRevision = 0;
          }
        }).catch(() => undefined);
      }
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
    const initialSnap = this.getInitialSnapshotSafe();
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
        upserts: tiles,
        deletes: [],
        replaceAllTiles: true,
      });
    });
  }

  persistSceneMetaOnly(artworkId: string, prefs: StudioPreferences): Promise<void> {
    this.warmCache.invalidate(artworkId);
    const dims = this.stack.getDimensions();
    const layerCount = Math.max(MAX_PAINT_LAYERS_BY_TIER[prefs.tier], this.stack.getLayerCount());
    const paperId = this.stack.getActivePaper();
    const coloringSheetId = this.stack.getActiveColoringPageId() ?? undefined;
    const coloringLayout = this.stack.getColoringPlacementLayout?.() ?? undefined;
    const initialSnap = this.getInitialSnapshotSafe();
    const activeLayerIndex = this.stack.getActiveLayerIndex();
    const layers = this.stack.getLayerMetaSnapshots();
    const lineArtVisible = this.stack.isLineArtVisible();
    const stickers = this.stack.stickers.getInstances().map((s) => ({ ...s }));
    const referencedAssetIds = this.collectReferencedAssets();
    return this.enqueuePersist(async () => {
      const st = this.getOrInitState(artworkId);
      const nextRev = st.revision + 1;
      await this.db.commitUndoDelta({
        artworkId,
        revision: nextRev,
        commandCursor: st.commandCursor,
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
        upserts: [],
        deletes: [],
        replaceAllTiles: false,
      });
      st.revision = nextRev;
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
    if (st.revision === 0 && this.stack.hasPendingRotationOrigin?.()) return;
    const epoch = ++this.snapshotEpoch;
    this.flushingCount += 1;
    try {
      const snaps = await this.stack.captureSnapshotBuffers();
      if (!snaps || epoch !== this.snapshotEpoch) return;
      const dims = this.stack.getDimensions();
      const paperId = this.stack.getActivePaper();
      const layerCount = Math.max(MAX_PAINT_LAYERS_BY_TIER[prefs.tier], this.stack.getLayerCount());
      const coloringSheetId = this.stack.getActiveColoringPageId() ?? undefined;
      const coloringLayout = this.stack.getColoringPlacementLayout?.() ?? undefined;
      const referencedAssetIds = this.collectReferencedAssets();
      await this.enqueuePersist(async () => {
        if (epoch !== this.snapshotEpoch) return;
        const cur = this.getOrInitState(artworkId);
        if (cur.revision > 0) {
          if (cur.revision === cur.thumbnailRevision) return;
          await this.db.saveArtworkThumbnail(artworkId, snaps.thumbnailBytes, cur.revision);
          cur.thumbnailRevision = cur.revision;
        } else {
          await this.db.saveArtworkSnapshot(artworkId, snaps.thumbnailBytes, snaps.compositeBytes, paperId, {
            width: dims.width,
            height: dims.height,
            layerCount,
            coloringSheetId,
            coloringLayout,
            referencedAssetIds,
          });
          cur.thumbnailRevision = 0;
        }
      });
    } catch {
      // Non-fatal in private browsing without IDB
    } finally {
      this.flushingCount = Math.max(0, this.flushingCount - 1);
    }
  }

  async enforceStorageQuotaGuard(): Promise<void> {
    try {
      const protectedIds = new Set<string>(this.collectReferencedAssets());
      const initialColoring = this.getInitialSnapshotSafe().coloringSheetId;
      if (initialColoring?.startsWith('custom-coloring-')) protectedIds.add(initialColoring);
      await this.db.purgeExpiredDeletedArtworks(7 * 24 * 3600 * 1000, protectedIds);
      const est = await this.db.getStorageEstimate();
      if (est.ratio > 0.8) {
        // Keep a 60s grace window so the 5s Gallery Undo-Delete toast is never hard-purged
        await this.db.purgeExpiredDeletedArtworks(60_000, protectedIds);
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
    return loadReplayPayloadOp({
      artworkId,
      db: this.db,
      stack: this.stack,
      customPatternsById: this.customPatternsById,
    });
  }

  async buildReplayForOpen(
    artworkId: string,
    liveCommands?: readonly StudioCommand[],
    restoredFromTiles = false
  ): Promise<{
    replay: NonNullable<Awaited<ReturnType<StudioDatabase['getReplay']>>>;
    meta: ReplayArtworkMeta;
  } | null> {
    await this.flushPendingPersistence();
    return buildReplayForOpenOp({
      artworkId,
      liveCommands,
      restoredFromTiles,
      db: this.db,
      stack: this.stack,
      customPatternsById: this.customPatternsById,
      sessionState: this.stateByArtwork.get(artworkId),
      referencedAssetIds: this.collectReferencedAssets(),
    });
  }

  async exportBackupJson(prefs: StudioPreferences, activeArtworkId?: string): Promise<string> {
    if (activeArtworkId) {
      await this.flushSnapshotNow(activeArtworkId, prefs);
    }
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
    onApplyPreferences: (prefs: StudioPreferences, artworksCount: number) => void | Promise<void>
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
    this.customPatternsById.clear();
    this.customAssetsHydrated = false;
    this.customHydrationPromise = null;
    this.stack.clearCustomAssets?.();
    await this.db.replaceAllRecordsAtomic({
      artworks: parsed.artworks,
      replays: parsed.replays,
      stickers: parsed.stickers,
      patterns: parsed.patterns,
      preferences: parsed.preferences,
    });
    savePreferences(parsed.preferences);
    await this.hydrateCustomAssets();
    await onApplyPreferences(parsed.preferences, parsed.artworks.length);
    return {
      ok: true,
      artworks: parsed.artworks.length,
      stickers: parsed.stickers.length,
      patterns: parsed.patterns.length,
    };
  }
}
