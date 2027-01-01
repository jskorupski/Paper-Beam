import { CommandHistory } from '../../src/core/command-log';
import { buildRegionIdMap } from '../../src/core/region-mask';
import type { PaperId, SymmetryMode } from '../../src/core/types';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { ColoringLayerController } from '../../src/render/coloring-layer-controller';
import type { DisplayCompositeInput } from '../../src/render/display-compositor';
import { DirtyRectTracker } from '../../src/render/stack-dirty-rect';
import type { StackInternalState } from '../../src/render/stack-host-builders';
import type { ActiveStrokeUndoSession } from '../../src/render/stack-tile-ops';
import { buildStackMutationCtxOp } from '../../src/render/stack-undo-wrappers';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import type { ActiveStrokeState } from '../../src/render/stroke-executor';
import { TileUndoManager } from '../../src/render/tile-undo';
import { WetTilePool } from '../../src/render/wet-tile-pool';

export const noop = (): undefined => undefined;

export function makeEmptyScene() {
  return {
    paperId: 'warm_ivory' as PaperId,
    coloringPageId: null,
    lineArtVisible: true,
    activeLayerIndex: 0,
    layers: [{ visible: true, opacity: 1, blendMode: 'normal' as const }],
    stickers: [],
  };
}

export function makeSixWedgeMap(dim = 120) {
  const half = dim * 0.5;
  const ink = new Uint8ClampedArray(dim * dim * 4);
  for (let y = 0; y < dim; y++) {
    for (let x = 0; x < dim; x++) {
      const dx = x - half;
      const dy = y - half;
      if (
        Math.abs(dx) < 2.5 ||
        Math.abs(dy * Math.sqrt(3) - dx) < 4 ||
        Math.abs(dy * Math.sqrt(3) + dx) < 4 ||
        x < 3 ||
        x >= dim - 3 ||
        y < 3 ||
        y >= dim - 3
      ) {
        ink[(y * dim + x) * 4 + 3] = 255;
      }
    }
  }
  return buildRegionIdMap(ink, dim, dim);
}

export function makeMinimalCompositeInput(
  ctx: CanvasRenderingContext2D,
  dim: number,
  wetPool: WetTilePool,
  extra: Partial<DisplayCompositeInput> = {}
): DisplayCompositeInput {
  return {
    ctx,
    logicalWidth: dim,
    logicalHeight: dim,
    activePaper: 'warm_ivory',
    zoom: 1,
    panX: 0,
    panY: 0,
    layers: [],
    layerVisible: [],
    activeStrokes: new Map(),
    wetPool,
    previewClipTileCtx: null,
    previewClipTileCanvas: null,
    lineArtCanvas: null,
    stickers: new StickerLayerManager(),
    selectedStickerId: null,
    symmetryMode: 'none',
    ripples: [],
    ...extra,
  };
}

export interface PixelMockCanvas {
  width: number;
  height: number;
  buf: Uint8ClampedArray;
  getContext: () => CanvasRenderingContext2D;
}

