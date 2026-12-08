import {
  STICKER_BORDER_PX,
  STICKER_MAX_OUTPUT_SIZE,
  STICKER_MAX_UPSCALE,
  STICKER_MIN_OPAQUE_PIXELS,
} from './constants';
import type { StickerFinish } from './types';

export const DIE_CUT_BORDER_PX = STICKER_BORDER_PX;
export const STICKER_MAX_DIM = STICKER_MAX_OUTPUT_SIZE;
export const MIN_STICKER_OPAQUE_PX = STICKER_MIN_OPAQUE_PIXELS;

const EDT_INF = 1e8;
const OPAQUE_ALPHA_THRESHOLD = 24;

export interface DieCutOptions {
  borderPx?: number;
  finish: StickerFinish;
  seed?: number;
}

export interface DieCutResult {
  rgba: Uint8ClampedArray;
  opaqueCount: number;
  width: number;
  height: number;
}

export interface StickerTrimBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  opaqueCount: number;
}

/**
 * 1D lower-envelope parabolic distance transform (Felzenszwalb & Huttenlocher 2012).
 */
function edt1d(
  f: Float32Array,
  fOffset: number,
  stride: number,
  n: number,
  d: Float32Array,
  dOffset: number,
  v: Int32Array,
  z: Float32Array
): void {
  let k = -1;
  for (let q = 0; q < n; q++) {
    const fq = f[fOffset + q * stride] ?? EDT_INF;
    if (fq >= EDT_INF) continue;

    let s = Number.NEGATIVE_INFINITY;
    while (k >= 0) {
      const vk = v[k] ?? 0;
      const fvk = f[fOffset + vk * stride] ?? EDT_INF;
      s = (fq + q * q - (fvk + vk * vk)) / (2 * (q - vk));
      if (s <= (z[k] ?? Number.NEGATIVE_INFINITY)) {
        k--;
      } else {
        break;
      }
    }

    if (k < 0) {
      k = 0;
      v[0] = q;
      z[0] = Number.NEGATIVE_INFINITY;
      z[1] = Number.POSITIVE_INFINITY;
    } else {
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = Number.POSITIVE_INFINITY;
    }
  }

  if (k < 0) {
    for (let q = 0; q < n; q++) {
      d[dOffset + q * stride] = EDT_INF;
    }
    return;
  }

  let idx = 0;
  for (let q = 0; q < n; q++) {
    while ((z[idx + 1] ?? Number.POSITIVE_INFINITY) < q) {
      idx++;
    }
    const vIdx = v[idx] ?? 0;
    const dx = q - vIdx;
    d[dOffset + q * stride] = dx * dx + (f[fOffset + vIdx * stride] ?? EDT_INF);
  }
}

let edtRowIn: Float32Array | null = null;
let edtRowOut: Float32Array | null = null;
let edtDistSq: Float32Array | null = null;
let edtV: Int32Array | null = null;
let edtZ: Float32Array | null = null;

/**
 * Computes exact O(W*H) 2-pass Felzenszwalb & Huttenlocher squared Euclidean Distance Field.
 * Any pixel with `alphaMask[i] > 0` is treated as foreground (`distSq = 0`).
 */
export function computeExactSquaredDistanceField(
  alphaMask: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  outBuffer?: Float32Array
): Float32Array {
  const len = width * height;
  if (!edtRowIn || edtRowIn.length < len) edtRowIn = new Float32Array(len);
  if (!edtRowOut || edtRowOut.length < len) edtRowOut = new Float32Array(len);
  const rowInput = edtRowIn;
  const rowOutput = edtRowOut;
  if (!outBuffer && (!edtDistSq || edtDistSq.length < len)) {
    edtDistSq = new Float32Array(len);
  }
  const distSq =
    outBuffer && outBuffer.length >= len
      ? outBuffer
      : !outBuffer && edtDistSq
        ? edtDistSq
        : new Float32Array(len);

  for (let i = 0; i < len; i++) {
    rowInput[i] = (alphaMask[i] ?? 0) > 0 ? 0 : EDT_INF;
  }

  const maxDim = Math.max(width, height);
  if (!edtV || edtV.length < maxDim) edtV = new Int32Array(maxDim);
  if (!edtZ || edtZ.length < maxDim + 1) edtZ = new Float32Array(maxDim + 1);
  const v = edtV;
  const z = edtZ;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    edt1d(rowInput, rowOff, 1, width, rowOutput, rowOff, v, z);
  }

  for (let x = 0; x < width; x++) {
    edt1d(rowOutput, x, width, height, distSq, x, v, z);
  }

  return outBuffer ? distSq : distSq.slice(0, len);
}

