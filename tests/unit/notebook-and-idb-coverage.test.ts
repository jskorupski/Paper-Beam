import { afterEach, describe, expect, it, vi } from 'vitest';
import { CURRENT_REPLAY_VERSION } from '../../src/core/constants';
import type { StoredArtworkMeta, StudioCommand } from '../../src/core/types';
import { WarmNotebookCache } from '../../src/render/tile-store';
import { runDuplicateArtworkOp } from '../../src/storage/db-bulk-ops';
import {
  runFindArtworkByColoringSheetIdOp,
  runGetArtworkFastBundleOp,
  runIdbTx,
} from '../../src/storage/db-tile-ops';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import { StudioDatabase } from '../../src/storage/studio-db';
import {
  hydrateAssetsForCommandsOp,
  hydrateCustomAssetsOp,
  persistUndoRedoOrReorderOp,
} from '../../src/ui/artwork-undo-persist';
import { runOpenArtworkByIdOp, runRestoreLatestOnBootOp } from '../../src/ui/notebook-restore-ops';
import { createUiDomEnv, RichEl } from './dom-test-helpers';

type RestoreHost = Parameters<typeof runRestoreLatestOnBootOp>[0];
type PersistHost = Parameters<typeof persistUndoRedoOrReorderOp>[0];
type DeltaArg = Parameters<StudioDatabase['commitArtworkDelta']>[0];
type HydrateStack = Parameters<typeof hydrateCustomAssetsOp>[0]['stack'];
type KP = string | string[];
type Spy = ReturnType<typeof vi.fn>;
type Split<S extends string> = S extends `${infer H} ${infer T}` ? H | Split<T> : S;
type OnOk = ((e: { target: unknown }) => void) | null;
type Row = { k: unknown; pk: unknown; v: unknown };
type Store = { kp: KP; rows: Map<string, { k: unknown; v: unknown }>; idx: Map<string, KP> };
type DbHandle = { closed: boolean; onversionchange: (() => void) | null; onclose: (() => void) | null };

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});
function patchGlobal(key: string, value: unknown) {
  const prev = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  cleanups.push(() => {
    if (prev) Object.defineProperty(globalThis, key, prev);
    else delete (globalThis as Record<string, unknown>)[key];
  });
}
const withDom = () => cleanups.push(createUiDomEnv(1024, 768).restore);
const bytes = (...a: number[]) => new Uint8Array(a).buffer;
const u8 = (b?: ArrayBuffer) => [...new Uint8Array(b ?? new ArrayBuffer(0))];
const rejectFn = (e: Error | string) => vi.fn(() => Promise.reject(typeof e === 'string' ? new Error(e) : e));
const noopAsync = async () => undefined;
const spyMap = <S extends string>(s: S, fn?: (...a: unknown[]) => unknown) =>
  Object.fromEntries(s.split(' ').map((k) => [k, fn ? vi.fn(fn) : vi.fn()])) as Record<Split<S>, Spy>;

// Minimal in-memory FakeIDB shim (microtask-driven, zero real-time sleeps)
const FakeKeyRange = { bound: (lo: unknown, hi: unknown) => ({ __kr: 1 as const, lo, hi }) };
function cmp(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const d = cmp(a[i], b[i]);
      if (d !== 0) return d;
    }
    return a.length - b.length;
  }
  return typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : 1;
}
function matchQ(k: unknown, q: unknown): boolean {
  if (q == null) return true;
  if (typeof q === 'object' && '__kr' in q && 'lo' in q && 'hi' in q) {
    return cmp(k, q.lo) >= 0 && cmp(k, q.hi) <= 0;
  }
  return cmp(k, q) === 0;
}
const keyOf = (v: unknown, kp: string | string[]) =>
  Array.isArray(kp) ? kp.map((k) => (v as Record<string, unknown>)[k]) : (v as Record<string, unknown>)[kp];
const clone = <T>(v: T): T => (v && typeof v === 'object' ? ({ ...v } as T) : v);

