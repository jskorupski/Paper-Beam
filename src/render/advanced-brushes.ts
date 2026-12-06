import { BRUSH_SPECS, computeDabGeometry } from '../core/brush-math';
import { createPrng, deriveSeed, hexToRgba } from '../core/prng';
import type { SampledDab } from '../core/spline';
import type { BrushToolId } from '../core/types';
import { getPaperHeightmap } from './paper-textures';

export const MAX_SMUDGE_RADIUS_PX = 48;

export interface AdvancedDabParams {
  tool: BrushToolId;
  color: string;
  sizePx: number;
  opacity: number;
  strokeSeed: number;
  dabIndex: number;
  prevX?: number;
  prevY?: number;
  patternTile?: HTMLCanvasElement | null;
  sourceLayerCtx?: CanvasRenderingContext2D;
}

let smudgeScratchCanvas: HTMLCanvasElement | null = null;
let smudgeScratchCtx: CanvasRenderingContext2D | null = null;

function getSmudgeScratch(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  if (!smudgeScratchCanvas) {
    smudgeScratchCanvas = document.createElement('canvas');
    smudgeScratchCanvas.width = MAX_SMUDGE_RADIUS_PX * 2;
    smudgeScratchCanvas.height = MAX_SMUDGE_RADIUS_PX * 2;
    smudgeScratchCtx = smudgeScratchCanvas.getContext('2d');
  }
  if (!smudgeScratchCtx) return null;
  return { canvas: smudgeScratchCanvas, ctx: smudgeScratchCtx };
}

