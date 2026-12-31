import {
  finiteOr,
  normalizeCoalescedTime,
  quantizePointerSample,
  StrokeInputSession,
} from '../core/stroke-smoother';
import type { BrushToolId, QuantizedPoint } from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import { PinchGestureController } from './pinch-gesture-controller';
import {
  type ActiveBrushParams,
  buildPointerSampleInput,
  filterStrokeSamples,
  type PendingShapeCandidate,
  type PendingStickerCandidate,
  type PointerControllerCallbacks,
  pointerSampleMeta,
  resolvePointerType,
  STICKER_HOLD_DRAG_MS,
  STICKER_TAP_SLOP_PX,
  StrokeExtendBatcher,
} from './pointer-helpers';
import { type MachineAction, TouchStateMachine } from './touch-state-machine';
import { attachCanvasEdgeDefense } from './viewport-guard';

export type { ActiveBrushParams, PointerControllerCallbacks } from './pointer-helpers';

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
  private pendingShapeCandidate: PendingShapeCandidate | null = null;
  private strokeSession = new StrokeInputSession();
  private extendBatcher: StrokeExtendBatcher;
  private pinchCtrl = new PinchGestureController();

  private clearPendingStickerCandidate(): PendingStickerCandidate | null {
    const pending = this.pendingStickerCandidate;
    if (pending) {
      window.clearTimeout(pending.timerId);
      this.pendingStickerCandidate = null;
      this.syncToolbarLock();
    }
    return pending;
  }

  private clearPendingShapeCandidate(): PendingShapeCandidate | null {
    const pending = this.pendingShapeCandidate;
    if (pending) {
      window.clearTimeout(pending.timerId);
      this.pendingShapeCandidate = null;
      this.syncToolbarLock();
    }
    return pending;
  }

  private recordLastClientPos(pointerId: number, clientX: number, clientY: number): void {
    if (Number.isFinite(clientX) && Number.isFinite(clientY)) {
      this.lastClientPos.set(pointerId, { x: clientX, y: clientY });
    }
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
    this.extendBatcher = new StrokeExtendBatcher(stack, (tool, vel) =>
      this.callbacks.onStrokeSample(tool, vel)
    );
    this.attachListeners();
  }

  dispose(): void {
    this.listenerAbort.abort();
    this.clearPendingStickerCandidate();
    this.clearPendingShapeCandidate();
    this.pinchCtrl.dispose();
    this.extendBatcher.dispose();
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
    return filterStrokeSamples(this.stack, this.strokeSession, pointerId, samples, startIdx, e, finishLast);
  }

  private capturePointer(pointerId: number): void {
    try {
      this.canvas.setPointerCapture(pointerId);
    } catch {
      // Ignore synthetic test pointers
    }
  }

  private syncToolbarLock(): void {
    const next =
      this.machine.hasActiveDrawings() ||
      this.pinchCtrl.isActive() ||
      this.activeShapePointerId !== null ||
      this.activeStickerDragPointerId !== null ||
      this.pendingStickerCandidate !== null ||
      this.pendingShapeCandidate !== null;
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
    if (!this.isInsidePaperBounds(pt)) return;
    if (tool === 'bucket') {
      this.callbacks.onBucketFill(pt.x, pt.y);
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
      this.pendingStickerCandidate?.pointerId === pointerId ||
      this.pendingShapeCandidate?.pointerId === pointerId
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
        const pType = resolvePointerType(e?.pointerType);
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
        this.extendBatcher.flush(act.pointerId);
        const nextAct = actions[idx + 1];
        const isEnding = nextAct?.type === 'end_stroke' && nextAct.pointerId === act.pointerId;
        const qPts = this.filterSamples(act.pointerId, act.samples, 0, e, isEnding);
        if (qPts.length > 0) {
          this.stack.extendStroke(act.pointerId, qPts);
          this.callbacks.onStrokeSample(params.tool, 0.7);
        }
      } else if (act.type === 'end_stroke') {
        this.extendBatcher.flush(act.pointerId);
        const hasActiveBrushStroke = this.strokeSession.has(act.pointerId);
        if (isTapOnlyTool && !hasActiveBrushStroke) {
          const down = this.downClientPos.get(act.pointerId);
          this.downClientPos.delete(act.pointerId);
          const upX = act.sample?.clientX ?? e?.clientX ?? down?.x ?? 0;
          const upY = act.sample?.clientY ?? e?.clientY ?? down?.y ?? 0;
          const moved = down ? Math.hypot(upX - down.x, upY - down.y) : Number.POSITIVE_INFINITY;
          if (down !== undefined && (act.commitQuickDot || moved < 20)) {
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
        this.extendBatcher.delete(act.pointerId);
        this.strokeSession.delete(act.pointerId);
        this.downClientPos.delete(act.pointerId);
        this.stack.cancelStroke(act.pointerId);
      } else if (act.type === 'gesture_start') {
        this.downClientPos.clear();
        this.extendBatcher.flush();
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
        this.extendBatcher.flush();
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
      const pType = resolvePointerType(e.pointerType);
      const nowMs = performance.now();
      if (pType === 'pen') {
        this.machine.refreshPenActivity(nowMs);
      }
      if (!this.ownsPointer(e.pointerId)) return;
      const clientX =
        overrideClientPos?.x ??
        (Number.isFinite(e.clientX) ? e.clientX : (this.lastClientPos.get(e.pointerId)?.x ?? 0));
      const clientY =
        overrideClientPos?.y ??
        (Number.isFinite(e.clientY) ? e.clientY : (this.lastClientPos.get(e.pointerId)?.y ?? 0));
      this.lastClientPos.delete(e.pointerId);
      if (this.pendingStickerCandidate && this.pendingStickerCandidate.pointerId === e.pointerId) {
        this.downClientPos.delete(e.pointerId);
        const pending = this.clearPendingStickerCandidate();
        if (pending) {
          const pt = this.stack.clientToLogical(clientX, clientY);
          this.callbacks.onCommitStickerCandidate?.(pending.stickerId, pt, false);
        }
        this.syncToolbarLock();
        return;
      }
      if (this.activeStickerDragPointerId === e.pointerId) {
        this.downClientPos.delete(e.pointerId);
        this.activeStickerDragPointerId = null;
        this.callbacks.onStickerDragEnd?.();
        this.syncToolbarLock();
        return;
      }
      if (this.activeShapePointerId === e.pointerId) {
        this.downClientPos.delete(e.pointerId);
        this.activeShapePointerId = null;
        const pt = this.stack.clientToLogical(clientX, clientY);
        this.callbacks.onShapePointerUp?.(pt);
        this.syncToolbarLock();
        return;
      }
      const w = Number.isFinite(e.width) ? e.width : 0;
      const h = Number.isFinite(e.height) ? e.height : 0;
      const actions = this.machine.handleUp(
        buildPointerSampleInput(e.pointerId, pType, clientX, clientY, w, h, nowMs)
      );
      this.dispatchActions(actions, e, this.callbacks.getParams(), nowMs);
      this.downClientPos.delete(e.pointerId);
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
        const params = this.callbacks.getParams();
        const pType = resolvePointerType(e.pointerType);
        if (pType === 'pen') {
          const penActs = this.machine.recordPenActivity(nowMs);
          if (penActs.length > 0) this.dispatchActions(penActs, e, params, nowMs);
          if (this.pendingStickerCandidate?.downSample.pointerType === 'touch') {
            this.clearPendingStickerCandidate();
          }
          if (this.pendingShapeCandidate?.downSample.pointerType === 'touch') {
            this.clearPendingShapeCandidate();
          }
        }
        if (this.pendingStickerCandidate?.pointerId === e.pointerId) {
          this.clearPendingStickerCandidate();
        }
        if (this.pendingShapeCandidate?.pointerId === e.pointerId) {
          this.clearPendingShapeCandidate();
        }

        const sampleInput = buildPointerSampleInput(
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
            if (
              !this.machine.hasPointer(pending.pointerId) ||
              this.machine.isPalmRejected(pending.pointerId)
            ) {
              this.downClientPos.delete(pending.pointerId);
            }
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
            this.recordLastClientPos(e.pointerId, e.clientX, e.clientY);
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
              } else {
                this.lastClientPos.delete(e.pointerId);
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
            this.recordLastClientPos(e.pointerId, e.clientX, e.clientY);
            this.syncToolbarLock();
            this.capturePointer(e.pointerId);
            return;
          }
          if (stickerResult === 'handled' || stickerResult === true) {
            this.activeStickerDragPointerId = e.pointerId;
            this.recordLastClientPos(e.pointerId, e.clientX, e.clientY);
            this.syncToolbarLock();
            this.capturePointer(e.pointerId);
            return;
          }
        }

        if (params.tool === 'bucket' || params.tool === 'eyedropper') {
          if (pType === 'pen') {
            this.fireTapOnlyTool(params.tool, e.clientX, e.clientY);
            return;
          }
          if (this.machine.isPalmInput(sampleInput)) {
            this.downClientPos.delete(e.pointerId);
            return;
          }
          if (pType === 'mouse') {
            if (this.machine.hasActiveTouchOrGesture()) return;
            this.fireTapOnlyTool(params.tool, e.clientX, e.clientY);
            return;
          }
          this.downClientPos.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }

        const actions = this.machine.handleDown(sampleInput, {
          pinchZoomEnabled: params.pinchZoomEnabled,
          allowTwoFingerPan: params.allowTwoFingerPan ?? this.stack.getZoom() > 1,
        });
        if (this.machine.hasPointer(e.pointerId)) {
          this.recordLastClientPos(e.pointerId, e.clientX, e.clientY);
          this.capturePointer(e.pointerId);
        }
        if (!this.machine.hasPointer(e.pointerId) || this.machine.isPalmRejected(e.pointerId)) {
          this.downClientPos.delete(e.pointerId);
        }
        this.dispatchActions(actions, e, params, nowMs);
      },
      { signal }
    );

    this.canvas.addEventListener(
      'pointermove',
      (e) => {
        if (e.buttons === 0 && e.pointerType === 'mouse') {
          if (this.ownsPointer(e.pointerId)) onEnd(e, this.lastClientPos.get(e.pointerId));
          return;
        }
        const moveNowMs = performance.now();
        if (resolvePointerType(e.pointerType) === 'pen') {
          this.machine.refreshPenActivity(moveNowMs);
        }
        if (!this.ownsPointer(e.pointerId)) return;
        this.recordLastClientPos(e.pointerId, e.clientX, e.clientY);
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
            this.lastClientPos.delete(e.pointerId);
            return;
          }
          const downActs = this.machine.handleDown(pending.downSample, {
            pinchZoomEnabled: params.pinchZoomEnabled,
            allowTwoFingerPan: params.allowTwoFingerPan ?? this.stack.getZoom() > 1,
          });
          if (!this.machine.hasPointer(e.pointerId)) {
            this.lastClientPos.delete(e.pointerId);
            return;
          }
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
          this.extendBatcher.queue(e.pointerId, batchedPoints, params.tool);
          batchedPoints = null;
          this.extendBatcher.schedule();
        };

        const flushBatchedExtendNow = () => {
          this.extendBatcher.queue(e.pointerId, batchedPoints, params.tool);
          batchedPoints = null;
          this.extendBatcher.flush(e.pointerId);
        };

        const flushBatchedGesture = () => {
          if (!lastGesture) return;
          const act = lastGesture;
          lastGesture = null;
          this.extendBatcher.flush();
          this.dispatchActions([act], e, params);
        };

        for (let i = 0; i < list.length; i++) {
          const cev = list[i];
          const pType = resolvePointerType(cev.pointerType || e.pointerType);
          const sampleX = finiteOr(cev.clientX, e.clientX);
          const sampleY = finiteOr(cev.clientY, e.clientY);
          if (this.ownsPointer(e.pointerId)) {
            this.recordLastClientPos(e.pointerId, sampleX, sampleY);
          }
          const sampleW = finiteOr(cev.width, finiteOr(e.width));
          const sampleH = finiteOr(cev.height, finiteOr(e.height));
          const sampleTs = normalizeCoalescedTime(cev.timeStamp, e.timeStamp, moveNowMs, i, list.length);
          if (pType === 'pen') {
            this.machine.refreshPenActivity(sampleTs);
          }
          const actions = this.machine.handleMove(
            buildPointerSampleInput(e.pointerId, pType, sampleX, sampleY, sampleW, sampleH, sampleTs),
            { pinchZoomEnabled: params.pinchZoomEnabled, allowTwoFingerPan }
          );
          if (this.machine.isPalmRejected(e.pointerId)) {
            this.downClientPos.delete(e.pointerId);
          }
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
      this.extendBatcher.flush(pointerId);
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
      this.extendBatcher.flush();
      this.clearPendingStickerCandidate();
      this.clearPendingShapeCandidate();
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
