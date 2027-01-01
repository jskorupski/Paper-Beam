import { afterEach, describe, expect, it, vi } from 'vitest';
import { PinchGestureController } from '../../src/input/pinch-gesture-controller';
import { installViewportGuard } from '../../src/input/viewport-guard';
import {
  disposePixelProbeScratch,
  readPixelWithCameraOp,
  renderStackFrameOp,
  type ViewportCameraHost,
} from '../../src/render/camera-viewport-ops';
import { CanvasStack } from '../../src/render/canvas-stack';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { compositeDisplayFrame } from '../../src/render/display-compositor';
import { disposeSmudgeCaches, renderSmudgeDab, resetSmudgeCache } from '../../src/render/smudge-brush';
import { DirtyRectTracker } from '../../src/render/stack-dirty-rect';
import { commitWetToolStroke } from '../../src/render/stroke-commit';
import { SymmetryGuideFadeController } from '../../src/render/symmetry-guide-fade';
import {
  acquireWatercolorTailTile,
  clearWatercolorStrokeCache,
  compositeWatercolorTiles,
  disposeWatercolorWorkScratches,
  getWatercolorTailTilePoolSize,
  IDLE_TAIL_TILE_POOL_CAP,
  MAX_TAIL_TILE_POOL,
} from '../../src/render/watercolor-compositor';
import { WetTilePool } from '../../src/render/wet-tile-pool';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import { renderDeskSwatches } from '../../src/ui/desk-header-and-swatches';
import { PanRailController } from '../../src/ui/pan-rail-controller';
import { SymmetryPopover } from '../../src/ui/symmetry-popover';
import { TierController } from '../../src/ui/tier-controller';
import { makeMinimalCompositeInput, noop } from './canvas-test-helpers';

const CTX_NOOP_FNS =
  'save restore setTransform translate rotate scale fill stroke arc ellipse beginPath rect roundRect clip moveTo lineTo closePath clearRect fillRect strokeRect setLineDash drawImage putImageData'.split(
    ' '
  );

function makeMock2dCtx(extra: Record<string, unknown> = {}): CanvasRenderingContext2D {
  const ctx: Record<string, unknown> = {
    createPattern: () => ({}),
    createRadialGradient: () => ({ addColorStop: noop }),
    createImageData: (w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
      width: w,
      height: h,
    }),
    getImageData: () => ({ data: new Uint8ClampedArray([12, 34, 56, 255]), width: 1, height: 1 }),
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'round',
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high',
  };
  for (const fn of CTX_NOOP_FNS) ctx[fn] = noop;
  return Object.assign(ctx, extra) as unknown as CanvasRenderingContext2D;
}

class MiniDomEl extends EventTarget {
  tagName: string;
  id = '';
  type = '';
  className = '';
  hidden = false;
  textContent = '';
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  styleVals = new Map<string, string>();
  children: MiniDomEl[] = [];
  parentElement: MiniDomEl | null = null;
  innerHtmlSetCount = 0;
  private _html = '';
  constructor(tag = 'div', id = '', className = '', hidden = false) {
    super();
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.className = className;
    this.hidden = hidden;
  }
  get childElementCount() {
    return this.children.length;
  }
  get innerHTML() {
    return this._html;
  }
  set innerHTML(val: string) {
    this.innerHtmlSetCount += 1;
    this._html = val;
    if (val === '') {
      for (const ch of this.children) ch.parentElement = null;
      this.children = [];
    }
  }
  classList = {
    contains: (c: string) => this.className.split(/\s+/).includes(c),
    add: (...cs: string[]) =>
      (this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...cs])].join(' ')),
    remove: (...cs: string[]) =>
      (this.className = this.className
        .split(/\s+/)
        .filter((x) => x && !cs.includes(x))
        .join(' ')),
    toggle: (c: string, force?: boolean) => {
      const next = force ?? !this.classList.contains(c);
      if (next) this.classList.add(c);
      else this.classList.remove(c);
      return next;
    },
  };
  style = {
    setProperty: (k: string, v: string): void => void this.styleVals.set(k, v),
    getPropertyValue: (k: string): string => this.styleVals.get(k) ?? '',
    removeProperty: (k: string): void => void this.styleVals.delete(k),
  };
  setAttribute = (k: string, v: string) => void this.attrs.set(k, v);
  getAttribute = (k: string) => this.attrs.get(k) ?? null;
  appendChild = (ch: MiniDomEl) => {
    ch.parentElement = this;
    this.children.push(ch);
    return ch;
  };
  append = (...nodes: MiniDomEl[]) => nodes.forEach((n) => void this.appendChild(n));
  closest(sel: string): MiniDomEl | null {
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    for (let cur: MiniDomEl | null = this; cur; cur = cur.parentElement)
      if (cls && cur.classList.contains(cls)) return cur;
    return null;
  }
  querySelectorAll(sel: string): MiniDomEl[] {
    const out: MiniDomEl[] = [];
    const walk = (n: MiniDomEl) => {
      for (const ch of n.children) {
        const hit =
          (sel === '[data-symmetry-mode]' && ch.dataset.symmetryMode !== undefined) ||
          (sel === '.swatch-btn' && ch.classList.contains('swatch-btn')) ||
          (sel === '.tier-pip' && ch.classList.contains('tier-pip'));
        if (hit) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector = (sel: string) => this.querySelectorAll(sel)[0] ?? null;
  contains = (other: unknown): boolean => {
    for (let cur = other as MiniDomEl | null; cur; cur = cur.parentElement) if (cur === this) return true;
    return false;
  };
  getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 450, right: 600, bottom: 450 });
}

