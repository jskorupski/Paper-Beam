import {
  CANDIDATE_BUFFER_MS,
  CANDIDATE_MOVE_THRESHOLD_PX,
  MAX_SIMULTANEOUS_STROKES,
  PALM_AREA_PX2,
  PALM_MAJOR_AXIS_PX,
  PEN_PALM_COOLDOWN_MS,
} from '../core/constants';

export type PointerSlotState = 'CANDIDATE' | 'DRAWING' | 'PALM_REJECTED' | 'GESTURE';

export interface PointerSampleInput {
  pointerId: number;
  pointerType: 'touch' | 'pen' | 'mouse';
  clientX: number;
  clientY: number;
  width: number;
  height: number;
  timestampMs: number;
  viewportWidth: number;
  viewportHeight: number;
}

export interface BufferedSample {
  clientX: number;
  clientY: number;
  timestampMs: number;
}

export interface TouchSlot {
  pointerId: number;
  pointerType: 'touch' | 'pen' | 'mouse';
  state: PointerSlotState;
  slotIndex: number;
  downX: number;
  downY: number;
  lastX: number;
  lastY: number;
  arcTravel: number;
  downMs: number;
  buffered: BufferedSample[];
}

export interface TouchMachineConfig {
  pinchZoomEnabled: boolean;
  allowTwoFingerPan?: boolean;
}

export type MachineAction =
  | { type: 'none' }
  | { type: 'start_stroke'; pointerId: number; slotIndex: number; samples: BufferedSample[] }
  | { type: 'extend_stroke'; pointerId: number; samples: BufferedSample[] }
  | {
      type: 'end_stroke';
      pointerId: number;
      commitQuickDot: boolean;
      slotIndex?: number;
      sample?: BufferedSample;
    }
  | { type: 'cancel_stroke'; pointerId: number }
  | { type: 'gesture_start'; span: number; midX: number; midY: number }
  | {
      type: 'gesture_update';
      span: number;
      scaleFactor: number;
      panDx: number;
      panDy: number;
      midX: number;
      midY: number;
    }
  | { type: 'gesture_end' };

/**
 * Pure, unit-testable Multi-Touch, Co-Draw & Palm Rejection state machine (`src/input/touch-state-machine.ts`).
 */
export class TouchStateMachine {
  private slots = new Map<number, TouchSlot>();
  private lastPenActivityMs = -Infinity;
  private usedSlotIndices = new Set<number>();
  private prevGestureSpan = 0;
  private prevGestureMid = { x: 0, y: 0 };
  private gestureLockActive = false;

  private allocateSlotIndex(): number {
    for (let i = 0; i < MAX_SIMULTANEOUS_STROKES; i++) {
      if (!this.usedSlotIndices.has(i)) {
        this.usedSlotIndices.add(i);
        return i;
      }
    }
    return 0;
  }

  private releaseSlotIndex(slotIndex: number): void {
    this.usedSlotIndices.delete(slotIndex);
  }

  private isPalmGeometry(input: PointerSampleInput): boolean {
    if (input.pointerType !== 'touch') return false;
    const width = Number.isFinite(input.width) && input.width > 0 ? input.width : 0;
    const height = Number.isFinite(input.height) && input.height > 0 ? input.height : 0;
    // Ignore dummy <= 1px geometry emitted by browsers/tests that don't populate contact radius
    if (width > 1 || height > 1) {
      const major = Math.max(width, height);
      const area = width * height;
      if (major >= PALM_MAJOR_AXIS_PX || area >= PALM_AREA_PX2) {
        return true;
      }
    }
    return false;
  }

  private isPenBlockingTouch(input: PointerSampleInput): boolean {
    if (input.pointerType !== 'touch') return false;
    for (const s of this.slots.values()) {
      if (s.pointerType === 'pen' && s.state === 'DRAWING') return true;
    }
    return input.timestampMs - this.lastPenActivityMs <= PEN_PALM_COOLDOWN_MS;
  }

  isPalmInput(input: PointerSampleInput): boolean {
    return this.isPalmGeometry(input) || this.isPenBlockingTouch(input);
  }

  hasPointer(pointerId: number): boolean {
    return this.slots.has(pointerId);
  }

  isPalmRejected(pointerId: number): boolean {
    return this.slots.get(pointerId)?.state === 'PALM_REJECTED';
  }

