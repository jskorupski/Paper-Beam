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
  replayVersion?: number;
  upserts: StoredTileRecord[];
  deletes: TileCoord[];
  replaceAllTiles?: boolean;
  truncateFromSeq?: number;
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
  replayVersion?: number;
  upserts: StoredTileRecord[];
  deletes: TileCoord[];
  replaceAllTiles?: boolean;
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

function applyDeltaMetaOnStore(
  artStore: IDBObjectStore,
  p: CommitArtworkDeltaParams | CommitUndoDeltaParams
): void {
  const req = artStore.get(p.artworkId);
  req.onsuccess = () => {
    const existing = req.result as StoredArtworkMeta | undefined;
    const now = Date.now();
    const emptyBuf = emptyArrayBuffer();
    const mergedRefs = new Set<string>(existing?.referencedAssetIds ?? []);
    for (const ref of p.referencedAssetIds) mergedRefs.add(ref);
    if (p.coloringSheetId?.startsWith('custom-coloring-')) mergedRefs.add(p.coloringSheetId);
    if (p.initialColoringSheetId?.startsWith('custom-coloring-')) {
      mergedRefs.add(p.initialColoringSheetId);
    }
    const next: StoredArtworkMeta = {
      id: p.artworkId,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      width: p.width,
      height: p.height,
      layerCount: p.layerCount,
      paperId: p.paperId,
      coloringSheetId: p.coloringSheetId,
      coloringLayout: p.coloringLayout,
      initialWidth: existing?.initialWidth ?? p.initialWidth,
      initialHeight: existing?.initialHeight ?? p.initialHeight,
      initialPaperId: existing?.initialPaperId ?? p.initialPaperId,
      initialColoringSheetId:
        existing && existing.initialColoringSheetId !== undefined
          ? existing.initialColoringSheetId
          : p.initialColoringSheetId,
      initialColoringLayout: existing?.initialColoringLayout ?? p.initialColoringLayout,
      deletedAt: undefined,
      referencedAssetIds: Array.from(mergedRefs),
      thumbnailBytes: emptyBuf,
      compositeBytes: emptyBuf,
      activeLayerIndex: p.activeLayerIndex,
      layers: p.layers.map((l) => ({ ...l })),
      lineArtVisible: p.lineArtVisible,
      stickers: p.stickers.map((s) => ({ ...s })),
      commandCursor: p.commandCursor,
      replayVersion: p.replayVersion ?? (existing ? existing.replayVersion : CURRENT_REPLAY_VERSION),
      revision: p.revision,
      thumbnailRevision: existing?.thumbnailRevision ?? 0,
    };
    artStore.put(next);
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
  artworkId: string
): Promise<ArtworkFastBundle | null> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['artworks', 'artwork_tiles', 'artwork_commands'], 'readonly');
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
    tx.oncomplete = () => {
      const meta = aReq.result as StoredArtworkMeta | undefined;
      if (!meta || meta.deletedAt) {
        resolve(null);
        return;
      }
      const tiles = (tReq.result as StoredTileRecord[] | undefined) ?? [];
      resolve({
        meta: {
          ...meta,
          commandCursor: recoveredCursor !== undefined ? recoveredCursor : meta.commandCursor,
          compositeBytes: emptyArrayBuffer(),
        },
        tiles,
      });
    };
    tx.onerror = () => reject(tx.error ?? new Error('getArtworkFastBundle failed'));
    tx.onabort = () => reject(tx.error ?? new Error('getArtworkFastBundle aborted'));
  });
}

/** Commits metadata, dirty tile deltas, optional redo truncation, and one replay command atomically. */
export function runCommitArtworkDeltaOp(
  db: IDBDatabase,
  p: CommitArtworkDeltaParams,
  nextSeqByArtwork: Map<string, number>
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['artworks', 'artwork_tiles', 'artwork_commands'], 'readwrite');
    const artStore = tx.objectStore('artworks');
    const tileStore = tx.objectStore('artwork_tiles');
    const cmdStore = tx.objectStore('artwork_commands');

    applyDeltaMetaOnStore(artStore, p);
    applyTileChangesOnStore(tileStore, p.artworkId, p.upserts, p.deletes, p.replaceAllTiles);

    let nextSeq = p.commandCursor;
    if (typeof p.truncateFromSeq === 'number' && p.truncateFromSeq >= 0) {
      cmdStore.delete(artworkCommandRange(p.artworkId, p.truncateFromSeq));
      nextSeq = p.truncateFromSeq;
    }
    const batch = p.appendCmds ?? (p.appendCmd ? [p.appendCmd] : []);
    for (const item of batch) {
      if (item.seq < REPLAY_MAX_OPS) {
        cmdStore.put({
          artworkId: p.artworkId,
          seq: item.seq,
          seed: item.seed,
          cmd: encodeStoredCommand(item.cmd),
        } satisfies StoredCommandEnvelope);
        nextSeq = Math.max(nextSeq, item.seq + 1);
      }
    }

    tx.oncomplete = () => {
      nextSeqByArtwork.set(p.artworkId, nextSeq);
      resolve();
    };
    tx.onerror = () => reject(tx.error ?? new Error('commitArtworkDelta failed'));
    tx.onabort = () => reject(tx.error ?? new Error('commitArtworkDelta aborted'));
  });
}

/** Writes Undo/Redo scene metadata and tile deltas atomically without rewriting command logs. */
export function runCommitUndoDeltaOp(db: IDBDatabase, p: CommitUndoDeltaParams): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['artworks', 'artwork_tiles'], 'readwrite');
    applyDeltaMetaOnStore(tx.objectStore('artworks'), p);
    applyTileChangesOnStore(
      tx.objectStore('artwork_tiles'),
      p.artworkId,
      p.upserts,
      p.deletes,
      p.replaceAllTiles
    );
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('commitUndoDelta failed'));
    tx.onabort = () => reject(tx.error ?? new Error('commitUndoDelta aborted'));
  });
}

/** Returns the most recently updated non-deleted artwork matching `pageId`, or null. */
export function runFindArtworkByColoringSheetIdOp(
  db: IDBDatabase,
  pageId: string
): Promise<StoredArtworkMeta | null> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('artworks', 'readonly');
    const idx = tx.objectStore('artworks').index('coloringSheetId');
    const req = idx.getAll(pageId);
    req.onsuccess = () => {
      const rows = ((req.result as StoredArtworkMeta[] | undefined) ?? []).filter((r) => !r.deletedAt);
      if (rows.length === 0) {
        resolve(null);
        return;
      }
      rows.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve({ ...rows[0], compositeBytes: emptyArrayBuffer() });
    };
    req.onerror = () => reject(req.error ?? new Error('findArtworkByColoringSheetId failed'));
    tx.onabort = () => reject(tx.error ?? new Error('findArtworkByColoringSheetId aborted'));
  });
}
