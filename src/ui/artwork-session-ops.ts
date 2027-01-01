import { CURRENT_REPLAY_VERSION, MAX_PAINT_LAYERS_BY_TIER } from '../core/constants';
import { hasReplayableCommandsAfterClear } from '../core/replay-trim';
import type {
  ColoringPlacementLayout,
  PaperId,
  StoredArtworkMeta,
  StudioCommand,
  StudioPreferences,
} from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import { capturePersistTiles, type TileCoord, type WarmNotebookCache } from '../render/tile-store';
import type { StudioDatabase } from '../storage/studio-db';
import {
  buildLegacyClearResetOverrideOp,
  captureSnapshotBuffersFromOriginOp,
  saveThumbnailOrSnapshotOp,
} from './artwork-asset-refs';

export interface ArtworkSessionState {
  revision: number;
  commandCursor: number;
  thumbnailRevision: number;
  baseRestoredCursor: number;
  replayVersion: number;
  pendingLegacyClearUpgrade?: boolean;
}

export function isQuotaExceededError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { name?: unknown; code?: unknown };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014
  );
}

export function isVisualDrawingPersistCommand(cmd: StudioCommand): boolean {
  return (
    (cmd.kind === 'stroke' && cmd.tool !== 'eraser') ||
    cmd.kind === 'fill' ||
    cmd.kind === 'pattern_fill' ||
    cmd.kind === 'shape' ||
    cmd.kind === 'stamp_cutout' ||
    cmd.kind === 'place_sticker'
  );
}

/** Runs an IDB write with one retry, triggering quota recovery first on `QuotaExceededError`. */
export async function commitWithQuotaRecoveryOp(params: {
  commit: () => Promise<void>;
  onQuotaRecover: () => Promise<void>;
  onFinalFailure: (err: unknown, isQuota: boolean) => void;
}): Promise<void> {
  try {
    await params.commit();
    return;
  } catch (firstErr) {
    const firstIsQuota = isQuotaExceededError(firstErr);
    if (firstIsQuota) {
      await params.onQuotaRecover().catch(() => undefined);
    }
    try {
      await params.commit();
      return;
    } catch (retryErr) {
      params.onFinalFailure(retryErr, firstIsQuota || isQuotaExceededError(retryErr));
      throw retryErr;
    }
  }
}

