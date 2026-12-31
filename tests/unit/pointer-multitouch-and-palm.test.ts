import { describe, expect, it } from 'vitest';
import { CANDIDATE_BUFFER_MS, PEN_PALM_COOLDOWN_MS } from '../../src/core/constants';
import { bindTactileButtonTap } from '../../src/input/pointer-controller';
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

    // Large palm contact (>= 108px major axis or >= 9000 px²) is silently rejected
    const palmDown = sm.handleDown(
      {
        pointerId: 20,
        pointerType: 'touch',
        clientX: 400,
        clientY: 500,
        width: 112,
        height: 96,
        timestampMs: 200,
        viewportWidth: 1024,
        viewportHeight: 768,
      },
      cfg
    );
    expect(palmDown).toEqual([{ type: 'none' }]);
    expect(sm.hasActiveDrawings()).toBe(false);
  });

  it('allows iOS WebKit finger contact widths (48–72 CSS px) while rejecting genuine palms and non-finite geometry', () => {
    const sm = new TouchStateMachine();
    const cfg = { pinchZoomEnabled: true };

    for (const [pid, size] of [
      [101, 48],
      [102, 52],
      [103, 64],
      [104, 72],
    ] as const) {
      sm.reset();
      sm.handleDown(
        {
          pointerId: pid,
          pointerType: 'touch',
          clientX: 260,
          clientY: 300,
          width: size,
          height: size,
          timestampMs: 10,
          viewportWidth: 744,
          viewportHeight: 1133,
        },
        cfg
      );
      const start = sm.handleMove(
        {
          pointerId: pid,
          pointerType: 'touch',
          clientX: 284,
          clientY: 320,
          width: size,
          height: size,
          timestampMs: 10 + CANDIDATE_BUFFER_MS + 6,
          viewportWidth: 744,
          viewportHeight: 1133,
        },
        cfg
      );
      expect(start[0]?.type, `size=${size} should draw`).toBe('start_stroke');
    }

    // Non-finite width/height metadata never drops a finger contact
    sm.reset();
    expect(
      sm.isPalmInput({
        pointerId: 105,
        pointerType: 'touch',
        clientX: 260,
        clientY: 300,
        width: Number.NaN,
        height: Number.POSITIVE_INFINITY,
        timestampMs: 50,
        viewportWidth: 393,
        viewportHeight: 852,
      })
    ).toBe(false);

    // Genuine broad palm rest (>= 108px or >= 9000 px²) is rejected
    expect(
      sm.isPalmInput({
        pointerId: 106,
        pointerType: 'touch',
        clientX: 400,
        clientY: 420,
        width: 110,
        height: 88,
        timestampMs: 60,
        viewportWidth: 744,
        viewportHeight: 1133,
      })
    ).toBe(true);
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

  it('caps combined DRAWING + CANDIDATE touches at 5 so a 6th finger never bypasses or collides', () => {
    const sm = new TouchStateMachine();
    const cfg = { pinchZoomEnabled: false };

    // 3 fingers promote to DRAWING (slots 0, 1, 2)
    for (let id = 1; id <= 3; id++) {
      sm.handleDown(
        {
          pointerId: id,
          pointerType: 'touch',
          clientX: 120 * id,
          clientY: 200,
          width: 16,
          height: 16,
          timestampMs: 0,
          viewportWidth: 1024,
          viewportHeight: 768,
        },
        cfg
      );
      const startActs = sm.handleMove(
        {
          pointerId: id,
          pointerType: 'touch',
          clientX: 120 * id + 10,
          clientY: 210,
          width: 16,
          height: 16,
          timestampMs: CANDIDATE_BUFFER_MS + 5,
          viewportWidth: 1024,
          viewportHeight: 768,
        },
        cfg
      );
      expect(startActs[0].type).toBe('start_stroke');
    }

    // 2 more fingers land as CANDIDATE (3 DRAWING + 2 CANDIDATE = 5)
    for (let id = 4; id <= 5; id++) {
      sm.handleDown(
        {
          pointerId: id,
          pointerType: 'touch',
          clientX: 120 * id,
          clientY: 320,
          width: 16,
          height: 16,
          timestampMs: 50,
          viewportWidth: 1024,
          viewportHeight: 768,
        },
        cfg
      );
    }

    // 6th finger must be rejected on down and never promote on move
    const sixthDown = sm.handleDown(
      {
        pointerId: 6,
        pointerType: 'touch',
        clientX: 800,
        clientY: 320,
        width: 16,
        height: 16,
        timestampMs: 55,
        viewportWidth: 1024,
        viewportHeight: 768,
      },
      cfg
    );
    expect(sixthDown).toEqual([{ type: 'none' }]);
    const sixthMove = sm.handleMove(
      {
        pointerId: 6,
        pointerType: 'touch',
        clientX: 820,
        clientY: 350,
        width: 16,
        height: 16,
        timestampMs: 120,
        viewportWidth: 1024,
        viewportHeight: 768,
      },
      cfg
    );
    expect(sixthMove).toEqual([{ type: 'none' }]);
  });

  it('allocates distinct slotIndex on < 32ms quick tap while another finger is drawing', () => {
    const sm = new TouchStateMachine();
    const cfg = { pinchZoomEnabled: false };

    sm.handleDown(
      {
        pointerId: 1,
        pointerType: 'touch',
        clientX: 200,
        clientY: 200,
        width: 14,
        height: 14,
        timestampMs: 0,
        viewportWidth: 1024,
        viewportHeight: 768,
      },
      cfg
    );
    const start1 = sm.handleMove(
      {
        pointerId: 1,
        pointerType: 'touch',
        clientX: 215,
        clientY: 200,
        width: 14,
        height: 14,
        timestampMs: CANDIDATE_BUFFER_MS + 2,
        viewportWidth: 1024,
        viewportHeight: 768,
      },
      cfg
    );
    expect(start1[0]).toMatchObject({ type: 'start_stroke', slotIndex: 0 });

    sm.handleDown(
      {
        pointerId: 2,
        pointerType: 'touch',
        clientX: 400,
        clientY: 300,
        width: 14,
        height: 14,
        timestampMs: 40,
        viewportWidth: 1024,
        viewportHeight: 768,
      },
      cfg
    );
    const quickUp = sm.handleUp({
      pointerId: 2,
      pointerType: 'touch',
      clientX: 401,
      clientY: 301,
      width: 14,
      height: 14,
      timestampMs: 52,
      viewportWidth: 1024,
      viewportHeight: 768,
    });
    expect(quickUp[0]).toMatchObject({
      type: 'end_stroke',
      pointerId: 2,
      commitQuickDot: true,
      slotIndex: 1,
    });
  });

  it('immediately transitions to GESTURE on 2nd finger in Create/Studio, locks until all lift, and supports Play pan', () => {
    const sm = new TouchStateMachine();
    const cfg = { pinchZoomEnabled: true };

    // Finger 1 lands and promotes past 9px/44ms with short travel (< 44px)
    sm.handleDown(
      {
        pointerId: 1,
        pointerType: 'touch',
        clientX: 300,
        clientY: 300,
        width: 16,
        height: 16,
        timestampMs: 0,
        viewportWidth: 1024,
        viewportHeight: 768,
      },
      cfg
    );
    const start1 = sm.handleMove(
      {
        pointerId: 1,
        pointerType: 'touch',
        clientX: 286,
        clientY: 300,
        width: 16,
        height: 16,
        timestampMs: 16,
        viewportWidth: 1024,
        viewportHeight: 768,
      },
      cfg
    );
    expect(start1[0].type).toBe('start_stroke');

    // Finger 2 lands within 220ms -> immediately cancels Finger 1 stroke and emits gesture_start
    const down2 = sm.handleDown(
      {
        pointerId: 2,
        pointerType: 'touch',
        clientX: 400,
        clientY: 300,
        width: 16,
        height: 16,
        timestampMs: 60,
        viewportWidth: 1024,
        viewportHeight: 768,
      },
      cfg
    );
    expect(down2.map((a) => a.type)).toEqual(['cancel_stroke', 'gesture_start']);
    expect(sm.hasActiveDrawings()).toBe(false);

    const pinchMove = sm.handleMove(
      {
        pointerId: 2,
        pointerType: 'touch',
        clientX: 460,
        clientY: 300,
        width: 16,
        height: 16,
        timestampMs: 90,
        viewportWidth: 1024,
        viewportHeight: 768,
      },
      cfg
    );
    expect(pinchMove[0].type).toBe('gesture_update');
    if (pinchMove[0].type === 'gesture_update') {
      expect(pinchMove[0].scaleFactor).toBeGreaterThan(1);
    }

    // Gesture lock: lifting only Finger 2 leaves Finger 1 in GESTURE (zero accidental strokes until all lift)
    const lift2 = sm.handleUp({
      pointerId: 2,
      pointerType: 'touch',
      clientX: 460,
      clientY: 300,
      width: 16,
      height: 16,
      timestampMs: 110,
      viewportWidth: 1024,
      viewportHeight: 768,
    });
    expect(lift2).toEqual([{ type: 'none' }]);
    const moveRemaining = sm.handleMove(
      {
        pointerId: 1,
        pointerType: 'touch',
        clientX: 250,
        clientY: 320,
        width: 16,
        height: 16,
        timestampMs: 160,
        viewportWidth: 1024,
        viewportHeight: 768,
      },
      cfg
    );
    expect(moveRemaining).toEqual([{ type: 'none' }]);

    // Dropping Finger 1 finishes gesture cleanly with gesture_end
    const lift1 = sm.handleUp({
      pointerId: 1,
      pointerType: 'touch',
      clientX: 250,
      clientY: 320,
      width: 16,
      height: 16,
      timestampMs: 180,
      viewportWidth: 1024,
      viewportHeight: 768,
    });
    expect(lift1).toEqual([{ type: 'gesture_end' }]);

    // Play tier zoomed 2-finger pan keeps scaleFactor === 1 while emitting panDx/panDy
    sm.reset();
    const panCfg = { pinchZoomEnabled: false, allowTwoFingerPan: true };
    sm.handleDown(
      {
        pointerId: 10,
        pointerType: 'touch',
        clientX: 200,
        clientY: 200,
        width: 16,
        height: 16,
        timestampMs: 0,
        viewportWidth: 390,
        viewportHeight: 844,
      },
      panCfg
    );
    const panStart = sm.handleDown(
      {
        pointerId: 11,
        pointerType: 'touch',
        clientX: 280,
        clientY: 200,
        width: 16,
        height: 16,
        timestampMs: 20,
        viewportWidth: 390,
        viewportHeight: 844,
      },
      panCfg
    );
    expect(panStart.map((a) => a.type)).toEqual(['gesture_start']);
    const panMove = sm.handleMove(
      {
        pointerId: 10,
        pointerType: 'touch',
        clientX: 230,
        clientY: 210,
        width: 16,
        height: 16,
        timestampMs: 48,
        viewportWidth: 390,
        viewportHeight: 844,
      },
      panCfg
    );
    expect(panMove[0].type).toBe('gesture_update');
    if (panMove[0].type === 'gesture_update') {
      expect(panMove[0].scaleFactor).toBe(1);
      expect(panMove[0].panDx).toBeGreaterThan(0);
      expect(panMove[0].panDy).toBeGreaterThan(0);
      expect(Number.isFinite(panMove[0].midX)).toBe(true);
      expect(Number.isFinite(panMove[0].midY)).toBe(true);
    }

    // isPalmInput exposes palm geometry cleanly
    expect(
      sm.isPalmInput({
        pointerId: 99,
        pointerType: 'touch',
        clientX: 200,
        clientY: 200,
        width: 112,
        height: 92,
        timestampMs: 500,
        viewportWidth: 1024,
        viewportHeight: 768,
      })
    ).toBe(true);
  });

  it('suppresses synthetic ghost-clicks on shifted sibling buttons after non-mouse pointerup activation', () => {
    const shell = Object.assign(new EventTarget(), { dataset: {} as Record<string, string> });
    const makeBtn = () =>
      Object.assign(new EventTarget(), {
        getBoundingClientRect: () => ({ left: 0, right: 120, top: 0, bottom: 120 }),
      }) as unknown as HTMLButtonElement;

    const btnA = makeBtn();
    const btnB = makeBtn();
    let countA = 0;
    let countB = 0;
    bindTactileButtonTap(btnA, shell as unknown as HTMLElement, () => {
      countA += 1;
    });
    bindTactileButtonTap(btnB, shell as unknown as HTMLElement, () => {
      countB += 1;
    });

    const mkEvt = (type: string, extra: Record<string, unknown>) =>
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), extra);

    // Touch down/up on btnA activates btnA once
    btnA.dispatchEvent(
      mkEvt('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 40, clientY: 40 })
    );
    btnA.dispatchEvent(mkEvt('pointerup', { pointerId: 1, pointerType: 'touch', clientX: 40, clientY: 40 }));
    expect(countA).toBe(1);

    // Ghost click landing on shifted btnB at same spot MUST be blocked on shell capture
    const ghostClick = mkEvt('click', { detail: 1, clientX: 42, clientY: 38 });
    shell.dispatchEvent(ghostClick);
    if (!ghostClick.defaultPrevented) {
      btnB.dispatchEvent(ghostClick);
    }
    expect(ghostClick.defaultPrevented).toBe(true);
    expect(countB).toBe(0);

    // Keyboard activation (detail === 0) on btnB MUST still fire cleanly even within ghost window
    const kbdClick = mkEvt('click', { detail: 0, clientX: 0, clientY: 0 });
    shell.dispatchEvent(kbdClick);
    btnB.dispatchEvent(kbdClick);
    expect(countB).toBe(1);

    // Mouse pointerdown clears touch ghost guard so hybrid mouse clicks work immediately
    shell.dispatchEvent(mkEvt('pointerdown', { pointerType: 'mouse', clientX: 40, clientY: 40 }));
    const mouseClick = mkEvt('click', { detail: 1, clientX: 40, clientY: 40 });
    shell.dispatchEvent(mouseClick);
    btnB.dispatchEvent(mouseClick);
    expect(countB).toBe(2);
  });

  it('commits established strokes on mid-stroke palm spike, lost capture/cancel, duplicate pointerId, and final move sample', () => {
    const sm = new TouchStateMachine();
    const cfg = { pinchZoomEnabled: true, allowTwoFingerPan: true };
    const mkPt = (
      pointerId: number,
      clientX: number,
      clientY: number,
      timestampMs: number,
      extra?: Partial<{ pointerType: 'touch' | 'pen' | 'mouse'; width: number; height: number }>
    ) => ({
      pointerId,
      pointerType: extra?.pointerType ?? ('touch' as const),
      clientX,
      clientY,
      width: extra?.width ?? 14,
      height: extra?.height ?? 14,
      timestampMs,
      viewportWidth: 1024,
      viewportHeight: 768,
    });

    // 1. Mid-stroke palm spike (> 140ms or arcTravel >= 28) emits end_stroke, not cancel_stroke
    sm.handleDown(mkPt(1, 200, 200, 0, { width: 16, height: 16 }), cfg);
    sm.handleMove(mkPt(1, 245, 210, 60, { width: 16, height: 16 }), cfg);
    expect(sm.handleMove(mkPt(1, 260, 220, 180, { width: 112, height: 96 }), cfg)).toEqual([
      { type: 'end_stroke', pointerId: 1, commitQuickDot: false },
    ]);

    // 2. Duplicate pointerId (mouse pointerId = 1 after missed pointerup) commits previous stroke first
    sm.reset();
    sm.handleDown(mkPt(1, 100, 100, 0, { pointerType: 'mouse', width: 1, height: 1 }), cfg);
    const dupDown = sm.handleDown(mkPt(1, 300, 300, 250, { pointerType: 'mouse', width: 1, height: 1 }), cfg);
    expect(dupDown.map((a) => a.type)).toEqual(['end_stroke', 'start_stroke']);

    // 3. handleUp appends terminal segment if moved >= 0.5px since last pointermove
    const tailUp = sm.handleUp(mkPt(1, 315, 305, 280, { pointerType: 'mouse', width: 1, height: 1 }));
    expect(tailUp.map((a) => a.type)).toEqual(['extend_stroke', 'end_stroke']);

    // 4. Established stroke commits on pointercancel when commitIfEstablished=true
    sm.handleDown(mkPt(5, 150, 150, 500), cfg);
    sm.handleMove(mkPt(5, 190, 150, 560), cfg);
    expect(sm.handleCancel(5, { commitIfEstablished: true, nowMs: 650 })).toEqual([
      { type: 'end_stroke', pointerId: 5, commitQuickDot: false },
    ]);

    // 5. Scribbling back-and-forth near origin accumulates arcTravel >= 36 so 2nd touch never cancels
    sm.reset();
    sm.handleDown(mkPt(7, 300, 300, 0), cfg);
    sm.handleMove(mkPt(7, 330, 300, 40), cfg);
    sm.handleMove(mkPt(7, 302, 300, 80), cfg);
    sm.handleDown(mkPt(8, 420, 300, 120), cfg);
    const secondFingerMove = sm.handleMove(mkPt(8, 455, 300, 160), cfg);
    expect(secondFingerMove.some((a) => a.type === 'cancel_stroke')).toBe(false);
  });

  it('re-anchors 3->2 gesture lifts, unlocks palm-during-GESTURE, tracks hasActiveTouchOrGesture, and allows rapid 2nd touch taps', () => {
    const sm = new TouchStateMachine();
    const cfg = { pinchZoomEnabled: true };
    const pt = (id: number, x: number, y: number, ts: number, w = 16, h = 16) => ({
      pointerId: id,
      pointerType: 'touch' as const,
      clientX: x,
      clientY: y,
      width: w,
      height: h,
      timestampMs: ts,
      viewportWidth: 1024,
      viewportHeight: 768,
    });

    expect(sm.hasActiveTouchOrGesture()).toBe(false);
    sm.handleDown(pt(1, 200, 300, 0), cfg);
    expect(sm.hasActiveTouchOrGesture()).toBe(true); // CANDIDATE
    sm.handleDown(pt(2, 400, 300, 15), cfg);
    sm.handleDown(pt(3, 600, 300, 25), cfg);
    expect(sm.hasActiveTouchOrGesture()).toBe(true); // GESTURE

    // Lifting 3rd finger re-anchors 3->2 via gesture_start with zero jump
    const lift3 = sm.handleUp(pt(3, 600, 300, 45));
    expect(lift3).toEqual([{ type: 'gesture_start', span: 200, midX: 300, midY: 300 }]);

    // Palm widening on remaining gesture fingers releases gesture lock cleanly with gesture_end
    const palm1 = sm.handleMove(pt(1, 200, 300, 60, 120, 100), cfg);
    expect(palm1).toEqual([{ type: 'none' }]);
    const palm2 = sm.handleMove(pt(2, 400, 300, 75, 120, 100), cfg);
    expect(palm2).toEqual([{ type: 'gesture_end' }]);
    expect(sm.hasActiveTouchOrGesture()).toBe(false);

    // Rapid 2nd touch tap within 40px/450ms is never swallowed after first ghost click is intercepted
    const shell = Object.assign(new EventTarget(), { dataset: {} as Record<string, string> });
    const btn = Object.assign(new EventTarget(), {
      getBoundingClientRect: () => ({ left: 0, right: 120, top: 0, bottom: 120 }),
    }) as unknown as HTMLButtonElement;
    let taps = 0;
    bindTactileButtonTap(btn, shell as unknown as HTMLElement, () => {
      taps += 1;
    });
    const mk = (type: string, extra: Record<string, unknown>) =>
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), extra);
    btn.dispatchEvent(mk('pointerdown', { pointerId: 11, pointerType: 'touch', clientX: 50, clientY: 50 }));
    btn.dispatchEvent(mk('pointerup', { pointerId: 11, pointerType: 'touch', clientX: 50, clientY: 50 }));
    expect(taps).toBe(1);
    const ghost1 = mk('click', { detail: 1, clientX: 50, clientY: 50 });
    shell.dispatchEvent(ghost1);
    expect(ghost1.defaultPrevented).toBe(true);
    // Second rapid click (e.g. native control) right after ghost1 was consumed must NOT be blocked
    const realClick2 = mk('click', { detail: 1, clientX: 52, clientY: 50 });
    shell.dispatchEvent(realClick2);
    expect(realClick2.defaultPrevented).toBe(false);
    // Rapid 2nd touch pointerdown within 40px keeps the ghost guard active; pointerdown outside 40px clears it
    btn.dispatchEvent(mk('pointerdown', { pointerId: 12, pointerType: 'touch', clientX: 50, clientY: 50 }));
    btn.dispatchEvent(mk('pointerup', { pointerId: 12, pointerType: 'touch', clientX: 50, clientY: 50 }));
    expect(taps).toBe(2);
    shell.dispatchEvent(mk('pointerdown', { pointerId: 13, pointerType: 'touch', clientX: 50, clientY: 50 }));
    const nearbyGhostClick = mk('click', { detail: 1, clientX: 50, clientY: 50 });
    shell.dispatchEvent(nearbyGhostClick);
    expect(nearbyGhostClick.defaultPrevented).toBe(true);

    btn.dispatchEvent(mk('pointerdown', { pointerId: 14, pointerType: 'touch', clientX: 50, clientY: 50 }));
    btn.dispatchEvent(mk('pointerup', { pointerId: 14, pointerType: 'touch', clientX: 50, clientY: 50 }));
    expect(taps).toBe(3);
    shell.dispatchEvent(
      mk('pointerdown', { pointerId: 15, pointerType: 'touch', clientX: 120, clientY: 50 })
    );
    const farAfterDownClick = mk('click', { detail: 1, clientX: 50, clientY: 50 });
    shell.dispatchEvent(farAfterDownClick);
    expect(farAfterDownClick.defaultPrevented).toBe(false);
  });
});
