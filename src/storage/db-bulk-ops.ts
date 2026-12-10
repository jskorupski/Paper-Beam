import { REPLAY_MAX_OPS } from '../core/constants';
import type {
  PatternAsset,
  StickerAsset,
  StoredArtworkMeta,
  StoredArtworkReplay,
  StoredTileRecord,
  StudioCommand,
  StudioPreferences,
} from '../core/types';
import { decodeStoredCommand, encodeStoredCommand, type StoredCommandEnvelope } from './db-command-codec';
import { type ArtworkFastBundle, artworkCommandRange, artworkTileRange } from './db-tile-ops';

interface ArtworkThumbnailRow {
  artworkId: string;
  thumbnailBytes: ArrayBuffer;
}

function emptyArrayBuffer(): ArrayBuffer {
  return new ArrayBuffer(0);
}

/**
 * Cascades deletion of expired soft-deleted artworks across tiles, commands, thumbnails, and
 * unreferenced hidden (`trayVisible: false`) custom stickers/patterns past a 30s grace window.
 */
export function runPurgeExpiredDeletedArtworksOp(
  db: IDBDatabase,
  olderThanMs: number,
  nextSeqByArtwork: Map<string, number>,
  protectedAssetIds?: ReadonlySet<string>
): Promise<number> {
  const cutoff = Date.now() - olderThanMs;
  const orphanGraceCutoff = Date.now() - 30_000;
  return new Promise((resolve, reject) => {
    let purged = 0;
    const tx = db.transaction(
      ['artworks', 'artwork_tiles', 'artwork_commands', 'artwork_thumbnails', 'stickers', 'patterns'],
      'readwrite'
    );
    const artStore = tx.objectStore('artworks');
    const tileStore = tx.objectStore('artwork_tiles');
    const cmdStore = tx.objectStore('artwork_commands');
    const thumbStore = tx.objectStore('artwork_thumbnails');
    const stkStore = tx.objectStore('stickers');
    const patStore = tx.objectStore('patterns');

    artStore.getAll().onsuccess = (ev) => {
      const rows = ((ev.target as IDBRequest).result as StoredArtworkMeta[] | undefined) ?? [];
      const keptRefs = new Set<string>(protectedAssetIds ?? []);
      for (const row of rows) {
        if (typeof row.deletedAt === 'number' && row.deletedAt < cutoff) {
          artStore.delete(row.id);
          tileStore.delete(artworkTileRange(row.id));
          cmdStore.delete(artworkCommandRange(row.id));
          thumbStore.delete(row.id);
          nextSeqByArtwork.delete(row.id);
          purged += 1;
        } else {
          for (const assetId of row.referencedAssetIds) keptRefs.add(assetId);
          if (row.coloringSheetId) keptRefs.add(row.coloringSheetId);
          if (row.initialColoringSheetId) keptRefs.add(row.initialColoringSheetId);
        }
      }
      if (purged > 0) {
        stkStore.getAll().onsuccess = (sEv) => {
          const stickers = ((sEv.target as IDBRequest).result as StickerAsset[] | undefined) ?? [];
          for (const s of stickers) {
            if (!s.trayVisible && !keptRefs.has(s.id) && s.createdAt < orphanGraceCutoff) {
              stkStore.delete(s.id);
            }
          }
        };
        patStore.getAll().onsuccess = (pEv) => {
          const patterns = ((pEv.target as IDBRequest).result as PatternAsset[] | undefined) ?? [];
          for (const p of patterns) {
            if (!p.trayVisible && !keptRefs.has(p.id) && p.createdAt < orphanGraceCutoff) {
              patStore.delete(p.id);
            }
          }
        };
      }
    };
    tx.oncomplete = () => resolve(purged);
    tx.onerror = () => reject(tx.error ?? new Error('purgeExpiredDeletedArtworks failed'));
    tx.onabort = () => reject(tx.error ?? new Error('purgeExpiredDeletedArtworks aborted'));
  });
}

