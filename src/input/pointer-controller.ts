import { SAFARI_EDGE_GUARD_PX } from '../core/constants';
import { quantizePoint } from '../core/spline';
import type { BrushToolId, QuantizedPoint, RainbowSubMode, StudioCommand, StudioTier } from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import { type MachineAction, type PointerSampleInput, TouchStateMachine } from './touch-state-machine';

export interface ActiveBrushParams {
  tier: StudioTier;
  tool: BrushToolId;
  subMode: RainbowSubMode;
  color: string;
  sizePx: number;
  opacity: number;
  pinchZoomEnabled: boolean;
  allowTwoFingerPan?: boolean;
  maxPinchZoom?: number;
}

export interface PointerControllerCallbacks {
  getParams: () => ActiveBrushParams;
  onFirstPointerDown: () => void;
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
  private strokeStartMs = new Map<number, number>();
  private downClientPos = new Map<number, { x: number; y: number }>();
  private firstDownFired = false;
  private lastStrokeActive = false;
  private activeStickerDragPointerId: number | null = null;
  private activeShapePointerId: number | null = null;
  private pendingStickerCandidate: PendingStickerCandidate | null = null;
  private pendingExtendByPointer = new Map<number, { points: QuantizedPoint[]; tool: BrushToolId }>();
  private extendRafId: number | null = null;

