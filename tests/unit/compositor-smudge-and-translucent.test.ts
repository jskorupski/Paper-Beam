import { describe, expect, it } from 'vitest';
import { computeDabGeometry, getMarkerGlazePasses } from '../../src/core/brush-math';
import { MAX_ACTIVE_RIPPLES, MAX_BACKING_STORE_BYTES, WET_TILE_SIZE } from '../../src/core/constants';
import { hexToRgba } from '../../src/core/prng';
import { quantizePoint } from '../../src/core/spline';
import type { FillCommand, StudioCommand } from '../../src/core/types';
import { renderAdvancedBrushDab } from '../../src/render/advanced-brushes';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { ColoringLayerController, type RegionClipMask } from '../../src/render/coloring-layer-controller';
import { compositeDisplayFrame } from '../../src/render/display-compositor';
import { disposeAllTransientRenderCaches } from '../../src/render/layer-ops';
import { ReplayPlayer } from '../../src/render/replay-player';
import {
  cloneSmudgeSlotToPreview,
  disposeSmudgeCaches,
  renderSmudgeDab,
  resetSmudgeCache,
  type SmudgeDabOptions,
} from '../../src/render/smudge-brush';
import { DirtyRectTracker } from '../../src/render/stack-dirty-rect';
import { performStackResetBlank, type StackInternalState } from '../../src/render/stack-host-builders';
import {
  type StackMutationCtx,
  stackClearActiveWithUndo,
  stackRunTileUndoOrRedoWithCtx,
} from '../../src/render/stack-undo-wrappers';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import { type ActiveStrokeState, renderLiveStrokePreview } from '../../src/render/stroke-executor';
import { TileUndoManager } from '../../src/render/tile-undo';
import {
  getWatercolorTailTilePoolSize,
  IDLE_TAIL_TILE_POOL_CAP,
} from '../../src/render/watercolor-compositor';
import { WetTilePool } from '../../src/render/wet-tile-pool';

type Rgba = [number, number, number, number];
type Grad = { r0: number; x1: number; y1: number; r1: number; addColorStop: () => void };
const NOOP = () => undefined;
const cl = (v: number, lo = 0, hi = 255) => Math.max(lo, Math.min(hi, v));
const parseRgba = (s: string): Rgba =>
  s.trim()[0] === '#'
    ? hexToRgba(s.trim())
    : [0, 0, 0, cl(Math.round(Number(s.split(',')[3]?.replace(')', '') ?? 1) * 255))];
const radAlpha = (g: Grad, px: number, py: number) =>
  Math.round(
    (1 - cl((Math.hypot(px + 0.5 - g.x1, py + 0.5 - g.y1) - g.r0) / Math.max(1, g.r1 - g.r0), 0, 1)) * 255
  );

function blendPx(d: Uint8ClampedArray, i: number, s: Rgba, op: string): void {
  const [sa, da] = [s[3] / 255, d[i + 3] / 255];
  if (op === 'destination-in' || op === 'destination-out' || op === 'source-in') {
    const outA = op === 'destination-out' ? da * (1 - sa) : da * sa;
    if (outA <= 0) d.fill(0, i, i + 4);
    else {
      if (op === 'source-in') d.set(s.slice(0, 3), i);
      d[i + 3] = Math.round(outA * 255);
    }
    return;
  }
  const outA = sa + da * (1 - sa);
  if (sa <= 0 || outA <= 0) return;
  for (let c = 0; c < 3; c++) {
    const sc = op === 'multiply' && da > 0 ? Math.round((s[c] * d[i + c]) / 255) : s[c];
    d[i + c] = Math.round((sc * sa + d[i + c] * da * (1 - sa)) / outA);
  }
  d[i + 3] = Math.round(outA * 255);
}

const mkG = (...a: number[]): Grad => ({ r0: a[2], x1: a[3], y1: a[4], r1: a[5], addColorStop: NOOP });
const mkImg = (width: number, height: number, src?: Uint8ClampedArray) => ({
  width,
  height,
  data: src ? new Uint8ClampedArray(src) : new Uint8ClampedArray(width * height * 4),
});

