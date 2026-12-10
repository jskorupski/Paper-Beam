import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT } from '../core/constants';
import { buildRegionIdMap, keyOutWhiteOcclusionFills, type RegionIdMap } from '../core/region-mask';
import { decompressRgba32Into } from '../core/rle-codec';
import type { ColoringPageDef, ColoringPlacementLayout, StickerAsset } from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';

export interface RasterizedColoringSheet {
  pageId: string;
  lineArtCanvas: HTMLCanvasElement;
  regionMap: RegionIdMap;
  rgbaBytes: Uint32Array;
  placement: ColoringPlacementLayout;
}

export function selectColoringSvgForDimensions(
  page: ColoringPageDef,
  targetWidth: number,
  targetHeight: number,
  forcedOrientation?: 'portrait' | 'landscape'
): { svgBody: string; srcW: number; srcH: number; orientation: 'portrait' | 'landscape' } {
  const wantPortrait = forcedOrientation ? forcedOrientation === 'portrait' : targetHeight > targetWidth;
  if (wantPortrait && page.portraitSvgBody) {
    return {
      svgBody: page.portraitSvgBody,
      srcW: ARTBOARD_PORTRAIT.width,
      srcH: ARTBOARD_PORTRAIT.height,
      orientation: 'portrait',
    };
  }
  return {
    svgBody: page.svgBody,
    srcW: ARTBOARD_LANDSCAPE.width,
    srcH: ARTBOARD_LANDSCAPE.height,
    orientation: 'landscape',
  };
}

/** Computes uniform aspect-fitted centered placement inside `(targetWidth, targetHeight)`. */
export function computeDefaultColoringPlacement(
  page: ColoringPageDef,
  targetWidth: number,
  targetHeight: number,
  forcedOrientation?: 'portrait' | 'landscape'
): ColoringPlacementLayout {
  const width = Math.max(1, Math.round(targetWidth));
  const height = Math.max(1, Math.round(targetHeight));
  const { srcW, srcH, orientation } = selectColoringSvgForDimensions(page, width, height, forcedOrientation);
  const scale = Math.min(width / srcW, height / srcH);
  const drawW = Math.max(1, Math.round(srcW * scale));
  const drawH = Math.max(1, Math.round(srcH * scale));
  const dx = Math.round((width - drawW) / 2);
  const dy = Math.round((height - drawH) / 2);
  return { orientation, dx, dy, drawW, drawH };
}

/** Validates a restored `placement` against SVG proportions (<= 3% aspect drift), healing stretched boxes. */
export function sanitizeColoringPlacement(
  page: ColoringPageDef,
  targetWidth: number,
  targetHeight: number,
  placement?: ColoringPlacementLayout | null
): ColoringPlacementLayout {
  if (!placement || placement.drawW <= 0 || placement.drawH <= 0) {
    return computeDefaultColoringPlacement(page, targetWidth, targetHeight, placement?.orientation);
  }
  const width = Math.max(1, Math.round(targetWidth));
  const height = Math.max(1, Math.round(targetHeight));
  const { srcW, srcH } = selectColoringSvgForDimensions(page, width, height, placement.orientation);
  const sAr = srcW / srcH;
  const pAr = placement.drawW / placement.drawH;
  const intersects =
    placement.dx < width &&
    placement.dy < height &&
    placement.dx + placement.drawW > 0 &&
    placement.dy + placement.drawH > 0;
  if (!intersects || Math.max(pAr / sAr, sAr / pAr) > 1.03) {
    return computeDefaultColoringPlacement(page, width, height, placement.orientation);
  }
  return {
    orientation: placement.orientation,
    dx: Math.round(placement.dx),
    dy: Math.round(placement.dy),
    drawW: Math.round(placement.drawW),
    drawH: Math.round(placement.drawH),
  };
}

