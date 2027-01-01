import { WET_TILE_SIZE } from '../core/constants';
import type { RegionClipMask } from '../core/region-mask';
import { getWatercolorGranulationPattern } from './paper-textures';
import { maskTileCtxWithClip, packTileKey, type StrokeTileEntry } from './wet-tile-pool';

const RIM_PAD_PX = 2;
const PADDED_TILE_DIM = WET_TILE_SIZE + RIM_PAD_PX * 2;
const MAX_CACHED_PAIR_POOL = 96;
const WARM_FREE_PAIR_RESERVE = 24;
export const MAX_TAIL_TILE_POOL = 48;
export const IDLE_TAIL_TILE_POOL_CAP = 24;

const CARDINAL_NEIGHBORS: ReadonlyArray<readonly [number, number]> = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

interface TileSurface {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

interface TileSurfacePair {
  wash: HTMLCanvasElement;
  washCtx: CanvasRenderingContext2D;
  rim: HTMLCanvasElement;
  rimCtx: CanvasRenderingContext2D;
  washTarget: TileSurface;
  rimTarget: TileSurface;
}

interface CachedWcTile {
  entry: StrokeTileEntry;
  versions: [number, number, number, number, number];
  clipMask: RegionClipMask | null;
  softEdge: boolean;
  pair: TileSurfacePair;
}

let rimScratchCanvas: HTMLCanvasElement | null = null;
let rimScratchCtx: CanvasRenderingContext2D | null = null;
let washScratchCanvas: HTMLCanvasElement | null = null;
let washScratchCtx: CanvasRenderingContext2D | null = null;
let padScratchCanvas: HTMLCanvasElement | null = null;
let padScratchCtx: CanvasRenderingContext2D | null = null;
let erodeScratchCanvas: HTMLCanvasElement | null = null;
let erodeScratchCtx: CanvasRenderingContext2D | null = null;
const tailTilePool: TileSurface[] = [];
let tailOverflowScratch: TileSurface | null = null;
const freeCachedPairs: TileSurfacePair[] = [];
let allocatedCachedPairs = 0;
const cachedWcByStroke = new Map<number, Map<number, CachedWcTile>>();
const scratchNeighborVersions: [number, number, number, number, number] = [0, -1, -1, -1, -1];
const cachedReadyScratch: Array<{ destX: number; destY: number; pair: TileSurfacePair }> = [];
const transientEntriesScratch: StrokeTileEntry[] = [];

/**
 * Acquires and clears a transient scratch tile used for live watercolor tail preview dabs.
 * Caps pool growth at `MAX_TAIL_TILE_POOL` and falls back to a shared scratch canvas on overflow.
 */
export function acquireWatercolorTailTile(index: number): TileSurface | null {
  if (typeof document === 'undefined') return null;
  const idx = Math.max(0, Math.floor(index));
  if (idx >= MAX_TAIL_TILE_POOL) {
    if (!tailOverflowScratch) {
      tailOverflowScratch = makeTileSurface();
      if (!tailOverflowScratch) return null;
    }
    tailOverflowScratch.ctx.setTransform(1, 0, 0, 1, 0, 0);
    tailOverflowScratch.ctx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
    return tailOverflowScratch;
  }
  while (tailTilePool.length <= idx && tailTilePool.length < MAX_TAIL_TILE_POOL) {
    const surface = makeTileSurface();
    if (!surface) return null;
    tailTilePool.push(surface);
  }
  const slot = tailTilePool[idx];
  slot.ctx.setTransform(1, 0, 0, 1, 0, 0);
  slot.ctx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
  return slot;
}

/** Trims excess transient wet-tail preview tiles down to `maxIdle` (`CANVAS-MEM-01`). */
export function trimWatercolorTailTilePool(maxIdle = IDLE_TAIL_TILE_POOL_CAP): void {
  const cap = Math.max(0, Math.floor(maxIdle));
  while (tailTilePool.length > cap) {
    const excess = tailTilePool.pop();
    if (!excess) break;
    excess.canvas.width = 0;
    excess.canvas.height = 0;
  }
}

/** Returns the current allocated count of transient wet-tail preview tiles. */
export function getWatercolorTailTilePoolSize(): number {
  return tailTilePool.length;
}

function makeTileSurface(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = WET_TILE_SIZE;
  canvas.height = WET_TILE_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    return null;
  }
  return { canvas, ctx };
}

