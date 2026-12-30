import {
  CURRENT_REPLAY_VERSION,
  isReplayVersionSupported,
  MAX_PAINT_LAYERS_BY_TIER,
} from '../core/constants';
import { hasReplayableCommandsAfterClear } from '../core/replay-trim';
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
import type { StudioDatabase } from '../storage/studio-db';
import {
  buildLegacyClearResetOverrideOp,
  buildReplayForOpenOp,
  captureSnapshotBuffersFromOriginOp,
  collectCustomAssetIds,
  enforceStorageQuotaGuardOp,
  exportStudioBackupOp,
  hydrateAssetsForIdsOp,
  importStudioBackupOp,
  isCustomAssetRef,
  loadReplayPayloadOp,
  materializeTilesOp,
  pruneOverflowPatternsOp,
  saveThumbnailOrSnapshotOp,
} from './artwork-asset-refs';

const SNAPSHOT_DEBOUNCE_MS = 2500;

interface ArtworkSessionState {
  revision: number;
  commandCursor: number;
  thumbnailRevision: number;
  baseRestoredCursor: number;
  replayVersion: number;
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
  private pendingUndoQueue = new Map<
    string,
    {
      replaceAllTiles: boolean;
      dirtyTiles: Map<string, TileCoord>;
      cursorDelta: number;
      prefs: StudioPreferences;
      startEpoch: number;
      cancelled: boolean;
      metaFields: ReturnType<ArtworkSessionManager['captureScenePersistMeta']>;
      tilesPromise: Promise<{
        upserts: Awaited<ReturnType<CanvasStack['captureAllPersistTiles']>>;
        deletes: TileCoord[];
      }>;
      promise: Promise<number>;
    }
  >();

  constructor(
    private db: StudioDatabase,
    private stack: CanvasStack
  ) {}

  setArtworkState(
    artworkId: string,
    revision: number,
    commandCursor: number,
    thumbnailRevision: number,
    replayVersion = CURRENT_REPLAY_VERSION
  ): void {
    this.stateByArtwork.set(artworkId, {
      revision,
      commandCursor,
      thumbnailRevision,
      baseRestoredCursor: commandCursor,
      replayVersion,
    });
  }

  hasArtworkState(artworkId: string): boolean {
    return this.stateByArtwork.has(artworkId);
  }

  isArtworkReplaySupported(artworkId: string): boolean {
    const st = this.stateByArtwork.get(artworkId);
    return isReplayVersionSupported(st ? st.replayVersion : CURRENT_REPLAY_VERSION);
  }

  getArtworkCommandCursor(artworkId: string): number {
    return this.stateByArtwork.get(artworkId)?.commandCursor ?? 0;
  }

  private clearPendingUndo(artworkId?: string, cancel = false): void {
    if (artworkId !== undefined) {
      const entry = this.pendingUndoQueue.get(artworkId);
      if (entry) {
        if (cancel) entry.cancelled = true;
        this.pendingUndoQueue.delete(artworkId);
      }
      return;
    }
    if (cancel) {
      for (const entry of this.pendingUndoQueue.values()) entry.cancelled = true;
    }
    this.pendingUndoQueue.clear();
  }

