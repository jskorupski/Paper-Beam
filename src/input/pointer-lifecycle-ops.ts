import type { StrokeInputSession } from '../core/stroke-smoother';
import type { StylusButtonMode, StylusTelemetryTracker } from '../core/stylus-telemetry';
import type { CanvasStack } from '../render/canvas-stack';
import type { PinchGestureController } from './pinch-gesture-controller';
import {
  type ActiveBrushParams,
  type ActiveTouchTakeoverMeta,
  buildNormalizedSampleMeta,
  buildPointerSampleInput,
  classifyActiveDragDown,
  createTouchTakeoverMeta,
  type PendingShapeCandidate,
  type PendingStickerCandidate,
  type PointerControllerCallbacks,
  resolvePointerType,
  SHAPE_PINCH_BUFFER_MS,
  STICKER_HOLD_DRAG_MS,
  type StrokeExtendBatcher,
} from './pointer-helpers';
import type { ActivePenStrokeMeta } from './stylus-button-ops';
import type { MachineAction, PointerSampleInput, TouchStateMachine } from './touch-state-machine';

export interface PointerLifecycleHost {
  readonly machine: TouchStateMachine;
  readonly canvas: HTMLCanvasElement;
  readonly stack: CanvasStack;
  readonly callbacks: PointerControllerCallbacks;
  readonly downClientPos: Map<number, { x: number; y: number }>;
  readonly lastClientPos: Map<number, { x: number; y: number }>;
  readonly suppressedTouchPointers: Set<number>;
  readonly suppressedPenPointers: Set<number>;
  readonly midAirBarrelPointers?: Set<number>;
  readonly strokeSession: StrokeInputSession;
  readonly extendBatcher: StrokeExtendBatcher;
  readonly pinchCtrl: PinchGestureController;
  readonly telemetry: StylusTelemetryTracker;
  readonly activeStrokeParamsByPointer: Map<number, ActiveBrushParams>;
  readonly activePenStrokeMeta: Map<number, ActivePenStrokeMeta>;
  readonly penDownSawButtons: Set<number>;
  viewportWidth?: number;
  viewportHeight?: number;
  getActiveStickerDragPointerId(): number | null;
  setActiveStickerDragPointerId(id: number | null): void;
  getActiveShapePointerId(): number | null;
  setActiveShapePointerId(id: number | null): void;
  getActiveStickerTouchMeta(): ActiveTouchTakeoverMeta | null;
  setActiveStickerTouchMeta(meta: ActiveTouchTakeoverMeta | null): void;
  getActiveShapeTouchMeta(): ActiveTouchTakeoverMeta | null;
  setActiveShapeTouchMeta(meta: ActiveTouchTakeoverMeta | null): void;
  getDeselectedTouchMeta(): ActiveTouchTakeoverMeta | null;
  setDeselectedTouchMeta(meta: ActiveTouchTakeoverMeta | null): void;
  getPendingStickerCandidate(): PendingStickerCandidate | null;
  setPendingStickerCandidate(cand: PendingStickerCandidate | null): void;
  getPendingShapeCandidate(): PendingShapeCandidate | null;
  setPendingShapeCandidate(cand: PendingShapeCandidate | null): void;
  clearPendingStickerCandidate(): PendingStickerCandidate | null;
  clearPendingShapeCandidate(): PendingShapeCandidate | null;
  ownsPointer(pointerId: number): boolean;
  addPenContactPointer(pointerId: number): void;
  consumePenContactPointer(pointerId: number): boolean;
  clearPenContactPointers?: () => void;
  cleanupPointerTracking(pointerId: number): void;
  recordLastClientPos(pointerId: number, x: number, y: number): void;
  capturePointer(pointerId: number): void;
  getDisplayCssScale(): number;
  hideHoverPreview(): void;
  updateHoverFromEvent(e: PointerEvent): void;
  dispatchActions(
    actions: readonly MachineAction[],
    e?: PointerEvent,
    params?: ActiveBrushParams,
    fallbackNowMs?: number
  ): void;
  feedDownSampleToMachine(
    downSample: PointerSampleInput,
    downEvent: PointerEvent,
    params: ActiveBrushParams,
    allowTwoFingerPan: boolean
  ): void;
  syncToolbarLock(): void;
}

