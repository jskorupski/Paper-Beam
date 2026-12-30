import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT } from '../core/constants';
import { encodeColoringInkAlpha, type RegionIdMap } from '../core/region-mask';
import { compressRgba32, decompressRgba32Into } from '../core/rle-codec';
import type { ColoringPlacementLayout, StickerInstance, StoredTileRecord, StudioTier } from '../core/types';
import {
  computeExpandedArtboardForViewport,
  computeScreenMatchedArtboard,
  type ExpandedArtboardLayout,
  MAX_ARTBOARD_AR,
  MIN_ARTBOARD_AR,
} from '../core/viewport-canvas-math';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import type { StackInternalState } from './stack-host-builders';
import type { StickerLayerManager } from './sticker-layer';
import { captureAllPersistTiles, capturePersistTiles, type TileCoord } from './tile-store';

export interface ContentBoundsRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

export interface RotationOriginSnapshot {
  width: number;
  height: number;
  layersRle: Array<Uint8Array | null>;
  layerHasPixels: boolean[];
  lineArtAlphaRle: Uint8Array | null;
  regionMap: RegionIdMap | null;
  coloringPageId: string | null;
  coloringLayout: ColoringPlacementLayout | null;
  stickers: StickerInstance[];
  appliedLayout?: ExpandedArtboardLayout;
  fitThreshold?: number;
}

function createStagingCanvas(
  width: number,
  height: number
): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} | null {
  if (typeof document === 'undefined' || width <= 0 || height <= 0) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    return null;
  }
  return { canvas, ctx };
}

function scanCanvasAlphaBounds(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  width: number,
  height: number,
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  alphaThreshold = 4
): void {
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  let fallbackMinX = width;
  let fallbackMinY = height;
  let fallbackMaxX = -1;
  let fallbackMaxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const a = data[(row + x) * 4 + 3];
      if (a >= alphaThreshold) {
        if (x < bounds.minX) bounds.minX = x;
        if (x > bounds.maxX) bounds.maxX = x;
        if (y < bounds.minY) bounds.minY = y;
        if (y > bounds.maxY) bounds.maxY = y;
      } else if (a > 0) {
        if (x < fallbackMinX) fallbackMinX = x;
        if (x > fallbackMaxX) fallbackMaxX = x;
        if (y < fallbackMinY) fallbackMinY = y;
        if (y > fallbackMaxY) fallbackMaxY = y;
      }
    }
  }
  // Preserve ultra-faint watercolor washes if no pixels reached alphaThreshold
  if (bounds.maxX < bounds.minX && fallbackMaxX >= fallbackMinX) {
    bounds.minX = Math.min(bounds.minX, fallbackMinX);
    bounds.maxX = Math.max(bounds.maxX, fallbackMaxX);
    bounds.minY = Math.min(bounds.minY, fallbackMinY);
    bounds.maxY = Math.max(bounds.maxY, fallbackMaxY);
  }
}

/**
 * Computes a tight bounding box covering non-empty L1 paint, L2 line art, and L3 sticker
 * instances (ignoring faint AA edge halos) so repeated rotations crop whitespace without ratcheting.
 */