export async function runStashActiveToWarmCacheOp(params: {
  artworkId: string;
  prefs: StudioPreferences;
  storedCommandCount: number;
  isCancelled?: () => boolean;
  db: StudioDatabase;
  stack: CanvasStack;
  warmCache: WarmNotebookCache;
  stateByArtwork: Map<string, ArtworkSessionState>;
  deletedArtworkIds: ReadonlySet<string>;
  getSnapshotEpoch: () => number;
  cancelPendingSnapshot: () => void;
  getOrInitState: (id: string) => ArtworkSessionState;
  captureSceneMeta: (prefs: StudioPreferences) => {
    width: number;
    height: number;
    layerCount: number;
    paperId: PaperId;
    coloringSheetId?: string;
    coloringLayout?: ColoringPlacementLayout;
    initialWidth: number;
    initialHeight: number;
    initialPaperId: PaperId;
    initialColoringSheetId: string | null;
    initialColoringLayout?: ColoringPlacementLayout;
    activeLayerIndex: number;
    layers: StoredArtworkMeta['layers'];
    lineArtVisible: boolean;
    stickers: StoredArtworkMeta['stickers'];
    referencedAssetIds: string[];
    hasReplayableMarks?: boolean;
  };
  enqueuePersist: <T>(fn: () => Promise<T>) => Promise<T>;
}): Promise<void> {
  const { artworkId, prefs, storedCommandCount, isCancelled } = params;
  if (isCancelled?.() || params.deletedArtworkIds.has(artworkId)) return;
  const startEpoch = params.getSnapshotEpoch();
  const st = params.getOrInitState(artworkId);
  const sceneMeta = params.captureSceneMeta(prefs);
  const existingWarm = params.warmCache.get(artworkId);
  const canReuseWarmTiles =
    Boolean(existingWarm) &&
    existingWarm !== null &&
    existingWarm.revision === st.revision &&
    existingWarm.storedCommandCount === storedCommandCount &&
    existingWarm.meta.width === sceneMeta.width &&
    existingWarm.meta.height === sceneMeta.height &&
    !params.stack.hasPendingRotationOrigin?.();
  const tiles =
    canReuseWarmTiles && existingWarm
      ? existingWarm.tiles
      : await params.stack.captureAllPersistTiles(artworkId);
  if (
    isCancelled?.() ||
    params.deletedArtworkIds.has(artworkId) ||
    !params.stateByArtwork.has(artworkId) ||
    params.getSnapshotEpoch() !== startEpoch
  ) {
    return;
  }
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
  params.warmCache.put({ artworkId, meta, tiles, storedCommandCount, revision: st.revision });
  if (st.revision !== st.thumbnailRevision || st.thumbnailRevision === 0) {
    params.cancelPendingSnapshot();
    const thumbEpoch = params.getSnapshotEpoch();
    const snaps = await params.stack.captureSnapshotBuffers();
    if (
      !snaps ||
      isCancelled?.() ||
      params.deletedArtworkIds.has(artworkId) ||
      !params.stateByArtwork.has(artworkId) ||
      params.getSnapshotEpoch() !== thumbEpoch
    ) {
      return;
    }
    void params
      .enqueuePersist(async () => {
        if (
          params.deletedArtworkIds.has(artworkId) ||
          !params.stateByArtwork.has(artworkId) ||
          params.getSnapshotEpoch() !== thumbEpoch
        ) {
          return;
        }
        await saveThumbnailOrSnapshotOp({
          db: params.db,
          artworkId,
          snaps,
          getState: () => params.getOrInitState(artworkId),
          paperId: sceneMeta.paperId,
          dims: { width: sceneMeta.width, height: sceneMeta.height },
          layerCount: sceneMeta.layerCount,
          coloringSheetId: sceneMeta.coloringSheetId,
          coloringLayout: sceneMeta.coloringLayout,
          referencedAssetIds: sceneMeta.referencedAssetIds,
        });
        const cur = params.stateByArtwork.get(artworkId);
        const cached = params.warmCache.get(artworkId);
        if (cur && cached && cached.revision === cur.revision) {
          cached.meta.thumbnailRevision = cur.thumbnailRevision;
        }
      })
      .catch(() => undefined);
  }
}

export function captureScenePersistMetaOp(params: {
  stack: CanvasStack;
  prefs: StudioPreferences;
  initialSnap: {
    width: number;
    height: number;
    paperId: PaperId;
    coloringSheetId: string | null;
    coloringLayout?: ColoringPlacementLayout;
  };
  referencedAssetIds: string[];
  src?: ReturnType<NonNullable<CanvasStack['getPersistSnapshotSource']>>;
}) {
  const { stack, prefs, initialSnap, src } = params;
  const dims = src ? { width: src.width, height: src.height } : stack.getDimensions();
  const liveCmds = stack.history?.getActiveCommands?.() ?? [];
  const hasReplayableMarks =
    typeof stack.hasVisualMarks === 'function'
      ? stack.hasVisualMarks() || (liveCmds.length > 0 && hasReplayableCommandsAfterClear(liveCmds))
      : undefined;
  return {
    width: dims.width,
    height: dims.height,
    layerCount: Math.max(MAX_PAINT_LAYERS_BY_TIER[prefs.tier], stack.getLayerCount()),
    paperId: stack.getActivePaper(),
    coloringSheetId: stack.getActiveColoringPageId() ?? undefined,
    coloringLayout: src ? src.coloringLayout : (stack.getColoringPlacementLayout?.() ?? undefined),
    initialWidth: initialSnap.width,
    initialHeight: initialSnap.height,
    initialPaperId: initialSnap.paperId,
    initialColoringSheetId: initialSnap.coloringSheetId,
    initialColoringLayout: initialSnap.coloringLayout,
    activeLayerIndex: stack.getActiveLayerIndex(),
    layers: stack.getLayerMetaSnapshots(),
    lineArtVisible: stack.isLineArtVisible(),
    stickers: (src ? src.stickers : stack.stickers.getInstances()).map((s) => ({ ...s })),
    referencedAssetIds: params.referencedAssetIds,
    hasReplayableMarks,
  };
}