  private flushPendingExtends(onlyPointerId?: number): void {
    if (onlyPointerId === undefined) {
      if (this.extendRafId !== null) {
        window.cancelAnimationFrame(this.extendRafId);
        this.extendRafId = null;
      }
      if (this.pendingExtendByPointer.size === 0) return;
      for (const [pid, pending] of this.pendingExtendByPointer.entries()) {
        this.pendingExtendByPointer.delete(pid);
        this.stack.extendStroke(pid, pending.points);
        this.callbacks.onStrokeSample(pending.tool, 0.7);
      }
      this.stack.flushRenderIfDirty();
      return;
    }
    const pending = this.pendingExtendByPointer.get(onlyPointerId);
    if (!pending) return;
    this.pendingExtendByPointer.delete(onlyPointerId);
    this.stack.extendStroke(onlyPointerId, pending.points);
    this.callbacks.onStrokeSample(pending.tool, 0.7);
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

  private toQuantized(
    clientX: number,
    clientY: number,
    e: PointerEvent | undefined,
    startMs: number
  ): QuantizedPoint {
    const pt = this.stack.clientToLogical(clientX, clientY);
    const tiltMag = Math.min(1, Math.hypot(e?.tiltX || 0, e?.tiltY || 0) / 90);
    const tiltAzimuth = Math.atan2(e?.tiltY || 0, e?.tiltX || 0);
    return quantizePoint(
      pt.x,
      pt.y,
      e?.pressure || 0.5,
      tiltMag,
      tiltAzimuth,
      (e?.timeStamp ?? startMs) - startMs
    );
  }

  private syncToolbarLock(): void {
    const next = this.machine.hasActiveDrawings();
    if (next === this.lastStrokeActive) return;
    this.lastStrokeActive = next;
    this.shell.dataset.strokeActive = next ? 'true' : 'false';
  }

  private ownsPointer(pointerId: number): boolean {
    return (
      this.machine.hasPointer(pointerId) ||
      this.strokeStartMs.has(pointerId) ||
      this.activeStickerDragPointerId === pointerId ||
      this.activeShapePointerId === pointerId ||
      this.pendingStickerCandidate?.pointerId === pointerId
    );
  }

  private dispatchActions(
    actions: readonly MachineAction[],
    e?: PointerEvent,
    params: ActiveBrushParams = this.callbacks.getParams()
  ): void {
    const isTapOnlyTool = params.tool === 'bucket' || params.tool === 'eyedropper';
    const eventTimeMs = e?.timeStamp ?? 0;
    for (const act of actions) {
      if (act.type === 'start_stroke') {
        if (isTapOnlyTool) continue;
        const startMs = act.samples[0]?.timestampMs ?? eventTimeMs;
        this.strokeStartMs.set(act.pointerId, startMs);
        const first = act.samples[0];
        if (!first) continue;
        const q0 = this.toQuantized(first.clientX, first.clientY, e, startMs);
        this.stack.beginStroke(
          act.pointerId,
          act.slotIndex,
          params.tool,
          params.subMode,
          params.color,
          params.sizePx,
          params.opacity,
          q0
        );
        if (act.samples.length > 1) {
          const rest = act.samples.slice(1).map((s) => this.toQuantized(s.clientX, s.clientY, e, startMs));
          this.stack.extendStroke(act.pointerId, rest);
        }
        this.callbacks.onStrokeSample(params.tool, 0.4);
      } else if (act.type === 'extend_stroke') {
        if (isTapOnlyTool) continue;
        this.flushPendingExtends(act.pointerId);
        const startMs = this.strokeStartMs.get(act.pointerId) ?? eventTimeMs;
        const qPts = act.samples.map((s) => this.toQuantized(s.clientX, s.clientY, e, startMs));
        this.stack.extendStroke(act.pointerId, qPts);
        this.callbacks.onStrokeSample(params.tool, 0.7);
      } else if (act.type === 'end_stroke') {
        this.flushPendingExtends(act.pointerId);
        const hasActiveBrushStroke = this.strokeStartMs.has(act.pointerId);
        if (isTapOnlyTool && !hasActiveBrushStroke) {
          const down = this.downClientPos.get(act.pointerId);
          this.downClientPos.delete(act.pointerId);
          const upX = act.sample?.clientX ?? e?.clientX ?? down?.x ?? 0;
          const upY = act.sample?.clientY ?? e?.clientY ?? down?.y ?? 0;
          const moved = down ? Math.hypot(upX - down.x, upY - down.y) : 0;
          if (act.commitQuickDot || moved < 20) {
            const pt = this.stack.clientToLogical(upX, upY);
            if (params.tool === 'bucket') this.callbacks.onBucketFill(pt.x, pt.y);
            else this.callbacks.onEyedropperSample?.(pt.x, pt.y);
          }
          continue;
        }
        this.downClientPos.delete(act.pointerId);
        if (act.commitQuickDot && act.sample) {
          const q0 = this.toQuantized(act.sample.clientX, act.sample.clientY, e, act.sample.timestampMs);
          this.stack.beginStroke(
            act.pointerId,
            act.slotIndex ?? 0,
            params.tool,
            params.subMode,
            params.color,
            params.sizePx,
            params.opacity,
            q0
          );
          this.callbacks.onStrokeSample(params.tool, 0.5);
        }
        this.strokeStartMs.delete(act.pointerId);
        const cmd = this.stack.endStroke(act.pointerId, params.tier);
        if (cmd) this.callbacks.onStrokeEnd(cmd);
      } else if (act.type === 'cancel_stroke') {
        this.pendingExtendByPointer.delete(act.pointerId);
        this.downClientPos.delete(act.pointerId);
        this.strokeStartMs.delete(act.pointerId);
        this.stack.cancelStroke(act.pointerId);
      } else if (act.type === 'gesture_update') {
        this.flushPendingExtends();
        const pan = this.stack.getPan();
        const dims = this.stack.getDimensions();
        const sheetRect = this.stack.getSheetClientRect();
        const canvasRect = this.canvas.getBoundingClientRect();
        const currentZoom = this.stack.getZoom();
        const maxZoom = Math.max(1, Math.min(4, params.maxPinchZoom ?? 4));
        const nextZoom = Math.max(
          1,
          Math.min(maxZoom, params.pinchZoomEnabled ? currentZoom * act.scaleFactor : currentZoom)
        );
        const clientScale0 = Math.max(0.01, sheetRect.width / Math.max(1, dims.width));
        const clientScale1 = clientScale0 * (nextZoom / Math.max(0.01, currentZoom));
        const cx = canvasRect.left + canvasRect.width * 0.5;
        const cy = canvasRect.top + canvasRect.height * 0.5;
        const nextPanX = pan.x + (act.midX - cx) / clientScale1 - (act.midX - act.panDx - cx) / clientScale0;
        const nextPanY = pan.y + (act.midY - cy) / clientScale1 - (act.midY - act.panDy - cy) / clientScale0;
        this.stack.setZoom(nextZoom, nextPanX, nextPanY);
      }
    }
    this.syncToolbarLock();
  }

  private attachListeners(): void {
    const onEnd = (e: PointerEvent) => {
      if (!this.ownsPointer(e.pointerId)) return;
      if (this.pendingStickerCandidate && this.pendingStickerCandidate.pointerId === e.pointerId) {
        const pending = this.clearPendingStickerCandidate();
        if (pending) {
          const pt = this.stack.clientToLogical(e.clientX, e.clientY);
          this.callbacks.onCommitStickerCandidate?.(pending.stickerId, pt, false);
        }
        return;
      }
      if (this.activeStickerDragPointerId === e.pointerId) {
        this.activeStickerDragPointerId = null;
        this.callbacks.onStickerDragEnd?.();
        return;
      }
      if (this.activeShapePointerId === e.pointerId) {
        this.activeShapePointerId = null;
        const pt = this.stack.clientToLogical(e.clientX, e.clientY);
        this.callbacks.onShapePointerUp?.(pt);
        return;
      }
      const pType = e.pointerType === 'pen' || e.pointerType === 'mouse' ? e.pointerType : 'touch';
      const actions = this.machine.handleUp({
        pointerId: e.pointerId,
        pointerType: pType,
        clientX: e.clientX,
        clientY: e.clientY,
        width: e.width,
        height: e.height,
        timestampMs: e.timeStamp,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      });
      this.dispatchActions(actions, e);
    };

    // Scope Safari edge-swipe/Scribble prevention strictly to #canvas-stage (`P1-3`)
    this.stage.addEventListener(
      'touchstart',
      (e) => {
        const touches = e.changedTouches;
        for (let i = 0; i < touches.length; i++) {
          const touch = touches[i];
          const isEdge =
            touch.clientX < SAFARI_EDGE_GUARD_PX || touch.clientX > window.innerWidth - SAFARI_EDGE_GUARD_PX;
          const touchType = (touch as Touch & { touchType?: string }).touchType;
          if (isEdge || touchType === 'stylus') {
            e.preventDefault();
            return;
          }
        }
      },
      { passive: false }
    );
    this.stage.addEventListener('contextmenu', (e) => e.preventDefault());

    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button > 0 && e.pointerType === 'mouse') return;
      const suppressTap = this.callbacks.shouldSuppressCanvasTap?.() ?? false;
      this.callbacks.onFirstPointerDown();
      if (!this.firstDownFired) {
        this.firstDownFired = true;
      }
      if (suppressTap) return;

      const params = this.callbacks.getParams();
      const pType = e.pointerType === 'pen' || e.pointerType === 'mouse' ? e.pointerType : 'touch';
      const sampleInput: PointerSampleInput = {
        pointerId: e.pointerId,
        pointerType: pType,
        clientX: e.clientX,
        clientY: e.clientY,
        width: e.width,
        height: e.height,
        timestampMs: e.timeStamp,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      };

      if (
        this.pendingStickerCandidate &&
        e.pointerId !== this.pendingStickerCandidate.pointerId &&
        !this.machine.isPalmInput(sampleInput)
      ) {
        const pending = this.clearPendingStickerCandidate();
        if (pending) {
          const prevActs = this.machine.handleDown(pending.downSample, {
            pinchZoomEnabled: params.pinchZoomEnabled,
            allowTwoFingerPan: params.allowTwoFingerPan ?? this.stack.getZoom() > 1,
          });
          this.dispatchActions(prevActs, pending.downEvent);
        }
      }

      if (
        !this.machine.isPalmInput(sampleInput) &&
        !this.machine.hasActiveDrawings() &&
        this.activeShapePointerId === null
      ) {
        const pt = this.stack.clientToLogical(e.clientX, e.clientY);
        if (this.callbacks.onShapePointerDown?.(pt)) {
          this.activeShapePointerId = e.pointerId;
          try {
            this.canvas.setPointerCapture(e.pointerId);
          } catch {
            // Ignore synthetic test pointers
          }
          return;
        }
      }

      if (
        this.stack.stickers.getInstances().length > 0 &&
        !this.machine.isPalmInput(sampleInput) &&
        !this.machine.hasActiveDrawings() &&
        this.activeStickerDragPointerId === null &&
        this.pendingStickerCandidate === null
      ) {
        const pt = this.stack.clientToLogical(e.clientX, e.clientY);
        const stickerResult = this.callbacks.onTrySelectOrDragStickerDown?.(pt, this.getDisplayCssScale());
        if (stickerResult === 'deselected') {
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
            }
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
          try {
            this.canvas.setPointerCapture(e.pointerId);
          } catch {
            // Ignore synthetic test pointers
          }
          return;
        }
        if (stickerResult === 'handled' || stickerResult === true) {
          this.activeStickerDragPointerId = e.pointerId;
          try {
            this.canvas.setPointerCapture(e.pointerId);
          } catch {
            // Ignore synthetic test pointers
          }
          return;
        }
      }

