import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HapticsController } from '../../src/audio/haptics';
import type { SoundEngine } from '../../src/audio/sound-engine';
import { PEN_PALM_COOLDOWN_MS, SAFARI_EDGE_GUARD_PX } from '../../src/core/constants';
import { quantizeCoord } from '../../src/core/spline';
import { StrokeInputSmoother } from '../../src/core/stroke-smoother';
import type { BrushToolId, QuantizedPoint } from '../../src/core/types';
import {
  type ActiveBrushParams,
  PointerController,
  type PointerControllerCallbacks,
} from '../../src/input/pointer-controller';
import { SHAPE_PINCH_BUFFER_MS, STICKER_HOLD_DRAG_MS } from '../../src/input/pointer-helpers';
import {
  attachCanvasEdgeDefense,
  installViewportGuard,
  isIosStandalonePwa,
} from '../../src/input/viewport-guard';
import type { CanvasStack } from '../../src/render/canvas-stack';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import { createStickerInteractionController } from '../../src/ui/sticker-interaction';

type PKind = 'touch' | 'pen' | 'mouse';

function mkEvt(type: string, extra: Record<string, unknown> = {}) {
  const { timeStamp, ...rest } = extra;
  const ev = Object.assign(new Event(type, { bubbles: true, cancelable: true }), rest);
  if (timeStamp !== undefined) Object.defineProperty(ev, 'timeStamp', { value: timeStamp });
  return ev;
}

