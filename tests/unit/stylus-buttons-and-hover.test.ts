import { afterEach, describe, expect, it, vi } from 'vitest';
import { PEN_PALM_COOLDOWN_MS } from '../../src/core/constants';
import {
  MARKER_CHISEL_RAD,
  type NormalizedStylusTelemetry,
  resolveHardwareEraserSizePx,
} from '../../src/core/stylus-telemetry';
import type { BrushToolId, QuantizedPoint } from '../../src/core/types';
import {
  attachCraftCanvasDefense,
  attachCraftWindowPointerRelease,
  CraftPalmTracker,
  didPointerDownSeeButtons,
  isCraftStuckHoverMove,
  isSafariZeroLostCapture,
  shouldIgnoreCraftPointerDown,
} from '../../src/input/craft-canvas-guard';
import { bindTimedHoldPointer } from '../../src/input/hold-ring';
import {
  type ActiveBrushParams,
  PointerController,
  type PointerControllerCallbacks,
} from '../../src/input/pointer-controller';
import { STICKER_TAP_SLOP_PX } from '../../src/input/pointer-helpers';
import {
  resolveHardwareEraserParams,
  SPEN_BARREL_GRACE_MS,
  SPEN_BARREL_GRACE_TRAVEL_PX,
} from '../../src/input/stylus-button-ops';
import {
  computeHoverPreviewGeometry,
  isStylusHoverBlockedByOverlay,
} from '../../src/input/stylus-hover-preview';
import { bindTactileButtonTap } from '../../src/input/tactile-tap';
import { attachCanvasEdgeDefense } from '../../src/input/viewport-guard';
import type { CanvasStack } from '../../src/render/canvas-stack';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import { RichEl } from './dom-test-helpers';

type PKind = 'touch' | 'pen' | 'mouse';
type Obj = Record<string, unknown>;
const mkEvt = (type: string, extra: Obj = {}) => {
  const { timeStamp, ...rest } = extra;
  const ev = Object.assign(new Event(type, { bubbles: true, cancelable: true }), rest);
  if (timeStamp !== undefined) Object.defineProperty(ev, 'timeStamp', { value: timeStamp });
  return ev;
};
const rectOf = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});