export function computeOccupiedContentRect(params: {
  layers: readonly HTMLCanvasElement[];
  layerHasPixels: readonly boolean[];
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  width: number;
  height: number;
  padPx?: number;
}): ContentBoundsRect | null {
  const { layers, layerHasPixels, coloring, stickers, width, height, padPx = 0 } = params;
  const bounds = { minX: width, minY: height, maxX: -1, maxY: -1 };
  const lineArt = coloring.getLineArtCanvas();
  const needCanvasScan = Boolean(lineArt) || layerHasPixels.some(Boolean);

  if (needCanvasScan) {
    const staging = createStagingCanvas(width, height);
    if (staging) {
      try {
        for (let i = 0; i < layers.length; i++) {
          if (!layerHasPixels[i] || !layers[i]) continue;
          scanCanvasAlphaBounds(staging.ctx, layers[i], width, height, bounds);
        }
        if (lineArt) {
          scanCanvasAlphaBounds(staging.ctx, lineArt, width, height, bounds);
        }
      } finally {
        staging.canvas.width = 0;
        staging.canvas.height = 0;
      }
    }
  }

  for (const inst of stickers.getInstances()) {
    const dims = stickers.getAssetDimensions(inst.assetId);
    const cos = Math.abs(Math.cos(inst.rotationRad));
    const sin = Math.abs(Math.sin(inst.rotationRad));
    const bw = (dims.width * cos + dims.height * sin) * inst.scale * 0.5;
    const bh = (dims.width * sin + dims.height * cos) * inst.scale * 0.5;
    const x0 = Math.floor(inst.cx - bw);
    const y0 = Math.floor(inst.cy - bh);
    const x1 = Math.ceil(inst.cx + bw);
    const y1 = Math.ceil(inst.cy + bh);
    if (x0 < bounds.minX) bounds.minX = x0;
    if (x1 > bounds.maxX) bounds.maxX = x1;
    if (y0 < bounds.minY) bounds.minY = y0;
    if (y1 > bounds.maxY) bounds.maxY = y1;
  }

  if (bounds.maxX < bounds.minX || bounds.maxY < bounds.minY) return null;
  const sx = Math.max(0, bounds.minX - padPx);
  const sy = Math.max(0, bounds.minY - padPx);
  const ex = Math.min(width - 1, bounds.maxX + padPx);
  const ey = Math.min(height - 1, bounds.maxY + padPx);
  return {
    sx,
    sy,
    sw: Math.max(1, ex - sx + 1),
    sh: Math.max(1, ey - sy + 1),
  };
}

/**
 * Captures a compact compressed in-memory origin snapshot before rotation expansion so tilting back
 * before any new edits restores exact pixels, dimensions, line art, and stickers losslessly.
 */
export function captureRotationOriginSnapshot(params: {
  width: number;
  height: number;
  layers: readonly HTMLCanvasElement[];
  layerHasPixels: readonly boolean[];
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
}): RotationOriginSnapshot {
  const { width, height, layers, layerHasPixels, coloring, stickers } = params;
  const layersRle: Array<Uint8Array | null> = [];
  const lineArt = coloring.getLineArtCanvas();
  let lineArtAlphaRle: Uint8Array | null = null;

  const staging = createStagingCanvas(width, height);
  if (staging) {
    try {
      for (let i = 0; i < layers.length; i++) {
        if (!layerHasPixels[i] || !layers[i]) {
          layersRle.push(null);
          continue;
        }
        staging.ctx.clearRect(0, 0, width, height);
        staging.ctx.drawImage(layers[i], 0, 0, width, height);
        const raw = staging.ctx.getImageData(0, 0, width, height).data;
        const px32 = new Uint32Array(raw.buffer, raw.byteOffset, width * height);
        layersRle.push(compressRgba32(px32));
      }
      if (lineArt) {
        staging.ctx.clearRect(0, 0, width, height);
        staging.ctx.drawImage(lineArt, 0, 0, width, height);
        const raw = staging.ctx.getImageData(0, 0, width, height).data;
        lineArtAlphaRle = encodeColoringInkAlpha(raw);
      }
    } finally {
      staging.canvas.width = 0;
      staging.canvas.height = 0;
    }
  }

  const prevPlacement = coloring.getPlacementLayout();
  return {
    width,
    height,
    layersRle,
    layerHasPixels: layerHasPixels.slice(),
    lineArtAlphaRle,
    regionMap: coloring.getRegionMap(),
    coloringPageId: coloring.getActivePageId(),
    coloringLayout: prevPlacement ? { ...prevPlacement } : null,
    stickers: stickers.getInstances().map((s) => ({ ...s })),
  };
}

/**
 * Restores a compressed `RotationOriginSnapshot` onto resized L1 layers, L2 coloring, and L3 stickers.
 */
