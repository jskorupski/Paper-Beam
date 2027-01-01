import { describe, expect, it } from 'vitest';
import { CURATED_STICKERS } from '../../src/content/starter-stickers';
import { ARTBOARD_LANDSCAPE, WET_TILE_SIZE } from '../../src/core/constants';
import { type DirtyFillBounds, freehandFloodFill } from '../../src/core/flood-fill';
import { decodeQuantizedPoints, encodeQuantizedPoints } from '../../src/core/point-codec';
import { compressRgba32, decompressRgba32, decompressRgba32Into } from '../../src/core/rle-codec';
import { quantizePoint } from '../../src/core/spline';
import type { StudioCommand } from '../../src/core/types';
import { renderAdvancedBrushDab } from '../../src/render/advanced-brushes';
import type { CanvasStack } from '../../src/render/canvas-stack';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { ColoringLayerController } from '../../src/render/coloring-layer-controller';
import { getTintedCrayonToothPattern } from '../../src/render/paper-textures';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import { WetTilePool } from '../../src/render/wet-tile-pool';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import type { StudioDatabase } from '../../src/storage/studio-db';
import { ArtworkSessionManager } from '../../src/ui/artwork-session';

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

  it('prevents persistCommand completion from cancelling an in-flight flushSnapshotNow (snapshotEpoch race)', async () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window: unknown }).window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };

    try {
      let resolveAppend!: () => void;
      const savedSnapshots: string[] = [];
      let resolveCapture!: (val: { thumbnailBytes: ArrayBuffer; compositeBytes: ArrayBuffer } | null) => void;

      const mockDb = {
        commitArtworkDelta: () =>
          new Promise<void>((resolve) => {
            resolveAppend = resolve;
          }),
        saveArtworkThumbnail: async (id: string) => {
          savedSnapshots.push(id);
        },
        saveArtworkSnapshot: async (id: string) => {
          savedSnapshots.push(id);
        },
      } as unknown as StudioDatabase;

      const mockStack = {
        getDimensions: () => ARTBOARD_LANDSCAPE,
        getActiveColoringPageId: () => null,
        getActivePaper: () => 'warm_ivory' as const,
        getActiveStrokeCount: () => 0,
        getActivePatternId: () => null,
        getLayerCount: () => 1,
        getActiveLayerIndex: () => 0,
        getLayerMetaSnapshots: () => [{ visible: true, opacity: 1, blendMode: 'normal' as const }],
        isLineArtVisible: () => true,
        getLayerCanvases: () => [],
        consumeLastMutationDelta: () => ({
          dirtyPersistTiles: [],
          replaceAllTiles: false,
          commandCursorDelta: 1,
        }),
        stickers: { getInstances: () => [] },
        captureSnapshotBuffers: () =>
          new Promise<{ thumbnailBytes: ArrayBuffer; compositeBytes: ArrayBuffer } | null>((resolve) => {
            resolveCapture = resolve;
          }),
      } as unknown as CanvasStack;

      const session = new ArtworkSessionManager(mockDb, mockStack);
      const dummyCmd = { kind: 'set_paper' as const, id: 1, paperId: 'warm_ivory' as const };
      const prefs = createDefaultPreferences();

      // 1. Start persistCommand while user navigates to Gallery & invokes flushSnapshotNow
      const persistPromise = session.persistCommand('art-1', dummyCmd, prefs);
      const flushPromise = session.flushSnapshotNow('art-1', prefs);
      await Promise.resolve();
      await Promise.resolve();

      // 2. Background delta commit resolves BEFORE captureSnapshotBuffers finishes
      resolveAppend();
      await persistPromise;
      resolveCapture({
        thumbnailBytes: new Uint8Array([1, 2, 3]).buffer,
        compositeBytes: new Uint8Array([4, 5, 6]).buffer,
      });
      await flushPromise;

      expect(savedSnapshots).toEqual(['art-1']);

      // 3. Explicit cancelPendingSnapshot mid-flush still aborts stale snapshot write
      const staleFlush = session.flushSnapshotNow('art-2', prefs);
      session.cancelPendingSnapshot();
      resolveCapture({
        thumbnailBytes: new Uint8Array([7]).buffer,
        compositeBytes: new Uint8Array([8]).buffer,
      });
      await staleFlush;
      expect(savedSnapshots).toEqual(['art-1']);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it('bounds pre-tinted Crayon tooth cache to <= 16 world-space tiles and zeroes evicted canvases (GPU-FBO-01)', () => {
    const prevDoc = globalThis.document;
    const createdCanvases: Array<{ width: number; height: number; getContext: () => unknown }> = [];
    globalThis.document = {
      createElement: () => {
        const c = {
          width: 256,
          height: 256,
          getContext: () => ({
            save: () => undefined,
            restore: () => undefined,
            fillRect: () => undefined,
            drawImage: () => undefined,
            createPattern: () => ({}),
            createImageData: (w: number, h: number) => ({
              width: w,
              height: h,
              data: new Uint8ClampedArray(w * h * 4),
            }),
            putImageData: () => undefined,
            globalCompositeOperation: 'source-over',
            fillStyle: '#000',
          }),
        };
        createdCanvases.push(c);
        return c;
      },
    } as unknown as Document;

    try {
      const targetCtx = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D;
      const baseIndexBeforeColors = createdCanvases.length;

      // Populate 16 distinct colors (slot 0..15)
      for (let i = 0; i < 16; i++) {
        expect(getTintedCrayonToothPattern(targetCtx, 10 + i * 15, 40, 80)).not.toBeNull();
      }
      // Re-touch color 0 so color 1 becomes the LRU victim, then add 2 more distinct colors
      expect(getTintedCrayonToothPattern(targetCtx, 10, 40, 80)).not.toBeNull();
      expect(getTintedCrayonToothPattern(targetCtx, 10, 200, 80)).not.toBeNull();
      expect(getTintedCrayonToothPattern(targetCtx, 10, 240, 80)).not.toBeNull();

      const tintedTiles = createdCanvases.slice(baseIndexBeforeColors).filter((c, idx) => {
        // Skip the lazy shared 256x256 base crayon mask canvas created on first call
        return !(idx === 0 && c.width === 256 && c.height === 256);
      });
      const zeroedEvictions = tintedTiles.filter((c) => c.width === 0 && c.height === 0);
      const activeNonZero = tintedTiles.filter((c) => c.width === 256 && c.height === 256);

      expect(zeroedEvictions.length).toBeGreaterThanOrEqual(2);
      expect(activeNonZero.length).toBeLessThanOrEqual(16);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('deduplicates Smudge pickup updates per dab across wet tiles and applies blank-paper fade-out', () => {
    const prevDoc = globalThis.document;
    let pickupFadeCount = 0;
    let targetDrawCount = 0;

    globalThis.document = {
      createElement: () => {
        const c = {
          width: 128,
          height: 128,
          getContext: () => {
            const ctxObj = {
              canvas: c,
              globalCompositeOperation: 'source-over',
              globalAlpha: 1,
              fillStyle: '#000',
              save: () => undefined,
              restore: () => undefined,
              setTransform: () => undefined,
              clearRect: () => undefined,
              translate: () => undefined,
              rotate: () => undefined,
              scale: () => undefined,
              beginPath: () => undefined,
              arc: () => undefined,
              fill: () => undefined,
              drawImage: () => undefined,
              createRadialGradient: () => ({ addColorStop: () => undefined }),
              fillRect: () => {
                if (
                  c.width === 96 &&
                  c.height === 96 &&
                  ctxObj.globalCompositeOperation === 'destination-out'
                ) {
                  pickupFadeCount += 1;
                }
              },
            };
            return ctxObj;
          },
        };
        return c;
      },
    } as unknown as Document;

    try {
      const makeLayerCtx = () =>
        ({
          canvas: { width: 128, height: 128 },
          globalCompositeOperation: 'source-over',
          globalAlpha: 1,
          save: () => undefined,
          restore: () => undefined,
          drawImage: () => {
            targetDrawCount += 1;
          },
        }) as unknown as CanvasRenderingContext2D;

      const tileCtxA = makeLayerCtx();
      const tileCtxB = makeLayerCtx();
      const srcCtx = { canvas: { width: 1600, height: 1200 } } as unknown as CanvasRenderingContext2D;

      const common = {
        tool: 'smudge' as const,
        color: '#EE3233',
        sizePx: 24,
        opacity: 1,
        strokeSeed: 777123,
        sourceLayerCtx: srcCtx,
      };
      const dab0 = { ...quantizePoint(100, 100, 0.5, 0, 0, 0), arcDist: 0, velocityPxPerMs: 0 };
      renderAdvancedBrushDab(tileCtxA, dab0, { ...common, dabIndex: 0 });
      // Dab 1 spans two concurrent wet tiles with identical (strokeSeed, dabIndex)
      const dab1 = { ...quantizePoint(116, 100, 0.5, 0, 0, 16), arcDist: 16, velocityPxPerMs: 1 };
      renderAdvancedBrushDab(tileCtxA, dab1, { ...common, dabIndex: 1, prevX: 100, prevY: 100 });
      renderAdvancedBrushDab(tileCtxB, dab1, { ...common, dabIndex: 1, prevX: 100, prevY: 100 });

      expect(targetDrawCount).toBe(2);
      expect(pickupFadeCount).toBe(1);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('uses source-over re-fill and suppresses no-op repeat taps in ColoringLayerController.executeFillCommand', async () => {
    const prevDoc = globalThis.document;
    const W = 16;
    const H = 16;
    const layerPixels = new Uint8ClampedArray(W * H * 4);
    const drawOps: string[] = [];

    const compositeOver = (
      dst: Uint8ClampedArray,
      src: Uint8ClampedArray,
      sx0: number,
      sy0: number,
      sw: number,
      sh: number,
      dx0: number,
      dy0: number,
      dstW: number,
      srcW: number
    ) => {
      for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
          const sp = ((sy0 + y) * srcW + (sx0 + x)) * 4;
          const dp = ((dy0 + y) * dstW + (dx0 + x)) * 4;
          if (src[sp + 3] === 255) {
            dst[dp] = src[sp];
            dst[dp + 1] = src[sp + 1];
            dst[dp + 2] = src[sp + 2];
            dst[dp + 3] = 255;
          }
        }
      }
    };

    const attachPixelCtx = (canvas: { width: number; height: number; _pixels?: Uint8ClampedArray }) => {
      const ctxObj = {
        canvas,
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        fillStyle: '#000000',
        save: () => undefined,
        restore: () => undefined,
        setTransform: () => undefined,
        clearRect: () => {
          canvas._pixels?.fill(0);
        },
        fillRect: (x: number, y: number, w: number, h: number) => {
          const px = canvas._pixels;
          if (!px) return;
          const hex = String(ctxObj.fillStyle).replace('#', '');
          const r = Number.parseInt(hex.slice(0, 2), 16) || 0;
          const g = Number.parseInt(hex.slice(2, 4), 16) || 0;
          const b = Number.parseInt(hex.slice(4, 6), 16) || 0;
          for (let py = y; py < Math.min(canvas.height, y + h); py++) {
            for (let pxX = x; pxX < Math.min(canvas.width, x + w); pxX++) {
              const p = (py * canvas.width + pxX) * 4;
              if (ctxObj.globalCompositeOperation === 'source-in') {
                if (px[p + 3] > 0) {
                  px[p] = r;
                  px[p + 1] = g;
                  px[p + 2] = b;
                }
              } else {
                px[p] = r;
                px[p + 1] = g;
                px[p + 2] = b;
                px[p + 3] = 255;
              }
            }
          }
        },
        createImageData: (w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(w * h * 4),
        }),
        getImageData: (x: number, y: number, w: number, h: number) => {
          const out = new Uint8ClampedArray(w * h * 4);
          const px = canvas._pixels;
          if (px) {
            for (let row = 0; row < h; row++) {
              const srcOff = ((y + row) * canvas.width + x) * 4;
              out.set(px.subarray(srcOff, srcOff + w * 4), row * w * 4);
            }
          }
          return { width: w, height: h, data: out };
        },
        putImageData: (img: ImageData, dx: number, dy: number) => {
          canvas._pixels = new Uint8ClampedArray(canvas.width * canvas.height * 4);
          for (let row = 0; row < img.height; row++) {
            const srcOff = row * img.width * 4;
            const dstOff = ((dy + row) * canvas.width + dx) * 4;
            canvas._pixels.set(img.data.subarray(srcOff, srcOff + img.width * 4), dstOff);
          }
        },
        drawImage: (
          srcCanvas: { width: number; height: number; _pixels?: Uint8ClampedArray },
          sx: number,
          sy: number,
          sw: number,
          sh: number,
          dx: number,
          dy: number
        ) => {
          if (canvas._pixels && srcCanvas._pixels) {
            if (canvas._pixels === layerPixels) {
              drawOps.push(ctxObj.globalCompositeOperation);
            }
            compositeOver(
              canvas._pixels,
              srcCanvas._pixels,
              sx,
              sy,
              sw,
              sh,
              dx,
              dy,
              canvas.width,
              srcCanvas.width
            );
          }
        },
      };
      return ctxObj;
    };

    globalThis.document = {
      createElement: () => {
        const c: { width: number; height: number; _pixels?: Uint8ClampedArray; getContext: () => unknown } = {
          width: W,
          height: H,
          _pixels: new Uint8ClampedArray(W * H * 4),
          getContext: () => attachPixelCtx(c),
        };
        return c;
      },
    } as unknown as Document;

    try {
      const inkBytes = new Uint8Array(W * H * 4);
      for (let y = 0; y < H; y++) {
        const p = (y * W + 8) * 4;
        inkBytes[p] = 43;
        inkBytes[p + 1] = 36;
        inkBytes[p + 2] = 29;
        inkBytes[p + 3] = 255;
      }

      const registry = new CanvasSurfaceRegistry();
      const ctrl = new ColoringLayerController();
      ctrl.registerCustomAsset({
        id: 'custom-coloring-split',
        createdAt: 1,
        trayVisible: true,
        width: W,
        height: H,
        finish: 'matte',
        rgbaBytes: inkBytes.buffer,
      });
      await ctrl.loadPage('custom-coloring-split', registry);
      ctrl.setStayInsideLines(true);

      const layerCanvas = { width: W, height: H, _pixels: layerPixels };
      const layerCtx = attachPixelCtx(layerCanvas) as unknown as CanvasRenderingContext2D;

      expect(
        ctrl.executeFillCommand(layerCtx, W, H, {
          kind: 'fill',
          id: 1,
          layerIndex: 0,
          x: 3,
          y: 8,
          color: '#EE3233',
          seed: 1,
        })
      ).toBe(true);
      expect(drawOps[0]).toBe('source-over');
      // Identical color repeat tap returns false (no duplicate undo)
      expect(
        ctrl.executeFillCommand(layerCtx, W, H, {
          kind: 'fill',
          id: 2,
          layerIndex: 0,
          x: 3,
          y: 8,
          color: '#EE3233',
          seed: 2,
        })
      ).toBe(false);
      // Different color re-fill returns true and stacks on top via source-over
      expect(
        ctrl.executeFillCommand(layerCtx, W, H, {
          kind: 'fill',
          id: 3,
          layerIndex: 0,
          x: 3,
          y: 8,
          color: '#0072B2',
          seed: 3,
        })
      ).toBe(true);
      expect(drawOps).toEqual(['source-over', 'source-over']);
      const sample = (8 * W + 3) * 4;
      expect([layerPixels[sample], layerPixels[sample + 1], layerPixels[sample + 2]]).toEqual([0, 114, 178]);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('serializes concurrent persistCommand calls so slow Mark 1 never truncates fast Mark 2 Eraser', async () => {
    const restoreDoc = makeMockCanvasEnv();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window: unknown }).window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };
    try {
      const committed: Array<{ seq: number; truncateFromSeq?: number; commandCursor: number }> = [];
      let callCount = 0;
      let releaseFirst: () => void = () => undefined;
      const firstGate = new Promise<void>((r) => {
        releaseFirst = r;
      });
      const mockDb = {
        commitArtworkDelta: async (p: {
          commandCursor: number;
          truncateFromSeq?: number;
          appendCmd?: { seq: number };
        }) => {
          callCount += 1;
          // Hold first IDB commit until later commits are queued to verify strict persistTail ordering
          if (callCount === 1) await firstGate;
          committed.push({
            seq: p.appendCmd?.seq ?? -1,
            truncateFromSeq: p.truncateFromSeq,
            commandCursor: p.commandCursor,
          });
        },
        saveArtworkThumbnail: async () => undefined,
        saveArtworkSnapshot: async () => undefined,
      } as unknown as StudioDatabase;

      let deltaCall = 0;
      const mockStack = {
        getDimensions: () => ({ width: 32, height: 32 }),
        getActiveColoringPageId: () => null,
        getActivePaper: () => 'warm_ivory' as const,
        getActiveStrokeCount: () => 0,
        getActivePatternId: () => null,
        getLayerCount: () => 1,
        getLayerCanvases: () => [document.createElement('canvas')],
        getActiveLayerIndex: () => 0,
        getLayerMetaSnapshots: () => [{ visible: true, opacity: 1, blendMode: 'normal' as const }],
        isLineArtVisible: () => true,
        stickers: { getInstances: () => [], getCustomAsset: () => undefined },
        consumeLastMutationDelta: () => {
          deltaCall += 1;
          return deltaCall === 1
            ? {
                dirtyPersistTiles: [{ layer: 0, tx: 0, ty: 0 }],
                replaceAllTiles: false,
                commandCursorDelta: 1,
              }
            : { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: 1 };
        },
        captureSnapshotBuffers: async () => null,
        captureAllPersistTiles: async () => [],
      } as unknown as CanvasStack;

      const session = new ArtworkSessionManager(mockDb, mockStack);
      const prefs = createDefaultPreferences();
      const mkCmd = (id: number, tool: 'crayon' | 'eraser'): StudioCommand => ({
        kind: 'stroke',
        id,
        layerIndex: 0,
        tool,
        color: '#EE3233',
        size: 20,
        opacity: 1,
        symmetry: 'none',
        slotIndex: 0,
        seed: id,
        points: [
          { x: 4, y: 4, p: 0.5, t: 0, a: 0, dt: 0 },
          { x: 12, y: 12, p: 0.5, t: 0, a: 0, dt: 10 },
        ],
      });

      const p1 = session.persistCommand('art-race', mkCmd(1, 'crayon'), prefs);
      const p2 = session.persistCommand('art-race', mkCmd(2, 'eraser'), prefs);
      const p3 = session.persistCommand('art-race', mkCmd(3, 'crayon'), prefs);
      releaseFirst();
      const cursors = await Promise.all([p1, p2, p3]);
      await session.flushPendingPersistence();

      expect(cursors).toEqual([1, 2, 3]);
      expect(committed).toEqual([
        { seq: 0, truncateFromSeq: 0, commandCursor: 1 },
        { seq: 1, truncateFromSeq: 1, commandCursor: 2 },
        { seq: 2, truncateFromSeq: 2, commandCursor: 3 },
      ]);
      expect(session.getArtworkCommandCursor('art-race')).toBe(3);
    } finally {
      restoreDoc();
      (globalThis as { window: unknown }).window = prevWindow;
    }
  });
});