function installCanvasEnv(onCreate?: () => void, ctxFactory?: () => CanvasRenderingContext2D) {
  const prevDoc = globalThis.document;
  const created: Array<{ width: number; height: number; ctx: CanvasRenderingContext2D }> = [];
  globalThis.document = {
    documentElement: { dataset: { theme: 'light' }, style: { setProperty: noop } },
    body: { classList: { contains: () => false } },
    createElement: () => {
      onCreate?.();
      const ctx = ctxFactory ? ctxFactory() : makeMock2dCtx();
      const rec = {
        width: 128,
        height: 128,
        ctx,
        dataset: {} as Record<string, string>,
        getContext: () => ctx,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 480 }),
      };
      (ctx as unknown as { canvas: unknown }).canvas = rec;
      created.push(rec);
      return rec;
    },
  } as unknown as Document;
  globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = noop as unknown as typeof cancelAnimationFrame;
  return {
    created,
    restore: () => {
      globalThis.document = prevDoc;
    },
  };
}

describe('Bash 6 Commit 2: Watercolor Commit Stalls, Memory Governance & Reflow Hygiene', () => {
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    getComputedStyle: globalThis.getComputedStyle,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    HTMLButtonElement: globalThis.HTMLButtonElement,
    HTMLDialogElement: globalThis.HTMLDialogElement,
  };

  const runRafSync = ((cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  }) as unknown as typeof requestAnimationFrame;
  afterEach(() => {
    disposeWatercolorWorkScratches();
    disposeSmudgeCaches();
    disposePixelProbeScratch();
    Object.assign(globalThis, saved);
  });

  it('allocates 0 new watercolor tile-pair canvases on populateCache=false commit while reusing cache hits', () => {
    let createdCount = 0;
    const env = installCanvasEnv(() => {
      createdCount += 1;
    });
    const pool = new WetTilePool();
    try {
      pool.beginStroke(11);
      const entries = pool.touchBounds(11, 0, 0, 1023, 767, 1600, 1200);
      expect(entries.length).toBeGreaterThanOrEqual(48);
      for (const e of entries) e.version = 1;

      let drawCalls = 0;
      const targetCtx = makeMock2dCtx({ drawImage: () => (drawCalls += 1) });
      compositeWatercolorTiles({
        tiles: entries.slice(0, 4),
        getNeighborCanvas: (tx, ty) => pool.getStrokeTile(11, tx, ty)?.tile.canvas ?? null,
        targetCtx,
        compositeOp: 'multiply',
        opacity: 1,
        strokeCacheId: 11,
        getNeighborVersion: (tx, ty) => pool.getStrokeTile(11, tx, ty)?.version ?? -1,
      });

      const createdBeforeCommit = createdCount;
      let neighborQueries = 0;
      drawCalls = 0;
      compositeWatercolorTiles({
        tiles: entries,
        getNeighborCanvas: (tx, ty) => {
          neighborQueries += 1;
          return pool.getStrokeTile(11, tx, ty)?.tile.canvas ?? null;
        },
        targetCtx,
        compositeOp: 'multiply',
        opacity: 1,
        strokeCacheId: 11,
        getNeighborVersion: (tx, ty) => pool.getStrokeTile(11, tx, ty)?.version ?? -1,
        populateCache: false,
      });
      expect(createdCount).toBe(createdBeforeCommit);
      expect(drawCalls).toBe(entries.length * 3);
      expect(neighborQueries).toBe((entries.length - 4) * 4);

      clearWatercolorStrokeCache(11);
      pool.rollbackStroke(11);

      pool.beginStroke(12);
      const fastEntries = pool.touchBounds(12, 0, 0, 895, 639, 1600, 1200);
      for (const e of fastEntries) e.version = 2;
      const beforeFastCommit = createdCount;
      drawCalls = 0;
      commitWetToolStroke({
        wetPool: pool,
        pointerId: 12,
        tool: 'watercolor',
        color: '#275DAD',
        opacity: 1,
        targetCtx,
        clipMask: null,
      });
      expect(createdCount).toBe(beforeFastCommit);
      expect(drawCalls).toBe(fastEntries.length * 3);
    } finally {
      pool.disposeAll();
      env.restore();
    }
  });

  it('caps acquireWatercolorTailTile at MAX_TAIL_TILE_POOL and reuses one shared overflow scratch', () => {
    const env = installCanvasEnv();
    for (let i = 0; i < MAX_TAIL_TILE_POOL; i++) {
      expect(acquireWatercolorTailTile(i)).not.toBeNull();
    }
    expect(getWatercolorTailTilePoolSize()).toBe(MAX_TAIL_TILE_POOL);
    const createdAtCap = env.created.length;
    const ov0 = acquireWatercolorTailTile(MAX_TAIL_TILE_POOL);
    const ov1 = acquireWatercolorTailTile(MAX_TAIL_TILE_POOL + 1);
    const ov9 = acquireWatercolorTailTile(MAX_TAIL_TILE_POOL + 25);
    expect([
      ov0 !== null,
      ov1?.canvas === ov0?.canvas,
      ov9?.canvas === ov0?.canvas,
      getWatercolorTailTilePoolSize(),
      env.created.length,
    ]).toEqual([true, true, true, MAX_TAIL_TILE_POOL, createdAtCap + 1]);
    disposeWatercolorWorkScratches();
    expect([getWatercolorTailTilePoolSize(), ov0?.canvas.width]).toEqual([0, 0]);
  });

  it('enforces MAX_BACKING_STORE_BYTES in trackBitmap and disposes transient caches on idle onMemoryPressure', () => {
    installCanvasEnv();
    const reg = new CanvasSurfaceRegistry();
    const bigBitmap = { width: 5200, height: 5200, close: vi.fn() } as unknown as ImageBitmap;
    expect(() => reg.trackBitmap('huge', bigBitmap)).toThrow(/CANVAS-MEM-01/);
    expect(reg.getOwnBytes()).toBe(0);

    const okBitmap = { width: 256, height: 256, close: vi.fn() } as unknown as ImageBitmap;
    reg.trackBitmap('ok', okBitmap);
    expect(reg.getOwnBytes()).toBe(256 * 256 * 4);
    reg.releaseBitmap('ok');
    expect(okBitmap.close).toHaveBeenCalledTimes(1);

    const displayCanvas = document.createElement('canvas');
    displayCanvas.width = 400;
    displayCanvas.height = 300;
    const stack = new CanvasStack(displayCanvas, { width: 256, height: 256 });
    for (let i = 0; i < 36; i++) acquireWatercolorTailTile(i);
    expect(getWatercolorTailTilePoolSize()).toBe(36);

    stack.beginStroke(1, 0, 'crayon', 'rainbow', '#EE3233', 20, 1, {
      x: 40,
      y: 40,
      p: 0.5,
      t: 0,
      a: 0,
      dt: 0,
    });
    stack.onMemoryPressure();
    expect(getWatercolorTailTilePoolSize()).toBe(IDLE_TAIL_TILE_POOL_CAP);

    stack.cancelStroke(1);
    stack.onMemoryPressure();
    expect(getWatercolorTailTilePoolSize()).toBe(0);
  });

  it('skips symmetry holding composites, skips blank non-scratch layers, reuses 1x1 probe, and skips clean smudge clears', () => {
    const env = installCanvasEnv();
    const fade = new SymmetryGuideFadeController();
    const now = performance.now();
    fade.step('radial_6', true, now, false);
    fade.step('radial_6', true, now + 200, false);
    fade.step('radial_6', false, now + 210, false);

    let compositeCalls = 0;
    const dispCtx = makeMock2dCtx({ fillRect: () => (compositeCalls += 1) });
    const dispCanvas = document.createElement('canvas');
    dispCanvas.width = 256;
    dispCanvas.height = 256;
    const camHost: ViewportCameraHost = {
      displayCanvas: dispCanvas,
      displayCtx: dispCtx,
      registry: new CanvasSurfaceRegistry(),
      vp: { width: 256, height: 256 },
      logicalWidth: 256,
      logicalHeight: 256,
      zoom: 1,
      panX: 0,
      panY: 0,
      cachedCanvasRect: { left: 0, top: 0, width: 256, height: 256 },
    };
    const dirtyTracker = new DirtyRectTracker();
    dirtyTracker.finishRender(false);
    const wakeDelays: number[] = [];
    const keepAnimating = renderStackFrameOp({
      camHost,
      buildBase: (op) =>
        makeMinimalCompositeInput(dispCtx, 256, new WetTilePool(), {
          symmetryMode: 'radial_6',
          symmetryGuideOpacity: op,
        }),
      includeTransientOverlays: true,
      dirtyTracker,
      activeStrokes: new Map(),
      symmetryMode: 'radial_6',
      rippleCount: 0,
      symmetryGuideFade: fade,
      onScheduleHoldWake: (ms) => wakeDelays.push(ms),
    });
    expect([keepAnimating, compositeCalls, wakeDelays.length]).toEqual([false, 0, 1]);
    expect(wakeDelays[0]).toBeGreaterThan(0);

    const drawnLayers: unknown[] = [];
    const layers = [
      document.createElement('canvas'),
      document.createElement('canvas'),
      document.createElement('canvas'),
    ];
    compositeDisplayFrame(
      makeMinimalCompositeInput(
        makeMock2dCtx({ drawImage: (src: unknown) => drawnLayers.push(src) }),
        256,
        new WetTilePool(),
        { layers, layerVisible: [true, true, true], layerHasPixels: [true, false, false] }
      )
    );
    expect([
      drawnLayers.includes(layers[0]),
      drawnLayers.includes(layers[1]),
      drawnLayers.includes(layers[2]),
    ]).toEqual([true, false, false]);

    const createdBeforeProbe = env.created.length;
    readPixelWithCameraOp(camHost, 10, 10);
    readPixelWithCameraOp(camHost, 20, 20);
    readPixelWithCameraOp(camHost, 30, 30);
    expect(env.created.length).toBe(createdBeforeProbe + 1);

    let smudgeClears = 0;
    installCanvasEnv(undefined, () => makeMock2dCtx({ clearRect: () => (smudgeClears += 1) }));
    const layerCanvas = document.createElement('canvas');
    const layerCtx = layerCanvas.getContext('2d');
    if (layerCtx) {
      renderSmudgeDab(
        layerCtx,
        { x: 30, y: 30, p: 0.5, t: 0, a: 0, arcDist: 0, velocityPxPerMs: 0.2 },
        30,
        30,
        16,
        { opacity: 0.8, strokeSeed: 42, dabIndex: 0 },
        0,
        0,
        () => ({ canvas: layerCanvas, ctx: layerCtx })
      );
    }
    smudgeClears = 0;
    resetSmudgeCache();
    expect(smudgeClears).toBe(1);
    smudgeClears = 0;
    resetSmudgeCache();
    expect(smudgeClears).toBe(0);
  });

  it('avoids per-rAF PinchGestureController rect reads, batches PanRailController reads before writes, and disposes viewport guard', () => {
    const winTarget = new EventTarget();
    const docTarget = new EventTarget();
    const rafQueue: FrameRequestCallback[] = [];
    const reqRaf = (cb: FrameRequestCallback) => rafQueue.push(cb);
    const docProps = new Map<string, string>();
    globalThis.requestAnimationFrame = reqRaf;
    globalThis.window = Object.assign(winTarget, {
      innerWidth: 1280,
      innerHeight: 800,
      visualViewport: new EventTarget(),
      requestAnimationFrame: reqRaf,
      cancelAnimationFrame: noop,
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      matchMedia: () => ({ matches: false }),
    }) as unknown as Window & typeof globalThis;
    globalThis.getComputedStyle = (() => ({
      paddingLeft: '0px',
      paddingRight: '0px',
      paddingTop: '0px',
      paddingBottom: '0px',
    })) as unknown as typeof getComputedStyle;

    let rectReads = 0;
    const pinchCanvas = {
      width: 1200,
      height: 900,
      getBoundingClientRect: () => {
        rectReads += 1;
        return { left: 0, top: 0, width: 600, height: 450 };
      },
    } as unknown as HTMLCanvasElement;
    let [zoom, panX, panY] = [1, 0, 0];
    const mockStack = {
      getDimensions: () => ({ width: 1600, height: 1200 }),
      getZoom: () => zoom,
      getPan: () => ({ x: panX, y: panY }),
      getDisplayCanvas: () => pinchCanvas,
      clientToLogical: () => ({ x: 800, y: 600 }),
      setZoom: (z: number, px: number, py: number) => ([zoom, panX, panY] = [z, px, py]),
      runBatchedRender: (fn: () => void) => fn(),
    } as unknown as CanvasStack;

    const pinch = new PinchGestureController();
    pinch.begin(mockStack, pinchCanvas, 100, 300, 225, 4, true);
    expect(rectReads).toBe(1);
    pinch.update(mockStack, 150, 310, 230);
    rafQueue.shift()?.(16);
    pinch.update(mockStack, 180, 320, 235);
    rafQueue.shift()?.(32);
    expect(rectReads).toBe(1);
    pinch.dispose();

    const opLog: string[] = [];
    const [railH, railV, thumbH, thumbV, trackH, trackV] = Array.from({ length: 6 }, () => new MiniDomEl());
    railH.hidden = true;
    railV.hidden = true;
    let thumbWrites = 0;
    for (const [label, el] of [
      ['H', thumbH],
      ['V', thumbV],
    ] as const) {
      const origSet = el.style.setProperty;
      el.style.setProperty = (k: string, v: string) => {
        thumbWrites += 1;
        opLog.push(`write:${label}:${k}`);
        origSet(k, v);
      };
    }
    const defSpan = (el: MiniDomEl, prop: string, tag: string, val: number) =>
      Object.defineProperty(el, prop, {
        get: () => {
          opLog.push(tag);
          return val;
        },
      });
    defSpan(trackH, 'clientWidth', 'read:H', 568);
    defSpan(trackV, 'clientHeight', 'read:V', 418);
    railH.querySelector = () => trackH;
    railV.querySelector = () => trackV;
    const byId: Record<string, MiniDomEl> = {
      'pan-rail-h': railH,
      'pan-rail-v': railV,
      'pan-thumb-h': thumbH,
      'pan-thumb-v': thumbV,
    };
    Object.assign(docTarget, {
      documentElement: {
        style: {
          setProperty: (k: string, v: string) => docProps.set(k, v),
          removeProperty: (k: string) => docProps.delete(k),
        },
      },
      body: new MiniDomEl('body'),
      getElementById: (id: string) => byId[id] ?? null,
      querySelector: () => null,
    });
    globalThis.document = docTarget as unknown as Document;

    [zoom, panX, panY] = [2, 0, 0];
    const [shell, grid] = [new MiniDomEl(), new MiniDomEl()];
    const panRail = new PanRailController(
      shell as unknown as HTMLElement,
      grid as unknown as HTMLElement,
      grid as unknown as HTMLElement,
      mockStack,
      { onTapFeedback: noop }
    );
    panRail.sync();
    const lastReadIdx = Math.max(opLog.indexOf('read:H'), opLog.indexOf('read:V'));
    expect(lastReadIdx).toBeGreaterThanOrEqual(0);
    expect(opLog.findIndex((e) => e.startsWith('write:'))).toBeGreaterThan(lastReadIdx);
    thumbWrites = 0;
    panRail.sync();
    expect(thumbWrites).toBe(0);
    panRail.dispose();

    const onResize = vi.fn();
    const guard = installViewportGuard(onResize);
    expect(onResize).toHaveBeenCalledTimes(1);
    winTarget.dispatchEvent(new Event('resize'));
    expect(onResize).toHaveBeenCalledTimes(2);
    guard.dispose();
    winTarget.dispatchEvent(new Event('resize'));
    expect(onResize).toHaveBeenCalledTimes(2);
  });

  it('skips redundant DOM innerHTML rebuilds in SymmetryPopover, TierController, and renderDeskSwatches', () => {
    const shell = new MiniDomEl();
    const symPopover = new MiniDomEl('div', 'symmetry-popover', 'desk-popover', true);
    const symGrid = symPopover.appendChild(new MiniDomEl('div', 'symmetry-popover-grid'));
    const brushPopover = new MiniDomEl('div', 'brush-popover', 'desk-popover', true);
    const brushControls = brushPopover.appendChild(new MiniDomEl('div', 'tier-brush-controls'));
    const rack = new MiniDomEl('div', 'crayon-rack');
    const byId = Object.fromEntries(
      [symPopover, symGrid, brushPopover, brushControls, rack].map((el) => [el.id, el])
    );
    globalThis.window = Object.assign(new EventTarget(), {
      innerWidth: 1024,
      innerHeight: 768,
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    }) as unknown as Window & typeof globalThis;
    globalThis.HTMLButtonElement = MiniDomEl as unknown as typeof HTMLButtonElement;
    globalThis.HTMLDialogElement = MiniDomEl as unknown as typeof HTMLDialogElement;
    globalThis.requestAnimationFrame = runRafSync;
    globalThis.document = Object.assign(new EventTarget(), {
      activeElement: null,
      body: new MiniDomEl('body'),
      getElementById: (id: string) => byId[id] ?? null,
      createElement: (tag: string) => new MiniDomEl(tag),
      createElementNS: (_ns: string, tag: string) => new MiniDomEl(tag),
    }) as unknown as Document;

    const sym = new SymmetryPopover(shell as unknown as HTMLElement, 'symmetry-popover-grid', noop);
    sym.render('studio', 'none');
    sym.render('studio', 'mirror_x');
    expect(symGrid.innerHtmlSetCount).toBe(0);
    symPopover.hidden = false;
    sym.render('studio', 'mirror_x');
    const firstSymBtn = symGrid.children[0];
    sym.render('studio', 'mirror_x');
    sym.render('studio', 'radial_12');
    expect([symGrid.innerHtmlSetCount, symGrid.children[0] === firstSymBtn]).toEqual([1, true]);
    expect(symGrid.children.find((c) => c.classList.contains('active'))?.dataset.symmetryMode).toBe(
      'radial_12'
    );
    sym.render('play', 'mirror_x');
    expect(symGrid.innerHtmlSetCount).toBe(2);

    const prefs = Object.assign(createDefaultPreferences(), {
      tier: 'studio',
      activeTool: 'marker',
      brushSizePx: 26,
    }) as ReturnType<typeof createDefaultPreferences>;
    const tierCtrl = new TierController(shell as unknown as HTMLElement, {
      getPrefs: () => prefs,
      onSwitchTier: noop,
      onSelectBrushSizePx: noop,
      onSelectOpacity: noop,
      onSelectBrushEdge: noop,
      onSelectColorHex: noop,
      onSaveCustomSwatch: noop,
      getLayersInfo: () => ({ count: 3, activeIndex: 0, visibility: [true, true, true] }),
      onSelectLayer: noop,
      onToggleLayerVisibility: noop,
      onReorderLayer: noop,
      closePopovers: noop,
      onTapFeedback: noop,
      onLockedTierBump: noop,
    });
    tierCtrl.renderBrushControls(prefs);
    expect(brushControls.innerHtmlSetCount).toBe(0);
    brushPopover.hidden = false;
    tierCtrl.renderBrushControls(prefs);
    prefs.activeColor = '#00AEEF';
    tierCtrl.renderBrushControls(prefs);
    expect(brushControls.innerHtmlSetCount).toBe(1);
    prefs.toolEdges = { marker: 'soft' };
    tierCtrl.renderBrushControls(prefs);
    expect(brushControls.innerHtmlSetCount).toBe(2);
    // Closing popover and downgrading to Play/Eraser must clear & hide stale opacity/edge controls
    brushPopover.hidden = true;
    prefs.tier = 'play';
    prefs.activeTool = 'eraser';
    tierCtrl.renderBrushControls(prefs);
    expect(brushControls.hidden).toBe(true);
    expect(brushControls.innerHTML).toBe('');
    expect(brushControls.innerHtmlSetCount).toBe(3);

    const renderRack = () =>
      renderDeskSwatches(rack as unknown as HTMLElement, shell as unknown as HTMLElement, prefs, {
        paletteTab: 'brights',
        recentColors: ['#EE3233'],
        onSelectColor: noop,
        onSelectRainbowSwirl: noop,
      });
    renderRack();
    const firstSwatchNode = rack.children[0];
    prefs.activeColor = '#EE3233';
    renderRack();
    expect([rack.innerHtmlSetCount, rack.children[0] === firstSwatchNode]).toEqual([1, true]);
    expect(rack.children.find((c) => c.classList.contains('active'))?.dataset.swatchHex).toBe('#EE3233');
  });
});