function pxC(initW = 0, initH = initW, logOnly = false) {
  let [w, h] = [initW, initH];
  let data = logOnly ? new Uint8ClampedArray(0) : new Uint8ClampedArray(w * h * 4);
  let m = [1, 0, 0, 1, 0, 0];
  const st: Array<[number[], unknown, unknown, unknown]> = [];
  const drawLog: Array<{ op: GlobalCompositeOperation; alpha: number; src: unknown }> = [];
  const arcLog: Array<{ x: number; y: number }> = [];
  const mv = (x: number, y: number) => [m[0] * x + m[2] * y, m[1] * x + m[3] * y];
  const mul = (n: number[]) => {
    const [p, q, r] = [mv(n[0], n[1]), mv(n[2], n[3]), mv(n[4], n[5])];
    m = [...p, ...q, r[0] + m[4], r[1] + m[5]];
  };
  const rz = (nw: number, nh: number) => {
    [w, h] = [Math.max(0, Math.floor(nw)), Math.max(0, Math.floor(nh))];
    if (!logOnly) data = new Uint8ClampedArray(w * h * 4);
  };
  const cObj = {
    width: w,
    height: h,
    data,
    drawLog,
    arcLog,
    ctx: null as unknown as CanvasRenderingContext2D,
    setAttribute: NOOP,
    style: { setProperty: NOOP },
    getContext: () => cObj.ctx,
  };
  Object.defineProperties(cObj, {
    width: { get: () => w, set: (v: number) => rz(v, h) },
    height: { get: () => h, set: (v: number) => rz(w, v) },
    data: { get: () => data },
  });
  const t: Record<string, unknown> = {
    canvas: cObj,
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    fillStyle: '#000',
    createPattern: () => null,
    arc: (x: number, y: number) => arcLog.push({ x, y }),
    save: () => st.push([[...m], t.globalCompositeOperation, t.globalAlpha, t.fillStyle]),
    restore: () => {
      const s = st.pop();
      if (s) [m, t.globalCompositeOperation, t.globalAlpha, t.fillStyle] = s;
    },
    setTransform: (...a: number[]) => {
      m = a;
    },
    translate: (x: number, y: number) => mul([1, 0, 0, 1, x, y]),
    scale: (x: number, y: number) => mul([x, 0, 0, y, 0, 0]),
    rotate: (r: number) => mul([Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]),
    createRadialGradient: mkG,
    createImageData: (iw: number, ih: number) => mkImg(iw, ih),
    getImageData: (_x: number, _y: number, gw: number, gh: number) =>
      mkImg(gw, gh, logOnly ? undefined : data),
    putImageData: (img: ImageData) => {
      if (!logOnly) data.set(img.data);
    },
    clearRect(x: number, y: number, rw: number, rh: number) {
      if (logOnly) return;
      const [x0, x1] = [cl(Math.floor(x), 0, w), cl(Math.ceil(x + rw), 0, w)];
      for (let py = cl(Math.floor(y), 0, h); py < cl(Math.ceil(y + rh), 0, h); py++)
        data.fill(0, (py * w + x0) * 4, (py * w + x1) * 4);
    },
    fillRect(x: number, y: number, rw: number, rh: number) {
      if (logOnly) return;
      const fs = t.fillStyle as Grad | string;
      const isG = typeof fs === 'object' && fs !== null;
      const solid: Rgba = isG ? [0, 0, 0, 255] : parseRgba(String(fs));
      const [alpha, op] = [t.globalAlpha as number, String(t.globalCompositeOperation)];
      const [x0, x1] = [cl(Math.floor(x * m[0] + m[4]), 0, w), cl(Math.ceil((x + rw) * m[0] + m[4]), 0, w)];
      const [y0, y1] = [cl(Math.floor(y * m[3] + m[5]), 0, h), cl(Math.ceil((y + rh) * m[3] + m[5]), 0, h)];
      for (let py = y0; py < y1; py++)
        for (let px = x0; px < x1; px++) {
          const sa = isG ? radAlpha(fs, px, py) : solid[3];
          blendPx(data, (py * w + px) * 4, [solid[0], solid[1], solid[2], Math.round(sa * alpha)], op);
        }
    },
    drawImage(src: Px, ...a: number[]) {
      const [op, alpha] = [t.globalCompositeOperation as GlobalCompositeOperation, t.globalAlpha as number];
      drawLog.push({ op, alpha, src });
      if (logOnly || !src.data || src.width <= 0 || src.height <= 0) return;
      const [sx, sy, sw, sh] = a.length === 8 ? [a[0], a[1], a[2], a[3]] : [0, 0, src.width, src.height];
      const [dx, dy] = a.length === 8 ? [a[4], a[5]] : [a[0] ?? 0, a[1] ?? 0];
      const [dw, dh] =
        a.length === 8 ? [a[6], a[7]] : a.length === 4 ? [a[2], a[3]] : [src.width, src.height];
      const det = m[0] * m[3] - m[1] * m[2];
      if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0 || Math.abs(det) < 1e-9) return;
      const [iA, iB, iC, iD] = [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det];
      const xs = [dx, dx + dw].flatMap((cx) => [dy, dy + dh].map((cy) => m[0] * cx + m[2] * cy + m[4]));
      const ys = [dx, dx + dw].flatMap((cx) => [dy, dy + dh].map((cy) => m[1] * cx + m[3] * cy + m[5]));
      const [x0, x1] = [cl(Math.floor(Math.min(...xs)), 0, w), cl(Math.ceil(Math.max(...xs)), 0, w)];
      const [y0, y1] = [cl(Math.floor(Math.min(...ys)), 0, h), cl(Math.ceil(Math.max(...ys)), 0, h)];
      for (let py = y0; py < y1; py++)
        for (let px = x0; px < x1; px++) {
          const [ux, uy] = [px + 0.5 - m[4], py + 0.5 - m[5]];
          const [lx, ly] = [iA * ux + iC * uy, iB * ux + iD * uy];
          if (lx < dx || lx >= dx + dw || ly < dy || ly >= dy + dh) continue;
          const [sX, sY] = [Math.floor(sx + ((lx - dx) / dw) * sw), Math.floor(sy + ((ly - dy) / dh) * sh)];
          if (sX < 0 || sX >= src.width || sY < 0 || sY >= src.height) continue;
          const sp = (sY * src.width + sX) * 4;
          const sa = Math.round(src.data[sp + 3] * alpha);
          if (sa > 0 || op !== 'source-over')
            blendPx(data, (py * w + px) * 4, [src.data[sp], src.data[sp + 1], src.data[sp + 2], sa], op);
        }
    },
  };
  cObj.ctx = new Proxy(t, {
    get: (o, k) => (k in o ? o[k as string] : NOOP),
  }) as unknown as CanvasRenderingContext2D;
  return cObj;
}
type Px = ReturnType<typeof pxC>;

