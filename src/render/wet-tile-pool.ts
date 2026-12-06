import { WET_TILE_POOL_CAP, WET_TILE_SIZE } from '../core/constants';

interface PoolTile {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

export interface StrokeTileEntry {
  tx: number;
  ty: number;
  tile: PoolTile;
}

/**
 * Sparse `256x256` tile-backed per-stroke scratch pool (`CANVAS-MEM-01`, hard cap 48 tiles = 12.58 MB).
 * Isolates concurrent multi-finger wet strokes, Stay-Inside-Lines regions, and `pointercancel`
 * rollbacks so lifting or canceling Finger 1 never corrupts Finger 2.
 */
export class WetTilePool {
  private freeTiles: PoolTile[] = [];
  private allocatedCount = 0;
  private sessions = new Map<number, Map<string, StrokeTileEntry>>();

  private borrowTile(): PoolTile | null {
    const recycled = this.freeTiles.pop();
    if (recycled) {
      recycled.ctx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
      return recycled;
    }
    if (this.allocatedCount >= WET_TILE_POOL_CAP) {
      return null;
    }
    const canvas = document.createElement('canvas');
    canvas.width = WET_TILE_SIZE;
    canvas.height = WET_TILE_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    this.allocatedCount += 1;
    return { canvas, ctx };
  }

  beginStroke(pointerId: number): void {
    if (!this.sessions.has(pointerId)) {
      this.sessions.set(pointerId, new Map());
    }
  }

  /**
   * Ensures every `256x256` tile intersecting `[minX..maxX, minY..maxY]` is checked out
   * for `pointerId` and returns them in tile-grid coordinates.
   */
  touchBounds(
    pointerId: number,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    canvasWidth: number,
    canvasHeight: number
  ): StrokeTileEntry[] {
    let map = this.sessions.get(pointerId);
    if (!map) {
      map = new Map();
      this.sessions.set(pointerId, map);
    }

    const tx0 = Math.max(0, Math.floor(minX / WET_TILE_SIZE));
    const ty0 = Math.max(0, Math.floor(minY / WET_TILE_SIZE));
    const tx1 = Math.min(Math.floor((canvasWidth - 1) / WET_TILE_SIZE), Math.floor(maxX / WET_TILE_SIZE));
    const ty1 = Math.min(Math.floor((canvasHeight - 1) / WET_TILE_SIZE), Math.floor(maxY / WET_TILE_SIZE));

    const touched: StrokeTileEntry[] = [];
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const key = `${tx}:${ty}`;
        let entry = map.get(key);
        if (!entry) {
          const tile = this.borrowTile();
          if (!tile) continue;
          entry = { tx, ty, tile };
          map.set(key, entry);
        }
        touched.push(entry);
      }
    }
    return touched;
  }

  getStrokeTiles(pointerId: number): StrokeTileEntry[] {
    const map = this.sessions.get(pointerId);
    return map ? [...map.values()] : [];
  }

  getAllActiveTiles(): Array<{ pointerId: number; entry: StrokeTileEntry }> {
    const out: Array<{ pointerId: number; entry: StrokeTileEntry }> = [];
    for (const [pointerId, map] of this.sessions.entries()) {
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
    clipMask?: HTMLCanvasElement | null
  ): void {
    const map = this.sessions.get(pointerId);
    if (!map) return;

    targetCtx.save();
    targetCtx.globalCompositeOperation = compositeOp;
    targetCtx.globalAlpha = alpha;
    for (const entry of map.values()) {
      if (clipMask) {
        entry.tile.ctx.save();
        entry.tile.ctx.globalCompositeOperation = 'destination-in';
        entry.tile.ctx.drawImage(
          clipMask,
          entry.tx * WET_TILE_SIZE,
          entry.ty * WET_TILE_SIZE,
          WET_TILE_SIZE,
          WET_TILE_SIZE,
          0,
          0,
          WET_TILE_SIZE,
          WET_TILE_SIZE
        );
        entry.tile.ctx.restore();
      }
      targetCtx.drawImage(entry.tile.canvas, entry.tx * WET_TILE_SIZE, entry.ty * WET_TILE_SIZE);
      this.freeTiles.push(entry.tile);
    }
    targetCtx.restore();
    this.sessions.delete(pointerId);
  }

  rollbackStroke(pointerId: number): void {
    const map = this.sessions.get(pointerId);
    if (!map) return;
    for (const entry of map.values()) {
      entry.tile.ctx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
      this.freeTiles.push(entry.tile);
    }
    this.sessions.delete(pointerId);
  }

  getAllocatedTileCount(): number {
    return this.allocatedCount;
  }

  getInUseTileCount(): number {
    let count = 0;
    for (const map of this.sessions.values()) count += map.size;
    return count;
  }

  getBackingStoreBytes(): number {
    return this.allocatedCount * WET_TILE_SIZE * WET_TILE_SIZE * 4;
  }

  disposeAll(): void {
    for (const map of this.sessions.values()) {
      for (const entry of map.values()) {
        entry.tile.canvas.width = 0;
        entry.tile.canvas.height = 0;
      }
    }
    this.sessions.clear();
    for (const tile of this.freeTiles) {
      tile.canvas.width = 0;
      tile.canvas.height = 0;
    }
    this.freeTiles = [];
    this.allocatedCount = 0;
  }
}
