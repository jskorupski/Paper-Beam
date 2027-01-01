import { MAX_BACKING_STORE_BYTES, WET_TILE_POOL_CAP, WET_TILE_SIZE } from '../core/constants';
import type { RegionClipMask } from '../core/region-mask';

interface PoolTile {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

export interface StrokeTileEntry {
  tx: number;
  ty: number;
  tile: PoolTile;
  version: number;
}

export interface ClipTileIntersection {
  sx: number;
  sy: number;
  dx: number;
  dy: number;
  w: number;
  h: number;
}

export function computeClipTileIntersection(
  tx: number,
  ty: number,
  clipMask: RegionClipMask
): ClipTileIntersection | null {
  const tileX = tx * WET_TILE_SIZE;
  const tileY = ty * WET_TILE_SIZE;
  const ix0 = Math.max(tileX, clipMask.offsetX);
  const iy0 = Math.max(tileY, clipMask.offsetY);
  const ix1 = Math.min(tileX + WET_TILE_SIZE, clipMask.offsetX + clipMask.width);
  const iy1 = Math.min(tileY + WET_TILE_SIZE, clipMask.offsetY + clipMask.height);
  const w = ix1 - ix0;
  const h = iy1 - iy0;
  if (w <= 0 || h <= 0) return null;
  return {
    sx: ix0 - clipMask.offsetX,
    sy: iy0 - clipMask.offsetY,
    dx: ix0 - tileX,
    dy: iy0 - tileY,
    w,
    h,
  };
}

/**
 * Masks `tileCtx` (`WET_TILE_SIZE x WET_TILE_SIZE`) in-place against `clipMask`.
 * Returns `false` if the tile does not intersect `clipMask` (and clears the tile).
 */
export function maskTileCtxWithClip(
  tileCtx: CanvasRenderingContext2D,
  tx: number,
  ty: number,
  clipMask: RegionClipMask
): boolean {
  const rect = computeClipTileIntersection(tx, ty, clipMask);
  if (!rect) {
    tileCtx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
    return false;
  }
  if (rect.dx > 0) tileCtx.clearRect(0, 0, rect.dx, WET_TILE_SIZE);
  if (rect.dx + rect.w < WET_TILE_SIZE) {
    tileCtx.clearRect(rect.dx + rect.w, 0, WET_TILE_SIZE - (rect.dx + rect.w), WET_TILE_SIZE);
  }
  if (rect.dy > 0) tileCtx.clearRect(rect.dx, 0, rect.w, rect.dy);
  if (rect.dy + rect.h < WET_TILE_SIZE) {
    tileCtx.clearRect(rect.dx, rect.dy + rect.h, rect.w, WET_TILE_SIZE - (rect.dy + rect.h));
  }
  tileCtx.save();
  tileCtx.globalCompositeOperation = 'destination-in';
  tileCtx.globalAlpha = 1;
  tileCtx.drawImage(clipMask.canvas, rect.sx, rect.sy, rect.w, rect.h, rect.dx, rect.dy, rect.w, rect.h);
  tileCtx.restore();
  return true;
}

const DEFAULT_WARM_FREE_TILE_RESERVE = 32;
const SYMMETRY_WARM_FREE_TILE_RESERVE = 96;

export function packTileKey(tx: number, ty: number): number {
  return ((tx + 1024) << 12) | ((ty + 1024) & 0xfff);
}

/**
 * Sparse `128x128` tile-backed per-stroke scratch pool (`CANVAS-MEM-01`, soft cap 192 tiles = 12.58 MB).
 * Allows bounded temporary overflow under the 96 MB registry ceiling mid-stroke and trims back on release.
 */
export class WetTilePool {
  #freeTiles: PoolTile[] = [];
  #allocatedCount = 0;
  #warmReserve = DEFAULT_WARM_FREE_TILE_RESERVE;
  #sessions = new Map<number, Map<number, StrokeTileEntry>>();

  readonly #getExternalBytes: () => number;
  readonly #onMemoryPressure?: () => void;

  constructor(getExternalBytes: () => number = () => 0, onMemoryPressure?: () => void) {
    this.#getExternalBytes = getExternalBytes;
    this.#onMemoryPressure = onMemoryPressure;
  }

  setSymmetryWarmReserve(active: boolean): void {
    this.#warmReserve = active ? SYMMETRY_WARM_FREE_TILE_RESERVE : DEFAULT_WARM_FREE_TILE_RESERVE;
    if (!active) {
      this.#trimExcessFreeTiles();
    }
  }

