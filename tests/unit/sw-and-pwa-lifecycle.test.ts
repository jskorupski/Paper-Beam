import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PwaUpdateStateMachine } from '../../src/ui/pwa-update-lifecycle';

class MockCache {
  private entries = new Map<string, Response>();

  private keyFor(req: string | Request): string {
    const raw = typeof req === 'string' ? req : req.url;
    return new URL(raw, 'https://paperbeam.test').pathname;
  }

  async match(req: string | Request): Promise<Response | undefined> {
    return this.entries.get(this.keyFor(req));
  }

  async put(req: string | Request, res: Response): Promise<void> {
    this.entries.set(this.keyFor(req), res);
  }

  async delete(req: string | Request): Promise<boolean> {
    return this.entries.delete(this.keyFor(req));
  }

  async keys(): Promise<Array<{ url: string }>> {
    return Array.from(this.entries.keys()).map((p) => ({ url: `https://paperbeam.test${p}` }));
  }
}

function createSwVm(opts: {
  fetchImpl: (input: string | Request, init?: RequestInit) => Promise<Response>;
  hasActiveRegistration?: boolean;
  seedCaches?: Record<string, Record<string, Response>>;
  extraShellAssets?: readonly string[];
}) {
  let source = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');
  if (opts.extraShellAssets?.length) {
    const entries = opts.extraShellAssets.map((u) => `  '${u}',`).join('\n');
    source = source.replace(/const APP_SHELL_URLS = \[\n/, `const APP_SHELL_URLS = [\n${entries}\n`);
  }
  const cacheStore = new Map<string, MockCache>();
  for (const [name, entries] of Object.entries(opts.seedCaches ?? {})) {
    const mc = new MockCache();
    for (const [url, res] of Object.entries(entries)) {
      void mc.put(url, res);
    }
    cacheStore.set(name, mc);
  }

  const deletedCacheNames: string[] = [];
  const cachesApi = {
    keys: async () => Array.from(cacheStore.keys()),
    open: async (name: string) => {
      let mc = cacheStore.get(name);
      if (!mc) {
        mc = new MockCache();
        cacheStore.set(name, mc);
      }
      return mc;
    },
    delete: async (name: string) => {
      deletedCacheNames.push(name);
      return cacheStore.delete(name);
    },
    match: async (req: string | Request) => {
      for (const mc of cacheStore.values()) {
        const hit = await mc.match(req);
        if (hit) return hit;
      }
      return undefined;
    },
  };

  const listeners = new Map<string, (ev: unknown) => void>();
  const skipWaitingSpy = vi.fn(async () => undefined);
  const claimSpy = vi.fn(async () => undefined);

  const selfObj = {
    location: { origin: 'https://paperbeam.test', port: '' },
    registration: { active: opts.hasActiveRegistration ? {} : null },
    clients: { claim: claimSpy },
    skipWaiting: skipWaitingSpy,
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      listeners.set(type, fn);
    },
  };

  const context = vm.createContext({
    self: selfObj,
    caches: cachesApi,
    fetch: opts.fetchImpl,
    Response,
    Headers,
    URL,
    Promise,
    Set,
    Error,
  });

  vm.runInContext(source, context);

  const fireLifecycle = async (type: 'install' | 'activate') => {
    let waitPromise: Promise<unknown> | undefined;
    listeners.get(type)?.({
      waitUntil: (p: Promise<unknown>) => {
        waitPromise = p;
      },
    });
    if (waitPromise) await waitPromise;
  };

  const fireFetch = (pathname: string, init?: { mode?: string; destination?: string; method?: string }) => {
    let responded: Promise<Response> | undefined;
    listeners.get('fetch')?.({
      request: {
        url: `https://paperbeam.test${pathname}`,
        method: init?.method ?? 'GET',
        mode: init?.mode ?? 'cors',
        destination: init?.destination ?? '',
      },
      respondWith: (p: Promise<Response>) => {
        responded = p;
      },
    });
    return responded;
  };

  return {
    context: context as Record<string, unknown>,
    cacheStore,
    deletedCacheNames,
    skipWaitingSpy,
    claimSpy,
    fireLifecycle,
    fireFetch,
  };
}

function makeFakeResponse(
  body: string,
  contentType: string,
  opts?: { status?: number; redirected?: boolean; type?: ResponseType }
): Response {
  const res = new Response(body, {
    status: opts?.status ?? 200,
    headers: { 'Content-Type': contentType },
  });
  if (opts?.redirected) {
    Object.defineProperty(res, 'redirected', { value: true, configurable: true });
  }
  if (opts?.type) {
    Object.defineProperty(res, 'type', { value: opts.type, configurable: true });
  }
  return res;
}

