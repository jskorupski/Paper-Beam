import { BRUSH_SPECS, computeDabGeometryInto, type DabGeometry } from '../core/brush-math';
import { createPrng, deriveSeed, hexToRgba } from '../core/prng';
import type { RegionClipMask } from '../core/region-mask';
import type { SampledDab } from '../core/spline';
import { lerpAxialAngle } from '../core/stylus-telemetry';
import type { BrushEdgeMode, BrushToolId } from '../core/types';
import { getTintedChalkToothPattern } from './paper-textures';
import {
  disposePatternWetCaches,
  getSoftRadialSprite,
  renderPatternBrushDab,
} from './pattern-wet-compositor';
import {
  cloneSmudgeSlotToPreview,
  disposeSmudgeCaches,
  MAX_SMUDGE_RADIUS_PX,
  nextSmudgeRunId,
  renderSmudgeDab,
  resetSmudgeCache,
} from './smudge-brush';

export { cloneSmudgeSlotToPreview, MAX_SMUDGE_RADIUS_PX, nextSmudgeRunId, resetSmudgeCache };

export interface AdvancedDabParams {
  tool: BrushToolId;
  color: string;
  sizePx: number;
  opacity: number;
  brushEdge?: BrushEdgeMode;
  strokeSeed: number;
  dabIndex: number;
  prevX?: number;
  prevY?: number;
  patternTile?: HTMLCanvasElement | null;
  sourceLayerCtx?: CanvasRenderingContext2D;
  clipMask?: RegionClipMask | null;
  wetTileLookup?: (tx: number, ty: number) => HTMLCanvasElement | null;
  maskOutputToClip?: boolean;
  useSmudgePreviewSlot?: boolean;
  smudgeRunId?: number;
  precomputed?: {
    radiusX: number;
    radiusY: number;
    alpha: number;
    angleRad: number;
    rng?: ReturnType<typeof createPrng>;
  };
}

const DEFAULT_ADV_SCRATCH_DIM = 144;
const MAX_ADV_SCRATCH_DIM = 256;
const MAX_SPRAY_TINT_TILES = 8;
const SPRAY_VARIANT_COUNT = 6;
const SPRAY_SPRITE_DIM = 128;

let advScratchCanvas: HTMLCanvasElement | null = null;
let advScratchCtx: CanvasRenderingContext2D | null = null;
const sprayVariants: HTMLCanvasElement[] = [];
const tintedSprayVariants = new Map<string, HTMLCanvasElement[]>();
let lastSprayR = -1;
let lastSprayG = -1;
let lastSprayB = -1;
let lastSprayVariants: HTMLCanvasElement[] | null = null;
const advGeomScratch: DabGeometry = { radiusX: 4, radiusY: 4, angleRad: 0, alpha: 1, toothThreshold: 0 };

export { getSoftRadialSprite };

export function disposeAdvancedBrushCaches(): void {
  for (const c of [advScratchCanvas, ...sprayVariants]) {
    if (c) {
      c.width = 0;
      c.height = 0;
    }
  }
  advScratchCanvas = null;
  advScratchCtx = null;
  sprayVariants.length = 0;
  for (const list of tintedSprayVariants.values()) {
    for (const c of list) {
      c.width = 0;
      c.height = 0;
    }
  }
  tintedSprayVariants.clear();
  lastSprayR = -1;
  lastSprayG = -1;
  lastSprayB = -1;
  lastSprayVariants = null;
  disposeSmudgeCaches();
  disposePatternWetCaches();
}