  deleteArtworkState(artworkId: string): void {
    this.clearPendingUndo(artworkId, true);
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

  pruneOverflowCustomPatterns(maxKeep: number): void {
    pruneOverflowPatternsOp(this.db, this.customPatternsById, maxKeep, (p) => this.trackAssetSave(p));
  }

  getVisibleCustomPatterns(): PatternAsset[] {
    return Array.from(this.customPatternsById.values())
      .filter((p) => p.trayVisible)
      .sort((a, b) => b.createdAt - a.createdAt);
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
      st = {
        revision: 0,
        commandCursor: 0,
        thumbnailRevision: 0,
        baseRestoredCursor: 0,
        replayVersion: CURRENT_REPLAY_VERSION,
      };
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
      for (const p of patterns) {
        this.customPatternsById.set(p.id, p);
        this.stack.registerCustomPattern?.(p);
      }
      this.customAssetsHydrated = true;
      if (stickers.length > 0 && this.stack.stickers.getInstances().length > 0) this.stack.redraw();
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
    await hydrateAssetsForIdsOp({
      db: this.db,
      stack: this.stack,
      customPatternsById: this.customPatternsById,
      registerStickerOrColoring: (asset) => this.registerStickerOrColoring(asset),
      coloringSheetId,
      referencedAssetIds,
      initialColoringSheetId,
    });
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

  private captureScenePersistMeta(
    prefs: StudioPreferences,
    cmds?: readonly StudioCommand[],
    src?: ReturnType<NonNullable<CanvasStack['getPersistSnapshotSource']>>
  ) {
    const dims = src ? { width: src.width, height: src.height } : this.stack.getDimensions();
    const initialSnap = this.getInitialSnapshotSafe();
    const liveCmds = this.stack.history?.getActiveCommands?.() ?? [];
    const hasReplayableMarks =
      typeof this.stack.hasVisualMarks === 'function'
        ? this.stack.hasVisualMarks() || (liveCmds.length > 0 && hasReplayableCommandsAfterClear(liveCmds))
        : undefined;
    return {
      width: dims.width,
      height: dims.height,
      layerCount: Math.max(MAX_PAINT_LAYERS_BY_TIER[prefs.tier], this.stack.getLayerCount()),
      paperId: this.stack.getActivePaper(),
      coloringSheetId: this.stack.getActiveColoringPageId() ?? undefined,
      coloringLayout: src ? src.coloringLayout : (this.stack.getColoringPlacementLayout?.() ?? undefined),
      initialWidth: initialSnap.width,
      initialHeight: initialSnap.height,
      initialPaperId: initialSnap.paperId,
      initialColoringSheetId: initialSnap.coloringSheetId,
      initialColoringLayout: initialSnap.coloringLayout,
      activeLayerIndex: this.stack.getActiveLayerIndex(),
      layers: this.stack.getLayerMetaSnapshots(),
      lineArtVisible: this.stack.isLineArtVisible(),
      stickers: (src ? src.stickers : this.stack.stickers.getInstances()).map((s) => ({ ...s })),
      referencedAssetIds: this.collectReferencedAssets(cmds),
      hasReplayableMarks,
    };
  }

  private captureTilesForDelta(
    artworkId: string,
    dirtyCoords: readonly TileCoord[],
    replaceAllTiles: boolean,
    dims: { width: number; height: number },
    src?: ReturnType<NonNullable<CanvasStack['getPersistSnapshotSource']>>
  ): Promise<{
    upserts: Awaited<ReturnType<CanvasStack['captureAllPersistTiles']>>;
    deletes: TileCoord[];
  }> {
    if (src?.captureTiles) return src.captureTiles(artworkId, dirtyCoords, replaceAllTiles);
    if (replaceAllTiles) {
      return this.stack.captureAllPersistTiles(artworkId).then((upserts) => ({ upserts, deletes: [] }));
    }
    if (dirtyCoords.length > 0) {
      return capturePersistTiles(
        this.stack.getLayerCanvases(),
        dirtyCoords,
        artworkId,
        dims.width,
        dims.height
      );
    }
    return Promise.resolve({ upserts: [], deletes: [] });
  }

  persistCommand(
    artworkId: string,
    cmdOrCmds: StudioCommand | readonly StudioCommand[],
    prefs: StudioPreferences
  ): Promise<number> {
    this.clearPendingUndo(artworkId, false);
    const inputCmds = Array.isArray(cmdOrCmds) ? [...cmdOrCmds] : [cmdOrCmds as StudioCommand];
    const delta = this.stack.consumeLastMutationDelta();
    const allCmds =
      delta.prependCommands && delta.prependCommands.length > 0
        ? [...delta.prependCommands, ...inputCmds]
        : inputCmds;
    this.warmCache.invalidate(artworkId);

    const metaFields = this.captureScenePersistMeta(prefs, allCmds);
    const canvasEmptyAtClear = allCmds.some((c) => c.kind === 'clear_layer') && !this.stack.hasVisualMarks();
    const startEpoch = this.snapshotEpoch;
    const tilesPromise = this.captureTilesForDelta(
      artworkId,
      delta.dirtyPersistTiles,
      delta.replaceAllTiles,
      metaFields
    );

    return this.enqueuePersist(async () => {
      if (this.pendingAssetSaves.size > 0) {
        await Promise.all(Array.from(this.pendingAssetSaves));
      }
      const tileChanges = await tilesPromise;
      const st = this.getOrInitState(artworkId);
      const isLegacyClearReset = st.replayVersion < CURRENT_REPLAY_VERSION && canvasEmptyAtClear;
      if (isLegacyClearReset) this.stack.resetInitialSnapshotToCurrent?.();
      const seq = isLegacyClearReset
        ? 0
        : delta.commandCursorDelta < 0
          ? Math.max(0, st.commandCursor + delta.commandCursorDelta)
          : st.commandCursor;
      const appendCmds = isLegacyClearReset
        ? []
        : allCmds.map((c, idx) => ({ seq: seq + idx, seed: 1337, cmd: c }));
      const nextCursor = isLegacyClearReset ? 0 : seq + appendCmds.length;
      const nextReplayVersion = isLegacyClearReset ? CURRENT_REPLAY_VERSION : st.replayVersion;
      const nextRev = st.revision + 1;
      const payload = {
        artworkId,
        revision: nextRev,
        commandCursor: nextCursor,
        replayVersion: nextReplayVersion,
        ...metaFields,
        ...buildLegacyClearResetOverrideOp(isLegacyClearReset, metaFields),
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
      st.replayVersion = nextReplayVersion;
      if (isLegacyClearReset) st.baseRestoredCursor = 0;

      if (this.flushingCount === 0 && this.snapshotEpoch === startEpoch) {
        this.scheduleSnapshotSave(artworkId, prefs);
      }
      return nextCursor;
    });
  }

  persistUndoRedoOrReorder(artworkId: string, prefs: StudioPreferences): Promise<number> {
    const src = this.stack.getPersistSnapshotSource?.() ?? null;
    const delta = this.stack.consumeLastMutationDelta();
    this.warmCache.invalidate(artworkId);
    const prepend = delta.prependCommands ?? [];
    const startEpoch = this.snapshotEpoch;

    if (!src?.captureTiles && prepend.length === 0) {
      const pending = this.pendingUndoQueue.get(artworkId);
      if (pending) {
        pending.replaceAllTiles = pending.replaceAllTiles || delta.replaceAllTiles;
        pending.cursorDelta += delta.commandCursorDelta;
        pending.prefs = prefs;
        pending.startEpoch = startEpoch;
        for (const t of delta.dirtyPersistTiles) pending.dirtyTiles.set(`${t.layer}:${t.tx}:${t.ty}`, t);
        pending.metaFields = this.captureScenePersistMeta(prefs);
        pending.tilesPromise = this.captureTilesForDelta(
          artworkId,
          [...pending.dirtyTiles.values()],
          pending.replaceAllTiles,
          pending.metaFields
        );
        return pending.promise;
      }
      const dirtyTiles = new Map<string, TileCoord>();
      for (const t of delta.dirtyPersistTiles) dirtyTiles.set(`${t.layer}:${t.tx}:${t.ty}`, t);
      const metaFields = this.captureScenePersistMeta(prefs);
      const tilesPromise = this.captureTilesForDelta(
        artworkId,
        [...dirtyTiles.values()],
        delta.replaceAllTiles,
        metaFields
      );
      const entry = {
        replaceAllTiles: delta.replaceAllTiles,
        dirtyTiles,
        cursorDelta: delta.commandCursorDelta,
        prefs,
        startEpoch,
        cancelled: false,
        metaFields,
        tilesPromise,
        promise: Promise.resolve(0),
      };
      entry.promise = this.enqueuePersist(async () => {
        if (this.pendingUndoQueue.get(artworkId) === entry) this.pendingUndoQueue.delete(artworkId);
        if (entry.cancelled) return this.getArtworkCommandCursor(artworkId);
        if (this.pendingAssetSaves.size > 0) await Promise.all(Array.from(this.pendingAssetSaves));
        const tileChanges = await entry.tilesPromise;
        const st = this.getOrInitState(artworkId);
        const nextCursor = Math.max(0, st.commandCursor + entry.cursorDelta);
        const nextRev = st.revision + 1;
        const meta = {
          ...entry.metaFields,
          artworkId,
          revision: nextRev,
          commandCursor: nextCursor,
          replayVersion: st.replayVersion,
          upserts: tileChanges.upserts,
          deletes: tileChanges.deletes,
          replaceAllTiles: entry.replaceAllTiles,
        };
        try {
          await this.db.commitUndoDelta(meta);
        } catch {
          await this.db.commitUndoDelta(meta);
        }
        st.commandCursor = nextCursor;
        st.revision = nextRev;
        if (this.flushingCount === 0 && this.snapshotEpoch === entry.startEpoch) {
          this.scheduleSnapshotSave(artworkId, entry.prefs);
        }
        return nextCursor;
      });
      this.pendingUndoQueue.set(artworkId, entry);
      return entry.promise;
    }

    this.clearPendingUndo(artworkId, false);
    const metaFields = this.captureScenePersistMeta(prefs, prepend, src);
    const tilesPromise = this.captureTilesForDelta(
      artworkId,
      delta.dirtyPersistTiles,
      delta.replaceAllTiles,
      metaFields,
      src
    );
    return this.enqueuePersist(async () => {
      if (this.pendingAssetSaves.size > 0) await Promise.all(Array.from(this.pendingAssetSaves));
      const tileChanges = await tilesPromise;
      const st = this.getOrInitState(artworkId);
      const seq = st.commandCursor;
      const nextCursor = Math.max(0, seq + delta.commandCursorDelta + prepend.length);
      const nextRev = st.revision + 1;
      const baseMeta = {
        ...metaFields,
        artworkId,
        revision: nextRev,
        commandCursor: nextCursor,
        replayVersion: st.replayVersion,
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
      if (this.flushingCount === 0 && this.snapshotEpoch === startEpoch) {
        this.scheduleSnapshotSave(artworkId, prefs);
      }
      return nextCursor;
    });
  }

  async stashActiveToWarmCache(
    artworkId: string,
    prefs: StudioPreferences,
    storedCommandCount: number
  ): Promise<void> {
    const st = this.getOrInitState(artworkId);
    const sceneMeta = this.captureScenePersistMeta(prefs);
    const existingWarm = this.warmCache.get(artworkId);
    const canReuseWarmTiles =
      Boolean(existingWarm) &&
      existingWarm !== null &&
      existingWarm.revision === st.revision &&
      existingWarm.storedCommandCount === storedCommandCount &&
      existingWarm.meta.width === sceneMeta.width &&
      existingWarm.meta.height === sceneMeta.height &&
      !this.stack.hasPendingRotationOrigin?.();
    const tiles =
      canReuseWarmTiles && existingWarm
        ? existingWarm.tiles
        : await this.stack.captureAllPersistTiles(artworkId);
    const now = Date.now();
    const emptyBuf = new ArrayBuffer(0);
    const meta: StoredArtworkMeta = {
      id: artworkId,
      createdAt: now,
      updatedAt: now,
      ...sceneMeta,
      thumbnailBytes: emptyBuf,
      compositeBytes: emptyBuf,
      commandCursor: storedCommandCount,
      replayVersion: st.replayVersion,
      revision: st.revision,
      thumbnailRevision: st.thumbnailRevision,
    };
    this.warmCache.put({ artworkId, meta, tiles, storedCommandCount, revision: st.revision });
    if (st.revision !== st.thumbnailRevision || st.thumbnailRevision === 0) {
      this.cancelPendingSnapshot();
      const snaps = await this.stack.captureSnapshotBuffers();
      if (snaps) {
        void this.enqueuePersist(async () => {
          await saveThumbnailOrSnapshotOp({
            db: this.db,
            artworkId,
            snaps,
            getState: () => this.getOrInitState(artworkId),
            paperId: sceneMeta.paperId,
            dims: { width: sceneMeta.width, height: sceneMeta.height },
            layerCount: sceneMeta.layerCount,
            coloringSheetId: sceneMeta.coloringSheetId,
            coloringLayout: sceneMeta.coloringLayout,
            referencedAssetIds: sceneMeta.referencedAssetIds,
          });
          const cur = this.stateByArtwork.get(artworkId);
          const cached = this.warmCache.get(artworkId);
          if (cur && cached && cached.revision === cur.revision) {
            cached.meta.thumbnailRevision = cur.thumbnailRevision;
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
    const initialSnap = this.getInitialSnapshotSafe();
    return materializeTilesOp({
      db: this.db,
      stack: this.stack,
      artworkId,
      commandCount,
      initialSnap: {
        initialWidth: initialSnap.width,
        initialHeight: initialSnap.height,
        initialPaperId: initialSnap.paperId,
        initialColoringSheetId: initialSnap.coloringSheetId,
        initialColoringLayout: initialSnap.coloringLayout,
      },
      referencedAssetIds: this.collectReferencedAssets(),
      enqueuePersist: (op) => this.enqueuePersist(op),
      getState: () => this.stateByArtwork.get(artworkId),
      setState: (rev, cursor, thumbRev, rv) => this.setArtworkState(artworkId, rev, cursor, thumbRev, rv),
    });
  }

  persistSceneMetaOnly(artworkId: string, prefs: StudioPreferences): Promise<void> {
    this.clearPendingUndo(artworkId, false);
    this.warmCache.invalidate(artworkId);
    const src = this.stack.getPersistSnapshotSource?.() ?? undefined;
    const metaFields = this.captureScenePersistMeta(prefs, undefined, src);
    return this.enqueuePersist(async () => {
      const st = this.getOrInitState(artworkId);
      const nextRev = st.revision + 1;
      await this.db.commitUndoDelta({
        artworkId,
        revision: nextRev,
        commandCursor: st.commandCursor,
        replayVersion: st.replayVersion,
        ...metaFields,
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
    const originSrc = this.stack.getPersistSnapshotSource?.() ?? null;
    const epoch = ++this.snapshotEpoch;
    this.flushingCount += 1;
    try {
      const snaps = originSrc
        ? await captureSnapshotBuffersFromOriginOp(this.stack, originSrc)
        : await this.stack.captureSnapshotBuffers();
      if (!snaps || epoch !== this.snapshotEpoch) return;
      const dims = originSrc
        ? { width: originSrc.width, height: originSrc.height }
        : this.stack.getDimensions();
      const coloringLayout = originSrc
        ? originSrc.coloringLayout
        : (this.stack.getColoringPlacementLayout?.() ?? undefined);
      const args = {
        paperId: this.stack.getActivePaper(),
        layerCount: Math.max(MAX_PAINT_LAYERS_BY_TIER[prefs.tier], this.stack.getLayerCount()),
        coloringSheetId: this.stack.getActiveColoringPageId() ?? undefined,
        coloringLayout,
        dims,
        referencedAssetIds: this.collectReferencedAssets(),
      };
      await this.enqueuePersist(async () => {
        if (epoch !== this.snapshotEpoch) return;
        await saveThumbnailOrSnapshotOp({
          db: this.db,
          artworkId,
          snaps,
          getState: () => this.getOrInitState(artworkId),
          ...args,
        });
      });
    } catch {
      // Non-fatal in private browsing without IDB
    } finally {
      this.flushingCount = Math.max(0, this.flushingCount - 1);
    }
  }

  async enforceStorageQuotaGuard(): Promise<void> {
    const historyCmds =
      this.stack.history?.getAllCommands?.() ?? this.stack.history?.getActiveCommands?.() ?? [];
    const protectedSet = new Set<string>(this.collectReferencedAssets(historyCmds));
    for (const ref of this.stack.tileUndo?.collectSceneAssetRefs?.() ?? []) {
      if (isCustomAssetRef(ref)) protectedSet.add(ref);
    }
    await enforceStorageQuotaGuardOp({
      db: this.db,
      referencedAssets: Array.from(protectedSet),
      initialColoringSheetId: this.getInitialSnapshotSafe().coloringSheetId ?? undefined,
    });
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
    return exportStudioBackupOp({
      db: this.db,
      prefs,
      activeArtworkId,
      flushActive: (id, p) => this.flushSnapshotNow(id, p),
      flushPending: () => this.flushPendingPersistence(),
    });
  }

  async importBackupJson(
    jsonText: string,
    onApplyPreferences: (prefs: StudioPreferences, artworksCount: number) => void | Promise<void>
  ): Promise<BackupRestoreResult> {
    return importStudioBackupOp({
      jsonText,
      db: this.db,
      resetSessionState: () => {
        this.clearPendingUndo(undefined, true);
        this.cancelPendingSnapshot();
        this.warmCache.clear();
        this.stateByArtwork.clear();
        this.customPatternsById.clear();
        this.customAssetsHydrated = false;
        this.customHydrationPromise = null;
        this.stack.clearCustomAssets?.();
      },
      flushPending: () => this.flushPendingPersistence(),
      hydrateCustomAssets: () => this.hydrateCustomAssets(),
      onApplyPreferences,
    });
  }
}
