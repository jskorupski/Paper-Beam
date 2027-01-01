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
