import { describe, expect, it, vi } from 'vitest';
import { getSwatchesForTier } from '../../src/core/color-palettes';
import { createDefaultPreferences, sanitizePreferences } from '../../src/storage/prefs-store';
import { PwaUpdateStateMachine } from '../../src/ui/pwa-update-lifecycle';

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
    expect(sanitized.activePaper).toBe('starry_midnight');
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
});