const asEl = (c: Px) => c as unknown as HTMLCanvasElement;
const rg = (c: Px, x: number, y: number): Rgba =>
  Array.from(c.data.subarray((y * c.width + x) * 4, (y * c.width + x) * 4 + 4)) as Rgba;
const pb = (c: Px, x: number, y: number, bw: number, bh: number, fillStyle: string) => {
  c.ctx.save();
  Object.assign(c.ctx, { globalCompositeOperation: 'source-over', globalAlpha: 1, fillStyle });
  c.ctx.fillRect(x, y, bw, bh);
  c.ctx.restore();
};
function withDoc<T>(fn: (created: Px[]) => T, logOnly = false): T {
  const [prevDoc, created] = [globalThis.document, [] as Px[]];
  const createElement = () => {
    const c = pxC(0, 0, logOnly);
    created.push(c);
    return c;
  };
  globalThis.document = { createElement } as unknown as Document;
  try {
    return fn(created);
  } finally {
    disposeAllTransientRenderCaches();
    globalThis.document = prevDoc;
  }
}

type CompIn = Parameters<typeof compositeDisplayFrame>[0];
const COMP_BASE = JSON.parse(
  '{"activePaper":"starry_midnight","zoom":1,"panX":0,"panY":0,"selectedStickerId":null,"symmetryMode":"none","fastPreview":true,"previewClipTileCtx":null,"previewClipTileCanvas":null,"lineArtCanvas":null}'
);
function makeComp(d: Px, layer: Px, w: number, ov: Partial<CompIn> = {}): CompIn {
  const a = { ctx: d.ctx, logicalWidth: w, logicalHeight: w, layers: [asEl(layer)], layerVisible: [true] };
  const b = { activeStrokes: new Map(), wetPool: new WetTilePool(), stickers: new StickerLayerManager() };
  return { ...COMP_BASE, ...a, ...b, ripples: [], ...ov } as CompIn;
}

const STROKE_BASE = JSON.parse(
  '{"pointerId":1,"slotIndex":0,"layerIndex":0,"tool":"crayon","subMode":"rainbow","color":"#EE3233","sizePx":24,"opacity":1,"seed":42,"symmetry":"none","symmetryCenter":{"x":40,"y":40},"committedSegIdx":0,"carry":0,"arcDist":0,"dabIndex":0,"isWet":false,"lockedRegionId":0,"clipMask":null}'
);
const makeStroke = (ov: Partial<ActiveStrokeState> = {}): ActiveStrokeState => ({
  ...STROKE_BASE,
  points: [quantizePoint(10, 10, 0.5, 0, 0, 0), quantizePoint(40, 40, 0.5, 0, 0, 16)],
  ...ov,
});

type SmOpts = Partial<SmudgeDabOptions> & { strokeSeed: number; dabIndex: number };
const smDab = (dst: Px, scr: Px, x: number, y: number, r: number, o: SmOpts) => {
  const dab = { x, y, p: 0.5, t: 0, a: 0, arcDist: o.dabIndex * 10, velocityPxPerMs: 0.1 };
  const getScr = () => ({ canvas: asEl(scr), ctx: scr.ctx });
  renderSmudgeDab(dst.ctx, dab, x, y, r, { opacity: 1, ...o }, 0, 0, getScr);
};

