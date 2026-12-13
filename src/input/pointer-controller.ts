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

function finiteOr(value: number | undefined, fallback = 0): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function normalizeCoalescedTime(cevTs: number, parentTs: number, parentPerfNow: number): number {
  if (Number.isFinite(cevTs) && Number.isFinite(parentTs)) {
    const delta = cevTs - parentTs;
    // Safari 27.2 can emit OS uptime timestamps (~8e11) on coalesced events; keep only bounded offsets.
    if (delta >= -64 && delta <= 0) {
      return parentPerfNow + delta;
    }
  }
  return parentPerfNow;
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
  private lastClientPos = new Map<number, { x: number; y: number }>();
  private listenerAbort = new AbortController();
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
    if (this.extendRafId !== null) {
      window.cancelAnimationFrame(this.extendRafId);
      this.extendRafId = null;
    }
    this.pendingExtendByPointer.clear();
    this.strokeStartMs.clear();
    this.downClientPos.clear();
    this.lastClientPos.clear();
  }

  private toQuantized(
    clientX: number,
    clientY: number,
    e: PointerEvent | undefined,
    startMs: number,
    timestampMs?: number
  ): QuantizedPoint {
    const pt = this.stack.clientToLogical(clientX, clientY);
    const tiltX = e && Number.isFinite(e.tiltX) ? e.tiltX : 0;
    const tiltY = e && Number.isFinite(e.tiltY) ? e.tiltY : 0;
    const tiltMag = Math.min(1, Math.hypot(tiltX, tiltY) / 90);
    const tiltAzimuth = Math.atan2(tiltY, tiltX);
    const pressure = e && Number.isFinite(e.pressure) && e.pressure > 0 ? e.pressure : 0.5;
    const sampleMs = Number.isFinite(timestampMs) ? (timestampMs as number) : startMs;
    return quantizePoint(pt.x, pt.y, pressure, tiltMag, tiltAzimuth, sampleMs - startMs);
  }

  private syncToolbarLock(): void {
    const next =
      this.machine.hasActiveDrawings() ||
      this.activeShapePointerId !== null ||
      this.activeStickerDragPointerId !== null ||
      this.pendingStickerCandidate !== null;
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
    params: ActiveBrushParams = this.callbacks.getParams(),
    fallbackNowMs = performance.now()
  ): void {
    const isTapOnlyTool = params.tool === 'bucket' || params.tool === 'eyedropper';
    for (const act of actions) {
      if (act.type === 'start_stroke') {
        if (isTapOnlyTool) continue;
        const startMs = act.samples[0]?.timestampMs ?? fallbackNowMs;
        this.strokeStartMs.set(act.pointerId, startMs);
        const first = act.samples[0];
        if (!first) continue;
        const q0 = this.toQuantized(first.clientX, first.clientY, e, startMs, first.timestampMs);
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
          const rest = act.samples
            .slice(1)
            .map((s) => this.toQuantized(s.clientX, s.clientY, e, startMs, s.timestampMs));
          this.stack.extendStroke(act.pointerId, rest);
        }
        this.callbacks.onStrokeSample(params.tool, 0.4);
      } else if (act.type === 'extend_stroke') {
        if (isTapOnlyTool) continue;
        this.flushPendingExtends(act.pointerId);
        const startMs = this.strokeStartMs.get(act.pointerId) ?? fallbackNowMs;
        const qPts = act.samples.map((s) =>
          this.toQuantized(s.clientX, s.clientY, e, startMs, s.timestampMs)
        );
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
          const q0 = this.toQuantized(
            act.sample.clientX,
            act.sample.clientY,
            e,
            act.sample.timestampMs,
            act.sample.timestampMs
          );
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
      const actions = this.machine.handleUp({
        pointerId: e.pointerId,
        pointerType: pType,
        clientX,
        clientY,
        width: Number.isFinite(e.width) ? e.width : 0,
        height: Number.isFinite(e.height) ? e.height : 0,
        timestampMs: nowMs,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      });
      this.dispatchActions(actions, e, this.callbacks.getParams(), nowMs);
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
      { passive: false, signal }
    );
    // Keep iOS Safari from rubber-banding or cancelling touchmove strokes when moving quickly on canvas
    this.canvas.addEventListener(
      'touchmove',
      (e) => {
        if (e.cancelable) e.preventDefault();
      },
      { passive: false, signal }
    );
    this.stage.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });

    this.canvas.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button > 0 && e.pointerType === 'mouse') return;
        if (this.activeShapePointerId !== null || this.activeStickerDragPointerId !== null) return;
        const suppressTap = this.callbacks.shouldSuppressCanvasTap?.() ?? false;
        this.callbacks.onFirstPointerDown();
        if (!this.firstDownFired) {
          this.firstDownFired = true;
        }
        if (suppressTap) return;

        const nowMs = performance.now();
        if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
          this.lastClientPos.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }
        const params = this.callbacks.getParams();
        const pType = e.pointerType === 'pen' || e.pointerType === 'mouse' ? e.pointerType : 'touch';
        const sampleInput: PointerSampleInput = {
          pointerId: e.pointerId,
          pointerType: pType,
          clientX: e.clientX,
          clientY: e.clientY,
          width: Number.isFinite(e.width) ? e.width : 0,
          height: Number.isFinite(e.height) ? e.height : 0,
          timestampMs: nowMs,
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
            if (params.tool === 'bucket' || params.tool === 'eyedropper') {
              this.downClientPos.set(pending.pointerId, {
                x: pending.downClientX,
                y: pending.downClientY,
              });
            }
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
            this.syncToolbarLock();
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
            try {
              this.canvas.setPointerCapture(e.pointerId);
            } catch {
              // Ignore synthetic test pointers
            }
            return;
          }
          if (stickerResult === 'handled' || stickerResult === true) {
            this.activeStickerDragPointerId = e.pointerId;
            this.syncToolbarLock();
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
          const sampleX = finiteOr(cev.clientX, e.clientX);
          const sampleY = finiteOr(cev.clientY, e.clientY);
          if (Number.isFinite(sampleX) && Number.isFinite(sampleY)) {
            this.lastClientPos.set(e.pointerId, { x: sampleX, y: sampleY });
          }
          const sampleW = finiteOr(cev.width, finiteOr(e.width));
          const sampleH = finiteOr(cev.height, finiteOr(e.height));
          const sampleTs = normalizeCoalescedTime(cev.timeStamp, e.timeStamp, moveNowMs);
          const actions = this.machine.handleMove(
            {
              pointerId: e.pointerId,
              pointerType: pType,
              clientX: sampleX,
              clientY: sampleY,
              width: sampleW,
              height: sampleH,
              timestampMs: sampleTs,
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
              const startMs = this.strokeStartMs.get(act.pointerId) ?? sampleTs;
              if (!batchedPoints) batchedPoints = [];
              for (let s = 0; s < act.samples.length; s++) {
                const smp = act.samples[s];
                const qp = this.toQuantized(smp.clientX, smp.clientY, cev, startMs, smp.timestampMs);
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
      this.downClientPos.delete(pointerId);
      this.lastClientPos.delete(pointerId);
      if (this.pendingStickerCandidate && this.pendingStickerCandidate.pointerId === pointerId) {
        this.clearPendingStickerCandidate();
        return;
      }
      if (this.activeStickerDragPointerId === pointerId) {
        this.activeStickerDragPointerId = null;
        this.callbacks.onStickerDragEnd?.();
        this.syncToolbarLock();
        return;
      }
      if (this.activeShapePointerId === pointerId) {
        this.activeShapePointerId = null;
        this.callbacks.onShapePointerCancel?.();
        this.syncToolbarLock();
        return;
      }
      this.flushPendingExtends(pointerId);
      const nowMs = performance.now();
      const actions = this.machine.handleCancel(pointerId, {
        commitIfEstablished: true,
        nowMs,
      });
      this.dispatchActions(actions, e, this.callbacks.getParams(), nowMs);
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
      for (const pointerId of Array.from(this.strokeStartMs.keys())) {
        const cmd = this.stack.endStroke(pointerId, params.tier);
        if (cmd) this.callbacks.onStrokeEnd(cmd);
      }
      this.strokeStartMs.clear();
      this.downClientPos.clear();
      this.lastClientPos.clear();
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
