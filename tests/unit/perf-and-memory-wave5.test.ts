import { describe, expect, it } from 'vitest';
import { CURATED_STICKERS } from '../../src/content/starter-stickers';
import { CommandHistory } from '../../src/core/command-log';
import { MAX_STICKERS_PER_SHEET } from '../../src/core/constants';
import { buildRegionIdMap } from '../../src/core/region-mask';
import { compressRgba32, decompressRgba32, disposeRleScratch } from '../../src/core/rle-codec';
import { quantizePoint } from '../../src/core/spline';
import type { CompiledColoringCacheRow, StoredArtworkMeta, StrokeCommand } from '../../src/core/types';
import { renderAdvancedBrushDab } from '../../src/render/advanced-brushes';
import { disposeReusableDabScratch, renderBrushDab } from '../../src/render/brush-renderer';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { computeSobelClosedEdgeMask, extractColoringLineArtRgba } from '../../src/render/coloring-converter';
import { ColoringLayerController } from '../../src/render/coloring-layer-controller';
import { disposePatternWetCaches, getSoftRadialSprite } from '../../src/render/pattern-wet-compositor';
import { ReplayStrokeAnimator } from '../../src/render/replay-stroke-animator';
import {
  releaseShapeTrailBackup,
  stackBeginShapeTrail,
  stackEndShapeTrail,
  stackStampShapeTrailItem,
} from '../../src/render/stack-craft-undo';
import { DirtyRectTracker } from '../../src/render/stack-dirty-rect';
import type { StackMutationCtx } from '../../src/render/stack-undo-wrappers';
import { STICKER_CACHE_ACTIVE_CAP, StickerLayerManager } from '../../src/render/sticker-layer';
import { TileUndoManager } from '../../src/render/tile-undo';
import {
  acquireWatercolorTailTile,
  disposeWatercolorWorkScratches,
  getWatercolorTailTilePoolSize,
  IDLE_TAIL_TILE_POOL_CAP,
  trimWatercolorTailTilePool,
} from '../../src/render/watercolor-compositor';
import { WetTilePool } from '../../src/render/wet-tile-pool';
import { StudioDatabase } from '../../src/storage/studio-db';

interface MockCanvasCounters {
  createdCanvases: number;
  getImageDataCalls: number;
  drawImageCalls: number;
  radialGradientCalls: number;
  restore: () => void;
}

function makeMock2dContext(
  counters: { getImageDataCalls: number; drawImageCalls: number; radialGradientCalls: number },
  fillValue = 0
): CanvasRenderingContext2D {
  return {
    save: () => undefined,
    restore: () => undefined,
    setTransform: () => undefined,
    translate: () => undefined,
    rotate: () => undefined,
    scale: () => undefined,
    beginPath: () => undefined,
    arc: () => undefined,
    ellipse: () => undefined,
    moveTo: () => undefined,
    lineTo: () => undefined,
    quadraticCurveTo: () => undefined,
    roundRect: () => undefined,
    closePath: () => undefined,
    fill: () => undefined,
    stroke: () => undefined,
    clip: () => undefined,
    rect: () => undefined,
    clearRect: () => undefined,
    fillRect: () => undefined,
    strokeRect: () => undefined,
    setLineDash: () => undefined,
    drawImage: () => {
      counters.drawImageCalls += 1;
    },
    createPattern: () => ({}),
    createRadialGradient: () => {
      counters.radialGradientCalls += 1;
      return { addColorStop: () => undefined };
    },
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
    getImageData: (_x: number, _y: number, w: number, h: number) => {
      counters.getImageDataCalls += 1;
      const data = new Uint8ClampedArray(w * h * 4);
      if (fillValue !== 0) data.fill(fillValue);
      return { width: w, height: h, data };
    },
    putImageData: () => undefined,
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'round',
    lineJoin: 'round',
  } as unknown as CanvasRenderingContext2D;
}

