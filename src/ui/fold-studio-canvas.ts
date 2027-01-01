import { MAX_FOLD_CUT_OPS } from '../core/constants';
import {
  canvasToWedgePoint,
  normalizeScissorSnip,
  type Point2D,
  resolveFoldTapPoint,
  wedgeToCanvasPoint,
} from '../core/fold-math';
import type { FoldCutOp, FoldMode, FoldPunchKind } from '../core/types';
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
  syncControls: () => void;
}

/**
 * Manages folded-wedge pointer input, Safety Scissors touch lift, rAF preview throttling,
 * and live unfolded snowflake preview caching for `FoldStudioModal`.
 */
export class FoldStudioCanvasDriver {
  #activeSnip: Point2D[] = [];
  #activePointerId: number | null = null;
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
    this.#activeSnip = [];
    this.#activePointerId = null;
    this.#touchScissorReticlePt = null;
    this.#cachedPreviewRect = null;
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

  bindCanvasPointers(): void {
    const canvas = this.#host.previewCanvas;
    canvas.addEventListener('pointerdown', (e) => {
      this.#cachedPreviewRect = null;
      const foldMode = this.#host.getFoldMode();
      const rawPt = this.clientToWedge(e.clientX, e.clientY, e.pointerType === 'touch');
      const ops = this.#host.getOps();
      if (!this.#host.getUseScissors()) {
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
      if (this.#activePointerId !== null) return;
      this.#activePointerId = e.pointerId;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic test pointers
      }
      this.#activeSnip = [rawPt];
      this.#touchScissorReticlePt = e.pointerType === 'touch' ? rawPt : null;
      this.redrawPreview();
    });

    canvas.addEventListener('pointermove', (e) => {
      if (this.#activePointerId !== e.pointerId || !this.#host.getUseScissors()) return;
      const isTouch = e.pointerType === 'touch';
      const pt = this.clientToWedge(e.clientX, e.clientY, isTouch);
      this.#touchScissorReticlePt = isTouch ? pt : null;
      const last = this.#activeSnip[this.#activeSnip.length - 1];
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 8) {
        this.#activeSnip.push(pt);
        this.#scheduleRedrawPreview();
      } else if (isTouch) {
        this.#scheduleRedrawPreview();
      }
    });

    const finishSnip = (e: PointerEvent) => {
      if (this.#activePointerId !== e.pointerId) return;
      this.#activePointerId = null;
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
    };

    const cancelSnip = (e: PointerEvent) => {
      if (this.#activePointerId !== e.pointerId) return;
      this.#activePointerId = null;
      this.#cachedPreviewRect = null;
      this.#activeSnip = [];
      this.#touchScissorReticlePt = null;
      this.redrawPreview();
    };

    canvas.addEventListener('pointerup', finishSnip);
    canvas.addEventListener('pointercancel', cancelSnip);
    canvas.addEventListener('lostpointercapture', cancelSnip);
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
