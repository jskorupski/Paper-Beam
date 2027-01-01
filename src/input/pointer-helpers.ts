import {
  finiteOr,
  normalizeCoalescedTime,
  type PointerSampleMeta,
  quantizePointerSample,
  type SmootherPointerType,
  type StrokeInputSession,
} from '../core/stroke-smoother';
import type {
  BrushEdgeMode,
  BrushToolId,
  QuantizedPoint,
  RainbowSubMode,
  StudioCommand,
  StudioTier,
} from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import type { PinchGestureController } from './pinch-gesture-controller';
import type { MachineAction, PointerSampleInput, TouchStateMachine } from './touch-state-machine';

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
  onStickerDragCancel?: () => void;
  isShapeArmed?: () => boolean;
  isShapeTrailMode?: () => boolean;
  onShapePointerDown?: (pt: { x: number; y: number }) => boolean;
  onShapePointerMove?: (pt: { x: number; y: number }) => void;
  onShapePointerUp?: (pt: { x: number; y: number }) => void;
  onShapePointerCancel?: () => void;
  onStrokeSample: (tool: BrushToolId, velocity: number) => void;
  onBucketFill: (x: number, y: number) => void;
  onEyedropperSample?: (x: number, y: number) => void;
  onStrokeEnd: (cmd: StudioCommand) => void;
  onGestureActiveChange?: (active: boolean) => void;
  onStrokeActiveChange?: (active: boolean) => void;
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

export interface ActiveTouchTakeoverMeta {
  pointerId: number;
  downSample: PointerSampleInput;
  downEvent: PointerEvent;
  lastClientX: number;
  lastClientY: number;
  arcTravel: number;
  downMs: number;
  isTrail?: boolean;
}

export function createTouchTakeoverMeta(
  pointerId: number,
  downSample: PointerSampleInput,
  downEvent: PointerEvent,
  downMs: number,
  opts?: { lastX?: number; lastY?: number; arcTravel?: number; isTrail?: boolean }
): ActiveTouchTakeoverMeta {
  const lastClientX = opts?.lastX ?? downSample.clientX;
  const lastClientY = opts?.lastY ?? downSample.clientY;
  return {
    pointerId,
    downSample,
    downEvent,
    lastClientX,
    lastClientY,
    arcTravel:
      opts?.arcTravel ?? Math.hypot(lastClientX - downSample.clientX, lastClientY - downSample.clientY),
    downMs,
    isTrail: opts?.isTrail,
  };
}

export function updateTakeoverMetaTravel(
  meta: ActiveTouchTakeoverMeta | null,
  pointerId: number,
  clientX: number,
  clientY: number
): void {
  if (!meta || meta.pointerId !== pointerId) return;
  meta.arcTravel += Math.hypot(clientX - meta.lastClientX, clientY - meta.lastClientY);
  meta.lastClientX = clientX;
  meta.lastClientY = clientY;
}

function canTakeoverFreshTouch(
  meta: ActiveTouchTakeoverMeta | null,
  activePointerId: number,
  incomingPointerId: number,
  nowMs: number,
  maxMs: number,
  maxTravelPx: number,
  disallowTrail = false
): meta is ActiveTouchTakeoverMeta {
  if (!meta || meta.pointerId !== activePointerId || incomingPointerId === activePointerId) return false;
  if (disallowTrail && meta.isTrail) return false;
  return nowMs - meta.downMs <= maxMs && meta.arcTravel < maxTravelPx;
}

export function canPromoteDeselectedTouch(
  meta: ActiveTouchTakeoverMeta | null,
  suppressed: ReadonlySet<number>,
  sample: PointerSampleInput,
  allowGesture: boolean,
  isPalm: boolean
): meta is ActiveTouchTakeoverMeta {
  return (
    meta !== null &&
    suppressed.size === 1 &&
    suppressed.has(meta.pointerId) &&
    sample.pointerId !== meta.pointerId &&
    allowGesture &&
    !isPalm &&
    sample.timestampMs - meta.downMs <= 220
  );
}

export function classifyActiveDragDown(params: {
  activeId: number | null;
  meta: ActiveTouchTakeoverMeta | null;
  sample: PointerSampleInput;
  allowGesture: boolean;
  isPalm: boolean;
  maxTravelPx: number;
  disallowTrail?: boolean;
}): 'none' | 'pen-cancel' | 'promote' | 'block' {
  if (params.activeId === null) return 'none';
  if (params.sample.pointerType === 'pen' && params.meta !== null) return 'pen-cancel';
  if (
    params.sample.pointerType === 'touch' &&
    params.allowGesture &&
    !params.isPalm &&
    canTakeoverFreshTouch(
      params.meta,
      params.activeId,
      params.sample.pointerId,
      params.sample.timestampMs,
      220,
      params.maxTravelPx,
      Boolean(params.disallowTrail)
    )
  ) {
    return 'promote';
  }
  return 'block';
}