export function restoreRotationOriginSnapshot(params: {
  snapshot: RotationOriginSnapshot;
  tier: StudioTier;
  layers: readonly HTMLCanvasElement[];
  layerCtxs: readonly CanvasRenderingContext2D[];
  layerHasPixels: boolean[];
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  registry: CanvasSurfaceRegistry;
  resizeArtboardNoPreserve: (w: number, h: number, tier: StudioTier) => void;
}): void {
  const { snapshot, tier, layers, layerCtxs, layerHasPixels, coloring, stickers, registry } = params;
  params.resizeArtboardNoPreserve(snapshot.width, snapshot.height, tier);

  const staging = createStagingCanvas(snapshot.width, snapshot.height);
  if (staging) {
    try {
      for (let i = 0; i < layers.length; i++) {
        const rle = snapshot.layersRle[i];
        const ctx = layerCtxs[i];
        layerHasPixels[i] = Boolean(snapshot.layerHasPixels[i]);
        if (!ctx) continue;
        ctx.clearRect(0, 0, snapshot.width, snapshot.height);
        if (!rle) continue;
        const imgData = staging.ctx.createImageData(snapshot.width, snapshot.height);
        const px32 = new Uint32Array(
          imgData.data.buffer,
          imgData.data.byteOffset,
          snapshot.width * snapshot.height
        );
        decompressRgba32Into(rle, px32);
        staging.ctx.putImageData(imgData, 0, 0);
        ctx.drawImage(staging.canvas, 0, 0);
      }
    } finally {
      staging.canvas.width = 0;
      staging.canvas.height = 0;
    }
  }

  if (snapshot.coloringPageId && snapshot.lineArtAlphaRle && snapshot.regionMap) {
    coloring.restoreOriginLineArt(
      snapshot.width,
      snapshot.height,
      snapshot.lineArtAlphaRle,
      snapshot.regionMap,
      snapshot.coloringPageId,
      snapshot.coloringLayout,
      registry
    );
  }
  stickers.setInstances(snapshot.stickers);
}

export interface RotationSyncHost {
  state: StackInternalState;
  getRotationOrigin: () => RotationOriginSnapshot | null;
  setRotationOrigin: (snap: RotationOriginSnapshot | null, pendingUndo: boolean) => void;
  resizeArtboardWithRemap: (
    w: number,
    h: number,
    tier: StudioTier,
    preservePixels: boolean,
    remap?: ExpandedArtboardLayout,
    preserveInitialDims?: boolean,
    skipRedraw?: boolean
  ) => void;
  setZoomOne: () => void;
  markReplaceAllTilesDelta: () => void;
  isShapeTrailActive?: () => boolean;
  getMaxRecoveryScale?: () => number;
}

function restoreHostOrigin(
  host: RotationSyncHost,
  origin: RotationOriginSnapshot,
  tier: StudioTier,
  skipRedraw = false
): void {
  const s = host.state;
  restoreRotationOriginSnapshot({
    snapshot: origin,
    tier,
    layers: s.layers,
    layerCtxs: s.layerCtxs,
    layerHasPixels: s.layerHasPixels,
    coloring: s.coloring,
    stickers: s.stickers,
    registry: s.registry,
    resizeArtboardNoPreserve: (w, h, t) =>
      host.resizeArtboardWithRemap(w, h, t, false, undefined, true, skipRedraw),
  });
  s.logicalWidth = origin.width;
  s.logicalHeight = origin.height;
  host.setRotationOrigin(null, false);
}

const SAME_ORIENTATION_FIT_MIN_AR = 1.035;
const SAME_ORIENTATION_FIT_MAX_AR = 1.38;

