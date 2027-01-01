import {
  computeFoldWedgeViewTransform,
  FOLD_WEDGE_SIZE,
  getFoldCreaseEdges,
  getFoldWedgePolygon,
  isAccordionFoldMode,
  type Point2D,
  pruneDetachedCutoutScraps,
} from '../core/fold-math';
import { createPrng, hexToRgba } from '../core/prng';
import type { FoldCutOp, FoldMode, FoldPunchKind } from '../core/types';

export type FoldPaperFinish = 'solid' | 'glitter' | 'foil';

export function parseFoldPaperStyle(paperColor: string): { finish: FoldPaperFinish; hex: string } {
  if (paperColor.startsWith('glitter:')) {
    return { finish: 'glitter', hex: paperColor.slice(8) || '#00AEEF' };
  }
  if (paperColor.startsWith('foil:')) {
    return { finish: 'foil', hex: paperColor.slice(5) || '#FCD116' };
  }
  return { finish: 'solid', hex: paperColor || '#00AEEF' };
}

export function encodeFoldPaperStyle(hex: string, finish: FoldPaperFinish): string {
  const cleanHex = parseFoldPaperStyle(hex).hex;
  if (finish === 'glitter') return `glitter:${cleanHex}`;
  if (finish === 'foil') return `foil:${cleanHex}`;
  return cleanHex;
}

function mixRgbCss(r: number, g: number, b: number, target: number, amt: number): string {
  const mr = Math.round(r + (target - r) * amt);
  const mg = Math.round(g + (target - g) * amt);
  const mb = Math.round(b + (target - b) * amt);
  return `rgb(${Math.max(0, Math.min(255, mr))},${Math.max(0, Math.min(255, mg))},${Math.max(0, Math.min(255, mb))})`;
}

/**
 * Fills the active canvas region with Solid, Glitter, or Metallic Foil craft paper texture.
 */
export function fillCraftPaperSurface(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  paperColor: string
): void {
  const { finish, hex } = parseFoldPaperStyle(paperColor);
  const [r, g, b] = hexToRgba(hex);

  if (finish === 'foil') {
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, mixRgbCss(r, g, b, 255, 0.34));
    grad.addColorStop(0.22, mixRgbCss(r, g, b, 20, 0.2));
    grad.addColorStop(0.45, mixRgbCss(r, g, b, 255, 0.56));
    grad.addColorStop(0.68, mixRgbCss(r, g, b, 15, 0.24));
    grad.addColorStop(0.88, mixRgbCss(r, g, b, 255, 0.42));
    grad.addColorStop(1, hex);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
    ctx.lineWidth = Math.max(1.5, width * 0.012);
    for (let x = -height; x < width + height; x += Math.max(18, width * 0.14)) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + height * 0.75, height);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  ctx.fillStyle = hex;
  ctx.fillRect(0, 0, width, height);

  if (finish === 'glitter') {
    const rng = createPrng(0x474c4954 ^ ((r << 16) | (g << 8) | b));
    const grainCount = Math.min(260, Math.max(90, Math.round((width * height) / 680)));
    ctx.save();
    for (let i = 0; i < grainCount; i++) {
      const gx = rng.range(0, width);
      const gy = rng.range(0, height);
      const gr = rng.range(1.1, Math.max(2.2, width * 0.008));
      const modePick = i % 5;
      if (modePick === 0) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      } else if (modePick === 1) {
        ctx.fillStyle = 'rgba(255, 240, 175, 0.65)';
      } else if (modePick === 2) {
        ctx.fillStyle = mixRgbCss(r, g, b, 255, 0.55);
      } else {
        ctx.fillStyle = mixRgbCss(r, g, b, 0, 0.24);
      }
      ctx.beginPath();
      ctx.arc(gx, gy, gr, 0, Math.PI * 2);
      ctx.fill();
    }
    // Crisp 4-point sparkles
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    const stars = 14;
    for (let s = 0; s < stars; s++) {
      const sx = rng.range(width * 0.06, width * 0.94);
      const sy = rng.range(height * 0.06, height * 0.94);
      const arm = rng.range(3.5, Math.max(5.5, width * 0.022));
      ctx.beginPath();
      ctx.moveTo(sx, sy - arm);
      ctx.lineTo(sx + arm * 0.28, sy - arm * 0.28);
      ctx.lineTo(sx + arm, sy);
      ctx.lineTo(sx + arm * 0.28, sy + arm * 0.28);
      ctx.lineTo(sx, sy + arm);
      ctx.lineTo(sx - arm * 0.28, sy + arm * 0.28);
      ctx.lineTo(sx - arm, sy);
      ctx.lineTo(sx - arm * 0.28, sy - arm * 0.28);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
}

