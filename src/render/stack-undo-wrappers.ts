import type * as T from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import { type CommandRunnerHost, deleteStickerOp } from './command-runner';
import type { RippleEffect } from './display-compositor';
import { reorderLayerOp } from './layer-ops';
import {
  type StackCommandOpsHost,
  stackBeginStrokeOp,
  stackBucketFillOp,
  stackClearActiveLayerOp,
  stackClearAllOp,
  stackEndStrokeOp,
  stackExtendStrokeOp,
  stackPlaceShapeOp,
  stackPlaceStickerOp,
  stackStampCutoutOp,
  stackTransformStickerOp,
  stackUndoOp,
} from './stack-command-ops';
import type { DirtyRectTracker } from './stack-dirty-rect';
import {
  buildOpsHostFromState,
  performStackResetBlank,
  type StackInternalState,
} from './stack-host-builders';
import {
  type ActiveStrokeUndoSession,
  allocateDryStrokeUndoSession,
  captureSceneSnapshotFromFields,
  commitUndoCoordsDeltaOp,
  finalizeStrokeUndoEntry,
  getFillTouchedUndoCoords,
  isStrokeLikelyWet,
  performTileUndoOrRedoOnStack,
  prepareWetStrokeBeforeTiles,
  releaseDryBackupSurfaces,
  restoreDryStrokeFromBackupTiles,
  restoreStackFromTileBundleOp,
  type StackTileMutationDelta,
  snapshotDryStrokeUndoArea,
} from './stack-tile-ops';
import type { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-executor';
import { getTouchedPersistTileCoords } from './tile-store';
import {
  captureCompressedUndoTiles,
  getAllUndoTileCoords,
  getTouchedUndoTileCoords,
  restoreCompressedUndoTiles,
  type TileUndoManager,
  type UndoSceneSnapshot,
} from './tile-undo';
import { clearWatercolorStrokeCache } from './watercolor-compositor';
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
  resizeArtboard: (w: number, h: number, tier: T.StudioTier, preserve: boolean) => void;
  syncTier: (tier: T.StudioTier) => void;
  shiftHistoryCursor: (d: number) => void;
  resetHistory: () => void;
  getCurrentTier: () => T.StudioTier;
  getSymmetryMode: () => T.SymmetryMode;
  getLogicalSize: () => { width: number; height: number };
  setSelectedStickerId: (id: string | null) => void;
  setDelta: (delta: StackTileMutationDelta) => void;
  finishPixelMutation: (layerIdx: number) => void;
  markDirty: () => void;
  renderFull: () => void;
}

export function stackBucketFillWithUndo(
  c: StackMutationCtx,
  x: number,
  y: number,
  color: string,
  tier: T.StudioTier,
  glitter: boolean,
  forcedPatternId?: string | null
): T.FillCommand | T.PatternFillCommand | null {
  const { width, height } = c.getLogicalSize();
  const beforeScene = c.captureSceneSnapshot();
  const undoCoords = getFillTouchedUndoCoords({
    x,
    y,
    layerIndex: c.getActiveLayerIndex(),
    coloring: c.coloring,
    logicalWidth: width,
    logicalHeight: height,
  });
  const beforeTiles = captureCompressedUndoTiles(c.layers, undoCoords, width, height, c.layerHasPixels);
  const cmd = stackBucketFillOp(c.getOpsHost(), x, y, color, tier, glitter, forcedPatternId);
  if (!cmd) return null;
  c.finishPixelMutation(cmd.layerIndex);
  c.setDelta(
    commitUndoCoordsDeltaOp({
      undoCoords,
      beforeTiles,
      beforeScene,
      afterScene: c.captureSceneSnapshot(),
      layers: c.layers,
      logicalWidth: width,
      logicalHeight: height,
      tier,
      tileUndo: c.tileUndo,
      commandCursorDelta: 1,
    })
  );
  return cmd;
}

export type PlaceShapeArgs = [
  T.ShapeKind,
  number,
  number,
  number,
  number,
  string,
  T.ShapeStyleMode,
  number,
  T.StudioTier,
  string?,
  number?,
  number?,
];

