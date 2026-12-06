import { getSymmetryGuideLines } from '../core/fold-math';
import type { PaperId, SymmetryMode } from '../core/types';
import { computeSheetCameraTransform } from '../core/viewport-canvas-math';
import { getPaperTileCanvas } from './paper-textures';
import type { StickerLayerManager } from './sticker-layer';
import { type ActiveStrokeState, renderLiveStrokePreview } from './stroke-executor';
import type { WetTilePool } from './wet-tile-pool';

export interface RippleEffect {
  x: number;
  y: number;
  color: string;
  startedAt: number;
  durationMs: number;
}

export interface DisplayCompositeInput {
  ctx: CanvasRenderingContext2D;
  logicalWidth: number;
  logicalHeight: number;
  displayWidth?: number;
  displayHeight?: number;
  matBgColor?: string;
  outputWidth?: number;
  outputHeight?: number;
  activePaper: PaperId;
  zoom: number;
  panX: number;
  panY: number;
  layers: readonly HTMLCanvasElement[];
  layerVisible: readonly boolean[];
  activeStrokes: Map<number, ActiveStrokeState>;
  wetPool: WetTilePool;
  previewClipTileCtx: CanvasRenderingContext2D | null;
  previewClipTileCanvas: HTMLCanvasElement | null;
  getPreviewScratch?: () => { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null;
  lineArtCanvas: HTMLCanvasElement | null;
  showLineArt?: boolean;
  stickers: StickerLayerManager;
  selectedStickerId: string | null;
  symmetryMode: SymmetryMode;
  ripples: RippleEffect[];
  includeTransientOverlays?: boolean;
}

interface CachedPaperPattern {
  tile: HTMLCanvasElement;
  pattern: CanvasPattern;
}

const patternCache = new WeakMap<CanvasRenderingContext2D, Map<PaperId, CachedPaperPattern>>();

function getCachedPaperPattern(ctx: CanvasRenderingContext2D, paperId: PaperId): CanvasPattern | null {
  const paperTile = getPaperTileCanvas(paperId);
  let byPaper = patternCache.get(ctx);
  if (!byPaper) {
    byPaper = new Map<PaperId, CachedPaperPattern>();
    patternCache.set(ctx, byPaper);
  }
  const cached = byPaper.get(paperId);
  if (cached && cached.tile === paperTile) {
    return cached.pattern;
  }
  const pattern = ctx.createPattern(paperTile, 'repeat');
  if (pattern) {
    byPaper.set(paperId, { tile: paperTile, pattern });
  }
  return pattern;
}

/**
 * Composites Paper (L0), Paint Layers + Wet Stroke Previews (L1), Coloring Ink (L2),
 * Vector/Vinyl Stickers (L3), Symmetry Guide Overlay, and Fill Ripples onto Display Canvas.
 * Returns `true` if ripples are animating and another rAF frame should be scheduled.
 */
export function compositeDisplayFrame(input: DisplayCompositeInput): { hasActiveRipples: boolean } {
  const { ctx, logicalWidth, logicalHeight } = input;
  const hasViewport =
    typeof input.displayWidth === 'number' &&
    typeof input.displayHeight === 'number' &&
    input.displayWidth > 0 &&
    input.displayHeight > 0;
  const targetW = hasViewport ? (input.displayWidth as number) : (input.outputWidth ?? logicalWidth);
  const targetH = hasViewport ? (input.displayHeight as number) : (input.outputHeight ?? logicalHeight);
  const cam = hasViewport
    ? computeSheetCameraTransform(
        targetW,
        targetH,
        logicalWidth,
        logicalHeight,
        input.zoom,
        input.panX,
        input.panY
      )
    : null;
  const scaleX = cam ? cam.scale : targetW / logicalWidth;
  const scaleY = cam ? cam.scale : targetH / logicalHeight;
  const tx = cam ? cam.sheetLeft : 0;
  const ty = cam ? cam.sheetTop : 0;
  const isInset =
    Boolean(cam) &&
    cam !== null &&
    (cam.sheetLeft > 2 ||
      cam.sheetTop > 2 ||
      cam.sheetLeft + cam.sheetWidth < targetW - 2 ||
      cam.sheetTop + cam.sheetHeight < targetH - 2);

  ctx.save();
  if (hasViewport && cam) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = input.matBgColor ?? '#EDE5D8';
    ctx.fillRect(0, 0, targetW, targetH);
    if (isInset) {
      const radius = 12;
      ctx.save();
      ctx.fillStyle = 'rgba(45, 35, 27, 0.14)';
      ctx.beginPath();
      ctx.roundRect(cam.sheetLeft, cam.sheetTop + 3, cam.sheetWidth, cam.sheetHeight, radius);
      ctx.fill();
      ctx.restore();
      ctx.beginPath();
      ctx.roundRect(cam.sheetLeft, cam.sheetTop, cam.sheetWidth, cam.sheetHeight, radius);
      ctx.clip();
    }
  }