export interface ActionDispatchHost {
  canvas: HTMLCanvasElement;
  stack: CanvasStack;
  callbacks: PointerControllerCallbacks;
  strokeSession: StrokeInputSession;
  extendBatcher: StrokeExtendBatcher;
  pinchCtrl: PinchGestureController;
  downClientPos: Map<number, { x: number; y: number }>;
  fireTapOnlyTool: (tool: BrushToolId, clientX: number, clientY: number) => void;
  syncToolbarLock: () => void;
}

export function dispatchPointerMachineActions(
  host: ActionDispatchHost,
  actions: readonly MachineAction[],
  e?: PointerEvent,
  params: ActiveBrushParams = host.callbacks.getParams(),
  fallbackNowMs = performance.now()
): void {
  const isTapOnlyTool = params.tool === 'bucket' || params.tool === 'eyedropper';
  const meta = pointerSampleMeta(e);
  for (let idx = 0; idx < actions.length; idx++) {
    const act = actions[idx];
    if (act.type === 'start_stroke') {
      if (isTapOnlyTool) continue;
      const startMs = act.samples[0]?.timestampMs ?? fallbackNowMs;
      const first = act.samples[0];
      if (!first) continue;
      const pType = resolvePointerType(e?.pointerType);
      const raw0 = host.stack.clientToLogical(first.clientX, first.clientY);
      const q0 = host.strokeSession.start(
        act.pointerId,
        pType,
        raw0.x,
        raw0.y,
        startMs,
        first.timestampMs,
        meta
      );
      host.callbacks.onBeforeMarkStart?.();
      host.stack.beginStroke(
        act.pointerId,
        act.slotIndex,
        params.tool,
        params.subMode,
        params.color,
        params.sizePx,
        params.opacity,
        q0,
        params.brushEdge
      );
      if (act.samples.length > 1) {
        const rest = filterStrokeSamples(host.stack, host.strokeSession, act.pointerId, act.samples, 1, e);
        if (rest.length > 0) host.stack.extendStroke(act.pointerId, rest);
      }
      host.callbacks.onStrokeSample(params.tool, 0.4);
    } else if (act.type === 'extend_stroke') {
      if (isTapOnlyTool) continue;
      host.extendBatcher.flush(act.pointerId);
      const nextAct = actions[idx + 1];
      const isEnding = nextAct?.type === 'end_stroke' && nextAct.pointerId === act.pointerId;
      const qPts = filterStrokeSamples(
        host.stack,
        host.strokeSession,
        act.pointerId,
        act.samples,
        0,
        e,
        isEnding
      );
      if (qPts.length > 0) {
        host.stack.extendStroke(act.pointerId, qPts);
        host.callbacks.onStrokeSample(params.tool, 0.7);
      }
    } else if (act.type === 'end_stroke') {
      host.extendBatcher.flush(act.pointerId);
      const hasActiveBrushStroke = host.strokeSession.has(act.pointerId);
      if (isTapOnlyTool && !hasActiveBrushStroke) {
        const down = host.downClientPos.get(act.pointerId);
        host.downClientPos.delete(act.pointerId);
        const upX = act.sample?.clientX ?? e?.clientX ?? down?.x ?? 0;
        const upY = act.sample?.clientY ?? e?.clientY ?? down?.y ?? 0;
        const moved = down ? Math.hypot(upX - down.x, upY - down.y) : Number.POSITIVE_INFINITY;
        if (down !== undefined && (act.commitQuickDot || moved < 20)) {
          host.fireTapOnlyTool(params.tool, upX, upY);
        }
        continue;
      }
      host.downClientPos.delete(act.pointerId);
      if (act.commitQuickDot && act.sample) {
        const raw0 = host.stack.clientToLogical(act.sample.clientX, act.sample.clientY);
        const q0 = quantizePointerSample(raw0.x, raw0.y, meta.pressure, meta.tiltX, meta.tiltY, 0);
        host.callbacks.onBeforeMarkStart?.();
        host.stack.beginStroke(
          act.pointerId,
          act.slotIndex ?? 0,
          params.tool,
          params.subMode,
          params.color,
          params.sizePx,
          params.opacity,
          q0,
          params.brushEdge
        );
        host.callbacks.onStrokeSample(params.tool, 0.5);
      } else {
        const qTail = host.strokeSession.finishTail(act.pointerId, fallbackNowMs, meta);
        if (qTail) host.stack.extendStroke(act.pointerId, [qTail]);
      }
      host.strokeSession.delete(act.pointerId);
      const cmd = host.stack.endStroke(act.pointerId, params.tier);
      if (cmd) host.callbacks.onStrokeEnd(cmd);
    } else if (act.type === 'cancel_stroke') {
      host.extendBatcher.delete(act.pointerId);
      host.strokeSession.delete(act.pointerId);
      host.downClientPos.delete(act.pointerId);
      host.stack.cancelStroke(act.pointerId);
    } else if (act.type === 'gesture_start') {
      host.downClientPos.clear();
      host.extendBatcher.flush();
      host.pinchCtrl.begin(
        host.stack,
        host.canvas,
        act.span,
        act.midX,
        act.midY,
        params.maxPinchZoom ?? 4,
        params.pinchZoomEnabled
      );
      host.callbacks.onGestureActiveChange?.(true);
    } else if (act.type === 'gesture_update') {
      host.extendBatcher.flush();
      host.pinchCtrl.update(host.stack, act.span, act.midX, act.midY);
    } else if (act.type === 'gesture_end') {
      host.pinchCtrl.end(host.stack);
      host.callbacks.onGestureActiveChange?.(false);
    }
  }
  host.syncToolbarLock();
}

