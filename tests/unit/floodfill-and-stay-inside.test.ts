import { describe, expect, it } from 'vitest';
import {
  ALL_COLORING_PAGES,
  getColoringPageById,
  getColoringPagesByTheme,
  STUDIO_THEMES,
} from '../../src/content/coloring';
import { getStampsForTheme, SCENE_STAMPS } from '../../src/content/scene-stamps';
import { CommandHistory } from '../../src/core/command-log';
import { FREEHAND_GAP_CLOSE_ALPHA } from '../../src/core/constants';
import { freehandFloodFill, whiteCompositeRgb } from '../../src/core/flood-fill';
import {
  buildRegionClipAlphaBuffer,
  buildRegionIdMap,
  decodeRegionIdsRle,
  encodeColoringInkAlpha,
  encodeRegionIdsRle,
  fillRegionWithWallDilation,
  keyOutWhiteOcclusionFills,
  snapToNearestRegion,
} from '../../src/core/region-mask';
import { getShapesForTier } from '../../src/core/shapes';
import type { CompiledColoringCacheRow, StickerAsset } from '../../src/core/types';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import {
  computeSobelClosedEdgeMask,
  convertLayersToColoringPageOp,
  extractColoringLineArtBytesOp,
  extractColoringLineArtRgba,
} from '../../src/render/coloring-converter';
import { ColoringLayerController } from '../../src/render/coloring-layer-controller';
import {
  loadCustomColoringAssetToLayer,
  populateTightRegionClipAlpha,
} from '../../src/render/coloring-rasterizer';
import { executeStudioCommand } from '../../src/render/command-runner';
import { executeBucketFillOp } from '../../src/render/layer-ops';
import {
  applyPatternBucketFill,
  fillColoringRegionWithPatternRgba,
  fillFreehandRegionWithPatternRgba,
} from '../../src/render/pattern-bucket-fill';
import { getFillTouchedUndoCoords } from '../../src/render/stack-tile-ops';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import { WetTilePool } from '../../src/render/wet-tile-pool';
import { installSpyCanvasDoc } from './canvas-test-helpers';