  private countDrawing(): number {
    let n = 0;
    for (const s of this.slots.values()) {
      if (s.state === 'DRAWING') n++;
    }
    return n;
  }

  private countCandidates(): number {
    let n = 0;
    for (const s of this.slots.values()) {
      if (s.state === 'CANDIDATE') n++;
    }
    return n;
  }

  private countActiveNonPalmTouches(): number {
    let n = 0;
    for (const s of this.slots.values()) {
      if (s.pointerType === 'touch' && s.state !== 'PALM_REJECTED') n++;
    }
    return n;
  }

  private getGestureTouches(): TouchSlot[] {
    return [...this.slots.values()].filter((s) => s.pointerType === 'touch' && s.state === 'GESTURE');
  }

  private reconcileGestureState(actions: MachineAction[], removedGestureSlot: boolean): void {
    if (!this.gestureLockActive) return;
    if (this.countActiveNonPalmTouches() === 0) {
      this.gestureLockActive = false;
      this.prevGestureSpan = 0;
      actions.push({ type: 'gesture_end' });
      return;
    }
    if (!removedGestureSlot) return;
    const gestureSlots = this.getGestureTouches();
    if (gestureSlots.length === 2) {
      const [a, b] = gestureSlots;
      const span = Math.max(24, Math.hypot(b.lastX - a.lastX, b.lastY - a.lastY));
      const mid = { x: (a.lastX + b.lastX) * 0.5, y: (a.lastY + b.lastY) * 0.5 };
      this.prevGestureSpan = span;
      this.prevGestureMid = mid;
      actions.push({ type: 'gesture_start', span, midX: mid.x, midY: mid.y });
    }
  }

  /** Refreshes stylus cooldown timestamp without altering active slots (for pen move/up across all tools). */
  refreshPenActivity(timestampMs: number): void {
    this.lastPenActivityMs = Math.max(this.lastPenActivityMs, timestampMs);
  }

  /** Records hardware stylus activity for tap-only tools (`bucket`/`eyedropper`) and suppresses touches. */
  recordPenActivity(timestampMs: number): MachineAction[] {
    const actions: MachineAction[] = [];
    this.refreshPenActivity(timestampMs);
    for (const slot of this.slots.values()) {
      if (slot.pointerType === 'touch' && slot.state !== 'PALM_REJECTED') {
        const wasDrawing = slot.state === 'DRAWING';
        slot.state = 'PALM_REJECTED';
        this.releaseSlotIndex(slot.slotIndex);
        if (wasDrawing) actions.push({ type: 'cancel_stroke', pointerId: slot.pointerId });
      }
    }
    if (this.gestureLockActive) {
      this.gestureLockActive = false;
      this.prevGestureSpan = 0;
      actions.push({ type: 'gesture_end' });
    }
    return actions;
  }

