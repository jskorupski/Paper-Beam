import { COLORING_WALL_DILATE_PX, FREEHAND_GAP_CLOSE_ALPHA } from '../core/constants';
import { whiteCompositeRgb } from '../core/flood-fill';
import { type RegionIdMap, snapToNearestRegion } from '../core/region-mask';
import type { PatternTilingMode } from '../core/types';

const MAX_PATTERN_FLOOD_SCRATCH = 1600 * 1200;
let patVisited: Uint8Array | null = null;
let patStack: Int32Array | null = null;

function getPatternFloodScratch(total: number): { visited: Uint8Array; stack: Int32Array } {
  const cap = Math.max(total, MAX_PATTERN_FLOOD_SCRATCH);
  if (!patVisited || patVisited.length < total) patVisited = new Uint8Array(cap);
  else patVisited.fill(0, 0, total);
  if (!patStack || patStack.length < total) patStack = new Int32Array(cap);
  return { visited: patVisited, stack: patStack };
}

function hasNeighborRegion(
  ids: Uint16Array,
  width: number,
  height: number,
  x: number,
  y: number,
  regionId: number,
  dilate: number
): boolean {
  const ny0 = Math.max(0, y - dilate);
  const ny1 = Math.min(height - 1, y + dilate);
  const nx0 = Math.max(0, x - dilate);
  const nx1 = Math.min(width - 1, x + dilate);
  for (let ny = ny0; ny <= ny1; ny++) {
    const nRow = ny * width;
    for (let nx = nx0; nx <= nx1; nx++) {
      if (ids[nRow + nx] === regionId) return true;
    }
  }
  return false;
}

/**
 * Fills a coloring-sheet region with a periodic RGBA pattern using `2px` wall-only dilation.
 */
export function fillColoringRegionWithPatternRgba(
  targetRgba: Uint8ClampedArray,
  map: RegionIdMap,
  regionId: number,
  patternRgba: Uint8ClampedArray,
  patWidth: number,
  patHeight: number
): boolean {
  const bounds = map.regions[regionId - 1];
  if (!bounds || patWidth <= 0 || patHeight <= 0) return false;

  const { width, height, ids } = map;
  const dilate = COLORING_WALL_DILATE_PX;
  const x0 = Math.max(0, bounds.minX - dilate);
  const y0 = Math.max(0, bounds.minY - dilate);
  const x1 = Math.min(width - 1, bounds.maxX + dilate);
  const y1 = Math.min(height - 1, bounds.maxY + dilate);
  let changed = false;

  for (let y = y0; y <= y1; y++) {
    const rowBase = y * width;
    const patRow = (y % patHeight) * patWidth;
    for (let x = x0; x <= x1; x++) {
      const idx = rowBase + x;
      const hit =
        ids[idx] === regionId ||
        (ids[idx] === 0 && hasNeighborRegion(ids, width, height, x, y, regionId, dilate));
      if (!hit) continue;
      const p = idx * 4;
      const patP = (patRow + (x % patWidth)) * 4;
      for (let c = 0; c < 4; c++) {
        if (targetRgba[p + c] !== patternRgba[patP + c]) {
          targetRgba[p + c] = patternRgba[patP + c];
          changed = true;
        }
      }
    }
  }
  return changed;
}

/**
 * Fills a freehand region with a periodic RGBA pattern using white-composited span flood fill
 * and `destination-over` stroke fringe preservation.
 */
export function fillFreehandRegionWithPatternRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  seedX: number,
  seedY: number,
  patternRgba: Uint8ClampedArray,
  patWidth: number,
  patHeight: number,
  tolerance = 42
): boolean {
  if (patWidth <= 0 || patHeight <= 0) return false;
  const sx = Math.max(0, Math.min(width - 1, Math.round(seedX)));
  const sy = Math.max(0, Math.min(height - 1, Math.round(seedY)));
  const startIdx = sy * width + sx;
  const startAlpha = rgba[startIdx * 4 + 3];
  const [tr, tg, tb] = whiteCompositeRgb(rgba, startIdx);

  const total = width * height;
  const { visited, stack } = getPatternFloodScratch(total);
  let sp = 0;
  const maxDist = tolerance * 2;
  const checkGap = startAlpha < FREEHAND_GAP_CLOSE_ALPHA;

  const matches = (idx: number): boolean => {
    if (visited[idx]) return false;
    const p = idx * 4;
    const a = rgba[p + 3];
    if (checkGap && a >= 180) return false;
    let r = 255;
    let g = 255;
    let b = 255;
    if (a === 255) {
      r = rgba[p];
      g = rgba[p + 1];
      b = rgba[p + 2];
    } else if (a !== 0) {
      const inv = 255 - a;
      r = (rgba[p] * a + 255 * inv) >> 8;
      g = (rgba[p + 1] * a + 255 * inv) >> 8;
      b = (rgba[p + 2] * a + 255 * inv) >> 8;
    }
    return Math.abs(r - tr) + Math.abs(g - tg) + Math.abs(b - tb) <= maxDist;
  };

  if (!matches(startIdx)) return false;

  visited[startIdx] = 1;
  stack[sp++] = startIdx;
  let filledCount = 0;
  const replaceOpaque = startAlpha >= FREEHAND_GAP_CLOSE_ALPHA;
  const scanRow = (ny: number, lx: number, rx: number): void => {
    if (ny < 0 || ny >= height) return;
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
  };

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
    const patRow = (y % patHeight) * patWidth;
    for (let px = lx; px <= rx; px++) {
      const pid = rowOffset + px;
      const p = pid * 4;
      const patP = (patRow + (px % patWidth)) * 4;
      const pr = patternRgba[patP];
      const pg = patternRgba[patP + 1];
      const pb = patternRgba[patP + 2];
      const pa = patternRgba[patP + 3];
      const dstA = rgba[p + 3];

      if (replaceOpaque || dstA === 0) {
        rgba[p] = pr;
        rgba[p + 1] = pg;
        rgba[p + 2] = pb;
        rgba[p + 3] = pa;
      } else if (dstA < 255) {
        const inv = 255 - dstA;
        const outA = dstA + ((pa * inv) >> 8);
        if (outA > 0) {
          rgba[p] = Math.min(255, (rgba[p] * dstA + ((pr * pa * inv) >> 8)) / outA);
          rgba[p + 1] = Math.min(255, (rgba[p + 1] * dstA + ((pg * pa * inv) >> 8)) / outA);
          rgba[p + 2] = Math.min(255, (rgba[p + 2] * dstA + ((pb * pa * inv) >> 8)) / outA);
          rgba[p + 3] = Math.min(255, outA);
        }
      }
      filledCount += 1;
    }

    scanRow(y - 1, lx, rx);
    scanRow(y + 1, lx, rx);
  }

  return filledCount > 0;
}