function createDividedLineArt(
  width: number,
  height: number,
  wallStartX: number,
  wallEndX: number
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x < 4 || x >= width - 4 || y < 4 || y >= height - 4 || (x >= wallStartX && x < wallEndX)) {
        const idx = (y * width + x) * 4;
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
    const w = 120;
    const h = 80;
    const canvas = new Uint8ClampedArray(w * h * 4);
    const ink = (x: number, y: number) => {
      const i = (y * w + x) * 4;
      canvas[i] = 43;
      canvas[i + 1] = 36;
      canvas[i + 2] = 29;
      canvas[i + 3] = 255;
    };
    for (let x = 20; x <= 60; x++) {
      ink(x, 15);
      ink(x, 65);
    }
    for (let y = 15; y <= 65; y++) {
      ink(20, y);
      ink(60, y);
    }
    expect(freehandFloodFill(canvas, w, h, 40, 40, [0, 122, 255, 255])).toBe(true);
    const interiorIdx = (40 * w + 40) * 4;
    expect([canvas[interiorIdx], canvas[interiorIdx + 2], canvas[interiorIdx + 3]]).toEqual([0, 255, 255]);
    expect(canvas[(40 * w + 90) * 4 + 3]).toBe(0);
  });

  it('computes region fill within frame budget on an 800x600 coloring surface', () => {
    const w = 800;
    const h = 600;
    const map = buildRegionIdMap(createDividedLineArt(w, h, 396, 404), w, h);
    const target = new Uint8ClampedArray(w * h * 4);
    const start = performance.now();
    expect(fillRegionWithWallDilation(target, map, map.ids[300 * w + 200], [255, 196, 0, 255])).toBe(true);
    expect(performance.now() - start).toBeLessThan(120);
  });

  it('keys out white/cream SVG occlusion fills into transparent paper with crisp un-premultiplied ink edges', () => {
    const rgba = new Uint8ClampedArray([
      43, 36, 29, 255, 252, 249, 242, 255, 255, 255, 255, 255, 160, 152, 144, 255,
    ]);
    keyOutWhiteOcclusionFills(rgba);
    expect([rgba[0], rgba[3], rgba[7], rgba[11]]).toEqual([43, 255, 0, 0]);
    expect([rgba[12], rgba[13], rgba[14]]).toEqual([43, 36, 29]);
    expect(rgba[15]).toBeGreaterThan(20);
    expect(rgba[15]).toBeLessThan(200);
  });

  it('re-fills an already opaque freehand shape cleanly on top while keeping destination-over fringes on blank fills', () => {
    const w = 40;
    const rgba = new Uint8ClampedArray(w * w * 4);
    for (let y = 6; y < 34; y++) {
      for (let x = 6; x < 34; x++) {
        const p = (y * w + x) * 4;
        const inner = x >= 8 && x < 32 && y >= 8 && y < 32;
        rgba[p] = inner ? 238 : 43;
        rgba[p + 1] = inner ? 50 : 36;
        rgba[p + 2] = inner ? 51 : 29;
        rgba[p + 3] = 255;
      }
    }
    expect(freehandFloodFill(rgba, w, w, 20, 20, [0, 90, 200, 255])).toBe(true);
    const c = (20 * w + 20) * 4;
    expect([rgba[c], rgba[c + 1], rgba[c + 2], rgba[c + 3]]).toEqual([0, 90, 200, 255]);
    expect(rgba[(7 * w + 20) * 4]).toBe(43);
  });

  it('writes Stay-Inside glitter bucket fill in a single (rw, rh) readback without double-offsetting', () => {
    const width = 120;
    const height = 80;
    const map = buildRegionIdMap(createDividedLineArt(width, height, 58, 62), width, height);
    const getImageCalls: Array<readonly [number, number, number, number]> = [];
    const putImageCalls: Array<readonly [number, number, number]> = [];
    const layerDrawCalls: Array<readonly number[]> = [];
    const env = installSpyCanvasDoc({
      onGetImage: (x, y, w, h) => {
        getImageCalls.push([x, y, w, h]);
        return undefined;
      },
      onPutImage: (dx, dy, len) => putImageCalls.push([dx, dy, len]),
    });
    const fakeLayerCtx = {
      canvas: {},
      save: env.noop,
      restore: env.noop,
      setTransform: env.noop,
      clearRect: env.noop,
      drawImage: (_src: unknown, ...coords: number[]) => layerDrawCalls.push(coords),
    } as unknown as CanvasRenderingContext2D;

    try {
      const ctrl = new ColoringLayerController();
      ctrl.setCustomColoringLayer('custom-split', {} as HTMLCanvasElement, map, new CanvasSurfaceRegistry());
      getImageCalls.length = 0;
      ctrl.setStayInsideLines(true);
      expect(
        ctrl.executeFillCommand(fakeLayerCtx, width, height, {
          kind: 'fill',
          id: 1,
          layerIndex: 0,
          x: 90,
          y: 40,
          color: '#00AEEF',
          glitter: true,
          seed: 7,
          stayInsideLines: true,
        })
      ).toBe(true);
      expect(getImageCalls).toHaveLength(1);
      expect(getImageCalls[0][2]).toBeLessThan(width);
      expect(putImageCalls).toHaveLength(1);
      expect(putImageCalls[0].slice(0, 2)).toEqual([0, 0]);
      const [sx, sy, sw, sh, dx, dy, dw, dh] = layerDrawCalls[0];
      expect([sx, sy, sw, sh]).toEqual([0, 0, dw, dh]);
      expect(dx).toBeGreaterThan(50);
      expect(dy).toBeGreaterThanOrEqual(0);
      expect(dw).toBeGreaterThan(40);
      expect(dh).toBeGreaterThan(40);

      ctrl.setStayInsideLines(false);
      expect(
        ctrl.executeFillCommand(fakeLayerCtx, width, height, {
          kind: 'fill',
          id: 2,
          layerIndex: 0,
          x: 90,
          y: 40,
          color: '#FF4F7A',
          glitter: true,
          seed: 11,
          stayInsideLines: true,
        })
      ).toBe(true);
      expect(getImageCalls).toHaveLength(2);
      expect(layerDrawCalls[1]?.[4]).toBeGreaterThan(50);

      ctrl.setLineArtVisible(false);
      expect(ctrl.getActiveRegionMapForFill()).toBeNull();
      expect(
        ctrl.executeFillCommand(fakeLayerCtx, width, height, {
          kind: 'fill',
          id: 3,
          layerIndex: 0,
          x: 90,
          y: 40,
          color: '#275DAD',
          glitter: false,
          seed: 13,
          stayInsideLines: false,
        })
      ).toBe(true);
      expect(getImageCalls).toHaveLength(3);
      expect(getImageCalls[2]?.[2]).toBe(width);
    } finally {
      env.restore();
    }
  });

  it('closes 1px freehand gaps and contains semi-opaque white/pale strokes in solid and pattern fill', () => {
    const w = 40;
    const makeBox = (rgb: readonly [number, number, number], alpha: number, gap: number) => {
      const buf = new Uint8ClampedArray(w * w * 4);
      const set = (x: number, y: number) => {
        const p = (y * w + x) * 4;
        buf[p] = rgb[0];
        buf[p + 1] = rgb[1];
        buf[p + 2] = rgb[2];
        buf[p + 3] = alpha;
      };
      for (let i = 10; i <= 30; i++) {
        if (i >= 20 && i < 20 + gap) continue;
        set(i, 10);
        set(i, 30);
        set(10, i);
        set(30, i);
      }
      return buf;
    };
    const solidBuf = makeBox([255, 255, 255], 110, 1);
    expect(freehandFloodFill(solidBuf, w, w, 20, 20, [0, 174, 239, 255])).toBe(true);
    expect(solidBuf[(20 * w + 20) * 4 + 3]).toBe(255);
    expect(solidBuf[(20 * w + 5) * 4 + 3]).toBe(0);

    const patBuf = makeBox([255, 255, 255], 110, 1);
    const pat = new Uint8ClampedArray([
      238, 50, 51, 255, 255, 200, 0, 255, 0, 174, 239, 255, 43, 36, 29, 255,
    ]);
    expect(fillFreehandRegionWithPatternRgba(patBuf, w, w, 20, 20, pat, 2, 2)).toBe(true);
    expect(patBuf[(20 * w + 20) * 4 + 3]).toBe(255);
    expect(patBuf[(20 * w + 5) * 4 + 3]).toBe(0);

    // 50% pale stroke barrier on dark paper seals 1px gaps; 2px gaps & alpha < 48 leak cleanly
    const pale50 = makeBox([250, 248, 240], 128, 1);
    expect(freehandFloodFill(pale50, w, w, 20, 20, [0, 174, 239, 255])).toBe(true);
    expect(pale50[(20 * w + 5) * 4 + 3]).toBe(0);
    const gap2 = makeBox([250, 248, 240], FREEHAND_GAP_CLOSE_ALPHA, 2);
    expect(freehandFloodFill(gap2, w, w, 20, 20, [0, 174, 239, 255])).toBe(true);
    expect(gap2[(20 * w + 5) * 4 + 3]).toBe(255);
    const sub48 = makeBox([250, 248, 240], FREEHAND_GAP_CLOSE_ALPHA - 1, 0);
    expect(freehandFloodFill(sub48, w, w, 20, 20, [0, 174, 239, 255])).toBe(true);
    expect(sub48[(20 * w + 5) * 4 + 3]).toBe(255);
  });

  it('builds union No Spill symmetry masks, honors hidden L2 lines, guards blank Outline Page, and skips rid=0 pattern readbacks', () => {
    const w = 120;
    const h = 80;
    const map = buildRegionIdMap(createDividedLineArt(w, h, 56, 64), w, h);
    const env = installSpyCanvasDoc();
    try {
      const reg = new CanvasSurfaceRegistry();
      const ctrl = new ColoringLayerController();
      ctrl.setCustomColoringLayer('custom-sym', {} as HTMLCanvasElement, map, reg);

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

      ctrl.setStayInsideLines(false);
      ctrl.setLineArtVisible(true);
      expect(
        getFillTouchedUndoCoords({
          x: 25,
          y: 40,
          layerIndex: 0,
          coloring: ctrl,
          logicalWidth: w,
          logicalHeight: h,
        }).length
      ).toBeGreaterThan(0);

      ctrl.setLineArtVisible(false);
      expect(ctrl.willLockRegionAt(25, 40)).toBe(false);
      expect(ctrl.getLockedStrokeRegions([{ x: 25, y: 40 }], reg).lockedRegionId).toBe(0);
      expect(ctrl.getActiveRegionMapForFill()).toBeNull();

      env.state.getImageCalls = 0;
      const fakeTile = { width: 16, height: 16, dataset: {} } as unknown as HTMLCanvasElement;
      const fakeLayerCtx = {
        canvas: {},
        save: env.noop,
        restore: env.noop,
        setTransform: env.noop,
        fillRect: env.noop,
        createPattern: () => ({}),
      } as unknown as CanvasRenderingContext2D;
      expect(
        applyPatternBucketFill(fakeLayerCtx, w, h, 20, 20, fakeTile, null, 'grid', { layerIsBlank: true })
      ).toBe(true);
      expect(env.state.getImageCalls).toBe(0);

      const wallMap = buildRegionIdMap(new Uint8ClampedArray(w * h * 4).fill(255), w, h);
      const beforeCanvases = env.state.created.length;
      expect(applyPatternBucketFill(fakeLayerCtx, w, h, 60, 40, fakeTile, wallMap)).toBe(false);
      expect(env.state.created.length).toBe(beforeCanvases);
      expect(env.state.getImageCalls).toBe(0);

      const blankRes = extractColoringLineArtRgba(
        {
          getImageData: () => ({ data: new Uint8ClampedArray(48 * 48 * 4), width: 48, height: 48 }),
        } as never,
        48,
        48,
        true
      );
      expect([blankRes.linePixelCount, blankRes.regionCount]).toEqual([0, 0]);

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
      expect(computeSobelClosedEdgeMask(midnightBox, 48, 48, 28, [30, 37, 66])[24 * 48 + 12]).toBe(1);
    } finally {
      env.restore();
    }
  });

  it('handles Uint16Array regionMap > 254 (rid=300) across RLE, snap, fill, clip mask, and pattern fill', () => {
    const w = 82;
    const h = 66;
    const ink = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x % 4 < 2 || y % 4 < 2) ink[(y * w + x) * 4 + 3] = 255;
      }
    }
    const map = buildRegionIdMap(ink, w, h);
    expect(map.ids).toBeInstanceOf(Uint16Array);
    expect(map.regions).toHaveLength(320);

    const b300 = map.regions[299];
    const b299 = map.regions[298];
    expect(b300.id).toBe(300);
    expect(snapToNearestRegion(map, b300.minX, b300.minY)).toBe(300);

    const rle = encodeRegionIdsRle(map.ids);
    expect(rle.isU16).toBe(true);
    const decoded = decodeRegionIdsRle(true, rle.bytes, w * h);
    expect(decoded).toBeInstanceOf(Uint16Array);
    expect(decoded[b300.minY * w + b300.minX]).toBe(300);

    const paint = new Uint8ClampedArray(w * h * 4);
    expect(fillRegionWithWallDilation(paint, map, 300, [255, 45, 85, 255])).toBe(true);
    expect(paint[(b300.minY * w + b300.minX) * 4]).toBe(255);
    expect(paint[(b299.minY * w + b299.minX) * 4 + 3]).toBe(0);

    const clipFull = buildRegionClipAlphaBuffer(map, 300);
    expect(clipFull[(b300.minY * w + b300.minX) * 4 + 3]).toBe(255);
    expect(clipFull[(b299.minY * w + b299.minX) * 4 + 3]).toBe(0);

    const tight = new Uint8ClampedArray(10 * 10 * 4);
    populateTightRegionClipAlpha(tight, map, 300, b300.minX - 2, b300.minY - 2, 10, 10);
    expect(tight[(2 * 10 + 2) * 4 + 3]).toBe(255);

    const patPaint = new Uint8ClampedArray(w * h * 4);
    const pat = new Uint8ClampedArray([
      10, 200, 90, 255, 240, 180, 0, 255, 20, 80, 240, 255, 255, 60, 60, 255,
    ]);
    expect(fillColoringRegionWithPatternRgba(patPaint, map, 300, pat, 2, 2)).toBe(true);
    expect(patPaint[(b300.minY * w + b300.minX) * 4 + 3]).toBe(255);
    expect(patPaint[(b299.minY * w + b299.minX) * 4 + 3]).toBe(0);
  });

  it('preserves hidden L2 (lineArtVisible=false) stayInsideLines parity through executeBucketFillOp and Replay', () => {
    const readWidths: number[] = [];
    const env = installSpyCanvasDoc({
      onGetImage: (_x, _y, iw) => {
        readWidths.push(iw);
        return undefined;
      },
    });
    try {
      const w = 100;
      const h = 60;
      const map = buildRegionIdMap(createDividedLineArt(w, h, 48, 52), w, h);
      const reg = new CanvasSurfaceRegistry();
      const ctrl = new ColoringLayerController();
      ctrl.setCustomColoringLayer('custom-vis', {} as HTMLCanvasElement, map, reg);
      const history = new CommandHistory();
      const layerRects: number[][] = [];
      const layerCtx = {
        canvas: { width: w, height: h },
        save: env.noop,
        restore: env.noop,
        setTransform: env.noop,
        clearRect: env.noop,
        drawImage: env.noop,
        fillRect: (...args: number[]) => layerRects.push(args),
        createPattern: () => ({}),
      } as unknown as CanvasRenderingContext2D;
      const patTile = { width: 16, height: 16, dataset: {} } as unknown as HTMLCanvasElement;

      ctrl.setLineArtVisible(false);
      const baseOp = {
        x: 20,
        y: 30,
        color: '#EE3233',
        tier: 'create' as const,
        glitter: false,
        activeLayerIndex: 0,
        baseSeed: 1,
        logicalWidth: w,
        logicalHeight: h,
        layerCtx,
        registry: reg,
        history,
        coloring: ctrl,
        ripples: [],
        resolvePatternTile: () => patTile,
      };
      const solidCmd = executeBucketFillOp({ ...baseOp, patternId: null });
      const patCmd = executeBucketFillOp({ ...baseOp, patternId: 'pat-polka', layerIsBlank: true });
      expect(solidCmd?.stayInsideLines).toBe(false);
      expect(patCmd?.stayInsideLines).toBe(false);

      ctrl.setLineArtVisible(true);
      readWidths.length = 0;
      layerRects.length = 0;
      const host = {
        registry: reg,
        wetPool: new WetTilePool(),
        coloring: ctrl,
        stickers: new StickerLayerManager(),
        customPatternTiles: new Map([['pat-polka', patTile]]),
        getLogicalSize: () => ({ width: w, height: h }),
        getLayerCtx: () => layerCtx,
        getAllLayerCtxs: () => [layerCtx],
        setActivePaper: env.noop,
        clearSelectedSticker: env.noop,
        isLayerBlank: () => true,
      };
      if (solidCmd) executeStudioCommand(host, solidCmd);
      if (patCmd) executeStudioCommand(host, patCmd);
      expect(readWidths[0]).toBe(w);
      expect(layerRects[0]).toEqual([0, 0, w, h]);
    } finally {
      env.restore();
    }
  });

  it('guards loadEpoch races, newest-first prefix scan, active-stroke crisp deferral, and converter options/hardening', async () => {
    const prevImg = (globalThis as { Image?: unknown }).Image;
    let customReadData: Uint8ClampedArray | null = null;
    const env = installSpyCanvasDoc({ onGetImage: () => customReadData ?? undefined });
    const pendingImgs: Array<{ onload?: () => void; src: string }> = [];
    (globalThis as { Image: unknown }).Image = class {
      onload?: () => void;
      private _src = '';
      get src() {
        return this._src;
      }
      set src(v: string) {
        this._src = v;
        pendingImgs.push(this);
      }
    };

    try {
      const reg = new CanvasSurfaceRegistry();
      const ctrl = new ColoringLayerController();
      const w = 60;
      const h = 40;
      const pageA = ALL_COLORING_PAGES[0].id;
      const pageB = ALL_COLORING_PAGES[1].id;
      const ink = createDividedLineArt(w, h, 28, 32);
      const map = buildRegionIdMap(ink, w, h);
      const alphaRle = encodeColoringInkAlpha(ink);
      const regRle = encodeRegionIdsRle(map.ids);
      const row: CompiledColoringCacheRow = {
        pageKey: 'k',
        width: w,
        height: h,
        alphaRleBytes: alphaRle.slice().buffer,
        regionIsU16: regRle.isU16,
        regionIdsRleBytes: regRle.bytes.slice().buffer,
        regions: map.regions,
        lastUsedAt: 1,
      };
      const mkPl = (dx: number, dy: number, drawW: number, drawH: number) => ({
        orientation: 'landscape' as const,
        dx,
        dy,
        drawW,
        drawH,
      });
      ctrl.restoreFromCompiledRow(
        pageA,
        row,
        reg,
        `${pageA}:${w}x${h}:landscape:0,0,60x40`,
        mkPl(0, 0, 60, 40)
      );
      ctrl.restoreFromCompiledRow(
        pageA,
        row,
        reg,
        `${pageA}:${w}x${h}:landscape:4,4,52x32`,
        mkPl(4, 4, 52, 32)
      );
      expect(ctrl.applyCachedPageSync(pageA, reg, w, h)).toBe(true);
      expect(ctrl.getPlacementLayout()?.dx).toBe(4);

      const storeBox: { resolve: ((v: CompiledColoringCacheRow | null) => void) | null } = { resolve: null };
      ctrl.setCacheStore({
        getCompiledColoringPage: () =>
          new Promise((r) => {
            storeBox.resolve = r;
          }),
        putCompiledColoringPage: async () => undefined,
      });
      for (const interrupt of ['cache', 'origin', 'custom'] as const) {
        const pending = ctrl.loadPage(pageB, reg, w, h);
        if (interrupt === 'cache') ctrl.applyCachedPageSync(pageA, reg, w, h);
        else if (interrupt === 'origin')
          ctrl.restoreOriginLineArt(w, h, alphaRle, map, 'origin-id', null, reg);
        else ctrl.setCustomColoringLayer('custom-id', {} as HTMLCanvasElement, map, reg);
        storeBox.resolve?.(row);
        await pending;
        expect(ctrl.getActivePageId()).toBe(
          interrupt === 'cache' ? pageA : interrupt === 'origin' ? 'origin-id' : 'custom-id'
        );
      }

      const flushMicrotasks = async () => {
        await Promise.resolve();
        await Promise.resolve();
      };
      let crispCount = 0;
      let strokeActive = true;
      ctrl.setOnCrispRefresh(() => (crispCount += 1));
      ctrl.setHasActiveStrokes(() => strokeActive);
      ctrl.applyCachedPageSync(pageA, reg, w, h);
      pendingImgs.length = 0;
      ctrl.remapToDimensions(80, 60, { dx: 0, dy: 0, drawW: 80, drawH: 60, scale: 1 }, reg);
      pendingImgs[0]?.onload?.();
      await flushMicrotasks();
      expect(crispCount).toBe(0);

      strokeActive = false;
      ctrl.flushPendingCrispRefresh();
      const verBefore = ctrl.getLineArtVersion();
      pendingImgs[1]?.onload?.();
      await flushMicrotasks();
      expect(crispCount).toBe(1);
      expect(ctrl.getLineArtVersion()).toBe(verBefore + 1);

      ctrl.remapToDimensions(90, 60, { dx: 0, dy: 0, drawW: 90, drawH: 60, scale: 1 }, reg);
      const staleImg = pendingImgs[pendingImgs.length - 1];
      ctrl.remapToDimensions(90, 60, { dx: 6, dy: 2, drawW: 78, drawH: 56, scale: 0.9 }, reg);
      staleImg?.onload?.();
      await flushMicrotasks();
      expect(crispCount).toBe(1);

      let stickerRenders = 0;
      const fakeStickers = { renderToContext: () => (stickerRenders += 1) } as unknown as StickerLayerManager;
      const tinyBuf = new Uint8ClampedArray(24 * 24 * 4);
      tinyBuf[(12 * 24 + 12) * 4 + 3] = 255;
      customReadData = tinyBuf;
      expect(
        convertLayersToColoringPageOp(
          [{} as HTMLCanvasElement, {} as HTMLCanvasElement],
          [true, true],
          2,
          24,
          24,
          ctrl,
          reg,
          {
            activePaper: 'starry_midnight',
            layerOpacity: [0.7, 0.4],
            layerBlendMode: ['multiply', 'screen'],
            stickers: fakeStickers,
          }
        )
      ).toBe(0);
      expect(env.state.fills).toContain('rgb(30, 37, 66)');
      expect(env.state.ops).toEqual(expect.arrayContaining(['multiply', 'screen']));
      expect(env.state.alphas).toEqual(expect.arrayContaining([0.7, 0.4]));
      expect(stickerRenders).toBe(1);
      expect(
        extractColoringLineArtBytesOp([{} as HTMLCanvasElement], [true], 1, 24, 24, reg).regionCount
      ).toBe(0);

      const resizedRead = new Uint8ClampedArray(20 * 16 * 4);
      resizedRead[3] = 60;
      resizedRead[7] = 43;
      customReadData = resizedRead;
      const customAsset: StickerAsset = {
        id: 'custom-coloring-resize',
        createdAt: 1,
        trayVisible: false,
        finish: 'matte',
        width: 10,
        height: 8,
        rgbaBytes: new ArrayBuffer(10 * 8 * 4),
      };
      const loaded = loadCustomColoringAssetToLayer(customAsset, reg, 20, 16);
      expect([loaded.rgbaBytes[3], loaded.rgbaBytes[7]]).toEqual([99, 43]);
      expect(loaded.regionMap.ids[0]).toBe(0);
      expect(loaded.regionMap.ids[1]).toBeGreaterThan(0);
    } finally {
      env.restore();
      if (prevImg === undefined) delete (globalThis as { Image?: unknown }).Image;
      else (globalThis as { Image: unknown }).Image = prevImg;
    }
  });
});
