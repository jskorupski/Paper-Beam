import { afterEach, describe, expect, it, vi } from 'vitest';
import { type HapticPatternId, HapticsController } from '../../src/audio/haptics';
import { MOVE_RECOVERY_EVENTS, SoundEngine } from '../../src/audio/sound-engine';
import {
  AUDIO_CHIME_POLYPHONY,
  AUDIO_FOLEY_CHANNELS,
  AUDIO_LIMITER_DBFS,
  BUTTON_TAP_AUDIO_COOLDOWN_MS,
} from '../../src/core/constants';

interface MockParam {
  value: number;
  setValueCalls: Array<[number, number]>;
  linearRampCalls: Array<[number, number]>;
  expRampCalls: Array<[number, number]>;
  setTargetCalls: Array<[number, number, number]>;
  cancelScheduledCalls: number[];
  cancelAndHoldCalls: number[];
  setValueAtTime: (v: number, t: number) => MockParam;
  linearRampToValueAtTime: (v: number, t: number) => MockParam;
  exponentialRampToValueAtTime: (v: number, t: number) => MockParam;
  setTargetAtTime: (v: number, t: number, tc: number) => MockParam;
  cancelScheduledValues: (t: number) => MockParam;
  cancelAndHoldAtTime?: (t: number) => MockParam;
}

function createMockParam(initialValue: number, withCancelAndHold = true): MockParam {
  const param: MockParam = {
    value: initialValue,
    setValueCalls: [],
    linearRampCalls: [],
    expRampCalls: [],
    setTargetCalls: [],
    cancelScheduledCalls: [],
    cancelAndHoldCalls: [],
    setValueAtTime(v: number, t: number) {
      param.value = v;
      param.setValueCalls.push([v, t]);
      return param;
    },
    linearRampToValueAtTime(v: number, t: number) {
      param.value = v;
      param.linearRampCalls.push([v, t]);
      return param;
    },
    exponentialRampToValueAtTime(v: number, t: number) {
      param.value = v;
      param.expRampCalls.push([v, t]);
      return param;
    },
    setTargetAtTime(v: number, t: number, tc: number) {
      param.value = v;
      param.setTargetCalls.push([v, t, tc]);
      return param;
    },
    cancelScheduledValues(t: number) {
      param.cancelScheduledCalls.push(t);
      return param;
    },
  };
  if (withCancelAndHold) {
    param.cancelAndHoldAtTime = (t: number) => {
      param.cancelAndHoldCalls.push(t);
      return param;
    };
  }
  return param;
}

interface MockOscNode {
  type: OscillatorType;
  frequency: MockParam;
  connectedTo: unknown[];
  disconnected: number;
  startedAt: number | null;
  stoppedAt: number | null;
  onended: (() => void) | null;
  connect: (dest: unknown) => unknown;
  disconnect: () => void;
  start: (when?: number) => void;
  stop: (when?: number) => void;
}

interface MockGainNode {
  gain: MockParam;
  connectedTo: unknown[];
  disconnected: number;
  connect: (dest: unknown) => unknown;
  disconnect: () => void;
}

interface MockCompressorNode {
  threshold: MockParam;
  knee: MockParam;
  ratio: MockParam;
  attack: MockParam;
  release: MockParam;
  connectedTo: unknown[];
  disconnected: number;
  connect: (dest: unknown) => unknown;
  disconnect: () => void;
}

interface MockAudioEnv {
  contexts: MockAudioContextInstance[];
  winTarget: EventTarget;
  docTarget: EventTarget;
  setHidden: (hidden: boolean) => void;
  setReducedMotionBody: (reduced: boolean) => void;
  setReducedMotionMedia: (reduced: boolean) => void;
  advancePerfMs: (ms: number) => void;
  setNextContextState: (state: string) => void;
  setWithCancelAndHold: (enabled: boolean) => void;
  setThrowOnStartCount: (count: number) => void;
  setResumeReject: (reject: boolean) => void;
  setSuspendReject: (reject: boolean) => void;
  restore: () => void;
}

class MockAudioContextInstance {
  state: string;
  currentTime = 1.0;
  destination = { kind: 'destination' };
  oscs: MockOscNode[] = [];
  gains: MockGainNode[] = [];
  compressors: MockCompressorNode[] = [];
  resumeCalls = 0;
  suspendCalls = 0;
  closeCalls = 0;

