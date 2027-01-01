import type { PatternAsset, StickerAsset, StudioCommand, StudioPreferences, TileCoord } from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import type { WarmNotebookCache } from '../render/tile-store';
import type { StudioDatabase } from '../storage/studio-db';
import { collectCustomAssetIds, hydrateAssetsForIdsOp, isCustomAssetRef } from './artwork-asset-refs';
import {
  type ArtworkSessionState,
  type CapturedScenePersistMeta,
  commitWithQuotaRecoveryOp,
} from './artwork-session-ops';

export interface PendingUndoEntry {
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

export function registerStickerOrColoringOp(stack: CanvasStack, asset: StickerAsset): void {
  if (asset.id.startsWith('custom-coloring-')) {
    stack.registerCustomColoringAsset(asset);
  } else {
    stack.registerCustomSticker(asset);
  }
}

export async function hydrateCustomAssetsOp(params: {
  db: StudioDatabase;
  stack: CanvasStack;
  customPatternsById: Map<string, PatternAsset>;
}): Promise<boolean> {
  try {
    const [stickers, patterns] = await Promise.all([
      params.db.listVisibleStickers(),
      params.db.listVisiblePatterns(),
    ]);
    for (const s of stickers) registerStickerOrColoringOp(params.stack, s);
    for (const p of patterns) {
      params.customPatternsById.set(p.id, p);
      params.stack.registerCustomPattern?.(p);
    }
    if (stickers.length > 0 && params.stack.stickers.getInstances().length > 0) params.stack.redraw();
    return true;
  } catch {
    return false;
  }
}

export async function hydrateAssetsForCommandsOp(params: {
  db: StudioDatabase;
  stack: CanvasStack;
  customPatternsById: Map<string, PatternAsset>;
  commands: readonly StudioCommand[];
  coloringSheetId?: string | null;
  referencedAssetIds?: readonly string[];
  initialColoringSheetId?: string | null;
}): Promise<void> {
  const { stickerIds, patternIds } = collectCustomAssetIds({
    commands: params.commands,
    coloringSheetId: params.coloringSheetId,
    initialColoringSheetId: params.initialColoringSheetId,
    referencedAssetIds: params.referencedAssetIds,
  });
  const combined = new Set<string>([...stickerIds, ...patternIds]);
  await hydrateAssetsForIdsOp({
    db: params.db,
    stack: params.stack,
    customPatternsById: params.customPatternsById,
    registerStickerOrColoring: (asset) => registerStickerOrColoringOp(params.stack, asset),
    coloringSheetId: params.coloringSheetId,
    referencedAssetIds: Array.from(combined),
    initialColoringSheetId: params.initialColoringSheetId,
  });
}

export function collectReferencedAssetsOp(
  stack: CanvasStack,
  initialColoringSheetId: string | null,
  cmds?: readonly StudioCommand[]
): string[] {
  const refs = new Set<string>();
  for (const inst of stack.stickers.getInstances()) {
    if (isCustomAssetRef(inst.assetId)) refs.add(inst.assetId);
  }
  const hist = stack.history?.getAllCommands?.() ?? stack.history?.getActiveCommands?.() ?? [];
  const { stickerIds, patternIds } = collectCustomAssetIds({
    commands: cmds?.length ? [...hist, ...cmds] : hist,
    coloringSheetId: stack.getActiveColoringPageId(),
    initialColoringSheetId,
  });
  for (const id of [...stickerIds, ...patternIds]) refs.add(id);
  return Array.from(refs);
}

export interface PersistUndoRedoHost {
  db: StudioDatabase;
  stack: CanvasStack;
  warmCache: WarmNotebookCache;
  deletedArtworkIds: ReadonlySet<string>;
  needsFullTileResync: Set<string>;
  pendingAssetSaves: ReadonlySet<Promise<unknown>>;
  pendingUndoQueue: Map<string, PendingUndoEntry>;
  getSnapshotEpoch: () => number;
  isFlushing: () => boolean;
  clearPendingUndo: (artworkId: string, cancel: boolean) => void;
  getArtworkCommandCursor: (artworkId: string) => number;
  getOrInitState: (artworkId: string) => ArtworkSessionState;
  captureScenePersistMeta: (
    prefs: StudioPreferences,
    cmds?: readonly StudioCommand[],
    src?: ReturnType<NonNullable<CanvasStack['getPersistSnapshotSource']>>
  ) => CapturedScenePersistMeta;
  captureTilesForDelta: (
    artworkId: string,
    dirtyCoords: readonly TileCoord[],
    replaceAllTiles: boolean,
    dims: { width: number; height: number },
    src?: ReturnType<NonNullable<CanvasStack['getPersistSnapshotSource']>>
  ) => Promise<{
    upserts: Awaited<ReturnType<CanvasStack['captureAllPersistTiles']>>;
    deletes: TileCoord[];
  }>;
  enqueuePersist: <T>(fn: () => Promise<T>) => Promise<T>;
  enforceStorageQuotaGuard: (force: boolean) => Promise<void>;
  notifyStorageFull: () => void;
  scheduleSnapshotSave: (artworkId: string, prefs: StudioPreferences) => void;
}

export function persistUndoRedoOrReorderOp(
  h: PersistUndoRedoHost,
  artworkId: string,
  prefs: StudioPreferences
): Promise<number> {
  const src = h.stack.getPersistSnapshotSource?.() ?? null;
  const delta = h.stack.consumeLastMutationDelta();
  h.warmCache.invalidate(artworkId);
  const prepend = delta.prependCommands ?? [];
  const startEpoch = h.getSnapshotEpoch();
  const needsResync = h.needsFullTileResync.has(artworkId);

  if (!src?.captureTiles && prepend.length === 0) {
    const pending = h.pendingUndoQueue.get(artworkId);
    if (pending) {
      pending.replaceAllTiles = pending.replaceAllTiles || delta.replaceAllTiles || needsResync;
      pending.cursorDelta += delta.commandCursorDelta;
      pending.prefs = prefs;
      pending.startEpoch = startEpoch;
      for (const t of delta.dirtyPersistTiles) pending.dirtyTiles.set(`${t.layer}:${t.tx}:${t.ty}`, t);
      pending.metaFields = h.captureScenePersistMeta(prefs);
      pending.tilesPromise = h.captureTilesForDelta(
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
    const metaFields = h.captureScenePersistMeta(prefs);
    const tilesPromise = h.captureTilesForDelta(artworkId, [...dirtyTiles.values()], replaceAll, metaFields);
    const entry: PendingUndoEntry = {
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
    entry.promise = h.enqueuePersist(async () => {
      if (h.pendingUndoQueue.get(artworkId) === entry) h.pendingUndoQueue.delete(artworkId);
      if (entry.cancelled || h.deletedArtworkIds.has(artworkId)) {
        return h.getArtworkCommandCursor(artworkId);
      }
      if (h.pendingAssetSaves.size > 0) await Promise.all(Array.from(h.pendingAssetSaves));
      const tileChanges = await entry.tilesPromise;
      if (entry.cancelled || h.deletedArtworkIds.has(artworkId)) {
        return h.getArtworkCommandCursor(artworkId);
      }
      const st = h.getOrInitState(artworkId);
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
        commit: () => h.db.commitUndoDelta(meta),
        onQuotaRecover: () => h.enforceStorageQuotaGuard(true),
        onFinalFailure: (_err, isQuota) => {
          h.needsFullTileResync.add(artworkId);
          if (isQuota) h.notifyStorageFull();
        },
      });
      h.needsFullTileResync.delete(artworkId);
      st.commandCursor = nextCursor;
      st.revision = nextRev;
      st.pendingLegacyClearUpgrade = false;
      if (!h.isFlushing() && h.getSnapshotEpoch() === entry.startEpoch) {
        h.scheduleSnapshotSave(artworkId, entry.prefs);
      }
      return nextCursor;
    });
    h.pendingUndoQueue.set(artworkId, entry);
    return entry.promise;
  }

  h.clearPendingUndo(artworkId, false);
  const replaceAll = delta.replaceAllTiles || needsResync;
  const metaFields = h.captureScenePersistMeta(prefs, prepend, src);
  const tilesPromise = h.captureTilesForDelta(
    artworkId,
    delta.dirtyPersistTiles,
    replaceAll,
    metaFields,
    src
  );
  return h.enqueuePersist(async () => {
    if (h.deletedArtworkIds.has(artworkId)) return 0;
    if (h.pendingAssetSaves.size > 0) await Promise.all(Array.from(h.pendingAssetSaves));
    const tileChanges = await tilesPromise;
    if (h.deletedArtworkIds.has(artworkId)) return 0;
    const st = h.getOrInitState(artworkId);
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
            h.db.commitArtworkDelta({
              ...baseMeta,
              truncateFromSeq: seq,
              appendCmds: prepend.map((c, idx) => ({ seq: seq + idx, seed: 1337, cmd: c })),
            })
        : () => h.db.commitUndoDelta(baseMeta);
    await commitWithQuotaRecoveryOp({
      commit,
      onQuotaRecover: () => h.enforceStorageQuotaGuard(true),
      onFinalFailure: (_err, isQuota) => {
        h.needsFullTileResync.add(artworkId);
        if (isQuota) h.notifyStorageFull();
      },
    });
    h.needsFullTileResync.delete(artworkId);
    st.commandCursor = nextCursor;
    st.revision = nextRev;
    st.pendingLegacyClearUpgrade = false;
    if (!h.isFlushing() && h.getSnapshotEpoch() === startEpoch) {
      h.scheduleSnapshotSave(artworkId, prefs);
    }
    return nextCursor;
  });
}
