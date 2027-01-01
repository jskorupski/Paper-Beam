import { CURRENT_REPLAY_VERSION, REPLAY_MAX_OPS } from '../core/constants';
import type {
  ColoringPlacementLayout,
  LayerMetaSnapshot,
  PaperId,
  StickerInstance,
  StoredArtworkMeta,
  StoredTileRecord,
  StudioCommand,
} from '../core/types';
import type { TileCoord } from '../render/tile-store';
import { encodeStoredCommand, type StoredCommandEnvelope } from './db-command-codec';

export interface ArtworkFastBundle {
  meta: StoredArtworkMeta;
  tiles: StoredTileRecord[];
}

export interface CommitArtworkDeltaParams {
  artworkId: string;
  revision: number;
  commandCursor: number;
  width: number;
  height: number;
  layerCount: number;
  paperId: PaperId;
  coloringSheetId?: string;
  coloringLayout?: ColoringPlacementLayout;
  initialWidth?: number;
  initialHeight?: number;
  initialPaperId?: PaperId;
  initialColoringSheetId?: string | null;
  initialColoringLayout?: ColoringPlacementLayout;
  activeLayerIndex: number;
  layers: LayerMetaSnapshot[];
  lineArtVisible: boolean;
  stickers: StickerInstance[];
  referencedAssetIds: string[];
  hasReplayableMarks?: boolean;
  replayVersion?: number;
  upserts: StoredTileRecord[];
  deletes: TileCoord[];
  replaceAllTiles?: boolean;
  preserveUpdatedAt?: boolean;
  truncateFromSeq?: number;
  resetReferencedAssets?: boolean;
  appendCmd?: { seq: number; seed: number; cmd: StudioCommand };
  appendCmds?: Array<{ seq: number; seed: number; cmd: StudioCommand }>;
}

export interface CommitUndoDeltaParams {
  artworkId: string;
  revision: number;
  commandCursor: number;
  width: number;
  height: number;
  layerCount: number;
  paperId: PaperId;
  coloringSheetId?: string;
  coloringLayout?: ColoringPlacementLayout;
  initialWidth?: number;
  initialHeight?: number;
  initialPaperId?: PaperId;
  initialColoringSheetId?: string | null;
  initialColoringLayout?: ColoringPlacementLayout;
  activeLayerIndex: number;
  layers: LayerMetaSnapshot[];
  lineArtVisible: boolean;
  stickers: StickerInstance[];
  referencedAssetIds: string[];
  hasReplayableMarks?: boolean;
  replayVersion?: number;
  upserts: StoredTileRecord[];
  deletes: TileCoord[];
  replaceAllTiles?: boolean;
  preserveUpdatedAt?: boolean;
}

/** Inclusive composite key range matching all `256x256` tiles for `artworkId`. */
export function artworkTileRange(artworkId: string): IDBKeyRange {
  return IDBKeyRange.bound(
    [artworkId, 0, 0, 0],
    [artworkId, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]
  );
}

/** Composite key range covering persisted Movie Replay commands for `artworkId` from `startSeq`. */
export function artworkCommandRange(artworkId: string, startSeq = 0): IDBKeyRange {
  return IDBKeyRange.bound([artworkId, startSeq], [artworkId, Number.MAX_SAFE_INTEGER]);
}

function emptyArrayBuffer(): ArrayBuffer {
  return new ArrayBuffer(0);
}

/** Returns true when `err` is an IndexedDB/DOM `InvalidStateError` (e.g. closed Safari handle). */
export function isInvalidStateError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name?: unknown }).name === 'InvalidStateError'
  );
}

/**
 * Runs an IndexedDB transaction with unified `onabort`/`onerror` handling, synchronous setup
 * `try/catch` (calling `tx.abort()` so partial writes never commit), and `InvalidStateError`
 * callback notification so dead DB handles reopen cleanly.
 */
export function runIdbTx<T>(
  db: IDBDatabase,
  stores: string | readonly string[],
  mode: IDBTransactionMode,
  label: string,
  setup: (tx: IDBTransaction) => () => T,
  onInvalidState?: () => void
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(typeof stores === 'string' ? stores : [...stores], mode);
    } catch (err) {
      if (isInvalidStateError(err)) onInvalidState?.();
      reject(err);
      return;
    }

    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const succeed = (value: T) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    tx.onerror = () => fail(tx.error ?? new Error(`${label} failed`));
    tx.onabort = () => fail(tx.error ?? new Error(`${label} aborted`));

    let readResult: () => T;
    try {
      readResult = setup(tx);
    } catch (err) {
      try {
        tx.abort();
      } catch {
        // Ignore if transaction already finished or inactive
      }
      fail(err);
      return;
    }

    tx.oncomplete = () => {
      try {
        succeed(readResult());
      } catch (err) {
        fail(err);
      }
    };
  });
}