export function createPixelMockCanvas(initW = 0, initH = 0): PixelMockCanvas {
  let w = initW;
  let h = initH;
  let buf = new Uint8ClampedArray(w * h * 4);
  let mark: [number, number] | null = null;
  const resize = () => {
    if (w * h * 4 !== buf.length) buf = new Uint8ClampedArray(Math.max(0, w * h * 4));
  };
  const stamp = (cx: number, cy: number) => {
    const ix = Math.round(cx);
    const iy = Math.round(cy);
    for (let y = Math.max(0, iy - 1); y <= Math.min(h - 1, iy + 1); y++) {
      for (let x = Math.max(0, ix - 1); x <= Math.min(w - 1, ix + 1); x++) {
        buf.set([238, 50, 51, 255], (y * w + x) * 4);
      }
    }
  };
  const blit = (
    src: Uint8ClampedArray,
    sw: number,
    sh: number,
    sx: number,
    sy: number,
    cw: number,
    ch: number,
    dx: number,
    dy: number,
    skipZero: boolean
  ) => {
    for (let py = 0; py < ch; py++) {
      if (sy + py < 0 || sy + py >= sh || dy + py < 0 || dy + py >= h) continue;
      for (let px = 0; px < cw; px++) {
        if (sx + px < 0 || sx + px >= sw || dx + px < 0 || dx + px >= w) continue;
        const sp = ((sy + py) * sw + (sx + px)) * 4;
        if (skipZero && src[sp + 3] === 0) continue;
        buf.set(src.subarray(sp, sp + 4), ((dy + py) * w + (dx + px)) * 4);
      }
    }
  };
  const canvas: PixelMockCanvas = {
    get width() {
      return w;
    },
    set width(v: number) {
      w = v;
      resize();
    },
    get height() {
      return h;
    },
    set height(v: number) {
      h = v;
      resize();
    },
    get buf() {
      return buf;
    },
    getContext: () => ctx,
  };
  const ctx = {
    canvas,
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    save: noop,
    restore: noop,
    setTransform: noop,
    translate: noop,
    rotate: noop,
    fillRect: noop,
    closePath: noop,
    createPattern: () => ({}),
    createRadialGradient: () => ({ addColorStop: noop }),
    beginPath: () => {
      mark = null;
    },
    moveTo: (x: number, y: number) => {
      mark = [x, y];
    },
    lineTo: (x: number, y: number) => {
      if (mark) stamp((mark[0] + x) * 0.5, (mark[1] + y) * 0.5);
      mark = [x, y];
    },
    arc: (cx: number, cy: number) => {
      mark = [cx, cy];
    },
    ellipse: (cx: number, cy: number) => {
      mark = [cx, cy];
    },
    fill: () => {
      if (mark) stamp(mark[0], mark[1]);
    },
    stroke: () => {
      if (mark) stamp(mark[0], mark[1]);
    },
    clearRect: (x: number, y: number, rw: number, rh: number) => {
      for (let py = Math.max(0, y); py < Math.min(h, y + rh); py++) {
        buf.fill(0, (py * w + Math.max(0, x)) * 4, (py * w + Math.min(w, x + rw)) * 4);
      }
    },
    createImageData: (iw: number, ih: number) => ({
      data: new Uint8ClampedArray(iw * ih * 4),
      width: iw,
      height: ih,
    }),
    getImageData: (sx: number, sy: number, sw: number, sh: number) => {
      const out = new Uint8ClampedArray(sw * sh * 4);
      for (let py = 0; py < sh; py++) {
        if (sy + py < 0 || sy + py >= h) continue;
        for (let px = 0; px < sw; px++) {
          if (sx + px < 0 || sx + px >= w) continue;
          const sp = ((sy + py) * w + (sx + px)) * 4;
          out.set(buf.subarray(sp, sp + 4), (py * sw + px) * 4);
        }
      }
      return { data: out, width: sw, height: sh };
    },
    putImageData: (img: ImageData, dx: number, dy: number) =>
      blit(img.data, img.width, img.height, 0, 0, img.width, img.height, dx, dy, false),
    drawImage: (src: PixelMockCanvas, ...a: number[]) => {
      if (!src?.buf) return;
      const [sx, sy, sw, sh, dx, dy] =
        a.length >= 8
          ? [a[0], a[1], a[2], a[3], a[4], a[5]]
          : [0, 0, src.width, src.height, a[0] ?? 0, a[1] ?? 0];
      blit(src.buf, src.width, src.height, sx, sy, sw, sh, dx, dy, true);
    },
  } as unknown as CanvasRenderingContext2D;
  return canvas;
}

export function installSpyCanvasDoc(opts?: {
  defaultDim?: number;
  onGetImage?: (x: number, y: number, w: number, h: number) => Uint8ClampedArray | undefined;
  onPutImage?: (dx: number, dy: number, len: number) => void;
}) {
  const prevDoc = globalThis.document;
  const dim = opts?.defaultDim ?? 0;
  const state = {
    getImageCalls: 0,
    createPatternCalls: 0,
    created: [] as Array<{ width: number; height: number }>,
    translates: [] as Array<[number, number]>,
    ops: [] as string[],
    alphas: [] as number[],
    fills: [] as string[],
  };
  globalThis.document = {
    createElement: () => {
      const c = {
        width: dim,
        height: dim,
        dataset: {},
        getContext: () => ({
          save: noop,
          restore: noop,
          setTransform: noop,
          clearRect: noop,
          drawImage: noop,
          fillRect: noop,
          translate: (x: number, y: number) => state.translates.push([x, y]),
          createRadialGradient: () => ({ addColorStop: noop }),
          createPattern: () => {
            state.createPatternCalls += 1;
            return {};
          },
          createImageData: (iw: number, ih: number) => ({
            data: new Uint8ClampedArray(iw * ih * 4),
            width: iw,
            height: ih,
          }),
          getImageData: (x: number, y: number, iw: number, ih: number) => {
            state.getImageCalls += 1;
            return {
              data: opts?.onGetImage?.(x, y, iw, ih) ?? new Uint8ClampedArray(iw * ih * 4),
              width: iw,
              height: ih,
            };
          },
          putImageData: (img: ImageData, dx: number, dy: number) =>
            opts?.onPutImage?.(dx, dy, img.data.length),
          set globalCompositeOperation(v: string) {
            state.ops.push(v);
          },
          set globalAlpha(v: number) {
            state.alphas.push(v);
          },
          set fillStyle(v: string) {
            state.fills.push(v);
          },
        }),
      };
      state.created.push(c);
      return c;
    },
  } as unknown as Document;
  return {
    state,
    noop,
    restore: () => {
      globalThis.document = prevDoc;
    },
  };
}

