import { extractTrimmedStickerBounds, fitStickerDimensions, STICKER_MAX_DIM } from '../core/die-cut';
import { FOLD_WEDGE_SIZE } from '../core/fold-math';
import { compressRgba32 } from '../core/rle-codec';
import type { FoldCutOp, FoldMode, StickerAsset } from '../core/types';
import { buildUnfoldedCutoutCanvas } from './fold-renderer';

let cutoutSeq = 1;

/**
 * Rasterizes an unfolded paper cutout, trims empty transparent padding cleanly,
 * and packs it as a non-tray L3 `StickerAsset` (`trayVisible: false`, `INTERACT-08`)
 * so children can drag, scale, rotate, and delete placed cutouts on the paper.
 */
export function buildCutoutStickerAsset(
  foldMode: FoldMode,
  paperColor: string,
  ops: readonly FoldCutOp[]
): StickerAsset | null {
  const built = buildUnfoldedCutoutCanvas(foldMode, paperColor, ops, FOLD_WEDGE_SIZE);
  const srcCtx = built.canvas.getContext('2d');
  if (!srcCtx) {
    built.canvas.width = 0;
    built.canvas.height = 0;
    return null;
  }

  const rawImg = srcCtx.getImageData(0, 0, built.canvas.width, built.canvas.height);
  const bounds = extractTrimmedStickerBounds(rawImg.data, built.canvas.width, built.canvas.height);
  if (!bounds) {
    built.canvas.width = 0;
    built.canvas.height = 0;
    return null;
  }

  const trimW = bounds.maxX - bounds.minX + 1;
  const trimH = bounds.maxY - bounds.minY + 1;
  const fitted = fitStickerDimensions(trimW, trimH, 0, STICKER_MAX_DIM);
  const outCanvas = document.createElement('canvas');
  outCanvas.width = fitted.canvasWidth;
  outCanvas.height = fitted.canvasHeight;
  const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
  if (!outCtx) {
    built.canvas.width = 0;
    built.canvas.height = 0;
    outCanvas.width = 0;
    outCanvas.height = 0;
    return null;
  }

  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(
    built.canvas,
    bounds.minX,
    bounds.minY,
    trimW,
    trimH,
    fitted.pad,
    fitted.pad,
    fitted.drawWidth,
    fitted.drawHeight
  );

  const outImg = outCtx.getImageData(0, 0, fitted.canvasWidth, fitted.canvasHeight);
  const compressed = new Uint8Array(compressRgba32(new Uint32Array(outImg.data.buffer)));

  built.canvas.width = 0;
  built.canvas.height = 0;
  outCanvas.width = 0;
  outCanvas.height = 0;

  return {
    id: `cutout-${Date.now()}-${cutoutSeq++}`,
    createdAt: Date.now(),
    trayVisible: false,
    width: fitted.canvasWidth,
    height: fitted.canvasHeight,
    finish: 'matte',
    rgbaBytes: compressed.buffer,
  };
}
