import { getSymmetryGuideCurves, getSymmetryGuideLines, isSpiralSymmetryMode } from '../core/fold-math';
import { renderShapeCommand } from '../core/shapes';
import type { LayerBlendMode, PaperId, ShapeCommand, SymmetryMode } from '../core/types';
import { computeSheetCameraTransform } from '../core/viewport-canvas-math';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { getPaperEmbossPattern, getPaperTileCanvas } from './paper-textures';
import { mergeDisjointDirtyRects } from './stack-dirty-rect';
import type { LogicalDirtyBounds, RippleEffect } from './stack-types';
import type { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-dab-stepper';
import { getWetCompositeOp, renderLiveStrokePreview } from './stroke-executor';
import type { WetTilePool } from './wet-tile-pool';

export type { LogicalDirtyBounds, RippleEffect };

export const MAT_BG_LIGHT = '#F5F0E7';
export const MAT_BG_DARK = '#3B342E';

export interface DisplayCompositeInput {
  ctx: CanvasRenderingContext2D;
  logicalWidth: number;
  logicalHeight: number;
  displayWidth?: number;
  displayHeight?: number;
  matBgColor?: string;
  isDarkTheme?: boolean;
  displayScale?: number;
  registry?: CanvasSurfaceRegistry;
  outputWidth?: number;
  outputHeight?: number;
  activePaper: PaperId;
  zoom: number;
  panX: number;
  panY: number;
  layers: readonly HTMLCanvasElement[];
  layerVisible: readonly boolean[];
  layerOpacity?: readonly number[];
  layerBlendMode?: readonly LayerBlendMode[];
  layerHasPixels?: readonly boolean[];
  activeStrokes: Map<number, ActiveStrokeState>;
  wetPool: WetTilePool;
  previewClipTileCtx: CanvasRenderingContext2D | null;
  previewClipTileCanvas: HTMLCanvasElement | null;
  getPreviewScratch?: () => { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null;
  lineArtCanvas: HTMLCanvasElement | null;
  lineArtVersion?: number;
  showLineArt?: boolean;
  stickers: StickerLayerManager;
  selectedStickerId: string | null;
  symmetryMode: SymmetryMode;
  symmetryGuideOpacity?: number;
  ripples: RippleEffect[];
  includeTransientOverlays?: boolean;
  dirtyLogicalRect?: LogicalDirtyBounds | null;
  dirtyLogicalRects?: readonly LogicalDirtyBounds[] | null;
  allowPartialClip?: boolean;
  samplePoint?: { x: number; y: number } | null;
  transientShapePreview?: ShapeCommand | null;
  fastPreview?: boolean;
}

interface CachedPaperPattern {
  tile: HTMLCanvasElement;
  pattern: CanvasPattern;
}

interface StarryTintCacheEntry {
  canvas: HTMLCanvasElement;
  src: HTMLCanvasElement;
  version: number;
  width: number;
  height: number;
}

const patternCache = new WeakMap<CanvasRenderingContext2D, Map<PaperId, CachedPaperPattern>>();
const STARRY_TINT_SURFACE_ID = 'l2-starry-tint';
const starryTintByRegistry = new WeakMap<CanvasSurfaceRegistry, StarryTintCacheEntry>();
let fallbackStarryTintCache: StarryTintCacheEntry | null = null;

/**
 * Releases the cached offscreen tint buffer used when inverting line art onto Midnight Paper.
 */
export function disposeStarryInkTintCache(registry?: CanvasSurfaceRegistry): void {
  if (registry) {
    const entry = starryTintByRegistry.get(registry);
    starryTintByRegistry.delete(registry);
    registry.releaseCanvas(STARRY_TINT_SURFACE_ID);
    if (entry && (entry.canvas.width > 0 || entry.canvas.height > 0)) {
      entry.canvas.width = 0;
      entry.canvas.height = 0;
    }
    return;
  }
  if (fallbackStarryTintCache) {
    fallbackStarryTintCache.canvas.width = 0;
    fallbackStarryTintCache.canvas.height = 0;
    fallbackStarryTintCache = null;
  }
}

function getStarryTintedLineArt(
  src: HTMLCanvasElement,
  version: number,
  logicalWidth: number,
  logicalHeight: number,
  registry?: CanvasSurfaceRegistry
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const cached = registry ? starryTintByRegistry.get(registry) : fallbackStarryTintCache;
  if (
    cached &&
    cached.src === src &&
    cached.version === version &&
    cached.width === logicalWidth &&
    cached.height === logicalHeight &&
    cached.canvas.width === logicalWidth &&
    cached.canvas.height === logicalHeight
  ) {
    return cached.canvas;
  }
  let canvas: HTMLCanvasElement;
  if (registry) {
    try {
      canvas = registry.allocateCanvas(STARRY_TINT_SURFACE_ID, logicalWidth, logicalHeight);
    } catch {
      starryTintByRegistry.delete(registry);
      return null;
    }
  } else {
    canvas = cached?.canvas ?? document.createElement('canvas');
    canvas.width = logicalWidth;
    canvas.height = logicalHeight;
  }
  const tctx = canvas.getContext('2d');
  if (!tctx) {
    if (registry) {
      starryTintByRegistry.delete(registry);
      registry.releaseCanvas(STARRY_TINT_SURFACE_ID);
    }
    return null;
  }
  tctx.clearRect(0, 0, logicalWidth, logicalHeight);
  tctx.globalCompositeOperation = 'source-over';
  tctx.drawImage(src, 0, 0);
  tctx.globalCompositeOperation = 'source-in';
  tctx.fillStyle = '#EAE3D2';
  tctx.fillRect(0, 0, logicalWidth, logicalHeight);
  tctx.globalCompositeOperation = 'source-over';
  const next: StarryTintCacheEntry = { canvas, src, version, width: logicalWidth, height: logicalHeight };
  if (registry) starryTintByRegistry.set(registry, next);
  else fallbackStarryTintCache = next;
  return canvas;
}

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

function drawInsetPaperBackdrop(
  ctx: CanvasRenderingContext2D,
  sheetLeft: number,
  sheetTop: number,
  sheetWidth: number,
  sheetHeight: number,
  radius: number,
  scale: number,
  activePaper: PaperId,
  isDarkTheme: boolean
): void {
  ctx.save();
  ctx.fillStyle = isDarkTheme ? 'rgba(8, 5, 3, 0.28)' : 'rgba(76, 58, 38, 0.055)';
  ctx.beginPath();
  ctx.roundRect(
    sheetLeft - (isDarkTheme ? 2 : 1.5) * scale,
    sheetTop + (isDarkTheme ? 4.5 : 3.5) * scale,
    sheetWidth + (isDarkTheme ? 4 : 3) * scale,
    sheetHeight + (isDarkTheme ? 3 : 2.5) * scale,
    radius + 2 * scale
  );
  ctx.fill();

  ctx.fillStyle = isDarkTheme ? 'rgba(6, 4, 2, 0.42)' : 'rgba(60, 44, 28, 0.11)';
  ctx.beginPath();
  ctx.roundRect(
    sheetLeft,
    sheetTop + (isDarkTheme ? 2.5 : 2) * scale,
    sheetWidth,
    sheetHeight + (isDarkTheme ? 1.5 : 1) * scale,
    radius
  );
  ctx.fill();

  let lipColor = isDarkTheme ? '#C9BEA9' : '#DFD5C3';
  if (activePaper === 'starry_midnight') {
    lipColor = isDarkTheme ? '#141B2D' : '#161E31';
  } else if (activePaper === 'kraft_tan') {
    lipColor = isDarkTheme ? '#A68E6C' : '#BFA682';
  }
  ctx.fillStyle = lipColor;
  ctx.beginPath();
  ctx.roundRect(sheetLeft, sheetTop + 1.5 * scale, sheetWidth, sheetHeight, radius);
  ctx.fill();
  ctx.restore();
}

function drawInsetPaperBorder(
  ctx: CanvasRenderingContext2D,
  sheetLeft: number,
  sheetTop: number,
  sheetWidth: number,
  sheetHeight: number,
  radius: number,
  scale: number,
  activePaper: PaperId,
  isDarkTheme: boolean
): void {
  const isNightPaper = activePaper === 'starry_midnight';
  let strokeColor = isDarkTheme ? 'rgba(255, 246, 232, 0.34)' : 'rgba(128, 108, 84, 0.28)';
  if (isNightPaper) {
    strokeColor = isDarkTheme ? 'rgba(218, 206, 188, 0.36)' : 'rgba(45, 35, 27, 0.34)';
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 1.25 * scale;
  ctx.beginPath();
  ctx.roundRect(
    sheetLeft - 0.75 * scale,
    sheetTop - 0.75 * scale,
    sheetWidth + 1.5 * scale,
    sheetHeight + 1.5 * scale,
    radius + 0.75 * scale
  );
  ctx.stroke();
  ctx.restore();
}

/**
 * Composites Paper (L0), Paint Layers + Wet Stroke Previews (L1), Coloring Ink (L2),
 * Vector/Vinyl Stickers (L3), Symmetry Guide Overlay, and Fill Ripples onto Display Canvas.
 * Returns `hasActiveRipples` plus whether the paper sheet is inset on the mat.
 */
export function compositeDisplayFrame(input: DisplayCompositeInput): {
  hasActiveRipples: boolean;
  isInset: boolean;
} {
  const { ctx, logicalWidth, logicalHeight } = input;
  const samplePt = input.samplePoint ?? null;
  const hasViewport =
    !samplePt &&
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
  const scaleX = samplePt ? 1 : cam ? cam.scale : targetW / logicalWidth;
  const scaleY = samplePt ? 1 : cam ? cam.scale : targetH / logicalHeight;
  const tx = samplePt ? -samplePt.x : cam ? cam.sheetLeft : 0;
  const ty = samplePt ? -samplePt.y : cam ? cam.sheetTop : 0;
  const rawBackingScale = Math.max(0.25, input.displayScale ?? 1);
  const displayScale = Math.max(1, Math.min(2, rawBackingScale));
  const insetRadius = Math.round(10 * displayScale);
  const isDarkTheme = Boolean(input.isDarkTheme);
  const insetEdgeThreshold = Math.max(8, Math.round(6 * displayScale));
  const isInset =
    Boolean(cam) &&
    cam !== null &&
    (cam.sheetLeft > insetEdgeThreshold ||
      cam.sheetTop > insetEdgeThreshold ||
      cam.sheetLeft + cam.sheetWidth < targetW - insetEdgeThreshold ||
      cam.sheetTop + cam.sheetHeight < targetH - insetEdgeThreshold);

  const rawRectList =
    input.dirtyLogicalRects && input.dirtyLogicalRects.length > 0
      ? input.dirtyLogicalRects
      : input.dirtyLogicalRect
        ? [input.dirtyLogicalRect]
        : null;

  // Skip partial dirty clipping during multi-finger draws, ripples, 1x1 sampling, or shape rubber-banding.
  const canPartialClip =
    !samplePt &&
    Boolean(rawRectList && rawRectList.length > 0) &&
    input.ripples.length === 0 &&
    !input.transientShapePreview &&
    (input.activeStrokes.size > 0 || input.fastPreview === true || input.allowPartialClip === true);

  const displayDirtyClips =
    canPartialClip && rawRectList
      ? rawRectList
          .filter((r) => r.maxX > r.minX && r.maxY > r.minY)
          .map((r) => {
            const minX = Math.max(0, Math.floor(r.minX) - 6);
            const minY = Math.max(0, Math.floor(r.minY) - 6);
            const maxX = Math.min(logicalWidth, Math.ceil(r.maxX) + 6);
            const maxY = Math.min(logicalHeight, Math.ceil(r.maxY) + 6);
            return {
              dx0: Math.max(0, Math.floor(tx + minX * scaleX) - 4),
              dy0: Math.max(0, Math.floor(ty + minY * scaleY) - 4),
              dx1: Math.min(targetW, Math.ceil(tx + maxX * scaleX) + 4),
              dy1: Math.min(targetH, Math.ceil(ty + maxY * scaleY) + 4),
            };
          })
          .filter((d) => d.dx1 > d.dx0 && d.dy1 > d.dy0)
      : null;

  if (displayDirtyClips && displayDirtyClips.length === 0) {
    return { hasActiveRipples: false, isInset };
  }

  // Merge overlapping dirty clips in logical space so translucent passes never double-blend overlapping seams.
  const dirtyClips: LogicalDirtyBounds[] | null = displayDirtyClips
    ? mergeDisjointDirtyRects(
        displayDirtyClips
          .map((d) => ({
            minX: Math.max(0, Math.floor((d.dx0 - tx) / Math.max(0.0001, scaleX)) - 4),
            minY: Math.max(0, Math.floor((d.dy0 - ty) / Math.max(0.0001, scaleY)) - 4),
            maxX: Math.min(logicalWidth, Math.ceil((d.dx1 - tx) / Math.max(0.0001, scaleX)) + 4),
            maxY: Math.min(logicalHeight, Math.ceil((d.dy1 - ty) / Math.max(0.0001, scaleY)) + 4),
          }))
          .filter((r) => r.maxX > r.minX && r.maxY > r.minY)
      )
    : null;
  if (displayDirtyClips && (!dirtyClips || dirtyClips.length === 0)) {
    return { hasActiveRipples: false, isInset };
  }

  const sampleRegion: LogicalDirtyBounds | null = samplePt
    ? {
        minX: samplePt.x,
        minY: samplePt.y,
        maxX: Math.min(logicalWidth, samplePt.x + 1),
        maxY: Math.min(logicalHeight, samplePt.y + 1),
      }
    : null;
  const drawRegions: LogicalDirtyBounds[] = sampleRegion
    ? [sampleRegion]
    : (dirtyClips ?? [{ minX: 0, minY: 0, maxX: logicalWidth, maxY: logicalHeight }]);
  const strokeClipRects = sampleRegion ? [sampleRegion] : dirtyClips;

  const pat = getCachedPaperPattern(ctx, input.activePaper);

  ctx.save();
  if (hasViewport && cam) {
    if (!displayDirtyClips) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = input.matBgColor ?? MAT_BG_LIGHT;
      ctx.fillRect(0, 0, targetW, targetH);
      if (isInset) {
        drawInsetPaperBackdrop(
          ctx,
          cam.sheetLeft,
          cam.sheetTop,
          cam.sheetWidth,
          cam.sheetHeight,
          insetRadius,
          displayScale,
          input.activePaper,
          isDarkTheme
        );
      }
    }
    if (isInset) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.beginPath();
      ctx.roundRect(cam.sheetLeft, cam.sheetTop, cam.sheetWidth, cam.sheetHeight, insetRadius);
      ctx.clip();
    } else if (
      typeof ctx.rect === 'function' &&
      typeof ctx.clip === 'function' &&
      (cam.sheetLeft > 0.25 ||
        cam.sheetTop > 0.25 ||
        cam.sheetLeft + cam.sheetWidth < targetW - 0.25 ||
        cam.sheetTop + cam.sheetHeight < targetH - 0.25)
    ) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.beginPath();
      ctx.rect(cam.sheetLeft, cam.sheetTop, cam.sheetWidth, cam.sheetHeight);
      ctx.clip();
    }
  }
  if (displayDirtyClips && displayDirtyClips.length > 0) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    for (const d of displayDirtyClips) {
      ctx.rect(d.dx0, d.dy0, Math.max(0, d.dx1 - d.dx0), Math.max(0, d.dy1 - d.dy0));
    }
    ctx.clip();
  }

  ctx.setTransform(scaleX, 0, 0, scaleY, tx, ty);
  if (Math.abs(scaleX - 1) > 0.001 || Math.abs(scaleY - 1) > 0.001) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = input.fastPreview ? 'low' : 'high';
  }

  ctx.fillStyle = pat ?? '#FCF9F2';
  for (const rc of drawRegions) {
    ctx.fillRect(rc.minX, rc.minY, Math.max(1, rc.maxX - rc.minX), Math.max(1, rc.maxY - rc.minY));
  }

  if (!hasViewport && !samplePt && (input.zoom !== 1 || input.panX !== 0 || input.panY !== 0)) {
    ctx.translate(logicalWidth * 0.5 + input.panX, logicalHeight * 0.5 + input.panY);
    ctx.scale(input.zoom, input.zoom);
    ctx.translate(-logicalWidth * 0.5, -logicalHeight * 0.5);
  }

  const showOverlays = input.includeTransientOverlays !== false;
  const shapePreview = showOverlays ? (input.transientShapePreview ?? null) : null;
  const shapePreviewLayer =
    shapePreview && input.layers.length > 0
      ? Math.max(0, Math.min(input.layers.length - 1, shapePreview.layerIndex))
      : -1;

  for (let i = 0; i < input.layers.length; i++) {
    if (!input.layerVisible[i]) continue;
    const layerAlpha = Math.max(0.05, Math.min(1, input.layerOpacity?.[i] ?? 1));
    const blendMode = input.layerBlendMode?.[i] ?? 'normal';
    const layerBlendOp: GlobalCompositeOperation =
      blendMode === 'multiply' ? 'multiply' : blendMode === 'screen' ? 'screen' : 'source-over';
    const layerStrokes: ActiveStrokeState[] = [];
    for (const stroke of input.activeStrokes.values()) {
      if (stroke.layerIndex === i || (stroke.tool === 'eraser' && stroke.eraseAllLayers)) {
        layerStrokes.push(stroke);
      }
    }
    const hasShapeOnLayer = shapePreview !== null && i === shapePreviewLayer;

    // Route through scratch buffer whenever live wet blending, erasing, smudge tails, or scaled dry tails could alias.
    const scaledCanvas = Math.abs(scaleX - 1) > 0.001 || input.zoom !== 1;
    const hasLayerStyle = layerAlpha < 0.999 || layerBlendOp !== 'source-over';
    const hasUncommittedTail = (s: ActiveStrokeState) =>
      s.points.length >= 2 && s.committedSegIdx < s.points.length - 1;
    const needsScratch =
      (hasLayerStyle && (layerStrokes.length > 0 || hasShapeOnLayer)) ||
      layerStrokes.some(
        (s) =>
          s.tool === 'eraser' ||
          s.tool === 'watercolor' ||
          getWetCompositeOp(s.tool, s.color) !== 'source-over' ||
          (s.tool === 'smudge' && hasUncommittedTail(s))
      ) ||
      (scaledCanvas && layerStrokes.some((s) => s.isWet || hasUncommittedTail(s)));
    const scratch = needsScratch ? input.getPreviewScratch?.() : null;

    if (scratch) {
      const layerNonEmpty = input.layerHasPixels?.[i] !== false;
      scratch.ctx.save();
      scratch.ctx.setTransform(1, 0, 0, 1, 0, 0);
      scratch.ctx.globalCompositeOperation = 'source-over';
      scratch.ctx.globalAlpha = 1;
      for (const rc of drawRegions) {
        const rw = Math.max(1, rc.maxX - rc.minX);
        const rh = Math.max(1, rc.maxY - rc.minY);
        scratch.ctx.clearRect(rc.minX, rc.minY, rw, rh);
        if (layerNonEmpty) {
          scratch.ctx.drawImage(input.layers[i], rc.minX, rc.minY, rw, rh, rc.minX, rc.minY, rw, rh);
        }
      }
      for (const stroke of layerStrokes) {
        renderLiveStrokePreview({
          ctx: scratch.ctx,
          stroke,
          wetPool: input.wetPool,
          previewClipTileCtx: input.previewClipTileCtx,
          previewClipTileCanvas: input.previewClipTileCanvas,
          sourceLayerCtx: scratch.ctx,
          logicalWidth,
          logicalHeight,
          clipRects: strokeClipRects,
        });
      }
      if (hasShapeOnLayer && shapePreview) {
        renderShapeCommand(scratch.ctx, shapePreview);
      }
      scratch.ctx.restore();
      ctx.save();
      ctx.globalCompositeOperation = layerBlendOp;
      ctx.globalAlpha = layerAlpha;
      for (const rc of drawRegions) {
        const rw = Math.max(1, rc.maxX - rc.minX);
        const rh = Math.max(1, rc.maxY - rc.minY);
        ctx.drawImage(scratch.canvas, rc.minX, rc.minY, rw, rh, rc.minX, rc.minY, rw, rh);
      }
      ctx.restore();
    } else {
      if (input.layerHasPixels?.[i] !== false) {
        ctx.save();
        ctx.globalCompositeOperation = layerBlendOp;
        ctx.globalAlpha = layerAlpha;
        for (const rc of drawRegions) {
          const rw = Math.max(1, rc.maxX - rc.minX);
          const rh = Math.max(1, rc.maxY - rc.minY);
          ctx.drawImage(input.layers[i], rc.minX, rc.minY, rw, rh, rc.minX, rc.minY, rw, rh);
        }
        ctx.restore();
      }
      for (const stroke of layerStrokes) {
        if (stroke.tool === 'eraser' || getWetCompositeOp(stroke.tool, stroke.color) === 'destination-out') {
          continue;
        }
        renderLiveStrokePreview({
          ctx,
          stroke,
          wetPool: input.wetPool,
          previewClipTileCtx: input.previewClipTileCtx,
          previewClipTileCanvas: input.previewClipTileCanvas,
          logicalWidth,
          logicalHeight,
          clipRects: strokeClipRects,
        });
      }
      if (hasShapeOnLayer && shapePreview) {
        ctx.save();
        ctx.globalCompositeOperation = layerBlendOp;
        ctx.globalAlpha = layerAlpha;
        renderShapeCommand(ctx, shapePreview);
        ctx.restore();
      }
    }
  }

  const embossPattern = input.fastPreview ? null : getPaperEmbossPattern(ctx);
  if (embossPattern) {
    ctx.save();
    ctx.globalCompositeOperation = 'overlay';
    ctx.globalAlpha = input.activePaper === 'starry_midnight' ? 0.05 : 0.1;
    ctx.fillStyle = embossPattern;
    for (const rc of drawRegions) {
      ctx.fillRect(rc.minX, rc.minY, Math.max(1, rc.maxX - rc.minX), Math.max(1, rc.maxY - rc.minY));
    }
    ctx.restore();
  }

  if (shapePreview) {
    const prev = shapePreview;
    ctx.save();
    ctx.strokeStyle = 'rgba(45, 35, 27, 0.35)';
    ctx.lineWidth = 3;
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(prev.cx - prev.rx, prev.cy - prev.ry, prev.rx * 2, prev.ry * 2);
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(217, 93, 57, 0.65)';
    ctx.beginPath();
    ctx.arc(prev.cx, prev.cy, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const hasStarryCache = input.registry
    ? starryTintByRegistry.has(input.registry)
    : fallbackStarryTintCache !== null;
  if (hasStarryCache && (input.activePaper !== 'starry_midnight' || !input.lineArtCanvas)) {
    disposeStarryInkTintCache(input.registry);
  }
  if (input.lineArtCanvas && input.showLineArt !== false) {
    const tinted =
      input.activePaper === 'starry_midnight'
        ? getStarryTintedLineArt(
            input.lineArtCanvas,
            input.lineArtVersion ?? 0,
            logicalWidth,
            logicalHeight,
            input.registry
          )
        : null;
    for (const rc of drawRegions) {
      const rw = Math.max(1, rc.maxX - rc.minX);
      const rh = Math.max(1, rc.maxY - rc.minY);
      ctx.drawImage(tinted ?? input.lineArtCanvas, rc.minX, rc.minY, rw, rh, rc.minX, rc.minY, rw, rh);
    }
  }

  const cssScale = cam ? cam.scale / rawBackingScale : 1;
  input.stickers.renderToContext(
    ctx,
    showOverlays ? input.selectedStickerId : null,
    cssScale,
    strokeClipRects
  );

  const guideOpacity = input.symmetryGuideOpacity ?? 1;
  if (showOverlays && input.symmetryMode !== 'none' && guideOpacity > 0.005) {
    const cx = logicalWidth * 0.5;
    const cy = logicalHeight * 0.5;
    ctx.save();
    ctx.globalAlpha = guideOpacity;
    ctx.strokeStyle = 'rgba(232, 106, 51, 0.34)';
    ctx.lineWidth = 3;
    ctx.setLineDash([12, 10]);
    ctx.beginPath();
    if (isSpiralSymmetryMode(input.symmetryMode)) {
      const curves = getSymmetryGuideCurves(cx, cy, logicalWidth, logicalHeight, input.symmetryMode);
      for (const pts of curves) {
        if (pts.length < 2) continue;
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let pi = 1; pi < pts.length; pi++) ctx.lineTo(pts[pi].x, pts[pi].y);
      }
    } else {
      const guides = getSymmetryGuideLines(cx, cy, logicalWidth, logicalHeight, input.symmetryMode);
      for (const seg of guides) {
        ctx.moveTo(seg.x1, seg.y1);
        ctx.lineTo(seg.x2, seg.y2);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(232, 106, 51, 0.55)';
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  if (showOverlays && input.ripples.length > 0) {
    const now = performance.now();
    let writeIdx = 0;
    for (let i = 0; i < input.ripples.length; i++) {
      const r = input.ripples[i];
      if (now - r.startedAt >= r.durationMs) continue;
      input.ripples[writeIdx++] = r;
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
    input.ripples.length = writeIdx;
  }

  ctx.restore();
  if (hasViewport && cam && isInset && (!displayDirtyClips || displayDirtyClips.length === 0)) {
    drawInsetPaperBorder(
      ctx,
      cam.sheetLeft,
      cam.sheetTop,
      cam.sheetWidth,
      cam.sheetHeight,
      insetRadius,
      displayScale,
      input.activePaper,
      isDarkTheme
    );
  }
  return { hasActiveRipples: input.ripples.length > 0, isInset };
}

/**
 * Samples every 17th channel byte with FNV-1a for fast visual parity assertions in tests and sync checks.
 */
export function computeCanvasFnvHash(ctx: CanvasRenderingContext2D, width: number, height: number): string {
  const data = ctx.getImageData(0, 0, width, height).data;
  let hash = 2166136261;
  for (let i = 0; i < data.length; i += 17) {
    hash ^= data[i];
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}