function borrowCachedPair(): TileSurfacePair | null {
  const recycled = freeCachedPairs.pop();
  if (recycled) return recycled;
  if (allocatedCachedPairs >= MAX_CACHED_PAIR_POOL) return null;
  const wash = makeTileSurface();
  const rim = makeTileSurface();
  if (!wash || !rim) {
    if (wash) {
      wash.canvas.width = 0;
      wash.canvas.height = 0;
    }
    if (rim) {
      rim.canvas.width = 0;
      rim.canvas.height = 0;
    }
    return null;
  }
  allocatedCachedPairs += 1;
  return {
    wash: wash.canvas,
    washCtx: wash.ctx,
    rim: rim.canvas,
    rimCtx: rim.ctx,
    washTarget: wash,
    rimTarget: rim,
  };
}

function returnCachedPair(pair: TileSurfacePair): void {
  if (freeCachedPairs.length >= WARM_FREE_PAIR_RESERVE) {
    pair.wash.width = 0;
    pair.wash.height = 0;
    pair.rim.width = 0;
    pair.rim.height = 0;
    allocatedCachedPairs = Math.max(0, allocatedCachedPairs - 1);
    return;
  }
  pair.washCtx.setTransform(1, 0, 0, 1, 0, 0);
  pair.washCtx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
  pair.rimCtx.setTransform(1, 0, 0, 1, 0, 0);
  pair.rimCtx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
  freeCachedPairs.push(pair);
}

/**
 * Returns all pooled wash/rim tile surfaces cached for `strokeId` back to the warm reserve.
 */
export function clearWatercolorStrokeCache(strokeId: number): void {
  const map = cachedWcByStroke.get(strokeId);
  if (!map) return;
  for (const item of map.values()) {
    returnCachedPair(item.pair);
  }
  cachedWcByStroke.delete(strokeId);
}

function ensureScratchPair(
  dim: number,
  currentCanvas: HTMLCanvasElement | null,
  currentCtx: CanvasRenderingContext2D | null
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  if (currentCanvas && currentCtx) {
    return { canvas: currentCanvas, ctx: currentCtx };
  }
  const canvas = document.createElement('canvas');
  canvas.width = dim;
  canvas.height = dim;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return { canvas, ctx };
}

function getWatercolorWorkScratches(): {
  rim: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };
  wash: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };
  pad: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };
  erode: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };
} | null {
  const rim = ensureScratchPair(WET_TILE_SIZE, rimScratchCanvas, rimScratchCtx);
  const wash = ensureScratchPair(WET_TILE_SIZE, washScratchCanvas, washScratchCtx);
  const pad = ensureScratchPair(PADDED_TILE_DIM, padScratchCanvas, padScratchCtx);
  const erode = ensureScratchPair(PADDED_TILE_DIM, erodeScratchCanvas, erodeScratchCtx);
  if (!rim || !wash || !pad || !erode) return null;
  rimScratchCanvas = rim.canvas;
  rimScratchCtx = rim.ctx;
  washScratchCanvas = wash.canvas;
  washScratchCtx = wash.ctx;
  padScratchCanvas = pad.canvas;
  padScratchCtx = pad.ctx;
  erodeScratchCanvas = erode.canvas;
  erodeScratchCtx = erode.ctx;
  return { rim, wash, pad, erode };
}

export function disposeWatercolorWorkScratches(): void {
  for (const c of [rimScratchCanvas, washScratchCanvas, padScratchCanvas, erodeScratchCanvas]) {
    if (c) {
      c.width = 0;
      c.height = 0;
    }
  }
  for (const slot of tailTilePool) {
    slot.canvas.width = 0;
    slot.canvas.height = 0;
  }
  tailTilePool.length = 0;
  if (tailOverflowScratch) {
    tailOverflowScratch.canvas.width = 0;
    tailOverflowScratch.canvas.height = 0;
    tailOverflowScratch = null;
  }
  for (const map of cachedWcByStroke.values()) {
    for (const item of map.values()) {
      item.pair.wash.width = 0;
      item.pair.wash.height = 0;
      item.pair.rim.width = 0;
      item.pair.rim.height = 0;
    }
  }
  cachedWcByStroke.clear();
  for (const pair of freeCachedPairs) {
    pair.wash.width = 0;
    pair.wash.height = 0;
    pair.rim.width = 0;
    pair.rim.height = 0;
  }
  freeCachedPairs.length = 0;
  allocatedCachedPairs = 0;
  rimScratchCanvas = null;
  rimScratchCtx = null;
  washScratchCanvas = null;
  washScratchCtx = null;
  padScratchCanvas = null;
  padScratchCtx = null;
  erodeScratchCanvas = null;
  erodeScratchCtx = null;
}