function applyDeltaMetaOnStore(
  artStore: IDBObjectStore,
  p: CommitArtworkDeltaParams | CommitUndoDeltaParams,
  isUndoDelta = false,
  onAllowed?: () => void
): void {
  const req = artStore.get(p.artworkId);
  req.onsuccess = () => {
    const existing = req.result as StoredArtworkMeta | undefined;
    if (existing?.deletedAt !== undefined) return;
    const now = Date.now();
    const emptyBuf = emptyArrayBuffer();
    const resetInitial = !existing || (!isUndoDelta && (existing.commandCursor ?? 0) === 0);
    const resetRefs =
      !existing || (!isUndoDelta && 'resetReferencedAssets' in p && Boolean(p.resetReferencedAssets));
    const mergedRefs = new Set<string>(resetRefs ? [] : (existing.referencedAssetIds ?? []));
    for (const ref of p.referencedAssetIds) mergedRefs.add(ref);
    if (p.coloringSheetId?.startsWith('custom-coloring-')) mergedRefs.add(p.coloringSheetId);
    if (p.initialColoringSheetId?.startsWith('custom-coloring-')) {
      mergedRefs.add(p.initialColoringSheetId);
    }
    const next: StoredArtworkMeta = {
      id: p.artworkId,
      createdAt: existing?.createdAt ?? now,
      updatedAt: p.preserveUpdatedAt && existing?.updatedAt ? existing.updatedAt : now,
      width: p.width,
      height: p.height,
      layerCount: p.layerCount,
      paperId: p.paperId,
      coloringSheetId: p.coloringSheetId,
      coloringLayout: p.coloringLayout,
      initialWidth: resetInitial ? p.initialWidth : (existing.initialWidth ?? p.initialWidth),
      initialHeight: resetInitial ? p.initialHeight : (existing.initialHeight ?? p.initialHeight),
      initialPaperId: resetInitial ? p.initialPaperId : (existing.initialPaperId ?? p.initialPaperId),
      initialColoringSheetId: resetInitial
        ? p.initialColoringSheetId
        : existing.initialColoringSheetId !== undefined
          ? existing.initialColoringSheetId
          : p.initialColoringSheetId,
      initialColoringLayout: resetInitial
        ? p.initialColoringLayout
        : (existing.initialColoringLayout ?? p.initialColoringLayout),
      deletedAt: undefined,
      referencedAssetIds: Array.from(mergedRefs),
      thumbnailBytes: emptyBuf,
      compositeBytes: emptyBuf,
      activeLayerIndex: p.activeLayerIndex,
      layers: p.layers.map((l) => ({ ...l })),
      lineArtVisible: p.lineArtVisible,
      stickers: p.stickers.map((s) => ({ ...s })),
      commandCursor: p.commandCursor,
      hasReplayableMarks:
        p.commandCursor > REPLAY_MAX_OPS ? false : (p.hasReplayableMarks ?? existing?.hasReplayableMarks),
      replayVersion: p.replayVersion ?? (existing ? existing.replayVersion : CURRENT_REPLAY_VERSION),
      revision: p.revision,
      thumbnailRevision: existing?.thumbnailRevision ?? 0,
    };
    artStore.put(next);
    onAllowed?.();
  };
}

function applyTileChangesOnStore(
  tileStore: IDBObjectStore,
  artworkId: string,
  upserts: readonly StoredTileRecord[],
  deletes: readonly TileCoord[],
  replaceAllTiles?: boolean
): void {
  if (replaceAllTiles) {
    tileStore.delete(artworkTileRange(artworkId));
  } else {
    for (const d of deletes) {
      tileStore.delete([artworkId, d.layer, d.tx, d.ty]);
    }
  }
  for (const tile of upserts) {
    tileStore.put(tile);
  }
}

