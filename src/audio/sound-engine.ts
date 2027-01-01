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

interface ActiveChimeHandle {
  osc: OscillatorNode;
  gain: GainNode;
  released: boolean;
}

function holdGainParam(param: AudioParam, now: number): void {
  const withHold = param as AudioParam & { cancelAndHoldAtTime?: (t: number) => AudioParam };
  if (typeof withHold.cancelAndHoldAtTime === 'function') {
    withHold.cancelAndHoldAtTime(now);
  } else {
    param.cancelScheduledValues(now);
    param.setValueAtTime(Math.max(0.0001, param.value), now);
  }
}

function safeDisconnect(node: AudioNode): void {
  try {
    node.disconnect();
  } catch {
    // Already disconnected
  }
}

/**
 * Tactile Web Audio synthesizer (`AUDIO-HAPTICS-01`) with brickwall `-6 dBFS` master limiter,
 * pooled persistent foley voices (zero per-dab node allocs), FIFO chime voice stealing,
 * synchronous `pointerdown` iOS unlock/resume (including `'interrupted'`), and clean suspend/dispose.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private foleyVoices: PooledFoleyVoice[] = [];
  private activeChimes: ActiveChimeHandle[] = [];
  private foleyVoiceIdx = 0;
  private enabled = true;
  private windowBlurred = false;
  private disposed = false;
  private lastFoleyAt = 0;
  private lastButtonTapAt = 0;
  private chimeIdx = 0;

  private readonly pentatonicHz = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5];

  private readonly onBlur = (): void => {
    this.windowBlurred = true;
  };

  private readonly onFocus = (): void => {
    this.windowBlurred = false;
  };

  private readonly onMoveRecovery = (): void => {
    if (this.windowBlurred && (typeof document === 'undefined' || !document.hidden)) {
      this.windowBlurred = false;
    }
  };

  private readonly onVisibilityChange = (): void => {
    if (typeof document === 'undefined') return;
    if (document.hidden) {
      this.windowBlurred = true;
      this.fadeMasterAndSuspend();
    } else {
      this.windowBlurred = false;
      if (this.enabled && this.masterGain && this.ctx && this.ctx.state !== 'closed') {
        const now = this.ctx.currentTime;
        holdGainParam(this.masterGain.gain, now);
        this.masterGain.gain.linearRampToValueAtTime(0.48, now + 0.008);
      }
    }
  };

  constructor(initialEnabled = true) {
    this.enabled = initialEnabled;
    if (typeof window !== 'undefined') {
      window.addEventListener('blur', this.onBlur);
      window.addEventListener('focus', this.onFocus);
      for (const evt of MOVE_RECOVERY_EVENTS) {
        window.addEventListener(evt, this.onMoveRecovery, { capture: true, passive: true });
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!this.masterGain || !this.ctx || this.ctx.state === 'closed') return;
    const now = this.ctx.currentTime;
    const g = this.masterGain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    if (!enabled) {
      g.linearRampToValueAtTime(0, now + 0.005);
      while (this.activeChimes.length > 0) {
        const handle = this.activeChimes.shift();
        if (handle) this.stealChimeHandle(handle);
      }
      if (this.ctx.state === 'running') {
        void this.ctx.suspend().catch(() => undefined);
      }
    } else {
      g.linearRampToValueAtTime(0.48, now + 0.008);
      if (this.ctx.state !== 'running') {
        void this.ctx.resume().catch(() => undefined);
      }
    }
  }

  /**
   * Called synchronously on the first `pointerdown` so iOS CoreAudio unlocks immediately (`P2-18`).
   * Resumes whenever `ctx.state !== 'running'` (covering both `'suspended'` and iOS `'interrupted'`).
   */
  unlockSync(forHaptics = false): void {
    if (this.disposed || (!this.enabled && !forHaptics) || typeof AudioContext === 'undefined') return;
    if (!this.ctx || this.ctx.state === 'closed') {
      const ctx = new AudioContext();
      const now = ctx.currentTime;
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(AUDIO_LIMITER_DBFS, now);
      compressor.knee.setValueAtTime(0, now);
      compressor.ratio.setValueAtTime(20, now);
      compressor.attack.setValueAtTime(0.001, now);
      compressor.release.setValueAtTime(0.05, now);

      const master = ctx.createGain();
      master.gain.setValueAtTime(this.enabled ? 0.48 : 0, now);
      master.connect(compressor);
      compressor.connect(ctx.destination);
      this.ctx = ctx;
      this.compressor = compressor;
      this.masterGain = master;
      this.foleyVoices = [];
      this.activeChimes = [];
    }
    if (this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => undefined);
    }
  }

  /** Detaches listeners, stops pooled/active oscillators, and closes the AudioContext cleanly. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('blur', this.onBlur);
      window.removeEventListener('focus', this.onFocus);
      for (const evt of MOVE_RECOVERY_EVENTS) {
        window.removeEventListener(evt, this.onMoveRecovery, { capture: true });
      }
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
    for (const v of this.foleyVoices) {
      try {
        v.osc.stop();
      } catch {
        // Ignore stopped oscillator
      }
      safeDisconnect(v.osc);
      safeDisconnect(v.gain);
    }
    this.foleyVoices = [];
    while (this.activeChimes.length > 0) {
      const h = this.activeChimes.shift();
      if (h) this.stealChimeHandle(h);
    }
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => undefined);
    }
    this.ctx = null;
    this.compressor = null;
    this.masterGain = null;
  }

  private fadeMasterAndSuspend(): void {
    if (!this.ctx || !this.masterGain || this.ctx.state === 'closed') return;
    const now = this.ctx.currentTime;
    const g = this.masterGain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(0, now + 0.005);
    if (this.ctx.state === 'running') {
      void this.ctx.suspend().catch(() => undefined);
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
      try {
        osc.start(now);
        this.foleyVoices.push({ osc, gain });
      } catch {
        safeDisconnect(osc);
        safeDisconnect(gain);
      }
    }
    return this.foleyVoices.length > 0;
  }

  private canPlay(ignoreSfxMute = false): boolean {
    return (
      !this.disposed &&
      (ignoreSfxMute || this.enabled) &&
      !this.windowBlurred &&
      (typeof document === 'undefined' || !document.hidden) &&
      this.ctx !== null &&
      this.compressor !== null &&
      this.masterGain !== null &&
      this.ctx.state === 'running'
    );
  }

  playButtonTap(): void {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowMs - this.lastButtonTapAt < BUTTON_TAP_AUDIO_COOLDOWN_MS) return;
    this.lastButtonTapAt = nowMs;
    this.unlockSync();
    if (!this.canPlay()) return;
    this.playTone(440, 0.045, 'triangle', 0.14);
  }

  playBrushFoley(tool: BrushToolId, velocity: number): void {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowMs - this.lastFoleyAt < 65) return;
    this.lastFoleyAt = nowMs;
    this.unlockSync();
    if (!this.canPlay() || !this.ctx || !this.ensureFoleyPool()) return;

    const voice = this.foleyVoices[this.foleyVoiceIdx % this.foleyVoices.length];
    this.foleyVoiceIdx += 1;
    if (!voice) return;

    const safeVel = Number.isFinite(velocity) ? Math.max(0, Math.min(2, velocity)) : 0;
    let hz: number;
    let durationSec: number;
    let peakGain: number;
    if (tool === 'rainbow_glitter') {
      hz = this.pentatonicHz[this.chimeIdx % this.pentatonicHz.length];
      this.chimeIdx += 1;
      durationSec = 0.12;
      peakGain = 0.14;
    } else {
      hz = tool === 'crayon' ? 280 + safeVel * 120 : tool === 'eraser' ? 160 : 220;
      durationSec = 0.04;
      peakGain = 0.06;
    }

    const now = this.ctx.currentTime;
    voice.osc.frequency.setValueAtTime(hz, now);
    holdGainParam(voice.gain.gain, now);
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

  /** Discrete iOS haptic sub-bass fallback decoupled from SFX mute (still routed through `-6 dBFS` limiter). */
  playSubBassFallback(): void {
    this.unlockSync(true);
    if (!this.canPlay(true) || !this.compressor) return;
    this.playTone(88, 0.055, 'sine', 0.086, 0, this.compressor);
  }

  private stealChimeHandle(handle: ActiveChimeHandle): void {
    if (handle.released) return;
    handle.released = true;
    if (!this.ctx) {
      safeDisconnect(handle.osc);
      safeDisconnect(handle.gain);
      return;
    }
    const now = this.ctx.currentTime;
    try {
      holdGainParam(handle.gain.gain, now);
      handle.gain.gain.linearRampToValueAtTime(0.0001, now + 0.005);
      handle.osc.stop(now + 0.008);
    } catch {
      safeDisconnect(handle.osc);
      safeDisconnect(handle.gain);
    }
  }

  private playTone(
    freqHz: number,
    durationSec: number,
    wave: OscillatorType,
    peakGain: number,
    startOffsetSec = 0,
    targetNode: AudioNode | null = this.masterGain
  ): void {
    if (!this.ctx || !targetNode) return;
    while (this.activeChimes.length >= AUDIO_CHIME_POLYPHONY) {
      const oldest = this.activeChimes.shift();
      if (oldest) this.stealChimeHandle(oldest);
    }

    const now = this.ctx.currentTime + startOffsetSec;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = wave;
    osc.frequency.setValueAtTime(freqHz, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peakGain, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(gain);
    gain.connect(targetNode);
    const handle: ActiveChimeHandle = { osc, gain, released: false };
    osc.onended = () => {
      if (!handle.released) {
        handle.released = true;
        const idx = this.activeChimes.indexOf(handle);
        if (idx >= 0) this.activeChimes.splice(idx, 1);
      }
      safeDisconnect(osc);
      safeDisconnect(gain);
    };
    try {
      osc.start(now);
      osc.stop(now + durationSec + 0.01);
      this.activeChimes.push(handle);
    } catch {
      handle.released = true;
      safeDisconnect(osc);
      safeDisconnect(gain);
    }
  }
}