  constructor(
    initialState: string,
    private opts: {
      getWithCancelAndHold: () => boolean;
      consumeThrowOnStart: () => boolean;
      getResumeReject: () => boolean;
      getSuspendReject: () => boolean;
    }
  ) {
    this.state = initialState;
  }

  createDynamicsCompressor(): MockCompressorNode {
    const c: MockCompressorNode = {
      threshold: createMockParam(-24, this.opts.getWithCancelAndHold()),
      knee: createMockParam(30, this.opts.getWithCancelAndHold()),
      ratio: createMockParam(12, this.opts.getWithCancelAndHold()),
      attack: createMockParam(0.003, this.opts.getWithCancelAndHold()),
      release: createMockParam(0.25, this.opts.getWithCancelAndHold()),
      connectedTo: [],
      disconnected: 0,
      connect: (dest: unknown) => {
        c.connectedTo.push(dest);
        return dest;
      },
      disconnect: () => {
        c.disconnected += 1;
      },
    };
    this.compressors.push(c);
    return c;
  }

  createGain(): MockGainNode {
    const g: MockGainNode = {
      gain: createMockParam(1, this.opts.getWithCancelAndHold()),
      connectedTo: [],
      disconnected: 0,
      connect: (dest: unknown) => {
        g.connectedTo.push(dest);
        return dest;
      },
      disconnect: () => {
        g.disconnected += 1;
      },
    };
    this.gains.push(g);
    return g;
  }

  createOscillator(): MockOscNode {
    const osc: MockOscNode = {
      type: 'sine',
      frequency: createMockParam(440, this.opts.getWithCancelAndHold()),
      connectedTo: [],
      disconnected: 0,
      startedAt: null,
      stoppedAt: null,
      onended: null,
      connect: (dest: unknown) => {
        osc.connectedTo.push(dest);
        return dest;
      },
      disconnect: () => {
        osc.disconnected += 1;
      },
      start: (when = 0) => {
        if (this.opts.consumeThrowOnStart()) {
          throw new Error('osc start failed');
        }
        osc.startedAt = when;
      },
      stop: (when = 0) => {
        osc.stoppedAt = when;
      },
    };
    this.oscs.push(osc);
    return osc;
  }

  resume(): Promise<void> {
    this.resumeCalls += 1;
    if (this.opts.getResumeReject()) {
      return Promise.reject(new Error('AudioContext resume blocked'));
    }
    this.state = 'running';
    return Promise.resolve();
  }

  suspend(): Promise<void> {
    this.suspendCalls += 1;
    if (this.opts.getSuspendReject()) {
      return Promise.reject(new Error('AudioContext suspend blocked'));
    }
    this.state = 'suspended';
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closeCalls += 1;
    this.state = 'closed';
    return Promise.resolve();
  }
}

const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const origAudioCtx = (globalThis as { AudioContext?: unknown }).AudioContext;
const origWindow = globalThis.window;
const origDocument = globalThis.document;
const origPerf = globalThis.performance;

let activeEnv: MockAudioEnv | null = null;
const activeEngines: SoundEngine[] = [];

function trackEngine(engine: SoundEngine): SoundEngine {
  activeEngines.push(engine);
  return engine;
}

