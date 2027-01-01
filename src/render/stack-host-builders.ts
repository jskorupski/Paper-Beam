import type { PatternAsset } from '../core/types';
import { ensureDisplayBackingSyncedOp, type ViewportCameraHost } from './camera-viewport-ops';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import { type CommandRunnerHost, resolvePatternTileCanvas } from './command-runner';
import { applyLayerStyleToArrays, reorderLayerOp, resetLayerStylesOp } from './layer-ops';
import type { StackCommandOpsHost } from './stack-command-ops';
import type { DirtyRectTracker } from './stack-dirty-rect';
import { type ActiveStrokeUndoSession, releaseDryBackupSurfaces } from './stack-tile-ops';
import type { CachedCanvasRect, StackInternalState } from './stack-types';
import type { ActiveStrokeState } from './stroke-dab-stepper';
import { clearWatercolorStrokeCache, trimWatercolorTailTilePool } from './watercolor-compositor';

export {
  buildCompositeBaseFromState,
  createEmptyMutationDeltaOp,
  createRotationStateStoreOp,
  evictStackUnpinnedRegionMasksOp,
  extractStackColoringLinesOp,
  getStackLayerMetaSnapshotsOp,
  performStackLoadColoringPage,
  performStackReleaseTransientCaches,
  performStackReplayFromCommandsOp,
  performStackResetBlank,
  performStackSetLayerStyle,
  performStackSyncTier,
  renderStackCleanExportOp,
  resolveInitialArtboardDimsOp,
  type SetPaperOutcome,
  sampleStackDisplayColorOp,
  stackRenderImmediateOp,
  stackSetPaperOp,
} from './stack-state-ops';
export type { StackInternalState } from './stack-types';

/** Allocates the reusable `StackInternalState` base container once per `CanvasStack` instance. */
export function createStackInternalStateBase(
  fixed: Pick<
    StackInternalState,
    | 'displayCanvas'
    | 'displayCtx'
    | 'registry'
    | 'wetPool'
    | 'history'
    | 'coloring'
    | 'stickers'
    | 'customPatternTiles'
    | 'customPatternAssets'
    | 'layers'
    | 'layerCtxs'
    | 'layerVisible'
    | 'layerOpacity'
    | 'layerBlendMode'
    | 'layerHasPixels'
    | 'displayViewport'
    | 'activeStrokes'
    | 'ripples'
    | 'getPreviewScratch'
    | 'setActivePaper'
    | 'clearSelectedSticker'
    | 'executeCommand'
    | 'remapArtboard'
  >
): StackInternalState {
  return {
    ...fixed,
    activeLayerIndex: 0,
    initialPaper: 'warm_ivory',
    activePaper: 'warm_ivory',
    initialColoringPageId: null,
    lineArtVisible: true,
    logicalWidth: 0,
    logicalHeight: 0,
    previewClipTileCtx: null,
    previewClipTileCanvas: null,
    baseSeed: 1337,
    zoom: 1,
    panX: 0,
    panY: 0,
    symmetryMode: 'none',
    symmetryGuideOpacity: 0,
    currentTier: 'play',
    selectedStickerId: null,
    activePatternId: null,
    cachedCanvasRect: null,
    transientShapePreview: null,
  };
}

/** Releases all dry backup surfaces, union masks, and watercolor caches before clearing active stroke maps. */
export function clearActiveStrokeMapsOp(
  activeStrokeUndo: Map<number, ActiveStrokeUndoSession>,
  activeStrokes: Map<number, ActiveStrokeState>,
  registry: CanvasSurfaceRegistry,
  coloring?: ColoringLayerController
): void {
  for (const sess of activeStrokeUndo.values()) releaseDryBackupSurfaces(sess, registry);
  activeStrokeUndo.clear();
  let hadWet = false;
  for (const [pointerId, stroke] of activeStrokes.entries()) {
    if (stroke.clipMask?.surfaceId) {
      if (coloring) coloring.releaseUnionClipMask(stroke.clipMask.surfaceId, registry);
      else registry.releaseCanvas(stroke.clipMask.surfaceId);
    }
    if (stroke.tool === 'watercolor') clearWatercolorStrokeCache(pointerId);
    if (stroke.isWet) hadWet = true;
  }
  activeStrokes.clear();
  if (hadWet) trimWatercolorTailTilePool();
}

/** Resolves and caches a custom pattern tile canvas when `customAsset` is supplied. */
export function registerCustomPatternTileOp(
  customPatternTiles: Map<string, HTMLCanvasElement>,
  patternId: string,
  customAsset: PatternAsset
): void {
  const tile = resolvePatternTileCanvas(patternId, customPatternTiles, new Map([[patternId, customAsset]]));
  if (tile) customPatternTiles.set(patternId, tile);
}

/** Clears custom stickers, custom outline sheets, and custom pattern tile canvases cleanly. */
export function clearStackCustomAssetsOp(s: StackInternalState, resetActivePattern: () => void): void {
  s.stickers.clearCustomAssets();
  s.coloring.clearCustomAssets();
  for (const c of s.customPatternTiles.values()) {
    c.width = 0;
    c.height = 0;
  }
  s.customPatternTiles.clear();
  s.customPatternAssets?.clear();
  resetActivePattern();
}

