import { finiteOr } from '../core/stroke-smoother';
import {
  classifyStylusButtonMode,
  resolveHardwareEraserSizePx,
  type StylusButtonMode,
  type StylusPointerEventLike,
} from '../core/stylus-telemetry';
import type { BrushEdgeMode } from '../core/types';
import { didPointerDownSeeButtons } from './craft-canvas-guard';
import {
  type ActiveBrushParams,
  buildNormalizedSampleMeta,
  buildPointerSampleInput,
} from './pointer-helpers';
import {
  handlePointerEndOp,
  type PointerLifecycleHost,
  resolveActiveTouchDragOnDownOp,
} from './pointer-lifecycle-ops';
import type { PointerSampleInput } from './touch-state-machine';

/** Samsung S Pen / Wacom grace window where late barrel press cancels nascent tip mark (`P0-6`). */
export const SPEN_BARREL_GRACE_MS = 60;
/** Maximum travel distance (CSS px) allowed for late barrel-button grace transition (`P0-6`). */
export const SPEN_BARREL_GRACE_TRAVEL_PX = 12;

export interface ActivePenStrokeMeta {
  pointerId: number;
  downMs: number;
  downClientX: number;
  downClientY: number;
  arcTravelPx: number;
  lastClientX: number;
  lastClientY: number;
  buttonMode: StylusButtonMode;
  isHardwareEraser: boolean;
  slotIndex: number;
  downSample: PointerSampleInput;
  downEvent: PointerEvent;
}

export type StylusGraceTransitionHost = PointerLifecycleHost;

/** Returns true when a classified pen button mode requests Momentary Soft Eraser. */
export function isHardwareEraseButtonMode(mode: StylusButtonMode): boolean {
  return mode === 'eraser_tail' || mode === 'barrel';
}

/** Returns true when a pen event carries an active hardware eraser tail or barrel button signal. */
export function hasHardwareEraseSignal(e: StylusPointerEventLike): boolean {
  return e.pointerType === 'pen' && isHardwareEraseButtonMode(classifyStylusButtonMode(e));
}

/** Resolves the Studio/tier-safe eraser edge profile for Momentary Soft Eraser without mutating prefs. */
export function resolveHardwareEraserEdge(base: ActiveBrushParams): BrushEdgeMode {
  if (base.tier !== 'studio') return 'sharp';
  if (base.eraserBrushEdge === 'soft' || base.eraserBrushEdge === 'sharp') return base.eraserBrushEdge;
  return base.tool === 'eraser' && base.brushEdge === 'soft' ? 'soft' : 'sharp';
}

/**
 * Builds per-pointer Momentary Soft Eraser parameters without mutating `prefs.activeTool` or toolbar state.
 * Enforces comfortable minimum eraser size (`>= 18px`, capped `<= 48px` in Play), full opacity (`1`),
 * and tier-appropriate edge softness (`resolveHardwareEraserEdge`).
 */
export function resolveHardwareEraserParams(base: ActiveBrushParams): ActiveBrushParams {
  return {
    tier: base.tier,
    tool: 'eraser',
    subMode: base.subMode,
    color: base.color,
    sizePx: resolveHardwareEraserSizePx(base.sizePx, base.tier),
    opacity: 1,
    brushEdge: resolveHardwareEraserEdge(base),
    eraserBrushEdge: base.eraserBrushEdge,
    pinchZoomEnabled: base.pinchZoomEnabled,
    allowTwoFingerPan: base.allowTwoFingerPan,
    maxPinchZoom: base.maxPinchZoom,
    reducedMotion: base.reducedMotion,
  };
}

export function createActivePenStrokeMeta(
  pointerId: number,
  downMs: number,
  downSample: PointerSampleInput,
  downEvent: PointerEvent,
  buttonMode: StylusButtonMode,
  isHardwareEraser: boolean,
  slotIndex: number
): ActivePenStrokeMeta {
  return {
    pointerId,
    downMs,
    downClientX: downSample.clientX,
    downClientY: downSample.clientY,
    arcTravelPx: 0,
    lastClientX: downSample.clientX,
    lastClientY: downSample.clientY,
    buttonMode,
    isHardwareEraser,
    slotIndex,
    downSample,
    downEvent,
  };
}

export function updateActivePenStrokeTravel(
  meta: ActivePenStrokeMeta,
  clientX: number,
  clientY: number
): void {
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
  meta.arcTravelPx += Math.hypot(clientX - meta.lastClientX, clientY - meta.lastClientY);
  meta.lastClientX = clientX;
  meta.lastClientY = clientY;
}

