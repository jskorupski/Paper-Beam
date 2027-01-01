import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { getSwatchesForTier } from '../../src/core/color-palettes';
import type { CanvasStack } from '../../src/render/canvas-stack';
import { runPurgeExpiredDeletedArtworksOp } from '../../src/storage/db-bulk-ops';
import { createDefaultPreferences, sanitizePreferences } from '../../src/storage/prefs-store';
import type { StudioDatabase } from '../../src/storage/studio-db';
import { ArtworkSessionManager } from '../../src/ui/artwork-session';
import {
  detectInstalledState,
  detectInstallPlatform,
  isIosOrIpadOs,
  shouldShowDeskInstallMenuOption,
} from '../../src/ui/pwa-install-controller';
import {
  IDLE_RESUME_THRESHOLD_MS,
  IDLE_RESUME_WINDOW_MS,
  PwaUpdateStateMachine,
  RELOAD_COOLDOWN_MS,
} from '../../src/ui/pwa-update-lifecycle';

describe('Preferences Sanitization, Default-ON Audio/Haptics & Palette Integrity', () => {
  it('defaults audio & haptics ON and safely sanitizes corrupted payloads without resetting valid fields', () => {
    const defaults = createDefaultPreferences();
    expect(defaults.sfxEnabled).toBe(true);
    expect(defaults.hapticsEnabled).toBe(true);
    expect(defaults.tier).toBe('play');
    expect(defaults.themePreference).toBe('system');

    const sanitized = sanitizePreferences({
      tier: 'invalid_tier',
      themePreference: 'sepia_invalid',
      sfxEnabled: false,
      activeColor: 'javascript:alert(1)',
      brushSizePx: 9999,
      activePaper: 'starry_midnight',
    });
    expect(sanitized.tier).toBe('play');
    expect(sanitized.themePreference).toBe('system');
    expect(sanitized.sfxEnabled).toBe(false);
    expect(sanitized.hapticsEnabled).toBe(true);
    expect(sanitized.activeColor).toBe('#EE3233');
    expect(sanitized.brushSizePx).toBe(26);
    expect(sanitizePreferences({ brushSizePx: 3 }).brushSizePx).toBe(3);
    expect(sanitizePreferences({ brushSizePx: 2 }).brushSizePx).toBe(26);
    expect(sanitized.activePaper).toBe('starry_midnight');

    const perTool = sanitizePreferences({
      tier: 'studio',
      activeTool: 'marker',
      toolOpacities: { watercolor: 0.4, eraser: 0.2, fake_tool: 0.5, marker: 5 },
      toolEdges: { eraser: 'soft', fineliner: 'soft', marker: 'bogus' },
    });
    expect(perTool.toolOpacities).toEqual({ watercolor: 0.4 });
    expect(perTool.toolEdges).toEqual({ eraser: 'soft' });
    const migrated = sanitizePreferences({
      activeTool: 'watercolor',
      brushOpacity: 0.55,
      brushEdge: 'soft',
    });
    expect(migrated.toolOpacities).toEqual({ watercolor: 0.55 });
    expect(migrated.toolEdges).toEqual({ watercolor: 'soft' });
    expect(sanitizePreferences({ themePreference: 'dark' }).themePreference).toBe('dark');
    expect(sanitizePreferences({ themePreference: 'light' }).themePreference).toBe('light');
  });

  it('always keeps Paper White visible in Play, Create, and Studio palettes', () => {
    for (const tier of ['play', 'create', 'studio'] as const) {
      const swatches = getSwatchesForTier(tier);
      expect(swatches.some((s) => s.id === 'white' && s.hex === '#FFFFFF')).toBe(true);
    }
    expect(getSwatchesForTier('play')).toHaveLength(11);
    expect(getSwatchesForTier('create').length).toBeGreaterThan(15);
  });

  it('latches hasUserInteracted and never auto-reloads cold boot mid-stroke or post-interaction', () => {
    const reloadFn = vi.fn();
    let strokeActive = false;
    const sm = new PwaUpdateStateMachine({
      hadControllerAtBoot: true,
      isStrokeActive: () => strokeActive,
      reloadPage: reloadFn,
    });

    expect(sm.hasUserInteracted()).toBe(false);
    expect(sm.canAutoReloadColdBoot()).toBe(true);

    strokeActive = true;
    expect(sm.canAutoReloadColdBoot()).toBe(false);
    sm.triggerSafeReload();
    expect(reloadFn).not.toHaveBeenCalled();

    strokeActive = false;
    sm.markUserInteracted();
    expect(sm.hasUserInteracted()).toBe(true);
    expect(sm.canAutoReloadColdBoot()).toBe(false);
  });

  it('guards controllerchange against cross-tab reloads after interaction unless explicitly approved', () => {
    const reloadFn = vi.fn();
    let strokeActive = false;
    const sm = new PwaUpdateStateMachine({
      hadControllerAtBoot: true,
      isStrokeActive: () => strokeActive,
      reloadPage: reloadFn,
    });

    const mockWorker = {
      state: 'installed',
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as ServiceWorker;

    // Cold boot before interaction allows controllerchange reload
    expect(sm.canAutoReloadOnControllerChange(false)).toBe(true);

    // Waiting worker present + user has interacted -> cross-tab controllerchange MUST NOT reload
    sm.setWaitingWorker(mockWorker);
    sm.markUserInteracted();
    expect(sm.hasWaitingWorker()).toBe(true);
    expect(sm.canAutoReloadOnControllerChange(true)).toBe(false);

    // Explicit approval via Parent Settings allows reload once stroke is inactive
    const origWindow = globalThis.window;
    (globalThis as unknown as { window: { setTimeout: typeof setTimeout } }).window = {
      setTimeout: (() => 1) as unknown as typeof setTimeout,
    };
    try {
      expect(sm.applyPendingUpdate(1000)).toBe(true);
      expect(sm.isUpdateApproved()).toBe(true);
      expect(sm.canAutoReloadOnControllerChange(true)).toBe(true);

      strokeActive = true;
      expect(sm.canAutoReloadOnControllerChange(true)).toBe(false);
    } finally {
      (globalThis as unknown as { window: typeof window }).window = origWindow;
    }
  });

  it('allows safe idle-resume updates only after threshold, with no stroke/modal, and respects reload cooldown', () => {
    let nowMs = 100_000;
    let lastReloadAt = 0;
    let strokeActive = false;
    let modalOpen = false;
    const reloadFn = vi.fn();

    const sm = new PwaUpdateStateMachine({
      hadControllerAtBoot: true,
      isStrokeActive: () => strokeActive,
      isModalOpen: () => modalOpen,
      reloadPage: reloadFn,
      readLastReloadAt: () => lastReloadAt,
      writeLastReloadAt: (ts) => {
        lastReloadAt = ts;
      },
      now: () => nowMs,
    });

    const mockWorker = {
      state: 'installed',
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as ServiceWorker;

    // No waiting worker -> false
    expect(sm.canAutoReloadOnIdleResume(IDLE_RESUME_THRESHOLD_MS + 1000)).toBe(false);

    sm.setWaitingWorker(mockWorker);
    // Short tab switch -> false
    expect(sm.canAutoReloadOnIdleResume(IDLE_RESUME_THRESHOLD_MS - 1000)).toBe(false);
    // Open modal or active stroke -> false
    modalOpen = true;
    expect(sm.canAutoReloadOnIdleResume(IDLE_RESUME_THRESHOLD_MS)).toBe(false);
    modalOpen = false;
    strokeActive = true;
    expect(sm.canAutoReloadOnIdleResume(IDLE_RESUME_THRESHOLD_MS)).toBe(false);
    strokeActive = false;

    // Recent reload cooldown -> false
    lastReloadAt = nowMs - (RELOAD_COOLDOWN_MS - 500);
    expect(sm.canAutoReloadOnIdleResume(IDLE_RESUME_THRESHOLD_MS)).toBe(false);

    // Past cooldown and idle -> true
    nowMs += RELOAD_COOLDOWN_MS;
    expect(sm.canAutoReloadOnIdleResume(IDLE_RESUME_THRESHOLD_MS)).toBe(true);

    // Cold-boot also honors reload cooldown, and deferred stroke-settled reload waits until stroke ends
    lastReloadAt = nowMs - 1000;
    expect(sm.canAutoReloadColdBoot()).toBe(false);
    nowMs += RELOAD_COOLDOWN_MS;
    expect(sm.canAutoReloadColdBoot()).toBe(true);

    strokeActive = true;
    sm.triggerSafeReload();
    expect(reloadFn).not.toHaveBeenCalled();
    strokeActive = false;
    sm.notifyStrokeSettled();
    expect(reloadFn).toHaveBeenCalledTimes(1);
  });

  it('supports overnight idle-resume update window and closes immediately on interaction or modal', () => {
    let strokeActive = false;
    let modalOpen = false;
    const sm = new PwaUpdateStateMachine({
      hadControllerAtBoot: true,
      isStrokeActive: () => strokeActive,
      isModalOpen: () => modalOpen,
      reloadPage: vi.fn(),
    });
    const mockWorker = {
      state: 'installed',
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as ServiceWorker;

    expect(IDLE_RESUME_WINDOW_MS).toBeGreaterThanOrEqual(10_000);
    // Child drew earlier in the previous session
    sm.markUserInteracted();
    expect(sm.canAutoReloadColdBoot()).toBe(false);

    // Short switch does not open deferred idle-resume window
    expect(sm.beginIdleResumeWindow(IDLE_RESUME_THRESHOLD_MS - 1000)).toBe(false);
    expect(sm.isIdleResumeWindowOpen()).toBe(false);

    // Returning after >= 5 minutes opens the window before any worker has finished downloading
    expect(sm.beginIdleResumeWindow(IDLE_RESUME_THRESHOLD_MS)).toBe(true);
    expect(sm.isIdleResumeWindowOpen()).toBe(true);

    // Newly installed worker discovered while window is still open -> safe to auto-reload
    sm.setWaitingWorker(mockWorker);
    expect(sm.canAutoReloadColdBoot()).toBe(false);
    expect(sm.canAutoReloadPendingIdleResume()).toBe(true);

    // Open modal or active stroke blocks pending idle-resume auto-reload
    modalOpen = true;
    expect(sm.canAutoReloadPendingIdleResume()).toBe(false);
    modalOpen = false;
    strokeActive = true;
    expect(sm.canAutoReloadPendingIdleResume()).toBe(false);
    strokeActive = false;
    expect(sm.canAutoReloadPendingIdleResume()).toBe(true);

    // Explicit close stops pending auto-reload
    sm.closeIdleResumeWindow();
    expect(sm.canAutoReloadPendingIdleResume()).toBe(false);

    // Child touching screen closes the window permanently until next long idle
    expect(sm.beginIdleResumeWindow(IDLE_RESUME_THRESHOLD_MS)).toBe(true);
    sm.markUserInteracted();
    expect(sm.isIdleResumeWindowOpen()).toBe(false);
    expect(sm.canAutoReloadPendingIdleResume()).toBe(false);
  });

  it('treats hashed /assets/* bundles as critical and prevents MIME-poisoned SW shells', () => {
    const swSource = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');
    expect(swSource).toContain("url.startsWith('/assets/')");
    expect(swSource).toContain('await cache.match(url)');
    expect(swSource).not.toContain('const alreadyCached = new Set(APP_SHELL_URLS);');
    expect(swSource).toContain('isValidResponseForPath');
    expect(swSource).toContain("cache: isCritical ? 'reload' : 'no-cache'");
    expect(swSource).toContain('expectedAssets');
    expect(swSource).toContain('matchValidFromVersionedCaches');
    expect(swSource).toContain('hasPoisonedPreviousShellCache');

    const wrangler = JSON.parse(readFileSync(resolve(process.cwd(), 'wrangler.jsonc'), 'utf8')) as {
      assets?: { not_found_handling?: string };
    };
    expect(wrangler.assets?.not_found_handling).toBe('none');

    const earlyInstall = readFileSync(resolve(process.cwd(), 'public/early-install.js'), 'utf8');
    expect(earlyInstall).toContain('paperbeam.pwa.bootRecoveryAt');
    expect(earlyInstall).toContain('__PB_APP_BOOTED');
    expect(earlyInstall).not.toContain('indexedDB');
    expect(earlyInstall).not.toContain('localStorage');
  });

  it('accurately detects installed state, iOS/iPadOS Safari vs third-party browsers, and install menu visibility', () => {
    expect(detectInstalledState({ userAgent: 'Chrome', maxTouchPoints: 0, standalone: true })).toBe(true);
    expect(
      detectInstalledState({
        userAgent: 'Android Chrome',
        maxTouchPoints: 5,
        referrer: 'android-app://com.example.paperbeam',
      })
    ).toBe(true);
    expect(
      detectInstalledState({
        userAgent: 'Chrome',
        maxTouchPoints: 0,
        matchDisplayMode: (m) => m === 'standalone',
      })
    ).toBe(true);
    expect(detectInstalledState({ userAgent: 'Safari', maxTouchPoints: 5 })).toBe(false);

    const ipadUa =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
    const ipadDesktopChromeUa =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
    expect(isIosOrIpadOs(ipadUa, 5)).toBe(true);
    expect(isIosOrIpadOs(ipadUa, 0)).toBe(false);

    const iphoneSafariUa =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
    const iphoneChromeUa =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/124.0.0.0 Mobile/15E148 Safari/604.1';
    const macSafariUa = ipadUa;
    const androidChromeUa =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

    expect(
      detectInstallPlatform({ userAgent: iphoneSafariUa, maxTouchPoints: 5, standalone: true }, false)
    ).toBe('installed');
    expect(detectInstallPlatform({ userAgent: androidChromeUa, maxTouchPoints: 5 }, true)).toBe(
      'native-prompt'
    );
    expect(detectInstallPlatform({ userAgent: iphoneSafariUa, maxTouchPoints: 5 }, false)).toBe('ios-safari');
    expect(detectInstallPlatform({ userAgent: ipadUa, maxTouchPoints: 5 }, false)).toBe('ios-safari');
    expect(detectInstallPlatform({ userAgent: iphoneChromeUa, maxTouchPoints: 5 }, false)).toBe('ios-other');
    expect(detectInstallPlatform({ userAgent: ipadDesktopChromeUa, maxTouchPoints: 5 }, false)).toBe(
      'ios-other'
    );
    expect(detectInstallPlatform({ userAgent: macSafariUa, maxTouchPoints: 0 }, false)).toBe('macos-safari');
    expect(detectInstallPlatform({ userAgent: androidChromeUa, maxTouchPoints: 5 }, false)).toBe(
      'browser-manual'
    );

    expect(shouldShowDeskInstallMenuOption('native-prompt')).toBe(true);
    expect(shouldShowDeskInstallMenuOption('ios-safari')).toBe(true);
    expect(shouldShowDeskInstallMenuOption('ios-other')).toBe(true);
    expect(shouldShowDeskInstallMenuOption('installed')).toBe(false);
    expect(shouldShowDeskInstallMenuOption('macos-safari')).toBe(false);
    expect(shouldShowDeskInstallMenuOption('browser-manual')).toBe(false);
  });

  it('rejects Object.prototype keys in sanitizePreferences activeTool and toolOpacities', () => {
    const sanitized = sanitizePreferences({
      activeTool: 'toString',
      toolOpacities: {
        constructor: 0.5,
        toString: 0.4,
        valueOf: 0.3,
        watercolor: 0.65,
      },
    });
    expect(sanitized.activeTool).toBe('crayon');
    expect(sanitized.toolOpacities).toEqual({ watercolor: 0.65 });
    expect(sanitizePreferences({ activeTool: 'constructor' }).activeTool).toBe('crayon');
  });

  it('unconditionally cleans orphaned trayVisible: false assets while shielding active Undo/Redo refs', async () => {
    const deletedStickers: string[] = [];
    const deletedPatterns: string[] = [];
    const now = Date.now();
    const oldTs = now - 120_000;
    const freshTs = now - 5_000;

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
                  {
                    id: 'art-active',
                    referencedAssetIds: ['stk-custom-referenced'],
                    coloringSheetId: undefined,
                    initialColoringSheetId: undefined,
                  },
                ];
              } else if (name === 'stickers') {
                req.result = [
                  { id: 'stk-custom-orphan', trayVisible: false, createdAt: oldTs },
                  { id: 'stk-custom-undo-redo', trayVisible: false, createdAt: oldTs },
                  { id: 'stk-custom-referenced', trayVisible: false, createdAt: oldTs },
                  { id: 'stk-custom-fresh', trayVisible: false, createdAt: freshTs },
                  { id: 'stk-custom-visible', trayVisible: true, createdAt: oldTs },
                ];
              } else if (name === 'patterns') {
                req.result = [
                  { id: 'pat-custom-orphan', trayVisible: false, createdAt: oldTs },
                  { id: 'pat-custom-redo', trayVisible: false, createdAt: oldTs },
                ];
              }
              queueMicrotask(() => req.onsuccess?.({ target: req }));
              return req;
            },
            delete: (id: string) => {
              if (name === 'stickers') deletedStickers.push(id);
              if (name === 'patterns') deletedPatterns.push(id);
            },
          }),
        };
        const runAfterMicrotasks = async () => {
          await Promise.resolve();
          await Promise.resolve();
          tx.oncomplete?.();
        };
        void runAfterMicrotasks();
        return tx;
      },
    } as unknown as IDBDatabase;

    const purged = await runPurgeExpiredDeletedArtworksOp(
      fakeDb,
      7 * 24 * 3600 * 1000,
      new Map(),
      new Set(['stk-custom-undo-redo', 'pat-custom-redo'])
    );
    expect(purged).toBe(0);
    expect(deletedStickers).toEqual(['stk-custom-orphan']);
    expect(deletedPatterns).toEqual(['pat-custom-orphan']);

    // Verify ArtworkSessionManager.enforceStorageQuotaGuard shields history + tileUndo refs
    let capturedProtected: ReadonlySet<string> | undefined;
    const spyDb = {
      purgeExpiredDeletedArtworks: async (_ms: number, protectedIds?: ReadonlySet<string>) => {
        capturedProtected = protectedIds;
        return 0;
      },
      getStorageEstimate: async () => ({ usageBytes: 100, quotaBytes: 10_000, ratio: 0.01 }),
    } as unknown as StudioDatabase;
    const spyStack = {
      getDimensions: () => ({ width: 1600, height: 1200 }),
      getActivePaper: () => 'warm_ivory' as const,
      getActiveColoringPageId: () => null,
      getActivePatternId: () => null,
      stickers: { getInstances: () => [] },
      history: {
        getAllCommands: () => [
          { kind: 'pattern_fill', id: 1, layerIndex: 0, patternId: 'pat-custom-redo-tail', x: 10, y: 10 },
        ],
        getActiveCommands: () => [],
      },
      tileUndo: {
        collectSceneAssetRefs: () => ['cutout-redo-1', 'custom-coloring-redo-2', 'stk-cat'],
      },
    } as unknown as CanvasStack;

    const session = new ArtworkSessionManager(spyDb, spyStack);
    await session.enforceStorageQuotaGuard();
    expect(capturedProtected?.has('pat-custom-redo-tail')).toBe(true);
    expect(capturedProtected?.has('cutout-redo-1')).toBe(true);
    expect(capturedProtected?.has('custom-coloring-redo-2')).toBe(true);
    expect(capturedProtected?.has('stk-cat')).toBe(false);
  });

  it('aborts non-explicit PWA auto-reload if user interacts or opens a modal mid-activation and caches /early-install.js no-store', () => {
    let modalOpen = false;
    const reloadFn = vi.fn();
    const sm = new PwaUpdateStateMachine({
      hadControllerAtBoot: true,
      isStrokeActive: () => false,
      isModalOpen: () => modalOpen,
      reloadPage: reloadFn,
    });
    const listeners = new Set<() => void>();
    const worker = {
      state: 'installed',
      postMessage: vi.fn(),
      addEventListener: (_type: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_type: string, fn: () => void) => listeners.delete(fn),
    };
    const origWindow = globalThis.window;
    (globalThis as unknown as { window: { setTimeout: typeof setTimeout } }).window = {
      setTimeout: (() => 1) as unknown as typeof setTimeout,
    };
    try {
      sm.setWaitingWorker(worker as unknown as ServiceWorker);
      expect(sm.applyPendingUpdate(4000, false)).toBe(true);
      // User taps during SW activation before `activated` fires -> auto-reload MUST abort
      sm.markUserInteracted();
      worker.state = 'activated';
      for (const fn of listeners) fn();
      expect(reloadFn).not.toHaveBeenCalled();

      // Modal opens during idle-resume activation -> auto-reload MUST abort
      const worker2 = {
        state: 'installed',
        postMessage: vi.fn(),
        addEventListener: (_type: string, fn: () => void) => listeners.add(fn),
        removeEventListener: (_type: string, fn: () => void) => listeners.delete(fn),
      };
      listeners.clear();
      sm.setWaitingWorker(worker2 as unknown as ServiceWorker);
      expect(sm.applyPendingUpdate(4000, false)).toBe(true);
      modalOpen = true;
      worker2.state = 'activated';
      for (const fn of listeners) fn();
      expect(reloadFn).not.toHaveBeenCalled();
    } finally {
      (globalThis as unknown as { window: typeof window }).window = origWindow;
    }

    const headers = readFileSync(resolve(process.cwd(), 'public/_headers'), 'utf8');
    expect(headers).toContain('/early-install.js\n  Cache-Control: no-cache, no-store, must-revalidate');
    const sw = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');
    expect(sw).toContain('await caches.delete(SHELL_CACHE)');
  });
});
