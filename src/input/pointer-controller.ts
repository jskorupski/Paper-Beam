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
}

export interface PointerControllerCallbacks {
  getParams: () => ActiveBrushParams;
  onFirstPointerDown: () => void;
  shouldSuppressCanvasTap?: () => boolean;
  onTrySelectOrDragStickerDown?: (pt: { x: number; y: number }) => 'handled' | 'deselected' | boolean;
  onStickerDragMove?: (pt: { x: number; y: number }) => void;
  onStickerDragEnd?: () => void;
  onStrokeSample: (tool: BrushToolId, velocity: number) => void;
  onBucketFill: (x: number, y: number) => void;
  onEyedropperSample?: (x: number, y: number) => void;
  onStrokeEnd: (cmd: StudioCommand) => void;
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
  private firstDownFired = false;
  private activeStickerDragPointerId: number | null = null;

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
    this.shell.dataset.strokeActive = this.machine.hasActiveDrawings() ? 'true' : 'false';
  }

  private dispatchActions(actions: readonly MachineAction[], e?: PointerEvent): void {
    const params = this.callbacks.getParams();
    const eventTimeMs = e?.timeStamp ?? 0;
    for (const act of actions) {
      if (act.type === 'start_stroke') {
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
        const startMs = this.strokeStartMs.get(act.pointerId) ?? eventTimeMs;
        const qPts = act.samples.map((s) => this.toQuantized(s.clientX, s.clientY, e, startMs));
        this.stack.extendStroke(act.pointerId, qPts);
        this.callbacks.onStrokeSample(params.tool, 0.7);
      } else if (act.type === 'end_stroke') {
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
        this.strokeStartMs.delete(act.pointerId);
        this.stack.cancelStroke(act.pointerId);
      } else if (act.type === 'gesture_update') {
        const pan = this.stack.getPan();
        const rect = this.canvas.getBoundingClientRect();
        const dims = this.stack.getDimensions();
        const scaleX = dims.width / Math.max(1, rect.width);
        const scaleY = dims.height / Math.max(1, rect.height);
        const nextZoom = Math.max(
          1,
          Math.min(4, params.pinchZoomEnabled ? this.stack.getZoom() * act.scaleFactor : this.stack.getZoom())
        );
        const maxPanX = dims.width * (nextZoom - 1) * 0.5;
        const maxPanY = dims.height * (nextZoom - 1) * 0.5;
        const nextPanX = Math.max(-maxPanX, Math.min(maxPanX, pan.x + act.panDx * scaleX));
        const nextPanY = Math.max(-maxPanY, Math.min(maxPanY, pan.y + act.panDy * scaleY));
        this.stack.setZoom(nextZoom, nextPanX, nextPanY);
      }
    }
    this.syncToolbarLock();
  }

  private attachListeners(): void {
    // Scope Safari edge-swipe/Scribble prevention strictly to #canvas-stage (`P1-3`)
    this.stage.addEventListener(
      'touchstart',
      (e) => {
        for (const touch of Array.from(e.changedTouches)) {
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
        !this.machine.isPalmInput(sampleInput) &&
        !this.machine.hasActiveDrawings() &&
        this.activeStickerDragPointerId === null
      ) {
        const pt = this.stack.clientToLogical(e.clientX, e.clientY);
        const stickerResult = this.callbacks.onTrySelectOrDragStickerDown?.(pt);
        if (stickerResult === 'deselected') {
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
        const pt = this.stack.clientToLogical(e.clientX, e.clientY);
        if (params.tool === 'bucket') this.callbacks.onBucketFill(pt.x, pt.y);
        else this.callbacks.onEyedropperSample?.(pt.x, pt.y);
        return;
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
      this.dispatchActions(actions, e);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (e.buttons === 0 && e.pointerType === 'mouse') return;
      if (this.activeStickerDragPointerId === e.pointerId) {
        const pt = this.stack.clientToLogical(e.clientX, e.clientY);
        this.callbacks.onStickerDragMove?.(pt);
        return;
      }
      const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
      const list = events.length > 0 ? events : [e];
      const params = this.callbacks.getParams();
      const allowTwoFingerPan = params.allowTwoFingerPan ?? this.stack.getZoom() > 1;

      for (const cev of list) {
        const pType = cev.pointerType === 'pen' || cev.pointerType === 'mouse' ? cev.pointerType : 'touch';
        const actions = this.machine.handleMove(
          {
            pointerId: e.pointerId,
            pointerType: pType,
            clientX: cev.clientX,
            clientY: cev.clientY,
            width: cev.width,
            height: cev.height,
            timestampMs: cev.timeStamp,
            viewportWidth: window.innerWidth,
            viewportHeight: window.innerHeight,
          },
          { pinchZoomEnabled: params.pinchZoomEnabled, allowTwoFingerPan }
        );
        this.dispatchActions(actions, cev);
      }
    });

    const onEnd = (e: PointerEvent) => {
      if (this.activeStickerDragPointerId === e.pointerId) {
        this.activeStickerDragPointerId = null;
        this.callbacks.onStickerDragEnd?.();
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

    const cancelPointer = (pointerId: number, e?: PointerEvent) => {
      if (this.activeStickerDragPointerId === pointerId) {
        this.activeStickerDragPointerId = null;
        this.callbacks.onStickerDragEnd?.();
        return;
      }
      const actions = this.machine.handleCancel(pointerId);
      this.dispatchActions(actions, e);
    };

    const resetAllActive = () => {
      if (this.activeStickerDragPointerId !== null) {
        this.activeStickerDragPointerId = null;
        this.callbacks.onStickerDragEnd?.();
      }
      for (const pointerId of Array.from(this.strokeStartMs.keys())) {
        this.stack.cancelStroke(pointerId);
      }
      this.strokeStartMs.clear();
      this.machine.reset();
      this.syncToolbarLock();
    };

    this.canvas.addEventListener('pointerup', onEnd);
    this.canvas.addEventListener('pointercancel', (e) => cancelPointer(e.pointerId, e));
    this.canvas.addEventListener('lostpointercapture', (e) => cancelPointer(e.pointerId, e));
    window.addEventListener('blur', resetAllActive);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) resetAllActive();
    });
  }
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
        suppressNextClickUntilMs = e.timeStamp + 500;
        handler();
      }
    }
  });

  button.addEventListener('pointercancel', () => {
    activePointerId = null;
  });

  button.addEventListener('click', (e) => {
    if (shell.dataset.strokeActive === 'true') return;
    if (e.timeStamp < suppressNextClickUntilMs) {
      suppressNextClickUntilMs = 0;
      return;
    }
    suppressNextClickUntilMs = 0;
    handler();
  });
}
