import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT } from '../core/constants';
import { buildRegionIdMap, keyOutWhiteOcclusionFills, type RegionIdMap } from '../core/region-mask';
import type { ColoringPageDef, ColoringPlacementLayout } from '../core/types';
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
  const { svgBody, srcW, srcH, orientation } = selectColoringSvgForDimensions(
    page,
    width,
    height,
    placement?.orientation
  );
  const scale = Math.min(width / srcW, height / srcH);
  const drawW = placement ? placement.drawW : Math.round(srcW * scale);
  const drawH = placement ? placement.drawH : Math.round(srcH * scale);
  const dx = placement ? placement.dx : Math.round((width - drawW) / 2);
  const dy = placement ? placement.dy : Math.round((height - drawH) / 2);
  const resolvedPlacement: ColoringPlacementLayout = { orientation, dx, dy, drawW, drawH };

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