/** Clones an artwork's metadata, tile bundle, thumbnail, and replay commands under a new ID. */
export function runDuplicateArtworkOp(params: {
  db: IDBDatabase;
  meta: StoredArtworkMeta;
  replay: StoredArtworkReplay | null;
  bundle: ArtworkFastBundle | null;
  nextSeqByArtwork: Map<string, number>;
}): Promise<string> {
  const { db, meta, replay, bundle, nextSeqByArtwork } = params;
  const newId = `art-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const now = Date.now();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      ['artworks', 'artwork_tiles', 'artwork_thumbnails', 'artwork_commands'],
      'readwrite'
    );
    const emptyBuf = emptyArrayBuffer();
    tx.objectStore('artworks').put({
      ...meta,
      id: newId,
      createdAt: now,
      updatedAt: now,
      deletedAt: undefined,
      commandCursor: replay ? replay.commands.length : 0,
      thumbnailBytes: emptyBuf,
      compositeBytes: emptyBuf,
    } satisfies StoredArtworkMeta);
    if (meta.thumbnailBytes.byteLength > 0) {
      tx.objectStore('artwork_thumbnails').put({
        artworkId: newId,
        thumbnailBytes: meta.thumbnailBytes,
      } satisfies ArtworkThumbnailRow);
    }
    if (bundle) {
      const tileStore = tx.objectStore('artwork_tiles');
      for (const tile of bundle.tiles) {
        tileStore.put({ ...tile, artworkId: newId } satisfies StoredTileRecord);
      }
    }
    if (replay) {
      const cmdStore = tx.objectStore('artwork_commands');
      for (let i = 0; i < replay.commands.length; i++) {
        cmdStore.put({
          artworkId: newId,
          seq: i,
          seed: replay.seed,
          cmd: encodeStoredCommand(replay.commands[i]),
        } satisfies StoredCommandEnvelope);
      }
      nextSeqByArtwork.set(newId, replay.commands.length);
    }
    tx.oncomplete = () => resolve(newId);
    tx.onerror = () => reject(tx.error ?? new Error('duplicateArtwork failed'));
    tx.onabort = () => reject(tx.error ?? new Error('duplicateArtwork aborted'));
  });
}

/** Reads all non-deleted artworks, joined thumbnails, active replay logs, and custom assets. */
export function runExportAllRecordsOp(db: IDBDatabase): Promise<{
  artworks: StoredArtworkMeta[];
  replays: StoredArtworkReplay[];
  stickers: StickerAsset[];
  patterns: PatternAsset[];
}> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      ['artworks', 'artwork_thumbnails', 'artwork_commands', 'stickers', 'patterns'],
      'readonly'
    );
    const aReq = tx.objectStore('artworks').getAll();
    const tReq = tx.objectStore('artwork_thumbnails').getAll();
    const cReq = tx.objectStore('artwork_commands').getAll();
    const sReq = tx.objectStore('stickers').getAll();
    const pReq = tx.objectStore('patterns').getAll();
    tx.oncomplete = () => {
      const thumbById = new Map<string, ArrayBuffer>();
      for (const tr of (tReq.result as ArtworkThumbnailRow[] | undefined) ?? []) {
        thumbById.set(tr.artworkId, tr.thumbnailBytes);
      }
      const artworks = ((aReq.result as StoredArtworkMeta[] | undefined) ?? [])
        .filter((a) => !a.deletedAt)
        .map((a) => ({
          ...a,
          thumbnailBytes: thumbById.get(a.id) ?? a.thumbnailBytes,
          compositeBytes: emptyArrayBuffer(),
        }));
      const cursorById = new Map<string, number>();
      for (const a of artworks) {
        cursorById.set(a.id, typeof a.commandCursor === 'number' ? a.commandCursor : Number.MAX_SAFE_INTEGER);
      }
      const grouped = new Map<string, { seed: number; commands: StudioCommand[] }>();
      const rows = ((cReq.result as StoredCommandEnvelope[] | undefined) ?? [])
        .filter((r) => {
          const limit = cursorById.get(r.artworkId);
          return limit !== undefined && r.seq < limit;
        })
        .sort((a, b) => a.seq - b.seq);
      for (const row of rows) {
        let entry = grouped.get(row.artworkId);
        if (!entry) {
          entry = { seed: row.seed, commands: [] };
          grouped.set(row.artworkId, entry);
        }
        entry.commands.push(decodeStoredCommand(row.cmd));
      }
      const replays: StoredArtworkReplay[] = [];
      for (const [artworkId, entry] of grouped) {
        replays.push({ artworkId, seed: entry.seed, commands: entry.commands });
      }
      resolve({
        artworks,
        replays,
        stickers: (sReq.result as StickerAsset[] | undefined) ?? [],
        patterns: (pReq.result as PatternAsset[] | undefined) ?? [],
      });
    };
    tx.onerror = () => reject(tx.error ?? new Error('exportAllRecords failed'));
    tx.onabort = () => reject(tx.error ?? new Error('exportAllRecords aborted'));
  });
}

/** Atomically swaps all artwork, asset, and preference stores from a verified backup payload. */
export function runReplaceAllRecordsAtomicOp(
  db: IDBDatabase,
  records: {
    artworks: StoredArtworkMeta[];
    replays: StoredArtworkReplay[];
    stickers: StickerAsset[];
    patterns: PatternAsset[];
    preferences?: StudioPreferences;
  },
  nextSeqByArtwork: Map<string, number>
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [
        'artworks',
        'artwork_tiles',
        'artwork_thumbnails',
        'artwork_commands',
        'coloring_cache',
        'stickers',
        'patterns',
        'preferences',
      ],
      'readwrite'
    );
    const artStore = tx.objectStore('artworks');
    const tileStore = tx.objectStore('artwork_tiles');
    const thumbStore = tx.objectStore('artwork_thumbnails');
    const cmdStore = tx.objectStore('artwork_commands');
    const colCacheStore = tx.objectStore('coloring_cache');
    const stkStore = tx.objectStore('stickers');
    const patStore = tx.objectStore('patterns');
    const prefStore = tx.objectStore('preferences');
    artStore.clear();
    tileStore.clear();
    thumbStore.clear();
    cmdStore.clear();
    colCacheStore.clear();
    stkStore.clear();
    patStore.clear();
    nextSeqByArtwork.clear();

    const replayCountByArtwork = new Map<string, number>();
    for (const r of records.replays) {
      const capped = Math.min(r.commands.length, REPLAY_MAX_OPS);
      replayCountByArtwork.set(r.artworkId, capped);
      for (let i = 0; i < capped; i++) {
        cmdStore.put({
          artworkId: r.artworkId,
          seq: i,
          seed: r.seed,
          cmd: encodeStoredCommand(r.commands[i]),
        } satisfies StoredCommandEnvelope);
      }
      nextSeqByArtwork.set(r.artworkId, capped);
    }

    const emptyBuf = emptyArrayBuffer();
    for (const a of records.artworks) {
      if (a.thumbnailBytes.byteLength > 0) {
        thumbStore.put({ artworkId: a.id, thumbnailBytes: a.thumbnailBytes } satisfies ArtworkThumbnailRow);
      }
      artStore.put({
        ...a,
        thumbnailBytes: emptyBuf,
        compositeBytes: emptyBuf,
        commandCursor: replayCountByArtwork.get(a.id) ?? a.commandCursor ?? 0,
        revision: 0,
      });
    }
    for (const s of records.stickers) stkStore.put(s);
    for (const p of records.patterns) patStore.put(p);
    if (records.preferences) prefStore.put({ key: 'prefs', value: records.preferences });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('replaceAllRecordsAtomic failed'));
    tx.onabort = () => reject(tx.error ?? new Error('replaceAllRecordsAtomic aborted'));
  });
}