export type CapturedScenePersistMeta = ReturnType<typeof captureScenePersistMetaOp>;

export function captureTilesForDeltaOp(
  stack: CanvasStack,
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
    return stack.captureAllPersistTiles(artworkId).then((upserts) => ({ upserts, deletes: [] }));
  }
  if (dirtyCoords.length > 0) {
    return capturePersistTiles(stack.getLayerCanvases(), dirtyCoords, artworkId, dims.width, dims.height);
  }
  return Promise.resolve({ upserts: [], deletes: [] });
}

export async function runPersistCommandTaskOp(params: {
  artworkId: string;
  prefs: StudioPreferences;
  allCmds: readonly StudioCommand[];
  metaFields: CapturedScenePersistMeta;
  canvasEmptyAtClear: boolean;
  canResetLiveRefs: boolean;
  commandCursorDelta: number;
  replaceAllTiles: boolean;
  startEpoch: number;
  tilesPromise: Promise<{
    upserts: Awaited<ReturnType<CanvasStack['captureAllPersistTiles']>>;
    deletes: TileCoord[];
  }>;
  db: StudioDatabase;
  stack: CanvasStack;
  deletedArtworkIds: ReadonlySet<string>;
  needsFullTileResync: Set<string>;
  pendingAssetSaves: ReadonlySet<Promise<unknown>>;
  getOrInitState: (id: string) => ArtworkSessionState;
  enforceQuotaCleanup: () => Promise<void>;
  notifyStorageFull: () => void;
  canScheduleSnapshot: (startEpoch: number) => boolean;
  scheduleSnapshotSave: (artworkId: string, prefs: StudioPreferences) => void;
}): Promise<number> {
  const { artworkId, prefs, allCmds, metaFields, canvasEmptyAtClear, canResetLiveRefs, replaceAllTiles } =
    params;
  if (params.deletedArtworkIds.has(artworkId)) return 0;
  if (params.pendingAssetSaves.size > 0) {
    await Promise.all(Array.from(params.pendingAssetSaves));
  }
  const tileChanges = await params.tilesPromise;
  if (params.deletedArtworkIds.has(artworkId)) return 0;
  const st = params.getOrInitState(artworkId);
  const isLegacyClearDefer = st.replayVersion < CURRENT_REPLAY_VERSION && canvasEmptyAtClear;
  const isLegacyDeferredUpgrade =
    Boolean(st.pendingLegacyClearUpgrade) &&
    st.replayVersion < CURRENT_REPLAY_VERSION &&
    !canvasEmptyAtClear &&
    allCmds.some(isVisualDrawingPersistCommand);
  if (isLegacyDeferredUpgrade) params.stack.resetInitialSnapshotToCurrent?.();
  const seq = isLegacyDeferredUpgrade
    ? 0
    : params.commandCursorDelta < 0
      ? Math.max(0, st.commandCursor + params.commandCursorDelta)
      : st.commandCursor;
  const appendCmds = allCmds.map((c, idx) => ({ seq: seq + idx, seed: 1337, cmd: c }));
  const nextCursor = seq + appendCmds.length;
  const nextReplayVersion = isLegacyDeferredUpgrade ? CURRENT_REPLAY_VERSION : st.replayVersion;
  const nextRev = st.revision + 1;
  const payload = {
    artworkId,
    revision: nextRev,
    commandCursor: nextCursor,
    replayVersion: nextReplayVersion,
    ...metaFields,
    ...(isLegacyClearDefer ? { hasReplayableMarks: false } : {}),
    ...buildLegacyClearResetOverrideOp(isLegacyDeferredUpgrade, metaFields),
    ...(isLegacyDeferredUpgrade || canResetLiveRefs ? { resetReferencedAssets: true } : {}),
    upserts: tileChanges.upserts,
    deletes: tileChanges.deletes,
    replaceAllTiles,
    truncateFromSeq: seq,
    appendCmd: appendCmds.length === 1 ? appendCmds[0] : undefined,
    appendCmds,
  };
  await commitWithQuotaRecoveryOp({
    commit: () => params.db.commitArtworkDelta(payload),
    onQuotaRecover: params.enforceQuotaCleanup,
    onFinalFailure: (_err, isQuota) => {
      params.needsFullTileResync.add(artworkId);
      if (isQuota) params.notifyStorageFull();
    },
  });
  params.needsFullTileResync.delete(artworkId);
  st.commandCursor = nextCursor;
  st.revision = nextRev;
  st.replayVersion = nextReplayVersion;
  if (isLegacyClearDefer) st.pendingLegacyClearUpgrade = true;
  if (isLegacyDeferredUpgrade) {
    st.baseRestoredCursor = 0;
    st.pendingLegacyClearUpgrade = false;
  }
  if (params.canScheduleSnapshot(params.startEpoch)) {
    params.scheduleSnapshotSave(artworkId, prefs);
  }
  return nextCursor;
}

