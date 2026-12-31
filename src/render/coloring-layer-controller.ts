import { getColoringPageById } from '../content/coloring';
import { isProceduralColoringId } from '../content/procedural-coloring';
import { ARTBOARD_LANDSCAPE } from '../core/constants';
import {
  buildRegionIdMap,
  decodeRegionIdsRle,
  encodeRegionIdsRle,
  type RegionIdMap,
  snapToNearestRegion,
} from '../core/region-mask';
import type {
  ColoringPlacementLayout,
  CompiledColoringCacheRow,
  FillCommand,
  StickerAsset,
  SymmetryMode,
} from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import {
  type CachedColoringPageEntry,
  decodeInkAlphaToRegistryCanvas,
  encodeLineArtCanvasAlphaRle,
  putCappedPageCacheEntry,
  type RegionClipMask,
  RegionMaskCache,
} from './coloring-mask-cache';
import {
  coloringPlacementsEqual,
  executeColoringFillOp,
  formatColoringPlacementKey,
  loadCustomColoringAssetToLayer,
  rasterizeColoringPage,
  sanitizeColoringPlacement,
  sanitizeCustomColoringPlacement,
  selectColoringSvgForDimensions,
} from './coloring-rasterizer';

export type { RegionClipMask };

export interface ColoringCacheStore {
  getCompiledColoringPage(pageKey: string): Promise<CompiledColoringCacheRow | null>;
  putCompiledColoringPage(row: CompiledColoringCacheRow): Promise<void>;
}

const COLORING_PAGE_CACHE_CAP = 4;

