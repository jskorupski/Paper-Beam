import { getColoringPageById } from '../content/coloring';
import { isProceduralColoringId } from '../content/procedural-coloring';
import { ARTBOARD_LANDSCAPE } from '../core/constants';
import {
  decodeRegionIdsRle,
  type RegionClipMask,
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
import {
  buildCompiledColoringCacheRow,
  type ColoringPendingCrispRefresh,
  type ColoringRemapLayout,
  lookupCachedColoringPageEntry,
  refreshCrispVectorAfterRemapOp,
  remapLineArtToDimensionsOp,
  resolveCompiledRowPlacement,
} from './coloring-remap-ops';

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
  #activePageId: string | null = null;
  #lineArtCanvas: HTMLCanvasElement | null = null;
  private regionMap: RegionIdMap | null = null;
  #placementLayout: ColoringPlacementLayout | null = null;
  #stayInsideLines = true;
  #lineArtVisible = true;
  readonly #maskCache = new RegionMaskCache();
  #pageCache = new Map<string, CachedColoringPageEntry>();
  #customAssets = new Map<string, StickerAsset>();
  #cacheStore: ColoringCacheStore | null = null;
  #pendingProceduralCache: { pageId: string; row: CompiledColoringCacheRow } | null = null;
  #pendingCrispRefresh: ColoringPendingCrispRefresh | null = null;
  #loadEpoch = 0;
  #lineArtVersion = 0;
  #onCrispRefresh?: () => void;
  #hasActiveStrokes?: () => boolean;

  setCacheStore(store: ColoringCacheStore | null): void {
    this.#cacheStore = store;
  }

  setOnCrispRefresh(cb: (() => void) | undefined): void {
    this.#onCrispRefresh = cb;
  }

  setHasActiveStrokes(cb: (() => boolean) | undefined): void {
    this.#hasActiveStrokes = cb;
  }

  flushPendingCrispRefresh(): void {
    const pending = this.#pendingCrispRefresh;
    if (!pending || this.#hasActiveStrokes?.()) return;
    this.#pendingCrispRefresh = null;
    if (
      this.#activePageId !== pending.pageId ||
      !this.#lineArtCanvas ||
      this.#lineArtCanvas.width !== pending.width ||
      this.#lineArtCanvas.height !== pending.height ||
      !coloringPlacementsEqual(this.#placementLayout, pending.placement)
    ) {
      return;
    }
    void this.#refreshCrispVectorAfterRemap(
      pending.pageId,
      pending.width,
      pending.height,
      pending.placement,
      pending.registry
    );
  }

  getActivePageId = (): string | null => this.#activePageId;
  getLineArtCanvas = (): HTMLCanvasElement | null => this.#lineArtCanvas;
  getLineArtVersion = (): number => this.#lineArtVersion;
  getRegionMap = (): RegionIdMap | null => this.regionMap;
  getActiveRegionMapForFill = (): RegionIdMap | null => (this.#lineArtVisible ? this.regionMap : null);
  getPlacementLayout = (): ColoringPlacementLayout | null => this.#placementLayout;
  isStayInsideLinesEnabled = (): boolean => this.#stayInsideLines;
  setStayInsideLines = (enabled: boolean): void => {
    this.#stayInsideLines = enabled;
  };
  isLineArtVisible = (): boolean => this.#lineArtVisible;
  setLineArtVisible = (visible: boolean): void => {
    this.#lineArtVisible = visible;
  };

  getRegionAt(x: number, y: number): number {
    if (!this.regionMap) return 0;
    return snapToNearestRegion(this.regionMap, x, y);
  }

  evictUnpinnedRegionMasks(registry: CanvasSurfaceRegistry, pinnedRegionIds?: ReadonlySet<number>): number {
    return this.#maskCache.evictUnpinned(registry, pinnedRegionIds);
  }

  releaseUnionClipMask(surfaceId: string | undefined, registry: CanvasSurfaceRegistry): void {
    this.#maskCache.releaseUnionMask(surfaceId, registry);
  }

  clearRegionMaskCache(registry: CanvasSurfaceRegistry): void {
    this.#maskCache.clear(registry);
  }

  clear(registry: CanvasSurfaceRegistry): void {
    this.#loadEpoch += 1;
    this.#lineArtVersion += 1;
    this.#pendingProceduralCache = null;
    this.#pendingCrispRefresh = null;
    this.clearRegionMaskCache(registry);
    registry.releaseCanvas('l2-coloring-lines');
    this.#lineArtCanvas = null;
    this.regionMap = null;
    this.#activePageId = null;
    this.#placementLayout = null;
  }

  dispose(registry: CanvasSurfaceRegistry): void {
    this.clear(registry);
    this.#pageCache.clear();
    this.#customAssets.clear();
  }

  getPageCacheSize(): number {
    return this.#pageCache.size;
  }

  flushPendingProceduralCache(): void {
    const pending = this.#pendingProceduralCache;
    if (!this.#cacheStore || !pending || pending.pageId !== this.#activePageId) return;
    this.#pendingProceduralCache = null;
    void this.#cacheStore
      .putCompiledColoringPage({ ...pending.row, lastUsedAt: Date.now() })
      .catch(() => undefined);
  }

  registerCustomAsset(asset: StickerAsset): void {
    this.#customAssets.set(asset.id, asset);
  }

  clearCustomAssets(): void {
    this.#customAssets.clear();
  }

  getCustomAsset(id: string): StickerAsset | undefined {
    return this.#customAssets.get(id);
  }

  async loadPage(
    pageId: string | null,
    registry: CanvasSurfaceRegistry,
    targetWidth?: number,
    targetHeight?: number,
    placement?: ColoringPlacementLayout
  ): Promise<{ loadedPageId: string | null }> {
    const epoch = ++this.#loadEpoch;
    this.#pendingCrispRefresh = null;
    if (!pageId) {
      this.clear(registry);
      return { loadedPageId: null };
    }
    const customAsset = this.#customAssets.get(pageId);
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
      if (this.#applyCachedPageSyncInternal(pageId, registry, cw, ch, placementKey)) {
        return { loadedPageId: this.#activePageId };
      }
      this.clearRegionMaskCache(registry);
      this.#activePageId = pageId;
      const loaded = loadCustomColoringAssetToLayer(customAsset, registry, cw, ch, effPlace);
      this.#lineArtCanvas = loaded.lineArtCanvas;
      this.#lineArtVersion += 1;
      this.regionMap = loaded.regionMap;
      this.#placementLayout = loaded.placement;
      this.#cachePageSnapshot(
        `${pageId}:${cw}x${ch}:${formatColoringPlacementKey(loaded.placement)}`,
        loaded.lineArtCanvas,
        loaded.regionMap,
        loaded.rgbaBytes,
        loaded.placement
      );
      return { loadedPageId: this.#activePageId };
    }

    const page = getColoringPageById(pageId);
    if (!page) throw new Error(`Unknown coloring page "${pageId}"`);

    const w = Math.max(1, Math.round(targetWidth ?? ARTBOARD_LANDSCAPE.width));
    const h = Math.max(1, Math.round(targetHeight ?? ARTBOARD_LANDSCAPE.height));
    const resolvedPlace = sanitizeColoringPlacement(page, w, h, placement);
    const placementKey = formatColoringPlacementKey(resolvedPlace);
    if (this.#applyCachedPageSyncInternal(pageId, registry, w, h, placementKey)) {
      return { loadedPageId: this.#activePageId };
    }

    this.clearRegionMaskCache(registry);
    registry.releaseCanvas('l2-coloring-lines');
    this.#lineArtCanvas = null;
    this.#lineArtVersion += 1;
    this.regionMap = null;
    this.#activePageId = pageId;

    const selected =
      resolvedPlace.framing === 'adaptive' && page.composeAdaptiveSvg
        ? {
            svgBody: page.composeAdaptiveSvg(resolvedPlace.sourceWidth ?? w, resolvedPlace.sourceHeight ?? h),
          }
        : selectColoringSvgForDimensions(page, w, h, resolvedPlace.orientation);
    const pageKey = `${page.id}:${w}x${h}:${placementKey}:${hashSvgBody(selected.svgBody)}`;
    const memCacheKey = `${pageId}:${w}x${h}:${placementKey}`;
    if (this.#cacheStore) {
      try {
        const stored = await this.#cacheStore.getCompiledColoringPage(pageKey);
        if (epoch !== this.#loadEpoch) return { loadedPageId: this.#activePageId };
        if (stored && stored.width === w && stored.height === h) {
          const restPlace = stored.placement
            ? sanitizeColoringPlacement(page, w, h, stored.placement)
            : resolvedPlace;
          this.restoreFromCompiledRow(pageId, stored, registry, memCacheKey, restPlace);
          return { loadedPageId: this.#activePageId };
        }
      } catch {
        // Fallback cleanly to SVG rasterization
      }
    }

    if (epoch !== this.#loadEpoch) return { loadedPageId: this.#activePageId };
    const rasterized = await rasterizeColoringPage(page, registry, w, h, resolvedPlace);
    if (epoch !== this.#loadEpoch) {
      return { loadedPageId: this.#activePageId };
    }
    this.#lineArtCanvas = rasterized.lineArtCanvas;
    this.#lineArtVersion += 1;
    this.regionMap = rasterized.regionMap;
    this.#placementLayout = rasterized.placement;
    const rawView = new Uint8ClampedArray(
      rasterized.rgbaBytes.buffer,
      rasterized.rgbaBytes.byteOffset,
      rasterized.rgbaBytes.byteLength
    );
    const alphaRle = this.#cachePageSnapshot(
      memCacheKey,
      rasterized.lineArtCanvas,
      rasterized.regionMap,
      rawView,
      rasterized.placement
    );
    if (this.#cacheStore && alphaRle) {
      const cacheRow = buildCompiledColoringCacheRow(
        pageKey,
        alphaRle,
        rasterized.regionMap,
        rasterized.placement
      );
      if (isProceduralColoringId(pageId)) {
        this.#pendingProceduralCache = { pageId, row: cacheRow };
      } else {
        this.#pendingProceduralCache = null;
        void this.#cacheStore.putCompiledColoringPage(cacheRow).catch(() => undefined);
      }
    }
    return { loadedPageId: this.#activePageId };
  }

  restoreFromCompiledRow(
    pageId: string,
    row: CompiledColoringCacheRow,
    registry: CanvasSurfaceRegistry,
    cacheKey = `${pageId}:${row.width}x${row.height}`,
    placement: ColoringPlacementLayout | null = null
  ): void {
    this.clear(registry);
    this.#activePageId = pageId;
    this.#placementLayout = resolveCompiledRowPlacement(row.width, row.height, placement);
    const alphaRle = new Uint8Array(row.alphaRleBytes);
    const lineArtCanvas = decodeInkAlphaToRegistryCanvas(alphaRle, row.width, row.height, registry);
    const regionMap: RegionIdMap = {
      width: row.width,
      height: row.height,
      ids: decodeRegionIdsRle(row.regionIsU16, new Uint8Array(row.regionIdsRleBytes), row.width * row.height),
      regions: row.regions,
    };
    this.#lineArtCanvas = lineArtCanvas;
    this.#lineArtVersion += 1;
    this.regionMap = regionMap;
    putCappedPageCacheEntry(this.#pageCache, COLORING_PAGE_CACHE_CAP, cacheKey, {
      alphaRleBytes: alphaRle,
      width: row.width,
      height: row.height,
      regionMap,
      placement: this.#placementLayout,
    });
  }

  #cachePageSnapshot(
    pageId: string,
    lineArtCanvas: HTMLCanvasElement,
    regionMap: RegionIdMap,
    rgba?: Uint8ClampedArray,
    placement: ColoringPlacementLayout | null = null
  ): Uint8Array | null {
    const alphaRleBytes = encodeLineArtCanvasAlphaRle(lineArtCanvas, regionMap.width, regionMap.height, rgba);
    if (!alphaRleBytes) return null;
    putCappedPageCacheEntry(this.#pageCache, COLORING_PAGE_CACHE_CAP, pageId, {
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
    const applied = this.#applyCachedPageSyncInternal(
      pageId,
      registry,
      targetWidth,
      targetHeight,
      placementKey
    );
    if (applied) {
      this.#loadEpoch += 1;
      this.#pendingCrispRefresh = null;
    }
    return applied;
  }

  #applyCachedPageSyncInternal(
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
    const found = lookupCachedColoringPageEntry(
      this.#pageCache,
      pageId,
      targetWidth,
      targetHeight,
      placementKey
    );
    if (!found) return false;
    const { resolvedKey, entry: cached } = found;
    this.#pageCache.delete(resolvedKey);
    this.#pageCache.set(resolvedKey, cached);

    this.clearRegionMaskCache(registry);
    this.#lineArtCanvas = decodeInkAlphaToRegistryCanvas(
      cached.alphaRleBytes,
      cached.width,
      cached.height,
      registry
    );
    this.#lineArtVersion += 1;
    this.regionMap = cached.regionMap;
    this.#activePageId = pageId;
    this.#placementLayout = cached.placement ? { ...cached.placement } : null;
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
    this.#loadEpoch += 1;
    this.#pendingCrispRefresh = null;
    this.clearRegionMaskCache(registry);
    this.#lineArtCanvas = decodeInkAlphaToRegistryCanvas(alphaRle, width, height, registry);
    this.#lineArtVersion += 1;
    this.regionMap = regionMap;
    this.#activePageId = pageId;
    this.#placementLayout = placement ? { ...placement } : null;
  }

  /**
   * Non-destructively repositions/scales existing L2 line art into expanded `(newW, newH)` paper
   * on mid-drawing orientation change, rebuilding `regionMap` so new outer margins are freely paintable.
   */
  remapToDimensions(
    newW: number,
    newH: number,
    layout: ColoringRemapLayout,
    registry: CanvasSurfaceRegistry
  ): void {
    if (!this.#lineArtCanvas || !this.#activePageId) return;
    const remapped = remapLineArtToDimensionsOp({
      lineArtCanvas: this.#lineArtCanvas,
      prevPlacement: this.#placementLayout,
      newW,
      newH,
      layout,
      registry,
      clearRegionMaskCache: () => this.clearRegionMaskCache(registry),
    });
    if (!remapped) return;
    this.#lineArtCanvas = remapped.lineArtCanvas;
    this.#lineArtVersion += 1;
    this.regionMap = remapped.regionMap;
    this.#placementLayout = remapped.placementLayout;
    const cacheKey = `${this.#activePageId}:${newW}x${newH}:${formatColoringPlacementKey(remapped.placementLayout)}`;
    this.#cachePageSnapshot(
      cacheKey,
      remapped.lineArtCanvas,
      remapped.regionMap,
      remapped.rgbaData,
      remapped.placementLayout
    );
    if (!this.#activePageId.startsWith('custom-coloring-') && typeof Image !== 'undefined') {
      void this.#refreshCrispVectorAfterRemap(
        this.#activePageId,
        newW,
        newH,
        { ...remapped.placementLayout },
        registry
      );
    }
  }

  async #refreshCrispVectorAfterRemap(
    targetPageId: string,
    newW: number,
    newH: number,
    targetPlace: ColoringPlacementLayout,
    registry: CanvasSurfaceRegistry
  ): Promise<void> {
    await refreshCrispVectorAfterRemapOp({
      targetPageId,
      newW,
      newH,
      targetPlace,
      registry,
      bumpEpoch: () => ++this.#loadEpoch,
      isStillCurrent: (epoch) => epoch === this.#loadEpoch && this.#activePageId === targetPageId,
      getLineArtCanvas: () => this.#lineArtCanvas,
      getPlacementLayout: () => this.#placementLayout,
      hasActiveStrokes: this.#hasActiveStrokes,
      setPendingCrispRefresh: (pending) => {
        this.#pendingCrispRefresh = pending;
      },
      applyCrispResult: (regionMap, rawView, cacheKey, place, reg) => {
        this.#lineArtVersion += 1;
        this.clearRegionMaskCache(reg);
        this.regionMap = regionMap;
        if (this.#lineArtCanvas) {
          this.#cachePageSnapshot(cacheKey, this.#lineArtCanvas, regionMap, rawView, place);
        }
      },
      onCrispRefresh: this.#onCrispRefresh,
    });
  }

  setCustomColoringLayer(
    pageId: string,
    lineArtCanvas: HTMLCanvasElement,
    regionMap: RegionIdMap,
    registry: CanvasSurfaceRegistry
  ): void {
    this.#loadEpoch += 1;
    this.#pendingCrispRefresh = null;
    this.clearRegionMaskCache(registry);
    this.#activePageId = pageId;
    this.#lineArtCanvas = lineArtCanvas;
    this.#lineArtVersion += 1;
    this.regionMap = regionMap;
    this.#placementLayout = {
      orientation: regionMap.height > regionMap.width ? 'portrait' : 'landscape',
      dx: 0,
      dy: 0,
      drawW: regionMap.width,
      drawH: regionMap.height,
    };
    const cacheKey = `${pageId}:${regionMap.width}x${regionMap.height}:${formatColoringPlacementKey(this.#placementLayout)}`;
    this.#cachePageSnapshot(cacheKey, lineArtCanvas, regionMap, undefined, this.#placementLayout);
  }

  willLockRegionAt(x: number, y: number): boolean {
    if (!this.#stayInsideLines || !this.#lineArtVisible || !this.regionMap) return false;
    return snapToNearestRegion(this.regionMap, x, y) > 0;
  }

  getLockedStrokeRegions(
    pts: ReadonlyArray<{ x: number; y: number }>,
    registry: CanvasSurfaceRegistry,
    pinnedRegionIds?: ReadonlySet<number>,
    symMaskSurfaceId = 'l2-sym-mask'
  ): { lockedRegionId: number; lockedRegionIds?: number[]; clipMask: RegionClipMask | null } {
    if (!this.#stayInsideLines || !this.#lineArtVisible || !this.regionMap) {
      return { lockedRegionId: 0, clipMask: null };
    }
    return this.#maskCache.getLockedStrokeRegions(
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
    return this.#maskCache.resolveReplayClipMask(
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
    return this.#maskCache.getOrBuildSingle(this.regionMap, regionId, registry, pinnedRegionIds);
  }

  executeFillCommand(
    layerCtx: CanvasRenderingContext2D | undefined,
    logicalWidth: number,
    logicalHeight: number,
    cmd: FillCommand
  ): boolean {
    return executeColoringFillOp(
      this.#lineArtVisible ? this.regionMap : null,
      layerCtx,
      logicalWidth,
      logicalHeight,
      cmd
    );
  }
}