export function stackPlaceShapeWithUndo(c: StackMutationCtx, args: PlaceShapeArgs): T.ShapeCommand {
  const { width, height } = c.getLogicalSize();
  const [, cx, cy, rx, ry, , , strokeWidth, tier] = args;
  const maxR = Math.ceil(Math.hypot(rx, ry) * 1.15) + strokeWidth + 16;
  const bounds = { minX: cx - maxR, minY: cy - maxR, maxX: cx + maxR, maxY: cy + maxR };
  const beforeScene = c.captureSceneSnapshot();
  const undoCoords = getTouchedUndoTileCoords(bounds, width, height, [c.getActiveLayerIndex()]);
  const beforeTiles = captureCompressedUndoTiles(c.layers, undoCoords, width, height, c.layerHasPixels);
  const cmd = stackPlaceShapeOp(c.getOpsHost(), ...args);
  c.finishPixelMutation(cmd.layerIndex);
  c.setDelta(
    commitUndoCoordsDeltaOp({
      undoCoords,
      beforeTiles,
      beforeScene,
      afterScene: c.captureSceneSnapshot(),
      layers: c.layers,
      logicalWidth: width,
      logicalHeight: height,
      tier,
      tileUndo: c.tileUndo,
      commandCursorDelta: 1,
    })
  );
  return cmd;
}

export function stackStampCutoutWithUndo(
  c: StackMutationCtx,
  args: [T.FoldMode, string, readonly T.FoldCutOp[], T.StudioTier, number?]
): T.StampCutoutCommand {
  const { width, height } = c.getLogicalSize();
  const [, , , tier, sizeOpt] = args;
  const sizePx = Math.round(sizeOpt ?? Math.min(width, height) * 0.72);
  const r = Math.ceil(sizePx * 0.75) + 16;
  const cx = Math.round(width * 0.5);
  const cy = Math.round(height * 0.5);
  const bounds = { minX: cx - r, minY: cy - r, maxX: cx + r, maxY: cy + r };
  const beforeScene = c.captureSceneSnapshot();
  const undoCoords = getTouchedUndoTileCoords(bounds, width, height, [c.getActiveLayerIndex()]);
  const beforeTiles = captureCompressedUndoTiles(c.layers, undoCoords, width, height, c.layerHasPixels);
  const cmd = stackStampCutoutOp(c.getOpsHost(), ...args);
  c.finishPixelMutation(cmd.layerIndex);
  c.setDelta(
    commitUndoCoordsDeltaOp({
      undoCoords,
      beforeTiles,
      beforeScene,
      afterScene: c.captureSceneSnapshot(),
      layers: c.layers,
      logicalWidth: width,
      logicalHeight: height,
      tier,
      tileUndo: c.tileUndo,
      commandCursorDelta: 1,
    })
  );
  return cmd;
}

