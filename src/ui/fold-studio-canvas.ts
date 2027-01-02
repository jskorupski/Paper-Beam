import { MAX_FOLD_CUT_OPS } from '../core/constants';
import {
  canvasToWedgePoint,
  normalizeScissorSnip,
  type Point2D,
  resolveFoldTapPoint,
  wedgeToCanvasPoint,
} from '../core/fold-math';
import { classifyStylusButtonMode } from '../core/stylus-telemetry';
import type { FoldCutOp, FoldMode, FoldPunchKind } from '../core/types';
import {
  attachCraftCanvasDefense,
  attachCraftWindowPointerRelease,
  CraftPalmTracker,
  didPointerDownSeeButtons,
  isCraftStuckHoverMove,
  isSafariZeroLostCapture,
  shouldIgnoreCraftPointerDown,
} from '../input/craft-canvas-guard';
import { buildUnfoldedCutoutCanvas, renderFoldedWedgePreview } from '../render/fold-renderer';

export interface FoldCanvasHost {
  previewCanvas: HTMLCanvasElement;
  liveUnfoldedCanvas: HTMLCanvasElement | null;
  getFoldMode: () => FoldMode;
  getActivePunch: () => FoldPunchKind;
  getPunchRadius: () => number;
  getUseScissors: () => boolean;
  getEffectivePaperStyle: () => string;
  getOps: () => FoldCutOp[];
  setLastKeptRatio: (ratio: number) => void;
  onTapFeedback: () => void;
  onCutFeedback: () => void;
  onUndoLastCut: () => void;
  syncControls: () => void;
}

/**
 * Manages folded-wedge pointer input, Safety Scissors touch lift, rAF preview throttling,
 * and live unfolded snowflake preview caching for `FoldStudioModal`.
 */
export class FoldStudioCanvasDriver {
  #activeSnip: Point2D[] = [];
  #activePointerId: number | null = null;
  #activePointerType: 'touch' | 'pen' | 'mouse' | null = null;
  #downSawButtons = false;
  #cleanupWindowRelease: (() => void) | null = null;
  #palmTracker = new CraftPalmTracker();
  #canvasAbort = new AbortController();
  #touchScissorReticlePt: Point2D | null = null;
  #cachedPreviewRect: { left: number; top: number; width: number; height: number } | null = null;
  #previewRafId = 0;
  #cachedLiveCanvas: HTMLCanvasElement | null = null;
  #cachedLiveKey = '';

  readonly #host: FoldCanvasHost;

  constructor(host: FoldCanvasHost) {
    this.#host = host;
  }

  getActivePointerId(): number | null {
    return this.#activePointerId;
  }

  resetTransientState(releaseLiveCache = false): void {
    this.cancelScheduledPreview();
    this.#cleanupWindowRelease?.();
    this.#cleanupWindowRelease = null;
    this.#activeSnip = [];
    this.#activePointerId = null;
    this.#activePointerType = null;
    this.#downSawButtons = false;
    this.#touchScissorReticlePt = null;
    this.#cachedPreviewRect = null;
    this.#palmTracker.reset();
    if (releaseLiveCache) {
      if (this.#cachedLiveCanvas) {
        this.#cachedLiveCanvas.width = 0;
        this.#cachedLiveCanvas.height = 0;
        this.#cachedLiveCanvas = null;
      }
      this.#cachedLiveKey = '';
    }
  }

