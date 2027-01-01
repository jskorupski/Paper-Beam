import { describe, expect, it, vi } from 'vitest';
import { CURRENT_REPLAY_VERSION } from '../../src/core/constants';
import type { StoredArtworkMeta, StudioCommand } from '../../src/core/types';
import type { CanvasStack } from '../../src/render/canvas-stack';
import { runPurgeExpiredDeletedArtworksOp } from '../../src/storage/db-bulk-ops';
import { runCommitArtworkDeltaOp, runCommitUndoDeltaOp } from '../../src/storage/db-tile-ops';
import { createDefaultPreferences, loadPreferences, savePreferences } from '../../src/storage/prefs-store';
import { StudioDatabase } from '../../src/storage/studio-db';
import { enforceStorageQuotaGuardOp } from '../../src/ui/artwork-asset-refs';
import { ArtworkSessionManager } from '../../src/ui/artwork-session';
import { NotebookController } from '../../src/ui/notebook-controller';

function installWindowTimers() {
  const prevWin = globalThis.window;
  globalThis.window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    matchMedia: () => ({ matches: false }),
    localStorage: { getItem: () => null, setItem: () => undefined },
  } as unknown as Window & typeof globalThis;
  return () => {
    globalThis.window = prevWin;
  };
}

function makeMinimalStack(overrides?: Record<string, unknown>): CanvasStack {
  return {
    getDimensions: () => ({ width: 1600, height: 1200 }),
    getInitialSnapshot: () => ({
      width: 1600,
      height: 1200,
      paperId: 'warm_ivory' as const,
      coloringSheetId: null,
    }),
    getLayerCount: () => 1,
    getActivePaper: () => 'warm_ivory' as const,
    getActiveColoringPageId: () => null,
    getColoringPlacementLayout: () => null,
    getActiveLayerIndex: () => 0,
    getLayerMetaSnapshots: () => [{ visible: true, opacity: 1, blendMode: 'normal' as const }],
    isLineArtVisible: () => true,
    stickers: { getInstances: () => [], getCustomAsset: () => undefined },
    coloring: { getCustomAsset: () => undefined },
    history: { getAllCommands: () => [], getActiveCommands: () => [], getCursor: () => 0 },
    tileUndo: { collectSceneAssetRefs: () => [] },
    getActivePatternId: () => null,
    getActiveStrokeCount: () => 0,
    hasVisualMarks: () => true,
    isRestoredFromTileBundle: () => false,
    getLayerCanvases: () => [],
    captureAllPersistTiles: async () => [],
    captureSnapshotBuffers: async () => ({
      thumbnailBytes: new Uint8Array([1, 2, 3]).buffer,
      compositeBytes: new ArrayBuffer(0),
    }),
    consumeLastMutationDelta: () => ({
      dirtyPersistTiles: [],
      replaceAllTiles: false,
      commandCursorDelta: 1,
    }),
    resetInitialSnapshotToCurrent: vi.fn(),
    flushProceduralColoringCache: () => undefined,
    revertPendingRotationOrigin: () => false,
    ...overrides,
  } as unknown as CanvasStack;
}

