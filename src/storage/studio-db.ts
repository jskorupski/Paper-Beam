import { IDB_NAME, IDB_VERSION } from '../core/constants';
import type {
  PaperId,
  PatternAsset,
  StickerAsset,
  StoredArtworkMeta,
  StoredArtworkReplay,
  StudioCommand,
  StudioPreferences,
} from '../core/types';
import { decodeStoredCommand, encodeStoredCommand, type StoredCommandEnvelope } from './db-command-codec';

interface ArtworkThumbnailRow {
  artworkId: string;
  thumbnailBytes: ArrayBuffer;
}

function emptyArrayBuffer(): ArrayBuffer {
  return new ArrayBuffer(0);
}

function artworkCommandRange(artworkId: string): IDBKeyRange {
  return IDBKeyRange.bound([artworkId, 0], [artworkId, Number.MAX_SAFE_INTEGER]);
}

/**
 * Safari-safe IndexedDB persistence layer (`DrawingStudioDB`, `SAVE-COMPAT-01`).
 * Always stores `ArrayBuffer` / `Uint8Array` (NEVER `Blob`) to avoid WebKit
 * `TransactionInactiveError` on WebClip background resume.
 *
 * Schema v2 adds:
 * - `artwork_commands` (`keyPath: ['artworkId', 'seq']`) for `O(1)` append-only stroke saves
 * - `artwork_thumbnails` (`keyPath: 'artworkId'`) so metadata `updatedAt` bumps stay ~200 B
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
        if (!db.objectStoreNames.contains('artworks')) {
          const store = db.createObjectStore('artworks', { keyPath: 'id' });
          store.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('artwork_replays')) {
          db.createObjectStore('artwork_replays', { keyPath: 'artworkId' });
        }
        if (!db.objectStoreNames.contains('artwork_commands')) {
          const cmdStore = db.createObjectStore('artwork_commands', { keyPath: ['artworkId', 'seq'] });
          cmdStore.createIndex('by_artwork', 'artworkId', { unique: false });
        }
        if (!db.objectStoreNames.contains('artwork_thumbnails')) {
          db.createObjectStore('artwork_thumbnails', { keyPath: 'artworkId' });
        }
        if (!db.objectStoreNames.contains('stickers')) {
          const sStore = db.createObjectStore('stickers', { keyPath: 'id' });
          sStore.createIndex('createdAt', 'createdAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('patterns')) {
          const pStore = db.createObjectStore('patterns', { keyPath: 'id' });
          pStore.createIndex('createdAt', 'createdAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('preferences')) {
          db.createObjectStore('preferences', { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    });
    return this.dbPromise;
  }

  private upsertArtworkMetaOnStore(
    artStore: IDBObjectStore,
    artworkId: string,
    metaSeed: {
      width: number;
      height: number;
      layerCount: number;
      paperId: PaperId;
      coloringSheetId?: string;
    }
  ): void {
    const artReq = artStore.get(artworkId);
    artReq.onsuccess = () => {
      const existing = artReq.result as StoredArtworkMeta | undefined;
      const now = Date.now();
      const emptyBuf = emptyArrayBuffer();
      if (!existing) {
        artStore.put({
          id: artworkId,
          createdAt: now,
          updatedAt: now,
          width: metaSeed.width,
          height: metaSeed.height,
          layerCount: metaSeed.layerCount,
          paperId: metaSeed.paperId,
          coloringSheetId: metaSeed.coloringSheetId,
          referencedAssetIds: [],
          thumbnailBytes: emptyBuf,
          compositeBytes: emptyBuf,
        } satisfies StoredArtworkMeta);
      } else {
        existing.updatedAt = now;
        existing.width = metaSeed.width;
        existing.height = metaSeed.height;
        existing.layerCount = metaSeed.layerCount;
        existing.paperId = metaSeed.paperId;
        existing.thumbnailBytes = emptyBuf;
        existing.compositeBytes = emptyBuf;
        if (metaSeed.coloringSheetId !== undefined) {
          existing.coloringSheetId = metaSeed.coloringSheetId;
        }
        artStore.put(existing);
      }
    };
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
    }
  ): Promise<number> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['artwork_commands', 'artwork_replays', 'artworks'], 'readwrite');
      const cmdStore = tx.objectStore('artwork_commands');
      const replayStore = tx.objectStore('artwork_replays');
      const artStore = tx.objectStore('artworks');
      let count = 1;

      const writeAtSeq = (seq: number) => {
        count = seq + 1;
        this.nextSeqByArtwork.set(artworkId, count);
        cmdStore.put({
          artworkId,
          seq,
          seed,
          cmd: encodeStoredCommand(cmd),
        } satisfies StoredCommandEnvelope);
      };

      const cachedSeq = this.nextSeqByArtwork.get(artworkId);
      if (cachedSeq !== undefined) {
        writeAtSeq(cachedSeq);
      } else {
        const curReq = cmdStore.openCursor(artworkCommandRange(artworkId), 'prev');
        curReq.onsuccess = () => {
          const cursor = curReq.result;
          if (cursor) {
            const last = cursor.value as StoredCommandEnvelope;
            writeAtSeq(last.seq + 1);
            return;
          }
          // Migrate legacy v1 inline replay array atomically if present
          const legReq = replayStore.get(artworkId);
          legReq.onsuccess = () => {
            const legacy = legReq.result as StoredArtworkReplay | undefined;
            if (legacy && legacy.commands.length > 0) {
              for (let i = 0; i < legacy.commands.length; i++) {
                cmdStore.put({
                  artworkId,
                  seq: i,
                  seed: legacy.seed,
                  cmd: encodeStoredCommand(legacy.commands[i]),
                } satisfies StoredCommandEnvelope);
              }
              replayStore.delete(artworkId);
              writeAtSeq(legacy.commands.length);
            } else {
              writeAtSeq(0);
            }
          };
        };
      }

      this.upsertArtworkMetaOnStore(artStore, artworkId, metaSeed);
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
    }
  ): Promise<number> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['artwork_commands', 'artwork_replays', 'artworks'], 'readwrite');
      const cmdStore = tx.objectStore('artwork_commands');
      const replayStore = tx.objectStore('artwork_replays');
      const artStore = tx.objectStore('artworks');

      cmdStore.delete(artworkCommandRange(artworkId));
      replayStore.delete(artworkId);
      for (let i = 0; i < commands.length; i++) {
        cmdStore.put({
          artworkId,
          seq: i,
          seed,
          cmd: encodeStoredCommand(commands[i]),
        } satisfies StoredCommandEnvelope);
      }
      this.nextSeqByArtwork.set(artworkId, commands.length);
      this.upsertArtworkMetaOnStore(artStore, artworkId, metaSeed);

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
      referencedAssetIds?: string[];
    }
  ): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['artworks', 'artwork_thumbnails'], 'readwrite');
      const store = tx.objectStore('artworks');
      const thumbStore = tx.objectStore('artwork_thumbnails');
      const req = store.get(artworkId);
      const emptyBuf = emptyArrayBuffer();
      req.onsuccess = () => {
        const now = Date.now();
        const existing = req.result as StoredArtworkMeta | undefined;
        if (!existing) {
          store.put({
            id: artworkId,
            createdAt: now,
            updatedAt: now,
            width: extra?.width ?? 1600,
            height: extra?.height ?? 1200,
            layerCount: extra?.layerCount ?? 1,
            paperId,
            coloringSheetId: extra?.coloringSheetId,
            referencedAssetIds: extra?.referencedAssetIds ?? [],
            thumbnailBytes: emptyBuf,
            compositeBytes: emptyBuf,
          } satisfies StoredArtworkMeta);
        } else {
          existing.updatedAt = now;
          existing.paperId = paperId;
          existing.thumbnailBytes = emptyBuf;
          existing.compositeBytes = emptyBuf;
          if (extra?.width) existing.width = extra.width;
          if (extra?.height) existing.height = extra.height;
          if (extra?.layerCount) existing.layerCount = extra.layerCount;
          if (extra && 'coloringSheetId' in extra) existing.coloringSheetId = extra.coloringSheetId;
          if (extra?.referencedAssetIds) existing.referencedAssetIds = extra.referencedAssetIds;
          store.put(existing);
        }
        thumbStore.put({ artworkId, thumbnailBytes } satisfies ArtworkThumbnailRow);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('saveArtworkSnapshot failed'));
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

  async purgeExpiredDeletedArtworks(olderThanMs: number): Promise<number> {
    const db = await this.open();
    const cutoff = Date.now() - olderThanMs;
    const orphanGraceCutoff = Date.now() - 30_000;
    return new Promise((resolve, reject) => {
      let purged = 0;
      const tx = db.transaction(
        ['artworks', 'artwork_replays', 'artwork_commands', 'artwork_thumbnails', 'stickers', 'patterns'],
        'readwrite'
      );
      const artStore = tx.objectStore('artworks');
      const replayStore = tx.objectStore('artwork_replays');
      const cmdStore = tx.objectStore('artwork_commands');
      const thumbStore = tx.objectStore('artwork_thumbnails');
      const stkStore = tx.objectStore('stickers');
      const patStore = tx.objectStore('patterns');

      const artReq = artStore.getAll();
      artReq.onsuccess = () => {
        const rows = (artReq.result as StoredArtworkMeta[] | undefined) ?? [];
        const keptRefs = new Set<string>();
        for (const row of rows) {
          if (typeof row.deletedAt === 'number' && row.deletedAt < cutoff) {
            artStore.delete(row.id);
            replayStore.delete(row.id);
            cmdStore.delete(artworkCommandRange(row.id));
            thumbStore.delete(row.id);
            this.nextSeqByArtwork.delete(row.id);
            purged += 1;
          } else {
            for (const assetId of row.referencedAssetIds) keptRefs.add(assetId);
            if (row.coloringSheetId) keptRefs.add(row.coloringSheetId);
          }
        }
        if (purged > 0) {
          const stkReq = stkStore.getAll();
          stkReq.onsuccess = () => {
            const stickers = (stkReq.result as StickerAsset[] | undefined) ?? [];
            for (const s of stickers) {
              if (!s.trayVisible && !keptRefs.has(s.id) && s.createdAt < orphanGraceCutoff) {
                stkStore.delete(s.id);
              }
            }
          };
          const patReq = patStore.getAll();
          patReq.onsuccess = () => {
            const patterns = (patReq.result as PatternAsset[] | undefined) ?? [];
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
    });
  }

  async duplicateArtwork(id: string): Promise<string | null> {
    const meta = await this.getArtworkMeta(id);
    if (!meta) return null;
    const replay = await this.getReplay(id);
    const newId = `art-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const now = Date.now();
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['artworks', 'artwork_thumbnails', 'artwork_commands'], 'readwrite');
      const emptyBuf = emptyArrayBuffer();
      tx.objectStore('artworks').put({
        ...meta,
        id: newId,
        createdAt: now,
        updatedAt: now,
        deletedAt: undefined,
        thumbnailBytes: emptyBuf,
        compositeBytes: emptyBuf,
      } satisfies StoredArtworkMeta);
      if (meta.thumbnailBytes.byteLength > 0) {
        tx.objectStore('artwork_thumbnails').put({
          artworkId: newId,
          thumbnailBytes: meta.thumbnailBytes,
        } satisfies ArtworkThumbnailRow);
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
        this.nextSeqByArtwork.set(newId, replay.commands.length);
      }
      tx.oncomplete = () => resolve(newId);
      tx.onerror = () => reject(tx.error ?? new Error('duplicateArtwork failed'));
    });
  }

  async exportAllRecords(): Promise<{
    artworks: StoredArtworkMeta[];
    replays: StoredArtworkReplay[];
    stickers: StickerAsset[];
    patterns: PatternAsset[];
  }> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(
        ['artworks', 'artwork_thumbnails', 'artwork_commands', 'artwork_replays', 'stickers', 'patterns'],
        'readonly'
      );
      const aReq = tx.objectStore('artworks').getAll();
      const tReq = tx.objectStore('artwork_thumbnails').getAll();
      const cReq = tx.objectStore('artwork_commands').getAll();
      const rReq = tx.objectStore('artwork_replays').getAll();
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
        const activeIds = new Set(artworks.map((a) => a.id));
        const grouped = new Map<string, { seed: number; commands: StudioCommand[] }>();
        const rows = ((cReq.result as StoredCommandEnvelope[] | undefined) ?? [])
          .filter((r) => activeIds.has(r.artworkId))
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
        for (const legacy of (rReq.result as StoredArtworkReplay[] | undefined) ?? []) {
          if (activeIds.has(legacy.artworkId) && !grouped.has(legacy.artworkId)) {
            replays.push(legacy);
          }
        }
        resolve({
          artworks,
          replays,
          stickers: (sReq.result as StickerAsset[] | undefined) ?? [],
          patterns: (pReq.result as PatternAsset[] | undefined) ?? [],
        });
      };
      tx.onerror = () => reject(tx.error ?? new Error('exportAllRecords failed'));
    });
  }

  async replaceAllRecordsAtomic(records: {
    artworks: StoredArtworkMeta[];
    replays: StoredArtworkReplay[];
    stickers: StickerAsset[];
    patterns: PatternAsset[];
    preferences?: StudioPreferences;
  }): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(
        [
          'artworks',
          'artwork_thumbnails',
          'artwork_commands',
          'artwork_replays',
          'stickers',
          'patterns',
          'preferences',
        ],
        'readwrite'
      );
      const artStore = tx.objectStore('artworks');
      const thumbStore = tx.objectStore('artwork_thumbnails');
      const cmdStore = tx.objectStore('artwork_commands');
      const repStore = tx.objectStore('artwork_replays');
      const stkStore = tx.objectStore('stickers');
      const patStore = tx.objectStore('patterns');
      const prefStore = tx.objectStore('preferences');
      artStore.clear();
      thumbStore.clear();
      cmdStore.clear();
      repStore.clear();
      stkStore.clear();
      patStore.clear();
      this.nextSeqByArtwork.clear();
      const emptyBuf = emptyArrayBuffer();
      for (const a of records.artworks) {
        if (a.thumbnailBytes.byteLength > 0) {
          thumbStore.put({ artworkId: a.id, thumbnailBytes: a.thumbnailBytes } satisfies ArtworkThumbnailRow);
        }
        artStore.put({ ...a, thumbnailBytes: emptyBuf, compositeBytes: emptyBuf });
      }
      for (const r of records.replays) {
        for (let i = 0; i < r.commands.length; i++) {
          cmdStore.put({
            artworkId: r.artworkId,
            seq: i,
            seed: r.seed,
            cmd: encodeStoredCommand(r.commands[i]),
          } satisfies StoredCommandEnvelope);
        }
        this.nextSeqByArtwork.set(r.artworkId, r.commands.length);
      }
      for (const s of records.stickers) stkStore.put(s);
      for (const p of records.patterns) patStore.put(p);
      if (records.preferences) prefStore.put({ key: 'prefs', value: records.preferences });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('replaceAllRecordsAtomic failed'));
    });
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
      // Non-fatal fallback
    }
    return { usageBytes: 0, quotaBytes: 0, ratio: 0 };
  }

  async getReplay(artworkId: string): Promise<StoredArtworkReplay | null> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['artwork_commands', 'artwork_replays'], 'readonly');
      const cmdReq = tx.objectStore('artwork_commands').getAll(artworkCommandRange(artworkId));
      const repReq = tx.objectStore('artwork_replays').get(artworkId);
      tx.oncomplete = () => {
        const rows = (cmdReq.result as StoredCommandEnvelope[] | undefined) ?? [];
        if (rows.length > 0) {
          rows.sort((a, b) => a.seq - b.seq);
          this.nextSeqByArtwork.set(artworkId, rows[rows.length - 1].seq + 1);
          resolve({
            artworkId,
            seed: rows[0].seed,
            commands: rows.map((r) => decodeStoredCommand(r.cmd)),
          });
          return;
        }
        const legacy = (repReq.result as StoredArtworkReplay | undefined) ?? null;
        resolve(legacy);
      };
      tx.onerror = () => reject(tx.error ?? new Error('getReplay failed'));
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
      // Non-fatal on browsers without storage.persist
    }
    return false;
  }
}