export function promotePendingShapeCandidateOp(
  host: PointerLifecycleHost,
  pointerId: number,
  moveClientPos?: { x: number; y: number }
): boolean {
  const pending = host.getPendingShapeCandidate();
  if (!pending || pending.pointerId !== pointerId) return false;
  host.clearPendingShapeCandidate();
  const downPt = host.stack.clientToLogical(pending.downClientX, pending.downClientY);
  if (!host.callbacks.onShapePointerDown?.(downPt)) {
    host.lastClientPos.delete(pointerId);
    host.syncToolbarLock();
    return false;
  }
  host.setActiveShapePointerId(pointerId);
  host.setActiveShapeTouchMeta(
    createTouchTakeoverMeta(pointerId, pending.downSample, pending.downEvent, pending.downMs, {
      lastX: moveClientPos?.x,
      lastY: moveClientPos?.y,
      isTrail: Boolean(host.callbacks.isShapeTrailMode?.()),
    })
  );
  if (moveClientPos) {
    host.callbacks.onShapePointerMove?.(host.stack.clientToLogical(moveClientPos.x, moveClientPos.y));
  }
  host.syncToolbarLock();
  return true;
}

export function resolveActiveTouchDragOnDownOp(
  host: PointerLifecycleHost,
  kind: 'shape' | 'sticker',
  sample: PointerSampleInput,
  allowGesture: boolean,
  params: ActiveBrushParams,
  allowTwoFingerPan: boolean
): 'none' | 'promoted' | 'pen-cancelled' | 'block' {
  const activeId = kind === 'shape' ? host.getActiveShapePointerId() : host.getActiveStickerDragPointerId();
  const meta = kind === 'shape' ? host.getActiveShapeTouchMeta() : host.getActiveStickerTouchMeta();
  const action = classifyActiveDragDown({
    activeId,
    meta,
    sample,
    allowGesture,
    isPalm: host.machine.isPalmInput(sample),
    maxTravelPx: kind === 'shape' ? 44 : 24,
    disallowTrail: kind === 'shape',
  });
  if (action === 'none' || action === 'block') return action;
  if (action === 'pen-cancel' && activeId !== null) {
    host.downClientPos.delete(activeId);
    host.lastClientPos.delete(activeId);
  }
  if (kind === 'shape') {
    host.setActiveShapePointerId(null);
    host.setActiveShapeTouchMeta(null);
    host.callbacks.onShapePointerCancel?.();
  } else {
    host.setActiveStickerDragPointerId(null);
    host.setActiveStickerTouchMeta(null);
    host.callbacks.onStickerDragCancel?.();
  }
  if (action === 'promote' && meta) {
    host.feedDownSampleToMachine(meta.downSample, meta.downEvent, params, allowTwoFingerPan);
    return 'promoted';
  }
  host.syncToolbarLock();
  return 'pen-cancelled';
}

export function tryHandleShapeDownOp(
  host: PointerLifecycleHost,
  e: PointerEvent,
  sampleInput: PointerSampleInput,
  allowGesture: boolean,
  nowMs: number,
  penButtonMode: StylusButtonMode,
  recordPenMeta: (buttonMode: StylusButtonMode) => void
): boolean {
  if (sampleInput.pointerType === 'touch' && allowGesture && host.callbacks.isShapeArmed?.()) {
    const timerId = window.setTimeout(() => {
      promotePendingShapeCandidateOp(host, e.pointerId);
    }, SHAPE_PINCH_BUFFER_MS);
    host.setPendingShapeCandidate({
      pointerId: e.pointerId,
      downSample: sampleInput,
      downEvent: e,
      downClientX: e.clientX,
      downClientY: e.clientY,
      downMs: nowMs,
      timerId,
    });
    host.recordLastClientPos(e.pointerId, e.clientX, e.clientY);
    host.syncToolbarLock();
    host.capturePointer(e.pointerId);
    return true;
  }
  const pt = host.stack.clientToLogical(e.clientX, e.clientY);
  if (host.callbacks.onShapePointerDown?.(pt)) {
    host.setActiveShapePointerId(e.pointerId);
    host.setActiveShapeTouchMeta(
      sampleInput.pointerType === 'touch'
        ? createTouchTakeoverMeta(e.pointerId, sampleInput, e, nowMs, {
            isTrail: Boolean(host.callbacks.isShapeTrailMode?.()),
          })
        : null
    );
    if (sampleInput.pointerType === 'pen') recordPenMeta(penButtonMode);
    host.recordLastClientPos(e.pointerId, e.clientX, e.clientY);
    host.syncToolbarLock();
    host.capturePointer(e.pointerId);
    return true;
  }
  return false;
}

