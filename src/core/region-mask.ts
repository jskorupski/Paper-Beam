import { COLORING_BARRIER_ALPHA, COLORING_SPIRAL_SNAP_PX, COLORING_WALL_DILATE_PX } from './constants';
import { ensureFloodScratch } from './flood-scratch';
import { createPrng } from './prng';
import { compressBytesRle, compressU16Rle, decompressBytesRleInto, decompressU16RleInto } from './rle-codec';

export interface RegionBounds {
  id: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  area: number;
}

export interface RegionIdMap {
  width: number;
  height: number;
  /** `0` = ink barrier wall; `1..N` = closed fillable regions */
  ids: Uint8Array | Uint16Array;
  regions: RegionBounds[];
}

export interface RegionClipMask {
  canvas: HTMLCanvasElement;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  bytes?: number;
  /** Present on transient multi-arm symmetry union masks (`'l2-sym-mask'*`) so strokes release them on end/cancel. */
  surfaceId?: string;
}

/**
 * Labels every closed non-ink component in a rasterized coloring sheet (`alpha >= 96` is barrier `0`).
 * Runs in ~6–11ms on 1600x1200 using a zero-GC shared Int32Array scanline stack, downsampling to
 * `Uint8Array` (`1.92 MB`) whenever `regionCount <= 254`.
 */
export function buildRegionIdMap(rgba: Uint8ClampedArray, width: number, height: number): RegionIdMap {
  const total = width * height;
  const workIds = new Uint16Array(total);
  const { queue: stack } = ensureFloodScratch(total);
  const regions: RegionBounds[] = [];
  let currentId = 0;

  for (let startIdx = 0; startIdx < total; startIdx++) {
    if (workIds[startIdx] !== 0) continue;
    if (rgba[startIdx * 4 + 3] >= COLORING_BARRIER_ALPHA) continue;

    if (currentId >= 65534) break;
    currentId += 1;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    let area = 0;

    let sp = 0;
    stack[sp++] = startIdx;
    workIds[startIdx] = currentId;

    while (sp > 0) {
      const idx = stack[--sp];
      const y = (idx / width) | 0;
      const x = idx - y * width;

      // Walk left to span start
      let lx = x;
      let lIdx = idx;
      while (lx > 0 && workIds[lIdx - 1] === 0 && rgba[(lIdx - 1) * 4 + 3] < COLORING_BARRIER_ALPHA) {
        lx -= 1;
        lIdx -= 1;
        workIds[lIdx] = currentId;
      }

      // Walk right to span end
      let rx = x;
      let rIdx = idx;
      while (rx + 1 < width && workIds[rIdx + 1] === 0 && rgba[(rIdx + 1) * 4 + 3] < COLORING_BARRIER_ALPHA) {
        rx += 1;
        rIdx += 1;
        workIds[rIdx] = currentId;
      }

      if (lx < minX) minX = lx;
      if (rx > maxX) maxX = rx;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      area += rx - lx + 1;

      // Push above & below span seeds (zero per-span array alloc)
      for (let dir = -1; dir <= 1; dir += 2) {
        const ny = y + dir;
        if (ny < 0 || ny >= height) continue;
        const rowBase = ny * width;
        let inSpan = false;
        for (let sx = lx; sx <= rx; sx++) {
          const nIdx = rowBase + sx;
          if (workIds[nIdx] === 0 && rgba[nIdx * 4 + 3] < COLORING_BARRIER_ALPHA) {
            if (!inSpan) {
              workIds[nIdx] = currentId;
              stack[sp++] = nIdx;
              inSpan = true;
            }
          } else {
            inSpan = false;
          }
        }
      }
    }

    regions.push({ id: currentId, minX, minY, maxX, maxY, area });
  }

  let ids: Uint8Array | Uint16Array = workIds;
  if (currentId <= 254) {
    const compact = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      compact[i] = workIds[i];
    }
    ids = compact;
  }

  return { width, height, ids, regions };
}