/** Fetches lightweight artwork metadata and its sparse tile records without scanning commands. */
export function runGetArtworkFastBundleOp(
  db: IDBDatabase,
  artworkId: string,
  onInvalidState?: () => void
): Promise<ArtworkFastBundle | null> {
  return runIdbTx(
    db,
    ['artworks', 'artwork_tiles', 'artwork_commands'],
    'readonly',
    'getArtworkFastBundle',
    (tx) => {
      const aReq = tx.objectStore('artworks').get(artworkId);
      const tReq = tx.objectStore('artwork_tiles').getAll(artworkTileRange(artworkId));
      let recoveredCursor: number | undefined;
      aReq.onsuccess = () => {
        const meta = aReq.result as StoredArtworkMeta | undefined;
        if (meta && !meta.deletedAt && typeof meta.commandCursor !== 'number') {
          const cReq = tx.objectStore('artwork_commands').openCursor(artworkCommandRange(artworkId), 'prev');
          cReq.onsuccess = () => {
            const cur = cReq.result;
            recoveredCursor = cur ? (cur.value as StoredCommandEnvelope).seq + 1 : 0;
          };
        }
      };
      return () => {
        const meta = aReq.result as StoredArtworkMeta | undefined;
        if (!meta || meta.deletedAt) return null;
        const tiles = (tReq.result as StoredTileRecord[] | undefined) ?? [];
        return {
          meta: {
            ...meta,
            commandCursor: recoveredCursor !== undefined ? recoveredCursor : meta.commandCursor,
            compositeBytes: emptyArrayBuffer(),
          },
          tiles,
        };
      };
    },
    onInvalidState
  );
}

/** Commits metadata, dirty tile deltas, optional redo truncation, and replay commands atomically. */
export async function runCommitArtworkDeltaOp(
  db: IDBDatabase,
  p: CommitArtworkDeltaParams,
  nextSeqByArtwork: Map<string, number>,
  onInvalidState?: () => void
): Promise<void> {
  const batch = p.appendCmds ?? (p.appendCmd ? [p.appendCmd] : []);
  const encodedEnvelopes: StoredCommandEnvelope[] = [];
  for (const item of batch) {
    if (item.seq < REPLAY_MAX_OPS) {
      encodedEnvelopes.push({
        artworkId: p.artworkId,
        seq: item.seq,
        seed: item.seed,
        cmd: encodeStoredCommand(item.cmd),
      });
    }
  }
  return runIdbTx(
    db,
    ['artworks', 'artwork_tiles', 'artwork_commands'],
    'readwrite',
    'commitArtworkDelta',
    (tx) => {
      const artStore = tx.objectStore('artworks');
      const tileStore = tx.objectStore('artwork_tiles');
      const cmdStore = tx.objectStore('artwork_commands');

      let nextSeq = p.commandCursor;
      let committed = false;
      applyDeltaMetaOnStore(artStore, p, false, () => {
        committed = true;
        applyTileChangesOnStore(tileStore, p.artworkId, p.upserts, p.deletes, p.replaceAllTiles);
        if (typeof p.truncateFromSeq === 'number' && p.truncateFromSeq >= 0) {
          cmdStore.delete(artworkCommandRange(p.artworkId, p.truncateFromSeq));
          nextSeq = p.truncateFromSeq;
        }
        for (const env of encodedEnvelopes) {
          cmdStore.put(env);
          nextSeq = Math.max(nextSeq, env.seq + 1);
        }
      });

      return () => {
        if (committed) nextSeqByArtwork.set(p.artworkId, nextSeq);
      };
    },
    onInvalidState
  );
}

/** Writes Undo/Redo scene metadata and tile deltas atomically without rewriting command logs. */
export function runCommitUndoDeltaOp(
  db: IDBDatabase,
  p: CommitUndoDeltaParams,
  onInvalidState?: () => void
): Promise<void> {
  return runIdbTx(
    db,
    ['artworks', 'artwork_tiles'],
    'readwrite',
    'commitUndoDelta',
    (tx) => {
      const tileStore = tx.objectStore('artwork_tiles');
      applyDeltaMetaOnStore(tx.objectStore('artworks'), p, true, () => {
        applyTileChangesOnStore(tileStore, p.artworkId, p.upserts, p.deletes, p.replaceAllTiles);
      });
      return () => undefined;
    },
    onInvalidState
  );
}

/** Returns the most recently updated non-deleted artwork matching `pageId`, or null. */
export function runFindArtworkByColoringSheetIdOp(
  db: IDBDatabase,
  pageId: string,
  onInvalidState?: () => void
): Promise<StoredArtworkMeta | null> {
  return runIdbTx(
    db,
    'artworks',
    'readonly',
    'findArtworkByColoringSheetId',
    (tx) => {
      const idx = tx.objectStore('artworks').index('coloringSheetId');
      const req = idx.getAll(pageId);
      return () => {
        const rows = ((req.result as StoredArtworkMeta[] | undefined) ?? []).filter((r) => !r.deletedAt);
        if (rows.length === 0) return null;
        rows.sort((a, b) => b.updatedAt - a.updatedAt);
        return { ...rows[0], compositeBytes: emptyArrayBuffer() };
      };
    },
    onInvalidState
  );
}