      if (params.tool === 'bucket' || params.tool === 'eyedropper') {
        if (this.machine.isPalmInput(sampleInput) || this.machine.hasActiveDrawings()) return;
        if (pType !== 'touch') {
          const pt = this.stack.clientToLogical(e.clientX, e.clientY);
          if (params.tool === 'bucket') this.callbacks.onBucketFill(pt.x, pt.y);
          else this.callbacks.onEyedropperSample?.(pt.x, pt.y);
          return;
        }
        this.downClientPos.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic test pointers
      }
      const actions = this.machine.handleDown(sampleInput, {
        pinchZoomEnabled: params.pinchZoomEnabled,
        allowTwoFingerPan: params.allowTwoFingerPan ?? this.stack.getZoom() > 1,
      });
      this.dispatchActions(actions, e, params);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (e.buttons === 0 && e.pointerType === 'mouse') {
        if (this.ownsPointer(e.pointerId)) onEnd(e);
        return;
      }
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
      const vpW = window.innerWidth;
      const vpH = window.innerHeight;
      const isTapOnlyTool = params.tool === 'bucket' || params.tool === 'eyedropper';

      let batchedPoints: QuantizedPoint[] | null = null;
      let gestureScale = 1;
      let gestureDx = 0;
      let gestureDy = 0;
      let gestureMidX = 0;
      let gestureMidY = 0;
      let hasGesture = false;

