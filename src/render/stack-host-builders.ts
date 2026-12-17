import type { CommandHistory } from '../core/command-log';
import { trimReplayAfterFullClear } from '../core/replay-trim';
import type {
  LayerBlendMode,
  PaperId,
  PatternAsset,
  RemapArtboardCommand,
  ShapeCommand,
  StudioCommand,
  StudioTier,
  SymmetryMode,
} from '../core/types';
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
import { type CommandRunnerHost, resolvePatternTileCanvas } from './command-runner';
import type { RippleEffect } from './display-compositor';
import {
  applyLayerStyleToArrays,
  extractColoringLineArtBytesOp,
  reorderLayerOp,
  resetLayerStylesOp,
} from './layer-ops';
import type { StackCommandOpsHost } from './stack-command-ops';
import type { DirtyRectTracker } from './stack-dirty-rect';
import type { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-executor';
import type { SymmetryGuideFadeController } from './symmetry-guide-fade';
import type { TileUndoManager, UndoSceneSnapshot } from './tile-undo';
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

/** Returns true when L1 paint layers, L3 stickers, or non-setup commands exist after any full Clear. */
export function stackHasVisualMarksOp(s: StackInternalState): boolean {
  if (s.layerHasPixels.some(Boolean) || s.stickers.getInstances().length > 0) return true;
  const active = s.history.getActiveCommands();
  if (active.length === 0) return false;
  return trimReplayAfterFullClear(active, {}).commands.some(
    (c) => c.kind !== 'set_paper' && c.kind !== 'set_coloring' && c.kind !== 'remap_artboard'
  );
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

/** Projects `StackInternalState` into a `ViewportCameraHost` adapter. */
export function buildCamHostFromState(s: StackInternalState): ViewportCameraHost {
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

/** Projects `StackInternalState` into a `StackCommandOpsHost` adapter. */
export function buildOpsHostFromState(s: StackInternalState): StackCommandOpsHost {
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
  maxLayersByTier: Readonly<Record<StudioTier, number>>,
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
  ensureLayers(Math.max(s.layers.length, maxLayersByTier[tier]), preservePixels, remap);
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
  recordSceneUndo: (
    before: ReturnType<typeof import('./stack-tile-ops').captureSceneSnapshotFromFields>
  ) => void,
  captureScene: () => ReturnType<typeof import('./stack-tile-ops').captureSceneSnapshotFromFields>,
  executeStyleOp: typeof import('./layer-ops').executeSetLayerStyleOp,
  markAndRender: () => void
) {
  const beforeScene = recordCommand ? captureScene() : null;
  const cmd = executeStyleOp({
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
  captureScene: () => ReturnType<typeof import('./stack-tile-ops').captureSceneSnapshotFromFields>;
  recordSceneUndo: (
    before: ReturnType<typeof import('./stack-tile-ops').captureSceneSnapshotFromFields>
  ) => void;
  loadOp: (
    host: StackCommandOpsHost,
    pageId: string | null,
    tier: StudioTier,
    recordCommand: boolean,
    resizeArtboard: (w: number, h: number, t: StudioTier) => void,
    setLineArtVisible: (v: boolean) => void,
    placement?: import('../core/types').ColoringPlacementLayout
  ) => Promise<void>;
  markAndRender: () => void;
  placement?: import('../core/types').ColoringPlacementLayout;
}): Promise<void> {
  const beforeScene = params.recordCommand ? params.captureScene() : null;
  await params.loadOp(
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

/** Releases transient offscreen caches and backup surfaces held on the stack. */
export function performStackReleaseTransientCaches(
  s: StackInternalState,
  releasePreviewScratch: () => void,
  disposeGlobalCaches: () => void
): void {
  s.coloring.clearRegionMaskCache(s.registry);
  s.stickers.clearCache();
  s.wetPool.setSymmetryWarmReserve(false);
  s.wetPool.disposeAll();
  for (let i = 0; i < s.layers.length; i++) s.registry.releaseCanvas(`l1-dry-backup-${i}`);
  releasePreviewScratch();
  disposeGlobalCaches();
}

/** Synchronizes layer count, symmetry eligibility, and active layer index on tier changes. */
export function performStackSyncTier(
  s: StackInternalState,
  tier: StudioTier,
  neededLayers: number,
  allowedSymmetry: readonly SymmetryMode[],
  ensureLayerCount: (count: number) => void,
  resetSymmetry: () => void,
  resolveActiveLayer: (tier: StudioTier, count: number, visible: boolean[], activeIdx: number) => number
): number {
  if (neededLayers > s.layers.length) ensureLayerCount(neededLayers);
  if (!allowedSymmetry.includes(s.symmetryMode)) resetSymmetry();
  return resolveActiveLayer(tier, s.layers.length, s.layerVisible, s.activeLayerIndex);
}

/** Extracts L1 ink lines as monochrome PNG/RLE bytes from active stack state. */
export const extractStackColoringLinesOp = (s: StackInternalState) =>
  extractColoringLineArtBytesOp(
    s.layers,
    s.layerVisible,
    s.layers.length,
    s.logicalWidth,
    s.logicalHeight,
    s.registry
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

/** Renders a clean unzoomed export canvas from active stack state. */
export const renderStackCleanExportOp = (s: StackInternalState): HTMLCanvasElement => {
  const scratch = s.getPreviewScratch();
  return scratch ? renderCleanExportToCanvasOp(buildCompositeBaseFromState(s), scratch) : s.displayCanvas;
};

export type SetPaperOutcome = 'none' | 'initial' | 'pushed' | 'coalesced' | 'popped';

/** Updates paper stock cleanly, skipping no-ops and coalescing consecutive `set_paper` undo entries. */
export function stackSetPaperOp(opts: {
  paperId: PaperId;
  activePaper: PaperId;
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
    buildBase: (symmetryGuideOpacity) => buildStackCompositeBaseOp({ ...s, symmetryGuideOpacity }),
    includeTransientOverlays,
    dirtyTracker,
    activeStrokes: s.activeStrokes,
    symmetryMode: s.symmetryMode,
    rippleCount: s.ripples.length,
    symmetryGuideFade,
    symmetryActiveShape,
  });
}
