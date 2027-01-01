import { solveAnchoredPinchPan } from '../core/viewport-canvas-math';
import type { CanvasStack } from '../render/canvas-stack';

interface PinchAnchorState {
  anchorZoom: number;
  anchorSpan: number;
  anchorLogicalX: number;
  anchorLogicalY: number;
  canvasRect: { left: number; top: number; width: number; height: number };
  displayWidth: number;
  displayHeight: number;
  logicalWidth: number;
  logicalHeight: number;
  maxZoom: number;
  pinchZoomEnabled: boolean;
}

/**
 * Anchored 2-finger pinch-zoom & pan controller (`CANVAS-PAN-01`).
 * Freezes focal logical coordinates & canvas metrics at `gesture_start`, coalesces updates
 * onto 1 rAF per frame with closed-form focal locking (zero drift/hysteresis), and magnetically
 * snaps tiny accidental zooms (`< 1.04x`) back to clean `1.0x` fit on lift.
 */
export class PinchGestureController {
  private anchor: PinchAnchorState | null = null;
  private pendingFrame: { span: number; midX: number; midY: number } | null = null;
  private rafId: number | null = null;

  isActive(): boolean {
    return this.anchor !== null;
  }

  begin(
    stack: CanvasStack,
    canvas: HTMLCanvasElement,
    span: number,
    midX: number,
    midY: number,
    maxZoom: number,
    pinchZoomEnabled: boolean
  ): void {
    this.cancelPendingRaf();
    const dims = stack.getDimensions();
    const rect = canvas.getBoundingClientRect();
    const anchorLogical = stack.clientToLogical(midX, midY);
    this.anchor = {
      anchorZoom: stack.getZoom(),
      anchorSpan: Math.max(24, span),
      anchorLogicalX: anchorLogical.x,
      anchorLogicalY: anchorLogical.y,
      canvasRect: {
        left: rect.left,
        top: rect.top,
        width: Math.max(1, rect.width),
        height: Math.max(1, rect.height),
      },
      displayWidth: canvas.width > 0 ? canvas.width : dims.width,
      displayHeight: canvas.height > 0 ? canvas.height : dims.height,
      logicalWidth: dims.width,
      logicalHeight: dims.height,
      maxZoom: Math.max(1, Math.min(4, maxZoom)),
      pinchZoomEnabled,
    };
    this.pendingFrame = null;
  }

  update(stack: CanvasStack, span: number, midX: number, midY: number): void {
    if (!this.anchor) return;
    this.pendingFrame = { span, midX, midY };
    if (this.rafId !== null) return;
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      this.flush(stack);
    });
  }

  end(stack: CanvasStack): void {
    this.cancelPendingRaf();
    this.flush(stack);
    const z = stack.getZoom();
    if (z > 1 && z < 1.04) {
      stack.setZoom(1, 0, 0);
    }
    this.anchor = null;
    this.pendingFrame = null;
  }

  dispose(): void {
    this.cancelPendingRaf();
    this.anchor = null;
    this.pendingFrame = null;
  }

  private cancelPendingRaf(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  refreshRect(canvas: HTMLCanvasElement | null | undefined): void {
    if (!this.anchor || !canvas) return;
    const r = canvas.getBoundingClientRect();
    if (r.width > 20 && r.height > 20) {
      this.anchor.canvasRect = { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    if (canvas.width > 0 && canvas.height > 0) {
      this.anchor.displayWidth = canvas.width;
      this.anchor.displayHeight = canvas.height;
    }
  }

  private flush(stack: CanvasStack): void {
    if (!this.anchor || !this.pendingFrame) return;
    const { anchor } = this;
    const { span, midX, midY } = this.pendingFrame;
    this.pendingFrame = null;
    const canvas = stack.getDisplayCanvas();
    if (
      canvas &&
      canvas.width > 0 &&
      canvas.height > 0 &&
      (canvas.width !== anchor.displayWidth || canvas.height !== anchor.displayHeight)
    ) {
      this.refreshRect(canvas);
    }

    const nextZoom = anchor.pinchZoomEnabled
      ? Math.max(1, Math.min(anchor.maxZoom, anchor.anchorZoom * (Math.max(24, span) / anchor.anchorSpan)))
      : anchor.anchorZoom;

    const targetDispX = ((midX - anchor.canvasRect.left) / anchor.canvasRect.width) * anchor.displayWidth;
    const targetDispY = ((midY - anchor.canvasRect.top) / anchor.canvasRect.height) * anchor.displayHeight;
    const { panX, panY } = solveAnchoredPinchPan({
      displayWidth: anchor.displayWidth,
      displayHeight: anchor.displayHeight,
      logicalWidth: anchor.logicalWidth,
      logicalHeight: anchor.logicalHeight,
      nextZoom,
      anchorLogicalX: anchor.anchorLogicalX,
      anchorLogicalY: anchor.anchorLogicalY,
      targetDispX,
      targetDispY,
    });
    if (typeof stack.runBatchedRender === 'function') {
      stack.runBatchedRender(() => {
        stack.setZoom(nextZoom, panX, panY);
      });
    } else {
      stack.setZoom(nextZoom, panX, panY);
    }
  }
}