describe('VM Runtime Tests for `public/sw.js`', () => {
  const okShellFetch = async (input: string | Request): Promise<Response> => {
    const pathname = new URL(typeof input === 'string' ? input : input.url, 'https://paperbeam.test')
      .pathname;
    if (pathname === '/') {
      return makeFakeResponse(
        '<!doctype html><div id="app-shell"></div><script src="/assets/app-123.js"></script>',
        'text/html; charset=utf-8',
        { redirected: true }
      );
    }
    if (pathname.endsWith('.js')) return makeFakeResponse('console.log(1)', 'application/javascript');
    if (pathname.endsWith('.webmanifest')) return makeFakeResponse('{}', 'application/manifest+json');
    if (pathname.endsWith('.svg')) return makeFakeResponse('<svg/>', 'image/svg+xml');
    if (pathname.endsWith('.woff2')) return makeFakeResponse('font', 'font/woff2');
    return makeFakeResponse('img', 'image/png');
  };

  it('strips redirected flag via stripRedirectFlag, validates MIME types, and bypasses network-only routes', async () => {
    const sw = createSwVm({
      fetchImpl: async (input) => {
        const pathname = new URL(typeof input === 'string' ? input : input.url, 'https://paperbeam.test')
          .pathname;
        if (pathname === '/assets/poisoned.js') {
          return makeFakeResponse('<html>404 fallback</html>', 'text/html', { type: 'basic' });
        }
        return okShellFetch(input);
      },
    });

    const stripRedirectFlag = sw.context.stripRedirectFlag as (r: Response) => Promise<Response>;
    const redirected = makeFakeResponse('hello', 'text/html', { redirected: true });
    expect(redirected.redirected).toBe(true);
    const cleaned = await stripRedirectFlag(redirected);
    expect(cleaned.redirected).toBe(false);
    expect(await cleaned.text()).toBe('hello');

    const nonRedirected = makeFakeResponse('plain', 'text/html');
    expect(await stripRedirectFlag(nonRedirected)).toBe(nonRedirected);

    // Network-only routes MUST NOT call respondWith
    for (const bypassPath of ['/version.json', '/sitemap.xml', '/robots.txt', '/cdn-cgi/trace']) {
      expect(sw.fireFetch(bypassPath)).toBeUndefined();
    }

    // MIME-poisoned /assets/*.js returns 404 and is not cached
    const poisonedPromise = sw.fireFetch('/assets/poisoned.js');
    expect(poisonedPromise).toBeDefined();
    const poisonedRes = await poisonedPromise;
    expect(poisonedRes?.status).toBe(404);
  });

  it('deletes partial SHELL_CACHE when critical install fails and skips waiting only on poisoned previous caches', async () => {
    const failingSw = createSwVm({
      hasActiveRegistration: true,
      fetchImpl: async (input) => {
        const pathname = new URL(typeof input === 'string' ? input : input.url, 'https://paperbeam.test')
          .pathname;
        if (pathname === '/assets/app-123.js') {
          return makeFakeResponse('<html>not-js</html>', 'text/html');
        }
        return okShellFetch(input);
      },
    });
    await expect(failingSw.fireLifecycle('install')).rejects.toThrow('Critical hashed asset fetch failed');
    expect(failingSw.deletedCacheNames).toContain('paperbeam-v0.1.0-shell');

    // Clean previous shell cache + active SW -> does NOT skipWaiting
    const cleanPrevSw = createSwVm({
      hasActiveRegistration: true,
      fetchImpl: okShellFetch,
      seedCaches: {
        'paperbeam-prev-shell': {
          '/': makeFakeResponse(
            '<div id="app-shell"></div><script src="/assets/old.js"></script>',
            'text/html'
          ),
          '/assets/old.js': makeFakeResponse('void 0;', 'application/javascript'),
        },
      },
    });
    await cleanPrevSw.fireLifecycle('install');
    expect(cleanPrevSw.skipWaitingSpy).not.toHaveBeenCalled();

    // Poisoned previous shell cache (HTML stored under /assets/old.js) -> calls skipWaiting() to heal
    const poisonedPrevSw = createSwVm({
      hasActiveRegistration: true,
      fetchImpl: okShellFetch,
      seedCaches: {
        'paperbeam-prev-shell': {
          '/': makeFakeResponse(
            '<div id="app-shell"></div><script src="/assets/old.js"></script>',
            'text/html'
          ),
          '/assets/old.js': makeFakeResponse('<html>404</html>', 'text/html'),
        },
      },
    });
    await poisonedPrevSw.fireLifecycle('install');
    expect(poisonedPrevSw.skipWaitingSpy).toHaveBeenCalledTimes(1);
  });

  it('excludes large non-critical manifest icons from APP_SHELL_URLS and enforces HTML assets ⊆ SW shell skew check', async () => {
    const swSource = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');
    expect(swSource).not.toContain('/icon-512.png');
    expect(swSource).not.toContain('/icon-maskable-512.png');
    expect(swSource).not.toContain('/icon-maskable-192.png');
    expect(swSource).toContain('/icon.svg');
    expect(swSource).toContain('/icon-192.png');
    expect(swSource).toContain('/apple-touch-icon.png');

    // Extra lazy chunks in APP_SHELL_URLS that are NOT referenced in index.html must install cleanly
    const lazyChunkSw = createSwVm({
      extraShellAssets: ['/assets/app-123.js', '/assets/lazy-chunk-456.js'],
      fetchImpl: okShellFetch,
    });
    await expect(lazyChunkSw.fireLifecycle('install')).resolves.toBeUndefined();

    // HTML referencing an asset missing from APP_SHELL_URLS must still reject with skew error
    const skewedSw = createSwVm({
      extraShellAssets: ['/assets/other-999.js'],
      fetchImpl: okShellFetch,
    });
    await expect(skewedSw.fireLifecycle('install')).rejects.toThrow(
      'App shell HTML asset skew detected (missing /assets/app-123.js)'
    );
  });
});

