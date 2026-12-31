import { describe, expect, it } from 'vitest';
import {
  CANDIDATE_BUFFER_MS,
  MAX_SIMULTANEOUS_STROKES,
  PALM_AREA_PX2,
  PALM_MAJOR_AXIS_PX,
  PEN_PALM_COOLDOWN_MS,
} from '../../src/core/constants';
import { type PointerSampleInput, TouchStateMachine } from '../../src/input/touch-state-machine';

function pt(
  pointerId: number,
  clientX: number,
  clientY: number,
  timestampMs: number,
  extra?: Partial<PointerSampleInput>
): PointerSampleInput {
  return {
    pointerId,
    pointerType: extra?.pointerType ?? 'touch',
    clientX,
    clientY,
    width: extra?.width ?? 16,
    height: extra?.height ?? 16,
    timestampMs,
    viewportWidth: extra?.viewportWidth ?? 1024,
    viewportHeight: extra?.viewportHeight ?? 768,
  };
}

describe('TouchStateMachine Edge Matrix', () => {
  it('supports 5-finger Play co-draw, enforces 6th-finger cap, and recycles lifted slotIndex 2', () => {
    const sm = new TouchStateMachine();
    const cfg = { pinchZoomEnabled: false };

    const slotByPointer = new Map<number, number>();
    for (let id = 1; id <= MAX_SIMULTANEOUS_STROKES; id++) {
      expect(sm.handleDown(pt(id, 100 * id, 240, 0), cfg)).toEqual([{ type: 'none' }]);
      const acts = sm.handleMove(pt(id, 100 * id + 12, 250, CANDIDATE_BUFFER_MS + 4), cfg);
      expect(acts).toHaveLength(1);
      expect(acts[0].type).toBe('start_stroke');
      if (acts[0].type === 'start_stroke') {
        slotByPointer.set(id, acts[0].slotIndex);
      }
    }
    expect([...slotByPointer.values()]).toEqual([0, 1, 2, 3, 4]);

    // 6th finger is rejected on down and ignored on move while 5 fingers draw
    expect(sm.handleDown(pt(6, 700, 300, 50), cfg)).toEqual([{ type: 'none' }]);
    expect(sm.hasPointer(6)).toBe(false);
    expect(sm.handleMove(pt(6, 725, 320, 110), cfg)).toEqual([{ type: 'none' }]);

    // Lift pointerId 3 (which owns slotIndex 2) and confirm new finger recycles slotIndex 2
    const lift3 = sm.handleUp(pt(3, 312, 250, 120));
    expect(lift3).toEqual([{ type: 'end_stroke', pointerId: 3, commitQuickDot: false }]);

    expect(sm.handleDown(pt(6, 700, 300, 130), cfg)).toEqual([{ type: 'none' }]);
    const start6 = sm.handleMove(pt(6, 718, 310, 130 + CANDIDATE_BUFFER_MS + 4), cfg);
    expect(start6[0]).toMatchObject({ type: 'start_stroke', pointerId: 6, slotIndex: 2 });

    // 7th finger is capped again while 5 slots are occupied
    expect(sm.handleDown(pt(7, 820, 300, 180), cfg)).toEqual([{ type: 'none' }]);
    expect(sm.hasPointer(7)).toBe(false);
  });

  it('handles 3->2->1->2->0 gesture matrix: cancel(3), palm-on-3 re-anchor, 3-finger move=none, duplicate pointerId, and final lift', () => {
    const sm = new TouchStateMachine();
    const cfg = { pinchZoomEnabled: true };

    // 1 -> 2 -> 3 fingers enter GESTURE
    expect(sm.handleDown(pt(1, 200, 300, 0), cfg)).toEqual([{ type: 'none' }]);
    expect(sm.handleDown(pt(2, 400, 300, 12), cfg)).toEqual([
      { type: 'gesture_start', span: 200, midX: 300, midY: 300 },
    ]);
    expect(sm.handleDown(pt(3, 600, 300, 24), cfg)).toEqual([{ type: 'none' }]);

    // 3-finger moves emit none (never jump midpoint or span)
    expect(sm.handleMove(pt(3, 640, 330, 36), cfg)).toEqual([{ type: 'none' }]);
    expect(sm.handleMove(pt(1, 220, 300, 44), cfg)).toEqual([{ type: 'none' }]);

    // handleCancel(3) drops 3rd finger and re-anchors remaining 2 fingers cleanly
    expect(sm.handleCancel(3)).toEqual([{ type: 'gesture_start', span: 180, midX: 310, midY: 300 }]);

    // Re-add 3rd finger then widen it into a palm -> palm-on-3 re-anchors remaining 2 fingers
    expect(sm.handleDown(pt(3, 560, 360, 60), cfg)).toEqual([{ type: 'none' }]);
    expect(sm.handleMove(pt(3, 560, 360, 72, { width: 120, height: 100 }), cfg)).toEqual([
      { type: 'gesture_start', span: 180, midX: 310, midY: 300 },
    ]);
    expect(sm.isPalmRejected(3)).toBe(true);

    // 2 -> 1 while gestureLockActive stays locked (no stroke) -> 1 -> 2 re-anchors new gesture_start
    expect(sm.handleUp(pt(2, 400, 300, 90))).toEqual([{ type: 'none' }]);
    expect(sm.hasActiveTouchOrGesture()).toBe(true);
    expect(sm.handleMove(pt(1, 240, 300, 105), cfg)).toEqual([{ type: 'none' }]);

    expect(sm.handleDown(pt(4, 440, 300, 118), cfg)).toEqual([
      { type: 'gesture_start', span: 200, midX: 340, midY: 300 },
    ]);

    // Duplicate pointerId during active 2-finger GESTURE keeps gesture lock and re-anchors without stray stroke
    const dupInTwo = sm.handleDown(pt(1, 260, 300, 130), cfg);
    expect(dupInTwo).toEqual([{ type: 'gesture_start', span: 180, midX: 350, midY: 300 }]);
    expect(sm.hasActiveDrawings()).toBe(false);

    // Final lift 2 -> 1 -> 0 emits gesture_end cleanly and clears active touch state
    expect(sm.handleUp(pt(4, 440, 300, 150))).toEqual([{ type: 'none' }]);
    expect(sm.handleUp(pt(1, 260, 300, 165))).toEqual([{ type: 'gesture_end' }]);
    expect(sm.hasActiveTouchOrGesture()).toBe(false);

    // Duplicate pointerId when it is the SOLE remaining gesture finger releases gesture_end cleanly
    sm.handleDown(pt(10, 200, 200, 200), cfg);
    sm.handleDown(pt(11, 360, 200, 210), cfg);
    sm.handleUp(pt(11, 360, 200, 220));
    const dupSole = sm.handleDown(pt(10, 250, 250, 230), cfg);
    expect(dupSole).toEqual([{ type: 'gesture_end' }]);
    expect(sm.hasPointer(10)).toBe(true);
  });

  it('preempts pinch & Play co-draw on pen arrival, refreshes cooldown via refreshPenActivity, and recovers after 400ms', () => {
    const sm = new TouchStateMachine();
    const pinchCfg = { pinchZoomEnabled: true };

    // 1. Pen during active 2-finger pinch -> gesture_end + pen start_stroke
    sm.handleDown(pt(1, 200, 300, 0), pinchCfg);
    sm.handleDown(pt(2, 420, 300, 16), pinchCfg);
    const penDuringPinch = sm.handleDown(
      pt(99, 300, 320, 40, { pointerType: 'pen', width: 2, height: 2 }),
      pinchCfg
    );
    expect(penDuringPinch.map((a) => a.type)).toEqual(['gesture_end', 'start_stroke']);
    expect(sm.isPalmRejected(1)).toBe(true);
    expect(sm.isPalmRejected(2)).toBe(true);

    // Pen move & up refresh cooldown timestamp; explicit refreshPenActivity extends it further
    sm.handleMove(pt(99, 340, 340, 200, { pointerType: 'pen', width: 2, height: 2 }), pinchCfg);
    sm.handleUp(pt(99, 360, 350, 500, { pointerType: 'pen', width: 2, height: 2 }));
    sm.refreshPenActivity(650);

    // Touch at exactly +400ms is still within <= 400ms cooldown; touch at +401ms recovers cleanly
    const blockedAt400 = pt(5, 300, 300, 650 + PEN_PALM_COOLDOWN_MS);
    expect(sm.isPalmInput(blockedAt400)).toBe(true);
    expect(sm.handleDown(blockedAt400, pinchCfg)).toEqual([{ type: 'none' }]);
    expect(sm.isPalmRejected(5)).toBe(true);

    const recoveredAt401 = pt(6, 300, 300, 650 + PEN_PALM_COOLDOWN_MS + 1);
    expect(sm.isPalmInput(recoveredAt401)).toBe(false);
    sm.handleDown(recoveredAt401, pinchCfg);
    const started = sm.handleMove(pt(6, 330, 300, 650 + PEN_PALM_COOLDOWN_MS + 50), pinchCfg);
    expect(started[0]?.type).toBe('start_stroke');

    // 2. Pen during Play 2-finger co-draw cancels both touch strokes and starts pen stroke
    sm.reset();
    const playCfg = { pinchZoomEnabled: false };
    const t0 = 2000;
    sm.handleDown(pt(11, 200, 200, t0), playCfg);
    sm.handleMove(pt(11, 220, 200, t0 + 40), playCfg);
    sm.handleDown(pt(12, 400, 200, t0), playCfg);
    sm.handleMove(pt(12, 420, 200, t0 + 40), playCfg);
    const penDuringCoDraw = sm.handleDown(
      pt(50, 300, 300, t0 + 60, { pointerType: 'pen', width: 2, height: 2 }),
      playCfg
    );
    expect(penDuringCoDraw).toEqual([
      { type: 'cancel_stroke', pointerId: 11 },
      { type: 'cancel_stroke', pointerId: 12 },
      {
        type: 'start_stroke',
        pointerId: 50,
        slotIndex: 0,
        samples: [{ clientX: 300, clientY: 300, timestampMs: t0 + 60 }],
      },
    ]);
  });

  it('rejects <= 16px left/right/bottom bezel rests only when another finger is actively drawing', () => {
    const sm = new TouchStateMachine();
    const playCfg = { pinchZoomEnabled: false };

    // Idle canvas allows drawing starting within <= 16px of left, right, and bottom bezels
    for (const [id, x, y] of [
      [1, 16, 300],
      [2, 1024 - 16, 300],
      [3, 400, 768 - 16],
    ] as const) {
      sm.reset();
      sm.handleDown(pt(id, x, y, 0), playCfg);
      expect(sm.isPalmRejected(id)).toBe(false);
      const start = sm.handleMove(pt(id, x + (x > 500 ? -15 : 15), y - 10, 40), playCfg);
      expect(start[0]?.type, `idle bezel (${x},${y}) should draw`).toBe('start_stroke');
    }

    // While finger 10 is DRAWING, left/right/bottom <= 16px touches are rejected as PALM_REJECTED
    sm.reset();
    sm.handleDown(pt(10, 400, 300, 0), playCfg);
    sm.handleMove(pt(10, 420, 300, 40), playCfg);
    expect(sm.hasActiveDrawings()).toBe(true);

    for (const [id, x, y] of [
      [21, 16, 300],
      [22, 1024 - 16, 300],
      [23, 500, 768 - 16],
    ] as const) {
      expect(sm.handleDown(pt(id, x, y, 50), playCfg)).toEqual([{ type: 'none' }]);
      expect(sm.isPalmRejected(id)).toBe(true);
    }

    // Interior touch (> 16px from left/right/bottom) co-draws normally
    sm.handleDown(pt(24, 17, 768 - 17, 55), playCfg);
    expect(sm.isPalmRejected(24)).toBe(false);
    expect(sm.handleMove(pt(24, 32, 768 - 30, 95), playCfg)[0]?.type).toBe('start_stroke');
  });

  it('enforces 96x96 area>=9000 palm boundary, allows <=1px dummy metadata, and splits <=140ms mid-stroke palm grace', () => {
    const sm = new TouchStateMachine();
    const playCfg = { pinchZoomEnabled: false };

    expect(PALM_MAJOR_AXIS_PX).toBe(108);
    expect(PALM_AREA_PX2).toBe(9000);

    // 96x96 has major < 108 but area 9216 >= 9000 -> rejected; 94x94 (area 8836) -> allowed
    expect(sm.isPalmInput(pt(1, 300, 300, 0, { width: 96, height: 96 }))).toBe(true);
    expect(sm.isPalmInput(pt(2, 300, 300, 0, { width: 94, height: 94 }))).toBe(false);

    // <= 1px dummy contact dimensions emitted by synthetic/legacy browsers are allowed
    expect(sm.isPalmInput(pt(3, 300, 300, 0, { width: 1, height: 1 }))).toBe(false);
    expect(sm.isPalmInput(pt(4, 300, 300, 0, { width: 0, height: 0 }))).toBe(false);

    // Mid-stroke palm <= 140ms AND travel < 28px -> cancel_stroke grace
    sm.handleDown(pt(10, 200, 200, 0), playCfg);
    expect(sm.handleMove(pt(10, 212, 200, 40), playCfg)[0]?.type).toBe('start_stroke');
    expect(sm.handleMove(pt(10, 215, 200, 140, { width: 96, height: 96 }), playCfg)).toEqual([
      { type: 'cancel_stroke', pointerId: 10 },
    ]);

    // Mid-stroke palm > 140ms (even with travel < 28px) -> end_stroke (preserved)
    sm.reset();
    sm.handleDown(pt(11, 200, 200, 0), playCfg);
    expect(sm.handleMove(pt(11, 212, 200, 40), playCfg)[0]?.type).toBe('start_stroke');
    expect(sm.handleMove(pt(11, 215, 200, 141, { width: 96, height: 96 }), playCfg)).toEqual([
      { type: 'end_stroke', pointerId: 11, commitQuickDot: false },
    ]);

    // Mid-stroke palm within <= 140ms BUT travel >= 28px -> end_stroke (preserved)
    sm.reset();
    sm.handleDown(pt(12, 200, 200, 0), playCfg);
    expect(sm.handleMove(pt(12, 232, 200, 40), playCfg)[0]?.type).toBe('start_stroke');
    expect(sm.handleMove(pt(12, 236, 200, 90, { width: 112, height: 90 }), playCfg)).toEqual([
      { type: 'end_stroke', pointerId: 12, commitQuickDot: false },
    ]);
  });

  it('commits fast-flick CANDIDATE lifts, rejects slow-draw 2nd-finger grazes, and thresholds handleCancel(commitIfEstablished)', () => {
    const sm = new TouchStateMachine();
    const playCfg = { pinchZoomEnabled: false };

    // 1. Fast-flick CANDIDATE lift (< 32ms, dist >= 4px) emits start_stroke + end_stroke(commitQuickDot: false)
    sm.handleDown(pt(1, 200, 200, 0), playCfg);
    const fastFlick = sm.handleUp(pt(1, 206, 200, 14));
    expect(fastFlick).toEqual([
      {
        type: 'start_stroke',
        pointerId: 1,
        slotIndex: 0,
        samples: [
          { clientX: 200, clientY: 200, timestampMs: 0 },
          { clientX: 206, clientY: 200, timestampMs: 14 },
        ],
      },
      { type: 'end_stroke', pointerId: 1, commitQuickDot: false },
    ]);

    // 2. Slow-draw guard (pinchZoomEnabled: true, dt > 220ms even with < 44px travel) rejects 2nd finger
    sm.reset();
    const pinchCfg = { pinchZoomEnabled: true };
    sm.handleDown(pt(2, 300, 300, 0), pinchCfg);
    expect(sm.handleMove(pt(2, 312, 300, 50), pinchCfg)[0]?.type).toBe('start_stroke');
    expect(sm.handleDown(pt(3, 450, 300, 221), pinchCfg)).toEqual([{ type: 'none' }]);
    expect(sm.isPalmRejected(3)).toBe(true);
    expect(sm.handleMove(pt(3, 490, 320, 280), pinchCfg)).toEqual([{ type: 'none' }]);
    expect(sm.hasActiveDrawings()).toBe(true);

    // 3. handleCancel(commitIfEstablished: true) below vs above arcTravel (20px) and time (140ms) thresholds
    sm.reset();
    sm.handleDown(pt(4, 200, 200, 100), playCfg);
    sm.handleMove(pt(4, 210, 200, 140), playCfg); // arcTravel = 10 < 20
    expect(sm.handleCancel(4, { commitIfEstablished: true, nowMs: 220 })).toEqual([
      { type: 'cancel_stroke', pointerId: 4 },
    ]);

    sm.handleDown(pt(5, 200, 200, 100), playCfg);
    sm.handleMove(pt(5, 210, 200, 140), playCfg); // arcTravel = 10 < 20, but elapsed = 140 >= 140
    expect(sm.handleCancel(5, { commitIfEstablished: true, nowMs: 240 })).toEqual([
      { type: 'end_stroke', pointerId: 5, commitQuickDot: false },
    ]);

    sm.handleDown(pt(6, 200, 200, 100), playCfg);
    sm.handleMove(pt(6, 224, 200, 140), playCfg); // arcTravel = 24 >= 20, elapsed = 50 < 140
    expect(sm.handleCancel(6, { commitIfEstablished: true, nowMs: 150 })).toEqual([
      { type: 'end_stroke', pointerId: 6, commitQuickDot: false },
    ]);

    // commitIfEstablished: false always cancels even on long strokes
    sm.handleDown(pt(7, 200, 200, 100), playCfg);
    sm.handleMove(pt(7, 260, 200, 300), playCfg);
    expect(sm.handleCancel(7, { commitIfEstablished: false, nowMs: 320 })).toEqual([
      { type: 'cancel_stroke', pointerId: 7 },
    ]);
  });
});
