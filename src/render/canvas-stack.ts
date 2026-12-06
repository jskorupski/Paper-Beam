import { CommandHistory } from '../core/command-log';
import {
  ARTBOARD_LANDSCAPE,
  ARTBOARD_PORTRAIT,
  MAX_PAINT_LAYERS_BY_TIER,
  WET_TILE_SIZE,
} from '../core/constants';
import { SYMMETRY_MODES_BY_TIER } from '../core/fold-math';
import type {
  BrushToolId,
  FillCommand,
  FoldCutOp,
  FoldMode,
  PaperId,
  PatternAsset,
  PatternFillCommand,
  PlaceStickerCommand,
  QuantizedPoint,
  RainbowSubMode,
  ShapeCommand,
  ShapeKind,
  ShapeStyleMode,
  StampCutoutCommand,
  StickerAsset,
  StickerFinish,
  StudioCommand,
  StudioTier,
  SymmetryMode,
} from '../core/types';
import { sampleCanvasHexColor } from './advanced-brushes';
import {
  buildStackCompositeBaseOp,
  clientToLogicalWithCameraOp,
  computeDisplayPixelHashOp,
  type DisplayViewportSize,
  getCameraTransformOp,
  getCoverFillZoomOp,
  getSheetClientRectOp,
  readPixelWithCameraOp,
  renderCleanExportToCanvasOp,
  renderViewportCompositeOp,
  resetBlankStackStateOp,
  syncViewportCanvasBackingOp,
  type ViewportCameraHost,
} from './camera-viewport-ops';
import { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { ColoringLayerController } from './coloring-layer-controller';
import {
  type CommandRunnerHost,
  deleteStickerOp,
  ensureResizedPaintLayers,
  executeStudioCommand,
  getReplayMaxLayer,
  placeStickerOp,
  resolveActiveLayerForTier,
  resolvePatternTileCanvas,
  restoreCommandsWithCheckpoint,
  runReplaySequence,
  transformStickerOp,
} from './command-runner';
import type { RippleEffect } from './display-compositor';
import {
  captureCleanSnapshotBuffersOp,
  captureLayerCheckpointData,
  ensureScratchSurface,
  extractColoringLineArtBytesOp,
  reorderLayerOp,
} from './layer-ops';
import {
  type StackCommandOpsHost,
  stackBeginStrokeOp,
  stackBucketFillOp,
  stackClearActiveLayerOp,
  stackClearAllOp,
  stackEndStrokeOp,
  stackExtendStrokeOp,
  stackPlaceShapeOp,
  stackStampCutoutOp,
} from './stack-command-ops';
import { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-executor';
import { WetTilePool } from './wet-tile-pool';

/**
 * Coordinates L0 (Paper), L1 (Paint Layers 1..3), L2 (Coloring Line-Art + RegionIdMap),
 * L3 Stickers, Pattern Fills, per-stroke WetTilePool Stay-Inside-Lines clipping, and RLE Undo/Redo.
 */
export class CanvasStack {
  readonly registry = new CanvasSurfaceRegistry();
  readonly wetPool = new WetTilePool(() => this.registry.getTotalBytes());
  readonly history = new CommandHistory();

  private displayCanvas: HTMLCanvasElement;
  private displayCtx: CanvasRenderingContext2D;
  private layers: HTMLCanvasElement[] = [];
  private layerCtxs: CanvasRenderingContext2D[] = [];
  private layerVisible: boolean[] = [true, true, true];
  private activeLayerIndex = 0;
  private initialPaper: PaperId = 'warm_ivory';
  private activePaper: PaperId = 'warm_ivory';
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

  // L2 Smart Coloring, L3 Stickers, Pattern & Symmetry State
  readonly coloring = new ColoringLayerController();
  readonly stickers = new StickerLayerManager();
  readonly customPatternTiles = new Map<string, HTMLCanvasElement>();
  private symmetryMode: SymmetryMode = 'none';
  private currentTier: StudioTier = 'play';
  private selectedStickerId: string | null = null;
  private activePatternId: string | null = null;
  private previewClipTileCanvas: HTMLCanvasElement | null = null;
  private previewClipTileCtx: CanvasRenderingContext2D | null = null;
  private previewScratchCanvas: HTMLCanvasElement | null = null;
  private previewScratchCtx: CanvasRenderingContext2D | null = null;
  private ripples: RippleEffect[] = [];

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

  getDimensions(): { width: number; height: number } {
    return { width: this.logicalWidth, height: this.logicalHeight };
  }

  getActivePaper(): PaperId {
    return this.activePaper;
  }

  getActiveColoringPageId(): string | null {
    return this.coloring.getActivePageId();
  }

  getStayInsideLines(): boolean {
    return this.coloring.isStayInsideLinesEnabled();
  }

  setStayInsideLines(enabled: boolean): void {
    this.coloring.setStayInsideLines(enabled);
  }

  getColoringRegionAt(x: number, y: number): number {
    return this.coloring.getRegionAt(x, y);
  }

  getSymmetryMode(): SymmetryMode {
    return this.symmetryMode;
  }

  setSymmetryMode(mode: SymmetryMode): void {
    this.symmetryMode = mode;
    this.renderImmediate();
  }

  getActivePatternId(): string | null {
    return this.activePatternId;
  }

  setActivePattern(patternId: string | null, customAsset?: PatternAsset): void {
    if (customAsset) {
      this.customPatternTiles.delete(customAsset.id);
      resolvePatternTileCanvas(
        customAsset.id,
        this.customPatternTiles,
        new Map([[customAsset.id, customAsset]])
      );
    }
    this.activePatternId = patternId;
  }

  getSelectedStickerId(): string | null {
    return this.selectedStickerId;
  }

  selectSticker(instanceId: string | null): void {
    this.selectedStickerId = instanceId;
    this.markDirty();
  }

  selectStickerAt(x: number, y: number): string | null {
    const hit = this.stickers.hitTest(x, y);
    this.selectedStickerId = hit ? hit.instanceId : null;
    this.renderImmediate();
    return this.selectedStickerId;
  }

  transformSelectedSticker(
    cx: number,
    cy: number,
    options?: { scale?: number; rotationRad?: number; tier?: StudioTier; recordCommand?: boolean }
  ): StudioCommand | null {
    const cmd = transformStickerOp({
      stickers: this.stickers,
      history: this.history,
      selectedStickerId: this.selectedStickerId,
      cx,
      cy,
      options,
    });
    if (options?.recordCommand === false) this.markDirty();
    else if (cmd) this.renderImmediate();
    return cmd;
  }

  deleteSelectedSticker(tier: StudioTier): StudioCommand | null {
    const cmd = deleteStickerOp(this.stickers, this.history, this.selectedStickerId, tier);
    this.selectedStickerId = null;
    if (cmd) this.renderImmediate();
    else this.markDirty();
    return cmd;
  }

  registerCustomSticker(asset: StickerAsset): void {
    this.stickers.registerCustomAsset(asset);
  }

  placeSticker(
    assetId: string,
    tier: StudioTier,
    cx?: number,
    cy?: number,
    finish: StickerFinish = 'matte',
    scale = 1
  ): PlaceStickerCommand {
    const cmd = placeStickerOp({
      stickers: this.stickers,
      history: this.history,
      assetId,
      tier,
      logicalWidth: this.logicalWidth,
      logicalHeight: this.logicalHeight,
      cx,
      cy,
      finish,
      scale,
      captureCheckpoint: () => this.captureLayerForCheckpoint(this.activeLayerIndex),
    });
    this.selectedStickerId = cmd.instance.instanceId;
    this.renderImmediate();
    return cmd;
  }

  setPaper(paperId: PaperId, recordCommand = true): void {
    this.activePaper = paperId;
    if (recordCommand) {
      this.history.pushCommand({ kind: 'set_paper', id: this.history.allocateCommandId(), paperId }, 'play');
    } else {
      this.initialPaper = paperId;
    }
    this.markDirty();
  }

  setSeed(seed: number): void {
    this.baseSeed = seed >>> 0;
  }

  getZoom(): number {
    return this.zoom;
  }

  getPan(): { x: number; y: number } {
    return { x: this.panX, y: this.panY };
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
    };
  }

  setZoom(zoom: number, panX = 0, panY = 0): void {
    const clampedZoom = Math.max(1, Math.min(4, zoom));
    const cam = getCameraTransformOp(this.getCamHost(), clampedZoom, panX, panY);
    this.zoom = clampedZoom;
    this.panX = cam.panX;
    this.panY = cam.panY;
    this.markDirty();
  }

  getFillZoom(): number {
    return getCoverFillZoomOp(this.getCamHost());
  }

  getSheetClientRect(): { left: number; top: number; width: number; height: number } {
    return getSheetClientRectOp(this.getCamHost());
  }

  syncDisplayViewportSize(cssWidth: number, cssHeight: number, dpr = 1): void {
    if (syncViewportCanvasBackingOp(this.getCamHost(), cssWidth, cssHeight, dpr)) {
      this.setZoom(this.zoom, this.panX, this.panY);
      this.renderImmediate();
    }
  }

  setArtboardOrientation(orientation: 'portrait' | 'landscape', tier: StudioTier): void {
    const dims = orientation === 'portrait' ? ARTBOARD_PORTRAIT : ARTBOARD_LANDSCAPE;
    if (this.logicalWidth !== dims.width || this.logicalHeight !== dims.height) {
      this.resizeArtboard(dims.width, dims.height, tier);
    }
  }

  resizeArtboard(width: number, height: number, tier: StudioTier): void {
    if (this.activeStrokes.size > 0) return;
    this.logicalWidth = width;
    this.logicalHeight = height;
    this.releasePreviewScratch();
    this.ensureLayerCount(Math.max(this.layers.length, MAX_PAINT_LAYERS_BY_TIER[tier]));
    this.stickers.clampInstancesToBounds(width, height);
    if (this.displayViewport.width <= 0 || this.displayViewport.height <= 0) {
      this.displayCanvas.width = width;
      this.displayCanvas.height = height;
      this.registry.trackExistingDisplayCanvas('display', this.displayCanvas);
    }
    this.renderImmediate();
  }

  releaseTransientCaches(): void {
    this.coloring.clearRegionMaskCache(this.registry);
    this.stickers.clearCache();
    this.wetPool.disposeAll();
    this.releasePreviewScratch();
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

  syncTier(tier: StudioTier): void {
    this.currentTier = tier;
    const needed = MAX_PAINT_LAYERS_BY_TIER[tier];
    if (needed > this.layers.length) this.ensureLayerCount(needed);
    if (!SYMMETRY_MODES_BY_TIER[tier].includes(this.symmetryMode)) {
      this.symmetryMode = 'none';
    }
    this.activeLayerIndex = resolveActiveLayerForTier(
      tier,
      this.layers.length,
      this.layerVisible,
      this.activeLayerIndex
    );
    this.markDirty();
  }

  getActiveLayerIndex(): number {
    return this.activeLayerIndex;
  }

  getLayerCount(): number {
    return this.layers.length;
  }

  getLayerVisibility(): readonly boolean[] {
    return this.layerVisible.slice(0, this.layers.length);
  }

  setActiveLayer(index: number): void {
    if (index < 0 || index >= this.layers.length) return;
    this.activeLayerIndex = index;
    this.markDirty();
  }

  toggleLayerVisibility(index: number): void {
    if (index < 0 || index >= this.layers.length) return;
    this.layerVisible[index] = !this.layerVisible[index];
    this.renderImmediate();
  }

  reorderLayer(fromIndex: number, toIndex: number): void {
    this.activeLayerIndex = reorderLayerOp(
      this.layers,
      this.layerCtxs,
      this.layerVisible,
      this.activeLayerIndex,
      fromIndex,
      toIndex,
      this.layers.length
    );
    this.renderImmediate();
  }

  isLineArtVisible(): boolean {
    return this.lineArtVisible;
  }

  setLineArtVisible(visible: boolean): void {
    this.lineArtVisible = visible;
    this.renderImmediate();
  }

  extractDrawingColoringLines() {
    return extractColoringLineArtBytesOp(
      this.layers,
      this.layerVisible,
      this.layers.length,
      this.logicalWidth,
      this.logicalHeight,
      this.registry
    );
  }

  registerCustomColoringAsset(asset: StickerAsset): void {
    this.coloring.registerCustomAsset(asset);
  }

  sampleDisplayColorAt(x: number, y: number): string | null {
    const scratch = this.getOrAllocPreviewScratch();
    if (!scratch) return null;
    renderCleanExportToCanvasOp(this.buildCompositeBase(), scratch);
    return sampleCanvasHexColor(scratch.ctx, x, y, this.logicalWidth, this.logicalHeight);
  }

  async captureSnapshotBuffers() {
    return captureCleanSnapshotBuffersOp(this.buildCompositeBase());
  }

  renderCleanForExport(): HTMLCanvasElement {
    const scratch = this.getOrAllocPreviewScratch();
    return scratch ? renderCleanExportToCanvasOp(this.buildCompositeBase(), scratch) : this.displayCanvas;
  }

  async setInitialColoringPage(pageId: string | null, tier: StudioTier): Promise<void> {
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

  async loadColoringPage(pageId: string | null, tier: StudioTier, recordCommand = true): Promise<void> {
    if (
      pageId &&
      !pageId.startsWith('custom-coloring-') &&
      (this.logicalWidth !== ARTBOARD_LANDSCAPE.width || this.logicalHeight !== ARTBOARD_LANDSCAPE.height)
    ) {
      this.resizeArtboard(ARTBOARD_LANDSCAPE.width, ARTBOARD_LANDSCAPE.height, tier);
    }
    this.lineArtVisible = true;
    await this.coloring.loadPage(pageId, this.registry);

    if (recordCommand) {
      this.history.pushCommand(
        { kind: 'set_coloring', id: this.history.allocateCommandId(), pageId },
        tier,
        () => this.captureLayerForCheckpoint(this.activeLayerIndex)
      );
    }
    this.renderImmediate();
  }

  clientToLogical(clientX: number, clientY: number): { x: number; y: number } {
    return clientToLogicalWithCameraOp(this.getCamHost(), clientX, clientY);
  }

  private getOpsHost(): StackCommandOpsHost {
    return {
      registry: this.registry,
      wetPool: this.wetPool,
      history: this.history,
      coloring: this.coloring,
      stickers: this.stickers,
      customPatternTiles: this.customPatternTiles,
      layers: this.layers,
      layerCtxs: this.layerCtxs,
      activeStrokes: this.activeStrokes,
      ripples: this.ripples,
      activeLayerIndex: this.activeLayerIndex,
      activePatternId: this.activePatternId,
      baseSeed: this.baseSeed,
      logicalWidth: this.logicalWidth,
      logicalHeight: this.logicalHeight,
      symmetryMode: this.symmetryMode,
      currentTier: this.currentTier,
      captureCheckpoint: (idx) => this.captureLayerForCheckpoint(idx),
      executeCommand: (cmd) => this.executeCommand(cmd),
    };
  }

  applyBucketFill(
    x: number,
    y: number,
    color: string,
    tier: StudioTier,
    glitter = false,
    forcedPatternId?: string | null
  ): FillCommand | PatternFillCommand | null {
    const cmd = stackBucketFillOp(this.getOpsHost(), x, y, color, tier, glitter, forcedPatternId);
    if (cmd) this.renderImmediate();
    return cmd;
  }

  placeShape(
    shapeKind: ShapeKind,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    color: string,
    styleMode: ShapeStyleMode,
    strokeWidth: number,
    tier: StudioTier,
    stampPath?: string
  ): ShapeCommand {
    const cmd = stackPlaceShapeOp(
      this.getOpsHost(),
      shapeKind,
      cx,
      cy,
      rx,
      ry,
      color,
      styleMode,
      strokeWidth,
      tier,
      stampPath
    );
    this.renderImmediate();
    return cmd;
  }

  stampFoldCutout(
    foldMode: FoldMode,
    paperColor: string,
    cuts: readonly FoldCutOp[],
    tier: StudioTier,
    sizePx?: number
  ): StampCutoutCommand {
    const cmd = stackStampCutoutOp(this.getOpsHost(), foldMode, paperColor, cuts, tier, sizePx);
    this.renderImmediate();
    return cmd;
  }

  beginStroke(
    pointerId: number,
    slotIndex: number,
    tool: BrushToolId,
    subMode: RainbowSubMode,
    color: string,
    sizePx: number,
    opacity: number,
    pt: QuantizedPoint
  ): void {
    stackBeginStrokeOp(this.getOpsHost(), pointerId, slotIndex, tool, subMode, color, sizePx, opacity, pt);
    this.markDirty();
  }

  extendStroke(pointerId: number, newPoints: readonly QuantizedPoint[]): void {
    if (stackExtendStrokeOp(this.getOpsHost(), pointerId, newPoints)) this.markDirty();
  }

  endStroke(pointerId: number, tier: StudioTier): StudioCommand | null {
    const cmd = stackEndStrokeOp(this.getOpsHost(), pointerId, tier);
    if (cmd) this.renderImmediate();
    return cmd;
  }

  cancelStroke(pointerId: number): void {
    const stroke = this.activeStrokes.get(pointerId);
    if (!stroke) return;
    this.activeStrokes.delete(pointerId);
    if (stroke.isWet) this.wetPool.rollbackStroke(pointerId);
    this.markDirty();
  }

  clearActiveLayer(tier: StudioTier): StudioCommand {
    const cmd = stackClearActiveLayerOp(this.getOpsHost(), tier);
    this.selectedStickerId = null;
    this.renderImmediate();
    return cmd;
  }

  clearAllLayersAndStickers(tier: StudioTier): StudioCommand[] {
    const cmds = stackClearAllOp(this.getOpsHost(), tier);
    this.selectedStickerId = null;
    this.renderImmediate();
    return cmds;
  }

  undo(): boolean {
    const step = this.history.stepUndo();
    if (!step) return false;
    restoreCommandsWithCheckpoint(
      this.getRunnerHost(),
      this.history.getActiveCommands(),
      step.targetCursor,
      step.checkpoint
    );
    this.renderImmediate();
    return true;
  }

  redo(): boolean {
    const step = this.history.stepRedo();
    if (!step) return false;
    this.executeCommand(step.command);
    this.renderImmediate();
    return true;
  }

  resetBlankArtboard(tier: StudioTier): void {
    this.history.reset();
    this.initialColoringPageId = null;
    this.lineArtVisible = true;
    this.selectedStickerId = null;
    this.layerVisible = [true, true, true];
    this.activeLayerIndex = 0;
    this.symmetryMode = 'none';
    this.activePatternId = null;
    resetBlankStackStateOp({
      activeStrokes: this.activeStrokes,
      wetPool: this.wetPool,
      coloring: this.coloring,
      stickers: this.stickers,
      registry: this.registry,
      layerCtxs: this.layerCtxs,
      logicalWidth: this.logicalWidth,
      logicalHeight: this.logicalHeight,
    });
    this.syncTier(tier);
    this.renderImmediate();
  }

  private getRunnerHost(): CommandRunnerHost {
    return {
      registry: this.registry,
      wetPool: this.wetPool,
      coloring: this.coloring,
      stickers: this.stickers,
      customPatternTiles: this.customPatternTiles,
      getLogicalSize: () => ({ width: this.logicalWidth, height: this.logicalHeight }),
      getLayerCtx: (idx) => this.layerCtxs[idx],
      getAllLayerCtxs: () => this.layerCtxs,
      getInitialPaper: () => this.initialPaper,
      getInitialColoringPageId: () => this.initialColoringPageId,
      setActivePaper: (p) => {
        this.activePaper = p;
      },
      clearSelectedSticker: () => {
        this.selectedStickerId = null;
      },
    };
  }

  async replayFromCommands(
    commands: readonly StudioCommand[],
    tier: StudioTier,
    initialColoringPageId: string | null = null
  ): Promise<void> {
    this.resetBlankArtboard(tier);
    if (initialColoringPageId) {
      await this.setInitialColoringPage(initialColoringPageId, tier);
    }
    const maxLayer = getReplayMaxLayer(commands);
    this.ensureLayerCount(Math.max(MAX_PAINT_LAYERS_BY_TIER[tier], maxLayer + 1));
    this.history.loadPersistedCommands(commands);
    await runReplaySequence(this.getRunnerHost(), commands, (p) => this.loadColoringPage(p, tier, false));
    this.renderImmediate();
  }

  executeCommand(cmd: StudioCommand): void {
    executeStudioCommand(this.getRunnerHost(), cmd);
  }

  private captureLayerForCheckpoint(layerIndex: number) {
    return captureLayerCheckpointData(
      this.layerCtxs[layerIndex],
      layerIndex,
      this.logicalWidth,
      this.logicalHeight,
      this.layerCtxs
    );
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

  private buildCompositeBase() {
    return buildStackCompositeBaseOp({
      logicalWidth: this.logicalWidth,
      logicalHeight: this.logicalHeight,
      activePaper: this.activePaper,
      zoom: this.zoom,
      panX: this.panX,
      panY: this.panY,
      layers: this.layers,
      layerVisible: this.layerVisible,
      activeStrokes: this.activeStrokes,
      wetPool: this.wetPool,
      previewClipTileCtx: this.previewClipTileCtx,
      previewClipTileCanvas: this.previewClipTileCanvas,
      getPreviewScratch: () => this.getOrAllocPreviewScratch(),
      coloring: this.coloring,
      lineArtVisible: this.lineArtVisible,
      stickers: this.stickers,
      selectedStickerId: this.selectedStickerId,
      symmetryMode: this.symmetryMode,
      ripples: this.ripples,
    });
  }

  renderImmediate(includeTransientOverlays = true): void {
    this.dirty = false;
    const { hasActiveRipples } = renderViewportCompositeOp(
      this.getCamHost(),
      this.buildCompositeBase(),
      includeTransientOverlays
    );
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

  getActiveStrokeCount(): number {
    return this.activeStrokes.size;
  }

  getTotalBackingStoreBytes(): number {
    return this.registry.getTotalBytes() + this.wetPool.getBackingStoreBytes();
  }
}
