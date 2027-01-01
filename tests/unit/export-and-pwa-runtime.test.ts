import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  flattenCanvasToPngBlob,
  printCurrentArtworkSheet,
  shareOrDownloadArtworkPng,
} from '../../src/storage/export-media';

interface MockClassList {
  set: Set<string>;
  add: (...names: string[]) => void;
  remove: (...names: string[]) => void;
  contains: (name: string) => boolean;
}

function createClassList(): MockClassList {
  const set = new Set<string>();
  return {
    set,
    add: (...names: string[]) => {
      for (const n of names) set.add(n);
    },
    remove: (...names: string[]) => {
      for (const n of names) set.delete(n);
    },
    contains: (name: string) => set.has(name),
  };
}

interface MockCanvasHandle {
  width: number;
  height: number;
  fillStyles: string[];
  drawn: boolean;
  getContext: () => unknown;
  toBlob: (cb: (blob: Blob | null) => void, type?: string) => void;
  toDataURL: (type?: string) => string;
}

function installExportDomMock(opts?: {
  nullCtx?: boolean;
  nullBlob?: boolean;
  coarsePointer?: boolean;
  decodePromise?: () => Promise<void>;
  imgComplete?: boolean;
}) {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNav = globalThis.navigator;
  const prevUrl = globalThis.URL;

  const createdCanvases: MockCanvasHandle[] = [];
  const clickedAnchors: Array<{ href: string; download: string; rel: string; removed: boolean }> = [];
  const bodyChildren: Array<{
    id?: string;
    className?: string;
    children: unknown[];
    querySelector?: (sel: string) => unknown;
    remove: () => void;
  }> = [];
  const bodyClassList = createClassList();
  const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const mqlListeners = new Set<(e: MediaQueryListEvent) => void>();
  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  const printSpy = vi.fn();

  const makeMockElement = (tag: string) => {
    if (tag === 'canvas') {
      const handle: MockCanvasHandle = {
        width: 0,
        height: 0,
        fillStyles: [],
        drawn: false,
        getContext: () => {
          if (opts?.nullCtx) return null;
          return {
            set fillStyle(val: string) {
              handle.fillStyles.push(val);
            },
            fillRect: () => undefined,
            drawImage: () => {
              handle.drawn = true;
            },
          };
        },
        toBlob: (cb) => {
          cb(opts?.nullBlob ? null : new Blob(['png-bytes'], { type: 'image/png' }));
        },
        toDataURL: () => 'data:image/png;base64,iVBORw0KGgo=',
      };
      createdCanvases.push(handle);
      return handle;
    }
    if (tag === 'a') {
      const rec = { href: '', download: '', rel: '', removed: false };
      return {
        set href(v: string) {
          rec.href = v;
        },
        set download(v: string) {
          rec.download = v;
        },
        set rel(v: string) {
          rec.rel = v;
        },
        click: () => {
          clickedAnchors.push(rec);
        },
        remove: () => {
          rec.removed = true;
        },
      };
    }
    if (tag === 'img') {
      return {
        tagName: 'IMG',
        className: '',
        alt: '',
        src: '',
        complete: opts?.imgComplete ?? false,
        naturalWidth: opts?.imgComplete ? 100 : 0,
        decode: opts?.decodePromise ?? (() => Promise.resolve()),
      };
    }
    const children: unknown[] = [];
    const el = {
      id: '',
      className: '',
      children,
      appendChild: (child: unknown) => {
        children.push(child);
        return child;
      },
      querySelector: (sel: string) =>
        sel === 'img' ? (children.find((c) => (c as { tagName?: string }).tagName === 'IMG') ?? null) : null,
      remove: () => {
        const idx = bodyChildren.indexOf(el);
        if (idx >= 0) bodyChildren.splice(idx, 1);
      },
    };
    return el;
  };

  globalThis.document = {
    createElement: (tag: string) => makeMockElement(tag),
    getElementById: (id: string) => bodyChildren.find((c) => c.id === id) ?? null,
    body: {
      classList: bodyClassList,
      appendChild: (el: (typeof bodyChildren)[number]) => {
        bodyChildren.push(el);
        return el;
      },
    },
  } as unknown as Document;

  const winMock = {
    matchMedia: (query: string) => {
      if (query === '(pointer: coarse)') {
        return { matches: Boolean(opts?.coarsePointer) };
      }
      return {
        matches: false,
        addEventListener: (_type: string, fn: (e: MediaQueryListEvent) => void) => mqlListeners.add(fn),
        removeEventListener: (_type: string, fn: (e: MediaQueryListEvent) => void) => mqlListeners.delete(fn),
      };
    },
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      winListeners.get(type)?.delete(fn);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    print: printSpy,
  };
  globalThis.window = winMock as unknown as Window & typeof globalThis;

  let urlCounter = 0;
  globalThis.URL = Object.assign(URL, {
    createObjectURL: () => {
      const u = `blob:paperbeam-test-${++urlCounter}`;
      createdUrls.push(u);
      return u;
    },
    revokeObjectURL: (u: string) => {
      revokedUrls.push(u);
    },
  });

  const dispatchWinEvent = (type: string) => {
    for (const fn of [...(winListeners.get(type) ?? [])]) {
      winListeners.get(type)?.delete(fn);
      fn();
    }
  };
  const firePrintMqlChange = (matches: boolean) => {
    for (const fn of [...mqlListeners]) fn({ matches } as MediaQueryListEvent);
  };

  const restore = () => {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true, writable: true });
    globalThis.URL = prevUrl;
  };

  return {
    createdCanvases,
    clickedAnchors,
    bodyChildren,
    bodyClassList,
    createdUrls,
    revokedUrls,
    printSpy,
    dispatchWinEvent,
    firePrintMqlChange,
    restore,
  };
}