export interface BuiltCutoutResult {
  canvas: HTMLCanvasElement;
  rgba: Uint8ClampedArray;
  prunedScrapCount: number;
  scrapCentroids: { x: number; y: number }[];
  keptPixels: number;
}

function tracePunchPath(
  ctx: CanvasRenderingContext2D,
  punch: FoldPunchKind,
  x: number,
  y: number,
  r: number
): void {
  ctx.beginPath();
  switch (punch) {
    case 'circle':
      ctx.arc(x, y, r, 0, Math.PI * 2);
      break;

    case 'diamond':
      ctx.moveTo(x, y - r * 1.15);
      ctx.lineTo(x + r * 0.85, y);
      ctx.lineTo(x, y + r * 1.15);
      ctx.lineTo(x - r * 0.85, y);
      ctx.closePath();
      break;

    case 'star': {
      const inner = r * 0.44;
      for (let i = 0; i < 10; i++) {
        const rad = i % 2 === 0 ? r * 1.1 : inner;
        const ang = (i * Math.PI) / 5 - Math.PI / 2;
        const px = x + Math.cos(ang) * rad;
        const py = y + Math.sin(ang) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }

    case 'heart': {
      ctx.moveTo(x, y + r * 0.85);
      ctx.bezierCurveTo(x - r * 1.2, y + r * 0.15, x - r * 0.95, y - r * 0.95, x, y - r * 0.25);
      ctx.bezierCurveTo(x + r * 0.95, y - r * 0.95, x + r * 1.2, y + r * 0.15, x, y + r * 0.85);
      ctx.closePath();
      break;
    }

    case 'crescent': {
      ctx.arc(x, y, r, Math.PI * 0.2, Math.PI * 1.8);
      ctx.quadraticCurveTo(x - r * 0.1, y, x + r * Math.cos(Math.PI * 0.2), y + r * Math.sin(Math.PI * 0.2));
      ctx.closePath();
      break;
    }

    case 'scallop': {
      for (let i = 0; i < 6; i++) {
        const ang = (i * Math.PI * 2) / 6;
        ctx.moveTo(x + Math.cos(ang) * r * 0.48 + r * 0.52, y + Math.sin(ang) * r * 0.48);
        ctx.arc(x + Math.cos(ang) * r * 0.48, y + Math.sin(ang) * r * 0.48, r * 0.52, 0, Math.PI * 2);
      }
      break;
    }
  }
}

function traceRadialSectorArcPath(
  ctx: CanvasRenderingContext2D,
  mode: 'fold_6' | 'fold_8',
  scale: number,
  offsetX = 0,
  offsetY = 0,
  extraRadiusWedgePx = 0
): void {
  const pad = Math.round(FOLD_WEDGE_SIZE * 0.0625);
  const wCx = FOLD_WEDGE_SIZE * 0.5;
  const wCy = FOLD_WEDGE_SIZE * 0.5;
  const wR = wCx - pad + extraRadiusWedgePx;
  const ang = mode === 'fold_6' ? Math.PI / 3 : Math.PI / 4;
  const scx = wCx * scale + offsetX;
  const scy = wCy * scale + offsetY;
  const sr = wR * scale;
  ctx.beginPath();
  ctx.moveTo(scx, scy);
  ctx.lineTo(scx, scy - sr);
  ctx.arc(scx, scy, sr, -Math.PI / 2, -Math.PI / 2 + ang, false);
  ctx.closePath();
}

function carveSingleCutOp(
  ctx: CanvasRenderingContext2D,
  op: FoldCutOp,
  scale: number,
  clipPoly?: readonly { x: number; y: number }[],
  radialClipMode?: 'fold_6' | 'fold_8'
): void {
  ctx.save();
  if (radialClipMode) {
    traceRadialSectorArcPath(ctx, radialClipMode, scale, 0, 0, 4);
    ctx.clip();
  } else if (clipPoly && clipPoly.length >= 3) {
    ctx.beginPath();
    ctx.moveTo(clipPoly[0].x * scale, clipPoly[0].y * scale);
    for (let i = 1; i < clipPoly.length; i++) {
      ctx.lineTo(clipPoly[i].x * scale, clipPoly[i].y * scale);
    }
    ctx.closePath();
    ctx.clip();
  }
  ctx.globalCompositeOperation = 'destination-out';
  if (op.kind === 'punch') {
    tracePunchPath(ctx, op.punch, op.x * scale, op.y * scale, Math.max(8, op.radius * scale));
    ctx.fill();
  } else if (op.points.length >= 2) {
    if (op.safetySlit) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(2, 20 * scale);
      ctx.strokeStyle = '#000';
      ctx.beginPath();
      ctx.moveTo(op.points[0].x * scale, op.points[0].y * scale);
      for (let i = 1; i < op.points.length; i++) {
        ctx.lineTo(op.points[i].x * scale, op.points[i].y * scale);
      }
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(op.points[0].x * scale, op.points[0].y * scale);
      for (let i = 1; i < op.points.length; i++) {
        ctx.lineTo(op.points[i].x * scale, op.points[i].y * scale);
      }
      ctx.lineWidth = Math.max(2, 24 * scale);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#000';
      ctx.stroke();
      if (op.points.length >= 3) {
        ctx.closePath();
        ctx.fill();
      }
    }
  }
  ctx.restore();
}

