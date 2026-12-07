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
import { compressRgba32, decompressRgba32Into } from '../core/rle-codec';
import type { FillCommand, StickerAsset } from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { rasterizeColoringPage } from './coloring-rasterizer';

export interface RegionClipMask {
  canvas: HTMLCanvasElement;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  bytes?: number;
}

interface CachedColoringPage {
  rleInkBytes: Uint8Array;
  width: number;
  height: number;
  regionMap: RegionIdMap;
}

const REGION_MASK_LRU_CAP = 5;
const MAX_REGION_MASK_BYTES = 12 * 1024 * 1024;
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
      const rawBytes = new Uint8Array(customAsset.rgbaBytes);
      const isCompressed =
        rawBytes.byteLength >= 4 &&
        rawBytes[0] === 0x50 &&
        rawBytes[1] === 0x42 &&
        rawBytes[2] === 0x52 &&
        (rawBytes[3] === 0x31 || rawBytes[3] === 0x32);
      if (isCompressed) {
        decompressRgba32Into(rawBytes, new Uint32Array(imgData.data.buffer));
      } else {
        const rgba32 = new Uint32Array(
          customAsset.rgbaBytes,
          0,
          Math.min(customAsset.width * customAsset.height, Math.floor(customAsset.rgbaBytes.byteLength / 4))
        );
        imgData.data.set(new Uint8ClampedArray(rgba32.buffer, rgba32.byteOffset, rgba32.byteLength));
      }
      ctx.putImageData(imgData, 0, 0);
      const regionMap = buildRegionIdMap(imgData.data, customAsset.width, customAsset.height);
      this.lineArtCanvas = lineArtCanvas;
      this.regionMap = regionMap;
      this.cachePageSnapshot(pageId, lineArtCanvas, regionMap, new Uint32Array(imgData.data.buffer));
      return { loadedPageId: this.activePageId };
    }

    this.clear(registry);
    this.activePageId = pageId;
    const page = getColoringPageById(pageId);
    if (!page) throw new Error(`Unknown coloring page "${pageId}"`);
    const rasterized = await rasterizeColoringPage(page, registry);
    this.lineArtCanvas = rasterized.lineArtCanvas;
    this.regionMap = rasterized.regionMap;
    this.cachePageSnapshot(pageId, rasterized.lineArtCanvas, rasterized.regionMap, rasterized.rgbaBytes);
    return { loadedPageId: this.activePageId };
  }

  private cachePageSnapshot(
    pageId: string,
    lineArtCanvas: HTMLCanvasElement,
    regionMap: RegionIdMap,
    rgba32?: Uint32Array
  ): void {
    let source32 = rgba32;
    if (!source32) {
      const tmp = document.createElement('canvas');
      tmp.width = regionMap.width;
      tmp.height = regionMap.height;
      const tCtx = tmp.getContext('2d', { willReadFrequently: true });
      if (!tCtx) {
        tmp.width = 0;
        tmp.height = 0;
        return;
      }
      tCtx.drawImage(lineArtCanvas, 0, 0);
      const img = tCtx.getImageData(0, 0, regionMap.width, regionMap.height);
      tmp.width = 0;
      tmp.height = 0;
      source32 = new Uint32Array(img.data.buffer);
    }
    const rleInkBytes = compressRgba32(source32);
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
      const imgData = ctx.createImageData(cached.width, cached.height);
      decompressRgba32Into(cached.rleInkBytes, new Uint32Array(imgData.data.buffer));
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

    const bleed = 4;
    const offsetX = Math.max(0, bounds.minX - bleed);
    const offsetY = Math.max(0, bounds.minY - bleed);
    const endX = Math.min(this.regionMap.width, bounds.maxX + 1 + bleed);
    const endY = Math.min(this.regionMap.height, bounds.maxY + 1 + bleed);
    const width = Math.max(1, endX - offsetX);
    const height = Math.max(1, endY - offsetY);
    const maskBytes = width * height * 4;
    let totalMaskBytes = 0;
    for (const m of this.regionMaskCache.values()) {
      totalMaskBytes += m.bytes ?? m.width * m.height * 4;
    }

    for (const candidateId of [...this.regionMaskCache.keys()]) {
      if (
        this.regionMaskCache.size < REGION_MASK_LRU_CAP &&
        totalMaskBytes + maskBytes <= MAX_REGION_MASK_BYTES
      ) {
        break;
      }
      if (pinnedRegionIds?.has(candidateId)) continue;
      const evicted = this.regionMaskCache.get(candidateId);
      totalMaskBytes -= evicted?.bytes ?? (evicted ? evicted.width * evicted.height * 4 : 0);
      registry.releaseCanvas(`l2-mask-${candidateId}`);
      this.regionMaskCache.delete(candidateId);
    }

    const maskCanvas = registry.allocateCanvas(`l2-mask-${regionId}`, width, height);
    const ctx = maskCanvas.getContext('2d');
    if (!ctx) return null;

    const imgData = ctx.createImageData(width, height);
    populateTightRegionClipAlpha(imgData.data, this.regionMap, regionId, offsetX, offsetY, width, height);
    ctx.putImageData(imgData, 0, 0);

    const mask: RegionClipMask = { canvas: maskCanvas, offsetX, offsetY, width, height, bytes: maskBytes };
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
    const staging = document.createElement('canvas');
    staging.width = logicalWidth;
    staging.height = logicalHeight;
    const sCtx = staging.getContext('2d', { willReadFrequently: true });
    if (!sCtx) {
      staging.width = 0;
      staging.height = 0;
      return false;
    }

    try {
      const respectLines = cmd.stayInsideLines ?? this.stayInsideLines;
      if (this.regionMap && respectLines) {
        const rid = snapToNearestRegion(this.regionMap, cmd.x, cmd.y);
        if (rid <= 0) return false;
        const bounds = this.regionMap.regions[rid - 1];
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
          populateTightRegionClipAlpha(clipImg.data, this.regionMap, rid, ox, oy, rw, rh);
          const curData = fullImg.data;
          const clipData = clipImg.data;
          const [fr, fg, fb] = fillRgba;
          let changed = false;
          for (let p = 0; p < clipData.length; p += 4) {
            if (clipData[p + 3] === 0) continue;
            if (
              curData[p] !== fr ||
              curData[p + 1] !== fg ||
              curData[p + 2] !== fb ||
              curData[p + 3] !== 255
            ) {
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
        // Glitter fill preserves exact deterministic pixel seeding over full-canvas ID map via staging buffer
        staging.width = logicalWidth;
        staging.height = logicalHeight;
        sCtx.clearRect(0, 0, logicalWidth, logicalHeight);
        sCtx.drawImage(layerCtx.canvas, 0, 0);
        const img = sCtx.getImageData(0, 0, logicalWidth, logicalHeight);
        const changed = fillRegionWithWallDilation(img.data, this.regionMap, rid, fillRgba, cmd.seed);
        if (changed) {
          sCtx.putImageData(img, ox, oy, ox, oy, rw, rh);
          layerCtx.save();
          layerCtx.setTransform(1, 0, 0, 1, 0, 0);
          layerCtx.clearRect(ox, oy, rw, rh);
          layerCtx.drawImage(staging, ox, oy, rw, rh, ox, oy, rw, rh);
          layerCtx.restore();
        }
        return changed;
      }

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
}