function makeTx(stores: Map<string, Store>, failErr?: Error | null) {
  let done = false;
  let pending = 0;
  let chain = Promise.resolve();
  const mkReq = <T>() => ({ result: undefined as T | undefined, onsuccess: null as OnOk });
  const finish = () => {
    if (done || pending > 0) return;
    done = true;
    tx.oncomplete?.();
  };
  const enq = (fn: () => void) => {
    if (done) return;
    pending += 1;
    chain = chain.then(() => {
      pending -= 1;
      if (done) return;
      if (failErr !== undefined) {
        done = true;
        tx.error = failErr;
        tx.onerror?.();
        return;
      }
      fn();
      if (pending === 0) queueMicrotask(finish);
    });
  };
  const req = <T>(fn: () => T) => {
    const r = mkReq<T>();
    enq(() => {
      r.result = fn();
      r.onsuccess?.({ target: r });
    });
    return r;
  };
  const sortRows = (list: Row[], query?: unknown) =>
    list.filter((r) => matchQ(r.k, query)).sort((a, b) => cmp(a.k, b.k) || cmp(a.pk, b.pk));
  const view = (listFn: () => Row[]) => ({
    getAll: (query?: unknown) => req(() => sortRows(listFn(), query).map((r) => clone(r.v))),
    openCursor: (range?: unknown, dir?: IDBCursorDirection) => {
      const r = mkReq<unknown>();
      enq(() => {
        const items = sortRows(listFn(), range);
        if (dir === 'prev') items.reverse();
        let i = 0;
        const step = () => {
          const it = items[i];
          i += 1;
          r.result = it
            ? { key: it.k, primaryKey: it.pk, value: clone(it.v), continue: () => enq(step) }
            : null;
          r.onsuccess?.({ target: r });
        };
        step();
      });
      return r;
    },
  });
  const tx = {
    error: null as Error | null,
    oncomplete: null as (() => void) | null,
    onerror: null as (() => void) | null,
    onabort: null as (() => void) | null,
    abort() {
      if (done) return;
      done = true;
      queueMicrotask(() => tx.onabort?.());
    },
    objectStore(name: string) {
      const s = stores.get(name);
      if (!s) throw new Error(`Unknown store: ${name}`);
      const vals = () => [...s.rows.values()];
      return {
        ...view(() => vals().map((r) => ({ k: r.k, pk: r.k, v: r.v }))),
        indexNames: { contains: (i: string) => s.idx.has(i) },
        createIndex: (i: string, kp: string | string[]) => void s.idx.set(i, kp),
        get: (k: unknown) => req(() => clone(s.rows.get(JSON.stringify(k))?.v)),
        put: (v: unknown) =>
          req(() => {
            const k = keyOf(v, s.kp);
            s.rows.set(JSON.stringify(k), { k, v: clone(v) });
            return k;
          }),
        delete: (query: unknown) =>
          req(() => {
            for (const [hk, r] of s.rows) if (matchQ(r.k, query)) s.rows.delete(hk);
          }),
        index: (i: string) => {
          const kp = s.idx.get(i);
          if (!kp) throw new Error(`Unknown index: ${i}`);
          return view(() =>
            vals()
              .map((r) => ({ k: keyOf(r.v, kp), pk: r.k, v: r.v }))
              .filter((r) => r.k !== undefined)
          );
        },
      };
    },
  };
  queueMicrotask(finish);
  return tx;
}

function createFakeIdbEnv() {
  const stores = new Map<string, Store>();
  const handles: DbHandle[] = [];
  const env = {
    stores,
    handles,
    openCount: 0,
    nextTx: 'ok' as 'ok' | { failErr: Error | null },
    latestDb: () => handles[handles.length - 1] as unknown as IDBDatabase,
  };
  patchGlobal('IDBKeyRange', FakeKeyRange);
  patchGlobal('indexedDB', {
    open: () => {
      env.openCount += 1;
      const r: Record<string, unknown> = { result: null, transaction: null, error: null };
      queueMicrotask(() => {
        const h: DbHandle & Record<string, unknown> = {
          closed: false,
          onversionchange: null,
          onclose: null,
          objectStoreNames: { contains: (n: string) => stores.has(n) },
          createObjectStore: (n: string, opts: { keyPath: string | string[] }) => {
            stores.set(n, { kp: opts.keyPath, rows: new Map(), idx: new Map() });
            return makeTx(stores).objectStore(n);
          },
          close: () => void Object.assign(h, { closed: true }),
          transaction: () => {
            const m = env.nextTx;
            env.nextTx = 'ok';
            return makeTx(stores, typeof m === 'object' ? m.failErr : undefined);
          },
        };
        handles.push(h);
        r.result = h;
        if (stores.size === 0) {
          r.transaction = makeTx(stores);
          (r.onupgradeneeded as (() => void) | null)?.();
          r.transaction = null;
        }
        (r.onsuccess as (() => void) | null)?.();
      });
      return r;
    },
  });
  return env;
}

