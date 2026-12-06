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

/**
 * Safari-safe IndexedDB persistence layer (`DrawingStudioDB`, `SAVE-COMPAT-01`).
 * Always stores `ArrayBuffer` / `Uint8Array` (NEVER `Blob`) to avoid WebKit
 * `TransactionInactiveError` on WebClip background resume.
 */
export class StudioDatabase {
  private dbPromise: Promise<IDBDatabase> | null = null;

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
      const tx = db.transaction(['artwork_replays', 'artworks'], 'readwrite');
      const replayStore = tx.objectStore('artwork_replays');
      const artStore = tx.objectStore('artworks');

      const getReq = replayStore.get(artworkId);
      let count = 1;
      getReq.onsuccess = () => {
        const existing = getReq.result as StoredArtworkReplay | undefined;
        const commands = existing ? [...existing.commands, cmd] : [cmd];
        count = commands.length;
        replayStore.put({ artworkId, seed, commands } satisfies StoredArtworkReplay);
      };

      const artReq = artStore.get(artworkId);
      artReq.onsuccess = () => {
        const existing = artReq.result as StoredArtworkMeta | undefined;
        const now = Date.now();
        if (!existing) {
          const emptyBuf = new ArrayBuffer(0);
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
          if (metaSeed.coloringSheetId !== undefined) {
            existing.coloringSheetId = metaSeed.coloringSheetId;
          }
          artStore.put(existing);
        }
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
    }
  ): Promise<number> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['artwork_replays', 'artworks'], 'readwrite');
      const replayStore = tx.objectStore('artwork_replays');
      const artStore = tx.objectStore('artworks');
      replayStore.put({ artworkId, seed, commands: [...commands] } satisfies StoredArtworkReplay);
      const artReq = artStore.get(artworkId);
      artReq.onsuccess = () => {
        const existing = artReq.result as StoredArtworkMeta | undefined;
        const now = Date.now();
        if (existing) {
          existing.updatedAt = now;
          existing.width = metaSeed.width;
          existing.height = metaSeed.height;
          existing.layerCount = metaSeed.layerCount;
          existing.paperId = metaSeed.paperId;
          if (metaSeed.coloringSheetId !== undefined) {
            existing.coloringSheetId = metaSeed.coloringSheetId;
          }
          artStore.put(existing);
        }
      };
      tx.oncomplete = () => resolve(commands.length);
      tx.onerror = () => reject(tx.error ?? new Error('saveReplayCommands failed'));
    });
  }

  async saveArtworkSnapshot(
    artworkId: string,
    thumbnailBytes: ArrayBuffer,
    compositeBytes: ArrayBuffer,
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
      const tx = db.transaction('artworks', 'readwrite');
      const store = tx.objectStore('artworks');
      const req = store.get(artworkId);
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
            thumbnailBytes,
            compositeBytes,
          } satisfies StoredArtworkMeta);
          return;
        }
        existing.updatedAt = now;
        existing.paperId = paperId;
        existing.thumbnailBytes = thumbnailBytes;
        existing.compositeBytes = compositeBytes;
        if (extra?.width) existing.width = extra.width;
        if (extra?.height) existing.height = extra.height;
        if (extra?.layerCount) existing.layerCount = extra.layerCount;
        if (extra && 'coloringSheetId' in extra) existing.coloringSheetId = extra.coloringSheetId;
        if (extra?.referencedAssetIds) existing.referencedAssetIds = extra.referencedAssetIds;
        store.put(existing);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('saveArtworkSnapshot failed'));
    });
  }

  async listArtworks(includeDeleted = false): Promise<StoredArtworkMeta[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('artworks', 'readonly');
      const req = tx.objectStore('artworks').getAll();
      req.onsuccess = () => {
        const rows = (req.result as StoredArtworkMeta[] | undefined) ?? [];
        const filtered = includeDeleted ? rows : rows.filter((r) => !r.deletedAt);
        resolve(filtered.sort((a, b) => b.updatedAt - a.updatedAt));
      };
      req.onerror = () => reject(req.error ?? new Error('listArtworks failed'));
    });
  }

  async getArtworkMeta(id: string): Promise<StoredArtworkMeta | null> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('artworks', 'readonly');
      const req = tx.objectStore('artworks').get(id);
      req.onsuccess = () => resolve((req.result as StoredArtworkMeta | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('getArtworkMeta failed'));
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
    return new Promise((resolve, reject) => {
      let purged = 0;
      const tx = db.transaction(['artworks', 'artwork_replays'], 'readwrite');
      const artStore = tx.objectStore('artworks');
      const replayStore = tx.objectStore('artwork_replays');
      const req = artStore.getAll();
      req.onsuccess = () => {
        const rows = (req.result as StoredArtworkMeta[] | undefined) ?? [];
        for (const row of rows) {
          if (typeof row.deletedAt === 'number' && row.deletedAt < cutoff) {
            artStore.delete(row.id);
            replayStore.delete(row.id);
            purged += 1;
          }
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
      const tx = db.transaction(['artworks', 'artwork_replays'], 'readwrite');
      tx.objectStore('artworks').put({
        ...meta,
        id: newId,
        createdAt: now,
        updatedAt: now,
        deletedAt: undefined,
      } satisfies StoredArtworkMeta);
      if (replay) {
        tx.objectStore('artwork_replays').put({
          ...replay,
          artworkId: newId,
        } satisfies StoredArtworkReplay);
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
      const tx = db.transaction(['artworks', 'artwork_replays', 'stickers', 'patterns'], 'readonly');
      const aReq = tx.objectStore('artworks').getAll();
      const rReq = tx.objectStore('artwork_replays').getAll();
      const sReq = tx.objectStore('stickers').getAll();
      const pReq = tx.objectStore('patterns').getAll();
      tx.oncomplete = () => {
        resolve({
          artworks: ((aReq.result as StoredArtworkMeta[] | undefined) ?? []).filter((a) => !a.deletedAt),
          replays: (rReq.result as StoredArtworkReplay[] | undefined) ?? [],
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
        ['artworks', 'artwork_replays', 'stickers', 'patterns', 'preferences'],
        'readwrite'
      );
      const artStore = tx.objectStore('artworks');
      const repStore = tx.objectStore('artwork_replays');
      const stkStore = tx.objectStore('stickers');
      const patStore = tx.objectStore('patterns');
      const prefStore = tx.objectStore('preferences');
      artStore.clear();
      repStore.clear();
      stkStore.clear();
      patStore.clear();
      for (const a of records.artworks) artStore.put(a);
      for (const r of records.replays) repStore.put(r);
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
      const tx = db.transaction('artwork_replays', 'readonly');
      const req = tx.objectStore('artwork_replays').get(artworkId);
      req.onsuccess = () => resolve((req.result as StoredArtworkReplay | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('getReplay failed'));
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