function installMockAudioEnv(initialState = 'running'): MockAudioEnv {
  const contexts: MockAudioContextInstance[] = [];
  let nextState = initialState;
  let withCancelAndHold = true;
  let throwOnStartCount = 0;
  let resumeReject = false;
  let suspendReject = false;
  let docHidden = false;
  let reducedBody = false;
  let reducedMedia = false;
  let perfNow = 1000;

  class AudioContextMock extends MockAudioContextInstance {
    constructor() {
      super(nextState, {
        getWithCancelAndHold: () => withCancelAndHold,
        consumeThrowOnStart: () => {
          if (throwOnStartCount > 0) {
            throwOnStartCount -= 1;
            return true;
          }
          return false;
        },
        getResumeReject: () => resumeReject,
        getSuspendReject: () => suspendReject,
      });
      contexts.push(this);
    }
  }

  const winTarget = new EventTarget();
  Object.defineProperty(winTarget, 'matchMedia', {
    configurable: true,
    value: (q: string) => ({ matches: q.includes('prefers-reduced-motion') ? reducedMedia : false }),
  });

  const docTarget = new EventTarget();
  Object.defineProperties(docTarget, {
    hidden: { configurable: true, get: () => docHidden },
    body: {
      configurable: true,
      value: {
        classList: {
          contains: (cls: string) => cls === 'reduced-motion' && reducedBody,
        },
      },
    },
  });

  (globalThis as { AudioContext?: unknown }).AudioContext = AudioContextMock;
  globalThis.window = winTarget as unknown as Window & typeof globalThis;
  globalThis.document = docTarget as unknown as Document;
  Object.defineProperty(globalThis, 'performance', {
    configurable: true,
    value: { now: () => perfNow },
  });

  const env: MockAudioEnv = {
    contexts,
    winTarget,
    docTarget,
    setHidden: (h) => {
      docHidden = h;
    },
    setReducedMotionBody: (r) => {
      reducedBody = r;
    },
    setReducedMotionMedia: (r) => {
      reducedMedia = r;
    },
    advancePerfMs: (ms) => {
      perfNow += ms;
    },
    setNextContextState: (s) => {
      nextState = s;
    },
    setWithCancelAndHold: (e) => {
      withCancelAndHold = e;
    },
    setThrowOnStartCount: (n) => {
      throwOnStartCount = n;
    },
    setResumeReject: (r) => {
      resumeReject = r;
    },
    setSuspendReject: (r) => {
      suspendReject = r;
    },
    restore: () => {
      (globalThis as { AudioContext?: unknown }).AudioContext = origAudioCtx;
      globalThis.window = origWindow;
      globalThis.document = origDocument;
      Object.defineProperty(globalThis, 'performance', { configurable: true, value: origPerf });
    },
  };
  activeEnv = env;
  return env;
}

afterEach(() => {
  while (activeEngines.length > 0) {
    activeEngines.pop()?.dispose();
  }
  activeEnv?.restore();
  activeEnv = null;
  if (origNavDesc) {
    Object.defineProperty(globalThis, 'navigator', origNavDesc);
  } else {
    delete (globalThis as { navigator?: unknown }).navigator;
  }
});

