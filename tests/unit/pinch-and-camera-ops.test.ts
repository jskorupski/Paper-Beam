import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HapticsController } from '../../src/audio/haptics';
import type { SoundEngine } from '../../src/audio/sound-engine';
import {
  computeCoverFillZoom,
  computeDisplayBackingSize,
  computeSheetCameraTransform,
  logicalToDisplayPoint,
} from '../../src/core/viewport-canvas-math';
import { PinchGestureController } from '../../src/input/pinch-gesture-controller';
import {
  clientToLogicalWithCameraOp,
  getCoverFillZoomOp,
  getSheetClientRectOp,
  renderViewportCompositeOp,
  syncViewportCanvasBackingOp,
  type ViewportCameraHost,
} from '../../src/render/camera-viewport-ops';
import type { CanvasStack } from '../../src/render/canvas-stack';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { CURATED_STICKER_RASTER_PX, StickerLayerManager } from '../../src/render/sticker-layer';
import { WetTilePool } from '../../src/render/wet-tile-pool';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import type { StudioDatabase } from '../../src/storage/studio-db';
import type { ArtworkSessionManager } from '../../src/ui/artwork-session';
import { ShapeInteractionController } from '../../src/ui/shape-interaction';
import { createStickerInteractionController } from '../../src/ui/sticker-interaction';
import { createStudioModals, type StudioModalsContext } from '../../src/ui/studio-modals';

function createRafQueue() {
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();
  const cancelled: number[] = [];
  return {
    requestAnimationFrame: (cb: FrameRequestCallback): number => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number): void => {
      cancelled.push(id);
      callbacks.delete(id);
    },
    pendingCount: () => callbacks.size,
    cancelled,
    flushNext: (now = 16) => {
      const first = callbacks.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      callbacks.delete(id);
      cb(now);
      return true;
    },
  };
}

function createMockCanvasCtx(): CanvasRenderingContext2D {
  return {
    save: () => undefined,
    restore: () => undefined,
    setTransform: () => undefined,
    resetTransform: () => undefined,
    translate: () => undefined,
    rotate: () => undefined,
    scale: () => undefined,
    beginPath: () => undefined,
    rect: () => undefined,
    arc: () => undefined,
    moveTo: () => undefined,
    lineTo: () => undefined,
    closePath: () => undefined,
    clip: () => undefined,
    fill: () => undefined,
    stroke: () => undefined,
    fillRect: () => undefined,
    strokeRect: () => undefined,
    clearRect: () => undefined,
    setLineDash: () => undefined,
    drawImage: () => undefined,
    createPattern: () => ({}) as CanvasPattern,
    createImageData: (w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
      width: w,
      height: h,
    }),
    putImageData: () => undefined,
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
      width: w,
      height: h,
    }),
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '#FFFFFF',
    strokeStyle: '#000000',
    lineWidth: 1,
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high',
  } as unknown as CanvasRenderingContext2D;
}

