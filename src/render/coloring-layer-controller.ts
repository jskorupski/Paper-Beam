import { getColoringPageById } from '../content/coloring';
import { isProceduralColoringId } from '../content/procedural-coloring';
import { ARTBOARD_LANDSCAPE, COLORING_WALL_DILATE_PX } from '../core/constants';
import { freehandFloodFill } from '../core/flood-fill';
import { hexToRgba } from '../core/prng';
import {
  buildRegionIdMap,
  decodeColoringInkAlpha,
  decodeRegionIdsRle,
  encodeColoringInkAlpha,
  encodeRegionIdsRle,
  fillRegionWithWallDilation,
  type RegionIdMap,
  snapToNearestRegion,
} from '../core/region-mask';
import { decompressRgba32Into } from '../core/rle-codec';
import type {
  ColoringPlacementLayout,
  CompiledColoringCacheRow,
  FillCommand,
  StickerAsset,
} from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { rasterizeColoringPage, selectColoringSvgForDimensions } from './coloring-rasterizer';

export interface RegionClipMask {
  canvas: HTMLCanvasElement;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  bytes?: number;
}

export interface ColoringCacheStore {
  getCompiledColoringPage(pageKey: string): Promise<CompiledColoringCacheRow | null>;
  putCompiledColoringPage(row: CompiledColoringCacheRow): Promise<void>;
}

interface CachedColoringPage {
  alphaRleBytes: Uint8Array;
  width: number;
  height: number;
  regionMap: RegionIdMap;
  placement?: ColoringPlacementLayout | null;
}

const REGION_MASK_LRU_CAP = 12;
const MAX_REGION_MASK_BYTES = 16 * 1024 * 1024;
const COLORING_PAGE_CACHE_CAP = 4;

