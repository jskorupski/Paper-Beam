import { buildRegionIdMap, type RegionIdMap } from '../core/region-mask';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';

export const EDGE_GRADIENT_THRESHOLD = 35;

const INK_R = 43;
const INK_G = 36;
const INK_B = 29;

/**
 * Converts an RGBA buffer into closed binary coloring-line edges (`0` = fillable, `1` = ink wall)
 * using 3x3 Sobel edge detection followed by 1 pass of 3x3 morphological closing (dilate -> erode)
 * so tiny 1px stroke gaps seal cleanly into fillable regions. Pure TS, zero DOM.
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

  const lum = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const a = rgba[p + 3];
    if (a === 0) {
      lum[i] = 250;
    } else {
      const rgbLum = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      lum[i] = a === 255 ? rgbLum : (rgbLum * a + 250 * (255 - a)) / 255;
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

      const p00 = lum[r0 + x0];
      const p01 = lum[r0 + x1];
      const p02 = lum[r0 + x2];
      const p10 = lum[r1 + x0];
      const p12 = lum[r1 + x2];
      const p20 = lum[r2 + x0];
      const p21 = lum[r2 + x1];
      const p22 = lum[r2 + x2];

      const gx = -p00 + p02 - 2 * p10 + 2 * p12 - p20 + p22;
      const gy = -p00 - 2 * p01 - p02 + p20 + 2 * p21 + p22;
      const mag = (Math.abs(gx) + Math.abs(gy)) >> 2;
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
  const sourceImg = sourceCtx.getImageData(0, 0, width, height);
  const mask = computeSobelClosedEdgeMask(sourceImg.data, width, height, EDGE_GRADIENT_THRESHOLD);

  const lineArtCanvas = registry.allocateCanvas(surfaceId, width, height);
  const ctx = lineArtCanvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D context for converted coloring line art');
  }

  const outImg = ctx.createImageData(width, height);
  const out = outImg.data;
  let linePixelCount = 0;

  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 1) {
      const p = i * 4;
      out[p] = INK_R;
      out[p + 1] = INK_G;
      out[p + 2] = INK_B;
      out[p + 3] = 255;
      linePixelCount += 1;
    }
  }

  ctx.putImageData(outImg, 0, 0);
  const regionMap = buildRegionIdMap(out, width, height);

  return {
    lineArtCanvas,
    regionMap,
    linePixelCount,
    regionCount: regionMap.regions.length,
  };
}
