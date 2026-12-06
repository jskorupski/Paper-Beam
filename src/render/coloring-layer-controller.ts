import { getColoringPageById } from '../content/coloring';
import { COLORING_WALL_DILATE_PX } from '../core/constants';
import { freehandFloodFill } from '../core/flood-fill';
import { hexToRgba } from '../core/prng';
import {
  buildRegionIdMap,
  fillRegionWithWallDilation,
  type RegionIdMap,
  snapToNearestRegion,
} from '../core/region-mask';
import { compressRgba32, decompressRgba32 } from '../core/rle-codec';
import type { FillCommand, StickerAsset } from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { rasterizeColoringPage } from './coloring-rasterizer';

export interface RegionClipMask {
  canvas: HTMLCanvasElement;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
}

interface CachedColoringPage {
  rleInkBytes: Uint8Array;
  width: number;
  height: number;
  regionMap: RegionIdMap;
}

const REGION_MASK_LRU_CAP = 5;
const COLORING_PAGE_CACHE_CAP = 4;

function populateTightRegionClipAlpha(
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
        const p = (outRow + lx) * 4;
        out[p] = 255;
        out[p + 1] = 255;
        out[p + 2] = 255;
        out[p + 3] = 255;
      }
    }
  }
}

/**
 * Manages L2 Coloring Line-Art overlay, O(1) RegionIdMap, LRU Stay-Inside-Lines clip masks,
 * and Smart Bucket fill execution on top of L1 paint layers.
 */
export class ColoringLayerController {
  private activePageId: string | null = null;
  private lineArtCanvas: HTMLCanvasElement | null = null;
  private regionMap: RegionIdMap | null = null;
  private stayInsideLines = true;
  private regionMaskCache = new Map<number, RegionClipMask>();
  private pageCache = new Map<string, CachedColoringPage>();
  private customAssets = new Map<string, StickerAsset>();

  getActivePageId(): string | null {
    return this.activePageId;
  }

  getLineArtCanvas(): HTMLCanvasElement | null {
    return this.lineArtCanvas;
  }

  getRegionMap(): RegionIdMap | null {
    return this.regionMap;
  }

  isStayInsideLinesEnabled(): boolean {
    return this.stayInsideLines;
  }

  setStayInsideLines(enabled: boolean): void {
    this.stayInsideLines = enabled;
  }

  getRegionAt(x: number, y: number): number {
    if (!this.regionMap) return 0;
    return snapToNearestRegion(this.regionMap, x, y);
  }

  clearRegionMaskCache(registry: CanvasSurfaceRegistry): void {
    for (const rid of this.regionMaskCache.keys()) {
      registry.releaseCanvas(`l2-mask-${rid}`);
    }
    this.regionMaskCache.clear();
  }

  clear(registry: CanvasSurfaceRegistry): void {
    this.clearRegionMaskCache(registry);
    registry.releaseCanvas('l2-coloring-lines');
    this.lineArtCanvas = null;
    this.regionMap = null;
    this.activePageId = null;
  }

  registerCustomAsset(asset: StickerAsset): void {
    this.customAssets.set(asset.id, asset);
  }

  async loadPage(
    pageId: string | null,
    registry: CanvasSurfaceRegistry
  ): Promise<{ loadedPageId: string | null }> {
    if (!pageId) {
      this.clear(registry);
      return { loadedPageId: null };
    }

    if (this.applyCachedPageSync(pageId, registry)) {
      return { loadedPageId: this.activePageId };
    }

    const customAsset = this.customAssets.get(pageId);
    if (customAsset) {
      this.clear(registry);
      this.activePageId = pageId;
      const lineArtCanvas = registry.allocateCanvas(
        'l2-coloring-lines',
        customAsset.width,
        customAsset.height
      );
      const ctx = lineArtCanvas.getContext('2d');
      if (!ctx) throw new Error('Failed to acquire L2 context for custom coloring asset');
      const imgData = ctx.createImageData(customAsset.width, customAsset.height);
      imgData.data.set(new Uint8ClampedArray(customAsset.rgbaBytes));
      ctx.putImageData(imgData, 0, 0);
      const regionMap = buildRegionIdMap(imgData.data, customAsset.width, customAsset.height);
      this.lineArtCanvas = lineArtCanvas;
      this.regionMap = regionMap;
      this.cachePageSnapshot(pageId, lineArtCanvas, regionMap);
      return { loadedPageId: this.activePageId };
    }

    this.clear(registry);
    this.activePageId = pageId;
    const page = getColoringPageById(pageId);
    if (!page) throw new Error(`Unknown coloring page "${pageId}"`);
    const rasterized = await rasterizeColoringPage(page, registry);
    this.lineArtCanvas = rasterized.lineArtCanvas;
    this.regionMap = rasterized.regionMap;
    this.cachePageSnapshot(pageId, rasterized.lineArtCanvas, rasterized.regionMap);
    return { loadedPageId: this.activePageId };
  }

  private cachePageSnapshot(pageId: string, lineArtCanvas: HTMLCanvasElement, regionMap: RegionIdMap): void {
    const ctx = lineArtCanvas.getContext('2d');
    if (!ctx || typeof ctx.getImageData !== 'function') return;
    const img = ctx.getImageData(0, 0, regionMap.width, regionMap.height);
    const rleInkBytes = compressRgba32(new Uint32Array(img.data.buffer));
    if (this.pageCache.has(pageId)) {
      this.pageCache.delete(pageId);
    }
    while (this.pageCache.size >= COLORING_PAGE_CACHE_CAP) {
      const oldest = this.pageCache.keys().next().value;
      if (oldest === undefined) break;
      this.pageCache.delete(oldest);
    }
    this.pageCache.set(pageId, {
      rleInkBytes,
      width: regionMap.width,
      height: regionMap.height,
      regionMap,
    });
  }