function extractPatternRgba(
  patternTile: HTMLCanvasElement,
  tiling: PatternTilingMode
): { data: Uint8ClampedArray; width: number; height: number } | null {
  const tw = patternTile.width;
  const th = patternTile.height;
  const patW = tiling === 'half_drop' ? tw * 2 : tw;
  const patH = tiling === 'brick' ? th * 2 : th;
  const staging = document.createElement('canvas');
  staging.width = patW;
  staging.height = patH;
  const sCtx = staging.getContext('2d', { willReadFrequently: true });
  if (!sCtx) {
    staging.width = 0;
    staging.height = 0;
    return null;
  }
  sCtx.drawImage(patternTile, 0, 0);
  if (tiling === 'brick') {
    sCtx.drawImage(patternTile, -tw * 0.5, th);
    sCtx.drawImage(patternTile, tw * 0.5, th);
  } else if (tiling === 'half_drop') {
    sCtx.drawImage(patternTile, tw, -th * 0.5);
    sCtx.drawImage(patternTile, tw, th * 0.5);
  }
  const data = new Uint8ClampedArray(sCtx.getImageData(0, 0, patW, patH).data);
  staging.width = 0;
  staging.height = 0;
  return { data, width: patW, height: patH };
}

/**
 * Fills either a coloring region (`2px` wall-only dilation masked against `patternTile`)
 * or a freehand flood-filled region onto `layerCtx` via `{ willReadFrequently: true }` staging.
 */
export function applyPatternBucketFill(
  layerCtx: CanvasRenderingContext2D,
  logicalWidth: number,
  logicalHeight: number,
  x: number,
  y: number,
  patternTile: HTMLCanvasElement,
  regionMap: RegionIdMap | null,
  tiling?: PatternTilingMode
): boolean {
  if (patternTile.width <= 0 || patternTile.height <= 0) return false;
  const effectiveTiling =
    tiling ?? (patternTile.dataset.patternTiling as PatternTilingMode | undefined) ?? 'grid';
  const pat = extractPatternRgba(patternTile, effectiveTiling);
  if (!pat) return false;

  const staging = document.createElement('canvas');
  staging.width = logicalWidth;
  staging.height = logicalHeight;
  const sCtx = staging.getContext('2d', { willReadFrequently: true });
  if (!sCtx) {
    staging.width = 0;
    staging.height = 0;
    return false;
  }
  try {
    sCtx.drawImage(layerCtx.canvas, 0, 0);
    const layerImg = sCtx.getImageData(0, 0, logicalWidth, logicalHeight);
    const rid = regionMap ? snapToNearestRegion(regionMap, x, y) : 0;
    const changed = regionMap
      ? rid > 0 &&
        fillColoringRegionWithPatternRgba(layerImg.data, regionMap, rid, pat.data, pat.width, pat.height)
      : fillFreehandRegionWithPatternRgba(
          layerImg.data,
          logicalWidth,
          logicalHeight,
          x,
          y,
          pat.data,
          pat.width,
          pat.height
        );

    if (changed) {
      sCtx.putImageData(layerImg, 0, 0);
      layerCtx.save();
      layerCtx.setTransform(1, 0, 0, 1, 0, 0);
      layerCtx.clearRect(0, 0, logicalWidth, logicalHeight);
      layerCtx.drawImage(staging, 0, 0);
      layerCtx.restore();
    }
    return changed;
  } finally {
    staging.width = 0;
    staging.height = 0;
  }
}