function toHexByte(v: number): string {
  return Math.max(0, Math.min(255, Math.round(v)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
}

/**
 * Samples the blended pixel at logical `(x, y)` on `ctx` and returns `#RRGGBB`,
 * or `null` if the pixel is effectively transparent (`alpha < 12`).
 */
export function sampleCanvasHexColor(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  logicalWidth: number,
  logicalHeight: number
): string | null {
  if (logicalWidth <= 0 || logicalHeight <= 0) return null;
  const px = Math.max(0, Math.min(logicalWidth - 1, Math.round(x)));
  const py = Math.max(0, Math.min(logicalHeight - 1, Math.round(y)));
  try {
    const data = ctx.getImageData(px, py, 1, 1).data;
    if (data[3] < 12) return null;
    return `#${toHexByte(data[0])}${toHexByte(data[1])}${toHexByte(data[2])}`;
  } catch {
    return null;
  }
}

function renderChalkDab(
  ctx: CanvasRenderingContext2D,
  dab: SampledDab,
  lx: number,
  ly: number,
  color: string,
  radiusX: number,
  radiusY: number,
  angleRad: number,
  alpha: number,
  toothThreshold: number,
  rng: ReturnType<typeof createPrng>
): void {
  const [r, g, b] = hexToRgba(color);
  const heightmap = getPaperHeightmap();
  const rx = radiusX * 1.16;
  const ry = radiusY * 1.08;

  ctx.save();
  ctx.translate(lx, ly);
  ctx.rotate(angleRad);

  const grad = ctx.createRadialGradient(0, 0, rx * 0.08, 0, 0, rx * 0.85);
  grad.addColorStop(0, `rgba(${r},${g},${b},${(0.24 * alpha).toFixed(3)})`);
  grad.addColorStop(0.65, `rgba(${r},${g},${b},${(0.12 * alpha).toFixed(3)})`);
  grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.ellipse(0, 0, rx * 0.85, ry * 0.85, 0, 0, Math.PI * 2);
  ctx.fill();

  const grains = Math.max(12, Math.min(36, Math.round(rx * 1.15)));
  const threshold = Math.max(18, toothThreshold - 12);
  for (let i = 0; i < grains; i++) {
    const ang = rng.range(0, Math.PI * 2);
    const radFrac = Math.sqrt(rng.nextFloat());
    const gx = Math.cos(ang) * rx * radFrac;
    const gy = Math.sin(ang) * ry * radFrac;
    const wx = Math.round(dab.x + gx) & 255;
    const wy = Math.round(dab.y + gy) & 255;
    const tooth = heightmap[(wy << 8) | wx];
    if (tooth < threshold) continue;
    const dotR = Math.max(1.0, rx * 0.12 * rng.range(0.55, 1.35));
    const dotA = Math.min(0.86, ((tooth - threshold) / 145) * alpha);
    ctx.fillStyle = `rgba(${r},${g},${b},${dotA.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(gx, gy, dotR, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function renderSprayDab(
  ctx: CanvasRenderingContext2D,
  lx: number,
  ly: number,
  color: string,
  radiusX: number,
  alpha: number,
  rng: ReturnType<typeof createPrng>
): void {
  const [r, g, b] = hexToRgba(color);
  const spread = Math.max(4, radiusX * 1.25);

  ctx.save();
  const mistGrad = ctx.createRadialGradient(lx, ly, spread * 0.05, lx, ly, spread);
  mistGrad.addColorStop(0, `rgba(${r},${g},${b},${(0.18 * alpha).toFixed(3)})`);
  mistGrad.addColorStop(0.55, `rgba(${r},${g},${b},${(0.08 * alpha).toFixed(3)})`);
  mistGrad.addColorStop(1, `rgba(${r},${g},${b},0)`);
  ctx.fillStyle = mistGrad;
  ctx.beginPath();
  ctx.arc(lx, ly, spread, 0, Math.PI * 2);
  ctx.fill();

  const droplets = Math.max(14, Math.min(48, Math.round(spread * 1.35)));
  for (let i = 0; i < droplets; i++) {
    const ang = rng.range(0, Math.PI * 2);
    const dist = spread * rng.nextFloat() ** 0.72;
    const dx = lx + Math.cos(ang) * dist;
    const dy = ly + Math.sin(ang) * dist;
    const dropR = rng.range(0.75, 1.85);
    const dropA = Math.min(0.85, rng.range(0.22, 0.72) * alpha);
    ctx.fillStyle = `rgba(${r},${g},${b},${dropA.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(dx, dy, dropR, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function renderFinelinerDab(
  ctx: CanvasRenderingContext2D,
  lx: number,
  ly: number,
  color: string,
  radiusX: number,
  alpha: number
): void {
  const nibR = Math.max(0.8, radiusX * 0.65);
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(lx, ly, nibR, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function renderSmudgeDab(
  ctx: CanvasRenderingContext2D,
  dab: SampledDab,
  lx: number,
  ly: number,
  radiusX: number,
  alpha: number,
  params: AdvancedDabParams,
  originX: number,
  originY: number
): void {
  const tileW = ctx.canvas?.width ?? 0;
  const tileH = ctx.canvas?.height ?? 0;
  if (tileW <= 0 || tileH <= 0) return;

  const srcCtx = params.sourceLayerCtx ?? ctx;
  const isWetTile = srcCtx !== ctx;
  const srcW = srcCtx.canvas?.width ?? 0;
  const srcH = srcCtx.canvas?.height ?? 0;
  if (srcW <= 0 || srcH <= 0) return;

  const prevGlobalX = params.prevX ?? dab.x;
  const prevGlobalY = params.prevY ?? dab.y;
  if (Math.hypot(dab.x - prevGlobalX, dab.y - prevGlobalY) < 0.5) return;

  const r = Math.min(MAX_SMUDGE_RADIUS_PX, Math.max(2, Math.round(radiusX)));
  const srcOriginX = isWetTile ? 0 : originX;
  const srcOriginY = isWetTile ? 0 : originY;
  const sxCenter = Math.round(prevGlobalX - srcOriginX);
  const syCenter = Math.round(prevGlobalY - srcOriginY);
  const dxCenter = Math.round(lx);
  const dyCenter = Math.round(ly);

  const sx0 = Math.max(0, sxCenter - r);
  const sy0 = Math.max(0, syCenter - r);
  const sx1 = Math.min(srcW, sxCenter + r);
  const sy1 = Math.min(srcH, syCenter + r);
  const sw = sx1 - sx0;
  const sh = sy1 - sy0;
  if (sw <= 0 || sh <= 0) return;

  let srcImg: ImageData;
  try {
    srcImg = srcCtx.getImageData(sx0, sy0, sw, sh);
  } catch {
    return;
  }

  let hasOpaque = false;
  for (let i = 3; i < srcImg.data.length; i += 4) {
    if (srcImg.data[i] >= 4) {
      hasOpaque = true;
      break;
    }
  }

  const ox0 = Math.max(sx0, originX);
  const oy0 = Math.max(sy0, originY);
  const ox1 = Math.min(sx1, originX + tileW);
  const oy1 = Math.min(sy1, originY + tileH);
  const ow = ox1 - ox0;
  const oh = oy1 - oy0;

  if (isWetTile && !hasOpaque && ow > 0 && oh > 0) {
    try {
      const tileOverlap = ctx.getImageData(ox0 - originX, oy0 - originY, ow, oh);
      for (let i = 3; i < tileOverlap.data.length; i += 4) {
        if (tileOverlap.data[i] >= 4) {
          hasOpaque = true;
          break;
        }
      }
    } catch {
      // Ignore readback errors
    }
  }
  if (!hasOpaque) return;

  const scratch = getSmudgeScratch();
  if (!scratch) return;

  scratch.ctx.save();
  scratch.ctx.setTransform(1, 0, 0, 1, 0, 0);
  scratch.ctx.globalCompositeOperation = 'source-over';
  scratch.ctx.globalAlpha = 1;
  scratch.ctx.clearRect(0, 0, scratch.canvas.width, scratch.canvas.height);
  scratch.ctx.putImageData(srcImg, 0, 0);

  if (isWetTile && ow > 0 && oh > 0) {
    scratch.ctx.drawImage(ctx.canvas, ox0 - originX, oy0 - originY, ow, oh, ox0 - sx0, oy0 - sy0, ow, oh);
  }

  const cx = sxCenter - sx0;
  const cy = syCenter - sy0;
  const maskGrad = scratch.ctx.createRadialGradient(cx, cy, r * 0.12, cx, cy, r);
  maskGrad.addColorStop(0, 'rgba(0,0,0,1)');
  maskGrad.addColorStop(0.7, 'rgba(0,0,0,0.65)');
  maskGrad.addColorStop(1, 'rgba(0,0,0,0)');
  scratch.ctx.globalCompositeOperation = 'destination-in';
  scratch.ctx.fillStyle = maskGrad;
  scratch.ctx.fillRect(0, 0, sw, sh);
  scratch.ctx.restore();

  const destX = dxCenter - cx;
  const destY = dyCenter - cy;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = Math.max(0.2, Math.min(0.65, alpha));
  ctx.drawImage(scratch.canvas, 0, 0, sw, sh, destX, destY, sw, sh);
  ctx.restore();
}

function renderPatternBrushDab(
  ctx: CanvasRenderingContext2D,
  dab: SampledDab,
  lx: number,
  ly: number,
  color: string,
  radiusX: number,
  alpha: number,
  patternTile: HTMLCanvasElement | null | undefined,
  originX: number,
  originY: number
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(lx, ly, radiusX, 0, Math.PI * 2);
  ctx.clip();

  const pattern = patternTile ? ctx.createPattern(patternTile, 'repeat') : null;
  if (pattern) {
    ctx.translate(-originX, -originY);
    ctx.fillStyle = pattern;
    ctx.fillRect(dab.x - radiusX - 2, dab.y - radiusX - 2, radiusX * 2 + 4, radiusX * 2 + 4);
  } else {
    const [r, g, b] = hexToRgba(color);
    ctx.fillStyle = `rgba(${r},${g},${b},0.28)`;
    ctx.fillRect(lx - radiusX, ly - radiusX, radiusX * 2, radiusX * 2);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, radiusX * 0.22);
    const step = Math.max(6, radiusX * 0.45);
    for (let offset = -radiusX * 2; offset <= radiusX * 2; offset += step) {
      ctx.beginPath();
      ctx.moveTo(lx + offset - radiusX, ly - radiusX);
      ctx.lineTo(lx + offset + radiusX, ly + radiusX);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Renders advanced Create & Studio brush dabs (`chalk`, `spray`, `fineliner`, `smudge`, `pattern_brush`).
 */
export function renderAdvancedBrushDab(
  ctx: CanvasRenderingContext2D,
  dab: SampledDab,
  params: AdvancedDabParams,
  originX = 0,
  originY = 0
): void {
  const lx = dab.x - originX;
  const ly = dab.y - originY;
  const geom = computeDabGeometry(
    params.tool,
    params.sizePx,
    params.opacity,
    dab.p,
    dab.t,
    dab.a,
    dab.velocityPxPerMs
  );
  const rng = createPrng(deriveSeed(params.strokeSeed, params.dabIndex + 1));

  switch (params.tool) {
    case 'chalk':
      renderChalkDab(
        ctx,
        dab,
        lx,
        ly,
        params.color,
        geom.radiusX,
        geom.radiusY,
        geom.angleRad,
        geom.alpha,
        geom.toothThreshold,
        rng
      );
      return;

    case 'spray':
      renderSprayDab(ctx, lx, ly, params.color, geom.radiusX, geom.alpha, rng);
      return;

    case 'fineliner':
      renderFinelinerDab(ctx, lx, ly, params.color, geom.radiusX, geom.alpha);
      return;

    case 'smudge':
      renderSmudgeDab(ctx, dab, lx, ly, geom.radiusX, geom.alpha, params, originX, originY);
      return;

    case 'pattern_brush':
      renderPatternBrushDab(
        ctx,
        dab,
        lx,
        ly,
        params.color,
        geom.radiusX,
        geom.alpha,
        params.patternTile,
        originX,
        originY
      );
      return;

    default: {
      ctx.save();
      ctx.globalAlpha = BRUSH_SPECS[params.tool].defaultAlpha * params.opacity;
      ctx.fillStyle = params.color;
      ctx.beginPath();
      ctx.arc(lx, ly, geom.radiusX, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}
