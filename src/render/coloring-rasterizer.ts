import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT, COLORING_WALL_DILATE_PX } from '../core/constants';
import { freehandFloodFill } from '../core/flood-fill';
import { hexToRgba } from '../core/prng';
import {
  buildRegionIdMap,
  fillRegionWithWallDilation,
  keyOutWhiteOcclusionFills,
  type RegionIdMap,
  snapToNearestRegion,
} from '../core/region-mask';
import { decompressRgba32Into } from '../core/rle-codec';
import type { ColoringPageDef, ColoringPlacementLayout, FillCommand, StickerAsset } from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { RegionClipMask } from './coloring-layer-controller';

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

/** Computes uniform aspect-fitted centered placement (or adaptive full-bleed when supported). */
export function computeDefaultColoringPlacement(
  page: ColoringPageDef,
  targetWidth: number,
  targetHeight: number,
  forcedOrientation?: 'portrait' | 'landscape'
): ColoringPlacementLayout {
  const width = Math.max(1, Math.round(targetWidth));
  const height = Math.max(1, Math.round(targetHeight));
  if (page.composeAdaptiveSvg && !forcedOrientation) {
    return {
      orientation: height > width ? 'portrait' : 'landscape',
      dx: 0,
      dy: 0,
      drawW: width,
      drawH: height,
      framing: 'adaptive',
      sourceWidth: width,
      sourceHeight: height,
    };
  }
  const { srcW, srcH, orientation } = selectColoringSvgForDimensions(page, width, height, forcedOrientation);
  const scale = Math.min(width / srcW, height / srcH);
  const drawW = Math.max(1, Math.round(srcW * scale));
  const drawH = Math.max(1, Math.round(srcH * scale));
  const dx = Math.round((width - drawW) / 2);
  const dy = Math.round((height - drawH) / 2);
  return { orientation, dx, dy, drawW, drawH, framing: 'legacy' };
}

/** Validates a restored `placement` against SVG proportions (<= 3% aspect drift), preserving legacy parity. */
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
  const intersects =
    placement.dx < width &&
    placement.dy < height &&
    placement.dx + placement.drawW > 0 &&
    placement.dy + placement.drawH > 0;
  if (placement.framing === 'adaptive' && page.composeAdaptiveSvg) {
    const srcW = Math.max(1, Math.round(placement.sourceWidth ?? width));
    const srcH = Math.max(1, Math.round(placement.sourceHeight ?? height));
    const sAr = srcW / srcH;
    const pAr = placement.drawW / placement.drawH;
    if (!intersects || Math.max(pAr / sAr, sAr / pAr) > 1.03) {
      return computeDefaultColoringPlacement(page, width, height);
    }
    return {
      orientation: placement.orientation,
      dx: Math.round(placement.dx),
      dy: Math.round(placement.dy),
      drawW: Math.round(placement.drawW),
      drawH: Math.round(placement.drawH),
      framing: 'adaptive',
      sourceWidth: srcW,
      sourceHeight: srcH,
    };
  }
  const { srcW, srcH } = selectColoringSvgForDimensions(page, width, height, placement.orientation);
  const sAr = srcW / srcH;
  const pAr = placement.drawW / placement.drawH;
  if (!intersects || Math.max(pAr / sAr, sAr / pAr) > 1.03) {
    return computeDefaultColoringPlacement(page, width, height, placement.orientation);
  }
  return {
    orientation: placement.orientation,
    dx: Math.round(placement.dx),
    dy: Math.round(placement.dy),
    drawW: Math.round(placement.drawW),
    drawH: Math.round(placement.drawH),
    ...(placement.framing === 'legacy' ? { framing: 'legacy' as const } : {}),
  };
}

