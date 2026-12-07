import { decodeTileRgbaInto, encodeTileRgbaAsync, PERSIST_TILE_SIZE } from '../core/tile-codec';
import type { StoredArtworkMeta, StoredTileRecord } from '../core/types';

export interface TileCoord {
  layer: number;
  tx: number;
  ty: number;
}

export interface TileBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface WarmNotebookEntry {
  artworkId: string;
  meta: StoredArtworkMeta;
  tiles: StoredTileRecord[];
  storedCommandCount: number;
  revision: number;
  approxBytes: number;
}

const MAX_WARM_CACHE_BYTES = 6 * 1024 * 1024;

let tileStagingCanvas: HTMLCanvasElement | null = null;
let tileStagingCtx: CanvasRenderingContext2D | null = null;

function getTileStaging(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  if (!tileStagingCanvas) {
    tileStagingCanvas = document.createElement('canvas');
    tileStagingCanvas.width = PERSIST_TILE_SIZE;
    tileStagingCanvas.height = PERSIST_TILE_SIZE;
    tileStagingCtx = tileStagingCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!tileStagingCtx) return null;
  return { canvas: tileStagingCanvas, ctx: tileStagingCtx };
}

export function disposeTileStoreScratch(): void {
  if (tileStagingCanvas) {
    tileStagingCanvas.width = 0;
    tileStagingCanvas.height = 0;
  }
  tileStagingCanvas = null;
  tileStagingCtx = null;
}

/**
 * Returns deduplicated `256x256` persistent tile coordinates intersecting `bounds` across `layers`.
 */
export function getTouchedPersistTileCoords(
  bounds: TileBounds,
  logicalWidth: number,
  logicalHeight: number,
  layers: readonly number[]
): TileCoord[] {
  if (logicalWidth <= 0 || logicalHeight <= 0 || layers.length === 0) return [];
  const maxTx = Math.floor((logicalWidth - 1) / PERSIST_TILE_SIZE);
  const maxTy = Math.floor((logicalHeight - 1) / PERSIST_TILE_SIZE);
  const tx0 = Math.max(0, Math.min(maxTx, Math.floor(bounds.minX / PERSIST_TILE_SIZE)));
  const ty0 = Math.max(0, Math.min(maxTy, Math.floor(bounds.minY / PERSIST_TILE_SIZE)));
  const tx1 = Math.max(tx0, Math.min(maxTx, Math.floor(bounds.maxX / PERSIST_TILE_SIZE)));
  const ty1 = Math.max(ty0, Math.min(maxTy, Math.floor(bounds.maxY / PERSIST_TILE_SIZE)));
  const out: TileCoord[] = [];
  for (const layer of layers) {
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        out.push({ layer, tx, ty });
      }
    }
  }
  return out;
}

/**
 * Converts `128x128` Undo tile coordinates to deduplicated `256x256` persistent tile coordinates.
 */
