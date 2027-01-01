import type * as T from '../core/types';
import { resetSmudgeCache } from './advanced-brushes';
import {
  type CommandRunnerHost,
  markCommandLayerHasPixels,
  restoreCommandsWithCheckpoint,
} from './command-runner';
import { reorderLayerOp } from './layer-ops';
import { type StackCommandOpsHost, stackClearActiveLayerOp, stackClearAllOp } from './stack-command-ops';
import type { DirtyRectTracker } from './stack-dirty-rect';
import {
  buildOpsHostFromState,
  clearActiveStrokeMapsOp,
  performStackResetBlank,
} from './stack-host-builders';
import {
  type BeginStrokeArgs,
  type StackMutationCtx,
  stackBeginStrokeWithUndo,
  stackCancelStrokeWithUndo,
  stackEndStrokeWithUndo,
  stackExtendStrokeWithUndo,
} from './stack-stroke-undo';
import {
  type ActiveStrokeUndoSession,
  captureSceneSnapshotFromFields,
  commitUndoCoordsDeltaOp,
  performTileUndoOrRedoOnStack,
  restoreStackFromTileBundleOp,
  type StackTileMutationDelta,
} from './stack-tile-ops';
import type { StackInternalState } from './stack-types';
import { getTouchedPersistTileCoords } from './tile-store';
import {
  captureCompressedUndoTiles,
  getAllUndoTileCoords,
  type TileUndoManager,
  type UndoSceneSnapshot,
} from './tile-undo';

export {
  type BeginStrokeArgs,
  markCommandLayerHasPixels,
  type StackMutationCtx,
  stackBeginStrokeWithUndo,
  stackCancelStrokeWithUndo,
  stackEndStrokeWithUndo,
  stackExtendStrokeWithUndo,
};

function cancelActiveStrokesBeforeClear(c: StackMutationCtx): void {
  if (c.activeStrokes.size === 0 && c.activeStrokeUndo.size === 0) return;
  clearActiveStrokeMapsOp(c.activeStrokeUndo, c.activeStrokes, c.registry, c.coloring);
  c.wetPool.disposeAll();
  c.coloring.flushPendingCrispRefresh();
}

export function stackClearActiveWithUndo(c: StackMutationCtx, tier: T.StudioTier): T.StudioCommand {
  cancelActiveStrokesBeforeClear(c);
  const { width, height } = c.getLogicalSize();
  const beforeScene = c.captureSceneSnapshot();
  const layerIdx = c.getActiveLayerIndex();
  const undoCoords = getAllUndoTileCoords(width, height, [layerIdx]);
  const beforeTiles = captureCompressedUndoTiles(c.layers, undoCoords, width, height, c.layerHasPixels);
  const cmd = stackClearActiveLayerOp(c.getOpsHost(), tier);
  resetSmudgeCache();
  c.ripples.length = 0;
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
  cancelActiveStrokesBeforeClear(c);
  const { width, height } = c.getLogicalSize();
  const beforeScene = c.captureSceneSnapshot();
  const undoCoords = getAllUndoTileCoords(
    width,
    height,
    c.layers.map((_, i) => i)
  );
  const beforeTiles = captureCompressedUndoTiles(c.layers, undoCoords, width, height, c.layerHasPixels);
  const cmds = stackClearAllOp(c.getOpsHost(), tier);
  resetSmudgeCache();
  c.ripples.length = 0;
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
    c.layerBlendMode,
    c.registry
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
    tier: c.getCurrentTier(),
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
    onColoringAsyncLoaded: c.renderFull,
  });
  if (!delta) return false;
  resetSmudgeCache();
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
  tier: T.StudioTier,
  isCancelled?: () => boolean
): Promise<boolean> {
  if (isCancelled?.()) return false;
  c.tileUndo.clear();
  clearActiveStrokeMapsOp(c.activeStrokeUndo, c.activeStrokes, c.registry);
  c.resetHistory();
  c.setSelectedStickerId(null);
  resetSmudgeCache();
  c.ripples.length = 0;
  c.wetPool.disposeAll();
  const applied = await restoreStackFromTileBundleOp({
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
    ensureLayerCount: c.ensureLayerCount,
    setActivePaper: c.setActivePaper,
    setInitialPaper: c.setInitialPaper,
    setInitialColoringPageId: c.setInitialColoringPageId,
    setLineArtVisible: c.setLineArtVisible,
    setActiveLayerIndex: c.setActiveLayerIndex,
    isCancelled,
  });
  if (!applied || isCancelled?.()) return false;
  c.syncTier(tier);
  c.renderFull();
  return true;
}

