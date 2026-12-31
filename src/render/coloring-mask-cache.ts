import { expandSymmetryPoint } from '../core/fold-math';
import {
  decodeColoringInkAlpha,
  encodeColoringInkAlpha,
  type RegionIdMap,
  snapToNearestRegion,
} from '../core/region-mask';
import type { ColoringPlacementLayout, SymmetryMode } from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { buildUnionRegionClipMask, populateTightRegionClipAlpha } from './coloring-rasterizer';

export interface CachedColoringPageEntry {
  alphaRleBytes: Uint8Array;
  width: number;
  height: number;
  regionMap: RegionIdMap;
  placement?: ColoringPlacementLayout | null;
}

export function decodeInkAlphaToRegistryCanvas(
  alphaRle: Uint8Array,
  width: number,
  height: number,
  registry: CanvasSurfaceRegistry
): HTMLCanvasElement {
  const lineArtCanvas = registry.allocateCanvas('l2-coloring-lines', width, height);
  const ctx = lineArtCanvas.getContext('2d');
  if (ctx) {
    const imgData = ctx.createImageData(width, height);
    decodeColoringInkAlpha(alphaRle, imgData.data);
    ctx.putImageData(imgData, 0, 0);
  }
  return lineArtCanvas;
}

export function putCappedPageCacheEntry(
  cache: Map<string, CachedColoringPageEntry>,
  cap: number,
  key: string,
  entry: CachedColoringPageEntry
): void {
  if (cache.has(key)) cache.delete(key);
  while (cache.size >= cap) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  cache.set(key, entry);
}

export function encodeLineArtCanvasAlphaRle(
  lineArtCanvas: HTMLCanvasElement,
  width: number,
  height: number,
  rgba?: Uint8ClampedArray
): Uint8Array | null {
  if (rgba) return encodeColoringInkAlpha(rgba);
  const tmp = document.createElement('canvas');
  tmp.width = width;
  tmp.height = height;
  try {
    const tCtx = tmp.getContext('2d', { willReadFrequently: true });
    if (!tCtx) return null;
    tCtx.drawImage(lineArtCanvas, 0, 0);
    return encodeColoringInkAlpha(tCtx.getImageData(0, 0, width, height).data);
  } finally {
    tmp.width = 0;
    tmp.height = 0;
  }
}

export interface RegionClipMask {
  canvas: HTMLCanvasElement;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  bytes?: number;
  /** Present on transient multi-arm symmetry union masks (`'l2-sym-mask'*`) so strokes release them on end/cancel. */
  surfaceId?: string;
}

const REGION_MASK_LRU_CAP = 12;
const MAX_REGION_MASK_BYTES = 16 * 1024 * 1024;

/**
 * Manages LRU single-region clip masks (`12` entries / `16 MB` cap) and transient multi-arm
 * symmetry union masks (`'l2-sym-mask'*`) for `ColoringLayerController`.
 */
export class RegionMaskCache {
  private cache = new Map<number, RegionClipMask>();
  private activeUnionMaskIds = new Set<string>();

  evictUnpinned(registry: CanvasSurfaceRegistry, pinnedRegionIds?: ReadonlySet<number>): number {
    let evicted = 0;
    for (const candidateId of [...this.cache.keys()]) {
      if (pinnedRegionIds?.has(candidateId)) continue;
      registry.releaseCanvas(`l2-mask-${candidateId}`);
      this.cache.delete(candidateId);
      evicted += 1;
    }
    return evicted;
  }

  releaseUnionMask(surfaceId: string | undefined, registry: CanvasSurfaceRegistry): void {
    if (!surfaceId) return;
    registry.releaseCanvas(surfaceId);
    this.activeUnionMaskIds.delete(surfaceId);
  }

