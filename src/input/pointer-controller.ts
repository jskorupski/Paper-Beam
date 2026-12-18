import {
  finiteOr,
  normalizeCoalescedTime,
  type PointerSampleMeta,
  quantizePointerSample,
  type SmootherPointerType,
  StrokeInputSession,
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
import { PinchGestureController } from './pinch-gesture-controller';
import { type MachineAction, type PointerSampleInput, TouchStateMachine } from './touch-state-machine';
import { attachCanvasEdgeDefense } from './viewport-guard';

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

const STICKER_TAP_SLOP_PX = 10;
const STICKER_HOLD_DRAG_MS = 280;

interface PendingStickerCandidate {
  pointerId: number;
  stickerId: string;
  downSample: PointerSampleInput;
  downEvent: PointerEvent;
  downClientX: number;
  downClientY: number;
  timerId: number;
}

function pointerSampleMeta(e: PointerEvent | undefined): PointerSampleMeta {
  return {
    pressure: e && Number.isFinite(e.pressure) && e.pressure > 0 ? e.pressure : 0.5,
    tiltX: e && Number.isFinite(e.tiltX) ? e.tiltX : 0,
    tiltY: e && Number.isFinite(e.tiltY) ? e.tiltY : 0,
  };
}

/**
 * Bridges DOM PointerEvents on `#studio-canvas` with `TouchStateMachine`,
 * Active-Stroke Toolbar Lock, `#canvas-stage`-scoped Safari edge defense,
 * and Android 0ms post-stroke `TapSuppressionController` button activation.
 */
export class PointerController {
  readonly machine = new TouchStateMachine();
  private canvas: HTMLCanvasElement;
  private stage: HTMLElement;
  private shell: HTMLElement;
  private stack: CanvasStack;
  private callbacks: PointerControllerCallbacks;
  private downClientPos = new Map<number, { x: number; y: number }>();
  private lastClientPos = new Map<number, { x: number; y: number }>();
  private listenerAbort = new AbortController();
  private lastStrokeActive = false;
  private activeStickerDragPointerId: number | null = null;
  private activeShapePointerId: number | null = null;
  private pendingStickerCandidate: PendingStickerCandidate | null = null;
  private pendingExtendByPointer = new Map<number, { points: QuantizedPoint[]; tool: BrushToolId }>();
  private strokeSession = new StrokeInputSession();
  private extendRafId: number | null = null;
  private pinchCtrl = new PinchGestureController();

  private flushPendingExtends(onlyPointerId?: number): void {
    if (onlyPointerId === undefined) {
      if (this.extendRafId !== null) {
        window.cancelAnimationFrame(this.extendRafId);
        this.extendRafId = null;
      }
      if (this.pendingExtendByPointer.size === 0) return;
      const runBatch = () => {
        for (const [pid, pending] of this.pendingExtendByPointer.entries()) {
          this.pendingExtendByPointer.delete(pid);
          this.stack.extendStroke(pid, pending.points);
          this.callbacks.onStrokeSample(pending.tool, 0.7);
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
    const pending = this.pendingExtendByPointer.get(onlyPointerId);
    if (!pending) return;
    this.pendingExtendByPointer.delete(onlyPointerId);
    this.stack.extendStroke(onlyPointerId, pending.points);
    this.callbacks.onStrokeSample(pending.tool, 0.7);
  }

  private queueExtendPoints(pointerId: number, points: QuantizedPoint[] | null, tool: BrushToolId): void {
    if (!points || points.length === 0) return;
    const existing = this.pendingExtendByPointer.get(pointerId);
    if (existing) {
      existing.points.push(...points);
      existing.tool = tool;
    } else {
      this.pendingExtendByPointer.set(pointerId, { points, tool });
    }
  }

  private scheduleExtendFlush(): void {
    if (this.extendRafId !== null) return;
    this.extendRafId = window.requestAnimationFrame(() => {
      this.extendRafId = null;
      this.flushPendingExtends();
    });
  }

  private clearPendingStickerCandidate(): PendingStickerCandidate | null {
    const pending = this.pendingStickerCandidate;
    if (pending) {
      window.clearTimeout(pending.timerId);
      this.pendingStickerCandidate = null;
      this.syncToolbarLock();
    }
    return pending;
  }

  private getDisplayCssScale(): number {
    const dims = this.stack.getDimensions();
    const sheetRect = this.stack.getSheetClientRect();
    return Math.max(0.1, sheetRect.width / Math.max(1, dims.width));
  }

  constructor(
    canvas: HTMLCanvasElement,
    stage: HTMLElement,
    shell: HTMLElement,
    stack: CanvasStack,
    callbacks: PointerControllerCallbacks
  ) {
    this.canvas = canvas;
    this.stage = stage;
    this.shell = shell;
    this.stack = stack;
    this.callbacks = callbacks;
    this.attachListeners();
  }

  dispose(): void {
    this.listenerAbort.abort();
    this.clearPendingStickerCandidate();
    this.pinchCtrl.dispose();
    if (this.extendRafId !== null) {
      window.cancelAnimationFrame(this.extendRafId);
      this.extendRafId = null;
    }
    this.pendingExtendByPointer.clear();
    this.strokeSession.clear();
    this.downClientPos.clear();
    this.lastClientPos.clear();
  }

  private filterSamples(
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
      const raw = this.stack.clientToLogical(smp.clientX, smp.clientY);
      const qp = this.strokeSession.filter(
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

  private capturePointer(pointerId: number): void {
    try {
      this.canvas.setPointerCapture(pointerId);
    } catch {
      // Ignore synthetic test pointers
    }
  }

  private buildSampleInput(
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

  private syncToolbarLock(): void {
    const next =
      this.machine.hasActiveDrawings() ||
      this.pinchCtrl.isActive() ||
      this.activeShapePointerId !== null ||
      this.activeStickerDragPointerId !== null ||
      this.pendingStickerCandidate !== null;
    if (next === this.lastStrokeActive) return;
    this.lastStrokeActive = next;
    this.shell.dataset.strokeActive = next ? 'true' : 'false';
  }

  private isInsidePaperBounds(pt: { x: number; y: number }): boolean {
    const dims = this.stack.getDimensions();
    return pt.x >= 0 && pt.x <= dims.width && pt.y >= 0 && pt.y <= dims.height;
  }

  private fireTapOnlyTool(tool: BrushToolId, clientX: number, clientY: number): void {
    const pt = this.stack.clientToLogical(clientX, clientY);
    if (tool === 'bucket') {
      if (this.isInsidePaperBounds(pt)) this.callbacks.onBucketFill(pt.x, pt.y);
    } else {
      this.callbacks.onEyedropperSample?.(pt.x, pt.y);
    }
  }

  private ownsPointer(pointerId: number): boolean {
    return (
      this.machine.hasPointer(pointerId) ||
      this.strokeSession.has(pointerId) ||
      this.activeStickerDragPointerId === pointerId ||
      this.activeShapePointerId === pointerId ||
      this.pendingStickerCandidate?.pointerId === pointerId
    );
  }

  private dispatchActions(
    actions: readonly MachineAction[],
    e?: PointerEvent,
    params: ActiveBrushParams = this.callbacks.getParams(),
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
        const pType: SmootherPointerType =
          e?.pointerType === 'pen' || e?.pointerType === 'mouse' ? e.pointerType : 'touch';
        const raw0 = this.stack.clientToLogical(first.clientX, first.clientY);
        const q0 = this.strokeSession.start(
          act.pointerId,
          pType,
          raw0.x,
          raw0.y,
          startMs,
          first.timestampMs,
          meta
        );
        this.callbacks.onBeforeMarkStart?.();
        this.stack.beginStroke(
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
          const rest = this.filterSamples(act.pointerId, act.samples, 1, e);
          if (rest.length > 0) this.stack.extendStroke(act.pointerId, rest);
        }
        this.callbacks.onStrokeSample(params.tool, 0.4);
      } else if (act.type === 'extend_stroke') {
        if (isTapOnlyTool) continue;
        this.flushPendingExtends(act.pointerId);
        const nextAct = actions[idx + 1];
        const isEnding = nextAct?.type === 'end_stroke' && nextAct.pointerId === act.pointerId;
        const qPts = this.filterSamples(act.pointerId, act.samples, 0, e, isEnding);
        if (qPts.length > 0) {
          this.stack.extendStroke(act.pointerId, qPts);
          this.callbacks.onStrokeSample(params.tool, 0.7);
        }
      } else if (act.type === 'end_stroke') {
        this.flushPendingExtends(act.pointerId);
        const hasActiveBrushStroke = this.strokeSession.has(act.pointerId);
        if (isTapOnlyTool && !hasActiveBrushStroke) {
          const down = this.downClientPos.get(act.pointerId);
          this.downClientPos.delete(act.pointerId);
          const upX = act.sample?.clientX ?? e?.clientX ?? down?.x ?? 0;
          const upY = act.sample?.clientY ?? e?.clientY ?? down?.y ?? 0;
          const moved = down ? Math.hypot(upX - down.x, upY - down.y) : 0;
          if (act.commitQuickDot || moved < 20) {
            this.fireTapOnlyTool(params.tool, upX, upY);
          }
          continue;
        }
        this.downClientPos.delete(act.pointerId);
        if (act.commitQuickDot && act.sample) {
          const raw0 = this.stack.clientToLogical(act.sample.clientX, act.sample.clientY);
          const q0 = quantizePointerSample(raw0.x, raw0.y, meta.pressure, meta.tiltX, meta.tiltY, 0);
          this.callbacks.onBeforeMarkStart?.();
          this.stack.beginStroke(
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
          this.callbacks.onStrokeSample(params.tool, 0.5);
        } else {
          const qTail = this.strokeSession.finishTail(act.pointerId, fallbackNowMs, meta);
          if (qTail) this.stack.extendStroke(act.pointerId, [qTail]);
        }
        this.strokeSession.delete(act.pointerId);
        const cmd = this.stack.endStroke(act.pointerId, params.tier);
        if (cmd) this.callbacks.onStrokeEnd(cmd);
      } else if (act.type === 'cancel_stroke') {
        this.pendingExtendByPointer.delete(act.pointerId);
        this.strokeSession.delete(act.pointerId);
        this.downClientPos.delete(act.pointerId);
        this.stack.cancelStroke(act.pointerId);
      } else if (act.type === 'gesture_start') {
        this.flushPendingExtends();
        this.pinchCtrl.begin(
          this.stack,
          this.canvas,
          act.span,
          act.midX,
          act.midY,
          params.maxPinchZoom ?? 4,
          params.pinchZoomEnabled
        );
        this.callbacks.onGestureActiveChange?.(true);
      } else if (act.type === 'gesture_update') {
        this.flushPendingExtends();
        this.pinchCtrl.update(this.stack, act.span, act.midX, act.midY);
      } else if (act.type === 'gesture_end') {
        this.pinchCtrl.end(this.stack);
        this.callbacks.onGestureActiveChange?.(false);
      }
    }
    this.syncToolbarLock();
  }

  private attachListeners(): void {
    const signal = this.listenerAbort.signal;
    const onEnd = (e: PointerEvent, overrideClientPos?: { x: number; y: number }) => {
      if (!this.ownsPointer(e.pointerId)) return;
      const clientX =
        overrideClientPos?.x ??
        (Number.isFinite(e.clientX) ? e.clientX : (this.lastClientPos.get(e.pointerId)?.x ?? 0));
      const clientY =
        overrideClientPos?.y ??
        (Number.isFinite(e.clientY) ? e.clientY : (this.lastClientPos.get(e.pointerId)?.y ?? 0));
      this.lastClientPos.delete(e.pointerId);
      if (this.pendingStickerCandidate && this.pendingStickerCandidate.pointerId === e.pointerId) {
        const pending = this.clearPendingStickerCandidate();
        if (pending) {
          const pt = this.stack.clientToLogical(clientX, clientY);
          this.callbacks.onCommitStickerCandidate?.(pending.stickerId, pt, false);
        }
        this.syncToolbarLock();
        return;
      }
      if (this.activeStickerDragPointerId === e.pointerId) {
        this.activeStickerDragPointerId = null;
        this.callbacks.onStickerDragEnd?.();
        this.syncToolbarLock();
        return;
      }
      if (this.activeShapePointerId === e.pointerId) {
        this.activeShapePointerId = null;
        const pt = this.stack.clientToLogical(clientX, clientY);
        this.callbacks.onShapePointerUp?.(pt);
        this.syncToolbarLock();
        return;
      }
      const pType = e.pointerType === 'pen' || e.pointerType === 'mouse' ? e.pointerType : 'touch';
      const nowMs = performance.now();
      const w = Number.isFinite(e.width) ? e.width : 0;
      const h = Number.isFinite(e.height) ? e.height : 0;
      const actions = this.machine.handleUp(
        this.buildSampleInput(e.pointerId, pType, clientX, clientY, w, h, nowMs)
      );
      this.dispatchActions(actions, e, this.callbacks.getParams(), nowMs);
    };

    attachCanvasEdgeDefense(this.stage, this.canvas, signal);

    this.canvas.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button > 0 && e.pointerType === 'mouse') return;
        if (this.activeShapePointerId !== null || this.activeStickerDragPointerId !== null) return;
        const suppressTap = this.callbacks.shouldSuppressCanvasTap?.() ?? false;
        this.callbacks.onFirstPointerDown();
        if (suppressTap) return;

        const nowMs = performance.now();
        if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
          this.lastClientPos.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }
        const params = this.callbacks.getParams();
        const pType = e.pointerType === 'pen' || e.pointerType === 'mouse' ? e.pointerType : 'touch';
        const sampleInput = this.buildSampleInput(
          e.pointerId,
          pType,
          e.clientX,
          e.clientY,
          Number.isFinite(e.width) ? e.width : 0,
          Number.isFinite(e.height) ? e.height : 0,
          nowMs
        );

        let promotedPendingCandidate = false;
        if (
          this.pendingStickerCandidate &&
          e.pointerId !== this.pendingStickerCandidate.pointerId &&
          !this.machine.isPalmInput(sampleInput)
        ) {
          const pending = this.clearPendingStickerCandidate();
          if (pending) {
            promotedPendingCandidate = true;
            if (params.tool === 'bucket' || params.tool === 'eyedropper') {
              this.downClientPos.set(pending.pointerId, { x: pending.downClientX, y: pending.downClientY });
            }
            const prevActs = this.machine.handleDown(pending.downSample, {
              pinchZoomEnabled: params.pinchZoomEnabled,
              allowTwoFingerPan: params.allowTwoFingerPan ?? this.stack.getZoom() > 1,
            });
            this.dispatchActions(prevActs, pending.downEvent);
          }
        }

        if (
          !promotedPendingCandidate &&
          !this.machine.isPalmInput(sampleInput) &&
          !this.machine.hasActiveTouchOrGesture() &&
          this.activeShapePointerId === null
        ) {
          const pt = this.stack.clientToLogical(e.clientX, e.clientY);
          if (this.callbacks.onShapePointerDown?.(pt)) {
            this.activeShapePointerId = e.pointerId;
            this.syncToolbarLock();
            this.capturePointer(e.pointerId);
            return;
          }
        }

        if (
          !promotedPendingCandidate &&
          this.stack.stickers.getInstances().length > 0 &&
          !this.machine.isPalmInput(sampleInput) &&
          !this.machine.hasActiveTouchOrGesture() &&
          this.activeStickerDragPointerId === null &&
          this.pendingStickerCandidate === null
        ) {
          const pt = this.stack.clientToLogical(e.clientX, e.clientY);
          const stickerResult = this.callbacks.onTrySelectOrDragStickerDown?.(pt, this.getDisplayCssScale());
          if (stickerResult === 'deselected') return;
          if (stickerResult && typeof stickerResult === 'object' && stickerResult.kind === 'candidate') {
            const timerId = window.setTimeout(() => {
              const current = this.pendingStickerCandidate;
              if (!current || current.pointerId !== e.pointerId) return;
              this.pendingStickerCandidate = null;
              const logicalPt = this.stack.clientToLogical(current.downClientX, current.downClientY);
              if (this.callbacks.onCommitStickerCandidate?.(current.stickerId, logicalPt, true)) {
                this.activeStickerDragPointerId = e.pointerId;
              }
              this.syncToolbarLock();
            }, STICKER_HOLD_DRAG_MS);
            this.pendingStickerCandidate = {
              pointerId: e.pointerId,
              stickerId: stickerResult.stickerId,
              downSample: sampleInput,
              downEvent: e,
              downClientX: e.clientX,
              downClientY: e.clientY,
              timerId,
            };
            this.syncToolbarLock();
            this.capturePointer(e.pointerId);
            return;
          }
          if (stickerResult === 'handled' || stickerResult === true) {
            this.activeStickerDragPointerId = e.pointerId;
            this.syncToolbarLock();
            this.capturePointer(e.pointerId);
            return;
          }
        }

        if (params.tool === 'bucket' || params.tool === 'eyedropper') {
          if (pType === 'pen') {
            const penActs = this.machine.recordPenActivity(nowMs);
            if (penActs.length > 0) this.dispatchActions(penActs, e, params, nowMs);
            this.fireTapOnlyTool(params.tool, e.clientX, e.clientY);
            return;
          }
          if (this.machine.isPalmInput(sampleInput)) return;
          if (pType === 'mouse') {
            if (this.machine.hasActiveTouchOrGesture()) return;
            this.fireTapOnlyTool(params.tool, e.clientX, e.clientY);
            return;
          }
          if (!promotedPendingCandidate && !this.machine.hasActiveTouchOrGesture()) {
            this.downClientPos.set(e.pointerId, { x: e.clientX, y: e.clientY });
          }
        }

        this.capturePointer(e.pointerId);
        const actions = this.machine.handleDown(sampleInput, {
          pinchZoomEnabled: params.pinchZoomEnabled,
          allowTwoFingerPan: params.allowTwoFingerPan ?? this.stack.getZoom() > 1,
        });
        this.dispatchActions(actions, e, params, nowMs);
      },
      { signal }
    );

    this.canvas.addEventListener(
      'pointermove',
      (e) => {
        if (e.buttons === 0 && e.pointerType === 'mouse') {
          if (this.ownsPointer(e.pointerId)) onEnd(e);
          return;
        }
        if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
          this.lastClientPos.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }
        const moveNowMs = performance.now();
        if (this.activeStickerDragPointerId === e.pointerId) {
          const pt = this.stack.clientToLogical(e.clientX, e.clientY);
          this.callbacks.onStickerDragMove?.(pt);
          return;
        }
        if (this.activeShapePointerId === e.pointerId) {
          const pt = this.stack.clientToLogical(e.clientX, e.clientY);
          this.callbacks.onShapePointerMove?.(pt);
          return;
        }
        const params = this.callbacks.getParams();
        if (this.pendingStickerCandidate && this.pendingStickerCandidate.pointerId === e.pointerId) {
          const dist = Math.hypot(
            e.clientX - this.pendingStickerCandidate.downClientX,
            e.clientY - this.pendingStickerCandidate.downClientY
          );
          if (dist < STICKER_TAP_SLOP_PX) {
            return;
          }
          const pending = this.clearPendingStickerCandidate();
          if (!pending || params.tool === 'bucket' || params.tool === 'eyedropper') {
            return;
          }
          const downActs = this.machine.handleDown(pending.downSample, {
            pinchZoomEnabled: params.pinchZoomEnabled,
            allowTwoFingerPan: params.allowTwoFingerPan ?? this.stack.getZoom() > 1,
          });
          this.dispatchActions(downActs, pending.downEvent, params);
        }

        const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
        const list = events.length > 0 ? events : [e];
        const allowTwoFingerPan = params.allowTwoFingerPan ?? this.stack.getZoom() > 1;
        const isTapOnlyTool = params.tool === 'bucket' || params.tool === 'eyedropper';

        let batchedPoints: QuantizedPoint[] | null = null;
        let lastGesture: Extract<MachineAction, { type: 'gesture_update' }> | null = null;

        const queueAndScheduleExtend = () => {
          if (!batchedPoints || batchedPoints.length === 0) return;
          this.queueExtendPoints(e.pointerId, batchedPoints, params.tool);
          batchedPoints = null;
          this.scheduleExtendFlush();
        };

        const flushBatchedExtendNow = () => {
          this.queueExtendPoints(e.pointerId, batchedPoints, params.tool);
          batchedPoints = null;
          this.flushPendingExtends(e.pointerId);
        };

        const flushBatchedGesture = () => {
          if (!lastGesture) return;
          const act = lastGesture;
          lastGesture = null;
          this.flushPendingExtends();
          this.dispatchActions([act], e, params);
        };

        for (let i = 0; i < list.length; i++) {
          const cev = list[i];
          const rawType = cev.pointerType || e.pointerType;
          const pType = rawType === 'pen' || rawType === 'mouse' ? rawType : 'touch';
          const sampleX = finiteOr(cev.clientX, e.clientX);
          const sampleY = finiteOr(cev.clientY, e.clientY);
          if (Number.isFinite(sampleX) && Number.isFinite(sampleY)) {
            this.lastClientPos.set(e.pointerId, { x: sampleX, y: sampleY });
          }
          const sampleW = finiteOr(cev.width, finiteOr(e.width));
          const sampleH = finiteOr(cev.height, finiteOr(e.height));
          const sampleTs = normalizeCoalescedTime(cev.timeStamp, e.timeStamp, moveNowMs);
          const actions = this.machine.handleMove(
            this.buildSampleInput(e.pointerId, pType, sampleX, sampleY, sampleW, sampleH, sampleTs),
            { pinchZoomEnabled: params.pinchZoomEnabled, allowTwoFingerPan }
          );
          for (let a = 0; a < actions.length; a++) {
            const act = actions[a];
            if (act.type === 'extend_stroke' && act.pointerId === e.pointerId) {
              if (isTapOnlyTool) continue;
              flushBatchedGesture();
              if (!batchedPoints) batchedPoints = [];
              const filtered = this.filterSamples(act.pointerId, act.samples, 0, cev);
              if (filtered.length > 0) batchedPoints.push(...filtered);
            } else if (act.type === 'gesture_update') {
              flushBatchedExtendNow();
              lastGesture = act;
            } else if (act.type !== 'none') {
              flushBatchedExtendNow();
              flushBatchedGesture();
              this.dispatchActions([act], cev, params, sampleTs);
            }
          }
        }
        queueAndScheduleExtend();
        flushBatchedGesture();
        this.syncToolbarLock();
      },
      { signal }
    );

    const cancelPointer = (pointerId: number, e?: PointerEvent) => {
      this.lastClientPos.delete(pointerId);
      if (this.pendingStickerCandidate && this.pendingStickerCandidate.pointerId === pointerId) {
        this.downClientPos.delete(pointerId);
        this.clearPendingStickerCandidate();
        return;
      }
      if (this.activeStickerDragPointerId === pointerId) {
        this.downClientPos.delete(pointerId);
        this.activeStickerDragPointerId = null;
        this.callbacks.onStickerDragEnd?.();
        this.syncToolbarLock();
        return;
      }
      if (this.activeShapePointerId === pointerId) {
        this.downClientPos.delete(pointerId);
        this.activeShapePointerId = null;
        this.callbacks.onShapePointerCancel?.();
        this.syncToolbarLock();
        return;
      }
      this.flushPendingExtends(pointerId);
      const nowMs = performance.now();
      const params = this.callbacks.getParams();
      const isTapOnlyTool = params.tool === 'bucket' || params.tool === 'eyedropper';
      const actions = this.machine.handleCancel(pointerId, {
        commitIfEstablished: !isTapOnlyTool,
        nowMs,
      });
      this.dispatchActions(actions, e, params, nowMs);
      this.downClientPos.delete(pointerId);
      this.syncToolbarLock();
    };

    const resetAllActive = () => {
      this.flushPendingExtends();
      this.clearPendingStickerCandidate();
      if (this.activeStickerDragPointerId !== null) {
        this.activeStickerDragPointerId = null;
        this.callbacks.onStickerDragEnd?.();
      }
      if (this.activeShapePointerId !== null) {
        this.activeShapePointerId = null;
        this.callbacks.onShapePointerCancel?.();
      }
      const params = this.callbacks.getParams();
      for (const pointerId of Array.from(this.strokeSession.keys())) {
        const cmd = this.stack.endStroke(pointerId, params.tier);
        if (cmd) this.callbacks.onStrokeEnd(cmd);
      }
      this.strokeSession.clear();
      this.downClientPos.clear();
      this.lastClientPos.clear();
      if (this.pinchCtrl.isActive()) {
        this.pinchCtrl.end(this.stack);
        this.callbacks.onGestureActiveChange?.(false);
      }
      this.machine.reset();
      this.syncToolbarLock();
    };

    window.addEventListener('pointerup', onEnd, { signal });
    window.addEventListener(
      'pointercancel',
      (e) => {
        if (this.ownsPointer(e.pointerId)) cancelPointer(e.pointerId, e);
      },
      { signal }
    );
    this.canvas.addEventListener(
      'lostpointercapture',
      (e) => {
        if (!this.ownsPointer(e.pointerId)) return;
        if (e.pointerType === 'touch' || e.pointerType === 'pen') {
          // Safari 27.2 fires lostpointercapture with (0,0) and mismatched timestamps; window listeners finish strokes.
          return;
        }
        if (e.pointerType === 'mouse' && e.buttons === 0) {
          onEnd(e, this.lastClientPos.get(e.pointerId));
        } else {
          cancelPointer(e.pointerId, e);
        }
      },
      { signal }
    );
    window.addEventListener('blur', resetAllActive, { signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) resetAllActive();
      },
      { signal }
    );
  }
}

export { bindTactileButtonTap } from './tactile-tap';
