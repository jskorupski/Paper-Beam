import { UNDO_DEPTH_BY_TIER, UNDO_MAX_BYTES, WET_TILE_SIZE } from '../core/constants';
import {
  compressRgba32,
  decompressRgba32Into,
  encodeBlankRle,
  isAllTransparentRgba,
} from '../core/rle-codec';
import type { LayerMetaSnapshot, PaperId, StickerInstance, StudioTier } from '../core/types';
import type { TileBounds, TileCoord } from './tile-store';

export const UNDO_TILE_SIZE = WET_TILE_SIZE;

export interface CompressedUndoTile {
  layer: number;
  tx: number;
  ty: number;
  w: number;
  h: number;
  rleBytes: Uint8Array;
  isEmpty: boolean;
}

export interface UndoSceneSnapshot {
  paperId: PaperId;
  coloringPageId: string | null;
  lineArtVisible: boolean;
  activeLayerIndex: number;
  layers: LayerMetaSnapshot[];
  stickers: StickerInstance[];
}

export interface TileUndoEntry {
  commandCursorDelta: number;
  bytes: number;
  beforeScene: UndoSceneSnapshot;
  afterScene: UndoSceneSnapshot;
  beforeTiles: CompressedUndoTile[];
  afterTiles: CompressedUndoTile[];
  swapLayers?: { from: number; to: number };
}

export interface TileUndoResult {
  changed: boolean;
  scene: UndoSceneSnapshot;
  dirtyUndoTiles: TileCoord[];
  commandCursorDelta: number;
  coloringChanged: boolean;
  swapLayers?: { from: number; to: number };
}

let undoStagingCanvas: HTMLCanvasElement | null = null;
let undoStagingCtx: CanvasRenderingContext2D | null = null;

function getUndoStaging(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  if (!undoStagingCanvas) {
    undoStagingCanvas = document.createElement('canvas');
    undoStagingCanvas.width = UNDO_TILE_SIZE;
    undoStagingCanvas.height = UNDO_TILE_SIZE;
    undoStagingCtx = undoStagingCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!undoStagingCtx) return null;
  return { canvas: undoStagingCanvas, ctx: undoStagingCtx };
}

export function disposeTileUndoScratch(): void {
  if (undoStagingCanvas) {
    undoStagingCanvas.width = 0;
    undoStagingCanvas.height = 0;
  }
  undoStagingCanvas = null;
  undoStagingCtx = null;
}

export function cloneUndoScene(scene: UndoSceneSnapshot): UndoSceneSnapshot {
  return {
    paperId: scene.paperId,
    coloringPageId: scene.coloringPageId,
    lineArtVisible: scene.lineArtVisible,
    activeLayerIndex: scene.activeLayerIndex,
    layers: scene.layers.map((l) => ({ ...l })),
    stickers: scene.stickers.map((s) => ({ ...s })),
  };
}

