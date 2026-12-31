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
  runIdbTx,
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
 * `O(1)` cold boot & instant sheet switching, with lazy dab-by-dab Movie Replay
 * logs (`artwork_commands` capped at `REPLAY_MAX_OPS`) and compiled coloring cache.
 */
export class StudioDatabase {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private nextSeqByArtwork = new Map<string, number>();

  private resetDbHandle = (): void => {
    this.dbPromise = null;
  };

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

  private async withTx<T>(
    stores: string | readonly string[],
    mode: IDBTransactionMode,
    label: string,
    setup: (tx: IDBTransaction) => () => T
  ): Promise<T> {
    const db = await this.open();
    return runIdbTx(db, stores, mode, label, setup, this.resetDbHandle);
  }

  async getArtworkFastBundle(artworkId: string): Promise<ArtworkFastBundle | null> {
    return runGetArtworkFastBundleOp(await this.open(), artworkId, this.resetDbHandle);
  }

  async commitArtworkDelta(params: CommitArtworkDeltaParams): Promise<void> {
    return runCommitArtworkDeltaOp(await this.open(), params, this.nextSeqByArtwork, this.resetDbHandle);
  }

  async commitUndoDelta(params: CommitUndoDeltaParams): Promise<void> {
    return runCommitUndoDeltaOp(await this.open(), params, this.resetDbHandle);
  }

  async findArtworkByColoringSheetId(pageId: string): Promise<StoredArtworkMeta | null> {
    return runFindArtworkByColoringSheetIdOp(await this.open(), pageId, this.resetDbHandle);
  }

  async getCompiledColoringPage(pageKey: string): Promise<CompiledColoringCacheRow | null> {
    const row = await this.withTx('coloring_cache', 'readonly', 'getCompiledColoringPage', (tx) => {
      const req = tx.objectStore('coloring_cache').get(pageKey);
      return () => (req.result as CompiledColoringCacheRow | undefined) ?? null;
    });
    if (row) {
      const touched: CompiledColoringCacheRow = { ...row, lastUsedAt: Date.now() };
      void this.withTx('coloring_cache', 'readwrite', 'touchCompiledColoringPage', (tx) => {
        tx.objectStore('coloring_cache').put(touched);
        return () => undefined;
      }).catch(() => undefined);
    }
    return row;
  }

  async putCompiledColoringPage(row: CompiledColoringCacheRow): Promise<void> {
    const stamped: CompiledColoringCacheRow = {
      ...row,
      lastUsedAt: row.lastUsedAt ?? Date.now(),
    };
    return this.withTx('coloring_cache', 'readwrite', 'putCompiledColoringPage', (tx) => {
      const store = tx.objectStore('coloring_cache');
      store.put(stamped);
      const countReq = store.count();
      countReq.onsuccess = () => {
        if ((countReq.result ?? 0) <= COLORING_CACHE_MAX_ENTRIES) return;
        const entries: Array<{ pageKey: string; lastUsedAt?: number }> = [];
        const curReq = store.openCursor();
        curReq.onsuccess = () => {
          const cursor = curReq.result;
          if (cursor) {
            const row = cursor.value as CompiledColoringCacheRow;
            entries.push({ pageKey: row.pageKey, lastUsedAt: row.lastUsedAt });
            cursor.continue();
            return;
          }
          for (const evictKey of selectEvictedColoringCacheKeys(entries, stamped.pageKey)) {
            store.delete(evictKey);
          }
        };
      };
      return () => undefined;
    });
  }

