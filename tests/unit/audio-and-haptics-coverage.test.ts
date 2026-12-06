import { describe, expect, it, vi } from 'vitest';
import { HapticsController } from '../../src/audio/haptics';
import { MOVE_RECOVERY_EVENTS, SoundEngine } from '../../src/audio/sound-engine';

describe('Tactile Web Audio & Cross-Platform Haptics Coverage', () => {
  it('AUDIO-HAPTICS-01: defaults ON, respects mute, supports Android vibrate & iOS discrete sub-bass fallback', () => {
    const sound = new SoundEngine();
    expect(sound.isEnabled()).toBe(true);
    expect(MOVE_RECOVERY_EVENTS).toEqual(['touchstart', 'pointermove', 'touchmove']);

    const subBassSpy = vi.spyOn(sound, 'playSubBassFallback');
    const haptics = new HapticsController(sound);
    expect(haptics.isEnabled()).toBe(true);

    // Without navigator.vibrate (iOS Safari), triggers discrete sub-bass fallback cleanly without throwing
    haptics.trigger('bucket');
    expect(subBassSpy).toHaveBeenCalledTimes(1);

    // With navigator.vibrate (Android), triggers LRA pulse 10..100ms
    const vibrateMock = vi.fn().mockReturnValue(true);
    Object.defineProperty(globalThis, 'navigator', {
      value: { vibrate: vibrateMock },
      configurable: true,
    });
    haptics.trigger('undo');
    expect(vibrateMock).toHaveBeenCalledWith(18);

    // Respects mute toggle
    haptics.setEnabled(false);
    haptics.trigger('clear');
    expect(vibrateMock).toHaveBeenCalledTimes(1);

    sound.setEnabled(false);
    expect(sound.isEnabled()).toBe(false);
  });
});
