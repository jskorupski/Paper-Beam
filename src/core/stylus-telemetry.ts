import type { BrushEdgeMode, BrushToolId, StudioTier } from './types';

export type StylusButtonMode = 'tip' | 'eraser_tail' | 'barrel';
export type MarkerOrientationSource = 'twist' | 'tilt';

export const MARKER_CHISEL_RAD = -0.610865; // -35 deg chisel nib
export const MARKER_TILT_BLEND_START = 0.15;
export const MARKER_TILT_BLEND_SPAN = 0.3;
export const MIN_HARDWARE_ERASER_SIZE_PX = 18;
export const PLAY_MAX_HARDWARE_ERASER_SIZE_PX = 48;
const MAX_HARDWARE_ERASER_SIZE_PX = 96;

export interface StylusPointerEventLike {
  pointerId?: number;
  pointerType?: string;
  button?: number;
  buttons?: number;
  pressure?: number;
  tiltX?: number;
  tiltY?: number;
  twist?: number;
  altitudeAngle?: number;
  azimuthAngle?: number;
  width?: number;
  height?: number;
}

export interface NormalizedStylusTelemetry {
  pointerType: 'touch' | 'pen' | 'mouse';
  isHover: boolean;
  buttonMode: StylusButtonMode;
  pressure: number;
  hasRealPressure: boolean;
  tiltMag: number;
  tiltAzimuth: number;
  hasTilt: boolean;
  twistRad: number;
  hasTwist: boolean;
}

export interface NormalizeTelemetryOptions {
  /** True when normalizing non-contact pen hover (unowned pointermove or mid-air barrel hover). */
  isHover?: boolean;
  /** True when normalizing `pointerdown` to initialize/reset per-pointer contact state and lock Marker source. */
  isPointerDown?: boolean;
  /** True when normalizing `pointerup` or stroke-end tail where drivers may zero sensors. */
  isPointerUp?: boolean;
  /** Optional parent `PointerEvent` fallback for omitted/non-finite fields on coalesced events. */
  fallbackEvent?: StylusPointerEventLike;
}

export interface ResolvedStrokeOrientation {
  tiltMag: number;
  tiltAzimuth: number;
}

