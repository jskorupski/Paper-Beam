import {
  AUDIO_CHIME_POLYPHONY,
  AUDIO_FOLEY_CHANNELS,
  AUDIO_LIMITER_DBFS,
  BUTTON_TAP_AUDIO_COOLDOWN_MS,
} from '../core/constants';
import type { BrushToolId } from '../core/types';

export const MOVE_RECOVERY_EVENTS = ['touchstart', 'pointermove', 'touchmove'] as const;

interface PooledFoleyVoice {
  osc: OscillatorNode;
  gain: GainNode;
}

/**
 * Tactile Web Audio synthesizer (`AUDIO-HAPTICS-01`) with `-6 dBFS` master limiter,
 * pooled persistent foley voices (zero per-dab node allocs), polyphony cap,
 * synchronous `pointerdown` iOS unlock, and mobile `window.blur` touch recovery.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private foleyVoices: PooledFoleyVoice[] = [];
  private foleyVoiceIdx = 0;
  private enabled = true;
  private windowBlurred = false;
  private activeChimes = 0;
  private lastFoleyAt = 0;
  private lastButtonTapAt = 0;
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
    if (!this.enabled || typeof AudioContext === 'undefined') return;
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

  private ensureFoleyPool(): boolean {
    if (!this.ctx || !this.masterGain) return false;
    if (this.foleyVoices.length > 0) return true;
    const now = this.ctx.currentTime;
    for (let i = 0; i < AUDIO_FOLEY_CHANNELS; i++) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(220, now);
      gain.gain.setValueAtTime(0.0001, now);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      this.foleyVoices.push({ osc, gain });
    }
    return true;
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
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowMs - this.lastButtonTapAt < BUTTON_TAP_AUDIO_COOLDOWN_MS) return;
    this.lastButtonTapAt = nowMs;
    this.unlockSync();
    if (!this.canPlay() || !this.ctx || !this.masterGain) return;
    this.playTone(440, 0.045, 'triangle', 0.14);
  }

  playBrushFoley(tool: BrushToolId, velocity: number): void {
    const nowMs = performance.now();
    if (nowMs - this.lastFoleyAt < 65) return;
    this.lastFoleyAt = nowMs;
    if (!this.canPlay() || !this.ctx || !this.masterGain || !this.ensureFoleyPool()) return;

    const voice = this.foleyVoices[this.foleyVoiceIdx % this.foleyVoices.length];
    this.foleyVoiceIdx += 1;
    if (!voice) return;

    let hz: number;
    let durationSec: number;
    let peakGain: number;
    if (tool === 'rainbow_glitter') {
      hz = this.pentatonicHz[this.chimeIdx % this.pentatonicHz.length];
      this.chimeIdx += 1;
      durationSec = 0.12;
      peakGain = 0.14;
    } else {
      hz = tool === 'crayon' ? 280 + velocity * 120 : tool === 'eraser' ? 160 : 220;
      durationSec = 0.04;
      peakGain = 0.06;
    }

    const now = this.ctx.currentTime;
    voice.osc.frequency.setValueAtTime(hz, now);
    voice.gain.gain.cancelScheduledValues(now);
    voice.gain.gain.setValueAtTime(0.0001, now);
    voice.gain.gain.linearRampToValueAtTime(peakGain, now + 0.006);
    voice.gain.gain.setTargetAtTime(0.0001, now + 0.008, durationSec * 0.35);
  }

  playUndoCue(isRedo = false): void {
    this.unlockSync();
    if (!this.canPlay()) return;
    this.playTone(isRedo ? 440 : 523.25, 0.06, 'sine', 0.16, 0);
    this.playTone(isRedo ? 587.33 : 392.0, 0.08, 'sine', 0.14, 0.055);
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

  private playTone(
    freqHz: number,
    durationSec: number,
    wave: OscillatorType,
    peakGain: number,
    startOffsetSec = 0
  ): void {
    if (!this.ctx || !this.masterGain) return;
    if (this.activeChimes >= AUDIO_CHIME_POLYPHONY) return;

    const now = this.ctx.currentTime + startOffsetSec;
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
