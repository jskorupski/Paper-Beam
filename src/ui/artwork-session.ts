import { CURRENT_REPLAY_VERSION, isReplayVersionSupported } from '../core/constants';
import type {
  BackupRestoreResult,
  PatternAsset,
  StickerAsset,
  StudioCommand,
  StudioPreferences,
} from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import type { ReplayArtworkMeta } from '../render/replay-player';
import { type TileCoord, WarmNotebookCache } from '../render/tile-store';
import type { StudioDatabase } from '../storage/studio-db';
import {
  buildReplayForOpenOp,
  collectCustomAssetIds,
  enforceStorageQuotaGuardOp,
  exportStudioBackupOp,
  hydrateAssetsForIdsOp,
  importStudioBackupOp,
  isCustomAssetRef,
  loadReplayPayloadOp,
  materializeTilesOp,
  pruneOverflowPatternsOp,
} from './artwork-asset-refs';
import {
  type ArtworkSessionState,
  type CapturedScenePersistMeta,
  captureScenePersistMetaOp,
  captureTilesForDeltaOp,
  commitWithQuotaRecoveryOp,
  runFlushSnapshotNowOp,
  runPersistCommandTaskOp,
  runStashActiveToWarmCacheOp,
} from './artwork-session-ops';

const SNAPSHOT_DEBOUNCE_MS = 2500;
const STORAGE_FULL_TOAST_COOLDOWN_MS = 10_000;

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
  private deletedArtworkIds = new Set<string>();
  private needsFullTileResync = new Set<string>();
  private inFlightSnapshotFlush: { artworkId: string; revision: number; promise: Promise<void> } | null =
    null;
  private onStorageFull?: () => void;
  private lastStorageFullToastAt = 0;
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
      metaFields: CapturedScenePersistMeta;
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

  setOnStorageFull(cb: () => void): void {
    this.onStorageFull = cb;
  }

  private notifyStorageFull(): void {
    const now = Date.now();
    if (now - this.lastStorageFullToastAt < STORAGE_FULL_TOAST_COOLDOWN_MS) return;
    this.lastStorageFullToastAt = now;
    this.onStorageFull?.();
  }

  setArtworkState(
    artworkId: string,
    revision: number,
    commandCursor: number,
    thumbnailRevision: number,
    replayVersion = CURRENT_REPLAY_VERSION
  ): void {
    this.deletedArtworkIds.delete(artworkId);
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
    this.deletedArtworkIds.add(artworkId);
    this.clearPendingUndo(artworkId, true);
    this.warmCache.invalidate(artworkId);
    this.stateByArtwork.delete(artworkId);
    this.needsFullTileResync.delete(artworkId);
  }

  softDeleteArtwork(artworkId: string): Promise<boolean> {
    this.deletedArtworkIds.add(artworkId);
    this.clearPendingUndo(artworkId, true);
    this.warmCache.invalidate(artworkId);
    return this.enqueuePersist(async () => {
      const ok = await this.db.softDeleteArtwork(artworkId);
      if (!ok) this.deletedArtworkIds.delete(artworkId);
      return ok;
    });
  }

  restoreArtwork(artworkId: string): Promise<boolean> {
    return this.enqueuePersist(async () => {
      const ok = await this.db.restoreArtwork(artworkId);
      if (ok) this.deletedArtworkIds.delete(artworkId);
      return ok;
    });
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
    const hist = this.stack.history?.getAllCommands?.() ?? this.stack.history?.getActiveCommands?.() ?? [];
    const { stickerIds, patternIds } = collectCustomAssetIds({
      commands: cmds?.length ? [...hist, ...cmds] : hist,
      coloringSheetId: this.stack.getActiveColoringPageId(),
      initialColoringSheetId: this.getInitialSnapshotSafe().coloringSheetId,
    });
    for (const id of [...stickerIds, ...patternIds]) refs.add(id);
    return Array.from(refs);
  }

  private captureScenePersistMeta(
    prefs: StudioPreferences,
    cmds?: readonly StudioCommand[],
    src?: ReturnType<NonNullable<CanvasStack['getPersistSnapshotSource']>>
  ): CapturedScenePersistMeta {
    return captureScenePersistMetaOp({
      stack: this.stack,
      prefs,
      initialSnap: this.getInitialSnapshotSafe(),
      referencedAssetIds: this.collectReferencedAssets(cmds),
      src,
    });
  }

  private captureTilesForDelta(
    artworkId: string,
    dirtyCoords: readonly TileCoord[],
    replaceAllTiles: boolean,
    dims: { width: number; height: number },
    src?: ReturnType<NonNullable<CanvasStack['getPersistSnapshotSource']>>
  ) {
    return captureTilesForDeltaOp(this.stack, artworkId, dirtyCoords, replaceAllTiles, dims, src);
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
    const canResetLiveRefs =
      this.stack.isRestoredFromTileBundle?.() === false &&
      typeof this.stack.history?.getAllCommands === 'function';
    const replaceAllTiles = delta.replaceAllTiles || this.needsFullTileResync.has(artworkId);
    const startEpoch = this.snapshotEpoch;
    const tilesPromise = this.captureTilesForDelta(
      artworkId,
      delta.dirtyPersistTiles,
      replaceAllTiles,
      metaFields
    );

    return this.enqueuePersist(() =>
      runPersistCommandTaskOp({
        artworkId,
        prefs,
        allCmds,
        metaFields,
        canvasEmptyAtClear,
        canResetLiveRefs,
        commandCursorDelta: delta.commandCursorDelta,
        replaceAllTiles,
        startEpoch,
        tilesPromise,
        db: this.db,
        stack: this.stack,
        deletedArtworkIds: this.deletedArtworkIds,
        needsFullTileResync: this.needsFullTileResync,
        pendingAssetSaves: this.pendingAssetSaves,
        getOrInitState: (id) => this.getOrInitState(id),
        enforceQuotaCleanup: () => this.enforceStorageQuotaGuard(true),
        notifyStorageFull: () => this.notifyStorageFull(),
        canScheduleSnapshot: (ep) => this.flushingCount === 0 && this.snapshotEpoch === ep,
        scheduleSnapshotSave: (id, p) => this.scheduleSnapshotSave(id, p),
      })
    );
  }

  persistUndoRedoOrReorder(artworkId: string, prefs: StudioPreferences): Promise<number> {
    const src = this.stack.getPersistSnapshotSource?.() ?? null;
    const delta = this.stack.consumeLastMutationDelta();
    this.warmCache.invalidate(artworkId);
    const prepend = delta.prependCommands ?? [];
    const startEpoch = this.snapshotEpoch;
    const needsResync = this.needsFullTileResync.has(artworkId);

    if (!src?.captureTiles && prepend.length === 0) {
      const pending = this.pendingUndoQueue.get(artworkId);
      if (pending) {
        pending.replaceAllTiles = pending.replaceAllTiles || delta.replaceAllTiles || needsResync;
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
      const replaceAll = delta.replaceAllTiles || needsResync;
      const metaFields = this.captureScenePersistMeta(prefs);
      const tilesPromise = this.captureTilesForDelta(
        artworkId,
        [...dirtyTiles.values()],
        replaceAll,
        metaFields
      );
      const entry = {
        replaceAllTiles: replaceAll,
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
        if (entry.cancelled || this.deletedArtworkIds.has(artworkId)) {
          return this.getArtworkCommandCursor(artworkId);
        }
        if (this.pendingAssetSaves.size > 0) await Promise.all(Array.from(this.pendingAssetSaves));
        const tileChanges = await entry.tilesPromise;
        if (entry.cancelled || this.deletedArtworkIds.has(artworkId)) {
          return this.getArtworkCommandCursor(artworkId);
        }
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
        await commitWithQuotaRecoveryOp({
          commit: () => this.db.commitUndoDelta(meta),
          onQuotaRecover: () => this.enforceStorageQuotaGuard(true),
          onFinalFailure: (_err, isQuota) => {
            this.needsFullTileResync.add(artworkId);
            if (isQuota) this.notifyStorageFull();
          },
        });
        this.needsFullTileResync.delete(artworkId);
        st.commandCursor = nextCursor;
        st.revision = nextRev;
        st.pendingLegacyClearUpgrade = false;
        if (this.flushingCount === 0 && this.snapshotEpoch === entry.startEpoch) {
          this.scheduleSnapshotSave(artworkId, entry.prefs);
        }
        return nextCursor;
      });
      this.pendingUndoQueue.set(artworkId, entry);
      return entry.promise;
    }

    this.clearPendingUndo(artworkId, false);
    const replaceAll = delta.replaceAllTiles || needsResync;
    const metaFields = this.captureScenePersistMeta(prefs, prepend, src);
    const tilesPromise = this.captureTilesForDelta(
      artworkId,
      delta.dirtyPersistTiles,
      replaceAll,
      metaFields,
      src
    );
    return this.enqueuePersist(async () => {
      if (this.deletedArtworkIds.has(artworkId)) return 0;
      if (this.pendingAssetSaves.size > 0) await Promise.all(Array.from(this.pendingAssetSaves));
      const tileChanges = await tilesPromise;
      if (this.deletedArtworkIds.has(artworkId)) return 0;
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
        replaceAllTiles: replaceAll,
      };
      const commit =
        prepend.length > 0
          ? () =>
              this.db.commitArtworkDelta({
                ...baseMeta,
                truncateFromSeq: seq,
                appendCmds: prepend.map((c, idx) => ({ seq: seq + idx, seed: 1337, cmd: c })),
              })
          : () => this.db.commitUndoDelta(baseMeta);
      await commitWithQuotaRecoveryOp({
        commit,
        onQuotaRecover: () => this.enforceStorageQuotaGuard(true),
        onFinalFailure: (_err, isQuota) => {
          this.needsFullTileResync.add(artworkId);
          if (isQuota) this.notifyStorageFull();
        },
      });
      this.needsFullTileResync.delete(artworkId);
      st.commandCursor = nextCursor;
      st.revision = nextRev;
      st.pendingLegacyClearUpgrade = false;
      if (this.flushingCount === 0 && this.snapshotEpoch === startEpoch) {
        this.scheduleSnapshotSave(artworkId, prefs);
      }
      return nextCursor;
    });
  }

  stashActiveToWarmCache(
    artworkId: string,
    prefs: StudioPreferences,
    storedCommandCount: number,
    isCancelled?: () => boolean
  ): Promise<void> {
    return runStashActiveToWarmCacheOp({
      artworkId,
      prefs,
      storedCommandCount,
      isCancelled,
      db: this.db,
      stack: this.stack,
      warmCache: this.warmCache,
      stateByArtwork: this.stateByArtwork,
      deletedArtworkIds: this.deletedArtworkIds,
      getSnapshotEpoch: () => this.snapshotEpoch,
      cancelPendingSnapshot: () => this.cancelPendingSnapshot(),
      getOrInitState: (id) => this.getOrInitState(id),
      captureSceneMeta: (p) => this.captureScenePersistMeta(p),
      enqueuePersist: (fn) => this.enqueuePersist(fn),
    });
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
      isDeleted: () => this.deletedArtworkIds.has(artworkId),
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
      if (this.deletedArtworkIds.has(artworkId)) return;
      const st = this.getOrInitState(artworkId);
      const nextRev = st.revision + 1;
      await commitWithQuotaRecoveryOp({
        commit: () =>
          this.db.commitUndoDelta({
            artworkId,
            revision: nextRev,
            commandCursor: st.commandCursor,
            replayVersion: st.replayVersion,
            ...metaFields,
            upserts: [],
            deletes: [],
            replaceAllTiles: false,
          }),
        onQuotaRecover: () => this.enforceStorageQuotaGuard(true),
        onFinalFailure: (_err, isQuota) => {
          if (isQuota) this.notifyStorageFull();
        },
      });
      st.revision = nextRev;
    });
  }

  cancelPendingSnapshot(): void {
    window.clearTimeout(this.snapshotTimer);
    this.snapshotTimer = 0;
    this.snapshotEpoch += 1;
    this.inFlightSnapshotFlush = null;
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
    if (this.deletedArtworkIds.has(artworkId)) return;
    const st = this.getOrInitState(artworkId);
    if (st.revision > 0 && st.revision === st.thumbnailRevision) return;
    if (
      this.inFlightSnapshotFlush &&
      this.inFlightSnapshotFlush.artworkId === artworkId &&
      this.inFlightSnapshotFlush.revision === st.revision
    ) {
      return this.inFlightSnapshotFlush.promise;
    }
    const epoch = ++this.snapshotEpoch;
    this.flushingCount += 1;
    const run = runFlushSnapshotNowOp({
      artworkId,
      prefs,
      db: this.db,
      stack: this.stack,
      stateByArtwork: this.stateByArtwork,
      deletedArtworkIds: this.deletedArtworkIds,
      epoch,
      getSnapshotEpoch: () => this.snapshotEpoch,
      getOrInitState: (id) => this.getOrInitState(id),
      collectReferencedAssets: () => this.collectReferencedAssets(),
      enqueuePersist: (fn) => this.enqueuePersist(fn),
    })
      .catch(() => undefined)
      .finally(() => {
        this.flushingCount = Math.max(0, this.flushingCount - 1);
        if (this.inFlightSnapshotFlush?.promise === run) {
          this.inFlightSnapshotFlush = null;
        }
      });
    this.inFlightSnapshotFlush = { artworkId, revision: st.revision, promise: run };
    return run;
  }

  async enforceStorageQuotaGuard(forceQuotaCleanup = false): Promise<void> {
    const protectedSet = new Set<string>(this.collectReferencedAssets());
    const activePat = this.stack.getActivePatternId?.();
    if (activePat && isCustomAssetRef(activePat)) protectedSet.add(activePat);
    for (const ref of this.stack.tileUndo?.collectSceneAssetRefs?.() ?? []) {
      if (isCustomAssetRef(ref)) protectedSet.add(ref);
    }
    await enforceStorageQuotaGuardOp({
      db: this.db,
      referencedAssets: Array.from(protectedSet),
      initialColoringSheetId: this.getInitialSnapshotSafe().coloringSheetId ?? undefined,
      forceQuotaCleanup,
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
        this.deletedArtworkIds.clear();
        this.needsFullTileResync.clear();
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