export function isWithinBarrelGraceWindow(
  meta: ActivePenStrokeMeta,
  nowMs: number,
  clientX: number,
  clientY: number
): boolean {
  const elapsedMs = nowMs - meta.downMs;
  if (elapsedMs > SPEN_BARREL_GRACE_MS) return false;
  const directDist =
    Number.isFinite(clientX) && Number.isFinite(clientY)
      ? Math.hypot(clientX - meta.downClientX, clientY - meta.downClientY)
      : 0;
  return Math.max(meta.arcTravelPx, directDist) < SPEN_BARREL_GRACE_TRAVEL_PX;
}

/**
 * Handles mid-stroke hardware barrel/tail transitions (`P0-6`) & thumb-slip latching:
 * - Already in Momentary Eraser: stays latched in Eraser until `pointerup` even if thumb slips off barrel.
 * - Normal tip past `60ms` or `>= 12px`: ignores accidental barrel bumps and keeps drawing.
 * - Normal tip within `<= 60ms` AND `< 12px`: cancels nascent Sticker candidate/drag, active Shape,
 *   or active brush stroke (reusing the existing `TouchStateMachine` `DRAWING` slot with zero spurious
 *   `end_stroke` or Undo entry!) and cleanly restarts as Momentary Soft Eraser.
 */
export function tryTransitionPenToHardwareEraserOp(
  host: StylusGraceTransitionHost,
  e: PointerEvent,
  baseParams: ActiveBrushParams,
  nowMs: number
): 'none' | 'transitioned' {
  const pointerId = e.pointerId;
  const meta = host.activePenStrokeMeta.get(pointerId);
  if (!meta) return 'none';
  updateActivePenStrokeTravel(meta, e.clientX, e.clientY);

  // Thumb-slip barrel latch: once erasing, stay erasing until pointerup/cancel.
  if (meta.isHardwareEraser) return 'none';

  // Ignore non-erase moves or accidental bumps after the 60ms / 12px S Pen grace window.
  if (!hasHardwareEraseSignal(e) || !isWithinBarrelGraceWindow(meta, nowMs, e.clientX, e.clientY)) {
    return 'none';
  }

  const eraserParams = resolveHardwareEraserParams(baseParams);
  const mode = classifyStylusButtonMode(e);
  meta.isHardwareEraser = true;
  meta.buttonMode = isHardwareEraseButtonMode(mode) ? mode : 'barrel';
  host.activeStrokeParamsByPointer.set(pointerId, eraserParams);

  const allowTwoFingerPan = eraserParams.allowTwoFingerPan ?? host.stack.getZoom() > 1;
  const pendingSticker = host.getPendingStickerCandidate();
  if (pendingSticker && pendingSticker.pointerId === pointerId) {
    host.clearPendingStickerCandidate();
    const acts = host.machine.handleDown(pendingSticker.downSample, {
      pinchZoomEnabled: eraserParams.pinchZoomEnabled,
      allowTwoFingerPan,
    });
    host.dispatchActions(acts, pendingSticker.downEvent, eraserParams, pendingSticker.downSample.timestampMs);
    return 'transitioned';
  }

  if (host.getActiveStickerDragPointerId() === pointerId) {
    host.setActiveStickerDragPointerId(null);
    host.setActiveStickerTouchMeta(null);
    host.callbacks.onStickerDragCancel?.();
    const acts = host.machine.handleDown(meta.downSample, {
      pinchZoomEnabled: eraserParams.pinchZoomEnabled,
      allowTwoFingerPan,
    });
    host.dispatchActions(acts, meta.downEvent, eraserParams, meta.downSample.timestampMs);
    return 'transitioned';
  }

  if (host.getActiveShapePointerId() === pointerId) {
    host.setActiveShapePointerId(null);
    host.setActiveShapeTouchMeta(null);
    host.callbacks.onShapePointerCancel?.();
    const acts = host.machine.handleDown(meta.downSample, {
      pinchZoomEnabled: eraserParams.pinchZoomEnabled,
      allowTwoFingerPan,
    });
    host.dispatchActions(acts, meta.downEvent, eraserParams, meta.downSample.timestampMs);
    return 'transitioned';
  }

  // Active brush stroke already owns a TouchStateMachine DRAWING slot: cancel render state and
  // restart Momentary Soft Eraser directly on the SAME slotIndex without re-invoking handleDown.
  host.extendBatcher.delete(pointerId);
  host.strokeSession.delete(pointerId);
  host.stack.cancelStroke(pointerId);

  if (!host.machine.hasPointer(pointerId)) {
    const acts = host.machine.handleDown(meta.downSample, {
      pinchZoomEnabled: eraserParams.pinchZoomEnabled,
      allowTwoFingerPan,
    });
    host.dispatchActions(acts, meta.downEvent, eraserParams, meta.downSample.timestampMs);
    return 'transitioned';
  }

  const startMs = meta.downSample.timestampMs;
  const raw0 = host.stack.clientToLogical(meta.downSample.clientX, meta.downSample.clientY);
  const sampleMeta = buildNormalizedSampleMeta(
    host.telemetry,
    e,
    eraserParams.tool,
    eraserParams.brushEdge,
    pointerId,
    { isPointerDown: true, fallbackEvent: meta.downEvent }
  );
  const q0 = host.strokeSession.start(pointerId, 'pen', raw0.x, raw0.y, startMs, startMs, sampleMeta);
  host.callbacks.onBeforeMarkStart?.();
  host.stack.beginStroke(
    pointerId,
    Math.max(0, meta.slotIndex),
    eraserParams.tool,
    eraserParams.subMode,
    eraserParams.color,
    eraserParams.sizePx,
    eraserParams.opacity,
    q0,
    eraserParams.brushEdge
  );
  host.callbacks.onStrokeSample(eraserParams.tool, 0.4);
  host.syncToolbarLock();
  return 'transitioned';
}

