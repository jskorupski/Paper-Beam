import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrushToolId, QuantizedPoint } from '../../src/core/types';
import { PointerController } from '../../src/input/pointer-controller';
import { installViewportGuard, isIosStandalonePwa } from '../../src/input/viewport-guard';
import type { CanvasStack } from '../../src/render/canvas-stack';

describe('Safari 27.2 & iOS PointerController Lifecycle', () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevWindow !== undefined) globalThis.window = prevWindow;
    if (prevDocument !== undefined) globalThis.document = prevDocument;
  });

  function setupController(tool: BrushToolId = 'crayon') {
    const winTarget = new EventTarget();
    const docTarget = new EventTarget();
    let nowVal = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowVal);

    globalThis.window = Object.assign(winTarget, {
      innerWidth: 744,
      innerHeight: 1133,
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        cb(nowVal);
        return 1;
      },
      cancelAnimationFrame: () => {},
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    }) as unknown as Window & typeof globalThis;

    globalThis.document = Object.assign(docTarget, {
      hidden: false,
    }) as unknown as Document;

    const canvas = Object.assign(new EventTarget(), {
      setPointerCapture: () => {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 744, height: 1000 }),
    });
    const stage = new EventTarget();
    const shell = Object.assign(new EventTarget(), { dataset: {} as Record<string, string> });

    const begins: QuantizedPoint[] = [];
    const extendsLog: QuantizedPoint[][] = [];
    const ends: Array<{ id: number; ok: boolean }> = [];
    let cancels = 0;

    const stack = {
      stickers: { getInstances: () => [] },
      clientToLogical: (x: number, y: number) => ({ x, y }),
      getZoom: () => 1,
      getPan: () => ({ x: 0, y: 0 }),
      getDimensions: () => ({ width: 1200, height: 1600 }),
      getSheetClientRect: () => ({ left: 0, top: 0, width: 744, height: 1000 }),
      beginStroke: (
        _pid: number,
        _slot: number,
        _tool: BrushToolId,
        _sub: string,
        _c: string,
        _s: number,
        _o: number,
        q0: QuantizedPoint
      ) => {
        begins.push(q0);
      },
      extendStroke: (_pid: number, pts: QuantizedPoint[]) => {
        extendsLog.push(pts);
      },
      flushRenderIfDirty: () => {},
      endStroke: (pid: number) => {
        ends.push({ id: pid, ok: true });
        return { id: `cmd-${pid}`, type: 'stroke' };
      },
      cancelStroke: () => {
        cancels += 1;
      },
    } as unknown as CanvasStack;

    const ctrl = new PointerController(
      canvas as unknown as HTMLCanvasElement,
      stage as unknown as HTMLElement,
      shell as unknown as HTMLElement,
      stack,
      {
        getParams: () => ({
          tier: 'play',
          tool,
          subMode: 'rainbow',
          color: '#1A73E8',
          sizePx: 14,
          opacity: 1,
          pinchZoomEnabled: false,
        }),
        onFirstPointerDown: () => {},
        onStrokeSample: () => {},
        onBucketFill: () => {},
        onStrokeEnd: () => {},
      }
    );

    return {
      ctrl,
      canvas,
      winTarget,
      begins,
      extendsLog,
      ends,
      getCancels: () => cancels,
      advanceNow: (ms: number) => {
        nowVal += ms;
      },
    };
  }

  it('ignores touch lostpointercapture (0,0) and commits OS-uptime Safari coalesced touch strokes', () => {
    const h = setupController('crayon');
    const mkEvt = (type: string, extra: Record<string, unknown>) => {
      const { timeStamp, ...rest } = extra;
      const ev = Object.assign(new Event(type, { bubbles: true, cancelable: true }), rest);
      if (timeStamp !== undefined) Object.defineProperty(ev, 'timeStamp', { value: timeStamp });
      return ev;
    };

    // Safari 27.2 emits OS uptime timestamps (~8e11) and 52px iOS finger contact width
    h.canvas.dispatchEvent(
      mkEvt('pointerdown', {
        pointerId: 11,
        pointerType: 'touch',
        clientX: 200,
        clientY: 300,
        width: 52,
        height: 52,
        timeStamp: 816595381000,
        pressure: 0,
      })
    );
    h.advanceNow(40);
    h.canvas.dispatchEvent(
      mkEvt('pointermove', {
        pointerId: 11,
        pointerType: 'touch',
        clientX: 240,
        clientY: 340,
        width: 54,
        height: 54,
        timeStamp: 816595381040,
        getCoalescedEvents: () => [
          {
            pointerType: 'touch',
            clientX: 220,
            clientY: 320,
            width: 52,
            height: 52,
            timeStamp: 816595381020,
          },
          {
            pointerType: 'touch',
            clientX: 240,
            clientY: 340,
            width: 54,
            height: 54,
            timeStamp: 816595381040,
          },
        ],
      })
    );

    // Safari fires lostpointercapture with (0,0) and performance.now() epoch -> must NOT cancel or finish to (0,0)
    h.canvas.dispatchEvent(
      mkEvt('lostpointercapture', {
        pointerId: 11,
        pointerType: 'touch',
        clientX: 0,
        clientY: 0,
        buttons: 0,
        timeStamp: 1045,
      })
    );
    expect(h.getCancels()).toBe(0);
    expect(h.ends).toHaveLength(0);

    // Window pointerup commits cleanly with small quantized relative timestamps (never 8e11)
    h.advanceNow(18);
    h.winTarget.dispatchEvent(
      mkEvt('pointerup', {
        pointerId: 11,
        pointerType: 'touch',
        clientX: 255,
        clientY: 355,
        width: 52,
        height: 52,
        timeStamp: 816595381058,
      })
    );
    expect(h.begins).toHaveLength(1);
    expect(h.begins[0]?.t).toBe(0);
    const allExtendPts = h.extendsLog.flat();
    expect(allExtendPts.length).toBeGreaterThanOrEqual(2);
    expect(allExtendPts.every((p) => p.x >= 200 && p.y >= 300 && p.t >= 0 && p.t < 200)).toBe(true);
    expect(h.ends).toEqual([{ id: 11, ok: true }]);

    // Canvas touchmove prevents Safari rubber-band scrolling
    const touchMoveEvt = mkEvt('touchmove', {});
    h.canvas.dispatchEvent(touchMoveEvt);
    expect(touchMoveEvt.defaultPrevented).toBe(true);
    h.ctrl.dispose();
  });

  it('commits mouse lostpointercapture at lastClientPos instead of streaking to (0,0)', () => {
    const h = setupController('marker');
    const mkEvt = (type: string, extra: Record<string, unknown>) => {
      const { timeStamp, ...rest } = extra;
      const ev = Object.assign(new Event(type, { bubbles: true, cancelable: true }), rest);
      if (timeStamp !== undefined) Object.defineProperty(ev, 'timeStamp', { value: timeStamp });
      return ev;
    };

    h.canvas.dispatchEvent(
      mkEvt('pointerdown', {
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: 300,
        clientY: 300,
        width: 1,
        height: 1,
        timeStamp: 816595382000,
      })
    );
    h.advanceNow(25);
    h.canvas.dispatchEvent(
      mkEvt('pointermove', {
        pointerId: 1,
        pointerType: 'mouse',
        buttons: 1,
        clientX: 360,
        clientY: 340,
        width: 1,
        height: 1,
        timeStamp: 816595382025,
        getCoalescedEvents: () => [
          { pointerType: 'mouse', clientX: 360, clientY: 340, width: 1, height: 1, timeStamp: 816595382025 },
        ],
      })
    );

    // Mid-stroke capture loss reports clientX: 0, clientY: 0 -> should finish using lastClientPos (360, 340)
    h.canvas.dispatchEvent(
      mkEvt('lostpointercapture', {
        pointerId: 1,
        pointerType: 'mouse',
        buttons: 0,
        clientX: 0,
        clientY: 0,
        timeStamp: 1030,
      })
    );
    const allPts = h.extendsLog.flat();
    expect(allPts.some((p) => p.x === 0 && p.y === 0)).toBe(false);
    expect(h.ends).toEqual([{ id: 1, ok: true }]);
    h.ctrl.dispose();
  });

  it('suppresses cross-frame duplicate touch coordinates while flushing residual One-Euro tail on stationary pointerup', () => {
    const h = setupController('crayon');
    const mkEvt = (type: string, extra: Record<string, unknown>) => {
      const { timeStamp, ...rest } = extra;
      const ev = Object.assign(new Event(type, { bubbles: true, cancelable: true }), rest);
      if (timeStamp !== undefined) Object.defineProperty(ev, 'timeStamp', { value: timeStamp });
      return ev;
    };

    h.canvas.dispatchEvent(
      mkEvt('pointerdown', {
        pointerId: 22,
        pointerType: 'touch',
        clientX: 300,
        clientY: 400,
        width: 48,
        height: 48,
        timeStamp: 1000,
      })
    );
    h.advanceNow(40);
    // Move far enough to promote CANDIDATE -> DRAWING, then repeat identical coordinates across frames
    h.canvas.dispatchEvent(
      mkEvt('pointermove', {
        pointerId: 22,
        pointerType: 'touch',
        clientX: 340,
        clientY: 400,
        width: 48,
        height: 48,
        timeStamp: 1040,
        getCoalescedEvents: () => [
          { pointerType: 'touch', clientX: 340, clientY: 400, width: 48, height: 48, timeStamp: 1040 },
        ],
      })
    );
    const countAfterFirstMove = h.extendsLog.flat().length;
    h.advanceNow(16);
    h.canvas.dispatchEvent(
      mkEvt('pointermove', {
        pointerId: 22,
        pointerType: 'touch',
        clientX: 340,
        clientY: 400,
        width: 48,
        height: 48,
        timeStamp: 1056,
        getCoalescedEvents: () => [
          { pointerType: 'touch', clientX: 340, clientY: 400, width: 48, height: 48, timeStamp: 1056 },
        ],
      })
    );

    // Stationary pointerup (tailDist === 0) must still flush the bounded One-Euro catch-up point before endStroke
    h.advanceNow(16);
    h.winTarget.dispatchEvent(
      mkEvt('pointerup', {
        pointerId: 22,
        pointerType: 'touch',
        clientX: 340,
        clientY: 400,
        width: 48,
        height: 48,
        timeStamp: 1072,
      })
    );
    const finalPts = h.extendsLog.flat();
    expect(finalPts.length).toBeGreaterThanOrEqual(countAfterFirstMove);
    for (let i = 1; i < finalPts.length; i++) {
      expect(finalPts[i].x === finalPts[i - 1].x && finalPts[i].y === finalPts[i - 1].y).toBe(false);
    }
    expect(finalPts[finalPts.length - 1]?.x ?? 0).toBeLessThanOrEqual(340);
    expect(h.ends).toEqual([{ id: 22, ok: true }]);
    h.ctrl.dispose();
  });

  it('passes Apple Pencil (pen) coordinates straight through without touch smoothing lag', () => {
    const h = setupController('fineliner');
    const mkEvt = (type: string, extra: Record<string, unknown>) =>
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), extra);

    h.canvas.dispatchEvent(
      mkEvt('pointerdown', {
        pointerId: 33,
        pointerType: 'pen',
        clientX: 100,
        clientY: 100,
        pressure: 0.65,
        tiltX: 12,
        tiltY: 4,
      })
    );
    h.advanceNow(16);
    h.canvas.dispatchEvent(
      mkEvt('pointermove', {
        pointerId: 33,
        pointerType: 'pen',
        clientX: 148,
        clientY: 112,
        pressure: 0.7,
        tiltX: 12,
        tiltY: 4,
        getCoalescedEvents: () => [
          {
            pointerType: 'pen',
            clientX: 148,
            clientY: 112,
            pressure: 0.7,
            tiltX: 12,
            tiltY: 4,
            timeStamp: 1016,
          },
        ],
      })
    );
    h.advanceNow(16);
    h.winTarget.dispatchEvent(
      mkEvt('pointerup', {
        pointerId: 33,
        pointerType: 'pen',
        clientX: 180,
        clientY: 130,
        pressure: 0.5,
      })
    );
    const pts = h.extendsLog.flat();
    expect(pts).toEqual([
      expect.objectContaining({ x: 148, y: 112 }),
      expect.objectContaining({ x: 180, y: 130 }),
    ]);
    h.ctrl.dispose();
  });

  it('keeps CSS 100vh in iOS standalone PWA mode and sets pixel height elsewhere', () => {
    const prevNavigator = globalThis.navigator;
    const prevCss = globalThis.CSS;
    const props = new Map<string, string>();
    props.set('--app-height', '720px');
    const winTarget = new EventTarget();
    const docTarget = new EventTarget();

    globalThis.window = Object.assign(winTarget, {
      innerHeight: 720,
      visualViewport: {
        height: 720,
        addEventListener: () => {},
      },
      matchMedia: (q: string) => ({ matches: q === '(display-mode: standalone)' }),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      },
    }) as unknown as Window & typeof globalThis;

    globalThis.document = Object.assign(docTarget, {
      querySelector: () => null,
      documentElement: {
        style: {
          setProperty: (k: string, v: string) => {
            props.set(k, v);
          },
          removeProperty: (k: string) => {
            props.delete(k);
          },
        },
      },
    }) as unknown as Document;

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { standalone: true },
    });
    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      value: { supports: (prop: string) => prop === '-webkit-touch-callout' },
    });

    try {
      expect(isIosStandalonePwa()).toBe(true);
      let resizes = 0;
      installViewportGuard(() => {
        resizes++;
      });
      expect(props.has('--app-height')).toBe(false);
      expect(resizes).toBe(1);

      Object.defineProperty(globalThis, 'CSS', {
        configurable: true,
        value: { supports: () => false },
      });
      expect(isIosStandalonePwa()).toBe(false);
      winTarget.dispatchEvent(new Event('resize'));
      expect(props.get('--app-height')).toBe('720px');
      expect(resizes).toBe(2);
    } finally {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: prevNavigator,
      });
      Object.defineProperty(globalThis, 'CSS', {
        configurable: true,
        value: prevCss,
      });
    }
  });
});