  applyCachedPageSync(pageId: string | null, registry: CanvasSurfaceRegistry): boolean {
    if (!pageId) {
      this.clear(registry);
      return true;
    }
    const cached = this.pageCache.get(pageId);
    if (!cached) return false;
    this.pageCache.delete(pageId);
    this.pageCache.set(pageId, cached);

    this.clearRegionMaskCache(registry);
    const lineArtCanvas = registry.allocateCanvas('l2-coloring-lines', cached.width, cached.height);
    const ctx = lineArtCanvas.getContext('2d');
    if (ctx) {
      const rgba = decompressRgba32(cached.rleInkBytes);
      const imgData = ctx.createImageData(cached.width, cached.height);
      imgData.data.set(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength));
      ctx.putImageData(imgData, 0, 0);
    }
    this.lineArtCanvas = lineArtCanvas;
    this.regionMap = cached.regionMap;
    this.activePageId = pageId;
    return true;
  }

  setCustomColoringLayer(
    pageId: string,
    lineArtCanvas: HTMLCanvasElement,
    regionMap: RegionIdMap,
    registry: CanvasSurfaceRegistry
  ): void {
    this.clearRegionMaskCache(registry);
    this.activePageId = pageId;
    this.lineArtCanvas = lineArtCanvas;
    this.regionMap = regionMap;
    this.cachePageSnapshot(pageId, lineArtCanvas, regionMap);
  }

  getLockedStrokeRegion(
    x: number,
    y: number,
    registry: CanvasSurfaceRegistry,
    pinnedRegionIds?: ReadonlySet<number>
  ): { lockedRegionId: number; clipMask: RegionClipMask | null } {
    if (!this.stayInsideLines || !this.regionMap) {
      return { lockedRegionId: 0, clipMask: null };
    }
    const lockedRegionId = snapToNearestRegion(this.regionMap, x, y);
    const clipMask =
      lockedRegionId > 0 ? this.getOrBuildRegionClipMask(lockedRegionId, registry, pinnedRegionIds) : null;
    return { lockedRegionId, clipMask };
  }

  getOrBuildRegionClipMask(
    regionId: number,
    registry: CanvasSurfaceRegistry,
    pinnedRegionIds?: ReadonlySet<number>
  ): RegionClipMask | null {
    if (!this.regionMap || regionId <= 0) return null;
    const cached = this.regionMaskCache.get(regionId);
    if (cached) {
      this.regionMaskCache.delete(regionId);
      this.regionMaskCache.set(regionId, cached);
      return cached;
    }

    const bounds = this.regionMap.regions[regionId - 1];
    if (!bounds) return null;

    if (this.regionMaskCache.size >= REGION_MASK_LRU_CAP) {
      for (const candidateId of [...this.regionMaskCache.keys()]) {
        if (this.regionMaskCache.size < REGION_MASK_LRU_CAP) break;
        if (pinnedRegionIds?.has(candidateId)) continue;
        registry.releaseCanvas(`l2-mask-${candidateId}`);
        this.regionMaskCache.delete(candidateId);
      }
    }

    const bleed = 4;
    const offsetX = Math.max(0, bounds.minX - bleed);
    const offsetY = Math.max(0, bounds.minY - bleed);
    const endX = Math.min(this.regionMap.width, bounds.maxX + 1 + bleed);
    const endY = Math.min(this.regionMap.height, bounds.maxY + 1 + bleed);
    const width = Math.max(1, endX - offsetX);
    const height = Math.max(1, endY - offsetY);

    const maskCanvas = registry.allocateCanvas(`l2-mask-${regionId}`, width, height);
    const ctx = maskCanvas.getContext('2d');
    if (!ctx) return null;

    const imgData = ctx.createImageData(width, height);
    populateTightRegionClipAlpha(imgData.data, this.regionMap, regionId, offsetX, offsetY, width, height);
    ctx.putImageData(imgData, 0, 0);

    const mask: RegionClipMask = { canvas: maskCanvas, offsetX, offsetY, width, height };
    this.regionMaskCache.set(regionId, mask);
    return mask;
  }

  executeFillCommand(
    layerCtx: CanvasRenderingContext2D | undefined,
    logicalWidth: number,
    logicalHeight: number,
    cmd: FillCommand
  ): boolean {
    if (!layerCtx) return false;
    const fillRgba = hexToRgba(cmd.color);
    const img = layerCtx.getImageData(0, 0, logicalWidth, logicalHeight);
    let changed = false;

    const respectLines = cmd.stayInsideLines ?? this.stayInsideLines;
    if (this.regionMap && respectLines) {
      const rid = snapToNearestRegion(this.regionMap, cmd.x, cmd.y);
      if (rid > 0) {
        changed = fillRegionWithWallDilation(
          img.data,
          this.regionMap,
          rid,
          fillRgba,
          cmd.glitter ? cmd.seed : undefined
        );
      }
    } else {
      changed = freehandFloodFill(
        img.data,
        logicalWidth,
        logicalHeight,
        cmd.x,
        cmd.y,
        fillRgba,
        42,
        cmd.glitter ? cmd.seed : undefined
      );
    }

    if (changed) {
      layerCtx.putImageData(img, 0, 0);
    }
    return changed;
  }
}
