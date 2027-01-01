import type { StrokeInputSession } from '../core/stroke-smoother';
import type { CanvasStack } from '../render/canvas-stack';
import type { PinchGestureController } from './pinch-gesture-controller';
import {
  type ActiveBrushParams,
  type ActiveTouchTakeoverMeta,
  buildPointerSampleInput,
  classifyActiveDragDown,
  createTouchTakeoverMeta,
  type PendingShapeCandidate,
  type PendingStickerCandidate,
  type PointerControllerCallbacks,
  resolvePointerType,
  type StrokeExtendBatcher,
} from './pointer-helpers';
import type { MachineAction, PointerSampleInput, TouchStateMachine } from './touch-state-machine';

export interface PointerLifecycleHost {
  readonly machine: TouchStateMachine;
  readonly canvas: HTMLCanvasElement;
  readonly stack: CanvasStack;
  readonly callbacks: PointerControllerCallbacks;
  readonly downClientPos: Map<number, { x: number; y: number }>;
  readonly lastClientPos: Map<number, { x: number; y: number }>;
  readonly suppressedTouchPointers: Set<number>;
  readonly strokeSession: StrokeInputSession;
  readonly extendBatcher: StrokeExtendBatcher;
  readonly pinchCtrl: PinchGestureController;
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
  getPendingShapeCandidate(): PendingShapeCandidate | null;
  clearPendingStickerCandidate(): PendingStickerCandidate | null;
  clearPendingShapeCandidate(): PendingShapeCandidate | null;
  ownsPointer(pointerId: number): boolean;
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

export function handlePointerEndOp(
  host: PointerLifecycleHost,
  e: PointerEvent,
  overrideClientPos?: { x: number; y: number }
): void {
  const pType = resolvePointerType(e.pointerType);
  const nowMs = performance.now();
  if (pType === 'pen') {
    host.machine.refreshPenActivity(nowMs);
  }
  host.suppressedTouchPointers.delete(e.pointerId);
  if (host.getDeselectedTouchMeta()?.pointerId === e.pointerId) host.setDeselectedTouchMeta(null);
  if (!host.ownsPointer(e.pointerId)) return;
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
    host.syncToolbarLock();
    return;
  }
  if (host.getActiveStickerDragPointerId() === e.pointerId) {
    host.downClientPos.delete(e.pointerId);
    host.setActiveStickerDragPointerId(null);
    host.setActiveStickerTouchMeta(null);
    host.callbacks.onStickerDragEnd?.();
    host.syncToolbarLock();
    return;
  }
  if (host.getActiveShapePointerId() === e.pointerId) {
    host.downClientPos.delete(e.pointerId);
    host.setActiveShapePointerId(null);
    host.setActiveShapeTouchMeta(null);
    const pt = host.stack.clientToLogical(clientX, clientY);
    host.callbacks.onShapePointerUp?.(pt);
    host.syncToolbarLock();
    return;
  }
  const w = Number.isFinite(e.width) ? e.width : 0;
  const h = Number.isFinite(e.height) ? e.height : 0;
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
  host.dispatchActions(actions, e, host.callbacks.getParams(), nowMs);
  host.downClientPos.delete(e.pointerId);
}

export function handlePointerCancelOp(host: PointerLifecycleHost, pointerId: number, e?: PointerEvent): void {
  host.lastClientPos.delete(pointerId);
  if (host.getPendingShapeCandidate()?.pointerId === pointerId) {
    host.downClientPos.delete(pointerId);
    host.clearPendingShapeCandidate();
    return;
  }
  if (host.getPendingStickerCandidate()?.pointerId === pointerId) {
    host.downClientPos.delete(pointerId);
    host.clearPendingStickerCandidate();
    return;
  }
  if (host.getActiveStickerDragPointerId() === pointerId) {
    host.downClientPos.delete(pointerId);
    host.setActiveStickerDragPointerId(null);
    host.setActiveStickerTouchMeta(null);
    host.callbacks.onStickerDragEnd?.();
    host.syncToolbarLock();
    return;
  }
  if (host.getActiveShapePointerId() === pointerId) {
    host.downClientPos.delete(pointerId);
    host.setActiveShapePointerId(null);
    host.setActiveShapeTouchMeta(null);
    host.callbacks.onShapePointerCancel?.();
    host.syncToolbarLock();
    return;
  }
  host.extendBatcher.flush(pointerId);
  const nowMs = performance.now();
  const params = host.callbacks.getParams();
  const isTapOnlyTool = params.tool === 'bucket' || params.tool === 'eyedropper';
  const actions = host.machine.handleCancel(pointerId, {
    commitIfEstablished: !isTapOnlyTool,
    nowMs,
  });
  host.dispatchActions(actions, e, params, nowMs);
  host.downClientPos.delete(pointerId);
  host.syncToolbarLock();
}

export function resetAllActivePointersOp(host: PointerLifecycleHost): void {
  host.extendBatcher.flush();
  host.clearPendingStickerCandidate();
  host.clearPendingShapeCandidate();
  host.suppressedTouchPointers.clear();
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
    const cmd = host.stack.endStroke(pointerId, params.tier);
    if (cmd) host.callbacks.onStrokeEnd(cmd);
  }
  host.strokeSession.clear();
  host.downClientPos.clear();
  host.lastClientPos.clear();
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
      if (host.getDeselectedTouchMeta()?.pointerId === e.pointerId) host.setDeselectedTouchMeta(null);
      if (host.ownsPointer(e.pointerId)) handlePointerCancelOp(host, e.pointerId, e);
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