  async saveArtworkThumbnail(
    artworkId: string,
    thumbnailBytes: ArrayBuffer,
    thumbnailRevision: number
  ): Promise<void> {
    return this.withTx(['artworks', 'artwork_thumbnails'], 'readwrite', 'saveArtworkThumbnail', (tx) => {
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
      return () => undefined;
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
    const encodedCmd = encodeStoredCommand(cmd);
    return this.withTx(['artwork_commands', 'artworks'], 'readwrite', 'appendReplayCommand', (tx) => {
      const cmdStore = tx.objectStore('artwork_commands');
      const artStore = tx.objectStore('artworks');
      let count = 1;

      const writeAtSeq = (seq: number) => {
        count = seq + 1;
        if (seq < REPLAY_MAX_OPS) {
          cmdStore.put({
            artworkId,
            seq,
            seed,
            cmd: encodedCmd,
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

      return () => {
        this.nextSeqByArtwork.set(artworkId, count);
        return count;
      };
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
    const capped = Math.min(commands.length, REPLAY_MAX_OPS);
    const envelopes: StoredCommandEnvelope[] = [];
    for (let i = 0; i < capped; i++) {
      envelopes.push({
        artworkId,
        seq: i,
        seed,
        cmd: encodeStoredCommand(commands[i]),
      });
    }
    return this.withTx(['artwork_commands', 'artworks'], 'readwrite', 'saveReplayCommands', (tx) => {
      const cmdStore = tx.objectStore('artwork_commands');
      const artStore = tx.objectStore('artworks');

      cmdStore.delete(artworkCommandRange(artworkId));
      for (const env of envelopes) cmdStore.put(env);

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

      return () => {
        this.nextSeqByArtwork.set(artworkId, capped);
        return commands.length;
      };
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
    return this.withTx(['artworks', 'artwork_thumbnails'], 'readwrite', 'saveArtworkSnapshot', (tx) => {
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
      return () => undefined;
    });
  }

  async countActiveArtworks(): Promise<number> {
    return this.withTx('artworks', 'readonly', 'countActiveArtworks', (tx) => {
      const req = tx.objectStore('artworks').getAll();
      return () => {
        const rows = (req.result as StoredArtworkMeta[] | undefined) ?? [];
        let count = 0;
        for (let i = 0; i < rows.length; i++) {
          if (!rows[i].deletedAt) count += 1;
        }
        return count;
      };
    });
  }

  async listArtworks(includeDeleted = false): Promise<StoredArtworkMeta[]> {
    return this.withTx(['artworks', 'artwork_thumbnails'], 'readonly', 'listArtworks', (tx) => {
      const aReq = tx.objectStore('artworks').getAll();
      const tReq = tx.objectStore('artwork_thumbnails').getAll();
      return () => {
        const rows = (aReq.result as StoredArtworkMeta[] | undefined) ?? [];
        const thumbRows = (tReq.result as ArtworkThumbnailRow[] | undefined) ?? [];
        const thumbById = new Map<string, ArrayBuffer>();
        for (const tr of thumbRows) thumbById.set(tr.artworkId, tr.thumbnailBytes);
        const filtered = (includeDeleted ? rows : rows.filter((r) => !r.deletedAt)).map((r) => ({
          ...r,
          thumbnailBytes: thumbById.get(r.id) ?? r.thumbnailBytes,
          compositeBytes: emptyArrayBuffer(),
        }));
        return filtered.sort((a, b) => b.updatedAt - a.updatedAt);
      };
    });
  }

  async getArtworkMeta(id: string): Promise<StoredArtworkMeta | null> {
    return this.withTx(['artworks', 'artwork_thumbnails'], 'readonly', 'getArtworkMeta', (tx) => {
      const aReq = tx.objectStore('artworks').get(id);
      const tReq = tx.objectStore('artwork_thumbnails').get(id);
      return () => {
        const meta = aReq.result as StoredArtworkMeta | undefined;
        if (!meta) return null;
        const thumb = tReq.result as ArtworkThumbnailRow | undefined;
        return {
          ...meta,
          thumbnailBytes: thumb?.thumbnailBytes ?? meta.thumbnailBytes,
          compositeBytes: emptyArrayBuffer(),
        };
      };
    });
  }

  async softDeleteArtwork(id: string): Promise<boolean> {
    return this.withTx('artworks', 'readwrite', 'softDeleteArtwork', (tx) => {
      let updated = false;
      const store = tx.objectStore('artworks');
      const req = store.get(id);
      req.onsuccess = () => {
        const row = req.result as StoredArtworkMeta | undefined;
        if (!row) return;
        row.deletedAt = Date.now();
        store.put(row);
        updated = true;
      };
      return () => updated;
    });
  }

  async restoreArtwork(id: string): Promise<boolean> {
    return this.withTx('artworks', 'readwrite', 'restoreArtwork', (tx) => {
      let updated = false;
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
      return () => updated;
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
      protectedAssetIds,
      this.resetDbHandle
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
      onInvalidState: this.resetDbHandle,
    });
  }

  async exportAllRecords(): Promise<{
    artworks: StoredArtworkMeta[];
    replays: StoredArtworkReplay[];
    stickers: StickerAsset[];
    patterns: PatternAsset[];
  }> {
    return runExportAllRecordsOp(await this.open(), this.resetDbHandle);
  }

  async replaceAllRecordsAtomic(records: {
    artworks: StoredArtworkMeta[];
    replays: StoredArtworkReplay[];
    stickers: StickerAsset[];
    patterns: PatternAsset[];
    preferences?: StudioPreferences;
  }): Promise<void> {
    return runReplaceAllRecordsAtomicOp(
      await this.open(),
      records,
      this.nextSeqByArtwork,
      this.resetDbHandle
    );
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
    return this.withTx(['artworks', 'artwork_commands'], 'readonly', 'getReplay', (tx) => {
      const artReq = tx.objectStore('artworks').get(artworkId);
      const cmdReq = tx.objectStore('artwork_commands').getAll(artworkCommandRange(artworkId));
      return () => {
        const meta = artReq.result as StoredArtworkMeta | undefined;
        const cursorLimit =
          typeof meta?.commandCursor === 'number' ? meta.commandCursor : Number.MAX_SAFE_INTEGER;
        const rows = ((cmdReq.result as StoredCommandEnvelope[] | undefined) ?? [])
          .filter((r) => r.seq < cursorLimit)
          .sort((a, b) => a.seq - b.seq);
        if (rows.length === 0) return null;
        this.nextSeqByArtwork.set(artworkId, rows[rows.length - 1].seq + 1);
        return {
          artworkId,
          seed: rows[0].seed,
          commands: rows.map((r) => decodeStoredCommand(r.cmd)),
        };
      };
    });
  }

  async getLatestArtworkId(): Promise<string | null> {
    return this.withTx('artworks', 'readonly', 'getLatestArtworkId', (tx) => {
      let latestId: string | null = null;
      const idx = tx.objectStore('artworks').index('updatedAt');
      const req = idx.openCursor(null, 'prev');
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        const meta = cursor.value as StoredArtworkMeta;
        if (!meta.deletedAt) {
          latestId = meta.id;
          return;
        }
        cursor.continue();
      };
      return () => latestId;
    });
  }

  async saveStickerAsset(asset: StickerAsset): Promise<void> {
    return this.withTx('stickers', 'readwrite', 'saveStickerAsset', (tx) => {
      tx.objectStore('stickers').put(asset);
      return () => undefined;
    });
  }

  async deleteStickerAsset(id: string): Promise<void> {
    return this.withTx('stickers', 'readwrite', 'deleteStickerAsset', (tx) => {
      tx.objectStore('stickers').delete(id);
      return () => undefined;
    });
  }

  async getStickerAsset(id: string): Promise<StickerAsset | null> {
    return this.withTx('stickers', 'readonly', 'getStickerAsset', (tx) => {
      const req = tx.objectStore('stickers').get(id);
      return () => (req.result as StickerAsset | undefined) ?? null;
    });
  }

  async listAllStickers(): Promise<StickerAsset[]> {
    return this.withTx('stickers', 'readonly', 'listAllStickers', (tx) => {
      const req = tx.objectStore('stickers').getAll();
      return () => {
        const list = (req.result as StickerAsset[] | undefined) ?? [];
        return list.sort((a, b) => b.createdAt - a.createdAt);
      };
    });
  }

  async listVisibleStickers(): Promise<StickerAsset[]> {
    const all = await this.listAllStickers();
    return all.filter((s) => s.trayVisible);
  }

  async savePatternAsset(asset: PatternAsset): Promise<void> {
    return this.withTx('patterns', 'readwrite', 'savePatternAsset', (tx) => {
      tx.objectStore('patterns').put(asset);
      return () => undefined;
    });
  }

  async getPatternAsset(id: string): Promise<PatternAsset | null> {
    return this.withTx('patterns', 'readonly', 'getPatternAsset', (tx) => {
      const req = tx.objectStore('patterns').get(id);
      return () => (req.result as PatternAsset | undefined) ?? null;
    });
  }

  async deletePatternAsset(id: string): Promise<void> {
    return this.withTx('patterns', 'readwrite', 'deletePatternAsset', (tx) => {
      tx.objectStore('patterns').delete(id);
      return () => undefined;
    });
  }

  async listAllPatterns(): Promise<PatternAsset[]> {
    return this.withTx('patterns', 'readonly', 'listAllPatterns', (tx) => {
      const req = tx.objectStore('patterns').getAll();
      return () => {
        const list = (req.result as PatternAsset[] | undefined) ?? [];
        return list.sort((a, b) => b.createdAt - a.createdAt);
      };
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
