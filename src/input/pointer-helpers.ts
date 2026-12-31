import type { PointerSampleMeta, SmootherPointerType, StrokeInputSession } from '../core/stroke-smoother';
import type {
  BrushEdgeMode,
  BrushToolId,
  QuantizedPoint,
  RainbowSubMode,
  StudioCommand,
  StudioTier,
} from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import type { PointerSampleInput } from './touch-state-machine';

export const STICKER_TAP_SLOP_PX = 10;
export const STICKER_HOLD_DRAG_MS = 280;
export const SHAPE_PINCH_BUFFER_MS = 44;
export const SHAPE_PINCH_MOVE_PX = 9;

export interface ActiveBrushParams {
  tier: StudioTier;
  tool: BrushToolId;
  subMode: RainbowSubMode;
  color: string;
  sizePx: number;
  opacity: number;
  brushEdge?: BrushEdgeMode;
  pinchZoomEnabled: boolean;
  allowTwoFingerPan?: boolean;
  maxPinchZoom?: number;
}

export interface PointerControllerCallbacks {
  getParams: () => ActiveBrushParams;
  onFirstPointerDown: () => void;
  onBeforeMarkStart?: () => void;
  shouldSuppressCanvasTap?: () => boolean;
  onTrySelectOrDragStickerDown?: (
    pt: { x: number; y: number },
    displayScale: number
  ) => 'handled' | 'deselected' | { kind: 'candidate'; stickerId: string } | boolean;
  onCommitStickerCandidate?: (stickerId: string, pt: { x: number; y: number }, beginDrag: boolean) => boolean;
  onStickerDragMove?: (pt: { x: number; y: number }) => void;
  onStickerDragEnd?: () => void;
  onShapePointerDown?: (pt: { x: number; y: number }) => boolean;
  onShapePointerMove?: (pt: { x: number; y: number }) => void;
  onShapePointerUp?: (pt: { x: number; y: number }) => void;
  onShapePointerCancel?: () => void;
  onStrokeSample: (tool: BrushToolId, velocity: number) => void;
  onBucketFill: (x: number, y: number) => void;
  onEyedropperSample?: (x: number, y: number) => void;
  onStrokeEnd: (cmd: StudioCommand) => void;
  onGestureActiveChange?: (active: boolean) => void;
}

export interface PendingStickerCandidate {
  pointerId: number;
  stickerId: string;
  downSample: PointerSampleInput;
  downEvent: PointerEvent;
  downClientX: number;
  downClientY: number;
  timerId: number;
}

export interface PendingShapeCandidate {
  pointerId: number;
  downSample: PointerSampleInput;
  downEvent: PointerEvent;
  downClientX: number;
  downClientY: number;
  downMs: number;
  timerId: number;
}

export function resolvePointerType(rawType: string | undefined): SmootherPointerType {
  return rawType === 'pen' || rawType === 'mouse' ? rawType : 'touch';
}

export function pointerSampleMeta(e: PointerEvent | undefined): PointerSampleMeta {
  return {
    pressure: e && Number.isFinite(e.pressure) && e.pressure > 0 ? e.pressure : 0.5,
    tiltX: e && Number.isFinite(e.tiltX) ? e.tiltX : 0,
    tiltY: e && Number.isFinite(e.tiltY) ? e.tiltY : 0,
  };
}

export function buildPointerSampleInput(
  pointerId: number,
  pointerType: SmootherPointerType,
  clientX: number,
  clientY: number,
  width: number,
  height: number,
  timestampMs: number
): PointerSampleInput {
  return {
    pointerId,
    pointerType,
    clientX,
    clientY,
    width,
    height,
    timestampMs,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
  };
}

export function filterStrokeSamples(
  stack: CanvasStack,
  strokeSession: StrokeInputSession,
  pointerId: number,
  samples: readonly { clientX: number; clientY: number; timestampMs: number }[],
  startIdx: number,
  e: PointerEvent | undefined,
  finishLast = false
): QuantizedPoint[] {
  const meta = pointerSampleMeta(e);
  const out: QuantizedPoint[] = [];
  for (let s = startIdx; s < samples.length; s++) {
    const smp = samples[s];
    const raw = stack.clientToLogical(smp.clientX, smp.clientY);
    const qp = strokeSession.filter(
      pointerId,
      raw.x,
      raw.y,
      smp.timestampMs,
      meta,
      finishLast && s === samples.length - 1
    );
    if (qp) out.push(qp);
  }
  return out;
}

/** Coalesces active stroke extensions per animation frame with clean per-pointer flush on end/cancel. */
export class StrokeExtendBatcher {
  private readonly pending = new Map<number, { points: QuantizedPoint[]; tool: BrushToolId }>();
  private rafId: number | null = null;
  private readonly stack: CanvasStack;
  private readonly onSample: (tool: BrushToolId, velocity: number) => void;

  constructor(stack: CanvasStack, onSample: (tool: BrushToolId, velocity: number) => void) {
    this.stack = stack;
    this.onSample = onSample;
  }

  queue(pointerId: number, points: QuantizedPoint[] | null, tool: BrushToolId): void {
    if (!points || points.length === 0) return;
    const existing = this.pending.get(pointerId);
    if (existing) {
      existing.points.push(...points);
      existing.tool = tool;
    } else {
      this.pending.set(pointerId, { points, tool });
    }
  }

  schedule(): void {
    if (this.rafId !== null) return;
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      this.flush();
    });
  }

  flush(onlyPointerId?: number): void {
    if (onlyPointerId === undefined) {
      if (this.rafId !== null) {
        window.cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.pending.size === 0) return;
      const runBatch = () => {
        for (const [pid, item] of this.pending.entries()) {
          this.pending.delete(pid);
          this.stack.extendStroke(pid, item.points);
          this.onSample(item.tool, 0.7);
        }
      };
      if (typeof this.stack.runBatchedRender === 'function') {
        this.stack.runBatchedRender(runBatch);
      } else {
        runBatch();
        this.stack.flushRenderIfDirty();
      }
      return;
    }
    const item = this.pending.get(onlyPointerId);
    if (!item) return;
    this.pending.delete(onlyPointerId);
    this.stack.extendStroke(onlyPointerId, item.points);
    this.onSample(item.tool, 0.7);
  }

  delete(pointerId: number): void {
    this.pending.delete(pointerId);
  }

  dispose(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.pending.clear();
  }
}
