import { encodeColoringInkAlpha, type RegionIdMap } from '../core/region-mask';
import { compressRgba32, decompressRgba32Into } from '../core/rle-codec';
import type { ColoringPlacementLayout, StickerInstance, StudioCommand, StudioTier } from '../core/types';
import type { ExpandedArtboardLayout } from '../core/viewport-canvas-math';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import type { StickerLayerManager } from './sticker-layer';

export interface ContentBoundsRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

export interface RotationOriginSnapshot {
  width: number;
  height: number;
  layersRle: Array<Uint8Array | null>;
  layerHasPixels: boolean[];
  lineArtAlphaRle: Uint8Array | null;
  regionMap: RegionIdMap | null;
  coloringPageId: string | null;
  coloringLayout: ColoringPlacementLayout | null;
  stickers: StickerInstance[];
  appliedLayout?: ExpandedArtboardLayout;
  fitThreshold?: number;
}

export interface RotationStateStore {
  origin: RotationOriginSnapshot | null;
  modifiedUndoPending: boolean;
  pendingReplaceAllTiles: boolean;
  pendingPrependCommands: StudioCommand[];
  committedDownscale: number;
}

function createStagingCanvas(
  width: number,
  height: number
): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} | null {
  if (typeof document === 'undefined' || width <= 0 || height <= 0) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    return null;
  }
  return { canvas, ctx };
}

function scanCanvasAlphaBounds(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  width: number,
  height: number,
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  alphaThreshold = 4
): void {
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  let fallbackMinX = width;
  let fallbackMinY = height;
  let fallbackMaxX = -1;
  let fallbackMaxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const a = data[(row + x) * 4 + 3];
      if (a >= alphaThreshold) {
        if (x < bounds.minX) bounds.minX = x;
        if (x > bounds.maxX) bounds.maxX = x;
        if (y < bounds.minY) bounds.minY = y;
        if (y > bounds.maxY) bounds.maxY = y;
      } else if (a > 0) {
        if (x < fallbackMinX) fallbackMinX = x;
        if (x > fallbackMaxX) fallbackMaxX = x;
        if (y < fallbackMinY) fallbackMinY = y;
        if (y > fallbackMaxY) fallbackMaxY = y;
      }
    }
  }
  // Preserve ultra-faint watercolor washes if no pixels reached alphaThreshold
  if (bounds.maxX < bounds.minX && fallbackMaxX >= fallbackMinX) {
    bounds.minX = Math.min(bounds.minX, fallbackMinX);
    bounds.maxX = Math.max(bounds.maxX, fallbackMaxX);
    bounds.minY = Math.min(bounds.minY, fallbackMinY);
    bounds.maxY = Math.max(bounds.maxY, fallbackMaxY);
  }
}

/**
 * Computes a tight bounding box covering non-empty L1 paint, L2 line art, and L3 sticker
 * instances (ignoring faint AA edge halos) so repeated rotations crop whitespace without ratcheting.
 */
export function computeOccupiedContentRect(params: {
  layers: readonly HTMLCanvasElement[];
  layerHasPixels: readonly boolean[];
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  width: number;
  height: number;
  padPx?: number;
}): ContentBoundsRect | null {
  const { layers, layerHasPixels, coloring, stickers, width, height, padPx = 0 } = params;
  const bounds = { minX: width, minY: height, maxX: -1, maxY: -1 };
  const lineArt = coloring.getLineArtCanvas();
  const needCanvasScan = Boolean(lineArt) || layerHasPixels.some(Boolean);

  if (needCanvasScan) {
    const staging = createStagingCanvas(width, height);
    if (staging) {
      try {
        for (let i = 0; i < layers.length; i++) {
          if (!layerHasPixels[i] || !layers[i]) continue;
          scanCanvasAlphaBounds(staging.ctx, layers[i], width, height, bounds);
        }
        if (lineArt) {
          scanCanvasAlphaBounds(staging.ctx, lineArt, width, height, bounds);
        }
      } finally {
        staging.canvas.width = 0;
        staging.canvas.height = 0;
      }
    }
  }

  for (const inst of stickers.getInstances()) {
    const dims = stickers.getAssetDimensions(inst.assetId);
    const cos = Math.abs(Math.cos(inst.rotationRad));
    const sin = Math.abs(Math.sin(inst.rotationRad));
    const bw = (dims.width * cos + dims.height * sin) * inst.scale * 0.5;
    const bh = (dims.width * sin + dims.height * cos) * inst.scale * 0.5;
    const x0 = Math.floor(inst.cx - bw);
    const y0 = Math.floor(inst.cy - bh);
    const x1 = Math.ceil(inst.cx + bw);
    const y1 = Math.ceil(inst.cy + bh);
    if (x0 < bounds.minX) bounds.minX = x0;
    if (x1 > bounds.maxX) bounds.maxX = x1;
    if (y0 < bounds.minY) bounds.minY = y0;
    if (y1 > bounds.maxY) bounds.maxY = y1;
  }

  if (bounds.maxX < bounds.minX || bounds.maxY < bounds.minY) return null;
  const sx = Math.max(0, bounds.minX - padPx);
  const sy = Math.max(0, bounds.minY - padPx);
  const ex = Math.min(width - 1, bounds.maxX + padPx);
  const ey = Math.min(height - 1, bounds.maxY + padPx);
  return {
    sx,
    sy,
    sw: Math.max(1, ex - sx + 1),
    sh: Math.max(1, ey - sy + 1),
  };
}

