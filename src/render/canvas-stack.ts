import { CommandHistory } from '../core/command-log';
import {
  ARTBOARD_LANDSCAPE,
  ARTBOARD_PORTRAIT,
  MAX_PAINT_LAYERS_BY_TIER,
  WET_TILE_SIZE,
} from '../core/constants';
import { SYMMETRY_MODES_BY_TIER } from '../core/fold-math';
import type * as T from '../core/types';
import {
  type CachedCanvasRect,
  clientToLogicalWithCameraOp,
  computeDisplayPixelHashOp,
  type DisplayViewportSize,
  getCameraTransformOp,
  getCoverFillZoomOp,
  getSheetClientRectOp,
  readPixelWithCameraOp,
  renderCleanExportToCanvasOp,
  renderViewportCompositeOp,
  sampleDisplayColorOp,
  syncViewportCanvasBackingOp,
  type ViewportCameraHost,
} from './camera-viewport-ops';
import { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { ColoringLayerController } from './coloring-layer-controller';
import {
  deleteStickerOp,
  ensureResizedPaintLayers,
  executeStudioCommand,
  resolveActiveLayerForTier,
  resolvePatternTileCanvas,
} from './command-runner';
import { disposeStarryInkTintCache, type RippleEffect } from './display-compositor';
import {
  captureCleanSnapshotBuffersOp,
  ensureScratchSurface,
  executeSetLayerStyleOp,
  extractColoringLineArtBytesOp,
  reorderLayerOp,
} from './layer-ops';
import {
  stackBeginStrokeOp,
  stackBucketFillOp,
  stackClearActiveLayerOp,
  stackClearAllOp,
  stackEndStrokeOp,
  stackExtendStrokeOp,
  stackLoadColoringPageOp,
  stackPlaceShapeOp,
  stackPlaceStickerOp,
  stackReplaySequenceOp,
  stackStampCutoutOp,
  stackTransformStickerOp,
  stackUndoOp,
} from './stack-command-ops';
import { DeferredCheckpointScheduler, DirtyRectTracker } from './stack-dirty-rect';
import {
  buildCompositeBaseFromState,
  buildOpsHostFromState,
  buildRunnerHostFromState,
  performStackResetBlank,
  performStackResizeArtboard,
  type StackInternalState,
} from './stack-host-builders';
import { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-executor';
import { WetTilePool } from './wet-tile-pool';

/**
 * Coordinates L0 (Paper), L1 (Paint Layers 1..3), L2 (Coloring Line-Art + RegionIdMap),
 * L3 Stickers, Pattern Fills, per-stroke WetTilePool Stay-Inside-Lines clipping, and RLE Undo/Redo.
 */
export class CanvasStack {
  readonly registry = new CanvasSurfaceRegistry();
  readonly wetPool = new WetTilePool(
    () => this.registry.getTotalBytes() + this.stickers.getBackingStoreBytes()
  );
  readonly history = new CommandHistory();

  private displayCanvas: HTMLCanvasElement;
  private displayCtx: CanvasRenderingContext2D;
  private layers: HTMLCanvasElement[] = [];
  private layerCtxs: CanvasRenderingContext2D[] = [];
  private layerVisible: boolean[] = [true, true, true];
  private layerOpacity: number[] = [1, 1, 1];
  private layerBlendMode: T.LayerBlendMode[] = ['normal', 'normal', 'normal'];
  onCameraChange?: () => void;
  private activeLayerIndex = 0;
  private initialPaper: T.PaperId = 'warm_ivory';
  private activePaper: T.PaperId = 'warm_ivory';
  private initialColoringPageId: string | null = null;
  private lineArtVisible = true;
  private logicalWidth: number = ARTBOARD_LANDSCAPE.width;
  private logicalHeight: number = ARTBOARD_LANDSCAPE.height;
  private displayViewport: DisplayViewportSize = { width: 0, height: 0 };
  private activeStrokes = new Map<number, ActiveStrokeState>();
  private dirty = true;
  private rafScheduled = false;
  private baseSeed = 1337;
  private zoom = 1;
  private panX = 0;
  private panY = 0;

  readonly coloring = new ColoringLayerController();
  readonly stickers = new StickerLayerManager();
  readonly customPatternTiles = new Map<string, HTMLCanvasElement>();
  private symmetryMode: T.SymmetryMode = 'none';
  private currentTier: T.StudioTier = 'play';
  private selectedStickerId: string | null = null;
  private activePatternId: string | null = null;
  private previewClipTileCanvas: HTMLCanvasElement | null = null;
  private previewClipTileCtx: CanvasRenderingContext2D | null = null;
  private previewScratchCanvas: HTMLCanvasElement | null = null;
  private previewScratchCtx: CanvasRenderingContext2D | null = null;
  private ripples: RippleEffect[] = [];
  private cachedCanvasRect: CachedCanvasRect | null = null;
  private readonly dirtyTracker = new DirtyRectTracker();
  private readonly cpSched = new DeferredCheckpointScheduler();

  constructor(
    displayCanvas: HTMLCanvasElement,
    initialSizeOrPortrait: boolean | { width: number; height: number } = false
  ) {
    this.displayCanvas = displayCanvas;
    const ctx = displayCanvas.getContext('2d', { alpha: false, desynchronized: false });
    if (!ctx) throw new Error('Failed to acquire 2D context on #studio-canvas');
    this.displayCtx = ctx;
    this.previewClipTileCanvas = this.registry.allocateCanvas(
      'l4-clip-preview',
      WET_TILE_SIZE,
      WET_TILE_SIZE
    );
    this.previewClipTileCtx = this.previewClipTileCanvas.getContext('2d');
    const dims =
      typeof initialSizeOrPortrait === 'object'
        ? initialSizeOrPortrait
        : initialSizeOrPortrait
          ? ARTBOARD_PORTRAIT
          : ARTBOARD_LANDSCAPE;
    this.resizeArtboard(dims.width, dims.height, 'play');
  }

  getZoom = () => this.zoom;
  getPan = () => ({ x: this.panX, y: this.panY });
  getFillZoom = (railSlotPx = 0) => getCoverFillZoomOp(this.getCamHost(), railSlotPx);
  getSheetClientRect = () => getSheetClientRectOp(this.getCamHost());
  getDimensions = () => ({ width: this.logicalWidth, height: this.logicalHeight });
  getActivePaper = (): T.PaperId => this.activePaper;
  getActiveColoringPageId = () => this.coloring.getActivePageId();
  getStayInsideLines = () => this.coloring.isStayInsideLinesEnabled();
  setStayInsideLines = (enabled: boolean) => this.coloring.setStayInsideLines(enabled);
  getColoringRegionAt = (x: number, y: number) => this.coloring.getRegionAt(x, y);
  getSymmetryMode = (): T.SymmetryMode => this.symmetryMode;
  getActivePatternId = () => this.activePatternId;
  getSelectedStickerId = () => this.selectedStickerId;
  getActiveLayerIndex = () => this.activeLayerIndex;
  getLayerCount = () => this.layers.length;
  getLayerVisibility = (): readonly boolean[] => this.layerVisible.slice(0, this.layers.length);
  getLayerOpacities = (): readonly number[] => this.layerOpacity.slice(0, this.layers.length);
  getLayerBlendModes = (): readonly T.LayerBlendMode[] => this.layerBlendMode.slice(0, this.layers.length);
  getLayerCanvases = (): readonly HTMLCanvasElement[] => this.layers;
  isLineArtVisible = () => this.lineArtVisible;
  getActiveStrokeCount = () => this.activeStrokes.size;
  setSeed = (seed: number) => {
    this.baseSeed = seed >>> 0;
  };
  invalidateCachedRect = () => {
    this.cachedCanvasRect = null;
  };

  getTotalBackingStoreBytes(): number {
    return (
      this.registry.getTotalBytes() +
      this.wetPool.getBackingStoreBytes() +
      this.stickers.getBackingStoreBytes()
    );
  }

  setSymmetryMode(mode: T.SymmetryMode): void {
    this.symmetryMode = mode;
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
  }

  setActivePattern(patternId: string | null, customAsset?: T.PatternAsset): void {
    this.activePatternId = patternId;
    if (patternId && customAsset) {
      const tile = resolvePatternTileCanvas(
        patternId,
        this.customPatternTiles,
        new Map([[patternId, customAsset]])
      );
      if (tile) this.customPatternTiles.set(patternId, tile);
    }
    this.dirtyTracker.markFullDirty();
    this.markDirty();
  }

  selectSticker(instanceId: string | null): void {
    this.selectedStickerId = instanceId;
    this.dirtyTracker.markFullDirty();
    this.markDirty();
  }

  selectStickerAt(x: number, y: number): string | null {
    const hit = this.stickers.hitTest(x, y);
    this.selectedStickerId = hit ? hit.instanceId : null;
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
    return this.selectedStickerId;
  }

  transformSelectedSticker(
    cx: number,
    cy: number,
    options?: { scale?: number; rotationRad?: number; tier?: T.StudioTier; recordCommand?: boolean }
  ): T.StudioCommand | null {
    const cmd = stackTransformStickerOp(this.getOpsHost(), this.selectedStickerId, cx, cy, options);
    this.dirtyTracker.markFullDirty();
    if (options?.recordCommand === false) this.markDirty();
    else if (cmd) this.renderImmediate();
    return cmd;
  }

  deleteSelectedSticker(tier: T.StudioTier): T.StudioCommand | null {
    const cmd = deleteStickerOp(this.stickers, this.history, this.selectedStickerId, tier);
    this.selectedStickerId = null;
    this.dirtyTracker.markFullDirty();
    if (cmd) this.renderImmediate();
    else this.markDirty();
    return cmd;
  }

  registerCustomSticker(asset: T.StickerAsset): void {
    this.stickers.registerCustomAsset(asset);
  }

  placeSticker(
    assetId: string,
    tier: T.StudioTier,
    cx?: number,
    cy?: number,
    finish: T.StickerFinish = 'matte',
    scale = 1
  ): T.PlaceStickerCommand {
    const cmd = stackPlaceStickerOp(this.getOpsHost(), assetId, tier, cx, cy, finish, scale);
    this.selectedStickerId = cmd.instance.instanceId;
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
    return cmd;
  }

  setPaper(paperId: T.PaperId, recordCommand = true): void {
    this.activePaper = paperId;
    if (recordCommand) {
      this.history.pushCommand({ kind: 'set_paper', id: this.history.allocateCommandId(), paperId }, 'play');
    } else {
      this.initialPaper = paperId;
    }
    this.dirtyTracker.markFullDirty();
    this.markDirty();
  }

  private getOrMeasureCanvasRect(): CachedCanvasRect {
    if (!this.cachedCanvasRect) {
      const r = this.displayCanvas.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0)
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      this.cachedCanvasRect = { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    return this.cachedCanvasRect;
  }

  private getCamHost(): ViewportCameraHost {
    return {
      displayCanvas: this.displayCanvas,
      displayCtx: this.displayCtx,
      registry: this.registry,
      vp: this.displayViewport,
      logicalWidth: this.logicalWidth,
      logicalHeight: this.logicalHeight,
      zoom: this.zoom,
      panX: this.panX,
      panY: this.panY,
      cachedCanvasRect: this.getOrMeasureCanvasRect(),
    };
  }

  getInternalState(): StackInternalState {
    return {
      displayCanvas: this.displayCanvas,
      displayCtx: this.displayCtx,
      registry: this.registry,
      wetPool: this.wetPool,
      history: this.history,
      coloring: this.coloring,
      stickers: this.stickers,
      customPatternTiles: this.customPatternTiles,
      layers: this.layers,
      layerCtxs: this.layerCtxs,
      layerVisible: this.layerVisible,
      layerOpacity: this.layerOpacity,
      layerBlendMode: this.layerBlendMode,
      activeLayerIndex: this.activeLayerIndex,
      initialPaper: this.initialPaper,
      activePaper: this.activePaper,
      initialColoringPageId: this.initialColoringPageId,
      lineArtVisible: this.lineArtVisible,
      logicalWidth: this.logicalWidth,
      logicalHeight: this.logicalHeight,
      displayViewport: this.displayViewport,
      activeStrokes: this.activeStrokes,
      previewClipTileCtx: this.previewClipTileCtx,
      previewClipTileCanvas: this.previewClipTileCanvas,
      getPreviewScratch: () => this.getOrAllocPreviewScratch(),
      ripples: this.ripples,
      baseSeed: this.baseSeed,
      zoom: this.zoom,
      panX: this.panX,
      panY: this.panY,
      symmetryMode: this.symmetryMode,
      currentTier: this.currentTier,
      selectedStickerId: this.selectedStickerId,
      activePatternId: this.activePatternId,
      cachedCanvasRect: this.getOrMeasureCanvasRect(),
      setActivePaper: (p) => {
        this.activePaper = p;
      },
      clearSelectedSticker: () => {
        this.selectedStickerId = null;
      },
      executeCommand: (cmd) => this.executeCommand(cmd),
    };
  }

  private getOpsHost = () => buildOpsHostFromState(this.getInternalState());
  private getRunnerHost = () => buildRunnerHostFromState(this.getInternalState());
  private buildCompositeBase = () => buildCompositeBaseFromState(this.getInternalState());
  private markLayerPixelDirty(idx: number): void {
    this.cpSched.markPixelDirty(
      idx,
      this.history,
      this.activeStrokes,
      this.layerCtxs,
      this.logicalWidth,
      this.logicalHeight
    );
  }
  private scheduleLayerCheckpoint(idx: number): void {
    this.cpSched.schedule(
      idx,
      this.history,
      this.activeStrokes,
      this.layerCtxs,
      this.logicalWidth,
      this.logicalHeight
    );
  }

  setZoom(zoom: number, panX = 0, panY = 0): void {
    const clampedZoom = Math.max(1, Math.min(4, zoom));
    const cam = getCameraTransformOp(this.getCamHost(), clampedZoom, panX, panY);
    this.zoom = clampedZoom;
    this.panX = cam.panX;
    this.panY = cam.panY;
    this.dirtyTracker.markFullDirty();
    this.markDirty();
    this.onCameraChange?.();
  }

  syncDisplayViewportSize(cssWidth: number, cssHeight: number, dpr = 1): void {
    this.cachedCanvasRect = null;
    if (syncViewportCanvasBackingOp(this.getCamHost(), cssWidth, cssHeight, dpr)) {
      this.dirtyTracker.markFullDirty();
      this.setZoom(this.zoom, this.panX, this.panY);
      this.renderImmediate();
    }
  }

  setArtboardOrientation(orientation: 'portrait' | 'landscape', tier: T.StudioTier): void {
    const dims = orientation === 'portrait' ? ARTBOARD_PORTRAIT : ARTBOARD_LANDSCAPE;
    if (this.logicalWidth !== dims.width || this.logicalHeight !== dims.height) {
      this.resizeArtboard(dims.width, dims.height, tier);
    }
  }

  resizeArtboard(width: number, height: number, tier: T.StudioTier): void {
    if (this.activeStrokes.size > 0) return;
    this.cpSched.cancel();
    this.cachedCanvasRect = null;
    this.logicalWidth = width;
    this.logicalHeight = height;
    this.releasePreviewScratch();
    performStackResizeArtboard(this.getInternalState(), width, height, tier, MAX_PAINT_LAYERS_BY_TIER, (c) =>
      this.ensureLayerCount(c)
    );
    this.cpSched.markAllLayers(this.layers.length, true);
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
  }

  releaseTransientCaches(): void {
    this.coloring.clearRegionMaskCache(this.registry);
    this.stickers.clearCache();
    this.wetPool.disposeAll();
    this.releasePreviewScratch();
    disposeStarryInkTintCache();
  }

  private releasePreviewScratch(): void {
    this.previewScratchCanvas = null;
    this.previewScratchCtx = null;
    this.registry.releaseCanvas('l1-preview-scratch');
  }

  private getOrAllocPreviewScratch(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
    const surface =
      this.previewScratchCanvas && this.previewScratchCtx
        ? { canvas: this.previewScratchCanvas, ctx: this.previewScratchCtx }
        : null;
    const allocated = ensureScratchSurface(this.registry, surface, this.logicalWidth, this.logicalHeight);
    if (!allocated) return null;
    this.previewScratchCanvas = allocated.canvas;
    this.previewScratchCtx = allocated.ctx;
    return allocated;
  }

  syncTier(tier: T.StudioTier): void {
    this.currentTier = tier;
    const needed = MAX_PAINT_LAYERS_BY_TIER[tier];
    if (needed > this.layers.length) this.ensureLayerCount(needed);
    if (!SYMMETRY_MODES_BY_TIER[tier].includes(this.symmetryMode)) this.symmetryMode = 'none';
    this.activeLayerIndex = resolveActiveLayerForTier(
      tier,
      this.layers.length,
      this.layerVisible,
      this.activeLayerIndex
    );
    this.dirtyTracker.markFullDirty();
    this.markDirty();
  }

  setActiveLayer(index: number): void {
    if (index < 0 || index >= this.layers.length) return;
    this.activeLayerIndex = index;
    this.dirtyTracker.markFullDirty();
    this.markDirty();
  }

  setLayerStyle(
    index: number,
    style: { opacity?: number; blendMode?: T.LayerBlendMode; visible?: boolean },
    recordCommand = true
  ): T.SetLayerStyleCommand | null {
    const cmd = executeSetLayerStyleOp({
      layerIndex: index,
      style,
      recordCommand,
      tier: this.currentTier,
      layerVisible: this.layerVisible,
      layerOpacity: this.layerOpacity,
      layerBlendMode: this.layerBlendMode,
      history: this.history,
    });
    if (index >= 0 && index < this.layers.length) {
      this.dirtyTracker.markFullDirty();
      this.renderImmediate();
    }
    return cmd;
  }

  toggleLayerVisibility(index: number): void {
    if (index < 0 || index >= this.layers.length) return;
    this.setLayerStyle(index, { visible: !this.layerVisible[index] }, true);
  }

  reorderLayer(fromIndex: number, toIndex: number): void {
    this.activeLayerIndex = reorderLayerOp(
      this.layers,
      this.layerCtxs,
      this.layerVisible,
      this.activeLayerIndex,
      fromIndex,
      toIndex,
      this.layers.length,
      this.layerOpacity,
      this.layerBlendMode
    );
    this.cpSched.dirtyLayers.add(fromIndex);
    this.cpSched.dirtyLayers.add(toIndex);
    this.cpSched.paintedLayers.add(fromIndex);
    this.cpSched.paintedLayers.add(toIndex);
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
  }

  setLineArtVisible(visible: boolean): void {
    this.lineArtVisible = visible;
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
  }

  extractDrawingColoringLines = () =>
    extractColoringLineArtBytesOp(
      this.layers,
      this.layerVisible,
      this.layers.length,
      this.logicalWidth,
      this.logicalHeight,
      this.registry
    );

  registerCustomColoringAsset(asset: T.StickerAsset): void {
    this.coloring.registerCustomAsset(asset);
  }

  sampleDisplayColorAt(x: number, y: number): string | null {
    return sampleDisplayColorOp(
      this.buildCompositeBase(),
      this.getOrAllocPreviewScratch(),
      x,
      y,
      this.logicalWidth,
      this.logicalHeight
    );
  }

  captureSnapshotBuffers = () => captureCleanSnapshotBuffersOp(this.buildCompositeBase());

  renderCleanForExport(): HTMLCanvasElement {
    const scratch = this.getOrAllocPreviewScratch();
    return scratch ? renderCleanExportToCanvasOp(this.buildCompositeBase(), scratch) : this.displayCanvas;
  }

  async setInitialColoringPage(pageId: string | null, tier: T.StudioTier): Promise<void> {
    this.initialColoringPageId = pageId;
    this.lineArtVisible = true;
    await this.loadColoringPage(pageId, tier, false);
  }

  private ensureLayerCount(count: number): void {
    ensureResizedPaintLayers(
      this.layers,
      this.layerCtxs,
      count,
      this.logicalWidth,
      this.logicalHeight,
      this.registry
    );
  }

  async loadColoringPage(pageId: string | null, tier: T.StudioTier, recordCommand = true): Promise<void> {
    await stackLoadColoringPageOp(
      this.getOpsHost(),
      pageId,
      tier,
      recordCommand,
      (w, h, t) => this.resizeArtboard(w, h, t),
      (v) => {
        this.lineArtVisible = v;
      }
    );
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
  }

  clientToLogical(clientX: number, clientY: number): { x: number; y: number } {
    return clientToLogicalWithCameraOp(this.getCamHost(), clientX, clientY);
  }

  applyBucketFill(
    x: number,
    y: number,
    color: string,
    tier: T.StudioTier,
    glitter = false,
    forcedPatternId?: string | null
  ): T.FillCommand | T.PatternFillCommand | null {
    const cmd = stackBucketFillOp(this.getOpsHost(), x, y, color, tier, glitter, forcedPatternId);
    if (cmd) this.finishPixelMutation(cmd.layerIndex);
    return cmd;
  }

  placeShape(
    ...args: [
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
    ]
  ): T.ShapeCommand {
    const cmd = stackPlaceShapeOp(this.getOpsHost(), ...args);
    this.finishPixelMutation(cmd.layerIndex);
    return cmd;
  }

  stampFoldCutout(
    ...args: [T.FoldMode, string, readonly T.FoldCutOp[], T.StudioTier, number?]
  ): T.StampCutoutCommand {
    const cmd = stackStampCutoutOp(this.getOpsHost(), ...args);
    this.finishPixelMutation(cmd.layerIndex);
    return cmd;
  }

  private finishPixelMutation(layerIndex: number): void {
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
    this.markLayerPixelDirty(layerIndex);
  }

  beginStroke(
    pointerId: number,
    slotIndex: number,
    tool: T.BrushToolId,
    subMode: T.RainbowSubMode,
    color: string,
    sizePx: number,
    opacity: number,
    pt: T.QuantizedPoint
  ): void {
    this.cpSched.cancel();
    stackBeginStrokeOp(this.getOpsHost(), pointerId, slotIndex, tool, subMode, color, sizePx, opacity, pt);
    this.dirtyTracker.onStrokeBegin(
      this.activeStrokes.get(pointerId),
      this.activeStrokes.size,
      this.symmetryMode,
      this.ripples.length,
      sizePx,
      pt,
      this.logicalWidth,
      this.logicalHeight
    );
    this.markDirty();
  }

  extendStroke(pointerId: number, newPoints: readonly T.QuantizedPoint[]): void {
    const stroke = this.activeStrokes.get(pointerId);
    const prevLast = stroke && stroke.points.length > 0 ? stroke.points[stroke.points.length - 1] : null;
    if (!stackExtendStrokeOp(this.getOpsHost(), pointerId, newPoints)) return;
    this.dirtyTracker.onStrokeExtend(
      stroke,
      prevLast,
      newPoints,
      this.activeStrokes.size,
      this.symmetryMode,
      this.ripples.length,
      this.logicalWidth,
      this.logicalHeight
    );
    this.markDirty();
  }

  endStroke(pointerId: number, tier: T.StudioTier): T.StudioCommand | null {
    const cmd = stackEndStrokeOp(this.getOpsHost(), pointerId, tier);
    this.dirtyTracker.clearTailAndMarkFull();
    if (cmd) this.finishPixelMutation(cmd.kind === 'stroke' ? cmd.layerIndex : this.activeLayerIndex);
    return cmd;
  }

  cancelStroke(pointerId: number): void {
    const stroke = this.activeStrokes.get(pointerId);
    if (!stroke) return;
    this.activeStrokes.delete(pointerId);
    if (stroke.isWet) this.wetPool.rollbackStroke(pointerId);
    this.dirtyTracker.clearTailAndMarkFull();
    this.markDirty();
  }

  clearActiveLayer(tier: T.StudioTier): T.StudioCommand {
    this.cpSched.cancel();
    const cmd = stackClearActiveLayerOp(this.getOpsHost(), tier);
    this.selectedStickerId = null;
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
    this.markLayerPixelDirty(this.activeLayerIndex);
    return cmd;
  }

  clearAllLayersAndStickers(tier: T.StudioTier): T.StudioCommand[] {
    this.cpSched.cancel();
    const cmds = stackClearAllOp(this.getOpsHost(), tier);
    this.selectedStickerId = null;
    this.cpSched.paintedLayers.clear();
    this.cpSched.markAllLayers(this.layers.length, true);
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
    this.scheduleLayerCheckpoint(0);
    return cmds;
  }

  undo(): boolean {
    this.cpSched.cancel();
    if (!stackUndoOp(this.getRunnerHost(), this.history)) return false;
    this.cpSched.dirtyLayers.clear();
    this.cpSched.markAllLayers(this.layers.length, false);
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
    return true;
  }

  redo(): boolean {
    this.cpSched.cancel();
    const step = this.history.stepRedo();
    if (!step) return false;
    this.executeCommand(step.command);
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
    this.scheduleLayerCheckpoint(this.activeLayerIndex);
    return true;
  }

  resetBlankArtboard(tier: T.StudioTier): void {
    this.cpSched.reset();
    this.history.reset();
    this.initialColoringPageId = null;
    this.lineArtVisible = true;
    this.selectedStickerId = null;
    this.dirtyTracker.clearTailAndMarkFull();
    this.activeLayerIndex = 0;
    this.symmetryMode = 'none';
    this.activePatternId = null;
    performStackResetBlank(this.getInternalState());
    this.syncTier(tier);
    this.renderImmediate();
  }

  async replayFromCommands(
    commands: readonly T.StudioCommand[],
    tier: T.StudioTier,
    initialColoringPageId: string | null = null
  ): Promise<void> {
    await stackReplaySequenceOp(
      this.getRunnerHost(),
      this.history,
      commands,
      tier,
      initialColoringPageId,
      (t) => this.resetBlankArtboard(t),
      (p, t) => this.setInitialColoringPage(p, t),
      (c) => this.ensureLayerCount(c),
      (p, t, rec) => this.loadColoringPage(p, t, rec)
    );
    this.renderImmediate();
  }

  executeCommand(cmd: T.StudioCommand): void {
    executeStudioCommand(this.getRunnerHost(), cmd);
    if ('layerIndex' in cmd && typeof cmd.layerIndex === 'number') {
      this.cpSched.dirtyLayers.add(cmd.layerIndex);
      this.cpSched.paintedLayers.add(cmd.layerIndex);
    }
  }

  markDirty(): void {
    this.dirty = true;
    if (!this.rafScheduled) {
      this.rafScheduled = true;
      requestAnimationFrame(() => {
        this.rafScheduled = false;
        if (this.dirty) this.renderImmediate();
      });
    }
  }

  renderImmediate(includeTransientOverlays = true): void {
    this.dirty = false;
    const dirtyRect = this.dirtyTracker.consumeCompositeRect(
      includeTransientOverlays,
      this.activeStrokes.size,
      this.symmetryMode,
      this.ripples.length
    );
    const { hasActiveRipples } = renderViewportCompositeOp(
      this.getCamHost(),
      this.buildCompositeBase(),
      includeTransientOverlays,
      dirtyRect
    );
    this.dirtyTracker.finishRender(hasActiveRipples);
    if (includeTransientOverlays && hasActiveRipples) this.markDirty();
  }

  getPixelHash(): string {
    if (this.dirty) this.renderImmediate();
    return computeDisplayPixelHashOp(this.getCamHost(), this.buildCompositeBase());
  }

  readPixel(x: number, y: number): [number, number, number, number] {
    if (this.dirty) this.renderImmediate();
    return readPixelWithCameraOp(this.getCamHost(), x, y);
  }
}