      const queueExtendPoints = () => {
        if (!batchedPoints || batchedPoints.length === 0) return;
        const existing = this.pendingExtendByPointer.get(e.pointerId);
        if (existing) {
          existing.points.push(...batchedPoints);
          existing.tool = params.tool;
        } else {
          this.pendingExtendByPointer.set(e.pointerId, {
            points: batchedPoints,
            tool: params.tool,
          });
        }
        batchedPoints = null;
        this.scheduleExtendFlush();
      };

      const flushBatchedExtendNow = () => {
        if (batchedPoints && batchedPoints.length > 0) {
          const existing = this.pendingExtendByPointer.get(e.pointerId);
          if (existing) {
            existing.points.push(...batchedPoints);
            existing.tool = params.tool;
          } else {
            this.pendingExtendByPointer.set(e.pointerId, {
              points: batchedPoints,
              tool: params.tool,
            });
          }
          batchedPoints = null;
        }
        this.flushPendingExtends(e.pointerId);
      };

      const flushBatchedGesture = () => {
        if (!hasGesture) return;
        this.flushPendingExtends();
        this.dispatchActions(
          [
            {
              type: 'gesture_update',
              scaleFactor: gestureScale,
              panDx: gestureDx,
              panDy: gestureDy,
              midX: gestureMidX,
              midY: gestureMidY,
            },
          ],
          e,
          params
        );
        gestureScale = 1;
        gestureDx = 0;
        gestureDy = 0;
        hasGesture = false;
      };

      for (let i = 0; i < list.length; i++) {
        const cev = list[i];
        const rawType = cev.pointerType || e.pointerType;
        const pType = rawType === 'pen' || rawType === 'mouse' ? rawType : 'touch';
        const actions = this.machine.handleMove(
          {
            pointerId: e.pointerId,
            pointerType: pType,
            clientX: cev.clientX,
            clientY: cev.clientY,
            width: cev.width,
            height: cev.height,
            timestampMs: cev.timeStamp,
            viewportWidth: vpW,
            viewportHeight: vpH,
          },
          { pinchZoomEnabled: params.pinchZoomEnabled, allowTwoFingerPan }
        );
        for (let a = 0; a < actions.length; a++) {
          const act = actions[a];
          if (act.type === 'extend_stroke' && act.pointerId === e.pointerId) {
            if (isTapOnlyTool) continue;
            flushBatchedGesture();
            const startMs = this.strokeStartMs.get(act.pointerId) ?? cev.timeStamp;
            if (!batchedPoints) batchedPoints = [];
            for (let s = 0; s < act.samples.length; s++) {
              const smp = act.samples[s];
              const qp = this.toQuantized(smp.clientX, smp.clientY, cev, startMs);
              const prev = batchedPoints[batchedPoints.length - 1];
              if (
                prev &&
                prev.x === qp.x &&
                prev.y === qp.y &&
                prev.p === qp.p &&
                prev.t === qp.t &&
                prev.a === qp.a
              ) {
                continue;
              }
              batchedPoints.push(qp);
            }
          } else if (act.type === 'gesture_update') {
            flushBatchedExtendNow();
            gestureScale *= act.scaleFactor;
            gestureDx += act.panDx;
            gestureDy += act.panDy;
            gestureMidX = act.midX;
            gestureMidY = act.midY;
            hasGesture = true;
          } else if (act.type !== 'none') {
            flushBatchedExtendNow();
            flushBatchedGesture();
            this.dispatchActions([act], cev, params);
          }
        }
      }
      queueExtendPoints();
      flushBatchedGesture();
      this.syncToolbarLock();
    });

    const cancelPointer = (pointerId: number, e?: PointerEvent) => {
      if (this.pendingStickerCandidate && this.pendingStickerCandidate.pointerId === pointerId) {
        this.clearPendingStickerCandidate();
        return;
      }
      if (this.activeStickerDragPointerId === pointerId) {
        this.activeStickerDragPointerId = null;
        this.callbacks.onStickerDragEnd?.();
        return;
      }
      if (this.activeShapePointerId === pointerId) {
        this.activeShapePointerId = null;
        this.callbacks.onShapePointerCancel?.();
        return;
      }
      this.flushPendingExtends(pointerId);
      const actions = this.machine.handleCancel(pointerId, {
        commitIfEstablished: true,
        nowMs: e?.timeStamp,
      });
      this.dispatchActions(actions, e);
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
      for (const pointerId of Array.from(this.strokeStartMs.keys())) {
        const cmd = this.stack.endStroke(pointerId, params.tier);
        if (cmd) this.callbacks.onStrokeEnd(cmd);
      }
      this.strokeStartMs.clear();
      this.downClientPos.clear();
      this.machine.reset();
      this.syncToolbarLock();
    };

    window.addEventListener('pointerup', onEnd);
    this.canvas.addEventListener('pointercancel', (e) => cancelPointer(e.pointerId, e));
    this.canvas.addEventListener('lostpointercapture', (e) => {
      if (!this.ownsPointer(e.pointerId)) return;
      if (e.pointerType === 'mouse' && e.buttons === 0) {
        onEnd(e);
      }
    });
    window.addEventListener('blur', resetAllActive);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) resetAllActive();
    });
  }
}