export function createMinimalStackHarness(size: number, layer: PixelMockCanvas, symmetryMode: SymmetryMode) {
  const wetPool = new WetTilePool();
  const layerHasPixels = [true];
  const state = {
    registry: new CanvasSurfaceRegistry(),
    wetPool,
    history: new CommandHistory(),
    coloring: new ColoringLayerController(),
    stickers: new StickerLayerManager(),
    customPatternTiles: new Map(),
    layers: [layer as unknown as HTMLCanvasElement],
    layerCtxs: [layer.getContext()],
    layerVisible: [true],
    layerOpacity: [1],
    layerBlendMode: ['normal' as const],
    layerHasPixels,
    activeStrokes: new Map<number, ActiveStrokeState>(),
    ripples: [],
    activeLayerIndex: 0,
    activePaper: 'warm_ivory' as PaperId,
    initialPaper: 'warm_ivory' as PaperId,
    initialColoringPageId: null as string | null,
    lineArtVisible: true,
    activePatternId: null as string | null,
    baseSeed: 7,
    logicalWidth: size,
    logicalHeight: size,
    symmetryMode,
    currentTier: 'studio' as const,
    setActivePaper: (p: PaperId) => {
      state.activePaper = p;
    },
    executeCommand: noop,
  };
  const ctx = buildStackMutationCtxOp(state as unknown as StackInternalState, {
    tileUndo: new TileUndoManager(),
    activeStrokeUndo: new Map<number, ActiveStrokeUndoSession>(),
    dirtyTracker: new DirtyRectTracker(),
    setActiveLayerIndex: (i) => {
      state.activeLayerIndex = i;
    },
    setInitialPaper: (p) => {
      state.initialPaper = p;
    },
    setInitialColoringPageId: (p) => {
      state.initialColoringPageId = p;
    },
    setLineArtVisible: (v) => {
      state.lineArtVisible = v;
    },
    resizeArtboard: noop,
    ensureLayerCount: noop,
    syncTier: noop,
    setSelectedStickerId: noop,
    setDelta: noop,
    finishPixelMutation: noop,
    markDirty: noop,
    renderFull: noop,
  });
  return { state, ctx, wetPool, layerHasPixels };
}