  handleDown(input: PointerSampleInput, config: TouchMachineConfig): MachineAction[] {
    const actions: MachineAction[] = [];
    const existing = this.slots.get(input.pointerId);
    if (existing) {
      this.slots.delete(input.pointerId);
      if (existing.state === 'DRAWING') {
        this.releaseSlotIndex(existing.slotIndex);
        actions.push({ type: 'end_stroke', pointerId: existing.pointerId, commitQuickDot: false });
      }
      this.reconcileGestureState(actions, existing.state === 'GESTURE');
    }

    if (input.pointerType === 'pen') {
      actions.push(...this.recordPenActivity(input.timestampMs));
    }

    if (this.isPalmInput(input)) {
      this.slots.set(input.pointerId, {
        pointerId: input.pointerId,
        pointerType: input.pointerType,
        state: 'PALM_REJECTED',
        slotIndex: -1,
        downX: input.clientX,
        downY: input.clientY,
        lastX: input.clientX,
        lastY: input.clientY,
        arcTravel: 0,
        downMs: input.timestampMs,
        buffered: [],
      });
      return actions.length > 0 ? actions : [{ type: 'none' }];
    }

    // Check stationary bezel rest while another finger is actively drawing
    const nearBottomOrSideBezel =
      input.clientX <= 16 ||
      input.clientX >= input.viewportWidth - 16 ||
      input.clientY >= input.viewportHeight - 16;
    if (input.pointerType === 'touch' && nearBottomOrSideBezel && this.countDrawing() > 0) {
      this.slots.set(input.pointerId, {
        pointerId: input.pointerId,
        pointerType: 'touch',
        state: 'PALM_REJECTED',
        slotIndex: -1,
        downX: input.clientX,
        downY: input.clientY,
        lastX: input.clientX,
        lastY: input.clientY,
        arcTravel: 0,
        downMs: input.timestampMs,
        buffered: [],
      });
      return actions.length > 0 ? actions : [{ type: 'none' }];
    }

    // Pen and mouse promote immediately; touch enters CANDIDATE buffer or immediate GESTURE
    if (input.pointerType === 'pen' || input.pointerType === 'mouse') {
      const slotIndex = this.allocateSlotIndex();
      const sample: BufferedSample = {
        clientX: input.clientX,
        clientY: input.clientY,
        timestampMs: input.timestampMs,
      };
      this.slots.set(input.pointerId, {
        pointerId: input.pointerId,
        pointerType: input.pointerType,
        state: 'DRAWING',
        slotIndex,
        downX: input.clientX,
        downY: input.clientY,
        lastX: input.clientX,
        lastY: input.clientY,
        arcTravel: 0,
        downMs: input.timestampMs,
        buffered: [],
      });
      actions.push({ type: 'start_stroke', pointerId: input.pointerId, slotIndex, samples: [sample] });
      return actions;
    }

    // Gesture lock: keep all touches in gesture mode until ALL fingers lift (zero stray marks on lift)
    if (this.gestureLockActive) {
      this.slots.set(input.pointerId, {
        pointerId: input.pointerId,
        pointerType: 'touch',
        state: 'GESTURE',
        slotIndex: -1,
        downX: input.clientX,
        downY: input.clientY,
        lastX: input.clientX,
        lastY: input.clientY,
        arcTravel: 0,
        downMs: input.timestampMs,
        buffered: [],
      });
      const gestureSlots = this.getGestureTouches();
      if (gestureSlots.length === 2) {
        const [a, b] = gestureSlots;
        const span = Math.max(24, Math.hypot(b.lastX - a.lastX, b.lastY - a.lastY));
        const mid = { x: (a.lastX + b.lastX) * 0.5, y: (a.lastY + b.lastY) * 0.5 };
        this.prevGestureSpan = span;
        this.prevGestureMid = mid;
        actions.push({ type: 'gesture_start', span, midX: mid.x, midY: mid.y });
      }
      return actions.length > 0 ? actions : [{ type: 'none' }];
    }

    // Clean age split: when zoom/pan gesture is enabled, 2nd finger immediately resolves vs stroke
    const allowGesture = config.pinchZoomEnabled || Boolean(config.allowTwoFingerPan);
    if (allowGesture) {
      const activeTouches = [...this.slots.values()].filter(
        (s) => s.pointerType === 'touch' && (s.state === 'CANDIDATE' || s.state === 'DRAWING')
      );
      if (activeTouches.length === 1) {
        const first = activeTouches[0];
        const freshTouch =
          first.state === 'CANDIDATE' || (input.timestampMs - first.downMs <= 220 && first.arcTravel < 44);
        if (freshTouch) {
          if (first.state === 'DRAWING') {
            this.releaseSlotIndex(first.slotIndex);
            actions.push({ type: 'cancel_stroke', pointerId: first.pointerId });
          }
          first.state = 'GESTURE';
          first.slotIndex = -1;
          first.buffered = [];
          const secondSlot: TouchSlot = {
            pointerId: input.pointerId,
            pointerType: 'touch',
            state: 'GESTURE',
            slotIndex: -1,
            downX: input.clientX,
            downY: input.clientY,
            lastX: input.clientX,
            lastY: input.clientY,
            arcTravel: 0,
            downMs: input.timestampMs,
            buffered: [],
          };
          this.slots.set(input.pointerId, secondSlot);
          this.gestureLockActive = true;
          const span = Math.max(
            24,
            Math.hypot(secondSlot.lastX - first.lastX, secondSlot.lastY - first.lastY)
          );
          const mid = {
            x: (first.lastX + secondSlot.lastX) * 0.5,
            y: (first.lastY + secondSlot.lastY) * 0.5,
          };
          this.prevGestureSpan = span;
          this.prevGestureMid = mid;
          actions.push({ type: 'gesture_start', span, midX: mid.x, midY: mid.y });
          return actions;
        }
        // Established long stroke (> 220ms or >= 44px): guard against accidental 2nd finger/knuckle graze
        this.slots.set(input.pointerId, {
          pointerId: input.pointerId,
          pointerType: 'touch',
          state: 'PALM_REJECTED',
          slotIndex: -1,
          downX: input.clientX,
          downY: input.clientY,
          lastX: input.clientX,
          lastY: input.clientY,
          arcTravel: 0,
          downMs: input.timestampMs,
          buffered: [],
        });
        return actions.length > 0 ? actions : [{ type: 'none' }];
      }
    }

    if (this.countDrawing() + this.countCandidates() >= MAX_SIMULTANEOUS_STROKES) {
      return actions.length > 0 ? actions : [{ type: 'none' }];
    }

    this.slots.set(input.pointerId, {
      pointerId: input.pointerId,
      pointerType: 'touch',
      state: 'CANDIDATE',
      slotIndex: -1,
      downX: input.clientX,
      downY: input.clientY,
      lastX: input.clientX,
      lastY: input.clientY,
      arcTravel: 0,
      downMs: input.timestampMs,
      buffered: [{ clientX: input.clientX, clientY: input.clientY, timestampMs: input.timestampMs }],
    });
    return actions.length > 0 ? actions : [{ type: 'none' }];
  }