// Compact fixtures (return lines <= 106 chars so Biome never wraps them)
const L0 = [{ visible: true, opacity: 1, blendMode: 'normal' as const }];
const A1 = { width: 1600, height: 1200, layerCount: 1, paperId: 'warm_ivory' as const };
const A2 = { referencedAssetIds: [] as string[], revision: 1, commandCursor: 1 };
const A3 = { activeLayerIndex: 0, layers: L0, lineArtVisible: true, stickers: [] };
const STK0 = { createdAt: 10, width: 16, height: 16, finish: 'matte' as const };
const PAT0 = { createdAt: 20, width: 16, height: 16, tiling: 'grid' as const };
function mkMeta(id: string, o?: Partial<StoredArtworkMeta>): StoredArtworkMeta {
  const t = { thumbnailBytes: bytes(), compositeBytes: bytes(), replayVersion: CURRENT_REPLAY_VERSION };
  return { id, createdAt: 1000, updatedAt: 2000, ...A1, ...A2, ...t, ...o };
}
const TILE0 = { layer: 0, ty: 0, w: 256, h: 256, codec: 1 as const };
const mkTile = (artworkId: string, tx = 0) => ({ ...TILE0, artworkId, tx, bytes: bytes(9, 8) });
const P0 = { x: 10, y: 20, p: 0.5, t: 0, a: 0, dt: 0 };
const P1 = { x: 30, y: 40, p: 0.6, t: 0, a: 0, dt: 16 };
const S1 = { kind: 'stroke' as const, layerIndex: 0, tool: 'crayon' as const, color: '#EE3233' };
const S2 = { size: 20, opacity: 1, symmetry: 'none' as const, slotIndex: 0, seed: 1337, points: [P0, P1] };
const mkStroke = (id: number): StudioCommand => ({ ...S1, ...S2, id });
const D_BASE = { ...A1, ...A2, ...A3, upserts: [], deletes: [] };
const mkDelta = (artworkId: string, o?: Partial<DeltaArg>): DeltaArg => ({ artworkId, ...D_BASE, ...o });
const mkStk = (id: string, trayVisible = true) => ({ ...STK0, id, trayVisible, rgbaBytes: bytes(1) });
const mkPat = (id: string, trayVisible = true) => ({ ...PAT0, id, trayVisible, rgbaBytes: bytes(2) });
const bundleOf = (meta: StoredArtworkMeta, tiles = [mkTile(meta.id)]) => vi.fn(async () => ({ meta, tiles }));
const replayOf = (artworkId: string) => vi.fn(async () => ({ artworkId, seed: 7, commands: [mkStroke(1)] }));

function makeRestoreHarness(o?: Record<string, Record<string, unknown>>) {
  const prefs = { ...createDefaultPreferences(), ...o?.prefs };
  const shell = new RichEl('div');
  const warmCache = new WarmNotebookCache();
  const st = { mode: 'draw', id: 'init-art', loaded: false, epoch: 0, seq: 0 };
  const db = {
    ...spyMap('getLatestArtworkId getArtworkFastBundle getReplay getArtworkMeta', async () => null),
    ...o?.db,
  };
  const stack = {
    ...spyMap('resizeArtboard setPaper resetBlankArtboard setLineArtVisible applyRestoredActiveLayer'),
    ...spyMap('restoreFromTileBundle replayFromCommands', async () => true),
    ...spyMap('getActiveStrokeCount', () => 0),
    ...spyMap('hasVisualMarks', () => false),
    getActivePaper: vi.fn(() => prefs.activePaper),
    getActiveColoringPageId: vi.fn(() => null as string | null),
    setInitialColoringPage: vi.fn(noopAsync),
    ...o?.stack,
  };
  const session = {
    warmCache,
    ...spyMap('cancelPendingSnapshot setArtworkState'),
    ...spyMap('hydrateAssetsForIds hydrateAssetsForCommands materializeTilesForArtwork', noopAsync),
    ...o?.session,
  };
  const refs = { db, stack, session, shell, stashActiveForSwitch: vi.fn(noopAsync) };
  const getters = { getPrefs: () => prefs, getMode: () => st.mode, getActiveArtworkId: () => st.id };
  const epochs = { nextSwitchEpoch: () => ++st.epoch, getSwitchEpoch: () => st.epoch };
  const host = {
    ...spyMap('setStoredCommandCount closeStickerDrawer prepareToolForFreshSheet applySmartInitialCamera'),
    ...spyMap('rememberActivePointer markActiveNotebookPersisted syncPointersFromPrefs syncAllUi'),
    ...refs,
    ...getters,
    ...epochs,
    setMode: (mode: string) => void Object.assign(st, { mode }),
    setActiveArtworkId: (id: string) => void Object.assign(st, { id }),
    setActiveSheetLoaded: (loaded: boolean) => void Object.assign(st, { loaded }),
    allocateArtworkId: (p = 'art') => `${p}-${++st.seq}`,
  } as unknown as RestoreHost;
  return { host, prefs, shell, warmCache, stack, session, st, bump: () => ++st.epoch };
}