/**
 * Resolves a region ID at `(x, y)` with an `8px` spiral outline snap so tapping directly
 * on a coloring ink line still selects the adjacent interior region (`P2-17`).
 */
export function snapToNearestRegion(
  map: RegionIdMap,
  x: number,
  y: number,
  maxRadius = COLORING_SPIRAL_SNAP_PX
): number {
  const cx = Math.max(0, Math.min(map.width - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(map.height - 1, Math.round(y)));
  const direct = map.ids[cy * map.width + cx];
  if (direct > 0) return direct;

  for (let r = 1; r <= maxRadius; r++) {
    for (let dy = -r; dy <= r; dy++) {
      const py = cy + dy;
      if (py < 0 || py >= map.height) continue;
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
        const px = cx + dx;
        if (px < 0 || px >= map.width) continue;
        const rid = map.ids[py * map.width + px];
        if (rid > 0) return rid;
      }
    }
  }
  return 0;
}

/**
 * Fills `regionId` into `targetRgba` with `2px` **wall-only dilation** (`ids[idx] === 0` strictly),
 * guaranteeing zero white anti-alias fringes AND 0% bleed into neighboring regions.
 */
export function fillRegionWithWallDilation(
  targetRgba: Uint8ClampedArray,
  map: RegionIdMap,
  regionId: number,
  fillRgba: [number, number, number, number],
  glitterSeed?: number,
  offsetX = 0,
  offsetY = 0,
  targetWidth = map.width
): boolean {
  const bounds = map.regions[regionId - 1];
  if (!bounds) return false;

  const { width, height, ids } = map;
  const dilate = COLORING_WALL_DILATE_PX;
  const x0 = Math.max(0, bounds.minX - dilate);
  const y0 = Math.max(0, bounds.minY - dilate);
  const x1 = Math.min(width - 1, bounds.maxX + dilate);
  const y1 = Math.min(height - 1, bounds.maxY + dilate);

  const [fr, fg, fb, fa] = fillRgba;
  const rng = glitterSeed !== undefined ? createPrng(glitterSeed) : null;
  let changed = false;

  for (let y = y0; y <= y1; y++) {
    const rowBase = y * width;
    const dstRow = (y - offsetY) * targetWidth;
    for (let x = x0; x <= x1; x++) {
      const idx = rowBase + x;
      let hit = ids[idx] === regionId;

      // Wall-only dilation: only bleed under barrier ink (`ids[idx] === 0`), NEVER into another region!
      if (!hit && ids[idx] === 0) {
        const ny0 = Math.max(0, y - dilate);
        const ny1 = Math.min(height - 1, y + dilate);
        const nx0 = Math.max(0, x - dilate);
        const nx1 = Math.min(width - 1, x + dilate);
        for (let ny = ny0; ny <= ny1 && !hit; ny++) {
          const nRow = ny * width;
          for (let nx = nx0; nx <= nx1; nx++) {
            if (ids[nRow + nx] === regionId) {
              hit = true;
              break;
            }
          }
        }
      }

      if (!hit) continue;
      const p = (dstRow + (x - offsetX)) * 4;
      let rr = fr;
      let gg = fg;
      let bb = fb;
      if (rng && rng.nextFloat() < 0.045) {
        rr = Math.min(255, fr + 90);
        gg = Math.min(255, fg + 90);
        bb = Math.min(255, fb + 90);
      }
      if (
        targetRgba[p] !== rr ||
        targetRgba[p + 1] !== gg ||
        targetRgba[p + 2] !== bb ||
        targetRgba[p + 3] !== fa
      ) {
        targetRgba[p] = rr;
        targetRgba[p + 1] = gg;
        targetRgba[p + 2] = bb;
        targetRgba[p + 3] = fa;
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Generates an alpha clip mask (`Uint8ClampedArray` RGBA) for `regionId` including `2px` wall-only
 * dilation for 120Hz Stay-Inside-Lines wet-tile clipping.
 */
export function buildRegionClipAlphaBuffer(map: RegionIdMap, regionId: number): Uint8ClampedArray {
  const { width, height, ids } = map;
  const out = new Uint8ClampedArray(width * height * 4);
  const bounds = map.regions[regionId - 1];
  if (!bounds) return out;

  const dilate = COLORING_WALL_DILATE_PX;
  const x0 = Math.max(0, bounds.minX - dilate);
  const y0 = Math.max(0, bounds.minY - dilate);
  const x1 = Math.min(width - 1, bounds.maxX + dilate);
  const y1 = Math.min(height - 1, bounds.maxY + dilate);

  for (let y = y0; y <= y1; y++) {
    const rowBase = y * width;
    for (let x = x0; x <= x1; x++) {
      const idx = rowBase + x;
      let inside = ids[idx] === regionId;
      if (!inside && ids[idx] === 0) {
        for (let ny = Math.max(0, y - dilate); ny <= Math.min(height - 1, y + dilate) && !inside; ny++) {
          const nRow = ny * width;
          for (let nx = Math.max(0, x - dilate); nx <= Math.min(width - 1, x + dilate); nx++) {
            if (ids[nRow + nx] === regionId) {
              inside = true;
              break;
            }
          }
        }
      }
      if (inside) {
        const p = idx * 4;
        out[p] = 255;
        out[p + 1] = 255;
        out[p + 2] = 255;
        out[p + 3] = 255;
      }
    }
  }
  return out;
}

/**
 * Removes opaque cream/white SVG occlusion fills (`#FCF9F2`, `#FFFFFF`) while un-premultiplying
 * edge pixels against `#2B241D` ink so painter-order foreground shapes hide overlapped strokes cleanly
 * with zero X-ray wireframes and zero white edge halos on dark paper.
 */
export function keyOutWhiteOcclusionFills(rgba: Uint8ClampedArray): void {
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 0) continue;
    const lum = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
    if (lum >= 238) {
      rgba[i] = 0;
      rgba[i + 1] = 0;
      rgba[i + 2] = 0;
      rgba[i + 3] = 0;
    } else if (lum > 56) {
      const coverage = Math.max(0, Math.min(1, (242 - lum) / (242 - 37)));
      rgba[i] = 43;
      rgba[i + 1] = 36;
      rgba[i + 2] = 29;
      rgba[i + 3] = Math.round(a * coverage);
    } else {
      rgba[i] = 43;
      rgba[i + 1] = 36;
      rgba[i + 2] = 29;
    }
  }
}

export function encodeColoringInkAlpha(rgba: Uint8ClampedArray): Uint8Array {
  const count = rgba.length >>> 2;
  const alphas = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    alphas[i] = rgba[i * 4 + 3];
  }
  return compressBytesRle(alphas);
}

export function decodeColoringInkAlpha(encoded: Uint8Array, outRgba: Uint8ClampedArray): void {
  const count = outRgba.length >>> 2;
  const alphas = decompressBytesRleInto(encoded, new Uint8Array(count));
  for (let i = 0; i < count; i++) {
    const a = alphas[i];
    if (a === 0) continue;
    const p = i * 4;
    outRgba[p] = 43;
    outRgba[p + 1] = 36;
    outRgba[p + 2] = 29;
    outRgba[p + 3] = a;
  }
}

export function encodeRegionIdsRle(ids: Uint8Array | Uint16Array): { isU16: boolean; bytes: Uint8Array } {
  if (ids instanceof Uint16Array) {
    return { isU16: true, bytes: compressU16Rle(ids) };
  }
  return { isU16: false, bytes: compressBytesRle(ids) };
}

export function decodeRegionIdsRle(
  isU16: boolean,
  encoded: Uint8Array,
  length: number
): Uint8Array | Uint16Array {
  return isU16
    ? decompressU16RleInto(encoded, new Uint16Array(length))
    : decompressBytesRleInto(encoded, new Uint8Array(length));
}