export function buildStackMutationCtxOp(
  s: StackInternalState,
  extra: {
    getOpsHost?: () => StackCommandOpsHost;
    syncState?: () => StackInternalState;
    tileUndo: TileUndoManager;
    activeStrokeUndo: Map<number, ActiveStrokeUndoSession>;
    dirtyTracker: DirtyRectTracker;
    setActiveLayerIndex: (idx: number) => void;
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
    setSelectedStickerId: (id: string | null) => void;
    setDelta: (delta: StackTileMutationDelta) => void;
    finishPixelMutation: (layerIdx: number, markPixels?: boolean) => void;
    markDirty: () => void;
    renderFull: () => void;
  }
): StackMutationCtx {
  const cur = () => (extra.syncState ? extra.syncState() : s);
  return {
    getOpsHost: extra.getOpsHost ?? (() => buildOpsHostFromState(cur())),
    captureSceneSnapshot: () => {
      const st = cur();
      return captureSceneSnapshotFromFields({
        activePaper: st.activePaper,
        coloring: st.coloring,
        lineArtVisible: st.lineArtVisible,
        activeLayerIndex: st.activeLayerIndex,
        layerCount: st.layers.length,
        layerVisible: st.layerVisible,
        layerOpacity: st.layerOpacity,
        layerBlendMode: st.layerBlendMode,
        layerHasPixels: st.layerHasPixels,
        stickers: st.stickers,
      });
    },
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
    getActiveLayerIndex: () => cur().activeLayerIndex,
    setActiveLayerIndex: extra.setActiveLayerIndex,
    getHistory: () => s.history,
    setActivePaper: s.setActivePaper,
    setInitialPaper: extra.setInitialPaper,
    setInitialColoringPageId: extra.setInitialColoringPageId,
    setLineArtVisible: extra.setLineArtVisible,
    resizeArtboard: extra.resizeArtboard,
    ensureLayerCount: extra.ensureLayerCount,
    syncTier: extra.syncTier,
    shiftHistoryCursor: (d) => s.history.shiftCursor(d),
    resetHistory: () => s.history.reset(),
    getCurrentTier: () => cur().currentTier,
    getSymmetryMode: () => cur().symmetryMode,
    getLogicalSize: () => {
      const st = cur();
      return { width: st.logicalWidth, height: st.logicalHeight };
    },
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
  let steps = 0;
  let step = history.stepUndo();
  while (step) {
    steps += 1;
    const undoneCmd = history.getAllCommands()[step.targetCursor];
    if (undoneCmd?.kind !== 'remap_artboard' || !history.canUndo()) break;
    step = history.stepUndo();
  }
  if (!step) return false;
  restoreCommandsWithCheckpoint(runnerHost, history.getActiveCommands(), step.targetCursor, step.checkpoint);
  resetSmudgeCache();
  for (let i = 0; i < c.layerHasPixels.length; i++) c.layerHasPixels[i] = false;
  for (const cmd of history.getActiveCommands()) markCommandLayerHasPixels(c.layerHasPixels, cmd);
  c.setDelta({ dirtyPersistTiles: [], replaceAllTiles: true, commandCursorDelta: -steps });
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
  let steps = 0;
  let step = history.stepRedo();
  if (!step) return false;
  resetSmudgeCache();
  while (step) {
    steps += 1;
    executeCommand(step.command);
    if (step.command.kind !== 'remap_artboard' || !history.canRedo()) break;
    step = history.stepRedo();
  }
  c.setDelta({ dirtyPersistTiles: [], replaceAllTiles: true, commandCursorDelta: steps });
  c.renderFull();
  return true;
}

export function stackPerformResetBlankWithCtx(
  c: StackMutationCtx,
  s: StackInternalState,
  tier: T.StudioTier
): void {
  c.tileUndo.clear();
  clearActiveStrokeMapsOp(c.activeStrokeUndo, c.activeStrokes, c.registry);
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

export function recordSceneOnlyUndoWithCtx(
  c: StackMutationCtx,
  beforeScene: UndoSceneSnapshot,
  commandCursorDelta = 1,
  isSetPaper = false
): void {
  c.tileUndo.push(
    {
      commandCursorDelta,
      beforeScene,
      afterScene: c.captureSceneSnapshot(),
      beforeTiles: [],
      afterTiles: [],
      isSetPaper,
    },
    c.getCurrentTier()
  );
  c.setDelta({ dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta });
}
