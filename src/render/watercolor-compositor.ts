import { WET_TILE_SIZE } from '../core/constants';
import type { RegionClipMask } from './coloring-layer-controller';
import { getWatercolorGranulationPattern } from './paper-textures';
import { maskTileCtxWithClip, type StrokeTileEntry } from './wet-tile-pool';

const RIM_PAD_PX = 2;
const PADDED_TILE_DIM = WET_TILE_SIZE + RIM_PAD_PX * 2;

let rimScratchCanvas: HTMLCanvasElement | null = null;
let rimScratchCtx: CanvasRenderingContext2D | null = null;
let padScratchCanvas: HTMLCanvasElement | null = null;
let padScratchCtx: CanvasRenderingContext2D | null = null;
let erodeScratchCanvas: HTMLCanvasElement | null = null;
let erodeScratchCtx: CanvasRenderingContext2D | null = null;
const tailTilePool: Array<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D }> = [];

export function acquireWatercolorTailTile(
  index: number
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  while (tailTilePool.length <= index) {
    const canvas = document.createElement('canvas');
    canvas.width = WET_TILE_SIZE;
    canvas.height = WET_TILE_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      return null;
    }
    tailTilePool.push({ canvas, ctx });
  }
  const slot = tailTilePool[index];
  slot.ctx.setTransform(1, 0, 0, 1, 0, 0);
  slot.ctx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
  return slot;
}

function ensureScratchPair(
  dim: number,
  currentCanvas: HTMLCanvasElement | null,
  currentCtx: CanvasRenderingContext2D | null
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  if (currentCanvas && currentCtx) {
    return { canvas: currentCanvas, ctx: currentCtx };
  }
  const canvas = document.createElement('canvas');
  canvas.width = dim;
  canvas.height = dim;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return { canvas, ctx };
}

function getWatercolorWorkScratches(): {
  rim: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };
  pad: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };
  erode: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };
} | null {
  const rim = ensureScratchPair(WET_TILE_SIZE, rimScratchCanvas, rimScratchCtx);
  const pad = ensureScratchPair(PADDED_TILE_DIM, padScratchCanvas, padScratchCtx);
  const erode = ensureScratchPair(PADDED_TILE_DIM, erodeScratchCanvas, erodeScratchCtx);
  if (!rim || !pad || !erode) return null;
  rimScratchCanvas = rim.canvas;
  rimScratchCtx = rim.ctx;
  padScratchCanvas = pad.canvas;
  padScratchCtx = pad.ctx;
  erodeScratchCanvas = erode.canvas;
  erodeScratchCtx = erode.ctx;
  return { rim, pad, erode };
}

export function disposeWatercolorWorkScratches(): void {
  for (const c of [rimScratchCanvas, padScratchCanvas, erodeScratchCanvas]) {
    if (c) {
      c.width = 0;
      c.height = 0;
    }
  }
  for (const slot of tailTilePool) {
    slot.canvas.width = 0;
    slot.canvas.height = 0;
  }
  tailTilePool.length = 0;
  rimScratchCanvas = null;
  rimScratchCtx = null;
  padScratchCanvas = null;
  padScratchCtx = null;
  erodeScratchCanvas = null;
  erodeScratchCtx = null;
}

/**
 * Composites watercolor tiles seamlessly in GPU passes:
 * - Colored wash (`compositeOp === 'multiply'`): 2-pass non-commutative hybrid glaze (`multiply` 0.18 +
 *   `source-over` 0.30) + `source-over` capillary backrun rim (0.42) so later strokes layer on top cleanly.
 * - Near-white wash (`compositeOp === 'source-over'`): single wash (`0.42`) + capillary rim (`0.42`).
 * Shared identically by live stroke previews, commits, and replay (`FLICKER-ZERO-01`).
 */
