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
import { ColoringLayerController } from '../../src/render/coloring-layer-controller';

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

  it('writes Stay-Inside glitter bucket fill at (0, 0, ox, oy, rw, rh) without double-offsetting', () => {
    const width = 120;
    const height = 80;
    const lineArt = createDividedLineArt(width, height, 58, 62);
    const map = buildRegionIdMap(lineArt, width, height);
    const putImageCalls: Array<readonly number[]> = [];
    const layerCtx = { canvas: {} } as unknown as CanvasRenderingContext2D;
    const stagingCtx = {
      clearRect: () => undefined,
      drawImage: () => undefined,
      save: () => undefined,
      restore: () => undefined,
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
      }),
      putImageData: (
        _img: ImageData,
        dx: number,
        dy: number,
        dirtyX: number,
        dirtyY: number,
        dw: number,
        dh: number
      ) => {
        putImageCalls.push([dx, dy, dirtyX, dirtyY, dw, dh]);
      },
    };
    const fakeLayerCtx = {
      canvas: {},
      save: () => undefined,
      restore: () => undefined,
      setTransform: () => undefined,
      clearRect: () => undefined,
      drawImage: () => undefined,
    } as unknown as CanvasRenderingContext2D;

    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: () => ({ width: 0, height: 0, getContext: () => stagingCtx }),
    } as unknown as Document;

    try {
      const ctrl = new ColoringLayerController();
      ctrl.setCustomColoringLayer('custom-split', {} as HTMLCanvasElement, map, new CanvasSurfaceRegistry());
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
      expect(putImageCalls).toHaveLength(1);
      // Right-half region has ox > 0; destination offset MUST be (0, 0) while dirty subrect is (ox, oy, rw, rh)
      const [dx, dy, dirtyX, dirtyY, dw, dh] = putImageCalls[0];
      expect(dx).toBe(0);
      expect(dy).toBe(0);
      expect(dirtyX).toBeGreaterThan(50);
      expect(dirtyY).toBeGreaterThanOrEqual(0);
      expect(dw).toBeGreaterThan(40);
      expect(dh).toBeGreaterThan(40);

      // Paint Bucket must ALWAYS obey coloring region outlines even when brush No Spill (`stayInsideLines`) is false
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
        stayInsideLines: false,
      });
      expect(okWithNoSpillOff).toBe(true);
      expect(putImageCalls).toHaveLength(2);
      expect(putImageCalls[1]?.[2]).toBeGreaterThan(50);
      void layerCtx;
    } finally {
      globalThis.document = prevDoc;
    }
  });
});