// 1. Cold-boot restore & switch races (notebook-restore-ops & notebook-helpers)
describe('Notebook Cold-Boot Restore & Switch Races', () => {
  const runBoot = runRestoreLatestOnBootOp;
  const runOpen = runOpenArtworkByIdOp;
  const boot = (o: Parameters<typeof makeRestoreHarness>[0], force = false) => {
    const h = makeRestoreHarness(o);
    return runBoot(h.host, force).then((ok) => ({ ...h, ok }));
  };

  it('runs stale lastActiveArtworkId waterfall -> getLatestArtworkId -> clearStaleActivePrefs and fallback bundle', async () => {
    withDom();
    const stale = { lastActiveArtworkId: 'stale-1', lastActiveWidth: 1600, lastActiveColoringSheetId: 'cat' };
    const h1 = makeRestoreHarness({ prefs: stale });
    expect(await runBoot(h1.host, false)).toBe(false);
    const { lastActiveArtworkId: a, lastActiveWidth: w, lastActiveColoringSheetId: c } = h1.prefs;
    expect(a ?? w ?? c).toBeUndefined();

    h1.prefs.lastActiveArtworkId = 'stale-2';
    expect([await runBoot(h1.host, true), h1.st.id]).toEqual([true, 'art-1']);
    expect(h1.stack.resetBlankArtboard).toHaveBeenCalledTimes(1);

    const latest = mkMeta('art-l', { revision: 3, commandCursor: 2 });
    const getB = vi.fn(async (id: string) => (id === 'art-l' ? { meta: latest, tiles: [mkTile(id)] } : null));
    const lDb = { getLatestArtworkId: vi.fn(async () => 'art-l'), getArtworkFastBundle: getB };
    const r2 = await boot({ prefs: { lastActiveArtworkId: 'stale-gone' }, db: lDb });
    expect([r2.ok, r2.st.id, r2.st.loaded]).toEqual([true, 'art-l', true]);
  });

  it('guards user strokes/marks and falls back from tile-restore throw -> replay -> blank/coloring meta', async () => {
    withDom();
    const meta = mkMeta('art-c', { revision: 2, coloringSheetId: 'page-fox', lineArtVisible: false });
    const cDb = { getArtworkFastBundle: bundleOf(meta) };
    const g1 = await boot({
      prefs: { lastActiveArtworkId: 'art-c' },
      db: cDb,
      stack: { getActiveStrokeCount: vi.fn(() => 1) },
    });
    expect(g1.ok).toBe(false);

    const mDb = { getLatestArtworkId: vi.fn(async () => 'art-leg'), getReplay: replayOf('art-leg') };
    const hMark = makeRestoreHarness({ db: mDb, stack: { hasVisualMarks: vi.fn(() => true) } });
    expect([await runBoot(hMark.host, false), await runBoot(hMark.host, true)]).toEqual([false, true]);

    const sPrefs = { lastActiveArtworkId: 'art-c', tier: 'studio' };
    const fbDb = { ...cDb, getReplay: replayOf('art-c') };
    const fbSt = {
      restoreFromTileBundle: rejectFn('corrupt'),
      getActiveColoringPageId: vi.fn(() => 'page-fox'),
    };
    const fb = await boot({ prefs: sPrefs, db: fbDb, stack: fbSt });
    expect([fb.ok, fb.shell.dataset.mode]).toEqual([true, 'color']);
    expect(fb.stack.replayFromCommands).toHaveBeenCalledTimes(1);
    expect(fb.stack.setLineArtVisible).toHaveBeenCalledWith(false);
    expect(fb.session.materializeTilesForArtwork).toHaveBeenCalledTimes(1);

    const hMeta = makeRestoreHarness({
      prefs: sPrefs,
      db: cDb,
      stack: { restoreFromTileBundle: rejectFn('decode') },
    });
    expect([await runBoot(hMeta.host, false), await runBoot(hMeta.host, true)]).toEqual([false, true]);
    expect(hMeta.stack.setInitialColoringPage).toHaveBeenCalledWith('page-fox', 'studio', undefined);
    expect(hMeta.stack.setLineArtVisible).toHaveBeenCalledWith(false);

    const zero = mkMeta('art-0', { revision: 0, commandCursor: 0, coloringSheetId: 'page-owl' });
    const zDb = { getArtworkFastBundle: bundleOf(zero, []) };
    const z = await boot({ prefs: { lastActiveArtworkId: 'art-0' }, db: zDb });
    expect(z.ok).toBe(true);
    expect(z.stack.setInitialColoringPage).toHaveBeenCalledWith('page-owl', 'play', undefined);
  });

  it('cancels on stale switchEpoch, invalidates failed warm cache, and handles open DB rejection fallbacks', async () => {
    withDom();
    const meta = mkMeta('art-r', { revision: 2 });
    const pR = { lastActiveArtworkId: 'art-r' };
    let bumpBoot = () => 0;
    const staleB = vi.fn(async () => {
      bumpBoot();
      return { meta, tiles: [mkTile('art-r')] };
    });
    const hBoot = makeRestoreHarness({ prefs: pR, db: { getArtworkFastBundle: staleB } });
    bumpBoot = hBoot.bump;
    expect(await runBoot(hBoot.host, false)).toBe(false);
    expect(hBoot.stack.restoreFromTileBundle).not.toHaveBeenCalled();

    const hyS = { hydrateAssetsForIds: vi.fn(async () => void hHyd.bump()) };
    const hHyd = makeRestoreHarness({
      prefs: pR,
      db: { getArtworkFastBundle: bundleOf(meta) },
      session: hyS,
    });
    expect([await runBoot(hHyd.host, false), hHyd.st.loaded]).toEqual([false, false]);

    const rej = () => Promise.reject(new Error('idb'));
    const rejDb = spyMap('getArtworkFastBundle getReplay getArtworkMeta', rej);
    const hOpen = makeRestoreHarness({ db: rejDb, stack: { restoreFromTileBundle: rejectFn('warm') } });
    const warm = { artworkId: 'art-r', meta, tiles: [mkTile('art-r')], storedCommandCount: 1, revision: 2 };
    hOpen.warmCache.put(warm);
    expect([await runOpen(hOpen.host, 'art-r'), hOpen.warmCache.get('art-r')]).toEqual([true, null]);
    expect(hOpen.stack.resetBlankArtboard).toHaveBeenCalledTimes(1);

    const repDb = { getArtworkFastBundle: rejectFn('tx'), getReplay: replayOf('art-k') };
    const hRep = makeRestoreHarness({ db: repDb });
    expect(await runOpen(hRep.host, 'art-k', { keepStickerDrawer: true, skipStash: true })).toBe(true);
    expect(hRep.host.closeStickerDrawer).not.toHaveBeenCalled();
    expect(hRep.stack.replayFromCommands).toHaveBeenCalledTimes(1);

    hRep.host.stashActiveForSwitch = vi.fn(async () => void hRep.bump());
    expect(await runOpen(hRep.host, 'art-k')).toBe(false);
  });
});