describe('Safari 27.2 & iOS PointerController Lifecycle', () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame;

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (prevWindow !== undefined) globalThis.window = prevWindow;
    if (prevDocument !== undefined) globalThis.document = prevDocument;
    globalThis.requestAnimationFrame = prevRaf;
  });

  function setupController(
    tool: BrushToolId = 'crayon',
    opts?: {
      deferRaf?: boolean;
      params?: Partial<ActiveBrushParams>;
      callbacks?: Partial<PointerControllerCallbacks>;
      stickers?: StickerLayerManager;
      clientToLogical?: (x: number, y: number) => { x: number; y: number };
      dims?: { width: number; height: number };
    }
  ) {
    const winTarget = new EventTarget();
    const docTarget = new EventTarget();
    const rafMap = new Map<number, FrameRequestCallback>();
    const rafCancelled: number[] = [];
    let rafSeq = 1;
    let docHidden = false;
    let nowVal = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowVal);

    const requestAnimationFrame = opts?.deferRaf
      ? (cb: FrameRequestCallback) => {
          const id = rafSeq++;
          rafMap.set(id, cb);
          return id;
        }
      : (cb: FrameRequestCallback) => {
          cb(nowVal);
          return 1;
        };
    const cancelAnimationFrame = (id: number) => {
      rafCancelled.push(id);
      rafMap.delete(id);
    };
    globalThis.requestAnimationFrame = requestAnimationFrame;
    globalThis.window = Object.assign(winTarget, {
      innerWidth: 744,
      innerHeight: 1133,
      requestAnimationFrame,
      cancelAnimationFrame,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    }) as unknown as Window & typeof globalThis;
    Object.defineProperty(docTarget, 'hidden', { configurable: true, get: () => docHidden });
    globalThis.document = docTarget as unknown as Document;

    const noop = () => undefined;
    const canvas = Object.assign(new EventTarget(), {
      width: 744,
      height: 1000,
      setPointerCapture: noop,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 744, height: 1000 }),
    });
    const stage = new EventTarget();
    const shell = Object.assign(new EventTarget(), { dataset: {} as Record<string, string> });
    const begins: QuantizedPoint[] = [];
    const extendsLog: QuantizedPoint[][] = [];
    const ends: Array<{ id: number; ok: boolean }> = [];
    const bucketFills: Array<{ x: number; y: number }> = [];
    const eyedroppers: Array<{ x: number; y: number }> = [];
    const gestureEvents: boolean[] = [];
    const lockEvents: boolean[] = [];
    let cancels = 0;
    let zoom = 1;
    let pan = { x: 0, y: 0 };
    const dims = opts?.dims ?? { width: 1200, height: 1600 };
    const activeParams: ActiveBrushParams = {
      tier: 'play',
      tool,
      subMode: 'rainbow',
      color: '#1A73E8',
      sizePx: 14,
      opacity: 1,
      pinchZoomEnabled: false,
      ...opts?.params,
    };

    const stack = {
      stickers: opts?.stickers ?? new StickerLayerManager(),
      clientToLogical: opts?.clientToLogical ?? ((x: number, y: number) => ({ x, y })),
      getZoom: () => zoom,
      getPan: () => pan,
      setZoom: (z: number, px: number, py: number) => {
        zoom = z;
        pan = { x: px, y: py };
      },
      getDisplayCanvas: () => canvas,
      getDimensions: () => dims,
      getSheetClientRect: () => ({ left: 0, top: 0, width: 744, height: 1000 }),
      beginStroke: (...args: unknown[]) => begins.push(args[7] as QuantizedPoint),
      extendStroke: (_p: number, pts: QuantizedPoint[]) => extendsLog.push(pts),
      flushRenderIfDirty: noop,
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
        getParams: () => activeParams,
        onFirstPointerDown: noop,
        onStrokeSample: noop,
        onBucketFill: (x, y) => bucketFills.push({ x, y }),
        onEyedropperSample: (x, y) => eyedroppers.push({ x, y }),
        onStrokeEnd: noop,
        onGestureActiveChange: (active) => gestureEvents.push(active),
        onStrokeActiveChange: (active) => lockEvents.push(active),
        ...opts?.callbacks,
      }
    );

    const pEvt = (
      t: EventTarget,
      type: string,
      id: number,
      p: PKind,
      x: number,
      y: number,
      ex?: Record<string, unknown>
    ) =>
      t.dispatchEvent(
        mkEvt(type, {
          pointerId: id,
          pointerType: p,
          button: 0,
          buttons: p === 'mouse' ? 1 : 0,
          clientX: x,
          clientY: y,
          ...ex,
        })
      );

    return {
      ctrl,
      canvas,
      shell,
      winTarget,
      rafMap,
      rafCancelled,
      activeParams,
      begins,
      extendsLog,
      ends,
      bucketFills,
      eyedroppers,
      gestureEvents,
      lockEvents,
      down: (id: number, p: PKind, x: number, y: number, ex?: Record<string, unknown>) =>
        pEvt(canvas, 'pointerdown', id, p, x, y, ex),
      move: (id: number, p: PKind, x: number, y: number, ex?: Record<string, unknown>) =>
        pEvt(canvas, 'pointermove', id, p, x, y, ex),
      up: (id: number, p: PKind, x: number, y: number, ex?: Record<string, unknown>) =>
        pEvt(winTarget, 'pointerup', id, p, x, y, ex),
      lost: (id: number, p: PKind, x: number, y: number, ex?: Record<string, unknown>) =>
        pEvt(canvas, 'lostpointercapture', id, p, x, y, { buttons: 0, ...ex }),
      flushRaf: () => {
        for (const [id, cb] of [...rafMap.entries()]) {
          rafMap.delete(id);
          cb(nowVal);
        }
      },
      hideAndNotify: () => {
        docHidden = true;
        docTarget.dispatchEvent(new Event('visibilitychange'));
        docHidden = false;
      },
      getCancels: () => cancels,
      advanceNow: (ms: number) => {
        nowVal += ms;
      },
    };
  }

  it('ignores touch lostpointercapture (0,0), commits mouse capture loss at lastClientPos, and handles OS-uptime Safari coalesced strokes', () => {
    const h = setupController('crayon');
    h.down(11, 'touch', 200, 300, { width: 52, height: 52, timeStamp: 816595381000, pressure: 0 });
    h.advanceNow(40);
    h.move(11, 'touch', 240, 340, {
      width: 54,
      height: 54,
      timeStamp: 816595381040,
      getCoalescedEvents: () => [
        { pointerType: 'touch', clientX: 220, clientY: 320, width: 52, height: 52, timeStamp: 816595381020 },
        { pointerType: 'touch', clientX: 240, clientY: 340, width: 54, height: 54, timeStamp: 816595381040 },
      ],
    });
    h.lost(11, 'touch', 0, 0, { timeStamp: 1045 });
    expect(h.getCancels()).toBe(0);
    expect(h.ends).toHaveLength(0);

    h.advanceNow(18);
    h.up(11, 'touch', 255, 355, { width: 52, height: 52, timeStamp: 816595381058 });
    expect(h.begins).toHaveLength(1);
    expect(h.begins[0]?.dt).toBe(0);
    const allPts = h.extendsLog.flat();
    expect(allPts.length).toBeGreaterThanOrEqual(2);
    expect(allPts.every((p) => p.x >= 200 && p.y >= 300 && p.dt > 0 && p.dt < 200)).toBe(true);
    expect(h.ends).toEqual([{ id: 11, ok: true }]);

    const touchMoveEvt = mkEvt('touchmove');
    h.canvas.dispatchEvent(touchMoveEvt);
    expect(touchMoveEvt.defaultPrevented).toBe(true);
    h.ctrl.dispose();

    const hm = setupController('marker');
    hm.down(1, 'mouse', 300, 300, { width: 1, height: 1, timeStamp: 816595382000 });
    hm.advanceNow(25);
    hm.move(1, 'mouse', 360, 340, {
      width: 1,
      height: 1,
      timeStamp: 816595382025,
      getCoalescedEvents: () => [
        { pointerType: 'mouse', clientX: 360, clientY: 340, width: 1, height: 1, timeStamp: 816595382025 },
      ],
    });
    hm.lost(1, 'mouse', 0, 0, { timeStamp: 1030 });
    expect(hm.extendsLog.flat().some((p) => p.x === 0 && p.y === 0)).toBe(false);
    expect(hm.ends).toEqual([{ id: 1, ok: true }]);
    hm.ctrl.dispose();
  });

  it('suppresses duplicate touch coords, flushes exact One-Euro tail on stationary up, and passes pen coords raw', () => {
    const h = setupController('crayon');
    const ref = new StrokeInputSmoother('touch', 300, 400, 1000);
    ref.push(340, 400, 1040);
    ref.push(340, 400, 1056);
    const expectedTail = ref.finishAtLast(1072);
    expect(expectedTail).not.toBeNull();

    h.down(22, 'touch', 300, 400, { width: 48, height: 48, timeStamp: 1000 });
    for (const [dt, ts] of [
      [40, 1040],
      [16, 1056],
    ] as const) {
      h.advanceNow(dt);
      h.move(22, 'touch', 340, 400, {
        width: 48,
        height: 48,
        timeStamp: ts,
        getCoalescedEvents: () => [
          { pointerType: 'touch', clientX: 340, clientY: 400, width: 48, height: 48, timeStamp: ts },
        ],
      });
    }
    const countBeforeUp = h.extendsLog.flat().length;
    h.advanceNow(16);
    h.up(22, 'touch', 340, 400, { width: 48, height: 48, timeStamp: 1072 });

    const finalPts = h.extendsLog.flat();
    expect(finalPts).toHaveLength(countBeforeUp + 1);
    for (let i = 1; i < finalPts.length; i++) {
      expect(finalPts[i].x === finalPts[i - 1].x && finalPts[i].y === finalPts[i - 1].y).toBe(false);
    }
    const flushedTail = finalPts[finalPts.length - 1];
    expect(flushedTail?.x).toBe(quantizeCoord(expectedTail?.x ?? 0));
    expect(flushedTail?.y).toBe(quantizeCoord(expectedTail?.y ?? 0));
    expect(h.ends).toEqual([{ id: 22, ok: true }]);
    h.ctrl.dispose();

    const hp = setupController('fineliner');
    hp.down(33, 'pen', 100, 100, { pressure: 0.65, tiltX: 12, tiltY: 4 });
    hp.advanceNow(16);
    const penSample = {
      pointerType: 'pen',
      clientX: 148,
      clientY: 112,
      pressure: 0.7,
      tiltX: 12,
      tiltY: 4,
      timeStamp: 1016,
    };
    hp.move(33, 'pen', 148, 112, { ...penSample, getCoalescedEvents: () => [penSample] });
    hp.advanceNow(16);
    hp.up(33, 'pen', 180, 130, { pressure: 0.5 });
    expect(hp.extendsLog.flat()).toEqual([
      expect.objectContaining({ x: 148, y: 112 }),
      expect.objectContaining({ x: 180, y: 130 }),
    ]);
    hp.ctrl.dispose();
  });

  it('coalesces 3 deferred rAF pointermoves into 1 extend batch and cancels pending rAF + listeners on dispose()', () => {
    const h = setupController('marker', { deferRaf: true });
    const pts: Array<[number, number]> = [
      [120, 100],
      [140, 110],
      [160, 120],
    ];
    h.down(1, 'mouse', 100, 100);
    for (const [x, y] of pts) {
      h.advanceNow(8);
      h.move(1, 'mouse', x, y);
    }
    expect(h.extendsLog).toHaveLength(0);
    expect(h.rafMap.size).toBe(1);

    h.flushRaf();
    expect(h.extendsLog).toHaveLength(1);
    expect(h.extendsLog[0]?.map((p) => [p.x, p.y])).toEqual(pts);

    h.advanceNow(8);
    h.move(1, 'mouse', 190, 130);
    expect(h.rafMap.size).toBe(1);
    h.ctrl.dispose();
    expect(h.rafMap.size).toBe(0);
    expect(h.rafCancelled.length).toBeGreaterThanOrEqual(1);

    const beginsBefore = h.begins.length;
    h.down(2, 'mouse', 220, 220);
    expect(h.begins.length).toBe(beginsBefore);
  });

  it('resets active stroke, pinch, shape, and sticker drags on blur & visibilitychange(hidden) and syncs data-stroke-active across all sources', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const onShapeUp = vi.fn();
    const onShapeCancel = vi.fn();
    const onStickerEnd = vi.fn();
    let shapeArmed = false;
    let stickerMode: 'none' | 'handled' | 'candidate' = 'none';
    const stickers = new StickerLayerManager();
    stickers.addInstance({ assetId: 'cat', cx: 300, cy: 300 });

    const h = setupController('crayon', {
      params: { pinchZoomEnabled: true },
      stickers,
      callbacks: {
        isShapeArmed: () => shapeArmed,
        onShapePointerDown: () => shapeArmed,
        onShapePointerUp: onShapeUp,
        onShapePointerCancel: onShapeCancel,
        onTrySelectOrDragStickerDown: () =>
          stickerMode === 'handled'
            ? 'handled'
            : stickerMode === 'candidate'
              ? { kind: 'candidate', stickerId: 'stk-inst-1' }
              : false,
        onCommitStickerCandidate: () => true,
        onStickerDragEnd: onStickerEnd,
      },
    });

    h.down(1, 'mouse', 200, 200);
    expect(h.shell.dataset.strokeActive).toBe('true');
    h.winTarget.dispatchEvent(new Event('blur'));
    expect(h.ends).toHaveLength(1);
    expect(h.shell.dataset.strokeActive).toBe('false');

    h.down(2, 'touch', 200, 200);
    h.down(3, 'touch', 360, 200);
    expect([h.shell.dataset.strokeActive, h.gestureEvents[h.gestureEvents.length - 1]]).toEqual([
      'true',
      true,
    ]);
    h.hideAndNotify();
    expect([h.shell.dataset.strokeActive, h.gestureEvents[h.gestureEvents.length - 1]]).toEqual([
      'false',
      false,
    ]);

    shapeArmed = true;
    h.down(4, 'mouse', 220, 220);
    expect(h.shell.dataset.strokeActive).toBe('true');
    h.winTarget.dispatchEvent(new Event('blur'));
    expect([onShapeCancel.mock.calls.length, h.shell.dataset.strokeActive]).toEqual([1, 'false']);

    h.down(5, 'touch', 220, 220);
    expect(h.shell.dataset.strokeActive).toBe('true');
    h.up(5, 'touch', 220, 220);
    expect([onShapeUp.mock.calls.length, h.shell.dataset.strokeActive]).toEqual([1, 'false']);
    shapeArmed = false;

    stickerMode = 'handled';
    h.down(6, 'mouse', 300, 300);
    expect(h.shell.dataset.strokeActive).toBe('true');
    h.hideAndNotify();
    expect([onStickerEnd.mock.calls.length, h.shell.dataset.strokeActive]).toEqual([1, 'false']);

    stickerMode = 'candidate';
    h.down(7, 'touch', 300, 300);
    expect(h.shell.dataset.strokeActive).toBe('true');
    vi.advanceTimersByTime(STICKER_HOLD_DRAG_MS + 10);
    expect(h.shell.dataset.strokeActive).toBe('true');
    h.winTarget.dispatchEvent(mkEvt('pointercancel', { pointerId: 7, pointerType: 'touch' }));
    expect(h.shell.dataset.strokeActive).toBe('false');
    expect(h.lockEvents.filter(Boolean).length).toBeGreaterThanOrEqual(5);
    h.ctrl.dispose();
  });

  it('enforces pen 400ms cooldown across Shapes, Stickers, and Bucket/Eyedropper, plus duplicate pointerId candidate hygiene', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let shapeDowns = 0;
    let stickerTries = 0;
    let stickerReturn: 'handled' | { kind: 'candidate'; stickerId: string } | false = false;
    let shapeArmed = false;
    const stickers = new StickerLayerManager();
    stickers.addInstance({ assetId: 'cat', cx: 300, cy: 300 });

    const h = setupController('bucket', {
      stickers,
      callbacks: {
        isShapeArmed: () => shapeArmed,
        onShapePointerDown: () => {
          if (!shapeArmed) return false;
          shapeDowns += 1;
          return true;
        },
        onTrySelectOrDragStickerDown: () => {
          stickerTries += 1;
          return stickerReturn;
        },
      },
    });

    h.down(1, 'pen', 200, 200);
    h.up(1, 'pen', 200, 200);
    expect(h.bucketFills).toHaveLength(1);
    stickerTries = 0;

    h.advanceNow(200);
    h.down(2, 'touch', 220, 220);
    h.up(2, 'touch', 220, 220);
    expect(h.bucketFills).toHaveLength(1);

    h.activeParams.tool = 'eyedropper';
    h.down(3, 'touch', 220, 220);
    h.up(3, 'touch', 220, 220);
    expect(h.eyedroppers).toHaveLength(0);

    h.activeParams.tool = 'crayon';
    shapeArmed = true;
    h.down(4, 'touch', 250, 250);
    expect(shapeDowns).toBe(0);
    shapeArmed = false;

    stickerReturn = 'handled';
    h.down(5, 'touch', 300, 300);
    expect(stickerTries).toBe(0);

    h.advanceNow(PEN_PALM_COOLDOWN_MS + 10);
    stickerReturn = { kind: 'candidate', stickerId: 'stk-inst-1' };
    h.down(8, 'touch', 300, 300);
    expect(h.shell.dataset.strokeActive).toBe('true');
    stickerReturn = false;
    h.down(8, 'touch', 300, 300, { width: 120, height: 100 });
    expect(h.shell.dataset.strokeActive).toBe('false');
    h.ctrl.dispose();
  });

  it('handles armed Shapes 2-finger pinch takeover, popover/Mix 2-finger suppression, and selected sticker 2-finger drag cancel + restore', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const onShapeUp = vi.fn();
    const onShapeCancel = vi.fn();
    const onShapeDown = vi.fn(() => shapeArmed);
    let shapeArmed = true;
    let suppressTap = false;

    const stickers = new StickerLayerManager();
    const inst = stickers.addInstance({ assetId: 'cat', cx: 300, cy: 300, scale: 1.2, rotationRad: 0.4 });
    let selectedId: string | null = inst.instanceId;
    const noop = () => undefined;
    const emptyScene = {
      paperId: 'warm_ivory' as const,
      coloringPageId: null,
      lineArtVisible: true,
      activeLayerIndex: 0,
      layers: [],
      stickers: [],
    };
    const stickerCtrl = createStickerInteractionController({
      stack: {
        stickers,
        getDimensions: () => ({ width: 1200, height: 1600 }),
        getSelectedStickerId: () => selectedId,
        selectSticker: (id: string | null) => {
          selectedId = id;
        },
        captureSceneSnapshot: () => emptyScene,
        transformSelectedSticker: (cx: number, cy: number, o?: { scale?: number; rotationRad?: number }) => {
          stickers.transformInstance(inst.instanceId, { cx, cy, ...o });
          return null;
        },
      } as unknown as CanvasStack,
      sound: { playButtonTap: noop, playClearWhoosh: noop } as unknown as SoundEngine,
      haptics: { trigger: noop } as unknown as HapticsController,
      getPrefs: () => createDefaultPreferences(),
      persistCommand: async () => undefined,
      syncUndoRedoUi: noop,
      syncColoringUi: noop,
    });

    const h = setupController('crayon', {
      params: { pinchZoomEnabled: true },
      stickers,
      callbacks: {
        shouldSuppressCanvasTap: () => {
          const cur = suppressTap;
          suppressTap = false;
          return cur;
        },
        isShapeArmed: () => shapeArmed,
        isShapeTrailMode: () => false,
        onShapePointerDown: onShapeDown,
        onShapePointerUp: onShapeUp,
        onShapePointerCancel: onShapeCancel,
        onTrySelectOrDragStickerDown: (pt, s) => stickerCtrl.onPointerDown(pt, s),
        onStickerDragMove: (pt) => stickerCtrl.onDragMove(pt),
        onStickerDragEnd: () => stickerCtrl.onDragEnd(),
        onStickerDragCancel: () => stickerCtrl.onDragCancel(),
      },
    });

    h.down(1, 'touch', 200, 200);
    h.advanceNow(18);
    h.down(2, 'touch', 380, 200);
    expect([onShapeDown.mock.calls.length, h.gestureEvents[h.gestureEvents.length - 1]]).toEqual([0, true]);
    h.up(1, 'touch', 200, 200);
    h.up(2, 'touch', 380, 200);

    h.down(3, 'touch', 200, 200);
    h.advanceNow(SHAPE_PINCH_BUFFER_MS + 2);
    vi.advanceTimersByTime(SHAPE_PINCH_BUFFER_MS + 2);
    expect(onShapeDown).toHaveBeenCalledTimes(1);
    h.down(4, 'touch', 380, 200);
    expect(onShapeCancel).toHaveBeenCalledTimes(1);
    h.up(3, 'touch', 200, 200);
    h.up(4, 'touch', 380, 200);
    expect(onShapeUp).toHaveBeenCalledTimes(0);
    shapeArmed = false;

    suppressTap = true;
    const gLenBefore = h.gestureEvents.length;
    h.down(5, 'touch', 120, 120);
    h.down(6, 'touch', 220, 120);
    h.advanceNow(50);
    h.move(6, 'touch', 280, 140);
    h.up(5, 'touch', 120, 120);
    h.up(6, 'touch', 280, 140);
    expect(h.begins).toHaveLength(0);
    expect(h.gestureEvents).toHaveLength(gLenBefore);

    h.down(10, 'touch', 300, 300);
    h.advanceNow(30);
    h.move(10, 'touch', 312, 308);
    expect(inst.cx).toBe(312);
    h.advanceNow(20);
    h.down(11, 'touch', 460, 300);
    expect([inst.cx, inst.cy, inst.scale, inst.rotationRad]).toEqual([300, 300, 1.2, 0.4]);
    expect(h.gestureEvents[h.gestureEvents.length - 1]).toBe(true);
    h.ctrl.dispose();
  });

  it('commits mouse buttons===0 re-entry at lastClientPos and enforces bucket/eyedropper multi-touch & gray-mat bounds guards', () => {
    const h = setupController('marker');
    h.down(1, 'mouse', 200, 200);
    h.advanceNow(16);
    h.move(1, 'mouse', 260, 240);
    h.advanceNow(16);
    h.move(1, 'mouse', 40, 40, { buttons: 0 });
    expect(h.extendsLog.flat().some((p) => p.x < 100 || p.y < 100)).toBe(false);
    expect(h.ends).toEqual([{ id: 1, ok: true }]);
    h.ctrl.dispose();

    const hTap = setupController('bucket', {
      params: { pinchZoomEnabled: true },
      dims: { width: 1000, height: 1000 },
      clientToLogical: (x, y) => ({ x: x - 100, y: y - 100 }),
    });
    for (const tool of ['bucket', 'eyedropper'] as const) {
      hTap.activeParams.tool = tool;
      for (const [pid, pType, cx] of [
        [1, 'mouse', 50],
        [2, 'pen', 1150],
        [3, 'touch', 50],
      ] as const) {
        hTap.down(pid, pType, cx, 300);
        hTap.up(pid, pType, cx, 300);
        hTap.advanceNow(PEN_PALM_COOLDOWN_MS + 10);
      }
      hTap.down(10, 'touch', 300, 300);
      hTap.down(11, 'touch', 460, 300);
      hTap.up(10, 'touch', 300, 300);
      hTap.up(11, 'touch', 460, 300);
      hTap.down(12, 'touch', 300, 300);
      hTap.advanceNow(50);
      hTap.move(12, 'touch', 340, 300);
      hTap.up(12, 'touch', 340, 300);
    }
    expect(hTap.bucketFills).toHaveLength(0);
    expect(hTap.eyedroppers).toHaveLength(0);

    hTap.activeParams.tool = 'bucket';
    hTap.down(20, 'mouse', 300, 300);
    expect(hTap.bucketFills).toEqual([{ x: 200, y: 200 }]);
    hTap.activeParams.tool = 'eyedropper';
    hTap.down(21, 'mouse', 350, 350);
    expect(hTap.eyedroppers).toEqual([{ x: 250, y: 250 }]);
    hTap.ctrl.dispose();
  });

  it('guards 28px Safari edges + stylus Scribble with AbortSignal and freezes/unlocks viewport height around dialog[open]', () => {
    const prevNavigator = globalThis.navigator;
    const prevCss = globalThis.CSS;
    const props = new Map<string, string>([['--app-height', '720px']]);
    const docDataset: Record<string, string> = {};
    const winTarget = new EventTarget();
    const docTarget = new EventTarget();
    let winWidth = 744;
    let vvHeight = 720;
    let openDialog = false;
    const syncRaf = (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    };
    globalThis.requestAnimationFrame = syncRaf;
    Object.assign(winTarget, {
      visualViewport: {
        get height() {
          return vvHeight;
        },
        addEventListener: () => undefined,
      },
      matchMedia: (q: string) => ({ matches: q === '(display-mode: standalone)' }),
      scrollTo: vi.fn(),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      requestAnimationFrame: syncRaf,
    });
    Object.defineProperties(winTarget, {
      innerWidth: { configurable: true, get: () => winWidth },
      innerHeight: { configurable: true, get: () => vvHeight },
      scrollX: { configurable: true, get: () => 0 },
      scrollY: { configurable: true, get: () => 0 },
    });
    globalThis.window = winTarget as unknown as Window & typeof globalThis;
    globalThis.document = Object.assign(docTarget, {
      querySelector: (sel: string) => (sel === 'dialog[open]' && openDialog ? ({} as Element) : null),
      documentElement: {
        dataset: docDataset,
        get clientHeight() {
          return vvHeight;
        },
        style: {
          setProperty: (k: string, v: string) => props.set(k, v),
          removeProperty: (k: string) => props.delete(k),
        },
      },
    }) as unknown as Document;

    const stage = new EventTarget();
    const canvas = new EventTarget();
    const abort = new AbortController();
    attachCanvasEdgeDefense(
      stage as unknown as HTMLElement,
      canvas as unknown as HTMLCanvasElement,
      abort.signal
    );

    for (const [cx, touchType, expected] of [
      [SAFARI_EDGE_GUARD_PX - 1, 'direct', true],
      [744 - SAFARI_EDGE_GUARD_PX + 1, 'direct', true],
      [372, 'stylus', true],
      [372, 'direct', false],
    ] as const) {
      const ev = mkEvt('touchstart', { changedTouches: [{ clientX: cx, touchType }] });
      stage.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(expected);
    }
    abort.abort();
    const afterAbort = mkEvt('touchstart', { changedTouches: [{ clientX: 4, touchType: 'stylus' }] });
    stage.dispatchEvent(afterAbort);
    expect(afterAbort.defaultPrevented).toBe(false);

    const onResize = vi.fn();
    const onClose = vi.fn();
    const setCss = (fn: (prop: string) => boolean) =>
      Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { supports: fn } });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { standalone: true } });
    setCss((prop) => prop === '-webkit-touch-callout');
    let guardHandle: ReturnType<typeof installViewportGuard> | undefined;

    try {
      expect(isIosStandalonePwa()).toBe(true);
      guardHandle = installViewportGuard(onResize, onClose);
      expect([props.get('--app-height'), docDataset.iosStandalone, onResize.mock.calls.length]).toEqual([
        '720px',
        'true',
        1,
      ]);

      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
      setCss(() => false);
      expect(isIosStandalonePwa()).toBe(false);
      winTarget.dispatchEvent(new Event('resize'));
      expect([props.get('--app-height'), docDataset.iosStandalone, onResize.mock.calls.length]).toEqual([
        '720px',
        undefined,
        2,
      ]);

      openDialog = true;
      vvHeight = 420;
      winTarget.dispatchEvent(new Event('resize'));
      expect([props.get('--app-height'), onResize.mock.calls.length]).toEqual(['720px', 2]);

      winWidth = 1133;
      vvHeight = 680;
      winTarget.dispatchEvent(new Event('resize'));
      expect([props.get('--app-height'), onResize.mock.calls.length]).toEqual(['680px', 3]);

      openDialog = false;
      vvHeight = 744;
      docTarget.dispatchEvent(new Event('close'));
      expect([props.get('--app-height'), onResize.mock.calls.length, onClose.mock.calls.length]).toEqual([
        '744px',
        4,
        1,
      ]);
    } finally {
      guardHandle?.dispose();
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNavigator });
      Object.defineProperty(globalThis, 'CSS', { configurable: true, value: prevCss });
    }
  });
});