describe('starry_midnight L2 #EAE3D2 per-registry tint cache', () => {
  it('isolates tint caches across registries, invalidates on lineArtVersion, disposes leak-free, and falls back on OOM', () => {
    withDoc((created) => {
      const [CREAM, PAPER, INK]: Rgba[] = [
        [0xea, 0xe3, 0xd2, 255],
        [0xfc, 0xf9, 0xf2, 255],
        [0x2b, 0x24, 0x1d, 255],
      ];
      const [regA, regB] = [new CanvasSurfaceRegistry(), new CanvasSurfaceRegistry()];
      const [laA, laB, layer, dispA, dispB] = [pxC(48), pxC(48), pxC(48), pxC(48), pxC(48)];
      pb(laA, 8, 8, 4, 4, '#2B241D');
      pb(laB, 28, 28, 4, 4, '#2B241D');
      const comp = (d: Px, registry: CanvasSurfaceRegistry, la: Px, lineArtVersion: number) =>
        compositeDisplayFrame(makeComp(d, layer, 48, { registry, lineArtCanvas: asEl(la), lineArtVersion }));

      comp(dispA, regA, laA, 1);
      comp(dispB, regB, laB, 1);
      expect([rg(dispA, 9, 9), rg(dispA, 29, 29)]).toEqual([CREAM, PAPER]);
      expect([rg(dispB, 29, 29), rg(dispB, 9, 9)]).toEqual([CREAM, PAPER]);

      const [tintA, tintB] = created.filter((c) => c.width === 48 && c.height === 48);
      disposeAllTransientRenderCaches(regA);
      expect([regA.getSurfaceCount(), regA.getOwnBytes(), tintA.width, tintA.height]).toEqual([0, 0, 0, 0]);
      expect([regB.getSurfaceCount(), tintB.width]).toEqual([1, 48]);
      comp(dispB, regB, laB, 1);
      expect(created.filter((c) => c.width === 48 && c.height === 48)).toHaveLength(1);

      // In-place lineArt mutation (crisp refresh) hits cache at v1, regenerates #EAE3D2 on v2
      pb(laB, 6, 36, 4, 4, '#2B241D');
      comp(dispB, regB, laB, 1);
      expect(rg(dispB, 7, 37)).toEqual(PAPER);
      comp(dispB, regB, laB, 2);
      expect(rg(dispB, 7, 37)).toEqual(CREAM);
      disposeAllTransientRenderCaches(regB);
      expect([tintB.width, regB.getSurfaceCount()]).toEqual([0, 0]);

      // OOM registry throws inside allocateCanvas -> try/catch falls back gracefully to untinted ink
      const oomReg = new CanvasSurfaceRegistry();
      oomReg.setExternalBytesProvider(() => MAX_BACKING_STORE_BYTES);
      expect(() => comp(dispA, oomReg, laA, 3)).not.toThrow();
      expect([oomReg.getSurfaceCount(), rg(dispA, 9, 9)]).toEqual([0, INK]);
    });
  });
});

describe('display-compositor needsScratch routing & null scratch safety', () => {
  it('routes scaled dry tails, smudge tails, and styled layers through scratch, and never draws destination-out to display when scratch is null', () => {
    withDoc(() => {
      const [layer, disp, scratch] = [pxC(64), pxC(64), pxC(64)];
      pb(layer, 0, 0, 64, 64, '#275DAD');
      const [clipTile, wetPool] = [pxC(WET_TILE_SIZE), new WetTilePool()];
      const hasOut = (c: Px) => c.drawLog.some((e) => e.op === 'destination-out');
      let queries = 0;
      const run = (ov: Partial<CompIn>, allow = true) => {
        queries = 0;
        disp.drawLog.length = 0;
        scratch.drawLog.length = 0;
        const getPreviewScratch = () => {
          queries += 1;
          return allow ? { canvas: asEl(scratch), ctx: scratch.ctx } : null;
        };
        const s0 = { activePaper: 'warm_ivory' as const, layerOpacity: [1], wetPool, getPreviewScratch };
        const s1 = { previewClipTileCtx: clipTile.ctx, previewClipTileCanvas: asEl(clipTile) };
        const baseOv: Partial<CompIn> = { ...s0, ...s1, layerBlendMode: ['normal'], ...ov };
        compositeDisplayFrame(makeComp(disp, layer, 64, baseOv));
        return queries;
      };
      const sm = (ov: Partial<ActiveStrokeState>) => new Map([[ov.pointerId ?? 1, makeStroke(ov)]]);
      const dryTail = sm({ tool: 'crayon', isWet: false, committedSegIdx: 0 });

      expect(run({ activeStrokes: dryTail, zoom: 1 })).toBe(0);
      expect(run({ activeStrokes: dryTail, zoom: 1.5 })).toBe(1);
      expect(run({ activeStrokes: sm({ tool: 'smudge', committedSegIdx: 0 }) })).toBe(1);
      expect(run({ activeStrokes: sm({ tool: 'smudge', committedSegIdx: 1 }) })).toBe(0);
      expect(run({ activeStrokes: sm({ committedSegIdx: 1 }), layerOpacity: [0.6] })).toBe(1);
      const shape = JSON.parse(
        '{"kind":"shape","id":1,"layerIndex":0,"shapeKind":"circle","cx":32,"cy":32,"rx":12,"ry":12,"rotationRad":0,"color":"#EE3233","styleMode":"fill","strokeWidth":4}'
      );
      expect(run({ layerBlendMode: ['multiply'], transientShapePreview: shape })).toBe(1);
      expect(run({ layerOpacity: [0.6] })).toBe(0);

      // Null scratch fallback NEVER draws destination-out onto the { alpha: false } display canvas
      wetPool.beginStroke(9);
      const wt = wetPool.touchBounds(9, 10, 10, 40, 40, 64, 64)[0].tile.canvas as unknown as Px;
      pb(wt, 10, 10, 30, 30, '#000');
      const eraserMap = sm({ pointerId: 9, tool: 'eraser', isWet: true, committedSegIdx: 0 });
      expect(run({ activeStrokes: eraserMap }, false)).toBe(1);
      expect([hasOut(disp), rg(disp, 20, 20)[3]]).toEqual([false, 255]);
      run({ activeStrokes: eraserMap }, true);
      expect([hasOut(scratch), hasOut(disp)]).toEqual([true, false]);
      wetPool.disposeAll();
    });
  });
});

