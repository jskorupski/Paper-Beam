import { BRUSH_SPECS, computeDabGeometryInto, computeRainbowHue, type DabGeometry } from '../core/brush-math';
import { createPrng, deriveSeed, hexToRgba, hslToCss } from '../core/prng';
import type { RegionClipMask } from '../core/region-mask';
import type { SampledDab } from '../core/spline';
import { lerpAxialAngle, resolveMarkerChiselAngle } from '../core/stylus-telemetry';
import type { BrushEdgeMode, BrushToolId, RainbowSubMode } from '../core/types';
import { type AdvancedDabParams, getSoftRadialSprite, renderAdvancedBrushDab } from './advanced-brushes';
import {
  disposeReusableDabScratch,
  drawRoundedRectNib,
  getEraserMaskCanvas,
  getMarkerNibSprite,
  getWatercolorSprite,
  MARKER_NIB_W0,
  MARKER_SPRITE_H,
  MARKER_SPRITE_W,
  WATERCOLOR_ROT_STEPS,
  WATERCOLOR_SPRITE_HALF,
  WATERCOLOR_SPRITE_VARIANTS,
} from './brush-sprite-cache';
import { getPaperHeightmap, getTintedCrayonToothPattern } from './paper-textures';

export { disposeReusableDabScratch };

export interface DabRenderParams {
  tool: BrushToolId;
  subMode?: RainbowSubMode;
  color: string;
  sizePx: number;
  opacity: number;
  brushEdge?: BrushEdgeMode;
  slotIndex: number;
  strokeSeed: number;
  dabIndex: number;
  prevX?: number;
  prevY?: number;
  patternTile?: HTMLCanvasElement | null;
  eraseAsMask?: boolean;
  sourceLayerCtx?: CanvasRenderingContext2D;
  clipMask?: RegionClipMask | null;
  wetTileLookup?: (tx: number, ty: number) => HTMLCanvasElement | null;
  maskOutputToClip?: boolean;
  useSmudgePreviewSlot?: boolean;
  smudgeRunId?: number;
}