/** Rasterizes a user-extracted custom outline asset onto L2 and returns its pixel buffer. */
export function loadCustomColoringAssetToLayer(
  asset: StickerAsset,
  registry: CanvasSurfaceRegistry
): { lineArtCanvas: HTMLCanvasElement; regionMap: RegionIdMap; rgbaBytes: Uint8ClampedArray } {
  const lineArtCanvas = registry.allocateCanvas('l2-coloring-lines', asset.width, asset.height);
  const ctx = lineArtCanvas.getContext('2d');
  if (!ctx) throw new Error('Failed to acquire L2 context for custom coloring asset');
  const imgData = ctx.createImageData(asset.width, asset.height);
  const rawBytes = new Uint8Array(asset.rgbaBytes);
  const isPbr =
    rawBytes.byteLength >= 4 &&
    rawBytes[0] === 0x50 &&
    rawBytes[1] === 0x42 &&
    rawBytes[2] === 0x52 &&
    (rawBytes[3] === 0x31 || rawBytes[3] === 0x32);
  if (isPbr) {
    decompressRgba32Into(rawBytes, new Uint32Array(imgData.data.buffer));
  } else {
    const rgba32 = new Uint32Array(
      asset.rgbaBytes,
      0,
      Math.min(asset.width * asset.height, Math.floor(asset.rgbaBytes.byteLength / 4))
    );
    imgData.data.set(new Uint8ClampedArray(rgba32.buffer, rgba32.byteOffset, rgba32.byteLength));
  }
  ctx.putImageData(imgData, 0, 0);
  return {
    lineArtCanvas,
    regionMap: buildRegionIdMap(imgData.data, asset.width, asset.height),
    rgbaBytes: imgData.data,
  };
}

/**
 * Renders a procedural or curated SVG `ColoringPageDef` at `(targetWidth, targetHeight)`
 * (using native portrait artwork when taller than wide, or an explicit restored `placement`),
 * keys out white occlusion fills, builds `RegionIdMap`, and writes crisp ink lines onto `L2`.
 */
export async function rasterizeColoringPage(
  page: ColoringPageDef,
  registry: CanvasSurfaceRegistry,
  targetWidth: number = ARTBOARD_LANDSCAPE.width,
  targetHeight: number = ARTBOARD_LANDSCAPE.height,
  placement?: ColoringPlacementLayout
): Promise<RasterizedColoringSheet> {
  const width = Math.max(1, Math.round(targetWidth));
  const height = Math.max(1, Math.round(targetHeight));
  const resolvedPlacement = sanitizeColoringPlacement(page, width, height, placement);
  const { svgBody, srcW, srcH } = selectColoringSvgForDimensions(
    page,
    width,
    height,
    resolvedPlacement.orientation
  );
  const { dx, dy, drawW, drawH } = resolvedPlacement;

  const lineArtCanvas = registry.allocateCanvas('l2-coloring-lines', width, height);
  const ctx = lineArtCanvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D context for L2 coloring line art');
  }

  const staging = document.createElement('canvas');
  staging.width = width;
  staging.height = height;
  const sCtx = staging.getContext('2d', { willReadFrequently: true });
  if (!sCtx) {
    staging.width = 0;
    staging.height = 0;
    throw new Error('Failed to acquire staging context for L2 coloring line art');
  }

  try {
    const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${srcW} ${srcH}" width="${srcW}" height="${srcH}">${svgBody}</svg>`;
    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;

    await new Promise<void>((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        sCtx.clearRect(0, 0, width, height);
        sCtx.drawImage(img, dx, dy, drawW, drawH);
        resolve();
      };
      img.onerror = () => reject(new Error(`Failed to rasterize SVG coloring page "${page.id}"`));
      img.src = dataUrl;
    });

    const imgData = sCtx.getImageData(0, 0, width, height);
    keyOutWhiteOcclusionFills(imgData.data);
    sCtx.putImageData(imgData, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(staging, 0, 0);
    const regionMap = buildRegionIdMap(imgData.data, width, height);

    return {
      pageId: page.id,
      lineArtCanvas,
      regionMap,
      rgbaBytes: new Uint32Array(imgData.data.buffer),
      placement: resolvedPlacement,
    };
  } finally {
    staging.width = 0;
    staging.height = 0;
  }
}
