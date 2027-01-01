import { describe, expect, it } from 'vitest';
import { EDGE_SOFTNESS_TOOLS } from '../../src/core/brush-math';
import { MAX_BACKING_STORE_BYTES, WET_TILE_SIZE } from '../../src/core/constants';
import { disposeAdvancedBrushCaches, getSoftRadialSprite } from '../../src/render/advanced-brushes';
import { disposeReusableDabScratch, renderBrushDab } from '../../src/render/brush-renderer';
import {
  disposePaperTextureCaches,
  getPaperEmbossPattern,
  getPaperTileCanvas,
  getTintedChalkToothPattern,
  getTintedCrayonToothPattern,
  getWatercolorGranulationPattern,
} from '../../src/render/paper-textures';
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
    scale: () => undefined,
    fill: () => undefined,
    stroke: () => undefined,
    arc: () => undefined,
    ellipse: () => undefined,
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
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'round',
    ...extra,
  } as unknown as CanvasRenderingContext2D;
}

interface TrackedMockCanvas {
  width: number;
  height: number;
  getContext: () => CanvasRenderingContext2D;
  ctx: CanvasRenderingContext2D;
}

function installTrackedDocument(
  onZero?: (c: TrackedMockCanvas) => void,
  ctxFactory: () => CanvasRenderingContext2D = () => makeMock2dContext()
): { restore: () => void; created: TrackedMockCanvas[] } {
  const prevDoc = globalThis.document;
  const created: TrackedMockCanvas[] = [];
  globalThis.document = {
    createElement: () => {
      let w = 128;
      let h = 128;
      const ctx = ctxFactory();
      const canvas: TrackedMockCanvas = {
        ctx,
        get width() {
          return w;
        },
        set width(v: number) {
          w = v;
          if (v === 0) onZero?.(canvas);
        },
        get height() {
          return h;
        },
        set height(v: number) {
          h = v;
        },
        getContext: () => ctx,
      };
      created.push(canvas);
      return canvas;
    },
  } as unknown as Document;
  return {
    created,
    restore: () => {
      globalThis.document = prevDoc;
    },
  };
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

  it('enforces WetTilePool 96 MB cap, pressure eviction, warm reserve (96<->32), retainTiles commit, and multi-finger rollback', () => {
    let zeroedCount = 0;
    const env = installTrackedDocument(() => {
      zeroedCount += 1;
    });
    const tileBytes = WET_TILE_SIZE * WET_TILE_SIZE * 4;
    let externalBytes = MAX_BACKING_STORE_BYTES - tileBytes;
    let pressureCalls = 0;
    let allowPressureRelief = true;
    const pool = new WetTilePool(
      () => externalBytes,
      () => {
        pressureCalls += 1;
        if (allowPressureRelief) {
          externalBytes -= tileBytes;
        }
      }
    );

    try {
      // Tile 1 fits directly; tile 2 triggers onMemoryPressure and succeeds once external bytes drop
      const twoTiles = pool.touchBounds(1, 0, 0, 200, 10, 512, 512);
      expect(twoTiles).toHaveLength(2);
      expect(pressureCalls).toBe(1);
      expect(externalBytes + pool.getBackingStoreBytes()).toBeLessThanOrEqual(MAX_BACKING_STORE_BYTES);

      // When pressure callback cannot free enough memory, borrowTile() returns null cleanly
      allowPressureRelief = false;
      const capped = pool.touchBounds(1, 0, 0, 400, 10, 512, 512);
      expect(capped).toHaveLength(2);
      expect(pressureCalls).toBeGreaterThanOrEqual(2);
      expect(pool.getAllocatedTileCount()).toBe(2);
      pool.rollbackStroke(1);

      // Warm reserve toggles 96 <-> 32 and zeroes excess free canvases immediately
      externalBytes = 0;
      pool.setSymmetryWarmReserve(true);
      const wide = pool.touchBounds(2, 0, 0, 1599, 1199, 1600, 1200);
      expect(wide.length).toBeGreaterThan(96);
      zeroedCount = 0;
      pool.rollbackStroke(2);
      expect(pool.getInUseTileCount()).toBe(0);
      expect(pool.getAllocatedTileCount()).toBe(96);
      expect(zeroedCount).toBe(wide.length - 96);

      zeroedCount = 0;
      pool.setSymmetryWarmReserve(false);
      expect(pool.getAllocatedTileCount()).toBe(32);
      expect(zeroedCount).toBe(64);

      // Multi-finger isolation + real commitStroke(..., retainTiles) with clipMask filtering
      const f1 = pool.touchBounds(10, 0, 0, 200, 10, 512, 512); // tx=0 and tx=1
      const f2 = pool.touchBounds(20, 260, 0, 300, 10, 512, 512); // tx=2
      expect(f1).toHaveLength(2);
      expect(f2).toHaveLength(1);
      pool.rollbackStroke(20);
      expect(pool.getStrokeTiles(20)).toHaveLength(0);
      expect(pool.getStrokeTiles(10)).toHaveLength(2);

      const draws: Array<{ op: string; alpha: number; dx: number; dy: number }> = [];
      const targetCtx = makeMock2dContext({
        drawImage: function (
          this: { globalCompositeOperation: string; globalAlpha: number },
          _src: unknown,
          dx: number,
          dy: number
        ) {
          draws.push({ op: this.globalCompositeOperation, alpha: this.globalAlpha, dx, dy });
        },
      });
      const clipOnlyTile0 = {
        canvas: env.created[0] as unknown as HTMLCanvasElement,
        offsetX: 0,
        offsetY: 0,
        width: 100,
        height: 100,
      };
      // Pass 1: retainTiles=true skips non-intersecting tx=1 tile while keeping session live
      pool.commitStroke(10, targetCtx, 'multiply', 0.45, clipOnlyTile0, true);
      expect(draws).toEqual([{ op: 'multiply', alpha: 0.45, dx: 0, dy: 0 }]);
      expect(pool.getInUseTileCount()).toBe(2);

      // Pass 2: retainTiles=false commits both retained tiles and releases the session
      pool.commitStroke(10, targetCtx, 'source-over', 0.72, null, false);
      expect(draws).toHaveLength(3);
      expect(draws[1].op).toBe('source-over');
      expect(draws[1].alpha).toBe(0.72);
      expect(pool.getInUseTileCount()).toBe(0);
    } finally {
      pool.disposeAll();
      env.restore();
    }
  });

  it('skips rim FBOs and neighbor invalidation for softEdge watercolor, handles 96-entry overflow, and masks wash+rim', () => {
    let zeroedCount = 0;
    const env = installTrackedDocument(() => {
      zeroedCount += 1;
    });
    const pool = new WetTilePool();
    try {
      // 1. softEdge: true skips neighbor queries, rim draws, and neighbor-version invalidation
      pool.beginStroke(31);
      const softEntries = pool.touchBounds(31, 0, 0, 64, 64, 512, 512);
      softEntries[0].version = 1;
      let neighborQueries = 0;
      let neighborVer = 1;
      const targetDraws: Array<{ op: string; alpha: number }> = [];
      const targetCtx = makeMock2dContext({
        drawImage: function (this: { globalCompositeOperation: string; globalAlpha: number }) {
          targetDraws.push({ op: this.globalCompositeOperation, alpha: this.globalAlpha });
        },
      });

      compositeWatercolorTiles({
        tiles: softEntries,
        getNeighborCanvas: () => {
          neighborQueries += 1;
          return null;
        },
        targetCtx,
        compositeOp: 'multiply',
        opacity: 1,
        softEdge: true,
        strokeCacheId: 31,
        getNeighborVersion: () => neighborVer,
      });
      expect(neighborQueries).toBe(0);
      expect(targetDraws).toHaveLength(2); // multiply glaze + soft wash only (no 3rd rim draw)

      // Neighbor version bump must NOT invalidate a cached softEdge tile
      neighborVer = 99;
      const countBefore = env.created.length;
      compositeWatercolorTiles({
        tiles: softEntries,
        getNeighborCanvas: () => {
          neighborQueries += 1;
          return null;
        },
        targetCtx,
        compositeOp: 'multiply',
        opacity: 1,
        softEdge: true,
        strokeCacheId: 31,
        getNeighborVersion: () => neighborVer,
      });
      expect(neighborQueries).toBe(0);
      expect(env.created.length).toBe(countBefore);
      clearWatercolorStrokeCache(31);
      pool.rollbackStroke(31);

      // 2. 96-entry cached pair pool overflow renders all 100 tiles and trims excess on clear
      pool.beginStroke(32);
      const grid100 = pool.touchBounds(32, 0, 0, 1279, 1279, 1280, 1280);
      expect(grid100).toHaveLength(100);
      for (const e of grid100) e.version = 1;
      let overflowNeighborQueries = 0;
      let totalDraws = 0;
      const gridTarget = makeMock2dContext({
        drawImage: () => {
          totalDraws += 1;
        },
      });
      compositeWatercolorTiles({
        tiles: grid100,
        getNeighborCanvas: () => {
          overflowNeighborQueries += 1;
          return null;
        },
        targetCtx: gridTarget,
        compositeOp: 'multiply',
        opacity: 1,
        strokeCacheId: 32,
        getNeighborVersion: (tx, ty) => pool.getStrokeTile(32, tx, ty)?.version ?? -1,
      });
      expect(totalDraws).toBe(300); // 100 tiles * (multiply + wash + rim)
      expect(overflowNeighborQueries).toBe(400);

      // Second pass hits cache for the first 96 tiles; only 4 overflow transient tiles re-query neighbors
      overflowNeighborQueries = 0;
      totalDraws = 0;
      compositeWatercolorTiles({
        tiles: grid100,
        getNeighborCanvas: () => {
          overflowNeighborQueries += 1;
          return null;
        },
        targetCtx: gridTarget,
        compositeOp: 'multiply',
        opacity: 1,
        strokeCacheId: 32,
        getNeighborVersion: (tx, ty) => pool.getStrokeTile(32, tx, ty)?.version ?? -1,
      });
      expect(totalDraws).toBe(300);
      expect(overflowNeighborQueries).toBe(16);

      zeroedCount = 0;
      clearWatercolorStrokeCache(32);
      // 96 cached pairs - 24 warm reserve = 72 pairs * 2 canvases = 144 canvases zeroed
      expect(zeroedCount).toBe(144);
      pool.rollbackStroke(32);

      // 3. clipMask masks wash + rim when intersecting and skips draw completely when disjoint
      pool.beginStroke(33);
      const maskedTiles = pool.touchBounds(33, 0, 0, 64, 64, 512, 512);
      maskedTiles[0].version = 1;
      const clipCanvas = env.created[0] as unknown as HTMLCanvasElement;
      const clipOps: string[] = [];
      let clipDraws = 0;
      for (const c of env.created) {
        const origDraw = c.ctx.drawImage;
        c.ctx.drawImage = function (
          this: { globalCompositeOperation: string },
          src: unknown,
          ...rest: unknown[]
        ) {
          if (src === clipCanvas) clipOps.push(this.globalCompositeOperation);
          return (origDraw as (...args: unknown[]) => void).apply(this, [src, ...rest]);
        };
      }
      const clipTarget = makeMock2dContext({
        drawImage: () => {
          clipDraws += 1;
        },
      });
      compositeWatercolorTiles({
        tiles: maskedTiles,
        getNeighborCanvas: () => null,
        targetCtx: clipTarget,
        compositeOp: 'multiply',
        opacity: 1,
        clipMask: { canvas: clipCanvas, offsetX: 16, offsetY: 16, width: 64, height: 64 },
      });
      expect(clipDraws).toBe(3); // wash multiply + wash source-over + rim
      expect(clipOps.filter((op) => op === 'destination-in').length).toBeGreaterThanOrEqual(2);

      clipDraws = 0;
      compositeWatercolorTiles({
        tiles: maskedTiles,
        getNeighborCanvas: () => null,
        targetCtx: clipTarget,
        compositeOp: 'multiply',
        opacity: 1,
        clipMask: { canvas: clipCanvas, offsetX: 300, offsetY: 300, width: 64, height: 64 },
      });
      expect(clipDraws).toBe(0);
      pool.rollbackStroke(33);
    } finally {
      disposeWatercolorWorkScratches();
      disposePaperTextureCaches();
      pool.disposeAll();
      env.restore();
    }
  });

  it('routes all 4 EDGE_SOFTNESS_TOOLS through cached soft sprites, evicts 16-entry LRU, and disposes paper textures', () => {
    const env = installTrackedDocument();
    try {
      expect([...EDGE_SOFTNESS_TOOLS]).toEqual(['marker', 'watercolor', 'spray', 'eraser']);
      for (const tool of EDGE_SOFTNESS_TOOLS) {
        let draws = 0;
        let targetGrads = 0;
        const targetCtx = makeMock2dContext({
          drawImage: () => {
            draws += 1;
          },
          createRadialGradient: () => {
            targetGrads += 1;
            return { addColorStop: () => undefined };
          },
        });
        renderBrushDab(
          targetCtx,
          { x: 64, y: 64, p: 0.6, t: 0, a: 0, arcDist: 12, velocityPxPerMs: 0.3 },
          {
            tool,
            color: '#2266CC',
            sizePx: 32,
            opacity: 0.9,
            brushEdge: 'soft',
            slotIndex: 0,
            strokeSeed: 17,
            dabIndex: 2,
          }
        );
        expect(draws).toBe(1);
        expect(targetGrads).toBe(0);
      }

      // getSoftRadialSprite 16-entry LRU zeroes evicted sprite .width = 0 and promotes touched hits
      disposeAdvancedBrushCaches();
      const sprites: HTMLCanvasElement[] = [];
      for (let i = 0; i < 16; i++) {
        const hex = `#${i.toString(16).padStart(2, '0')}2040`;
        const sp = getSoftRadialSprite('marker', hex);
        expect(sp).not.toBeNull();
        if (sp) sprites.push(sp);
      }
      // Touch index 0 so index 1 becomes the LRU oldest
      expect(getSoftRadialSprite('marker', '#002040')).toBe(sprites[0]);
      const sp17 = getSoftRadialSprite('marker', '#FF2040');
      expect(sp17).not.toBeNull();
      expect(sprites[1].width).toBe(0);
      expect(sprites[1].height).toBe(0);
      expect(sprites[0].width).toBe(128);

      // Paper-texture caches + 16-entry tinted tooth LRU + full disposePaperTextureCaches()
      const toothCtx = makeMock2dContext();
      const warmA = getPaperTileCanvas('warm_ivory');
      const midnight = getPaperTileCanvas('starry_midnight');
      expect(warmA.width).toBe(256);
      expect(midnight.width).toBe(256);
      expect(getPaperEmbossPattern(toothCtx)).not.toBeNull();
      expect(getWatercolorGranulationPattern(toothCtx)).not.toBeNull();
      for (let i = 0; i < 17; i++) {
        expect(getTintedCrayonToothPattern(toothCtx, i * 10, 40, 80)).not.toBeNull();
      }
      expect(getTintedChalkToothPattern(toothCtx, 250, 240, 230)).not.toBeNull();
      expect(env.created.some((c) => c.width === 0)).toBe(true);

      disposePaperTextureCaches();
      expect(warmA.width).toBe(0);
      expect(warmA.height).toBe(0);
      expect(midnight.width).toBe(0);
      const warmB = getPaperTileCanvas('warm_ivory');
      expect(warmB).not.toBe(warmA);
      expect(warmB.width).toBe(256);
    } finally {
      disposeReusableDabScratch();
      disposeAdvancedBrushCaches();
      disposePaperTextureCaches();
      env.restore();
    }
  });
});