export function tryHandleStickerDownOp(
  host: PointerLifecycleHost,
  e: PointerEvent,
  sampleInput: PointerSampleInput,
  params: ActiveBrushParams,
  allowGesture: boolean,
  nowMs: number,
  penButtonMode: StylusButtonMode,
  recordPenMeta: (buttonMode: StylusButtonMode) => void
): boolean {
  const pt = host.stack.clientToLogical(e.clientX, e.clientY);
  const stickerResult = host.callbacks.onTrySelectOrDragStickerDown?.(pt, host.getDisplayCssScale());
  if (stickerResult === 'deselected') {
    if (sampleInput.pointerType === 'touch') {
      host.suppressedTouchPointers.add(e.pointerId);
      host.setDeselectedTouchMeta(
        allowGesture ? createTouchTakeoverMeta(e.pointerId, sampleInput, e, nowMs) : null
      );
    } else if (sampleInput.pointerType === 'pen') {
      host.suppressedPenPointers?.add?.(e.pointerId);
      host.midAirBarrelPointers?.delete?.(e.pointerId);
    }
    return true;
  }
  if (stickerResult && typeof stickerResult === 'object' && stickerResult.kind === 'candidate') {
    const downMeta = buildNormalizedSampleMeta(
      host.telemetry,
      e,
      params.tool,
      params.brushEdge,
      e.pointerId,
      { isPointerDown: true }
    );
    const timerId = window.setTimeout(() => {
      const current = host.getPendingStickerCandidate();
      if (!current || current.pointerId !== e.pointerId) return;
      host.setPendingStickerCandidate(null);
      const logicalPt = host.stack.clientToLogical(current.downClientX, current.downClientY);
      if (host.callbacks.onCommitStickerCandidate?.(current.stickerId, logicalPt, true)) {
        host.setActiveStickerDragPointerId(e.pointerId);
        host.setActiveStickerTouchMeta(
          current.downSample.pointerType === 'touch'
            ? createTouchTakeoverMeta(e.pointerId, current.downSample, current.downEvent, 0, {
                arcTravel: Number.POSITIVE_INFINITY,
              })
            : null
        );
      } else {
        host.lastClientPos.delete(e.pointerId);
      }
      host.syncToolbarLock();
    }, STICKER_HOLD_DRAG_MS);
    host.setPendingStickerCandidate({
      pointerId: e.pointerId,
      stickerId: stickerResult.stickerId,
      downSample: sampleInput,
      downEvent: e,
      downMeta,
      downClientX: e.clientX,
      downClientY: e.clientY,
      timerId,
    });
    if (sampleInput.pointerType === 'pen') recordPenMeta(penButtonMode);
    host.recordLastClientPos(e.pointerId, e.clientX, e.clientY);
    host.syncToolbarLock();
    host.capturePointer(e.pointerId);
    return true;
  }
  if (stickerResult === 'handled' || stickerResult === true) {
    host.setActiveStickerDragPointerId(e.pointerId);
    host.setActiveStickerTouchMeta(
      sampleInput.pointerType === 'touch' ? createTouchTakeoverMeta(e.pointerId, sampleInput, e, nowMs) : null
    );
    if (sampleInput.pointerType === 'pen') recordPenMeta(penButtonMode);
    host.recordLastClientPos(e.pointerId, e.clientX, e.clientY);
    host.syncToolbarLock();
    host.capturePointer(e.pointerId);
    return true;
  }
  return false;
}