/**
 * Finds the tight opaque bounding box (`alpha >= 24`) or returns `null` if `< MIN_STICKER_OPAQUE_PX`.
 */
export function extractTrimmedStickerBounds(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number
): StickerTrimBounds | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let opaqueCount = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = srcRgba[(y * width + x) * 4 + 3] ?? 0;
      if (a >= OPAQUE_ALPHA_THRESHOLD) {
        opaqueCount++;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (opaqueCount < MIN_STICKER_OPAQUE_PX || maxX < minX || maxY < minY) {
    return null;
  }

  return { minX, minY, maxX, maxY, opaqueCount };
}

/**
 * Fits a trimmed drawing into a padded `<= STICKER_MAX_DIM` buffer with `<= 2.0x` upscale cap.
 */
export function fitStickerDimensions(
  srcWidth: number,
  srcHeight: number,
  borderPx = DIE_CUT_BORDER_PX,
  maxDim = STICKER_MAX_DIM,
  maxUpscale = STICKER_MAX_UPSCALE
): { drawWidth: number; drawHeight: number; canvasWidth: number; canvasHeight: number; pad: number } {
  const pad = Math.max(2, Math.ceil(borderPx + 4));
  const availMax = Math.max(32, maxDim - pad * 2);
  const safeW = Math.max(1, srcWidth);
  const safeH = Math.max(1, srcHeight);
  const fitScale = Math.min(maxUpscale, availMax / Math.max(safeW, safeH));
  const drawWidth = Math.max(1, Math.round(safeW * fitScale));
  const drawHeight = Math.max(1, Math.round(safeH * fitScale));
  return {
    drawWidth,
    drawHeight,
    canvasWidth: Math.min(maxDim, drawWidth + pad * 2),
    canvasHeight: Math.min(maxDim, drawHeight + pad * 2),
    pad,
  };
}