// 2. Undo/rotation persist & quota recovery (artwork-undo-persist.ts)
describe('Undo/Rotation Persistence, Quota Recovery & Asset Hydration', () => {
  const I1 = { initialWidth: 1600, initialHeight: 1200, initialPaperId: 'warm_ivory' as const };
  const META_SNAP = { ...A1, ...A2, ...A3, ...I1, initialColoringSheetId: null };
  const T0 = { layer: 0, tx: 0, ty: 0 };
  const D0 = { dirtyPersistTiles: [T0], replaceAllTiles: false, commandCursorDelta: -1 };
  const S0 = { revision: 1, commandCursor: 3, thumbnailRevision: 0, baseRestoredCursor: 0, replayVersion: 2 };

  function makePersistHost(o?: {
    delta?: unknown;
    src?: unknown;
    commitUndoDelta?: Spy;
    flushing?: boolean;
  }) {
    const stateMap = new Map<string, Record<string, number>>();
    const pendingUndoQueue = new Map();
    let tail: Promise<unknown> = Promise.resolve();
    const sets = { deletedArtworkIds: new Set<string>(), needsFullTileResync: new Set<string>() };
    const stack = {
      getPersistSnapshotSource: () => o?.src ?? null,
      consumeLastMutationDelta: () => o?.delta ?? D0,
    };
    const host = {
      db: { commitUndoDelta: o?.commitUndoDelta ?? vi.fn(noopAsync), commitArtworkDelta: vi.fn(noopAsync) },
      stack,
      warmCache: new WarmNotebookCache(),
      ...sets,
      pendingAssetSaves: new Set<Promise<unknown>>(),
      pendingUndoQueue,
      getSnapshotEpoch: () => 1,
      isFlushing: () => Boolean(o?.flushing),
      clearPendingUndo: vi.fn((id: string) => void pendingUndoQueue.delete(id)),
      getArtworkCommandCursor: (id: string) => stateMap.get(id)?.commandCursor ?? 0,
      getOrInitState: (id: string) => {
        const s = stateMap.get(id) ?? { ...S0 };
        stateMap.set(id, s);
        return s;
      },
      captureScenePersistMeta: vi.fn(() => META_SNAP),
      captureTilesForDelta: vi.fn(async () => ({ upserts: [mkTile('art-u')], deletes: [] })),
      enqueuePersist: <T>(fn: () => Promise<T>): Promise<T> => {
        const next = tail.then(fn, fn);
        tail = next.then(noopAsync, noopAsync);
        return next;
      },
      enforceStorageQuotaGuard: vi.fn(noopAsync),
      ...spyMap('notifyStorageFull scheduleSnapshotSave'),
    };
    return host as unknown as PersistHost;
  }

  it('exercises queued coalescing, src.captureTiles/prepend branch, onQuotaRecover & onFinalFailure', async () => {
    const prefs = createDefaultPreferences();
    const run = (h: PersistHost, id: string) => persistUndoRedoOrReorderOp(h, id, prefs);
    const quotaErr = Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
    const failOnce = () => vi.fn().mockRejectedValueOnce(quotaErr).mockResolvedValue(undefined);
    const hQ = makePersistHost({ commitUndoDelta: failOnce() });
    hQ.needsFullTileResync.add('art-u');
    const p1 = run(hQ, 'art-u');
    expect(run(hQ, 'art-u')).toBe(p1);
    expect([await p1, hQ.needsFullTileResync.has('art-u')]).toEqual([1, false]);
    expect(hQ.enforceStorageQuotaGuard).toHaveBeenCalledWith(true);
    expect(hQ.scheduleSnapshotSave).toHaveBeenCalledTimes(1);
    const hQF = makePersistHost({ commitUndoDelta: rejectFn(quotaErr) });
    await expect(run(hQF, 'art-qf')).rejects.toThrow('quota');
    expect(hQF.needsFullTileResync.has('art-qf')).toBe(true);
    expect(hQF.notifyStorageFull).toHaveBeenCalledTimes(1);
    const hIo = makePersistHost({ commitUndoDelta: rejectFn('io') });
    await expect(run(hIo, 'art-io')).rejects.toThrow('io');
    expect(hIo.needsFullTileResync.has('art-io')).toBe(true);
    expect(hIo.notifyStorageFull).not.toHaveBeenCalled();
    const cap = vi.fn(async () => ({ upserts: [mkTile('art-rot')], deletes: [] }));
    const src = { width: 1200, height: 1600, stickers: [], captureTiles: cap };
    const hSrc = makePersistHost({ src, commitUndoDelta: failOnce() });
    (hSrc.pendingAssetSaves as Set<Promise<unknown>>).add(Promise.resolve());
    expect(await run(hSrc, 'art-rot')).toBe(2);
    expect(hSrc.clearPendingUndo).toHaveBeenCalledWith('art-rot', false);
    expect(hSrc.enforceStorageQuotaGuard).toHaveBeenCalledWith(true);
    const cmd: StudioCommand = { kind: 'set_paper', id: 4, paperId: 'kraft_tan' };
    const d = { dirtyPersistTiles: [], replaceAllTiles: true, commandCursorDelta: 0, prependCommands: [cmd] };
    const hPre = makePersistHost({ delta: d, flushing: true });
    expect(await run(hPre, 'art-pre')).toBe(4);
    const expD = { artworkId: 'art-pre', truncateFromSeq: 3, appendCmds: [{ seq: 3, seed: 1337, cmd }] };
    expect(hPre.db.commitArtworkDelta).toHaveBeenCalledWith(expect.objectContaining(expD));
    expect(hPre.scheduleSnapshotSave).not.toHaveBeenCalled();
    const hDF = makePersistHost({ src, commitUndoDelta: rejectFn(quotaErr) });
    await expect(run(hDF, 'art-df')).rejects.toThrow('quota');
    expect(hDF.needsFullTileResync.has('art-df')).toBe(true);
    expect(hDF.notifyStorageFull).toHaveBeenCalledTimes(1);
    (hDF.deletedArtworkIds as Set<string>).add('art-del');
    expect(await run(hDF, 'art-del')).toBe(0);
  });

  it('hydrates custom assets (incl. silent catch fallback) and command-referenced assets', async () => {
    const [stk, out, pat] = [mkStk('stk-custom-1'), mkStk('custom-coloring-2'), mkPat('pat-custom-3')];
    const customPatternsById = new Map();
    const pos = { cx: 0, cy: 0, scale: 1, rotationRad: 0 };
    const inst = { instanceId: 'i1', assetId: 'stk-custom-1', ...pos, finish: 'matte' as const };
    const stack = {
      ...spyMap('registerCustomSticker registerCustomColoringAsset registerCustomPattern redraw'),
      stickers: { getInstances: () => [inst], getCustomAsset: vi.fn(() => undefined) },
      coloring: { getCustomAsset: vi.fn(() => undefined) },
      customPatternAssets: new Map(),
      customPatternTiles: new Map(),
    };
    const dbOk = {
      listVisibleStickers: vi.fn(async () => [stk, out]),
      listVisiblePatterns: vi.fn(async () => [pat]),
      getStickerAsset: vi.fn(async (id: string) => (id === stk.id ? stk : id === out.id ? out : null)),
      getPatternAsset: vi.fn(async (id: string) => (id === pat.id ? pat : null)),
    };
    const sArg = stack as unknown as HydrateStack;
    const hOpts = (d: unknown) => ({ db: d as StudioDatabase, stack: sArg, customPatternsById });
    expect(await hydrateCustomAssetsOp(hOpts(dbOk))).toBe(true);
    expect(stack.registerCustomSticker).toHaveBeenCalledWith(stk);
    expect(stack.registerCustomColoringAsset).toHaveBeenCalledWith(out);
    expect([customPatternsById.get(pat.id), stack.redraw.mock.calls.length]).toEqual([pat, 1]);
    const dbErr = { listVisibleStickers: rejectFn('blocked'), listVisiblePatterns: vi.fn(async () => []) };
    expect(await hydrateCustomAssetsOp(hOpts(dbErr))).toBe(false);
    const commands: StudioCommand[] = [
      { kind: 'place_sticker', id: 1, instance: inst },
      { kind: 'pattern_fill', id: 2, layerIndex: 0, patternId: 'pat-custom-3', x: 5, y: 5 },
      { kind: 'set_coloring', id: 3, pageId: 'custom-coloring-2' },
    ];
    await hydrateAssetsForCommandsOp({ ...hOpts(dbOk), commands });
    expect(dbOk.getStickerAsset.mock.calls).toEqual([['stk-custom-1'], ['custom-coloring-2']]);
    expect(dbOk.getPatternAsset).toHaveBeenCalledWith('pat-custom-3');
  });
});

