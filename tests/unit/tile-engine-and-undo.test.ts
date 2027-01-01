import { describe, expect, it } from 'vitest';
import { CommandHistory } from '../../src/core/command-log';
import { UNDO_DEPTH_BY_TIER } from '../../src/core/constants';
import {
  buildRegionIdMap,
  decodeColoringInkAlpha,
  decodeRegionIdsRle,
  encodeColoringInkAlpha,
  encodeRegionIdsRle,
} from '../../src/core/region-mask';
import {
  compressBytesRle,
  compressU16Rle,
  decompressBytesRleInto,
  decompressU16RleInto,
  encodeBlankRle,
  isAllTransparentRgba,
} from '../../src/core/rle-codec';
import { decodeTileRgbaInto, encodeTileRgbaAsync, encodeTileRgbaSync } from '../../src/core/tile-codec';
import type { StoredArtworkMeta, StrokeCommand } from '../../src/core/types';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { ColoringLayerController } from '../../src/render/coloring-layer-controller';
import { DirtyRectTracker } from '../../src/render/stack-dirty-rect';
import {
  isStrokeLikelyWet,
  performTileUndoOrRedoOnStack,
  prepareWetStrokeBeforeTiles,
} from '../../src/render/stack-tile-ops';
import { type StackMutationCtx, stackEndStrokeWithUndo } from '../../src/render/stack-undo-wrappers';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import { type ActiveStrokeState, commitActiveStrokeWetTiles } from '../../src/render/stroke-executor';
import { WarmNotebookCache } from '../../src/render/tile-store';
import { TileUndoManager, type UndoSceneSnapshot } from '../../src/render/tile-undo';
import type { WetTilePool } from '../../src/render/wet-tile-pool';

function makeDummyScene(paperId: UndoSceneSnapshot['paperId'] = 'warm_ivory'): UndoSceneSnapshot {
  return {
    paperId,
    coloringPageId: null,
    lineArtVisible: true,
    activeLayerIndex: 0,
    layers: [{ visible: true, opacity: 1, blendMode: 'normal' }],
    stickers: [],
  };
}

function makeDummyMeta(id: string): StoredArtworkMeta {
  return {
    id,
    createdAt: 1000,
    updatedAt: 1000,
    width: 1600,
    height: 1200,
    layerCount: 1,
    paperId: 'warm_ivory',
    referencedAssetIds: [],
    thumbnailBytes: new ArrayBuffer(0),
    compositeBytes: new ArrayBuffer(0),
  };
}