  ctx.setTransform(scaleX, 0, 0, scaleY, tx, ty);
  if (Math.abs(scaleX - 1) > 0.001 || Math.abs(scaleY - 1) > 0.001) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
  }

  const pat = getCachedPaperPattern(ctx, input.activePaper);
  ctx.fillStyle = pat ?? '#FCF9F2';
  ctx.fillRect(0, 0, logicalWidth, logicalHeight);

  if (!hasViewport && (input.zoom !== 1 || input.panX !== 0 || input.panY !== 0)) {
    ctx.translate(logicalWidth * 0.5 + input.panX, logicalHeight * 0.5 + input.panY);
    ctx.scale(input.zoom, input.zoom);
    ctx.translate(-logicalWidth * 0.5, -logicalHeight * 0.5);
  }

  for (let i = 0; i < input.layers.length; i++) {
    if (!input.layerVisible[i]) continue;
    const layerStrokes: ActiveStrokeState[] = [];
    for (const stroke of input.activeStrokes.values()) {
      if (stroke.layerIndex === i || (stroke.tool === 'eraser' && stroke.eraseAllLayers)) {
        layerStrokes.push(stroke);
      }
    }

    const scaledCanvas = Math.abs(scaleX - 1) > 0.001 || input.zoom !== 1;
    const needsScratch =
      layerStrokes.some((s) => s.tool === 'eraser') || (scaledCanvas && layerStrokes.some((s) => s.isWet));
    const scratch = needsScratch ? input.getPreviewScratch?.() : null;

    if (scratch) {
      scratch.ctx.save();
      scratch.ctx.setTransform(1, 0, 0, 1, 0, 0);
      scratch.ctx.globalCompositeOperation = 'source-over';
      scratch.ctx.globalAlpha = 1;
      scratch.ctx.clearRect(0, 0, logicalWidth, logicalHeight);
      scratch.ctx.drawImage(input.layers[i], 0, 0);
      for (const stroke of layerStrokes) {
        renderLiveStrokePreview({
          ctx: scratch.ctx,
          stroke,
          wetPool: input.wetPool,
          previewClipTileCtx: input.previewClipTileCtx,
          previewClipTileCanvas: input.previewClipTileCanvas,
          logicalWidth,
          logicalHeight,
        });
      }
      scratch.ctx.restore();
      ctx.drawImage(scratch.canvas, 0, 0);
    } else {
      ctx.drawImage(input.layers[i], 0, 0);
      for (const stroke of layerStrokes) {
        renderLiveStrokePreview({
          ctx,
          stroke,
          wetPool: input.wetPool,
          previewClipTileCtx: input.previewClipTileCtx,
          previewClipTileCanvas: input.previewClipTileCanvas,
          logicalWidth,
          logicalHeight,
        });
      }
    }
  }

  const showOverlays = input.includeTransientOverlays !== false;

  if (input.lineArtCanvas && input.showLineArt !== false) {
    const inkScratch = input.activePaper === 'starry_midnight' ? input.getPreviewScratch?.() : null;
    if (inkScratch) {
      inkScratch.ctx.save();
      inkScratch.ctx.setTransform(1, 0, 0, 1, 0, 0);
      inkScratch.ctx.clearRect(0, 0, logicalWidth, logicalHeight);
      inkScratch.ctx.drawImage(input.lineArtCanvas, 0, 0);
      inkScratch.ctx.globalCompositeOperation = 'source-in';
      inkScratch.ctx.fillStyle = '#EAE3D2';
      inkScratch.ctx.fillRect(0, 0, logicalWidth, logicalHeight);
      inkScratch.ctx.restore();
      ctx.drawImage(inkScratch.canvas, 0, 0);
    } else {
      ctx.drawImage(input.lineArtCanvas, 0, 0);
    }
  }

  input.stickers.renderToContext(ctx, showOverlays ? input.selectedStickerId : null);

  if (showOverlays && input.symmetryMode !== 'none') {
    const cx = logicalWidth * 0.5;
    const cy = logicalHeight * 0.5;
    const guides = getSymmetryGuideLines(cx, cy, logicalWidth, logicalHeight, input.symmetryMode);
    ctx.save();
    ctx.strokeStyle = 'rgba(232, 106, 51, 0.34)';
    ctx.lineWidth = 3;
    ctx.setLineDash([12, 10]);
    for (const seg of guides) {
      ctx.beginPath();
      ctx.moveTo(seg.x1, seg.y1);
      ctx.lineTo(seg.x2, seg.y2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(232, 106, 51, 0.55)';
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  if (showOverlays) {
    const now = performance.now();
    const activeRipples = input.ripples.filter((r) => now - r.startedAt < r.durationMs);
    input.ripples.length = 0;
    for (const r of activeRipples) {
      input.ripples.push(r);
      const t = (now - r.startedAt) / r.durationMs;
      ctx.save();
      ctx.strokeStyle = r.color;
      ctx.globalAlpha = (1 - t) * 0.55;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(r.x, r.y, 18 + t * 90, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  ctx.restore();
  return { hasActiveRipples: input.ripples.length > 0 };
}

export function computeCanvasFnvHash(ctx: CanvasRenderingContext2D, width: number, height: number): string {
  const data = ctx.getImageData(0, 0, width, height).data;
  let hash = 2166136261;
  for (let i = 0; i < data.length; i += 17) {
    hash ^= data[i];
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

export function readCanvasRgbaPixel(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  x: number,
  y: number
): [number, number, number, number] {
  const ix = Math.max(0, Math.min(width - 1, Math.round(x)));
  const iy = Math.max(0, Math.min(height - 1, Math.round(y)));
  const d = ctx.getImageData(ix, iy, 1, 1).data;
  return [d[0], d[1], d[2], d[3]];
}
