import { quantizePoint } from './spline';
import type { QuantizedPoint } from './types';

/** Minimum logical distance (px) between consecutive accepted touch samples. */
export const TOUCH_MIN_CHORD_PX = 3.0;
/** Minimum logical distance (px) between consecutive accepted mouse/stylus samples. */
export const PRECISION_MIN_CHORD_PX = 0.75;
/** One-Euro filter baseline cutoff (Hz) at slow finger movement. */
export const TOUCH_ONE_EURO_MIN_CUTOFF_HZ = 3.2;
/** One-Euro filter velocity slope raising cutoff cleanly at high finger speed. */
export const TOUCH_ONE_EURO_BETA = 0.008;
/** One-Euro filter derivative smoothing cutoff (Hz). */
export const TOUCH_ONE_EURO_D_CUTOFF_HZ = 2.0;

export type SmootherPointerType = 'touch' | 'pen' | 'mouse';

export interface PointerSampleMeta {
  pressure: number;
  tiltX: number;
  tiltY: number;
  /** Optional pre-normalized tilt magnitude `[0..1]` (overrides planar `tiltX`/`tiltY` when present). */
  tiltMag?: number;
  /** Optional pre-normalized azimuth or Marker twist delta in radians (overrides `atan2(tiltY, tiltX)`). */
  tiltAzimuth?: number;
}

export function finiteOr(value: number | undefined, fallback = 0): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

/** Rejects Safari 27.2 OS-uptime timestamps (`~8e11`) on coalesced events, keeping only bounded offsets. */
export function normalizeCoalescedTime(
  cevTs: number,
  parentTs: number,
  parentPerfNow: number,
  sampleIdx = 0,
  sampleCount = 1
): number {
  if (sampleCount > 1 && cevTs === parentTs) {
    const spanMs = Math.min(16, (sampleCount - 1) * 4);
    const clampedIdx = Math.max(0, Math.min(sampleCount - 1, sampleIdx));
    return parentPerfNow - spanMs * (1 - clampedIdx / (sampleCount - 1));
  }
  if (Number.isFinite(cevTs) && Number.isFinite(parentTs)) {
    const delta = cevTs - parentTs;
    if (delta >= -64 && delta <= 4) {
      return Math.min(parentPerfNow, parentPerfNow + delta);
    }
  }
  return parentPerfNow;
}

function smoothingAlpha(cutoffHz: number, dtSec: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / dtSec);
}

/** Quantizes a logical canvas coordinate and pointer metadata into a fixed-point `QuantizedPoint`. */
export function quantizePointerSample(
  x: number,
  y: number,
  pressure: number,
  tiltX: number,
  tiltY: number,
  dtMs: number,
  preNormalizedTilt?: { tiltMag?: number; tiltAzimuth?: number }
): QuantizedPoint {
  const safeX = Number.isFinite(x) ? x : 0;
  const safeY = Number.isFinite(y) ? y : 0;
  let tiltMag: number;
  let tiltAzimuth: number;
  if (
    preNormalizedTilt &&
    (preNormalizedTilt.tiltMag !== undefined || preNormalizedTilt.tiltAzimuth !== undefined)
  ) {
    tiltMag =
      preNormalizedTilt.tiltMag !== undefined && Number.isFinite(preNormalizedTilt.tiltMag)
        ? Math.max(0, Math.min(1, preNormalizedTilt.tiltMag))
        : 0;
    tiltAzimuth =
      preNormalizedTilt.tiltAzimuth !== undefined && Number.isFinite(preNormalizedTilt.tiltAzimuth)
        ? preNormalizedTilt.tiltAzimuth
        : 0;
  } else {
    const safeTiltX = Number.isFinite(tiltX) ? tiltX : 0;
    const safeTiltY = Number.isFinite(tiltY) ? tiltY : 0;
    tiltMag = Math.min(1, Math.hypot(safeTiltX, safeTiltY) / 90);
    tiltAzimuth = Math.atan2(safeTiltY, safeTiltX);
  }
  const effPressure = Number.isFinite(pressure) && pressure > 0 ? pressure : 0.5;
  const safeDt = Number.isFinite(dtMs) ? dtMs : 0;
  return quantizePoint(safeX, safeY, effPressure, tiltMag, tiltAzimuth, safeDt);
}

/**
 * Filters raw pointer inputs prior to `0.25px` quantization:
 * - Touch uses rotationally-invariant 2D One-Euro velocity-adaptive smoothing plus minimum-chord gating
 *   to suppress 60Hz Safari finger jitter and CSS-pixel staircases.
 * - Stylus (`pen`) and `mouse` preserve raw coordinates while still suppressing duplicate/sub-pixel chords.
 */