function hashSvgBody(svgBody: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < svgBody.length; i++) {
    h ^= svgBody.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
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
  private lineArtVisible = true;
  private readonly maskCache = new RegionMaskCache();
  private pageCache = new Map<string, CachedColoringPageEntry>();
  private customAssets = new Map<string, StickerAsset>();
  private cacheStore: ColoringCacheStore | null = null;
  private pendingProceduralCache: { pageId: string; row: CompiledColoringCacheRow } | null = null;
  private pendingCrispRefresh: {
    pageId: string;
    width: number;
    height: number;
    placement: ColoringPlacementLayout;
    registry: CanvasSurfaceRegistry;
  } | null = null;
  private loadEpoch = 0;
  private lineArtVersion = 0;
  private onCrispRefresh?: () => void;
  private hasActiveStrokes?: () => boolean;

  setCacheStore(store: ColoringCacheStore | null): void {
    this.cacheStore = store;
  }

  setOnCrispRefresh(cb: (() => void) | undefined): void {
    this.onCrispRefresh = cb;
  }

  setHasActiveStrokes(cb: (() => boolean) | undefined): void {
    this.hasActiveStrokes = cb;
  }

  flushPendingCrispRefresh(): void {
    const pending = this.pendingCrispRefresh;
    if (!pending || this.hasActiveStrokes?.()) return;
    this.pendingCrispRefresh = null;
    if (
      this.activePageId !== pending.pageId ||
      !this.lineArtCanvas ||
      this.lineArtCanvas.width !== pending.width ||
      this.lineArtCanvas.height !== pending.height ||
      !coloringPlacementsEqual(this.placementLayout, pending.placement)
    ) {
      return;
    }
    void this.refreshCrispVectorAfterRemap(
      pending.pageId,
      pending.width,
      pending.height,
      pending.placement,
      pending.registry
    );
  }

  getActivePageId(): string | null {
    return this.activePageId;
  }

  getLineArtCanvas(): HTMLCanvasElement | null {
    return this.lineArtCanvas;
  }

  getLineArtVersion(): number {
    return this.lineArtVersion;
  }

  getRegionMap(): RegionIdMap | null {
    return this.regionMap;
  }

  getActiveRegionMapForFill(): RegionIdMap | null {
    return this.lineArtVisible ? this.regionMap : null;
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

  isLineArtVisible(): boolean {
    return this.lineArtVisible;
  }

  setLineArtVisible(visible: boolean): void {
    this.lineArtVisible = visible;
  }

  getRegionAt(x: number, y: number): number {
    if (!this.regionMap) return 0;
    return snapToNearestRegion(this.regionMap, x, y);
  }

  evictUnpinnedRegionMasks(registry: CanvasSurfaceRegistry, pinnedRegionIds?: ReadonlySet<number>): number {
    return this.maskCache.evictUnpinned(registry, pinnedRegionIds);
  }

  releaseUnionClipMask(surfaceId: string | undefined, registry: CanvasSurfaceRegistry): void {
    this.maskCache.releaseUnionMask(surfaceId, registry);
  }

  clearRegionMaskCache(registry: CanvasSurfaceRegistry): void {
    this.maskCache.clear(registry);
  }

  clear(registry: CanvasSurfaceRegistry): void {
    this.loadEpoch += 1;
    this.lineArtVersion += 1;
    this.pendingProceduralCache = null;
    this.pendingCrispRefresh = null;
    this.clearRegionMaskCache(registry);
    registry.releaseCanvas('l2-coloring-lines');
    this.lineArtCanvas = null;
    this.regionMap = null;
    this.activePageId = null;
    this.placementLayout = null;
  }

  dispose(registry: CanvasSurfaceRegistry): void {
    this.clear(registry);
    this.pageCache.clear();
    this.customAssets.clear();
  }

  getPageCacheSize(): number {
    return this.pageCache.size;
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

  clearCustomAssets(): void {
    this.customAssets.clear();
  }

  getCustomAsset(id: string): StickerAsset | undefined {
    return this.customAssets.get(id);
  }

  async loadPage(
    pageId: string | null,
    registry: CanvasSurfaceRegistry,
    targetWidth?: number,
    targetHeight?: number,
    placement?: ColoringPlacementLayout
  ): Promise<{ loadedPageId: string | null }> {
    const epoch = ++this.loadEpoch;
    this.pendingCrispRefresh = null;
    if (!pageId) {
      this.clear(registry);
      return { loadedPageId: null };
    }
    const customAsset = this.customAssets.get(pageId);
    if (customAsset) {
      const cw = targetWidth !== undefined ? Math.max(1, Math.round(targetWidth)) : customAsset.width;
      const ch = targetHeight !== undefined ? Math.max(1, Math.round(targetHeight)) : customAsset.height;
      const effPlace = sanitizeCustomColoringPlacement(
        customAsset.width,
        customAsset.height,
        cw,
        ch,
        placement
      );
      const placementKey = formatColoringPlacementKey(effPlace);
      if (this.applyCachedPageSyncInternal(pageId, registry, cw, ch, placementKey)) {
        return { loadedPageId: this.activePageId };
      }
      this.clearRegionMaskCache(registry);
      this.activePageId = pageId;
      const loaded = loadCustomColoringAssetToLayer(customAsset, registry, cw, ch, effPlace);
      this.lineArtCanvas = loaded.lineArtCanvas;
      this.lineArtVersion += 1;
      this.regionMap = loaded.regionMap;
      this.placementLayout = loaded.placement;
      this.cachePageSnapshot(
        `${pageId}:${cw}x${ch}:${formatColoringPlacementKey(loaded.placement)}`,
        loaded.lineArtCanvas,
        loaded.regionMap,
        loaded.rgbaBytes,
        loaded.placement
      );
      return { loadedPageId: this.activePageId };
    }

    const page = getColoringPageById(pageId);
    if (!page) throw new Error(`Unknown coloring page "${pageId}"`);

    const w = Math.max(1, Math.round(targetWidth ?? ARTBOARD_LANDSCAPE.width));
    const h = Math.max(1, Math.round(targetHeight ?? ARTBOARD_LANDSCAPE.height));
    const resolvedPlace = sanitizeColoringPlacement(page, w, h, placement);
    const placementKey = formatColoringPlacementKey(resolvedPlace);
    if (this.applyCachedPageSyncInternal(pageId, registry, w, h, placementKey)) {
      return { loadedPageId: this.activePageId };
    }

    this.clearRegionMaskCache(registry);
    registry.releaseCanvas('l2-coloring-lines');
    this.lineArtCanvas = null;
    this.lineArtVersion += 1;
    this.regionMap = null;
    this.activePageId = pageId;

    const selected =
      resolvedPlace.framing === 'adaptive' && page.composeAdaptiveSvg
        ? {
            svgBody: page.composeAdaptiveSvg(resolvedPlace.sourceWidth ?? w, resolvedPlace.sourceHeight ?? h),
          }
        : selectColoringSvgForDimensions(page, w, h, resolvedPlace.orientation);
    const pageKey = `${page.id}:${w}x${h}:${placementKey}:${hashSvgBody(selected.svgBody)}`;
    const memCacheKey = `${pageId}:${w}x${h}:${placementKey}`;
    if (this.cacheStore) {
      try {
        const stored = await this.cacheStore.getCompiledColoringPage(pageKey);
        if (epoch !== this.loadEpoch) return { loadedPageId: this.activePageId };
        if (stored && stored.width === w && stored.height === h) {
          const restPlace = stored.placement
            ? sanitizeColoringPlacement(page, w, h, stored.placement)
            : resolvedPlace;
          this.restoreFromCompiledRow(pageId, stored, registry, memCacheKey, restPlace);
          return { loadedPageId: this.activePageId };
        }
      } catch {
        // Fallback cleanly to SVG rasterization
      }
    }

    if (epoch !== this.loadEpoch) return { loadedPageId: this.activePageId };
    const rasterized = await rasterizeColoringPage(page, registry, w, h, resolvedPlace);
    if (epoch !== this.loadEpoch) {
      return { loadedPageId: this.activePageId };
    }
    this.lineArtCanvas = rasterized.lineArtCanvas;
    this.lineArtVersion += 1;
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
        placement: rasterized.placement,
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
    const orient = row.height > row.width ? 'portrait' : 'landscape';
    const srcW = orient === 'portrait' ? 1200 : 1600;
    const srcH = orient === 'portrait' ? 1600 : 1200;
    const scale = Math.min(row.width / srcW, row.height / srcH);
    const fDrawW = Math.round(srcW * scale);
    const fDrawH = Math.round(srcH * scale);
    this.placementLayout = placement
      ? { ...placement }
      : {
          orientation: orient,
          dx: Math.round((row.width - fDrawW) / 2),
          dy: Math.round((row.height - fDrawH) / 2),
          drawW: fDrawW,
          drawH: fDrawH,
        };
    const alphaRle = new Uint8Array(row.alphaRleBytes);
    const lineArtCanvas = decodeInkAlphaToRegistryCanvas(alphaRle, row.width, row.height, registry);
    const regionMap: RegionIdMap = {
      width: row.width,
      height: row.height,
      ids: decodeRegionIdsRle(row.regionIsU16, new Uint8Array(row.regionIdsRleBytes), row.width * row.height),
      regions: row.regions,
    };
    this.lineArtCanvas = lineArtCanvas;
    this.lineArtVersion += 1;
    this.regionMap = regionMap;
    putCappedPageCacheEntry(this.pageCache, COLORING_PAGE_CACHE_CAP, cacheKey, {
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
    const alphaRleBytes = encodeLineArtCanvasAlphaRle(lineArtCanvas, regionMap.width, regionMap.height, rgba);
    if (!alphaRleBytes) return null;
    putCappedPageCacheEntry(this.pageCache, COLORING_PAGE_CACHE_CAP, pageId, {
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
    const applied = this.applyCachedPageSyncInternal(
      pageId,
      registry,
      targetWidth,
      targetHeight,
      placementKey
    );
    if (applied) {
      this.loadEpoch += 1;
      this.pendingCrispRefresh = null;
    }
    return applied;
  }

  private applyCachedPageSyncInternal(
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
    const hasDims = targetWidth !== undefined && targetHeight !== undefined;
    const rw = hasDims ? Math.round(targetWidth) : 0;
    const rh = hasDims ? Math.round(targetHeight) : 0;
    const suffix = placementKey ? `:${placementKey}` : '';
    const exactKey = hasDims ? `${pageId}:${rw}x${rh}${suffix}` : pageId;
    let resolvedKey: string | null = null;
    let cached = this.pageCache.get(exactKey);
    if (cached) {
      resolvedKey = exactKey;
    } else if (hasDims && placementKey) {
      const baseKey = `${pageId}:${rw}x${rh}`;
      const baseCached = this.pageCache.get(baseKey);
      if (baseCached?.placement && formatColoringPlacementKey(baseCached.placement) === placementKey) {
        cached = baseCached;
        resolvedKey = baseKey;
      }
    } else if (!placementKey) {
      const direct = this.pageCache.get(pageId);
      if (direct && (!hasDims || (direct.width === rw && direct.height === rh))) {
        cached = direct;
        resolvedKey = pageId;
      } else {
        const prefix = hasDims ? `${pageId}:${rw}x${rh}:` : `${pageId}:`;
        // Scan all entries without early break so the newest (most recently used) placement wins
        for (const [k, v] of this.pageCache) {
          if (k.startsWith(prefix) && (!hasDims || (v.width === rw && v.height === rh))) {
            cached = v;
            resolvedKey = k;
          }
        }
      }
    }
    if (!cached || !resolvedKey) return false;
    this.pageCache.delete(resolvedKey);
    this.pageCache.set(resolvedKey, cached);

    this.clearRegionMaskCache(registry);
    this.lineArtCanvas = decodeInkAlphaToRegistryCanvas(
      cached.alphaRleBytes,
      cached.width,
      cached.height,
      registry
    );
    this.lineArtVersion += 1;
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
    this.loadEpoch += 1;
    this.pendingCrispRefresh = null;
    this.clearRegionMaskCache(registry);
    this.lineArtCanvas = decodeInkAlphaToRegistryCanvas(alphaRle, width, height, registry);
    this.lineArtVersion += 1;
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
      // Harden bilinear anti-aliased ink barriers so post-rotation flood fill never leaks
      for (let i = 3; i < imgData.data.length; i += 4) {
        if (imgData.data[i] >= 44) imgData.data[i] = Math.min(255, Math.round(imgData.data[i] * 1.65));
      }
      this.clearRegionMaskCache(registry);
      const nextCanvas = registry.allocateCanvas('l2-coloring-lines', newW, newH);
      nextCanvas.getContext('2d')?.putImageData(imgData, 0, 0);
      this.lineArtCanvas = nextCanvas;
      this.lineArtVersion += 1;
      this.regionMap = buildRegionIdMap(imgData.data, newW, newH);
      const prev = this.placementLayout;
      this.placementLayout = prev
        ? {
            orientation: prev.orientation,
            dx: Math.round(layout.dx + (prev.dx - sx) * layout.scale),
            dy: Math.round(layout.dy + (prev.dy - sy) * layout.scale),
            drawW: Math.round(prev.drawW * layout.scale),
            drawH: Math.round(prev.drawH * layout.scale),
            ...(prev.framing ? { framing: prev.framing } : {}),
            ...(prev.sourceWidth ? { sourceWidth: prev.sourceWidth } : {}),
            ...(prev.sourceHeight ? { sourceHeight: prev.sourceHeight } : {}),
          }
        : {
            orientation: oldH > oldW ? 'portrait' : 'landscape',
            dx: Math.round(layout.dx - sx * layout.scale),
            dy: Math.round(layout.dy - sy * layout.scale),
            drawW: Math.round(oldW * layout.scale),
            drawH: Math.round(oldH * layout.scale),
          };
      const cacheKey = `${this.activePageId}:${newW}x${newH}:${formatColoringPlacementKey(this.placementLayout)}`;
      this.cachePageSnapshot(cacheKey, nextCanvas, this.regionMap, imgData.data, this.placementLayout);
      if (!this.activePageId.startsWith('custom-coloring-') && typeof Image !== 'undefined') {
        void this.refreshCrispVectorAfterRemap(
          this.activePageId,
          newW,
          newH,
          { ...this.placementLayout },
          registry
        );
      }
    } finally {
      staging.width = 0;
      staging.height = 0;
    }
  }

  private async refreshCrispVectorAfterRemap(
    targetPageId: string,
    newW: number,
    newH: number,
    targetPlace: ColoringPlacementLayout,
    registry: CanvasSurfaceRegistry
  ): Promise<void> {
    const epoch = ++this.loadEpoch;
    this.pendingCrispRefresh = null;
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
      if (
        epoch !== this.loadEpoch ||
        this.activePageId !== targetPageId ||
        !this.lineArtCanvas ||
        this.lineArtCanvas.width !== newW ||
        this.lineArtCanvas.height !== newH ||
        !coloringPlacementsEqual(this.placementLayout, targetPlace)
      ) {
        return;
      }
      if (this.hasActiveStrokes?.()) {
        this.pendingCrispRefresh = {
          pageId: targetPageId,
          width: newW,
          height: newH,
          placement: { ...targetPlace },
          registry,
        };
        return;
      }
      const ctx = this.lineArtCanvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, newW, newH);
      ctx.drawImage(scratch, 0, 0);
      this.lineArtVersion += 1;
      this.clearRegionMaskCache(registry);
      this.regionMap = crisp.regionMap;
      const rawView = new Uint8ClampedArray(
        crisp.rgbaBytes.buffer,
        crisp.rgbaBytes.byteOffset,
        crisp.rgbaBytes.byteLength
      );
      const cacheKey = `${targetPageId}:${newW}x${newH}:${formatColoringPlacementKey(targetPlace)}`;
      this.cachePageSnapshot(cacheKey, this.lineArtCanvas, this.regionMap, rawView, targetPlace);
      this.onCrispRefresh?.();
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

  setCustomColoringLayer(
    pageId: string,
    lineArtCanvas: HTMLCanvasElement,
    regionMap: RegionIdMap,
    registry: CanvasSurfaceRegistry
  ): void {
    this.loadEpoch += 1;
    this.pendingCrispRefresh = null;
    this.clearRegionMaskCache(registry);
    this.activePageId = pageId;
    this.lineArtCanvas = lineArtCanvas;
    this.lineArtVersion += 1;
    this.regionMap = regionMap;
    this.placementLayout = {
      orientation: regionMap.height > regionMap.width ? 'portrait' : 'landscape',
      dx: 0,
      dy: 0,
      drawW: regionMap.width,
      drawH: regionMap.height,
    };
    const cacheKey = `${pageId}:${regionMap.width}x${regionMap.height}:${formatColoringPlacementKey(this.placementLayout)}`;
    this.cachePageSnapshot(cacheKey, lineArtCanvas, regionMap, undefined, this.placementLayout);
  }

  willLockRegionAt(x: number, y: number): boolean {
    if (!this.stayInsideLines || !this.lineArtVisible || !this.regionMap) return false;
    return snapToNearestRegion(this.regionMap, x, y) > 0;
  }

  getLockedStrokeRegions(
    pts: ReadonlyArray<{ x: number; y: number }>,
    registry: CanvasSurfaceRegistry,
    pinnedRegionIds?: ReadonlySet<number>,
    symMaskSurfaceId = 'l2-sym-mask'
  ): { lockedRegionId: number; lockedRegionIds?: number[]; clipMask: RegionClipMask | null } {
    if (!this.stayInsideLines || !this.lineArtVisible || !this.regionMap) {
      return { lockedRegionId: 0, clipMask: null };
    }
    return this.maskCache.getLockedStrokeRegions(
      this.regionMap,
      pts,
      registry,
      pinnedRegionIds,
      symMaskSurfaceId
    );
  }

  getLockedStrokeRegion(
    x: number,
    y: number,
    registry: CanvasSurfaceRegistry,
    pinnedRegionIds?: ReadonlySet<number>
  ): { lockedRegionId: number; clipMask: RegionClipMask | null } {
    const res = this.getLockedStrokeRegions([{ x, y }], registry, pinnedRegionIds);
    return { lockedRegionId: res.lockedRegionId, clipMask: res.clipMask };
  }

  /** Resolves region clip mask safely for replay, rebuilding union masks or falling back if IDs shifted. */
  resolveReplayRegionClipMask(
    lockedRegionId: number | undefined,
    startPt: { x: number; y: number } | undefined,
    registry: CanvasSurfaceRegistry,
    lockedRegionIds?: readonly number[],
    symmetry?: SymmetryMode,
    symmetryCenter?: { x: number; y: number }
  ): RegionClipMask | null {
    return this.maskCache.resolveReplayClipMask(
      this.regionMap,
      lockedRegionId,
      startPt,
      registry,
      lockedRegionIds,
      symmetry,
      symmetryCenter
    );
  }

  getOrBuildRegionClipMask(
    regionId: number,
    registry: CanvasSurfaceRegistry,
    pinnedRegionIds?: ReadonlySet<number>
  ): RegionClipMask | null {
    return this.maskCache.getOrBuildSingle(this.regionMap, regionId, registry, pinnedRegionIds);
  }

  executeFillCommand(
    layerCtx: CanvasRenderingContext2D | undefined,
    logicalWidth: number,
    logicalHeight: number,
    cmd: FillCommand
  ): boolean {
    return executeColoringFillOp(
      this.lineArtVisible ? this.regionMap : null,
      layerCtx,
      logicalWidth,
      logicalHeight,
      cmd
    );
  }
}