/**
 * Promotes an unowned mid-air barrel-hover pen (`P0-1`: Wacom/Windows Ink/USI chorded contact
 * `(buttons & 2) !== 0 && ((buttons & 1) !== 0 || pressure > 0)`) to Momentary Soft Eraser.
 */
export function promoteMidAirBarrelToEraserOp(
  host: PointerLifecycleHost,
  e: PointerEvent,
  nowMs: number
): void {
  host.midAirBarrelPointers?.delete?.(e.pointerId);
  host.hideHoverPreview();
  const params = host.callbacks.getParams();
  const allowTwoFingerPan = params.allowTwoFingerPan ?? host.stack.getZoom() > 1;
  const allowGesture = params.pinchZoomEnabled || allowTwoFingerPan;
  const sampleInput = buildPointerSampleInput(
    e.pointerId,
    'pen',
    e.clientX,
    e.clientY,
    finiteOr(e.width),
    finiteOr(e.height),
    nowMs,
    host.viewportWidth,
    host.viewportHeight
  );
  for (const kind of ['shape', 'sticker'] as const) {
    const outcome = resolveActiveTouchDragOnDownOp(
      host,
      kind,
      sampleInput,
      allowGesture,
      params,
      allowTwoFingerPan
    );
    if (outcome === 'block') return;
  }
  const suppressTap = host.callbacks.shouldSuppressCanvasTap?.() ?? false;
  host.callbacks.onFirstPointerDown();
  if (suppressTap) {
    host.suppressedPenPointers.add(e.pointerId);
    return;
  }
  host.addPenContactPointer(e.pointerId);
  host.setDeselectedTouchMeta(null);
  const penActs = host.machine.recordPenActivity(nowMs);
  if (penActs.length > 0) host.dispatchActions(penActs, e, params, nowMs);
  if (host.getPendingStickerCandidate()?.downSample.pointerType === 'touch') {
    host.clearPendingStickerCandidate();
  }
  if (host.getPendingShapeCandidate()?.downSample.pointerType === 'touch') {
    host.clearPendingShapeCandidate();
  }
  if (didPointerDownSeeButtons(e)) {
    host.penDownSawButtons.add(e.pointerId);
  }
  const eraserParams = resolveHardwareEraserParams(params);
  const mode = classifyStylusButtonMode(e);
  host.activeStrokeParamsByPointer.set(e.pointerId, eraserParams);
  host.activePenStrokeMeta.set(
    e.pointerId,
    createActivePenStrokeMeta(
      e.pointerId,
      nowMs,
      sampleInput,
      e,
      isHardwareEraseButtonMode(mode) ? mode : 'barrel',
      true,
      0
    )
  );
  const actions = host.machine.handleDown(sampleInput, {
    pinchZoomEnabled: eraserParams.pinchZoomEnabled,
    allowTwoFingerPan,
  });
  if (host.machine.hasPointer(e.pointerId)) {
    host.recordLastClientPos(e.pointerId, e.clientX, e.clientY);
    host.capturePointer(e.pointerId);
  }
  host.dispatchActions(actions, e, eraserParams, nowMs);
}

