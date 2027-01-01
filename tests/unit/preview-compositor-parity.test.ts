import { describe, expect, it } from 'vitest';
import { sampleDisplayColorOp } from '../../src/render/camera-viewport-ops';
import { compositeDisplayFrame } from '../../src/render/display-compositor';
import { disposePaperTextureCaches } from '../../src/render/paper-textures';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import type { ActiveStrokeState } from '../../src/render/stroke-executor';
import { renderLiveStrokePreview } from '../../src/render/stroke-preview';
import type { WetTilePool } from '../../src/render/wet-tile-pool';

describe('Live Stroke Preview, Eyedropper & Display Compositor Parity', () => {
  it('does not mutate active stroke prevCopies during dry or wet live tail preview', () => {
    const noop = () => undefined;
    const fakeCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      save: noop,
      restore: noop,
      setTransform: noop,
      clearRect: noop,
      translate: noop,
      rotate: noop,
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      quadraticCurveTo: noop,
      roundRect: noop,
      closePath: noop,
      arc: noop,
      ellipse: noop,
      fill: noop,
      stroke: noop,
      drawImage: noop,
    } as unknown as CanvasRenderingContext2D;
    const fakePool = {
      getStrokeTileMap: () => new Map(),
    } as unknown as WetTilePool;

    const pts = [
      { x: 100, y: 100, p: 0.5, t: 0, a: 0, dt: 0 },
      { x: 160, y: 120, p: 0.5, t: 0, a: 0, dt: 16 },
    ];
    for (const isWet of [false, true]) {
      const prevCopies = new Map<number, { x: number; y: number }>([
        [0, { x: 100, y: 100 }],
        [1, { x: 220, y: 100 }],
      ]);
      const stroke: ActiveStrokeState = {
        pointerId: 1,
        slotIndex: 0,
        layerIndex: 0,
        tool: isWet ? 'marker' : 'rainbow_glitter',
        subMode: 'rainbow',
        color: '#EE3233',
        sizePx: 26,
        opacity: 1,
        seed: 7126,
        symmetry: 'mirror_x',
        symmetryCenter: { x: 160, y: 100 },
        points: pts,
        committedSegIdx: 0,
        carry: 0,
        arcDist: 0,
        dabIndex: 1,
        prevX: 100,
        prevY: 100,
        prevCopies,
        isWet,
        lockedRegionId: 0,
        clipMask: null,
      };
      renderLiveStrokePreview({
        ctx: fakeCtx,
        stroke,
        wetPool: fakePool,
        previewClipTileCtx: isWet ? fakeCtx : null,
        previewClipTileCanvas: isWet ? ({} as HTMLCanvasElement) : null,
        logicalWidth: 320,
        logicalHeight: 200,
      });
      expect(stroke.prevCopies?.get(0)).toEqual({ x: 100, y: 100 });
      expect(stroke.prevCopies?.get(1)).toEqual({ x: 220, y: 100 });
    }
  });

  it('samples exact non-origin (px, py) pixel via sampleDisplayColorOp and honors showLineArt', () => {
    const prevDoc = globalThis.document;
    const width = 40;
    const height = 40;
    const layerPixels = new Uint8ClampedArray(width * height * 4);
    const linePixels = new Uint8ClampedArray(width * height * 4);
    // Paint cobalt (#275DAD) at (25, 18) and dark outline (#2B241D) on top at (25, 18)
    const idx = (18 * width + 25) * 4;
    layerPixels.set([0x27, 0x5d, 0xad, 255], idx);
    linePixels.set([0x2b, 0x24, 0x1d, 255], idx);
    // Paint red (#EE3233) at (0, 0) to detect origin-clamping regression
    layerPixels.set([0xee, 0x32, 0x33, 255], 0);

    const layerCanvas = { width, height, _rgba: layerPixels } as unknown as HTMLCanvasElement;
    const lineCanvas = { width, height, _rgba: linePixels } as unknown as HTMLCanvasElement;

    globalThis.document = {
      createElement: () => {
        let cw = 1;
        let ch = 1;
        let rgba = new Uint8ClampedArray(4);
        let tx = 0;
        let ty = 0;
        const ctx = {
          fillStyle: '#FCF9F2',
          globalCompositeOperation: 'source-over',
          globalAlpha: 1,
          save: () => undefined,
          restore: () => undefined,
          setTransform: (_a: number, _b: number, _c: number, _d: number, e: number, f: number) => {
            tx = e;
            ty = f;
          },
          translate: (dx: number, dy: number) => {
            tx += dx;
            ty += dy;
          },
          createPattern: () => null,
          createImageData: (w: number, h: number) => ({
            width: w,
            height: h,
            data: new Uint8ClampedArray(w * h * 4),
          }),
          putImageData: () => undefined,
          fillRect: (x: number, y: number, w: number, h: number) => {
            const dx0 = Math.round(x + tx);
            const dy0 = Math.round(y + ty);
            if (
              dx0 <= 0 &&
              dy0 <= 0 &&
              dx0 + w > 0 &&
              dy0 + h > 0 &&
              ctx.globalCompositeOperation === 'source-over'
            ) {
              rgba.set([252, 249, 242, 255], 0);
            }
          },
          drawImage: (
            src: { width: number; height: number; _rgba?: Uint8ClampedArray },
            sx: number,
            sy: number,
            sw: number,
            sh: number,
            dx: number,
            dy: number
          ) => {
            if (!src._rgba) return;
            const outX = Math.round(dx + tx);
            const outY = Math.round(dy + ty);
            if (outX !== 0 || outY !== 0 || sw !== 1 || sh !== 1) return;
            const si = (sy * src.width + sx) * 4;
            if ((src._rgba[si + 3] ?? 0) > 0) {
              rgba.set(src._rgba.subarray(si, si + 4), 0);
            }
          },
          getImageData: () => ({ width: cw, height: ch, data: rgba }),
        };
        return {
          get width() {
            return cw;
          },
          set width(v: number) {
            cw = v;
            rgba = new Uint8ClampedArray(Math.max(1, cw * ch * 4));
          },
          get height() {
            return ch;
          },
          set height(v: number) {
            ch = v;
            rgba = new Uint8ClampedArray(Math.max(1, cw * ch * 4));
          },
          getContext: () => ctx,
        };
      },
    } as unknown as Document;

    try {
      const base = {
        logicalWidth: width,
        logicalHeight: height,
        activePaper: 'warm_ivory' as const,
        zoom: 1,
        panX: 0,
        panY: 0,
        layers: [layerCanvas],
        layerVisible: [true],
        layerOpacity: [1],
        layerBlendMode: ['normal' as const],
        activeStrokes: new Map<number, ActiveStrokeState>(),
        wetPool: {} as WetTilePool,
        previewClipTileCtx: null,
        previewClipTileCanvas: null,
        lineArtCanvas: lineCanvas,
        stickers: new StickerLayerManager(),
        selectedStickerId: null,
        symmetryMode: 'none' as const,
        ripples: [],
      };
      // With showLineArt: false, samples underlying cobalt layer at (25, 18) instead of (0, 0) red or ink
      expect(sampleDisplayColorOp({ ...base, showLineArt: false }, null, 25, 18, width, height)).toBe(
        '#275DAD'
      );
      // With showLineArt: true, samples visible L2 ink at (25, 18)
      expect(sampleDisplayColorOp({ ...base, showLineArt: true }, null, 25, 18, width, height)).toBe(
        '#2B241D'
      );
    } finally {
      disposePaperTextureCaches();
      globalThis.document = prevDoc;
    }
  });

  it('composites transientShapePreview at active layer z-order, opacity, and blend mode', () => {
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: () => ({
        width: 256,
        height: 256,
        getContext: () => ({
          createImageData: (w: number, h: number) => ({
            width: w,
            height: h,
            data: new Uint8ClampedArray(w * h * 4),
          }),
          putImageData: () => undefined,
          fillRect: () => undefined,
        }),
      }),
    } as unknown as Document;
    try {
      const events: string[] = [];
      const makeLayer = (tag: string) => ({ tag, width: 100, height: 100 }) as unknown as HTMLCanvasElement;
      const l0 = makeLayer('L0');
      const l1 = makeLayer('L1');
      let curAlpha = 1;
      let curOp = 'source-over';
      const stack: Array<{ a: number; op: string }> = [];
      const ctx = {
        canvas: { width: 100, height: 100 },
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        get globalAlpha() {
          return curAlpha;
        },
        set globalAlpha(v: number) {
          curAlpha = v;
        },
        get globalCompositeOperation() {
          return curOp;
        },
        set globalCompositeOperation(v: string) {
          curOp = v;
        },
        save: () => stack.push({ a: curAlpha, op: curOp }),
        restore: () => {
          const s = stack.pop();
          if (s) {
            curAlpha = s.a;
            curOp = s.op;
          }
        },
        setTransform: () => undefined,
        translate: () => undefined,
        rotate: () => undefined,
        scale: () => undefined,
        createPattern: () => null,
        fillRect: () => undefined,
        strokeRect: () => events.push('guide-box'),
        setLineDash: () => undefined,
        beginPath: () => undefined,
        ellipse: () => undefined,
        arc: () => undefined,
        fill: () => events.push(`shape:${curOp}:${curAlpha.toFixed(2)}`),
        stroke: () => undefined,
        drawImage: (src: { tag?: string }) => {
          if (src?.tag) events.push(`layer:${src.tag}:${curOp}:${curAlpha.toFixed(2)}`);
        },
      } as unknown as CanvasRenderingContext2D;

      compositeDisplayFrame({
        ctx,
        logicalWidth: 100,
        logicalHeight: 100,
        activePaper: 'warm_ivory',
        zoom: 1,
        panX: 0,
        panY: 0,
        layers: [l0, l1],
        layerVisible: [true, true],
        layerOpacity: [0.4, 1],
        layerBlendMode: ['multiply', 'normal'],
        activeStrokes: new Map(),
        wetPool: {} as WetTilePool,
        previewClipTileCtx: null,
        previewClipTileCanvas: null,
        lineArtCanvas: null,
        stickers: new StickerLayerManager(),
        selectedStickerId: null,
        symmetryMode: 'none',
        ripples: [],
        includeTransientOverlays: true,
        transientShapePreview: {
          kind: 'shape',
          id: 0,
          layerIndex: 0,
          shapeKind: 'circle',
          cx: 50,
          cy: 50,
          rx: 20,
          ry: 20,
          rotationRad: 0,
          color: '#EE3233',
          styleMode: 'fill',
          strokeWidth: 4,
        },
      });
      const l0Idx = events.indexOf('layer:L0:multiply:0.40');
      const shapeIdx = events.indexOf('shape:multiply:0.40');
      const l1Idx = events.indexOf('layer:L1:source-over:1.00');
      const guideIdx = events.indexOf('guide-box');
      expect(l0Idx).toBeGreaterThanOrEqual(0);
      expect(shapeIdx).toBeGreaterThan(l0Idx);
      expect(l1Idx).toBeGreaterThan(shapeIdx);
      expect(guideIdx).toBeGreaterThan(l1Idx);
    } finally {
      disposePaperTextureCaches();
      globalThis.document = prevDoc;
    }
  });

  it('skips outer inset border stroke on partial dirty clips and clips non-inset sub-threshold mat gaps', () => {
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: () => ({
        width: 256,
        height: 256,
        getContext: () => ({
          fillStyle: '',
          fillRect: () => undefined,
          createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: () => undefined,
        }),
      }),
    } as unknown as Document;

    try {
      const fills: string[] = [];
      const strokes: string[] = [];
      const clips: string[] = [];
      const noop = () => undefined;
      const ctx = {
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        save: noop,
        restore: noop,
        setTransform: noop,
        translate: noop,
        rotate: noop,
        scale: noop,
        createPattern: () => null,
        rect: (x: number, y: number, w: number, h: number) =>
          clips.push(`rect:${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)}`),
        roundRect: () => clips.push('roundRect'),
        clip: () => clips.push('clip'),
        fillRect: () => fills.push(String(ctx.fillStyle)),
        strokeRect: noop,
        setLineDash: noop,
        beginPath: noop,
        ellipse: noop,
        arc: noop,
        fill: noop,
        stroke: () => strokes.push(String(ctx.strokeStyle)),
        drawImage: noop,
      } as unknown as CanvasRenderingContext2D;

      const baseInput = {
        ctx,
        logicalWidth: 1200,
        logicalHeight: 1600,
        displayWidth: 412,
        displayHeight: 760,
        matBgColor: '#3B342E',
        isDarkTheme: true,
        displayScale: 1,
        activePaper: 'warm_ivory' as const,
        zoom: 1,
        panX: 0,
        panY: 0,
        layers: [{ width: 1200, height: 1600 } as HTMLCanvasElement],
        layerVisible: [true],
        activeStrokes: new Map(),
        wetPool: {} as WetTilePool,
        previewClipTileCtx: null,
        previewClipTileCanvas: null,
        lineArtCanvas: null,
        stickers: new StickerLayerManager(),
        selectedStickerId: null,
        symmetryMode: 'none' as const,
        ripples: [],
      };

      const insetPartial = compositeDisplayFrame({
        ...baseInput,
        dirtyLogicalRect: { minX: 0, minY: 0, maxX: 80, maxY: 80 },
        allowPartialClip: true,
      });
      expect(insetPartial.isInset).toBe(true);
      expect(strokes).toEqual([]);

      compositeDisplayFrame(baseInput);
      expect(strokes).toHaveLength(1);

      fills.length = 0;
      clips.length = 0;
      const nonInset = compositeDisplayFrame({ ...baseInput, displayWidth: 412, displayHeight: 542 });
      expect(nonInset.isInset).toBe(false);
      expect(fills[0]).toBe('#3B342E');
      expect(clips.some((c) => c.startsWith('rect:'))).toBe(true);
      expect(clips).toContain('clip');
    } finally {
      disposePaperTextureCaches();
      globalThis.document = prevDoc;
    }
  });
});
