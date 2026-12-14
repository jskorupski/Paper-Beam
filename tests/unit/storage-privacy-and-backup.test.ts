import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { getSwatchesForTier } from '../../src/core/color-palettes';
import { createDefaultPreferences, sanitizePreferences } from '../../src/storage/prefs-store';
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
});
