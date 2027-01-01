import { getColoringPageById } from '../content/coloring';
import { buildRegionIdMap, encodeRegionIdsRle, type RegionIdMap } from '../core/region-mask';
import type { ColoringPlacementLayout, CompiledColoringCacheRow } from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { CachedColoringPageEntry } from './coloring-mask-cache';
import {
  coloringPlacementsEqual,
  formatColoringPlacementKey,
  rasterizeColoringPage,
} from './coloring-rasterizer';

export interface ColoringRemapLayout {
  sx?: number;
  sy?: number;
  sw?: number;
  sh?: number;
  dx: number;
  dy: number;
  drawW: number;
  drawH: number;
  scale: number;
}

export interface ColoringPendingCrispRefresh {
  pageId: string;
  width: number;
  height: number;
  placement: ColoringPlacementLayout;
  registry: CanvasSurfaceRegistry;
}

/**
 * Remaps existing L2 line art into expanded `(newW, newH)` dimensions, hardening bilinear
 * anti-aliased ink edges and rebuilding `RegionIdMap` so post-rotation flood fill never leaks.
 */
export function remapLineArtToDimensionsOp(params: {
  lineArtCanvas: HTMLCanvasElement;
  prevPlacement: ColoringPlacementLayout | null;
  newW: number;
  newH: number;
  layout: ColoringRemapLayout;
  registry: CanvasSurfaceRegistry;
  clearRegionMaskCache: () => void;
}): {
  lineArtCanvas: HTMLCanvasElement;
  regionMap: RegionIdMap;
  placementLayout: ColoringPlacementLayout;
  rgbaData: Uint8ClampedArray;
} | null {
  const { lineArtCanvas, prevPlacement, newW, newH, layout, registry } = params;
  const oldW = lineArtCanvas.width;
  const oldH = lineArtCanvas.height;
  const sx = layout.sx ?? 0;
  const sy = layout.sy ?? 0;
  const sw = layout.sw ?? oldW;
  const sh = layout.sh ?? oldH;
  const staging = document.createElement('canvas');
  staging.width = newW;
  staging.height = newH;
  const sCtx = staging.getContext('2d', { willReadFrequently: true });
  if (!sCtx) {
    staging.width = 0;
    staging.height = 0;
    return null;
  }
  try {
    sCtx.clearRect(0, 0, newW, newH);
    sCtx.drawImage(lineArtCanvas, sx, sy, sw, sh, layout.dx, layout.dy, layout.drawW, layout.drawH);
    const imgData = sCtx.getImageData(0, 0, newW, newH);
    // Harden bilinear anti-aliased ink barriers so post-rotation flood fill never leaks
    for (let i = 3; i < imgData.data.length; i += 4) {
      if (imgData.data[i] >= 44) imgData.data[i] = Math.min(255, Math.round(imgData.data[i] * 1.65));
    }
    params.clearRegionMaskCache();
    const nextCanvas = registry.allocateCanvas('l2-coloring-lines', newW, newH);
    nextCanvas.getContext('2d')?.putImageData(imgData, 0, 0);
    const regionMap = buildRegionIdMap(imgData.data, newW, newH);
    const placementLayout: ColoringPlacementLayout = prevPlacement
      ? {
          orientation: prevPlacement.orientation,
          dx: Math.round(layout.dx + (prevPlacement.dx - sx) * layout.scale),
          dy: Math.round(layout.dy + (prevPlacement.dy - sy) * layout.scale),
          drawW: Math.round(prevPlacement.drawW * layout.scale),
          drawH: Math.round(prevPlacement.drawH * layout.scale),
          ...(prevPlacement.framing ? { framing: prevPlacement.framing } : {}),
          ...(prevPlacement.sourceWidth ? { sourceWidth: prevPlacement.sourceWidth } : {}),
          ...(prevPlacement.sourceHeight ? { sourceHeight: prevPlacement.sourceHeight } : {}),
        }
      : {
          orientation: oldH > oldW ? 'portrait' : 'landscape',
          dx: Math.round(layout.dx - sx * layout.scale),
          dy: Math.round(layout.dy - sy * layout.scale),
          drawW: Math.round(oldW * layout.scale),
          drawH: Math.round(oldH * layout.scale),
        };
    return {
      lineArtCanvas: nextCanvas,
      regionMap,
      placementLayout,
      rgbaData: imgData.data,
    };
  } finally {
    staging.width = 0;
    staging.height = 0;
  }
}

/**
 * Re-rasterizes vector SVG line art asynchronously after a bilinear rotation remap so ink edges
 * snap back to native crispness without interrupting an in-flight stroke.
 */