describe('stroke-preview tailTilePool single-pass reuse & 2-pass marker chunking', () => {
  it('reuses a single preview tile for 1-pass wet tails and chunks 2-pass marker tails within IDLE_TAIL_TILE_POOL_CAP', () => {
    withDoc(() => {
      const [target, clipTile] = [pxC(3840, 128, true), pxC(WET_TILE_SIZE, WET_TILE_SIZE, true)];
      const wetPool = new WetTilePool();
      const pts = [quantizePoint(20, 64, 0.5, 0, 0, 0), quantizePoint(3820, 64, 0.5, 0, 0, 50)];
      const preview = (pointerId: number, color: string) => {
        target.drawLog.length = 0;
        const so = { pointerId, tool: 'marker' as const, color, sizePx: 48, isWet: true };
        const stroke = makeStroke({ ...so, points: pts });
        const p0 = { ctx: target.ctx, wetPool, previewClipTileCtx: clipTile.ctx, logicalWidth: 3840 };
        renderLiveStrokePreview({ ...p0, previewClipTileCanvas: asEl(clipTile), logicalHeight: 128, stroke });
      };

      expect(getMarkerGlazePasses('#FFFFFF', 1)).toHaveLength(1);
      preview(10, '#FFFFFF');
      expect([target.drawLog.length, getWatercolorTailTilePoolSize()]).toEqual([30, 0]);
      expect(target.drawLog.every((d) => d.src === clipTile && d.op === 'source-over')).toBe(true);

      expect(getMarkerGlazePasses('#EE3233', 1)).toHaveLength(2);
      preview(11, '#EE3233');
      const ops = target.drawLog.map((d) => d.op);
      expect([getWatercolorTailTilePoolSize(), ops.length]).toEqual([IDLE_TAIL_TILE_POOL_CAP, 60]);
      expect(ops.slice(0, 24).every((o) => o === 'multiply')).toBe(true);
      expect(ops.slice(24, 48).every((o) => o === 'source-over')).toBe(true);
      expect(ops.slice(48, 54).every((o) => o === 'multiply')).toBe(true);
      expect(ops.slice(54, 60).every((o) => o === 'source-over')).toBe(true);
    }, true);
  });
});