export function stackBeginStrokeWithUndo(
  c: StackMutationCtx,
  pointerId: number,
  slotIndex: number,
  tool: T.BrushToolId,
  subMode: T.RainbowSubMode,
  color: string,
  sizePx: number,
  opacity: number,
  pt: T.QuantizedPoint
): void {
  const { width, height } = c.getLogicalSize();
  const eraseAllLayers = tool === 'eraser' && c.getCurrentTier() === 'play';
  const likelyWet = isStrokeLikelyWet(tool, c.coloring, pt);
  const targetLayers = eraseAllLayers ? c.layers.map((_, idx) => idx) : [c.getActiveLayerIndex()];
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
      layerIndex: c.getActiveLayerIndex(),
      sizePx,
      symmetry: eraseAllLayers ? 'none' : c.getSymmetryMode(),
      layers: c.layers,
      layerHasPixels: c.layerHasPixels,
      logicalWidth: width,
      logicalHeight: height,
    });
  }
  stackBeginStrokeOp(c.getOpsHost(), pointerId, slotIndex, tool, subMode, color, sizePx, opacity, pt);
  const startedStroke = c.activeStrokes.get(pointerId);
  if (startedStroke && !startedStroke.isWet) {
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
  const undoSess = c.activeStrokeUndo.get(pointerId);
  if (stroke && !stroke.isWet && undoSess && newPoints.length > 0) {
    snapshotDryStrokeUndoArea({
      session: undoSess,
      pts: prevLast ? [prevLast, ...newPoints] : newPoints,
      tool: stroke.tool,
      layerIndex: stroke.layerIndex,
      sizePx: stroke.sizePx,
      symmetry: stroke.symmetry,
      layers: c.layers,
      layerHasPixels: c.layerHasPixels,
      logicalWidth: width,
      logicalHeight: height,
      startArcDist: stroke.arcDist,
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
    height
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
  const cmd = stackEndStrokeOp(c.getOpsHost(), pointerId, tier, (finishedStroke) => {
    if (finishedStroke.isWet && undoSess) {
      prepareWetStrokeBeforeTiles({
        session: undoSess,
        stroke: finishedStroke,
        pointerId,
        wetPool: c.wetPool,
        layers: c.layers,
        layerHasPixels: c.layerHasPixels,
        logicalWidth: width,
        logicalHeight: height,
      });
    }
  });
  c.dirtyTracker.clearTailAndMarkFull();
  if (cmd) {
    const layerIdx = cmd.kind === 'stroke' ? cmd.layerIndex : c.getActiveLayerIndex();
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
    c.finishPixelMutation(layerIdx);
  } else {
    releaseDryBackupSurfaces(undoSess, c.registry);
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
  if (stroke.isWet) {
    if (stroke.tool === 'watercolor') clearWatercolorStrokeCache(pointerId);
    c.wetPool.rollbackStroke(pointerId);
  } else if (undoSess?.dryTouchedCoordsByKey) {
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
  releaseDryBackupSurfaces(undoSess, c.registry);
  c.dirtyTracker.clearTailAndMarkFull();
  c.markDirty();
}

export function stackClearActiveWithUndo(c: StackMutationCtx, tier: T.StudioTier): T.StudioCommand {
  const { width, height } = c.getLogicalSize();
  const beforeScene = c.captureSceneSnapshot();
  const layerIdx = c.getActiveLayerIndex();
  const undoCoords = getAllUndoTileCoords(width, height, [layerIdx]);
  const beforeTiles = captureCompressedUndoTiles(c.layers, undoCoords, width, height, c.layerHasPixels);
  const cmd = stackClearActiveLayerOp(c.getOpsHost(), tier);
  c.setSelectedStickerId(null);
  c.layerHasPixels[layerIdx] = false;
  c.setDelta(
    commitUndoCoordsDeltaOp({
      undoCoords,
      beforeTiles,
      beforeScene,
      afterScene: c.captureSceneSnapshot(),
      layers: c.layers,
      logicalWidth: width,
      logicalHeight: height,
      layerHasPixels: c.layerHasPixels,
      tier,
      tileUndo: c.tileUndo,
      commandCursorDelta: 1,
    })
  );
  c.renderFull();
  return cmd;
}

export function stackClearAllWithUndo(c: StackMutationCtx, tier: T.StudioTier): T.StudioCommand[] {
  const { width, height } = c.getLogicalSize();
  const beforeScene = c.captureSceneSnapshot();
  const undoCoords = getAllUndoTileCoords(
    width,
    height,
    c.layers.map((_, i) => i)
  );
  const beforeTiles = captureCompressedUndoTiles(c.layers, undoCoords, width, height, c.layerHasPixels);
  const cmds = stackClearAllOp(c.getOpsHost(), tier);
  c.setSelectedStickerId(null);
  for (let i = 0; i < c.layerHasPixels.length; i++) c.layerHasPixels[i] = false;
  c.setDelta(
    commitUndoCoordsDeltaOp({
      undoCoords,
      beforeTiles,
      beforeScene,
      afterScene: c.captureSceneSnapshot(),
      layers: c.layers,
      logicalWidth: width,
      logicalHeight: height,
      layerHasPixels: c.layerHasPixels,
      tier,
      tileUndo: c.tileUndo,
      commandCursorDelta: Math.max(1, cmds.length),
      replaceAllTiles: true,
    })
  );
  c.renderFull();
  return cmds;
}

export function stackReorderLayerWithUndo(
  c: StackMutationCtx,
  fromIndex: number,
  toIndex: number
): T.ReorderLayerCommand | null {
  if (
    fromIndex < 0 ||
    fromIndex >= c.layers.length ||
    toIndex < 0 ||
    toIndex >= c.layers.length ||
    fromIndex === toIndex
  ) {
    return null;
  }
  const { width, height } = c.getLogicalSize();
  const beforeScene = c.captureSceneSnapshot();
  const nextIdx = reorderLayerOp(
    c.layers,
    c.layerCtxs,
    c.layerVisible,
    c.getActiveLayerIndex(),
    fromIndex,
    toIndex,
    c.layers.length,
    c.layerOpacity,
    c.layerBlendMode
  );
  c.setActiveLayerIndex(nextIdx);
  const prevFlag = c.layerHasPixels[fromIndex] ?? false;
  c.layerHasPixels[fromIndex] = c.layerHasPixels[toIndex] ?? false;
  c.layerHasPixels[toIndex] = prevFlag;
  const history = c.getHistory();
  const cmd: T.ReorderLayerCommand = {
    kind: 'reorder_layer',
    id: history.allocateCommandId(),
    fromIndex,
    toIndex,
  };
  history.pushCommand(cmd, c.getCurrentTier());
  c.tileUndo.push(
    {
      commandCursorDelta: 1,
      beforeScene,
      afterScene: c.captureSceneSnapshot(),
      beforeTiles: [],
      afterTiles: [],
      swapLayers: { from: fromIndex, to: toIndex },
    },
    c.getCurrentTier()
  );
  c.setDelta({
    dirtyPersistTiles: getTouchedPersistTileCoords(
      { minX: 0, minY: 0, maxX: Math.max(0, width - 1), maxY: Math.max(0, height - 1) },
      width,
      height,
      [fromIndex, toIndex]
    ),
    replaceAllTiles: false,
    commandCursorDelta: 1,
  });
  c.renderFull();
  return cmd;
}

export function stackRunTileUndoOrRedoWithCtx(c: StackMutationCtx, dir: 'undo' | 'redo'): boolean {
  const { width, height } = c.getLogicalSize();
  const delta = performTileUndoOrRedoOnStack({
    dir,
    tileUndo: c.tileUndo,
    layers: c.layers,
    layerCtxs: c.layerCtxs,
    layerVisible: c.layerVisible,
    layerOpacity: c.layerOpacity,
    layerBlendMode: c.layerBlendMode,
    layerHasPixels: c.layerHasPixels,
    stickers: c.stickers,
    coloring: c.coloring,
    registry: c.registry,
    logicalWidth: width,
    logicalHeight: height,
    setActivePaper: c.setActivePaper,
    setLineArtVisible: c.setLineArtVisible,
    setActiveLayerIndex: c.setActiveLayerIndex,
    shiftHistoryCursor: c.shiftHistoryCursor,
  });
  if (!delta) return false;
  c.ripples.length = 0;
  c.setSelectedStickerId(null);
  c.setDelta(delta);
  c.renderFull();
  return true;
}

export async function stackRestoreTileBundleWithCtx(
  c: StackMutationCtx,
  meta: T.StoredArtworkMeta,
  tiles: readonly T.StoredTileRecord[],
  tier: T.StudioTier
): Promise<void> {
  c.tileUndo.clear();
  c.activeStrokeUndo.clear();
  c.resetHistory();
  c.setSelectedStickerId(null);
  c.activeStrokes.clear();
  c.wetPool.disposeAll();
  await restoreStackFromTileBundleOp({
    meta,
    tiles,
    tier,
    layers: c.layers,
    layerCtxs: c.layerCtxs,
    layerVisible: c.layerVisible,
    layerOpacity: c.layerOpacity,
    layerBlendMode: c.layerBlendMode,
    layerHasPixels: c.layerHasPixels,
    stickers: c.stickers,
    coloring: c.coloring,
    registry: c.registry,
    resizeArtboard: c.resizeArtboard,
    setActivePaper: c.setActivePaper,
    setInitialPaper: c.setInitialPaper,
    setInitialColoringPageId: c.setInitialColoringPageId,
    setLineArtVisible: c.setLineArtVisible,
    setActiveLayerIndex: c.setActiveLayerIndex,
  });
  c.syncTier(tier);
  c.renderFull();
}

export function buildStackMutationCtxOp(
  s: StackInternalState,
  extra: {
    tileUndo: TileUndoManager;
    activeStrokeUndo: Map<number, ActiveStrokeUndoSession>;
    dirtyTracker: DirtyRectTracker;
    setActiveLayerIndex: (idx: number) => void;
    setInitialPaper: (p: T.PaperId) => void;
    setInitialColoringPageId: (p: string | null) => void;
    setLineArtVisible: (v: boolean) => void;
    resizeArtboard: (w: number, h: number, tier: T.StudioTier, preserve: boolean) => void;
    syncTier: (tier: T.StudioTier) => void;
    setSelectedStickerId: (id: string | null) => void;
    setDelta: (delta: StackTileMutationDelta) => void;
    finishPixelMutation: (layerIdx: number) => void;
    markDirty: () => void;
    renderFull: () => void;
  }
): StackMutationCtx {
  return {
    getOpsHost: () => buildOpsHostFromState(s),
    captureSceneSnapshot: () =>
      captureSceneSnapshotFromFields({
        activePaper: s.activePaper,
        coloring: s.coloring,
        lineArtVisible: s.lineArtVisible,
        activeLayerIndex: s.activeLayerIndex,
        layerCount: s.layers.length,
        layerVisible: s.layerVisible,
        layerOpacity: s.layerOpacity,
        layerBlendMode: s.layerBlendMode,
        stickers: s.stickers,
      }),
    tileUndo: extra.tileUndo,
    activeStrokeUndo: extra.activeStrokeUndo,
    dirtyTracker: extra.dirtyTracker,
    coloring: s.coloring,
    stickers: s.stickers,
    registry: s.registry,
    layers: s.layers,
    layerCtxs: s.layerCtxs,
    layerVisible: s.layerVisible,
    layerOpacity: s.layerOpacity,
    layerBlendMode: s.layerBlendMode,
    layerHasPixels: s.layerHasPixels,
    activeStrokes: s.activeStrokes,
    wetPool: s.wetPool,
    ripples: s.ripples,
    getActiveLayerIndex: () => s.activeLayerIndex,
    setActiveLayerIndex: extra.setActiveLayerIndex,
    getHistory: () => s.history,
    setActivePaper: s.setActivePaper,
    setInitialPaper: extra.setInitialPaper,
    setInitialColoringPageId: extra.setInitialColoringPageId,
    setLineArtVisible: extra.setLineArtVisible,
    resizeArtboard: extra.resizeArtboard,
    syncTier: extra.syncTier,
    shiftHistoryCursor: (d) => s.history.shiftCursor(d),
    resetHistory: () => s.history.reset(),
    getCurrentTier: () => s.currentTier,
    getSymmetryMode: () => s.symmetryMode,
    getLogicalSize: () => ({ width: s.logicalWidth, height: s.logicalHeight }),
    setSelectedStickerId: extra.setSelectedStickerId,
    setDelta: extra.setDelta,
    finishPixelMutation: extra.finishPixelMutation,
    markDirty: extra.markDirty,
    renderFull: extra.renderFull,
  };
}

export function stackPerformUndoWithFallback(
  c: StackMutationCtx,
  runnerHost: CommandRunnerHost,
  history: StackInternalState['history'],
  allowHistoryFallback = true
): boolean {
  if (stackRunTileUndoOrRedoWithCtx(c, 'undo')) return true;
  if (!allowHistoryFallback) return false;
  c.tileUndo.clear();
  if (!stackUndoOp(runnerHost, history)) return false;
  for (let i = 0; i < c.layerHasPixels.length; i++) c.layerHasPixels[i] = false;
  for (const cmd of history.getActiveCommands()) markCommandLayerHasPixels(c.layerHasPixels, cmd);
  c.setDelta({ dirtyPersistTiles: [], replaceAllTiles: true, commandCursorDelta: -1 });
  c.renderFull();
  return true;
}

export function stackPerformRedoWithFallback(
  c: StackMutationCtx,
  _runnerHost: CommandRunnerHost,
  history: StackInternalState['history'],
  executeCommand: (cmd: T.StudioCommand) => void,
  allowHistoryFallback = true
): boolean {
  if (stackRunTileUndoOrRedoWithCtx(c, 'redo')) return true;
  if (!allowHistoryFallback) return false;
  const step = history.stepRedo();
  if (!step) return false;
  executeCommand(step.command);
  c.setDelta({ dirtyPersistTiles: [], replaceAllTiles: true, commandCursorDelta: 1 });
  c.renderFull();
  return true;
}

export function stackPerformResetBlankWithCtx(
  c: StackMutationCtx,
  s: StackInternalState,
  tier: T.StudioTier
): void {
  c.tileUndo.clear();
  c.activeStrokeUndo.clear();
  c.resetHistory();
  c.setInitialColoringPageId(null);
  c.setLineArtVisible(true);
  c.setSelectedStickerId(null);
  c.dirtyTracker.clearTailAndMarkFull();
  c.setActiveLayerIndex(0);
  performStackResetBlank(s);
  c.syncTier(tier);
  c.renderFull();
}

export function markCommandLayerHasPixels(layerHasPixels: boolean[], cmd: T.StudioCommand): void {
  if (!('layerIndex' in cmd) || typeof cmd.layerIndex !== 'number') return;
  if (cmd.layerIndex < 0 || cmd.layerIndex >= layerHasPixels.length) return;
  if (cmd.kind === 'clear_layer') {
    if (cmd.allLayers) {
      for (let i = 0; i < layerHasPixels.length; i++) layerHasPixels[i] = false;
    } else {
      layerHasPixels[cmd.layerIndex] = false;
    }
    return;
  }
  layerHasPixels[cmd.layerIndex] = true;
}

export function recordSceneOnlyUndoWithCtx(
  c: StackMutationCtx,
  beforeScene: UndoSceneSnapshot,
  commandCursorDelta = 1
): void {
  c.tileUndo.push(
    {
      commandCursorDelta,
      beforeScene,
      afterScene: c.captureSceneSnapshot(),
      beforeTiles: [],
      afterTiles: [],
    },
    c.getCurrentTier()
  );
  c.setDelta({ dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta });
}

export function stackTransformStickerWithUndo(
  c: StackMutationCtx,
  selectedStickerId: string | null,
  cx: number,
  cy: number,
  options?: {
    scale?: number;
    rotationRad?: number;
    tier?: T.StudioTier;
    recordCommand?: boolean;
    beforeScene?: UndoSceneSnapshot;
  }
): T.StudioCommand | null {
  const beforeScene =
    options?.recordCommand !== false ? (options?.beforeScene ?? c.captureSceneSnapshot()) : null;
  const cmd = stackTransformStickerOp(c.getOpsHost(), selectedStickerId, cx, cy, options);
  if (options?.recordCommand === false) {
    c.dirtyTracker.markFullDirty();
    c.markDirty();
  } else if (cmd) {
    if (beforeScene) recordSceneOnlyUndoWithCtx(c, beforeScene, 1);
    c.renderFull();
  }
  return cmd;
}

export function stackDeleteStickerWithUndo(
  c: StackMutationCtx,
  history: StackInternalState['history'],
  selectedStickerId: string | null,
  tier: T.StudioTier
): T.StudioCommand | null {
  const beforeScene = c.captureSceneSnapshot();
  const cmd = deleteStickerOp(c.stickers, history, selectedStickerId, tier);
  c.setSelectedStickerId(null);
  if (cmd) {
    recordSceneOnlyUndoWithCtx(c, beforeScene, 1);
    c.renderFull();
  } else {
    c.dirtyTracker.markFullDirty();
    c.markDirty();
  }
  return cmd;
}

export function stackPlaceStickerWithUndo(
  c: StackMutationCtx,
  assetId: string,
  tier: T.StudioTier,
  cx?: number,
  cy?: number,
  finish: T.StickerFinish = 'matte',
  scale = 1
): T.PlaceStickerCommand {
  const beforeScene = c.captureSceneSnapshot();
  const cmd = stackPlaceStickerOp(c.getOpsHost(), assetId, tier, cx, cy, finish, scale);
  c.setSelectedStickerId(cmd.instance.instanceId);
  recordSceneOnlyUndoWithCtx(c, beforeScene, 1);
  c.renderFull();
  return cmd;
}
