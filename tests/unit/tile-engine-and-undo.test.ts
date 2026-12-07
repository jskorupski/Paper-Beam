import { describe, expect, it } from 'vitest';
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
import type { StoredArtworkMeta } from '../../src/core/types';
import { ColoringLayerController } from '../../src/render/coloring-layer-controller';
import { isStrokeLikelyWet } from '../../src/render/stack-tile-ops';
import { WarmNotebookCache } from '../../src/render/tile-store';
import { TileUndoManager, type UndoSceneSnapshot } from '../../src/render/tile-undo';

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

    // Edge-sized noisy tile (192x176, e.g. right/bottom edge of 1200px height) -> triggers deflate-raw if > 48 KB
    const noisy = new Uint32Array(192 * 176);
    for (let i = 0; i < noisy.length; i++) {
      noisy[i] = (0xff000000 | ((i * 2654435761) & 0x00ffffff)) >>> 0;
    }
    const noisyRes = await encodeTileRgbaAsync(noisy);
    expect(noisyRes.empty).toBe(false);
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
    expect(mgr.getTotalBytes()).toBeLessThanOrEqual(24 * 1024 * 1024);
    expect(mgr.getUndoDepth()).toBeGreaterThanOrEqual(1);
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
});
