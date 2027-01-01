import { StrokeInputSession } from '../core/stroke-smoother';
import type { BrushToolId } from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import { PinchGestureController } from './pinch-gesture-controller';
import {
  type ActiveBrushParams,
  type ActiveTouchTakeoverMeta,
  buildPointerSampleInput,
  canPromoteDeselectedTouch,
  classifyActiveDragDown,
  createTouchTakeoverMeta,
  dispatchPointerMachineActions,
  type PendingShapeCandidate,
  type PendingStickerCandidate,
  type PointerControllerCallbacks,
  processCoalescedPointerMove,
  resolvePointerType,
  SHAPE_PINCH_BUFFER_MS,
  SHAPE_PINCH_MOVE_PX,
  STICKER_HOLD_DRAG_MS,
  STICKER_TAP_SLOP_PX,
  StrokeExtendBatcher,
  updateTakeoverMetaTravel,
} from './pointer-helpers';
import { type MachineAction, type PointerSampleInput, TouchStateMachine } from './touch-state-machine';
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
  private activeStickerTouchMeta: ActiveTouchTakeoverMeta | null = null;
  private activeShapeTouchMeta: ActiveTouchTakeoverMeta | null = null;
  private deselectedTouchMeta: ActiveTouchTakeoverMeta | null = null;
  private pendingStickerCandidate: PendingStickerCandidate | null = null;
  private pendingShapeCandidate: PendingShapeCandidate | null = null;
  private suppressedTouchPointers = new Set<number>();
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
    this.suppressedTouchPointers.clear();
    this.activeStickerTouchMeta = null;
    this.activeShapeTouchMeta = null;
    this.deselectedTouchMeta = null;
  }

  hasActiveInteractiveDrag(): boolean {
    return (
      this.machine.hasActiveDrawings() ||
      this.pinchCtrl.isActive() ||
      this.activeShapePointerId !== null ||
      this.activeStickerDragPointerId !== null ||
      this.pendingStickerCandidate !== null ||
      this.pendingShapeCandidate !== null
    );
  }

  private promotePendingShapeCandidate(pointerId: number, moveClientPos?: { x: number; y: number }): boolean {
    const pending = this.pendingShapeCandidate;
    if (!pending || pending.pointerId !== pointerId) return false;
    this.clearPendingShapeCandidate();
    const downPt = this.stack.clientToLogical(pending.downClientX, pending.downClientY);
    if (!this.callbacks.onShapePointerDown?.(downPt)) {
      this.lastClientPos.delete(pointerId);
      this.syncToolbarLock();
      return false;
    }
    this.activeShapePointerId = pointerId;
    this.activeShapeTouchMeta = createTouchTakeoverMeta(
      pointerId,
      pending.downSample,
      pending.downEvent,
      pending.downMs,
      {
        lastX: moveClientPos?.x,
        lastY: moveClientPos?.y,
        isTrail: Boolean(this.callbacks.isShapeTrailMode?.()),
      }
    );
    if (moveClientPos) {
      this.callbacks.onShapePointerMove?.(this.stack.clientToLogical(moveClientPos.x, moveClientPos.y));
    }
    this.syncToolbarLock();
    return true;
  }

  private resolveActiveTouchDragOnDown(
    kind: 'shape' | 'sticker',
    sample: PointerSampleInput,
    allowGesture: boolean,
    params: ActiveBrushParams,
    allowTwoFingerPan: boolean
  ): 'none' | 'promoted' | 'pen-cancelled' | 'block' {
    const activeId = kind === 'shape' ? this.activeShapePointerId : this.activeStickerDragPointerId;
    const meta = kind === 'shape' ? this.activeShapeTouchMeta : this.activeStickerTouchMeta;
    const action = classifyActiveDragDown({
      activeId,
      meta,
      sample,
      allowGesture,
      isPalm: this.machine.isPalmInput(sample),
      maxTravelPx: kind === 'shape' ? 44 : 24,
      disallowTrail: kind === 'shape',
    });
    if (action === 'none' || action === 'block') return action;
    if (action === 'pen-cancel' && activeId !== null) {
      this.downClientPos.delete(activeId);
      this.lastClientPos.delete(activeId);
    }
    if (kind === 'shape') {
      this.activeShapePointerId = null;
      this.activeShapeTouchMeta = null;
      this.callbacks.onShapePointerCancel?.();
    } else {
      this.activeStickerDragPointerId = null;
      this.activeStickerTouchMeta = null;
      this.callbacks.onStickerDragCancel?.();
    }
    if (action === 'promote' && meta) {
      this.feedDownSampleToMachine(meta.downSample, meta.downEvent, params, allowTwoFingerPan);
      return 'promoted';
    }
    this.syncToolbarLock();
    return 'pen-cancelled';
  }

  private feedDownSampleToMachine(
    downSample: PointerSampleInput,
    downEvent: PointerEvent,
    params: ActiveBrushParams,
    allowTwoFingerPan: boolean
  ): void {
    if (params.tool === 'bucket' || params.tool === 'eyedropper') {
      this.downClientPos.set(downSample.pointerId, { x: downSample.clientX, y: downSample.clientY });
    }
    const prevActs = this.machine.handleDown(downSample, {
      pinchZoomEnabled: params.pinchZoomEnabled,
      allowTwoFingerPan,
    });
    if (this.machine.hasPointer(downSample.pointerId)) {
      this.recordLastClientPos(downSample.pointerId, downSample.clientX, downSample.clientY);
    }
    if (!this.machine.hasPointer(downSample.pointerId) || this.machine.isPalmRejected(downSample.pointerId)) {
      this.downClientPos.delete(downSample.pointerId);
    }
    this.dispatchActions(prevActs, downEvent, params, downSample.timestampMs);
  }

  private capturePointer(pointerId: number): void {
    try {
      this.canvas.setPointerCapture(pointerId);
    } catch {
      // Ignore synthetic test pointers
    }
  }

  private syncToolbarLock(): void {
    const next = this.hasActiveInteractiveDrag();
    if (next === this.lastStrokeActive) return;
    this.lastStrokeActive = next;
    this.shell.dataset.strokeActive = next ? 'true' : 'false';
    this.callbacks.onStrokeActiveChange?.(next);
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
    dispatchPointerMachineActions(
      {
        canvas: this.canvas,
        stack: this.stack,
        callbacks: this.callbacks,
        strokeSession: this.strokeSession,
        extendBatcher: this.extendBatcher,
        pinchCtrl: this.pinchCtrl,
        downClientPos: this.downClientPos,
        fireTapOnlyTool: (tool, cx, cy) => this.fireTapOnlyTool(tool, cx, cy),
        syncToolbarLock: () => this.syncToolbarLock(),
      },
      actions,
      e,
      params,
      fallbackNowMs
    );
  }

  private attachListeners(): void {
    const signal = this.listenerAbort.signal;
    const onEnd = (e: PointerEvent, overrideClientPos?: { x: number; y: number }) => {
      const pType = resolvePointerType(e.pointerType);
      const nowMs = performance.now();
      if (pType === 'pen') {
        this.machine.refreshPenActivity(nowMs);
      }
      this.suppressedTouchPointers.delete(e.pointerId);
      if (this.deselectedTouchMeta?.pointerId === e.pointerId) this.deselectedTouchMeta = null;
      if (!this.ownsPointer(e.pointerId)) return;
      const clientX =
        overrideClientPos?.x ??
        (Number.isFinite(e.clientX) ? e.clientX : (this.lastClientPos.get(e.pointerId)?.x ?? 0));
      const clientY =
        overrideClientPos?.y ??
        (Number.isFinite(e.clientY) ? e.clientY : (this.lastClientPos.get(e.pointerId)?.y ?? 0));
      this.lastClientPos.delete(e.pointerId);
      if (this.pendingShapeCandidate && this.pendingShapeCandidate.pointerId === e.pointerId) {
        this.downClientPos.delete(e.pointerId);
        const pending = this.clearPendingShapeCandidate();
        if (pending) {
          const downPt = this.stack.clientToLogical(pending.downClientX, pending.downClientY);
          if (this.callbacks.onShapePointerDown?.(downPt)) {
            this.callbacks.onShapePointerUp?.(this.stack.clientToLogical(clientX, clientY));
          }
        }
        this.syncToolbarLock();
        return;
      }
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
        this.activeStickerTouchMeta = null;
        this.callbacks.onStickerDragEnd?.();
        this.syncToolbarLock();
        return;
      }
      if (this.activeShapePointerId === e.pointerId) {
        this.downClientPos.delete(e.pointerId);
        this.activeShapePointerId = null;
        this.activeShapeTouchMeta = null;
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
        const pType = resolvePointerType(e.pointerType);
        const nowMs = performance.now();
        const params = this.callbacks.getParams();
        const allowTwoFingerPan = params.allowTwoFingerPan ?? this.stack.getZoom() > 1;
        const allowGesture = params.pinchZoomEnabled || allowTwoFingerPan;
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
        if (pType === 'touch' && this.suppressedTouchPointers.size > 0) {
          const dMeta = this.deselectedTouchMeta;
          if (
            canPromoteDeselectedTouch(
              dMeta,
              this.suppressedTouchPointers,
              sampleInput,
              allowGesture,
              this.machine.isPalmInput(sampleInput)
            )
          ) {
            this.deselectedTouchMeta = null;
            this.suppressedTouchPointers.delete(dMeta.pointerId);
            promotedPendingCandidate = true;
            this.feedDownSampleToMachine(dMeta.downSample, dMeta.downEvent, params, allowTwoFingerPan);
          } else {
            this.suppressedTouchPointers.add(e.pointerId);
            return;
          }
        }

        for (const kind of ['shape', 'sticker'] as const) {
          const outcome = this.resolveActiveTouchDragOnDown(
            kind,
            sampleInput,
            allowGesture,
            params,
            allowTwoFingerPan
          );
          if (outcome === 'block') return;
          if (outcome === 'promoted') promotedPendingCandidate = true;
        }

        if (!promotedPendingCandidate) {
          const suppressTap = this.callbacks.shouldSuppressCanvasTap?.() ?? false;
          this.callbacks.onFirstPointerDown();
          if (suppressTap) {
            if (pType === 'touch') this.suppressedTouchPointers.add(e.pointerId);
            return;
          }
        }

        if (pType === 'pen') {
          this.deselectedTouchMeta = null;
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

        if (
          !promotedPendingCandidate &&
          this.pendingShapeCandidate &&
          pType === 'touch' &&
          e.pointerId !== this.pendingShapeCandidate.pointerId &&
          !this.machine.isPalmInput(sampleInput)
        ) {
          const pending = this.clearPendingShapeCandidate();
          if (pending) {
            promotedPendingCandidate = true;
            this.feedDownSampleToMachine(pending.downSample, pending.downEvent, params, allowTwoFingerPan);
          }
        }

        if (
          !promotedPendingCandidate &&
          this.pendingStickerCandidate &&
          e.pointerId !== this.pendingStickerCandidate.pointerId &&
          !this.machine.isPalmInput(sampleInput)
        ) {
          const pending = this.clearPendingStickerCandidate();
          if (pending) {
            promotedPendingCandidate = true;
            this.feedDownSampleToMachine(pending.downSample, pending.downEvent, params, allowTwoFingerPan);
          }
        }

        if (
          !promotedPendingCandidate &&
          !this.machine.isPalmInput(sampleInput) &&
          !this.machine.hasActiveTouchOrGesture() &&
          this.activeShapePointerId === null &&
          this.pendingShapeCandidate === null
        ) {
          if (pType === 'touch' && allowGesture && this.callbacks.isShapeArmed?.()) {
            const timerId = window.setTimeout(() => {
              this.promotePendingShapeCandidate(e.pointerId);
            }, SHAPE_PINCH_BUFFER_MS);
            this.pendingShapeCandidate = {
              pointerId: e.pointerId,
              downSample: sampleInput,
              downEvent: e,
              downClientX: e.clientX,
              downClientY: e.clientY,
              downMs: nowMs,
              timerId,
            };
            this.recordLastClientPos(e.pointerId, e.clientX, e.clientY);
            this.syncToolbarLock();
            this.capturePointer(e.pointerId);
            return;
          }
          const pt = this.stack.clientToLogical(e.clientX, e.clientY);
          if (this.callbacks.onShapePointerDown?.(pt)) {
            this.activeShapePointerId = e.pointerId;
            this.activeShapeTouchMeta =
              pType === 'touch'
                ? createTouchTakeoverMeta(e.pointerId, sampleInput, e, nowMs, {
                    isTrail: Boolean(this.callbacks.isShapeTrailMode?.()),
                  })
                : null;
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
          this.pendingStickerCandidate === null &&
          this.pendingShapeCandidate === null
        ) {
          const pt = this.stack.clientToLogical(e.clientX, e.clientY);
          const stickerResult = this.callbacks.onTrySelectOrDragStickerDown?.(pt, this.getDisplayCssScale());
          if (stickerResult === 'deselected') {
            if (pType === 'touch') {
              this.suppressedTouchPointers.add(e.pointerId);
              this.deselectedTouchMeta = allowGesture
                ? createTouchTakeoverMeta(e.pointerId, sampleInput, e, nowMs)
                : null;
            }
            return;
          }
          if (stickerResult && typeof stickerResult === 'object' && stickerResult.kind === 'candidate') {
            const timerId = window.setTimeout(() => {
              const current = this.pendingStickerCandidate;
              if (!current || current.pointerId !== e.pointerId) return;
              this.pendingStickerCandidate = null;
              const logicalPt = this.stack.clientToLogical(current.downClientX, current.downClientY);
              if (this.callbacks.onCommitStickerCandidate?.(current.stickerId, logicalPt, true)) {
                this.activeStickerDragPointerId = e.pointerId;
                this.activeStickerTouchMeta =
                  current.downSample.pointerType === 'touch'
                    ? createTouchTakeoverMeta(e.pointerId, current.downSample, current.downEvent, 0, {
                        arcTravel: Number.POSITIVE_INFINITY,
                      })
                    : null;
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
            this.activeStickerTouchMeta =
              pType === 'touch' ? createTouchTakeoverMeta(e.pointerId, sampleInput, e, nowMs) : null;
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
          allowTwoFingerPan,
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
        if (this.pendingShapeCandidate && this.pendingShapeCandidate.pointerId === e.pointerId) {
          const dist = Math.hypot(
            e.clientX - this.pendingShapeCandidate.downClientX,
            e.clientY - this.pendingShapeCandidate.downClientY
          );
          if (
            dist >= SHAPE_PINCH_MOVE_PX ||
            moveNowMs - this.pendingShapeCandidate.downMs >= SHAPE_PINCH_BUFFER_MS
          ) {
            this.promotePendingShapeCandidate(e.pointerId, { x: e.clientX, y: e.clientY });
          }
          return;
        }
        if (this.activeStickerDragPointerId === e.pointerId) {
          updateTakeoverMetaTravel(this.activeStickerTouchMeta, e.pointerId, e.clientX, e.clientY);
          const pt = this.stack.clientToLogical(e.clientX, e.clientY);
          this.callbacks.onStickerDragMove?.(pt);
          return;
        }
        if (this.activeShapePointerId === e.pointerId) {
          updateTakeoverMetaTravel(this.activeShapeTouchMeta, e.pointerId, e.clientX, e.clientY);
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

        processCoalescedPointerMove(
          {
            machine: this.machine,
            stack: this.stack,
            strokeSession: this.strokeSession,
            extendBatcher: this.extendBatcher,
            downClientPos: this.downClientPos,
            ownsPointer: (pid) => this.ownsPointer(pid),
            recordLastClientPos: (pid, x, y) => this.recordLastClientPos(pid, x, y),
            dispatchActions: (acts, ev, prms, ts) => this.dispatchActions(acts, ev, prms, ts),
            syncToolbarLock: () => this.syncToolbarLock(),
          },
          e,
          params,
          moveNowMs
        );
      },
      { signal }
    );

    const cancelPointer = (pointerId: number, e?: PointerEvent) => {
      this.lastClientPos.delete(pointerId);
      if (this.pendingShapeCandidate && this.pendingShapeCandidate.pointerId === pointerId) {
        this.downClientPos.delete(pointerId);
        this.clearPendingShapeCandidate();
        return;
      }
      if (this.pendingStickerCandidate && this.pendingStickerCandidate.pointerId === pointerId) {
        this.downClientPos.delete(pointerId);
        this.clearPendingStickerCandidate();
        return;
      }
      if (this.activeStickerDragPointerId === pointerId) {
        this.downClientPos.delete(pointerId);
        this.activeStickerDragPointerId = null;
        this.activeStickerTouchMeta = null;
        this.callbacks.onStickerDragEnd?.();
        this.syncToolbarLock();
        return;
      }
      if (this.activeShapePointerId === pointerId) {
        this.downClientPos.delete(pointerId);
        this.activeShapePointerId = null;
        this.activeShapeTouchMeta = null;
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
      this.suppressedTouchPointers.clear();
      this.deselectedTouchMeta = null;
      if (this.activeStickerDragPointerId !== null) {
        this.activeStickerDragPointerId = null;
        this.activeStickerTouchMeta = null;
        this.callbacks.onStickerDragEnd?.();
      }
      if (this.activeShapePointerId !== null) {
        this.activeShapePointerId = null;
        this.activeShapeTouchMeta = null;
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
        this.suppressedTouchPointers.delete(e.pointerId);
        if (this.deselectedTouchMeta?.pointerId === e.pointerId) this.deselectedTouchMeta = null;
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
