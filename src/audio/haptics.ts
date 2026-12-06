import type { SoundEngine } from './sound-engine';

export type HapticPatternId = 'tap' | 'undo' | 'bucket' | 'clear' | 'gate_open';

const PATTERN_MS: Record<HapticPatternId, number> = {
  tap: 12,
  undo: 18,
  bucket: 24,
  clear: 36,
  gate_open: 45,
};

/**
 * Cross-platform tactile haptics (`AUDIO-HAPTICS-01`):
 * Triggers `navigator.vibrate(10..100ms)` on Android Chrome/WebAPK and falls back
 * gracefully to discrete sub-bass CoreAudio feedback on iOS Safari (zero throws).
 */
export class HapticsController {
  private enabled = true;
  private sound: SoundEngine;

  constructor(sound: SoundEngine, initialEnabled = true) {
    this.sound = sound;
    this.enabled = initialEnabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  trigger(pattern: HapticPatternId): void {
    if (!this.enabled) return;
    const ms = PATTERN_MS[pattern];
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(ms);
        return;
      } catch {
        // Ignore blocked vibrate calls
      }
    }
    this.sound.playSubBassFallback();
  }
}