/** Returns true when L1 paint layers or L3 stickers contain visible content. */
export function stackHasVisualMarksOp(s: StackInternalState): boolean {
  return s.layerHasPixels.some(Boolean) || s.stickers.getInstances().length > 0;
}

/** Measures and caches `#studio-canvas` bounding rect when laid out. */
export function measureStackCanvasRectOp(
  canvas: HTMLCanvasElement,
  cached: CachedCanvasRect | null
): { rect: CachedCanvasRect; cached: CachedCanvasRect | null } {
  if (cached) return { rect: cached, cached };
  const r = canvas.getBoundingClientRect();
  const rect = { left: r.left, top: r.top, width: r.width, height: r.height };
  return r.width > 0 && r.height > 0 ? { rect, cached: rect } : { rect, cached: null };
}

/** Projects `StackInternalState` into a `ViewportCameraHost` adapter (reusing `target` when supplied). */
export function buildCamHostFromState(
  s: StackInternalState,
  target?: ViewportCameraHost | null
): ViewportCameraHost {
  if (target) {
    target.logicalWidth = s.logicalWidth;
    target.logicalHeight = s.logicalHeight;
    target.zoom = s.zoom;
    target.panX = s.panX;
    target.panY = s.panY;
    target.cachedCanvasRect = s.cachedCanvasRect;
    return target;
  }
  return {
    displayCanvas: s.displayCanvas,
    displayCtx: s.displayCtx,
    registry: s.registry,
    vp: s.displayViewport,
    logicalWidth: s.logicalWidth,
    logicalHeight: s.logicalHeight,
    zoom: s.zoom,
    panX: s.panX,
    panY: s.panY,
    cachedCanvasRect: s.cachedCanvasRect,
  };
}

/** Synchronizes display backing to actual `#studio-canvas` rect whenever cached rect was cleared. */
export function syncStackDisplayBackingOp(s: StackInternalState, dirtyTracker: DirtyRectTracker) {
  return ensureDisplayBackingSyncedOp(buildCamHostFromState(s), dirtyTracker);
}

/** Projects `StackInternalState` into a `StackCommandOpsHost` adapter (reusing `target` when supplied). */
export function buildOpsHostFromState(
  s: StackInternalState,
  target?: StackCommandOpsHost | null
): StackCommandOpsHost {
  if (target) {
    target.activeLayerIndex = s.activeLayerIndex;
    target.activePatternId = s.activePatternId;
    target.baseSeed = s.baseSeed;
    target.logicalWidth = s.logicalWidth;
    target.logicalHeight = s.logicalHeight;
    target.symmetryMode = s.symmetryMode;
    target.currentTier = s.currentTier;
    return target;
  }
  return {
    registry: s.registry,
    wetPool: s.wetPool,
    history: s.history,
    coloring: s.coloring,
    stickers: s.stickers,
    customPatternTiles: s.customPatternTiles,
    customPatternAssets: s.customPatternAssets,
    layers: s.layers,
    layerCtxs: s.layerCtxs,
    activeStrokes: s.activeStrokes,
    ripples: s.ripples,
    activeLayerIndex: s.activeLayerIndex,
    activePatternId: s.activePatternId,
    baseSeed: s.baseSeed,
    logicalWidth: s.logicalWidth,
    logicalHeight: s.logicalHeight,
    symmetryMode: s.symmetryMode,
    currentTier: s.currentTier,
    layerVisible: s.layerVisible,
    layerHasPixels: s.layerHasPixels,
    executeCommand: s.executeCommand,
  };
}

/** Projects `StackInternalState` into a `CommandRunnerHost` adapter. */
export function buildRunnerHostFromState(s: StackInternalState): CommandRunnerHost {
  return {
    registry: s.registry,
    wetPool: s.wetPool,
    coloring: s.coloring,
    stickers: s.stickers,
    customPatternTiles: s.customPatternTiles,
    customPatternAssets: s.customPatternAssets,
    getLogicalSize: () => ({ width: s.logicalWidth, height: s.logicalHeight }),
    getInitialSize:
      s.initialWidth && s.initialHeight
        ? () => ({ width: s.initialWidth ?? s.logicalWidth, height: s.initialHeight ?? s.logicalHeight })
        : undefined,
    resetToInitialSize: s.resetToInitialSize,
    getLayerCtx: (idx) => s.layerCtxs[idx],
    getAllLayerCtxs: () => s.layerCtxs,
    getInitialPaper: () => s.initialPaper,
    getInitialColoringPageId: () => s.initialColoringPageId,
    setActivePaper: s.setActivePaper,
    setLayerStyle: (idx, style) =>
      applyLayerStyleToArrays(s.layerVisible, s.layerOpacity, s.layerBlendMode, idx, style),
    resetLayerStyles: () => resetLayerStylesOp(s.layerVisible, s.layerOpacity, s.layerBlendMode),
    reorderLayer: (fromIndex, toIndex) => {
      reorderLayerOp(
        s.layers,
        s.layerCtxs,
        s.layerVisible,
        0,
        fromIndex,
        toIndex,
        s.layers.length,
        s.layerOpacity,
        s.layerBlendMode,
        s.registry
      );
    },
    remapArtboard: s.remapArtboard,
    clearSelectedSticker: s.clearSelectedSticker,
    layerHasPixels: s.layerHasPixels,
    getLayerVisibility: () => s.layerVisible,
  };
}