class FakeNode extends EventTarget {
  id = '';
  className = '';
  hidden = false;
  disabled = false;
  textContent = '';
  type = '';
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: FakeNode[] = [];
  parentElement: FakeNode | null = null;
  styleVals = new Map<string, string>();
  style = {
    display: '',
    setProperty: (k: string, v: string) => {
      this.styleVals.set(k, v);
      if (k === 'display') this.style.display = v;
    },
    removeProperty: (k: string) => {
      this.styleVals.delete(k);
      if (k === 'display') this.style.display = '';
    },
    getPropertyValue: (k: string) => this.styleVals.get(k) ?? '',
  };
  private classes = new Set<string>();
  classList = {
    add: (...c: string[]) => {
      for (const x of c) this.classes.add(x);
    },
    remove: (...c: string[]) => {
      for (const x of c) this.classes.delete(x);
    },
    toggle: (c: string, force?: boolean) => {
      const next = force ?? !this.classes.has(c);
      if (next) this.classes.add(c);
      else this.classes.delete(c);
      return next;
    },
    contains: (c: string) => this.classes.has(c),
  };
  set innerHTML(_v: string) {
    this.children = [];
  }
  appendChild<T extends FakeNode>(child: T): T {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  append(...nodes: FakeNode[]): void {
    for (const n of nodes) this.appendChild(n);
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
    if (k === 'class') this.className = v;
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  querySelector(sel: string): FakeNode | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  querySelectorAll(sel: string): FakeNode[] {
    const out: FakeNode[] = [];
    const walk = (n: FakeNode) => {
      for (const c of n.children) {
        if (sel.startsWith('.') && c.className.split(/\s+/).includes(sel.slice(1))) out.push(c);
        else if (sel.startsWith('[') && sel.endsWith(']')) {
          const attr = sel.slice(1, -1);
          if (c.attrs.has(attr) || Object.keys(c.dataset).some((k) => `data-${k}` === attr)) out.push(c);
        }
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 };
  }
  focus(): void {}
  remove(): void {}
}

class FakeButton extends FakeNode {}
class FakeDialog extends FakeNode {
  open = false;
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
  }
}
class FakeCanvas extends FakeNode {
  width = 256;
  height = 256;
  getContext() {
    return createMockCanvasCtx();
  }
}

describe('PinchGestureController, Camera Viewport Ops & Zoomed Craft Interactions', () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevBtnEl = globalThis.HTMLButtonElement;
  const prevDlgEl = globalThis.HTMLDialogElement;
  const prevCanvasEl = globalThis.HTMLCanvasElement;

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevWin !== undefined) globalThis.window = prevWin;
    if (prevDoc !== undefined) globalThis.document = prevDoc;
    if (prevHtmlEl !== undefined) globalThis.HTMLElement = prevHtmlEl;
    if (prevBtnEl !== undefined) globalThis.HTMLButtonElement = prevBtnEl;
    if (prevDlgEl !== undefined) globalThis.HTMLDialogElement = prevDlgEl;
    if (prevCanvasEl !== undefined) globalThis.HTMLCanvasElement = prevCanvasEl;
  });

  it('exercises PinchGestureController full lifecycle: rAF coalescing, <1px focal lock, pan-only, maxZoom clamp, snap-back, and dispose', () => {
    const raf = createRafQueue();
    globalThis.window = Object.assign(new EventTarget(), {
      requestAnimationFrame: raf.requestAnimationFrame,
      cancelAnimationFrame: raf.cancelAnimationFrame,
    }) as unknown as Window & typeof globalThis;

    let zoom = 1;
    let panX = 0;
    let panY = 0;
    const setZoomCalls: Array<{ zoom: number; panX: number; panY: number }> = [];
    const dispW = 1200;
    const dispH = 900;
    const logW = 1600;
    const logH = 1200;
    const canvasRect = { left: 80, top: 40, width: 600, height: 450 };

    const canvas = {
      width: dispW,
      height: dispH,
      getBoundingClientRect: () => canvasRect,
    } as unknown as HTMLCanvasElement;

    const stack = {
      getDimensions: () => ({ width: logW, height: logH }),
      getZoom: () => zoom,
      getPan: () => ({ x: panX, y: panY }),
      getDisplayCanvas: () => canvas,
      clientToLogical: (cx: number, cy: number) => {
        const dx = ((cx - canvasRect.left) / canvasRect.width) * dispW;
        const dy = ((cy - canvasRect.top) / canvasRect.height) * dispH;
        const cam = computeSheetCameraTransform(dispW, dispH, logW, logH, zoom, panX, panY);
        return { x: (dx - cam.sheetLeft) / cam.scale, y: (dy - cam.sheetTop) / cam.scale };
      },
      setZoom: (z: number, px: number, py: number) => {
        const cam = computeSheetCameraTransform(dispW, dispH, logW, logH, z, px, py);
        zoom = z;
        panX = cam.panX;
        panY = cam.panY;
        setZoomCalls.push({ zoom, panX, panY });
      },
      runBatchedRender: (fn: () => void) => fn(),
    } as unknown as CanvasStack;

    const ctrl = new PinchGestureController();
    expect(ctrl.isActive()).toBe(false);

    // 1. Begin anchor + 3 rapid updates coalesce into 1 rAF with < 1px focal point drift
    const startMidX = 320;
    const startMidY = 230;
    const anchorLogical = stack.clientToLogical(startMidX, startMidY);
    ctrl.begin(stack, canvas, 100, startMidX, startMidY, 2.5, true);
    expect(ctrl.isActive()).toBe(true);

    ctrl.update(stack, 140, 330, 235);
    ctrl.update(stack, 180, 340, 240);
    ctrl.update(stack, 200, 350, 245);
    expect(raf.pendingCount()).toBe(1);
    expect(setZoomCalls).toHaveLength(0);

    raf.flushNext();
    expect(setZoomCalls).toHaveLength(1);
    expect(zoom).toBeCloseTo(2.0, 5);
    const camAfter = computeSheetCameraTransform(dispW, dispH, logW, logH, zoom, panX, panY);
    const mappedDisp = logicalToDisplayPoint(camAfter, anchorLogical.x, anchorLogical.y);
    const expectedDispX = ((350 - canvasRect.left) / canvasRect.width) * dispW;
    const expectedDispY = ((245 - canvasRect.top) / canvasRect.height) * dispH;
    expect(Math.hypot(mappedDisp.x - expectedDispX, mappedDisp.y - expectedDispY)).toBeLessThan(1);

    // 2. maxZoom clamp (2.5x configured)
    ctrl.update(stack, 500, 350, 245);
    raf.flushNext();
    expect(zoom).toBe(2.5);

    // 3. end() flushes pending frame and preserves 1.05x (>= 1.04)
    ctrl.update(stack, 105, 350, 245);
    expect(raf.pendingCount()).toBe(1);
    ctrl.end(stack);
    expect(ctrl.isActive()).toBe(false);
    expect(raf.pendingCount()).toBe(0);
    expect(zoom).toBeCloseTo(1.05, 5);

    // 4. end() magnetically snaps 1.03x (< 1.04) back to clean 1.0x (0, 0)
    zoom = 1;
    panX = 0;
    panY = 0;
    ctrl.begin(stack, canvas, 100, 380, 265, 4, true);
    ctrl.update(stack, 103, 385, 270);
    ctrl.end(stack);
    expect(zoom).toBe(1);
    expect(panX).toBe(0);
    expect(panY).toBe(0);

    // 5. pinchZoomEnabled = false keeps zoom fixed at anchorZoom while panning midpoint
    zoom = 2.0;
    panX = 0;
    panY = 0;
    ctrl.begin(stack, canvas, 100, 380, 265, 4, false);
    ctrl.update(stack, 220, 420, 295);
    raf.flushNext();
    expect(zoom).toBe(2.0);
    expect(panX).not.toBe(0);
    expect(panY).not.toBe(0);

    // 6. dispose() cancels queued rAF without flushing and deactivates controller
    const callsBeforeDispose = setZoomCalls.length;
    ctrl.update(stack, 240, 440, 310);
    expect(raf.pendingCount()).toBe(1);
    ctrl.dispose();
    expect(ctrl.isActive()).toBe(false);
    expect(raf.pendingCount()).toBe(0);
    expect(setZoomCalls.length).toBe(callsBeforeDispose);
  });

  it('roundtrips clientToLogicalWithCameraOp & getSheetClientRectOp at zoom=2.4/DPR=2/RH&LH, scales cover-fill rail, and self-heals stale backing', () => {
    globalThis.window = Object.assign(new EventTarget(), {
      devicePixelRatio: 2,
    }) as unknown as Window & typeof globalThis;
    const mockCtx = createMockCanvasCtx();
    globalThis.document = {
      documentElement: { dataset: { theme: 'light' } },
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => mockCtx,
      }),
    } as unknown as Document;

    const registry = new CanvasSurfaceRegistry();
    const makeHost = (rectLeft: number): ViewportCameraHost => {
      const displayCanvas = {
        width: 0,
        height: 0,
        clientWidth: 640,
        clientHeight: 480,
        dataset: {} as Record<string, string>,
        getBoundingClientRect: () => ({ left: rectLeft, top: 64, width: 640, height: 480 }),
      } as unknown as HTMLCanvasElement;
      return {
        displayCanvas,
        displayCtx: mockCtx,
        registry,
        vp: { width: 0, height: 0 },
        logicalWidth: 1600,
        logicalHeight: 1200,
        zoom: 2.4,
        panX: 185,
        panY: -140,
        cachedCanvasRect: { left: rectLeft, top: 64, width: 640, height: 480 },
      };
    };

    // 1. Roundtrip at zoom=2.4, pan=(185,-140), DPR=2 in Right-Handed (left=88) and Left-Handed (left=8) layouts
    for (const rectLeft of [88, 8]) {
      const host = makeHost(rectLeft);
      expect(syncViewportCanvasBackingOp(host, 640, 480, 2)).toBe(true);
      expect(host.vp).toEqual(computeDisplayBackingSize(640, 480, 2));

      const sheetRect = getSheetClientRectOp(host);
      for (const sample of [
        { lx: 0, ly: 0 },
        { lx: 1600, ly: 1200 },
        { lx: 420, ly: 680 },
      ]) {
        const cx = sheetRect.left + (sample.lx / host.logicalWidth) * sheetRect.width;
        const cy = sheetRect.top + (sample.ly / host.logicalHeight) * sheetRect.height;
        const back = clientToLogicalWithCameraOp(host, cx, cy);
        expect(back.x).toBeCloseTo(sample.lx, 3);
        expect(back.y).toBeCloseTo(sample.ly, 3);
      }
    }

    // 2. getCoverFillZoomOp scales railSlotPx by resolveDisplayBackingScale (DPR=2 vs DPR=1)
    const portraitHost = makeHost(0);
    portraitHost.logicalWidth = 1600;
    portraitHost.logicalHeight = 1200;
    portraitHost.cachedCanvasRect = { left: 0, top: 0, width: 390, height: 700 };
    syncViewportCanvasBackingOp(portraitHost, 390, 700, 2);
    const coverDpr2 = getCoverFillZoomOp(portraitHost, 26);
    expect(coverDpr2).toBeCloseTo(
      computeCoverFillZoom(portraitHost.vp.width, portraitHost.vp.height, 1600, 1200, 26 * 2),
      5
    );
    syncViewportCanvasBackingOp(portraitHost, 390, 700, 1);
    const coverDpr1 = getCoverFillZoomOp(portraitHost, 26);
    expect(coverDpr1).toBeCloseTo(
      computeCoverFillZoom(portraitHost.vp.width, portraitHost.vp.height, 1600, 1200, 26),
      5
    );

    // 3. renderViewportCompositeOp self-heals stale backing size (100x100 -> 1280x960 at DPR=2)
    const staleHost = makeHost(88);
    staleHost.vp = { width: 100, height: 100 };
    staleHost.displayCanvas.width = 100;
    staleHost.displayCanvas.height = 100;
    staleHost.zoom = 1;
    staleHost.panX = 0;
    staleHost.panY = 0;
    renderViewportCompositeOp(
      staleHost,
      {
        logicalWidth: 1600,
        logicalHeight: 1200,
        activePaper: 'warm_ivory',
        zoom: 1,
        panX: 0,
        panY: 0,
        layers: [],
        layerVisible: [true],
        activeStrokes: new Map(),
        wetPool: new WetTilePool(),
        previewClipTileCtx: null,
        previewClipTileCanvas: null,
        lineArtCanvas: null,
        stickers: new StickerLayerManager(),
        selectedStickerId: null,
        symmetryMode: 'none',
        ripples: [],
      },
      true,
      [{ minX: 10, minY: 10, maxX: 50, maxY: 50 }]
    );
    const expectedBacking = computeDisplayBackingSize(640, 480, 2);
    expect(staleHost.vp).toEqual(expectedBacking);
    expect(staleHost.displayCanvas.width).toBe(expectedBacking.width);
    expect(staleHost.displayCanvas.height).toBe(expectedBacking.height);
    expect(staleHost.displayCanvas.dataset.sheetInset).toBe('false');
  });

  it('keeps scaled-down stickers movable at scale=0.35/displayScale=0.24, clamps sticker drags, places zoomed stickers at viewport center, and scales shape tap threshold by CSS px', () => {
    // 1. Scaled-down sticker 'move' reachability at scale=0.35, displayScale=0.24
    const stickers = new StickerLayerManager();
    const inst = stickers.addInstance({
      assetId: 'cat',
      cx: 600,
      cy: 800,
      scale: 0.35,
      rotationRad: 0,
    });
    const half = CURATED_STICKER_RASTER_PX * 0.5;
    expect(stickers.hitTestHandle(inst.instanceId, 600, 800, 0.24)).toBe('move');
    expect(stickers.hitTestHandle(inst.instanceId, 600 + half * 0.4 * 0.35, 800, 0.24)).toBe('move');
    expect(stickers.hitTestHandle(inst.instanceId, 600 + half * 0.35, 800 + half * 0.35, 0.24)).toBe('scale');

    // 2. Clamped sticker drag within sheet bounds + onDragCancel restore
    let selectedId: string | null = inst.instanceId;
    const mockStackForSticker = {
      stickers,
      getDimensions: () => ({ width: 1200, height: 1600 }),
      getSelectedStickerId: () => selectedId,
      selectSticker: (id: string | null) => {
        selectedId = id;
      },
      captureSceneSnapshot: () => ({
        paperId: 'warm_ivory' as const,
        coloringPageId: null,
        lineArtVisible: true,
        activeLayerIndex: 0,
        layers: [],
        stickers: [],
      }),
      transformSelectedSticker: (
        cx: number,
        cy: number,
        opts?: { scale?: number; rotationRad?: number; recordCommand?: boolean }
      ) => {
        stickers.transformInstance(inst.instanceId, {
          cx,
          cy,
          scale: opts?.scale,
          rotationRad: opts?.rotationRad,
        });
        return null;
      },
    } as unknown as CanvasStack;

    const stickerCtrl = createStickerInteractionController({
      stack: mockStackForSticker,
      sound: { playButtonTap: () => undefined, playClearWhoosh: () => undefined } as unknown as SoundEngine,
      haptics: { trigger: () => undefined } as unknown as HapticsController,
      getPrefs: () => createDefaultPreferences(),
      persistCommand: async () => undefined,
      syncUndoRedoUi: () => undefined,
      syncColoringUi: () => undefined,
    });
    expect(stickerCtrl.onPointerDown({ x: 600, y: 800 }, 0.24)).toBe('handled');
    stickerCtrl.onDragMove({ x: -500, y: -500 });
    expect(inst.cx).toBe(24);
    expect(inst.cy).toBe(24);
    stickerCtrl.onDragMove({ x: 3000, y: 3000 });
    expect(inst.cx).toBe(1200 - 24);
    expect(inst.cy).toBe(1600 - 24);
    stickerCtrl.onDragCancel();
    expect(inst.cx).toBe(600);
    expect(inst.cy).toBe(800);

    // 3. Zoomed sticker viewport-center placement via real createStudioModals -> StickerStudioModal
    globalThis.HTMLElement = FakeNode as unknown as typeof HTMLElement;
    globalThis.HTMLButtonElement = FakeButton as unknown as typeof HTMLButtonElement;
    globalThis.HTMLDialogElement = FakeDialog as unknown as typeof HTMLDialogElement;
    globalThis.HTMLCanvasElement = FakeCanvas as unknown as typeof HTMLCanvasElement;

    const byId = new Map<string, FakeNode>();
    const getOrCreateEl = (id: string): FakeNode => {
      const existing = byId.get(id);
      if (existing) return existing;
      let node: FakeNode;
      if (id.endsWith('-dialog')) node = new FakeDialog();
      else if (id.endsWith('-canvas') || id === 'pattern-tiled-preview') node = new FakeCanvas();
      else if (id.startsWith('btn-') || id.endsWith('-btn')) node = new FakeButton();
      else node = new FakeNode();
      node.id = id;
      byId.set(id, node);
      return node;
    };
    globalThis.window = Object.assign(new EventTarget(), {
      innerWidth: 1024,
      innerHeight: 768,
      matchMedia: () => ({ matches: false }),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => undefined,
      getComputedStyle: () => ({ backgroundColor: '#ffffff' }),
    }) as unknown as Window & typeof globalThis;
    globalThis.document = Object.assign(new EventTarget(), {
      body: new FakeNode(),
      documentElement: new FakeNode(),
      getElementById: (id: string) => getOrCreateEl(id),
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag: string) => {
        if (tag === 'button') return new FakeButton();
        if (tag === 'canvas') return new FakeCanvas();
        if (tag === 'dialog') return new FakeDialog();
        return new FakeNode();
      },
      createElementNS: () => new FakeNode(),
    }) as unknown as Document;

    const placedStickers: Array<{ assetId: string; cx: number | undefined; cy: number | undefined }> = [];
    let currentZoom = 2.0;
    let currentPan = { x: 180, y: -120 };
    const modalStickers = new StickerLayerManager();
    const modalStack = {
      stickers: modalStickers,
      getZoom: () => currentZoom,
      getPan: () => currentPan,
      getDimensions: () => ({ width: 1200, height: 1600 }),
      getActivePaper: () => 'warm_ivory' as const,
      getActiveColoringPageId: () => null,
      getActivePatternId: () => null,
      getLayerCount: () => 1,
      getActiveLayerIndex: () => 0,
      getLayerVisibility: () => [true],
      getLayerHasPixels: () => [false],
      getLayerOpacities: () => [1],
      getLayerBlendModes: () => ['normal' as const],
      getLayerCanvases: () => [],
      isLineArtVisible: () => true,
      placeSticker: (assetId: string, _tier: string, cx?: number, cy?: number) => {
        placedStickers.push({ assetId, cx, cy });
        modalStickers.addInstance({ assetId, cx: cx ?? 600, cy: cy ?? 800 });
        return { kind: 'place_sticker', id: placedStickers.length };
      },
    } as unknown as CanvasStack;

    const shell = new FakeNode() as unknown as HTMLElement;
    const prefs = createDefaultPreferences();
    const modals = createStudioModals({
      shell,
      canvas: new FakeCanvas() as unknown as HTMLCanvasElement,
      db: {
        listArtworks: async () => [],
        getStorageEstimate: async () => ({ usageBytes: 0, quotaBytes: 0, ratio: 0 }),
      } as unknown as StudioDatabase,
      sound: {
        playButtonTap: () => undefined,
        playBucketPop: () => undefined,
        playUndoCue: () => undefined,
        playClearWhoosh: () => undefined,
        playBrushFoley: () => undefined,
      } as unknown as SoundEngine,
      haptics: { trigger: () => undefined } as unknown as HapticsController,
      stack: modalStack,
      session: {
        getVisibleCustomPatterns: () => [],
        ensureCustomAssetsHydrated: async () => undefined,
      } as unknown as ArtworkSessionManager,
      getPrefs: () => prefs,
      setPrefs: () => undefined,
      getPaletteTab: () => 'brights',
      selectActiveColor: () => undefined,
      setTier: () => undefined,
      setSymmetryMode: () => undefined,
      handleSelectColoringPage: async () => undefined,
      persistCommand: async () => undefined,
      persistUndoRedo: async () => undefined,
      syncUndoRedoUi: () => undefined,
      syncToolUi: () => undefined,
      syncMuteUi: () => undefined,
      syncPopoverUi: () => undefined,
      syncFolioHeader: () => undefined,
      renderSwatches: () => undefined,
      applyBodyPrefs: () => undefined,
      closePopovers: () => undefined,
      openArtworkById: async () => undefined,
      getActiveArtworkId: () => 'art-1',
      flushIfDirty: async () => undefined,
      openGalleryModal: async () => undefined,
      launchReplayForArtwork: async () => undefined,
      startFreshSheet: () => undefined,
      restoreLatestArtwork: async () => undefined,
      setOrientation: () => undefined,
    } as StudioModalsContext);

    modals.stickerStudio.open();
    const grid = byId.get('sticker-gallery-grid');
    const firstCard = grid?.children[0];
    expect(firstCard).toBeDefined();
    firstCard?.dispatchEvent(Object.assign(new Event('click', { bubbles: true }), { detail: 1 }));
    // 1st zoomed sticker centers at (dims.width/2 - pan.x, dims.height/2 - pan.y) = (420, 920)
    expect(placedStickers[0]?.cx).toBe(420);
    expect(placedStickers[0]?.cy).toBe(920);

    // 2nd zoomed sticker applies zoom-scaled radial offset from viewport center
    firstCard?.dispatchEvent(Object.assign(new Event('click', { bubbles: true }), { detail: 1 }));
    expect(placedStickers[1]?.cx).toBe(431);
    expect(placedStickers[1]?.cy).toBe(920);

    // At zoom=1.0, cx & cy remain undefined (sheet default placement)
    currentZoom = 1.0;
    currentPan = { x: 0, y: 0 };
    firstCard?.dispatchEvent(Object.assign(new Event('click', { bubbles: true }), { detail: 1 }));
    expect(placedStickers[2]?.cx).toBeUndefined();
    expect(placedStickers[2]?.cy).toBeUndefined();

    // 4. CSS-pixel shape tap threshold on 1x phone vs desktop
    const placedRadii: number[] = [];
    let sheetCssWidth = 360;
    const shapePrefs = { ...createDefaultPreferences(), tier: 'create' as const, brushSizePx: 24 };
    const shapeStack = {
      getDimensions: () => ({ width: 1200, height: 1600 }),
      getSheetClientRect: () => ({ left: 0, top: 0, width: sheetCssWidth, height: 480 }),
      getSelectedStickerId: () => null,
      selectSticker: () => undefined,
      getActiveLayerIndex: () => 0,
      getSymmetryMode: () => 'none' as const,
      setTransientShapePreview: () => undefined,
      placeShape: (_k: string, _cx: number, _cy: number, rx: number) => {
        placedRadii.push(rx);
        return { kind: 'shape', id: placedRadii.length };
      },
    } as unknown as CanvasStack;

    const shapeCtrl = new ShapeInteractionController(
      shapeStack,
      { playButtonTap: () => undefined, playBucketPop: () => undefined } as unknown as SoundEngine,
      { trigger: () => undefined } as unknown as HapticsController,
      () => shapePrefs,
      async () => undefined,
      () => undefined
    );
    shapeCtrl.syncTier('create');
    shapeCtrl.armShape({ kind: 'circle', label: 'Circle' });

    // Phone (displayScale = 360/1200 = 0.3 -> logical threshold = 10/0.3 = 33.3px):
    // 24px logical drag (7.2 CSS px) stays a TAP (stampR = 102), 45px logical drag GROWS to r = 45
    shapeCtrl.onPointerDown({ x: 500, y: 500 });
    shapeCtrl.onPointerMove({ x: 524, y: 500 });
    shapeCtrl.onPointerUp({ x: 524, y: 500 });
    expect(placedRadii[0]).toBe(102);

    shapeCtrl.onPointerDown({ x: 500, y: 500 });
    shapeCtrl.onPointerMove({ x: 545, y: 500 });
    shapeCtrl.onPointerUp({ x: 545, y: 500 });
    expect(placedRadii[1]).toBe(45);

    // Desktop (displayScale = 1200/1200 = 1.0 -> logical threshold = 12px):
    // 28px logical drag GROWS to r = 28, while 8px logical drag stays a TAP (stampR = 102)
    sheetCssWidth = 1200;
    shapeCtrl.onPointerDown({ x: 500, y: 500 });
    shapeCtrl.onPointerMove({ x: 528, y: 500 });
    shapeCtrl.onPointerUp({ x: 528, y: 500 });
    expect(placedRadii[2]).toBe(28);

    shapeCtrl.onPointerDown({ x: 500, y: 500 });
    shapeCtrl.onPointerMove({ x: 508, y: 500 });
    shapeCtrl.onPointerUp({ x: 508, y: 500 });
    expect(placedRadii[3]).toBe(102);
  });
});