  #borrowTile(): PoolTile | null {
    const recycled = this.#freeTiles.pop();
    if (recycled) {
      return recycled;
    }
    const tileBytes = WET_TILE_SIZE * WET_TILE_SIZE * 4;
    if (this.#getExternalBytes() + this.getBackingStoreBytes() + tileBytes > MAX_BACKING_STORE_BYTES) {
      this.#onMemoryPressure?.();
      if (this.#getExternalBytes() + this.getBackingStoreBytes() + tileBytes > MAX_BACKING_STORE_BYTES) {
        return null;
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = WET_TILE_SIZE;
    canvas.height = WET_TILE_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    this.#allocatedCount += 1;
    return { canvas, ctx };
  }

  #trimExcessFreeTiles(): void {
    while (
      this.#freeTiles.length > this.#warmReserve ||
      (this.#allocatedCount > WET_TILE_POOL_CAP && this.#freeTiles.length > 0)
    ) {
      const excess = this.#freeTiles.pop();
      if (!excess) break;
      excess.canvas.width = 0;
      excess.canvas.height = 0;
      this.#allocatedCount -= 1;
    }
  }

  beginStroke(pointerId: number): void {
    if (!this.#sessions.has(pointerId)) {
      this.#sessions.set(pointerId, new Map());
    }
  }

  /**
   * Ensures every `128x128` tile intersecting `[minX..maxX, minY..maxY]` is checked out into `out`
   * without allocating temporary arrays; returns the number of entries written.
   */
  touchBoundsInto(
    pointerId: number,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    canvasWidth: number,
    canvasHeight: number,
    out: StrokeTileEntry[]
  ): number {
    let map = this.#sessions.get(pointerId);
    if (!map) {
      map = new Map();
      this.#sessions.set(pointerId, map);
    }

    const tx0 = Math.max(0, Math.floor(minX / WET_TILE_SIZE));
    const ty0 = Math.max(0, Math.floor(minY / WET_TILE_SIZE));
    const tx1 = Math.min(Math.floor((canvasWidth - 1) / WET_TILE_SIZE), Math.floor(maxX / WET_TILE_SIZE));
    const ty1 = Math.min(Math.floor((canvasHeight - 1) / WET_TILE_SIZE), Math.floor(maxY / WET_TILE_SIZE));

    let count = 0;
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const key = packTileKey(tx, ty);
        let entry = map.get(key);
        if (!entry) {
          const tile = this.#borrowTile();
          if (!tile) continue;
          entry = { tx, ty, tile, version: 0 };
          map.set(key, entry);
        }
        out[count++] = entry;
      }
    }
    return count;
  }

  touchBounds(
    pointerId: number,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    canvasWidth: number,
    canvasHeight: number
  ): StrokeTileEntry[] {
    const out: StrokeTileEntry[] = [];
    const count = this.touchBoundsInto(pointerId, minX, minY, maxX, maxY, canvasWidth, canvasHeight, out);
    out.length = count;
    return out;
  }

  getStrokeTiles(pointerId: number): StrokeTileEntry[] {
    const map = this.#sessions.get(pointerId);
    return map ? [...map.values()] : [];
  }

  getStrokeTileMap(pointerId: number): ReadonlyMap<number, StrokeTileEntry> | undefined {
    return this.#sessions.get(pointerId);
  }

  getStrokeTile(pointerId: number, tx: number, ty: number): StrokeTileEntry | undefined {
    return this.#sessions.get(pointerId)?.get(packTileKey(tx, ty));
  }

  getAllActiveTiles(): Array<{ pointerId: number; entry: StrokeTileEntry }> {
    const out: Array<{ pointerId: number; entry: StrokeTileEntry }> = [];
    for (const [pointerId, map] of this.#sessions.entries()) {
      for (const entry of map.values()) {
        out.push({ pointerId, entry });
      }
    }
    return out;
  }

  commitStroke(
    pointerId: number,
    targetCtx: CanvasRenderingContext2D,
    compositeOp: GlobalCompositeOperation,
    alpha: number,
    clipMask?: RegionClipMask | null,
    retainTiles = false
  ): void {
    const map = this.#sessions.get(pointerId);
    if (!map) return;

    targetCtx.save();
    targetCtx.globalCompositeOperation = compositeOp;
    targetCtx.globalAlpha = alpha;
    for (const entry of map.values()) {
      if (clipMask && !maskTileCtxWithClip(entry.tile.ctx, entry.tx, entry.ty, clipMask)) {
        if (!retainTiles) {
          entry.tile.ctx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
          this.#freeTiles.push(entry.tile);
        }
        continue;
      }
      targetCtx.drawImage(entry.tile.canvas, entry.tx * WET_TILE_SIZE, entry.ty * WET_TILE_SIZE);
      if (!retainTiles) {
        entry.tile.ctx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
        this.#freeTiles.push(entry.tile);
      }
    }
    targetCtx.restore();
    if (!retainTiles) {
      this.#sessions.delete(pointerId);
      this.#trimExcessFreeTiles();
    }
  }

  rollbackStroke(pointerId: number): void {
    const map = this.#sessions.get(pointerId);
    if (!map) return;
    for (const entry of map.values()) {
      entry.tile.ctx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
      this.#freeTiles.push(entry.tile);
    }
    this.#sessions.delete(pointerId);
    this.#trimExcessFreeTiles();
  }

  getAllocatedTileCount(): number {
    return this.#allocatedCount;
  }

  getInUseTileCount(): number {
    let count = 0;
    for (const map of this.#sessions.values()) count += map.size;
    return count;
  }

  getBackingStoreBytes(): number {
    return this.#allocatedCount * WET_TILE_SIZE * WET_TILE_SIZE * 4;
  }

  disposeAll(): void {
    for (const map of this.#sessions.values()) {
      for (const entry of map.values()) {
        entry.tile.canvas.width = 0;
        entry.tile.canvas.height = 0;
      }
    }
    this.#sessions.clear();
    for (const tile of this.#freeTiles) {
      tile.canvas.width = 0;
      tile.canvas.height = 0;
    }
    this.#freeTiles = [];
    this.#allocatedCount = 0;
  }
}