export function compositeWatercolorTiles(params: {
  tiles: Iterable<StrokeTileEntry>;
  getNeighborCanvas: (tx: number, ty: number) => HTMLCanvasElement | null;
  targetCtx: CanvasRenderingContext2D;
  compositeOp: GlobalCompositeOperation;
  opacity: number;
  clipMask?: RegionClipMask | null;
}): void {
  const { tiles, getNeighborCanvas, targetCtx, compositeOp, opacity, clipMask } = params;
  const scratches = getWatercolorWorkScratches();
  if (!scratches) return;

  const { rim, pad, erode } = scratches;
  const granulation = getWatercolorGranulationPattern(rim.ctx);
  const useHybridGlaze = compositeOp === 'multiply';
  const glazeAlpha = Math.max(0.04, Math.min(0.95, 0.18 * opacity));
  const washTopAlpha = Math.max(0.06, Math.min(0.95, (useHybridGlaze ? 0.3 : 0.42) * opacity));
  const rimAlpha = Math.max(0.06, Math.min(0.95, 0.42 * opacity));

  for (const entry of tiles) {
    const destX = entry.tx * WET_TILE_SIZE;
    const destY = entry.ty * WET_TILE_SIZE;

    // Pass 1: Granulated interior wash
    rim.ctx.save();
    rim.ctx.setTransform(1, 0, 0, 1, 0, 0);
    rim.ctx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
    rim.ctx.globalCompositeOperation = 'source-over';
    rim.ctx.globalAlpha = 1;
    rim.ctx.drawImage(entry.tile.canvas, 0, 0);

    if (granulation) {
      rim.ctx.save();
      rim.ctx.globalCompositeOperation = 'destination-in';
      rim.ctx.translate(-destX, -destY);
      rim.ctx.fillStyle = granulation;
      rim.ctx.fillRect(destX, destY, WET_TILE_SIZE, WET_TILE_SIZE);
      rim.ctx.restore();
    }

    if (clipMask && !maskTileCtxWithClip(rim.ctx, entry.tx, entry.ty, clipMask)) {
      rim.ctx.restore();
      continue;
    }
    rim.ctx.restore();

    // Pass 2: Build 2px-padded neighborhood strip for seamless tile-edge erosion
    pad.ctx.save();
    pad.ctx.setTransform(1, 0, 0, 1, 0, 0);
    pad.ctx.globalCompositeOperation = 'source-over';
    pad.ctx.globalAlpha = 1;
    pad.ctx.clearRect(0, 0, PADDED_TILE_DIM, PADDED_TILE_DIM);
    pad.ctx.drawImage(entry.tile.canvas, RIM_PAD_PX, RIM_PAD_PX);

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const neighborCanvas = getNeighborCanvas(entry.tx + dx, entry.ty + dy);
        if (!neighborCanvas) continue;
        const sx = dx < 0 ? WET_TILE_SIZE - RIM_PAD_PX : 0;
        const sy = dy < 0 ? WET_TILE_SIZE - RIM_PAD_PX : 0;
        const sw = dx === 0 ? WET_TILE_SIZE : RIM_PAD_PX;
        const sh = dy === 0 ? WET_TILE_SIZE : RIM_PAD_PX;
        const destPadX = dx < 0 ? 0 : dx > 0 ? RIM_PAD_PX + WET_TILE_SIZE : RIM_PAD_PX;
        const destPadY = dy < 0 ? 0 : dy > 0 ? RIM_PAD_PX + WET_TILE_SIZE : RIM_PAD_PX;
        pad.ctx.drawImage(neighborCanvas, sx, sy, sw, sh, destPadX, destPadY, sw, sh);
      }
    }

    if (clipMask) {
      const padLeft = destX - RIM_PAD_PX;
      const padTop = destY - RIM_PAD_PX;
      const ix0 = Math.max(padLeft, clipMask.offsetX);
      const iy0 = Math.max(padTop, clipMask.offsetY);
      const ix1 = Math.min(padLeft + PADDED_TILE_DIM, clipMask.offsetX + clipMask.width);
      const iy1 = Math.min(padTop + PADDED_TILE_DIM, clipMask.offsetY + clipMask.height);
      const w = ix1 - ix0;
      const h = iy1 - iy0;
      if (w > 0 && h > 0) {
        if (ix0 > padLeft) pad.ctx.clearRect(0, 0, ix0 - padLeft, PADDED_TILE_DIM);
        if (ix1 < padLeft + PADDED_TILE_DIM)
          pad.ctx.clearRect(ix1 - padLeft, 0, padLeft + PADDED_TILE_DIM - ix1, PADDED_TILE_DIM);
        if (iy0 > padTop) pad.ctx.clearRect(ix0 - padLeft, 0, w, iy0 - padTop);
        if (iy1 < padTop + PADDED_TILE_DIM)
          pad.ctx.clearRect(ix0 - padLeft, iy1 - padTop, w, padTop + PADDED_TILE_DIM - iy1);
        pad.ctx.globalCompositeOperation = 'destination-in';
        pad.ctx.drawImage(
          clipMask.canvas,
          ix0 - clipMask.offsetX,
          iy0 - clipMask.offsetY,
          w,
          h,
          ix0 - padLeft,
          iy0 - padTop,
          w,
          h
        );
      } else {
        pad.ctx.clearRect(0, 0, PADDED_TILE_DIM, PADDED_TILE_DIM);
      }
    }
    pad.ctx.restore();

    erode.ctx.save();
    erode.ctx.setTransform(1, 0, 0, 1, 0, 0);
    erode.ctx.clearRect(0, 0, PADDED_TILE_DIM, PADDED_TILE_DIM);
    erode.ctx.globalCompositeOperation = 'source-over';
    erode.ctx.globalAlpha = 1;
    erode.ctx.drawImage(pad.canvas, 0, 0);
    erode.ctx.globalCompositeOperation = 'destination-in';
    erode.ctx.drawImage(pad.canvas, -RIM_PAD_PX, 0);
    erode.ctx.drawImage(pad.canvas, RIM_PAD_PX, 0);
    erode.ctx.drawImage(pad.canvas, 0, -RIM_PAD_PX);
    erode.ctx.drawImage(pad.canvas, 0, RIM_PAD_PX);
    erode.ctx.restore();

    targetCtx.save();
    if (useHybridGlaze) {
      targetCtx.globalCompositeOperation = 'multiply';
      targetCtx.globalAlpha = glazeAlpha;
      targetCtx.drawImage(rim.canvas, destX, destY);
      targetCtx.globalCompositeOperation = 'source-over';
      targetCtx.globalAlpha = washTopAlpha;
      targetCtx.drawImage(rim.canvas, destX, destY);
    } else {
      targetCtx.globalCompositeOperation = compositeOp;
      targetCtx.globalAlpha = washTopAlpha;
      targetCtx.drawImage(rim.canvas, destX, destY);
    }

    // Isolate outer capillary backrun rim onto rim.canvas
    rim.ctx.save();
    rim.ctx.setTransform(1, 0, 0, 1, 0, 0);
    rim.ctx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
    rim.ctx.globalCompositeOperation = 'source-over';
    rim.ctx.globalAlpha = 1;
    rim.ctx.drawImage(
      pad.canvas,
      RIM_PAD_PX,
      RIM_PAD_PX,
      WET_TILE_SIZE,
      WET_TILE_SIZE,
      0,
      0,
      WET_TILE_SIZE,
      WET_TILE_SIZE
    );
    rim.ctx.globalCompositeOperation = 'destination-out';
    rim.ctx.globalAlpha = 0.84;
    rim.ctx.drawImage(
      erode.canvas,
      RIM_PAD_PX,
      RIM_PAD_PX,
      WET_TILE_SIZE,
      WET_TILE_SIZE,
      0,
      0,
      WET_TILE_SIZE,
      WET_TILE_SIZE
    );
    rim.ctx.restore();

    targetCtx.globalCompositeOperation = useHybridGlaze ? 'source-over' : compositeOp;
    targetCtx.globalAlpha = rimAlpha;
    targetCtx.drawImage(rim.canvas, destX, destY);
    targetCtx.restore();
  }
  while (tailTilePool.length > 12) {
    const excess = tailTilePool.pop();
    if (!excess) break;
    excess.canvas.width = 0;
    excess.canvas.height = 0;
  }
}
