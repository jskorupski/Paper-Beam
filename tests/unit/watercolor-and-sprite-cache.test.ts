import { describe, expect, it } from 'vitest';
import { disposeReusableDabScratch, renderBrushDab } from '../../src/render/brush-renderer';
import { stampStrokeDab } from '../../src/render/stroke-executor';
import {
  clearWatercolorStrokeCache,
  compositeWatercolorTiles,
  disposeWatercolorWorkScratches,
} from '../../src/render/watercolor-compositor';
import { WetTilePool } from '../../src/render/wet-tile-pool';

function makeMock2dContext(extra: Record<string, unknown> = {}): CanvasRenderingContext2D {
  return {
    save: () => undefined,
    restore: () => undefined,
    setTransform: () => undefined,
    translate: () => undefined,
    rotate: () => undefined,
    fill: () => undefined,
    beginPath: () => undefined,
    moveTo: () => undefined,
    lineTo: () => undefined,
    quadraticCurveTo: () => undefined,
    roundRect: () => undefined,
    closePath: () => undefined,
    clearRect: () => undefined,
    fillRect: () => undefined,
    drawImage: () => undefined,
    createPattern: () => ({}),
    createRadialGradient: () => ({ addColorStop: () => undefined }),
    createImageData: (w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
      width: w,
      height: h,
    }),
    putImageData: () => undefined,
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    fillStyle: '#000',
    ...extra,
  } as unknown as CanvasRenderingContext2D;
}

describe('Pre-Rotated Brush Sprites & Versioned Watercolor Tile Cache', () => {
  it('stamps pre-rotated Marker and Watercolor sprites axis-aligned without save/rotate overhead', () => {
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: () => ({
        width: 128,
        height: 128,
        getContext: () => makeMock2dContext(),
      }),
    } as unknown as Document;

    let saveCalls = 0;
    let rotateCalls = 0;
    let drawImageCalls = 0;
    const targetCtx = makeMock2dContext({
      save: () => {
        saveCalls += 1;
      },
      rotate: () => {
        rotateCalls += 1;
      },
      drawImage: () => {
        drawImageCalls += 1;
      },
    });

    try {
      renderBrushDab(
        targetCtx,
        { x: 64, y: 64, p: 0.5, t: 0, a: 0, arcDist: 10, velocityPxPerMs: 0.5 },
        {
          tool: 'marker',
          color: '#EE3233',
          sizePx: 28,
          opacity: 1,
          slotIndex: 0,
          strokeSeed: 42,
          dabIndex: 1,
        }
      );
      expect(drawImageCalls).toBe(1);
      expect(saveCalls).toBe(0);
      expect(rotateCalls).toBe(0);

      renderBrushDab(
        targetCtx,
        { x: 64, y: 64, p: 0.5, t: 0, a: 0, arcDist: 20, velocityPxPerMs: 0.5 },
        {
          tool: 'watercolor',
          color: '#00AEEF',
          sizePx: 32,
          opacity: 0.8,
          slotIndex: 0,
          strokeSeed: 42,
          dabIndex: 5,
        }
      );
      expect(drawImageCalls).toBe(2);
      expect(saveCalls).toBe(0);
      expect(rotateCalls).toBe(0);
    } finally {
      disposeReusableDabScratch();
      globalThis.document = prevDoc;
    }
  });

  it('reuses versioned Watercolor wash/rim tile cache and invalidates cleanly on version change or cancel', () => {
    const prevDoc = globalThis.document;
    let createdCount = 0;
    const disposedZeroed = { count: 0 };
    const makeCanvas = () => {
      const c = {
        _w: 128,
        _h: 128,
        get width() {
          return this._w;
        },
        set width(v: number) {
          this._w = v;
          if (v === 0) disposedZeroed.count += 1;
        },
        get height() {
          return this._h;
        },
        set height(v: number) {
          this._h = v;
        },
        getContext: () => makeMock2dContext(),
      };
      createdCount += 1;
      return c;
    };
    globalThis.document = { createElement: makeCanvas } as unknown as Document;

    let neighborQueries = 0;
    const pool = new WetTilePool();
    pool.beginStroke(7);
    const tileCtx = makeMock2dContext();
    const targetCtx = makeMock2dContext();

    try {
      const entries = pool.touchBounds(7, 10, 10, 40, 40, 256, 256);
      expect(entries).toHaveLength(1);
      stampStrokeDab({
        layerCtx: tileCtx,
        wetPool: pool,
        poolStrokeId: 7,
        tool: 'watercolor',
        subMode: 'rainbow',
        color: '#00A86B',
        sizePx: 24,
        opacity: 1,
        slotIndex: 0,
        seed: 9,
        dabIndex: 0,
        dab: { x: 25, y: 25, p: 0.5, t: 0, a: 0, arcDist: 0, velocityPxPerMs: 0.2 },
        isWet: true,
        hasClipMask: false,
        logicalWidth: 256,
        logicalHeight: 256,
      });
      expect(entries[0].version).toBeGreaterThan(0);

      compositeWatercolorTiles({
        tiles: entries,
        getNeighborCanvas: () => {
          neighborQueries += 1;
          return null;
        },
        targetCtx,
        compositeOp: 'multiply',
        opacity: 1,
        strokeCacheId: 7,
        getNeighborVersion: (tx, ty) => pool.getStrokeTile(7, tx, ty)?.version ?? -1,
      });
      expect(neighborQueries).toBe(4);

      compositeWatercolorTiles({
        tiles: entries,
        getNeighborCanvas: () => {
          neighborQueries += 1;
          return null;
        },
        targetCtx,
        compositeOp: 'multiply',
        opacity: 1,
        strokeCacheId: 7,
        getNeighborVersion: (tx, ty) => pool.getStrokeTile(7, tx, ty)?.version ?? -1,
      });
      expect(neighborQueries).toBe(4);

      entries[0].version += 1;
      compositeWatercolorTiles({
        tiles: entries,
        getNeighborCanvas: () => {
          neighborQueries += 1;
          return null;
        },
        targetCtx,
        compositeOp: 'multiply',
        opacity: 1,
        strokeCacheId: 7,
        getNeighborVersion: (tx, ty) => pool.getStrokeTile(7, tx, ty)?.version ?? -1,
      });
      expect(neighborQueries).toBe(8);

      clearWatercolorStrokeCache(7);
      pool.rollbackStroke(7);
      expect(createdCount).toBeGreaterThan(0);
    } finally {
      disposeReusableDabScratch();
      disposeWatercolorWorkScratches();
      pool.disposeAll();
      globalThis.document = prevDoc;
      expect(disposedZeroed.count).toBeGreaterThan(0);
    }
  });
});