/** Expands a content bounding rect symmetrically around `(curW / 2, curH / 2)` so symmetry axes never drift. */
export function symmetrizeContentRect(
  rect: ContentBoundsRect,
  curW: number,
  curH: number
): ContentBoundsRect {
  const cx = curW * 0.5;
  const cy = curH * 0.5;
  const halfW = Math.min(cx, Math.max(cx - rect.sx, rect.sx + rect.sw - cx));
  const halfH = Math.min(cy, Math.max(cy - rect.sy, rect.sy + rect.sh - cy));
  const sx = Math.max(0, Math.floor(cx - halfW));
  const sy = Math.max(0, Math.floor(cy - halfH));
  const ex = Math.min(curW, Math.ceil(cx + halfW));
  const ey = Math.min(curH, Math.ceil(cy + halfH));
  return { sx, sy, sw: Math.max(1, ex - sx), sh: Math.max(1, ey - sy) };
}

/**
 * Synchronizes rotated sheets reversibly: restores saved origin snapshot if rotating back
 * before any new edits (`0` quality loss), or crops to occupied content before expanding so
 * repeated active-drawing rotations converge cleanly without continuous shrinking.
 */
export function syncRotatedArtboardOp(
  host: RotationSyncHost,
  stageW: number,
  stageH: number,
  tier: StudioTier,
  preserveMutationDelta = true,
  ignoreZoom = false,
  minAspectRatio = 1.15
): boolean {
  const s = host.state;
  if (
    s.activeStrokes.size > 0 ||
    host.isShapeTrailActive?.() ||
    (!ignoreZoom && s.zoom > 1.01) ||
    stageW <= 20 ||
    stageH <= 20
  ) {
    return false;
  }
  const dispAr = Math.max(MIN_ARTBOARD_AR, Math.min(MAX_ARTBOARD_AR, stageW / stageH));
  const origin = host.getRotationOrigin();

  if (origin) {
    const origAr = origin.width / origin.height;
    const sameOrientation = dispAr >= 1 === origAr >= 1;
    const restoreTol =
      origin.fitThreshold !== undefined ? origin.fitThreshold : sameOrientation ? 1.25 : minAspectRatio;
    if (Math.max(dispAr / origAr, origAr / dispAr) <= restoreTol) {
      restoreHostOrigin(host, origin, tier);
      host.setZoomOne();
      if (!preserveMutationDelta) host.markReplaceAllTilesDelta();
      return true;
    }
    const curAr = s.logicalWidth / s.logicalHeight;
    const curTol =
      origin.fitThreshold !== undefined ? Math.min(minAspectRatio, origin.fitThreshold) : minAspectRatio;
    if (Math.max(dispAr / curAr, curAr / dispAr) <= curTol) return false;
    restoreHostOrigin(host, origin, tier, true);
  }

  const curW = s.logicalWidth;
  const curH = s.logicalHeight;
  const curAr = curW / curH;
  if (Math.max(dispAr / curAr, curAr / dispAr) <= minAspectRatio) return false;

  const isBlankWithHistory =
    !s.layerHasPixels.some(Boolean) &&
    s.stickers.getInstances().length === 0 &&
    s.coloring.getActivePageId() === null;
  let layout: ExpandedArtboardLayout | null;
  if (isBlankWithHistory) {
    const target = computeScreenMatchedArtboard(stageW, stageH);
    if (target.width === curW && target.height === curH) return false;
    layout = {
      sx: 0,
      sy: 0,
      sw: curW,
      sh: curH,
      width: target.width,
      height: target.height,
      dx: 0,
      dy: 0,
      drawW: target.width,
      drawH: target.height,
      scale: 1,
    };
  } else {
    let contentRect = computeOccupiedContentRect({
      layers: s.layers,
      layerHasPixels: s.layerHasPixels,
      coloring: s.coloring,
      stickers: s.stickers,
      width: curW,
      height: curH,
    });
    if (contentRect && s.symmetryMode !== 'none') {
      contentRect = symmetrizeContentRect(contentRect, curW, curH);
    }
    const maxScale = host.getMaxRecoveryScale?.() ?? 1;
    layout = computeExpandedArtboardForViewport(
      curW,
      curH,
      stageW,
      stageH,
      contentRect ?? undefined,
      minAspectRatio,
      maxScale
    );
  }
  if (!layout) return false;

  const capturedOrigin = captureRotationOriginSnapshot({
    width: curW,
    height: curH,
    layers: s.layers,
    layerHasPixels: s.layerHasPixels,
    coloring: s.coloring,
    stickers: s.stickers,
  });
  capturedOrigin.appliedLayout = { ...layout };
  if (minAspectRatio < 1.15) {
    capturedOrigin.fitThreshold = minAspectRatio;
  }
  host.setRotationOrigin(capturedOrigin, true);
  host.resizeArtboardWithRemap(layout.width, layout.height, tier, true, layout);
  s.logicalWidth = layout.width;
  s.logicalHeight = layout.height;
  if (!ignoreZoom) host.setZoomOne();
  if (!preserveMutationDelta) host.markReplaceAllTilesDelta();
  return true;
}