function installPwaLifecycleEnv(opts: {
  hadControllerAtBoot: boolean;
  port?: string;
  strokeActive?: boolean;
}) {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevNav = globalThis.navigator;

  const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const docListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const swListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const regListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const reloadSpy = vi.fn();
  const appShell = { dataset: { strokeActive: opts.strokeActive ? 'true' : 'false' } };

  const reg: {
    waiting: ServiceWorker | null;
    installing: ServiceWorker | null;
    update: ReturnType<typeof vi.fn>;
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => void;
  } = {
    waiting: null,
    installing: null,
    update: vi.fn(async () => undefined),
    addEventListener: (type, fn) => {
      let set = regListeners.get(type);
      if (!set) {
        set = new Set();
        regListeners.set(type, set);
      }
      set.add(fn);
    },
  };
  const registerSpy = vi.fn(async () => reg as unknown as ServiceWorkerRegistration);

  globalThis.document = {
    visibilityState: 'visible',
    getElementById: (id: string) => (id === 'app-shell' ? appShell : null),
    querySelector: () => null,
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
  } as unknown as Document;

  globalThis.window = {
    location: { port: opts.port ?? '', reload: reloadSpy },
    sessionStorage: { getItem: () => null, setItem: () => undefined },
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
    setInterval: (() => 1) as unknown as typeof setInterval,
  } as unknown as Window & typeof globalThis;

  Object.defineProperty(globalThis, 'navigator', {
    value: {
      onLine: true,
      serviceWorker: {
        controller: opts.hadControllerAtBoot ? {} : null,
        register: registerSpy,
        addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
          let set = swListeners.get(type);
          if (!set) {
            set = new Set();
            swListeners.set(type, set);
          }
          set.add(fn);
        },
      },
    },
    configurable: true,
    writable: true,
  });

  const emitWin = (type: string) => {
    for (const fn of [...(winListeners.get(type) ?? [])]) fn();
  };
  const emitSw = (type: string) => {
    for (const fn of [...(swListeners.get(type) ?? [])]) fn();
  };
  const emitReg = (type: string) => {
    for (const fn of [...(regListeners.get(type) ?? [])]) fn();
  };

  const restore = () => {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true, writable: true });
  };

  return { appShell, reg, registerSpy, reloadSpy, emitWin, emitSw, emitReg, restore };
}