function drawPolygonPath(ctx: CanvasRenderingContext2D, pts: readonly Point2D[]): void {
  if (pts.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i].x, pts[i].y);
  }
  ctx.closePath();
}

/**
 * Renders the zoomed, centered interactive folded paper wedge preview with stacked-paper depth,
 * bold dashed terracotta fold spines, optional beginner punch hints, and carved holes.
 */
export function renderFoldedWedgePreview(
  ctx: CanvasRenderingContext2D,
  canvasSize: number,
  mode: FoldMode,
  paperColor: string,
  ops: readonly FoldCutOp[],
  activeSnipPoints: readonly { x: number; y: number }[],
  opts?: { showEdgeHints?: boolean; previewSnipPolygon?: readonly Point2D[] | null }
): void {
  ctx.clearRect(0, 0, canvasSize, canvasSize);
  const wedgePoly = getFoldWedgePolygon(mode, FOLD_WEDGE_SIZE);
  if (wedgePoly.length < 3) return;
  const view = computeFoldWedgeViewTransform(mode, canvasSize);
  const poly = wedgePoly.map((p) => ({
    x: p.x * view.scale + view.offsetX,
    y: p.y * view.scale + view.offsetY,
  }));
  const { hex } = parseFoldPaperStyle(paperColor);

  const radialMode = mode === 'fold_6' || mode === 'fold_8' ? mode : null;
  const traceWedgeOutline = () => {
    if (radialMode) traceRadialSectorArcPath(ctx, radialMode, view.scale, view.offsetX, view.offsetY);
    else drawPolygonPath(ctx, poly);
  };

  // Subtle stacked folded-paper edge sheets underneath so thickness feels tactile
  for (const shift of [8, 4]) {
    ctx.save();
    ctx.translate(shift * 0.7, shift);
    traceWedgeOutline();
    ctx.fillStyle = hex;
    ctx.globalAlpha = shift === 8 ? 0.22 : 0.42;
    ctx.fill();
    ctx.strokeStyle = 'rgba(45, 36, 28, 0.24)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
  }

  ctx.save();
  traceWedgeOutline();
  ctx.clip();

  fillCraftPaperSurface(ctx, canvasSize, canvasSize, paperColor);

  ctx.save();
  ctx.translate(view.offsetX, view.offsetY);
  for (const op of ops) {
    carveSingleCutOp(ctx, op, view.scale);
  }
  if (opts?.previewSnipPolygon && opts.previewSnipPolygon.length >= 3) {
    const snipPts = opts.previewSnipPolygon.map((p) => ({
      x: p.x * view.scale,
      y: p.y * view.scale,
    }));
    drawPolygonPath(ctx, snipPts);
    ctx.fillStyle = 'rgba(217, 93, 57, 0.34)';
    ctx.fill();
  }
  if (activeSnipPoints.length >= 2) {
    ctx.save();
    ctx.strokeStyle = '#D95D39';
    ctx.lineWidth = Math.max(4, 14 * view.scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.moveTo(activeSnipPoints[0].x * view.scale, activeSnipPoints[0].y * view.scale);
    for (let i = 1; i < activeSnipPoints.length; i++) {
      ctx.lineTo(activeSnipPoints[i].x * view.scale, activeSnipPoints[i].y * view.scale);
    }
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();

  if (opts?.showEdgeHints && ops.length === 0) {
    const crease = getFoldCreaseEdges(mode)[0];
    const centerX = (view.minX + view.maxX) * 0.52 * view.scale + view.offsetX;
    const centerY = (view.minY + view.maxY) * 0.48 * view.scale + view.offsetY;
    const edgePt = crease
      ? {
          x: (crease[0].x + crease[1].x) * 0.5 * view.scale + view.offsetX,
          y: (crease[0].y + crease[1].y) * 0.5 * view.scale + view.offsetY,
        }
      : { x: centerX, y: centerY };
    const hintR = Math.max(12, Math.round(58 * view.scale));
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 253, 248, 0.88)';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([5, 4]);
    for (const hPt of [edgePt, { x: centerX, y: centerY }]) {
      ctx.beginPath();
      ctx.arc(hPt.x, hPt.y, hintR, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();

  // Outer perimeter & bold dashed terracotta folded-crease spine lines
  ctx.save();
  traceWedgeOutline();
  ctx.strokeStyle = 'rgba(45, 36, 28, 0.42)';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.strokeStyle = '#D95D39';
  ctx.lineWidth = 3.2;
  ctx.lineCap = 'round';
  ctx.setLineDash([8, 6]);
  for (const [a, b] of getFoldCreaseEdges(mode)) {
    ctx.beginPath();
    ctx.moveTo(a.x * view.scale + view.offsetX, a.y * view.scale + view.offsetY);
    ctx.lineTo(b.x * view.scale + view.offsetX, b.y * view.scale + view.offsetY);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Unfolds `ops` from folded wedge coordinates (`0..768`) into a complete symmetrical paper cutout
 * at `targetSize × targetSize`, running 4-connected scrap pruning so no orphan dots detach.
 */
export function buildUnfoldedCutoutCanvas(
  mode: FoldMode,
  paperColor: string,
  ops: readonly FoldCutOp[],
  targetSize = FOLD_WEDGE_SIZE
): BuiltCutoutResult {
  const canvas = document.createElement('canvas');
  canvas.width = targetSize;
  canvas.height = targetSize;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Failed acquiring 2D context for unfolded paper cutout');
  }

  const scale = targetSize / FOLD_WEDGE_SIZE;
  const pad = Math.round(targetSize * 0.0625);
  const cx = targetSize * 0.5;
  const cy = targetSize * 0.5;

  // Base full unfolded paper shape with Solid / Glitter / Foil surface finish
  ctx.save();
  if (mode === 'fold_6' || mode === 'fold_8') {
    ctx.beginPath();
    ctx.arc(cx, cy, cx - pad, 0, Math.PI * 2);
    ctx.clip();
  } else {
    ctx.beginPath();
    ctx.rect(pad, pad, targetSize - pad * 2, targetSize - pad * 2);
    ctx.clip();
  }
  fillCraftPaperSurface(ctx, targetSize, targetSize, paperColor);
  ctx.restore();

  const wedgePoly = getFoldWedgePolygon(mode);

  // Apply mirrored/rotated cuts into full unfolded canvas (clipped strictly to wedge bounds)
  if (mode === 'fold_2') {
    for (const op of ops) {
      carveSingleCutOp(ctx, op, scale, wedgePoly);
      ctx.save();
      ctx.translate(targetSize, 0);
      ctx.scale(-1, 1);
      carveSingleCutOp(ctx, op, scale, wedgePoly);
      ctx.restore();
    }
  } else if (mode === 'fold_4') {
    for (const op of ops) {
      for (const sx of [1, -1]) {
        for (const sy of [1, -1]) {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.scale(sx, sy);
          ctx.translate(-cx, -cy);
          carveSingleCutOp(ctx, op, scale, wedgePoly);
          ctx.restore();
        }
      }
    }
  } else if (mode === 'fold_6' || mode === 'fold_8') {
    const sectors = mode === 'fold_6' ? 3 : 4;
    for (const op of ops) {
      for (let s = 0; s < sectors; s++) {
        const ang = (s * Math.PI * 2) / sectors;
        for (const sx of [1, -1]) {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(ang);
          ctx.scale(sx, 1);
          ctx.translate(-cx, -cy);
          carveSingleCutOp(ctx, op, scale, wedgePoly, mode);
          ctx.restore();
        }
      }
    }
  } else if (isAccordionFoldMode(mode)) {
    const panels = mode === 'accordion_6' ? 6 : 4;
    const totalW = targetSize - pad * 2;
    const panelW = totalW / panels;
    const wedgeW = (mode === 'accordion_6' ? 0.24 : 0.32) * FOLD_WEDGE_SIZE;
    const stripScaleX = panelW / wedgeW;
    const srcLeft = (FOLD_WEDGE_SIZE - wedgeW) * 0.5;
    for (let p = 0; p < panels; p++) {
      const panelX = pad + p * panelW;
      const mirror = p % 2 === 1;
      for (const op of ops) {
        ctx.save();
        if (mirror) {
          ctx.translate(panelX + panelW, 0);
          ctx.scale(-stripScaleX, scale);
        } else {
          ctx.translate(panelX, 0);
          ctx.scale(stripScaleX, scale);
        }
        ctx.translate(-srcLeft, 0);
        carveSingleCutOp(ctx, op, 1, wedgePoly);
        ctx.restore();
      }
    }
  }

  const img = ctx.getImageData(0, 0, targetSize, targetSize);
  const pruned = pruneDetachedCutoutScraps(img.data, targetSize, targetSize);
  if (pruned.prunedPixels > 0) {
    ctx.putImageData(img, 0, 0);
  }

  return {
    canvas,
    rgba: img.data,
    prunedScrapCount: pruned.prunedScrapCount,
    scrapCentroids: pruned.scrapCentroids,
    keptPixels: pruned.keptPixels,
  };
}

export function stampCutoutOntoLayer(
  layerCtx: CanvasRenderingContext2D,
  mode: FoldMode,
  paperColor: string,
  cuts: readonly FoldCutOp[],
  cx: number,
  cy: number,
  sizePx: number
): void {
  const targetDim = Math.max(128, Math.min(FOLD_WEDGE_SIZE, Math.round(sizePx)));
  const built = buildUnfoldedCutoutCanvas(mode, paperColor, cuts, targetDim);
  layerCtx.save();
  layerCtx.globalCompositeOperation = 'source-over';
  layerCtx.shadowColor = 'rgba(45, 36, 28, 0.14)';
  layerCtx.shadowBlur = 10;
  layerCtx.shadowOffsetY = 4;
  layerCtx.drawImage(built.canvas, cx - sizePx * 0.5, cy - sizePx * 0.5, sizePx, sizePx);
  layerCtx.restore();
  built.canvas.width = 0;
  built.canvas.height = 0;
}
