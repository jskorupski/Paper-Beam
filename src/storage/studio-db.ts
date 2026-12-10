import {
  COLORING_CACHE_MAX_ENTRIES,
  CURRENT_REPLAY_VERSION,
  IDB_NAME,
  IDB_VERSION,
  REPLAY_MAX_OPS,
} from '../core/constants';
import type {
  CompiledColoringCacheRow,
  PaperId,
  PatternAsset,
  StickerAsset,
  StoredArtworkMeta,
  StoredArtworkReplay,
  StudioCommand,
  StudioPreferences,
} from '../core/types';
import {
  runDuplicateArtworkOp,
  runExportAllRecordsOp,
  runPurgeExpiredDeletedArtworksOp,
  runReplaceAllRecordsAtomicOp,
} from './db-bulk-ops';
import { decodeStoredCommand, encodeStoredCommand, type StoredCommandEnvelope } from './db-command-codec';
import {
  type ArtworkFastBundle,
  artworkCommandRange,
  type CommitArtworkDeltaParams,
  type CommitUndoDeltaParams,
  runCommitArtworkDeltaOp,
  runCommitUndoDeltaOp,
  runFindArtworkByColoringSheetIdOp,
  runGetArtworkFastBundleOp,
} from './db-tile-ops';

export type { ArtworkFastBundle, CommitArtworkDeltaParams, CommitUndoDeltaParams };

interface ArtworkThumbnailRow {
  artworkId: string;
  thumbnailBytes: ArrayBuffer;
}

function emptyArrayBuffer(): ArrayBuffer {
  return new ArrayBuffer(0);
}

/**
 * Pure helper selecting stale `coloring_cache` keys to evict once count exceeds `maxEntries`.
 */
export function selectEvictedColoringCacheKeys(
  rows: readonly { pageKey: string; lastUsedAt?: number }[],
  keepKey: string,
  maxEntries = COLORING_CACHE_MAX_ENTRIES
): string[] {
  if (rows.length <= maxEntries) return [];
  const candidates = rows
    .filter((r) => r.pageKey !== keepKey)
    .sort((a, b) => (a.lastUsedAt ?? 0) - (b.lastUsedAt ?? 0));
  const excess = rows.length - maxEntries;
  return candidates.slice(0, excess).map((r) => r.pageKey);
}

/**
 * Safari-safe IndexedDB v3 persistence layer (`DrawingStudioDB`, `SAVE-COMPAT-01`).
 * Persists `256x256` raster tiles (`artwork_tiles`) + document headers (`artworks`) for
 * `O(1)` cold boot & instant Draw<->Color switching, with lazy dab-by-dab Movie Replay
 * logs (`artwork_commands` capped at `REPLAY_MAX_OPS`) and compiled coloring cache.
 */
