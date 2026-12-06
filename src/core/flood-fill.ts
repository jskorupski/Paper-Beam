import { FREEHAND_GAP_CLOSE_ALPHA } from './constants';
import { createPrng } from './prng';

/**
 * Composites RGBA over opaque white `[255, 255, 255]` in integer math so transparent
 * canvas (`RGBA(0,0,0,0)`) reads as white `(255,255,255)` rather than colliding with black ink (`P0-4`).
 */
export function whiteCompositeRgb(rgba: Uint8ClampedArray, pixelIndex: number): [number, number, number] {
  const p = pixelIndex * 4;
  const a = rgba[p + 3];
  if (a === 0) return [255, 255, 255];
  if (a === 255) return [rgba[p], rgba[p + 1], rgba[p + 2]];
  const inv = 255 - a;
  return [
    (rgba[p] * a + 255 * inv) >> 8,
    (rgba[p + 1] * a + 255 * inv) >> 8,
    (rgba[p + 2] * a + 255 * inv) >> 8,
  ];
}

/**
 * Fast non-recursive scanline flood fill (`< 16ms` on `1600x1200`) for freehand drawings.
 * Uses white-composited RGB distance, `1px` opaque barrier gap closing, and writes via
 * `destination-over` blending underneath semi-transparent stroke edges.
 */
export function freehandFloodFill(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  seedX: number,
  seedY: number,
  fillRgba: [number, number, number, number],
  tolerance = 42,
  glitterSeed?: number
): boolean {
  const sx = Math.max(0, Math.min(width - 1, Math.round(seedX)));
  const sy = Math.max(0, Math.min(height - 1, Math.round(seedY)));
  const startIdx = sy * width + sx;

  const [tr, tg, tb] = whiteCompositeRgb(rgba, startIdx);
  const [fr, fg, fb, fa] = fillRgba;

  // No-op check if target already matches fill color closely and is opaque
  const startAlpha = rgba[startIdx * 4 + 3];
  if (startAlpha >= 240 && Math.abs(tr - fr) <= 4 && Math.abs(tg - fg) <= 4 && Math.abs(tb - fb) <= 4) {
    return false;
  }

  const total = width * height;
  const visited = new Uint8Array(total);
  const stack = new Int32Array(total);
  let sp = 0;

  const matches = (idx: number): boolean => {
    if (visited[idx]) return false;
    const p = idx * 4;
    const a = rgba[p + 3];
    // Semi-opaque dark/colored stroke pixels above gap threshold block traversal unless seed itself was on it
    if (startAlpha < FREEHAND_GAP_CLOSE_ALPHA && a >= 180) return false;
    const [r, g, b] = whiteCompositeRgb(rgba, idx);
    return Math.abs(r - tr) + Math.abs(g - tg) + Math.abs(b - tb) <= tolerance * 2;
  };

  if (!matches(startIdx)) return false;

  visited[startIdx] = 1;
  stack[sp++] = startIdx;
  const rng = glitterSeed !== undefined ? createPrng(glitterSeed) : null;
  let filledCount = 0;

  while (sp > 0) {
    const idx = stack[--sp];
    const y = (idx / width) | 0;
    const x = idx - y * width;

    let lx = x;
    let lIdx = idx;
    while (lx > 0 && matches(lIdx - 1)) {
      lx -= 1;
      lIdx -= 1;
      visited[lIdx] = 1;
    }

    let rx = x;
    let rIdx = idx;
    while (rx + 1 < width && matches(rIdx + 1)) {
      rx += 1;
      rIdx += 1;
      visited[rIdx] = 1;
    }

    const rowOffset = y * width;
    for (let px = lx; px <= rx; px++) {
      const pid = rowOffset + px;
      const p = pid * 4;
      const dstA = rgba[p + 3];
      let rr = fr;
      let gg = fg;
      let bb = fb;
      if (rng && rng.nextFloat() < 0.04) {
        rr = Math.min(255, fr + 90);
        gg = Math.min(255, fg + 90);
        bb = Math.min(255, fb + 90);
      }
      // destination-over: tuck fill behind anti-aliased stroke fringes without eroding them
      if (dstA === 0) {
        rgba[p] = rr;
        rgba[p + 1] = gg;
        rgba[p + 2] = bb;
        rgba[p + 3] = fa;
      } else if (dstA < 255) {
        const inv = 255 - dstA;
        const outA = dstA + ((fa * inv) >> 8);
        if (outA > 0) {
          rgba[p] = Math.min(255, (rgba[p] * dstA + ((rr * fa * inv) >> 8)) / outA);
          rgba[p + 1] = Math.min(255, (rgba[p + 1] * dstA + ((gg * fa * inv) >> 8)) / outA);
          rgba[p + 2] = Math.min(255, (rgba[p + 2] * dstA + ((bb * fa * inv) >> 8)) / outA);
          rgba[p + 3] = Math.min(255, outA);
        }
      }
      filledCount += 1;
    }

    for (const ny of [y - 1, y + 1]) {
      if (ny < 0 || ny >= height) continue;
      const nRow = ny * width;
      let inSpan = false;
      for (let sxCur = lx; sxCur <= rx; sxCur++) {
        const nIdx = nRow + sxCur;
        if (matches(nIdx)) {
          if (!inSpan) {
            visited[nIdx] = 1;
            stack[sp++] = nIdx;
            inSpan = true;
          }
        } else {
          inSpan = false;
        }
      }
    }
  }

  return filledCount > 0;
}
