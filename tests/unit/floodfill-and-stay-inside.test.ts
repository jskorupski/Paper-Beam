import { describe, expect, it } from 'vitest';
import {
  ALL_COLORING_PAGES,
  getColoringPageById,
  getColoringPagesByTheme,
  STUDIO_THEMES,
} from '../../src/content/coloring';
import { getStampsForTheme, SCENE_STAMPS } from '../../src/content/scene-stamps';
import { freehandFloodFill, whiteCompositeRgb } from '../../src/core/flood-fill';
import {
  buildRegionClipAlphaBuffer,
  buildRegionIdMap,
  fillRegionWithWallDilation,
  keyOutWhiteOcclusionFills,
  snapToNearestRegion,
} from '../../src/core/region-mask';
import { getShapesForTier } from '../../src/core/shapes';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { computeSobelClosedEdgeMask, extractColoringLineArtRgba } from '../../src/render/coloring-converter';
import { ColoringLayerController } from '../../src/render/coloring-layer-controller';
import {
  applyPatternBucketFill,
  fillFreehandRegionWithPatternRgba,
} from '../../src/render/pattern-bucket-fill';
import { getFillTouchedUndoCoords } from '../../src/render/stack-tile-ops';

function createDividedLineArt(
  width: number,
  height: number,
  wallStartX: number,
  wallEndX: number
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const isOuterBorder = x < 4 || x >= width - 4 || y < 4 || y >= height - 4;
      const isCenterWall = x >= wallStartX && x < wallEndX;
      if (isOuterBorder || isCenterWall) {
        rgba[idx] = 43;
        rgba[idx + 1] = 36;
        rgba[idx + 2] = 29;
        rgba[idx + 3] = 255;
      }
    }
  }
  return rgba;
}

