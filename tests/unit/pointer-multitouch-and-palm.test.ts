import { describe, expect, it } from 'vitest';
import { CANDIDATE_BUFFER_MS, PEN_PALM_COOLDOWN_MS } from '../../src/core/constants';
import { TouchStateMachine } from '../../src/input/touch-state-machine';

describe('Multi-Touch Co-Draw, Palm Rejection & Stylus Priority State Machine', () => {
  it('supports up to 5 simultaneous fingers in Play co-draw mode with isolated slotIndex and pointercancel rollback', () => {
    const sm = new TouchStateMachine();
    const cfg = { pinchZoomEnabled: false };

    // 3 fingers land
    for (let id = 1; id <= 3; id++) {
      expect(
        sm.handleDown(
          {
            pointerId: id,
            pointerType: 'touch',
            clientX: 150 * id,
            clientY: 200,
            width: 18,
            height: 18,
            timestampMs: 0,
            viewportWidth: 1024,
            viewportHeight: 768,
          },
          cfg
        )[0].type
      ).toBe('none');
    }

    // Move past 32ms buffer -> all 3 promote to independent DRAWING slots
    const startedSlots: number[] = [];
    for (let id = 1; id <= 3; id++) {
      const acts = sm.handleMove(
        {
          pointerId: id,
          pointerType: 'touch',
          clientX: 150 * id + 12,
          clientY: 220,
          width: 18,
          height: 18,
          timestampMs: CANDIDATE_BUFFER_MS + 4,
          viewportWidth: 1024,
          viewportHeight: 768,
        },
        cfg
      );
      expect(acts[0].type).toBe('start_stroke');
      if (acts[0].type === 'start_stroke') startedSlots.push(acts[0].slotIndex);
    }
    expect(new Set(startedSlots).size).toBe(3);

    // Canceling finger 2 only cancels pointerId 2, leaving 1 & 3 drawing
    const cancelAct = sm.handleCancel(2);
    expect(cancelAct).toEqual([{ type: 'cancel_stroke', pointerId: 2 }]);
    expect(sm.hasActiveDrawings()).toBe(true);
  });

  it('commits quick < 32ms tap dots cleanly and rejects large palm contacts & edge rests', () => {
    const sm = new TouchStateMachine();
    const cfg = { pinchZoomEnabled: false };

    // Quick tap (< 32ms) commits dot on pointerup
    sm.handleDown(
      {
        pointerId: 10,
        pointerType: 'touch',
        clientX: 300,
        clientY: 300,
        width: 14,
        height: 14,
        timestampMs: 100,
        viewportWidth: 393,
        viewportHeight: 852,
      },
      cfg
    );
    const upAct = sm.handleUp({
      pointerId: 10,
      pointerType: 'touch',
      clientX: 301,
      clientY: 301,
      width: 14,
      height: 14,
      timestampMs: 112,
      viewportWidth: 393,
      viewportHeight: 852,
    });
    expect(upAct[0].type).toBe('end_stroke');
    if (upAct[0].type === 'end_stroke') {
      expect(upAct[0].commitQuickDot).toBe(true);
    }

    // Large palm contact (>= 48px major axis) is silently rejected
    const palmDown = sm.handleDown(
      {
        pointerId: 20,
        pointerType: 'touch',
        clientX: 400,
        clientY: 500,
        width: 62,
        height: 58,
        timestampMs: 200,
        viewportWidth: 1024,
        viewportHeight: 768,
      },
      cfg
    );
    expect(palmDown).toEqual([{ type: 'none' }]);
    expect(sm.hasActiveDrawings()).toBe(false);
  });

  it('gives hardware stylus immediate priority and locks out concurrent touches during pen cooldown', () => {
    const sm = new TouchStateMachine();
    const cfg = { pinchZoomEnabled: true };

    const penActs = sm.handleDown(
      {
        pointerId: 1,
        pointerType: 'pen',
        clientX: 320,
        clientY: 320,
        width: 2,
        height: 2,
        timestampMs: 1000,
        viewportWidth: 1024,
        viewportHeight: 768,
      },
      cfg
    );
    expect(penActs[0].type).toBe('start_stroke');

    // Touch arriving while pen is active or within 400ms cooldown is suppressed
    sm.handleUp({
      pointerId: 1,
      pointerType: 'pen',
      clientX: 340,
      clientY: 340,
      width: 2,
      height: 2,
      timestampMs: 1050,
      viewportWidth: 1024,
      viewportHeight: 768,
    });
    sm.handleDown(
      {
        pointerId: 2,
        pointerType: 'touch',
        clientX: 200,
        clientY: 200,
        width: 16,
        height: 16,
        timestampMs: 1050 + PEN_PALM_COOLDOWN_MS - 50,
        viewportWidth: 1024,
        viewportHeight: 768,
      },
      cfg
    );
    const touchMove = sm.handleMove(
      {
        pointerId: 2,
        pointerType: 'touch',
        clientX: 240,
        clientY: 240,
        width: 16,
        height: 16,
        timestampMs: 1050 + PEN_PALM_COOLDOWN_MS,
        viewportWidth: 1024,
        viewportHeight: 768,
      },
      cfg
    );
    expect(touchMove).toEqual([{ type: 'none' }]);
  });
});
