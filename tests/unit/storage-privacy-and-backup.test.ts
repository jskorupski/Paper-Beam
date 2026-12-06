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

    const sanitized = sanitizePreferences({
      tier: 'invalid_tier',
      sfxEnabled: false,
      activeColor: 'javascript:alert(1)',
      brushSizePx: 9999,
      activePaper: 'starry_midnight',
    });
    expect(sanitized.tier).toBe('play');
    expect(sanitized.sfxEnabled).toBe(false);
    expect(sanitized.hapticsEnabled).toBe(true);
    expect(sanitized.activeColor).toBe('#EE3233');
    expect(sanitized.brushSizePx).toBe(26);
    expect(sanitized.activePaper).toBe('starry_midnight');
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
});
