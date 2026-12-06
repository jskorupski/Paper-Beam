import {
  FOLD_WEDGE_SIZE,
  getFoldWedgePolygon,
  isAccordionFoldMode,
  pruneDetachedCutoutScraps,
} from '../core/fold-math';
import type { FoldCutOp, FoldMode, FoldPunchKind } from '../core/types';

export interface BuiltCutoutResult {
  canvas: HTMLCanvasElement;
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

function carveSingleCutOp(
  ctx: CanvasRenderingContext2D,
  op: FoldCutOp,
  scale: number,
  clipPoly?: readonly { x: number; y: number }[]
): void {
  ctx.save();
  if (clipPoly && clipPoly.length >= 3) {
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
      ctx.lineWidth = Math.max(12, 20 * scale);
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
      ctx.lineWidth = Math.max(14, 24 * scale);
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

/**
 * Renders the interactive folded paper wedge preview with translucent crease guides and carved holes.
 */
export function renderFoldedWedgePreview(
  ctx: CanvasRenderingContext2D,
  canvasSize: number,
  mode: FoldMode,
  paperColor: string,
  ops: readonly FoldCutOp[],
  activeSnipPoints: readonly { x: number; y: number }[]
): void {
  ctx.clearRect(0, 0, canvasSize, canvasSize);
  const scale = canvasSize / FOLD_WEDGE_SIZE;
  const poly = getFoldWedgePolygon(mode, canvasSize);
  if (poly.length < 3) return;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(poly[0].x, poly[0].y);
  for (let i = 1; i < poly.length; i++) {
    ctx.lineTo(poly[i].x, poly[i].y);
  }
  ctx.closePath();
  ctx.clip();

  ctx.fillStyle = paperColor;
  ctx.fillRect(0, 0, canvasSize, canvasSize);

  for (const op of ops) {
    carveSingleCutOp(ctx, op, scale);
  }

  if (activeSnipPoints.length >= 2) {
    ctx.save();
    ctx.strokeStyle = '#E86A33';
    ctx.lineWidth = Math.max(4, 12 * scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash([8, 8]);
    ctx.beginPath();
    ctx.moveTo(activeSnipPoints[0].x * scale, activeSnipPoints[0].y * scale);
    for (let i = 1; i < activeSnipPoints.length; i++) {
      ctx.lineTo(activeSnipPoints[i].x * scale, activeSnipPoints[i].y * scale);
    }
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();

  // Crisp folded paper border & dashed crease spine hint
  ctx.save();
  ctx.strokeStyle = 'rgba(45, 36, 28, 0.34)';
  ctx.lineWidth = 2.5;
  ctx.setLineDash([7, 5]);
  ctx.beginPath();
  ctx.moveTo(poly[0].x, poly[0].y);
  for (let i = 1; i < poly.length; i++) {
    ctx.lineTo(poly[i].x, poly[i].y);
  }
  ctx.closePath();
  ctx.stroke();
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
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed acquiring 2D context for unfolded paper cutout');
  }

  const scale = targetSize / FOLD_WEDGE_SIZE;
  const pad = Math.round(targetSize * 0.0625);
  const cx = targetSize * 0.5;
  const cy = targetSize * 0.5;

  // Base full unfolded paper shape
  ctx.fillStyle = paperColor;
  if (mode === 'fold_6' || mode === 'fold_8') {
    ctx.beginPath();
    ctx.arc(cx, cy, cx - pad, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.fillRect(pad, pad, targetSize - pad * 2, targetSize - pad * 2);
  }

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
          carveSingleCutOp(ctx, op, scale, wedgePoly);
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