/**
 * Losslessly adapts a marked freehand sheet to minor same-orientation viewport height/chrome
 * drift (e.g. mobile browser URL bar vs standalone PWA) via `rotState.origin` without mutating
 * IDB until a new mark is drawn, while preserving fixed 4:3 / 3:4 orientation presets.
 */
export function syncSameOrientationFreehandFitOp(
  host: RotationSyncHost,
  stageW: number,
  stageH: number,
  tier: StudioTier
): boolean {
  const s = host.state;
  if (s.activeStrokes.size > 0 || s.zoom > 1.01 || stageW <= 20 || stageH <= 20) return false;
  if (s.coloring.getActivePageId() !== null) return false;
  if (!s.layerHasPixels.some(Boolean) && s.stickers.getInstances().length === 0) return false;
  const dispAr = Math.max(0.42, Math.min(2.75, stageW / stageH));
  const curW = s.logicalWidth;
  const curH = s.logicalHeight;
  const curAr = curW / curH;
  if (dispAr >= 1 !== curAr >= 1) return false;

  const origin = host.getRotationOrigin();
  const baseW = origin ? origin.width : curW;
  const baseH = origin ? origin.height : curH;
  const isFixedPreset =
    (baseW === ARTBOARD_PORTRAIT.width && baseH === ARTBOARD_PORTRAIT.height) ||
    (baseW === ARTBOARD_LANDSCAPE.width && baseH === ARTBOARD_LANDSCAPE.height);
  if (isFixedPreset) return false;

  const drift = Math.max(dispAr / curAr, curAr / dispAr);
  if (drift <= SAME_ORIENTATION_FIT_MIN_AR || drift > SAME_ORIENTATION_FIT_MAX_AR) return false;
  if (origin) {
    const origAr = origin.width / origin.height;
    if (dispAr >= 1 !== origAr >= 1) return false;
    if (Math.max(dispAr / origAr, origAr / dispAr) > SAME_ORIENTATION_FIT_MAX_AR) return false;
  }
  return syncRotatedArtboardOp(host, stageW, stageH, tier, true, false, SAME_ORIENTATION_FIT_MIN_AR);
}

/** Commits pending rotation remap into command history before a new mutating command is recorded. */
export function commitRotationOriginOp(params: {
  origin: RotationOriginSnapshot | null;
  pendingUndo: boolean;
  history: {
    allocateCommandId: () => number;
    pushCommand: (cmd: import('../core/types').StudioCommand, tier: StudioTier) => void;
  };
  tier: StudioTier;
  pendingPrepend: import('../core/types').StudioCommand[];
  clearTileUndoAndMarkBundle: () => void;
  pushRemapUndoTransition?: (
    beforeOrigin: RotationOriginSnapshot,
    afterLayout: ExpandedArtboardLayout
  ) => void;
}): { origin: null; pendingUndo: false; appliedScale: number } {
  const layout = params.origin?.appliedLayout;
  let appliedScale = 1;
  if (layout && params.origin) {
    appliedScale = layout.scale;
    const cmd: import('../core/types').RemapArtboardCommand = {
      kind: 'remap_artboard',
      id: params.history.allocateCommandId(),
      ...layout,
    };
    params.history.pushCommand(cmd, params.tier);
    params.pendingPrepend.push(cmd);
    if (params.pendingUndo && params.pushRemapUndoTransition) {
      params.pushRemapUndoTransition(params.origin, layout);
    } else if (params.pendingUndo) {
      params.clearTileUndoAndMarkBundle();
    }
  } else if (params.pendingUndo) {
    params.clearTileUndoAndMarkBundle();
  }
  return { origin: null, pendingUndo: false, appliedScale };
}