// 3. Real StudioDatabase, db-bulk-ops & db-tile-ops over in-memory FakeIDB
describe('Real StudioDatabase, db-bulk-ops & db-tile-ops over FakeIDB', () => {
  it('resets DB handle on onversionchange/onclose and propagates tx.onerror & sync setup abort', async () => {
    const env = createFakeIdbEnv();
    const db = new StudioDatabase();
    expect([await db.countActiveArtworks(), env.openCount]).toEqual([0, 1]);

    env.handles[0].onversionchange?.();
    expect([env.handles[0].closed, await db.countActiveArtworks(), env.openCount]).toEqual([true, 0, 2]);
    env.handles[1].onclose?.();
    expect([await db.countActiveArtworks(), env.openCount]).toEqual([0, 3]);

    env.nextTx = { failErr: new Error('disk full') };
    await expect(db.countActiveArtworks()).rejects.toThrow('disk full');
    env.nextTx = { failErr: null };
    await expect(db.countActiveArtworks()).rejects.toThrow('countActiveArtworks failed');

    await expect(
      runIdbTx(env.latestDb(), 'artworks', 'readwrite', 'abortTest', (tx) => {
        tx.objectStore('artworks').put(mkMeta('never-committed'));
        throw new Error('setup boom');
      })
    ).rejects.toThrow('setup boom');
    expect(await db.getArtworkMeta('never-committed')).toBeNull();
  });

  it('joins thumbnails in listArtworks(true/false), guards soft-deleted writes, and skips deleted rows in getLatestArtworkId', async () => {
    createFakeIdbEnv();
    const db = new StudioDatabase();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(100_000);
    cleanups.push(() => nowSpy.mockRestore());
    await db.saveArtworkSnapshot('art-a', bytes(1, 2, 3), bytes(), 'warm_ivory');
    nowSpy.mockReturnValue(200_000);
    await db.saveArtworkSnapshot('art-b', bytes(4, 5, 6), bytes(), 'cold_press');
    expect([await db.countActiveArtworks(), await db.getLatestArtworkId()]).toEqual([2, 'art-b']);
    const del = (id: string) => db.softDeleteArtwork(id);
    expect([await del('missing'), await del('art-b')]).toEqual([false, true]);
    await db.saveArtworkThumbnail('art-b', bytes(9, 9), 99);
    await db.saveArtworkSnapshot('art-b', bytes(9, 9), bytes(), 'kraft_tan');
    const active = await db.listArtworks(false);
    expect([active.map((a) => a.id), u8(active[0].thumbnailBytes)]).toEqual([['art-a'], [1, 2, 3]]);
    const delRow = (await db.listArtworks(true)).find((a) => a.id === 'art-b');
    expect([delRow?.paperId, u8(delRow?.thumbnailBytes)]).toEqual(['cold_press', [4, 5, 6]]);
    expect(await db.getLatestArtworkId()).toBe('art-a');
    await del('art-a');
    expect(await db.getLatestArtworkId()).toBeNull();
    nowSpy.mockReturnValue(300_000);
    expect([await db.restoreArtwork('missing'), await db.restoreArtwork('art-b')]).toEqual([false, true]);
    expect(await db.getLatestArtworkId()).toBe('art-b');
    await db.saveArtworkThumbnail('art-b', bytes(9, 9), 5);
    expect((await db.getArtworkMeta('art-b'))?.thumbnailRevision).toBe(5);
  });

  it('truncates getReplay by commandCursor, recovers legacy fast-bundle cursor, duplicates, and finds coloring sheets', async () => {
    const env = createFakeIdbEnv();
    const db = new StudioDatabase();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    cleanups.push(() => nowSpy.mockRestore());

    const appendCmds = [
      { seq: 0, seed: 42, cmd: mkStroke(1) },
      { seq: 1, seed: 42, cmd: { kind: 'set_paper' as const, id: 2, paperId: 'kraft_tan' as const } },
      { seq: 2, seed: 42, cmd: { kind: 'set_coloring' as const, id: 3, pageId: 'page-fox' } },
    ];
    const upserts = [mkTile('art-rep', 0), mkTile('art-rep', 1)];
    const d1 = { coloringSheetId: 'page-dino', commandCursor: 3, upserts, appendCmds };
    await db.commitArtworkDelta(mkDelta('art-rep', d1));
    await db.saveArtworkThumbnail('art-rep', bytes(7, 7), 1);
    const delTile = [{ layer: 0, tx: 1, ty: 0 }];
    await db.commitUndoDelta(mkDelta('art-rep', { revision: 2, commandCursor: 2, deletes: delTile }));

    expect((await db.getReplay('art-rep'))?.commands.map((c) => c.kind)).toEqual(['stroke', 'set_paper']);
    const dupId = await db.duplicateArtwork('art-rep');
    expect(dupId).toMatch(/^art-/);
    if (dupId) {
      const [dB, dR, dM] = await Promise.all([
        db.getArtworkFastBundle(dupId),
        db.getReplay(dupId),
        db.getArtworkMeta(dupId),
      ]);
      expect([dB?.tiles.length, dR?.commands.length, u8(dM?.thumbnailBytes)]).toEqual([1, 2, [7, 7]]);
    }

    const stored = env.stores.get('artworks')?.rows.get(JSON.stringify('art-rep'));
    if (stored) stored.v = { ...(stored.v as StoredArtworkMeta), commandCursor: undefined };
    expect((await runGetArtworkFastBundleOp(env.latestDb(), 'art-rep'))?.meta.commandCursor).toBe(3);

    nowSpy.mockReturnValue(20_000);
    await db.commitArtworkDelta(mkDelta('art-newer', { coloringSheetId: 'page-dino' }));
    nowSpy.mockReturnValue(30_000);
    await db.commitArtworkDelta(mkDelta('art-del-dino', { coloringSheetId: 'page-dino' }));
    await db.softDeleteArtwork('art-del-dino');
    expect((await runFindArtworkByColoringSheetIdOp(env.latestDb(), 'page-dino'))?.id).toBe('art-newer');
    expect(await db.findArtworkByColoringSheetId('page-none')).toBeNull();

    const preMeta = (await db.getArtworkMeta('art-rep')) ?? mkMeta('art-rep');
    await db.softDeleteArtwork('art-rep');
    expect(await runGetArtworkFastBundleOp(env.latestDb(), 'art-rep')).toBeNull();
    expect(await db.duplicateArtwork('art-rep')).toBeNull();
    const d0 = { db: env.latestDb(), meta: preMeta, replay: null, bundle: null, nextSeqByArtwork: new Map() };
    expect(await runDuplicateArtworkOp(d0)).toBeNull();
  });

  it('runs runExportAllRecordsOp and handles getStorageEstimate/requestPersistence success & catch fallbacks', async () => {
    createFakeIdbEnv();
    const db = new StudioDatabase();
    const appendCmds = [
      { seq: 0, seed: 5, cmd: mkStroke(1) },
      { seq: 1, seed: 5, cmd: { kind: 'set_paper' as const, id: 2, paperId: 'cold_press' as const } },
    ];
    await db.commitArtworkDelta(mkDelta('art-exp', { commandCursor: 1, appendCmds }));
    await db.saveArtworkThumbnail('art-exp', bytes(3, 4), 1);
    await db.commitArtworkDelta(mkDelta('art-gone', { commandCursor: 1 }));
    await db.softDeleteArtwork('art-gone');
    await db.saveStickerAsset(mkStk('stk-custom-9', true));
    await db.savePatternAsset(mkPat('pat-custom-9', false));

    const exp = await db.exportAllRecords();
    expect(exp.artworks.map((a) => a.id)).toEqual(['art-exp']);
    expect(u8(exp.artworks[0].thumbnailBytes)).toEqual([3, 4]);
    expect([exp.replays[0]?.commands.length, exp.stickers.length, exp.patterns.length]).toEqual([1, 1, 1]);

    const zeroEst = { usageBytes: 0, quotaBytes: 0, ratio: 0 };
    const okEst = { usageBytes: 250, quotaBytes: 1000, ratio: 0.25 };
    const setNav = (storage?: unknown) => patchGlobal('navigator', storage ? { storage } : {});
    setNav({ estimate: vi.fn(async () => ({ usage: 250, quota: 1000 })), persist: vi.fn(async () => true) });
    expect([await db.getStorageEstimate(), await db.requestPersistence()]).toEqual([okEst, true]);
    setNav({ estimate: rejectFn('denied'), persist: rejectFn('denied') });
    expect([await db.getStorageEstimate(), await db.requestPersistence()]).toEqual([zeroEst, false]);
    setNav();
    expect([await db.getStorageEstimate(), await db.requestPersistence()]).toEqual([zeroEst, false]);
  });
});