export interface AnchoredPressureCurve {
  readonly minMul: number;
  readonly maxMul: number;
  readonly gamma: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function pickFinite(primary: number | undefined, fallback: number | undefined): number | undefined {
  if (typeof primary === 'number' && Number.isFinite(primary)) return primary;
  if (typeof fallback === 'number' && Number.isFinite(fallback)) return fallback;
  return undefined;
}

/** Normalizes a radian angle into `(-PI, PI]`, sanitizing non-finite inputs and `-0` to `0`. */
export function normalizeAngleRad(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  let a = rad;
  if (a > Math.PI || a <= -Math.PI) {
    const twoPi = Math.PI * 2;
    a = (a + Math.PI) % twoPi;
    if (a <= 0) a += twoPi;
    a -= Math.PI;
  }
  return Object.is(a, -0) ? 0 : a;
}

/** Returns the shortest signed angular difference `toRad - fromRad` in `(-PI, PI]`. */
export function shortAngleDiff(fromRad: number, toRad: number): number {
  if (!Number.isFinite(fromRad) || !Number.isFinite(toRad)) return 0;
  return normalizeAngleRad(toRad - fromRad);
}

/** Shortest-arc linear interpolation between two radian angles across the `±PI` wrap boundary. */
export function lerpAngleShort(fromRad: number, toRad: number, t: number): number {
  if (fromRad === toRad) return Object.is(fromRad, -0) ? 0 : fromRad;
  if (t <= 0) return normalizeAngleRad(fromRad);
  if (t >= 1) return normalizeAngleRad(toRad);
  return normalizeAngleRad(fromRad + shortAngleDiff(fromRad, toRad) * t);
}

/**
 * Returns the shortest signed axial (PI-periodic / 180-degree symmetric) difference in `(-PI/2, PI/2]`.
 * Prevents 90-degree flips when blending 180-degree-symmetric chisel nibs and tilted brush ellipses.
 */
export function shortAxialDiff(fromRad: number, toRad: number): number {
  let d = shortAngleDiff(fromRad, toRad);
  if (d > Math.PI / 2) d -= Math.PI;
  else if (d <= -Math.PI / 2) d += Math.PI;
  return Object.is(d, -0) ? 0 : d;
}

/** Shortest-arc linear interpolation for PI-periodic (180-degree symmetric) orientations. */
export function lerpAxialAngle(fromRad: number, toRad: number, t: number): number {
  if (fromRad === toRad) return Object.is(fromRad, -0) ? 0 : fromRad;
  const clampedT = clamp(t, 0, 1);
  if (clampedT <= 0) return normalizeAngleRad(fromRad);
  return normalizeAngleRad(fromRad + shortAxialDiff(fromRad, toRad) * clampedT);
}

/**
 * Precomputes a smooth `C^∞` power pressure curve `minMul + (maxMul - minMul) * (p ** gamma)`
 * anchored identically to `1.0` at `p === 0.5`.
 */
export function createAnchoredPressureCurve(minMul: number, maxMul: number): AnchoredPressureCurve {
  const span = maxMul - minMul;
  const anchorOffset = 1 - minMul;
  const gamma = span > 0 && anchorOffset > 0 && anchorOffset < span ? Math.log2(span / anchorOffset) : 1;
  return { minMul, maxMul, gamma };
}

/** Evaluates an anchored `C^∞` pressure curve with an exact IEEE-754 identity fast path at `p === 0.5`. */
export function evalAnchoredPressureCurve(curve: AnchoredPressureCurve, pressure: number): number {
  if (pressure === 0.5) return 1;
  const p = Number.isFinite(pressure) ? clamp(pressure, 0, 1) : 0.5;
  if (p === 0.5) return 1;
  return curve.minMul + (curve.maxMul - curve.minMul) * p ** curve.gamma;
}

/** Rejects unmapped auxiliary pen buttons (e.g. `1, 3, 4`), allowing only `{-1, 0, 2, 5}` (or omitted). */
export function isAllowedPenButton(button: number | undefined): boolean {
  if (button === undefined) return true;
  return button === -1 || button === 0 || button === 2 || button === 5;
}

/**
 * Detects mid-air barrel-button presses (Wacom/Windows Ink/USI firing `pointerdown` with
 * `button === 2` while hovering without tip/tail contact or positive pressure).
 */
export function isMidAirBarrelHover(e: StylusPointerEventLike): boolean {
  if (e.pointerType !== 'pen') return false;
  const buttons = typeof e.buttons === 'number' && Number.isFinite(e.buttons) ? e.buttons : 0;
  const hasPressure = typeof e.pressure === 'number' && Number.isFinite(e.pressure) && e.pressure > 0;
  return e.button === 2 && (buttons & (1 | 32)) === 0 && !hasPressure;
}

/** Classifies a pen event into `'eraser_tail'`, `'barrel'`, or `'tip'`. */
export function classifyStylusButtonMode(e: StylusPointerEventLike): StylusButtonMode {
  if (e.pointerType !== 'pen') return 'tip';
  const buttons = typeof e.buttons === 'number' && Number.isFinite(e.buttons) ? e.buttons : 0;
  if (e.button === 5 || (buttons & 32) !== 0) return 'eraser_tail';
  if (e.button === 2 || (buttons & 2) !== 0) return 'barrel';
  return 'tip';
}

/**
 * Resolves a comfortable Momentary Soft Eraser diameter from the active brush size (`>= 18px`,
 * clamped to `48px` in Play and `MAX_STUDIO_BRUSH_SIZE_PX` otherwise).
 */
export function resolveHardwareEraserSizePx(brushSizePx: number, tier?: StudioTier): number {
  const safe = Number.isFinite(brushSizePx) ? brushSizePx : 26;
  const maxPx = tier === 'play' ? PLAY_MAX_HARDWARE_ERASER_SIZE_PX : MAX_HARDWARE_ERASER_SIZE_PX;
  return clamp(safe, MIN_HARDWARE_ERASER_SIZE_PX, maxPx);
}

/**
 * Encodes normalized stylus tilt/twist into `(tiltMag, tiltAzimuth)` for `QuantizedPoint`
 * without altering the v1 stroke schema:
 * - Sharp Marker (`twist` mode): `t = 0`, `a = normalizeAngleRad(twistRad)`.
 * - Sharp Marker (`tilt` mode): raw `t = tiltMag` (`>= 0.01`), `a = tiltAzimuth`.
 * - Soft Marker: `t = 0, a = 0`.
 * - All other tools: `t = tiltMag`, `a = hasTilt ? tiltAzimuth : 0`.
 */
export function resolveStrokeOrientation(
  tool: BrushToolId,
  telemetry: Pick<NormalizedStylusTelemetry, 'tiltMag' | 'tiltAzimuth' | 'hasTilt' | 'twistRad' | 'hasTwist'>,
  brushEdge?: BrushEdgeMode,
  lockedMarkerSource?: MarkerOrientationSource
): ResolvedStrokeOrientation {
  if (tool === 'marker') {
    if (brushEdge === 'soft') {
      return { tiltMag: 0, tiltAzimuth: 0 };
    }
    const useTwist = lockedMarkerSource !== undefined ? lockedMarkerSource === 'twist' : telemetry.hasTwist;
    if (useTwist) {
      return {
        tiltMag: 0,
        tiltAzimuth: telemetry.hasTwist ? normalizeAngleRad(telemetry.twistRad) : 0,
      };
    }
    if (!telemetry.hasTilt || telemetry.tiltMag < 0.01) {
      return { tiltMag: 0, tiltAzimuth: 0 };
    }
    return {
      tiltMag: clamp(telemetry.tiltMag, 0, 1),
      tiltAzimuth: normalizeAngleRad(telemetry.tiltAzimuth),
    };
  }
  return {
    tiltMag: telemetry.hasTilt ? clamp(telemetry.tiltMag, 0, 1) : 0,
    tiltAzimuth: telemetry.hasTilt ? normalizeAngleRad(telemetry.tiltAzimuth) : 0,
  };
}

/**
 * Resolves the final Marker sharp chisel angle (rad) from a dab's `(t, a)` fields:
 * - `t >= 0.15`: Tilt mode, blending smoothly along the shortest PI-periodic arc from `MARKER_CHISEL_RAD` toward `a`.
 * - `t === 0 && a !== 0`: Twist mode, rotating `MARKER_CHISEL_RAD` by `a`.
 * - Otherwise: default `-35 deg` sprite (`MARKER_CHISEL_RAD`).
 */
export function resolveMarkerChiselAngle(
  tiltMag: number,
  angleRad: number
): { angleRad: number; useDefaultSprite: boolean } {
  if (tiltMag >= MARKER_TILT_BLEND_START) {
    const blend = Math.min(1, (tiltMag - MARKER_TILT_BLEND_START) / MARKER_TILT_BLEND_SPAN);
    if (blend > 0) {
      const resolved = lerpAxialAngle(MARKER_CHISEL_RAD, angleRad, blend);
      return {
        angleRad: resolved,
        useDefaultSprite: Math.abs(shortAxialDiff(MARKER_CHISEL_RAD, resolved)) < 1e-4,
      };
    }
    return { angleRad: MARKER_CHISEL_RAD, useDefaultSprite: true };
  }
  if (tiltMag === 0 && angleRad !== 0) {
    const resolved = normalizeAngleRad(MARKER_CHISEL_RAD + angleRad);
    return {
      angleRad: resolved,
      useDefaultSprite: Math.abs(shortAxialDiff(MARKER_CHISEL_RAD, resolved)) < 1e-4,
    };
  }
  return { angleRad: MARKER_CHISEL_RAD, useDefaultSprite: true };
}

function extractTilt(
  ev: StylusPointerEventLike | undefined,
  isPen: boolean,
  azimuthFallback?: number
): { tiltMag: number; tiltAzimuth: number; hasTilt: boolean } {
  if (!ev) return { tiltMag: 0, tiltAzimuth: 0, hasTilt: false };
  const rawTx = typeof ev.tiltX === 'number' && Number.isFinite(ev.tiltX) ? ev.tiltX : undefined;
  const rawTy = typeof ev.tiltY === 'number' && Number.isFinite(ev.tiltY) ? ev.tiltY : undefined;
  const safeTx = rawTx !== undefined ? clamp(rawTx, -90, 90) : 0;
  const safeTy = rawTy !== undefined ? clamp(rawTy, -90, 90) : 0;
  const hasPlanarTilt = safeTx !== 0 || safeTy !== 0;

  if (isPen) {
    const rawAlt =
      typeof ev.altitudeAngle === 'number' && Number.isFinite(ev.altitudeAngle)
        ? ev.altitudeAngle
        : undefined;
    const rawAz = pickFinite(ev.azimuthAngle, azimuthFallback);
    const halfPi = Math.PI / 2;
    const hasSphericalAlt =
      rawAlt !== undefined && rawAlt >= 0 && rawAlt < halfPi - 1e-4 && (rawAlt > 1e-4 || hasPlanarTilt);
    if (hasSphericalAlt) {
      const tiltMag = clamp(1 - rawAlt / halfPi, 0, 1);
      const tiltAzimuth =
        rawAz !== undefined
          ? normalizeAngleRad(rawAz)
          : hasPlanarTilt
            ? normalizeAngleRad(Math.atan2(safeTy, safeTx))
            : 0;
      return { tiltMag, tiltAzimuth, hasTilt: tiltMag > 0 };
    }
  }
  if (hasPlanarTilt) {
    const tiltMag = Math.min(1, Math.hypot(safeTx, safeTy) / 90);
    const tiltAzimuth = normalizeAngleRad(Math.atan2(safeTy, safeTx));
    return { tiltMag, tiltAzimuth, hasTilt: tiltMag > 0 };
  }
  return { tiltMag: 0, tiltAzimuth: 0, hasTilt: false };
}

interface PointerTelemetryState {
  seenRealPressure: boolean;
  lastContactPressure: number;
  hasContactTilt: boolean;
  lastContactTiltMag: number;
  lastContactTiltAzimuth: number;
  seenTwist: boolean;
  lastContactTwistRad: number;
  lockedMarkerSource: MarkerOrientationSource;
}

/**
 * Headless per-pointer Pointer Events Level 3 telemetry normalizer handling pressure-less styluses,
 * spherical `altitudeAngle`/`azimuthAngle` + planar `tiltX`/`tiltY` fallback, barrel-roll `twist`,
 * locked per-stroke Marker orientation source, and `pointerup` sensor carry-forward.
 */
export class StylusTelemetryTracker {
  readonly #sessions = new Map<number, PointerTelemetryState>();
  #deviceSeenTwist = false;