export interface CoalescedMoveHost {
  machine: TouchStateMachine;
  stack: CanvasStack;
  strokeSession: StrokeInputSession;
  extendBatcher: StrokeExtendBatcher;
  downClientPos: Map<number, { x: number; y: number }>;
  viewportWidth?: number;
  viewportHeight?: number;
  ownsPointer: (pointerId: number) => boolean;
  recordLastClientPos: (pointerId: number, x: number, y: number) => void;
  dispatchActions: (
    actions: readonly MachineAction[],
    e?: PointerEvent,
    params?: ActiveBrushParams,
    fallbackNowMs?: number
  ) => void;
  syncToolbarLock: () => void;
}

export function processCoalescedPointerMove(
  host: CoalescedMoveHost,
  e: PointerEvent,
  params: ActiveBrushParams,
  moveNowMs: number
): void {
  const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
  const list = events.length > 0 ? events : [e];
  const allowTwoFingerPan = params.allowTwoFingerPan ?? host.stack.getZoom() > 1;
  const isTapOnlyTool = params.tool === 'bucket' || params.tool === 'eyedropper';

  let batchedPoints: QuantizedPoint[] | null = null;
  let lastGesture: Extract<MachineAction, { type: 'gesture_update' }> | null = null;

  const queueAndScheduleExtend = () => {
    if (!batchedPoints || batchedPoints.length === 0) return;
    host.extendBatcher.queue(e.pointerId, batchedPoints, params.tool);
    batchedPoints = null;
    host.extendBatcher.schedule();
  };

  const flushBatchedExtendNow = () => {
    host.extendBatcher.queue(e.pointerId, batchedPoints, params.tool);
    batchedPoints = null;
    host.extendBatcher.flush(e.pointerId);
  };

  const flushBatchedGesture = () => {
    if (!lastGesture) return;
    const act = lastGesture;
    lastGesture = null;
    host.extendBatcher.flush();
    host.dispatchActions([act], e, params);
  };

  for (let i = 0; i < list.length; i++) {
    const cev = list[i];
    const pType = resolvePointerType(cev.pointerType || e.pointerType);
    const sampleX = finiteOr(cev.clientX, e.clientX);
    const sampleY = finiteOr(cev.clientY, e.clientY);
    if (host.ownsPointer(e.pointerId)) {
      host.recordLastClientPos(e.pointerId, sampleX, sampleY);
    }
    const sampleW = finiteOr(cev.width, finiteOr(e.width));
    const sampleH = finiteOr(cev.height, finiteOr(e.height));
    const sampleTs = normalizeCoalescedTime(cev.timeStamp, e.timeStamp, moveNowMs, i, list.length);
    if (pType === 'pen') {
      host.machine.refreshPenActivity(sampleTs);
    }
    const actions = host.machine.handleMove(
      buildPointerSampleInput(
        e.pointerId,
        pType,
        sampleX,
        sampleY,
        sampleW,
        sampleH,
        sampleTs,
        host.viewportWidth,
        host.viewportHeight
      ),
      { pinchZoomEnabled: params.pinchZoomEnabled, allowTwoFingerPan }
    );
    if (host.machine.isPalmRejected(e.pointerId)) {
      host.downClientPos.delete(e.pointerId);
    }
    for (let a = 0; a < actions.length; a++) {
      const act = actions[a];
      if (act.type === 'extend_stroke' && act.pointerId === e.pointerId) {
        if (isTapOnlyTool) continue;
        flushBatchedGesture();
        if (!batchedPoints) batchedPoints = [];
        const filtered = filterStrokeSamples(
          host.stack,
          host.strokeSession,
          act.pointerId,
          act.samples,
          0,
          cev
        );
        if (filtered.length > 0) batchedPoints.push(...filtered);
      } else if (act.type === 'gesture_update') {
        flushBatchedExtendNow();
        lastGesture = act;
      } else if (act.type !== 'none') {
        flushBatchedExtendNow();
        flushBatchedGesture();
        host.dispatchActions([act], cev, params, sampleTs);
      }
    }
  }
  queueAndScheduleExtend();
  flushBatchedGesture();
  host.syncToolbarLock();
}

export function resolvePointerType(rawType: string | undefined): SmootherPointerType {
  return rawType === 'pen' || rawType === 'mouse' ? rawType : 'touch';
}

function pointerSampleMeta(e: PointerEvent | undefined): PointerSampleMeta {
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
  timestampMs: number,
  viewportWidth = window.innerWidth,
  viewportHeight = window.innerHeight
): PointerSampleInput {
  return {
    pointerId,
    pointerType,
    clientX,
    clientY,
    width,
    height,
    timestampMs,
    viewportWidth,
    viewportHeight,
  };
}

function filterStrokeSamples(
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