function makeSourceCanvas(width: number, height: number): HTMLCanvasElement {
  return { width, height } as unknown as HTMLCanvasElement;
}

describe('Export Media (`src/storage/export-media.ts`)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('flattenCanvasToPngBlob handles zero-dim, null-ctx, null-blob, and always zeroes temp canvas', async () => {
    const env = installExportDomMock();
    try {
      await expect(flattenCanvasToPngBlob(makeSourceCanvas(0, 100))).rejects.toThrow('zero dimensions');
      await expect(flattenCanvasToPngBlob(makeSourceCanvas(100, 0))).rejects.toThrow('zero dimensions');

      const blob = await flattenCanvasToPngBlob(makeSourceCanvas(320, 240), '#222947');
      expect(blob.type).toBe('image/png');
      expect(env.createdCanvases).toHaveLength(1);
      expect(env.createdCanvases[0].fillStyles).toEqual(['#222947']);
      expect(env.createdCanvases[0].drawn).toBe(true);
      expect(env.createdCanvases[0].width).toBe(0);
      expect(env.createdCanvases[0].height).toBe(0);
    } finally {
      env.restore();
    }

    const nullCtxEnv = installExportDomMock({ nullCtx: true });
    try {
      await expect(flattenCanvasToPngBlob(makeSourceCanvas(100, 100))).rejects.toThrow('2D context');
      expect(nullCtxEnv.createdCanvases[0].width).toBe(0);
      expect(nullCtxEnv.createdCanvases[0].height).toBe(0);
    } finally {
      nullCtxEnv.restore();
    }

    const nullBlobEnv = installExportDomMock({ nullBlob: true });
    try {
      await expect(flattenCanvasToPngBlob(makeSourceCanvas(100, 100))).rejects.toThrow('returned null');
      expect(nullBlobEnv.createdCanvases[0].width).toBe(0);
      expect(nullBlobEnv.createdCanvases[0].height).toBe(0);
    } finally {
      nullBlobEnv.restore();
    }
  });

  it('shareOrDownloadArtworkPng covers coarse-pointer share, plain-object AbortError cancel, fallback download, desktop direct download, and 60s revoke', async () => {
    vi.useFakeTimers();

    // 1. Mobile coarse pointer -> 'shared'
    const mobileEnv = installExportDomMock({ coarsePointer: true });
    try {
      const shareSpy = vi.fn(async () => undefined);
      Object.defineProperty(globalThis, 'navigator', {
        value: { canShare: () => true, share: shareSpy },
        configurable: true,
        writable: true,
      });
      const res = await shareOrDownloadArtworkPng(makeSourceCanvas(120, 80), 'art.png');
      expect(res).toBe('shared');
      expect(shareSpy).toHaveBeenCalledTimes(1);
      expect(mobileEnv.clickedAnchors).toHaveLength(0);
      expect(mobileEnv.createdUrls).toHaveLength(0);

      // 2. Non-DOMException AbortError -> 'cancelled' without fallback download
      shareSpy.mockRejectedValueOnce({ name: 'AbortError' });
      const cancelRes = await shareOrDownloadArtworkPng(makeSourceCanvas(120, 80), 'art.png');
      expect(cancelRes).toBe('cancelled');
      expect(mobileEnv.clickedAnchors).toHaveLength(0);
      expect(mobileEnv.createdUrls).toHaveLength(0);

      // 3. Non-abort share failure -> falls back to <a download> and revokes object URL at 60s
      shareSpy.mockRejectedValueOnce(new Error('ShareTargetFailed'));
      const fallbackRes = await shareOrDownloadArtworkPng(makeSourceCanvas(120, 80), 'fallback.png');
      expect(fallbackRes).toBe('downloaded');
      expect(mobileEnv.clickedAnchors).toHaveLength(1);
      expect(mobileEnv.clickedAnchors[0].download).toBe('fallback.png');
      expect(mobileEnv.clickedAnchors[0].removed).toBe(true);
      expect(mobileEnv.revokedUrls).toHaveLength(0);
      vi.advanceTimersByTime(59_999);
      expect(mobileEnv.revokedUrls).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(mobileEnv.revokedUrls).toEqual(mobileEnv.createdUrls);
    } finally {
      mobileEnv.restore();
    }

    // 4. Desktop (coarsePointer = false) skips navigator.share even when canShare === true
    const desktopEnv = installExportDomMock({ coarsePointer: false });
    try {
      const desktopShareSpy = vi.fn(async () => undefined);
      Object.defineProperty(globalThis, 'navigator', {
        value: { canShare: () => true, share: desktopShareSpy },
        configurable: true,
        writable: true,
      });
      const deskRes = await shareOrDownloadArtworkPng(makeSourceCanvas(200, 150), 'desk.png');
      expect(deskRes).toBe('downloaded');
      expect(desktopShareSpy).not.toHaveBeenCalled();
      expect(desktopEnv.clickedAnchors).toHaveLength(1);
      expect(desktopEnv.clickedAnchors[0].download).toBe('desk.png');
      vi.advanceTimersByTime(60_000);
      expect(desktopEnv.revokedUrls).toEqual(desktopEnv.createdUrls);
    } finally {
      desktopEnv.restore();
    }
  });

  it('printCurrentArtworkSheet awaits img.decode, supports starry_midnight, cancels prior timer on re-entry, and cleans up via afterprint, matchMedia, and 30s timer', async () => {
    vi.useFakeTimers();
    let resolveDecode: () => void = () => undefined;
    const decodeWait = new Promise<void>((r) => {
      resolveDecode = r;
    });
    const env = installExportDomMock({ decodePromise: () => decodeWait });
    try {
      const p1 = printCurrentArtworkSheet(makeSourceCanvas(400, 300), '#222947');
      // Mounted with starry_midnight background, awaiting img.decode before window.print()
      expect(env.createdCanvases[0].fillStyles).toEqual(['#222947']);
      expect(env.createdCanvases[0].width).toBe(0);
      expect(env.bodyChildren.some((c) => c.id === 'paperbeam-print-sheet')).toBe(true);
      expect(env.bodyClassList.contains('has-clean-print-sheet')).toBe(true);
      expect(env.bodyClassList.contains('is-printing-sheet')).toBe(true);
      expect(env.printSpy).not.toHaveBeenCalled();

      resolveDecode();
      await p1;
      expect(env.printSpy).toHaveBeenCalledTimes(1);

      // Clean up via afterprint
      env.dispatchWinEvent('afterprint');
      expect(env.bodyChildren).toHaveLength(0);
      expect(env.bodyClassList.contains('has-clean-print-sheet')).toBe(false);
      expect(env.bodyClassList.contains('is-printing-sheet')).toBe(false);
    } finally {
      env.restore();
    }

    // Re-entry + matchMedia('print') + 30s fallback timer
    const env2 = installExportDomMock({ imgComplete: true });
    try {
      await printCurrentArtworkSheet(makeSourceCanvas(200, 200), '#FCF9F2');
      expect(env2.printSpy).toHaveBeenCalledTimes(1);

      // Advance 20s, then re-enter printCurrentArtworkSheet -> first call's 30s timer must be cancelled
      vi.advanceTimersByTime(20_000);
      await printCurrentArtworkSheet(makeSourceCanvas(200, 200), '#FCF9F2');
      expect(env2.printSpy).toHaveBeenCalledTimes(2);
      expect(env2.bodyChildren).toHaveLength(1);

      // At t=31s (11s into 2nd call), 1st call's stale timer must NOT tear down 2nd call's sheet
      vi.advanceTimersByTime(11_000);
      expect(env2.bodyChildren).toHaveLength(1);
      expect(env2.bodyClassList.contains('has-clean-print-sheet')).toBe(true);

      // At t=50s (30s into 2nd call), 2nd call's fallback timer cleans up
      vi.advanceTimersByTime(19_000);
      expect(env2.bodyChildren).toHaveLength(0);
      expect(env2.bodyClassList.contains('is-printing-sheet')).toBe(false);

      // matchMedia('print') change(false) also triggers immediate cleanup
      await printCurrentArtworkSheet(makeSourceCanvas(200, 200), '#FCF9F2');
      expect(env2.bodyChildren).toHaveLength(1);
      env2.firePrintMqlChange(true);
      expect(env2.bodyChildren).toHaveLength(1);
      env2.firePrintMqlChange(false);
      expect(env2.bodyChildren).toHaveLength(0);
    } finally {
      env2.restore();
    }
  });
});

