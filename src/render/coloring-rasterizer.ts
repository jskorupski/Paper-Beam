import { ARTBOARD_LANDSCAPE } from '../core/constants';
import { buildRegionIdMap, keyOutWhiteOcclusionFills, type RegionIdMap } from '../core/region-mask';
import type { ColoringPageDef } from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';

export interface RasterizedColoringSheet {
  pageId: string;
  lineArtCanvas: HTMLCanvasElement;
  regionMap: RegionIdMap;
}

/**
 * Renders a procedural SVG `ColoringPageDef` into a 1:1 `1600x1200` crisp line-art surface (`L2`)
 * and builds its `Uint16Array` `RegionIdMap` (`< 20ms`).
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

  const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">${page.svgBody}</svg>`;
  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;

  await new Promise<void>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      resolve();
    };
    img.onerror = () => reject(new Error(`Failed to rasterize SVG coloring page "${page.id}"`));
    img.src = dataUrl;
  });

  const imgData = ctx.getImageData(0, 0, width, height);
  keyOutWhiteOcclusionFills(imgData.data);
  ctx.putImageData(imgData, 0, 0);
  const regionMap = buildRegionIdMap(imgData.data, width, height);

  return {
    pageId: page.id,
    lineArtCanvas,
    regionMap,
  };
}