  normalize(e: StylusPointerEventLike, opts?: NormalizeTelemetryOptions): NormalizedStylusTelemetry {
    const fb = opts?.fallbackEvent;
    const rawType = e.pointerType ?? fb?.pointerType;
    const pointerType: 'touch' | 'pen' | 'mouse' =
      rawType === 'pen' || rawType === 'mouse' || rawType === 'touch' ? rawType : 'touch';
    const pointerId = typeof e.pointerId === 'number' && Number.isFinite(e.pointerId) ? e.pointerId : -1;
    const isPointerUp = opts?.isPointerUp === true;

    const primaryButtons =
      typeof e.buttons === 'number' && Number.isFinite(e.buttons) ? e.buttons : undefined;
    const fbButtons = typeof fb?.buttons === 'number' && Number.isFinite(fb.buttons) ? fb.buttons : undefined;
    const rawButtons =
      primaryButtons !== undefined && primaryButtons > 0
        ? primaryButtons
        : !isPointerUp && fbButtons !== undefined && fbButtons > 0
          ? fbButtons
          : (primaryButtons ?? fbButtons ?? 0);

    const primaryPressure =
      typeof e.pressure === 'number' && Number.isFinite(e.pressure) ? e.pressure : undefined;
    const fbPressure =
      typeof fb?.pressure === 'number' && Number.isFinite(fb.pressure) ? fb.pressure : undefined;
    const directRawPressure = pickFinite(primaryPressure, fbPressure);
    const activeRawPressure =
      primaryPressure !== undefined && primaryPressure > 0
        ? primaryPressure
        : !isPointerUp && fbPressure !== undefined && fbPressure > 0
          ? fbPressure
          : undefined;

    let tilt = extractTilt(e, pointerType === 'pen', fb?.azimuthAngle);
    if (!tilt.hasTilt && fb) {
      tilt = extractTilt(fb, pointerType === 'pen');
    }
    let { tiltMag, tiltAzimuth, hasTilt } = tilt;

    if (pointerType !== 'pen') {
      const hasPositive = activeRawPressure !== undefined;
      const pressure = hasPositive ? clamp(activeRawPressure, 0.001, 1) : 0.5;
      return {
        pointerType,
        isHover: false,
        buttonMode: 'tip',
        pressure,
        hasRealPressure: pointerType !== 'mouse' && hasPositive,
        tiltMag,
        tiltAzimuth,
        hasTilt,
        twistRad: 0,
        hasTwist: false,
      };
    }

    const existing = pointerId >= 0 ? this.#sessions.get(pointerId) : undefined;
    const resolvedButton = e.button ?? fb?.button;
    const midAirBarrel = isMidAirBarrelHover({
      pointerType: 'pen',
      button: resolvedButton,
      buttons: rawButtons,
      pressure: directRawPressure,
    });
    const hasPositiveDirectPressure = directRawPressure !== undefined && directRawPressure > 0;
    const isHover =
      opts?.isHover !== undefined
        ? opts.isHover
        : !isPointerUp &&
          (midAirBarrel ||
            (!opts?.isPointerDown &&
              !existing &&
              (rawButtons & (1 | 32)) === 0 &&
              !hasPositiveDirectPressure));

    const buttonMode = classifyStylusButtonMode({
      pointerType: 'pen',
      button: resolvedButton,
      buttons: rawButtons,
    });

    const primaryTwist = typeof e.twist === 'number' && Number.isFinite(e.twist) ? e.twist : undefined;
    const fbTwist = typeof fb?.twist === 'number' && Number.isFinite(fb.twist) ? fb.twist : undefined;
    const rawTwist =
      primaryTwist !== undefined && primaryTwist > 0 && primaryTwist < 360
        ? primaryTwist
        : !isPointerUp && fbTwist !== undefined && fbTwist > 0 && fbTwist < 360
          ? fbTwist
          : (primaryTwist ?? fbTwist);
    const hasPositiveTwist = rawTwist !== undefined && rawTwist > 0 && rawTwist < 360;
    if (hasPositiveTwist) {
      this.#deviceSeenTwist = true;
    }

    if (isHover) {
      const hasTwist =
        rawTwist !== undefined &&
        rawTwist >= 0 &&
        rawTwist < 360 &&
        (hasPositiveTwist || this.#deviceSeenTwist);
      const twistRad = hasTwist ? normalizeAngleRad((clamp(rawTwist, 0, 359) * Math.PI) / 180) : 0;
      return {
        pointerType: 'pen',
        isHover: true,
        buttonMode,
        pressure: 0,
        hasRealPressure: false,
        tiltMag,
        tiltAzimuth,
        hasTilt,
        twistRad,
        hasTwist,
      };
    }

    if (isPointerUp) {
      const upPressure =
        primaryPressure !== undefined && primaryPressure > 0
          ? primaryPressure
          : fbPressure !== undefined && fbPressure > 0
            ? fbPressure
            : undefined;
      const hasUpPressure = upPressure !== undefined;
      const pressure = hasUpPressure
        ? clamp(upPressure, 0.001, 1)
        : existing?.seenRealPressure
          ? existing.lastContactPressure
          : 0.5;
      const hasRealPressure = hasUpPressure || Boolean(existing?.seenRealPressure);

      if (!hasTilt && existing?.hasContactTilt) {
        tiltMag = existing.lastContactTiltMag;
        tiltAzimuth = existing.lastContactTiltAzimuth;
        hasTilt = true;
      }

      let twistRad = 0;
      let hasTwist = false;
      if (hasPositiveTwist) {
        twistRad = normalizeAngleRad((clamp(rawTwist, 0, 359) * Math.PI) / 180);
        hasTwist = true;
      } else if (existing && (existing.seenTwist || existing.lockedMarkerSource === 'twist')) {
        twistRad = existing.lastContactTwistRad;
        hasTwist = true;
      }

      return {
        pointerType: 'pen',
        isHover: false,
        buttonMode,
        pressure,
        hasRealPressure,
        tiltMag,
        tiltAzimuth,
        hasTilt,
        twistRad,
        hasTwist,
      };
    }

    let state = existing;
    if (!state || opts?.isPointerDown) {
      state = {
        seenRealPressure: false,
        lastContactPressure: 0.5,
        hasContactTilt: false,
        lastContactTiltMag: 0,
        lastContactTiltAzimuth: 0,
        seenTwist: hasPositiveTwist,
        lastContactTwistRad: 0,
        lockedMarkerSource: this.#deviceSeenTwist ? 'twist' : 'tilt',
      };
      if (pointerId >= 0) {
        this.#sessions.set(pointerId, state);
      }
    } else if (hasPositiveTwist) {
      state.seenTwist = true;
    }

    let pressure: number;
    let hasRealPressure: boolean;
    if (activeRawPressure !== undefined) {
      pressure = clamp(activeRawPressure, 0.001, 1);
      state.seenRealPressure = true;
      state.lastContactPressure = pressure;
      hasRealPressure = true;
    } else if (state.seenRealPressure) {
      pressure = state.lastContactPressure;
      hasRealPressure = true;
    } else {
      pressure = 0.5;
      hasRealPressure = false;
    }

    if (hasTilt) {
      state.hasContactTilt = true;
      state.lastContactTiltMag = tiltMag;
      state.lastContactTiltAzimuth = tiltAzimuth;
    } else {
      state.hasContactTilt = false;
      state.lastContactTiltMag = 0;
      state.lastContactTiltAzimuth = 0;
    }

    let twistRad = 0;
    let hasTwist = false;
    if (
      rawTwist !== undefined &&
      rawTwist >= 0 &&
      rawTwist < 360 &&
      (state.seenTwist || this.#deviceSeenTwist)
    ) {
      twistRad = normalizeAngleRad((clamp(rawTwist, 0, 359) * Math.PI) / 180);
      hasTwist = true;
      state.lastContactTwistRad = twistRad;
    }

    return {
      pointerType: 'pen',
      isHover: false,
      buttonMode,
      pressure,
      hasRealPressure,
      tiltMag,
      tiltAzimuth,
      hasTilt,
      twistRad,
      hasTwist,
    };
  }

  /** Returns the per-stroke locked Marker orientation source (`'twist'` or `'tilt'`) for `pointerId`. */
  getLockedMarkerSource(pointerId: number): MarkerOrientationSource {
    const state = this.#sessions.get(pointerId);
    if (state) return state.lockedMarkerSource;
    return this.#deviceSeenTwist ? 'twist' : 'tilt';
  }

  /** True once the current device/session has emitted a non-zero finite barrel roll (`twist ∈ (0, 360)`). */
  hasDeviceSeenTwist(): boolean {
    return this.#deviceSeenTwist;
  }

  /** Deletes per-pointer contact state (call strictly AFTER `dispatchActions` on `pointerup`/`pointercancel`). */
  delete(pointerId: number): void {
    this.#sessions.delete(pointerId);
  }

  /** Clears all active pointer contact sessions while retaining device twist capability. */
  clearActivePointers(): void {
    this.#sessions.clear();
  }

  /** Fully resets per-pointer sessions and device twist detection state. */
  reset(): void {
    this.#sessions.clear();
    this.#deviceSeenTwist = false;
  }
}
