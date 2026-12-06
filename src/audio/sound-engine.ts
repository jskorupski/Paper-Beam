import { AUDIO_CHIME_POLYPHONY, AUDIO_LIMITER_DBFS } from '../core/constants';
import type { BrushToolId } from '../core/types';

export const MOVE_RECOVERY_EVENTS = ['touchstart', 'pointermove', 'touchmove'] as const;

/**
 * Tactile Web Audio synthesizer (`AUDIO-HAPTICS-01`) with `-6 dBFS` master limiter,
 * polyphony cap, synchronous `pointerdown` iOS unlock, and mobile `window.blur` touch recovery.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private enabled = true;
  private windowBlurred = false;
  private activeChimes = 0;
  private lastFoleyAt = 0;
  private chimeIdx = 0;

  private readonly pentatonicHz = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5];

  constructor(initialEnabled = true) {
    this.enabled = initialEnabled;
    if (typeof window !== 'undefined') {
      window.addEventListener('blur', () => {
        this.windowBlurred = true;
      });
      window.addEventListener('focus', () => {
        this.windowBlurred = false;
      });
      for (const evt of MOVE_RECOVERY_EVENTS) {
        window.addEventListener(
          evt,
          () => {
            if (this.windowBlurred && !document.hidden) {
              this.windowBlurred = false;
            }
          },
          { capture: true, passive: true }
        );
      }
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(enabled ? 0.48 : 0, this.ctx.currentTime, 0.015);
    }
  }

  /**
   * Called synchronously on the first `pointerdown` so iOS CoreAudio unlocks immediately (`P2-18`).
   */
  unlockSync(): void {
    if (typeof AudioContext === 'undefined') return;
    if (!this.ctx) {
      const ctx = new AudioContext();
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(AUDIO_LIMITER_DBFS, ctx.currentTime);
      compressor.ratio.setValueAtTime(12, ctx.currentTime);
      compressor.attack.setValueAtTime(0.002, ctx.currentTime);
      compressor.release.setValueAtTime(0.08, ctx.currentTime);

      const master = ctx.createGain();
      master.gain.setValueAtTime(this.enabled ? 0.48 : 0, ctx.currentTime);
      master.connect(compressor);
      compressor.connect(ctx.destination);
      this.ctx = ctx;
      this.masterGain = master;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => undefined);
    }
  }

  private canPlay(): boolean {
    return (
      this.enabled &&
      !this.windowBlurred &&
      (typeof document === 'undefined' || !document.hidden) &&
      this.ctx !== null &&
      this.masterGain !== null
    );
  }

  playButtonTap(): void {
    this.unlockSync();
    if (!this.canPlay() || !this.ctx || !this.masterGain) return;
    this.playTone(440, 0.045, 'triangle', 0.14);
  }

  playBrushFoley(tool: BrushToolId, velocity: number): void {
    const now = performance.now();
    if (now - this.lastFoleyAt < 65) return;
    this.lastFoleyAt = now;
    if (!this.canPlay() || !this.ctx || !this.masterGain) return;

    if (tool === 'rainbow_glitter') {
      const hz = this.pentatonicHz[this.chimeIdx % this.pentatonicHz.length];
      this.chimeIdx += 1;
      this.playTone(hz, 0.12, 'sine', 0.14);
      return;
    }

    const baseHz = tool === 'crayon' ? 280 + velocity * 120 : tool === 'eraser' ? 160 : 220;
    this.playTone(baseHz, 0.04, 'sine', 0.06);
  }

  playUndoCue(isRedo = false): void {
    this.unlockSync();
    if (!this.canPlay()) return;
    this.playTone(isRedo ? 440 : 523.25, 0.06, 'sine', 0.16);
    setTimeout(() => {
      if (this.canPlay()) this.playTone(isRedo ? 587.33 : 392.0, 0.08, 'sine', 0.14);
    }, 55);
  }

  playBucketPop(): void {
    this.unlockSync();
    if (!this.canPlay()) return;
    this.playTone(340, 0.09, 'sine', 0.22);
  }

  playClearWhoosh(): void {
    this.unlockSync();
    if (!this.canPlay()) return;
    this.playTone(260, 0.14, 'triangle', 0.16);
  }

  playSubBassFallback(): void {
    if (!this.canPlay()) return;
    this.playTone(88, 0.055, 'sine', 0.18);
  }

  private playTone(freqHz: number, durationSec: number, wave: OscillatorType, peakGain: number): void {
    if (!this.ctx || !this.masterGain) return;
    if (this.activeChimes >= AUDIO_CHIME_POLYPHONY) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = wave;
    osc.frequency.setValueAtTime(freqHz, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peakGain, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(gain);
    gain.connect(this.masterGain);
    this.activeChimes += 1;
    osc.onended = () => {
      this.activeChimes = Math.max(0, this.activeChimes - 1);
      osc.disconnect();
      gain.disconnect();
    };
    osc.start(now);
    osc.stop(now + durationSec + 0.01);
  }
}