describe('Coloring Content, Shapes & Scene Stamps Structural Integrity', () => {
  it('provides 6 themes × 6 SVG coloring pages (36 total) with safe closed geometry and zero external URLs', () => {
    expect(STUDIO_THEMES).toHaveLength(6);
    expect(ALL_COLORING_PAGES).toHaveLength(36);

    const seenIds = new Set<string>();
    for (const theme of STUDIO_THEMES) {
      const pages = getColoringPagesByTheme(theme.id);
      expect(pages).toHaveLength(6);
      for (let i = 1; i < pages.length; i++) {
        expect(pages[i].complexity).toBeGreaterThanOrEqual(pages[i - 1].complexity);
      }
    }

    for (const page of ALL_COLORING_PAGES) {
      expect(seenIds.has(page.id)).toBe(false);
      seenIds.add(page.id);
      expect(getColoringPageById(page.id)?.id).toBe(page.id);
      expect(page.svgBody.trim().length).toBeGreaterThan(20);
      expect(page.svgBody).not.toMatch(/https?:\/\//i);
      expect(page.svgBody).not.toMatch(/<script/i);

      const openGroups = (page.svgBody.match(/<g\b/g) ?? []).length;
      const closeGroups = (page.svgBody.match(/<\/g>/g) ?? []).length;
      expect(openGroups).toBe(closeGroups);

      const strokeMatch = page.svgBody.match(/stroke-width="(\d+(?:\.\d+)?)"/);
      expect(Number(strokeMatch?.[1] ?? '0')).toBeGreaterThanOrEqual(8);
    }
  });

  it('provides 24 curated scene stamps (4 per theme) and progressive tier shape tools', () => {
    expect(SCENE_STAMPS).toHaveLength(24);
    const seen = new Set<string>();
    for (const theme of STUDIO_THEMES) {
      expect(getStampsForTheme(theme.id)).toHaveLength(4);
    }
    for (const stamp of SCENE_STAMPS) {
      expect(seen.has(stamp.id)).toBe(false);
      seen.add(stamp.id);
      expect(stamp.pathData.trim().length).toBeGreaterThan(10);
      expect(stamp.pathData).not.toMatch(/https?:\/\//i);
    }

    const playShapes = getShapesForTier('play');
    const createShapes = getShapesForTier('create');
    const studioShapes = getShapesForTier('studio');
    expect(createShapes.length).toBeGreaterThanOrEqual(playShapes.length);
    expect(studioShapes.length).toBeGreaterThanOrEqual(createShapes.length);
    expect(createShapes).toContain('circle');
    expect(createShapes).toContain('star');
    expect(createShapes).toContain('heart');
  });
});

describe('Stay-Inside-Lines O(1) Region Map & Wall-Only Dilation', () => {
  it('assigns distinct region IDs across an ink wall, snaps ink hits, and fills with 0% cross-region bleed', () => {
    const width = 120;
    const height = 80;
    const lineArt = createDividedLineArt(width, height, 56, 64);
    const map = buildRegionIdMap(lineArt, width, height);

    const leftIdx = 40 * width + 25;
    const wallIdx = 40 * width + 60;
    const rightIdx = 40 * width + 90;

    const leftId = map.ids[leftIdx];
    const wallId = map.ids[wallIdx];
    const rightId = map.ids[rightIdx];

    expect(wallId).toBe(0);
    expect(leftId).toBeGreaterThan(0);
    expect(rightId).toBeGreaterThan(0);
    expect(leftId).not.toBe(rightId);

    const snapped = snapToNearestRegion(map, 60, 40, 12);
    expect(snapped).toBeGreaterThan(0);

    const targetRgba = new Uint8ClampedArray(width * height * 4);
    const changed = fillRegionWithWallDilation(targetRgba, map, leftId, [255, 45, 85, 255], 42);
    expect(changed).toBe(true);

    expect(targetRgba[leftIdx * 4]).toBe(255);
    expect(targetRgba[leftIdx * 4 + 3]).toBe(255);
    // Wall pixels immediately bordering left region receive 1-2px anti-halo dilation
    expect(targetRgba[(40 * width + 56) * 4 + 3]).toBe(255);
    // Zero bleed into neighboring region across the ink wall
    for (let y = 5; y < height - 5; y++) {
      for (let x = 64; x < width - 5; x++) {
        const idx = (y * width + x) * 4;
        expect(targetRgba[idx + 3]).toBe(0);
      }
    }

    const clipAlpha = buildRegionClipAlphaBuffer(map, leftId);
    expect(clipAlpha.length).toBe(width * height * 4);
    expect(clipAlpha[leftIdx * 4 + 3]).toBe(255);
    expect(clipAlpha[rightIdx * 4 + 3]).toBe(0);
  });
});

describe('Freehand Magic Bucket White-Composited Flood Fill & Latency Budget', () => {
  it('distinguishes transparent paper from black ink via white compositing and seals against 1px barriers', () => {
    const transparentBuf = new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 255]);
    expect(whiteCompositeRgb(transparentBuf, 0)).toEqual([255, 255, 255]);
    expect(whiteCompositeRgb(transparentBuf, 4)).toEqual([0, 0, 0]);

    const width = 120;
    const height = 80;
    const canvas = new Uint8ClampedArray(width * height * 4);
    // Closed dark 1px box from x=20..60, y=15..65
    for (let x = 20; x <= 60; x++) {
      for (const y of [15, 65]) {
        const i = (y * width + x) * 4;
        canvas[i] = 43;
        canvas[i + 1] = 36;
        canvas[i + 2] = 29;
        canvas[i + 3] = 255;
      }
    }
    for (let y = 15; y <= 65; y++) {
      for (const x of [20, 60]) {
        const i = (y * width + x) * 4;
        canvas[i] = 43;
        canvas[i + 1] = 36;
        canvas[i + 2] = 29;
        canvas[i + 3] = 255;
      }
    }

    const filled = freehandFloodFill(canvas, width, height, 40, 40, [0, 122, 255, 255]);
    expect(filled).toBe(true);

    // Interior receives fill
    const interiorIdx = (40 * width + 40) * 4;
    expect(canvas[interiorIdx]).toBe(0);
    expect(canvas[interiorIdx + 2]).toBe(255);
    expect(canvas[interiorIdx + 3]).toBe(255);

    // Exterior stays untouched
    const exteriorIdx = (40 * width + 90) * 4;
    expect(canvas[exteriorIdx + 3]).toBe(0);
  });

  it('computes region fill within frame budget on an 800x600 coloring surface', () => {
    const width = 800;
    const height = 600;
    const lineArt = createDividedLineArt(width, height, 396, 404);
    const map = buildRegionIdMap(lineArt, width, height);
    const leftId = map.ids[300 * width + 200];
    const target = new Uint8ClampedArray(width * height * 4);

    const start = performance.now();
    const ok = fillRegionWithWallDilation(target, map, leftId, [255, 196, 0, 255]);
    const elapsedMs = performance.now() - start;

    expect(ok).toBe(true);
    expect(elapsedMs).toBeLessThan(120);
  });

  it('keys out white/cream SVG occlusion fills into transparent paper with crisp un-premultiplied ink edges', () => {
    const rgba = new Uint8ClampedArray([
      43,
      36,
      29,
      255, // crisp ink wall
      252,
      249,
      242,
      255, // cream occlusion fill -> becomes transparent
      255,
      255,
      255,
      255, // pure white occlusion fill -> becomes transparent
      160,
      152,
      144,
      255, // anti-aliased edge -> un-premultiplied dark ink
    ]);
    keyOutWhiteOcclusionFills(rgba);
    expect(rgba[3]).toBe(255);
    expect(rgba[0]).toBe(43);
    expect(rgba[7]).toBe(0);
    expect(rgba[11]).toBe(0);
    expect(rgba[12]).toBe(43);
    expect(rgba[13]).toBe(36);
    expect(rgba[14]).toBe(29);
    expect(rgba[15]).toBeGreaterThan(20);
    expect(rgba[15]).toBeLessThan(200);
  });

  it('re-fills an already opaque freehand shape cleanly on top while keeping destination-over fringes on blank fills', () => {
    const width = 40;
    const height = 40;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = (y * width + x) * 4;
        if (x >= 8 && x < 32 && y >= 8 && y < 32) {
          // Existing opaque red fill inside outline
          rgba[p] = 238;
          rgba[p + 1] = 50;
          rgba[p + 2] = 51;
          rgba[p + 3] = 255;
        } else if (x >= 6 && x < 34 && y >= 6 && y < 34) {
          // Dark border outline
          rgba[p] = 43;
          rgba[p + 1] = 36;
          rgba[p + 2] = 29;
          rgba[p + 3] = 255;
        }
      }
    }

    // Re-fill existing opaque red region with cobalt blue
    const changed = freehandFloodFill(rgba, width, height, 20, 20, [0, 90, 200, 255]);
    expect(changed).toBe(true);
    const centerIdx = (20 * width + 20) * 4;
    expect(rgba[centerIdx]).toBe(0);
    expect(rgba[centerIdx + 1]).toBe(90);
    expect(rgba[centerIdx + 2]).toBe(200);
    expect(rgba[centerIdx + 3]).toBe(255);
    // Border ink remains intact
    const borderIdx = (7 * width + 20) * 4;
    expect(rgba[borderIdx]).toBe(43);
  });

  it('writes Stay-Inside glitter bucket fill in a single (rw, rh) readback without double-offsetting', () => {
    const width = 120;
    const height = 80;
    const lineArt = createDividedLineArt(width, height, 58, 62);
    const map = buildRegionIdMap(lineArt, width, height);
    const getImageCalls: Array<readonly [number, number, number, number]> = [];
    const putImageCalls: Array<readonly [number, number, number]> = [];
    const layerDrawCalls: Array<readonly number[]> = [];
    const stagingCtx = {
      clearRect: () => undefined,
      drawImage: () => undefined,
      save: () => undefined,
      restore: () => undefined,
      getImageData: (x: number, y: number, w: number, h: number) => {
        getImageCalls.push([x, y, w, h]);
        return { data: new Uint8ClampedArray(w * h * 4) };
      },
      putImageData: (img: ImageData, dx: number, dy: number) => {
        putImageCalls.push([dx, dy, img.data.length]);
      },
    };
    const fakeLayerCtx = {
      canvas: {},
      save: () => undefined,
      restore: () => undefined,
      setTransform: () => undefined,
      clearRect: () => undefined,
      drawImage: (
        _src: unknown,
        sx: number,
        sy: number,
        sw: number,
        sh: number,
        dx: number,
        dy: number,
        dw: number,
        dh: number
      ) => {
        layerDrawCalls.push([sx, sy, sw, sh, dx, dy, dw, dh]);
      },
    } as unknown as CanvasRenderingContext2D;

    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: () => ({ width: 0, height: 0, getContext: () => stagingCtx }),
    } as unknown as Document;

    try {
      const ctrl = new ColoringLayerController();
      ctrl.setCustomColoringLayer('custom-split', {} as HTMLCanvasElement, map, new CanvasSurfaceRegistry());
      getImageCalls.length = 0;
      ctrl.setStayInsideLines(true);
      const ok = ctrl.executeFillCommand(fakeLayerCtx, width, height, {
        kind: 'fill',
        id: 1,
        layerIndex: 0,
        x: 90,
        y: 40,
        color: '#00AEEF',
        glitter: true,
        seed: 7,
        stayInsideLines: true,
      });
      expect(ok).toBe(true);
      // Single sub-rect readback (never full 120×80 artboard)
      expect(getImageCalls).toHaveLength(1);
      expect(getImageCalls[0][2]).toBeLessThan(width);
      expect(putImageCalls).toHaveLength(1);
      expect(putImageCalls[0][0]).toBe(0);
      expect(putImageCalls[0][1]).toBe(0);
      // Blits sub-rect (0, 0, rw, rh) directly to (ox, oy, rw, rh) without double-offsetting
      expect(layerDrawCalls).toHaveLength(1);
      const [sx, sy, sw, sh, dx, dy, dw, dh] = layerDrawCalls[0];
      expect(sx).toBe(0);
      expect(sy).toBe(0);
      expect(dx).toBeGreaterThan(50);
      expect(dy).toBeGreaterThanOrEqual(0);
      expect(sw).toBe(dw);
      expect(sh).toBe(dh);
      expect(dw).toBeGreaterThan(40);
      expect(dh).toBeGreaterThan(40);

      // Paint Bucket obeys coloring region outlines when lines are visible even if brush No Spill is OFF
      ctrl.setStayInsideLines(false);
      const okWithNoSpillOff = ctrl.executeFillCommand(fakeLayerCtx, width, height, {
        kind: 'fill',
        id: 2,
        layerIndex: 0,
        x: 90,
        y: 40,
        color: '#FF4F7A',
        glitter: true,
        seed: 11,
        stayInsideLines: true,
      });
      expect(okWithNoSpillOff).toBe(true);
      expect(getImageCalls).toHaveLength(2);
      expect(layerDrawCalls).toHaveLength(2);
      expect(layerDrawCalls[1]?.[4]).toBeGreaterThan(50);

      // When Ink Lines are hidden (`lineArtVisible = false` / `stayInsideLines = false`), bucket fill runs freehand
      ctrl.setLineArtVisible(false);
      expect(ctrl.getActiveRegionMapForFill()).toBeNull();
      const okWithHiddenLines = ctrl.executeFillCommand(fakeLayerCtx, width, height, {
        kind: 'fill',
        id: 3,
        layerIndex: 0,
        x: 90,
        y: 40,
        color: '#275DAD',
        glitter: false,
        seed: 13,
        stayInsideLines: false,
      });
      expect(okWithHiddenLines).toBe(true);
      expect(getImageCalls).toHaveLength(3);
      expect(getImageCalls[2]?.[2]).toBe(width);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('closes 1px freehand gaps and contains semi-opaque white strokes in both solid and pattern flood fill', () => {
    const w = 40;
    const h = 40;
    const makeWhiteBoxWith1pxGap = () => {
      const buf = new Uint8ClampedArray(w * h * 4);
      for (let x = 10; x <= 30; x++) {
        for (const y of [10, 30]) {
          const p = (y * w + x) * 4;
          buf[p] = 255;
          buf[p + 1] = 255;
          buf[p + 2] = 255;
          buf[p + 3] = 110;
        }
      }
      for (let y = 10; y <= 30; y++) {
        if (y === 20) continue; // 1px gap on both vertical walls
        for (const x of [10, 30]) {
          const p = (y * w + x) * 4;
          buf[p] = 255;
          buf[p + 1] = 255;
          buf[p + 2] = 255;
          buf[p + 3] = 110;
        }
      }
      return buf;
    };

    const solidBuf = makeWhiteBoxWith1pxGap();
    expect(freehandFloodFill(solidBuf, w, h, 20, 20, [0, 174, 239, 255])).toBe(true);
    expect(solidBuf[(20 * w + 20) * 4 + 3]).toBe(255);
    expect(solidBuf[(20 * w + 5) * 4 + 3]).toBe(0);

    const patBuf = makeWhiteBoxWith1pxGap();
    const pat = new Uint8ClampedArray([
      238, 50, 51, 255, 255, 200, 0, 255, 0, 174, 239, 255, 43, 36, 29, 255,
    ]);
    expect(fillFreehandRegionWithPatternRgba(patBuf, w, h, 20, 20, pat, 2, 2)).toBe(true);
    expect(patBuf[(20 * w + 20) * 4 + 3]).toBe(255);
    expect(patBuf[(20 * w + 5) * 4 + 3]).toBe(0);
  });

  it('builds union No Spill symmetry masks, honors hidden L2 lines, guards blank Outline Page, and skips rid=0 pattern readbacks', () => {
    const w = 120;
    const h = 80;
    const lineArt = createDividedLineArt(w, h, 56, 64);
    const map = buildRegionIdMap(lineArt, w, h);

    const prevDoc = globalThis.document;
    let getImageCalls = 0;
    let createdCanvases = 0;
    globalThis.document = {
      createElement: () => {
        createdCanvases += 1;
        return {
          width: 0,
          height: 0,
          dataset: {},
          getContext: () => ({
            save: () => undefined,
            restore: () => undefined,
            setTransform: () => undefined,
            clearRect: () => undefined,
            drawImage: () => undefined,
            translate: () => undefined,
            fillRect: () => undefined,
            createPattern: () => ({}),
            createImageData: (iw: number, ih: number) => ({
              data: new Uint8ClampedArray(iw * ih * 4),
              width: iw,
              height: ih,
            }),
            getImageData: (_x: number, _y: number, iw: number, ih: number) => {
              getImageCalls += 1;
              return { data: new Uint8ClampedArray(iw * ih * 4), width: iw, height: ih };
            },
            putImageData: () => undefined,
          }),
        };
      },
    } as unknown as Document;

    try {
      const reg = new CanvasSurfaceRegistry();
      const ctrl = new ColoringLayerController();
      ctrl.setCustomColoringLayer('custom-sym', {} as HTMLCanvasElement, map, reg);

      // Multi-arm symmetry landing in left & right regions builds a union mask covering both
      const locked = ctrl.getLockedStrokeRegions(
        [
          { x: 25, y: 40 },
          { x: 95, y: 40 },
        ],
        reg
      );
      expect(locked.lockedRegionIds).toHaveLength(2);
      expect(locked.clipMask?.surfaceId).toBe('l2-sym-mask');
      ctrl.releaseUnionClipMask(locked.clipMask?.surfaceId, reg);

      // Fill undo bbox uses region bbox when No Spill is OFF & L2 visible, and full sheet when L2 hidden
      ctrl.setStayInsideLines(false);
      ctrl.setLineArtVisible(true);
      const visibleCoords = getFillTouchedUndoCoords({
        x: 25,
        y: 40,
        layerIndex: 0,
        coloring: ctrl,
        logicalWidth: w,
        logicalHeight: h,
      });
      expect(visibleCoords.length).toBeGreaterThan(0);

      ctrl.setLineArtVisible(false);
      expect(ctrl.willLockRegionAt(25, 40)).toBe(false);
      expect(ctrl.getLockedStrokeRegions([{ x: 25, y: 40 }], reg).lockedRegionId).toBe(0);
      expect(ctrl.getActiveRegionMapForFill()).toBeNull();

      // Pattern bucket GPU fast path 1 & rid=0 early exit do 0 getImageData calls
      getImageCalls = 0;
      const fakeTile = { width: 16, height: 16, dataset: {} } as unknown as HTMLCanvasElement;
      const fakeLayerCtx = {
        canvas: {},
        save: () => undefined,
        restore: () => undefined,
        setTransform: () => undefined,
        fillRect: () => undefined,
        createPattern: () => ({}),
      } as unknown as CanvasRenderingContext2D;
      expect(
        applyPatternBucketFill(fakeLayerCtx, w, h, 20, 20, fakeTile, null, 'grid', { layerIsBlank: true })
      ).toBe(true);
      expect(getImageCalls).toBe(0);

      // Thick-ink wall rid=0 early exit skips staging canvas allocation & getImageData
      const solidInk = new Uint8ClampedArray(w * h * 4);
      for (let i = 3; i < solidInk.length; i += 4) solidInk[i] = 255;
      const wallMap = buildRegionIdMap(solidInk, w, h);
      const beforeCanvases = createdCanvases;
      expect(applyPatternBucketFill(fakeLayerCtx, w, h, 60, 40, fakeTile, wallMap)).toBe(false);
      expect(createdCanvases).toBe(beforeCanvases);
      expect(getImageCalls).toBe(0);

      // Blank canvas Outline Page returns regionCount === 0 (< 16 edge pixels)
      const blank = new Uint8ClampedArray(48 * 48 * 4);
      const blankRes = extractColoringLineArtRgba(
        {
          getImageData: () => ({ data: blank, width: 48, height: 48 }),
        } as unknown as CanvasRenderingContext2D,
        48,
        48,
        true
      );
      expect(blankRes.linePixelCount).toBe(0);
      expect(blankRes.regionCount).toBe(0);

      // Faint white stroke on starry_midnight detects edges cleanly when paperBgRgb is midnight blue
      const midnightBox = new Uint8ClampedArray(48 * 48 * 4);
      for (let y = 12; y < 36; y++) {
        for (let x = 12; x < 36; x++) {
          const p = (y * 48 + x) * 4;
          midnightBox[p] = 255;
          midnightBox[p + 1] = 255;
          midnightBox[p + 2] = 255;
          midnightBox[p + 3] = 90;
        }
      }
      const midnightMask = computeSobelClosedEdgeMask(midnightBox, 48, 48, 28, [30, 37, 66]);
      expect(midnightMask[24 * 48 + 12]).toBe(1);
    } finally {
      globalThis.document = prevDoc;
    }
  });
});