function buildWashAndRimIntoTargets(params: {
  entry: StrokeTileEntry;
  destX: number;
  destY: number;
  getNeighborCanvas: (tx: number, ty: number) => HTMLCanvasElement | null;
  granulation: CanvasPattern | null;
  clipMask: RegionClipMask | null | undefined;
  softEdge?: boolean;
  pad: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };
  erode: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };
  washTarget: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };
  rimTarget: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };
}): boolean {
  const {
    entry,
    destX,
    destY,
    getNeighborCanvas,
    granulation,
    clipMask,
    softEdge,
    pad,
    erode,
    washTarget,
    rimTarget,
  } = params;

  // Pass 1: Granulated interior wash
  washTarget.ctx.save();
  washTarget.ctx.setTransform(1, 0, 0, 1, 0, 0);
  washTarget.ctx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
  washTarget.ctx.globalCompositeOperation = 'source-over';
  washTarget.ctx.globalAlpha = 1;
  washTarget.ctx.drawImage(entry.tile.canvas, 0, 0);

  if (granulation) {
    washTarget.ctx.save();
    washTarget.ctx.globalCompositeOperation = 'destination-in';
    washTarget.ctx.translate(-destX, -destY);
    washTarget.ctx.fillStyle = granulation;
    washTarget.ctx.fillRect(destX, destY, WET_TILE_SIZE, WET_TILE_SIZE);
    washTarget.ctx.restore();
  }

  if (clipMask && !maskTileCtxWithClip(washTarget.ctx, entry.tx, entry.ty, clipMask)) {
    washTarget.ctx.restore();
    return false;
  }
  washTarget.ctx.restore();
  if (softEdge) return true;

  // Pass 2: Build 2px-padded neighborhood strip for seamless tile-edge erosion
  pad.ctx.save();
  pad.ctx.setTransform(1, 0, 0, 1, 0, 0);
  pad.ctx.globalCompositeOperation = 'source-over';
  pad.ctx.globalAlpha = 1;
  pad.ctx.clearRect(0, 0, PADDED_TILE_DIM, PADDED_TILE_DIM);
  pad.ctx.drawImage(entry.tile.canvas, RIM_PAD_PX, RIM_PAD_PX);

  for (let ni = 0; ni < CARDINAL_NEIGHBORS.length; ni++) {
    const [dx, dy] = CARDINAL_NEIGHBORS[ni];
    const neighborCanvas = getNeighborCanvas(entry.tx + dx, entry.ty + dy);
    if (!neighborCanvas) continue;
    const sx = dx < 0 ? WET_TILE_SIZE - RIM_PAD_PX : 0;
    const sy = dy < 0 ? WET_TILE_SIZE - RIM_PAD_PX : 0;
    const sw = dx === 0 ? WET_TILE_SIZE : RIM_PAD_PX;
    const sh = dy === 0 ? WET_TILE_SIZE : RIM_PAD_PX;
    const destPadX = dx < 0 ? 0 : dx > 0 ? RIM_PAD_PX + WET_TILE_SIZE : RIM_PAD_PX;
    const destPadY = dy < 0 ? 0 : dy > 0 ? RIM_PAD_PX + WET_TILE_SIZE : RIM_PAD_PX;
    pad.ctx.drawImage(neighborCanvas, sx, sy, sw, sh, destPadX, destPadY, sw, sh);
  }

  if (clipMask) {
    const padLeft = destX - RIM_PAD_PX;
    const padTop = destY - RIM_PAD_PX;
    const ix0 = Math.max(padLeft, clipMask.offsetX);
    const iy0 = Math.max(padTop, clipMask.offsetY);
    const ix1 = Math.min(padLeft + PADDED_TILE_DIM, clipMask.offsetX + clipMask.width);
    const iy1 = Math.min(padTop + PADDED_TILE_DIM, clipMask.offsetY + clipMask.height);
    const w = ix1 - ix0;
    const h = iy1 - iy0;
    if (w > 0 && h > 0) {
      if (ix0 > padLeft) pad.ctx.clearRect(0, 0, ix0 - padLeft, PADDED_TILE_DIM);
      if (ix1 < padLeft + PADDED_TILE_DIM)
        pad.ctx.clearRect(ix1 - padLeft, 0, padLeft + PADDED_TILE_DIM - ix1, PADDED_TILE_DIM);
      if (iy0 > padTop) pad.ctx.clearRect(ix0 - padLeft, 0, w, iy0 - padTop);
      if (iy1 < padTop + PADDED_TILE_DIM)
        pad.ctx.clearRect(ix0 - padLeft, iy1 - padTop, w, padTop + PADDED_TILE_DIM - iy1);
      pad.ctx.globalCompositeOperation = 'destination-in';
      pad.ctx.drawImage(
        clipMask.canvas,
        ix0 - clipMask.offsetX,
        iy0 - clipMask.offsetY,
        w,
        h,
        ix0 - padLeft,
        iy0 - padTop,
        w,
        h
      );
    } else {
      pad.ctx.clearRect(0, 0, PADDED_TILE_DIM, PADDED_TILE_DIM);
    }
  }
  pad.ctx.restore();

  erode.ctx.save();
  erode.ctx.setTransform(1, 0, 0, 1, 0, 0);
  erode.ctx.clearRect(0, 0, PADDED_TILE_DIM, PADDED_TILE_DIM);
  erode.ctx.globalCompositeOperation = 'source-over';
  erode.ctx.globalAlpha = 1;
  erode.ctx.drawImage(pad.canvas, 0, 0);
  erode.ctx.globalCompositeOperation = 'destination-in';
  erode.ctx.drawImage(pad.canvas, -RIM_PAD_PX, 0);
  erode.ctx.drawImage(pad.canvas, RIM_PAD_PX, 0);
  erode.ctx.drawImage(pad.canvas, 0, -RIM_PAD_PX);
  erode.ctx.drawImage(pad.canvas, 0, RIM_PAD_PX);
  erode.ctx.restore();

  rimTarget.ctx.save();
  rimTarget.ctx.setTransform(1, 0, 0, 1, 0, 0);
  rimTarget.ctx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
  rimTarget.ctx.globalCompositeOperation = 'source-over';
  rimTarget.ctx.globalAlpha = 1;
  rimTarget.ctx.drawImage(
    pad.canvas,
    RIM_PAD_PX,
    RIM_PAD_PX,
    WET_TILE_SIZE,
    WET_TILE_SIZE,
    0,
    0,
    WET_TILE_SIZE,
    WET_TILE_SIZE
  );
  rimTarget.ctx.globalCompositeOperation = 'destination-out';
  rimTarget.ctx.globalAlpha = 0.84;
  rimTarget.ctx.drawImage(
    erode.canvas,
    RIM_PAD_PX,
    RIM_PAD_PX,
    WET_TILE_SIZE,
    WET_TILE_SIZE,
    0,
    0,
    WET_TILE_SIZE,
    WET_TILE_SIZE
  );
  rimTarget.ctx.restore();
  return true;
}

