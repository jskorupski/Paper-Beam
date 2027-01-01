import { createPrng, deriveSeed, hexToRgba } from '../core/prng';

export const MARKER_CHISEL_RAD = -0.610865; // -35 deg chisel nib
export const WATERCOLOR_SPRITE_DIM = 128;
export const WATERCOLOR_SPRITE_HALF = WATERCOLOR_SPRITE_DIM * 0.5;
export const WATERCOLOR_SPRITE_VARIANTS = 4;
export const WATERCOLOR_ROT_STEPS = 7;
const WATERCOLOR_TOTAL_SLOTS = WATERCOLOR_SPRITE_VARIANTS * WATERCOLOR_ROT_STEPS;
const WATERCOLOR_ROT_STEP_RAD = 0.897598;

export const MARKER_SPRITE_W = 136;
export const MARKER_SPRITE_H = 114;
export const MARKER_NIB_W0 = 126;
const MARKER_NIB_H0 = 43.2;
const MARKER_NIB_R0 = 15;

let eraserMaskCanvas: HTMLCanvasElement | null = null;
let softEraserMaskCanvas: HTMLCanvasElement | null = null;
const watercolorBaseMasks: Array<HTMLCanvasElement | null> = [];
const watercolorRotMasks: Array<HTMLCanvasElement | null> = [];
const watercolorTintedSprites = new Map<string, Array<HTMLCanvasElement | null>>();
let lastWcKey = '';
let lastWcSprites: Array<HTMLCanvasElement | null> | null = null;

let markerNibMask: HTMLCanvasElement | null = null;
const markerTintedSprites = new Map<string, HTMLCanvasElement>();
let lastMarkerKey = '';
let lastMarkerSprite: HTMLCanvasElement | null = null;

export function drawRoundedRectNib(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  corner: number
): void {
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

export function getMarkerNibSprite(color: string): HTMLCanvasElement | null {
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

export function getWatercolorSprite(
  color: string,
  variantIdx: number,
  rotIdx: number
): HTMLCanvasElement | null {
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

export function getEraserMaskCanvas(soft: boolean): HTMLCanvasElement | null {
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

export function disposeReusableDabScratch(): void {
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
