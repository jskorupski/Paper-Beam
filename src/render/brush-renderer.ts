import { BRUSH_SPECS, computeDabGeometry, computeRainbowHue } from '../core/brush-math';
import { createPrng, deriveSeed, hexToRgba, hslToCss } from '../core/prng';
import type { SampledDab } from '../core/spline';
import type { BrushEdgeMode, BrushToolId, RainbowSubMode } from '../core/types';
import { getSoftRadialSprite, renderAdvancedBrushDab } from './advanced-brushes';
import type { RegionClipMask } from './coloring-layer-controller';
import { getPaperHeightmap, getTintedCrayonToothPattern } from './paper-textures';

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

const DEFAULT_SCRATCH_DIM = 128;
const MAX_SCRATCH_DIM = 256;
const MARKER_CHISEL_RAD = -0.610865; // -35 deg chisel nib

let dabScratchCanvas: HTMLCanvasElement | null = null;
let dabScratchCtx: CanvasRenderingContext2D | null = null;
let eraserMaskCanvas: HTMLCanvasElement | null = null;
let softEraserMaskCanvas: HTMLCanvasElement | null = null;
const WATERCOLOR_SPRITE_DIM = 128;
const WATERCOLOR_SPRITE_HALF = WATERCOLOR_SPRITE_DIM * 0.5;
const WATERCOLOR_SPRITE_VARIANTS = 4;
const WATERCOLOR_ROT_STEPS = 7;
const WATERCOLOR_TOTAL_SLOTS = WATERCOLOR_SPRITE_VARIANTS * WATERCOLOR_ROT_STEPS;
const WATERCOLOR_ROT_STEP_RAD = 0.897598;
const watercolorBaseMasks: Array<HTMLCanvasElement | null> = [];
const watercolorRotMasks: Array<HTMLCanvasElement | null> = [];
const watercolorTintedSprites = new Map<string, Array<HTMLCanvasElement | null>>();
let lastWcKey = '';
let lastWcSprites: Array<HTMLCanvasElement | null> | null = null;

const MARKER_SPRITE_W = 136;
const MARKER_SPRITE_H = 114;
const MARKER_NIB_W0 = 126;
const MARKER_NIB_H0 = 43.2;
const MARKER_NIB_R0 = 15;
let markerNibMask: HTMLCanvasElement | null = null;
const markerTintedSprites = new Map<string, HTMLCanvasElement>();
let lastMarkerKey = '';
let lastMarkerSprite: HTMLCanvasElement | null = null;

function sampleDabFloat(strokeSeed: number, dabIndex: number): number {
  const state = (deriveSeed(strokeSeed, dabIndex + 1) + 0x6d2b79f5) >>> 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function getMarkerNibSprite(color: string): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!markerNibMask) {
    const c = document.createElement('canvas');
    c.width = MARKER_SPRITE_W;
    c.height = MARKER_SPRITE_H;
    const mCtx = c.getContext('2d');
    if (!mCtx || typeof mCtx.fill !== 'function') return null;
    mCtx.fillStyle = '#FFFFFF';
    mCtx.translate(MARKER_SPRITE_W * 0.5, MARKER_SPRITE_H * 0.5);
    mCtx.rotate(MARKER_CHISEL_RAD);
    drawRoundedRectNib(mCtx, MARKER_NIB_W0, MARKER_NIB_H0, MARKER_NIB_R0);
    markerNibMask = c;
  }
  const key = color.toUpperCase();
  if (key === lastMarkerKey && lastMarkerSprite) {
    return lastMarkerSprite;
  }
  const cached = markerTintedSprites.get(key);
  if (cached) {
    markerTintedSprites.delete(key);
    markerTintedSprites.set(key, cached);
    lastMarkerKey = key;
    lastMarkerSprite = cached;
    return cached;
  }
  const [r, g, b] = hexToRgba(color);
  const c = document.createElement('canvas');
  c.width = MARKER_SPRITE_W;
  c.height = MARKER_SPRITE_H;
  const tCtx = c.getContext('2d');
  if (!tCtx || typeof tCtx.fillRect !== 'function') {
    c.width = 0;
    c.height = 0;
    return null;
  }
  tCtx.fillStyle = `rgb(${r},${g},${b})`;
  tCtx.fillRect(0, 0, MARKER_SPRITE_W, MARKER_SPRITE_H);
  tCtx.globalCompositeOperation = 'destination-in';
  tCtx.drawImage(markerNibMask, 0, 0);
  if (markerTintedSprites.size >= 8) {
    const oldest = markerTintedSprites.keys().next().value;
    if (oldest) {
      const drop = markerTintedSprites.get(oldest);
      if (drop) {
        if (lastMarkerSprite === drop) {
          lastMarkerKey = '';
          lastMarkerSprite = null;
        }
        drop.width = 0;
        drop.height = 0;
      }
      markerTintedSprites.delete(oldest);
    }
  }
  markerTintedSprites.set(key, c);
  lastMarkerKey = key;
  lastMarkerSprite = c;
  return c;
}