describe('Stylus Hardware Buttons, Hover Live Preview, Craft Guards & UI Tap/Hold Parity', () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (prevWin !== undefined) globalThis.window = prevWin;
    if (prevDoc !== undefined) globalThis.document = prevDoc;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
  });

  function setupHarness(opts?: {
    tool?: BrushToolId;
    params?: Partial<ActiveBrushParams>;
    callbacks?: Partial<PointerControllerCallbacks>;
    stickers?: StickerLayerManager;
    selectedStickerId?: string | null;
    noMockNow?: boolean;
  }) {
    const [winTarget, docTarget, byId, body] = [
      new EventTarget(),
      new EventTarget(),
      new Map<string, RichEl>(),
      new RichEl('body'),
    ];
    let [docHidden, openDialog, reducedMedia, vpW, vpH, nowVal] = [false, false, false, 1024, 768, 1000];
    let selectedStickerId: string | null = opts?.selectedStickerId ?? null;
    if (!opts?.noMockNow) vi.spyOn(performance, 'now').mockImplementation(() => nowVal);
    const noop = () => undefined;
    const syncRaf = (cb: FrameRequestCallback) => {
      if (!opts?.noMockNow) cb(nowVal);
      return 1;
    };
    globalThis.requestAnimationFrame = syncRaf;
    globalThis.cancelAnimationFrame = noop;
    Object.defineProperties(winTarget, {
      innerWidth: { configurable: true, get: () => vpW },
      innerHeight: { configurable: true, get: () => vpH },
    });
    globalThis.window = Object.assign(winTarget, {
      requestAnimationFrame: syncRaf,
      cancelAnimationFrame: noop,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      matchMedia: (q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)' && reducedMedia }),
    }) as unknown as Window & typeof globalThis;
    Object.defineProperty(docTarget, 'hidden', { configurable: true, get: () => docHidden });
    globalThis.document = Object.assign(docTarget, {
      body,
      getElementById: (id: string) => byId.get(id) ?? null,
      querySelector: (sel: string) =>
        sel === 'dialog[open]' && openDialog ? ({ open: true } as unknown as Element) : null,
      createElement: (tag: string) => new RichEl(tag),
    }) as unknown as Document;

    const ids =
      'color-tray-popover desk-menu-popover brush-popover addons-popover paper-popover shapes-popover symmetry-popover layers-popover sticker-studio-drawer tier-color-controls';
    for (const id of ids.split(' ')) {
      const el = new RichEl('div');
      el.id = id;
      el.hidden = id !== 'color-tray-popover' && id !== 'desk-menu-popover';
      byId.set(id, el);
    }

    const matRect = rectOf(100, 50, 800, 600);
    const [stage, paperMat, canvas, shell] = ['section', 'div', 'canvas', 'div'].map((t) => new RichEl(t));
    paperMat.className = 'paper-mat';
    canvas.id = 'studio-canvas';
    shell.dataset.strokeActive = 'false';
    paperMat.getBoundingClientRect = () => matRect;
    canvas.getBoundingClientRect = () => matRect;
    paperMat.appendChild(canvas);
    stage.appendChild(paperMat);

    const begins: Array<Obj & { slotIndex: number; tool: BrushToolId; q0: QuantizedPoint }> = [];
    const extendsLog: QuantizedPoint[][] = [];
    const ends: Array<{ pointerId: number; tier: string; tool?: BrushToolId }> = [];
    const cancels: number[] = [];
    const activeToolByPtr = new Map<number, BrushToolId>();
    const bucketFills: Array<{ x: number; y: number }> = [];
    const eyedroppers: Array<{ x: number; y: number }> = [];
    const gestureEvents: boolean[] = [];
    const foleyTools: BrushToolId[] = [];
    const dims = { width: 1600, height: 1200 };
    const activeParams: ActiveBrushParams = {
      tier: 'studio',
      tool: opts?.tool ?? 'crayon',
      subMode: 'rainbow',
      color: '#EE3233',
      sizePx: 26,
      opacity: 1,
      brushEdge: 'sharp',
      eraserBrushEdge: 'soft',
      pinchZoomEnabled: true,
      ...opts?.params,
    };
    const stack = {
      stickers: opts?.stickers ?? new StickerLayerManager(),
      getSelectedStickerId: () => selectedStickerId,
      clientToLogical: (cx: number, cy: number) => ({
        x: ((cx - matRect.left) / matRect.width) * dims.width,
        y: ((cy - matRect.top) / matRect.height) * dims.height,
      }),
      getZoom: () => 1,
      getPan: () => ({ x: 0, y: 0 }),
      setZoom: noop,
      getDisplayCanvas: () => canvas,
      getDimensions: () => dims,
      getSheetClientRect: () => matRect,
      beginStroke: (
        pointerId: number,
        slotIndex: number,
        tool: BrushToolId,
        _m: string,
        _c: string,
        sizePx: number,
        opacity: number,
        q0: QuantizedPoint,
        brushEdge?: string
      ) => {
        activeToolByPtr.set(pointerId, tool);
        begins.push({ pointerId, slotIndex, tool, sizePx, opacity, brushEdge, q0 });
      },
      extendStroke: (_pid: number, pts: QuantizedPoint[]) => extendsLog.push(pts),
      flushRenderIfDirty: noop,
      endStroke: (pointerId: number, tier: string) => {
        const tool = activeToolByPtr.get(pointerId);
        activeToolByPtr.delete(pointerId);
        ends.push({ pointerId, tier, tool });
        return { kind: 'stroke', id: `cmd-${ends.length}`, tool: tool ?? 'crayon' };
      },
      cancelStroke: (pid: number) => {
        activeToolByPtr.delete(pid);
        cancels.push(pid);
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
        onStrokeSample: (tool) => foleyTools.push(tool),
        onBucketFill: (x, y) => bucketFills.push({ x, y }),
        onEyedropperSample: (x, y) => eyedroppers.push({ x, y }),
        onStrokeEnd: noop,
        onGestureActiveChange: (active) => gestureEvents.push(active),
        ...opts?.callbacks,
      }
    );

    const emit = (t: EventTarget, type: string, id: number, p: PKind, x: number, y: number, ex?: Obj) =>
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
      paperMat,
      canvas,
      winTarget,
      body,
      byId,
      activeParams,
      begins,
      extendsLog,
      ends,
      cancels,
      bucketFills,
      eyedroppers,
      foleyTools,
      getCursor: () => paperMat.querySelector('#stylus-hover-cursor'),
      getHoverLayer: () => paperMat.querySelector('.stylus-hover-layer'),
      setState: (s: {
        vp?: [number, number];
        dialog?: boolean;
        reduced?: boolean;
        stickerId?: string | null;
        matLeft?: number;
      }) => {
        if (s.vp) [vpW, vpH] = s.vp;
        if (s.dialog !== undefined) openDialog = s.dialog;
        if (s.reduced !== undefined) reducedMedia = s.reduced;
        if (s.stickerId !== undefined) selectedStickerId = s.stickerId;
        if (s.matLeft !== undefined) matRect.left = s.matLeft;
      },
      hideDocument: () => {
        docHidden = true;
        docTarget.dispatchEvent(new Event('visibilitychange'));
        docHidden = false;
      },
      advanceNow: (ms: number) => {
        nowVal += ms;
      },
      down: (id: number, p: PKind, x: number, y: number, ex?: Obj) =>
        emit(canvas, 'pointerdown', id, p, x, y, ex),
      move: (id: number, p: PKind, x: number, y: number, ex?: Obj) =>
        emit(canvas, 'pointermove', id, p, x, y, ex),
      up: (id: number, p: PKind, x: number, y: number, ex?: Obj) =>
        emit(winTarget, 'pointerup', id, p, x, y, ex),
      cancel: (id: number, p: PKind, ex?: Obj) => emit(winTarget, 'pointercancel', id, p, 0, 0, ex),
      pinch: (a: number, b: number, mid?: () => void) => {
        emit(canvas, 'pointerdown', a, 'touch', 240, 240, { width: 16, height: 16 });
        emit(canvas, 'pointerdown', b, 'touch', 420, 240, { width: 16, height: 16 });
        const started = gestureEvents[gestureEvents.length - 1];
        mid?.();
        emit(winTarget, 'pointerup', a, 'touch', 240, 240);
        emit(winTarget, 'pointerup', b, 'touch', 420, 240);
        return started;
      },
    };
  }

  it('P0-1: gates mid-air barrel promotion, rejects aux buttons, and bypasses tap-only/Shapes/Stickers', () => {
    const onShapeDown = vi.fn(() => shapeArmed);
    let shapeArmed = true;
    let stickerRes: 'handled' | 'deselected' | false = 'handled';
    const onStickerDown = vi.fn(() => stickerRes);
    const stickers = new StickerLayerManager();
    stickers.addInstance({ assetId: 'cat', cx: 500, cy: 400 });
    const h = setupHarness({
      tool: 'bucket',
      stickers,
      params: { sizePx: 3, tier: 'studio', eraserBrushEdge: 'soft' },
      callbacks: {
        isShapeArmed: () => shapeArmed,
        onShapePointerDown: onShapeDown,
        onTrySelectOrDragStickerDown: onStickerDown,
      },
    });

    for (const btn of [1, 3, 4]) h.down(btn, 'pen', 300, 250, { button: btn, buttons: 0, pressure: 0 });
    expect([h.begins.length, h.bucketFills.length, onShapeDown.mock.calls.length]).toEqual([0, 0, 0]);

    // Mid-air barrel click (`button: 2, buttons: 2, pressure: 0`) shows dashed eraser hover without stroking or palm lockout
    h.down(7, 'pen', 320, 260, { button: 2, buttons: 2, pressure: 0 });
    expect([h.begins.length, h.bucketFills.length, h.getCursor()?.hidden]).toEqual([0, 0, false]);
    expect([h.getCursor()?.dataset.hoverMode, h.getCursor()?.dataset.hoverStyle]).toEqual([
      'eraser',
      'dashed',
    ]);
    h.up(7, 'pen', 320, 260, { button: 2, buttons: 0, pressure: 0 });

    // Touch pinch works immediately after mid-air barrel release (zero phantom 400ms lockout)
    expect(h.pinch(20, 21)).toBe(true);

    // Mid-air barrel hover -> chorded contact (`buttons: 3, pressure: 0.45`) promotes to Momentary Soft Eraser
    h.move(8, 'pen', 350, 250, { button: -1, buttons: 2, pressure: 0 });
    expect(h.begins).toHaveLength(0);
    h.advanceNow(16);
    h.move(8, 'pen', 355, 255, { button: -1, buttons: 3, pressure: 0.45 });
    expect(h.getCursor()?.hidden).toBe(true);
    expect(h.begins[0]).toMatchObject({
      pointerId: 8,
      tool: 'eraser',
      sizePx: resolveHardwareEraserSizePx(3, 'studio'),
      opacity: 1,
      brushEdge: 'soft',
    });
    expect(h.activeParams.tool).toBe('bucket');
    h.move(8, 'pen', 420, 290, { buttons: 3, pressure: 0.5 });
    h.up(8, 'pen', 440, 300, { buttons: 0, pressure: 0 });
    expect(h.ends).toEqual([{ pointerId: 8, tier: 'studio', tool: 'eraser' }]);
    expect(h.foleyTools.every((t) => t === 'eraser')).toBe(true);

    // Tail eraser (`button: 5, buttons: 32`) bypasses eyedropper, armed Shapes, and Stickers
    h.activeParams.tool = 'eyedropper';
    h.down(9, 'pen', 350, 250, { button: 5, buttons: 32, pressure: 0.6 });
    expect([onShapeDown.mock.calls.length, onStickerDown.mock.calls.length, h.eyedroppers.length]).toEqual([
      0, 0, 0,
    ]);
    expect(h.begins[1]?.tool).toBe('eraser');
    h.up(9, 'pen', 370, 260, { buttons: 0, pressure: 0 });

    // P0-1 guards: unowned barrel move NEVER promotes after bucket tap, sticker deselect, toolbar drag-in, or pointerleave
    [shapeArmed, stickerRes, h.activeParams.tool] = [false, false, 'bucket'];
    h.down(30, 'pen', 320, 250, { button: 0, buttons: 1, pressure: 0.5 });
    h.move(30, 'pen', 325, 250, { buttons: 3, pressure: 0.5 }); // bucket tap -> barrel bump
    h.up(30, 'pen', 325, 250, { buttons: 0, pressure: 0 });
    [h.activeParams.tool, stickerRes] = ['crayon', 'deselected'];
    h.down(31, 'pen', 320, 250, { button: 0, buttons: 1, pressure: 0.5 });
    h.move(31, 'pen', 325, 250, { buttons: 3, pressure: 0.5 }); // sticker deselect -> barrel bump
    h.up(31, 'pen', 325, 250, { buttons: 0, pressure: 0 });
    h.move(32, 'pen', 350, 250, { buttons: 3, pressure: 0.5 }); // dragged in from toolbar
    h.move(33, 'pen', 350, 250, { buttons: 2, pressure: 0 });
    h.canvas.dispatchEvent(mkEvt('pointerleave', { pointerId: 33, pointerType: 'pen' }));
    h.move(33, 'pen', 355, 255, { buttons: 3, pressure: 0.5 }); // left canvas before touching
    expect(h.begins).toHaveLength(2);

    expect(
      resolveHardwareEraserParams({ ...h.activeParams, tier: 'play', sizePx: 80, eraserBrushEdge: 'soft' })
    ).toMatchObject({ tool: 'eraser', sizePx: 48, opacity: 1, brushEdge: 'sharp' });
    h.ctrl.dispose();
  });

  it('P0-6: handles 60ms / 12px S Pen grace across brush, Shape, and Sticker candidate with zero spurious end_stroke, plus latches', () => {
    const onShapeCancel = vi.fn();
    let [shapeArmed, stickerCandidate] = [false, false];
    const stickers = new StickerLayerManager();
    stickers.addInstance({ assetId: 'cat', cx: 600, cy: 400 });
    const h = setupHarness({
      tool: 'crayon',
      stickers,
      callbacks: {
        isShapeArmed: () => shapeArmed,
        onShapePointerDown: () => shapeArmed,
        onShapePointerCancel: onShapeCancel,
        onTrySelectOrDragStickerDown: () =>
          stickerCandidate ? { kind: 'candidate', stickerId: 'stk-inst-1' } : false,
      },
    });

    // 1. Active brush stroke: late barrel within 60ms & <12px reuses DRAWING slot (0 spurious end_stroke!)
    h.down(1, 'pen', 300, 250, { button: 0, buttons: 1, pressure: 0.4 });
    const origSlot = h.begins[0]?.slotIndex;
    h.advanceNow(30);
    h.move(1, 'pen', 304, 250, { buttons: 3, pressure: 0.45 });
    expect([h.cancels, h.ends.length]).toEqual([[1], 0]);
    expect(h.begins[1]).toMatchObject({ pointerId: 1, slotIndex: origSlot, tool: 'eraser' });

    // Thumb-slip latch while erasing: dropping barrel stays in Momentary Eraser until pointerup
    h.advanceNow(100);
    h.move(1, 'pen', 360, 250, { buttons: 1, pressure: 0.5 });
    h.up(1, 'pen', 380, 250, { buttons: 0, pressure: 0 });
    expect(h.ends).toEqual([{ pointerId: 1, tier: 'studio', tool: 'eraser' }]);

    // 2. Active Shape & pending Sticker candidate cancelled cleanly within 60ms / 12px grace
    shapeArmed = true;
    h.down(2, 'pen', 300, 250, { button: 0, buttons: 1, pressure: 0.5 });
    h.advanceNow(25);
    h.move(2, 'pen', 305, 250, { buttons: 3, pressure: 0.5 });
    expect(onShapeCancel).toHaveBeenCalledTimes(1);
    expect(h.begins[h.begins.length - 1]).toMatchObject({ pointerId: 2, tool: 'eraser' });
    h.up(2, 'pen', 330, 250, { buttons: 0, pressure: 0 });
    shapeArmed = false;

    stickerCandidate = true;
    h.down(3, 'pen', 300, 250, { button: 0, buttons: 1, pressure: 0.5 });
    h.advanceNow(20);
    h.move(3, 'pen', 303, 250, { buttons: 3, pressure: 0.5 });
    expect(h.begins[h.begins.length - 1]).toMatchObject({ pointerId: 3, tool: 'eraser' });
    h.up(3, 'pen', 340, 250, { buttons: 0, pressure: 0 });
    stickerCandidate = false;

    // 3. Established stroke past >60ms OR >=12px ignores accidental barrel bump (keeps drawing Crayon)
    const beforeTime = h.begins.length;
    h.down(4, 'pen', 300, 250, { button: 0, buttons: 1, pressure: 0.5 });
    h.advanceNow(SPEN_BARREL_GRACE_MS + 10);
    h.move(4, 'pen', 302, 250, { buttons: 3, pressure: 0.5 });
    expect([h.begins.length, h.begins[h.begins.length - 1]?.tool]).toEqual([beforeTime + 1, 'crayon']);
    h.up(4, 'pen', 320, 250, { buttons: 0, pressure: 0 });

    const beforeDist = h.begins.length;
    h.down(5, 'pen', 300, 250, { button: 0, buttons: 1, pressure: 0.5 });
    h.advanceNow(10);
    h.move(5, 'pen', 300 + SPEN_BARREL_GRACE_TRAVEL_PX + 2, 250, { buttons: 3, pressure: 0.5 });
    expect([h.begins.length, h.begins[h.begins.length - 1]?.tool]).toEqual([beforeDist + 1, 'crayon']);
    h.up(5, 'pen', 340, 250, { buttons: 0, pressure: 0 });
    h.ctrl.dispose();
  });

  it('fixes hover vs contact palm cooldown, offscreen pen lift, coalesced fallback, and P1-1 carry-forward & cleanup', () => {
    const stickers = new StickerLayerManager();
    stickers.addInstance({ assetId: 'cat', cx: 600, cy: 400 });
    let stickerCandidate = false;
    const h = setupHarness({
      tool: 'marker',
      stickers,
      callbacks: {
        onTrySelectOrDragStickerDown: () =>
          stickerCandidate ? { kind: 'candidate', stickerId: 'stk-inst-1' } : false,
      },
    });

    // 1. Hovering pen NEVER refreshes 400ms palm cooldown -> 2-finger pinch works immediately
    h.move(1, 'pen', 300, 250, { buttons: 0, pressure: 0 });
    h.advanceNow(10);
    expect(h.pinch(10, 11)).toBe(true);

    // 2. P1-1: Marker twist & light pressure carry forward onto pointerup (pressure: 0, twist: 0) BEFORE cleanup
    h.down(2, 'pen', 300, 250, { buttons: 1, pressure: 0.14, twist: 60 });
    h.advanceNow(16);
    h.move(2, 'pen', 340, 250, {
      buttons: 1,
      pressure: 0.16,
      twist: 60,
      getCoalescedEvents: () => [
        { clientX: 320, clientY: 250 },
        { clientX: 340, clientY: 250 },
      ],
    });
    h.advanceNow(16);
    h.up(2, 'pen', 360, 250, { buttons: 0, pressure: 0, twist: 0 });
    const allPts = h.extendsLog.flat();
    const lastPt = allPts[allPts.length - 1];
    expect(lastPt?.p).toBeCloseTo(0.16, 2);
    expect(lastPt?.a).toBeCloseTo(Math.PI / 3, 1);

    // Active pen contact DID refresh 400ms cooldown -> touch 100ms later rejected
    h.advanceNow(100);
    const beforePalm = h.begins.length;
    h.down(12, 'touch', 300, 300, { width: 16, height: 16 });
    h.advanceNow(50);
    h.move(12, 'touch', 340, 300, { width: 16, height: 16 });
    expect(h.begins).toHaveLength(beforePalm);
    h.up(12, 'touch', 340, 300);
    h.advanceNow(PEN_PALM_COOLDOWN_MS + 20);

    // 3. Offscreen lift recovery (`#penDownSawButtons`) vs synthetic `buttons: 0` pen tests
    h.down(3, 'pen', 300, 250, { buttons: 1, pressure: 0.5 });
    h.move(3, 'pen', 350, 270, { buttons: 1, pressure: 0.5 });
    const endsBeforeLift = h.ends.length;
    h.move(3, 'pen', 120, 80, { buttons: 0, pressure: 0 });
    expect([h.ends.length, h.getCursor()?.hidden]).toEqual([endsBeforeLift + 1, false]);

    const endsBeforeSynth = h.ends.length;
    h.down(4, 'pen', 300, 250, { buttons: 0, pressure: 0.5 });
    h.move(4, 'pen', 360, 250, { buttons: 0, pressure: 0.5 });
    expect(h.ends).toHaveLength(endsBeforeSynth);
    h.up(4, 'pen', 380, 250, { buttons: 0, pressure: 0 });

    // 4. P1-1: PendingStickerCandidate snapshots normalized downMeta at pointerdown
    stickerCandidate = true;
    h.activeParams.tool = 'crayon';
    h.down(5, 'pen', 300, 250, { buttons: 1, pressure: 0.22, tiltX: 36, tiltY: 0 });
    h.advanceNow(80);
    h.move(5, 'pen', 300 + STICKER_TAP_SLOP_PX + 6, 250, { buttons: 1, pressure: 0.85, tiltX: 0, tiltY: 0 });
    const promo = h.begins[h.begins.length - 1];
    expect(promo?.q0.p).toBeCloseTo(0.22, 2);
    expect(promo?.q0.t).toBeCloseTo(0.4, 1);
    h.cancel(5, 'pen');
    expect(h.getCursor()?.hidden).toBe(true);

    // 5. P1-1 audit fix: blur resets #penContactPointers so a later mid-air barrel pointerup never triggers 400ms cooldown
    stickerCandidate = false;
    h.down(1, 'pen', 300, 250, { buttons: 1, pressure: 0.5 });
    h.winTarget.dispatchEvent(new Event('blur'));
    h.advanceNow(PEN_PALM_COOLDOWN_MS + 50);
    h.up(1, 'pen', 300, 250, { button: 2, buttons: 0, pressure: 0 });
    expect(h.pinch(40, 41)).toBe(true);
    h.ctrl.dispose();
  });

  it('P0-2, P1-4, P2-2: verifies tablet vs phone overlay blocking, tool scales, handle reticle, and instant hide triggers', () => {
    const stickers = new StickerLayerManager();
    const inst = stickers.addInstance({ assetId: 'cat', cx: 600, cy: 400, scale: 1 });
    const h = setupHarness({ tool: 'crayon', stickers, selectedStickerId: inst.instanceId });

    // 1. P0-2: Docked tablet/desktop color-tray & desk-menu (hidden=false) MUST NOT block hover!
    expect(isStylusHoverBlockedByOverlay()).toBe(false);
    h.move(1, 'pen', 200, 150, { buttons: 0, pressure: 0 });
    expect(h.getHoverLayer()?.parentElement).toBe(h.paperMat);
    const cursor = h.getCursor();
    expect(cursor?.hidden).toBe(false);
    expect([
      cursor?.style.getPropertyValue('--hover-x'),
      cursor?.style.getPropertyValue('--hover-y'),
    ]).toEqual(['100.0px', '100.0px']);

    for (const id of ['brush-popover', 'layers-popover', 'sticker-studio-drawer', 'tier-color-controls']) {
      const el = h.byId.get(id);
      if (el) el.hidden = false;
      h.ctrl.refreshHoverPreview();
      expect([isStylusHoverBlockedByOverlay(), cursor?.hidden], `${id} blocks`).toEqual([true, true]);
      if (el) el.hidden = true;
      h.move(1, 'pen', 200, 150, { buttons: 0, pressure: 0 });
      expect(cursor?.hidden).toBe(false);
    }
    h.setState({ dialog: true });
    h.ctrl.refreshHoverPreview();
    expect([isStylusHoverBlockedByOverlay(), cursor?.hidden]).toEqual([true, true]);
    h.setState({ dialog: false });

    // Phone viewport (<= 699px): #color-tray-popover & #desk-menu-popover DO block hover when open
    h.setState({ vp: [390, 844] });
    const [ct, dm] = [h.byId.get('color-tray-popover'), h.byId.get('desk-menu-popover')];
    const phoneOpen = isStylusHoverBlockedByOverlay();
    if (ct) ct.hidden = true;
    if (dm) dm.hidden = true;
    const phoneClosed = isStylusHoverBlockedByOverlay();
    if (ct) ct.hidden = false;
    expect([phoneOpen, phoneClosed, isStylusHoverBlockedByOverlay()]).toEqual([true, false, true]);
    h.setState({ vp: [1024, 768] });
    if (dm) dm.hidden = false;

    // 2. P1-2 gesture_end invalidates cached #matOrigin when pan rails shift .paper-mat.left
    h.pinch(60, 61, () => h.setState({ matLeft: 138 }));
    h.move(1, 'pen', 200, 150, { buttons: 0, pressure: 0 });
    expect(cursor?.style.getPropertyValue('--hover-x')).toBe('62.0px');
    h.setState({ matLeft: 100 });
    h.ctrl.invalidateHoverLayout();

    // 3. P2-2: Hover over selected sticker collapses to reticle; barrel hover overrides to eraser
    h.move(1, 'pen', 400, 250, { buttons: 0, pressure: 0 });
    const overHandleMode = cursor?.dataset.hoverMode;
    h.move(1, 'pen', 400, 250, { buttons: 2, pressure: 0 });
    expect([overHandleMode, cursor?.dataset.hoverMode]).toEqual(['reticle', 'eraser']);
    h.setState({ stickerId: null });

    // 4. Instant hide on mouse move, out-of-bounds mat, reducedMotion (all 3), leave, blur, visibilitychange
    const showHover = () => h.move(1, 'pen', 220, 180, { buttons: 0, pressure: 0 });
    const assertHides = (hideFn: () => void, resetFn?: () => void) => {
      showHover();
      expect(cursor?.hidden).toBe(false);
      hideFn();
      expect(cursor?.hidden).toBe(true);
      resetFn?.();
    };
    assertHides(() => h.move(2, 'mouse', 230, 180, { buttons: 0 }));
    assertHides(() => h.move(1, 'pen', 50, 180, { buttons: 0, pressure: 0 }));
    assertHides(
      () => {
        h.activeParams.reducedMotion = true;
        h.ctrl.refreshHoverPreview();
      },
      () => {
        h.activeParams.reducedMotion = false;
      }
    );
    assertHides(
      () => {
        h.body.classList.add('reduced-motion');
        showHover();
      },
      () => h.body.classList.remove('reduced-motion')
    );
    assertHides(
      () => {
        h.setState({ reduced: true });
        showHover();
      },
      () => h.setState({ reduced: false })
    );
    assertHides(() => h.canvas.dispatchEvent(mkEvt('pointerleave', { pointerId: 1, pointerType: 'pen' })));
    assertHides(() => h.winTarget.dispatchEvent(new Event('blur')));
    assertHides(() => h.hideDocument());

    // 4. P1-4 Per-tool visual scale multipliers & >= 8px CSS floor
    const baseT: NormalizedStylusTelemetry = {
      pointerType: 'pen',
      isHover: true,
      buttonMode: 'tip',
      pressure: 0,
      hasRealPressure: false,
      tiltMag: 0,
      tiltAzimuth: 0,
      hasTilt: false,
      twistRad: 0,
      hasTwist: false,
    };
    const mkG = (
      tool: BrushToolId,
      ov?: Partial<ActiveBrushParams>,
      telem?: Partial<NormalizedStylusTelemetry>,
      extra?: { scale?: number; shape?: boolean; handle?: boolean }
    ) =>
      computeHoverPreviewGeometry({
        params: { ...h.activeParams, tool, sizePx: 40, brushEdge: 'sharp', ...ov },
        telemetry: { ...baseT, ...telem },
        cssPerLogicalPx: extra?.scale ?? 1,
        isShapeArmed: extra?.shape ?? false,
        isOverStickerHandle: extra?.handle ?? false,
        deviceSeenTwist: Boolean(telem?.hasTwist),
      });

    // P1-3 precedence over selected sticker handle: Shape > Eyedropper > Sticker Reticle > Bucket
    expect([
      mkG('crayon', undefined, undefined, { shape: true, handle: true }).mode,
      mkG('eyedropper', undefined, undefined, { handle: true }).mode,
      mkG('bucket', undefined, undefined, { handle: true }).mode,
      mkG('fineliner', { sizePx: 3 }, undefined, { scale: 0.5 }).widthCssPx,
    ]).toEqual(['shape', 'eyedropper', 'reticle', 8]);

    const [fine40, crayon40] = [mkG('fineliner'), mkG('crayon')];
    const crayonMidTilt = mkG('crayon', undefined, { hasTilt: true, tiltMag: 0.425, tiltAzimuth: 0.7 });
    const chalkTilt = mkG('chalk', undefined, { hasTilt: true, tiltMag: 0.8, tiltAzimuth: 0.7 });
    const [markerSharp, markerSoft] = [
      mkG('marker', { brushEdge: 'sharp' }),
      mkG('marker', { brushEdge: 'soft' }),
    ];
    const [spraySharp, spraySoft] = [
      mkG('spray', { brushEdge: 'sharp' }),
      mkG('spray', { brushEdge: 'soft' }),
    ];
    const smudgeBig = mkG('smudge', { sizePx: 140 });
    expect([
      fine40.widthCssPx < crayon40.widthCssPx,
      crayon40.widthCssPx > crayon40.heightCssPx,
      chalkTilt.widthCssPx > chalkTilt.heightCssPx * 2,
      markerSharp.widthCssPx > markerSharp.heightCssPx * 2.5,
      spraySoft.widthCssPx > spraySharp.widthCssPx,
      markerSharp.shape,
      markerSoft.shape,
      spraySharp.style,
      smudgeBig.style,
      smudgeBig.widthCssPx,
    ]).toEqual([true, true, true, true, true, 'chisel', 'circle', 'dashed', 'dashed', 96]);
    expect(crayonMidTilt.rotationRad).toBeCloseTo(0.35, 3); // P2-1 smooth [0.35..0.50] axial blend
    expect(chalkTilt.rotationRad).toBeCloseTo(0.7, 3);
    expect(markerSharp.rotationRad).toBe(MARKER_CHISEL_RAD);
    h.ctrl.dispose();
  });

  it('verifies craft-canvas-guard, viewport-guard auxclick, tactile-tap P2-3, and hold-ring Safari 27.2 + contextmenu guards', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    const env = setupHarness({ noMockNow: true });
    env.ctrl.dispose();
    const { winTarget, hideDocument } = env;

    // 1. viewport-guard suppresses contextmenu & auxclick on stage & canvas
    const [stage, canvas] = [new EventTarget(), new EventTarget()];
    const abort = new AbortController();
    attachCanvasEdgeDefense(
      stage as unknown as HTMLElement,
      canvas as unknown as HTMLCanvasElement,
      abort.signal
    );
    for (const t of [stage, canvas]) {
      for (const evType of ['contextmenu', 'auxclick']) {
        const ev = mkEvt(evType);
        t.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(true);
      }
    }
    abort.abort();

    // 2. craft-canvas-guard defense, button/stuck-hover filters, Safari 27.2 release & contact-only palm cooldown
    const [craft, cAbort] = [new EventTarget(), new AbortController()];
    attachCraftCanvasDefense(craft as unknown as HTMLElement, cAbort.signal);
    const sTouch = mkEvt('touchstart', { changedTouches: [{ touchType: 'stylus' }] });
    const cAux = mkEvt('auxclick');
    craft.dispatchEvent(sTouch);
    craft.dispatchEvent(cAux);
    expect([sTouch.defaultPrevented, cAux.defaultPrevented]).toEqual([true, true]);
    cAbort.abort();

    expect([
      shouldIgnoreCraftPointerDown({ pointerType: 'mouse', button: 2 }),
      shouldIgnoreCraftPointerDown({ pointerType: 'pen', button: 1 }),
      shouldIgnoreCraftPointerDown({ pointerType: 'pen', button: 2, buttons: 2, pressure: 0 }),
      shouldIgnoreCraftPointerDown({ pointerType: 'pen', button: 2, buttons: 3, pressure: 0.4 }),
      didPointerDownSeeButtons({ buttons: 1 }),
      isCraftStuckHoverMove({ pointerType: 'pen', buttons: 0, pressure: 0 }, true),
      isCraftStuckHoverMove({ pointerType: 'pen', buttons: 0, pressure: 0 }, false),
      isSafariZeroLostCapture({ pointerType: 'pen', clientX: 0, clientY: 0 } as PointerEvent),
      isSafariZeroLostCapture({ pointerType: 'mouse', clientX: 0, clientY: 0 } as PointerEvent),
    ]).toEqual([true, true, true, false, true, true, false, true, false]);

    const [onUp, onCancel] = [vi.fn(), vi.fn()];
    const detachWin = attachCraftWindowPointerRelease(77, onUp, onCancel);
    winTarget.dispatchEvent(mkEvt('pointerup', { pointerId: 77 }));
    hideDocument();
    expect([onUp.mock.calls.length, onCancel.mock.calls.length]).toEqual([1, 1]);
    detachWin();

    const palm = new CraftPalmTracker();
    const finger = { pointerType: 'touch', width: 16, height: 16 };
    palm.refreshPenContact(5, 1000);
    expect(palm.isTouchBlocked(finger, 1050)).toBe(false);
    palm.recordPenContactStart(5, 1000);
    expect([
      palm.shouldPenPreemptTouch({ pointerType: 'pen' }, 2, 'touch'),
      palm.isTouchBlocked(finger, 1100),
    ]).toEqual([true, true]);
    palm.recordPenContactEnd(5, 1100);
    expect([
      palm.isTouchBlocked(finger, 1100 + PEN_PALM_COOLDOWN_MS),
      palm.isTouchBlocked(finger, 1100 + PEN_PALM_COOLDOWN_MS + 1),
      palm.isTouchBlocked({ pointerType: 'touch', width: 112, height: 96 }, 5000),
    ]).toEqual([true, false, true]);

    // 3. P2-3 tactile-tap: rejects pen {1,2,3,4} & mouse button>0; allows tip (0) & tail (5); clears stuck hover
    const [shell, tapBtn, holdBtn] = ['div', 'button', 'button'].map((t) => new RichEl(t));
    shell.dataset.strokeActive = 'false';
    tapBtn.getBoundingClientRect = () => rectOf(0, 0, 100, 100);
    const [onTap, onHold] = [vi.fn(), vi.fn()];
    bindTactileButtonTap(tapBtn as unknown as HTMLButtonElement, shell as unknown as HTMLElement, onTap);
    const emitBtn = (el: RichEl, type: string, id: number, ex: Obj) =>
      el.dispatchEvent(mkEvt(type, { pointerId: id, pointerType: 'pen', clientX: 40, clientY: 40, ...ex }));
    for (const bad of [1, 2, 3, 4]) {
      emitBtn(tapBtn, 'pointerdown', bad, { button: bad });
      emitBtn(tapBtn, 'pointerup', bad, { button: bad });
    }
    emitBtn(tapBtn, 'pointerdown', 50, { button: 5, buttons: 32 });
    emitBtn(tapBtn, 'pointerup', 50, { button: 5, buttons: 0 });
    emitBtn(tapBtn, 'pointerdown', 51, { button: 0, buttons: 1 });
    emitBtn(tapBtn, 'pointermove', 51, { buttons: 0, pressure: 0 });
    emitBtn(tapBtn, 'pointerup', 51, { button: 0, buttons: 0 });
    expect(onTap).toHaveBeenCalledTimes(1);

    // 4. hold-ring: rejects pen button>0, suppresses contextmenu, guards Safari 27.2 (0,0) lostcapture & stuck hover
    bindTimedHoldPointer({
      button: holdBtn as unknown as HTMLElement,
      shell: shell as unknown as HTMLElement,
      durationMs: 800,
      useCompletionTimer: true,
      onComplete: onHold,
    });
    const isHolding = () => holdBtn.classList.contains('is-holding');
    emitBtn(holdBtn, 'pointerdown', 1, { button: 2, buttons: 2 });
    expect(isHolding()).toBe(false);
    emitBtn(holdBtn, 'pointerdown', 2, { button: 0, buttons: 1 });
    const ctxEv = mkEvt('contextmenu');
    holdBtn.dispatchEvent(ctxEv);
    emitBtn(holdBtn, 'lostpointercapture', 2, { clientX: 0, clientY: 0 });
    expect([isHolding(), ctxEv.defaultPrevented]).toEqual([true, true]);
    vi.advanceTimersByTime(820);
    expect(onHold).toHaveBeenCalledTimes(1);

    emitBtn(holdBtn, 'pointerdown', 3, { button: 0, buttons: 1 });
    emitBtn(holdBtn, 'lostpointercapture', 3, { clientX: 0, clientY: 0 });
    winTarget.dispatchEvent(mkEvt('pointercancel', { pointerId: 3, pointerType: 'pen' }));
    expect(isHolding()).toBe(false);

    emitBtn(holdBtn, 'pointerdown', 4, { button: 0, buttons: 1 });
    emitBtn(holdBtn, 'pointermove', 4, { buttons: 0, pressure: 0 });
    expect(isHolding()).toBe(false);
  });
});