function sampleDabFloat(strokeSeed: number, dabIndex: number): number {
  const state = (deriveSeed(strokeSeed, dabIndex + 1) + 0x6d2b79f5) >>> 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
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

function drawHexSequin(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, rot: number): void {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const ang = rot + (i * Math.PI) / 3;
    const px = cx + Math.cos(ang) * r;
    const py = cy + Math.sin(ang) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

function resolveMoveAngle(
  dab: SampledDab,
  prevX: number | undefined,
  prevY: number | undefined,
  fallbackAngle: number
): number {
  if (prevX === undefined || prevY === undefined) return fallbackAngle;
  const dx = dab.x - prevX;
  const dy = dab.y - prevY;
  return dx * dx + dy * dy > 0.16 ? Math.atan2(dy, dx) : fallbackAngle;
}

function resolveTiltedStrokeAngle(
  dab: SampledDab,
  prevX: number | undefined,
  prevY: number | undefined,
  fallbackAngle: number
): number {
  const moveAngle = resolveMoveAngle(dab, prevX, prevY, fallbackAngle);
  if (dab.t <= 0.35) return moveAngle;
  const tiltBlend = Math.min(1, (dab.t - 0.35) / 0.15);
  return lerpAxialAngle(moveAngle, dab.a, tiltBlend);
}

function renderCrayonDabDirect(
  ctx: CanvasRenderingContext2D,
  dab: SampledDab,
  lx: number,
  ly: number,
  color: string,
  rx: number,
  ry: number,
  angle: number,
  alpha: number,
  toothThreshold: number,
  rng: ReturnType<typeof createPrng>
): void {
  const [r, g, b] = hexToRgba(color);
  const heightmap = getPaperHeightmap();
  ctx.save();
  ctx.translate(lx, ly);
  ctx.rotate(angle);
  ctx.fillStyle = `rgba(${r},${g},${b},${(0.34 * alpha).toFixed(3)})`;
  ctx.beginPath();
  ctx.ellipse(0, 0, rx * 0.4, ry * 0.4, 0, 0, Math.PI * 2);
  ctx.fill();

  const grains = Math.max(10, Math.min(24, Math.round(rx * 0.9)));
  for (let i = 0; i < grains; i++) {
    const ang = rng.range(0, Math.PI * 2);
    const radFrac = Math.sqrt(rng.nextFloat());
    const gx = Math.cos(ang) * rx * radFrac;
    const gy = Math.sin(ang) * ry * radFrac;
    const tooth = heightmap[((Math.round(dab.y + gy) & 255) << 8) | (Math.round(dab.x + gx) & 255)];
    if (tooth < toothThreshold) continue;
    const dotR = Math.max(1.0, rx * 0.14 * rng.range(0.55, 1.25));
    const dotA = Math.min(0.92, ((tooth - toothThreshold) / 135) * alpha);
    ctx.fillStyle = `rgba(${r},${g},${b},${dotA.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(gx, gy, dotR, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

const dabGeomScratch: DabGeometry = {
  radiusX: 4,
  radiusY: 4,
  angleRad: 0,
  alpha: 1,
  toothThreshold: 60,
};
const advPrecomputedScratch: NonNullable<AdvancedDabParams['precomputed']> = {
  radiusX: 4,
  radiusY: 4,
  alpha: 1,
  angleRad: 0,
  rng: undefined,
};
const advParamsScratch: AdvancedDabParams = {
  tool: 'chalk',
  color: '#000000',
  sizePx: 20,
  opacity: 1,
  strokeSeed: 0,
  dabIndex: 0,
  precomputed: advPrecomputedScratch,
};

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
  const geom = computeDabGeometryInto(
    params.tool,
    params.sizePx,
    params.opacity,
    dab.p,
    dab.t,
    dab.a,
    dab.velocityPxPerMs,
    dabGeomScratch,
    params.brushEdge
  );

  switch (params.tool) {
    case 'eraser': {
      const isSoft = params.brushEdge === 'soft';
      const effP = dab.p > 0 ? dab.p : 0.5;
      const maskAlpha = isSoft && effP < 0.5 ? Math.max(0.65, Math.min(1, 0.65 + 0.7 * effP)) : 1;
      ctx.save();
      ctx.globalCompositeOperation = params.eraseAsMask ? 'source-over' : 'destination-out';
      ctx.globalAlpha = maskAlpha;
      const mask = getEraserMaskCanvas(isSoft);
      const r = geom.radiusX;
      if (mask) {
        ctx.drawImage(mask, lx - r, ly - r, r * 2, r * 2);
      } else {
        const grad = ctx.createRadialGradient(lx, ly, r * (isSoft ? 0.16 : 0.72), lx, ly, r);
        grad.addColorStop(0, 'rgba(0,0,0,1)');
        if (isSoft) grad.addColorStop(0.55, 'rgba(0,0,0,0.45)');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(lx, ly, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    case 'marker': {
      if (params.brushEdge === 'soft') {
        const rx = geom.radiusX * 1.12;
        const softSprite =
          typeof ctx.drawImage === 'function' ? getSoftRadialSprite('marker', params.color) : null;
        if (softSprite) {
          ctx.save();
          ctx.globalCompositeOperation = 'source-over';
          ctx.drawImage(softSprite, lx - rx, ly - rx, rx * 2, rx * 2);
          ctx.restore();
          return;
        }
        const [r, g, b] = hexToRgba(params.color);
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        const grad = ctx.createRadialGradient(lx, ly, rx * 0.18, lx, ly, rx);
        grad.addColorStop(0, `rgba(${r},${g},${b},1)`);
        grad.addColorStop(0.62, `rgba(${r},${g},${b},0.62)`);
        grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(lx, ly, rx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        return;
      }
      const nibW = geom.radiusX * 2.1;
      const chisel = resolveMarkerChiselAngle(dab.t, dab.a);
      const sprite =
        chisel.useDefaultSprite && typeof ctx.drawImage === 'function'
          ? getMarkerNibSprite(params.color)
          : null;
      if (sprite && geom.radiusX >= 3.34) {
        const scale = nibW / MARKER_NIB_W0;
        const drawW = MARKER_SPRITE_W * scale;
        const drawH = MARKER_SPRITE_H * scale;
        if (ctx.globalCompositeOperation !== 'source-over') ctx.globalCompositeOperation = 'source-over';
        if (ctx.globalAlpha !== 1) ctx.globalAlpha = 1;
        ctx.drawImage(sprite, lx - drawW * 0.5, ly - drawH * 0.5, drawW, drawH);
        return;
      }
      const nibH = Math.max(2.4, geom.radiusX * 0.72);
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.translate(lx, ly);
      ctx.rotate(chisel.angleRad);
      ctx.fillStyle = params.color;
      drawRoundedRectNib(ctx, nibW, nibH, Math.max(1.2, geom.radiusX * 0.25));
      ctx.restore();
      return;
    }

    case 'watercolor': {
      const baseR = geom.radiusX * (0.92 + sampleDabFloat(params.strokeSeed, params.dabIndex) * 0.2);
      const effP = dab.p > 0 ? dab.p : 0.5;
      const dabAlpha = effP < 0.5 ? Math.max(0.6, Math.min(1, 0.6 + 0.8 * effP)) : 1;
      if (params.brushEdge === 'soft') {
        const softR = baseR * 1.15;
        const softSprite =
          typeof ctx.drawImage === 'function' ? getSoftRadialSprite('watercolor', params.color) : null;
        if (softSprite) {
          ctx.save();
          ctx.globalCompositeOperation = 'source-over';
          if (dabAlpha < 1) ctx.globalAlpha = dabAlpha;
          ctx.drawImage(softSprite, lx - softR, ly - softR, softR * 2, softR * 2);
          ctx.restore();
          return;
        }
        const [r, g, b] = hexToRgba(params.color);
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        if (dabAlpha < 1) ctx.globalAlpha = dabAlpha;
        const grad = ctx.createRadialGradient(lx, ly, softR * 0.08, lx, ly, softR);
        grad.addColorStop(0, `rgba(${r},${g},${b},0.92)`);
        grad.addColorStop(0.55, `rgba(${r},${g},${b},0.55)`);
        grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(lx, ly, softR, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        return;
      }
      const variantIdx = params.dabIndex % WATERCOLOR_SPRITE_VARIANTS;
      const rotIdx = params.dabIndex % WATERCOLOR_ROT_STEPS;
      const sprite =
        typeof ctx.drawImage === 'function' ? getWatercolorSprite(params.color, variantIdx, rotIdx) : null;
      if (sprite) {
        const halfDraw = (baseR * WATERCOLOR_SPRITE_HALF) / 54;
        if (ctx.globalCompositeOperation !== 'source-over') ctx.globalCompositeOperation = 'source-over';
        if (ctx.globalAlpha !== dabAlpha) ctx.globalAlpha = dabAlpha;
        ctx.drawImage(sprite, lx - halfDraw, ly - halfDraw, halfDraw * 2, halfDraw * 2);
        if (dabAlpha !== 1) ctx.globalAlpha = 1;
        return;
      }
      const rng = createPrng(deriveSeed(params.strokeSeed, params.dabIndex + 1));
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      if (dabAlpha < 1) ctx.globalAlpha = dabAlpha;
      const [r, g, b] = hexToRgba(params.color);
      const grad = ctx.createRadialGradient(lx, ly, baseR * 0.1, lx, ly, baseR * 1.06);
      grad.addColorStop(0, `rgba(${r},${g},${b},0.84)`);
      grad.addColorStop(0.78, `rgba(${r},${g},${b},0.86)`);
      grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      for (let i = 0; i < 12; i++) {
        const ang = (i * Math.PI * 2) / 12;
        const lobe = baseR * (0.9 + rng.nextFloat() * 0.18);
        const px = lx + Math.cos(ang) * lobe;
        const py = ly + Math.sin(ang) * lobe;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      return;
    }

    case 'rainbow_glitter': {
      const rng = createPrng(deriveSeed(params.strokeSeed, params.dabIndex + 1));
      const moveAngle = resolveMoveAngle(dab, params.prevX, params.prevY, geom.angleRad);
      const sub = params.subMode ?? 'rainbow';
      const effP = dab.p > 0 ? dab.p : 0.5;
      const pressureAlphaMul = effP < 0.5 ? Math.max(0.75, 0.75 + 0.5 * effP) : 1;
      const alphaScale = Math.max(0.08, Math.min(1, params.opacity * pressureAlphaMul));
      if (sub === 'glitter') {
        ctx.save();
        const [cr, cg, cb] = hexToRgba(params.color);
        ctx.fillStyle = `rgba(${cr},${cg},${cb},${(0.16 * alphaScale).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(lx, ly, geom.radiusX * 0.65, 0, Math.PI * 2);
        ctx.fill();

        const baseCount = 4 + (rng.nextU32() % 3);
        const hueBase = computeRainbowHue(params.slotIndex, dab.arcDist, params.strokeSeed);
        const stampGlitterParticle = (i: number): void => {
          const ang = rng.range(0, Math.PI * 2);
          const dist = rng.range(0, geom.radiusX * 1.3);
          const sx = lx + Math.cos(ang) * dist;
          const sy = ly + Math.sin(ang) * dist;
          const sr = rng.range(Math.max(2.2, geom.radiusX * 0.14), Math.max(4.8, geom.radiusX * 0.42));
          ctx.fillStyle =
            i % 3 === 0
              ? `rgba(255,253,245,${alphaScale.toFixed(3)})`
              : hslToCss(hueBase + rng.range(-30, 30), 95, 64, 0.96 * alphaScale);
          if (i % 3 === 1) {
            drawHexSequin(ctx, sx, sy, sr * 0.78, rng.range(0, Math.PI));
          } else {
            drawFourPointStar(ctx, sx, sy, sr, rng.range(0, Math.PI));
          }
        };
        for (let i = 0; i < baseCount; i++) {
          stampGlitterParticle(i);
        }
        // P2-1: append bonus high-pressure glitter strictly AFTER baseCount loop (`extra = 0` at `p <= 0.55`)
        const extraCount = effP > 0.55 ? Math.min(2, Math.round(((effP - 0.55) / 0.45) * 2)) : 0;
        for (let e = 0; e < extraCount; e++) {
          stampGlitterParticle(baseCount + e);
        }
        ctx.restore();
        return;
      }

      ctx.save();
      const hue = computeRainbowHue(params.slotIndex, dab.arcDist, params.strokeSeed);
      const perpX = -Math.sin(moveAngle);
      const perpY = Math.cos(moveAngle);
      const strands = 5;
      for (let s = 0; s < strands; s++) {
        const norm = s / (strands - 1) - 0.5; // -0.5 .. +0.5
        const off = norm * geom.radiusX * 1.35;
        const strandR = geom.radiusX * rng.range(0.32, 0.48);
        const strandHue = (hue + norm * 34 + 360) % 360;
        ctx.fillStyle = hslToCss(strandHue, 92, 54, 0.94 * alphaScale);
        ctx.beginPath();
        ctx.arc(lx + perpX * off, ly + perpY * off, strandR, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = hslToCss(hue, 98, 76, 0.48 * alphaScale);
      ctx.beginPath();
      ctx.arc(lx - geom.radiusX * 0.18, ly - geom.radiusX * 0.18, geom.radiusX * 0.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    case 'chalk':
    case 'spray':
    case 'fineliner':
    case 'smudge':
    case 'pattern_brush': {
      const moveAngle =
        params.tool === 'chalk'
          ? resolveTiltedStrokeAngle(dab, params.prevX, params.prevY, geom.angleRad)
          : resolveMoveAngle(dab, params.prevX, params.prevY, geom.angleRad);
      advPrecomputedScratch.radiusX = geom.radiusX;
      advPrecomputedScratch.radiusY = geom.radiusY;
      advPrecomputedScratch.alpha = geom.alpha;
      advPrecomputedScratch.angleRad = moveAngle;
      advPrecomputedScratch.rng = undefined;
      advParamsScratch.tool = params.tool;
      advParamsScratch.color = params.color;
      advParamsScratch.sizePx = params.sizePx;
      advParamsScratch.opacity = params.opacity;
      advParamsScratch.brushEdge = params.brushEdge;
      advParamsScratch.strokeSeed = params.strokeSeed;
      advParamsScratch.dabIndex = params.dabIndex;
      advParamsScratch.prevX = params.prevX;
      advParamsScratch.prevY = params.prevY;
      advParamsScratch.patternTile = params.patternTile;
      advParamsScratch.sourceLayerCtx = params.sourceLayerCtx;
      advParamsScratch.clipMask = params.clipMask;
      advParamsScratch.wetTileLookup = params.wetTileLookup;
      advParamsScratch.maskOutputToClip = params.maskOutputToClip;
      advParamsScratch.useSmudgePreviewSlot = params.useSmudgePreviewSlot;
      advParamsScratch.smudgeRunId = params.smudgeRunId;
      renderAdvancedBrushDab(ctx, dab, advParamsScratch, originX, originY);
      advParamsScratch.patternTile = undefined;
      advParamsScratch.sourceLayerCtx = undefined;
      advParamsScratch.clipMask = undefined;
      advParamsScratch.wetTileLookup = undefined;
      return;
    }

    case 'crayon': {
      const rng = createPrng(deriveSeed(params.strokeSeed, params.dabIndex + 1));
      const moveAngle = resolveTiltedStrokeAngle(dab, params.prevX, params.prevY, geom.angleRad);
      const rx = geom.radiusX * 1.1;
      const ry = geom.radiusY * 0.88;
      const [r, g, b] = hexToRgba(params.color);
      const useLightTooth = geom.toothThreshold >= 95;
      const tintedPattern = getTintedCrayonToothPattern(ctx, r, g, b, useLightTooth ? 'light' : 'normal');
      if (!tintedPattern) {
        renderCrayonDabDirect(
          ctx,
          dab,
          lx,
          ly,
          params.color,
          rx,
          ry,
          moveAngle,
          geom.alpha,
          geom.toothThreshold,
          rng
        );
        return;
      }

      ctx.save();
      if (originX !== 0 || originY !== 0) {
        ctx.translate(-originX, -originY);
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = tintedPattern;
      ctx.globalAlpha = 0.86 * geom.alpha;
      ctx.beginPath();
      ctx.ellipse(dab.x, dab.y, rx, ry, moveAngle, 0, Math.PI * 2);
      ctx.fill();

      // Parallel wax ridges oriented along stroke direction (batched in world space)
      const cosA = Math.cos(moveAngle);
      const sinA = Math.sin(moveAngle);
      const hw = rx * 0.78;
      const ridgeH = Math.max(1.4, ry * 0.24);
      ctx.beginPath();
      for (let s = -1; s <= 1; s++) {
        const yTop = s * ry * 0.42 + rng.range(-0.6, 0.6) - 1.1;
        const yBot = yTop + ridgeH;
        ctx.moveTo(dab.x - hw * cosA - yTop * sinA, dab.y - hw * sinA + yTop * cosA);
        ctx.lineTo(dab.x + hw * cosA - yTop * sinA, dab.y + hw * sinA + yTop * cosA);
        ctx.lineTo(dab.x + hw * cosA - yBot * sinA, dab.y + hw * sinA + yBot * cosA);
        ctx.lineTo(dab.x - hw * cosA - yBot * sinA, dab.y - hw * sinA + yBot * cosA);
        ctx.closePath();
      }
      ctx.globalAlpha = 0.95 * geom.alpha;
      ctx.fill();

      // Thin interior core keeps upright outlines sealed for Magic Bucket (`>= 0.24`, above alpha 48);
      // heavy press fills valleys (`0.38 -> 0.62`), while tilted side rubs taper smoothly toward `0.06`.
      const tiltNorm = dab.t > 0.35 ? Math.min(1, (dab.t - 0.35) / 0.65) : 0;
      let coreScale = 0.38;
      let coreAlpha: number;
      if (geom.toothThreshold === 63 && tiltNorm === 0) {
        coreAlpha = Math.max(0.32, 0.36 * geom.alpha);
      } else {
        let uprightAlpha: number;
        if (geom.toothThreshold < 63) {
          const heavyFrac = Math.min(1, (63 - geom.toothThreshold) / 28);
          coreScale = 0.38 + 0.24 * heavyFrac;
          uprightAlpha = Math.max(0.32, (0.36 + 0.32 * heavyFrac) * geom.alpha);
        } else {
          const lightFrac = Math.min(1, (geom.toothThreshold - 63) / 27);
          const minFloor = 0.32 - 0.08 * lightFrac;
          uprightAlpha = Math.max(minFloor, (0.36 - 0.1 * lightFrac) * geom.alpha);
        }
        coreAlpha = tiltNorm > 0 ? uprightAlpha + (0.06 - uprightAlpha) * tiltNorm : uprightAlpha;
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = `rgba(${r},${g},${b},${coreAlpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(dab.x, dab.y, rx * coreScale, ry * coreScale, moveAngle, 0, Math.PI * 2);
      ctx.fill();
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