function getAdvScratch(
  neededDim = DEFAULT_ADV_SCRATCH_DIM
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  const target = neededDim > DEFAULT_ADV_SCRATCH_DIM ? MAX_ADV_SCRATCH_DIM : DEFAULT_ADV_SCRATCH_DIM;
  if (!advScratchCanvas) {
    advScratchCanvas = document.createElement('canvas');
    advScratchCanvas.width = target;
    advScratchCanvas.height = target;
    advScratchCtx = advScratchCanvas.getContext('2d');
  } else if (advScratchCanvas.width < target) {
    advScratchCanvas.width = target;
    advScratchCanvas.height = target;
  }
  if (!advScratchCtx) return null;
  return { canvas: advScratchCanvas, ctx: advScratchCtx };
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

function resolveTangent(
  dab: SampledDab,
  prevX: number | undefined,
  prevY: number | undefined,
  fallback: number
): number {
  if (prevX === undefined || prevY === undefined) return fallback;
  const dx = dab.x - prevX;
  const dy = dab.y - prevY;
  return dx * dx + dy * dy > 0.16 ? Math.atan2(dy, dx) : fallback;
}

function resolveTiltedTangent(
  dab: SampledDab,
  prevX: number | undefined,
  prevY: number | undefined,
  fallback: number
): number {
  const moveAngle = resolveTangent(dab, prevX, prevY, fallback);
  if (dab.t <= 0.35) return moveAngle;
  const tiltBlend = Math.min(1, (dab.t - 0.35) / 0.15);
  return lerpAxialAngle(moveAngle, dab.a, tiltBlend);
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
  rng: ReturnType<typeof createPrng>,
  originX: number,
  originY: number
): void {
  const [r, g, b] = hexToRgba(color);
  const rx = radiusX * 1.4;
  const ry = radiusY * 0.96;
  const lr = Math.round(Math.min(255, r + (250 - r) * 0.14));
  const lg = Math.round(Math.min(255, g + (246 - g) * 0.14));
  const lb = Math.round(Math.min(255, b + (238 - b) * 0.14));

  const tintedMain = getTintedChalkToothPattern(ctx, r, g, b);
  const tintedLight = getTintedChalkToothPattern(ctx, lr, lg, lb);
  if (tintedMain || tintedLight) {
    ctx.save();
    if (originX !== 0 || originY !== 0) {
      ctx.translate(-originX, -originY);
    }
    ctx.globalCompositeOperation = 'source-over';
    if (tintedMain) {
      ctx.fillStyle = tintedMain;
      ctx.globalAlpha = 0.86 * alpha;
      ctx.beginPath();
      ctx.ellipse(dab.x, dab.y, rx * 0.96, ry * 0.92, angleRad, 0, Math.PI * 2);
      ctx.fill();
    }
    if (tintedLight) {
      ctx.fillStyle = tintedLight;
      ctx.globalAlpha = 0.45 * alpha;
      ctx.beginPath();
      ctx.ellipse(dab.x, dab.y, rx * 0.65, ry * 0.45, angleRad, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  } else {
    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(angleRad);
    ctx.fillStyle = `rgba(${r},${g},${b},${(0.78 * alpha).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx * 0.92, ry * 0.88, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Outer powdery dust specks
  ctx.save();
  ctx.translate(lx, ly);
  ctx.rotate(angleRad);
  const dustCount = 8 + (rng.nextU32() % 9);
  ctx.fillStyle = `rgba(${lr},${lg},${lb},1)`;
  ctx.globalAlpha = Math.max(0.12, 0.34 * alpha);
  ctx.beginPath();
  for (let i = 0; i < dustCount; i++) {
    const ang = rng.range(0, Math.PI * 2);
    const dist = rng.range(0.88, 1.45);
    const dx = Math.cos(ang) * rx * dist;
    const dy = Math.sin(ang) * ry * dist;
    const dustR = rng.range(0.55, 1.15);
    ctx.moveTo(dx + dustR, dy);
    ctx.arc(dx, dy, dustR, 0, Math.PI * 2);
  }
  ctx.fill();
  ctx.restore();
}

function getSprayVariants(): HTMLCanvasElement[] {
  if (sprayVariants.length > 0 || typeof document === 'undefined') return sprayVariants;
  for (let v = 0; v < SPRAY_VARIANT_COUNT; v++) {
    const c = document.createElement('canvas');
    c.width = SPRAY_SPRITE_DIM;
    c.height = SPRAY_SPRITE_DIM;
    const ctx = c.getContext('2d');
    if (
      !ctx ||
      typeof ctx.createRadialGradient !== 'function' ||
      typeof ctx.arc !== 'function' ||
      typeof ctx.fill !== 'function'
    ) {
      c.width = 0;
      c.height = 0;
      return sprayVariants;
    }
    const half = SPRAY_SPRITE_DIM * 0.5;
    const spread = half * 0.92;
    const grad = ctx.createRadialGradient(half, half, spread * 0.04, half, half, spread);
    grad.addColorStop(0, 'rgba(255,255,255,0.42)');
    grad.addColorStop(0.28, 'rgba(255,255,255,0.24)');
    grad.addColorStop(0.6, 'rgba(255,255,255,0.08)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(half, half, spread, 0, Math.PI * 2);
    ctx.fill();

    const prng = createPrng(deriveSeed(0x53505259, v + 1));
    const bucketAlphas = [0.34, 0.52, 0.72, 0.9];
    const buckets: number[][] = [[], [], [], []];
    for (let i = 0; i < 68; i++) {
      const ang = prng.range(0, Math.PI * 2);
      const gauss = (prng.nextFloat() + prng.nextFloat() + prng.nextFloat()) / 3;
      const dist = spread * Math.abs(gauss * 2 - 1) * 1.12;
      const dx = half + Math.cos(ang) * dist;
      const dy = half + Math.sin(ang) * dist;
      const dr = i % 11 === 0 ? prng.range(1.6, 2.2) : prng.range(0.75, 1.5);
      const rawA = prng.range(0.18, 0.64);
      const bi = rawA < 0.29 ? 0 : rawA < 0.41 ? 1 : rawA < 0.52 ? 2 : 3;
      buckets[bi].push(dx, dy, dr);
    }
    ctx.fillStyle = '#FFFFFF';
    for (let bi = 0; bi < 4; bi++) {
      const coords = buckets[bi];
      if (coords.length === 0) continue;
      ctx.globalAlpha = bucketAlphas[bi];
      ctx.beginPath();
      for (let j = 0; j < coords.length; j += 3) {
        const dx = coords[j];
        const dy = coords[j + 1];
        const dr = coords[j + 2];
        ctx.moveTo(dx + dr, dy);
        ctx.arc(dx, dy, dr, 0, Math.PI * 2);
      }
      ctx.fill();
    }
    sprayVariants.push(c);
  }
  return sprayVariants;
}

function getTintedSpraySprite(r: number, g: number, b: number, idx: number): HTMLCanvasElement | null {
  if (lastSprayVariants && lastSprayR === r && lastSprayG === g && lastSprayB === b) {
    return lastSprayVariants[idx % lastSprayVariants.length] ?? null;
  }
  const colorKey = `${r},${g},${b}`;
  let variants = tintedSprayVariants.get(colorKey);
  if (variants) {
    tintedSprayVariants.delete(colorKey);
    tintedSprayVariants.set(colorKey, variants);
    lastSprayR = r;
    lastSprayG = g;
    lastSprayB = b;
    lastSprayVariants = variants;
    return variants[idx % variants.length] ?? null;
  }
  const base = getSprayVariants();
  if (base.length === 0 || typeof document === 'undefined') return null;

  if (tintedSprayVariants.size >= MAX_SPRAY_TINT_TILES) {
    const oldest = tintedSprayVariants.keys().next().value;
    if (oldest !== undefined) {
      const oldList = tintedSprayVariants.get(oldest);
      if (oldList) {
        if (lastSprayVariants === oldList) {
          lastSprayR = -1;
          lastSprayG = -1;
          lastSprayB = -1;
          lastSprayVariants = null;
        }
        for (const c of oldList) {
          c.width = 0;
          c.height = 0;
        }
      }
      tintedSprayVariants.delete(oldest);
    }
  }
  variants = [];
  for (const src of base) {
    const c = document.createElement('canvas');
    c.width = SPRAY_SPRITE_DIM;
    c.height = SPRAY_SPRITE_DIM;
    const tctx = c.getContext('2d');
    if (!tctx || typeof tctx.fillRect !== 'function') {
      c.width = 0;
      c.height = 0;
      return null;
    }
    tctx.fillStyle = `rgb(${r},${g},${b})`;
    tctx.fillRect(0, 0, SPRAY_SPRITE_DIM, SPRAY_SPRITE_DIM);
    tctx.globalCompositeOperation = 'destination-in';
    tctx.drawImage(src, 0, 0);
    tctx.globalCompositeOperation = 'source-over';
    variants.push(c);
  }
  tintedSprayVariants.set(colorKey, variants);
  lastSprayR = r;
  lastSprayG = g;
  lastSprayB = b;
  lastSprayVariants = variants;
  return variants[idx % variants.length] ?? null;
}

function renderSprayDab(
  ctx: CanvasRenderingContext2D,
  lx: number,
  ly: number,
  color: string,
  radiusX: number,
  alpha: number,
  rng: ReturnType<typeof createPrng> | undefined,
  strokeSeed: number,
  dabIndex: number,
  isSoftEdge = false
): void {
  const [r, g, b] = hexToRgba(color);
  const spread = Math.max(5, radiusX * (isSoftEdge ? 1.95 : 1.65));
  if (isSoftEdge) {
    const softSprite = typeof ctx.drawImage === 'function' ? getSoftRadialSprite('spray', color) : null;
    if (softSprite) {
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = Math.max(0.01, Math.min(1, 0.46 * alpha));
      ctx.drawImage(softSprite, lx - spread, ly - spread, spread * 2, spread * 2);
      ctx.restore();
      return;
    }
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    const mistGrad = ctx.createRadialGradient(lx, ly, spread * 0.04, lx, ly, spread);
    mistGrad.addColorStop(0, `rgba(${r},${g},${b},${(0.46 * alpha).toFixed(3)})`);
    mistGrad.addColorStop(0.38, `rgba(${r},${g},${b},${(0.24 * alpha).toFixed(3)})`);
    mistGrad.addColorStop(0.7, `rgba(${r},${g},${b},${(0.08 * alpha).toFixed(3)})`);
    mistGrad.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = mistGrad;
    ctx.beginPath();
    ctx.arc(lx, ly, spread, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  const activeRng = rng ?? createPrng(deriveSeed(strokeSeed, dabIndex + 1));
  const spriteIdx = activeRng.nextU32() % SPRAY_VARIANT_COUNT;
  const sprite = typeof ctx.drawImage === 'function' ? getTintedSpraySprite(r, g, b, spriteIdx) : null;

  if (sprite) {
    const rot = activeRng.range(0, Math.PI * 2);
    const drawR = spread * 1.15;
    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(rot);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = Math.max(0.2, Math.min(0.96, alpha));
    ctx.drawImage(sprite, -drawR, -drawR, drawR * 2, drawR * 2);
    ctx.restore();
    return;
  }

  ctx.save();
  const mistGrad = ctx.createRadialGradient(lx, ly, spread * 0.04, lx, ly, spread);
  mistGrad.addColorStop(0, `rgba(${r},${g},${b},${(0.42 * alpha).toFixed(3)})`);
  mistGrad.addColorStop(0.3, `rgba(${r},${g},${b},${(0.22 * alpha).toFixed(3)})`);
  mistGrad.addColorStop(0.6, `rgba(${r},${g},${b},${(0.07 * alpha).toFixed(3)})`);
  mistGrad.addColorStop(1, `rgba(${r},${g},${b},0)`);
  ctx.fillStyle = mistGrad;
  ctx.beginPath();
  ctx.arc(lx, ly, spread, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function renderFinelinerDab(
  ctx: CanvasRenderingContext2D,
  _dab: SampledDab,
  lx: number,
  ly: number,
  color: string,
  radiusX: number,
  alpha: number,
  params: AdvancedDabParams,
  originX: number,
  originY: number
): void {
  const entryTaper = params.dabIndex < 4 ? 0.55 + params.dabIndex * 0.15 : 1;
  const nibR = Math.max(0.75, radiusX * 0.62 * entryTaper);
  if (params.brushEdge === 'soft') {
    const softR = nibR * 1.35;
    const softSprite = typeof ctx.drawImage === 'function' ? getSoftRadialSprite('fineliner', color) : null;
    if (softSprite) {
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = Math.max(0.15, alpha);
      ctx.drawImage(softSprite, lx - softR, ly - softR, softR * 2, softR * 2);
      ctx.restore();
      return;
    }
    const [r, g, b] = hexToRgba(color);
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = Math.max(0.15, alpha);
    const grad = ctx.createRadialGradient(lx, ly, softR * 0.25, lx, ly, softR);
    grad.addColorStop(0, `rgba(${r},${g},${b},1)`);
    grad.addColorStop(0.65, `rgba(${r},${g},${b},0.48)`);
    grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(lx, ly, softR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = Math.max(0.15, alpha);

  const prevX = params.prevX !== undefined ? params.prevX - originX : lx;
  const prevY = params.prevY !== undefined ? params.prevY - originY : ly;
  const segLen = Math.hypot(lx - prevX, ly - prevY);
  if (segLen > 0.35 && segLen < nibR * 12) {
    ctx.strokeStyle = color;
    ctx.lineWidth = nibR * 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(prevX, prevY);
    ctx.lineTo(lx, ly);
    ctx.stroke();
  } else {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(lx, ly, nibR, 0, Math.PI * 2);
    ctx.fill();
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
  const pre = params.precomputed;
  const geom = pre
    ? null
    : computeDabGeometryInto(
        params.tool,
        params.sizePx,
        params.opacity,
        dab.p,
        dab.t,
        dab.a,
        dab.velocityPxPerMs,
        advGeomScratch,
        params.brushEdge
      );
  const rx = pre ? pre.radiusX : (geom?.radiusX ?? 4);
  const ry = pre ? pre.radiusY : (geom?.radiusY ?? 4);
  const alpha = pre ? pre.alpha : (geom?.alpha ?? 1);
  const moveAngle = pre
    ? pre.angleRad
    : params.tool === 'chalk'
      ? resolveTiltedTangent(dab, params.prevX, params.prevY, geom?.angleRad ?? 0)
      : resolveTangent(dab, params.prevX, params.prevY, geom?.angleRad ?? 0);

  switch (params.tool) {
    case 'chalk': {
      const rng = pre?.rng ?? createPrng(deriveSeed(params.strokeSeed, params.dabIndex + 1));
      renderChalkDab(ctx, dab, lx, ly, params.color, rx, ry, moveAngle, alpha, rng, originX, originY);
      return;
    }

    case 'spray':
      renderSprayDab(
        ctx,
        lx,
        ly,
        params.color,
        rx,
        alpha,
        pre?.rng,
        params.strokeSeed,
        params.dabIndex,
        params.brushEdge === 'soft'
      );
      return;

    case 'fineliner':
      renderFinelinerDab(ctx, dab, lx, ly, params.color, rx, alpha, params, originX, originY);
      return;

    case 'smudge':
      renderSmudgeDab(ctx, dab, lx, ly, rx, params, originX, originY, getAdvScratch);
      return;

    case 'pattern_brush':
      renderPatternBrushDab(ctx, dab, lx, ly, params.color, rx, alpha, params.patternTile);
      return;

    default: {
      ctx.save();
      ctx.globalAlpha = BRUSH_SPECS[params.tool].defaultAlpha * params.opacity;
      ctx.fillStyle = params.color;
      ctx.beginPath();
      ctx.arc(lx, ly, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}
