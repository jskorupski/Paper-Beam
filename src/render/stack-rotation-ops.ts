import type { CommandHistory } from '../core/command-log';
import type * as T from '../core/types';
import type { ExpandedArtboardLayout } from '../core/viewport-canvas-math';
import type { CommandRunnerHost } from './command-runner';
import {
  clearRotationStateStore,
  commitRotationStateStore,
  type RotationOriginSnapshot,
  type RotationStateStore,
  type RotationSyncHost,
  restoreAndRunHistoryOp,
  restoreRotationOriginSnapshot,
  syncRotatedArtboardOp,
} from './rotation-expansion';
import type { StackInternalState } from './stack-host-builders';
import {
  type StackMutationCtx,
  stackPerformRedoWithFallback,
  stackPerformUndoWithFallback,
} from './stack-undo-wrappers';
import type { TileUndoManager, UndoSceneSnapshot } from './tile-undo';

/** Commits pending rotation remap into history, keeping pre-rotation CoW undo history intact. */
export function commitStackRotationOp(params: {
  store: RotationStateStore;
  state: StackInternalState;
  tileUndo: TileUndoManager;
  captureScene: () => UndoSceneSnapshot;
  clearBundleUndo: () => void;
}): void {
  commitRotationStateStore({
    store: params.store,
    history: params.state.history,
    tier: params.state.currentTier,
    clearTileUndoAndMarkBundle: params.clearBundleUndo,
    pushRemapUndoTransition: (beforeOrigin, afterLayout) => {
      if (!params.tileUndo.canUndo()) return;
      const snap = params.captureScene();
      params.tileUndo.push(
        {
          commandCursorDelta: 1,
          beforeScene: snap,
          afterScene: snap,
          beforeTiles: [],
          afterTiles: [],
          remapTransition: { beforeOrigin, afterLayout },
        },
        params.state.currentTier
      );
    },
  });
}

/** Restores a pre-rotation `RotationOriginSnapshot` onto stack layers without clearing undo. */
export function applyStackRemapUndoOriginOp(
  s: StackInternalState,
  orig: RotationOriginSnapshot,
  resizeNoPreserve: (w: number, h: number, t: T.StudioTier) => void
): void {
  restoreRotationOriginSnapshot({
    snapshot: orig,
    tier: s.currentTier,
    layers: s.layers,
    layerCtxs: s.layerCtxs,
    layerHasPixels: s.layerHasPixels,
    coloring: s.coloring,
    stickers: s.stickers,
    registry: s.registry,
    resizeArtboardNoPreserve: resizeNoPreserve,
  });
}

/** Steps remap-undo/redo transitions seamlessly while preserving user undo/redo steps and viewport fit. */
export function runStackHistoryWithRotationOp(params: {
  dir: 'undo' | 'redo';
  rotHost: RotationSyncHost;
  vpW: number;
  vpH: number;
  tier: T.StudioTier;
  getCtx: () => StackMutationCtx;
  getRunnerHost: () => CommandRunnerHost;
  history: CommandHistory;
  allowHistoryFallback: boolean;
  executeCommand: (c: T.StudioCommand) => void;
  onStepRemapUndo?: (beforeOrigin: RotationOriginSnapshot) => void;
  onStepRemapRedo?: (afterLayout: ExpandedArtboardLayout) => void;
}): boolean {
  const fn = (): boolean => {
    const ctx = params.getCtx();
    let totalCursorDelta = 0;
    let steppedRemap = false;
    if (params.dir === 'undo') {
      while (ctx.tileUndo.peekUndoEntry()?.remapTransition && params.onStepRemapUndo) {
        const popped = ctx.tileUndo.stepUndoRemapTransition();
        if (!popped?.remapTransition) break;
        params.onStepRemapUndo(popped.remapTransition.beforeOrigin);
        ctx.shiftHistoryCursor(-popped.commandCursorDelta);
        totalCursorDelta -= popped.commandCursorDelta;
        steppedRemap = true;
      }
      const userEntry = ctx.tileUndo.peekUndoEntry();
      const userDelta = userEntry ? -userEntry.commandCursorDelta : -1;
      const changed = stackPerformUndoWithFallback(
        ctx,
        params.getRunnerHost(),
        params.history,
        params.allowHistoryFallback
      );
      if (steppedRemap) {
        ctx.setDelta({
          dirtyPersistTiles: [],
          replaceAllTiles: true,
          commandCursorDelta: totalCursorDelta + (changed ? userDelta : 0),
        });
        if (params.vpW > 20 && params.vpH > 20 && !params.rotHost.getRotationOrigin()) {
          syncRotatedArtboardOp(params.rotHost, params.vpW, params.vpH, params.tier, true, true, 1.035);
        }
        ctx.renderFull();
        return true;
      }
      return changed;
    }
    while (ctx.tileUndo.peekRedoEntry()?.remapTransition && params.onStepRemapRedo) {
      const stepped = ctx.tileUndo.stepRedoRemapTransition();
      if (!stepped?.remapTransition) break;
      params.onStepRemapRedo(stepped.remapTransition.afterLayout);
      ctx.shiftHistoryCursor(stepped.commandCursorDelta);
      totalCursorDelta += stepped.commandCursorDelta;
      steppedRemap = true;
    }
    const userEntry = ctx.tileUndo.peekRedoEntry();
    const userDelta = userEntry ? userEntry.commandCursorDelta : 1;
    const changed = stackPerformRedoWithFallback(
      ctx,
      params.getRunnerHost(),
      params.history,
      params.executeCommand,
      params.allowHistoryFallback
    );
    if (steppedRemap) {
      ctx.setDelta({
        dirtyPersistTiles: [],
        replaceAllTiles: true,
        commandCursorDelta: totalCursorDelta + (changed ? userDelta : 0),
      });
      ctx.renderFull();
      return true;
    }
    return changed;
  };
  return restoreAndRunHistoryOp(params.rotHost, params.vpW, params.vpH, params.tier, fn);
}

