import { getBrushDabMarginPx, shouldUseWetTileComposite } from '../core/brush-math';
import { COLORING_WALL_DILATE_PX } from '../core/constants';
import { expandSymmetryPoint, isArcTwistSymmetryMode, VORTEX_MAX_DAB_SCALE } from '../core/fold-math';
import type {
  BrushToolId,
  LayerBlendMode,
  LayerMetaSnapshot,
  PaperId,
  QuantizedPoint,
  StudioTier,
  SymmetryMode,
  TileCoord,
} from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import type { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-dab-stepper';
import { undoTilesToPersistCoords } from './tile-store';
import {
  type CompressedUndoTile,
  captureCompressedUndoTiles,
  getAllUndoTileCoords,
  getTouchedUndoTileCoords,
  type TileUndoManager,
  UNDO_TILE_SIZE,
  type UndoSceneSnapshot,
} from './tile-undo';
import type { WetTilePool } from './wet-tile-pool';

export {
  commitUndoCoordsDeltaOp,
  performTileUndoOrRedoOnStack,
  restoreStackFromTileBundleOp,
  type StackTileMutationDelta,
} from './stack-tile-restore';

export interface ActiveStrokeUndoSession {
  beforeScene: UndoSceneSnapshot;
  beforeTilesByKey: Map<string, CompressedUndoTile>;
  eraseAllLayers: boolean;
  layerWasBlankAtStart?: boolean[];
  peerCommittedOnLayer?: boolean;
  dryTouchedCoordsByKey?: Map<string, TileCoord>;
  dryBackupLayers?: Map<number, HTMLCanvasElement>;
}

export function dryBackupSurfaceId(layerIndex: number): string {
  return `l1-dry-backup-${layerIndex}`;
}

export function allocateDryStrokeUndoSession(params: {
  beforeScene: UndoSceneSnapshot;
  eraseAllLayers: boolean;
  layerHasPixels: readonly boolean[];
  layers: readonly HTMLCanvasElement[];
  targetLayers: readonly number[];
  width: number;
  height: number;
  allowDeferredBackup: boolean;
  registry: CanvasSurfaceRegistry;
}): ActiveStrokeUndoSession {
  const layerWasBlankAtStart = params.layerHasPixels.map((v) => !v);
  let dryBackupLayers: Map<number, HTMLCanvasElement> | undefined;
  let deferredEnabled = params.allowDeferredBackup;

  if (deferredEnabled && typeof document !== 'undefined') {
    dryBackupLayers = new Map();
    for (const layerIdx of params.targetLayers) {
      if (layerWasBlankAtStart[layerIdx]) continue;
      const srcCanvas = params.layers[layerIdx];
      if (!srcCanvas) continue;
      try {
        const backup = params.registry.allocateCanvas(
          dryBackupSurfaceId(layerIdx),
          params.width,
          params.height
        );
        const bCtx = backup.getContext('2d');
        if (!bCtx) {
          params.registry.releaseCanvas(dryBackupSurfaceId(layerIdx));
          for (const allocatedLayer of dryBackupLayers.keys()) {
            params.registry.releaseCanvas(dryBackupSurfaceId(allocatedLayer));
          }
          dryBackupLayers.clear();
          deferredEnabled = false;
          break;
        }
        bCtx.drawImage(srcCanvas, 0, 0);
        dryBackupLayers.set(layerIdx, backup);
      } catch {
        for (const allocatedLayer of dryBackupLayers.keys()) {
          params.registry.releaseCanvas(dryBackupSurfaceId(allocatedLayer));
        }
        dryBackupLayers.clear();
        deferredEnabled = false;
        break;
      }
    }
  }

  return {
    beforeScene: params.beforeScene,
    beforeTilesByKey: new Map(),
    eraseAllLayers: params.eraseAllLayers,
    layerWasBlankAtStart,
    dryTouchedCoordsByKey: deferredEnabled ? new Map() : undefined,
    dryBackupLayers: deferredEnabled ? dryBackupLayers : undefined,
  };
}

export function releaseDryBackupSurfaces(
  session: ActiveStrokeUndoSession | undefined,
  registry: CanvasSurfaceRegistry
): void {
  if (!session?.dryBackupLayers) return;
  for (const layerIdx of session.dryBackupLayers.keys()) {
    registry.releaseCanvas(dryBackupSurfaceId(layerIdx));
  }
  session.dryBackupLayers.clear();
}

export function restoreDryStrokeFromBackupTiles(params: {
  session: ActiveStrokeUndoSession;
  layerCtxs: readonly CanvasRenderingContext2D[];
  logicalWidth: number;
  logicalHeight: number;
}): void {
  const { session, layerCtxs, logicalWidth, logicalHeight } = params;
  if (!session.dryTouchedCoordsByKey) return;
  for (const coord of session.dryTouchedCoordsByKey.values()) {
    const ctx = layerCtxs[coord.layer];
    if (!ctx) continue;
    const ox = coord.tx * UNDO_TILE_SIZE;
    const oy = coord.ty * UNDO_TILE_SIZE;
    const w = Math.min(UNDO_TILE_SIZE, logicalWidth - ox);
    const h = Math.min(UNDO_TILE_SIZE, logicalHeight - oy);
    if (w <= 0 || h <= 0) continue;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(ox, oy, w, h);
    const backup = session.dryBackupLayers?.get(coord.layer);
    const wasBlank = session.layerWasBlankAtStart?.[coord.layer] ?? false;
    if (backup && !wasBlank) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.drawImage(backup, ox, oy, w, h, ox, oy, w, h);
    }
    ctx.restore();
  }
}

