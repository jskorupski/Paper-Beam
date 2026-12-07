import { describe, expect, it } from 'vitest';
import { CURATED_STICKERS } from '../../src/content/starter-stickers';
import { WET_TILE_SIZE } from '../../src/core/constants';
import { type DirtyFillBounds, freehandFloodFill } from '../../src/core/flood-fill';
import { decodeQuantizedPoints, encodeQuantizedPoints } from '../../src/core/point-codec';
import { compressRgba32, decompressRgba32, decompressRgba32Into } from '../../src/core/rle-codec';
import { quantizePoint } from '../../src/core/spline';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import { WetTilePool } from '../../src/render/wet-tile-pool';

function makeMockCanvasEnv(): () => void {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: () => {
      const c = {
        width: 128,
        height: 128,
        getContext: () => ({
          save: () => undefined,
          restore: () => undefined,
          setTransform: () => undefined,
          clearRect: () => undefined,
          fillRect: () => undefined,
          translate: () => undefined,
          rotate: () => undefined,
          scale: () => undefined,
          beginPath: () => undefined,
          arc: () => undefined,
          fill: () => undefined,
          stroke: () => undefined,
          drawImage: () => undefined,
          createRadialGradient: () => ({ addColorStop: () => undefined }),
          createImageData: (w: number, h: number) => ({
            width: w,
            height: h,
            data: new Uint8ClampedArray(w * h * 4),
          }),
          getImageData: (_x: number, _y: number, w: number, h: number) => ({
            width: w,
            height: h,
            data: new Uint8ClampedArray(w * h * 4),
          }),
          putImageData: () => undefined,
          globalCompositeOperation: 'source-over',
          globalAlpha: 1,
          fillStyle: '#000',
          strokeStyle: '#000',
          lineWidth: 1,
          lineCap: 'round',
          lineJoin: 'round',
        }),
      };
      return c;
    },
  } as unknown as Document;
  return () => {
    globalThis.document = prevDoc;
  };
}