export function getTouchedUndoTileCoords(
  bounds: TileBounds,
  logicalWidth: number,
  logicalHeight: number,
  layers: readonly number[]
): TileCoord[] {
  if (logicalWidth <= 0 || logicalHeight <= 0 || layers.length === 0) return [];
  const maxTx = Math.floor((logicalWidth - 1) / UNDO_TILE_SIZE);
  const maxTy = Math.floor((logicalHeight - 1) / UNDO_TILE_SIZE);
  const tx0 = Math.max(0, Math.min(maxTx, Math.floor(bounds.minX / UNDO_TILE_SIZE)));
  const ty0 = Math.max(0, Math.min(maxTy, Math.floor(bounds.minY / UNDO_TILE_SIZE)));
  const tx1 = Math.max(tx0, Math.min(maxTx, Math.floor(bounds.maxX / UNDO_TILE_SIZE)));
  const ty1 = Math.max(ty0, Math.min(maxTy, Math.floor(bounds.maxY / UNDO_TILE_SIZE)));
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

export function getAllUndoTileCoords(
  logicalWidth: number,
  logicalHeight: number,
  layers: readonly number[]
): TileCoord[] {
  return getTouchedUndoTileCoords(
    { minX: 0, minY: 0, maxX: Math.max(0, logicalWidth - 1), maxY: Math.max(0, logicalHeight - 1) },
    logicalWidth,
    logicalHeight,
    layers
  );
}

/**
 * Synchronously captures compressed `128x128` RLE tiles for the requested coordinates.
 */
export function captureCompressedUndoTile(
  layerCanvas: HTMLCanvasElement,
  layer: number,
  tx: number,
  ty: number,
  logicalWidth: number,
  logicalHeight: number
): CompressedUndoTile | null {
  const staging = getUndoStaging();
  if (!staging) return null;
  const ox = tx * UNDO_TILE_SIZE;
  const oy = ty * UNDO_TILE_SIZE;
  const w = Math.min(UNDO_TILE_SIZE, logicalWidth - ox);
  const h = Math.min(UNDO_TILE_SIZE, logicalHeight - oy);
  if (w <= 0 || h <= 0) return null;

  staging.ctx.clearRect(0, 0, w, h);
  staging.ctx.drawImage(layerCanvas, ox, oy, w, h, 0, 0, w, h);
  const imgData = staging.ctx.getImageData(0, 0, w, h);
  const rgba = new Uint32Array(imgData.data.buffer);
  const isEmpty = isAllTransparentRgba(rgba);
  return {
    layer,
    tx,
    ty,
    w,
    h,
    rleBytes: isEmpty ? encodeBlankRle(rgba.length) : compressRgba32(rgba),
    isEmpty,
  };
}

export function captureCompressedUndoTiles(
  layers: readonly HTMLCanvasElement[],
  coords: readonly TileCoord[],
  logicalWidth: number,
  logicalHeight: number,
  layerHasPixels?: readonly boolean[]
): CompressedUndoTile[] {
  const out: CompressedUndoTile[] = [];
  for (const c of coords) {
    const layerCanvas = layers[c.layer];
    if (!layerCanvas) continue;
    const ox = c.tx * UNDO_TILE_SIZE;
    const oy = c.ty * UNDO_TILE_SIZE;
    const w = Math.min(UNDO_TILE_SIZE, logicalWidth - ox);
    const h = Math.min(UNDO_TILE_SIZE, logicalHeight - oy);
    if (w <= 0 || h <= 0) continue;

    if (layerHasPixels && layerHasPixels[c.layer] === false) {
      out.push({
        layer: c.layer,
        tx: c.tx,
        ty: c.ty,
        w,
        h,
        rleBytes: encodeBlankRle(w * h),
        isEmpty: true,
      });
      continue;
    }

    const tile = captureCompressedUndoTile(layerCanvas, c.layer, c.tx, c.ty, logicalWidth, logicalHeight);
    if (tile) out.push(tile);
  }
  return out;
}

export function restoreCompressedUndoTiles(
  tiles: readonly CompressedUndoTile[],
  layerCtxs: readonly CanvasRenderingContext2D[],
  logicalWidth: number,
  logicalHeight: number
): TileCoord[] {
  const staging = getUndoStaging();
  const dirty: TileCoord[] = [];
  for (const tile of tiles) {
    const targetCtx = layerCtxs[tile.layer];
    if (!targetCtx) continue;
    const ox = tile.tx * UNDO_TILE_SIZE;
    const oy = tile.ty * UNDO_TILE_SIZE;
    const drawW = Math.min(tile.w, logicalWidth - ox);
    const drawH = Math.min(tile.h, logicalHeight - oy);
    if (drawW <= 0 || drawH <= 0) continue;

    targetCtx.save();
    targetCtx.setTransform(1, 0, 0, 1, 0, 0);
    if (tile.isEmpty) {
      targetCtx.clearRect(ox, oy, drawW, drawH);
    } else if (staging) {
      const imgData = staging.ctx.createImageData(tile.w, tile.h);
      decompressRgba32Into(tile.rleBytes, new Uint32Array(imgData.data.buffer));
      staging.ctx.putImageData(imgData, 0, 0);
      targetCtx.clearRect(ox, oy, drawW, drawH);
      targetCtx.globalCompositeOperation = 'source-over';
      targetCtx.globalAlpha = 1;
      targetCtx.drawImage(staging.canvas, 0, 0, drawW, drawH, ox, oy, drawW, drawH);
    }
    targetCtx.restore();
    dirty.push({ layer: tile.layer, tx: tile.tx, ty: tile.ty });
  }
  return dirty;
}

function estimateEntryBytes(entry: Omit<TileUndoEntry, 'bytes'>): number {
  let total = 256;
  for (const t of entry.beforeTiles) total += t.rleBytes.byteLength + 48;
  for (const t of entry.afterTiles) total += t.rleBytes.byteLength + 48;
  return total;
}

/**
 * Copy-on-Write touched-tile (`128x128`) session Undo/Redo manager (`1-4 ms` undo, `24 MB` cap).
 */
export class TileUndoManager {
  private entries: TileUndoEntry[] = [];
  private cursor = 0; // index of next push (= undo depth)
  private totalBytes = 0;

  canUndo(): boolean {
    return this.cursor > 0;
  }

  canRedo(): boolean {
    return this.cursor < this.entries.length;
  }

  getUndoDepth(): number {
    return this.cursor;
  }

  getRedoDepth(): number {
    return this.entries.length - this.cursor;
  }

  getTotalBytes(): number {
    return this.totalBytes;
  }

  clear(): void {
    this.entries = [];
    this.cursor = 0;
    this.totalBytes = 0;
  }

  push(raw: Omit<TileUndoEntry, 'bytes'>, tier: StudioTier): void {
    // Discard redo tail when branching after undo
    if (this.cursor < this.entries.length) {
      for (let i = this.cursor; i < this.entries.length; i++) {
        this.totalBytes -= this.entries[i].bytes;
      }
      this.entries.length = this.cursor;
    }

    const bytes = estimateEntryBytes(raw);
    const entry: TileUndoEntry = {
      ...raw,
      beforeScene: cloneUndoScene(raw.beforeScene),
      afterScene: cloneUndoScene(raw.afterScene),
      bytes,
    };
    this.entries.push(entry);
    this.cursor = this.entries.length;
    this.totalBytes += bytes;

    const maxDepth = UNDO_DEPTH_BY_TIER[tier];
    while (this.entries.length > maxDepth || (this.entries.length > 1 && this.totalBytes > UNDO_MAX_BYTES)) {
      const dropped = this.entries.shift();
      if (!dropped) break;
      this.totalBytes = Math.max(0, this.totalBytes - dropped.bytes);
      this.cursor = Math.max(0, this.cursor - 1);
    }
  }

  undo(
    layerCtxs: readonly CanvasRenderingContext2D[],
    logicalWidth: number,
    logicalHeight: number
  ): TileUndoResult | null {
    if (this.cursor <= 0) return null;
    this.cursor -= 1;
    const entry = this.entries[this.cursor];
    const dirtyUndoTiles = restoreCompressedUndoTiles(
      entry.beforeTiles,
      layerCtxs,
      logicalWidth,
      logicalHeight
    );
    return {
      changed: true,
      scene: cloneUndoScene(entry.beforeScene),
      dirtyUndoTiles,
      commandCursorDelta: entry.commandCursorDelta === 0 ? 0 : -entry.commandCursorDelta,
      coloringChanged: entry.beforeScene.coloringPageId !== entry.afterScene.coloringPageId,
      swapLayers: entry.swapLayers ? { from: entry.swapLayers.to, to: entry.swapLayers.from } : undefined,
    };
  }

  redo(
    layerCtxs: readonly CanvasRenderingContext2D[],
    logicalWidth: number,
    logicalHeight: number
  ): TileUndoResult | null {
    if (this.cursor >= this.entries.length) return null;
    const entry = this.entries[this.cursor];
    this.cursor += 1;
    const dirtyUndoTiles = restoreCompressedUndoTiles(
      entry.afterTiles,
      layerCtxs,
      logicalWidth,
      logicalHeight
    );
    return {
      changed: true,
      scene: cloneUndoScene(entry.afterScene),
      dirtyUndoTiles,
      commandCursorDelta: entry.commandCursorDelta,
      coloringChanged: entry.beforeScene.coloringPageId !== entry.afterScene.coloringPageId,
      swapLayers: entry.swapLayers,
    };
  }
}