export async function runFlushSnapshotNowOp(params: {
  artworkId: string;
  prefs: StudioPreferences;
  db: StudioDatabase;
  stack: CanvasStack;
  stateByArtwork: Map<string, ArtworkSessionState>;
  deletedArtworkIds: ReadonlySet<string>;
  epoch: number;
  getSnapshotEpoch: () => number;
  getOrInitState: (id: string) => ArtworkSessionState;
  collectReferencedAssets: () => string[];
  enqueuePersist: <T>(fn: () => Promise<T>) => Promise<T>;
}): Promise<void> {
  const { artworkId, prefs, epoch } = params;
  if (params.deletedArtworkIds.has(artworkId)) return;
  const originSrc = params.stack.getPersistSnapshotSource?.() ?? null;
  const snaps = originSrc
    ? await captureSnapshotBuffersFromOriginOp(params.stack, originSrc)
    : await params.stack.captureSnapshotBuffers();
  if (!snaps || epoch !== params.getSnapshotEpoch() || params.deletedArtworkIds.has(artworkId)) return;
  const dims = originSrc
    ? { width: originSrc.width, height: originSrc.height }
    : params.stack.getDimensions();
  const coloringLayout = originSrc
    ? originSrc.coloringLayout
    : (params.stack.getColoringPlacementLayout?.() ?? undefined);
  const args = {
    paperId: params.stack.getActivePaper(),
    layerCount: Math.max(MAX_PAINT_LAYERS_BY_TIER[prefs.tier], params.stack.getLayerCount()),
    coloringSheetId: params.stack.getActiveColoringPageId() ?? undefined,
    coloringLayout,
    dims,
    referencedAssetIds: params.collectReferencedAssets(),
  };
  await params.enqueuePersist(async () => {
    if (epoch !== params.getSnapshotEpoch() || params.deletedArtworkIds.has(artworkId)) return;
    if (!params.stateByArtwork.has(artworkId) && params.getOrInitState(artworkId).revision === 0) {
      // Allow initial unsaved snapshot if not tombstoned
    }
    await saveThumbnailOrSnapshotOp({
      db: params.db,
      artworkId,
      snaps,
      getState: () => params.getOrInitState(artworkId),
      ...args,
    });
  });
}
