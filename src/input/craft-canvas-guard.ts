import { PALM_AREA_PX2, PALM_MAJOR_AXIS_PX, PEN_PALM_COOLDOWN_MS } from '../core/constants';
import {
  isAllowedPenButton,
  isMidAirBarrelHover,
  type StylusPointerEventLike,
} from '../core/stylus-telemetry';

/**
 * Attaches shared stylus/touch gesture & context-menu defense to a craft studio canvas
 * (`Sticker Maker`, `Pattern Maker`, `Fold Cutout`): suppresses iPadOS Scribble (`touchType === 'stylus'`),
 * touch rubber-banding, right-click/S Pen `contextmenu`, and barrel `auxclick`.
 */
export function attachCraftCanvasDefense(canvas: HTMLElement, signal: AbortSignal): void {
  canvas.addEventListener(
    'touchstart',
    (e) => {
      const touches = e.changedTouches;
      if (!touches) return;
      for (let i = 0; i < touches.length; i++) {
        const touch = touches[i];
        const touchType = (touch as Touch & { touchType?: string }).touchType;
        if (touchType === 'stylus') {
          if (e.cancelable) e.preventDefault();
          return;
        }
      }
    },
    { passive: false, signal }
  );
  canvas.addEventListener(
    'touchmove',
    (e) => {
      if (e.cancelable) e.preventDefault();
    },
    { passive: false, signal }
  );
  canvas.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
  canvas.addEventListener(
    'auxclick',
    (e) => {
      e.preventDefault();
      e.stopPropagation();
    },
    { signal }
  );
}

/**
 * Returns true when `pointerdown` saw non-zero button bitmask (distinguishes real hardware from
 * synthetic unit-test pointer events that omit `buttons` / send `0`).
 */
export function didPointerDownSeeButtons(e: StylusPointerEventLike): boolean {
  return typeof e.buttons === 'number' && Number.isFinite(e.buttons) && e.buttons > 0;
}

/**
 * Rejects non-primary mouse clicks (`button > 0`), unmapped auxiliary pen buttons (`1, 3, 4`),
 * and mid-air barrel hover clicks (`button === 2, buttons === 2, pressure === 0`) on craft canvases.
 */
export function shouldIgnoreCraftPointerDown(e: StylusPointerEventLike): boolean {
  if (e.pointerType === 'mouse') {
    return typeof e.button === 'number' && e.button > 0;
  }
  if (e.pointerType === 'pen') {
    if (!isAllowedPenButton(e.button)) return true;
    if (isMidAirBarrelHover(e)) return true;
  }
  return false;
}

/**
 * Detects a hovering pen/mouse returning over a craft canvas after lifting offscreen without `pointerup`
 * (`buttons === 0` after `pointerdown` saw `buttons > 0`, with zero pressure).
 */
export function isCraftStuckHoverMove(e: StylusPointerEventLike, downSawButtons: boolean): boolean {
  if (!downSawButtons) return false;
  if (e.pointerType !== 'pen' && e.pointerType !== 'mouse') return false;
  if (typeof e.buttons !== 'number' || !Number.isFinite(e.buttons) || e.buttons !== 0) return false;
  return !(typeof e.pressure === 'number' && Number.isFinite(e.pressure) && e.pressure > 0);
}

/**
 * Detects Safari 27.2 spurious `(0, 0)` `lostpointercapture` events on `touch` / `pen` so callers
 * can rely on temporary `window` `pointerup`/`pointercancel` listeners instead of aborting strokes.
 */
export function isSafariZeroLostCapture(
  e: Pick<PointerEvent, 'pointerType' | 'clientX' | 'clientY'>
): boolean {
  return (e.pointerType === 'touch' || e.pointerType === 'pen') && e.clientX === 0 && e.clientY === 0;
}

/**
 * Attaches temporary `window` `pointerup`/`pointercancel`/`blur` and `document` `visibilitychange(hidden)`
 * listeners for an active craft stroke or snip, returning an idempotent cleanup function.
 */
export function attachCraftWindowPointerRelease(
  pointerId: number,
  onUp: (e: PointerEvent) => void,
  onCancel: (e?: Event) => void
): () => void {
  const abort = new AbortController();
  const { signal } = abort;
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerId === pointerId) onUp(e);
      },
      { signal }
    );
    window.addEventListener(
      'pointercancel',
      (e) => {
        if (e.pointerId === pointerId) onCancel(e);
      },
      { signal }
    );
    window.addEventListener('blur', (e) => onCancel(e), { signal });
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener(
      'visibilitychange',
      (e) => {
        if (document.hidden) onCancel(e);
      },
      { signal }
    );
  }
  return () => {
    abort.abort();
  };
}

/**
 * Shared contact-only palm rejection & pen-priority tracker for craft studio canvases.
 * Mirrors main canvas geometry thresholds (`>= 108px` major or `>= 9000 px²`) and `400ms` pen cooldown
 * while ensuring hovering pens NEVER refresh palm cooldown.
 */
export class CraftPalmTracker {
  #activePenPointerId: number | null = null;
  #lastPenContactMs = Number.NEGATIVE_INFINITY;

  isPalmGeometry(e: Pick<StylusPointerEventLike, 'pointerType' | 'width' | 'height'>): boolean {
    if (e.pointerType !== 'touch') return false;
    const width = typeof e.width === 'number' && Number.isFinite(e.width) && e.width > 0 ? e.width : 0;
    const height = typeof e.height === 'number' && Number.isFinite(e.height) && e.height > 0 ? e.height : 0;
    if (width <= 1 && height <= 1) return false;
    return Math.max(width, height) >= PALM_MAJOR_AXIS_PX || width * height >= PALM_AREA_PX2;
  }

  isTouchBlocked(
    e: Pick<StylusPointerEventLike, 'pointerType' | 'width' | 'height'>,
    nowMs = performance.now()
  ): boolean {
    if (e.pointerType !== 'touch') return false;
    if (this.isPalmGeometry(e)) return true;
    if (this.#activePenPointerId !== null) return true;
    return nowMs - this.#lastPenContactMs <= PEN_PALM_COOLDOWN_MS;
  }

  recordPenContactStart(pointerId: number, nowMs = performance.now()): void {
    this.#activePenPointerId = pointerId;
    this.#lastPenContactMs = Math.max(this.#lastPenContactMs, nowMs);
  }

  /** Refreshes cooldown strictly when `pointerId` is the active in-contact pen (hover is ignored). */
  refreshPenContact(pointerId: number, nowMs = performance.now()): void {
    if (this.#activePenPointerId !== pointerId) return;
    this.#lastPenContactMs = Math.max(this.#lastPenContactMs, nowMs);
  }

  recordPenContactEnd(pointerId: number, nowMs = performance.now()): void {
    if (this.#activePenPointerId !== pointerId) return;
    this.#activePenPointerId = null;
    this.#lastPenContactMs = Math.max(this.#lastPenContactMs, nowMs);
  }

  shouldPenPreemptTouch(
    e: Pick<StylusPointerEventLike, 'pointerType'>,
    activePointerId: number | null,
    activePointerType: string | null
  ): boolean {
    return e.pointerType === 'pen' && activePointerId !== null && activePointerType === 'touch';
  }

  isPenActive(): boolean {
    return this.#activePenPointerId !== null;
  }

  reset(): void {
    this.#activePenPointerId = null;
    this.#lastPenContactMs = Number.NEGATIVE_INFINITY;
  }
}
