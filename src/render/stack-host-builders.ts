import type { CommandHistory } from '../core/command-log';
import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT, MAX_PAINT_LAYERS_BY_TIER } from '../core/constants';
import { SYMMETRY_MODES_BY_TIER } from '../core/fold-math';
import type {
  ColoringPlacementLayout,
  LayerBlendMode,
  LayerMetaSnapshot,
  PaperId,
  PatternAsset,
  RemapArtboardCommand,
  ShapeCommand,
  StudioCommand,
  StudioTier,
  SymmetryMode,
} from '../core/types';
import { resetSmudgeCache } from './advanced-brushes';
import {
  buildStackCompositeBaseOp,
  type CachedCanvasRect,
  type DisplayViewportSize,
  ensureDisplayBackingSyncedOp,
  renderCleanExportToCanvasOp,
  renderStackFrameOp,
  sampleDisplayColorOp,
  type ViewportCameraHost,
} from './camera-viewport-ops';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import {
  type CommandRunnerHost,
  markCommandLayerHasPixels,
  resolveActiveLayerForTier,
  resolveDefaultActiveLayer,
  resolveEffectiveLayerCountForTier,
  resolvePatternTileCanvas,
} from './command-runner';
import { disposeStarryInkTintCache, type RippleEffect } from './display-compositor';
import {
  applyLayerStyleToArrays,
  disposeAllTransientRenderCaches,
  executeSetLayerStyleOp,
  extractColoringLineArtBytesOp,
  reorderLayerOp,
  resetLayerStylesOp,
} from './layer-ops';
import type { RotationStateStore } from './rotation-expansion';
import {
  type StackCommandOpsHost,
  stackLoadColoringPageOp,
  stackReplaySequenceOp,
} from './stack-command-ops';
import type { DirtyRectTracker } from './stack-dirty-rect';
import {
  type ActiveStrokeUndoSession,
  releaseDryBackupSurfaces,
  type StackTileMutationDelta,
} from './stack-tile-ops';
import type { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-executor';
import type { SymmetryGuideFadeController } from './symmetry-guide-fade';
import type { TileUndoManager, UndoSceneSnapshot } from './tile-undo';
import { clearWatercolorStrokeCache, trimWatercolorTailTilePool } from './watercolor-compositor';
import type { WetTilePool } from './wet-tile-pool';

export interface StackInternalState {
  displayCanvas: HTMLCanvasElement;
  displayCtx: CanvasRenderingContext2D;
  registry: CanvasSurfaceRegistry;
  wetPool: WetTilePool;
  history: CommandHistory;
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  customPatternTiles: Map<string, HTMLCanvasElement>;
  customPatternAssets?: Map<string, PatternAsset>;
  layers: HTMLCanvasElement[];
  layerCtxs: CanvasRenderingContext2D[];
  layerVisible: boolean[];
  layerOpacity: number[];
  layerBlendMode: LayerBlendMode[];
  layerHasPixels: boolean[];
  activeLayerIndex: number;
  initialPaper: PaperId;
  activePaper: PaperId;
  initialColoringPageId: string | null;
  lineArtVisible: boolean;
  logicalWidth: number;
  logicalHeight: number;
  displayViewport: DisplayViewportSize;
  activeStrokes: Map<number, ActiveStrokeState>;
  previewClipTileCtx: CanvasRenderingContext2D | null;
  previewClipTileCanvas: HTMLCanvasElement | null;
  getPreviewScratch: () => { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null;
  ripples: RippleEffect[];
  baseSeed: number;
  zoom: number;
  panX: number;
  panY: number;
  symmetryMode: SymmetryMode;
  symmetryGuideOpacity?: number;
  currentTier: StudioTier;
  selectedStickerId: string | null;
  activePatternId: string | null;
  cachedCanvasRect: CachedCanvasRect | null;
  transientShapePreview?: ShapeCommand | null;
  setActivePaper: (p: PaperId) => void;
  clearSelectedSticker: () => void;
  executeCommand: (cmd: StudioCommand) => void;
  remapArtboard?: (cmd: RemapArtboardCommand) => void;
}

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

/** Releases all dry backup surfaces and watercolor caches before clearing active stroke maps. */
export function clearActiveStrokeMapsOp(
  activeStrokeUndo: Map<number, ActiveStrokeUndoSession>,
  activeStrokes: Map<number, ActiveStrokeState>,
  registry: CanvasSurfaceRegistry
): void {
  for (const sess of activeStrokeUndo.values()) releaseDryBackupSurfaces(sess, registry);
  activeStrokeUndo.clear();
  let hadWet = false;
  for (const [pointerId, stroke] of activeStrokes.entries()) {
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

/** Builds the overlay-ready `DisplayCompositeInput` payload from `StackInternalState`. */
export function buildCompositeBaseFromState(s: StackInternalState) {
  return buildStackCompositeBaseOp({
    logicalWidth: s.logicalWidth,
    logicalHeight: s.logicalHeight,
    activePaper: s.activePaper,
    zoom: s.zoom,
    panX: s.panX,
    panY: s.panY,
    layers: s.layers,
    layerVisible: s.layerVisible,
    layerOpacity: s.layerOpacity,
    layerBlendMode: s.layerBlendMode,
    layerHasPixels: s.layerHasPixels,
    activeStrokes: s.activeStrokes,
    wetPool: s.wetPool,
    previewClipTileCtx: s.previewClipTileCtx,
    previewClipTileCanvas: s.previewClipTileCanvas,
    getPreviewScratch: s.getPreviewScratch,
    coloring: s.coloring,
    lineArtVisible: s.lineArtVisible,
    stickers: s.stickers,
    selectedStickerId: s.selectedStickerId,
    symmetryMode: s.symmetryMode,
    symmetryGuideOpacity: s.symmetryGuideOpacity,
    ripples: s.ripples,
    transientShapePreview: s.transientShapePreview ?? null,
  });
}

/** Resizes L1 layers and remaps L2 coloring ink and L3 sticker coordinates coherently. */
export function performStackResizeArtboard(
  s: StackInternalState,
  width: number,
  height: number,
  tier: StudioTier,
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
  ) => void,
  preservePixels = true,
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
): void {
  ensureLayers(Math.max(s.layers.length, MAX_PAINT_LAYERS_BY_TIER[tier]), preservePixels, remap);
  if (remap) {
    s.coloring.remapToDimensions(width, height, remap, s.registry);
    s.stickers.remapInstancesForResize(
      remap.dx,
      remap.dy,
      remap.scale,
      width,
      height,
      remap.sx ?? 0,
      remap.sy ?? 0
    );
  } else {
    const ink = s.coloring.getLineArtCanvas();
    const reg = s.coloring.getRegionMap();
    if (
      (ink && (ink.width !== width || ink.height !== height)) ||
      (reg && (reg.width !== width || reg.height !== height))
    ) {
      const activePageId = s.coloring.getActivePageId();
      if (!activePageId || !s.coloring.applyCachedPageSync(activePageId, s.registry, width, height)) {
        s.coloring.clear(s.registry);
      }
    }
    s.stickers.clampInstancesToBounds(width, height);
  }
  if (s.displayViewport.width <= 0 || s.displayViewport.height <= 0) {
    s.displayCanvas.width = width;
    s.displayCanvas.height = height;
    s.registry.trackExistingDisplayCanvas('display', s.displayCanvas);
  }
}

/** Resets layer styles, pixel flags, wet tiles, coloring ink, and stickers to a blank sheet. */
export function performStackResetBlank(s: StackInternalState): void {
  disposeStarryInkTintCache(s.registry);
  resetSmudgeCache();
  s.ripples.length = 0;
  resetLayerStylesOp(s.layerVisible, s.layerOpacity, s.layerBlendMode);
  for (let i = 0; i < s.layerHasPixels.length; i++) s.layerHasPixels[i] = false;
  s.activeStrokes.clear();
  s.wetPool.disposeAll();
  s.coloring.clear(s.registry);
  s.stickers.clearInstances();
  for (const ctx of s.layerCtxs) {
    ctx.clearRect(0, 0, s.logicalWidth, s.logicalHeight);
  }
}

/** Sets layer visibility, opacity, or blend mode and records undo snapshots when requested. */
export function performStackSetLayerStyle(
  s: StackInternalState,
  index: number,
  style: { opacity?: number; blendMode?: LayerBlendMode; visible?: boolean },
  recordCommand: boolean,
  recordSceneUndo: (before: UndoSceneSnapshot) => void,
  captureScene: () => UndoSceneSnapshot,
  markAndRender: () => void,
  setActiveLayerIndex?: (idx: number) => void
) {
  const beforeScene = recordCommand ? captureScene() : null;
  const cmd = executeSetLayerStyleOp({
    layerIndex: index,
    style,
    recordCommand,
    tier: s.currentTier,
    layerVisible: s.layerVisible,
    layerOpacity: s.layerOpacity,
    layerBlendMode: s.layerBlendMode,
    history: s.history,
  });
  if (index >= 0 && index < s.layers.length) {
    if (style.visible === false && index === s.activeLayerIndex && setActiveLayerIndex) {
      const effectiveCount = resolveEffectiveLayerCountForTier(
        s.currentTier,
        s.layers.length,
        s.layerHasPixels
      );
      let hasOtherVisible = false;
      for (let i = 0; i < effectiveCount; i++) {
        if (i !== index && s.layerVisible[i] === true) {
          hasOtherVisible = true;
          break;
        }
      }
      if (hasOtherVisible) {
        const nextIdx = resolveDefaultActiveLayer(s.layerVisible, s.layerHasPixels, effectiveCount);
        s.activeLayerIndex = nextIdx;
        setActiveLayerIndex(nextIdx);
      }
    }
    if (cmd && beforeScene) recordSceneUndo(beforeScene);
    markAndRender();
  }
  return cmd;
}

/** Loads a coloring template into L2 and records an undo snapshot + history entry when tracked. */
export async function performStackLoadColoringPage(params: {
  pageId: string | null;
  tier: StudioTier;
  recordCommand: boolean;
  opsHost: StackCommandOpsHost;
  resizeArtboard: (w: number, h: number, t: StudioTier) => void;
  setLineArtVisible: (v: boolean) => void;
  captureScene: () => UndoSceneSnapshot;
  recordSceneUndo: (before: UndoSceneSnapshot) => void;
  markAndRender: () => void;
  placement?: ColoringPlacementLayout;
}): Promise<void> {
  const beforeScene = params.recordCommand ? params.captureScene() : null;
  await stackLoadColoringPageOp(
    params.opsHost,
    params.pageId,
    params.tier,
    params.recordCommand,
    params.resizeArtboard,
    params.setLineArtVisible,
    params.placement
  );
  if (params.recordCommand && beforeScene) params.recordSceneUndo(beforeScene);
  params.markAndRender();
}

/** Resolves initial artboard logical dimensions from constructor options. */
export function resolveInitialArtboardDimsOp(
  initialSizeOrPortrait: boolean | { width: number; height: number }
): { width: number; height: number } {
  return typeof initialSizeOrPortrait === 'object'
    ? initialSizeOrPortrait
    : initialSizeOrPortrait
      ? ARTBOARD_PORTRAIT
      : ARTBOARD_LANDSCAPE;
}

/** Captures per-layer metadata snapshots from `StackInternalState`. */
export function getStackLayerMetaSnapshotsOp(s: StackInternalState): LayerMetaSnapshot[] {
  return s.layers.map((_, i) => ({
    visible: s.layerVisible[i] ?? true,
    opacity: s.layerOpacity[i] ?? 1,
    blendMode: s.layerBlendMode[i] ?? 'normal',
  }));
}

/** Replays a command sequence, refreshes per-layer pixel flags, and renders immediately. */
export async function performStackReplayFromCommandsOp(params: {
  runnerHost: CommandRunnerHost;
  history: CommandHistory;
  layerHasPixels: boolean[];
  commands: readonly StudioCommand[];
  tier: StudioTier;
  initialColoringPageId: string | null;
  initialColoringLayout?: ColoringPlacementLayout;
  resetBlank: (t: StudioTier) => void;
  setInitialColoring: (p: string | null, t: StudioTier, l?: ColoringPlacementLayout) => Promise<void>;
  ensureLayers: (count: number) => void;
  loadColoring: (p: string | null, t: StudioTier, rec: boolean) => Promise<void>;
  renderImmediate: () => void;
  isCancelled?: () => boolean;
}): Promise<boolean> {
  const ok = await stackReplaySequenceOp(
    params.runnerHost,
    params.history,
    params.commands,
    params.tier,
    params.initialColoringPageId,
    params.resetBlank,
    (p, t) => params.setInitialColoring(p, t, params.initialColoringLayout),
    params.ensureLayers,
    params.loadColoring,
    params.isCancelled
  );
  if (!ok || params.isCancelled?.()) return false;
  for (const cmd of params.commands) markCommandLayerHasPixels(params.layerHasPixels, cmd);
  params.renderImmediate();
  return true;
}

/** Creates an empty `RotationStateStore` for `CanvasStack`. */
export function createRotationStateStoreOp(): RotationStateStore {
  return {
    origin: null,
    modifiedUndoPending: false,
    pendingReplaceAllTiles: false,
    pendingPrependCommands: [],
    committedDownscale: 1,
  };
}

/** Creates an empty `StackTileMutationDelta`. */
export function createEmptyMutationDeltaOp(): StackTileMutationDelta {
  return { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: 0 };
}

/** Releases transient offscreen caches and backup surfaces held on the stack. */
let tempCleanExportCanvas: HTMLCanvasElement | null = null;

function disposeTempCleanExportCanvas(): void {
  if (tempCleanExportCanvas) {
    tempCleanExportCanvas.width = 0;
    tempCleanExportCanvas.height = 0;
    tempCleanExportCanvas = null;
  }
}

export function evictStackUnpinnedRegionMasksOp(
  activeStrokes: ReadonlyMap<number, ActiveStrokeState>,
  coloring: ColoringLayerController,
  registry: CanvasSurfaceRegistry
): number {
  const pinned = new Set<number>();
  for (const st of activeStrokes.values()) {
    if (st.lockedRegionId > 0) pinned.add(st.lockedRegionId);
    if (st.lockedRegionIds) {
      for (const rid of st.lockedRegionIds) {
        if (rid > 0) pinned.add(rid);
      }
    }
  }
  return coloring.evictUnpinnedRegionMasks(registry, pinned);
}

export function performStackReleaseTransientCaches(
  s: StackInternalState,
  releasePreviewScratch: () => void
): void {
  s.coloring.clearRegionMaskCache(s.registry);
  s.stickers.clearCache();
  s.wetPool.setSymmetryWarmReserve(false);
  s.wetPool.disposeAll();
  for (let i = 0; i < s.layers.length; i++) s.registry.releaseCanvas(`l1-dry-backup-${i}`);
  releasePreviewScratch();
  disposeTempCleanExportCanvas();
  disposeAllTransientRenderCaches(s.registry);
}

/** Synchronizes layer count, symmetry eligibility, and active layer index on tier changes. */
export function performStackSyncTier(
  s: StackInternalState,
  tier: StudioTier,
  ensureLayerCount: (count: number) => void,
  resetSymmetry: () => void
): number {
  if (MAX_PAINT_LAYERS_BY_TIER[tier] > s.layers.length) ensureLayerCount(MAX_PAINT_LAYERS_BY_TIER[tier]);
  if (!SYMMETRY_MODES_BY_TIER[tier].includes(s.symmetryMode)) resetSymmetry();
  return resolveActiveLayerForTier(
    tier,
    s.layers.length,
    s.layerVisible,
    s.activeLayerIndex,
    s.layerHasPixels
  );
}

/** Extracts L1 ink lines as monochrome PNG/RLE bytes from active stack state. */
export const extractStackColoringLinesOp = (s: StackInternalState) =>
  extractColoringLineArtBytesOp(
    s.layers,
    s.layerVisible,
    s.layers.length,
    s.logicalWidth,
    s.logicalHeight,
    s.registry,
    {
      layerOpacity: s.layerOpacity,
      layerBlendMode: s.layerBlendMode,
      activePaper: s.activePaper,
      stickers: s.stickers,
    }
  );

/** Samples the composited pixel hex color at logical `(x, y)` on active stack state. */
export const sampleStackDisplayColorOp = (s: StackInternalState, x: number, y: number) =>
  sampleDisplayColorOp(
    buildCompositeBaseFromState(s),
    s.getPreviewScratch(),
    x,
    y,
    s.logicalWidth,
    s.logicalHeight
  );

/** Renders a clean unzoomed export canvas from active stack state (reusing tracked temp surface if scratch is null). */
export const renderStackCleanExportOp = (s: StackInternalState): HTMLCanvasElement => {
  const scratch = s.getPreviewScratch();
  if (scratch) return renderCleanExportToCanvasOp(buildCompositeBaseFromState(s), scratch);
  if (!tempCleanExportCanvas) tempCleanExportCanvas = document.createElement('canvas');
  if (tempCleanExportCanvas.width !== s.logicalWidth || tempCleanExportCanvas.height !== s.logicalHeight) {
    tempCleanExportCanvas.width = s.logicalWidth;
    tempCleanExportCanvas.height = s.logicalHeight;
  }
  const ctx = tempCleanExportCanvas.getContext('2d');
  if (!ctx) {
    disposeTempCleanExportCanvas();
    return s.displayCanvas;
  }
  return renderCleanExportToCanvasOp(buildCompositeBaseFromState(s), {
    canvas: tempCleanExportCanvas,
    ctx,
  });
};

export type SetPaperOutcome = 'none' | 'initial' | 'pushed' | 'coalesced' | 'popped';

/** Updates paper stock cleanly, skipping no-ops and coalescing consecutive `set_paper` undo entries. */
export function stackSetPaperOp(opts: {
  paperId: PaperId;
  activePaper: PaperId;
  registry?: CanvasSurfaceRegistry;
  recordCommand: boolean;
  tileUndo: TileUndoManager;
  history: CommandHistory;
  commitRotation: () => void;
  setActivePaper: (p: PaperId) => void;
  setInitialPaper: (p: PaperId) => void;
  setCoalesceDelta: () => void;
  captureScene: () => UndoSceneSnapshot;
  recordSceneUndo: (b: UndoSceneSnapshot) => void;
  redraw: () => void;
}): SetPaperOutcome {
  if (opts.recordCommand && opts.paperId === opts.activePaper) return 'none';
  if (opts.activePaper === 'starry_midnight' && opts.paperId !== 'starry_midnight') {
    disposeStarryInkTintCache(opts.registry);
  }
  if (opts.recordCommand) opts.commitRotation();
  if (opts.recordCommand && opts.tileUndo.canCoalesceTopSetPaper()) {
    if (opts.tileUndo.getTopBeforePaper() === opts.paperId && opts.history.popLastPaper()) {
      opts.tileUndo.popTopSetPaper();
      opts.setActivePaper(opts.paperId);
      opts.setCoalesceDelta();
      opts.redraw();
      return 'popped';
    }
    if (opts.history.replaceLastPaper(opts.paperId)) {
      opts.setActivePaper(opts.paperId);
      opts.tileUndo.updateTopAfterPaper(opts.paperId);
      opts.setCoalesceDelta();
      opts.redraw();
      return 'coalesced';
    }
  }
  const beforeScene = opts.recordCommand ? opts.captureScene() : null;
  opts.setActivePaper(opts.paperId);
  if (opts.recordCommand) {
    opts.history.pushCommand(
      { kind: 'set_paper', id: opts.history.allocateCommandId(), paperId: opts.paperId },
      'play'
    );
    if (beforeScene) opts.recordSceneUndo(beforeScene);
    opts.redraw();
    return 'pushed';
  }
  opts.setInitialPaper(opts.paperId);
  opts.redraw();
  return 'initial';
}

/** Marks the canvas full-dirty, composites synchronously, and queues deferred checkpointing. */
export function performCommitPixelOps(
  layerIndex: number,
  markFullDirty: () => void,
  renderNow: () => void,
  markPixelDirty: (idx: number) => void
): void {
  markFullDirty();
  renderNow();
  markPixelDirty(layerIndex);
}

/** Composites the active frame and returns whether transient animations require another rAF tick. */
export function stackRenderImmediateOp(
  s: StackInternalState,
  camHost: ViewportCameraHost,
  dirtyTracker: DirtyRectTracker,
  symmetryGuideFade: SymmetryGuideFadeController,
  shapeTrailSessionActive: boolean,
  includeTransientOverlays: boolean
): boolean {
  const symmetryActiveShape =
    shapeTrailSessionActive ||
    (s.transientShapePreview?.symmetry !== undefined && s.transientShapePreview.symmetry !== 'none');
  return renderStackFrameOp({
    camHost,
    buildBase: (symmetryGuideOpacity) => {
      s.symmetryGuideOpacity = symmetryGuideOpacity;
      return buildStackCompositeBaseOp(s);
    },
    includeTransientOverlays,
    dirtyTracker,
    activeStrokes: s.activeStrokes,
    symmetryMode: s.symmetryMode,
    rippleCount: s.ripples.length,
    symmetryGuideFade,
    symmetryActiveShape,
  });
}