/** Formats a placement layout into a deterministic cache key segment. */
export function formatColoringPlacementKey(placement: ColoringPlacementLayout): string {
  const base = `${placement.orientation}:${placement.dx},${placement.dy},${placement.drawW}x${placement.drawH}`;
  return placement.framing === 'adaptive'
    ? `${base}:adaptive:${placement.sourceWidth ?? 0}x${placement.sourceHeight ?? 0}`
    : base;
}

/** Compares two optional placement layouts for exact coordinate and framing equality. */
export function coloringPlacementsEqual(
  a?: ColoringPlacementLayout | null,
  b?: ColoringPlacementLayout | null
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.orientation === b.orientation &&
    a.dx === b.dx &&
    a.dy === b.dy &&
    a.drawW === b.drawW &&
    a.drawH === b.drawH &&
    (a.framing ?? 'legacy') === (b.framing ?? 'legacy') &&
    (a.sourceWidth ?? 0) === (b.sourceWidth ?? 0) &&
    (a.sourceHeight ?? 0) === (b.sourceHeight ?? 0)
  );
}

/** Computes aspect-fitted centered placement for a custom raster outline inside `(targetWidth, targetHeight)`. */
export function computeDefaultCustomColoringPlacement(
  assetWidth: number,
  assetHeight: number,
  targetWidth: number,
  targetHeight: number
): ColoringPlacementLayout {
  const width = Math.max(1, Math.round(targetWidth));
  const height = Math.max(1, Math.round(targetHeight));
  const srcW = Math.max(1, assetWidth);
  const srcH = Math.max(1, assetHeight);
  const orientation = srcH > srcW ? 'portrait' : 'landscape';
  const scale = Math.min(width / srcW, height / srcH);
  const drawW = Math.max(1, Math.round(srcW * scale));
  const drawH = Math.max(1, Math.round(srcH * scale));
  return {
    orientation,
    dx: Math.round((width - drawW) / 2),
    dy: Math.round((height - drawH) / 2),
    drawW,
    drawH,
  };
}

/** Validates a restored placement for a custom raster outline (<= 3% aspect drift). */
export function sanitizeCustomColoringPlacement(
  assetWidth: number,
  assetHeight: number,
  targetWidth: number,
  targetHeight: number,
  placement?: ColoringPlacementLayout | null
): ColoringPlacementLayout {
  if (!placement || placement.drawW <= 0 || placement.drawH <= 0) {
    return computeDefaultCustomColoringPlacement(assetWidth, assetHeight, targetWidth, targetHeight);
  }
  const width = Math.max(1, Math.round(targetWidth));
  const height = Math.max(1, Math.round(targetHeight));
  const sAr = Math.max(1, assetWidth) / Math.max(1, assetHeight);
  const pAr = placement.drawW / placement.drawH;
  const intersects =
    placement.dx < width &&
    placement.dy < height &&
    placement.dx + placement.drawW > 0 &&
    placement.dy + placement.drawH > 0;
  if (!intersects || Math.max(pAr / sAr, sAr / pAr) > 1.03) {
    return computeDefaultCustomColoringPlacement(assetWidth, assetHeight, width, height);
  }
  return {
    orientation: placement.orientation,
    dx: Math.round(placement.dx),
    dy: Math.round(placement.dy),
    drawW: Math.round(placement.drawW),
    drawH: Math.round(placement.drawH),
  };
}

function decodeCustomAssetRgbaInto(asset: StickerAsset, out: Uint8ClampedArray): void {
  const rawBytes = new Uint8Array(asset.rgbaBytes);
  const isPbr =
    rawBytes.byteLength >= 4 &&
    rawBytes[0] === 0x50 &&
    rawBytes[1] === 0x42 &&
    rawBytes[2] === 0x52 &&
    (rawBytes[3] === 0x31 || rawBytes[3] === 0x32);
  if (isPbr) {
    decompressRgba32Into(rawBytes, new Uint32Array(out.buffer, out.byteOffset, asset.width * asset.height));
  } else {
    const rgba32 = new Uint32Array(
      asset.rgbaBytes,
      0,
      Math.min(asset.width * asset.height, Math.floor(asset.rgbaBytes.byteLength / 4))
    );
    out.set(new Uint8ClampedArray(rgba32.buffer, rgba32.byteOffset, rgba32.byteLength));
  }
}