function installMockCanvasEnv(fillValue = 0): MockCanvasCounters {
  const prevDoc = globalThis.document;
  const prevPath2D = (globalThis as { Path2D?: unknown }).Path2D;
  const counters = {
    createdCanvases: 0,
    getImageDataCalls: 0,
    drawImageCalls: 0,
    radialGradientCalls: 0,
    restore: () => {
      globalThis.document = prevDoc;
      if (prevPath2D === undefined) {
        delete (globalThis as { Path2D?: unknown }).Path2D;
      } else {
        (globalThis as { Path2D?: unknown }).Path2D = prevPath2D;
      }
    },
  };
  (globalThis as { Path2D?: unknown }).Path2D = class MockPath2D {
    readonly d: string;
    constructor(d = '') {
      this.d = d;
    }
  };
  globalThis.document = {
    createElement: () => {
      counters.createdCanvases += 1;
      const ctx = makeMock2dContext(counters, fillValue);
      return {
        width: 128,
        height: 128,
        getContext: () => ctx,
      };
    },
  } as unknown as Document;
  return counters;
}

function makeFakeIdbForTests() {
  const artworks = new Map<string, StoredArtworkMeta>();
  const coloringCache = new Map<string, CompiledColoringCacheRow>();
  const openedStores: string[][] = [];
  let coloringGetAllCalls = 0;
  let coloringCursorCalls = 0;

  const schedule = (fn: () => void) => {
    queueMicrotask(fn);
  };

  const fakeDb = {
    transaction(storeNames: string | string[], _mode: IDBTransactionMode) {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      openedStores.push(names);
      let pending = 0;
      let txCompleteCb: (() => void) | null = null;
      const track = (work: () => void) => {
        pending += 1;
        schedule(() => {
          work();
          pending -= 1;
          if (pending === 0 && txCompleteCb) {
            const cb = txCompleteCb;
            txCompleteCb = null;
            cb();
          }
        });
      };

      const tx = {
        get oncomplete() {
          return txCompleteCb;
        },
        set oncomplete(cb: (() => void) | null) {
          txCompleteCb = cb;
          if (pending === 0 && cb) {
            schedule(() => {
              if (pending === 0 && txCompleteCb === cb) {
                txCompleteCb = null;
                cb();
              }
            });
          }
        },
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        error: null,
        objectStore(name: string) {
          if (name === 'artworks') {
            return {
              getAll() {
                const req: { result: StoredArtworkMeta[]; onsuccess: (() => void) | null } = {
                  result: [],
                  onsuccess: null,
                };
                track(() => {
                  req.result = Array.from(artworks.values());
                  req.onsuccess?.();
                });
                return req;
              },
            };
          }
          if (name === 'coloring_cache') {
            return {
              put(row: CompiledColoringCacheRow) {
                coloringCache.set(row.pageKey, row);
              },
              delete(key: string) {
                coloringCache.delete(key);
              },
              count() {
                const req: { result: number; onsuccess: (() => void) | null } = {
                  result: 0,
                  onsuccess: null,
                };
                track(() => {
                  req.result = coloringCache.size;
                  req.onsuccess?.();
                });
                return req;
              },
              getAll() {
                coloringGetAllCalls += 1;
                const req: { result: CompiledColoringCacheRow[]; onsuccess: (() => void) | null } = {
                  result: [],
                  onsuccess: null,
                };
                track(() => {
                  req.result = Array.from(coloringCache.values());
                  req.onsuccess?.();
                });
                return req;
              },
              openCursor() {
                coloringCursorCalls += 1;
                const items = Array.from(coloringCache.values());
                let idx = 0;
                const req: {
                  result: { value: CompiledColoringCacheRow; continue: () => void } | null;
                  onsuccess: (() => void) | null;
                } = { result: null, onsuccess: null };
                const step = () => {
                  track(() => {
                    if (idx < items.length) {
                      const val = items[idx++];
                      req.result = { value: val, continue: step };
                    } else {
                      req.result = null;
                    }
                    req.onsuccess?.();
                  });
                };
                step();
                return req;
              },
            };
          }
          throw new Error(`Unexpected objectStore opened: ${name}`);
        },
      };
      return tx;
    },
  } as unknown as IDBDatabase;

  const db = new StudioDatabase();
  (db as unknown as { dbPromise: Promise<IDBDatabase> | null }).dbPromise = Promise.resolve(fakeDb);
  return {
    db,
    artworks,
    coloringCache,
    openedStores,
    getColoringGetAllCalls: () => coloringGetAllCalls,
    getColoringCursorCalls: () => coloringCursorCalls,
  };
}