interface EarlyInstallHarnessOptions {
  online?: boolean;
  appBooted?: boolean;
  productionShell?: boolean;
  sessionStorageMode?: 'normal' | 'throw' | 'missing';
  initialSessionStorage?: Record<string, string>;
  cacheKeys?: string[];
  nowMs?: number;
}

function runEarlyInstallVm(opts: EarlyInstallHarnessOptions = {}) {
  const source = readFileSync(resolve(process.cwd(), 'public/early-install.js'), 'utf8');
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const deletedCaches: string[] = [];
  const unregisteredCount = { value: 0 };
  const reloadSpy = vi.fn();
  const storageMap = new Map<string, string>(Object.entries(opts.initialSessionStorage ?? {}));
  let nowMs = opts.nowMs ?? 1_000_000;

  const sessionStorageObj =
    opts.sessionStorageMode === 'missing'
      ? undefined
      : opts.sessionStorageMode === 'throw'
        ? {
            getItem: () => {
              throw new Error('SecurityError');
            },
            setItem: () => {
              throw new Error('SecurityError');
            },
          }
        : {
            getItem: (k: string) => storageMap.get(k) ?? null,
            setItem: (k: string, v: string) => {
              storageMap.set(k, v);
            },
          };

  const cachesApi = {
    keys: async () => opts.cacheKeys ?? ['paperbeam-v1-shell', 'paperbeam-v1-runtime', 'other-app-v1'],
    delete: async (key: string) => {
      deletedCaches.push(key);
      return true;
    },
  };

  const windowObj: Record<string, unknown> = {
    __PB_APP_BOOTED: opts.appBooted ?? false,
    __PB_DEFERRED_INSTALL_PROMPT: undefined,
    sessionStorage: sessionStorageObj,
    caches: cachesApi,
    location: { reload: reloadSpy },
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    setTimeout: (fn: () => void, ms: number) => {
      timers.push({ fn, ms });
      return timers.length;
    },
  };

  const sandbox = {
    window: windowObj,
    caches: cachesApi,
    navigator: {
      onLine: opts.online ?? true,
      serviceWorker: {
        getRegistrations: async () => [
          {
            unregister: async () => {
              unregisteredCount.value += 1;
              return true;
            },
          },
          {
            unregister: async () => {
              unregisteredCount.value += 1;
              return true;
            },
          },
        ],
      },
    },
    document: {
      querySelector: (sel: string) =>
        sel === 'script[src*="/assets/"]' && opts.productionShell !== false ? {} : null,
    },
    Date: { now: () => nowMs },
    Promise,
    Number,
    String,
    Boolean,
  };

  vm.runInNewContext(source, sandbox);

  const dispatch = (type: string, ev: unknown) => {
    for (const fn of listeners.get(type) ?? []) fn(ev);
  };
  const flushMicrotasks = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };

  return {
    windowObj,
    storageMap,
    deletedCaches,
    unregisteredCount,
    reloadSpy,
    timers,
    dispatch,
    flushMicrotasks,
    setNow: (ms: number) => {
      nowMs = ms;
    },
  };
}