describe('Performance & Storage Codecs, Pinned Sticker Cache & Warm WetTilePool', () => {
  it('encodes 180-pt finger touch strokes below 1 KB with 100% bit-exact roundtrip (and Pencil tilt/pressure)', () => {
    const touchStroke = Array.from({ length: 180 }, (_, i) =>
      quantizePoint(120 + i * 3.1, 200 + Math.sin(i * 0.15) * 40, 0.5, 0, 0, i * 8)
    );
    const encodedTouch = encodeQuantizedPoints(touchStroke);
    expect(encodedTouch.byteLength).toBeLessThan(1000);
    expect(decodeQuantizedPoints(encodedTouch)).toEqual(touchStroke);

    const pencilStroke = Array.from({ length: 48 }, (_, i) =>
      quantizePoint(
        80 + i * 4.75,
        140 + i * 2.25,
        0.2 + (i / 48) * 0.75,
        0.15 + (i % 10) * 0.06,
        -1.2 + i * 0.05,
        i * 7
      )
    );
    const encodedPencil = encodeQuantizedPoints(pencilStroke);
    expect(decodeQuantizedPoints(encodedPencil)).toEqual(pencilStroke);

    expect(decodeQuantizedPoints(encodeQuantizedPoints([]))).toEqual([]);
    const single = [quantizePoint(42.25, 99.75, 0.5, 0, 0, 0)];
    expect(decodeQuantizedPoints(encodeQuantizedPoints(single))).toEqual(single);
  });

  it('bounds PBR2 incompressible data to <= 1.02x raw, shrinks sparse layers, decodes PBR1, and writes in-place', () => {
    const pixelCount = 4096;
    const noise = new Uint32Array(pixelCount);
    let seed = 0x12345678;
    for (let i = 0; i < pixelCount; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      noise[i] = seed;
    }
    const compressedNoise = compressRgba32(noise);
    expect(compressedNoise.byteLength).toBeLessThanOrEqual(Math.ceil(noise.byteLength * 1.02));
    expect(decompressRgba32(compressedNoise)).toEqual(noise);

    const sparse = new Uint32Array(400 * 300);
    sparse.fill(0xff112233, 5000, 7500);
    const compressedSparse = compressRgba32(sparse);
    expect(compressedSparse.byteLength).toBeLessThan(sparse.byteLength * 0.01);

    const directOut = new Uint32Array(sparse.length);
    decompressRgba32Into(compressedSparse, directOut);
    expect(directOut).toEqual(sparse);

    // Manually construct legacy PBR1 buffer (4 identical pixels + 2 pixels)
    const legacy = new Uint8Array(12 + 2 * 8);
    const dv = new DataView(legacy.buffer);
    dv.setUint32(0, 0x31524250, true); // 'PBR1'
    dv.setUint32(4, 6, true);
    dv.setUint32(8, 2, true);
    dv.setUint32(12, 4, true);
    dv.setUint32(16, 0xffaa0011, true);
    dv.setUint32(20, 2, true);
    dv.setUint32(24, 0xff22bb33, true);
    expect(decompressRgba32(legacy)).toEqual(
      new Uint32Array([0xffaa0011, 0xffaa0011, 0xffaa0011, 0xffaa0011, 0xff22bb33, 0xff22bb33])
    );
  });

  it('computes accurate DirtyFillBounds across repeated freehandFloodFill calls', () => {
    const w = 64;
    const h = 64;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x === 16 || x === 44 || y === 12 || y === 40) {
          const p = (y * w + x) * 4;
          rgba[p] = 43;
          rgba[p + 1] = 36;
          rgba[p + 2] = 29;
          rgba[p + 3] = 255;
        }
      }
    }
    const bounds: DirtyFillBounds = { minX: w, minY: h, maxX: 0, maxY: 0 };
    const changed1 = freehandFloodFill(rgba, w, h, 24, 24, [238, 50, 51, 255], 42, undefined, bounds);
    expect(changed1).toBe(true);
    expect(bounds.minX).toBe(17);
    expect(bounds.minY).toBe(13);
    expect(bounds.maxX).toBe(43);
    expect(bounds.maxY).toBe(39);

    const bounds2: DirtyFillBounds = { minX: w, minY: h, maxX: 0, maxY: 0 };
    const changed2 = freehandFloodFill(rgba, w, h, 24, 24, [0, 174, 239, 255], 42, undefined, bounds2);
    expect(changed2).toBe(true);
    expect(bounds2).toEqual(bounds);
  });

  it('pins 20 distinct active-scene stickers without thrashing below scene count', () => {
    const restoreDoc = makeMockCanvasEnv();
    try {
      const manager = new StickerLayerManager();
      const rawBuf = new Uint8Array(32 * 32 * 4);
      rawBuf.fill(255);
      for (let idx = 0; idx < 20; idx++) {
        const assetId = `custom-pinned-${idx}`;
        manager.registerCustomAsset({
          id: assetId,
          createdAt: idx + 1,
          trayVisible: true,
          width: 32,
          height: 32,
          finish: 'matte',
          rgbaBytes: rawBuf.slice().buffer,
        });
        manager.addInstance({
          assetId,
          cx: 120 + (idx % 5) * 200,
          cy: 120 + Math.floor(idx / 5) * 200,
        });
      }
      expect(CURATED_STICKERS.length).toBeGreaterThanOrEqual(20);

      const targetCtx = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D;
      manager.renderToContext(targetCtx, null, 1);
      expect(manager.getCacheSize()).toBeGreaterThanOrEqual(20);
      expect(manager.getBackingStoreBytes()).toBeGreaterThan(0);
    } finally {
      restoreDoc();
    }
  });

  it('trims idle WetTilePool down to <= 32 warm tiles on commit and reuses them cleanly', () => {
    const restoreDoc = makeMockCanvasEnv();
    try {
      const pool = new WetTilePool();
      pool.beginStroke(1);
      // Touch a large region (6 x 7 = 42 tiles) so pool exceeds 32-tile warm reserve
      pool.touchBounds(1, 0, 0, WET_TILE_SIZE * 5 + 10, WET_TILE_SIZE * 6 + 10, 1600, 1200);
      const targetCtx = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D;
      pool.commitStroke(1, targetCtx, 'source-over', 1, null, false);

      const oneTileBytes = WET_TILE_SIZE * WET_TILE_SIZE * 4;
      expect(pool.getBackingStoreBytes()).toBeLessThanOrEqual(32 * oneTileBytes);
      expect(pool.getBackingStoreBytes()).toBe(32 * oneTileBytes);

      // Next stroke borrows from warm reserve without growing allocated tile count
      pool.beginStroke(2);
      pool.touchBounds(2, 0, 0, WET_TILE_SIZE * 3, WET_TILE_SIZE * 3, 1600, 1200);
      pool.commitStroke(2, targetCtx, 'source-over', 1, null, false);
      expect(pool.getBackingStoreBytes()).toBe(32 * oneTileBytes);
    } finally {
      restoreDoc();
    }
  });
});
