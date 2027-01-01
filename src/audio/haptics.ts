import type { SoundEngine } from './sound-engine';

export type HapticPatternId = 'tap' | 'undo' | 'bucket' | 'clear' | 'gate_open';

const PATTERN_MS: Record<HapticPatternId, number> = {
  tap: 12,
  undo: 18,
  bucket: 24,
  clear: 36,
  gate_open: 45,
};

function isReducedMotionActive(): boolean {
  if (typeof document !== 'undefined' && document.body?.classList?.contains('reduced-motion')) {
    return true;
  }
  return Boolean(
    typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Cross-platform tactile haptics (`AUDIO-HAPTICS-01`):
 * Triggers `navigator.vibrate(10..100ms)` on Android Chrome/WebAPK and falls back
 * gracefully to discrete sub-bass CoreAudio feedback on iOS Safari (zero throws),
 * honoring both in-app and OS reduced-motion preferences.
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
    if (!this.enabled || isReducedMotionActive()) return;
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