  cancelScheduledPreview(): void {
    if (this.#previewRafId !== 0) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.#previewRafId);
      }
      this.#previewRafId = 0;
    }
  }

  #scheduleRedrawPreview(): void {
    if (typeof requestAnimationFrame !== 'function') {
      this.redrawPreview();
      return;
    }
    if (this.#previewRafId !== 0) return;
    this.#previewRafId = requestAnimationFrame(() => {
      this.#previewRafId = 0;
      this.redrawPreview();
    });
  }

  clientToWedge(clientX: number, clientY: number, isTouch: boolean): Point2D {
    let rect = this.#cachedPreviewRect;
    if (!rect) {
      const measured = this.#host.previewCanvas.getBoundingClientRect();
      rect = { left: measured.left, top: measured.top, width: measured.width, height: measured.height };
      if (rect.width > 0 && rect.height > 0) this.#cachedPreviewRect = rect;
    }
    const rawRelY = (clientY - rect.top) / Math.max(1, rect.height);
    const liftTaper = Math.max(0, Math.min(1, (0.96 - rawRelY) / 0.24));
    const adjustedY = isTouch && this.#host.getUseScissors() ? clientY - 36 * liftTaper : clientY;
    const nx = (clientX - rect.left) / Math.max(1, rect.width);
    const ny = (adjustedY - rect.top) / Math.max(1, rect.height);
    const w = Math.max(1, this.#host.previewCanvas.width);
    return canvasToWedgePoint(nx * w, ny * w, w, this.#host.getFoldMode());
  }

  #finishActiveSnip(): void {
    const pid = this.#activePointerId;
    const pType = this.#activePointerType;
    this.#cleanupWindowRelease?.();
    this.#cleanupWindowRelease = null;
    if (pid !== null && pType === 'pen') {
      this.#palmTracker.recordPenContactEnd(pid, performance.now());
    }
    this.#activePointerId = null;
    this.#activePointerType = null;
    this.#downSawButtons = false;
    this.#cachedPreviewRect = null;
    this.#touchScissorReticlePt = null;
    const ops = this.#host.getOps();
    const normalized =
      ops.length >= MAX_FOLD_CUT_OPS
        ? null
        : normalizeScissorSnip(this.#activeSnip, this.#host.getFoldMode());
    this.#activeSnip = [];
    if (normalized) {
      ops.push(normalized);
      this.#host.onCutFeedback();
      this.redrawPreview();
      this.#host.syncControls();
      return;
    }
    this.redrawPreview();
  }

  #cancelActiveSnip(): void {
    const pid = this.#activePointerId;
    const pType = this.#activePointerType;
    this.#cleanupWindowRelease?.();
    this.#cleanupWindowRelease = null;
    if (pid !== null && pType === 'pen') {
      this.#palmTracker.recordPenContactEnd(pid, performance.now());
    }
    this.#activePointerId = null;
    this.#activePointerType = null;
    this.#downSawButtons = false;
    this.#cachedPreviewRect = null;
    this.#activeSnip = [];
    this.#touchScissorReticlePt = null;
    this.redrawPreview();
  }

  bindCanvasPointers(): void {
    const canvas = this.#host.previewCanvas;
    const { signal } = this.#canvasAbort;
    attachCraftCanvasDefense(canvas, signal);

    canvas.addEventListener(
      'pointerdown',
      (e) => {
        if (canvas.width <= 0 || shouldIgnoreCraftPointerDown(e)) return;
        const penMode = e.pointerType === 'pen' ? classifyStylusButtonMode(e) : 'tip';
        if (penMode === 'barrel') return;
        const nowMs = performance.now();
        if (penMode === 'eraser_tail') {
          if (this.#palmTracker.shouldPenPreemptTouch(e, this.#activePointerId, this.#activePointerType)) {
            this.#cancelActiveSnip();
          }
          this.#palmTracker.recordPenContactStart(e.pointerId, nowMs);
          this.#palmTracker.recordPenContactEnd(e.pointerId, nowMs);
          this.#host.onUndoLastCut();
          return;
        }
        if (this.#palmTracker.isTouchBlocked(e, nowMs)) return;
        if (this.#activePointerId !== null) {
          if (this.#palmTracker.shouldPenPreemptTouch(e, this.#activePointerId, this.#activePointerType)) {
            this.#cancelActiveSnip();
          } else {
            return;
          }
        }
        this.#cachedPreviewRect = null;
        const foldMode = this.#host.getFoldMode();
        const rawPt = this.clientToWedge(e.clientX, e.clientY, e.pointerType === 'touch');
        const ops = this.#host.getOps();
        if (!this.#host.getUseScissors()) {
          if (e.pointerType === 'pen') {
            this.#palmTracker.recordPenContactStart(e.pointerId, nowMs);
            this.#palmTracker.recordPenContactEnd(e.pointerId, nowMs);
          }
          if (ops.length >= MAX_FOLD_CUT_OPS) {
            this.#host.onTapFeedback();
            this.#host.syncControls();
            return;
          }
          const pt = resolveFoldTapPoint(rawPt, foldMode, 48);
          if (!pt) {
            this.#host.onTapFeedback();
            return;
          }
          const punchR = this.#host.getPunchRadius();
          const activePunch = this.#host.getActivePunch();
          const prevOp = ops[ops.length - 1];
          if (
            prevOp?.kind === 'punch' &&
            prevOp.punch === activePunch &&
            prevOp.radius === punchR &&
            Math.hypot(pt.x - prevOp.x, pt.y - prevOp.y) < 6
          ) {
            return;
          }
          ops.push({ kind: 'punch', punch: activePunch, x: pt.x, y: pt.y, radius: punchR });
          this.#host.onCutFeedback();
          this.redrawPreview();
          this.#host.syncControls();
          return;
        }
        if (ops.length >= MAX_FOLD_CUT_OPS) {
          this.#host.onTapFeedback();
          this.#host.syncControls();
          return;
        }
        this.#activePointerId = e.pointerId;
        this.#activePointerType =
          e.pointerType === 'pen' || e.pointerType === 'mouse' ? e.pointerType : 'touch';
        this.#downSawButtons = didPointerDownSeeButtons(e);
        if (this.#activePointerType === 'pen') {
          this.#palmTracker.recordPenContactStart(e.pointerId, nowMs);
        }
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic test pointers
        }
        this.#cleanupWindowRelease = attachCraftWindowPointerRelease(
          e.pointerId,
          () => this.#finishActiveSnip(),
          () => this.#cancelActiveSnip()
        );
        this.#activeSnip = [rawPt];
        this.#touchScissorReticlePt = e.pointerType === 'touch' ? rawPt : null;
        this.redrawPreview();
      },
      { signal }
    );

    canvas.addEventListener(
      'pointermove',
      (e) => {
        if (this.#activePointerId !== e.pointerId || !this.#host.getUseScissors()) return;
        if (
          isCraftStuckHoverMove(e, this.#downSawButtons) ||
          (e.pointerType === 'mouse' && e.buttons === 0)
        ) {
          this.#finishActiveSnip();
          return;
        }
        if (this.#activePointerType === 'pen') {
          this.#palmTracker.refreshPenContact(e.pointerId, performance.now());
        }
        const isTouch = e.pointerType === 'touch';
        const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
        const list = events.length > 0 ? events : [e];
        let needsRedraw = false;
        for (const cev of list) {
          const cx = Number.isFinite(cev.clientX) ? cev.clientX : e.clientX;
          const cy = Number.isFinite(cev.clientY) ? cev.clientY : e.clientY;
          const pt = this.clientToWedge(cx, cy, isTouch);
          this.#touchScissorReticlePt = isTouch ? pt : null;
          const last = this.#activeSnip[this.#activeSnip.length - 1];
          if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 8) {
            this.#activeSnip.push(pt);
            needsRedraw = true;
          } else if (isTouch) {
            needsRedraw = true;
          }
        }
        if (needsRedraw) this.#scheduleRedrawPreview();
      },
      { signal }
    );

    canvas.addEventListener(
      'pointerup',
      (e) => {
        if (this.#activePointerId === e.pointerId) this.#finishActiveSnip();
      },
      { signal }
    );
    canvas.addEventListener(
      'pointercancel',
      (e) => {
        if (this.#activePointerId === e.pointerId) this.#cancelActiveSnip();
      },
      { signal }
    );
    canvas.addEventListener(
      'lostpointercapture',
      (e) => {
        if (this.#activePointerId !== e.pointerId || isSafariZeroLostCapture(e)) return;
        this.#cancelActiveSnip();
      },
      { signal }
    );
  }

  redrawPreview(): void {
    this.cancelScheduledPreview();
    const canvas = this.#host.previewCanvas;
    if (canvas.width <= 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const foldMode = this.#host.getFoldMode();
    const ops = this.#host.getOps();
    const useScissors = this.#host.getUseScissors();
    const effStyle = this.#host.getEffectivePaperStyle();
    const cacheKey = `${foldMode}|${effStyle}|${ops.length}`;
    if (!this.#cachedLiveCanvas || this.#cachedLiveKey !== cacheKey) {
      if (this.#cachedLiveCanvas) {
        this.#cachedLiveCanvas.width = 0;
        this.#cachedLiveCanvas.height = 0;
      }
      const liveBuilt = buildUnfoldedCutoutCanvas(foldMode, effStyle, ops, 260);
      this.#host.setLastKeptRatio(liveBuilt.keptPixels / Math.max(1, 260 * 260 * 0.45));
      this.#cachedLiveCanvas = liveBuilt.canvas;
      this.#cachedLiveKey = cacheKey;
    }
    const liveCanvas = this.#host.liveUnfoldedCanvas;
    if (liveCanvas && liveCanvas.width > 0 && this.#cachedLiveCanvas) {
      const lctx = liveCanvas.getContext('2d');
      if (lctx) {
        lctx.clearRect(0, 0, liveCanvas.width, liveCanvas.height);
        lctx.drawImage(this.#cachedLiveCanvas, 0, 0, liveCanvas.width, liveCanvas.height);
      }
    }

    let previewSnipPolygon: readonly Point2D[] | null = null;
    if (useScissors && this.#activeSnip.length >= 2) {
      const candidate = normalizeScissorSnip(this.#activeSnip, foldMode);
      if (candidate?.kind === 'snip' && !candidate.safetySlit && candidate.points.length >= 3) {
        previewSnipPolygon = candidate.points;
      }
    }

    renderFoldedWedgePreview(ctx, canvas.width, foldMode, effStyle, ops, this.#activeSnip, {
      showEdgeHints: !useScissors && ops.length === 0,
      previewSnipPolygon,
    });

    if (useScissors && this.#touchScissorReticlePt) {
      const mapped = wedgeToCanvasPoint(
        this.#touchScissorReticlePt.x,
        this.#touchScissorReticlePt.y,
        canvas.width,
        foldMode
      );
      ctx.save();
      ctx.strokeStyle = '#D95D39';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(mapped.x, mapped.y, 10, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#D95D39';
      ctx.beginPath();
      ctx.arc(mapped.x, mapped.y, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}