  handleMove(input: PointerSampleInput, config: TouchMachineConfig): MachineAction[] {
    const slot = this.slots.get(input.pointerId);
    if (!slot || slot.state === 'PALM_REJECTED') return [{ type: 'none' }];

    if (input.pointerType === 'pen') {
      this.refreshPenActivity(input.timestampMs);
    }

    if (this.isPalmGeometry(input)) {
      const wasDrawing = slot.state === 'DRAWING';
      const wasGesture = slot.state === 'GESTURE';
      const elapsedMs = input.timestampMs - slot.downMs;
      const withinPalmGrace = elapsedMs <= 140 && slot.arcTravel < 28;
      slot.state = 'PALM_REJECTED';
      this.releaseSlotIndex(slot.slotIndex);
      const actions: MachineAction[] = [];
      if (wasDrawing) {
        actions.push(
          withinPalmGrace
            ? { type: 'cancel_stroke', pointerId: slot.pointerId }
            : { type: 'end_stroke', pointerId: slot.pointerId, commitQuickDot: false }
        );
      }
      this.reconcileGestureState(actions, wasGesture);
      return actions.length > 0 ? actions : [{ type: 'none' }];
    }

    const sample: BufferedSample = {
      clientX: input.clientX,
      clientY: input.clientY,
      timestampMs: input.timestampMs,
    };

    if (slot.state === 'GESTURE') {
      slot.lastX = input.clientX;
      slot.lastY = input.clientY;
      const gestureSlots = this.getGestureTouches();
      if (gestureSlots.length === 2) {
        const [a, b] = gestureSlots;
        const span = Math.max(24, Math.hypot(b.lastX - a.lastX, b.lastY - a.lastY));
        const mid = { x: (a.lastX + b.lastX) * 0.5, y: (a.lastY + b.lastY) * 0.5 };
        const scaleFactor =
          config.pinchZoomEnabled && this.prevGestureSpan > 1 ? span / this.prevGestureSpan : 1;
        const panDx = mid.x - this.prevGestureMid.x;
        const panDy = mid.y - this.prevGestureMid.y;
        this.prevGestureSpan = span;
        this.prevGestureMid = mid;
        return [{ type: 'gesture_update', span, scaleFactor, panDx, panDy, midX: mid.x, midY: mid.y }];
      }
      return [{ type: 'none' }];
    }

    slot.arcTravel += Math.hypot(input.clientX - slot.lastX, input.clientY - slot.lastY);
    slot.lastX = input.clientX;
    slot.lastY = input.clientY;
    if (slot.state === 'CANDIDATE') {
      slot.buffered.push(sample);
      const travel = Math.hypot(input.clientX - slot.downX, input.clientY - slot.downY);
      const elapsed = input.timestampMs - slot.downMs;
      const allowGesture = config.pinchZoomEnabled || Boolean(config.allowTwoFingerPan);
      const bufferMs = allowGesture ? 44 : CANDIDATE_BUFFER_MS;
      const moveThresh = allowGesture ? 9 : CANDIDATE_MOVE_THRESHOLD_PX;
      if (elapsed >= bufferMs || travel >= moveThresh) {
        slot.state = 'DRAWING';
        slot.slotIndex = this.allocateSlotIndex();
        const flushed = slot.buffered;
        slot.buffered = [];
        return [
          { type: 'start_stroke', pointerId: slot.pointerId, slotIndex: slot.slotIndex, samples: flushed },
        ];
      }
      return [{ type: 'none' }];
    }

    return [{ type: 'extend_stroke', pointerId: slot.pointerId, samples: [sample] }];
  }

