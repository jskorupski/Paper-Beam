import { type PointerSampleMeta, StrokeInputSession } from '../core/stroke-smoother';
import {
  isAllowedPenButton,
  isMidAirBarrelHover,
  type StylusButtonMode,
  StylusTelemetryTracker,
} from '../core/stylus-telemetry';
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
  dispatchPointerMachineActions,
  type PendingShapeCandidate,
  type PendingStickerCandidate,
  type PointerControllerCallbacks,
  processCoalescedPointerMove,
  resolvePointerType,
  SHAPE_PINCH_BUFFER_MS,
  SHAPE_PINCH_MOVE_PX,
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
  tryHandleShapeDownOp,
  tryHandleStickerDownOp,
} from './pointer-lifecycle-ops';
import {
  type ActivePenStrokeMeta,
  createActivePenStrokeMeta,
  handlePenPointerMoveEntryOp,
  preparePenContactDownOp,
} from './stylus-button-ops';
import { StylusHoverPreview } from './stylus-hover-preview';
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
  #suppressedPenPointers = new Set<number>();
  #midAirBarrelPointers = new Set<number>();
  #penContactPointers = new Set<number>();
  #penDownSawButtons = new Set<number>();
  #activeStrokeParamsByPointer = new Map<number, ActiveBrushParams>();
  #activePenStrokeMeta = new Map<number, ActivePenStrokeMeta>();
  #telemetry = new StylusTelemetryTracker();
  #strokeSession = new StrokeInputSession();
  #extendBatcher: StrokeExtendBatcher;
  #hoverPreview: StylusHoverPreview;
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
    this.#hoverPreview = new StylusHoverPreview(stage, canvas, stack, {
      isOverlayBlocked: callbacks.isHoverOverlayBlocked,
      isReducedMotion: callbacks.isReducedMotion,
      isShapeArmed: callbacks.isShapeArmed,
    });
    this.#lifecycleHost = {
      machine: this.machine,
      canvas: this.#canvas,
      stack: this.#stack,
      callbacks: this.#callbacks,
      downClientPos: this.#downClientPos,
      lastClientPos: this.#lastClientPos,
      suppressedTouchPointers: this.#suppressedTouchPointers,
      suppressedPenPointers: this.#suppressedPenPointers,
      midAirBarrelPointers: this.#midAirBarrelPointers,
      strokeSession: this.#strokeSession,
      extendBatcher: this.#extendBatcher,
      pinchCtrl: this.#pinchCtrl,
      telemetry: this.#telemetry,
      activeStrokeParamsByPointer: this.#activeStrokeParamsByPointer,
      activePenStrokeMeta: this.#activePenStrokeMeta,
      penDownSawButtons: this.#penDownSawButtons,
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
      setPendingStickerCandidate: (cand) => {
        this.#pendingStickerCandidate = cand;
      },
      getPendingShapeCandidate: () => this.#pendingShapeCandidate,
      setPendingShapeCandidate: (cand) => {
        this.#pendingShapeCandidate = cand;
      },
      clearPendingStickerCandidate: () => this.#clearPendingStickerCandidate(),
      clearPendingShapeCandidate: () => this.#clearPendingShapeCandidate(),
      ownsPointer: (pid) => this.#ownsPointer(pid),
      addPenContactPointer: (pid) => {
        this.#penContactPointers.add(pid);
      },
      consumePenContactPointer: (pid) => this.#penContactPointers.delete(pid),
      clearPenContactPointers: () => this.#penContactPointers.clear(),
      cleanupPointerTracking: (pid) => this.#cleanupPointerTracking(pid),
      recordLastClientPos: (pid, x, y) => this.#recordLastClientPos(pid, x, y),
      capturePointer: (pid) => this.#capturePointer(pid),
      getDisplayCssScale: () => this.#getDisplayCssScale(),
      hideHoverPreview: () => this.#hoverPreview.hide(),
      updateHoverFromEvent: (ev) => this.#updateHoverFromEvent(ev),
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
      telemetry: this.#telemetry,
      downClientPos: this.#downClientPos,
      activeStrokeParamsByPointer: this.#activeStrokeParamsByPointer,
      activePenStrokeMeta: this.#activePenStrokeMeta,
      fireTapOnlyTool: (tool, cx, cy) => this.#fireTapOnlyTool(tool, cx, cy),
      hideHoverPreview: () => this.#hoverPreview.hide(),
      invalidateHoverLayout: () => this.#hoverPreview.invalidateLayout(),
      syncToolbarLock: () => this.#syncToolbarLock(),
    };
    this.#coalescedMoveHost = {
      machine: this.machine,
      stack: this.#stack,
      strokeSession: this.#strokeSession,
      extendBatcher: this.#extendBatcher,
      telemetry: this.#telemetry,
      downClientPos: this.#downClientPos,
      activeStrokeParamsByPointer: this.#activeStrokeParamsByPointer,
      viewportWidth: this.#vpWidth,
      viewportHeight: this.#vpHeight,
      ownsPointer: (pid) => this.#ownsPointer(pid),
      recordLastClientPos: (pid, x, y) => this.#recordLastClientPos(pid, x, y),
      dispatchActions: (acts, ev, prms, ts, ovMeta, fbEv) =>
        this.#dispatchActions(acts, ev, prms, ts, ovMeta, fbEv),
      syncToolbarLock: () => this.#syncToolbarLock(),
    };
    this.#attachListeners();
  }

  #cleanupPointerTracking(pointerId: number): void {
    this.#telemetry.delete(pointerId);
    this.#activeStrokeParamsByPointer.delete(pointerId);
    this.#activePenStrokeMeta.delete(pointerId);
    this.#penDownSawButtons.delete(pointerId);
    this.#midAirBarrelPointers.delete(pointerId);
  }

  /** Synchronously hides the live stylus hover cursor (call when opening overlays/dialogs/sheets). */
  hideHoverPreview(): void {
    this.#hoverPreview.hide();
  }

  /** Refreshes the live stylus hover cursor after off-hand tool/color/size/edge changes. */
  refreshHoverPreview(): void {
    this.#hoverPreview.refresh(this.#callbacks.getParams(), this.#telemetry.hasDeviceSeenTwist());
  }

  /** Invalidates cached `.paper-mat` hover origin (call on camera zoom/pan/viewport changes). */
  invalidateHoverLayout(): void {
    this.#hoverPreview.invalidateLayout();
  }

  dispose(): void {
    this.#listenerAbort.abort();
    this.#hoverPreview.dispose();
    this.#clearPendingStickerCandidate();
    this.#clearPendingShapeCandidate();
    this.#pinchCtrl.dispose();
    this.#extendBatcher.dispose();
    this.#strokeSession.clear();
    this.#telemetry.reset();
    this.#downClientPos.clear();
    this.#lastClientPos.clear();
    this.#suppressedTouchPointers.clear();
    this.#suppressedPenPointers.clear();
    this.#midAirBarrelPointers.clear();
    this.#penContactPointers.clear();
    this.#penDownSawButtons.clear();
    this.#activeStrokeParamsByPointer.clear();
    this.#activePenStrokeMeta.clear();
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
    fallbackNowMs = performance.now(),
    overrideStartMeta?: PointerSampleMeta,
    fallbackEvent?: PointerEvent
  ): void {
    dispatchPointerMachineActions(
      this.#actionDispatchHost,
      actions,
      e,
      params,
      fallbackNowMs,
      overrideStartMeta,
      fallbackEvent
    );
  }

  #updateHoverFromEvent(e: PointerEvent): void {
    const params = this.#callbacks.getParams();
    const norm = this.#telemetry.normalize(e, { isHover: true });
    this.#hoverPreview.updateFromEvent(e, norm, params, this.#telemetry.hasDeviceSeenTwist());
  }

  #syncViewportDims = (): void => {
    if (typeof window === 'undefined') return;
    this.#vpWidth = window.innerWidth;
    this.#vpHeight = window.innerHeight;
    this.#lifecycleHost.viewportWidth = this.#vpWidth;
    this.#lifecycleHost.viewportHeight = this.#vpHeight;
    this.#coalescedMoveHost.viewportWidth = this.#vpWidth;
    this.#coalescedMoveHost.viewportHeight = this.#vpHeight;
    this.#hoverPreview.invalidateLayout();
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
      'pointerenter',
      (e) => {
        if (e.pointerType === 'pen') this.#hoverPreview.invalidateLayout();
      },
      { signal }
    );
    this.#canvas.addEventListener(
      'pointerleave',
      (e) => {
        if (e.pointerType === 'pen') {
          this.#midAirBarrelPointers.delete(e.pointerId);
          this.#hoverPreview.hide();
        }
      },
      { signal }
    );
    this.#canvas.addEventListener(
      'pointerout',
      (e) => {
        if (e.pointerType === 'pen' && !this.#ownsPointer(e.pointerId)) {
          this.#midAirBarrelPointers.delete(e.pointerId);
          this.#hoverPreview.hide();
        }
      },
      { signal }
    );

    this.#canvas.addEventListener(
      'pointerdown',
      (e) => {
        const pType = resolvePointerType(e.pointerType);
        if (pType === 'mouse' && e.button > 0) return;
        if (pType === 'pen' && !isAllowedPenButton(e.button)) return;
        if (pType === 'pen' && isMidAirBarrelHover(e)) {
          if (!this.#ownsPointer(e.pointerId)) {
            this.#midAirBarrelPointers.add(e.pointerId);
            this.#updateHoverFromEvent(e);
          }
          return;
        }
        this.#hoverPreview.hide();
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
            if (pType === 'pen') this.#suppressedPenPointers.add(e.pointerId);
            return;
          }
        }

        let effectiveParams = params;
        let penButtonMode: StylusButtonMode = 'tip';
        let isHardwareEraser = false;
        if (pType === 'pen') {
          const penPrep = preparePenContactDownOp(this.#lifecycleHost, e, params, nowMs);
          effectiveParams = penPrep.effectiveParams;
          penButtonMode = penPrep.penButtonMode;
          isHardwareEraser = penPrep.isHardwareEraser;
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

        const recordPenMeta = (mode: StylusButtonMode) => {
          this.#activePenStrokeMeta.set(
            e.pointerId,
            createActivePenStrokeMeta(e.pointerId, nowMs, sampleInput, e, mode, false, -1)
          );
        };

        if (
          !isHardwareEraser &&
          !promotedPendingCandidate &&
          !this.machine.isPalmInput(sampleInput) &&
          !this.machine.hasActiveTouchOrGesture() &&
          this.#activeShapePointerId === null &&
          this.#pendingShapeCandidate === null &&
          tryHandleShapeDownOp(
            this.#lifecycleHost,
            e,
            sampleInput,
            allowGesture,
            nowMs,
            penButtonMode,
            recordPenMeta
          )
        ) {
          return;
        }

        if (
          !isHardwareEraser &&
          !promotedPendingCandidate &&
          this.#stack.stickers.getInstances().length > 0 &&
          !this.machine.isPalmInput(sampleInput) &&
          !this.machine.hasActiveTouchOrGesture() &&
          this.#activeStickerDragPointerId === null &&
          this.#pendingStickerCandidate === null &&
          this.#pendingShapeCandidate === null &&
          tryHandleStickerDownOp(
            this.#lifecycleHost,
            e,
            sampleInput,
            params,
            allowGesture,
            nowMs,
            penButtonMode,
            recordPenMeta
          )
        ) {
          return;
        }

        if (effectiveParams.tool === 'bucket' || effectiveParams.tool === 'eyedropper') {
          if (pType === 'pen') {
            this.#suppressedPenPointers.add(e.pointerId);
            this.#midAirBarrelPointers.delete(e.pointerId);
            this.#fireTapOnlyTool(effectiveParams.tool, e.clientX, e.clientY);
            return;
          }
          if (this.machine.isPalmInput(sampleInput)) {
            this.#downClientPos.delete(e.pointerId);
            return;
          }
          if (pType === 'mouse') {
            if (this.machine.hasActiveTouchOrGesture()) return;
            this.#fireTapOnlyTool(effectiveParams.tool, e.clientX, e.clientY);
            return;
          }
          this.#downClientPos.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }

        if (pType === 'pen') {
          this.#activePenStrokeMeta.set(
            e.pointerId,
            createActivePenStrokeMeta(e.pointerId, nowMs, sampleInput, e, penButtonMode, isHardwareEraser, 0)
          );
        }
        const actions = this.machine.handleDown(sampleInput, {
          pinchZoomEnabled: effectiveParams.pinchZoomEnabled,
          allowTwoFingerPan,
        });
        if (this.machine.hasPointer(e.pointerId)) {
          this.#recordLastClientPos(e.pointerId, e.clientX, e.clientY);
          this.#capturePointer(e.pointerId);
        }
        if (!this.machine.hasPointer(e.pointerId) || this.machine.isPalmRejected(e.pointerId)) {
          this.#downClientPos.delete(e.pointerId);
        }
        this.#dispatchActions(actions, e, effectiveParams, nowMs);
      },
      { signal }
    );

    this.#canvas.addEventListener(
      'pointermove',
      (e) => {
        const pType = resolvePointerType(e.pointerType);
        if (pType === 'mouse') {
          this.#hoverPreview.hide();
          if (e.buttons === 0) {
            if (this.#ownsPointer(e.pointerId)) {
              handlePointerEndOp(this.#lifecycleHost, e, this.#lastClientPos.get(e.pointerId));
            }
            return;
          }
        }
        const moveNowMs = performance.now();
        if (pType === 'pen') {
          if (handlePenPointerMoveEntryOp(this.#lifecycleHost, e, moveNowMs) === 'handled') return;
        } else if (!this.#ownsPointer(e.pointerId)) {
          return;
        }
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
        const params = this.#activeStrokeParamsByPointer.get(e.pointerId) ?? this.#callbacks.getParams();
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
            this.#cleanupPointerTracking(e.pointerId);
            return;
          }
          const downActs = this.machine.handleDown(pending.downSample, {
            pinchZoomEnabled: params.pinchZoomEnabled,
            allowTwoFingerPan: params.allowTwoFingerPan ?? this.#stack.getZoom() > 1,
          });
          if (!this.machine.hasPointer(e.pointerId)) {
            this.#lastClientPos.delete(e.pointerId);
            this.#cleanupPointerTracking(e.pointerId);
            return;
          }
          this.#dispatchActions(
            downActs,
            pending.downEvent,
            params,
            pending.downSample.timestampMs,
            pending.downMeta
          );
        }

        processCoalescedPointerMove(this.#coalescedMoveHost, e, params, moveNowMs);
      },
      { signal }
    );

    attachPointerWindowLifecycleListeners(this.#lifecycleHost, signal);
  }
}

export { bindTactileButtonTap } from './tactile-tap';