/** Rasterizes a user-extracted custom outline asset onto L2 at `(targetWidth, targetHeight)` and returns its buffer. */
export function loadCustomColoringAssetToLayer(
  asset: StickerAsset,
  registry: CanvasSurfaceRegistry,
  targetWidth?: number,
  targetHeight?: number,
  placement?: ColoringPlacementLayout
): {
  lineArtCanvas: HTMLCanvasElement;
  regionMap: RegionIdMap;
  rgbaBytes: Uint8ClampedArray;
  placement: ColoringPlacementLayout;
} {
  const width = targetWidth !== undefined ? Math.max(1, Math.round(targetWidth)) : asset.width;
  const height = targetHeight !== undefined ? Math.max(1, Math.round(targetHeight)) : asset.height;
  const resolvedPlacement = sanitizeCustomColoringPlacement(
    asset.width,
    asset.height,
    width,
    height,
    placement
  );
  const isIdentity =
    width === asset.width &&
    height === asset.height &&
    resolvedPlacement.dx === 0 &&
    resolvedPlacement.dy === 0 &&
    resolvedPlacement.drawW === asset.width &&
    resolvedPlacement.drawH === asset.height;

  const lineArtCanvas = registry.allocateCanvas('l2-coloring-lines', width, height);
  const ctx = lineArtCanvas.getContext('2d');
  if (!ctx) throw new Error('Failed to acquire L2 context for custom coloring asset');

  if (isIdentity) {
    const imgData = ctx.createImageData(asset.width, asset.height);
    decodeCustomAssetRgbaInto(asset, imgData.data);
    ctx.putImageData(imgData, 0, 0);
    return {
      lineArtCanvas,
      regionMap: buildRegionIdMap(imgData.data, asset.width, asset.height),
      rgbaBytes: imgData.data,
      placement: resolvedPlacement,
    };
  }

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = asset.width;
  srcCanvas.height = asset.height;
  const staging = document.createElement('canvas');
  staging.width = width;
  staging.height = height;
  try {
    const srcCtx = srcCanvas.getContext('2d');
    const sCtx = staging.getContext('2d', { willReadFrequently: true });
    if (!srcCtx || !sCtx) {
      throw new Error('Failed to acquire staging context for resized custom coloring asset');
    }
    const srcImg = srcCtx.createImageData(asset.width, asset.height);
    decodeCustomAssetRgbaInto(asset, srcImg.data);
    srcCtx.putImageData(srcImg, 0, 0);

    sCtx.clearRect(0, 0, width, height);
    sCtx.drawImage(
      srcCanvas,
      0,
      0,
      asset.width,
      asset.height,
      resolvedPlacement.dx,
      resolvedPlacement.dy,
      resolvedPlacement.drawW,
      resolvedPlacement.drawH
    );
    const outImg = sCtx.getImageData(0, 0, width, height);
    // Harden bilinear anti-aliased ink barriers so resized custom outlines never leak during flood fill
    for (let i = 3; i < outImg.data.length; i += 4) {
      if (outImg.data[i] >= 44) outImg.data[i] = Math.min(255, Math.round(outImg.data[i] * 1.65));
    }
    ctx.clearRect(0, 0, width, height);
    ctx.putImageData(outImg, 0, 0);
    return {
      lineArtCanvas,
      regionMap: buildRegionIdMap(outImg.data, width, height),
      rgbaBytes: outImg.data,
      placement: resolvedPlacement,
    };
  } finally {
    srcCanvas.width = 0;
    srcCanvas.height = 0;
    staging.width = 0;
    staging.height = 0;
  }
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
  const isAdaptive =
    resolvedPlacement.framing === 'adaptive' && typeof page.composeAdaptiveSvg === 'function';
  const selected = isAdaptive
    ? null
    : selectColoringSvgForDimensions(page, width, height, resolvedPlacement.orientation);
  const srcW = isAdaptive
    ? Math.max(1, Math.round(resolvedPlacement.sourceWidth ?? width))
    : (selected?.srcW ?? width);
  const srcH = isAdaptive
    ? Math.max(1, Math.round(resolvedPlacement.sourceHeight ?? height))
    : (selected?.srcH ?? height);
  const svgBody =
    isAdaptive && page.composeAdaptiveSvg
      ? page.composeAdaptiveSvg(srcW, srcH)
      : (selected?.svgBody ?? page.svgBody);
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

/** Populates a tight 1-bit alpha clip mask (with 2px wall-only dilation) for `regionId`. */
export function populateTightRegionClipAlpha(
  out: Uint8ClampedArray,
  map: RegionIdMap,
  regionId: number,
  offsetX: number,
  offsetY: number,
  width: number,
  height: number
): void {
  const { width: mapW, height: mapH, ids } = map;
  const dilate = COLORING_WALL_DILATE_PX;
  const out32 = new Uint32Array(out.buffer, out.byteOffset, width * height);
  for (let ly = 0; ly < height; ly++) {
    const y = offsetY + ly;
    const mapRow = y * mapW;
    const outRow = ly * width;
    for (let lx = 0; lx < width; lx++) {
      const x = offsetX + lx;
      const idx = mapRow + x;
      let inside = ids[idx] === regionId;
      if (!inside && ids[idx] === 0) {
        const ny0 = Math.max(0, y - dilate);
        const ny1 = Math.min(mapH - 1, y + dilate);
        const nx0 = Math.max(0, x - dilate);
        const nx1 = Math.min(mapW - 1, x + dilate);
        for (let ny = ny0; ny <= ny1 && !inside; ny++) {
          const nRow = ny * mapW;
          for (let nx = nx0; nx <= nx1; nx++) {
            if (ids[nRow + nx] === regionId) {
              inside = true;
              break;
            }
          }
        }
      }
      if (inside) {
        out32[outRow + lx] = 0xffffffff;
      }
    }
  }
}

/** Populates a tight 1-bit union alpha clip mask (with 2px wall-only dilation) across `regionSet`. */
export function populateUnionRegionClipAlpha(
  out: Uint8ClampedArray,
  map: RegionIdMap,
  regionSet: ReadonlySet<number>,
  offsetX: number,
  offsetY: number,
  width: number,
  height: number
): void {
  const { width: mapW, height: mapH, ids } = map;
  const dilate = COLORING_WALL_DILATE_PX;
  const out32 = new Uint32Array(out.buffer, out.byteOffset, width * height);
  for (let ly = 0; ly < height; ly++) {
    const y = offsetY + ly;
    const mapRow = y * mapW;
    const outRow = ly * width;
    for (let lx = 0; lx < width; lx++) {
      const x = offsetX + lx;
      const idx = mapRow + x;
      const id = ids[idx];
      let inside = id > 0 && regionSet.has(id);
      if (!inside && id === 0) {
        const ny0 = Math.max(0, y - dilate);
        const ny1 = Math.min(mapH - 1, y + dilate);
        const nx0 = Math.max(0, x - dilate);
        const nx1 = Math.min(mapW - 1, x + dilate);
        for (let ny = ny0; ny <= ny1 && !inside; ny++) {
          const nRow = ny * mapW;
          for (let nx = nx0; nx <= nx1; nx++) {
            const nid = ids[nRow + nx];
            if (nid > 0 && regionSet.has(nid)) {
              inside = true;
              break;
            }
          }
        }
      }
      if (inside) {
        out32[outRow + lx] = 0xffffffff;
      }
    }
  }
}

/** Allocates a tight union `RegionClipMask` for multi-arm `No Spill` x Symmetry strokes via `registry`. */
export function buildUnionRegionClipMask(
  map: RegionIdMap,
  regionIds: readonly number[],
  registry: CanvasSurfaceRegistry,
  surfaceId = 'l2-sym-mask',
  onMemoryPressure?: () => void
): RegionClipMask | null {
  const regionSet = new Set<number>();
  let minX = map.width;
  let minY = map.height;
  let maxX = -1;
  let maxY = -1;
  for (let i = 0; i < regionIds.length; i++) {
    const rid = regionIds[i];
    if (rid <= 0) continue;
    const bounds = map.regions[rid - 1];
    if (!bounds) continue;
    regionSet.add(rid);
    if (bounds.minX < minX) minX = bounds.minX;
    if (bounds.minY < minY) minY = bounds.minY;
    if (bounds.maxX > maxX) maxX = bounds.maxX;
    if (bounds.maxY > maxY) maxY = bounds.maxY;
  }
  if (regionSet.size === 0 || maxX < minX || maxY < minY) return null;

  const bleed = 4;
  const offsetX = Math.max(0, minX - bleed);
  const offsetY = Math.max(0, minY - bleed);
  const endX = Math.min(map.width, maxX + 1 + bleed);
  const endY = Math.min(map.height, maxY + 1 + bleed);
  const width = Math.max(1, endX - offsetX);
  const height = Math.max(1, endY - offsetY);

  let maskCanvas: HTMLCanvasElement | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      maskCanvas = registry.allocateCanvas(surfaceId, width, height);
      break;
    } catch {
      if (attempt === 0 && onMemoryPressure) {
        onMemoryPressure();
        continue;
      }
      return null;
    }
  }
  if (!maskCanvas) return null;
  const ctx = maskCanvas.getContext('2d');
  if (!ctx) {
    registry.releaseCanvas(surfaceId);
    return null;
  }
  const imgData = ctx.createImageData(width, height);
  populateUnionRegionClipAlpha(imgData.data, map, regionSet, offsetX, offsetY, width, height);
  ctx.putImageData(imgData, 0, 0);
  return {
    canvas: maskCanvas,
    offsetX,
    offsetY,
    width,
    height,
    bytes: width * height * 4,
    surfaceId,
  };
}

