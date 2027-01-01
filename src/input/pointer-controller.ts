import { StrokeInputSession } from '../core/stroke-smoother';
import type { BrushToolId } from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import { PinchGestureController } from './pinch-gesture-controller';
import {
  type ActionDispatchHost,
  type ActiveBrushParams,
  type ActiveTouchTakeoverMeta,
  buildPointerSampleInput,
  type CoalescedMoveHost,
  canPromoteDeselectedTouch,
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
import {
  attachPointerWindowLifecycleListeners,
  handlePointerEndOp,
  type PointerLifecycleHost,
  promotePendingShapeCandidateOp,
  resolveActiveTouchDragOnDownOp,
} from './pointer-lifecycle-ops';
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
  #canvas: HTMLCanvasElement;
  #stage: HTMLElement;
  #shell: HTMLElement;
  #stack: CanvasStack;
  #callbacks: PointerControllerCallbacks;
  #downClientPos = new Map<number, { x: number; y: number }>();
  #lastClientPos = new Map<number, { x: number; y: number }>();
  #listenerAbort = new AbortController();
  #lastStrokeActive = false;
  #activeStickerDragPointerId: number | null = null;
  #activeShapePointerId: number | null = null;
  #activeStickerTouchMeta: ActiveTouchTakeoverMeta | null = null;
  #activeShapeTouchMeta: ActiveTouchTakeoverMeta | null = null;
  #deselectedTouchMeta: ActiveTouchTakeoverMeta | null = null;
  #pendingStickerCandidate: PendingStickerCandidate | null = null;
  #pendingShapeCandidate: PendingShapeCandidate | null = null;
  #suppressedTouchPointers = new Set<number>();
  #strokeSession = new StrokeInputSession();
  #extendBatcher: StrokeExtendBatcher;
  #pinchCtrl = new PinchGestureController();
  #vpWidth = typeof window !== 'undefined' ? window.innerWidth : 0;
  #vpHeight = typeof window !== 'undefined' ? window.innerHeight : 0;
  #lifecycleHost: PointerLifecycleHost;
  #actionDispatchHost: ActionDispatchHost;
  #coalescedMoveHost: CoalescedMoveHost;

  #clearPendingStickerCandidate(): PendingStickerCandidate | null {
    const pending = this.#pendingStickerCandidate;
    if (pending) {
      window.clearTimeout(pending.timerId);
      this.#pendingStickerCandidate = null;
      this.#syncToolbarLock();
    }
    return pending;
  }

  #clearPendingShapeCandidate(): PendingShapeCandidate | null {
    const pending = this.#pendingShapeCandidate;
    if (pending) {
      window.clearTimeout(pending.timerId);
      this.#pendingShapeCandidate = null;
      this.#syncToolbarLock();
    }
    return pending;
  }

  #recordLastClientPos(pointerId: number, clientX: number, clientY: number): void {
    if (Number.isFinite(clientX) && Number.isFinite(clientY)) {
      this.#lastClientPos.set(pointerId, { x: clientX, y: clientY });
    }
  }

  #getDisplayCssScale(): number {
    const dims = this.#stack.getDimensions();
    const sheetRect = this.#stack.getSheetClientRect();
    return Math.max(0.1, sheetRect.width / Math.max(1, dims.width));
  }

  constructor(
    canvas: HTMLCanvasElement,
    stage: HTMLElement,
    shell: HTMLElement,
    stack: CanvasStack,
    callbacks: PointerControllerCallbacks
  ) {
    this.#canvas = canvas;
    this.#stage = stage;
    this.#shell = shell;
    this.#stack = stack;
    this.#callbacks = callbacks;
    this.#extendBatcher = new StrokeExtendBatcher(stack, (tool, vel) =>
      this.#callbacks.onStrokeSample(tool, vel)
    );
    this.#lifecycleHost = {
      machine: this.machine,
      canvas: this.#canvas,
      stack: this.#stack,
      callbacks: this.#callbacks,
      downClientPos: this.#downClientPos,
      lastClientPos: this.#lastClientPos,
      suppressedTouchPointers: this.#suppressedTouchPointers,
      strokeSession: this.#strokeSession,
      extendBatcher: this.#extendBatcher,
      pinchCtrl: this.#pinchCtrl,
      viewportWidth: this.#vpWidth,
      viewportHeight: this.#vpHeight,
      getActiveStickerDragPointerId: () => this.#activeStickerDragPointerId,
      setActiveStickerDragPointerId: (id) => {
        this.#activeStickerDragPointerId = id;
      },
      getActiveShapePointerId: () => this.#activeShapePointerId,
      setActiveShapePointerId: (id) => {
        this.#activeShapePointerId = id;
      },
      getActiveStickerTouchMeta: () => this.#activeStickerTouchMeta,
      setActiveStickerTouchMeta: (meta) => {
        this.#activeStickerTouchMeta = meta;
      },
      getActiveShapeTouchMeta: () => this.#activeShapeTouchMeta,
      setActiveShapeTouchMeta: (meta) => {
        this.#activeShapeTouchMeta = meta;
      },
      getDeselectedTouchMeta: () => this.#deselectedTouchMeta,
      setDeselectedTouchMeta: (meta) => {
        this.#deselectedTouchMeta = meta;
      },
      getPendingStickerCandidate: () => this.#pendingStickerCandidate,
      getPendingShapeCandidate: () => this.#pendingShapeCandidate,
      clearPendingStickerCandidate: () => this.#clearPendingStickerCandidate(),
      clearPendingShapeCandidate: () => this.#clearPendingShapeCandidate(),
      ownsPointer: (pid) => this.#ownsPointer(pid),
      dispatchActions: (acts, ev, prms, ts) => this.#dispatchActions(acts, ev, prms, ts),
      feedDownSampleToMachine: (s, ev, prms, pan) => this.#feedDownSampleToMachine(s, ev, prms, pan),
      syncToolbarLock: () => this.#syncToolbarLock(),
    };
    this.#actionDispatchHost = {
      canvas: this.#canvas,
      stack: this.#stack,
      callbacks: this.#callbacks,
      strokeSession: this.#strokeSession,
      extendBatcher: this.#extendBatcher,
      pinchCtrl: this.#pinchCtrl,
      downClientPos: this.#downClientPos,
      fireTapOnlyTool: (tool, cx, cy) => this.#fireTapOnlyTool(tool, cx, cy),
      syncToolbarLock: () => this.#syncToolbarLock(),
    };
    this.#coalescedMoveHost = {
      machine: this.machine,
      stack: this.#stack,
      strokeSession: this.#strokeSession,
      extendBatcher: this.#extendBatcher,
      downClientPos: this.#downClientPos,
      viewportWidth: this.#vpWidth,
      viewportHeight: this.#vpHeight,
      ownsPointer: (pid) => this.#ownsPointer(pid),
      recordLastClientPos: (pid, x, y) => this.#recordLastClientPos(pid, x, y),
      dispatchActions: (acts, ev, prms, ts) => this.#dispatchActions(acts, ev, prms, ts),
      syncToolbarLock: () => this.#syncToolbarLock(),
    };
    this.#attachListeners();
  }

  dispose(): void {
    this.#listenerAbort.abort();
    this.#clearPendingStickerCandidate();
    this.#clearPendingShapeCandidate();
    this.#pinchCtrl.dispose();
    this.#extendBatcher.dispose();
    this.#strokeSession.clear();
    this.#downClientPos.clear();
    this.#lastClientPos.clear();
    this.#suppressedTouchPointers.clear();
    this.#activeStickerTouchMeta = null;
    this.#activeShapeTouchMeta = null;
    this.#deselectedTouchMeta = null;
  }

  hasActiveInteractiveDrag(): boolean {
    return (
      this.machine.hasActiveDrawings() ||
      this.#pinchCtrl.isActive() ||
      this.#activeShapePointerId !== null ||
      this.#activeStickerDragPointerId !== null ||
      this.#pendingStickerCandidate !== null ||
      this.#pendingShapeCandidate !== null
    );
  }

  #feedDownSampleToMachine(
    downSample: PointerSampleInput,
    downEvent: PointerEvent,
    params: ActiveBrushParams,
    allowTwoFingerPan: boolean
  ): void {
    if (params.tool === 'bucket' || params.tool === 'eyedropper') {
      this.#downClientPos.set(downSample.pointerId, { x: downSample.clientX, y: downSample.clientY });
    }
    const prevActs = this.machine.handleDown(downSample, {
      pinchZoomEnabled: params.pinchZoomEnabled,
      allowTwoFingerPan,
    });
    if (this.machine.hasPointer(downSample.pointerId)) {
      this.#recordLastClientPos(downSample.pointerId, downSample.clientX, downSample.clientY);
    }
    if (!this.machine.hasPointer(downSample.pointerId) || this.machine.isPalmRejected(downSample.pointerId)) {
      this.#downClientPos.delete(downSample.pointerId);
    }
    this.#dispatchActions(prevActs, downEvent, params, downSample.timestampMs);
  }

  #capturePointer(pointerId: number): void {
    try {
      this.#canvas.setPointerCapture(pointerId);
    } catch {
      // Ignore synthetic test pointers
    }
  }

  #syncToolbarLock(): void {
    const next = this.hasActiveInteractiveDrag();
    if (next === this.#lastStrokeActive) return;
    this.#lastStrokeActive = next;
    this.#shell.dataset.strokeActive = next ? 'true' : 'false';
    this.#callbacks.onStrokeActiveChange?.(next);
  }

  #isInsidePaperBounds(pt: { x: number; y: number }): boolean {
    const dims = this.#stack.getDimensions();
    return pt.x >= 0 && pt.x <= dims.width && pt.y >= 0 && pt.y <= dims.height;
  }

  #fireTapOnlyTool(tool: BrushToolId, clientX: number, clientY: number): void {
    const pt = this.#stack.clientToLogical(clientX, clientY);
    if (!this.#isInsidePaperBounds(pt)) return;
    if (tool === 'bucket') {
      this.#callbacks.onBucketFill(pt.x, pt.y);
    } else {
      this.#callbacks.onEyedropperSample?.(pt.x, pt.y);
    }
  }

  #ownsPointer(pointerId: number): boolean {
    return (
      this.machine.hasPointer(pointerId) ||
      this.#strokeSession.has(pointerId) ||
      this.#activeStickerDragPointerId === pointerId ||
      this.#activeShapePointerId === pointerId ||
      this.#pendingStickerCandidate?.pointerId === pointerId ||
      this.#pendingShapeCandidate?.pointerId === pointerId
    );
  }

  #dispatchActions(
    actions: readonly MachineAction[],
    e?: PointerEvent,
    params: ActiveBrushParams = this.#callbacks.getParams(),
    fallbackNowMs = performance.now()
  ): void {
    dispatchPointerMachineActions(this.#actionDispatchHost, actions, e, params, fallbackNowMs);
  }

  #syncViewportDims = (): void => {
    if (typeof window === 'undefined') return;
    this.#vpWidth = window.innerWidth;
    this.#vpHeight = window.innerHeight;
    this.#lifecycleHost.viewportWidth = this.#vpWidth;
    this.#lifecycleHost.viewportHeight = this.#vpHeight;
    this.#coalescedMoveHost.viewportWidth = this.#vpWidth;
    this.#coalescedMoveHost.viewportHeight = this.#vpHeight;
    if (this.#pinchCtrl.isActive()) this.#pinchCtrl.refreshRect(this.#canvas);
  };

  #attachListeners(): void {
    const signal = this.#listenerAbort.signal;
    attachCanvasEdgeDefense(this.#stage, this.#canvas, signal);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', this.#syncViewportDims, { passive: true, signal });
      window.visualViewport?.addEventListener('resize', this.#syncViewportDims, { passive: true, signal });
    }

    this.#canvas.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button > 0 && e.pointerType === 'mouse') return;
        const pType = resolvePointerType(e.pointerType);
        const nowMs = performance.now();
        const params = this.#callbacks.getParams();
        const allowTwoFingerPan = params.allowTwoFingerPan ?? this.#stack.getZoom() > 1;
        const allowGesture = params.pinchZoomEnabled || allowTwoFingerPan;
        const sampleInput = buildPointerSampleInput(
          e.pointerId,
          pType,
          e.clientX,
          e.clientY,
          Number.isFinite(e.width) ? e.width : 0,
          Number.isFinite(e.height) ? e.height : 0,
          nowMs,
          this.#vpWidth,
          this.#vpHeight
        );

        let promotedPendingCandidate = false;
        if (pType === 'touch' && this.#suppressedTouchPointers.size > 0) {
          const dMeta = this.#deselectedTouchMeta;
          if (
            canPromoteDeselectedTouch(
              dMeta,
              this.#suppressedTouchPointers,
              sampleInput,
              allowGesture,
              this.machine.isPalmInput(sampleInput)
            )
          ) {
            this.#deselectedTouchMeta = null;
            this.#suppressedTouchPointers.delete(dMeta.pointerId);
            promotedPendingCandidate = true;
            this.#feedDownSampleToMachine(dMeta.downSample, dMeta.downEvent, params, allowTwoFingerPan);
          } else {
            this.#suppressedTouchPointers.add(e.pointerId);
            return;
          }
        }

        for (const kind of ['shape', 'sticker'] as const) {
          const outcome = resolveActiveTouchDragOnDownOp(
            this.#lifecycleHost,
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
          const suppressTap = this.#callbacks.shouldSuppressCanvasTap?.() ?? false;
          this.#callbacks.onFirstPointerDown();
          if (suppressTap) {
            if (pType === 'touch') this.#suppressedTouchPointers.add(e.pointerId);
            return;
          }
        }

        if (pType === 'pen') {
          this.#deselectedTouchMeta = null;
          const penActs = this.machine.recordPenActivity(nowMs);
          if (penActs.length > 0) this.#dispatchActions(penActs, e, params, nowMs);
          if (this.#pendingStickerCandidate?.downSample.pointerType === 'touch') {
            this.#clearPendingStickerCandidate();
          }
          if (this.#pendingShapeCandidate?.downSample.pointerType === 'touch') {
            this.#clearPendingShapeCandidate();
          }
        }
        if (this.#pendingStickerCandidate?.pointerId === e.pointerId) {
          this.#clearPendingStickerCandidate();
        }
        if (this.#pendingShapeCandidate?.pointerId === e.pointerId) {
          this.#clearPendingShapeCandidate();
        }

        if (
          !promotedPendingCandidate &&
          this.#pendingShapeCandidate &&
          pType === 'touch' &&
          e.pointerId !== this.#pendingShapeCandidate.pointerId &&
          !this.machine.isPalmInput(sampleInput)
        ) {
          const pending = this.#clearPendingShapeCandidate();
          if (pending) {
            promotedPendingCandidate = true;
            this.#feedDownSampleToMachine(pending.downSample, pending.downEvent, params, allowTwoFingerPan);
          }
        }

        if (
          !promotedPendingCandidate &&
          this.#pendingStickerCandidate &&
          e.pointerId !== this.#pendingStickerCandidate.pointerId &&
          !this.machine.isPalmInput(sampleInput)
        ) {
          const pending = this.#clearPendingStickerCandidate();
          if (pending) {
            promotedPendingCandidate = true;
            this.#feedDownSampleToMachine(pending.downSample, pending.downEvent, params, allowTwoFingerPan);
          }
        }

        if (
          !promotedPendingCandidate &&
          !this.machine.isPalmInput(sampleInput) &&
          !this.machine.hasActiveTouchOrGesture() &&
          this.#activeShapePointerId === null &&
          this.#pendingShapeCandidate === null
        ) {
          if (pType === 'touch' && allowGesture && this.#callbacks.isShapeArmed?.()) {
            const timerId = window.setTimeout(() => {
              promotePendingShapeCandidateOp(this.#lifecycleHost, e.pointerId);
            }, SHAPE_PINCH_BUFFER_MS);
            this.#pendingShapeCandidate = {
              pointerId: e.pointerId,
              downSample: sampleInput,
              downEvent: e,
              downClientX: e.clientX,
              downClientY: e.clientY,
              downMs: nowMs,
              timerId,
            };
            this.#recordLastClientPos(e.pointerId, e.clientX, e.clientY);
            this.#syncToolbarLock();
            this.#capturePointer(e.pointerId);
            return;
          }
          const pt = this.#stack.clientToLogical(e.clientX, e.clientY);
          if (this.#callbacks.onShapePointerDown?.(pt)) {
            this.#activeShapePointerId = e.pointerId;
            this.#activeShapeTouchMeta =
              pType === 'touch'
                ? createTouchTakeoverMeta(e.pointerId, sampleInput, e, nowMs, {
                    isTrail: Boolean(this.#callbacks.isShapeTrailMode?.()),
                  })
                : null;
            this.#recordLastClientPos(e.pointerId, e.clientX, e.clientY);
            this.#syncToolbarLock();
            this.#capturePointer(e.pointerId);
            return;
          }
        }

        if (
          !promotedPendingCandidate &&
          this.#stack.stickers.getInstances().length > 0 &&
          !this.machine.isPalmInput(sampleInput) &&
          !this.machine.hasActiveTouchOrGesture() &&
          this.#activeStickerDragPointerId === null &&
          this.#pendingStickerCandidate === null &&
          this.#pendingShapeCandidate === null
        ) {
          const pt = this.#stack.clientToLogical(e.clientX, e.clientY);
          const stickerResult = this.#callbacks.onTrySelectOrDragStickerDown?.(
            pt,
            this.#getDisplayCssScale()
          );
          if (stickerResult === 'deselected') {
            if (pType === 'touch') {
              this.#suppressedTouchPointers.add(e.pointerId);
              this.#deselectedTouchMeta = allowGesture
                ? createTouchTakeoverMeta(e.pointerId, sampleInput, e, nowMs)
                : null;
            }
            return;
          }
          if (stickerResult && typeof stickerResult === 'object' && stickerResult.kind === 'candidate') {
            const timerId = window.setTimeout(() => {
              const current = this.#pendingStickerCandidate;
              if (!current || current.pointerId !== e.pointerId) return;
              this.#pendingStickerCandidate = null;
              const logicalPt = this.#stack.clientToLogical(current.downClientX, current.downClientY);
              if (this.#callbacks.onCommitStickerCandidate?.(current.stickerId, logicalPt, true)) {
                this.#activeStickerDragPointerId = e.pointerId;
                this.#activeStickerTouchMeta =
                  current.downSample.pointerType === 'touch'
                    ? createTouchTakeoverMeta(e.pointerId, current.downSample, current.downEvent, 0, {
                        arcTravel: Number.POSITIVE_INFINITY,
                      })
                    : null;
              } else {
                this.#lastClientPos.delete(e.pointerId);
              }
              this.#syncToolbarLock();
            }, STICKER_HOLD_DRAG_MS);
            this.#pendingStickerCandidate = {
              pointerId: e.pointerId,
              stickerId: stickerResult.stickerId,
              downSample: sampleInput,
              downEvent: e,
              downClientX: e.clientX,
              downClientY: e.clientY,
              timerId,
            };
            this.#recordLastClientPos(e.pointerId, e.clientX, e.clientY);
            this.#syncToolbarLock();
            this.#capturePointer(e.pointerId);
            return;
          }
          if (stickerResult === 'handled' || stickerResult === true) {
            this.#activeStickerDragPointerId = e.pointerId;
            this.#activeStickerTouchMeta =
              pType === 'touch' ? createTouchTakeoverMeta(e.pointerId, sampleInput, e, nowMs) : null;
            this.#recordLastClientPos(e.pointerId, e.clientX, e.clientY);
            this.#syncToolbarLock();
            this.#capturePointer(e.pointerId);
            return;
          }
        }

        if (params.tool === 'bucket' || params.tool === 'eyedropper') {
          if (pType === 'pen') {
            this.#fireTapOnlyTool(params.tool, e.clientX, e.clientY);
            return;
          }
          if (this.machine.isPalmInput(sampleInput)) {
            this.#downClientPos.delete(e.pointerId);
            return;
          }
          if (pType === 'mouse') {
            if (this.machine.hasActiveTouchOrGesture()) return;
            this.#fireTapOnlyTool(params.tool, e.clientX, e.clientY);
            return;
          }
          this.#downClientPos.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }

        const actions = this.machine.handleDown(sampleInput, {
          pinchZoomEnabled: params.pinchZoomEnabled,
          allowTwoFingerPan,
        });
        if (this.machine.hasPointer(e.pointerId)) {
          this.#recordLastClientPos(e.pointerId, e.clientX, e.clientY);
          this.#capturePointer(e.pointerId);
        }
        if (!this.machine.hasPointer(e.pointerId) || this.machine.isPalmRejected(e.pointerId)) {
          this.#downClientPos.delete(e.pointerId);
        }
        this.#dispatchActions(actions, e, params, nowMs);
      },
      { signal }
    );

    this.#canvas.addEventListener(
      'pointermove',
      (e) => {
        if (e.buttons === 0 && e.pointerType === 'mouse') {
          if (this.#ownsPointer(e.pointerId)) {
            handlePointerEndOp(this.#lifecycleHost, e, this.#lastClientPos.get(e.pointerId));
          }
          return;
        }
        const moveNowMs = performance.now();
        if (resolvePointerType(e.pointerType) === 'pen') {
          this.machine.refreshPenActivity(moveNowMs);
        }
        if (!this.#ownsPointer(e.pointerId)) return;
        this.#recordLastClientPos(e.pointerId, e.clientX, e.clientY);
        if (this.#pendingShapeCandidate && this.#pendingShapeCandidate.pointerId === e.pointerId) {
          const dist = Math.hypot(
            e.clientX - this.#pendingShapeCandidate.downClientX,
            e.clientY - this.#pendingShapeCandidate.downClientY
          );
          if (
            dist >= SHAPE_PINCH_MOVE_PX ||
            moveNowMs - this.#pendingShapeCandidate.downMs >= SHAPE_PINCH_BUFFER_MS
          ) {
            promotePendingShapeCandidateOp(this.#lifecycleHost, e.pointerId, { x: e.clientX, y: e.clientY });
          }
          return;
        }
        if (this.#activeStickerDragPointerId === e.pointerId) {
          updateTakeoverMetaTravel(this.#activeStickerTouchMeta, e.pointerId, e.clientX, e.clientY);
          const pt = this.#stack.clientToLogical(e.clientX, e.clientY);
          this.#callbacks.onStickerDragMove?.(pt);
          return;
        }
        if (this.#activeShapePointerId === e.pointerId) {
          updateTakeoverMetaTravel(this.#activeShapeTouchMeta, e.pointerId, e.clientX, e.clientY);
          const pt = this.#stack.clientToLogical(e.clientX, e.clientY);
          this.#callbacks.onShapePointerMove?.(pt);
          return;
        }
        const params = this.#callbacks.getParams();
        if (this.#pendingStickerCandidate && this.#pendingStickerCandidate.pointerId === e.pointerId) {
          const dist = Math.hypot(
            e.clientX - this.#pendingStickerCandidate.downClientX,
            e.clientY - this.#pendingStickerCandidate.downClientY
          );
          if (dist < STICKER_TAP_SLOP_PX) {
            return;
          }
          const pending = this.#clearPendingStickerCandidate();
          if (!pending || params.tool === 'bucket' || params.tool === 'eyedropper') {
            this.#lastClientPos.delete(e.pointerId);
            return;
          }
          const downActs = this.machine.handleDown(pending.downSample, {
            pinchZoomEnabled: params.pinchZoomEnabled,
            allowTwoFingerPan: params.allowTwoFingerPan ?? this.#stack.getZoom() > 1,
          });
          if (!this.machine.hasPointer(e.pointerId)) {
            this.#lastClientPos.delete(e.pointerId);
            return;
          }
          this.#dispatchActions(downActs, pending.downEvent, params);
        }

        processCoalescedPointerMove(this.#coalescedMoveHost, e, params, moveNowMs);
      },
      { signal }
    );

    attachPointerWindowLifecycleListeners(this.#lifecycleHost, signal);
  }
}

export { bindTactileButtonTap } from './tactile-tap';
