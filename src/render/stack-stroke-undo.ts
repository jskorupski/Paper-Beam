import { isArcTwistSymmetryMode } from '../core/fold-math';
import type * as T from '../core/types';
import { resetSmudgeCache } from './advanced-brushes';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import {
  promoteConcurrentDryPeersOp,
  type StackCommandOpsHost,
  stackBeginStrokeOp,
  stackEndStrokeOp,
  stackExtendStrokeOp,
} from './stack-command-ops';
import type { DirtyRectTracker } from './stack-dirty-rect';
import {
  type ActiveStrokeUndoSession,
  allocateDryStrokeUndoSession,
  finalizeStrokeUndoEntry,
  isStrokeLikelyWet,
  prepareWetStrokeBeforeTiles,
  releaseDryBackupSurfaces,
  restoreDryStrokeFromBackupTiles,
  type StackTileMutationDelta,
  snapshotDryStrokeUndoArea,
} from './stack-tile-ops';
import type { RippleEffect, StackInternalState } from './stack-types';
import type { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-dab-stepper';
import { restoreCompressedUndoTiles, type TileUndoManager, type UndoSceneSnapshot } from './tile-undo';
import { clearWatercolorStrokeCache, trimWatercolorTailTilePool } from './watercolor-compositor';
import type { WetTilePool } from './wet-tile-pool';

export interface StackMutationCtx {
  getOpsHost: () => StackCommandOpsHost;
  captureSceneSnapshot: () => UndoSceneSnapshot;
  tileUndo: TileUndoManager;
  activeStrokeUndo: Map<number, ActiveStrokeUndoSession>;
  dirtyTracker: DirtyRectTracker;
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  registry: CanvasSurfaceRegistry;
  layers: HTMLCanvasElement[];
  layerCtxs: CanvasRenderingContext2D[];
  layerVisible: boolean[];
  layerOpacity: number[];
  layerBlendMode: T.LayerBlendMode[];
  layerHasPixels: boolean[];
  activeStrokes: Map<number, ActiveStrokeState>;
  wetPool: WetTilePool;
  ripples: RippleEffect[];
  getActiveLayerIndex: () => number;
  setActiveLayerIndex: (idx: number) => void;
  getHistory: () => StackInternalState['history'];
  setActivePaper: (p: T.PaperId) => void;
  setInitialPaper: (p: T.PaperId) => void;
  setInitialColoringPageId: (p: string | null) => void;
  setLineArtVisible: (v: boolean) => void;
  resizeArtboard: (
    w: number,
    h: number,
    tier: T.StudioTier,
    preserve: boolean,
    preserveInit?: boolean
  ) => void;
  ensureLayerCount: (count: number) => void;
  syncTier: (tier: T.StudioTier) => void;
  shiftHistoryCursor: (d: number) => void;
  resetHistory: () => void;
  getCurrentTier: () => T.StudioTier;
  getSymmetryMode: () => T.SymmetryMode;
  getLogicalSize: () => { width: number; height: number };
  setSelectedStickerId: (id: string | null) => void;
  setDelta: (delta: StackTileMutationDelta) => void;
  finishPixelMutation: (layerIdx: number, markPixels?: boolean) => void;
  markDirty: () => void;
  renderFull: () => void;
}

export type BeginStrokeArgs = [
  number,
  number,
  T.BrushToolId,
  T.RainbowSubMode,
  string,
  number,
  number,
  T.QuantizedPoint,
  T.BrushEdgeMode?,
];

export function stackBeginStrokeWithUndo(c: StackMutationCtx, ...args: BeginStrokeArgs): void {
  const [pointerId, slotIndex, tool, subMode, color, sizePx, opacity, pt, brushEdge] = args;
  const { width, height } = c.getLogicalSize();
  const activeLayerIdx = c.getActiveLayerIndex();
  const eraseAllLayers = tool === 'eraser' && c.getCurrentTier() === 'play';
  const hasConcurrentOnLayer = promoteConcurrentDryPeersOp({
    activeStrokes: c.activeStrokes,
    activeStrokeUndo: c.activeStrokeUndo,
    layerCtxs: c.layerCtxs,
    layerHasPixels: c.layerHasPixels,
    registry: c.registry,
    wetPool: c.wetPool,
    layerIndex: activeLayerIdx,
    width,
    height,
  });
  const likelyWet = hasConcurrentOnLayer || isStrokeLikelyWet(tool, c.coloring, pt, opacity);
  const targetLayers = eraseAllLayers
    ? c.layers.map((_, idx) => idx).filter((idx) => c.layerVisible[idx] !== false)
    : [activeLayerIdx];
  const undoSess = allocateDryStrokeUndoSession({
    beforeScene: c.captureSceneSnapshot(),
    eraseAllLayers,
    layerHasPixels: c.layerHasPixels,
    layers: c.layers,
    targetLayers,
    width,
    height,
    allowDeferredBackup: !likelyWet && c.activeStrokeUndo.size === 0,
    registry: c.registry,
  });
  c.activeStrokeUndo.set(pointerId, undoSess);
  if (!likelyWet) {
    snapshotDryStrokeUndoArea({
      session: undoSess,
      pts: [pt],
      tool,
      layerIndex: activeLayerIdx,
      sizePx,
      symmetry: c.getSymmetryMode(),
      layers: c.layers,
      layerHasPixels: c.layerHasPixels,
      layerVisible: c.layerVisible,
      logicalWidth: width,
      logicalHeight: height,
    });
  }
  stackBeginStrokeOp(
    c.getOpsHost(),
    pointerId,
    slotIndex,
    tool,
    subMode,
    color,
    sizePx,
    opacity,
    pt,
    brushEdge,
    likelyWet
  );
  const startedStroke = c.activeStrokes.get(pointerId);
  if (startedStroke && !startedStroke.isWet && startedStroke.tool !== 'eraser') {
    c.layerHasPixels[startedStroke.layerIndex] = true;
  }
  c.dirtyTracker.onStrokeBegin(
    c.activeStrokes.get(pointerId),
    c.activeStrokes.size,
    c.getSymmetryMode(),
    c.ripples.length,
    sizePx,
    pt,
    width,
    height
  );
  c.markDirty();
}

export function stackExtendStrokeWithUndo(
  c: StackMutationCtx,
  pointerId: number,
  newPoints: readonly T.QuantizedPoint[]
): void {
  const { width, height } = c.getLogicalSize();
  const stroke = c.activeStrokes.get(pointerId);
  const prevLast = stroke && stroke.points.length > 0 ? stroke.points[stroke.points.length - 1] : null;
  const prevArcDist = stroke?.arcDist ?? 0;
  const prevCommittedSegIdx = stroke?.committedSegIdx;
  const undoSess = c.activeStrokeUndo.get(pointerId);
  if (stroke && !stroke.isWet && undoSess && newPoints.length > 0) {
    const undoPts = isArcTwistSymmetryMode(stroke.symmetry)
      ? [...stroke.points.slice(Math.min(stroke.committedSegIdx, stroke.points.length)), ...newPoints]
      : prevLast
        ? [prevLast, ...newPoints]
        : newPoints;
    snapshotDryStrokeUndoArea({
      session: undoSess,
      pts: undoPts,
      tool: stroke.tool,
      layerIndex: stroke.layerIndex,
      sizePx: stroke.sizePx,
      symmetry: stroke.symmetry,
      layers: c.layers,
      layerHasPixels: c.layerHasPixels,
      layerVisible: c.layerVisible,
      logicalWidth: width,
      logicalHeight: height,
      startArcDist: prevArcDist,
    });
  }
  if (!stackExtendStrokeOp(c.getOpsHost(), pointerId, newPoints)) return;
  c.dirtyTracker.onStrokeExtend(
    stroke,
    prevLast,
    newPoints,
    c.activeStrokes.size,
    c.getSymmetryMode(),
    c.ripples.length,
    width,
    height,
    prevArcDist,
    prevCommittedSegIdx
  );
  c.markDirty();
}

export function stackEndStrokeWithUndo(
  c: StackMutationCtx,
  pointerId: number,
  tier: T.StudioTier
): T.StudioCommand | null {
  const { width, height } = c.getLogicalSize();
  const undoSess = c.activeStrokeUndo.get(pointerId);
  c.activeStrokeUndo.delete(pointerId);
  const endingStroke = c.activeStrokes.get(pointerId);
  if (
    endingStroke &&
    !endingStroke.isWet &&
    undoSess &&
    endingStroke.committedSegIdx < endingStroke.points.length - 1
  ) {
    snapshotDryStrokeUndoArea({
      session: undoSess,
      pts: endingStroke.points.slice(endingStroke.committedSegIdx),
      tool: endingStroke.tool,
      layerIndex: endingStroke.layerIndex,
      sizePx: endingStroke.sizePx,
      symmetry: endingStroke.symmetry,
      layers: c.layers,
      layerHasPixels: c.layerHasPixels,
      layerVisible: c.layerVisible,
      logicalWidth: width,
      logicalHeight: height,
      startArcDist: endingStroke.arcDist,
    });
  }
  const cmd = stackEndStrokeOp(c.getOpsHost(), pointerId, tier, (finishedStroke) => {
    if (finishedStroke.isWet && undoSess) {
      undoSess.beforeScene = c.captureSceneSnapshot();
      prepareWetStrokeBeforeTiles({
        session: undoSess,
        stroke: finishedStroke,
        pointerId,
        wetPool: c.wetPool,
        layers: c.layers,
        layerHasPixels: c.layerHasPixels,
        layerVisible: c.layerVisible,
        logicalWidth: width,
        logicalHeight: height,
      });
    }
  });
  c.dirtyTracker.clearTailAndMarkFull();
  if (cmd) {
    const isEraserCmd = cmd.kind === 'stroke' && cmd.tool === 'eraser';
    const layerIdx = cmd.kind === 'stroke' ? cmd.layerIndex : c.getActiveLayerIndex();
    if (!isEraserCmd && layerIdx >= 0 && layerIdx < c.layerHasPixels.length) {
      c.layerHasPixels[layerIdx] = true;
    }
    for (const peer of c.activeStrokeUndo.values()) {
      if (peer.eraseAllLayers || (peer.layerWasBlankAtStart && layerIdx in peer.layerWasBlankAtStart)) {
        peer.peerCommittedOnLayer = true;
      }
    }
    if (undoSess) {
      const persistTiles = finalizeStrokeUndoEntry({
        session: undoSess,
        afterScene: c.captureSceneSnapshot(),
        layers: c.layers,
        logicalWidth: width,
        logicalHeight: height,
        tier,
        tileUndo: c.tileUndo,
        registry: c.registry,
      });
      c.setDelta({ dirtyPersistTiles: persistTiles, replaceAllTiles: false, commandCursorDelta: 1 });
    }
    c.finishPixelMutation(layerIdx, !isEraserCmd);
  } else {
    releaseDryBackupSurfaces(undoSess, c.registry);
  }
  if (c.activeStrokes.size === 0) {
    c.coloring.flushPendingCrispRefresh();
  }
  return cmd;
}

export function stackCancelStrokeWithUndo(c: StackMutationCtx, pointerId: number): void {
  const undoSess = c.activeStrokeUndo.get(pointerId);
  c.activeStrokeUndo.delete(pointerId);
  const stroke = c.activeStrokes.get(pointerId);
  if (!stroke) {
    releaseDryBackupSurfaces(undoSess, c.registry);
    return;
  }
  c.activeStrokes.delete(pointerId);
  if (stroke.tool === 'smudge') resetSmudgeCache();
  if (stroke.clipMask?.surfaceId) {
    c.coloring.releaseUnionClipMask(stroke.clipMask.surfaceId, c.registry);
  }
  if (stroke.isWet) {
    if (stroke.tool === 'watercolor') clearWatercolorStrokeCache(pointerId);
    c.wetPool.rollbackStroke(pointerId);
    trimWatercolorTailTilePool();
  } else if (!undoSess?.peerCommittedOnLayer) {
    if (undoSess?.dryTouchedCoordsByKey) {
      const { width, height } = c.getLogicalSize();
      restoreDryStrokeFromBackupTiles({
        session: undoSess,
        layerCtxs: c.layerCtxs,
        logicalWidth: width,
        logicalHeight: height,
      });
      if (undoSess.layerWasBlankAtStart?.[stroke.layerIndex] && c.activeStrokes.size === 0) {
        c.layerHasPixels[stroke.layerIndex] = false;
      }
    } else if (undoSess && undoSess.beforeTilesByKey.size > 0) {
      const { width, height } = c.getLogicalSize();
      restoreCompressedUndoTiles(Array.from(undoSess.beforeTilesByKey.values()), c.layerCtxs, width, height);
    }
  }
  releaseDryBackupSurfaces(undoSess, c.registry);
  if (c.activeStrokes.size === 0) {
    c.coloring.flushPendingCrispRefresh();
  }
  c.dirtyTracker.clearTailAndMarkFull();
  c.markDirty();
}