export function captureSceneSnapshotFromFields(params: {
  activePaper: PaperId;
  coloring: ColoringLayerController;
  lineArtVisible: boolean;
  activeLayerIndex: number;
  layerCount: number;
  layerVisible: readonly boolean[];
  layerOpacity: readonly number[];
  layerBlendMode: readonly LayerBlendMode[];
  layerHasPixels: readonly boolean[];
  stickers: StickerLayerManager;
}): UndoSceneSnapshot {
  const layers: LayerMetaSnapshot[] = [];
  for (let i = 0; i < params.layerCount; i++) {
    layers.push({
      visible: params.layerVisible[i] ?? true,
      opacity: params.layerOpacity[i] ?? 1,
      blendMode: params.layerBlendMode[i] ?? 'normal',
    });
  }
  const pl = params.coloring.getPlacementLayout();
  return {
    paperId: params.activePaper,
    coloringPageId: params.coloring.getActivePageId(),
    coloringPlacement: pl ? { ...pl } : null,
    lineArtVisible: params.lineArtVisible,
    activeLayerIndex: params.activeLayerIndex,
    layers,
    stickers: params.stickers.getInstances().map((inst) => ({ ...inst })),
    layerHasPixels: params.layerHasPixels.slice(0, params.layerCount),
  };
}

/**
 * Captures untouched `128x128` CoW pre-stroke tiles per symmetry arm covering `pts`
 * before a dry brush or unclipped eraser stamps onto paint layers (avoids giant union BBox stalls).
 */