describe('Real pixel-buffer Smudge engine (smudge-brush.ts)', () => {
  it('maintains concentric (48,48) pickup center invariance and resets pickup across Undo, Clear, and New', () => {
    withDoc(() => {
      const [scratch, canvas, layer] = [pxC(96), pxC(160, 120), pxC(128)];
      pb(canvas, 58, 58, 5, 5, '#FF0000');

      smDab(canvas, scratch, 60, 60, 10, { strokeSeed: 501, dabIndex: 0 });
      smDab(canvas, scratch, 100, 60, 36, { strokeSeed: 501, dabIndex: 2, prevX: 60, prevY: 60 });
      expect([rg(canvas, 100, 60)[0], rg(canvas, 100, 60)[1], rg(canvas, 74, 34)[3]]).toEqual([255, 0, 0]);
      expect(rg(canvas, 100, 60)[3]).toBeGreaterThan(80);

      const adv = (x: number, y: number, p: number, dabIndex: number, prevX?: number, prevY?: number) => {
        const dab = { x, y, p, t: 0, a: 0, arcDist: dabIndex * 18, velocityPxPerMs: 0.1 };
        const opts = { tool: 'smudge' as const, color: '#000', sizePx: 64, opacity: 1, strokeSeed: 502 };
        renderAdvancedBrushDab(canvas.ctx, dab, { ...opts, dabIndex, prevX, prevY });
      };
      adv(60, 60, 0.95, 0);
      adv(100, 96, 0.15, 2, 60, 60);
      expect([rg(canvas, 100, 96)[0], rg(canvas, 100, 96)[3] > 80]).toEqual([255, true]);

      const loadRed = (seed: number) => {
        layer.ctx.clearRect(0, 0, 128, 128);
        pb(layer, 30, 30, 12, 12, '#FF0000');
        smDab(layer, scratch, 36, 36, 14, { strokeSeed: seed, dabIndex: 0 });
        layer.ctx.clearRect(0, 0, 128, 128);
      };
      const blankA = (seed: number) => {
        smDab(layer, scratch, 80, 80, 14, { strokeSeed: seed, dabIndex: 2, prevX: 60, prevY: 80 });
        return rg(layer, 80, 80)[3];
      };

      loadRed(601);
      resetSmudgeCache();
      expect(blankA(601)).toBe(0);

      const [registry, tileUndo] = [new CanvasSurfaceRegistry(), new TileUndoManager()];
      const [coloring, stickers, wetPool] = [
        new ColoringLayerController(),
        new StickerLayerManager(),
        new WetTilePool(),
      ];
      const scene = JSON.parse(
        '{"paperId":"warm_ivory","coloringPageId":null,"coloringPlacement":null,"lineArtVisible":true,"activeLayerIndex":0,"layers":[{"visible":true,"opacity":1,"blendMode":"normal"}],"stickers":[],"layerHasPixels":[true]}'
      );
      const history = { allocateCommandId: () => 1, pushCommand: NOOP };
      const opsHost = { layerCtxs: [layer.ctx], activeLayerIndex: 0, logicalWidth: 128, logicalHeight: 128 };
      const fBase = JSON.parse(
        '{"layerVisible":[true],"layerOpacity":[1],"layerBlendMode":["normal"],"layerHasPixels":[true],"ripples":[],"logicalWidth":128,"logicalHeight":128}'
      );
      const f1 = { tileUndo, activeStrokeUndo: new Map(), dirtyTracker: new DirtyRectTracker(), coloring };
      const f2 = { stickers, registry, layers: [layer], layerCtxs: [layer.ctx], activeStrokes: new Map() };
      const f3 = { wetPool, captureSceneSnapshot: () => ({ ...scene }), getActiveLayerIndex: () => 0 };
      const f4 = {
        getCurrentTier: () => 'studio',
        getLogicalSize: () => ({ width: 128, height: 128 }),
        getOpsHost: () => ({ ...opsHost, stickers, history }),
      };
      const fields: Record<string, unknown> = { ...fBase, ...f1, ...f2, ...f3, ...f4 };
      const mutCtx = new Proxy(fields, {
        get: (o, k) => (k in o ? o[k as string] : NOOP),
      }) as unknown as StackMutationCtx;

      loadRed(602);
      stackClearActiveWithUndo(mutCtx, 'studio');
      expect(blankA(602)).toBe(0);
      loadRed(603);
      expect(stackRunTileUndoOrRedoWithCtx(mutCtx, 'undo')).toBe(true);
      layer.ctx.clearRect(0, 0, 128, 128);
      expect(blankA(603)).toBe(0);
      loadRed(604);
      performStackResetBlank(fields as unknown as StackInternalState);
      expect(blankA(604)).toBe(0);
    });
  });

  it('enforces 24-slot LRU reuse/eviction, No Spill masked pickup, and isolated live tail preview', () => {
    withDoc((created) => {
      disposeSmudgeCaches();
      const scratch = pxC(96);
      const [srcRed, srcGreen, srcBlue, blank] = [pxC(64), pxC(64), pxC(64), pxC(64)];
      pb(srcRed, 16, 16, 32, 32, '#FF0000');
      pb(srcGreen, 16, 16, 32, 32, '#00CC00');
      pb(srcBlue, 16, 16, 32, 32, '#0000FF');

      smDab(srcRed, scratch, 32, 32, 12, { strokeSeed: 1, dabIndex: 0 });
      smDab(srcGreen, scratch, 32, 32, 12, { strokeSeed: 2, dabIndex: 0 });
      for (let s = 3; s <= 24; s++) smDab(srcBlue, scratch, 32, 32, 12, { strokeSeed: s, dabIndex: 0 });
      const slotsAt24 = created.filter((c) => c.width === 96 && c.height === 96).length;

      const probe = (seed: number) => {
        blank.ctx.clearRect(0, 0, 64, 64);
        smDab(blank, scratch, 32, 32, 12, { strokeSeed: seed, dabIndex: 2, prevX: 20, prevY: 32 });
        return rg(blank, 32, 32);
      };
      expect(probe(1)[0]).toBe(255);
      smDab(srcBlue, scratch, 32, 32, 12, { strokeSeed: 25, dabIndex: 0 });
      expect(created.filter((c) => c.width === 96 && c.height === 96)).toHaveLength(slotsAt24);
      expect([probe(1)[0], probe(2)[3]]).toEqual([255, 0]);

      // No Spill masked pickup (x >= 50) blocks red (x < 50); unmasked pulls red
      const split = pxC(120);
      pb(split, 0, 0, 50, 120, '#FF0000');
      pb(split, 50, 0, 70, 120, '#0000FF');
      const maskC = pxC(70, 120);
      pb(maskC, 0, 0, 70, 120, '#FFFFFF');
      const mb = { offsetX: 50, offsetY: 0, width: 70, height: 120, bytes: 33600 };
      const clipMask: RegionClipMask = { canvas: asEl(maskC), ...mb };
      const dragSplit = (strokeSeed: number, clip: RegionClipMask | null) => {
        const out = pxC(120);
        const sb = { strokeSeed, sourceLayerCtx: split.ctx, clipMask: clip };
        smDab(out, scratch, 54, 60, 24, { ...sb, dabIndex: 0 });
        const s2 = { dabIndex: 2, prevX: 54, prevY: 60, maskOutputToClip: clip !== null };
        smDab(out, scratch, 80, 60, 24, { ...sb, ...s2 });
        return out;
      };
      const masked = dragSplit(701, clipMask);
      expect([rg(masked, 64, 60)[0], rg(masked, 80, 60)[0], rg(masked, 80, 60)[2]]).toEqual([0, 0, 255]);
      expect(rg(dragSplit(702, null), 64, 60)[0]).toBe(255);

      // Live tail preview clones committed slot and never mutates committed red pickup after crossing green
      const [prevSrc, prevOut, commitCheck] = [pxC(128), pxC(128), pxC(128)];
      pb(prevSrc, 16, 48, 24, 24, '#FF0000');
      pb(prevSrc, 72, 48, 36, 24, '#00FF00');
      smDab(prevSrc, scratch, 28, 60, 14, { strokeSeed: 777, dabIndex: 0 });
      expect(cloneSmudgeSlotToPreview(777)).toBe(true);
      const qp = (x: number, t: number) => quantizePoint(x, 60, 0.5, 0, 0, t);
      const to = { tool: 'smudge' as const, seed: 777, sizePx: 28, dabIndex: 1, prevX: 28, prevY: 60 };
      const tail = makeStroke({ ...to, points: [qp(28, 0), qp(88, 16), qp(108, 32)] });
      const lp = { ctx: prevOut.ctx, wetPool: new WetTilePool(), previewClipTileCtx: null };
      const lp2 = { previewClipTileCanvas: null, sourceLayerCtx: prevSrc.ctx, logicalWidth: 128 };
      renderLiveStrokePreview({ ...lp, ...lp2, logicalHeight: 128, stroke: tail });
      expect(rg(prevOut, 88, 60)[3]).toBeGreaterThan(0);

      smDab(commitCheck, scratch, 64, 64, 14, { strokeSeed: 777, dabIndex: 2, prevX: 44, prevY: 64 });
      const c64 = rg(commitCheck, 64, 64);
      expect([c64[0], c64[1], c64[3] > 80]).toEqual([255, 0, true]);
    });
  });
});