export function handlePointerEndOp(
  host: PointerLifecycleHost,
  e: PointerEvent,
  overrideClientPos?: { x: number; y: number }
): void {
  const pType = resolvePointerType(e.pointerType);
  const nowMs = performance.now();
  const owned = host.ownsPointer(e.pointerId);
  const hadPenContact = Boolean(host.consumePenContactPointer?.(e.pointerId));
  // Refresh 400ms palm cooldown strictly for real pen contacts (never unowned mid-air barrel releases).
  if (pType === 'pen' && (owned || hadPenContact)) {
    host.machine.refreshPenActivity(nowMs);
  }
  host.suppressedTouchPointers.delete(e.pointerId);
  host.suppressedPenPointers?.delete?.(e.pointerId);
  if (host.getDeselectedTouchMeta()?.pointerId === e.pointerId) host.setDeselectedTouchMeta(null);
  if (!owned) {
    host.cleanupPointerTracking?.(e.pointerId);
    return;
  }
  const clientX =
    overrideClientPos?.x ??
    (Number.isFinite(e.clientX) ? e.clientX : (host.lastClientPos.get(e.pointerId)?.x ?? 0));
  const clientY =
    overrideClientPos?.y ??
    (Number.isFinite(e.clientY) ? e.clientY : (host.lastClientPos.get(e.pointerId)?.y ?? 0));
  host.lastClientPos.delete(e.pointerId);
  const pendingShape = host.getPendingShapeCandidate();
  if (pendingShape && pendingShape.pointerId === e.pointerId) {
    host.downClientPos.delete(e.pointerId);
    const pending = host.clearPendingShapeCandidate();
    if (pending) {
      const downPt = host.stack.clientToLogical(pending.downClientX, pending.downClientY);
      if (host.callbacks.onShapePointerDown?.(downPt)) {
        host.callbacks.onShapePointerUp?.(host.stack.clientToLogical(clientX, clientY));
      }
    }
    host.cleanupPointerTracking(e.pointerId);
    host.syncToolbarLock();
    return;
  }
  const pendingSticker = host.getPendingStickerCandidate();
  if (pendingSticker && pendingSticker.pointerId === e.pointerId) {
    host.downClientPos.delete(e.pointerId);
    const pending = host.clearPendingStickerCandidate();
    if (pending) {
      const pt = host.stack.clientToLogical(clientX, clientY);
      host.callbacks.onCommitStickerCandidate?.(pending.stickerId, pt, false);
    }
    host.cleanupPointerTracking(e.pointerId);
    host.syncToolbarLock();
    return;
  }
  if (host.getActiveStickerDragPointerId() === e.pointerId) {
    host.downClientPos.delete(e.pointerId);
    host.setActiveStickerDragPointerId(null);
    host.setActiveStickerTouchMeta(null);
    host.callbacks.onStickerDragEnd?.();
    host.cleanupPointerTracking(e.pointerId);
    host.syncToolbarLock();
    return;
  }
  if (host.getActiveShapePointerId() === e.pointerId) {
    host.downClientPos.delete(e.pointerId);
    host.setActiveShapePointerId(null);
    host.setActiveShapeTouchMeta(null);
    const pt = host.stack.clientToLogical(clientX, clientY);
    host.callbacks.onShapePointerUp?.(pt);
    host.cleanupPointerTracking(e.pointerId);
    host.syncToolbarLock();
    return;
  }
  const w = Number.isFinite(e.width) ? e.width : 0;
  const h = Number.isFinite(e.height) ? e.height : 0;
  const effectiveParams = host.activeStrokeParamsByPointer?.get?.(e.pointerId) ?? host.callbacks.getParams();
  const actions = host.machine.handleUp(
    buildPointerSampleInput(
      e.pointerId,
      pType,
      clientX,
      clientY,
      w,
      h,
      nowMs,
      host.viewportWidth,
      host.viewportHeight
    )
  );
  host.dispatchActions(actions, e, effectiveParams, nowMs);
  // P1-1: delete per-pointer tracking maps strictly AFTER dispatchActions finishes pointerup carry-forward.
  host.downClientPos.delete(e.pointerId);
  host.cleanupPointerTracking?.(e.pointerId);
}

export function handlePointerCancelOp(host: PointerLifecycleHost, pointerId: number, e?: PointerEvent): void {
  host.hideHoverPreview?.();
  host.lastClientPos.delete(pointerId);
  host.consumePenContactPointer?.(pointerId);
  host.suppressedPenPointers?.delete?.(pointerId);
  if (host.getPendingShapeCandidate()?.pointerId === pointerId) {
    host.downClientPos.delete(pointerId);
    host.clearPendingShapeCandidate();
    host.cleanupPointerTracking?.(pointerId);
    return;
  }
  if (host.getPendingStickerCandidate()?.pointerId === pointerId) {
    host.downClientPos.delete(pointerId);
    host.clearPendingStickerCandidate();
    host.cleanupPointerTracking?.(pointerId);
    return;
  }
  if (host.getActiveStickerDragPointerId() === pointerId) {
    host.downClientPos.delete(pointerId);
    host.setActiveStickerDragPointerId(null);
    host.setActiveStickerTouchMeta(null);
    host.callbacks.onStickerDragEnd?.();
    host.cleanupPointerTracking?.(pointerId);
    host.syncToolbarLock();
    return;
  }
  if (host.getActiveShapePointerId() === pointerId) {
    host.downClientPos.delete(pointerId);
    host.setActiveShapePointerId(null);
    host.setActiveShapeTouchMeta(null);
    host.callbacks.onShapePointerCancel?.();
    host.cleanupPointerTracking?.(pointerId);
    host.syncToolbarLock();
    return;
  }
  host.extendBatcher.flush(pointerId);
  const nowMs = performance.now();
  const effectiveParams = host.activeStrokeParamsByPointer?.get?.(pointerId) ?? host.callbacks.getParams();
  const isTapOnlyTool = effectiveParams.tool === 'bucket' || effectiveParams.tool === 'eyedropper';
  const actions = host.machine.handleCancel(pointerId, {
    commitIfEstablished: !isTapOnlyTool,
    nowMs,
  });
  host.dispatchActions(actions, e, effectiveParams, nowMs);
  host.downClientPos.delete(pointerId);
  host.cleanupPointerTracking?.(pointerId);
  host.syncToolbarLock();
}