/** Restores a pending unmarked rotation back to its lossless pre-rotation origin snapshot. */
export function revertPendingRotationOriginOp(
  host: RotationSyncHost,
  tier: StudioTier,
  skipRedraw = false
): boolean {
  const origin = host.getRotationOrigin();
  if (!origin) return false;
  restoreHostOrigin(host, origin, tier, skipRedraw);
  if (!skipRedraw) host.setZoomOne();
  return true;
}

/**
 * Restores saved rotation origin before running Undo/Redo so pre-rotation tile undo entries
 * execute at original coordinates, then re-expands to the active viewport orientation.
 */
export function restoreAndRunHistoryOp(
  host: RotationSyncHost,
  dispW: number,
  dispH: number,
  tier: StudioTier,
  op: () => boolean
): boolean {
  const origin = host.getRotationOrigin();
  if (!origin) return op();
  restoreHostOrigin(host, origin, tier);
  const changed = op();
  if (dispW > 20 && dispH > 20) {
    syncRotatedArtboardOp(host, dispW, dispH, tier, true, true, origin.fitThreshold ?? 1.15);
  }
  return changed;
}

export interface OriginPersistSource {
  width: number;
  height: number;
  coloringLayout?: ColoringPlacementLayout;
  stickers: StickerInstance[];
  captureTiles: (
    artworkId: string,
    dirtyCoords: readonly TileCoord[],
    replaceAll: boolean
  ) => Promise<{ upserts: StoredTileRecord[]; deletes: TileCoord[] }>;
  captureOriginSnapshotMeta?: () => {
    width: number;
    height: number;
    coloringLayout?: ColoringPlacementLayout;
    layersRle: Array<Uint8Array | null>;
    layerHasPixels: boolean[];
    lineArtAlphaRle: Uint8Array | null;
    coloringPageId: string | null;
    stickers: StickerInstance[];
  };
}

export interface RotationStateStore {
  origin: RotationOriginSnapshot | null;
  modifiedUndoPending: boolean;
  pendingReplaceAllTiles: boolean;
  pendingPrependCommands: import('../core/types').StudioCommand[];
  committedDownscale: number;
}

/** Clears active rotation snapshot and pending tile/command latches. */
export function clearRotationStateStore(store: RotationStateStore): void {
  store.origin = null;
  store.modifiedUndoPending = false;
  store.pendingReplaceAllTiles = false;
  store.pendingPrependCommands.length = 0;
  store.committedDownscale = 1;
}

/** Commits pending rotation remap into history when `store.origin` is active. */
export function commitRotationStateStore(params: {
  store: RotationStateStore;
  history: {
    allocateCommandId: () => number;
    pushCommand: (cmd: import('../core/types').StudioCommand, tier: StudioTier) => void;
  };
  tier: StudioTier;
  clearTileUndoAndMarkBundle: () => void;
  pushRemapUndoTransition?: (
    beforeOrigin: RotationOriginSnapshot,
    afterLayout: ExpandedArtboardLayout
  ) => void;
}): void {
  const { store } = params;
  if (!store.origin) return;
  const res = commitRotationOriginOp({
    origin: store.origin,
    pendingUndo: store.modifiedUndoPending,
    history: params.history,
    tier: params.tier,
    pendingPrepend: store.pendingPrependCommands,
    clearTileUndoAndMarkBundle: params.clearTileUndoAndMarkBundle,
    pushRemapUndoTransition: params.pushRemapUndoTransition,
  });
  store.committedDownscale = Math.max(0.25, Math.min(1, store.committedDownscale * res.appliedScale));
  store.pendingReplaceAllTiles = true;
  store.origin = res.origin;
  store.modifiedUndoPending = res.pendingUndo;
}

