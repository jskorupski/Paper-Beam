import { UNDO_DEPTH_BY_TIER, UNDO_MAX_BYTES, WET_TILE_SIZE } from '../core/constants';
import {
  compressRgba32,
  decompressRgba32Into,
  encodeBlankRle,
  isAllTransparentRgba,
} from '../core/rle-codec';
import type {
  ColoringPlacementLayout,
  LayerMetaSnapshot,
  PaperId,
  StickerInstance,
  StudioTier,
} from '../core/types';
import type { ExpandedArtboardLayout } from '../core/viewport-canvas-math';
import { coloringPlacementsEqual } from './coloring-rasterizer';
import type { RotationOriginSnapshot } from './rotation-snapshot';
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
  coloringPlacement?: ColoringPlacementLayout | null;
  lineArtVisible: boolean;
  activeLayerIndex: number;
  layers: LayerMetaSnapshot[];
  stickers: StickerInstance[];
  layerHasPixels?: boolean[];
}

export interface RemapUndoTransition {
  beforeOrigin: RotationOriginSnapshot;
  afterLayout: ExpandedArtboardLayout;
}

export interface TileUndoEntry {
  commandCursorDelta: number;
  bytes: number;
  beforeScene: UndoSceneSnapshot;
  afterScene: UndoSceneSnapshot;
  beforeTiles: CompressedUndoTile[];
  afterTiles: CompressedUndoTile[];
  swapLayers?: { from: number; to: number };
  isSetPaper?: boolean;
  remapTransition?: RemapUndoTransition;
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
let undoFullTileImgData: ImageData | null = null;
let undoFullTileU32: Uint32Array | null = null;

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

/** Releases the pooled `128x128` scratch canvas used for CoW undo encoding/decoding. */
export function disposeTileUndoScratch(): void {
  if (undoStagingCanvas) {
    undoStagingCanvas.width = 0;
    undoStagingCanvas.height = 0;
  }
  undoStagingCanvas = null;
  undoStagingCtx = null;
  undoFullTileImgData = null;
  undoFullTileU32 = null;
}

/** Returns a deep copy of layer metadata and L3 sticker transforms for undo boundaries. */
function cloneUndoScene(scene: UndoSceneSnapshot): UndoSceneSnapshot {
  return {
    paperId: scene.paperId,
    coloringPageId: scene.coloringPageId,
    coloringPlacement: scene.coloringPlacement ? { ...scene.coloringPlacement } : null,
    lineArtVisible: scene.lineArtVisible,
    activeLayerIndex: scene.activeLayerIndex,
    layers: scene.layers.map((l) => ({ ...l })),
    stickers: scene.stickers.map((s) => ({ ...s })),
    layerHasPixels: scene.layerHasPixels ? [...scene.layerHasPixels] : undefined,
  };
}

/** Enumerates `128x128` tile coordinates intersecting `bounds` across the requested layers. */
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

/** Enumerates every `128x128` tile covering the sheet for the requested layer indices. */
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

interface QueuedTileCapture {
  index: number;
  coord: TileCoord;
  ox: number;
  oy: number;
  w: number;
  h: number;
}

const READBACK_BATCH_COLS = 8;
const READBACK_BATCH_MAX_TILES = 64;

// Pack up to 64 tiles into one 8-column atlas so getImageData pays a single GPU readback.
function captureLayerTilesBatched(
  layerCanvas: HTMLCanvasElement,
  items: readonly QueuedTileCapture[],
  out: Array<CompressedUndoTile | undefined>
): void {
  if (typeof document === 'undefined' || items.length === 0) return;
  const atlas = document.createElement('canvas');
  try {
    for (let start = 0; start < items.length; start += READBACK_BATCH_MAX_TILES) {
      const chunk = items.slice(start, start + READBACK_BATCH_MAX_TILES);
      const cols = Math.min(READBACK_BATCH_COLS, chunk.length);
      const rows = Math.ceil(chunk.length / cols);
      const atlasW = cols * UNDO_TILE_SIZE;
      const atlasH = rows * UNDO_TILE_SIZE;
      atlas.width = atlasW;
      atlas.height = atlasH;
      const atlasCtx = atlas.getContext('2d', { willReadFrequently: true });
      if (!atlasCtx) return;

      atlasCtx.clearRect(0, 0, atlasW, atlasH);
      for (let i = 0; i < chunk.length; i++) {
        const item = chunk[i];
        const slotX = (i % cols) * UNDO_TILE_SIZE;
        const slotY = Math.floor(i / cols) * UNDO_TILE_SIZE;
        atlasCtx.drawImage(layerCanvas, item.ox, item.oy, item.w, item.h, slotX, slotY, item.w, item.h);
      }
      const imgData = atlasCtx.getImageData(0, 0, atlasW, atlasH);
      const src32 = new Uint32Array(imgData.data.buffer, imgData.data.byteOffset, atlasW * atlasH);
      const tileBuf = new Uint32Array(UNDO_TILE_SIZE * UNDO_TILE_SIZE);

      for (let i = 0; i < chunk.length; i++) {
        const item = chunk[i];
        const slotX = (i % cols) * UNDO_TILE_SIZE;
        const slotY = Math.floor(i / cols) * UNDO_TILE_SIZE;
        const view =
          item.w === UNDO_TILE_SIZE && item.h === UNDO_TILE_SIZE
            ? tileBuf
            : tileBuf.subarray(0, item.w * item.h);
        for (let y = 0; y < item.h; y++) {
          const srcOff = (slotY + y) * atlasW + slotX;
          view.set(src32.subarray(srcOff, srcOff + item.w), y * item.w);
        }
        const isEmpty = isAllTransparentRgba(view);
        out[item.index] = {
          layer: item.coord.layer,
          tx: item.coord.tx,
          ty: item.coord.ty,
          w: item.w,
          h: item.h,
          rleBytes: isEmpty ? encodeBlankRle(view.length) : compressRgba32(view),
          isEmpty,
        };
      }
    }
  } finally {
    atlas.width = 0;
    atlas.height = 0;
  }
}

/** Captures compressed before/after CoW snapshots for `coords`, skipping blank-layer GPU reads. */
export function captureCompressedUndoTiles(
  layers: readonly HTMLCanvasElement[],
  coords: readonly TileCoord[],
  logicalWidth: number,
  logicalHeight: number,
  layerHasPixels?: readonly boolean[]
): CompressedUndoTile[] {
  const results = new Array<CompressedUndoTile | undefined>(coords.length);
  const byLayer = new Map<number, QueuedTileCapture[]>();

  for (let i = 0; i < coords.length; i++) {
    const c = coords[i];
    const layerCanvas = layers[c.layer];
    if (!layerCanvas) continue;
    const ox = c.tx * UNDO_TILE_SIZE;
    const oy = c.ty * UNDO_TILE_SIZE;
    const w = Math.min(UNDO_TILE_SIZE, logicalWidth - ox);
    const h = Math.min(UNDO_TILE_SIZE, logicalHeight - oy);
    if (w <= 0 || h <= 0) continue;

    // Blank layers cannot contain strokes; emit a 16-byte blank RLE token without readback.
    if (layerHasPixels && layerHasPixels[c.layer] === false) {
      results[i] = {
        layer: c.layer,
        tx: c.tx,
        ty: c.ty,
        w,
        h,
        rleBytes: encodeBlankRle(w * h),
        isEmpty: true,
      };
      continue;
    }

    let list = byLayer.get(c.layer);
    if (!list) {
      list = [];
      byLayer.set(c.layer, list);
    }
    list.push({ index: i, coord: c, ox, oy, w, h });
  }

  for (const [layer, items] of byLayer) {
    const layerCanvas = layers[layer];
    if (!layerCanvas) continue;
    if (items.length === 1) {
      const item = items[0];
      results[item.index] =
        captureCompressedUndoTile(
          layerCanvas,
          item.coord.layer,
          item.coord.tx,
          item.coord.ty,
          logicalWidth,
          logicalHeight
        ) ?? undefined;
    } else {
      captureLayerTilesBatched(layerCanvas, items, results);
    }
  }

  const out: CompressedUndoTile[] = [];
  for (let i = 0; i < results.length; i++) {
    const tile = results[i];
    if (tile) out.push(tile);
  }
  return out;
}

/** Decompresses stored undo tiles back into their target L1 layer canvases. */
export function restoreCompressedUndoTiles(
  tiles: readonly CompressedUndoTile[],
  layerCtxs: readonly CanvasRenderingContext2D[],
  logicalWidth: number,
  logicalHeight: number
): TileCoord[] {
  const staging = getUndoStaging();
  const dirty: TileCoord[] = [];
  let edgeImgCache: Map<string, { imgData: ImageData; u32: Uint32Array }> | null = null;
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
      let imgData: ImageData;
      let u32: Uint32Array;
      if (tile.w === UNDO_TILE_SIZE && tile.h === UNDO_TILE_SIZE) {
        if (!undoFullTileImgData || !undoFullTileU32) {
          undoFullTileImgData = staging.ctx.createImageData(UNDO_TILE_SIZE, UNDO_TILE_SIZE);
          undoFullTileU32 = new Uint32Array(
            undoFullTileImgData.data.buffer,
            undoFullTileImgData.data.byteOffset,
            UNDO_TILE_SIZE * UNDO_TILE_SIZE
          );
        }
        imgData = undoFullTileImgData;
        u32 = undoFullTileU32;
      } else {
        if (!edgeImgCache) edgeImgCache = new Map();
        const key = `${tile.w}x${tile.h}`;
        let cached = edgeImgCache.get(key);
        if (!cached) {
          const created = staging.ctx.createImageData(tile.w, tile.h);
          cached = {
            imgData: created,
            u32: new Uint32Array(created.data.buffer, created.data.byteOffset, tile.w * tile.h),
          };
          edgeImgCache.set(key, cached);
        }
        imgData = cached.imgData;
        u32 = cached.u32;
      }
      decompressRgba32Into(tile.rleBytes, u32);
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
  if (entry.remapTransition) {
    const orig = entry.remapTransition.beforeOrigin;
    for (const rle of orig.layersRle) {
      if (rle) total += rle.byteLength + 16;
    }
    if (orig.lineArtAlphaRle) total += orig.lineArtAlphaRle.byteLength + 16;
    if (orig.regionMap) total += orig.regionMap.ids.byteLength + orig.regionMap.regions.length * 32;
    total += orig.stickers.length * 64;
  }
  return total;
}

/**
 * Copy-on-Write touched-tile (`128x128`) session Undo/Redo manager (`1-4 ms` undo, `24 MB` cap).
 */
export class TileUndoManager {
  #entries: TileUndoEntry[] = [];
  #cursor = 0; // index of next push (= undo depth)
  #totalBytes = 0;