export function resetAllActivePointersOp(host: PointerLifecycleHost): void {
  host.hideHoverPreview?.();
  host.extendBatcher.flush();
  host.clearPendingStickerCandidate();
  host.clearPendingShapeCandidate();
  host.suppressedTouchPointers.clear();
  host.suppressedPenPointers?.clear?.();
  host.midAirBarrelPointers?.clear?.();
  host.clearPenContactPointers?.();
  host.setDeselectedTouchMeta(null);
  if (host.getActiveStickerDragPointerId() !== null) {
    host.setActiveStickerDragPointerId(null);
    host.setActiveStickerTouchMeta(null);
    host.callbacks.onStickerDragEnd?.();
  }
  if (host.getActiveShapePointerId() !== null) {
    host.setActiveShapePointerId(null);
    host.setActiveShapeTouchMeta(null);
    host.callbacks.onShapePointerCancel?.();
  }
  const params = host.callbacks.getParams();
  for (const pointerId of Array.from(host.strokeSession.keys())) {
    const tier = host.activeStrokeParamsByPointer?.get?.(pointerId)?.tier ?? params.tier;
    const cmd = host.stack.endStroke(pointerId, tier);
    if (cmd) host.callbacks.onStrokeEnd(cmd);
  }
  host.strokeSession.clear();
  host.downClientPos.clear();
  host.lastClientPos.clear();
  host.telemetry?.clearActivePointers?.();
  host.activeStrokeParamsByPointer?.clear?.();
  host.activePenStrokeMeta?.clear?.();
  host.penDownSawButtons?.clear?.();
  if (host.pinchCtrl.isActive()) {
    host.pinchCtrl.end(host.stack);
    host.callbacks.onGestureActiveChange?.(false);
  }
  host.machine.reset();
  host.syncToolbarLock();
}

export function attachPointerWindowLifecycleListeners(host: PointerLifecycleHost, signal: AbortSignal): void {
  const onEnd = (e: PointerEvent, override?: { x: number; y: number }) =>
    handlePointerEndOp(host, e, override);
  const resetAll = () => resetAllActivePointersOp(host);

  window.addEventListener('pointerup', onEnd, { signal });
  window.addEventListener(
    'pointercancel',
    (e) => {
      host.suppressedTouchPointers.delete(e.pointerId);
      host.suppressedPenPointers?.delete?.(e.pointerId);
      host.consumePenContactPointer?.(e.pointerId);
      if (e.pointerType === 'pen') host.hideHoverPreview?.();
      if (host.getDeselectedTouchMeta()?.pointerId === e.pointerId) host.setDeselectedTouchMeta(null);
      if (host.ownsPointer(e.pointerId)) {
        handlePointerCancelOp(host, e.pointerId, e);
      } else {
        host.cleanupPointerTracking?.(e.pointerId);
      }
    },
    { signal }
  );
  host.canvas.addEventListener(
    'lostpointercapture',
    (e) => {
      if (!host.ownsPointer(e.pointerId)) return;
      if (e.pointerType === 'touch' || e.pointerType === 'pen') {
        // Safari 27.2 fires lostpointercapture with (0,0) and mismatched timestamps; window listeners finish strokes.
        return;
      }
      if (e.pointerType === 'mouse' && e.buttons === 0) {
        onEnd(e, host.lastClientPos.get(e.pointerId));
      } else {
        handlePointerCancelOp(host, e.pointerId, e);
      }
    },
    { signal }
  );
  window.addEventListener('blur', resetAll, { signal });
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) resetAll();
    },
    { signal }
  );
}