/**
 * Routes pen `pointermove` events cleanly between offscreen-lift recovery (`#penDownSawButtons`),
 * mid-air barrel contact promotion (`P0-1`), pure hover preview (never refreshing 400ms palm cooldown!),
 * and owned contact strokes + 60ms/12px S Pen grace (`P0-6`).
 * Returns `'handled'` when the caller should return early, or `'continue'` for owned stroke/drag processing.
 */
export function handlePenPointerMoveEntryOp(
  host: PointerLifecycleHost,
  e: PointerEvent,
  moveNowMs: number
): 'handled' | 'continue' {
  const rawButtons = typeof e.buttons === 'number' && Number.isFinite(e.buttons) ? e.buttons : 0;
  const hasPressure = typeof e.pressure === 'number' && Number.isFinite(e.pressure) && e.pressure > 0;
  const owned = host.ownsPointer(e.pointerId);
  if (owned && host.penDownSawButtons.has(e.pointerId) && rawButtons === 0 && !hasPressure) {
    handlePointerEndOp(host, e, host.lastClientPos.get(e.pointerId));
    host.updateHoverFromEvent(e);
    return 'handled';
  }
  if (!owned) {
    const isBarrelChordContact = (rawButtons & 2) !== 0 && ((rawButtons & 1) !== 0 || hasPressure);
    if (
      isBarrelChordContact &&
      host.midAirBarrelPointers?.has?.(e.pointerId) &&
      !host.suppressedPenPointers?.has?.(e.pointerId)
    ) {
      promoteMidAirBarrelToEraserOp(host, e, moveNowMs);
      return 'handled';
    }
    if ((rawButtons & (1 | 32)) === 0 && !hasPressure) {
      if (rawButtons === 0) host.suppressedPenPointers?.delete?.(e.pointerId);
      if ((rawButtons & 2) !== 0 && !host.suppressedPenPointers?.has?.(e.pointerId)) {
        host.midAirBarrelPointers?.add?.(e.pointerId);
      } else {
        host.midAirBarrelPointers?.delete?.(e.pointerId);
      }
      host.updateHoverFromEvent(e);
    } else {
      host.midAirBarrelPointers?.delete?.(e.pointerId);
      host.hideHoverPreview();
    }
    return 'handled';
  }
  host.machine.refreshPenActivity(moveNowMs);
  tryTransitionPenToHardwareEraserOp(host, e, host.callbacks.getParams(), moveNowMs);
  return 'continue';
}

/**
 * Registers real hardware pen contact on `pointerdown`, preempting resting touch strokes/candidates
 * and resolving per-pointer Momentary Soft Eraser params without mutating app tool preferences.
 */
export function preparePenContactDownOp(
  host: PointerLifecycleHost,
  e: PointerEvent,
  params: ActiveBrushParams,
  nowMs: number
): { effectiveParams: ActiveBrushParams; penButtonMode: StylusButtonMode; isHardwareEraser: boolean } {
  host.suppressedPenPointers.delete(e.pointerId);
  host.midAirBarrelPointers?.delete?.(e.pointerId);
  host.addPenContactPointer(e.pointerId);
  host.setDeselectedTouchMeta(null);
  const penActs = host.machine.recordPenActivity(nowMs);
  if (penActs.length > 0) host.dispatchActions(penActs, e, params, nowMs);
  if (host.getPendingStickerCandidate()?.downSample.pointerType === 'touch') {
    host.clearPendingStickerCandidate();
  }
  if (host.getPendingShapeCandidate()?.downSample.pointerType === 'touch') {
    host.clearPendingShapeCandidate();
  }
  if (didPointerDownSeeButtons(e)) {
    host.penDownSawButtons.add(e.pointerId);
  } else {
    host.penDownSawButtons.delete(e.pointerId);
  }
  const penButtonMode = classifyStylusButtonMode(e);
  const isHardwareEraser = isHardwareEraseButtonMode(penButtonMode);
  if (isHardwareEraser) {
    const effectiveParams = resolveHardwareEraserParams(params);
    host.activeStrokeParamsByPointer.set(e.pointerId, effectiveParams);
    return { effectiveParams, penButtonMode, isHardwareEraser: true };
  }
  host.activeStrokeParamsByPointer.delete(e.pointerId);
  return { effectiveParams: params, penButtonMode, isHardwareEraser: false };
}