  handleUp(input: PointerSampleInput): MachineAction[] {
    const slot = this.slots.get(input.pointerId);
    if (!slot) return [{ type: 'none' }];
    this.slots.delete(input.pointerId);
    const gestureActions: MachineAction[] = [];
    this.reconcileGestureState(gestureActions, slot.state === 'GESTURE');

    if (input.pointerType === 'pen') {
      this.refreshPenActivity(input.timestampMs);
    }

    if (slot.state === 'CANDIDATE') {
      const dist = Math.hypot(input.clientX - slot.downX, input.clientY - slot.downY);
      const slotIndex = this.allocateSlotIndex();
      this.releaseSlotIndex(slotIndex);
      if (slot.buffered.length > 1 || dist >= 4) {
        const samples: BufferedSample[] = [
          ...slot.buffered,
          { clientX: input.clientX, clientY: input.clientY, timestampMs: input.timestampMs },
        ];
        return [
          { type: 'start_stroke', pointerId: slot.pointerId, slotIndex, samples },
          { type: 'end_stroke', pointerId: slot.pointerId, commitQuickDot: false },
          ...gestureActions,
        ];
      }
      // Quick < 32ms tap immediately commits a single dot/stamp with allocated slotIndex (`P1-3`)
      return [
        {
          type: 'end_stroke',
          pointerId: slot.pointerId,
          commitQuickDot: true,
          slotIndex,
          sample: { clientX: slot.downX, clientY: slot.downY, timestampMs: input.timestampMs },
        },
        ...gestureActions,
      ];
    }

    if (slot.state === 'DRAWING') {
      this.releaseSlotIndex(slot.slotIndex);
      const tailDist = Math.hypot(input.clientX - slot.lastX, input.clientY - slot.lastY);
      if (tailDist >= 0.5) {
        return [
          {
            type: 'extend_stroke',
            pointerId: slot.pointerId,
            samples: [{ clientX: input.clientX, clientY: input.clientY, timestampMs: input.timestampMs }],
          },
          { type: 'end_stroke', pointerId: slot.pointerId, commitQuickDot: false },
          ...gestureActions,
        ];
      }
      return [{ type: 'end_stroke', pointerId: slot.pointerId, commitQuickDot: false }, ...gestureActions];
    }

    return gestureActions.length > 0 ? gestureActions : [{ type: 'none' }];
  }

  handleCancel(
    pointerId: number,
    options?: { commitIfEstablished?: boolean; nowMs?: number }
  ): MachineAction[] {
    const slot = this.slots.get(pointerId);
    if (!slot) return [{ type: 'none' }];
    this.slots.delete(pointerId);
    const gestureActions: MachineAction[] = [];
    this.reconcileGestureState(gestureActions, slot.state === 'GESTURE');
    if (slot.state === 'DRAWING') {
      this.releaseSlotIndex(slot.slotIndex);
      const established =
        options?.commitIfEstablished === true &&
        (slot.arcTravel >= 20 || (options.nowMs !== undefined && options.nowMs - slot.downMs >= 140));
      return [
        established
          ? { type: 'end_stroke', pointerId, commitQuickDot: false }
          : { type: 'cancel_stroke', pointerId },
        ...gestureActions,
      ];
    }
    return gestureActions.length > 0 ? gestureActions : [{ type: 'none' }];
  }

  hasActiveDrawings(): boolean {
    return this.countDrawing() > 0;
  }

  /** Returns true when any pinch gesture lock or active CANDIDATE/DRAWING/GESTURE pointer exists. */
  hasActiveTouchOrGesture(): boolean {
    if (this.gestureLockActive) return true;
    for (const s of this.slots.values()) {
      if (s.state === 'CANDIDATE' || s.state === 'DRAWING' || s.state === 'GESTURE') return true;
    }
    return false;
  }

  reset(): void {
    this.slots.clear();
    this.usedSlotIndices.clear();
    this.prevGestureSpan = 0;
    this.gestureLockActive = false;
  }
}