  clear(registry: CanvasSurfaceRegistry): void {
    for (const rid of this.cache.keys()) {
      registry.releaseCanvas(`l2-mask-${rid}`);
    }
    this.cache.clear();
    for (const symId of this.activeUnionMaskIds) {
      registry.releaseCanvas(symId);
    }
    this.activeUnionMaskIds.clear();
    registry.releaseCanvas('l2-sym-mask');
  }

  getLockedStrokeRegions(
    regionMap: RegionIdMap | null,
    pts: ReadonlyArray<{ x: number; y: number }>,
    registry: CanvasSurfaceRegistry,
    pinnedRegionIds?: ReadonlySet<number>,
    symMaskSurfaceId = 'l2-sym-mask'
  ): { lockedRegionId: number; lockedRegionIds?: number[]; clipMask: RegionClipMask | null } {
    if (!regionMap || pts.length === 0) {
      return { lockedRegionId: 0, clipMask: null };
    }
    const unique: number[] = [];
    let arm0Rid = 0;
    for (let i = 0; i < pts.length; i++) {
      const rid = snapToNearestRegion(regionMap, pts[i].x, pts[i].y);
      if (i === 0) arm0Rid = rid;
      if (rid > 0 && !unique.includes(rid)) unique.push(rid);
    }
    if (unique.length === 0) {
      return { lockedRegionId: 0, clipMask: null };
    }
    if (unique.length === 1) {
      const rid = unique[0];
      const clipMask = this.getOrBuildSingle(regionMap, rid, registry, pinnedRegionIds);
      if (!clipMask) return { lockedRegionId: 0, clipMask: null };
      return { lockedRegionId: rid, clipMask };
    }
    const clipMask = buildUnionRegionClipMask(regionMap, unique, registry, symMaskSurfaceId, () => {
      this.evictUnpinned(registry, pinnedRegionIds);
    });
    if (!clipMask) {
      return { lockedRegionId: 0, clipMask: null };
    }
    this.activeUnionMaskIds.add(symMaskSurfaceId);
    return {
      lockedRegionId: arm0Rid > 0 ? arm0Rid : unique[0],
      lockedRegionIds: unique,
      clipMask,
    };
  }

  resolveReplayClipMask(
    regionMap: RegionIdMap | null,
    lockedRegionId: number | undefined,
    startPt: { x: number; y: number } | undefined,
    registry: CanvasSurfaceRegistry,
    lockedRegionIds?: readonly number[],
    symmetry?: SymmetryMode,
    symmetryCenter?: { x: number; y: number }
  ): RegionClipMask | null {
    if (!regionMap) return null;
    if (lockedRegionIds && lockedRegionIds.length > 1) {
      let rids: number[] = lockedRegionIds.filter((id) => id > 0 && id <= regionMap.regions.length);
      if (startPt && symmetry && symmetry !== 'none' && symmetryCenter) {
        const cx = Math.max(0, Math.min(regionMap.width - 1, Math.round(startPt.x)));
        const cy = Math.max(0, Math.min(regionMap.height - 1, Math.round(startPt.y)));
        const exactAtStart = regionMap.ids[cy * regionMap.width + cx];
        if (rids.length === 0 || (exactAtStart > 0 && !rids.includes(exactAtStart))) {
          const copies = expandSymmetryPoint(
            startPt.x,
            startPt.y,
            symmetryCenter.x,
            symmetryCenter.y,
            symmetry,
            0
          );
          const rebuilt: number[] = [];
          for (const cp of copies) {
            const rid = snapToNearestRegion(regionMap, cp.x, cp.y);
            if (rid > 0 && !rebuilt.includes(rid)) rebuilt.push(rid);
          }
          if (rebuilt.length > 0) rids = rebuilt;
        }
      }
      if (rids.length === 1) {
        return this.getOrBuildSingle(regionMap, rids[0], registry);
      }
      if (rids.length > 1) {
        const mask = buildUnionRegionClipMask(regionMap, rids, registry, 'l2-sym-mask', () => {
          this.evictUnpinned(registry);
        });
        if (mask) this.activeUnionMaskIds.add('l2-sym-mask');
        return mask;
      }
    }

    if (!lockedRegionId || lockedRegionId <= 0) return null;
    if (startPt) {
      const cx = Math.max(0, Math.min(regionMap.width - 1, Math.round(startPt.x)));
      const cy = Math.max(0, Math.min(regionMap.height - 1, Math.round(startPt.y)));
      const exactAtStart = regionMap.ids[cy * regionMap.width + cx];
      if (exactAtStart > 0 && exactAtStart !== lockedRegionId) {
        return this.getOrBuildSingle(regionMap, exactAtStart, registry);
      }
      if (exactAtStart === 0) {
        const direct = snapToNearestRegion(regionMap, startPt.x, startPt.y);
        const bounds = regionMap.regions[lockedRegionId - 1];
        const nearLockedBounds =
          Boolean(bounds) &&
          startPt.x >= bounds.minX - 12 &&
          startPt.x <= bounds.maxX + 12 &&
          startPt.y >= bounds.minY - 12 &&
          startPt.y <= bounds.maxY + 12;
        if (!nearLockedBounds && direct > 0) {
          return this.getOrBuildSingle(regionMap, direct, registry);
        }
      }
    }
    return this.getOrBuildSingle(regionMap, lockedRegionId, registry);
  }

