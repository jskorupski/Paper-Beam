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
  downMs: number;
  buffered: BufferedSample[];
}

export interface TouchMachineConfig {
  pinchZoomEnabled: boolean;
}

export type MachineAction =
  | { type: 'none' }
  | { type: 'start_stroke'; pointerId: number; slotIndex: number; samples: BufferedSample[] }
  | { type: 'extend_stroke'; pointerId: number; samples: BufferedSample[] }
  | { type: 'end_stroke'; pointerId: number; commitQuickDot: boolean; sample?: BufferedSample }
  | { type: 'cancel_stroke'; pointerId: number }
  | { type: 'gesture_update'; scaleFactor: number; panDx: number; panDy: number };

/**
 * Pure, unit-testable Multi-Touch, Co-Draw & Palm Rejection state machine (`src/input/touch-state-machine.ts`).
 */
export class TouchStateMachine {
  private slots = new Map<number, TouchSlot>();
  private lastPenActivityMs = -Infinity;
  private usedSlotIndices = new Set<number>();
  private prevGestureSpan = 0;
  private prevGestureMid = { x: 0, y: 0 };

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
    // Ignore dummy <= 1px geometry emitted by browsers/tests that don't populate contact radius
    if (input.width > 1 || input.height > 1) {
      const major = Math.max(input.width, input.height);
      const area = input.width * input.height;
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

  private countDrawing(): number {
    let n = 0;
    for (const s of this.slots.values()) {
      if (s.state === 'DRAWING') n++;
    }
    return n;
  }

  handleDown(input: PointerSampleInput, _config: TouchMachineConfig): MachineAction[] {
    const actions: MachineAction[] = [];

    if (input.pointerType === 'pen') {
      this.lastPenActivityMs = input.timestampMs;
      // Suppress all active touch contacts immediately when hardware stylus lands
      for (const slot of this.slots.values()) {
        if (slot.pointerType === 'touch' && slot.state !== 'PALM_REJECTED') {
          const wasDrawing = slot.state === 'DRAWING';
          slot.state = 'PALM_REJECTED';
          this.releaseSlotIndex(slot.slotIndex);
          if (wasDrawing) actions.push({ type: 'cancel_stroke', pointerId: slot.pointerId });
        }
      }
    }

    if (this.isPalmGeometry(input) || this.isPenBlockingTouch(input)) {
      this.slots.set(input.pointerId, {
        pointerId: input.pointerId,
        pointerType: input.pointerType,
        state: 'PALM_REJECTED',
        slotIndex: -1,
        downX: input.clientX,
        downY: input.clientY,
        lastX: input.clientX,
        lastY: input.clientY,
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
        downMs: input.timestampMs,
        buffered: [],
      });
      return [{ type: 'none' }];
    }

    // Pen and mouse promote immediately; touch enters 32ms CANDIDATE buffer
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
        downMs: input.timestampMs,
        buffered: [],
      });
      actions.push({ type: 'start_stroke', pointerId: input.pointerId, slotIndex, samples: [sample] });
      return actions;
    }

    if (this.countDrawing() >= MAX_SIMULTANEOUS_STROKES) {
      return [{ type: 'none' }];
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
      downMs: input.timestampMs,
      buffered: [{ clientX: input.clientX, clientY: input.clientY, timestampMs: input.timestampMs }],
    });
    return [{ type: 'none' }];
  }

  handleMove(input: PointerSampleInput, config: TouchMachineConfig): MachineAction[] {
    const slot = this.slots.get(input.pointerId);
    if (!slot || slot.state === 'PALM_REJECTED') return [{ type: 'none' }];

    if (input.pointerType === 'pen') {
      this.lastPenActivityMs = input.timestampMs;
    }

    if (this.isPalmGeometry(input)) {
      const wasDrawing = slot.state === 'DRAWING';
      slot.state = 'PALM_REJECTED';
      this.releaseSlotIndex(slot.slotIndex);
      return wasDrawing ? [{ type: 'cancel_stroke', pointerId: slot.pointerId }] : [{ type: 'none' }];
    }

    const sample: BufferedSample = {
      clientX: input.clientX,
      clientY: input.clientY,
      timestampMs: input.timestampMs,
    };

    if (slot.state === 'GESTURE') {
      slot.lastX = input.clientX;
      slot.lastY = input.clientY;
      const gestureSlots = [...this.slots.values()].filter((s) => s.state === 'GESTURE');
      if (gestureSlots.length === 2) {
        const [a, b] = gestureSlots;
        const span = Math.hypot(b.lastX - a.lastX, b.lastY - a.lastY);
        const mid = { x: (a.lastX + b.lastX) * 0.5, y: (a.lastY + b.lastY) * 0.5 };
        const scaleFactor = this.prevGestureSpan > 1 ? span / this.prevGestureSpan : 1;
        const panDx = mid.x - this.prevGestureMid.x;
        const panDy = mid.y - this.prevGestureMid.y;
        this.prevGestureSpan = span;
        this.prevGestureMid = mid;
        return [{ type: 'gesture_update', scaleFactor, panDx, panDy }];
      }
      return [{ type: 'none' }];
    }

    if (slot.state === 'CANDIDATE') {
      slot.buffered.push(sample);
      slot.lastX = input.clientX;
      slot.lastY = input.clientY;

      // Check 2-finger pinch/pan escalation when pinchZoomEnabled (Create/Studio)
      if (config.pinchZoomEnabled) {
        const candidates = [...this.slots.values()].filter(
          (s) => s.pointerType === 'touch' && s.state === 'CANDIDATE'
        );
        if (candidates.length === 2 && Math.abs(candidates[0].downMs - candidates[1].downMs) <= 120) {
          const [a, b] = candidates;
          const dist0 = Math.hypot(b.downX - a.downX, b.downY - a.downY);
          const dist1 = Math.hypot(b.lastX - a.lastX, b.lastY - a.lastY);
          const v1x = a.lastX - a.downX;
          const v1y = a.lastY - a.downY;
          const v2x = b.lastX - b.downX;
          const v2y = b.lastY - b.downY;
          const d1 = Math.hypot(v1x, v1y);
          const d2 = Math.hypot(v2x, v2y);
          const dot = d1 > 2 && d2 > 2 ? (v1x * v2x + v1y * v2y) / (d1 * d2) : 0;
          if (Math.abs(dist1 - dist0) > 14 || (d1 > 8 && d2 > 8 && dot > 0.75)) {
            a.state = 'GESTURE';
            b.state = 'GESTURE';
            a.buffered = [];
            b.buffered = [];
            this.prevGestureSpan = dist1;
            this.prevGestureMid = { x: (a.lastX + b.lastX) * 0.5, y: (a.lastY + b.lastY) * 0.5 };
            return [{ type: 'none' }];
          }
        }
      }

      const travel = Math.hypot(input.clientX - slot.downX, input.clientY - slot.downY);
      const elapsed = input.timestampMs - slot.downMs;
      if (elapsed >= CANDIDATE_BUFFER_MS || travel >= CANDIDATE_MOVE_THRESHOLD_PX) {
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

    slot.lastX = input.clientX;
    slot.lastY = input.clientY;
    return [{ type: 'extend_stroke', pointerId: slot.pointerId, samples: [sample] }];
  }

  handleUp(input: PointerSampleInput): MachineAction[] {
    const slot = this.slots.get(input.pointerId);
    if (!slot) return [{ type: 'none' }];
    this.slots.delete(input.pointerId);

    if (input.pointerType === 'pen') {
      this.lastPenActivityMs = input.timestampMs;
    }

    if (slot.state === 'CANDIDATE') {
      // Quick < 32ms tap immediately commits a single dot/stamp (`P1-3`)
      return [
        {
          type: 'end_stroke',
          pointerId: slot.pointerId,
          commitQuickDot: true,
          sample: { clientX: slot.downX, clientY: slot.downY, timestampMs: input.timestampMs },
        },
      ];
    }

    if (slot.state === 'DRAWING') {
      this.releaseSlotIndex(slot.slotIndex);
      return [{ type: 'end_stroke', pointerId: slot.pointerId, commitQuickDot: false }];
    }

    return [{ type: 'none' }];
  }

  handleCancel(pointerId: number): MachineAction[] {
    const slot = this.slots.get(pointerId);
    if (!slot) return [{ type: 'none' }];
    this.slots.delete(pointerId);
    if (slot.state === 'DRAWING') {
      this.releaseSlotIndex(slot.slotIndex);
      return [{ type: 'cancel_stroke', pointerId }];
    }
    return [{ type: 'none' }];
  }

  hasActiveDrawings(): boolean {
    return this.countDrawing() > 0;
  }

  reset(): void {
    this.slots.clear();
    this.usedSlotIndices.clear();
  }
}