export async function refreshCrispVectorAfterRemapOp(params: {
  targetPageId: string;
  newW: number;
  newH: number;
  targetPlace: ColoringPlacementLayout;
  registry: CanvasSurfaceRegistry;
  bumpEpoch: () => number;
  isStillCurrent: (epoch: number) => boolean;
  getLineArtCanvas: () => HTMLCanvasElement | null;
  getPlacementLayout: () => ColoringPlacementLayout | null;
  hasActiveStrokes?: () => boolean;
  setPendingCrispRefresh: (pending: ColoringPendingCrispRefresh | null) => void;
  applyCrispResult: (
    regionMap: RegionIdMap,
    rawView: Uint8ClampedArray,
    cacheKey: string,
    targetPlace: ColoringPlacementLayout,
    registry: CanvasSurfaceRegistry
  ) => void;
  onCrispRefresh?: () => void;
}): Promise<void> {
  const { targetPageId, newW, newH, targetPlace, registry } = params;
  const epoch = params.bumpEpoch();
  params.setPendingCrispRefresh(null);
  const page = getColoringPageById(targetPageId);
  if (!page) return;
  let allocatedTemp: HTMLCanvasElement | null = null;
  const tempReg = {
    allocateCanvas: (_id: string, w: number, h: number) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      allocatedTemp = c;
      return c;
    },
  } as unknown as CanvasSurfaceRegistry;
  let scratch: HTMLCanvasElement | null = null;
  try {
    const crisp = await rasterizeColoringPage(page, tempReg, newW, newH, targetPlace);
    scratch = crisp.lineArtCanvas;
    const lineArtCanvas = params.getLineArtCanvas();
    if (
      !params.isStillCurrent(epoch) ||
      !lineArtCanvas ||
      lineArtCanvas.width !== newW ||
      lineArtCanvas.height !== newH ||
      !coloringPlacementsEqual(params.getPlacementLayout(), targetPlace)
    ) {
      return;
    }
    if (params.hasActiveStrokes?.()) {
      params.setPendingCrispRefresh({
        pageId: targetPageId,
        width: newW,
        height: newH,
        placement: { ...targetPlace },
        registry,
      });
      return;
    }
    const ctx = lineArtCanvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, newW, newH);
    ctx.drawImage(scratch, 0, 0);
    const rawView = new Uint8ClampedArray(
      crisp.rgbaBytes.buffer,
      crisp.rgbaBytes.byteOffset,
      crisp.rgbaBytes.byteLength
    );
    const cacheKey = `${targetPageId}:${newW}x${newH}:${formatColoringPlacementKey(targetPlace)}`;
    params.applyCrispResult(crisp.regionMap, rawView, cacheKey, targetPlace, registry);
    params.onCrispRefresh?.();
  } catch {
    // Keep hardened bilinear fallback on SVG load cancellation
  } finally {
    const toDispose = scratch ?? allocatedTemp;
    if (toDispose) {
      toDispose.width = 0;
      toDispose.height = 0;
    }
  }
}

/** Resolves the most recently matching page-cache entry across exact, base, and prefix keys. */
export function lookupCachedColoringPageEntry(
  pageCache: Map<string, CachedColoringPageEntry>,
  pageId: string,
  targetWidth?: number,
  targetHeight?: number,
  placementKey?: string
): { resolvedKey: string; entry: CachedColoringPageEntry } | null {
  const hasDims = targetWidth !== undefined && targetHeight !== undefined;
  const rw = hasDims ? Math.round(targetWidth) : 0;
  const rh = hasDims ? Math.round(targetHeight) : 0;
  const suffix = placementKey ? `:${placementKey}` : '';
  const exactKey = hasDims ? `${pageId}:${rw}x${rh}${suffix}` : pageId;
  let resolvedKey: string | null = null;
  let cached = pageCache.get(exactKey);
  if (cached) {
    resolvedKey = exactKey;
  } else if (hasDims && placementKey) {
    const baseKey = `${pageId}:${rw}x${rh}`;
    const baseCached = pageCache.get(baseKey);
    if (baseCached?.placement && formatColoringPlacementKey(baseCached.placement) === placementKey) {
      cached = baseCached;
      resolvedKey = baseKey;
    }
  } else if (!placementKey) {
    const direct = pageCache.get(pageId);
    if (direct && (!hasDims || (direct.width === rw && direct.height === rh))) {
      cached = direct;
      resolvedKey = pageId;
    } else {
      const prefix = hasDims ? `${pageId}:${rw}x${rh}:` : `${pageId}:`;
      for (const [k, v] of pageCache) {
        if (k.startsWith(prefix) && (!hasDims || (v.width === rw && v.height === rh))) {
          cached = v;
          resolvedKey = k;
        }
      }
    }
  }
  if (!cached || !resolvedKey) return null;
  return { resolvedKey, entry: cached };
}

/** Computes fallback placement metadata when restoring a compiled IDB row without explicit placement. */
export function resolveCompiledRowPlacement(
  width: number,
  height: number,
  placement: ColoringPlacementLayout | null
): ColoringPlacementLayout {
  if (placement) return { ...placement };
  const orient = height > width ? 'portrait' : 'landscape';
  const srcW = orient === 'portrait' ? 1200 : 1600;
  const srcH = orient === 'portrait' ? 1600 : 1200;
  const scale = Math.min(width / srcW, height / srcH);
  const fDrawW = Math.round(srcW * scale);
  const fDrawH = Math.round(srcH * scale);
  return {
    orientation: orient,
    dx: Math.round((width - fDrawW) / 2),
    dy: Math.round((height - fDrawH) / 2),
    drawW: fDrawW,
    drawH: fDrawH,
  };
}

/** Packs rasterized alpha & region IDs into an IDB-ready `CompiledColoringCacheRow`. */
export function buildCompiledColoringCacheRow(
  pageKey: string,
  alphaRle: Uint8Array,
  regionMap: RegionIdMap,
  placement: ColoringPlacementLayout
): CompiledColoringCacheRow {
  const regRle = encodeRegionIdsRle(regionMap.ids);
  const alphaCopy = new Uint8Array(alphaRle.byteLength);
  alphaCopy.set(alphaRle);
  const regCopy = new Uint8Array(regRle.bytes.byteLength);
  regCopy.set(regRle.bytes);
  return {
    pageKey,
    width: regionMap.width,
    height: regionMap.height,
    alphaRleBytes: alphaCopy.buffer,
    regionIsU16: regRle.isU16,
    regionIdsRleBytes: regCopy.buffer,
    regions: regionMap.regions,
    placement,
    lastUsedAt: Date.now(),
  };
}