function hash2d(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function hslToRgbTuple(hueDeg: number, sat: number, light: number): [number, number, number] {
  const h = (((hueDeg % 360) + 360) % 360) / 360;
  const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
  const p = 2 * light - q;
  const channel = (t: number): number => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [
    Math.round(channel(h + 1 / 3) * 255),
    Math.round(channel(h) * 255),
    Math.round(channel(h - 1 / 3) * 255),
  ];
}

/**
 * Generates an equal-radius `#FFFDF9` vinyl die-cut sticker contour with optional `'sparkle'` or `'holo'`
 * rim finish around an RGBA sprite. Returns `null` if fewer than `MIN_STICKER_OPAQUE_PX` pixels are opaque.
 */
export function applyDieCutBorderToRgba(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: DieCutOptions
): DieCutResult | null {
  const len = width * height;
  if (width <= 0 || height <= 0 || srcRgba.length < len * 4) {
    return null;
  }

  const fgMask = new Uint8Array(len);
  let opaqueCount = 0;
  for (let i = 0; i < len; i++) {
    const a = srcRgba[i * 4 + 3] ?? 0;
    if (a >= OPAQUE_ALPHA_THRESHOLD) {
      opaqueCount++;
      fgMask[i] = 1;
    }
  }

  if (opaqueCount < MIN_STICKER_OPAQUE_PX) {
    return null;
  }

  const borderPx = Math.max(1, options.borderPx ?? DIE_CUT_BORDER_PX);
  const seed = (options.seed ?? 1337) >>> 0;

  if (!edtDistSq || edtDistSq.length < len) edtDistSq = new Float32Array(len);
  // Morphological closing (equal-radius dilate + erode) seals small interior gaps in child drawings
  const dilateSq = computeExactSquaredDistanceField(fgMask, width, height, edtDistSq);
  const borderSq = borderPx * borderPx;
  const workMask = fgMask.slice();
  const invDilated = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    invDilated[i] = (dilateSq[i] ?? EDT_INF) <= borderSq ? 0 : 1;
  }

  const erodeSq = computeExactSquaredDistanceField(invDilated, width, height, edtDistSq);
  for (let i = 0; i < len; i++) {
    invDilated[i] = (workMask[i] ?? 0) === 1 || (erodeSq[i] ?? 0) > borderSq ? 1 : 0;
  }

  const distSq = computeExactSquaredDistanceField(invDilated, width, height, edtDistSq);
  const outRgba = new Uint8ClampedArray(len * 4);
  const maxRadius = borderPx + 1.5;
  const maxRadiusSq = maxRadius * maxRadius;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const p4 = idx * 4;
      const d2 = distSq[idx] ?? EDT_INF;
      if (d2 > maxRadiusSq) continue;

      const d = Math.sqrt(d2);
      const va = d <= borderPx ? 255 : Math.max(0, Math.round(255 * (1 - (d - borderPx) / 1.5)));

      // Base warm vinyl `#FFFDF9` + crisp outer edge outline on matte/plain
      let vr = 255;
      let vg = 253;
      let vb = 249;

      if (d > 0.5 && options.finish === 'matte' && d > borderPx - 1.5) {
        vr = 214;
        vg = 201;
        vb = 182;
      } else if (d > 0.5 && options.finish === 'sparkle') {
        if (d > borderPx - 1.4) {
          vr = 214;
          vg = 148;
          vb = 34;
        } else {
          // Warm champagne-gold glitter vinyl base
          vr = 255;
          vg = 230;
          vb = 148;
          const speck = hash2d(x, y, seed ^ 0x474c) & 0x0f;
          if (speck === 0) {
            vr = 246;
            vg = 188;
            vb = 52;
          }
          const cellX = Math.floor(x / 5);
          const cellY = Math.floor(y / 5);
          const h = hash2d(cellX, cellY, seed);
          if ((h & 0x03) === 0) {
            const cx = cellX * 5 + 2;
            const cy = cellY * 5 + 2;
            const manhattan = Math.abs(x - cx) + Math.abs(y - cy);
            if (manhattan === 0) {
              vr = 255;
              vg = 255;
              vb = 255;
            } else if (manhattan === 1) {
              vr = 255;
              vg = 244;
              vb = 194;
            }
          }
        }
      } else if (d > 0.5 && options.finish === 'holo') {
        if (d > borderPx - 1.4) {
          vr = 122;
          vg = 86;
          vb = 184;
        } else {
          const hue = (x * 1.95 + y * 1.6 + d * 12 + (seed % 360)) % 360;
          const [hr, hg, hb] = hslToRgbTuple(hue, 0.92, 0.68);
          const sheen = Math.max(0, Math.sin((x - y) * 0.14));
          const mix = 0.85;
          vr = Math.min(255, Math.round(vr * (1 - mix) + hr * mix + sheen * 48));
          vg = Math.min(255, Math.round(vg * (1 - mix) + hg * mix + sheen * 48));
          vb = Math.min(255, Math.round(vb * (1 - mix) + hb * mix + sheen * 48));
        }
      }

      const sr = srcRgba[p4] ?? 0;
      const sg = srcRgba[p4 + 1] ?? 0;
      const sb = srcRgba[p4 + 2] ?? 0;
      const sa = srcRgba[p4 + 3] ?? 0;

      if (sa === 255) {
        outRgba[p4] = sr;
        outRgba[p4 + 1] = sg;
        outRgba[p4 + 2] = sb;
        outRgba[p4 + 3] = 255;
      } else if (sa === 0) {
        outRgba[p4] = vr;
        outRgba[p4 + 1] = vg;
        outRgba[p4 + 2] = vb;
        outRgba[p4 + 3] = va;
      } else {
        // Straight-alpha source-over compositing
        const sAlpha = sa / 255;
        const vAlpha = va / 255;
        const outAlpha = sAlpha + vAlpha * (1 - sAlpha);
        if (outAlpha > 0) {
          outRgba[p4] = Math.round((sr * sAlpha + vr * vAlpha * (1 - sAlpha)) / outAlpha);
          outRgba[p4 + 1] = Math.round((sg * sAlpha + vg * vAlpha * (1 - sAlpha)) / outAlpha);
          outRgba[p4 + 2] = Math.round((sb * sAlpha + vb * vAlpha * (1 - sAlpha)) / outAlpha);
          outRgba[p4 + 3] = Math.round(outAlpha * 255);
        }
      }
    }
  }

  return { rgba: outRgba, opaqueCount, width, height };
}