export function buildRotationSyncHostOp(params: {
  state: StackInternalState;
  store: RotationStateStore;
  resizeArtboardWithRemap: RotationSyncHost['resizeArtboardWithRemap'];
  setZoomOne: () => void;
  markReplaceAllTilesDelta: () => void;
  isShapeTrailActive?: () => boolean;
}): RotationSyncHost {
  const { state, store } = params;
  return {
    state,
    getRotationOrigin: () => store.origin,
    setRotationOrigin: (snap, pendingUndo) => {
      store.origin = snap;
      store.modifiedUndoPending = pendingUndo;
    },
    resizeArtboardWithRemap: params.resizeArtboardWithRemap,
    setZoomOne: params.setZoomOne,
    markReplaceAllTilesDelta: params.markReplaceAllTilesDelta,
    isShapeTrailActive: params.isShapeTrailActive,
    getMaxRecoveryScale: () =>
      store.committedDownscale < 0.99 ? Math.min(2.5, 1 / store.committedDownscale) : 1,
  };
}

/** Merges any deferred rotation replaceAll/prepend delta into a consumed mutation delta. */
export function mergeRotationDeltaOp<
  T extends { replaceAllTiles: boolean; prependCommands?: import('../core/types').StudioCommand[] },
>(store: RotationStateStore, out: T): T {
  if (store.pendingReplaceAllTiles) {
    out.replaceAllTiles = true;
    store.pendingReplaceAllTiles = false;
  }
  if (store.pendingPrependCommands.length > 0) {
    out.prependCommands = store.pendingPrependCommands.splice(0);
  }
  return out;
}

/**
 * Provides an IDB persistence source anchored to the lossless `rotationOrigin` snapshot
 * so Undo/Redo performed while previewing a pending viewport rotation persists at exact
 * pre-rotation coordinates and dims without writing transient rotated tiles to IDB.
 */
export function buildOriginPersistSourceOp(
  origin: RotationOriginSnapshot | null
): OriginPersistSource | null {
  if (!origin) return null;
  const snap = origin;
  return {
    width: snap.width,
    height: snap.height,
    coloringLayout: snap.coloringLayout ?? undefined,
    stickers: snap.stickers.map((s) => ({ ...s })),
    captureOriginSnapshotMeta: () => ({
      width: snap.width,
      height: snap.height,
      coloringLayout: snap.coloringLayout ?? undefined,
      layersRle: snap.layersRle,
      layerHasPixels: snap.layerHasPixels,
      lineArtAlphaRle: snap.lineArtAlphaRle,
      coloringPageId: snap.coloringPageId,
      stickers: snap.stickers.map((s) => ({ ...s })),
    }),
    captureTiles: async (artworkId, dirtyCoords, replaceAll) => {
      const tempCanvases: HTMLCanvasElement[] = [];
      try {
        for (let i = 0; i < snap.layersRle.length; i++) {
          const c = document.createElement('canvas');
          c.width = snap.width;
          c.height = snap.height;
          tempCanvases.push(c);
          const rle = snap.layersRle[i];
          if (rle) {
            const ctx = c.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              const imgData = ctx.createImageData(snap.width, snap.height);
              decompressRgba32Into(rle, new Uint32Array(imgData.data.buffer));
              ctx.putImageData(imgData, 0, 0);
            }
          }
        }
        if (replaceAll) {
          const upserts = await captureAllPersistTiles(
            tempCanvases,
            artworkId,
            snap.width,
            snap.height,
            snap.layerHasPixels
          );
          return { upserts, deletes: [] };
        }
        return capturePersistTiles(tempCanvases, dirtyCoords, artworkId, snap.width, snap.height);
      } finally {
        for (const c of tempCanvases) {
          c.width = 0;
          c.height = 0;
        }
      }
    },
  };
}