describe('Wave 5 Performance, 120Hz Rendering & Memory Optimizations', () => {
  it('keeps all 40 distinct stickers resident without LRU thrashing and culls off-region stickers on dirty rects', () => {
    const env = installMockCanvasEnv(255);
    try {
      expect(STICKER_CACHE_ACTIVE_CAP).toBeGreaterThanOrEqual(MAX_STICKERS_PER_SHEET);
      const mgr = new StickerLayerManager();
      const targetCtx = makeMock2dContext(env);

      // Place 40 distinct stickers on one sheet (spaced across 1600x1200)
      for (let i = 0; i < MAX_STICKERS_PER_SHEET; i++) {
        const def = CURATED_STICKERS[i % CURATED_STICKERS.length];
        mgr.addInstance({
          instanceId: `s-${i}`,
          assetId: def.id,
          cx: 120 + (i % 8) * 180,
          cy: 120 + Math.floor(i / 8) * 200,
          scale: 0.5,
          rotationRad: 0.25,
          finish: 'matte',
        });
      }

      // First render warms all 40 sticker sprites
      mgr.renderToContext(targetCtx, null, 1);
      const canvasesAfterWarm = env.createdCanvases;
      expect(mgr.getBackingStoreBytes()).toBeGreaterThan(0);

      // Second full render must hit cache 100% (0 newly allocated canvases — zero LRU thrashing!)
      mgr.renderToContext(targetCtx, null, 1);
      expect(env.createdCanvases).toBe(canvasesAfterWarm);

      // Partial dirty-rect around only sticker s-0 at (120, 120) must cull off-region stickers
      env.drawImageCalls = 0;
      mgr.renderToContext(targetCtx, null, 1, [{ minX: 90, minY: 90, maxX: 150, maxY: 150 }]);
      expect(env.drawImageCalls).toBe(1);

      // Selected sticker is never culled even if outside the stroke dirty clip
      env.drawImageCalls = 0;
      mgr.renderToContext(targetCtx, 's-39', 1, [{ minX: 90, minY: 90, maxX: 150, maxY: 150 }]);
      expect(env.drawImageCalls).toBe(2);
    } finally {
      env.restore();
    }
  });

  it('counts active artworks without opening artwork_thumbnails and evicts compiled coloring cache via cursor fast-path', async () => {
    const mock = makeFakeIdbForTests();
    const emptyBuf = new ArrayBuffer(0);
    for (let i = 0; i < 4; i++) {
      mock.artworks.set(`art-${i}`, {
        id: `art-${i}`,
        createdAt: 1000 + i,
        updatedAt: 1000 + i,
        width: 1600,
        height: 1200,
        layerCount: 1,
        paperId: 'warm_ivory',
        referencedAssetIds: [],
        thumbnailBytes: emptyBuf,
        compositeBytes: emptyBuf,
        commandCursor: 0,
        replayVersion: 2,
        deletedAt: i === 2 ? 9999 : undefined,
      });
    }

    const activeCount = await mock.db.countActiveArtworks();
    expect(activeCount).toBe(3);
    expect(mock.openedStores).toEqual([['artworks']]);

    // Insert 24 coloring cache rows: fast-path count() <= 24 must NEVER open a cursor or call getAll()
    for (let i = 0; i < 24; i++) {
      await mock.db.putCompiledColoringPage({
        pageKey: `page-${i}`,
        width: 1600,
        height: 1200,
        alphaRleBytes: emptyBuf,
        regionIsU16: false,
        regionIdsRleBytes: emptyBuf,
        regions: [],
        lastUsedAt: 1000 + i,
      });
    }
    expect(mock.getColoringGetAllCalls()).toBe(0);
    expect(mock.getColoringCursorCalls()).toBe(0);
    expect(mock.coloringCache.size).toBe(24);

    // 25th row triggers cursor eviction of oldest entry (still 0 getAll calls)
    await mock.db.putCompiledColoringPage({
      pageKey: 'page-24',
      width: 1600,
      height: 1200,
      alphaRleBytes: emptyBuf,
      regionIsU16: false,
      regionIdsRleBytes: emptyBuf,
      regions: [],
      lastUsedAt: 5000,
    });
    expect(mock.getColoringGetAllCalls()).toBe(0);
    expect(mock.getColoringCursorCalls()).toBe(1);
    expect(mock.coloringCache.size).toBe(24);
    expect(mock.coloringCache.has('page-0')).toBe(false);
    expect(mock.coloringCache.has('page-24')).toBe(true);
  });

  it('disposes ColoringLayerController pageCache & customAssets cleanly and tracks ReplayStrokeAnimator symmetry/wet dirty bounds', () => {
    const env = installMockCanvasEnv();
    try {
      const registry = new CanvasSurfaceRegistry();
      const coloring = new ColoringLayerController();
      const map = buildRegionIdMap(new Uint8ClampedArray(64 * 64 * 4), 64, 64);
      const canvas = registry.allocateCanvas('l2-coloring-lines', 64, 64);
      coloring.setCustomColoringLayer('custom-1', canvas, map, registry);
      coloring.registerCustomAsset({
        id: 'custom-1',
        createdAt: 1,
        trayVisible: true,
        width: 64,
        height: 64,
        finish: 'matte',
        rgbaBytes: new ArrayBuffer(0),
      });
      expect(coloring.getPageCacheSize()).toBe(1);
      coloring.dispose(registry);
      expect(coloring.getPageCacheSize()).toBe(0);
      expect(coloring.getActivePageId()).toBeNull();
      expect(coloring.getLineArtCanvas()).toBeNull();

      // ReplayStrokeAnimator tracks full symmetry dirty bounds and clears watercolor cache on commit/dispose
      const wetPool = new WetTilePool();
      const layerCanvas = registry.allocateCanvas('l1-layer-0', 800, 600);
      const layerCtx = layerCanvas.getContext('2d');
      expect(layerCtx).not.toBeNull();
      const animator = new ReplayStrokeAnimator();
      const quadCmd: StrokeCommand = {
        kind: 'stroke',
        id: 1,
        slotIndex: 0,
        tool: 'watercolor',
        subMode: 'rainbow',
        color: '#00AEEF',
        size: 28,
        opacity: 0.75,
        layerIndex: 0,
        seed: 77,
        symmetry: 'quad',
        points: [quantizePoint(100, 100, 0.5, 0, 0, 0), quantizePoint(160, 140, 0.5, 0, 0, 40)],
      };
      animator.begin(
        quadCmd,
        {
          registry,
          logicalWidth: 800,
          logicalHeight: 600,
          layerCtxs: layerCtx ? [layerCtx] : [],
          layerVisible: [true],
          wetPool,
          coloring,
          customPatternTiles: new Map(),
          activeStrokes: new Map(),
        },
        1,
        1
      );
      const step1 = animator.advance(25);
      expect(step1.done).toBe(false);
      expect(step1.dirtyBounds).not.toBeNull();
      // Quad symmetry mirrors x=100 across 400 -> ~700 and y=100 across 300 -> ~500
      expect(step1.dirtyBounds?.minX).toBeLessThan(120);
      expect(step1.dirtyBounds?.maxX).toBeGreaterThan(640);
      expect(step1.dirtyBounds?.maxY).toBeGreaterThan(450);

      const step2 = animator.advance(1000);
      expect(step2.done).toBe(true);
      expect(step2.dirtyBounds?.maxX).toBeGreaterThan(640);
      expect(animator.isActive()).toBe(false);
      wetPool.disposeAll();
      disposeWatercolorWorkScratches();
    } finally {
      disposeReusableDabScratch();
      env.restore();
    }
  });

  it('caches pre-tinted Edge: Soft sprites without per-dab radial gradients and lazy-builds watercolor sprites on demand', () => {
    const env = installMockCanvasEnv();
    try {
      const s1 = getSoftRadialSprite('marker', '#EE3233');
      const s2 = getSoftRadialSprite('marker', '#EE3233');
      expect(s1).not.toBeNull();
      expect(s1).toBe(s2);

      // Verify bounded 16-entry LRU eviction: 20 unique fineliner tints evict s1 + oldest 4 fineliners (width/height = 0)
      const fineliners: Array<HTMLCanvasElement | null> = [];
      for (let i = 0; i < 20; i++) {
        fineliners.push(getSoftRadialSprite('fineliner', `#${(0x100000 + i).toString(16)}`));
      }
      expect(s1?.width).toBe(0);
      expect(s1?.height).toBe(0);
      for (let i = 0; i < 4; i++) expect(fineliners[i]?.width).toBe(0);
      for (let i = 4; i < 20; i++) expect(fineliners[i]?.width).toBe(128);
      // Surviving 16 entries hit cache with 0 allocs; touching #100004 promotes it to MRU so #100005 evicts next
      const beforeHits = env.createdCanvases;
      expect(getSoftRadialSprite('fineliner', '#100004')).toBe(fineliners[4]);
      expect(env.createdCanvases).toBe(beforeHits);
      const s1Rebuilt = getSoftRadialSprite('marker', '#EE3233');
      expect(s1Rebuilt).not.toBeNull();
      expect(s1Rebuilt).not.toBe(s1);
      expect(fineliners[4]?.width).toBe(128);
      expect(fineliners[5]?.width).toBe(0);

      // Soft Marker + Soft Fineliner stamp via drawImage with ZERO per-dab createRadialGradient on targetCtx
      const targetCounters = { getImageDataCalls: 0, drawImageCalls: 0, radialGradientCalls: 0 };
      const targetCtx = makeMock2dContext(targetCounters);
      renderBrushDab(
        targetCtx,
        { x: 100, y: 100, p: 0.5, t: 0, a: 0, arcDist: 8, velocityPxPerMs: 0.4 },
        {
          tool: 'marker',
          color: '#EE3233',
          sizePx: 24,
          opacity: 1,
          brushEdge: 'soft',
          slotIndex: 0,
          strokeSeed: 12,
          dabIndex: 1,
        }
      );
      renderAdvancedBrushDab(
        targetCtx,
        { x: 120, y: 120, p: 0.5, t: 0, a: 0, arcDist: 8, velocityPxPerMs: 0.4 },
        {
          tool: 'fineliner',
          color: '#2B241D',
          sizePx: 8,
          opacity: 1,
          brushEdge: 'soft',
          strokeSeed: 12,
          dabIndex: 2,
        }
      );
      expect(targetCounters.radialGradientCalls).toBe(0);
      expect(targetCounters.drawImageCalls).toBe(2);

      // Lazy watercolor sprite creation: first dab creates <= 4 canvases (not eager 28×2 = 56!)
      disposeReusableDabScratch();
      const beforeWc = env.createdCanvases;
      renderBrushDab(
        targetCtx,
        { x: 80, y: 80, p: 0.5, t: 0, a: 0, arcDist: 5, velocityPxPerMs: 0.3 },
        {
          tool: 'watercolor',
          color: '#123456',
          sizePx: 30,
          opacity: 0.8,
          slotIndex: 0,
          strokeSeed: 99,
          dabIndex: 0,
        }
      );
      expect(env.createdCanvases - beforeWc).toBeLessThanOrEqual(4);

      disposePatternWetCaches();
      disposeReusableDabScratch();
    } finally {
      env.restore();
    }
  });

  it('extracts crisp Sobel outlines via Uint8Array buffers with exact blank/edge parity', () => {
    const w = 48;
    const h = 48;
    const blank = new Uint8ClampedArray(w * h * 4);
    const makeSrcCtx = (buf: Uint8ClampedArray) =>
      ({
        getImageData: () => ({ width: w, height: h, data: buf }),
      }) as unknown as CanvasRenderingContext2D;
    expect(extractColoringLineArtRgba(makeSrcCtx(blank), w, h).linePixelCount).toBe(0);

    // Draw a bright red square in the middle of a transparent sheet
    const drawn = new Uint8ClampedArray(w * h * 4);
    for (let y = 12; y < 36; y++) {
      for (let x = 12; x < 36; x++) {
        const p = (y * w + x) * 4;
        drawn[p] = 238;
        drawn[p + 1] = 50;
        drawn[p + 2] = 51;
        drawn[p + 3] = 255;
      }
    }
    const mask = computeSobelClosedEdgeMask(drawn, w, h);
    // Border pixel at (12, 24) must be detected; interior center (24, 24) & outer corner (2, 2) must stay 0
    expect(mask[24 * w + 12]).toBe(1);
    expect(mask[24 * w + 24]).toBe(0);
    expect(mask[2 * w + 2]).toBe(0);

    const extracted = extractColoringLineArtRgba(makeSrcCtx(drawn), w, h);
    expect(extracted.linePixelCount).toBeGreaterThan(0);
    const edgeIdx = (24 * w + 12) * 4;
    expect(extracted.rgba[edgeIdx]).toBe(43);
    expect(extracted.rgba[edgeIdx + 1]).toBe(36);
    expect(extracted.rgba[edgeIdx + 2]).toBe(29);
    expect(extracted.rgba[edgeIdx + 3]).toBe(255);
  });

  it('defers Shape Trail tile readbacks until end, coalesces renders via markDirty, and preserves Undo/Redo parity', () => {
    const env = installMockCanvasEnv(0);
    try {
      const registry = new CanvasSurfaceRegistry();
      const layerCanvas = registry.allocateCanvas('l1-layer-0', 512, 512);
      const layerCtx = layerCanvas.getContext('2d');
      expect(layerCtx).not.toBeNull();
      const tileUndo = new TileUndoManager();
      const history = new CommandHistory();
      const dirtyTracker = new DirtyRectTracker();
      const layerHasPixels = [true];
      let markDirtyCalls = 0;
      let renderFullCalls = 0;

      const ctx = {
        getOpsHost: () => ({
          registry,
          wetPool: new WetTilePool(),
          history,
          coloring: new ColoringLayerController(),
          stickers: new StickerLayerManager(),
          customPatternTiles: new Map(),
          layers: [layerCanvas],
          layerCtxs: layerCtx ? [layerCtx] : [],
          activeStrokes: new Map(),
          ripples: [],
          activeLayerIndex: 0,
          activePatternId: null,
          baseSeed: 1,
          logicalWidth: 512,
          logicalHeight: 512,
          symmetryMode: 'none',
          currentTier: 'create',
          layerVisible: [true],
          layerHasPixels,
          executeCommand: () => undefined,
        }),
        captureSceneSnapshot: () => ({
          paperId: 'warm_ivory',
          coloringPageId: null,
          coloringPlacement: null,
          lineArtVisible: true,
          activeLayerIndex: 0,
          layers: [{ visible: true, opacity: 1, blendMode: 'normal' }],
          stickers: [],
          layerHasPixels: [...layerHasPixels],
        }),
        tileUndo,
        activeStrokeUndo: new Map(),
        dirtyTracker,
        coloring: new ColoringLayerController(),
        stickers: new StickerLayerManager(),
        registry,
        layers: [layerCanvas],
        layerCtxs: layerCtx ? [layerCtx] : [],
        layerVisible: [true],
        layerOpacity: [1],
        layerBlendMode: ['normal'],
        layerHasPixels,
        activeStrokes: new Map(),
        wetPool: new WetTilePool(),
        ripples: [],
        getActiveLayerIndex: () => 0,
        setActiveLayerIndex: () => undefined,
        getHistory: () => history,
        setActivePaper: () => undefined,
        setInitialPaper: () => undefined,
        setInitialColoringPageId: () => undefined,
        setLineArtVisible: () => undefined,
        resizeArtboard: () => undefined,
        ensureLayerCount: () => undefined,
        syncTier: () => undefined,
        shiftHistoryCursor: (d: number) => history.shiftCursor(d),
        resetHistory: () => history.reset(),
        getCurrentTier: () => 'create',
        getSymmetryMode: () => 'none',
        getLogicalSize: () => ({ width: 512, height: 512 }),
        setSelectedStickerId: () => undefined,
        setDelta: () => undefined,
        finishPixelMutation: () => undefined,
        markDirty: () => {
          markDirtyCalls += 1;
        },
        renderFull: () => {
          renderFullCalls += 1;
        },
      } as unknown as StackMutationCtx;

      const sess = stackBeginShapeTrail(ctx);
      expect(sess.useDeferredBackup).toBe(true);
      expect(sess.dryBackupCanvas).not.toBeNull();
      expect(registry.getTotalBytes()).toBeGreaterThan(512 * 512 * 4);

      env.getImageDataCalls = 0;
      for (let i = 0; i < 6; i++) {
        stackStampShapeTrailItem(ctx, sess, [
          'star',
          80 + i * 50,
          120,
          120 + i * 50,
          160,
          '#EE3233',
          'fill',
          8,
          'create',
        ]);
      }
      // Zero sync GPU getImageData stalls and zero sync full-canvas renders during pointermove
      expect(env.getImageDataCalls).toBe(0);
      expect(markDirtyCalls).toBe(6);
      expect(renderFullCalls).toBe(0);

      const cmds = stackEndShapeTrail(ctx, sess, 'create');
      expect(cmds).toHaveLength(6);
      expect(sess.dryBackupCanvas).toBeNull();
      expect(tileUndo.getUndoDepth()).toBe(1);
      expect(renderFullCalls).toBe(1);
      // Dry backup surface released cleanly back to registry
      expect(registry.getTotalBytes()).toBe(512 * 512 * 4);

      // Verify explicit releaseShapeTrailBackup safely tears down an abandoned session
      const abandoned = stackBeginShapeTrail(ctx);
      expect(abandoned.dryBackupCanvas).not.toBeNull();
      releaseShapeTrailBackup(abandoned, registry);
      expect(abandoned.dryBackupCanvas).toBeNull();
      expect(registry.getTotalBytes()).toBe(512 * 512 * 4);
    } finally {
      env.restore();
    }
  });

  it('bounds idle watercolor tailTilePool on trim and disposes RLE scratch cleanly', () => {
    const env = installMockCanvasEnv();
    try {
      for (let i = 0; i < 40; i++) {
        expect(acquireWatercolorTailTile(i)).not.toBeNull();
      }
      expect(getWatercolorTailTilePoolSize()).toBe(40);
      trimWatercolorTailTilePool(IDLE_TAIL_TILE_POOL_CAP);
      expect(getWatercolorTailTilePoolSize()).toBe(IDLE_TAIL_TILE_POOL_CAP);
      trimWatercolorTailTilePool(0);
      expect(getWatercolorTailTilePoolSize()).toBe(0);
      disposeWatercolorWorkScratches();

      // Verify RLE scratch disposal preserves lossless roundtrip afterward
      const src = new Uint32Array(256);
      src.fill(0xff336699, 10, 80);
      const packed = compressRgba32(src);
      disposeRleScratch();
      expect(decompressRgba32(packed)).toEqual(src);
    } finally {
      env.restore();
    }
  });
});
