import { BRUSH_SPECS, computeDabGeometry, computeRainbowHue } from '../core/brush-math';
import { createPrng, deriveSeed, hexToRgba, hslToCss } from '../core/prng';
import type { SampledDab } from '../core/spline';
import type { BrushToolId, RainbowSubMode } from '../core/types';
import { renderAdvancedBrushDab } from './advanced-brushes';
import { getPaperHeightmap } from './paper-textures';

export interface DabRenderParams {
  tool: BrushToolId;
  subMode?: RainbowSubMode;
  color: string;
  sizePx: number;
  opacity: number;
  slotIndex: number;
  strokeSeed: number;
  dabIndex: number;
  prevX?: number;
  prevY?: number;
  patternTile?: HTMLCanvasElement | null;
  eraseAsMask?: boolean;
  sourceLayerCtx?: CanvasRenderingContext2D;
}

function drawFourPointStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  rotRad: number
): void {
  const innerR = outerR * 0.34;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const ang = rotRad + (i * Math.PI) / 4;
    const px = cx + Math.cos(ang) * r;
    const py = cy + Math.sin(ang) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

/**
 * Stamps one deterministic dab onto `ctx` (either a Paint Layer or a WetTilePool tile shifted by `originX, originY`).
 */
export function renderBrushDab(
  ctx: CanvasRenderingContext2D,
  dab: SampledDab,
  params: DabRenderParams,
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
    case 'eraser': {
      ctx.save();
      ctx.globalCompositeOperation = params.eraseAsMask ? 'source-over' : 'destination-out';
      ctx.globalAlpha = 1;
      const grad = ctx.createRadialGradient(lx, ly, geom.radiusX * 0.72, lx, ly, geom.radiusX);
      grad.addColorStop(0, 'rgba(0,0,0,1)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(lx, ly, geom.radiusX, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    case 'marker': {
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.fillStyle = params.color;
      ctx.beginPath();
      ctx.arc(lx, ly, geom.radiusX, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    case 'watercolor': {
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      const [r, g, b] = hexToRgba(params.color);
      const wobble = geom.radiusX * (0.9 + rng.nextFloat() * 0.22);
      const grad = ctx.createRadialGradient(lx, ly, wobble * 0.1, lx, ly, wobble);
      grad.addColorStop(0, `rgba(${r},${g},${b},0.35)`);
      grad.addColorStop(0.76, `rgba(${r},${g},${b},0.55)`);
      grad.addColorStop(0.94, `rgba(${r},${g},${b},0.72)`);
      grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(lx, ly, wobble, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    case 'rainbow_glitter': {
      const sub = params.subMode ?? 'rainbow';
      const alphaScale = Math.max(0.08, Math.min(1, params.opacity));
      if (sub === 'glitter') {
        ctx.save();
        const [cr, cg, cb] = hexToRgba(params.color);
        ctx.fillStyle = `rgba(${cr},${cg},${cb},${(0.22 * alphaScale).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(lx, ly, geom.radiusX * 0.68, 0, Math.PI * 2);
        ctx.fill();

        const count = 3 + (rng.nextU32() % 3);
        const hueBase = computeRainbowHue(params.slotIndex, dab.arcDist, params.strokeSeed);
        for (let i = 0; i < count; i++) {
          const ang = rng.range(0, Math.PI * 2);
          const dist = rng.range(0, geom.radiusX * 1.25);
          const sx = lx + Math.cos(ang) * dist;
          const sy = ly + Math.sin(ang) * dist;
          const sr = rng.range(Math.max(2.5, geom.radiusX * 0.16), Math.max(5, geom.radiusX * 0.42));
          ctx.fillStyle =
            i % 2 === 0
              ? `rgba(255,253,245,${alphaScale.toFixed(3)})`
              : hslToCss(hueBase + rng.range(-28, 28), 95, 65, 0.96 * alphaScale);
          drawFourPointStar(ctx, sx, sy, sr, rng.range(0, Math.PI));
        }
        ctx.restore();
        return;
      }

      ctx.save();
      const hue = computeRainbowHue(params.slotIndex, dab.arcDist, params.strokeSeed);
      ctx.fillStyle = hslToCss(hue, 92, 54, 0.94 * alphaScale);
      ctx.beginPath();
      ctx.arc(lx, ly, geom.radiusX, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = hslToCss(hue, 98, 76, 0.48 * alphaScale);
      ctx.beginPath();
      ctx.arc(lx - geom.radiusX * 0.18, ly - geom.radiusX * 0.18, geom.radiusX * 0.45, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    case 'chalk':
    case 'spray':
    case 'fineliner':
    case 'smudge':
    case 'pattern_brush': {
      renderAdvancedBrushDab(
        ctx,
        dab,
        {
          tool: params.tool,
          color: params.color,
          sizePx: params.sizePx,
          opacity: params.opacity,
          strokeSeed: params.strokeSeed,
          dabIndex: params.dabIndex,
          prevX: params.prevX,
          prevY: params.prevY,
          patternTile: params.patternTile,
          sourceLayerCtx: params.sourceLayerCtx,
        },
        originX,
        originY
      );
      return;
    }

    case 'crayon': {
      ctx.save();
      const [r, g, b] = hexToRgba(params.color);
      const heightmap = getPaperHeightmap();
      const rx = geom.radiusX;
      const ry = geom.radiusY;
      ctx.translate(lx, ly);
      ctx.rotate(geom.angleRad);

      // Solid centerline core (`alpha >= 64`) ensures freehand Magic Bucket fills never leak through crayon pores
      ctx.fillStyle = `rgba(${r},${g},${b},0.32)`;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx * 0.56, ry * 0.56, 0, 0, Math.PI * 2);
      ctx.fill();

      const grains = Math.max(8, Math.min(28, Math.round(rx * 0.95)));
      for (let i = 0; i < grains; i++) {
        const ang = rng.range(0, Math.PI * 2);
        const radFrac = Math.sqrt(rng.nextFloat());
        const gx = Math.cos(ang) * rx * radFrac;
        const gy = Math.sin(ang) * ry * radFrac;
        const wx = Math.round(dab.x + gx) & 255;
        const wy = Math.round(dab.y + gy) & 255;
        const tooth = heightmap[(wy << 8) | wx];
        if (tooth < geom.toothThreshold) continue;
        const dotR = Math.max(1.1, rx * 0.14 * rng.range(0.6, 1.3));
        const dotA = Math.min(0.92, ((tooth - geom.toothThreshold) / 140) * geom.alpha);
        ctx.fillStyle = `rgba(${r},${g},${b},${dotA.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(gx, gy, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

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