export class StrokeInputSmoother {
  readonly #pointerType: SmootherPointerType;
  readonly #minChordPx: number;
  #prevRawX: number;
  #prevRawY: number;
  #filtX: number;
  #filtY: number;
  #lastAcceptedX: number;
  #lastAcceptedY: number;
  #prevMs: number;
  #dFiltX = 0;
  #dFiltY = 0;
  #finished = false;

  constructor(pointerType: SmootherPointerType, initialX: number, initialY: number, initialMs: number) {
    this.#pointerType = pointerType;
    this.#minChordPx = pointerType === 'touch' ? TOUCH_MIN_CHORD_PX : PRECISION_MIN_CHORD_PX;
    this.#prevRawX = initialX;
    this.#prevRawY = initialY;
    this.#filtX = initialX;
    this.#filtY = initialY;
    this.#lastAcceptedX = initialX;
    this.#lastAcceptedY = initialY;
    this.#prevMs = initialMs;
  }

  /** Processes an intermediate stroke sample; returns filtered coordinates or `null` if gated by min-chord. */
  push(rawX: number, rawY: number, timestampMs: number): { x: number; y: number } | null {
    if (this.#pointerType !== 'touch') {
      if (Math.hypot(rawX - this.#lastAcceptedX, rawY - this.#lastAcceptedY) < this.#minChordPx) {
        this.#prevRawX = rawX;
        this.#prevRawY = rawY;
        this.#prevMs = Math.max(this.#prevMs, timestampMs);
        return null;
      }
      this.#lastAcceptedX = rawX;
      this.#lastAcceptedY = rawY;
      this.#prevRawX = rawX;
      this.#prevRawY = rawY;
      this.#filtX = rawX;
      this.#filtY = rawY;
      this.#prevMs = Math.max(this.#prevMs, timestampMs);
      return { x: rawX, y: rawY };
    }

    const rawDtMs = timestampMs - this.#prevMs;
    const dtSec = rawDtMs > 0 ? Math.max(0.004, Math.min(0.1, rawDtMs / 1000)) : 0.004;
    const dx = (rawX - this.#prevRawX) / dtSec;
    const dy = (rawY - this.#prevRawY) / dtSec;

    const alphaD = smoothingAlpha(TOUCH_ONE_EURO_D_CUTOFF_HZ, dtSec);
    this.#dFiltX += alphaD * (dx - this.#dFiltX);
    this.#dFiltY += alphaD * (dy - this.#dFiltY);

    // 2D Euclidean speed keeps circular arcs isotropic instead of flattening X vs Y separately.
    const speed = Math.hypot(this.#dFiltX, this.#dFiltY);
    const cutoff = TOUCH_ONE_EURO_MIN_CUTOFF_HZ + TOUCH_ONE_EURO_BETA * speed;
    const alphaP = smoothingAlpha(cutoff, dtSec);

    this.#filtX += alphaP * (rawX - this.#filtX);
    this.#filtY += alphaP * (rawY - this.#filtY);
    this.#prevRawX = rawX;
    this.#prevRawY = rawY;
    this.#prevMs = Math.max(this.#prevMs, timestampMs);

    if (Math.hypot(this.#filtX - this.#lastAcceptedX, this.#filtY - this.#lastAcceptedY) < this.#minChordPx) {
      return null;
    }

    this.#lastAcceptedX = this.#filtX;
    this.#lastAcceptedY = this.#filtY;
    return { x: this.#filtX, y: this.#filtY };
  }

  /** Commits a bounded catch-up tail at `pointerup` so fast lifts finish near the finger without lift drift. */
  finish(rawX: number, rawY: number, timestampMs: number): { x: number; y: number } | null {
    if (this.#finished) return null;
    this.#finished = true;
    if (this.#pointerType !== 'touch') {
      this.#prevRawX = rawX;
      this.#prevRawY = rawY;
      this.#prevMs = Math.max(this.#prevMs, timestampMs);
      if (Math.hypot(rawX - this.#lastAcceptedX, rawY - this.#lastAcceptedY) < 0.5) {
        return null;
      }
      this.#filtX = rawX;
      this.#filtY = rawY;
      this.#lastAcceptedX = rawX;
      this.#lastAcceptedY = rawY;
      return { x: rawX, y: rawY };
    }

    const gap = Math.hypot(rawX - this.#filtX, rawY - this.#filtY);
    const catchUp = gap > 12 ? 0.8 : 0.55;
    const endX = this.#filtX + catchUp * (rawX - this.#filtX);
    const endY = this.#filtY + catchUp * (rawY - this.#filtY);

    this.#prevRawX = rawX;
    this.#prevRawY = rawY;
    this.#prevMs = Math.max(this.#prevMs, timestampMs);

    if (Math.hypot(endX - this.#lastAcceptedX, endY - this.#lastAcceptedY) < 1.0) {
      return null;
    }

    this.#filtX = endX;
    this.#filtY = endY;
    this.#lastAcceptedX = endX;
    this.#lastAcceptedY = endY;
    return { x: endX, y: endY };
  }

  /** Flushes any residual filtered tail from the last seen coordinate (idempotent across repeat calls). */
  finishAtLast(timestampMs?: number): { x: number; y: number } | null {
    return this.finish(this.#prevRawX, this.#prevRawY, timestampMs ?? this.#prevMs);
  }
}

/** Coordinates active per-pointer `StrokeInputSmoother` instances and stroke start timestamps. */
export class StrokeInputSession {
  readonly #entries = new Map<
    number,
    { smoother: StrokeInputSmoother; startMs: number; lastEmittedMs: number }
  >();

  has(pointerId: number): boolean {
    return this.#entries.has(pointerId);
  }

  keys(): IterableIterator<number> {
    return this.#entries.keys();
  }

  start(
    pointerId: number,
    pointerType: SmootherPointerType,
    rawX: number,
    rawY: number,
    startMs: number,
    timestampMs: number | undefined,
    meta: PointerSampleMeta
  ): QuantizedPoint {
    const sampleMs = Number.isFinite(timestampMs) ? (timestampMs as number) : startMs;
    const initialDt = Math.max(0, Math.round(sampleMs - startMs));
    this.#entries.set(pointerId, {
      smoother: new StrokeInputSmoother(pointerType, rawX, rawY, startMs),
      startMs,
      lastEmittedMs: startMs + initialDt,
    });
    const preTilt = meta.tiltMag !== undefined || meta.tiltAzimuth !== undefined ? meta : undefined;
    return quantizePointerSample(rawX, rawY, meta.pressure, meta.tiltX, meta.tiltY, initialDt, preTilt);
  }

  filter(
    pointerId: number,
    rawX: number,
    rawY: number,
    timestampMs: number | undefined,
    meta: PointerSampleMeta,
    isFinal = false
  ): QuantizedPoint | null {
    const entry = this.#entries.get(pointerId);
    const startMs = entry ? entry.startMs : Number.isFinite(timestampMs) ? (timestampMs as number) : 0;
    const sampleMs = Number.isFinite(timestampMs) ? (timestampMs as number) : startMs;
    const pt = entry
      ? isFinal
        ? entry.smoother.finish(rawX, rawY, sampleMs)
        : entry.smoother.push(rawX, rawY, sampleMs)
      : { x: rawX, y: rawY };
    if (!pt) return null;
    let nextDt = Math.max(0, Math.round(sampleMs - startMs));
    if (entry) {
      const lastEmittedDt = Math.max(0, Math.round(entry.lastEmittedMs - entry.startMs));
      nextDt = Math.max(nextDt, lastEmittedDt + 1);
      entry.lastEmittedMs = entry.startMs + nextDt;
    }
    const preTilt = meta.tiltMag !== undefined || meta.tiltAzimuth !== undefined ? meta : undefined;
    return quantizePointerSample(pt.x, pt.y, meta.pressure, meta.tiltX, meta.tiltY, nextDt, preTilt);
  }

  finishTail(pointerId: number, fallbackNowMs: number, meta: PointerSampleMeta): QuantizedPoint | null {
    const entry = this.#entries.get(pointerId);
    if (!entry) return null;
    const tail = entry.smoother.finishAtLast(fallbackNowMs);
    if (!tail) return null;
    const lastEmittedDt = Math.max(0, Math.round(entry.lastEmittedMs - entry.startMs));
    const nextDt = Math.max(Math.max(0, Math.round(fallbackNowMs - entry.startMs)), lastEmittedDt + 1);
    entry.lastEmittedMs = entry.startMs + nextDt;
    const preTilt = meta.tiltMag !== undefined || meta.tiltAzimuth !== undefined ? meta : undefined;
    return quantizePointerSample(tail.x, tail.y, meta.pressure, meta.tiltX, meta.tiltY, nextDt, preTilt);
  }

  delete(pointerId: number): void {
    this.#entries.delete(pointerId);
  }

  clear(): void {
    this.#entries.clear();
  }
}