function getOrBuildWatercolorBaseMask(variantIdx: number): HTMLCanvasElement | null {
  const existing = watercolorBaseMasks[variantIdx];
  if (existing) return existing;
  const base = document.createElement('canvas');
  base.width = WATERCOLOR_SPRITE_DIM;
  base.height = WATERCOLOR_SPRITE_DIM;
  const mCtx = base.getContext('2d');
  if (!mCtx || typeof mCtx.createRadialGradient !== 'function') {
    base.width = 0;
    base.height = 0;
    return null;
  }
  const baseR = 54;
  const grad = mCtx.createRadialGradient(
    WATERCOLOR_SPRITE_HALF,
    WATERCOLOR_SPRITE_HALF,
    baseR * 0.1,
    WATERCOLOR_SPRITE_HALF,
    WATERCOLOR_SPRITE_HALF,
    baseR * 1.06
  );
  grad.addColorStop(0, 'rgba(255,255,255,0.84)');
  grad.addColorStop(0.78, 'rgba(255,255,255,0.86)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  mCtx.fillStyle = grad;
  mCtx.beginPath();
  const lobeRng = createPrng(deriveSeed(0x57434d, variantIdx + 1));
  for (let i = 0; i < 12; i++) {
    const ang = (i * Math.PI * 2) / 12;
    const lobe = baseR * (0.9 + lobeRng.nextFloat() * 0.18);
    const px = WATERCOLOR_SPRITE_HALF + Math.cos(ang) * lobe;
    const py = WATERCOLOR_SPRITE_HALF + Math.sin(ang) * lobe;
    if (i === 0) mCtx.moveTo(px, py);
    else mCtx.lineTo(px, py);
  }
  mCtx.closePath();
  mCtx.fill();
  watercolorBaseMasks[variantIdx] = base;
  return base;
}

function getOrBuildWatercolorRotMask(variantIdx: number, rotIdx: number): HTMLCanvasElement | null {
  const slotIdx = variantIdx * WATERCOLOR_ROT_STEPS + rotIdx;
  const existing = watercolorRotMasks[slotIdx];
  if (existing) return existing;
  const base = getOrBuildWatercolorBaseMask(variantIdx);
  if (!base) return null;
  if (rotIdx === 0) {
    watercolorRotMasks[slotIdx] = base;
    return base;
  }
  const rc = document.createElement('canvas');
  rc.width = WATERCOLOR_SPRITE_DIM;
  rc.height = WATERCOLOR_SPRITE_DIM;
  const rCtx = rc.getContext('2d');
  if (!rCtx) {
    rc.width = 0;
    rc.height = 0;
    watercolorRotMasks[slotIdx] = base;
    return base;
  }
  rCtx.translate(WATERCOLOR_SPRITE_HALF, WATERCOLOR_SPRITE_HALF);
  rCtx.rotate(rotIdx * WATERCOLOR_ROT_STEP_RAD);
  rCtx.drawImage(base, -WATERCOLOR_SPRITE_HALF, -WATERCOLOR_SPRITE_HALF);
  watercolorRotMasks[slotIdx] = rc;
  return rc;
}

function getWatercolorSprite(color: string, variantIdx: number, rotIdx: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const key = color.toUpperCase();
  let slots: Array<HTMLCanvasElement | null> | undefined;
  if (key === lastWcKey && lastWcSprites) {
    slots = lastWcSprites;
  } else {
    slots = watercolorTintedSprites.get(key);
    if (slots) {
      watercolorTintedSprites.delete(key);
      watercolorTintedSprites.set(key, slots);
      lastWcKey = key;
      lastWcSprites = slots;
    }
  }
  const slotIdx = variantIdx * WATERCOLOR_ROT_STEPS + rotIdx;
  const cachedSprite = slots?.[slotIdx];
  if (cachedSprite) return cachedSprite;

  const mask = getOrBuildWatercolorRotMask(variantIdx, rotIdx);
  if (!mask) return null;
  if (!slots) {
    if (watercolorTintedSprites.size >= 2) {
      const oldest = watercolorTintedSprites.keys().next().value;
      if (oldest) {
        const drop = watercolorTintedSprites.get(oldest);
        if (drop) {
          if (lastWcSprites === drop) {
            lastWcKey = '';
            lastWcSprites = null;
          }
          for (const c of drop) {
            if (c) {
              c.width = 0;
              c.height = 0;
            }
          }
        }
        watercolorTintedSprites.delete(oldest);
      }
    }
    slots = new Array<HTMLCanvasElement | null>(WATERCOLOR_TOTAL_SLOTS).fill(null);
    watercolorTintedSprites.set(key, slots);
    lastWcKey = key;
    lastWcSprites = slots;
  }
  const [r, g, b] = hexToRgba(color);
  const c = document.createElement('canvas');
  c.width = WATERCOLOR_SPRITE_DIM;
  c.height = WATERCOLOR_SPRITE_DIM;
  const tCtx = c.getContext('2d');
  if (!tCtx) {
    c.width = 0;
    c.height = 0;
    return null;
  }
  tCtx.fillStyle = `rgb(${r},${g},${b})`;
  tCtx.fillRect(0, 0, WATERCOLOR_SPRITE_DIM, WATERCOLOR_SPRITE_DIM);
  tCtx.globalCompositeOperation = 'destination-in';
  tCtx.drawImage(mask, 0, 0);
  slots[slotIdx] = c;
  return c;
}

function getEraserMaskCanvas(soft: boolean): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (soft ? softEraserMaskCanvas : eraserMaskCanvas) {
    return soft ? softEraserMaskCanvas : eraserMaskCanvas;
  }
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (!ctx || typeof ctx.fillRect !== 'function' || typeof ctx.createRadialGradient !== 'function') {
    return null;
  }
  const grad = ctx.createRadialGradient(64, 64, 64 * (soft ? 0.16 : 0.72), 64, 64, 64);
  grad.addColorStop(0, 'rgba(0,0,0,1)');
  if (soft) grad.addColorStop(0.55, 'rgba(0,0,0,0.45)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  if (soft) softEraserMaskCanvas = c;
  else eraserMaskCanvas = c;
  return c;
}

export function getReusableDabScratch(
  neededDim: number
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  const targetDim = neededDim > DEFAULT_SCRATCH_DIM ? MAX_SCRATCH_DIM : DEFAULT_SCRATCH_DIM;
  if (!dabScratchCanvas) {
    dabScratchCanvas = document.createElement('canvas');
    dabScratchCanvas.width = targetDim;
    dabScratchCanvas.height = targetDim;
    dabScratchCtx = dabScratchCanvas.getContext('2d');
  } else if (dabScratchCanvas.width < targetDim) {
    dabScratchCanvas.width = targetDim;
    dabScratchCanvas.height = targetDim;
  }
  if (!dabScratchCtx) return null;
  return { canvas: dabScratchCanvas, ctx: dabScratchCtx };
}

export function disposeReusableDabScratch(): void {
  if (dabScratchCanvas) {
    dabScratchCanvas.width = 0;
    dabScratchCanvas.height = 0;
  }
  dabScratchCanvas = null;
  dabScratchCtx = null;
  if (eraserMaskCanvas) {
    eraserMaskCanvas.width = 0;
    eraserMaskCanvas.height = 0;
  }
  eraserMaskCanvas = null;
  if (softEraserMaskCanvas) {
    softEraserMaskCanvas.width = 0;
    softEraserMaskCanvas.height = 0;
  }
  softEraserMaskCanvas = null;
  for (const c of watercolorRotMasks) {
    if (c) {
      c.width = 0;
      c.height = 0;
    }
  }
  watercolorRotMasks.length = 0;
  for (const c of watercolorBaseMasks) {
    if (c) {
      c.width = 0;
      c.height = 0;
    }
  }
  watercolorBaseMasks.length = 0;
  for (const list of watercolorTintedSprites.values()) {
    for (const c of list) {
      if (c) {
        c.width = 0;
        c.height = 0;
      }
    }
  }
  watercolorTintedSprites.clear();
  lastWcKey = '';
  lastWcSprites = null;
  if (markerNibMask) {
    markerNibMask.width = 0;
    markerNibMask.height = 0;
  }
  markerNibMask = null;
  for (const c of markerTintedSprites.values()) {
    c.width = 0;
    c.height = 0;
  }
  markerTintedSprites.clear();
  lastMarkerKey = '';
  lastMarkerSprite = null;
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

function drawRoundedRectNib(ctx: CanvasRenderingContext2D, w: number, h: number, corner: number): void {
  const x = -w * 0.5;
  const y = -h * 0.5;
  const r = Math.min(corner, w * 0.5, h * 0.5);
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }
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

  switch (params.tool) {
    case 'eraser': {
      const isSoft = params.brushEdge === 'soft';
      ctx.save();
      ctx.globalCompositeOperation = params.eraseAsMask ? 'source-over' : 'destination-out';
      ctx.globalAlpha = 1;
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
      const sprite = typeof ctx.drawImage === 'function' ? getMarkerNibSprite(params.color) : null;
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
      ctx.rotate(MARKER_CHISEL_RAD);
      ctx.fillStyle = params.color;
      drawRoundedRectNib(ctx, nibW, nibH, Math.max(1.2, geom.radiusX * 0.25));
      ctx.restore();
      return;
    }

    case 'watercolor': {
      const baseR = geom.radiusX * (0.92 + sampleDabFloat(params.strokeSeed, params.dabIndex) * 0.2);
      if (params.brushEdge === 'soft') {
        const softR = baseR * 1.15;
        const softSprite =
          typeof ctx.drawImage === 'function' ? getSoftRadialSprite('watercolor', params.color) : null;
        if (softSprite) {
          ctx.save();
          ctx.globalCompositeOperation = 'source-over';
          ctx.drawImage(softSprite, lx - softR, ly - softR, softR * 2, softR * 2);
          ctx.restore();
          return;
        }
        const [r, g, b] = hexToRgba(params.color);
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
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
        if (ctx.globalAlpha !== 1) ctx.globalAlpha = 1;
        ctx.drawImage(sprite, lx - halfDraw, ly - halfDraw, halfDraw * 2, halfDraw * 2);
        return;
      }
      const rng = createPrng(deriveSeed(params.strokeSeed, params.dabIndex + 1));
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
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
      const alphaScale = Math.max(0.08, Math.min(1, params.opacity));
      if (sub === 'glitter') {
        ctx.save();
        const [cr, cg, cb] = hexToRgba(params.color);
        ctx.fillStyle = `rgba(${cr},${cg},${cb},${(0.16 * alphaScale).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(lx, ly, geom.radiusX * 0.65, 0, Math.PI * 2);
        ctx.fill();

        const count = 4 + (rng.nextU32() % 3);
        const hueBase = computeRainbowHue(params.slotIndex, dab.arcDist, params.strokeSeed);
        for (let i = 0; i < count; i++) {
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
      const rng = createPrng(deriveSeed(params.strokeSeed, params.dabIndex + 1));
      const moveAngle = resolveMoveAngle(dab, params.prevX, params.prevY, geom.angleRad);
      renderAdvancedBrushDab(
        ctx,
        dab,
        {
          tool: params.tool,
          color: params.color,
          sizePx: params.sizePx,
          opacity: params.opacity,
          brushEdge: params.brushEdge,
          strokeSeed: params.strokeSeed,
          dabIndex: params.dabIndex,
          prevX: params.prevX,
          prevY: params.prevY,
          patternTile: params.patternTile,
          sourceLayerCtx: params.sourceLayerCtx,
          clipMask: params.clipMask,
          wetTileLookup: params.wetTileLookup,
          maskOutputToClip: params.maskOutputToClip,
          useSmudgePreviewSlot: params.useSmudgePreviewSlot,
          smudgeRunId: params.smudgeRunId,
          precomputed: {
            radiusX: geom.radiusX,
            radiusY: geom.radiusY,
            alpha: geom.alpha,
            angleRad: moveAngle,
            rng,
          },
        },
        originX,
        originY
      );
      return;
    }

    case 'crayon': {
      const rng = createPrng(deriveSeed(params.strokeSeed, params.dabIndex + 1));
      const moveAngle = resolveMoveAngle(dab, params.prevX, params.prevY, geom.angleRad);
      const rx = geom.radiusX * 1.1;
      const ry = geom.radiusY * 0.88;
      const [r, g, b] = hexToRgba(params.color);
      const tintedPattern = getTintedCrayonToothPattern(ctx, r, g, b);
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

      // Thin interior core keeps freehand closed shapes sealed for Magic Bucket (`alpha >= 64` combined)
      ctx.globalAlpha = 1;
      ctx.fillStyle = `rgba(${r},${g},${b},${Math.max(0.32, 0.36 * geom.alpha).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(dab.x, dab.y, rx * 0.38, ry * 0.38, moveAngle, 0, Math.PI * 2);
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
