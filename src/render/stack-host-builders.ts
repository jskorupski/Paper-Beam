import type { CommandHistory } from '../core/command-log';
import type {
  LayerBlendMode,
  PaperId,
  ShapeCommand,
  StudioCommand,
  StudioTier,
  SymmetryMode,
} from '../core/types';
import {
  buildStackCompositeBaseOp,
  type CachedCanvasRect,
  type DisplayViewportSize,
  type ViewportCameraHost,
} from './camera-viewport-ops';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import type { CommandRunnerHost } from './command-runner';
import type { RippleEffect } from './display-compositor';
import { applyLayerStyleToArrays, resetLayerStylesOp } from './layer-ops';
import type { StackCommandOpsHost } from './stack-command-ops';
import type { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-executor';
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

/** Projects `StackInternalState` into a `StackCommandOpsHost` adapter. */
export function buildOpsHostFromState(s: StackInternalState): StackCommandOpsHost {
  return {
    registry: s.registry,
    wetPool: s.wetPool,
    history: s.history,
    coloring: s.coloring,
    stickers: s.stickers,
    customPatternTiles: s.customPatternTiles,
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
    getLogicalSize: () => ({ width: s.logicalWidth, height: s.logicalHeight }),
    getLayerCtx: (idx) => s.layerCtxs[idx],
    getAllLayerCtxs: () => s.layerCtxs,
    getInitialPaper: () => s.initialPaper,
    getInitialColoringPageId: () => s.initialColoringPageId,
    setActivePaper: s.setActivePaper,
    setLayerStyle: (idx, style) =>
      applyLayerStyleToArrays(s.layerVisible, s.layerOpacity, s.layerBlendMode, idx, style),
    resetLayerStyles: () => resetLayerStylesOp(s.layerVisible, s.layerOpacity, s.layerBlendMode),
    clearSelectedSticker: s.clearSelectedSticker,
    isLayerBlank: (idx) => !s.layerHasPixels[idx],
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
