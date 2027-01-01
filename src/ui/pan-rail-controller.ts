import {
  computePanOverflowAxes,
  type PanRailLayoutResult,
  panFromRailNorm,
  resolvePanRailLayout,
} from '../core/viewport-canvas-math';
import type { CanvasStack } from '../render/canvas-stack';
import { isCompactTabletViewport, isPhoneViewport } from './desk-toolbar';
import { byId } from './dom-svg-helpers';

export interface PanRailCallbacks {
  onTapFeedback: () => void;
}

/**
 * Manages the sleek concentric outside-canvas pan scrollbars (`#pan-rail-h` & `#pan-rail-v`)
 * using invariant `.paper-viewport-grid` fixed-point layout math (`resolvePanRailLayout`)
 * plus scrub-time axis locking so orthogonal scrollbars never flicker (`CANVAS-PAN-01`).
 */
export class PanRailController {
  #railH: HTMLElement | null;
  #railV: HTMLElement | null;
  #trackH: HTMLElement | null;
  #trackV: HTMLElement | null;
  #thumbH: HTMLElement | null;
  #thumbV: HTMLElement | null;
  #prevVisibleH = false;
  #prevVisibleV = false;
  #activeScrubAxis: 'x' | 'y' | null = null;
  #grabOffsetPx = 0;
  #scrubTrackOrigin = 0;
  #scrubTrackSpan = 1;
  #scrubThumbPx = 44;
  #trackSpanH = 0;
  #trackSpanV = 0;
  #lastThumbSizeH = '';
  #lastThumbTxH = '';
  #lastAriaNowH = '';
  #lastThumbSizeV = '';
  #lastThumbTyV = '';
  #lastAriaNowV = '';
  #lastGridW = 0;
  #lastGridH = 0;
  #lastMatW = 1;
  #lastMatH = 1;
  #lastLayout: PanRailLayoutResult | null = null;
  #gestureActive = false;
  #listenerAbort = new AbortController();

  #shell: HTMLElement;
  #viewportGrid: HTMLElement;
  #stack: CanvasStack;
  #callbacks: PanRailCallbacks;

  constructor(
    shell: HTMLElement,
    viewportGrid: HTMLElement,
    _paperMat: HTMLElement,
    stack: CanvasStack,
    callbacks: PanRailCallbacks
  ) {
    this.#shell = shell;
    this.#viewportGrid = viewportGrid;
    this.#stack = stack;
    this.#callbacks = callbacks;
    this.#railH = byId('pan-rail-h');
    this.#railV = byId('pan-rail-v');
    this.#trackH = this.#railH?.querySelector<HTMLElement>('.pan-rail-track') ?? null;
    this.#trackV = this.#railV?.querySelector<HTMLElement>('.pan-rail-track') ?? null;
    this.#thumbH = byId('pan-thumb-h');
    this.#thumbV = byId('pan-thumb-v');
    this.#bindControls();
  }

  dispose(): void {
    this.#listenerAbort.abort();
    this.#activeScrubAxis = null;
    this.#railH?.classList.remove('is-dragging');
    this.#railV?.classList.remove('is-dragging');
  }

  /** Locks rail visibility during active 2-finger pinch/pan so canvas layout never shifts mid-gesture. */
  setGestureActive(active: boolean): void {
    if (this.#gestureActive === active) return;
    this.#gestureActive = active;
    if (!active) this.sync();
  }

  #isBlocked(): boolean {
    return this.#shell.dataset.strokeActive === 'true';
  }