  canUndo(): boolean {
    return this.getUndoDepth() > 0;
  }

  canRedo(): boolean {
    return this.getRedoDepth() > 0;
  }

  getUndoDepth(): number {
    let count = 0;
    for (let i = 0; i < this.#cursor; i++) {
      if (!this.#entries[i]?.remapTransition) count += 1;
    }
    return count;
  }

  getRedoDepth(): number {
    let count = 0;
    for (let i = this.#cursor; i < this.#entries.length; i++) {
      if (!this.#entries[i]?.remapTransition) count += 1;
    }
    return count;
  }

  peekUndoEntry(): TileUndoEntry | undefined {
    return this.#cursor > 0 ? this.#entries[this.#cursor - 1] : undefined;
  }

  peekRedoEntry(): TileUndoEntry | undefined {
    return this.#cursor < this.#entries.length ? this.#entries[this.#cursor] : undefined;
  }

  stepUndoRemapTransition(): TileUndoEntry | null {
    const top = this.peekUndoEntry();
    if (!top?.remapTransition) return null;
    this.#cursor -= 1;
    return top;
  }

  stepRedoRemapTransition(): TileUndoEntry | null {
    const next = this.peekRedoEntry();
    if (!next?.remapTransition) return null;
    this.#cursor += 1;
    return next;
  }

  canCoalesceTopSetPaper(): boolean {
    if (this.#cursor <= 0 || this.#cursor !== this.#entries.length) return false;
    const top = this.#entries[this.#cursor - 1];
    return Boolean(
      top &&
        top.commandCursorDelta === 1 &&
        top.beforeTiles.length === 0 &&
        top.afterTiles.length === 0 &&
        (top.isSetPaper === true ||
          (top.isSetPaper !== false && top.beforeScene.paperId !== top.afterScene.paperId))
    );
  }

  getTopBeforePaper(): PaperId | null {
    if (!this.canCoalesceTopSetPaper()) return null;
    return this.#entries[this.#cursor - 1]?.beforeScene.paperId ?? null;
  }

  popTopSetPaper(): boolean {
    if (!this.canCoalesceTopSetPaper()) return false;
    const popped = this.#entries.pop();
    if (!popped) return false;
    this.#cursor = this.#entries.length;
    this.#totalBytes = Math.max(0, this.#totalBytes - popped.bytes);
    return true;
  }

  updateTopAfterPaper(paperId: PaperId): void {
    if (this.#cursor <= 0 || this.#cursor !== this.#entries.length) return;
    const top = this.#entries[this.#cursor - 1];
    if (top) top.afterScene = { ...top.afterScene, paperId };
  }

  getTotalBytes(): number {
    return this.#totalBytes;
  }

  collectSceneAssetRefs(): string[] {
    const refs = new Set<string>();
    for (const entry of this.#entries) {
      for (const scene of [entry.beforeScene, entry.afterScene]) {
        if (scene.coloringPageId) refs.add(scene.coloringPageId);
        for (const s of scene.stickers) refs.add(s.assetId);
      }
      if (entry.remapTransition) {
        const orig = entry.remapTransition.beforeOrigin;
        if (orig.coloringPageId) refs.add(orig.coloringPageId);
        for (const s of orig.stickers) refs.add(s.assetId);
      }
    }
    return Array.from(refs);
  }

  clear(): void {
    this.#entries = [];
    this.#cursor = 0;
    this.#totalBytes = 0;
  }

  push(raw: Omit<TileUndoEntry, 'bytes'>, tier: StudioTier): void {
    // Discard redo tail when branching after undo
    if (this.#cursor < this.#entries.length) {
      for (let i = this.#cursor; i < this.#entries.length; i++) {
        this.#totalBytes -= this.#entries[i].bytes;
      }
      this.#entries.length = this.#cursor;
    }

    const bytes = estimateEntryBytes(raw);
    const entry: TileUndoEntry = {
      ...raw,
      beforeScene: cloneUndoScene(raw.beforeScene),
      afterScene: cloneUndoScene(raw.afterScene),
      bytes,
    };
    this.#entries.push(entry);
    this.#cursor = this.#entries.length;
    this.#totalBytes += bytes;

    const maxDepth = UNDO_DEPTH_BY_TIER[tier];
    let userEntryCount = 0;
    for (const e of this.#entries) {
      if (!e.remapTransition) userEntryCount += 1;
    }
    while (userEntryCount > maxDepth || (this.#entries.length > 1 && this.#totalBytes > UNDO_MAX_BYTES)) {
      const dropped = this.#entries.shift();
      if (!dropped) break;
      if (!dropped.remapTransition) userEntryCount -= 1;
      this.#totalBytes = Math.max(0, this.#totalBytes - dropped.bytes);
      this.#cursor = Math.max(0, this.#cursor - 1);
    }
    while (this.#entries.length > 0 && this.#entries[0]?.remapTransition) {
      const orphan = this.#entries.shift();
      if (!orphan) break;
      this.#totalBytes = Math.max(0, this.#totalBytes - orphan.bytes);
      this.#cursor = Math.max(0, this.#cursor - 1);
    }
  }

  undo(
    layerCtxs: readonly CanvasRenderingContext2D[],
    logicalWidth: number,
    logicalHeight: number
  ): TileUndoResult | null {
    if (this.#cursor <= 0) return null;
    this.#cursor -= 1;
    const entry = this.#entries[this.#cursor];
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
      coloringChanged:
        entry.beforeScene.coloringPageId !== entry.afterScene.coloringPageId ||
        !coloringPlacementsEqual(entry.beforeScene.coloringPlacement, entry.afterScene.coloringPlacement),
      swapLayers: entry.swapLayers ? { from: entry.swapLayers.to, to: entry.swapLayers.from } : undefined,
    };
  }

  redo(
    layerCtxs: readonly CanvasRenderingContext2D[],
    logicalWidth: number,
    logicalHeight: number
  ): TileUndoResult | null {
    if (this.#cursor >= this.#entries.length) return null;
    const entry = this.#entries[this.#cursor];
    this.#cursor += 1;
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
      coloringChanged:
        entry.beforeScene.coloringPageId !== entry.afterScene.coloringPageId ||
        !coloringPlacementsEqual(entry.beforeScene.coloringPlacement, entry.afterScene.coloringPlacement),
      swapLayers: entry.swapLayers,
    };
  }
}