interface GhostClickGuard {
  untilMs: number;
  x: number;
  y: number;
}

const shellGhostClickGuards = new WeakMap<HTMLElement, GhostClickGuard>();
const installedShellGhostGuards = new WeakSet<HTMLElement>();

function ensureShellGhostClickGuard(shell: HTMLElement): void {
  if (installedShellGhostGuards.has(shell)) return;
  installedShellGhostGuards.add(shell);
  shell.addEventListener(
    'click',
    (e) => {
      if (e.detail === 0) return;
      const guard = shellGhostClickGuards.get(shell);
      if (!guard) return;
      if (performance.now() >= guard.untilMs) {
        shellGhostClickGuards.delete(shell);
        return;
      }
      if (Math.hypot(e.clientX - guard.x, e.clientY - guard.y) <= 40) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true
  );
  shell.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'mouse') {
        shellGhostClickGuards.delete(shell);
      }
    },
    true
  );
}

/**
 * Installs Android Chrome 0ms post-stroke tap activation (`OUTCOME-SKIP-01`) and
 * Active-Stroke Toolbar Lock across primary UI buttons.
 */
export function bindTactileButtonTap(
  button: HTMLButtonElement,
  shell: HTMLElement,
  handler: () => void
): void {
  ensureShellGhostClickGuard(shell);
  let suppressNextClickUntilMs = 0;
  let activePointerId: number | null = null;
  let downX = 0;
  let downY = 0;

  button.addEventListener('pointerdown', (e) => {
    if (shell.dataset.strokeActive === 'true') return;
    if (e.pointerType === 'mouse') {
      suppressNextClickUntilMs = 0;
      return;
    }
    activePointerId = e.pointerId;
    downX = e.clientX;
    downY = e.clientY;
  });

  button.addEventListener('pointerup', (e) => {
    if (shell.dataset.strokeActive === 'true') {
      activePointerId = null;
      return;
    }
    if (e.pointerType !== 'mouse' && activePointerId === e.pointerId) {
      activePointerId = null;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 12) return;
      const rect = button.getBoundingClientRect();
      if (
        e.clientX >= rect.left - 4 &&
        e.clientX <= rect.right + 4 &&
        e.clientY >= rect.top - 4 &&
        e.clientY <= rect.bottom + 4
      ) {
        const untilMs = performance.now() + 450;
        suppressNextClickUntilMs = untilMs;
        shellGhostClickGuards.set(shell, { untilMs, x: e.clientX, y: e.clientY });
        handler();
      }
    }
  });

  button.addEventListener('pointercancel', () => {
    activePointerId = null;
  });

  button.addEventListener('click', (e) => {
    if (shell.dataset.strokeActive === 'true') return;
    if (e.detail !== 0 && performance.now() < suppressNextClickUntilMs) {
      suppressNextClickUntilMs = 0;
      return;
    }
    suppressNextClickUntilMs = 0;
    handler();
  });
}