  getOrBuildSingle(
    regionMap: RegionIdMap | null,
    regionId: number,
    registry: CanvasSurfaceRegistry,
    pinnedRegionIds?: ReadonlySet<number>
  ): RegionClipMask | null {
    if (!regionMap || regionId <= 0) return null;
    const cached = this.cache.get(regionId);
    if (cached) {
      this.cache.delete(regionId);
      this.cache.set(regionId, cached);
      return cached;
    }

    const bounds = regionMap.regions[regionId - 1];
    if (!bounds) return null;

    const bleed = 4;
    const offsetX = Math.max(0, bounds.minX - bleed);
    const offsetY = Math.max(0, bounds.minY - bleed);
    const endX = Math.min(regionMap.width, bounds.maxX + 1 + bleed);
    const endY = Math.min(regionMap.height, bounds.maxY + 1 + bleed);
    const width = Math.max(1, endX - offsetX);
    const height = Math.max(1, endY - offsetY);
    const maskBytes = width * height * 4;
    let totalMaskBytes = 0;
    for (const m of this.cache.values()) {
      totalMaskBytes += m.bytes ?? m.width * m.height * 4;
    }

    for (const candidateId of [...this.cache.keys()]) {
      if (this.cache.size < REGION_MASK_LRU_CAP && totalMaskBytes + maskBytes <= MAX_REGION_MASK_BYTES) {
        break;
      }
      if (pinnedRegionIds?.has(candidateId)) continue;
      const evicted = this.cache.get(candidateId);
      totalMaskBytes -= evicted?.bytes ?? (evicted ? evicted.width * evicted.height * 4 : 0);
      registry.releaseCanvas(`l2-mask-${candidateId}`);
      this.cache.delete(candidateId);
    }

    let maskCanvas: HTMLCanvasElement;
    try {
      maskCanvas = registry.allocateCanvas(`l2-mask-${regionId}`, width, height);
    } catch {
      this.evictUnpinned(registry, pinnedRegionIds);
      try {
        maskCanvas = registry.allocateCanvas(`l2-mask-${regionId}`, width, height);
      } catch {
        return null;
      }
    }
    const ctx = maskCanvas.getContext('2d');
    if (!ctx) return null;

    const imgData = ctx.createImageData(width, height);
    populateTightRegionClipAlpha(imgData.data, regionMap, regionId, offsetX, offsetY, width, height);
    ctx.putImageData(imgData, 0, 0);

    const mask: RegionClipMask = { canvas: maskCanvas, offsetX, offsetY, width, height, bytes: maskBytes };
    this.cache.set(regionId, mask);
    return mask;
  }
}