/** Executes undo/redo with rotation-origin restoration, remap-transition stepping, and zoom re-clamp. */
export function runStackHistoryDirOp(params: {
  dir: 'undo' | 'redo';
  state: StackInternalState;
  rotHost: RotationSyncHost;
  stageSize: { width: number; height: number } | null;
  displayWidth: number;
  displayHeight: number;
  getCtx: () => StackMutationCtx;
  getRunnerHost: () => CommandRunnerHost;
  history: CommandHistory;
  allowHistoryFallback: boolean;
  executeCommand: (c: T.StudioCommand) => void;
  resizeArtboard: (
    w: number,
    h: number,
    t: T.StudioTier,
    preservePixels: boolean,
    remap?: ExpandedArtboardLayout,
    preserveInit?: boolean,
    skipRedraw?: boolean
  ) => void;
  reclampZoom: () => void;
}): boolean {
  const { state } = params;
  const prevW = state.logicalWidth;
  const prevH = state.logicalHeight;
  const changed = runStackHistoryWithRotationOp({
    dir: params.dir,
    rotHost: params.rotHost,
    vpW: params.stageSize && params.stageSize.width > 20 ? params.stageSize.width : params.displayWidth,
    vpH: params.stageSize && params.stageSize.height > 20 ? params.stageSize.height : params.displayHeight,
    tier: state.currentTier,
    getCtx: params.getCtx,
    getRunnerHost: params.getRunnerHost,
    history: params.history,
    allowHistoryFallback: params.allowHistoryFallback,
    executeCommand: params.executeCommand,
    onStepRemapUndo: (orig) =>
      applyStackRemapUndoOriginOp(state, orig, (w, h, t) =>
        params.resizeArtboard(w, h, t, false, undefined, true, true)
      ),
    onStepRemapRedo: (lay) =>
      params.resizeArtboard(lay.width, lay.height, state.currentTier, true, lay, true),
  });
  if (changed && state.zoom > 1.001 && (state.logicalWidth !== prevW || state.logicalHeight !== prevH)) {
    params.reclampZoom();
  }
  return changed;
}

/** Applies live `CanvasStack` field values onto a cached `StackInternalState` object. */
export function syncInternalStateFieldsOp(
  s: StackInternalState,
  fields: Partial<StackInternalState>
): StackInternalState {
  return Object.assign(s, fields);
}

/** Helper to perform full stack artboard resize with pixel-flag clearing and redraw. */
export function performCanvasResizeOp(params: {
  width: number;
  height: number;
  tier: T.StudioTier;
  preservePixels: boolean;
  remap?: {
    sx?: number;
    sy?: number;
    sw?: number;
    sh?: number;
    dx: number;
    dy: number;
    drawW: number;
    drawH: number;
    scale?: number;
  };
  state: StackInternalState;
  ensureLayers: (
    count: number,
    preservePixels?: boolean,
    remap?: {
      sx?: number;
      sy?: number;
      sw?: number;
      sh?: number;
      dx: number;
      dy: number;
      drawW: number;
      drawH: number;
    }
  ) => void;
  performResize: (
    s: StackInternalState,
    w: number,
    h: number,
    t: T.StudioTier,
    el: (
      count: number,
      preservePixels?: boolean,
      remap?: {
        sx?: number;
        sy?: number;
        sw?: number;
        sh?: number;
        dx: number;
        dy: number;
        drawW: number;
        drawH: number;
      }
    ) => void,
    keep: boolean,
    remap?: {
      sx?: number;
      sy?: number;
      sw?: number;
      sh?: number;
      dx: number;
      dy: number;
      drawW: number;
      drawH: number;
      scale: number;
    }
  ) => void;
  layerHasPixels: boolean[];
  skipRedraw: boolean;
  redraw: () => void;
}): void {
  params.performResize(
    params.state,
    params.width,
    params.height,
    params.tier,
    params.ensureLayers,
    params.preservePixels,
    params.remap ? { ...params.remap, scale: params.remap.scale ?? 1 } : undefined
  );
  if (!params.preservePixels) params.layerHasPixels.fill(false);
  if (!params.skipRedraw) params.redraw();
}

/** Runs `CanvasStack.applyRestoredMeta` dim-check to prevent poisoned post-rotation `initialColoringLayout`. */
export function resolveRestoredInitialColoringLayout(
  meta: T.StoredArtworkMeta
): T.ColoringPlacementLayout | null {
  const initW = meta.initialWidth ?? meta.width;
  const initH = meta.initialHeight ?? meta.height;
  const dimsUnchanged = meta.width === initW && meta.height === initH;
  return meta.initialColoringLayout ?? (dimsUnchanged ? meta.coloringLayout : null) ?? null;
}

/** Builds `StackInternalState` field updates and clears `rotationOrigin` safely. */
export { clearRotationStateStore };