export function snapshotDryStrokeUndoArea(params: {
  session: ActiveStrokeUndoSession;
  pts: readonly QuantizedPoint[];
  tool?: BrushToolId;
  layerIndex: number;
  sizePx: number;
  symmetry: SymmetryMode;
  layers: readonly HTMLCanvasElement[];
  layerHasPixels: readonly boolean[];
  layerVisible?: readonly boolean[];
  logicalWidth: number;
  logicalHeight: number;
  startArcDist?: number;
}): void {
  const { session, pts, layerIndex, sizePx, symmetry, layers, logicalWidth, logicalHeight } = params;
  if (pts.length === 0 || logicalWidth <= 0 || logicalHeight <= 0) return;

  const baseMargin = getBrushDabMarginPx(params.tool ?? 'crayon', sizePx);
  const scaledMargin =
    symmetry === 'spiral_vortex' ? Math.ceil(baseMargin * VORTEX_MAX_DAB_SCALE) : baseMargin;
  const margin = isArcTwistSymmetryMode(symmetry) ? scaledMargin + 12 : scaledMargin;
  const cx = Math.round(logicalWidth * 0.5);
  const cy = Math.round(logicalHeight * 0.5);
  const targetLayers = session.eraseAllLayers
    ? layers.map((_, idx) => idx).filter((idx) => params.layerVisible?.[idx] !== false)
    : [layerIndex];
  const missingByKey = session.dryTouchedCoordsByKey ?? new Map<string, TileCoord>();

  const collectBox = (minX: number, minY: number, maxX: number, maxY: number) => {
    for (const c of getTouchedUndoTileCoords(
      { minX, minY, maxX, maxY },
      logicalWidth,
      logicalHeight,
      targetLayers
    )) {
      const key = `${c.layer}:${c.tx}:${c.ty}`;
      if (!session.beforeTilesByKey.has(key) && !missingByKey.has(key)) missingByKey.set(key, c);
    }
  };

  let arcDist = params.startArcDist ?? 0;
  let prevCopies = expandSymmetryPoint(pts[0].x, pts[0].y, cx, cy, symmetry, arcDist);
  if (pts.length === 1) {
    for (const cp of prevCopies) {
      collectBox(cp.x - margin, cp.y - margin, cp.x + margin, cp.y + margin);
    }
  } else {
    for (let i = 1; i < pts.length; i++) {
      const p0 = pts[i - 1];
      const p1 = pts[i];
      const segLen = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      if (isArcTwistSymmetryMode(symmetry) && segLen > 1) {
        const steps = Math.max(2, Math.ceil(segLen / 20));
        let prevArcPt = prevCopies;
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const ix = p0.x + (p1.x - p0.x) * t;
          const iy = p0.y + (p1.y - p0.y) * t;
          const currArcPt = expandSymmetryPoint(ix, iy, cx, cy, symmetry, arcDist + segLen * t);
          for (let c = 0; c < currArcPt.length; c++) {
            const a = prevArcPt[c] ?? currArcPt[c];
            const b = currArcPt[c];
            collectBox(
              Math.min(a.x, b.x) - margin,
              Math.min(a.y, b.y) - margin,
              Math.max(a.x, b.x) + margin,
              Math.max(a.y, b.y) + margin
            );
          }
          prevArcPt = currArcPt;
        }
        arcDist += segLen;
        prevCopies = prevArcPt;
      } else {
        arcDist += segLen;
        const currCopies = expandSymmetryPoint(p1.x, p1.y, cx, cy, symmetry, arcDist);
        for (let c = 0; c < currCopies.length; c++) {
          const a = prevCopies[c] ?? currCopies[c];
          const b = currCopies[c];
          collectBox(
            Math.min(a.x, b.x) - margin,
            Math.min(a.y, b.y) - margin,
            Math.max(a.x, b.x) + margin,
            Math.max(a.y, b.y) + margin
          );
        }
        prevCopies = currCopies;
      }
    }
  }

  // Defer GPU-to-CPU readbacks to `endStroke` when using deferred dry tile tracking
  if (session.dryTouchedCoordsByKey || missingByKey.size === 0) return;

  const preStrokeHasPixels = session.layerWasBlankAtStart
    ? session.layerWasBlankAtStart.map((blank) => !blank)
    : params.layerHasPixels;
  const captured = captureCompressedUndoTiles(
    layers,
    Array.from(missingByKey.values()),
    logicalWidth,
    logicalHeight,
    preStrokeHasPixels
  );
  for (const t of captured) {
    session.beforeTilesByKey.set(`${t.layer}:${t.tx}:${t.ty}`, t);
  }
}

/**
 * Completes a stroke's CoW Undo entry right at `endStroke` commit boundary (capturing
 * wet-tile touched coords right BEFORE `commitActiveStrokeWetTiles`, or reading `afterTiles`
 * for dry strokes) and returns the touched `256x256` persistence coordinates.
 */
