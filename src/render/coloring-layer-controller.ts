import { getColoringPageById } from '../content/coloring';
import { freehandFloodFill } from '../core/flood-fill';
import { hexToRgba } from '../core/prng';
import {
  buildRegionClipAlphaBuffer,
  fillRegionWithWallDilation,
  type RegionIdMap,
  snapToNearestRegion,
} from '../core/region-mask';
import type { FillCommand } from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { rasterizeColoringPage } from './coloring-rasterizer';

/**
 * Manages L2 Coloring Line-Art overlay, O(1) RegionIdMap, LRU Stay-Inside-Lines clip masks,
 * and Smart Bucket fill execution on top of L1 paint layers.
 */
export class ColoringLayerController {
  private activePageId: string | null = null;
  private lineArtCanvas: HTMLCanvasElement | null = null;
  private regionMap: RegionIdMap | null = null;
  private stayInsideLines = true;
  private regionMaskCache = new Map<number, HTMLCanvasElement>();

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

  async loadPage(
    pageId: string | null,
    registry: CanvasSurfaceRegistry
  ): Promise<{ loadedPageId: string | null }> {
    this.clear(registry);
    this.activePageId = pageId;

    if (pageId) {
      const page = getColoringPageById(pageId);
      if (!page) throw new Error(`Unknown coloring page "${pageId}"`);
      const rasterized = await rasterizeColoringPage(page, registry);
      this.lineArtCanvas = rasterized.lineArtCanvas;
      this.regionMap = rasterized.regionMap;
    }

    return { loadedPageId: this.activePageId };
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
  }

  getLockedStrokeRegion(
    x: number,
    y: number,
    registry: CanvasSurfaceRegistry
  ): { lockedRegionId: number; clipMask: HTMLCanvasElement | null } {
    if (!this.stayInsideLines || !this.regionMap) {
      return { lockedRegionId: 0, clipMask: null };
    }
    const lockedRegionId = snapToNearestRegion(this.regionMap, x, y);
    const clipMask = lockedRegionId > 0 ? this.getOrBuildRegionClipMask(lockedRegionId, registry) : null;
    return { lockedRegionId, clipMask };
  }

  getOrBuildRegionClipMask(regionId: number, registry: CanvasSurfaceRegistry): HTMLCanvasElement | null {
    if (!this.regionMap || regionId <= 0) return null;
    const cached = this.regionMaskCache.get(regionId);
    if (cached) return cached;

    if (this.regionMaskCache.size >= 2) {
      const oldestKey = this.regionMaskCache.keys().next().value;
      if (oldestKey !== undefined) {
        registry.releaseCanvas(`l2-mask-${oldestKey}`);
        this.regionMaskCache.delete(oldestKey);
      }
    }

    const maskCanvas = registry.allocateCanvas(
      `l2-mask-${regionId}`,
      this.regionMap.width,
      this.regionMap.height
    );
    const ctx = maskCanvas.getContext('2d');
    if (!ctx) return null;

    const alphaBuf = buildRegionClipAlphaBuffer(this.regionMap, regionId);
    const imgData = ctx.createImageData(this.regionMap.width, this.regionMap.height);
    imgData.data.set(alphaBuf);
    ctx.putImageData(imgData, 0, 0);
    this.regionMaskCache.set(regionId, maskCanvas);
    return maskCanvas;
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

    if (this.regionMap) {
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