describe('VM Runtime Tests for `public/early-install.js`', () => {
  it('captures beforeinstallprompt and prevents default', () => {
    const h = runEarlyInstallVm();
    const preventDefault = vi.fn();
    const ev = { preventDefault, prompt: vi.fn() };
    h.dispatch('beforeinstallprompt', ev);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(h.windowObj.__PB_DEFERRED_INSTALL_PROMPT).toBe(ev);
  });

  it('fails closed when sessionStorage throws or is missing (prevents infinite reload loop)', async () => {
    const throwing = runEarlyInstallVm({ sessionStorageMode: 'throw' });
    throwing.dispatch('error', {
      target: { tagName: 'SCRIPT', getAttribute: () => '/assets/index-abc.js' },
    });
    await throwing.flushMicrotasks();
    expect(throwing.deletedCaches).toEqual([]);
    expect(throwing.unregisteredCount.value).toBe(0);
    expect(throwing.reloadSpy).not.toHaveBeenCalled();

    const missing = runEarlyInstallVm({ sessionStorageMode: 'missing' });
    missing.dispatch('error', {
      target: { tagName: 'SCRIPT', getAttribute: () => '/assets/index-abc.js' },
    });
    await missing.flushMicrotasks();
    expect(missing.deletedCaches).toEqual([]);
    expect(missing.reloadSpy).not.toHaveBeenCalled();
  });

  it('recovers on /assets/*.js error clearing only paperbeam-* caches + unregistering SWs, and honors 30s cooldown', async () => {
    const h = runEarlyInstallVm({ nowMs: 500_000 });
    h.dispatch('error', {
      target: { tagName: 'SCRIPT', getAttribute: () => '/assets/main-123.js' },
    });
    await h.flushMicrotasks();
    expect(h.deletedCaches).toEqual(['paperbeam-v1-shell', 'paperbeam-v1-runtime']);
    expect(h.unregisteredCount.value).toBe(2);
    expect(h.reloadSpy).toHaveBeenCalledTimes(1);
    expect(h.storageMap.get('paperbeam.pwa.bootRecoveryAt')).toBe('500000');

    // Reloaded page within 30s cooldown must NOT trigger a second recovery reload
    const withinCooldown = runEarlyInstallVm({
      nowMs: 520_000,
      initialSessionStorage: { 'paperbeam.pwa.bootRecoveryAt': '500000' },
    });
    withinCooldown.dispatch('error', {
      target: { tagName: 'SCRIPT', getAttribute: () => '/assets/main-123.js' },
    });
    await withinCooldown.flushMicrotasks();
    expect(withinCooldown.reloadSpy).not.toHaveBeenCalled();
    expect(withinCooldown.deletedCaches).toEqual([]);
  });

  it('runs 4000ms load watchdog recovery and suppresses when offline or __PB_APP_BOOTED === true', async () => {
    const stalled = runEarlyInstallVm();
    stalled.dispatch('load', {});
    expect(stalled.timers).toHaveLength(1);
    expect(stalled.timers[0].ms).toBe(4000);
    stalled.timers[0].fn();
    await stalled.flushMicrotasks();
    expect(stalled.deletedCaches).toEqual(['paperbeam-v1-shell', 'paperbeam-v1-runtime']);
    expect(stalled.reloadSpy).toHaveBeenCalledTimes(1);

    const offline = runEarlyInstallVm({ online: false });
    offline.dispatch('error', {
      target: { tagName: 'SCRIPT', getAttribute: () => '/assets/main-123.js' },
    });
    offline.dispatch('load', {});
    for (const t of offline.timers) t.fn();
    await offline.flushMicrotasks();
    expect(offline.reloadSpy).not.toHaveBeenCalled();

    const booted = runEarlyInstallVm({ appBooted: true });
    booted.dispatch('error', {
      target: { tagName: 'SCRIPT', getAttribute: () => '/assets/main-123.js' },
    });
    booted.dispatch('load', {});
    expect(booted.timers).toHaveLength(0);
    await booted.flushMicrotasks();
    expect(booted.reloadSpy).not.toHaveBeenCalled();
  });
});