function hashSvgBody(svgBody: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < svgBody.length; i++) {
    h ^= svgBody.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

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
  private placementLayout: ColoringPlacementLayout | null = null;
  private stayInsideLines = true;
  private regionMaskCache = new Map<number, RegionClipMask>();
  private pageCache = new Map<string, CachedColoringPage>();
  private customAssets = new Map<string, StickerAsset>();
  private cacheStore: ColoringCacheStore | null = null;
  private pendingProceduralCache: { pageId: string; row: CompiledColoringCacheRow } | null = null;
  private loadEpoch = 0;

  setCacheStore(store: ColoringCacheStore | null): void {
    this.cacheStore = store;
  }

  getActivePageId(): string | null {
    return this.activePageId;
  }

  getLineArtCanvas(): HTMLCanvasElement | null {
    return this.lineArtCanvas;
  }

  getRegionMap(): RegionIdMap | null {
    return this.regionMap;
  }

  getPlacementLayout(): ColoringPlacementLayout | null {
    return this.placementLayout;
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
    this.loadEpoch += 1;
    this.pendingProceduralCache = null;
    this.clearRegionMaskCache(registry);
    registry.releaseCanvas('l2-coloring-lines');
    this.lineArtCanvas = null;
    this.regionMap = null;
    this.activePageId = null;
    this.placementLayout = null;
  }

  flushPendingProceduralCache(): void {
    const pending = this.pendingProceduralCache;
    if (!this.cacheStore || !pending || pending.pageId !== this.activePageId) return;
    this.pendingProceduralCache = null;
    void this.cacheStore
      .putCompiledColoringPage({ ...pending.row, lastUsedAt: Date.now() })
      .catch(() => undefined);
  }

  registerCustomAsset(asset: StickerAsset): void {
    this.customAssets.set(asset.id, asset);
  }

  getCustomAsset(id: string): StickerAsset | undefined {
    return this.customAssets.get(id);
  }

  async loadPage(
    pageId: string | null,
    registry: CanvasSurfaceRegistry,
    targetWidth: number = ARTBOARD_LANDSCAPE.width,
    targetHeight: number = ARTBOARD_LANDSCAPE.height,
    placement?: ColoringPlacementLayout
  ): Promise<{ loadedPageId: string | null }> {
    const epoch = ++this.loadEpoch;
    if (!pageId) {
      this.clear(registry);
      return { loadedPageId: null };
    }
    const w = Math.max(1, Math.round(targetWidth));
    const h = Math.max(1, Math.round(targetHeight));
    const placementKey = placement
      ? `${placement.orientation}:${placement.dx},${placement.dy},${placement.drawW}x${placement.drawH}`
      : undefined;

    if (this.applyCachedPageSync(pageId, registry, w, h, placementKey)) {
      return { loadedPageId: this.activePageId };
    }

    const customAsset = this.customAssets.get(pageId);
    if (customAsset) {
      this.clearRegionMaskCache(registry);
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
      this.cachePageSnapshot(pageId, lineArtCanvas, regionMap, imgData.data);
      return { loadedPageId: this.activePageId };
    }

    this.clearRegionMaskCache(registry);
    registry.releaseCanvas('l2-coloring-lines');
    this.lineArtCanvas = null;
    this.regionMap = null;
    this.activePageId = pageId;
    const page = getColoringPageById(pageId);
    if (!page) throw new Error(`Unknown coloring page "${pageId}"`);

    const selected = selectColoringSvgForDimensions(page, w, h, placement?.orientation);
    const placementSuffix = placementKey ? `:${placementKey}` : '';
    const pageKey = `${page.id}:${w}x${h}${placementSuffix}:${hashSvgBody(selected.svgBody)}`;
    const memCacheKey = `${pageId}:${w}x${h}${placementSuffix}`;
    if (this.cacheStore) {
      try {
        const stored = await this.cacheStore.getCompiledColoringPage(pageKey);
        if (epoch !== this.loadEpoch) return { loadedPageId: this.activePageId };
        if (stored && stored.width === w && stored.height === h) {
          this.restoreFromCompiledRow(pageId, stored, registry, memCacheKey, placement ?? null);
          return { loadedPageId: this.activePageId };
        }
      } catch {
        // Fallback cleanly to SVG rasterization
      }
    }

    if (epoch !== this.loadEpoch) return { loadedPageId: this.activePageId };
    const rasterized = await rasterizeColoringPage(page, registry, w, h, placement);
    if (epoch !== this.loadEpoch) {
      return { loadedPageId: this.activePageId };
    }
    this.lineArtCanvas = rasterized.lineArtCanvas;
    this.regionMap = rasterized.regionMap;
    this.placementLayout = rasterized.placement;
    const rawView = new Uint8ClampedArray(
      rasterized.rgbaBytes.buffer,
      rasterized.rgbaBytes.byteOffset,
      rasterized.rgbaBytes.byteLength
    );
    const alphaRle = this.cachePageSnapshot(
      memCacheKey,
      rasterized.lineArtCanvas,
      rasterized.regionMap,
      rawView,
      rasterized.placement
    );
    if (this.cacheStore && alphaRle) {
      const regRle = encodeRegionIdsRle(rasterized.regionMap.ids);
      const alphaCopy = new Uint8Array(alphaRle.byteLength);
      alphaCopy.set(alphaRle);
      const regCopy = new Uint8Array(regRle.bytes.byteLength);
      regCopy.set(regRle.bytes);
      const cacheRow: CompiledColoringCacheRow = {
        pageKey,
        width: rasterized.regionMap.width,
        height: rasterized.regionMap.height,
        alphaRleBytes: alphaCopy.buffer,
        regionIsU16: regRle.isU16,
        regionIdsRleBytes: regCopy.buffer,
        regions: rasterized.regionMap.regions,
        lastUsedAt: Date.now(),
      };
      if (isProceduralColoringId(pageId)) {
        this.pendingProceduralCache = { pageId, row: cacheRow };
      } else {
        this.pendingProceduralCache = null;
        void this.cacheStore.putCompiledColoringPage(cacheRow).catch(() => undefined);
      }
    }
    return { loadedPageId: this.activePageId };
  }

  restoreFromCompiledRow(
    pageId: string,
    row: CompiledColoringCacheRow,
    registry: CanvasSurfaceRegistry,
    cacheKey = `${pageId}:${row.width}x${row.height}`,
    placement: ColoringPlacementLayout | null = null
  ): void {
    this.clear(registry);
    this.activePageId = pageId;
    this.placementLayout = placement
      ? { ...placement }
      : {
          orientation: row.height > row.width ? 'portrait' : 'landscape',
          dx: 0,
          dy: 0,
          drawW: row.width,
          drawH: row.height,
        };
    const lineArtCanvas = registry.allocateCanvas('l2-coloring-lines', row.width, row.height);
    const ctx = lineArtCanvas.getContext('2d');
    const alphaRle = new Uint8Array(row.alphaRleBytes);
    if (ctx) {
      const imgData = ctx.createImageData(row.width, row.height);
      decodeColoringInkAlpha(alphaRle, imgData.data);
      ctx.putImageData(imgData, 0, 0);
    }
    const regionMap: RegionIdMap = {
      width: row.width,
      height: row.height,
      ids: decodeRegionIdsRle(row.regionIsU16, new Uint8Array(row.regionIdsRleBytes), row.width * row.height),
      regions: row.regions,
    };
    this.lineArtCanvas = lineArtCanvas;
    this.regionMap = regionMap;
    if (this.pageCache.has(cacheKey)) this.pageCache.delete(cacheKey);
    while (this.pageCache.size >= COLORING_PAGE_CACHE_CAP) {
      const oldest = this.pageCache.keys().next().value;
      if (oldest === undefined) break;
      this.pageCache.delete(oldest);
    }
    this.pageCache.set(cacheKey, {
      alphaRleBytes: alphaRle,
      width: row.width,
      height: row.height,
      regionMap,
      placement: this.placementLayout,
    });
  }

  private cachePageSnapshot(
    pageId: string,
    lineArtCanvas: HTMLCanvasElement,
    regionMap: RegionIdMap,
    rgba?: Uint8ClampedArray,
    placement: ColoringPlacementLayout | null = null
  ): Uint8Array | null {
    let sourceRgba = rgba;
    if (!sourceRgba) {
      const tmp = document.createElement('canvas');
      tmp.width = regionMap.width;
      tmp.height = regionMap.height;
      const tCtx = tmp.getContext('2d', { willReadFrequently: true });
      if (!tCtx) {
        tmp.width = 0;
        tmp.height = 0;
        return null;
      }
      tCtx.drawImage(lineArtCanvas, 0, 0);
      const img = tCtx.getImageData(0, 0, regionMap.width, regionMap.height);
      tmp.width = 0;
      tmp.height = 0;
      sourceRgba = img.data;
    }
    const alphaRleBytes = encodeColoringInkAlpha(sourceRgba);
    if (this.pageCache.has(pageId)) {
      this.pageCache.delete(pageId);
    }
    while (this.pageCache.size >= COLORING_PAGE_CACHE_CAP) {
      const oldest = this.pageCache.keys().next().value;
      if (oldest === undefined) break;
      this.pageCache.delete(oldest);
    }
    this.pageCache.set(pageId, {
      alphaRleBytes,
      width: regionMap.width,
      height: regionMap.height,
      regionMap,
      placement,
    });
    return alphaRleBytes;
  }

  applyCachedPageSync(
    pageId: string | null,
    registry: CanvasSurfaceRegistry,
    targetWidth?: number,
    targetHeight?: number,
    placementKey?: string
  ): boolean {
    if (!pageId) {
      this.clear(registry);
      return true;
    }
    const suffix = placementKey ? `:${placementKey}` : '';
    const key =
      targetWidth !== undefined && targetHeight !== undefined
        ? `${pageId}:${Math.round(targetWidth)}x${Math.round(targetHeight)}${suffix}`
        : pageId;
    const cached = this.pageCache.get(key) ?? (!placementKey ? this.pageCache.get(pageId) : undefined);
    if (!cached) return false;
    const resolvedKey = this.pageCache.has(key) ? key : pageId;
    this.pageCache.delete(resolvedKey);
    this.pageCache.set(resolvedKey, cached);

    this.clearRegionMaskCache(registry);
    const lineArtCanvas = registry.allocateCanvas('l2-coloring-lines', cached.width, cached.height);
    const ctx = lineArtCanvas.getContext('2d');
    if (ctx) {
      const imgData = ctx.createImageData(cached.width, cached.height);
      decodeColoringInkAlpha(cached.alphaRleBytes, imgData.data);
      ctx.putImageData(imgData, 0, 0);
    }
    this.lineArtCanvas = lineArtCanvas;
    this.regionMap = cached.regionMap;
    this.activePageId = pageId;
    this.placementLayout = cached.placement ? { ...cached.placement } : null;
    return true;
  }

  /**
   * Restores saved uncompressed-origin L2 ink canvas, `RegionIdMap`, and `placementLayout`
   * when rotating back to the initial viewport orientation before making new edits.
   */
  restoreOriginLineArt(
    width: number,
    height: number,
    alphaRle: Uint8Array,
    regionMap: RegionIdMap,
    pageId: string,
    placement: ColoringPlacementLayout | null,
    registry: CanvasSurfaceRegistry
  ): void {
    this.clearRegionMaskCache(registry);
    const lineArtCanvas = registry.allocateCanvas('l2-coloring-lines', width, height);
    const ctx = lineArtCanvas.getContext('2d');
    if (ctx) {
      const imgData = ctx.createImageData(width, height);
      decodeColoringInkAlpha(alphaRle, imgData.data);
      ctx.putImageData(imgData, 0, 0);
    }
    this.lineArtCanvas = lineArtCanvas;
    this.regionMap = regionMap;
    this.activePageId = pageId;
    this.placementLayout = placement ? { ...placement } : null;
  }

  /**
   * Non-destructively repositions/scales existing L2 line art into expanded `(newW, newH)` paper
   * on mid-drawing orientation change, rebuilding `regionMap` so new outer margins are freely paintable.
   */
  remapToDimensions(
    newW: number,
    newH: number,
    layout: {
      sx?: number;
      sy?: number;
      sw?: number;
      sh?: number;
      dx: number;
      dy: number;
      drawW: number;
      drawH: number;
      scale: number;
    },
    registry: CanvasSurfaceRegistry
  ): void {
    if (!this.lineArtCanvas || !this.activePageId) return;
    const oldW = this.lineArtCanvas.width;
    const oldH = this.lineArtCanvas.height;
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
      return;
    }
    try {
      sCtx.clearRect(0, 0, newW, newH);
      sCtx.drawImage(this.lineArtCanvas, sx, sy, sw, sh, layout.dx, layout.dy, layout.drawW, layout.drawH);
      const imgData = sCtx.getImageData(0, 0, newW, newH);
      this.clearRegionMaskCache(registry);
      const nextCanvas = registry.allocateCanvas('l2-coloring-lines', newW, newH);
      nextCanvas.getContext('2d')?.putImageData(imgData, 0, 0);
      this.lineArtCanvas = nextCanvas;
      this.regionMap = buildRegionIdMap(imgData.data, newW, newH);
      const prev = this.placementLayout;
      if (prev) {
        this.placementLayout = {
          orientation: prev.orientation,
          dx: Math.round(layout.dx + (prev.dx - sx) * layout.scale),
          dy: Math.round(layout.dy + (prev.dy - sy) * layout.scale),
          drawW: Math.round(prev.drawW * layout.scale),
          drawH: Math.round(prev.drawH * layout.scale),
        };
      }
    } finally {
      staging.width = 0;
      staging.height = 0;
    }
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

  willLockRegionAt(x: number, y: number): boolean {
    if (!this.stayInsideLines || !this.regionMap) return false;
    return snapToNearestRegion(this.regionMap, x, y) > 0;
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

  /** Resolves region clip mask safely for replay, falling back to `startPt` region if IDs shifted. */
  resolveReplayRegionClipMask(
    lockedRegionId: number | undefined,
    startPt: { x: number; y: number } | undefined,
    registry: CanvasSurfaceRegistry
  ): RegionClipMask | null {
    if (!this.regionMap || !lockedRegionId || lockedRegionId <= 0) return null;
    if (startPt) {
      const cx = Math.max(0, Math.min(this.regionMap.width - 1, Math.round(startPt.x)));
      const cy = Math.max(0, Math.min(this.regionMap.height - 1, Math.round(startPt.y)));
      const exactAtStart = this.regionMap.ids[cy * this.regionMap.width + cx];
      if (exactAtStart > 0 && exactAtStart !== lockedRegionId) {
        return this.getOrBuildRegionClipMask(exactAtStart, registry);
      }
      if (exactAtStart === 0) {
        const direct = snapToNearestRegion(this.regionMap, startPt.x, startPt.y);
        const bounds = this.regionMap.regions[lockedRegionId - 1];
        const nearLockedBounds =
          Boolean(bounds) &&
          startPt.x >= bounds.minX - 12 &&
          startPt.x <= bounds.maxX + 12 &&
          startPt.y >= bounds.minY - 12 &&
          startPt.y <= bounds.maxY + 12;
        if (!nearLockedBounds && direct > 0) {
          return this.getOrBuildRegionClipMask(direct, registry);
        }
      }
    }
    return this.getOrBuildRegionClipMask(lockedRegionId, registry);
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

    let maskCanvas: HTMLCanvasElement;
    try {
      maskCanvas = registry.allocateCanvas(`l2-mask-${regionId}`, width, height);
    } catch {
      for (const candidateId of [...this.regionMaskCache.keys()]) {
        if (pinnedRegionIds?.has(candidateId)) continue;
        registry.releaseCanvas(`l2-mask-${candidateId}`);
        this.regionMaskCache.delete(candidateId);
      }
      try {
        maskCanvas = registry.allocateCanvas(`l2-mask-${regionId}`, width, height);
      } catch {
        return null;
      }
    }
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
    staging.width = 1;
    staging.height = 1;
    const sCtx = staging.getContext('2d', { willReadFrequently: true });
    if (!sCtx) {
      staging.width = 0;
      staging.height = 0;
      return false;
    }

    try {
      // Paint Bucket always obeys active coloring template outlines even when brush No Spill is OFF
      if (this.regionMap) {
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
          sCtx.putImageData(img, 0, 0, ox, oy, rw, rh);
          layerCtx.save();
          layerCtx.setTransform(1, 0, 0, 1, 0, 0);
          layerCtx.clearRect(ox, oy, rw, rh);
          layerCtx.drawImage(staging, ox, oy, rw, rh, ox, oy, rw, rh);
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
}