describe('Tile Codec, Binary RLE, Region Mask Caching & CoW Tile Undo', () => {
  it('encodes empty, sparse PBR2, dense deflate-raw, and edge-sized tiles losslessly', async () => {
    const emptyTile = new Uint32Array(256 * 256);
    expect(isAllTransparentRgba(emptyTile)).toBe(true);
    const emptyRes = await encodeTileRgbaAsync(emptyTile);
    expect(emptyRes.empty).toBe(true);
    expect(emptyRes.bytes.byteLength).toBe(0);

    // Sparse flat bands -> PBR2 codec 1
    const sparse = new Uint32Array(256 * 256);
    sparse.fill(0xff3355ee, 0, 256 * 40);
    sparse.fill(0xff11cc88, 256 * 120, 256 * 160);
    expect(isAllTransparentRgba(sparse)).toBe(false);
    const syncBytes = encodeTileRgbaSync(sparse);
    const syncOut = new Uint32Array(sparse.length);
    await decodeTileRgbaInto(1, new Uint8Array(syncBytes).buffer, syncOut);
    expect(syncOut).toEqual(sparse);

    const sparseRes = await encodeTileRgbaAsync(sparse);
    expect(sparseRes.empty).toBe(false);
    expect(sparseRes.codec).toBe(1);

    // Edge-sized patterned noisy tile (192x176): PBR2 > 48 KB while deflate-raw compresses cleanly -> codec 2
    const noisy = new Uint32Array(192 * 176);
    for (let i = 0; i < noisy.length; i++) {
      noisy[i] = (0xff000000 | (((i & 31) * 7) << 16) | (((i >> 3) & 63) << 8) | ((i * 5) & 0xff)) >>> 0;
    }
    const noisyRes = await encodeTileRgbaAsync(noisy);
    expect(noisyRes.empty).toBe(false);
    if (typeof CompressionStream === 'function') {
      expect(noisyRes.codec).toBe(2);
    }
    const decodedNoisy = new Uint32Array(noisy.length);
    await decodeTileRgbaInto(noisyRes.codec, noisyRes.bytes, decodedNoisy);
    expect(decodedNoisy).toEqual(noisy);
  });

  it('compresses and restores byte and u16 RLE streams accurately', () => {
    const blank = encodeBlankRle(500);
    expect(blank.byteLength).toBe(16);

    const bytes = new Uint8Array(640);
    bytes.fill(255, 50, 210);
    for (let i = 300; i < 390; i++) bytes[i] = i & 0xff;
    const encB = compressBytesRle(bytes);
    const outB = new Uint8Array(bytes.length);
    decompressBytesRleInto(encB, outB);
    expect(outB).toEqual(bytes);

    const u16 = new Uint16Array(512);
    u16.fill(301, 20, 200);
    for (let i = 250; i < 310; i++) u16[i] = i;
    const encU = compressU16Rle(u16);
    const outU = new Uint16Array(u16.length);
    decompressU16RleInto(encU, outU);
    expect(outU).toEqual(u16);
  });

  it('downsamples RegionIdMap to Uint8Array for <= 254 regions and preserves Uint16Array above 254', () => {
    const w = 60;
    const h = 40;
    const smallRgba = new Uint8ClampedArray(w * h * 4);
    // Split into 2 regions via horizontal wall
    for (let x = 0; x < w; x++) smallRgba[(20 * w + x) * 4 + 3] = 200;
    const smallMap = buildRegionIdMap(smallRgba, w, h);
    expect(smallMap.regions.length).toBe(2);
    expect(smallMap.ids).toBeInstanceOf(Uint8Array);

    // Roundtrip alpha + region ID RLE codecs
    const encodedAlpha = encodeColoringInkAlpha(smallRgba);
    const decodedRgba = new Uint8ClampedArray(w * h * 4);
    decodeColoringInkAlpha(encodedAlpha, decodedRgba);
    for (let i = 0; i < w * h; i++) expect(decodedRgba[i * 4 + 3]).toBe(smallRgba[i * 4 + 3]);

    const encIds = encodeRegionIdsRle(smallMap.ids);
    const decIds = decodeRegionIdsRle(encIds.isU16, encIds.bytes, w * h);
    expect(decIds).toEqual(smallMap.ids);

    // Large grid creating > 254 isolated 1x1 regions
    const lw = 40;
    const lh = 40;
    const bigRgba = new Uint8ClampedArray(lw * lh * 4);
    for (let y = 0; y < lh; y++) {
      for (let x = 0; x < lw; x++) {
        bigRgba[(y * lw + x) * 4 + 3] = y % 2 === 0 && x % 2 === 0 ? 0 : 255;
      }
    }
    const bigMap = buildRegionIdMap(bigRgba, lw, lh);
    expect(bigMap.regions.length).toBeGreaterThan(254);
    expect(bigMap.ids).toBeInstanceOf(Uint16Array);
  });

  it('tracks CoW scene & swapLayers undo/redo, redo pruning, depth limits, and 24 MB memory cap', () => {
    const mgr = new TileUndoManager();
    const s0 = makeDummyScene('warm_ivory');
    const s1 = makeDummyScene('cold_press');
    const s2 = makeDummyScene('starry_midnight');

    mgr.push(
      { commandCursorDelta: 1, beforeScene: s0, afterScene: s1, beforeTiles: [], afterTiles: [] },
      'play'
    );
    mgr.push(
      {
        commandCursorDelta: 0,
        beforeScene: s1,
        afterScene: s2,
        beforeTiles: [],
        afterTiles: [],
        swapLayers: { from: 0, to: 1 },
      },
      'play'
    );
    expect(mgr.getUndoDepth()).toBe(2);
    expect(mgr.canUndo()).toBe(true);

    const u1 = mgr.undo([], 1600, 1200);
    expect(u1?.changed).toBe(true);
    expect(u1?.swapLayers).toEqual({ from: 1, to: 0 });
    expect(u1?.commandCursorDelta).toBe(0);
    expect(mgr.getRedoDepth()).toBe(1);

    // Branching after undo discards redo tail
    mgr.push(
      { commandCursorDelta: 1, beforeScene: s1, afterScene: s2, beforeTiles: [], afterTiles: [] },
      'play'
    );
    expect(mgr.getRedoDepth()).toBe(0);
    expect(mgr.getUndoDepth()).toBe(2);

    // Depth cap in Play tier (25)
    mgr.clear();
    for (let i = 0; i < 30; i++) {
      mgr.push(
        { commandCursorDelta: 1, beforeScene: s0, afterScene: s1, beforeTiles: [], afterTiles: [] },
        'play'
      );
    }
    expect(mgr.getUndoDepth()).toBe(UNDO_DEPTH_BY_TIER.play);

    // 24 MB byte cap evicts old heavy tile entries while keeping the newest entry intact
    mgr.clear();
    const bigTile = new Uint8Array(10 * 1024 * 1024);
    for (let i = 0; i < 4; i++) {
      mgr.push(
        {
          commandCursorDelta: 1,
          beforeScene: s0,
          afterScene: s1,
          beforeTiles: [{ layer: 0, tx: 0, ty: 0, w: 128, h: 128, rleBytes: bigTile, isEmpty: false }],
          afterTiles: [],
        },
        'studio'
      );
    }
    const expectedEntryBytes = 256 + bigTile.byteLength + 48;
    expect(mgr.getUndoDepth()).toBe(2);
    expect(mgr.getTotalBytes()).toBe(2 * expectedEntryBytes);
    expect(mgr.getTotalBytes()).toBeLessThanOrEqual(24 * 1024 * 1024);
    mgr.clear();
    expect(mgr.getTotalBytes()).toBe(0);
  });

  it('maintains a single-slot <= 6 MB WarmNotebookCache', () => {
    const cache = new WarmNotebookCache();
    cache.put({
      artworkId: 'art-a',
      meta: makeDummyMeta('art-a'),
      tiles: [
        {
          artworkId: 'art-a',
          layer: 0,
          tx: 0,
          ty: 0,
          w: 256,
          h: 256,
          codec: 1,
          bytes: new ArrayBuffer(1024),
        },
      ],
      storedCommandCount: 5,
      revision: 3,
    });
    expect(cache.get('art-a')?.revision).toBe(3);

    // Overwriting with another artwork replaces the 1-slot cache cleanly
    cache.put({
      artworkId: 'art-b',
      meta: makeDummyMeta('art-b'),
      tiles: [],
      storedCommandCount: 1,
      revision: 1,
    });
    expect(cache.get('art-a')).toBeNull();
    expect(cache.get('art-b')?.artworkId).toBe('art-b');

    // Reject entries exceeding 6 MB
    cache.put({
      artworkId: 'art-huge',
      meta: makeDummyMeta('art-huge'),
      tiles: [
        {
          artworkId: 'art-huge',
          layer: 0,
          tx: 0,
          ty: 0,
          w: 256,
          h: 256,
          codec: 2,
          bytes: new ArrayBuffer(7 * 1024 * 1024),
        },
      ],
      storedCommandCount: 1,
      revision: 1,
    });
    expect(cache.get('art-huge')).toBeNull();
    cache.invalidate('art-b');
    expect(cache.get('art-b')).toBeNull();
  });

  it('isStrokeLikelyWet only predicts wet buffering for dry brushes when locked inside a coloring region', () => {
    const coloring = new ColoringLayerController();
    coloring.setStayInsideLines(true);

    // Draw mode (`regionMap === null`): dry brushes & quick-dots MUST snapshot pre-stroke tiles
    expect(isStrokeLikelyWet('crayon', coloring, { x: 100, y: 100 })).toBe(false);
    expect(isStrokeLikelyWet('rainbow_glitter', coloring, { x: 100, y: 100 })).toBe(false);
    expect(isStrokeLikelyWet('fineliner', coloring, { x: 100, y: 100 })).toBe(false);
    expect(isStrokeLikelyWet('smudge', coloring, { x: 100, y: 100 })).toBe(false);
    // Wet brushes & eraser always use wet tile pooling
    expect(isStrokeLikelyWet('marker', coloring, { x: 100, y: 100 })).toBe(true);
    expect(isStrokeLikelyWet('watercolor', coloring, { x: 100, y: 100 })).toBe(true);
    expect(isStrokeLikelyWet('pattern_brush', coloring, { x: 100, y: 100 })).toBe(true);
    expect(isStrokeLikelyWet('eraser', coloring, { x: 100, y: 100 })).toBe(true);

    // Color mode (`regionMap` populated with center ink wall): interior locks wet, ink/unpinned stays dry
    const w = 16;
    const h = 16;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      const p = (y * w + 8) * 4;
      rgba[p] = 43;
      rgba[p + 1] = 36;
      rgba[p + 2] = 29;
      rgba[p + 3] = 255;
    }
    const regionMap = buildRegionIdMap(rgba, w, h);
    (coloring as unknown as { regionMap: typeof regionMap }).regionMap = regionMap;
    expect(isStrokeLikelyWet('crayon', coloring, { x: 3, y: 8 })).toBe(true);
    coloring.setStayInsideLines(false);
    expect(isStrokeLikelyWet('crayon', coloring, { x: 3, y: 8 })).toBe(false);
  });

  it('sets afterScene.layerHasPixels=true on first wet stroke endStroke so Undo->Redo->Stroke 2->Undo keeps Stroke 1', () => {
    const prevDoc = globalThis.document;
    const W = 128;
    const H = 128;
    const layerPixels = new Uint8ClampedArray(W * H * 4);
    const makeCanvas = (pixels?: Uint8ClampedArray) => {
      let cw = W;
      let ch = H;
      const buf = pixels ?? new Uint8ClampedArray(W * H * 4);
      const ctx = {
        canvas: null as unknown as HTMLCanvasElement,
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        save: () => undefined,
        restore: () => undefined,
        setTransform: () => undefined,
        clearRect: () => buf.fill(0),
        createImageData: (w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(w * h * 4),
        }),
        putImageData: (img: { data: Uint8ClampedArray }) => buf.set(img.data.subarray(0, buf.length)),
        getImageData: () => ({ width: cw, height: ch, data: new Uint8ClampedArray(buf) }),
        drawImage: (src: { _pixels?: Uint8ClampedArray }) => {
          if (!src?._pixels) return;
          for (let i = 0; i < buf.length; i += 4) {
            if (src._pixels[i + 3] > 0) buf.set(src._pixels.subarray(i, i + 4), i);
          }
        },
      };
      const canvas = {
        _pixels: buf,
        get width() {
          return cw;
        },
        set width(v: number) {
          cw = v;
        },
        get height() {
          return ch;
        },
        set height(v: number) {
          ch = v;
        },
        getContext: () => ctx,
      };
      ctx.canvas = canvas as unknown as HTMLCanvasElement;
      return {
        canvas: canvas as unknown as HTMLCanvasElement,
        ctx: ctx as unknown as CanvasRenderingContext2D,
      };
    };
    globalThis.document = { createElement: () => makeCanvas().canvas } as unknown as Document;

    try {
      const layer = makeCanvas(layerPixels);
      const wetTilePixels = new Uint8ClampedArray(W * H * 4);
      wetTilePixels.set([238, 50, 51, 255], (10 * W + 10) * 4);
      const wetCanvas = makeCanvas(wetTilePixels);
      const wetPool = {
        getStrokeTiles: () => [
          { tx: 0, ty: 0, tile: { canvas: wetCanvas.canvas, ctx: wetCanvas.ctx }, version: 1 },
        ],
        commitStroke: (_pid: number, targetCtx: CanvasRenderingContext2D) => {
          targetCtx.drawImage(wetCanvas.canvas, 0, 0);
        },
        rollbackStroke: () => undefined,
      } as unknown as WetTilePool;

      const history = new CommandHistory();
      const tileUndo = new TileUndoManager();
      const layerHasPixels = [false];
      const activeStrokes = new Map<number, ActiveStrokeState>();
      const stroke1: ActiveStrokeState = {
        pointerId: 1,
        slotIndex: 0,
        layerIndex: 0,
        tool: 'marker',
        subMode: 'rainbow',
        color: '#EE3233',
        sizePx: 20,
        opacity: 1,
        seed: 1,
        symmetry: 'none',
        symmetryCenter: { x: 64, y: 64 },
        points: [{ x: 10, y: 10, p: 0.5, t: 0, a: 0, dt: 0 }],
        committedSegIdx: 0,
        carry: 0,
        arcDist: 0,
        dabIndex: 1,
        isWet: true,
        lockedRegionId: 0,
        clipMask: null,
      };
      activeStrokes.set(1, stroke1);
      const activeStrokeUndo = new Map([
        [
          1,
          {
            beforeScene: { ...makeDummyScene(), layerHasPixels: [false] },
            beforeTilesByKey: new Map(),
            eraseAllLayers: false,
            layerWasBlankAtStart: [true],
          },
        ],
      ]);
      const ctx: StackMutationCtx = {
        getOpsHost: () =>
          ({
            registry: new CanvasSurfaceRegistry(),
            wetPool,
            history,
            coloring: new ColoringLayerController(),
            stickers: new StickerLayerManager(),
            customPatternTiles: new Map(),
            layers: [layer.canvas],
            layerCtxs: [layer.ctx],
            activeStrokes,
            ripples: [],
            activeLayerIndex: 0,
            activePatternId: null,
            baseSeed: 1,
            logicalWidth: W,
            logicalHeight: H,
            symmetryMode: 'none',
            currentTier: 'play',
            layerVisible: [true],
            layerHasPixels,
            executeCommand: () => undefined,
          }) as never,
        captureSceneSnapshot: () => ({ ...makeDummyScene(), layerHasPixels: [...layerHasPixels] }),
        tileUndo,
        activeStrokeUndo,
        dirtyTracker: new DirtyRectTracker(),
        coloring: new ColoringLayerController(),
        stickers: new StickerLayerManager(),
        registry: new CanvasSurfaceRegistry(),
        layers: [layer.canvas],
        layerCtxs: [layer.ctx],
        layerVisible: [true],
        layerOpacity: [1],
        layerBlendMode: ['normal'],
        layerHasPixels,
        activeStrokes,
        wetPool,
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
        shiftHistoryCursor: (d) => history.shiftCursor(d),
        resetHistory: () => history.reset(),
        getCurrentTier: () => 'play',
        getSymmetryMode: () => 'none',
        getLogicalSize: () => ({ width: W, height: H }),
        setSelectedStickerId: () => undefined,
        setDelta: () => undefined,
        finishPixelMutation: (idx) => {
          layerHasPixels[idx] = true;
        },
        markDirty: () => undefined,
        renderFull: () => undefined,
      };

      const cmd = stackEndStrokeWithUndo(ctx, 1, 'play') as StrokeCommand | null;
      expect(cmd?.kind).toBe('stroke');
      expect(layerHasPixels[0]).toBe(true);
      // Undo restores blank layerHasPixels=false, Redo MUST restore layerHasPixels=true!
      const undoRes = tileUndo.undo([layer.ctx], W, H);
      expect(undoRes?.scene.layerHasPixels).toEqual([false]);
      const redoRes = tileUndo.redo([layer.ctx], W, H);
      expect(redoRes?.scene.layerHasPixels).toEqual([true]);
      // Redo also restored Stroke 1 pixels on layer 0
      expect(layerPixels[(10 * W + 10) * 4 + 3]).toBe(255);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('skips hidden layers during Play eraseAllLayers commit and undo capture', () => {
    const erasedLayers: number[] = [];
    const layerCtxs = [0, 1, 2].map((idx) => ({ _idx: idx }) as unknown as CanvasRenderingContext2D);
    const wetPool = {
      getStrokeTiles: () => [
        {
          tx: 0,
          ty: 0,
          tile: { canvas: {} as HTMLCanvasElement, ctx: {} as CanvasRenderingContext2D },
          version: 1,
        },
      ],
      commitStroke: (_pid: number, targetCtx: { _idx: number }) => erasedLayers.push(targetCtx._idx),
      rollbackStroke: () => undefined,
    } as unknown as WetTilePool;
    const eraserStroke: ActiveStrokeState = {
      pointerId: 7,
      slotIndex: 0,
      layerIndex: 2,
      tool: 'eraser',
      subMode: 'rainbow',
      color: '#000000',
      sizePx: 24,
      opacity: 1,
      seed: 1,
      symmetry: 'none',
      symmetryCenter: { x: 64, y: 64 },
      points: [{ x: 20, y: 20, p: 0.5, t: 0, a: 0, dt: 0 }],
      committedSegIdx: 0,
      carry: 0,
      arcDist: 0,
      dabIndex: 1,
      isWet: true,
      eraseAllLayers: true,
      lockedRegionId: 0,
      clipMask: null,
    };

    const layerVisible = [true, false, true];
    commitActiveStrokeWetTiles({
      stroke: eraserStroke,
      pointerId: 7,
      layerCtxs,
      layerVisible,
      wetPool,
    });
    expect(erasedLayers).toEqual([0, 2]);

    const coords = prepareWetStrokeBeforeTiles({
      session: { beforeScene: makeDummyScene(), beforeTilesByKey: new Map(), eraseAllLayers: true },
      stroke: eraserStroke,
      pointerId: 7,
      wetPool,
      layers: [{} as HTMLCanvasElement, {} as HTMLCanvasElement, {} as HTMLCanvasElement],
      layerHasPixels: [false, false, false],
      layerVisible,
      logicalWidth: 128,
      logicalHeight: 128,
    });
    expect(coords.map((c) => c.layer)).toEqual([0, 2]);
  });

  it('restores evicted or placement-specific coloring pages asynchronously on tile Undo/Redo', async () => {
    const tileUndo = new TileUndoManager();
    const placementA = { orientation: 'portrait' as const, dx: 425, dy: 0, drawW: 750, drawH: 1000 };
    const beforeScene: UndoSceneSnapshot = {
      ...makeDummyScene(),
      coloringPageId: 'animals-puppy',
      coloringPlacement: placementA,
    };
    const afterScene: UndoSceneSnapshot = {
      ...makeDummyScene(),
      coloringPageId: 'space-rocket',
      coloringPlacement: { orientation: 'landscape', dx: 0, dy: 0, drawW: 1600, drawH: 1000 },
    };
    tileUndo.push(
      { commandCursorDelta: 1, beforeScene, afterScene, beforeTiles: [], afterTiles: [] },
      'play'
    );

    const syncCalls: Array<string | undefined> = [];
    const loadCalls: Array<{ id: string | null; placement?: UndoSceneSnapshot['coloringPlacement'] }> = [];
    let activePage: string | null = 'space-rocket';
    let asyncRedraws = 0;
    const fakeColoring = {
      applyCachedPageSync: (
        _id: string | null,
        _reg: CanvasSurfaceRegistry,
        _w?: number,
        _h?: number,
        placementKey?: string
      ) => {
        syncCalls.push(placementKey);
        return false; // simulate 4-entry pageCache eviction
      },
      loadPage: async (
        id: string | null,
        _reg: CanvasSurfaceRegistry,
        _w?: number,
        _h?: number,
        placement?: UndoSceneSnapshot['coloringPlacement']
      ) => {
        activePage = id;
        loadCalls.push({ id, placement });
        return { loadedPageId: id };
      },
      getActivePageId: () => activePage,
    } as unknown as ColoringLayerController;

    const delta = performTileUndoOrRedoOnStack({
      dir: 'undo',
      tier: 'studio',
      tileUndo,
      layers: [],
      layerCtxs: [],
      layerVisible: [],
      layerOpacity: [],
      layerBlendMode: [],
      layerHasPixels: [],
      stickers: new StickerLayerManager(),
      coloring: fakeColoring,
      registry: new CanvasSurfaceRegistry(),
      logicalWidth: 1600,
      logicalHeight: 1000,
      setActivePaper: () => undefined,
      setLineArtVisible: () => undefined,
      setActiveLayerIndex: () => undefined,
      shiftHistoryCursor: () => undefined,
      onColoringAsyncLoaded: () => {
        asyncRedraws += 1;
      },
    });
    expect(delta).not.toBeNull();
    expect(syncCalls).toEqual(['portrait:425,0,750x1000']);
    await Promise.resolve();
    expect(loadCalls).toEqual([{ id: 'animals-puppy', placement: placementA }]);
    expect(asyncRedraws).toBe(1);
  });

  it('sanitizes restored activeLayerIndex on cross-tier Undo/Redo via resolveActiveLayerForTier', () => {
    const mkScene = (
      activeLayerIndex: number,
      visible: boolean[],
      hasPixels: boolean[]
    ): UndoSceneSnapshot => ({
      paperId: 'warm_ivory',
      coloringPageId: null,
      coloringPlacement: null,
      lineArtVisible: true,
      activeLayerIndex,
      layers: visible.map((v) => ({ visible: v, opacity: 1, blendMode: 'normal' })),
      layerHasPixels: [...hasPixels],
      stickers: [],
    });

    const runCase = (
      tier: 'play' | 'create' | 'studio',
      beforeScene: UndoSceneSnapshot,
      afterScene: UndoSceneSnapshot
    ) => {
      const tileUndo = new TileUndoManager();
      tileUndo.push(
        { commandCursorDelta: 1, beforeScene, afterScene, beforeTiles: [], afterTiles: [] },
        'studio'
      );
      let resolved = -1;
      const layerVisible = [true, true, true];
      const layerHasPixels = [false, false, false];
      const delta = performTileUndoOrRedoOnStack({
        dir: 'undo',
        tier,
        tileUndo,
        layers: [{}, {}, {}] as unknown as HTMLCanvasElement[],
        layerCtxs: [{}, {}, {}] as unknown as CanvasRenderingContext2D[],
        layerVisible,
        layerOpacity: [1, 1, 1],
        layerBlendMode: ['normal', 'normal', 'normal'],
        layerHasPixels,
        stickers: new StickerLayerManager(),
        coloring: new ColoringLayerController(),
        registry: new CanvasSurfaceRegistry(),
        logicalWidth: 256,
        logicalHeight: 256,
        setActivePaper: () => undefined,
        setLineArtVisible: () => undefined,
        setActiveLayerIndex: (idx) => {
          resolved = idx;
        },
        shiftHistoryCursor: () => undefined,
      });
      expect(delta).not.toBeNull();
      return { resolved, layerVisible };
    };

    // Undo to empty L3 while currently in Create -> clamps to L1 (0)
    expect(
      runCase(
        'create',
        mkScene(2, [true, true, true], [true, false, false]),
        mkScene(2, [true, true, true], [true, false, true])
      ).resolved
    ).toBe(0);

    // Undo to hidden L2 while L1 is visible in Create -> shifts to L1 (0)
    expect(
      runCase(
        'create',
        mkScene(1, [true, false, true], [true, true, false]),
        mkScene(0, [true, false, true], [true, true, false])
      ).resolved
    ).toBe(0);

    // Undo to Create L2 (empty) while currently in Play -> stays on populated L1 (0)
    expect(
      runCase(
        'play',
        mkScene(1, [true, true, true], [true, false, false]),
        mkScene(1, [true, true, true], [true, true, false])
      ).resolved
    ).toBe(0);
  });
});