export function undoTilesToPersistCoords(
  coords: readonly TileCoord[],
  logicalWidth: number,
  logicalHeight: number
): TileCoord[] {
  const maxTx = Math.floor(Math.max(0, logicalWidth - 1) / PERSIST_TILE_SIZE);
  const maxTy = Math.floor(Math.max(0, logicalHeight - 1) / PERSIST_TILE_SIZE);
  const seen = new Set<string>();
  const out: TileCoord[] = [];
  for (const c of coords) {
    const ptx = Math.max(0, Math.min(maxTx, c.tx >> 1));
    const pty = Math.max(0, Math.min(maxTy, c.ty >> 1));
    const key = `${c.layer}:${ptx}:${pty}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ layer: c.layer, tx: ptx, ty: pty });
  }
  return out;
}

/**
 * Captures and compresses the specified `256x256` tiles from live paint layers through a single
 * `{ willReadFrequently: true }` staging canvas, separating non-empty upserts from blank deletes.
 */
export async function capturePersistTiles(
  layers: readonly HTMLCanvasElement[],
  coords: readonly TileCoord[],
  artworkId: string,
  logicalWidth: number,
  logicalHeight: number
): Promise<{ upserts: StoredTileRecord[]; deletes: TileCoord[] }> {
  const staging = getTileStaging();
  if (!staging || coords.length === 0) return { upserts: [], deletes: [] };

  const jobs: Array<{ coord: TileCoord; w: number; h: number; rgba: Uint32Array }> = [];
  for (const coord of coords) {
    const layerCanvas = layers[coord.layer];
    if (!layerCanvas || layerCanvas.width <= 0 || layerCanvas.height <= 0) continue;
    const ox = coord.tx * PERSIST_TILE_SIZE;
    const oy = coord.ty * PERSIST_TILE_SIZE;
    const w = Math.min(PERSIST_TILE_SIZE, logicalWidth - ox);
    const h = Math.min(PERSIST_TILE_SIZE, logicalHeight - oy);
    if (w <= 0 || h <= 0) continue;

    staging.ctx.clearRect(0, 0, w, h);
    staging.ctx.drawImage(layerCanvas, ox, oy, w, h, 0, 0, w, h);
    const imgData = staging.ctx.getImageData(0, 0, w, h);
    const rgba = new Uint32Array(imgData.data.buffer);
    jobs.push({ coord, w, h, rgba });
  }

  const encoded = await Promise.all(jobs.map((j) => encodeTileRgbaAsync(j.rgba)));
  const upserts: StoredTileRecord[] = [];
  const deletes: TileCoord[] = [];
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    const res = encoded[i];
    if (res.empty) {
      deletes.push(job.coord);
    } else {
      upserts.push({
        artworkId,
        layer: job.coord.layer,
        tx: job.coord.tx,
        ty: job.coord.ty,
        w: job.w,
        h: job.h,
        codec: res.codec,
        bytes: res.bytes,
      });
    }
  }
  return { upserts, deletes };
}

/**
 * Captures all non-empty `256x256` tiles across `layers` (skipping blank layers when known).
 */
export async function captureAllPersistTiles(
  layers: readonly HTMLCanvasElement[],
  artworkId: string,
  logicalWidth: number,
  logicalHeight: number,
  layerHasPixels?: readonly boolean[]
): Promise<StoredTileRecord[]> {
  const coords: TileCoord[] = [];
  const cols = Math.ceil(logicalWidth / PERSIST_TILE_SIZE);
  const rows = Math.ceil(logicalHeight / PERSIST_TILE_SIZE);
  for (let layer = 0; layer < layers.length; layer++) {
    if (layerHasPixels && !layerHasPixels[layer]) continue;
    for (let ty = 0; ty < rows; ty++) {
      for (let tx = 0; tx < cols; tx++) {
        coords.push({ layer, tx, ty });
      }
    }
  }
  const { upserts } = await capturePersistTiles(layers, coords, artworkId, logicalWidth, logicalHeight);
  return upserts;
}

/**
 * Decodes persisted tiles in parallel and blits them onto cleared `layerCtxs`, returning
 * per-layer non-empty flags so blank layers skip downstream readbacks.
 */
export async function restorePersistTilesToLayers(
  tiles: readonly StoredTileRecord[],
  layerCtxs: readonly CanvasRenderingContext2D[],
  logicalWidth: number,
  logicalHeight: number
): Promise<boolean[]> {
  for (const ctx of layerCtxs) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, logicalWidth, logicalHeight);
    ctx.restore();
  }
  const hasPixels = layerCtxs.map(() => false);
  if (tiles.length === 0) return hasPixels;

  const staging = getTileStaging();
  if (!staging) return hasPixels;

  const decodedBuffers = await Promise.all(
    tiles.map(async (tile) => {
      const out = new Uint32Array(tile.w * tile.h);
      await decodeTileRgbaInto(tile.codec, tile.bytes, out);
      return out;
    })
  );

  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i];
    const targetCtx = layerCtxs[tile.layer];
    if (!targetCtx) continue;
    const ox = tile.tx * PERSIST_TILE_SIZE;
    const oy = tile.ty * PERSIST_TILE_SIZE;
    if (ox >= logicalWidth || oy >= logicalHeight) continue;
    const drawW = Math.min(tile.w, logicalWidth - ox);
    const drawH = Math.min(tile.h, logicalHeight - oy);
    if (drawW <= 0 || drawH <= 0) continue;

    const imgData = staging.ctx.createImageData(tile.w, tile.h);
    new Uint32Array(imgData.data.buffer).set(decodedBuffers[i]);
    staging.ctx.putImageData(imgData, 0, 0);
    targetCtx.save();
    targetCtx.setTransform(1, 0, 0, 1, 0, 0);
    targetCtx.globalCompositeOperation = 'source-over';
    targetCtx.globalAlpha = 1;
    targetCtx.drawImage(staging.canvas, 0, 0, drawW, drawH, ox, oy, drawW, drawH);
    targetCtx.restore();
    hasPixels[tile.layer] = true;
  }

  return hasPixels;
}

/**
 * Single-slot compressed in-memory notebook cache (`<= 6 MB` JS, `0 MB` GPU) enabling
 * instant `< 25 ms` Draw<->Color sheet switching without keeping duplicate GPU canvases alive.
 */
export class WarmNotebookCache {
  private entry: WarmNotebookEntry | null = null;

  put(next: Omit<WarmNotebookEntry, 'approxBytes'>): void {
    let approxBytes = 256;
    for (const t of next.tiles) approxBytes += t.bytes.byteLength + 48;
    if (approxBytes > MAX_WARM_CACHE_BYTES) {
      if (this.entry?.artworkId === next.artworkId) this.entry = null;
      return;
    }
    this.entry = { ...next, approxBytes };
  }

  get(artworkId: string): WarmNotebookEntry | null {
    return this.entry?.artworkId === artworkId ? this.entry : null;
  }

  invalidate(artworkId: string): void {
    if (this.entry?.artworkId === artworkId) this.entry = null;
  }

  clear(): void {
    this.entry = null;
  }

  getApproxBytes(): number {
    return this.entry?.approxBytes ?? 0;
  }
}