/** Executes a solid, glitter, or freehand flood fill obeying active `regionMap` coloring walls. */
export function executeColoringFillOp(
  regionMap: RegionIdMap | null,
  layerCtx: CanvasRenderingContext2D | undefined,
  logicalWidth: number,
  logicalHeight: number,
  cmd: FillCommand
): boolean {
  if (!layerCtx) return false;
  const fillRgba = hexToRgba(cmd.color);
  const staging = document.createElement('canvas');
  staging.width = 1;
  staging.height = 1;
  const sCtx = staging.getContext('2d', { willReadFrequently: true });
  if (!sCtx) {
    staging.width = 0;
    staging.height = 0;
    return false;
  }

  try {
    // Paint Bucket obeys active coloring outlines unless explicitly bypassed (`stayInsideLines === false`, e.g. hidden L2 ink)
    if (regionMap && cmd.stayInsideLines !== false) {
      const rid = snapToNearestRegion(regionMap, cmd.x, cmd.y);
      if (rid <= 0) return false;
      const bounds = regionMap.regions[rid - 1];
      if (!bounds) return false;
      const bleed = COLORING_WALL_DILATE_PX + 1;
      const ox = Math.max(0, bounds.minX - bleed);
      const oy = Math.max(0, bounds.minY - bleed);
      const rw = Math.min(logicalWidth, bounds.maxX + 1 + bleed) - ox;
      const rh = Math.min(logicalHeight, bounds.maxY + 1 + bleed) - oy;
      if (rw <= 0 || rh <= 0) return false;

      staging.width = rw;
      staging.height = rh;
      sCtx.clearRect(0, 0, rw, rh);
      sCtx.drawImage(layerCtx.canvas, ox, oy, rw, rh, 0, 0, rw, rh);
      const fullImg = layerCtx.canvas ? sCtx.getImageData(0, 0, rw, rh) : null;
      if (!fullImg) return false;

      // Operate on region sub-buffer directly with global offset mapping or tight GPU mask for solid fill
      if (!cmd.glitter && fillRgba[3] === 255) {
        const clipImg = sCtx.createImageData(rw, rh);
        populateTightRegionClipAlpha(clipImg.data, regionMap, rid, ox, oy, rw, rh);
        const curData = fullImg.data;
        const clipData = clipImg.data;
        const [fr, fg, fb] = fillRgba;
        let changed = false;
        for (let p = 0; p < clipData.length; p += 4) {
          if (clipData[p + 3] === 0) continue;
          if (curData[p] !== fr || curData[p + 1] !== fg || curData[p + 2] !== fb || curData[p + 3] !== 255) {
            changed = true;
            break;
          }
        }
        if (!changed) return false;
        sCtx.putImageData(clipImg, 0, 0);
        sCtx.save();
        sCtx.globalCompositeOperation = 'source-in';
        sCtx.fillStyle = cmd.color;
        sCtx.fillRect(0, 0, rw, rh);
        sCtx.restore();
        layerCtx.save();
        layerCtx.setTransform(1, 0, 0, 1, 0, 0);
        layerCtx.globalCompositeOperation = 'source-over';
        layerCtx.globalAlpha = 1;
        layerCtx.drawImage(staging, 0, 0, rw, rh, ox, oy, rw, rh);
        layerCtx.restore();
        return true;
      }
      // Glitter / translucent fill operates directly inside the `(ox, oy, rw, rh)` sub-buffer with 1 readback.
      const changed = fillRegionWithWallDilation(
        fullImg.data,
        regionMap,
        rid,
        fillRgba,
        cmd.glitter ? cmd.seed : undefined,
        ox,
        oy,
        rw
      );
      if (changed) {
        sCtx.putImageData(fullImg, 0, 0);
        layerCtx.save();
        layerCtx.setTransform(1, 0, 0, 1, 0, 0);
        layerCtx.clearRect(ox, oy, rw, rh);
        layerCtx.drawImage(staging, 0, 0, rw, rh, ox, oy, rw, rh);
        layerCtx.restore();
      }
      return changed;
    }

    staging.width = logicalWidth;
    staging.height = logicalHeight;
    sCtx.clearRect(0, 0, logicalWidth, logicalHeight);
    sCtx.drawImage(layerCtx.canvas, 0, 0);
    const img = sCtx.getImageData(0, 0, logicalWidth, logicalHeight);
    const dirty = { minX: 0, minY: 0, maxX: logicalWidth - 1, maxY: logicalHeight - 1 };
    const changed = freehandFloodFill(
      img.data,
      logicalWidth,
      logicalHeight,
      cmd.x,
      cmd.y,
      fillRgba,
      42,
      cmd.glitter ? cmd.seed : undefined,
      dirty
    );
    if (changed) {
      const dw = dirty.maxX - dirty.minX + 1;
      const dh = dirty.maxY - dirty.minY + 1;
      sCtx.putImageData(img, 0, 0, dirty.minX, dirty.minY, dw, dh);
      layerCtx.save();
      layerCtx.setTransform(1, 0, 0, 1, 0, 0);
      layerCtx.clearRect(dirty.minX, dirty.minY, dw, dh);
      layerCtx.drawImage(staging, dirty.minX, dirty.minY, dw, dh, dirty.minX, dirty.minY, dw, dh);
      layerCtx.restore();
    }
    return changed;
  } finally {
    staging.width = 0;
    staging.height = 0;
  }
}