describe('Tactile Web Audio & Cross-Platform Haptics Coverage', () => {
  it('configures brickwall -6 dBFS limiter, resumes suspended & iOS interrupted contexts, and swallows rejections', async () => {
    const env = installMockAudioEnv('suspended');
    const sound = trackEngine(new SoundEngine(false));
    expect(MOVE_RECOVERY_EVENTS).toEqual(['touchstart', 'pointermove', 'touchmove']);

    // Muted unlockSync() without forHaptics is a strict no-op (zero AudioContext created)
    sound.unlockSync();
    expect(env.contexts).toHaveLength(0);

    // Enable and unlock from 'suspended'
    sound.setEnabled(true);
    env.setResumeReject(true);
    sound.unlockSync();
    expect(env.contexts).toHaveLength(1);
    const ctx = env.contexts[0];
    expect(ctx.resumeCalls).toBe(1);
    // State stayed suspended because resume() rejected; canPlay() must NOT spawn chimes
    sound.playBucketPop();
    expect(ctx.oscs).toHaveLength(0);
    expect(ctx.resumeCalls).toBe(2);

    // Verify brickwall limiter params and audio routing topology
    const comp = ctx.compressors[0];
    const master = ctx.gains[0];
    expect(comp.threshold.setValueCalls[0]).toEqual([AUDIO_LIMITER_DBFS, 1.0]);
    expect(comp.knee.setValueCalls[0]).toEqual([0, 1.0]);
    expect(comp.ratio.setValueCalls[0]).toEqual([20, 1.0]);
    expect(comp.attack.setValueCalls[0]).toEqual([0.001, 1.0]);
    expect(comp.release.setValueCalls[0]).toEqual([0.05, 1.0]);
    expect(master.gain.setValueCalls[0]).toEqual([0.48, 1.0]);
    expect(master.connectedTo).toContain(comp);
    expect(comp.connectedTo).toContain(ctx.destination);

    // iOS CoreAudio 'interrupted' state also calls resume() and stays silent until 'running'
    ctx.state = 'interrupted';
    sound.playClearWhoosh();
    expect(ctx.resumeCalls).toBe(3);
    expect(ctx.oscs).toHaveLength(0);

    // Allow resume to succeed -> transitions to 'running' -> audio plays cleanly
    env.setResumeReject(false);
    sound.unlockSync();
    await Promise.resolve();
    expect(ctx.state).toBe('running');
    sound.playBucketPop();
    expect(ctx.oscs).toHaveLength(1);
    expect(ctx.oscs[0].frequency.setValueCalls[0]?.[0]).toBe(340);
  });

  it('pools 2 persistent foley voices with 65ms throttle, velocity clamping, cancelAndHoldAtTime, and fallback', () => {
    const env = installMockAudioEnv('running');
    const sound = trackEngine(new SoundEngine(true));
    sound.unlockSync();
    const ctx = env.contexts[0];

    // First foley creates AUDIO_FOLEY_CHANNELS (2) persistent oscillators
    sound.playBrushFoley('crayon', 5); // velocity clamped to 2 -> 280 + 2*120 = 520 Hz
    expect(ctx.oscs).toHaveLength(AUDIO_FOLEY_CHANNELS);
    expect(ctx.oscs[0].frequency.setValueCalls.at(-1)?.[0]).toBe(520);
    expect(ctx.gains[1].gain.cancelAndHoldCalls).toHaveLength(1);

    // Within 65ms throttle -> ignored
    env.advancePerfMs(40);
    sound.playBrushFoley('eraser', 1);
    expect(ctx.oscs[1].frequency.setValueCalls).toHaveLength(1); // still initial 220 Hz only

    // After >= 65ms -> rotates to voice #2 (eraser = 160 Hz) without allocating new oscillators
    env.advancePerfMs(30);
    sound.playBrushFoley('eraser', Number.NaN);
    expect(ctx.oscs).toHaveLength(AUDIO_FOLEY_CHANNELS);
    expect(ctx.oscs[1].frequency.setValueCalls.at(-1)?.[0]).toBe(160);
    expect(ctx.gains[2].gain.cancelAndHoldCalls).toHaveLength(1);

    // Negative / non-finite velocity clamps to 0 for crayon -> 280 Hz; marker -> 220 Hz; rainbow -> pentatonic
    env.advancePerfMs(70);
    sound.playBrushFoley('crayon', -3);
    expect(ctx.oscs[0].frequency.setValueCalls.at(-1)?.[0]).toBe(280);

    env.advancePerfMs(70);
    sound.playBrushFoley('marker', 1);
    expect(ctx.oscs[1].frequency.setValueCalls.at(-1)?.[0]).toBe(220);

    env.advancePerfMs(70);
    sound.playBrushFoley('rainbow_glitter', 1);
    expect(ctx.oscs[0].frequency.setValueCalls.at(-1)?.[0]).toBeCloseTo(523.25, 2);

    // Test browsers lacking cancelAndHoldAtTime (fallback to cancelScheduledValues + setValueAtTime)
    const fallbackSound = trackEngine(new SoundEngine(true));
    env.setWithCancelAndHold(false);
    fallbackSound.unlockSync();
    const fbCtx = env.contexts[1];
    env.advancePerfMs(70);
    fallbackSound.playBrushFoley('crayon', Number.POSITIVE_INFINITY);
    expect(fbCtx.gains[1].gain.cancelScheduledCalls.length).toBeGreaterThanOrEqual(1);
    expect(fbCtx.oscs[0].frequency.setValueCalls.at(-1)?.[0]).toBe(280);
  });

  it('enforces 6-voice FIFO chime voice stealing, onended disconnect, start-error cleanup, and tap cooldown', () => {
    const env = installMockAudioEnv('running');
    const sound = trackEngine(new SoundEngine(true));
    sound.unlockSync();
    const ctx = env.contexts[0];

    // Button tap honors BUTTON_TAP_AUDIO_COOLDOWN_MS (45ms)
    sound.playButtonTap();
    env.advancePerfMs(BUTTON_TAP_AUDIO_COOLDOWN_MS - 10);
    sound.playButtonTap();
    expect(ctx.oscs).toHaveLength(1);
    env.advancePerfMs(20);
    sound.playButtonTap();
    expect(ctx.oscs).toHaveLength(2);

    // Fill remaining 4 slots via undo (2) + redo (2) -> total 6 active chimes
    sound.playUndoCue(false);
    sound.playUndoCue(true);
    expect(ctx.oscs).toHaveLength(AUDIO_CHIME_POLYPHONY);

    // 7th chime steals oldest (FIFO index 0): calls stop(now + 0.008) & linearRampToValueAtTime(0.0001)
    const oldestOsc = ctx.oscs[0];
    const oldestGain = ctx.gains[1];
    const initialStopAt = oldestOsc.stoppedAt;
    sound.playBucketPop();
    expect(ctx.oscs).toHaveLength(AUDIO_CHIME_POLYPHONY + 1);
    expect(oldestOsc.stoppedAt).not.toBe(initialStopAt);
    expect(oldestGain.gain.linearRampCalls.at(-1)?.[0]).toBe(0.0001);

    // onended disconnects both osc and gain and frees a slot cleanly
    const secondOsc = ctx.oscs[1];
    const secondGain = ctx.gains[2];
    secondOsc.onended?.();
    expect(secondOsc.disconnected).toBe(1);
    expect(secondGain.disconnected).toBe(1);

    // If osc.start() throws, nodes are immediately disconnected without leaking a polyphony slot
    env.setThrowOnStartCount(1);
    sound.playClearWhoosh();
    const failedOsc = ctx.oscs.at(-1);
    const failedGain = ctx.gains.at(-1);
    expect(failedOsc?.disconnected).toBe(1);
    expect(failedGain?.disconnected).toBe(1);
  });

  it('silences immediately on mute, handles blur/focus/visibilitychange/MOVE_RECOVERY_EVENTS, and cleans up on dispose()', () => {
    const env = installMockAudioEnv('running');
    const sound = trackEngine(new SoundEngine(true));
    sound.unlockSync();
    const ctx = env.contexts[0];
    const master = ctx.gains[0];

    // Seed active chime + foley voice before muting
    sound.playBucketPop();
    sound.playBrushFoley('crayon', 1);
    const activeChime = ctx.oscs[0];

    // Instant mute ramps masterGain to 0, steals active chimes, and suspends ctx (swallowing rejection)
    env.setSuspendReject(true);
    sound.setEnabled(false);
    expect(sound.isEnabled()).toBe(false);
    expect(master.gain.cancelScheduledCalls.length).toBeGreaterThanOrEqual(1);
    expect(master.gain.linearRampCalls.at(-1)).toEqual([0, 1.005]);
    expect(ctx.suspendCalls).toBe(1);
    expect(activeChime.stoppedAt).toBeCloseTo(1.008, 4);

    // Unmute ramps back to 0.48 and resumes if not running
    ctx.state = 'suspended';
    sound.setEnabled(true);
    expect(master.gain.linearRampCalls.at(-1)).toEqual([0.48, 1.008]);
    expect(ctx.resumeCalls).toBe(1);

    // window.blur suppresses playback until focus OR MOVE_RECOVERY_EVENTS while !document.hidden
    const oscBeforeBlur = ctx.oscs.length;
    env.winTarget.dispatchEvent(new Event('blur'));
    sound.playBucketPop();
    expect(ctx.oscs).toHaveLength(oscBeforeBlur);

    // MOVE_RECOVERY_EVENTS do NOT recover while document.hidden === true
    env.setHidden(true);
    env.winTarget.dispatchEvent(new Event('pointermove'));
    sound.playBucketPop();
    expect(ctx.oscs).toHaveLength(oscBeforeBlur);

    // Once visible again, pointermove recovers windowBlurred
    env.setHidden(false);
    env.winTarget.dispatchEvent(new Event('pointermove'));
    sound.playBucketPop();
    expect(ctx.oscs).toHaveLength(oscBeforeBlur + 1);

    // blur -> focus also recovers
    env.winTarget.dispatchEvent(new Event('blur'));
    env.winTarget.dispatchEvent(new Event('focus'));
    sound.playBucketPop();
    expect(ctx.oscs).toHaveLength(oscBeforeBlur + 2);

    // visibilitychange(hidden=true) fades master & suspends; hidden=false ramps masterGain back to 0.48
    env.setSuspendReject(false);
    env.setHidden(true);
    env.docTarget.dispatchEvent(new Event('visibilitychange'));
    expect(ctx.suspendCalls).toBe(2);
    expect(ctx.state).toBe('suspended');
    env.setHidden(false);
    env.docTarget.dispatchEvent(new Event('visibilitychange'));
    expect(master.gain.linearRampCalls.at(-1)).toEqual([0.48, 1.008]);

    // dispose() stops/disconnects pooled foley & active chimes, closes ctx, and blocks further unlocks
    sound.dispose();
    expect(ctx.closeCalls).toBe(1);
    expect(ctx.state).toBe('closed');
    sound.unlockSync(true);
    expect(env.contexts).toHaveLength(1);
  });

  it('decouples playSubBassFallback() from SFX mute and routes through the -6 dBFS compressor', () => {
    const env = installMockAudioEnv('running');
    const sound = trackEngine(new SoundEngine(false));

    // SFX muted -> regular chimes stay silent, but haptic sub-bass fallback still creates graph & plays 88 Hz
    sound.playBucketPop();
    expect(env.contexts).toHaveLength(0);

    sound.playSubBassFallback();
    expect(env.contexts).toHaveLength(1);
    const ctx = env.contexts[0];
    expect(ctx.gains[0].gain.setValueCalls[0]).toEqual([0, 1.0]); // masterGain stays 0 while SFX muted
    expect(ctx.oscs).toHaveLength(1);
    expect(ctx.oscs[0].frequency.setValueCalls[0]?.[0]).toBe(88);
    expect(ctx.gains[1].connectedTo).toContain(ctx.compressors[0]); // routed straight to limiter
  });

  it('triggers all 5 haptic patterns (12/18/24/36/45ms), handles vibrate throws, and respects mute & Reduced Motion', () => {
    const env = installMockAudioEnv('running');
    const sound = trackEngine(new SoundEngine(false));
    const subBassSpy = vi.spyOn(sound, 'playSubBassFallback');
    const haptics = new HapticsController(sound);

    // 1. Android navigator.vibrate -> all 5 exact durations
    const vibrateMock = vi.fn().mockReturnValue(true);
    Object.defineProperty(globalThis, 'navigator', {
      value: { vibrate: vibrateMock },
      configurable: true,
    });
    const expected: ReadonlyArray<readonly [HapticPatternId, number]> = [
      ['tap', 12],
      ['undo', 18],
      ['bucket', 24],
      ['clear', 36],
      ['gate_open', 45],
    ];
    for (const [pattern, ms] of expected) {
      haptics.trigger(pattern);
      expect(vibrateMock).toHaveBeenLastCalledWith(ms);
    }
    expect(subBassSpy).not.toHaveBeenCalled();

    // 2. navigator.vibrate throws -> falls back gracefully to decoupled playSubBassFallback()
    vibrateMock.mockImplementation(() => {
      throw new Error('vibrate blocked');
    });
    haptics.trigger('bucket');
    expect(subBassSpy).toHaveBeenCalledTimes(1);

    // 3. Missing navigator.vibrate (iOS Safari) -> triggers sub-bass fallback
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
    haptics.trigger('tap');
    expect(subBassSpy).toHaveBeenCalledTimes(2);

    // 4. Reduced Motion via body class suppresses haptics completely
    env.setReducedMotionBody(true);
    haptics.trigger('clear');
    expect(subBassSpy).toHaveBeenCalledTimes(2);
    env.setReducedMotionBody(false);

    // 5. Reduced Motion via OS prefers-reduced-motion media query suppresses haptics completely
    env.setReducedMotionMedia(true);
    haptics.trigger('gate_open');
    expect(subBassSpy).toHaveBeenCalledTimes(2);
    env.setReducedMotionMedia(false);

    // 6. Haptics disabled suppresses both Android vibrate and iOS sub-bass fallback
    haptics.setEnabled(false);
    expect(haptics.isEnabled()).toBe(false);
    haptics.trigger('undo');
    expect(subBassSpy).toHaveBeenCalledTimes(2);
  });
});
