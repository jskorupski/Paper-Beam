import { buildRegionIdMap, type RegionIdMap } from '../core/region-mask';
import { compressRgba32 } from '../core/rle-codec';
import type { LayerBlendMode, PaperId } from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import { getPaperBaseRgb } from './paper-textures';
import type { StickerLayerManager } from './sticker-layer';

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
  threshold = EDGE_GRADIENT_THRESHOLD,
  paperBgRgb: readonly [number, number, number] = [252, 249, 242]
): Uint8Array {
  const total = width * height;
  const closed = new Uint8Array(total);
  if (width < 3 || height < 3 || rgba.length < total * 4) return closed;

  const [bgR, bgG, bgB] = paperBgRgb;
  const chR = new Uint8Array(total);
  const chG = new Uint8Array(total);
  const chB = new Uint8Array(total);
  const chA = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const a = rgba[p + 3];
    chA[i] = a;
    if (a === 0) {
      chR[i] = bgR;
      chG[i] = bgG;
      chB[i] = bgB;
    } else if (a === 255) {
      chR[i] = rgba[p];
      chG[i] = rgba[p + 1];
      chB[i] = rgba[p + 2];
    } else {
      const inv = 255 - a;
      chR[i] = ((rgba[p] * a + bgR * inv + 127) / 255) | 0;
      chG[i] = ((rgba[p + 1] * a + bgG * inv + 127) / 255) | 0;
      chB[i] = ((rgba[p + 2] * a + bgB * inv + 127) / 255) | 0;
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
const MIN_OUTLINE_EDGE_PIXELS = 16;

export function extractColoringLineArtRgba(
  sourceCtx: CanvasRenderingContext2D,
  width: number,
  height: number,
  buildRegions = true,
  paperBgRgb: readonly [number, number, number] = [252, 249, 242]
): {
  rgba: Uint8ClampedArray;
  regionMap: RegionIdMap | null;
  linePixelCount: number;
  regionCount: number;
} {
  const sourceImg = sourceCtx.getImageData(0, 0, width, height);
  const mask = computeSobelClosedEdgeMask(sourceImg.data, width, height, EDGE_GRADIENT_THRESHOLD, paperBgRgb);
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

  const hasEdges = linePixelCount >= MIN_OUTLINE_EDGE_PIXELS;
  const regionMap = buildRegions && hasEdges ? buildRegionIdMap(rgba, width, height) : null;
  return {
    rgba,
    regionMap,
    linePixelCount,
    regionCount: hasEdges && regionMap ? regionMap.regions.length : 0,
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
  surfaceId = 'l2-coloring-lines',
  paperBgRgb: readonly [number, number, number] = [252, 249, 242]
): {
  lineArtCanvas: HTMLCanvasElement;
  regionMap: RegionIdMap;
  linePixelCount: number;
  regionCount: number;
} {
  const extracted = extractColoringLineArtRgba(sourceCtx, width, height, true, paperBgRgb);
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
    regionCount: extracted.linePixelCount >= MIN_OUTLINE_EDGE_PIXELS ? regionMap.regions.length : 0,
  };
}

export interface FlattenColoringSceneOptions {
  layerOpacity?: readonly number[];
  layerBlendMode?: readonly LayerBlendMode[];
  activePaper?: PaperId;
  stickers?: StickerLayerManager;
}

function flattenSceneForColoringExtraction(
  flatCtx: CanvasRenderingContext2D,
  layers: readonly HTMLCanvasElement[],
  layerVisible: readonly boolean[],
  layerCount: number,
  width: number,
  height: number,
  options?: FlattenColoringSceneOptions
): readonly [number, number, number] {
  const paperBg = getPaperBaseRgb(options?.activePaper ?? 'warm_ivory');
  flatCtx.save();
  flatCtx.setTransform(1, 0, 0, 1, 0, 0);
  flatCtx.globalCompositeOperation = 'source-over';
  flatCtx.globalAlpha = 1;
  flatCtx.fillStyle = `rgb(${paperBg[0]}, ${paperBg[1]}, ${paperBg[2]})`;
  flatCtx.fillRect(0, 0, width, height);
  for (let i = 0; i < layerCount; i++) {
    if (!layerVisible[i] || !layers[i]) continue;
    const alpha = Math.max(0.05, Math.min(1, options?.layerOpacity?.[i] ?? 1));
    const blend = options?.layerBlendMode?.[i] ?? 'normal';
    flatCtx.globalAlpha = alpha;
    flatCtx.globalCompositeOperation =
      blend === 'multiply' ? 'multiply' : blend === 'screen' ? 'screen' : 'source-over';
    flatCtx.drawImage(layers[i], 0, 0);
  }
  flatCtx.globalAlpha = 1;
  flatCtx.globalCompositeOperation = 'source-over';
  options?.stickers?.renderToContext(flatCtx, null);
  flatCtx.restore();
  return paperBg;
}

/**
 * Flattens visible paint layers (honoring opacity, blend mode, active paper base RGB, and L3 stickers)
 * into Sobel closed ink lines on L2 Coloring Layer and builds a fresh RegionIdMap.
 */
export function convertLayersToColoringPageOp(
  layers: readonly HTMLCanvasElement[],
  layerVisible: readonly boolean[],
  layerCount: number,
  width: number,
  height: number,
  coloring: ColoringLayerController,
  registry: CanvasSurfaceRegistry,
  options?: FlattenColoringSceneOptions
): number {
  coloring.clearRegionMaskCache(registry);
  const flatCanvas = document.createElement('canvas');
  flatCanvas.width = width;
  flatCanvas.height = height;
  try {
    const flatCtx = flatCanvas.getContext('2d', { willReadFrequently: true });
    if (!flatCtx) return 0;
    const paperBg = flattenSceneForColoringExtraction(
      flatCtx,
      layers,
      layerVisible,
      layerCount,
      width,
      height,
      options
    );
    const { lineArtCanvas, regionMap, linePixelCount, regionCount } = convertPaintToColoringLines(
      flatCtx,
      width,
      height,
      registry,
      'l2-coloring-lines',
      paperBg
    );
    if (linePixelCount < MIN_OUTLINE_EDGE_PIXELS || regionCount <= 0) {
      registry.releaseCanvas('l2-coloring-lines');
      return 0;
    }
    coloring.setCustomColoringLayer(`custom-coloring-${Date.now()}`, lineArtCanvas, regionMap, registry);
    return regionCount;
  } finally {
    flatCanvas.width = 0;
    flatCanvas.height = 0;
  }
}

/**
 * Extracts visible paint layers & L3 stickers into monochrome coloring line-art RGBA bytes without mutating state.
 */
export function extractColoringLineArtBytesOp(
  layers: readonly HTMLCanvasElement[],
  layerVisible: readonly boolean[],
  layerCount: number,
  width: number,
  height: number,
  _registry: CanvasSurfaceRegistry,
  options?: FlattenColoringSceneOptions
): {
  rgbaBytes: ArrayBuffer;
  width: number;
  height: number;
  regionCount: number;
  linePixelCount: number;
} {
  const flatCanvas = document.createElement('canvas');
  flatCanvas.width = width;
  flatCanvas.height = height;
  try {
    const flatCtx = flatCanvas.getContext('2d', { willReadFrequently: true });
    if (!flatCtx) return { rgbaBytes: new ArrayBuffer(0), width, height, regionCount: 0, linePixelCount: 0 };
    const paperBg = flattenSceneForColoringExtraction(
      flatCtx,
      layers,
      layerVisible,
      layerCount,
      width,
      height,
      options
    );
    const { rgba, regionCount, linePixelCount } = extractColoringLineArtRgba(
      flatCtx,
      width,
      height,
      true,
      paperBg
    );
    if (linePixelCount < MIN_OUTLINE_EDGE_PIXELS || regionCount <= 0) {
      return { rgbaBytes: new ArrayBuffer(0), width, height, regionCount: 0, linePixelCount };
    }
    const compressed = compressRgba32(new Uint32Array(rgba.buffer));
    const rgbaBytes =
      compressed.byteOffset === 0 && compressed.byteLength === compressed.buffer.byteLength
        ? (compressed.buffer as ArrayBuffer)
        : compressed.slice().buffer;
    return { rgbaBytes, width, height, regionCount, linePixelCount };
  } finally {
    flatCanvas.width = 0;
    flatCanvas.height = 0;
  }
}