export class StudioDatabase {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private nextSeqByArtwork = new Map<string, number>();

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const existingName of Array.from(db.objectStoreNames)) {
          db.deleteObjectStore(existingName);
        }
        const artStore = db.createObjectStore('artworks', { keyPath: 'id' });
        artStore.createIndex('updatedAt', 'updatedAt', { unique: false });
        artStore.createIndex('coloringSheetId', 'coloringSheetId', { unique: false });

        db.createObjectStore('artwork_tiles', { keyPath: ['artworkId', 'layer', 'tx', 'ty'] });
        db.createObjectStore('artwork_commands', { keyPath: ['artworkId', 'seq'] });
        db.createObjectStore('artwork_thumbnails', { keyPath: 'artworkId' });
        db.createObjectStore('coloring_cache', { keyPath: 'pageKey' });

        const sStore = db.createObjectStore('stickers', { keyPath: 'id' });
        sStore.createIndex('createdAt', 'createdAt', { unique: false });

        const pStore = db.createObjectStore('patterns', { keyPath: 'id' });
        pStore.createIndex('createdAt', 'createdAt', { unique: false });

        db.createObjectStore('preferences', { keyPath: 'key' });
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        db.onclose = () => {
          this.dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        this.dbPromise = null;
        reject(req.error ?? new Error('IndexedDB open failed'));
      };
      req.onblocked = () => {
        this.dbPromise = null;
        reject(new Error('IndexedDB open blocked'));
      };
    });
    return this.dbPromise;
  }

  async getArtworkFastBundle(artworkId: string): Promise<ArtworkFastBundle | null> {
    const db = await this.open();
    return runGetArtworkFastBundleOp(db, artworkId);
  }

  async commitArtworkDelta(params: CommitArtworkDeltaParams): Promise<void> {
    const db = await this.open();
    return runCommitArtworkDeltaOp(db, params, this.nextSeqByArtwork);
  }

  async commitUndoDelta(params: CommitUndoDeltaParams): Promise<void> {
    const db = await this.open();
    return runCommitUndoDeltaOp(db, params);
  }

  async findArtworkByColoringSheetId(pageId: string): Promise<StoredArtworkMeta | null> {
    const db = await this.open();
    return runFindArtworkByColoringSheetIdOp(db, pageId);
  }

  async getCompiledColoringPage(pageKey: string): Promise<CompiledColoringCacheRow | null> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('coloring_cache', 'readonly');
      const req = tx.objectStore('coloring_cache').get(pageKey);
      req.onsuccess = () => resolve((req.result as CompiledColoringCacheRow | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('getCompiledColoringPage failed'));
    });
  }

  async putCompiledColoringPage(row: CompiledColoringCacheRow): Promise<void> {
    const db = await this.open();
    const stamped: CompiledColoringCacheRow = {
      ...row,
      lastUsedAt: row.lastUsedAt ?? Date.now(),
    };
    return new Promise((resolve, reject) => {
      const tx = db.transaction('coloring_cache', 'readwrite');
      const store = tx.objectStore('coloring_cache');
      store.put(stamped);
      const allReq = store.getAll();
      allReq.onsuccess = () => {
        const all = (allReq.result as CompiledColoringCacheRow[] | undefined) ?? [];
        for (const evictKey of selectEvictedColoringCacheKeys(all, stamped.pageKey)) {
          store.delete(evictKey);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('putCompiledColoringPage failed'));
    });
  }

  async saveArtworkThumbnail(
    artworkId: string,
    thumbnailBytes: ArrayBuffer,
    thumbnailRevision: number
  ): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['artworks', 'artwork_thumbnails'], 'readwrite');
      tx.objectStore('artwork_thumbnails').put({
        artworkId,
        thumbnailBytes,
      } satisfies ArtworkThumbnailRow);
      const artStore = tx.objectStore('artworks');
      const req = artStore.get(artworkId);
      req.onsuccess = () => {
        const existing = req.result as StoredArtworkMeta | undefined;
        if (existing) {
          existing.thumbnailRevision = thumbnailRevision;
          artStore.put(existing);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('saveArtworkThumbnail failed'));
      tx.onabort = () => reject(tx.error ?? new Error('saveArtworkThumbnail aborted'));
    });
  }

  async appendReplayCommand(
    artworkId: string,
    cmd: StudioCommand,
    seed: number,
    metaSeed: {
      width: number;
      height: number;
      layerCount: number;
      paperId: PaperId;
      coloringSheetId?: string;
      coloringLayout?: StoredArtworkMeta['coloringLayout'];
    }
  ): Promise<number> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['artwork_commands', 'artworks'], 'readwrite');
      const cmdStore = tx.objectStore('artwork_commands');
      const artStore = tx.objectStore('artworks');
      let count = 1;

      const writeAtSeq = (seq: number) => {
        count = seq + 1;
        this.nextSeqByArtwork.set(artworkId, count);
        if (seq < REPLAY_MAX_OPS) {
          cmdStore.put({
            artworkId,
            seq,
            seed,
            cmd: encodeStoredCommand(cmd),
          } satisfies StoredCommandEnvelope);
        }
      };

      const cachedSeq = this.nextSeqByArtwork.get(artworkId);
      if (cachedSeq !== undefined) {
        writeAtSeq(cachedSeq);
      } else {
        const curReq = cmdStore.openCursor(artworkCommandRange(artworkId), 'prev');
        curReq.onsuccess = () => {
          const cursor = curReq.result;
          writeAtSeq(cursor ? (cursor.value as StoredCommandEnvelope).seq + 1 : 0);
        };
      }

      const artReq = artStore.get(artworkId);
      artReq.onsuccess = () => {
        const existing = artReq.result as StoredArtworkMeta | undefined;
        const now = Date.now();
        const emptyBuf = emptyArrayBuffer();
        artStore.put({
          id: artworkId,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
          width: metaSeed.width,
          height: metaSeed.height,
          layerCount: metaSeed.layerCount,
          paperId: metaSeed.paperId,
          coloringSheetId: metaSeed.coloringSheetId ?? existing?.coloringSheetId,
          coloringLayout: metaSeed.coloringLayout ?? existing?.coloringLayout,
          referencedAssetIds: existing?.referencedAssetIds ?? [],
          thumbnailBytes: emptyBuf,
          compositeBytes: emptyBuf,
          commandCursor: count,
          replayVersion: existing ? existing.replayVersion : CURRENT_REPLAY_VERSION,
          revision: (existing?.revision ?? 0) + 1,
          thumbnailRevision: existing?.thumbnailRevision ?? 0,
        } satisfies StoredArtworkMeta);
      };

      tx.oncomplete = () => resolve(count);
      tx.onerror = () => reject(tx.error ?? new Error('appendReplayCommand failed'));
    });
  }

  async saveReplayCommands(
    artworkId: string,
    commands: readonly StudioCommand[],
    seed: number,
    metaSeed: {
      width: number;
      height: number;
      layerCount: number;
      paperId: PaperId;
      coloringSheetId?: string;
      coloringLayout?: StoredArtworkMeta['coloringLayout'];
    }
  ): Promise<number> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['artwork_commands', 'artworks'], 'readwrite');
      const cmdStore = tx.objectStore('artwork_commands');
      const artStore = tx.objectStore('artworks');
      const capped = Math.min(commands.length, REPLAY_MAX_OPS);

      cmdStore.delete(artworkCommandRange(artworkId));
      for (let i = 0; i < capped; i++) {
        cmdStore.put({
          artworkId,
          seq: i,
          seed,
          cmd: encodeStoredCommand(commands[i]),
        } satisfies StoredCommandEnvelope);
      }
      this.nextSeqByArtwork.set(artworkId, capped);

      const artReq = artStore.get(artworkId);
      artReq.onsuccess = () => {
        const existing = artReq.result as StoredArtworkMeta | undefined;
        const now = Date.now();
        const emptyBuf = emptyArrayBuffer();
        artStore.put({
          id: artworkId,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
          width: metaSeed.width,
          height: metaSeed.height,
          layerCount: metaSeed.layerCount,
          paperId: metaSeed.paperId,
          coloringSheetId: metaSeed.coloringSheetId ?? existing?.coloringSheetId,
          coloringLayout: metaSeed.coloringLayout ?? existing?.coloringLayout,
          referencedAssetIds: existing?.referencedAssetIds ?? [],
          thumbnailBytes: emptyBuf,
          compositeBytes: emptyBuf,
          commandCursor: commands.length,
          replayVersion: existing ? existing.replayVersion : CURRENT_REPLAY_VERSION,
          revision: (existing?.revision ?? 0) + 1,
          thumbnailRevision: existing?.thumbnailRevision ?? 0,
        } satisfies StoredArtworkMeta);
      };

      tx.oncomplete = () => resolve(commands.length);
      tx.onerror = () => reject(tx.error ?? new Error('saveReplayCommands failed'));
    });
  }

  async saveArtworkSnapshot(
    artworkId: string,
    thumbnailBytes: ArrayBuffer,
    _compositeBytes: ArrayBuffer,
    paperId: PaperId,
    extra?: {
      width?: number;
      height?: number;
      layerCount?: number;
      coloringSheetId?: string;
      coloringLayout?: StoredArtworkMeta['coloringLayout'];
      referencedAssetIds?: string[];
    }
  ): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['artworks', 'artwork_thumbnails'], 'readwrite');
      const store = tx.objectStore('artworks');
      const req = store.get(artworkId);
      const emptyBuf = emptyArrayBuffer();
      req.onsuccess = () => {
        const now = Date.now();
        const existing = req.result as StoredArtworkMeta | undefined;
        store.put({
          ...(existing ?? {
            id: artworkId,
            createdAt: now,
            width: extra?.width ?? 1600,
            height: extra?.height ?? 1200,
            layerCount: extra?.layerCount ?? 1,
            referencedAssetIds: extra?.referencedAssetIds ?? [],
          }),
          updatedAt: now,
          paperId,
          width: extra?.width ?? existing?.width ?? 1600,
          height: extra?.height ?? existing?.height ?? 1200,
          layerCount: extra?.layerCount ?? existing?.layerCount ?? 1,
          coloringSheetId:
            extra && 'coloringSheetId' in extra ? extra.coloringSheetId : existing?.coloringSheetId,
          coloringLayout:
            extra && 'coloringLayout' in extra ? extra.coloringLayout : existing?.coloringLayout,
          referencedAssetIds: extra?.referencedAssetIds ?? existing?.referencedAssetIds ?? [],
          thumbnailBytes: emptyBuf,
          compositeBytes: emptyBuf,
          replayVersion: existing ? existing.replayVersion : CURRENT_REPLAY_VERSION,
          thumbnailRevision: existing?.revision ?? 0,
        } satisfies StoredArtworkMeta);
        tx.objectStore('artwork_thumbnails').put({ artworkId, thumbnailBytes } satisfies ArtworkThumbnailRow);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('saveArtworkSnapshot failed'));
      tx.onabort = () => reject(tx.error ?? new Error('saveArtworkSnapshot aborted'));
    });
  }

  async listArtworks(includeDeleted = false): Promise<StoredArtworkMeta[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['artworks', 'artwork_thumbnails'], 'readonly');
      const aReq = tx.objectStore('artworks').getAll();
      const tReq = tx.objectStore('artwork_thumbnails').getAll();
      tx.oncomplete = () => {
        const rows = (aReq.result as StoredArtworkMeta[] | undefined) ?? [];
        const thumbRows = (tReq.result as ArtworkThumbnailRow[] | undefined) ?? [];
        const thumbById = new Map<string, ArrayBuffer>();
        for (const tr of thumbRows) thumbById.set(tr.artworkId, tr.thumbnailBytes);
        const filtered = (includeDeleted ? rows : rows.filter((r) => !r.deletedAt)).map((r) => ({
          ...r,
          thumbnailBytes: thumbById.get(r.id) ?? r.thumbnailBytes,
          compositeBytes: emptyArrayBuffer(),
        }));
        resolve(filtered.sort((a, b) => b.updatedAt - a.updatedAt));
      };
      tx.onerror = () => reject(tx.error ?? new Error('listArtworks failed'));
    });
  }

  async getArtworkMeta(id: string): Promise<StoredArtworkMeta | null> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['artworks', 'artwork_thumbnails'], 'readonly');
      const aReq = tx.objectStore('artworks').get(id);
      const tReq = tx.objectStore('artwork_thumbnails').get(id);
      tx.oncomplete = () => {
        const meta = aReq.result as StoredArtworkMeta | undefined;
        if (!meta) {
          resolve(null);
          return;
        }
        const thumb = tReq.result as ArtworkThumbnailRow | undefined;
        resolve({
          ...meta,
          thumbnailBytes: thumb?.thumbnailBytes ?? meta.thumbnailBytes,
          compositeBytes: emptyArrayBuffer(),
        });
      };
      tx.onerror = () => reject(tx.error ?? new Error('getArtworkMeta failed'));
    });
  }

  async softDeleteArtwork(id: string): Promise<boolean> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      let updated = false;
      const tx = db.transaction('artworks', 'readwrite');
      const store = tx.objectStore('artworks');
      const req = store.get(id);
      req.onsuccess = () => {
        const row = req.result as StoredArtworkMeta | undefined;
        if (!row) return;
        row.deletedAt = Date.now();
        store.put(row);
        updated = true;
      };
      tx.oncomplete = () => resolve(updated);
      tx.onerror = () => reject(tx.error ?? new Error('softDeleteArtwork failed'));
    });
  }

  async restoreArtwork(id: string): Promise<boolean> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      let updated = false;
      const tx = db.transaction('artworks', 'readwrite');
      const store = tx.objectStore('artworks');
      const req = store.get(id);
      req.onsuccess = () => {
        const row = req.result as StoredArtworkMeta | undefined;
        if (!row) return;
        row.deletedAt = undefined;
        row.updatedAt = Date.now();
        store.put(row);
        updated = true;
      };
      tx.oncomplete = () => resolve(updated);
      tx.onerror = () => reject(tx.error ?? new Error('restoreArtwork failed'));
    });
  }

  async purgeExpiredDeletedArtworks(
    olderThanMs: number,
    protectedAssetIds?: ReadonlySet<string>
  ): Promise<number> {
    return runPurgeExpiredDeletedArtworksOp(
      await this.open(),
      olderThanMs,
      this.nextSeqByArtwork,
      protectedAssetIds
    );
  }

  async duplicateArtwork(id: string): Promise<string | null> {
    const [meta, replay, bundle] = await Promise.all([
      this.getArtworkMeta(id),
      this.getReplay(id),
      this.getArtworkFastBundle(id),
    ]);
    if (!meta) return null;
    return runDuplicateArtworkOp({
      db: await this.open(),
      meta,
      replay,
      bundle,
      nextSeqByArtwork: this.nextSeqByArtwork,
    });
  }

  async exportAllRecords(): Promise<{
    artworks: StoredArtworkMeta[];
    replays: StoredArtworkReplay[];
    stickers: StickerAsset[];
    patterns: PatternAsset[];
  }> {
    return runExportAllRecordsOp(await this.open());
  }

  async replaceAllRecordsAtomic(records: {
    artworks: StoredArtworkMeta[];
    replays: StoredArtworkReplay[];
    stickers: StickerAsset[];
    patterns: PatternAsset[];
    preferences?: StudioPreferences;
  }): Promise<void> {
    return runReplaceAllRecordsAtomicOp(await this.open(), records, this.nextSeqByArtwork);
  }

  async getStorageEstimate(): Promise<{ usageBytes: number; quotaBytes: number; ratio: number }> {
    try {
      if (navigator.storage?.estimate) {
        const est = await navigator.storage.estimate();
        const usageBytes = est.usage ?? 0;
        const quotaBytes = est.quota ?? 0;
        const ratio = quotaBytes > 0 ? usageBytes / quotaBytes : 0;
        return { usageBytes, quotaBytes, ratio };
      }
    } catch {
      // Non-fatal
    }
    return { usageBytes: 0, quotaBytes: 0, ratio: 0 };
  }

  async getReplay(artworkId: string): Promise<StoredArtworkReplay | null> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['artworks', 'artwork_commands'], 'readonly');
      const artReq = tx.objectStore('artworks').get(artworkId);
      const cmdReq = tx.objectStore('artwork_commands').getAll(artworkCommandRange(artworkId));
      tx.oncomplete = () => {
        const meta = artReq.result as StoredArtworkMeta | undefined;
        const cursorLimit =
          typeof meta?.commandCursor === 'number' ? meta.commandCursor : Number.MAX_SAFE_INTEGER;
        const rows = ((cmdReq.result as StoredCommandEnvelope[] | undefined) ?? [])
          .filter((r) => r.seq < cursorLimit)
          .sort((a, b) => a.seq - b.seq);
        if (rows.length === 0) {
          resolve(null);
          return;
        }
        this.nextSeqByArtwork.set(artworkId, rows[rows.length - 1].seq + 1);
        resolve({
          artworkId,
          seed: rows[0].seed,
          commands: rows.map((r) => decodeStoredCommand(r.cmd)),
        });
      };
      tx.onerror = () => reject(tx.error ?? new Error('getReplay failed'));
      tx.onabort = () => reject(tx.error ?? new Error('getReplay aborted'));
    });
  }

  async getLatestArtworkId(): Promise<string | null> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('artworks', 'readonly');
      const idx = tx.objectStore('artworks').index('updatedAt');
      const req = idx.openCursor(null, 'prev');
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve(null);
          return;
        }
        const meta = cursor.value as StoredArtworkMeta;
        if (!meta.deletedAt) {
          resolve(meta.id);
          return;
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error ?? new Error('getLatestArtworkId failed'));
    });
  }

  async saveStickerAsset(asset: StickerAsset): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('stickers', 'readwrite');
      tx.objectStore('stickers').put(asset);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('saveStickerAsset failed'));
      tx.onabort = () => reject(tx.error ?? new Error('saveStickerAsset aborted'));
    });
  }

  async deleteStickerAsset(id: string): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('stickers', 'readwrite');
      tx.objectStore('stickers').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('deleteStickerAsset failed'));
    });
  }

  async getStickerAsset(id: string): Promise<StickerAsset | null> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('stickers', 'readonly');
      const req = tx.objectStore('stickers').get(id);
      req.onsuccess = () => resolve((req.result as StickerAsset | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('getStickerAsset failed'));
    });
  }

  async listAllStickers(): Promise<StickerAsset[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('stickers', 'readonly');
      const req = tx.objectStore('stickers').getAll();
      req.onsuccess = () => {
        const list = (req.result as StickerAsset[] | undefined) ?? [];
        resolve(list.sort((a, b) => b.createdAt - a.createdAt));
      };
      req.onerror = () => reject(req.error ?? new Error('listAllStickers failed'));
    });
  }

  async listVisibleStickers(): Promise<StickerAsset[]> {
    const all = await this.listAllStickers();
    return all.filter((s) => s.trayVisible);
  }

  async savePatternAsset(asset: PatternAsset): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('patterns', 'readwrite');
      tx.objectStore('patterns').put(asset);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('savePatternAsset failed'));
      tx.onabort = () => reject(tx.error ?? new Error('savePatternAsset aborted'));
    });
  }

  async getPatternAsset(id: string): Promise<PatternAsset | null> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('patterns', 'readonly');
      const req = tx.objectStore('patterns').get(id);
      req.onsuccess = () => resolve((req.result as PatternAsset | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('getPatternAsset failed'));
    });
  }

  async deletePatternAsset(id: string): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('patterns', 'readwrite');
      tx.objectStore('patterns').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('deletePatternAsset failed'));
    });
  }

  async listAllPatterns(): Promise<PatternAsset[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('patterns', 'readonly');
      const req = tx.objectStore('patterns').getAll();
      req.onsuccess = () => {
        const list = (req.result as PatternAsset[] | undefined) ?? [];
        resolve(list.sort((a, b) => b.createdAt - a.createdAt));
      };
      req.onerror = () => reject(req.error ?? new Error('listAllPatterns failed'));
    });
  }

  async listVisiblePatterns(): Promise<PatternAsset[]> {
    const all = await this.listAllPatterns();
    return all.filter((p) => p.trayVisible);
  }

  async requestPersistence(): Promise<boolean> {
    try {
      if (navigator.storage?.persist) {
        return await navigator.storage.persist();
      }
    } catch {
      // Non-fatal
    }
    return false;
  }
}