export function prepareWetStrokeBeforeTiles(params: {
  session: ActiveStrokeUndoSession;
  stroke: ActiveStrokeState;
  pointerId: number;
  wetPool: WetTilePool;
  layers: readonly HTMLCanvasElement[];
  layerHasPixels: readonly boolean[];
  layerVisible?: readonly boolean[];
  logicalWidth: number;
  logicalHeight: number;
}): TileCoord[] {
  const { session, stroke, pointerId, wetPool, layers, logicalWidth, logicalHeight } = params;
  const wetTiles = wetPool.getStrokeTiles(pointerId);
  const targetLayers = stroke.eraseAllLayers
    ? layers.map((_, idx) => idx).filter((idx) => params.layerVisible?.[idx] !== false)
    : [stroke.layerIndex];
  const coords: TileCoord[] = [];
  const maxTx = Math.floor(Math.max(0, logicalWidth - 1) / UNDO_TILE_SIZE);
  const maxTy = Math.floor(Math.max(0, logicalHeight - 1) / UNDO_TILE_SIZE);
  for (const entry of wetTiles) {
    if (entry.tx < 0 || entry.ty < 0 || entry.tx > maxTx || entry.ty > maxTy) continue;
    for (const layer of targetLayers) coords.push({ layer, tx: entry.tx, ty: entry.ty });
  }
  const captured = captureCompressedUndoTiles(
    layers,
    coords,
    logicalWidth,
    logicalHeight,
    params.layerHasPixels
  );
  for (const t of captured) session.beforeTilesByKey.set(`${t.layer}:${t.tx}:${t.ty}`, t);
  return coords;
}

export function finalizeStrokeUndoEntry(params: {
  session: ActiveStrokeUndoSession;
  afterScene: UndoSceneSnapshot;
  layers: readonly HTMLCanvasElement[];
  logicalWidth: number;
  logicalHeight: number;
  tier: StudioTier;
  tileUndo: TileUndoManager;
  registry?: CanvasSurfaceRegistry;
}): TileCoord[] {
  const { session, afterScene, layers, logicalWidth, logicalHeight, tier, tileUndo, registry } = params;
  try {
    let beforeTiles: CompressedUndoTile[];
    let touchedCoords: TileCoord[];
    if (session.dryTouchedCoordsByKey) {
      touchedCoords = Array.from(session.dryTouchedCoordsByKey.values());
      const preStrokeHasPixels = session.layerWasBlankAtStart?.map((blank) => !blank);
      const beforeLayers = layers.map((layerCanvas, idx) => session.dryBackupLayers?.get(idx) ?? layerCanvas);
      beforeTiles = captureCompressedUndoTiles(
        beforeLayers,
        touchedCoords,
        logicalWidth,
        logicalHeight,
        preStrokeHasPixels
      );
    } else {
      beforeTiles = Array.from(session.beforeTilesByKey.values());
      touchedCoords = beforeTiles.map((t) => ({ layer: t.layer, tx: t.tx, ty: t.ty }));
    }
    const afterTiles = captureCompressedUndoTiles(layers, touchedCoords, logicalWidth, logicalHeight);
    tileUndo.push(
      { commandCursorDelta: 1, beforeScene: session.beforeScene, afterScene, beforeTiles, afterTiles },
      tier
    );
    return undoTilesToPersistCoords(touchedCoords, logicalWidth, logicalHeight);
  } finally {
    if (registry) releaseDryBackupSurfaces(session, registry);
  }
}

/**
 * Estimates the wet-stroke prediction flag matching `createActiveStrokeState`.
 */
export function isStrokeLikelyWet(
  tool: ActiveStrokeState['tool'],
  coloring: ColoringLayerController,
  _pt?: { x: number; y: number },
  opacity = 1
): boolean {
  if (shouldUseWetTileComposite(tool, opacity, false)) return true;
  if (tool === 'eraser') return false;
  return (
    coloring.isStayInsideLinesEnabled() && coloring.isLineArtVisible() && coloring.getRegionMap() !== null
  );
}

export function getFillTouchedUndoCoords(params: {
  x: number;
  y: number;
  layerIndex: number;
  coloring: ColoringLayerController;
  logicalWidth: number;
  logicalHeight: number;
}): TileCoord[] {
  const regionMap = params.coloring.getActiveRegionMapForFill();
  if (regionMap) {
    const rid = params.coloring.getRegionAt(params.x, params.y);
    const bounds = rid > 0 ? regionMap.regions[rid - 1] : undefined;
    if (bounds) {
      const bleed = COLORING_WALL_DILATE_PX + 4;
      return getTouchedUndoTileCoords(
        {
          minX: bounds.minX - bleed,
          minY: bounds.minY - bleed,
          maxX: bounds.maxX + bleed,
          maxY: bounds.maxY + bleed,
        },
        params.logicalWidth,
        params.logicalHeight,
        [params.layerIndex]
      );
    }
  }
  return getAllUndoTileCoords(params.logicalWidth, params.logicalHeight, [params.layerIndex]);
}