describe('`initPwaUpdateLifecycle()` & `PwaUpdateStateMachine` Edge Cases', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
  });

  it('latches needsReloadForNewController on post-interaction controllerchange and notifies on installing -> redundant', async () => {
    vi.resetModules();
    const env = installPwaLifecycleEnv({ hadControllerAtBoot: true });
    try {
      const { initPwaUpdateLifecycle } = await import('../../src/ui/pwa-update-lifecycle');
      const ctrl = initPwaUpdateLifecycle();
      await Promise.resolve();

      const notifications: boolean[] = [];
      ctrl.onWaitingChange((w) => notifications.push(w));
      expect(notifications).toEqual([false]);

      // Simulate installing worker -> redundant transition notifying subscribers
      const instListeners = new Set<() => void>();
      const installing = {
        state: 'installing',
        addEventListener: (_t: string, fn: () => void) => instListeners.add(fn),
      };
      env.reg.installing = installing as unknown as ServiceWorker;
      env.emitReg('updatefound');
      expect(ctrl.hasInstallingWorker()).toBe(true);

      installing.state = 'redundant';
      env.reg.installing = null;
      for (const fn of instListeners) fn();
      expect(ctrl.hasInstallingWorker()).toBe(false);
      expect(notifications.length).toBeGreaterThanOrEqual(2);

      // User interacts -> controllerchange must NOT auto-reload, instead latches needsReloadForNewController
      env.emitWin('pointerdown');
      expect(ctrl.hasUserInteracted()).toBe(true);
      const notifyBefore = notifications.length;
      env.emitSw('controllerchange');
      expect(env.reloadSpy).not.toHaveBeenCalled();
      expect(ctrl.needsReloadForNewController()).toBe(true);
      expect(notifications.length).toBeGreaterThan(notifyBefore);

      // Explicit applyPendingUpdate flushes and reloads when latched
      const flushSpy = vi.fn(async () => undefined);
      ctrl.registerFlushHook(flushSpy);
      expect(ctrl.applyPendingUpdate()).toBe(true);
      for (let i = 0; i < 4; i++) await Promise.resolve();
      expect(flushSpy).toHaveBeenCalledTimes(1);
      expect(env.reloadSpy).toHaveBeenCalledTimes(1);
    } finally {
      env.restore();
    }
  });

  it('skips registration on port 8443 and does not reload or latch on first install (hadControllerAtBoot: false)', async () => {
    vi.resetModules();
    const lanEnv = installPwaLifecycleEnv({ hadControllerAtBoot: false, port: '8443' });
    try {
      const { initPwaUpdateLifecycle } = await import('../../src/ui/pwa-update-lifecycle');
      const ctrl = initPwaUpdateLifecycle();
      expect(lanEnv.registerSpy).not.toHaveBeenCalled();
      expect(await ctrl.checkForUpdate()).toBe('unsupported');
    } finally {
      lanEnv.restore();
    }

    vi.resetModules();
    const firstInstallEnv = installPwaLifecycleEnv({ hadControllerAtBoot: false });
    try {
      const { initPwaUpdateLifecycle } = await import('../../src/ui/pwa-update-lifecycle');
      const ctrl = initPwaUpdateLifecycle();
      await Promise.resolve();
      firstInstallEnv.emitSw('controllerchange');
      expect(firstInstallEnv.reloadSpy).not.toHaveBeenCalled();
      expect(ctrl.needsReloadForNewController()).toBe(false);
    } finally {
      firstInstallEnv.restore();
    }
  });

  it('defers fallback timer reload mid-stroke and aborts non-explicit reload if interaction occurs mid-flush', async () => {
    vi.useFakeTimers();
    const prevWin = globalThis.window;
    globalThis.window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    } as unknown as Window & typeof globalThis;
    try {
      // Mid-stroke defer on fallback timer
      let strokeActive = false;
      const reloadA = vi.fn();
      const smA = new PwaUpdateStateMachine({
        hadControllerAtBoot: true,
        isStrokeActive: () => strokeActive,
        reloadPage: reloadA,
      });
      const workerA = {
        state: 'installed',
        postMessage: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      } as unknown as ServiceWorker;
      smA.setWaitingWorker(workerA);
      expect(smA.applyPendingUpdate(500, true)).toBe(true);
      strokeActive = true;
      vi.advanceTimersByTime(500);
      expect(reloadA).not.toHaveBeenCalled();
      expect(smA.hasPendingActivationReload()).toBe(true);
      strokeActive = false;
      smA.notifyStrokeSettled();
      expect(reloadA).toHaveBeenCalledTimes(1);

      // Interaction during async flushBeforeReload aborts non-explicit reload
      let resolveFlush: () => void = () => undefined;
      const reloadB = vi.fn();
      const smB = new PwaUpdateStateMachine({
        hadControllerAtBoot: true,
        isStrokeActive: () => false,
        flushBeforeReload: () => new Promise<void>((r) => (resolveFlush = r)),
        reloadPage: reloadB,
      });
      const listenersB = new Set<() => void>();
      const workerB = {
        state: 'installed',
        postMessage: vi.fn(),
        addEventListener: (_t: string, fn: () => void) => listenersB.add(fn),
        removeEventListener: (_t: string, fn: () => void) => listenersB.delete(fn),
      };
      smB.setWaitingWorker(workerB as unknown as ServiceWorker);
      expect(smB.applyPendingUpdate(4000, false)).toBe(true);
      workerB.state = 'activated';
      for (const fn of listenersB) fn();
      // User touches canvas while flushBeforeReload is still in flight
      smB.markUserInteracted();
      resolveFlush();
      await Promise.resolve();
      await Promise.resolve();
      expect(reloadB).not.toHaveBeenCalled();
    } finally {
      globalThis.window = prevWin;
    }
  });
});