  #getRailSlotPx(): number {
    return isPhoneViewport() || isCompactTabletViewport() ? 26 : 32;
  }

  #getInnerGridSize(): { width: number; height: number } {
    const gr = this.#viewportGrid.getBoundingClientRect();
    const cs = getComputedStyle(this.#viewportGrid);
    const padX = (Number.parseFloat(cs.paddingLeft) || 0) + (Number.parseFloat(cs.paddingRight) || 0);
    const padY = (Number.parseFloat(cs.paddingTop) || 0) + (Number.parseFloat(cs.paddingBottom) || 0);
    return {
      width: Math.max(1, gr.width - padX),
      height: Math.max(1, gr.height - padY),
    };
  }

  #nudgeAxis(axis: 'x' | 'y', direction: -1 | 1): void {
    if (this.#isBlocked() || !this.#lastLayout) return;
    const zoom = this.#stack.getZoom();
    const pan = this.#stack.getPan();
    const dims = this.#stack.getDimensions();
    if (axis === 'x' && this.#lastLayout.showH) {
      const step = dims.width * this.#lastLayout.thumbRatioX * 0.15;
      const nextX = Math.max(
        -this.#lastLayout.maxPanX,
        Math.min(this.#lastLayout.maxPanX, pan.x - direction * step)
      );
      this.#stack.setZoom(zoom, nextX, pan.y);
      this.#callbacks.onTapFeedback();
    } else if (axis === 'y' && this.#lastLayout.showV) {
      const step = dims.height * this.#lastLayout.thumbRatioY * 0.15;
      const nextY = Math.max(
        -this.#lastLayout.maxPanY,
        Math.min(this.#lastLayout.maxPanY, pan.y - direction * step)
      );
      this.#stack.setZoom(zoom, pan.x, nextY);
      this.#callbacks.onTapFeedback();
    }
  }

  #computeGrabOffset(axis: 'x' | 'y', clientX: number, clientY: number): number {
    const track = axis === 'x' ? this.#trackH : this.#trackV;
    const thumb = axis === 'x' ? this.#thumbH : this.#thumbV;
    if (!track || !thumb || !this.#lastLayout) return 22;
    const tr = track.getBoundingClientRect();
    const th = thumb.getBoundingClientRect();
    if (axis === 'x') {
      const span = Math.max(1, tr.width);
      const thumbPx = Math.max(44, Math.min(span, th.width || span * this.#lastLayout.thumbRatioX));
      this.#scrubTrackOrigin = tr.left;
      this.#scrubTrackSpan = span;
      this.#scrubThumbPx = thumbPx;
      this.#trackSpanH = span;
      if (clientX >= th.left - 4 && clientX <= th.right + 4) {
        return clientX - th.left;
      }
      return thumbPx * 0.5;
    }
    const span = Math.max(1, tr.height);
    const thumbPx = Math.max(44, Math.min(span, th.height || span * this.#lastLayout.thumbRatioY));
    this.#scrubTrackOrigin = tr.top;
    this.#scrubTrackSpan = span;
    this.#scrubThumbPx = thumbPx;
    this.#trackSpanV = span;
    if (clientY >= th.top - 4 && clientY <= th.bottom + 4) {
      return clientY - th.top;
    }
    return thumbPx * 0.5;
  }

  #scrubAxisFromPointer(axis: 'x' | 'y', clientX: number, clientY: number): void {
    if (this.#isBlocked() || !this.#lastLayout) return;
    const zoom = this.#stack.getZoom();
    const pan = this.#stack.getPan();
    const travelPx = Math.max(1, this.#scrubTrackSpan - this.#scrubThumbPx);

    if (axis === 'x' && this.#lastLayout.showH) {
      const norm = Math.max(
        0,
        Math.min(1, (clientX - this.#grabOffsetPx - this.#scrubTrackOrigin) / travelPx)
      );
      const nextX = panFromRailNorm(this.#lastLayout.maxPanX, norm);
      this.#stack.setZoom(zoom, nextX, pan.y);
    } else if (axis === 'y' && this.#lastLayout.showV) {
      const norm = Math.max(
        0,
        Math.min(1, (clientY - this.#grabOffsetPx - this.#scrubTrackOrigin) / travelPx)
      );
      const nextY = panFromRailNorm(this.#lastLayout.maxPanY, norm);
      this.#stack.setZoom(zoom, pan.x, nextY);
    }
  }

  #bindRailScrub(rail: HTMLElement | null, axis: 'x' | 'y'): void {
    if (!rail) return;
    const { signal } = this.#listenerAbort;
    let activePointerId: number | null = null;
    const stopDrag = () => {
      if (activePointerId === null) return;
      activePointerId = null;
      if (this.#activeScrubAxis === axis) this.#activeScrubAxis = null;
      rail.classList.remove('is-dragging');
      this.sync();
    };
    rail.addEventListener(
      'pointerdown',
      (e) => {
        if (this.#isBlocked() || this.#activeScrubAxis !== null || activePointerId !== null) return;
        if (e.button > 0 && e.pointerType === 'mouse') return;
        e.preventDefault();
        activePointerId = e.pointerId;
        this.#activeScrubAxis = axis;
        this.#grabOffsetPx = this.#computeGrabOffset(axis, e.clientX, e.clientY);
        rail.classList.add('is-dragging');
        try {
          rail.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic test pointers
        }
        this.#scrubAxisFromPointer(axis, e.clientX, e.clientY);
        this.#callbacks.onTapFeedback();
      },
      { signal }
    );
    const onMove = (e: PointerEvent) => {
      if (activePointerId !== e.pointerId) return;
      if (e.cancelable) e.preventDefault();
      this.#scrubAxisFromPointer(axis, e.clientX, e.clientY);
    };
    const release = (e: PointerEvent) => {
      if (activePointerId !== e.pointerId) return;
      stopDrag();
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pointermove', onMove, { signal });
      window.addEventListener('pointerup', release, { signal });
      window.addEventListener('pointercancel', release, { signal });
      window.addEventListener('blur', stopDrag, { signal });
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener(
        'visibilitychange',
        () => {
          if (document.hidden) stopDrag();
        },
        { signal }
      );
    }
    rail.addEventListener(
      'lostpointercapture',
      (e) => {
        if (activePointerId !== e.pointerId) return;
        if (e.pointerType === 'touch' || e.pointerType === 'pen') return;
        stopDrag();
      },
      { signal }
    );

    rail.addEventListener(
      'keydown',
      (e) => {
        if (this.#isBlocked()) return;
        if (axis === 'x') {
          if (e.key === 'ArrowLeft') {
            e.preventDefault();
            this.#nudgeAxis('x', -1);
          } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            this.#nudgeAxis('x', 1);
          } else if (e.key === 'Home' && this.#lastLayout) {
            e.preventDefault();
            this.#stack.setZoom(this.#stack.getZoom(), this.#lastLayout.maxPanX, this.#stack.getPan().y);
          } else if (e.key === 'End' && this.#lastLayout) {
            e.preventDefault();
            this.#stack.setZoom(this.#stack.getZoom(), -this.#lastLayout.maxPanX, this.#stack.getPan().y);
          }
        } else {
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            this.#nudgeAxis('y', -1);
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            this.#nudgeAxis('y', 1);
          } else if (e.key === 'Home' && this.#lastLayout) {
            e.preventDefault();
            this.#stack.setZoom(this.#stack.getZoom(), this.#stack.getPan().x, this.#lastLayout.maxPanY);
          } else if (e.key === 'End' && this.#lastLayout) {
            e.preventDefault();
            this.#stack.setZoom(this.#stack.getZoom(), this.#stack.getPan().x, -this.#lastLayout.maxPanY);
          }
        }
      },
      { signal }
    );
  }

  #bindControls(): void {
    this.#bindRailScrub(this.#railH, 'x');
    this.#bindRailScrub(this.#railV, 'y');
  }

  #pulseEntrance(rail: HTMLElement): void {
    if (typeof document !== 'undefined' && document.body.classList.contains('reduced-motion')) return;
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }
    if (typeof rail.animate === 'function') {
      rail.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: 420, easing: 'ease-out' });
    }
  }

  #ensureTrackSpans(
    showH: boolean,
    showV: boolean,
    wasVisibleH: boolean,
    wasVisibleV: boolean,
    fallbackH: number,
    fallbackV: number
  ): void {
    const needH = showH && (this.#trackSpanH <= 0 || !wasVisibleH);
    const needV = showV && (this.#trackSpanV <= 0 || !wasVisibleV);
    // Batch both track layout reads before any thumb style writes to avoid read->write->read reflows.
    const measuredH = needH && this.#trackH ? this.#trackH.clientWidth : 0;
    const measuredV = needV && this.#trackV ? this.#trackV.clientHeight : 0;
    if (needH) {
      this.#trackSpanH = measuredH > 0 ? measuredH : Math.max(44, fallbackH - 4);
    }
    if (needV) {
      this.#trackSpanV = measuredV > 0 ? measuredV : Math.max(44, fallbackV - 4);
    }
  }

  #applyRailState(
    axis: 'x' | 'y',
    rail: HTMLElement | null,
    thumb: HTMLElement | null,
    visible: boolean,
    thumbRatio: number,
    norm: number,
    prevVisible: boolean,
    fallbackSpan: number
  ): boolean {
    if (!rail) return false;
    const nextHidden = !visible;
    if (rail.hidden !== nextHidden) {
      rail.hidden = nextHidden;
    }
    if (thumb && visible) {
      const span =
        axis === 'x'
          ? this.#trackSpanH > 0
            ? this.#trackSpanH
            : Math.max(44, fallbackSpan - 4)
          : this.#trackSpanV > 0
            ? this.#trackSpanV
            : Math.max(44, fallbackSpan - 4);
      const thumbPx = Math.max(44, Math.min(span, span * thumbRatio));
      const txPx = Math.round(Math.max(0, span - thumbPx) * norm * 10) / 10;
      const pct = Math.round(thumbRatio * 1000) / 10;
      const sizeStr = `${pct}%`;
      const txStr = `${txPx}px`;
      const ariaStr = String(Math.round(norm * 100));
      if (axis === 'x') {
        if (sizeStr !== this.#lastThumbSizeH) {
          this.#lastThumbSizeH = sizeStr;
          thumb.style.setProperty('--thumb-size', sizeStr);
        }
        if (txStr !== this.#lastThumbTxH) {
          this.#lastThumbTxH = txStr;
          thumb.style.setProperty('--thumb-tx', txStr);
        }
        if (ariaStr !== this.#lastAriaNowH) {
          this.#lastAriaNowH = ariaStr;
          rail.setAttribute('aria-valuenow', ariaStr);
        }
      } else {
        if (sizeStr !== this.#lastThumbSizeV) {
          this.#lastThumbSizeV = sizeStr;
          thumb.style.setProperty('--thumb-size', sizeStr);
        }
        if (txStr !== this.#lastThumbTyV) {
          this.#lastThumbTyV = txStr;
          thumb.style.setProperty('--thumb-ty', txStr);
        }
        if (ariaStr !== this.#lastAriaNowV) {
          this.#lastAriaNowV = ariaStr;
          rail.setAttribute('aria-valuenow', ariaStr);
        }
      }
    }
    if (visible && !prevVisible) this.#pulseEntrance(rail);
    return visible;
  }

  sync(): boolean {
    const dims = this.#stack.getDimensions();
    const zoom = this.#stack.getZoom();
    const pan = this.#stack.getPan();

    if (this.#activeScrubAxis !== null || this.#gestureActive) {
      const ov = computePanOverflowAxes(
        Math.max(1, this.#lastMatW),
        Math.max(1, this.#lastMatH),
        dims.width,
        dims.height,
        zoom,
        pan.x,
        pan.y
      );
      this.#lastLayout = {
        showH: this.#prevVisibleH,
        showV: this.#prevVisibleV,
        maxPanX: ov.maxPanX,
        maxPanY: ov.maxPanY,
        thumbRatioX: ov.thumbRatioX,
        thumbRatioY: ov.thumbRatioY,
        normX: ov.normX,
        normY: ov.normY,
      };
      this.#ensureTrackSpans(
        this.#prevVisibleH,
        this.#prevVisibleV,
        this.#prevVisibleH,
        this.#prevVisibleV,
        this.#lastMatW,
        this.#lastMatH
      );
      this.#applyRailState(
        'x',
        this.#railH,
        this.#thumbH,
        this.#prevVisibleH,
        ov.thumbRatioX,
        ov.normX,
        this.#prevVisibleH,
        this.#lastMatW
      );
      this.#applyRailState(
        'y',
        this.#railV,
        this.#thumbV,
        this.#prevVisibleV,
        ov.thumbRatioY,
        ov.normY,
        this.#prevVisibleV,
        this.#lastMatH
      );
      return false;
    }

    const wasVisibleH = this.#prevVisibleH;
    const wasVisibleV = this.#prevVisibleV;
    const grid = this.#getInnerGridSize();
    const slot = this.#getRailSlotPx();
    const layout = resolvePanRailLayout({
      gridWidth: grid.width,
      gridHeight: grid.height,
      logicalWidth: dims.width,
      logicalHeight: dims.height,
      zoom,
      panX: pan.x,
      panY: pan.y,
      railSlotPx: slot,
      prevShowH: this.#prevVisibleH,
      prevShowV: this.#prevVisibleV,
    });
    this.#lastMatW = layout.showV ? Math.max(1, grid.width - slot) : grid.width;
    this.#lastMatH = layout.showH ? Math.max(1, grid.height - slot) : grid.height;
    const gridSizeChanged =
      Math.abs(grid.width - this.#lastGridW) > 0.5 || Math.abs(grid.height - this.#lastGridH) > 0.5;
    this.#lastGridW = grid.width;
    this.#lastGridH = grid.height;
    if (gridSizeChanged || this.#prevVisibleH !== layout.showH || this.#prevVisibleV !== layout.showV) {
      this.#trackSpanH = 0;
      this.#trackSpanV = 0;
    }
    this.#lastLayout = layout;
    if (this.#railH && this.#railH.hidden !== !layout.showH) {
      this.#railH.hidden = !layout.showH;
    }
    if (this.#railV && this.#railV.hidden !== !layout.showV) {
      this.#railV.hidden = !layout.showV;
    }
    const fallbackH = layout.showV ? Math.max(44, grid.width - slot) : grid.width;
    const fallbackV = layout.showH ? Math.max(44, grid.height - slot) : grid.height;
    this.#ensureTrackSpans(layout.showH, layout.showV, wasVisibleH, wasVisibleV, fallbackH, fallbackV);
    this.#prevVisibleH = this.#applyRailState(
      'x',
      this.#railH,
      this.#thumbH,
      layout.showH,
      layout.thumbRatioX,
      layout.normX,
      wasVisibleH,
      fallbackH
    );
    this.#prevVisibleV = this.#applyRailState(
      'y',
      this.#railV,
      this.#thumbV,
      layout.showV,
      layout.thumbRatioY,
      layout.normY,
      wasVisibleV,
      fallbackV
    );
    return this.#prevVisibleH !== wasVisibleH || this.#prevVisibleV !== wasVisibleV;
  }
}