export class MockDomElement extends EventTarget {
  tagName: string;
  id = '';
  className = '';
  hidden = false;
  disabled = false;
  textContent = '';
  dataset: Record<string, string | undefined> = {};
  attrs = new Map<string, string>();
  children: MockDomElement[] = [];
  parentElement: MockDomElement | null = null;
  style = {
    display: '',
    props: new Map<string, string>(),
    setProperty(k: string, v: string) {
      if (k === 'display') this.display = v;
      this.props.set(k, v);
    },
    removeProperty(k: string) {
      if (k === 'display') this.display = '';
      this.props.delete(k);
    },
    getPropertyValue(k: string) {
      return this.props.get(k) ?? '';
    },
  };
  private cls = new Set<string>();
  classList = {
    contains: (c: string) => this.cls.has(c) || this.className.split(/\s+/).includes(c),
    add: (...cs: string[]) => {
      for (const c of cs) this.cls.add(c);
    },
    remove: (...cs: string[]) => {
      for (const c of cs) this.cls.delete(c);
    },
    toggle: (c: string, force?: boolean) => {
      const next = force === undefined ? !this.cls.has(c) : force;
      if (next) this.cls.add(c);
      else this.cls.delete(c);
      return next;
    },
  };
  constructor(tag = 'div') {
    super();
    this.tagName = tag.toUpperCase();
  }
  get innerHTML() {
    return '';
  }
  set innerHTML(_v: string) {
    this.children = [];
  }
  get childElementCount() {
    return this.children.length;
  }
  appendChild(c: MockDomElement) {
    c.parentElement = this;
    this.children.push(c);
    return c;
  }
  append(...cs: MockDomElement[]) {
    for (const c of cs) this.appendChild(c);
  }
  insertBefore(c: MockDomElement, ref: MockDomElement | null) {
    c.parentElement = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) this.children.splice(idx, 0, c);
    else this.children.push(c);
    return c;
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 260, height: 260, right: 260, bottom: 260 };
  }
  closest(sel: string): MockDomElement | null {
    let cur: MockDomElement | null = this;
    while (cur) {
      if (sel.startsWith('#') && cur.id === sel.slice(1)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(sel: string): MockDomElement[] {
    const out: MockDomElement[] = [];
    const match = (el: MockDomElement): boolean => {
      if (sel === 'canvas') return el.tagName === 'CANVAS';
      if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
      const m = /^\[data-([a-z-]+)\]$/.exec(sel);
      if (m) {
        const camel = m[1].replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        return el.dataset[camel] !== undefined;
      }
      return false;
    };
    const walk = (n: MockDomElement) => {
      for (const ch of n.children) {
        if (match(ch)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): MockDomElement | null {
    if (sel === ':scope > .tool-pattern-badge') {
      return this.children.find((c) => c.classList.contains('tool-pattern-badge')) ?? null;
    }
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

export class MockButtonElement extends MockDomElement {
  type = 'button';
  constructor() {
    super('button');
  }
}

export class MockDialogElement extends MockDomElement {
  open = false;
  constructor() {
    super('dialog');
  }
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  }
}

export class MockCanvasElement extends MockDomElement {
  width = 0;
  height = 0;
  fillAlpha = 255;
  readOpaqueCount?: number;
  lastLineWidths: number[] = [];
  arcCalls: Array<[number, number, number, number, number]> = [];
  contextOpts: Array<{ willReadFrequently?: boolean } | undefined> = [];
  setPointerCapture = noop;
  constructor() {
    super('canvas');
  }
  getContext(_type?: string, opts?: { willReadFrequently?: boolean }) {
    this.contextOpts.push(opts);
    let lw = 1;
    return {
      canvas: this,
      save: noop,
      restore: noop,
      translate: noop,
      rotate: noop,
      scale: noop,
      clip: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      bezierCurveTo: noop,
      quadraticCurveTo: noop,
      rect: noop,
      roundRect: noop,
      fill: noop,
      stroke: () => this.lastLineWidths.push(lw),
      fillRect: noop,
      clearRect: noop,
      drawImage: noop,
      setLineDash: noop,
      createLinearGradient: () => ({ addColorStop: noop }),
      arc: (x: number, y: number, r: number, s: number, e: number) => this.arcCalls.push([x, y, r, s, e]),
      ellipse: noop,
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      getImageData: (_x: number, _y: number, w: number, h: number) => {
        const data = new Uint8ClampedArray(w * h * 4);
        if (this.readOpaqueCount !== undefined) {
          for (let i = 0; i < this.readOpaqueCount && i * 4 + 3 < data.length; i++) data[i * 4 + 3] = 255;
        } else if (this.fillAlpha > 0) {
          for (let i = 3; i < data.length; i += 4) data[i] = this.fillAlpha;
        }
        return { width: w, height: h, data };
      },
      putImageData: noop,
      set lineWidth(v: number) {
        lw = v;
      },
      get lineWidth() {
        return lw;
      },
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      fillStyle: '#000',
      strokeStyle: '#000',
      lineCap: 'round',
      lineJoin: 'round',
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
    } as unknown as CanvasRenderingContext2D;
  }
}

export function installMockDomEnv(opts?: {
  width?: number;
  height?: number;
  byId?: Map<string, MockDomElement>;
  onCreateCanvas?: (c: MockCanvasElement) => void;
  querySelector?: (sel: string) => unknown;
  querySelectorAll?: (sel: string) => unknown[];
}) {
  const prev = {
    doc: globalThis.document,
    win: globalThis.window,
    el: (globalThis as { HTMLElement?: unknown }).HTMLElement,
    btn: (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement,
    dlg: (globalThis as { HTMLDialogElement?: unknown }).HTMLDialogElement,
    cv: (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement,
  };
  const byId = opts?.byId ?? new Map<string, MockDomElement>();
  const size = { w: opts?.width ?? 1024, h: opts?.height ?? 768 };
  const winTarget = new EventTarget();
  Object.defineProperties(winTarget, {
    innerWidth: { configurable: true, get: () => size.w },
    innerHeight: { configurable: true, get: () => size.h },
    localStorage: { configurable: true, value: { getItem: () => null, setItem: noop } },
    setTimeout: { configurable: true, value: () => 1 },
    clearTimeout: { configurable: true, value: noop },
  });
  (globalThis as { HTMLElement?: unknown }).HTMLElement = MockDomElement;
  (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = MockButtonElement;
  (globalThis as { HTMLDialogElement?: unknown }).HTMLDialogElement = MockDialogElement;
  (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement = MockCanvasElement;
  globalThis.window = winTarget as unknown as Window & typeof globalThis;

  const body = new MockDomElement('body');
  const registerTree = (node: MockDomElement) => {
    if (node.id) byId.set(node.id, node);
    for (const ch of node.children) registerTree(ch);
  };
  const origAppend = MockDomElement.prototype.appendChild;
  const origInsert = MockDomElement.prototype.insertBefore;
  MockDomElement.prototype.appendChild = function (c: MockDomElement) {
    registerTree(c);
    return origAppend.call(this, c);
  };
  MockDomElement.prototype.insertBefore = function (c: MockDomElement, ref: MockDomElement | null) {
    registerTree(c);
    return origInsert.call(this, c, ref);
  };
  const docTarget = new EventTarget();
  globalThis.document = Object.assign(docTarget, {
    body,
    hidden: false,
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        const c = new MockCanvasElement();
        opts?.onCreateCanvas?.(c);
        return c;
      }
      return tag === 'button' ? new MockButtonElement() : new MockDomElement(tag);
    },
    createElementNS: (_ns: string, tag: string) => new MockDomElement(tag),
    querySelector: (sel: string) => opts?.querySelector?.(sel) ?? null,
    querySelectorAll: (sel: string) => opts?.querySelectorAll?.(sel) ?? [],
  }) as unknown as Document;

  return {
    winTarget,
    body,
    byId,
    setViewport(w: number, h: number) {
      size.w = w;
      size.h = h;
    },
    restore() {
      MockDomElement.prototype.appendChild = origAppend;
      MockDomElement.prototype.insertBefore = origInsert;
      globalThis.document = prev.doc;
      globalThis.window = prev.win;
      const g = globalThis as Record<string, unknown>;
      for (const [k, v] of [
        ['HTMLElement', prev.el],
        ['HTMLButtonElement', prev.btn],
        ['HTMLDialogElement', prev.dlg],
        ['HTMLCanvasElement', prev.cv],
      ] as const) {
        if (v === undefined) delete g[k];
        else g[k] = v;
      }
    },
  };
}

export function makePointerEvent(type: string, props: Record<string, unknown> = {}): PointerEvent {
  return Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    button: 0,
    width: 16,
    height: 16,
    pressure: 0.5,
    ...props,
  }) as unknown as PointerEvent;
}

export function createStub2dContext(overrides: Record<string, unknown> = {}): CanvasRenderingContext2D {
  return {
    canvas: { width: 800, height: 600 },
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    roundRect: noop,
    fill: noop,
    stroke: noop,
    drawImage: noop,
    globalAlpha: 1,
    lineWidth: 1,
    strokeStyle: '',
    fillStyle: '',
    lineCap: 'round',
    lineJoin: 'round',
    ...overrides,
  } as unknown as CanvasRenderingContext2D;
}

export function createMockArtworkIdb<T extends { id: string }>() {
  const rows = new Map<string, T>();
  const db = {
    transaction: () => {
      let oncomplete: (() => void) | null = null;
      return {
        get oncomplete() {
          return oncomplete;
        },
        set oncomplete(cb: (() => void) | null) {
          oncomplete = cb;
          queueMicrotask(() => cb?.());
        },
        objectStore: (name: string) =>
          name === 'artworks'
            ? {
                get: (id: string) => {
                  const req: { result?: T; onsuccess: (() => void) | null } = { onsuccess: null };
                  queueMicrotask(() => {
                    req.result = rows.get(id);
                    req.onsuccess?.();
                  });
                  return req;
                },
                put: (row: T) => rows.set(row.id, row),
              }
            : { put: noop, delete: noop },
      };
    },
  } as unknown as IDBDatabase;
  return { rows, db };
}
