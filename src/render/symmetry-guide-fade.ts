import type { SymmetryMode } from '../core/types';
import type { ActiveStrokeState } from './stroke-executor';

export const SYMMETRY_GUIDE_FADE_IN_MS = 120;
export const SYMMETRY_GUIDE_HOLD_MS = 160;
export const SYMMETRY_GUIDE_FADE_OUT_MS = 320;

export type SymmetryGuidePhase = 'hidden' | 'fading_in' | 'visible' | 'holding' | 'fading_out';

export interface SymmetryGuideStepResult {
  opacity: number;
  animating: boolean;
  changed: boolean;
}

/**
 * Returns true only when `symmetryMode !== 'none'` and at least one active brush stroke
 * currently applies that symmetry (excluding non-symmetric strokes such as Eraser).
 */
export function hasActiveSymmetricStroke(
  activeStrokes: ReadonlyMap<number, Pick<ActiveStrokeState, 'symmetry'>>,
  symmetryMode: SymmetryMode
): boolean {
  if (symmetryMode === 'none') return false;
  for (const stroke of activeStrokes.values()) {
    if (stroke.symmetry !== 'none') return true;
  }
  return false;
}

/**
 * Smoothly fades symmetry/mirror guide overlays in while marking with a symmetry-obeying tool,
 * holds briefly between rapid strokes, and fades cleanly back out when admiring the artwork.
 */
export class SymmetryGuideFadeController {
  #raw = 0;
  #opacity = 0;
  #phase: SymmetryGuidePhase = 'hidden';
  #lastTickMs = 0;
  #holdUntilMs = 0;

  getOpacity(): number {
    return this.#opacity;
  }

  getPhase(): SymmetryGuidePhase {
    return this.#phase;
  }

  getHoldRemainingMs(nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now()): number {
    return this.#phase === 'holding' ? Math.max(0, this.#holdUntilMs - nowMs) : 0;
  }

  reset(): void {
    this.#raw = 0;
    this.#opacity = 0;
    this.#phase = 'hidden';
    this.#lastTickMs = 0;
    this.#holdUntilMs = 0;
  }

  step(
    symmetryMode: SymmetryMode,
    hasSymmetricStroke: boolean,
    nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now(),
    reducedMotion = typeof document !== 'undefined' &&
      document.body?.classList.contains('reduced-motion') === true
  ): SymmetryGuideStepResult {
    const prevOpacity = this.#opacity;
    if (symmetryMode === 'none') {
      this.reset();
      return { opacity: 0, animating: false, changed: prevOpacity > 0.001 };
    }

    if (hasSymmetricStroke) {
      if (reducedMotion) {
        this.#raw = 1;
        this.#opacity = 1;
        this.#phase = 'visible';
        this.#lastTickMs = nowMs;
        return { opacity: 1, animating: false, changed: Math.abs(1 - prevOpacity) > 0.001 };
      }

      if (this.#phase === 'hidden' || this.#phase === 'holding' || this.#phase === 'fading_out') {
        this.#phase = 'fading_in';
        this.#raw = Math.max(this.#raw, 0.12);
        this.#lastTickMs = nowMs;
      } else if (this.#phase === 'fading_in') {
        const dt = Math.max(0, Math.min(64, nowMs - this.#lastTickMs));
        this.#lastTickMs = nowMs;
        this.#raw = Math.min(1, this.#raw + dt / SYMMETRY_GUIDE_FADE_IN_MS);
      }

      if (this.#raw >= 1) {
        this.#raw = 1;
        this.#phase = 'visible';
      }
      this.#opacity = 1 - (1 - this.#raw) * (1 - this.#raw);
      return {
        opacity: this.#opacity,
        animating: this.#phase === 'fading_in',
        changed: Math.abs(this.#opacity - prevOpacity) > 0.001,
      };
    }

    if (this.#phase === 'hidden') {
      return { opacity: 0, animating: false, changed: false };
    }
    if (reducedMotion) {
      this.reset();
      return { opacity: 0, animating: false, changed: prevOpacity > 0.001 };
    }

    if (this.#phase === 'visible' || this.#phase === 'fading_in') {
      this.#phase = 'holding';
      this.#holdUntilMs = nowMs + SYMMETRY_GUIDE_HOLD_MS;
      this.#lastTickMs = nowMs;
      return { opacity: this.#opacity, animating: true, changed: false };
    }

    if (this.#phase === 'holding') {
      if (nowMs < this.#holdUntilMs) {
        return { opacity: this.#opacity, animating: true, changed: false };
      }
      this.#phase = 'fading_out';
      this.#lastTickMs = this.#holdUntilMs;
    }

    const dt = Math.max(0, Math.min(64, nowMs - this.#lastTickMs));
    this.#lastTickMs = nowMs;
    this.#raw = Math.max(0, this.#raw - dt / SYMMETRY_GUIDE_FADE_OUT_MS);
    if (this.#raw <= 0) {
      this.reset();
      return { opacity: 0, animating: false, changed: prevOpacity > 0.001 };
    }

    this.#opacity = this.#raw * this.#raw * (3 - 2 * this.#raw);
    return {
      opacity: this.#opacity,
      animating: true,
      changed: Math.abs(this.#opacity - prevOpacity) > 0.001,
    };
  }
}
