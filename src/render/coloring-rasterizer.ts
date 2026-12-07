import { ARTBOARD_LANDSCAPE } from '../core/constants';
import { buildRegionIdMap, keyOutWhiteOcclusionFills, type RegionIdMap } from '../core/region-mask';
import type { ColoringPageDef } from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';

export interface RasterizedColoringSheet {
  pageId: string;
  lineArtCanvas: HTMLCanvasElement;
  regionMap: RegionIdMap;
  rgbaBytes: Uint32Array;
}

/**
 * Renders a procedural SVG `ColoringPageDef` onto a `{ willReadFrequently: true }` staging canvas
 * (preventing Chrome Skia software demotion on `L2`), keys out white fills, builds `RegionIdMap`,
 * and copies crisp line art onto `L2`.
 */
export async function rasterizeColoringPage(
  page: ColoringPageDef,
  registry: CanvasSurfaceRegistry
): Promise<RasterizedColoringSheet> {
  const { width, height } = ARTBOARD_LANDSCAPE;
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
    const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">${page.svgBody}</svg>`;
    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;

    await new Promise<void>((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        sCtx.clearRect(0, 0, width, height);
        sCtx.drawImage(img, 0, 0, width, height);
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
    };
  } finally {
    staging.width = 0;
    staging.height = 0;
  }
}
