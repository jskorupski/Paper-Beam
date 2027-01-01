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

const PERSIST_BATCH_COLS = 4;
const PERSIST_BATCH_MAX_TILES = 16;

interface QueuedPersistTile {
  index: number;
  coord: TileCoord;
  ox: number;
  oy: number;
  w: number;
  h: number;
}

function capturePersistLayerBatched(
  layerCanvas: HTMLCanvasElement,
  items: readonly QueuedPersistTile[],
  jobs: Array<{ coord: TileCoord; w: number; h: number; rgba: Uint32Array } | undefined>
): void {
  if (typeof document === 'undefined' || items.length === 0) return;
  const atlas = document.createElement('canvas');
  try {
    for (let start = 0; start < items.length; start += PERSIST_BATCH_MAX_TILES) {
      const chunk = items.slice(start, start + PERSIST_BATCH_MAX_TILES);
      const cols = Math.min(PERSIST_BATCH_COLS, chunk.length);
      const rows = Math.ceil(chunk.length / cols);
      const atlasW = cols * PERSIST_TILE_SIZE;
      const atlasH = rows * PERSIST_TILE_SIZE;
      atlas.width = atlasW;
      atlas.height = atlasH;
      const atlasCtx = atlas.getContext('2d', { willReadFrequently: true });
      if (!atlasCtx) return;

      atlasCtx.clearRect(0, 0, atlasW, atlasH);
      for (let i = 0; i < chunk.length; i++) {
        const item = chunk[i];
        const slotX = (i % cols) * PERSIST_TILE_SIZE;
        const slotY = Math.floor(i / cols) * PERSIST_TILE_SIZE;
        atlasCtx.drawImage(layerCanvas, item.ox, item.oy, item.w, item.h, slotX, slotY, item.w, item.h);
      }
      const imgData = atlasCtx.getImageData(0, 0, atlasW, atlasH);
      const src32 = new Uint32Array(imgData.data.buffer, imgData.data.byteOffset, atlasW * atlasH);

      for (let i = 0; i < chunk.length; i++) {
        const item = chunk[i];
        const slotX = (i % cols) * PERSIST_TILE_SIZE;
        const slotY = Math.floor(i / cols) * PERSIST_TILE_SIZE;
        const tileRgba = new Uint32Array(item.w * item.h);
        for (let y = 0; y < item.h; y++) {
          const srcOff = (slotY + y) * atlasW + slotX;
          tileRgba.set(src32.subarray(srcOff, srcOff + item.w), y * item.w);
        }
        jobs[item.index] = { coord: item.coord, w: item.w, h: item.h, rgba: tileRgba };
      }
    }
  } finally {
    atlas.width = 0;
    atlas.height = 0;
  }
}

/**
 * Captures and compresses the specified `256x256` tiles from live paint layers using batched
 * GPU-to-CPU readback atlases (1 readback per 16-tile chunk) to eliminate `pointerup` frame drops.
 */
export async function capturePersistTiles(
  layers: readonly HTMLCanvasElement[],
  coords: readonly TileCoord[],
  artworkId: string,
  logicalWidth: number,
  logicalHeight: number
): Promise<{ upserts: StoredTileRecord[]; deletes: TileCoord[] }> {
  if (coords.length === 0) return { upserts: [], deletes: [] };

  const byLayer = new Map<number, QueuedPersistTile[]>();
  const rawJobs = new Array<{ coord: TileCoord; w: number; h: number; rgba: Uint32Array } | undefined>(
    coords.length
  );

  for (let i = 0; i < coords.length; i++) {
    const coord = coords[i];
    const layerCanvas = layers[coord.layer];
    if (!layerCanvas || layerCanvas.width <= 0 || layerCanvas.height <= 0) continue;
    const ox = coord.tx * PERSIST_TILE_SIZE;
    const oy = coord.ty * PERSIST_TILE_SIZE;
    const w = Math.min(PERSIST_TILE_SIZE, logicalWidth - ox);
    const h = Math.min(PERSIST_TILE_SIZE, logicalHeight - oy);
    if (w <= 0 || h <= 0) continue;
    let list = byLayer.get(coord.layer);
    if (!list) {
      list = [];
      byLayer.set(coord.layer, list);
    }
    list.push({ index: i, coord, ox, oy, w, h });
  }

  for (const [layer, items] of byLayer) {
    const layerCanvas = layers[layer];
    if (!layerCanvas) continue;
    if (items.length === 1) {
      const staging = getTileStaging();
      if (!staging) continue;
      const item = items[0];
      staging.ctx.clearRect(0, 0, item.w, item.h);
      staging.ctx.drawImage(layerCanvas, item.ox, item.oy, item.w, item.h, 0, 0, item.w, item.h);
      const imgData = staging.ctx.getImageData(0, 0, item.w, item.h);
      rawJobs[item.index] = {
        coord: item.coord,
        w: item.w,
        h: item.h,
        rgba: new Uint32Array(imgData.data.buffer),
      };
    } else {
      capturePersistLayerBatched(layerCanvas, items, rawJobs);
    }
  }

  const jobs = rawJobs.filter(
    (j): j is { coord: TileCoord; w: number; h: number; rgba: Uint32Array } => j !== undefined
  );
  if (jobs.length === 0) return { upserts: [], deletes: [] };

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
  logicalHeight: number,
  isCancelled?: () => boolean
): Promise<boolean[]> {
  const hasPixels = layerCtxs.map(() => false);
  if (isCancelled?.()) return hasPixels;

  let decodedBuffers: Uint32Array[] = [];
  if (tiles.length > 0) {
    decodedBuffers = await Promise.all(
      tiles.map(async (tile) => {
        if (
          !Number.isInteger(tile.w) ||
          !Number.isInteger(tile.h) ||
          tile.w < 1 ||
          tile.w > PERSIST_TILE_SIZE ||
          tile.h < 1 ||
          tile.h > PERSIST_TILE_SIZE ||
          !Number.isInteger(tile.tx) ||
          !Number.isInteger(tile.ty) ||
          tile.tx < 0 ||
          tile.ty < 0
        ) {
          throw new Error(`Invalid persisted tile dimensions (${tile.w}x${tile.h} at ${tile.tx},${tile.ty})`);
        }
        const out = new Uint32Array(tile.w * tile.h);
        await decodeTileRgbaInto(tile.codec, tile.bytes, out);
        return out;
      })
    );
    if (isCancelled?.()) return hasPixels;
  }

  for (const ctx of layerCtxs) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, logicalWidth, logicalHeight);
    ctx.restore();
  }
  if (tiles.length === 0) return hasPixels;

  const staging = getTileStaging();
  if (!staging) return hasPixels;

  // Reuse one ImageData per distinct tile dimension (at most 4: full, right, bottom, corner).
  const imgDataBySize = new Map<string, { imgData: ImageData; u32: Uint32Array }>();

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

    const sizeKey = `${tile.w}x${tile.h}`;
    let slot = imgDataBySize.get(sizeKey);
    if (!slot) {
      const created = staging.ctx.createImageData(tile.w, tile.h);
      slot = {
        imgData: created,
        u32: new Uint32Array(created.data.buffer, created.data.byteOffset, tile.w * tile.h),
      };
      imgDataBySize.set(sizeKey, slot);
    }
    slot.u32.set(decodedBuffers[i]);
    staging.ctx.putImageData(slot.imgData, 0, 0);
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