describe('Watercolor smooth slow-swell near 0.500 & ReplayPlayer ripple bounds', () => {
  it('ramps watercolor slow-swell continuously across 0.500 with zero step discontinuity', () => {
    const rAt = (p: number, v = 0.05) => computeDabGeometry('watercolor', 40, 1, p, 0, 0, v).radiusX;
    expect(Math.abs(rAt(0.5) - rAt(0.499))).toBeLessThan(0.2);
    expect(Math.abs(rAt(0.501) - rAt(0.5))).toBeLessThan(0.2);
    expect(rAt(0.5)).toBeGreaterThan(rAt(0.5, 1.0) * 1.18);
    expect(rAt(0.4, 0.05)).toBeCloseTo(rAt(0.4, 1.0), 6);
    expect(rAt(0.6, 0.05)).toBeCloseTo(rAt(0.6, 1.0), 6);
    for (let i = 1; i <= 40; i++)
      expect(Math.abs(rAt(0.4 + i * 0.005) - rAt(0.4 + (i - 1) * 0.005))).toBeLessThan(0.5);
  });

  it('caps ReplayPlayer active ripples at MAX_ACTIVE_RIPPLES (4) and clears ripples on seek, pause, and finish', async () => {
    const g = globalThis as Record<string, unknown>;
    const keys =
      'document window HTMLDialogElement HTMLElement requestAnimationFrame cancelAnimationFrame'.split(' ');
    const saved = Object.fromEntries(keys.map((k) => [k, g[k]]));
    const origNow = performance.now.bind(performance);
    let [vNow, rafSeq] = [1000, 1];
    const [rafQ, canvases] = [new Map<number, FrameRequestCallback>(), [] as Px[]];
    const rect = () => ({ left: 0, top: 0, width: 400, height: 300 });
    class FakeEl {
      dataset: Record<string, string> = {};
      style = { setProperty: NOOP };
      classList = { toggle: () => false };
    }
    const elProto = {
      addEventListener: NOOP,
      setAttribute: NOOP,
      appendChild: NOOP,
      querySelector: () => null,
    };
    Object.assign(FakeEl.prototype, elProto, { getBoundingClientRect: rect });
    class FakeDialog extends FakeEl {
      open = false;
      showModal() {
        this.open = true;
      }
      close() {
        this.open = false;
      }
    }
    const [dialog, card, shell] = [new FakeDialog(), new FakeEl(), new FakeEl()];
    const byId: Record<string, unknown> = { 'replay-dialog': dialog, 'replay-dialog-card': card };
    byId['app-shell'] = shell;
    const createElement = (tag: string) => {
      if (tag !== 'canvas') return new FakeEl();
      const c = pxC();
      canvases.push(c);
      return c;
    };
    const rAF = (cb: FrameRequestCallback) => {
      const id = rafSeq++;
      rafQ.set(id, cb);
      return id;
    };
    const win = { innerWidth: 800, innerHeight: 600, addEventListener: NOOP, removeEventListener: NOOP };
    const getElementById = (id: string) => byId[id] ?? null;
    const doc = { body: shell, createElementNS: () => new FakeEl(), getElementById, createElement };
    const cAF = (id: number) => rafQ.delete(id);
    Object.assign(g, { HTMLElement: FakeEl, HTMLDialogElement: FakeDialog, requestAnimationFrame: rAF });
    Object.assign(g, { cancelAnimationFrame: cAF, window: win, document: doc });
    performance.now = () => vNow;
    const flush = async (ms: number) => {
      vNow += ms;
      const entries = [...rafQ.entries()];
      rafQ.clear();
      for (const [, cb] of entries) cb(vNow);
      await Promise.resolve();
      await Promise.resolve();
    };

    try {
      const player = new ReplayPlayer({ onTapFeedback: NOOP });
      expect(canvases).toHaveLength(0);
      const fb = { kind: 'fill' as const, layerIndex: 0, y: 12, glitter: false, stayInsideLines: false };
      const mkF = (i: number): FillCommand => ({
        ...fb,
        id: i + 1,
        x: 4 + i * 3,
        color: i % 2 ? '#00AEEF' : '#EE3233',
        seed: i + 1,
      });
      const fills = Array.from({ length: 7 }, (_, i) => mkF(i));
      const mkP = (id: number): StudioCommand => ({ kind: 'set_paper', id, paperId: 'warm_ivory' });
      const cmds: StudioCommand[] = [...fills, ...Array.from({ length: 193 }, (_, i) => mkP(100 + i))];
      const ro = { speed: 4 as const, autoPlay: true };
      const openR = (artworkId: string, commands: StudioCommand[]) =>
        player.open({ artworkId, seed: 1, commands }, { width: 32, height: 32 }, ro);

      await openR('rip-1', cmds);
      const disp = canvases[0];
      disp.arcLog.length = 0;
      await flush(95);
      expect(disp.arcLog).toHaveLength(MAX_ACTIVE_RIPPLES);
      disp.arcLog.length = 0;
      await flush(70);
      expect(disp.arcLog.map((a) => a.x)).toEqual([13, 16, 19, 22]);

      disp.arcLog.length = 0;
      await player.seekToCommand(player.getProgress().cursor);
      expect(disp.arcLog).toHaveLength(0);
      await player.seekToCommand(0);
      disp.arcLog.length = 0;
      await player.seekToCommand(6);
      expect(disp.arcLog).toHaveLength(0);

      await openR('rip-2', cmds);
      await flush(95);
      disp.arcLog.length = 0;
      player.pause();
      expect(disp.arcLog).toHaveLength(0);

      await openR('rip-3', fills.slice(0, 2));
      for (let t = 0; t < 10 && player.getProgress().playing; t++) {
        disp.arcLog.length = 0;
        await flush(60);
      }
      const p = player.getProgress();
      expect([p.playing, p.cursor, disp.arcLog.length]).toEqual([false, 2, 0]);
      player.close();
    } finally {
      performance.now = origNow;
      for (const k of keys)
        if (saved[k] === undefined) delete g[k];
        else g[k] = saved[k];
      disposeAllTransientRenderCaches();
    }
  });
});