function readNeighborVersionsInto(
  tx: number,
  ty: number,
  ownVersion: number,
  getNeighborVersion: (tx: number, ty: number) => number,
  out: [number, number, number, number, number]
): boolean {
  const vw = getNeighborVersion(tx - 1, ty);
  const ve = getNeighborVersion(tx + 1, ty);
  const vn = getNeighborVersion(tx, ty - 1);
  const vs = getNeighborVersion(tx, ty + 1);
  out[0] = ownVersion;
  out[1] = vw;
  out[2] = ve;
  out[3] = vn;
  out[4] = vs;
  return vw === -2 || ve === -2 || vn === -2 || vs === -2;
}

function versionsMatch(
  a: readonly [number, number, number, number, number],
  b: readonly [number, number, number, number, number]
): boolean {
  for (let i = 0; i < 5; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Composites watercolor tiles seamlessly in GPU passes:
 * - Colored wash (`compositeOp === 'multiply'`): 2-pass non-commutative hybrid glaze (`multiply` 0.18 +
 *   `source-over` 0.30) + `source-over` capillary backrun rim (0.42) so later strokes layer on top cleanly.
 * - Near-white wash (`compositeOp === 'source-over'`): single wash (`0.42`) + capillary rim (`0.42`).
 * Reuses versioned cached wash/rim surfaces per settled tile (`CANVAS-MEM-01`) while matching uncached
 * live vs committed output identically (`FLICKER-ZERO-01`).
 */
/**
 * Renders watercolor tiles with pigment granulation and 2px cross-tile eroded edge-bloom rims,
 * reusing cached wash/rim pairs when center + 4-neighbor tile versions match.
 */
export function compositeWatercolorTiles(params: {
  tiles: Iterable<StrokeTileEntry>;
  getNeighborCanvas: (tx: number, ty: number) => HTMLCanvasElement | null;
  targetCtx: CanvasRenderingContext2D;
  compositeOp: GlobalCompositeOperation;
  opacity: number;
  softEdge?: boolean;
  clipMask?: RegionClipMask | null;
  strokeCacheId?: number;
  getNeighborVersion?: (tx: number, ty: number) => number;
  isTransientTile?: (tx: number, ty: number) => boolean;
  populateCache?: boolean;
}): void {
  const {
    tiles,
    getNeighborCanvas,
    targetCtx,
    compositeOp,
    opacity,
    softEdge,
    clipMask,
    strokeCacheId,
    getNeighborVersion,
    isTransientTile,
  } = params;
  const populateCache = params.populateCache !== false;
  const scratches = getWatercolorWorkScratches();
  if (!scratches) return;

  const { rim, wash, pad, erode } = scratches;
  const granulation = getWatercolorGranulationPattern(rim.ctx);
  const useHybridGlaze = compositeOp === 'multiply';
  const glazeAlpha = Math.max(0.04, Math.min(0.95, 0.18 * opacity));
  const topScale = softEdge ? (useHybridGlaze ? 0.36 : 0.48) : useHybridGlaze ? 0.3 : 0.42;
  const washTopAlpha = Math.max(0.06, Math.min(0.95, topScale * opacity));
  const rimAlpha = Math.max(0.06, Math.min(0.95, 0.42 * opacity));

  let strokeCache: Map<number, CachedWcTile> | null = null;
  if (strokeCacheId !== undefined && getNeighborVersion) {
    strokeCache = cachedWcByStroke.get(strokeCacheId) ?? null;
    if (!strokeCache && populateCache) {
      strokeCache = new Map();
      cachedWcByStroke.set(strokeCacheId, strokeCache);
    }
  }

  cachedReadyScratch.length = 0;
  transientEntriesScratch.length = 0;
  const cachedReady = cachedReadyScratch;
  const transientEntries = transientEntriesScratch;
  const resolvedClipMask = clipMask ?? null;
  const softFlag = Boolean(softEdge);

  for (const entry of tiles) {
    const destX = entry.tx * WET_TILE_SIZE;
    const destY = entry.ty * WET_TILE_SIZE;

    if (strokeCache && getNeighborVersion && !isTransientTile?.(entry.tx, entry.ty)) {
      let hasTransient = false;
      if (softFlag) {
        scratchNeighborVersions[0] = entry.version;
        scratchNeighborVersions[1] = -1;
        scratchNeighborVersions[2] = -1;
        scratchNeighborVersions[3] = -1;
        scratchNeighborVersions[4] = -1;
      } else {
        hasTransient = readNeighborVersionsInto(
          entry.tx,
          entry.ty,
          entry.version,
          getNeighborVersion,
          scratchNeighborVersions
        );
      }
      if (!hasTransient) {
        const key = packTileKey(entry.tx, entry.ty);
        const existing = strokeCache.get(key);
        if (
          existing &&
          existing.entry === entry &&
          existing.clipMask === resolvedClipMask &&
          existing.softEdge === softFlag &&
          versionsMatch(existing.versions, scratchNeighborVersions)
        ) {
          cachedReady.push({ destX, destY, pair: existing.pair });
          continue;
        }
        if (populateCache) {
          const pair = existing?.pair ?? borrowCachedPair();
          if (pair) {
            const ok = buildWashAndRimIntoTargets({
              entry,
              destX,
              destY,
              getNeighborCanvas,
              granulation,
              clipMask,
              softEdge,
              pad,
              erode,
              washTarget: pair.washTarget,
              rimTarget: pair.rimTarget,
            });
            if (!ok) {
              strokeCache.delete(key);
              returnCachedPair(pair);
              continue;
            }
            if (existing) {
              existing.entry = entry;
              existing.versions[0] = scratchNeighborVersions[0];
              existing.versions[1] = scratchNeighborVersions[1];
              existing.versions[2] = scratchNeighborVersions[2];
              existing.versions[3] = scratchNeighborVersions[3];
              existing.versions[4] = scratchNeighborVersions[4];
              existing.clipMask = resolvedClipMask;
              existing.softEdge = softFlag;
              existing.pair = pair;
            } else {
              strokeCache.set(key, {
                entry,
                versions: [
                  scratchNeighborVersions[0],
                  scratchNeighborVersions[1],
                  scratchNeighborVersions[2],
                  scratchNeighborVersions[3],
                  scratchNeighborVersions[4],
                ],
                clipMask: resolvedClipMask,
                softEdge: softFlag,
                pair,
              });
            }
            cachedReady.push({ destX, destY, pair });
            continue;
          }
        }
      }
    }
    transientEntries.push(entry);
  }

  targetCtx.save();
  if (cachedReady.length > 0) {
    if (useHybridGlaze) {
      targetCtx.globalCompositeOperation = 'multiply';
      targetCtx.globalAlpha = glazeAlpha;
      for (let i = 0; i < cachedReady.length; i++) {
        const item = cachedReady[i];
        targetCtx.drawImage(item.pair.wash, item.destX, item.destY);
      }
    }
    targetCtx.globalCompositeOperation = useHybridGlaze ? 'source-over' : compositeOp;
    targetCtx.globalAlpha = washTopAlpha;
    for (let i = 0; i < cachedReady.length; i++) {
      const item = cachedReady[i];
      targetCtx.drawImage(item.pair.wash, item.destX, item.destY);
    }
    if (!softEdge) {
      targetCtx.globalAlpha = rimAlpha;
      for (let i = 0; i < cachedReady.length; i++) {
        const item = cachedReady[i];
        targetCtx.drawImage(item.pair.rim, item.destX, item.destY);
      }
    }
  }

  for (let i = 0; i < transientEntries.length; i++) {
    const entry = transientEntries[i];
    const destX = entry.tx * WET_TILE_SIZE;
    const destY = entry.ty * WET_TILE_SIZE;
    const ok = buildWashAndRimIntoTargets({
      entry,
      destX,
      destY,
      getNeighborCanvas,
      granulation,
      clipMask,
      softEdge,
      pad,
      erode,
      washTarget: wash,
      rimTarget: rim,
    });
    if (!ok) continue;
    if (useHybridGlaze) {
      targetCtx.globalCompositeOperation = 'multiply';
      targetCtx.globalAlpha = glazeAlpha;
      targetCtx.drawImage(wash.canvas, destX, destY);
      targetCtx.globalCompositeOperation = 'source-over';
      targetCtx.globalAlpha = washTopAlpha;
      targetCtx.drawImage(wash.canvas, destX, destY);
    } else {
      targetCtx.globalCompositeOperation = compositeOp;
      targetCtx.globalAlpha = washTopAlpha;
      targetCtx.drawImage(wash.canvas, destX, destY);
    }
    if (!softEdge) {
      targetCtx.globalCompositeOperation = useHybridGlaze ? 'source-over' : compositeOp;
      targetCtx.globalAlpha = rimAlpha;
      targetCtx.drawImage(rim.canvas, destX, destY);
    }
  }
  targetCtx.restore();
  cachedReadyScratch.length = 0;
  transientEntriesScratch.length = 0;

  trimWatercolorTailTilePool(MAX_TAIL_TILE_POOL);
}
