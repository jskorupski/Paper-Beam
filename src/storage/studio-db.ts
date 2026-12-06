import { IDB_NAME, IDB_VERSION } from '../core/constants';
import type {
  PaperId,
  PatternAsset,
  StickerAsset,
  StoredArtworkMeta,
  StoredArtworkReplay,
  StudioCommand,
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
    metaSeed: { width: number; height: number; layerCount: number; paperId: PaperId }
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
            referencedAssetIds: [],
            thumbnailBytes: emptyBuf,
            compositeBytes: emptyBuf,
          } satisfies StoredArtworkMeta);
        } else {
          existing.updatedAt = now;
          existing.paperId = metaSeed.paperId;
          artStore.put(existing);
        }
      };

      tx.oncomplete = () => resolve(count);
      tx.onerror = () => reject(tx.error ?? new Error('appendReplayCommand failed'));
    });
  }

  async saveArtworkSnapshot(
    artworkId: string,
    thumbnailBytes: ArrayBuffer,
    compositeBytes: ArrayBuffer,
    paperId: PaperId
  ): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('artworks', 'readwrite');
      const store = tx.objectStore('artworks');
      const req = store.get(artworkId);
      req.onsuccess = () => {
        const existing = req.result as StoredArtworkMeta | undefined;
        if (!existing) return;
        existing.updatedAt = Date.now();
        existing.paperId = paperId;
        existing.thumbnailBytes = thumbnailBytes;
        existing.compositeBytes = compositeBytes;
        store.put(existing);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('saveArtworkSnapshot failed'));
    });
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

  async listVisibleStickers(): Promise<StickerAsset[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('stickers', 'readonly');
      const req = tx.objectStore('stickers').getAll();
      req.onsuccess = () => {
        const list = (req.result as StickerAsset[] | undefined) ?? [];
        resolve(list.filter((s) => s.trayVisible).sort((a, b) => b.createdAt - a.createdAt));
      };
      req.onerror = () => reject(req.error ?? new Error('listVisibleStickers failed'));
    });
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

  async listVisiblePatterns(): Promise<PatternAsset[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('patterns', 'readonly');
      const req = tx.objectStore('patterns').getAll();
      req.onsuccess = () => {
        const list = (req.result as PatternAsset[] | undefined) ?? [];
        resolve(list.filter((p) => p.trayVisible).sort((a, b) => b.createdAt - a.createdAt));
      };
      req.onerror = () => reject(req.error ?? new Error('listVisiblePatterns failed'));
    });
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