describe('Quota Guard, IDB Open/Upgrade Resilience, Tombstones & Persistence Races', () => {
  it('enforces 80% quota boundary (0.80 vs 0.81), invokes clearColoringCache, and cascades deletes across all stores', async () => {
    const clearCache080 = vi.fn(async () => undefined);
    const purgeCalls080: number[] = [];
    const db080 = {
      clearColoringCache: clearCache080,
      purgeExpiredDeletedArtworks: async (ms: number) => {
        purgeCalls080.push(ms);
        return 0;
      },
      getStorageEstimate: async () => ({ usageBytes: 800, quotaBytes: 1000, ratio: 0.8 }),
    } as unknown as StudioDatabase;
    await enforceStorageQuotaGuardOp({ db: db080, referencedAssets: [] });
    expect(clearCache080).not.toHaveBeenCalled();
    expect(purgeCalls080).toEqual([7 * 24 * 3600 * 1000]);

    const clearCache081 = vi.fn(async () => undefined);
    const purgeCalls081: number[] = [];
    const db081 = {
      clearColoringCache: clearCache081,
      purgeExpiredDeletedArtworks: async (ms: number) => {
        purgeCalls081.push(ms);
        return 1;
      },
      getStorageEstimate: async () => ({ usageBytes: 810, quotaBytes: 1000, ratio: 0.81 }),
    } as unknown as StudioDatabase;
    await enforceStorageQuotaGuardOp({ db: db081, referencedAssets: [] });
    expect(clearCache081).toHaveBeenCalledTimes(1);
    expect(purgeCalls081).toEqual([7 * 24 * 3600 * 1000, 60_000]);

    // Real cascade deletion across artworks, artwork_tiles, artwork_commands, artwork_thumbnails, nextSeqByArtwork
    const prevKeyRange = globalThis.IDBKeyRange;
    globalThis.IDBKeyRange = {
      bound: (lower: unknown, upper: unknown) => ({ lower, upper }) as unknown as IDBKeyRange,
    } as unknown as typeof IDBKeyRange;
    try {
      const deletedLog: Array<{ store: string; key: unknown }> = [];
      const expiredTs = Date.now() - 120_000;
      const fakeDb = {
        transaction: () => {
          const tx = {
            oncomplete: null as (() => void) | null,
            onerror: null as (() => void) | null,
            onabort: null as (() => void) | null,
            abort: () => undefined,
            objectStore: (name: string) => ({
              getAll: () => {
                const req = { result: [] as unknown[], onsuccess: null as ((ev: unknown) => void) | null };
                if (name === 'artworks') {
                  req.result = [
                    { id: 'art-expired', deletedAt: expiredTs, referencedAssetIds: [] },
                    { id: 'art-keep', referencedAssetIds: [] },
                  ];
                }
                queueMicrotask(() => req.onsuccess?.({ target: req }));
                return req;
              },
              delete: (key: unknown) => {
                deletedLog.push({ store: name, key });
              },
            }),
          };
          void Promise.resolve()
            .then(() => Promise.resolve())
            .then(() => tx.oncomplete?.());
          return tx;
        },
      } as unknown as IDBDatabase;
      const nextSeq = new Map<string, number>([
        ['art-expired', 9],
        ['art-keep', 4],
      ]);
      const purged = await runPurgeExpiredDeletedArtworksOp(fakeDb, 60_000, nextSeq);
      expect(purged).toBe(1);
      expect(nextSeq.has('art-expired')).toBe(false);
      expect(nextSeq.get('art-keep')).toBe(4);
      expect(deletedLog.map((d) => d.store).sort()).toEqual([
        'artwork_commands',
        'artwork_thumbnails',
        'artwork_tiles',
        'artworks',
      ]);
    } finally {
      globalThis.IDBKeyRange = prevKeyRange;
    }
  });

  it('handles StudioDatabase.open() sync-throw, onerror, onblocked, additive non-destructive upgrade, and prefs SecurityError', async () => {
    const prevIdb = globalThis.indexedDB;
    const prevWin = globalThis.window;
    try {
      // 1. Sync throw resets dbPromise so a later retry opens cleanly
      let openAttempt = 0;
      const createdStores: string[] = [];
      const createdIndexes: string[] = [];
      const deleteStoreSpy = vi.fn();
      const existingStores = new Set<string>(['artworks', 'stickers']);
      const existingIndexesByStore = new Map<string, Set<string>>([
        ['artworks', new Set(['updatedAt'])],
        ['stickers', new Set(['createdAt'])],
      ]);

      const makeFakeStoreObj = (name: string) => {
        const idxSet = existingIndexesByStore.get(name) ?? new Set<string>();
        existingIndexesByStore.set(name, idxSet);
        return {
          indexNames: { contains: (idx: string) => idxSet.has(idx) },
          createIndex: (idx: string) => {
            idxSet.add(idx);
            createdIndexes.push(`${name}.${idx}`);
          },
          getAll: () => {
            const r = { result: [], onsuccess: null as (() => void) | null };
            queueMicrotask(() => r.onsuccess?.());
            return r;
          },
        };
      };

      const fakeDbHandle = {
        objectStoreNames: { contains: (name: string) => existingStores.has(name) },
        createObjectStore: (name: string) => {
          existingStores.add(name);
          createdStores.push(name);
          return makeFakeStoreObj(name);
        },
        deleteObjectStore: deleteStoreSpy,
        close: vi.fn(),
        onversionchange: null as (() => void) | null,
        onclose: null as (() => void) | null,
        transaction: () => {
          const tx = {
            oncomplete: null as (() => void) | null,
            onerror: null as (() => void) | null,
            onabort: null as (() => void) | null,
            abort: () => undefined,
            objectStore: (name: string) => makeFakeStoreObj(name),
          };
          queueMicrotask(() => tx.oncomplete?.());
          return tx;
        },
      };

      globalThis.indexedDB = {
        open: () => {
          openAttempt += 1;
          if (openAttempt === 1) throw new Error('SecurityError: sync blocked');
          const req = {
            result: fakeDbHandle,
            error: new Error('IDB open error'),
            transaction: { objectStore: (name: string) => makeFakeStoreObj(name) },
            onupgradeneeded: null as (() => void) | null,
            onsuccess: null as (() => void) | null,
            onerror: null as (() => void) | null,
            onblocked: null as (() => void) | null,
          };
          queueMicrotask(() => {
            if (openAttempt === 2) req.onerror?.();
            else if (openAttempt === 3) req.onblocked?.();
            else {
              req.onupgradeneeded?.();
              req.onsuccess?.();
            }
          });
          return req;
        },
      } as unknown as IDBFactory;

      const db = new StudioDatabase();
      await expect(db.countActiveArtworks()).rejects.toThrow('sync blocked');
      await expect(db.countActiveArtworks()).rejects.toThrow('IDB open error');
      await expect(db.countActiveArtworks()).rejects.toThrow('blocked');
      // 4th attempt succeeds after prior rejections reset dbPromise, upgrading additively without deleting existing stores!
      expect(await db.countActiveArtworks()).toBe(0);
      expect(deleteStoreSpy).not.toHaveBeenCalled();
      expect(createdStores).not.toContain('artworks');
      expect(createdStores).not.toContain('stickers');
      expect(createdStores).toContain('artwork_tiles');
      expect(createdStores).toContain('preferences');
      expect(createdIndexes).toContain('artworks.coloringSheetId');
      expect(createdIndexes).not.toContain('artworks.updatedAt');

      // 2. prefs-store localStorage SecurityError fallback
      globalThis.window = {
        matchMedia: () => ({ matches: false }),
        clearTimeout: () => undefined,
        localStorage: {
          getItem: () => {
            throw new Error('SecurityError');
          },
          setItem: () => {
            throw new Error('SecurityError');
          },
        },
      } as unknown as Window & typeof globalThis;
      expect(loadPreferences().tier).toBe('play');
      expect(() => savePreferences(createDefaultPreferences())).not.toThrow();
    } finally {
      globalThis.indexedDB = prevIdb;
      globalThis.window = prevWin;
    }
  });

  it('serializes softDeleteArtwork on persistTail, guards deletedArtworkIds tombstone, and prevents applyDeltaMetaOnStore resurrection', async () => {
    const restoreWin = installWindowTimers();
    const prevKeyRange = globalThis.IDBKeyRange;
    globalThis.IDBKeyRange = {
      bound: (l: unknown, u: unknown) => ({ l, u }) as unknown as IDBKeyRange,
    } as unknown as typeof IDBKeyRange;
    try {
      // 1. Direct DB-level guard: applyDeltaMetaOnStore skips deletedAt !== undefined (no resurrection!)
      const rows = new Map<string, StoredArtworkMeta>([
        [
          'art-tomb',
          {
            id: 'art-tomb',
            createdAt: 1,
            updatedAt: 2,
            deletedAt: 5000,
            width: 1600,
            height: 1200,
            layerCount: 1,
            paperId: 'warm_ivory',
            referencedAssetIds: [],
            thumbnailBytes: new ArrayBuffer(0),
            compositeBytes: new ArrayBuffer(0),
          },
        ],
      ]);
      const writes: string[] = [];
      const fakeDb = {
        transaction: () => {
          const tx = {
            oncomplete: null as (() => void) | null,
            onerror: null as (() => void) | null,
            onabort: null as (() => void) | null,
            abort: () => undefined,
            objectStore: (name: string) => ({
              get: (id: string) => {
                const req = { result: rows.get(id), onsuccess: null as (() => void) | null };
                queueMicrotask(() => req.onsuccess?.());
                return req;
              },
              put: () => writes.push(`${name}:put`),
              delete: () => writes.push(`${name}:delete`),
            }),
          };
          void Promise.resolve()
            .then(() => Promise.resolve())
            .then(() => tx.oncomplete?.());
          return tx;
        },
      } as unknown as IDBDatabase;

      await runCommitArtworkDeltaOp(
        fakeDb,
        {
          artworkId: 'art-tomb',
          revision: 2,
          commandCursor: 1,
          width: 1600,
          height: 1200,
          layerCount: 1,
          paperId: 'cold_press',
          activeLayerIndex: 0,
          layers: [{ visible: true, opacity: 1, blendMode: 'normal' }],
          lineArtVisible: true,
          stickers: [],
          referencedAssetIds: [],
          upserts: [],
          deletes: [],
          truncateFromSeq: 0,
        },
        new Map()
      );
      await runCommitUndoDeltaOp(fakeDb, {
        artworkId: 'art-tomb',
        revision: 3,
        commandCursor: 0,
        width: 1600,
        height: 1200,
        layerCount: 1,
        paperId: 'warm_ivory',
        activeLayerIndex: 0,
        layers: [{ visible: true, opacity: 1, blendMode: 'normal' }],
        lineArtVisible: true,
        stickers: [],
        referencedAssetIds: [],
        upserts: [],
        deletes: [],
      });
      expect(writes).toEqual([]);
      expect(rows.get('art-tomb')?.deletedAt).toBe(5000);

      // 2. Session-level serialization: softDeleteArtwork runs strictly after in-flight persist, tombstoning subsequent queued writes
      const order: string[] = [];
      let releaseFirst: () => void = () => undefined;
      const gate = new Promise<void>((r) => {
        releaseFirst = r;
      });
      const spyDb = {
        commitArtworkDelta: async () => {
          order.push('cmd:start');
          if (order.length === 1) await gate;
          order.push('cmd:end');
        },
        softDeleteArtwork: async () => {
          order.push('softDelete');
          return true;
        },
        restoreArtwork: async () => {
          order.push('restore');
          return true;
        },
      } as unknown as StudioDatabase;
      const session = new ArtworkSessionManager(spyDb, makeMinimalStack());
      const prefs = createDefaultPreferences();
      const cmd: StudioCommand = { kind: 'set_paper', id: 1, paperId: 'cold_press' };

      const p1 = session.persistCommand('art-del-race', cmd, prefs);
      // Let p1 enter commitArtworkDelta before softDeleteArtwork is queued
      await Promise.resolve();
      await Promise.resolve();
      const pDel = session.softDeleteArtwork('art-del-race');
      // Queued after tombstone -> MUST skip DB commit completely!
      const pLate = session.persistCommand('art-del-race', cmd, prefs);
      releaseFirst();
      await Promise.all([p1, pDel, pLate]);
      expect(order).toEqual(['cmd:start', 'cmd:end', 'softDelete']);

      // Restore clears tombstone so subsequent commits proceed
      expect(await session.restoreArtwork('art-del-race')).toBe(true);
      await session.persistCommand('art-del-race', cmd, prefs);
      expect(order).toEqual(['cmd:start', 'cmd:end', 'softDelete', 'restore', 'cmd:start', 'cmd:end']);
    } finally {
      globalThis.IDBKeyRange = prevKeyRange;
      restoreWin();
    }
  });

  it('prevents blank WarmNotebookCache stash on concurrent switch, coalesces flushSnapshotNow, preserves legacy v1 Clear->Undo, and excludes activePatternId from persisted refs', async () => {
    const restoreWin = installWindowTimers();
    try {
      const prefs = createDefaultPreferences();

      // 1. Concurrent NotebookController switch while restoring sheet A never stashes cleared blank A into WarmNotebookCache
      let releaseRestoreA: () => void = () => undefined;
      const restoreAGate = new Promise<void>((r) => {
        releaseRestoreA = r;
      });
      let activeId = 'init';
      let storedCount = 0;
      const mockDb = {
        getArtworkFastBundle: async (id: string) =>
          id === 'art-A'
            ? {
                meta: {
                  id: 'art-A',
                  createdAt: 1,
                  updatedAt: 2,
                  width: 1600,
                  height: 1200,
                  layerCount: 1,
                  paperId: 'warm_ivory' as const,
                  revision: 2,
                  commandCursor: 3,
                  referencedAssetIds: [],
                  thumbnailBytes: new ArrayBuffer(0),
                  compositeBytes: new ArrayBuffer(0),
                },
                tiles: [],
              }
            : null,
        getReplay: async () => null,
        getArtworkMeta: async () => null,
      } as unknown as StudioDatabase;
      const mockStack = makeMinimalStack({
        restoreFromTileBundle: async (
          _m: unknown,
          _t: unknown,
          _tier: unknown,
          isCancelled?: () => boolean
        ) => {
          await restoreAGate;
          return !isCancelled?.();
        },
        resizeArtboard: () => undefined,
        resetBlankArtboard: () => undefined,
        setPaper: () => undefined,
        setLineArtVisible: () => undefined,
      });
      const session = new ArtworkSessionManager(mockDb, mockStack);
      const notebooks = new NotebookController({
        db: mockDb,
        stack: mockStack,
        session,
        shell: { dataset: {} } as HTMLElement,
        getPrefs: () => prefs,
        getMode: () => 'draw',
        setMode: () => undefined,
        getActiveArtworkId: () => activeId,
        setActiveArtworkId: (id) => (activeId = id),
        getStoredCommandCount: () => storedCount,
        setStoredCommandCount: (n) => (storedCount = n),
        closeStickerDrawer: () => undefined,
        closePopovers: () => undefined,
        prepareToolForFreshSheet: () => undefined,
        applySmartInitialCamera: () => undefined,
        syncAllUi: () => undefined,
        playClearFeedback: () => undefined,
      });

      const openA = notebooks.openArtworkById('art-A', { skipStash: true });
      await Promise.resolve();
      // While art-A restore is still awaiting, user switches to Blank sheet -> art-A MUST NOT be stashed blank!
      const openBlank = notebooks.openBlankDrawSheet(false);
      releaseRestoreA();
      await Promise.all([openA, openBlank]);
      expect(session.warmCache.get('art-A')).toBeNull();

      // 2. flushSnapshotNow coalesces concurrent calls for same (artworkId, revision) and resets flushingCount on throw
      let captureCalls = 0;
      let releaseCapture: () => void = () => undefined;
      const capGate = new Promise<void>((r) => {
        releaseCapture = r;
      });
      const thumbSaves = vi.fn(async () => undefined);
      const snapStack = makeMinimalStack({
        captureSnapshotBuffers: async () => {
          captureCalls += 1;
          await capGate;
          return { thumbnailBytes: new Uint8Array([9]).buffer, compositeBytes: new ArrayBuffer(0) };
        },
      });
      const snapSession = new ArtworkSessionManager(
        {
          saveArtworkThumbnail: thumbSaves,
          saveArtworkSnapshot: vi.fn(async () => undefined),
        } as unknown as StudioDatabase,
        snapStack
      );
      snapSession.setArtworkState('art-snap', 3, 2, 1);
      const f1 = snapSession.flushSnapshotNow('art-snap', prefs);
      const f2 = snapSession.flushSnapshotNow('art-snap', prefs);
      releaseCapture();
      await Promise.all([f1, f2]);
      expect(captureCalls).toBe(1);
      expect(thumbSaves).toHaveBeenCalledTimes(1);

      // 3. Legacy v1 Clear -> Undo defers replayVersion=2 upgrade until first post-clear visual stroke
      const legacyCommits: Array<{
        replayVersion?: number;
        truncateFromSeq?: number;
        hasReplayableMarks?: boolean;
        referencedAssetIds: string[];
      }> = [];
      let visualMarks = false;
      const resetInitialSpy = vi.fn();
      const legacyStack = makeMinimalStack({
        hasVisualMarks: () => visualMarks,
        getActivePatternId: () => 'pat-custom-ui-only',
        resetInitialSnapshotToCurrent: resetInitialSpy,
      });
      const legacyDb = {
        commitArtworkDelta: async (p: {
          replayVersion?: number;
          truncateFromSeq?: number;
          hasReplayableMarks?: boolean;
          referencedAssetIds: string[];
        }) => {
          legacyCommits.push({
            replayVersion: p.replayVersion,
            truncateFromSeq: p.truncateFromSeq,
            hasReplayableMarks: p.hasReplayableMarks,
            referencedAssetIds: p.referencedAssetIds,
          });
        },
        commitUndoDelta: async () => undefined,
        purgeExpiredDeletedArtworks: async (_ms: number, protectedIds?: ReadonlySet<string>) => {
          expect(protectedIds?.has('pat-custom-ui-only')).toBe(true);
          return 0;
        },
        getStorageEstimate: async () => ({ usageBytes: 10, quotaBytes: 1000, ratio: 0.01 }),
      } as unknown as StudioDatabase;

      const legacySession = new ArtworkSessionManager(legacyDb, legacyStack);
      legacySession.setArtworkState('art-v1', 2, 5, 2, 1);

      // Clear on legacy v1 sheet -> keeps replayVersion=1, sets hasReplayableMarks=false, does NOT truncate to 0 yet!
      await legacySession.persistCommand(
        'art-v1',
        { kind: 'clear_layer', id: 10, layerIndex: 0, allLayers: true },
        prefs
      );
      expect(legacyCommits[0].replayVersion).toBe(1);
      expect(legacyCommits[0].hasReplayableMarks).toBe(false);
      expect(legacyCommits[0].truncateFromSeq).toBe(5);
      // activePatternId MUST NOT leak into persisted referencedAssetIds
      expect(legacyCommits[0].referencedAssetIds).not.toContain('pat-custom-ui-only');
      expect(resetInitialSpy).not.toHaveBeenCalled();

      // Undo the Clear -> clears pendingLegacyClearUpgrade so drawing later does NOT wipe legacy cursor
      await legacySession.persistUndoRedoOrReorder('art-v1', prefs);
      visualMarks = true;
      await legacySession.persistCommand(
        'art-v1',
        {
          kind: 'stroke',
          id: 11,
          layerIndex: 0,
          tool: 'crayon',
          color: '#EE3233',
          size: 20,
          opacity: 1,
          symmetry: 'none',
          slotIndex: 0,
          seed: 1,
          points: [{ x: 1, y: 1, p: 0.5, t: 0, a: 0, dt: 0 }],
        },
        prefs
      );
      expect(legacyCommits[1].replayVersion).toBe(1);
      expect(resetInitialSpy).not.toHaveBeenCalled();

      // Clear again + draw visual stroke WITHOUT undoing -> NOW upgrades to v2 and truncates from seq 0!
      visualMarks = false;
      await legacySession.persistCommand(
        'art-v1',
        { kind: 'clear_layer', id: 12, layerIndex: 0, allLayers: true },
        prefs
      );
      visualMarks = true;
      await legacySession.persistCommand(
        'art-v1',
        {
          kind: 'stroke',
          id: 13,
          layerIndex: 0,
          tool: 'crayon',
          color: '#EE3233',
          size: 20,
          opacity: 1,
          symmetry: 'none',
          slotIndex: 0,
          seed: 2,
          points: [{ x: 2, y: 2, p: 0.5, t: 0, a: 0, dt: 0 }],
        },
        prefs
      );
      expect(legacyCommits[3].replayVersion).toBe(CURRENT_REPLAY_VERSION);
      expect(legacyCommits[3].truncateFromSeq).toBe(0);
      expect(resetInitialSpy).toHaveBeenCalledTimes(1);

      // activePatternId IS still shielded in live enforceStorageQuotaGuard
      await legacySession.enforceStorageQuotaGuard();
    } finally {
      restoreWin();
    }
  });

  it('recovers from QuotaExceededError via clearColoringCache + retry, latches needsFullTileResync on double failure without poisoning persistTail, and coalesces rapid pendingUndoQueue entries', async () => {
    const restoreWin = installWindowTimers();
    try {
      const prefs = createDefaultPreferences();
      const quotaErr = Object.assign(new Error('QuotaExceeded'), { name: 'QuotaExceededError' });
      let attempts = 0;
      const clearCacheSpy = vi.fn(async () => undefined);
      const storageFullToast = vi.fn();
      const replaceFlags: boolean[] = [];

      const qDb = {
        clearColoringCache: clearCacheSpy,
        purgeExpiredDeletedArtworks: vi.fn(async () => 0),
        getStorageEstimate: async () => ({ usageBytes: 900, quotaBytes: 1000, ratio: 0.9 }),
        commitArtworkDelta: async (p: { replaceAllTiles?: boolean }) => {
          attempts += 1;
          replaceFlags.push(Boolean(p.replaceAllTiles));
          if (attempts <= 2) throw quotaErr; // Double failure -> sets needsFullTileResync + triggers storageFull toast
        },
        commitUndoDelta: vi.fn(async () => undefined),
      } as unknown as StudioDatabase;

      const qSession = new ArtworkSessionManager(qDb, makeMinimalStack());
      qSession.setOnStorageFull(storageFullToast);
      qSession.setArtworkState('art-q', 1, 2, 0);
      const cmd: StudioCommand = { kind: 'set_paper', id: 1, paperId: 'cold_press' };

      await expect(qSession.persistCommand('art-q', cmd, prefs)).rejects.toThrow('QuotaExceeded');
      expect(clearCacheSpy).toHaveBeenCalledTimes(1);
      expect(storageFullToast).toHaveBeenCalledTimes(1);
      // Double failure leaves commandCursor unchanged and persistTail unpoisoned
      expect(qSession.getArtworkCommandCursor('art-q')).toBe(2);

      // Next commit succeeds with needsFullTileResync forcing replaceAllTiles: true
      expect(await qSession.persistCommand('art-q', cmd, prefs)).toBe(3);
      expect(replaceFlags.at(-1)).toBe(true);

      // Coalescing 2 rapid pendingUndoQueue entries sums cursorDelta and unions replaceAllTiles
      let releaseGate: () => void = () => undefined;
      const gate = new Promise<void>((r) => {
        releaseGate = r;
      });
      const undoCommits: Array<{ commandCursor: number; replaceAllTiles?: boolean }> = [];
      let deltaIdx = 0;
      const deltas = [
        { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: 1 },
        { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: -1 },
        { dirtyPersistTiles: [], replaceAllTiles: true, commandCursorDelta: -1 },
      ];
      const uDb = {
        commitArtworkDelta: async () => {
          await gate;
        },
        commitUndoDelta: async (p: { commandCursor: number; replaceAllTiles?: boolean }) => {
          undoCommits.push({ commandCursor: p.commandCursor, replaceAllTiles: p.replaceAllTiles });
        },
      } as unknown as StudioDatabase;
      const uStack = makeMinimalStack({
        consumeLastMutationDelta: () => deltas[deltaIdx++] ?? deltas[0],
      });
      const uSession = new ArtworkSessionManager(uDb, uStack);
      uSession.setArtworkState('art-u', 1, 4, 0);

      const pCmd = uSession.persistCommand('art-u', cmd, prefs); // cursor 4 -> 5
      const pU1 = uSession.persistUndoRedoOrReorder('art-u', prefs); // -1
      const pU2 = uSession.persistUndoRedoOrReorder('art-u', prefs); // -1 + replaceAllTiles=true
      releaseGate();
      await Promise.all([pCmd, pU1, pU2]);
      expect(undoCommits).toEqual([{ commandCursor: 3, replaceAllTiles: true }]);
    } finally {
      restoreWin();
    }
  });
});