/**
 * Captures a compact compressed in-memory origin snapshot before rotation expansion so tilting back
 * before any new edits restores exact pixels, dimensions, line art, and stickers losslessly.
 */
export function captureRotationOriginSnapshot(params: {
  width: number;
  height: number;
  layers: readonly HTMLCanvasElement[];
  layerHasPixels: readonly boolean[];
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  registry?: CanvasSurfaceRegistry;
}): RotationOriginSnapshot {
  const { width, height, layers, layerHasPixels, coloring, stickers, registry } = params;
  const layersRle: Array<Uint8Array | null> = [];
  const lineArt = coloring.getLineArtCanvas();
  let lineArtAlphaRle: Uint8Array | null = null;

  if (registry && typeof registry.releaseCanvas === 'function') {
    registry.releaseCanvas('l1-preview-scratch');
    if (typeof coloring.clearRegionMaskCache === 'function') {
      coloring.clearRegionMaskCache(registry);
    }
  }
  const staging = createStagingCanvas(width, height);
  if (staging) {
    try {
      for (let i = 0; i < layers.length; i++) {
        if (!layerHasPixels[i] || !layers[i]) {
          layersRle.push(null);
          continue;
        }
        staging.ctx.clearRect(0, 0, width, height);
        staging.ctx.drawImage(layers[i], 0, 0, width, height);
        const raw = staging.ctx.getImageData(0, 0, width, height).data;
        const px32 = new Uint32Array(raw.buffer, raw.byteOffset, width * height);
        layersRle.push(compressRgba32(px32));
      }
      if (lineArt) {
        staging.ctx.clearRect(0, 0, width, height);
        staging.ctx.drawImage(lineArt, 0, 0, width, height);
        const raw = staging.ctx.getImageData(0, 0, width, height).data;
        lineArtAlphaRle = encodeColoringInkAlpha(raw);
      }
    } finally {
      staging.canvas.width = 0;
      staging.canvas.height = 0;
    }
  }

  const prevPlacement = coloring.getPlacementLayout();
  return {
    width,
    height,
    layersRle,
    layerHasPixels: layerHasPixels.slice(),
    lineArtAlphaRle,
    regionMap: coloring.getRegionMap(),
    coloringPageId: coloring.getActivePageId(),
    coloringLayout: prevPlacement ? { ...prevPlacement } : null,
    stickers: stickers.getInstances().map((s) => ({ ...s })),
  };
}

/**
 * Restores a compressed `RotationOriginSnapshot` onto resized L1 layers, L2 coloring, and L3 stickers.
 */
export function restoreRotationOriginSnapshot(params: {
  snapshot: RotationOriginSnapshot;
  tier: StudioTier;
  layers: readonly HTMLCanvasElement[];
  layerCtxs: readonly CanvasRenderingContext2D[];
  layerHasPixels: boolean[];
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  registry: CanvasSurfaceRegistry;
  resizeArtboardNoPreserve: (w: number, h: number, tier: StudioTier) => void;
}): void {
  const { snapshot, tier, layers, layerCtxs, layerHasPixels, coloring, stickers, registry } = params;
  params.resizeArtboardNoPreserve(snapshot.width, snapshot.height, tier);

  const staging = createStagingCanvas(snapshot.width, snapshot.height);
  if (staging) {
    try {
      for (let i = 0; i < layers.length; i++) {
        const rle = snapshot.layersRle[i];
        const ctx = layerCtxs[i];
        layerHasPixels[i] = Boolean(snapshot.layerHasPixels[i]);
        if (!ctx) continue;
        ctx.clearRect(0, 0, snapshot.width, snapshot.height);
        if (!rle) continue;
        const imgData = staging.ctx.createImageData(snapshot.width, snapshot.height);
        const px32 = new Uint32Array(
          imgData.data.buffer,
          imgData.data.byteOffset,
          snapshot.width * snapshot.height
        );
        decompressRgba32Into(rle, px32);
        staging.ctx.putImageData(imgData, 0, 0);
        ctx.drawImage(staging.canvas, 0, 0);
      }
    } finally {
      staging.canvas.width = 0;
      staging.canvas.height = 0;
    }
  }

  if (snapshot.coloringPageId && snapshot.lineArtAlphaRle && snapshot.regionMap) {
    coloring.restoreOriginLineArt(
      snapshot.width,
      snapshot.height,
      snapshot.lineArtAlphaRle,
      snapshot.regionMap,
      snapshot.coloringPageId,
      snapshot.coloringLayout,
      registry
    );
  }
  stickers.setInstances(snapshot.stickers);
}
