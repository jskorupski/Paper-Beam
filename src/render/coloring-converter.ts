import { buildRegionIdMap, type RegionIdMap } from '../core/region-mask';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';

export const EDGE_GRADIENT_THRESHOLD = 28;

const INK_R = 43;
const INK_G = 36;
const INK_B = 29;

function sobelMag(
  ch: Uint8Array,
  r0: number,
  r1: number,
  r2: number,
  x0: number,
  x1: number,
  x2: number
): number {
  const gx = -ch[r0 + x0] + ch[r0 + x2] - 2 * ch[r1 + x0] + 2 * ch[r1 + x2] - ch[r2 + x0] + ch[r2 + x2];
  const gy = -ch[r0 + x0] - 2 * ch[r0 + x1] - ch[r0 + x2] + ch[r2 + x0] + 2 * ch[r2 + x1] + ch[r2 + x2];
  return (Math.abs(gx) + Math.abs(gy)) * 0.25;
}

/**
 * Converts an RGBA buffer into closed binary coloring-line edges (`0` = fillable, `1` = ink wall)
 * using multi-channel RGBA Sobel edge detection followed by 1 pass of 3x3 morphological closing
 * (dilate -> erode) so pastel/yellow/white strokes and color boundaries seal into crisp outlines.
 */
export function computeSobelClosedEdgeMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  threshold = EDGE_GRADIENT_THRESHOLD
): Uint8Array {
  const total = width * height;
  const closed = new Uint8Array(total);
  if (width < 3 || height < 3 || rgba.length < total * 4) return closed;

  const chR = new Uint8Array(total);
  const chG = new Uint8Array(total);
  const chB = new Uint8Array(total);
  const chA = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const a = rgba[p + 3];
    chA[i] = a;
    if (a === 0) {
      chR[i] = 252;
      chG[i] = 249;
      chB[i] = 242;
    } else if (a === 255) {
      chR[i] = rgba[p];
      chG[i] = rgba[p + 1];
      chB[i] = rgba[p + 2];
    } else {
      const inv = 255 - a;
      chR[i] = ((rgba[p] * a + 252 * inv + 127) / 255) | 0;
      chG[i] = ((rgba[p + 1] * a + 249 * inv + 127) / 255) | 0;
      chB[i] = ((rgba[p + 2] * a + 242 * inv + 127) / 255) | 0;
    }
  }

  const edges = new Uint8Array(total);
  for (let y = 0; y < height; y++) {
    const y0 = y > 0 ? y - 1 : 0;
    const y1 = y;
    const y2 = y + 1 < height ? y + 1 : height - 1;
    const r0 = y0 * width;
    const r1 = y1 * width;
    const r2 = y2 * width;

    for (let x = 0; x < width; x++) {
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x;
      const x2 = x + 1 < width ? x + 1 : width - 1;

      const mag = Math.max(
        sobelMag(chR, r0, r1, r2, x0, x1, x2),
        sobelMag(chG, r0, r1, r2, x0, x1, x2),
        sobelMag(chB, r0, r1, r2, x0, x1, x2),
        sobelMag(chA, r0, r1, r2, x0, x1, x2) * 1.35
      );
      if (mag > threshold) {
        edges[r1 + x] = 1;
      }
    }
  }

  // Morphological closing pass 1: 3x3 dilation
  const dilated = new Uint8Array(total);
  for (let y = 0; y < height; y++) {
    const y0 = y > 0 ? y - 1 : 0;
    const y2 = y + 1 < height ? y + 1 : height - 1;
    for (let x = 0; x < width; x++) {
      const x0 = x > 0 ? x - 1 : 0;
      const x2 = x + 1 < width ? x + 1 : width - 1;
      let hit = 0;
      for (let ny = y0; ny <= y2 && !hit; ny++) {
        const row = ny * width;
        for (let nx = x0; nx <= x2; nx++) {
          if (edges[row + nx] === 1) {
            hit = 1;
            break;
          }
        }
      }
      dilated[y * width + x] = hit;
    }
  }

  // Morphological closing pass 2: 3x3 erosion
  for (let y = 0; y < height; y++) {
    const y0 = y > 0 ? y - 1 : 0;
    const y2 = y + 1 < height ? y + 1 : height - 1;
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (dilated[idx] === 0) continue;
      const x0 = x > 0 ? x - 1 : 0;
      const x2 = x + 1 < width ? x + 1 : width - 1;
      let allSet = 1;
      for (let ny = y0; ny <= y2 && allSet; ny++) {
        const row = ny * width;
        for (let nx = x0; nx <= x2; nx++) {
          if (dilated[row + nx] === 0) {
            allSet = 0;
            break;
          }
        }
      }
      closed[idx] = allSet;
    }
  }

  return closed;
}

/**
 * Extracts monochrome `#2B241D` coloring line-art RGBA bytes in CPU RAM directly without
 * allocating intermediate GPU canvases or extra readbacks.
 */
export function extractColoringLineArtRgba(
  sourceCtx: CanvasRenderingContext2D,
  width: number,
  height: number,
  buildRegions = true
): {
  rgba: Uint8ClampedArray;
  regionMap: RegionIdMap | null;
  linePixelCount: number;
  regionCount: number;
} {
  const sourceImg = sourceCtx.getImageData(0, 0, width, height);
  const mask = computeSobelClosedEdgeMask(sourceImg.data, width, height, EDGE_GRADIENT_THRESHOLD);
  const rgba = new Uint8ClampedArray(width * height * 4);
  let linePixelCount = 0;

  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 1) {
      const p = i * 4;
      rgba[p] = INK_R;
      rgba[p + 1] = INK_G;
      rgba[p + 2] = INK_B;
      rgba[p + 3] = 255;
      linePixelCount += 1;
    }
  }

  const regionMap = buildRegions ? buildRegionIdMap(rgba, width, height) : null;
  return {
    rgba,
    regionMap,
    linePixelCount,
    regionCount: regionMap ? regionMap.regions.length : 0,
  };
}

/**
 * Converts a painted canvas layer into clean `#2B241D` coloring line art on `l2-coloring-lines`
 * and builds its O(1) `RegionIdMap` for Stay-Inside-Lines and Magic Bucket filling.
 */
export function convertPaintToColoringLines(
  sourceCtx: CanvasRenderingContext2D,
  width: number,
  height: number,
  registry: CanvasSurfaceRegistry,
  surfaceId = 'l2-coloring-lines'
): {
  lineArtCanvas: HTMLCanvasElement;
  regionMap: RegionIdMap;
  linePixelCount: number;
  regionCount: number;
} {
  const extracted = extractColoringLineArtRgba(sourceCtx, width, height, true);
  const lineArtCanvas = registry.allocateCanvas(surfaceId, width, height);
  const ctx = lineArtCanvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D context for converted coloring line art');
  }

  const outImg = ctx.createImageData(width, height);
  outImg.data.set(extracted.rgba);
  ctx.putImageData(outImg, 0, 0);
  const regionMap = extracted.regionMap ?? buildRegionIdMap(extracted.rgba, width, height);

  return {
    lineArtCanvas,
    regionMap,
    linePixelCount: extracted.linePixelCount,
    regionCount: regionMap.regions.length,
  };
}
