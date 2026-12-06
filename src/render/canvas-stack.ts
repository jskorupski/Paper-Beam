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
import { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { ColoringLayerController } from './coloring-layer-controller';
import {
  type CommandRunnerHost,
  clearActiveLayerOp,
  clearLayersAndStickersOp,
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
import {
  compositeDisplayFrame,
  computeCanvasFnvHash,
  type RippleEffect,
  readCanvasRgbaPixel,
} from './display-compositor';
import {
  captureArtworkSnapshotBuffers,
  captureLayerCheckpointData,
  convertLayersToColoringPageOp,
  ensureScratchSurface,
  executeBucketFillOp,
  executeFoldCutoutOp,
  executeShapeOp,
  reorderLayerOp,
} from './layer-ops';
import { StickerLayerManager } from './sticker-layer';
import {
  type ActiveStrokeState,
  advanceActiveStrokeSegments,
  buildStrokeCommandFromActive,
  commitActiveStrokeWetTiles,
  createActiveStrokeState,
} from './stroke-executor';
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
  private logicalWidth: number = ARTBOARD_LANDSCAPE.width;
  private logicalHeight: number = ARTBOARD_LANDSCAPE.height;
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

  constructor(displayCanvas: HTMLCanvasElement, initialPortrait = false) {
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
    const dims = initialPortrait ? ARTBOARD_PORTRAIT : ARTBOARD_LANDSCAPE;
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

  setZoom(zoom: number, panX = 0, panY = 0): void {
    this.zoom = Math.max(1, Math.min(4, zoom));
    this.panX = this.zoom === 1 ? 0 : panX;
    this.panY = this.zoom === 1 ? 0 : panY;
    this.markDirty();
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
    this.displayCanvas.width = width;
    this.displayCanvas.height = height;
    this.registry.trackExistingDisplayCanvas('display', this.displayCanvas);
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

  convertDrawingToColoringPage(): number {
    const count = convertLayersToColoringPageOp(
      this.layers,
      this.layerVisible,
      this.layers.length,
      this.logicalWidth,
      this.logicalHeight,
      this.coloring,
      this.registry
    );
    this.renderImmediate();
    return count;
  }

  sampleDisplayColorAt(x: number, y: number): string | null {
    this.renderImmediate();
    return sampleCanvasHexColor(this.displayCtx, x, y, this.logicalWidth, this.logicalHeight);
  }

  async captureSnapshotBuffers(): Promise<{
    thumbnailBytes: ArrayBuffer;
    compositeBytes: ArrayBuffer;
  } | null> {
    this.renderImmediate(false);
    try {
      return await captureArtworkSnapshotBuffers(this.displayCanvas);
    } finally {
      this.renderImmediate(true);
    }
  }

  renderCleanForExport(): HTMLCanvasElement {
    this.renderImmediate(false);
    return this.displayCanvas;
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
      (this.logicalWidth !== ARTBOARD_LANDSCAPE.width || this.logicalHeight !== ARTBOARD_LANDSCAPE.height)
    ) {
      this.resizeArtboard(ARTBOARD_LANDSCAPE.width, ARTBOARD_LANDSCAPE.height, tier);
    }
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
    const rect = this.displayCanvas.getBoundingClientRect();
    const nx = (clientX - rect.left) / Math.max(1, rect.width);
    const ny = (clientY - rect.top) / Math.max(1, rect.height);
    const cx = nx * this.logicalWidth;
    const cy = ny * this.logicalHeight;
    return {
      x: (cx - this.logicalWidth * 0.5 - this.panX) / this.zoom + this.logicalWidth * 0.5,
      y: (cy - this.logicalHeight * 0.5 - this.panY) / this.zoom + this.logicalHeight * 0.5,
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
    const cmd = executeBucketFillOp({
      x,
      y,
      color,
      tier,
      glitter,
      patternId: forcedPatternId === undefined ? this.activePatternId : forcedPatternId,
      activeLayerIndex: this.activeLayerIndex,
      baseSeed: this.baseSeed,
      logicalWidth: this.logicalWidth,
      logicalHeight: this.logicalHeight,
      layerCtx: this.layerCtxs[this.activeLayerIndex],
      history: this.history,
      coloring: this.coloring,
      ripples: this.ripples,
      resolvePatternTile: (id) => resolvePatternTileCanvas(id, this.customPatternTiles),
      captureCheckpoint: () => this.captureLayerForCheckpoint(this.activeLayerIndex),
    });
    if (cmd) {
      this.renderImmediate();
    }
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
    const cmd = executeShapeOp({
      shapeKind,
      cx,
      cy,
      rx,
      ry,
      color,
      styleMode,
      strokeWidth,
      tier,
      stampPath,
      activeLayerIndex: this.activeLayerIndex,
      history: this.history,
      executeCommand: (c) => this.executeCommand(c),
      captureCheckpoint: () => this.captureLayerForCheckpoint(this.activeLayerIndex),
    });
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
    const cmd = executeFoldCutoutOp({
      foldMode,
      paperColor,
      cuts,
      tier,
      sizePx,
      activeLayerIndex: this.activeLayerIndex,
      logicalWidth: this.logicalWidth,
      logicalHeight: this.logicalHeight,
      history: this.history,
      executeCommand: (c) => this.executeCommand(c),
      captureCheckpoint: () => this.captureLayerForCheckpoint(this.activeLayerIndex),
    });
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
    const seed = (this.baseSeed ^ ((this.history.getCursor() + 1) * 7919) ^ (slotIndex * 104729)) >>> 0;
    const patId = tool === 'pattern_brush' ? (this.activePatternId ?? 'pat-polka') : undefined;
    const patTile = patId ? resolvePatternTileCanvas(patId, this.customPatternTiles) : null;
    createActiveStrokeState({
      pointerId,
      slotIndex,
      layerIndex: this.activeLayerIndex,
      tool,
      subMode,
      color,
      patternId: patId,
      patternTile: patTile,
      sizePx,
      opacity,
      seed,
      symmetry: this.symmetryMode,
      logicalWidth: this.logicalWidth,
      logicalHeight: this.logicalHeight,
      pt,
      eraseAllLayers: tool === 'eraser' && this.currentTier === 'play',
      activeStrokes: this.activeStrokes,
      coloring: this.coloring,
      registry: this.registry,
      wetPool: this.wetPool,
      layerCtx: this.layerCtxs[this.activeLayerIndex],
    });
    this.markDirty();
  }

  extendStroke(pointerId: number, newPoints: readonly QuantizedPoint[]): void {
    const stroke = this.activeStrokes.get(pointerId);
    if (!stroke || newPoints.length === 0) return;
    for (const pt of newPoints) {
      stroke.points.push(pt);
    }
    advanceActiveStrokeSegments(
      stroke,
      false,
      this.layerCtxs[stroke.layerIndex],
      this.wetPool,
      this.logicalWidth,
      this.logicalHeight
    );
    this.markDirty();
  }

  endStroke(pointerId: number, tier: StudioTier): StudioCommand | null {
    const stroke = this.activeStrokes.get(pointerId);
    if (!stroke) return null;
    advanceActiveStrokeSegments(
      stroke,
      true,
      this.layerCtxs[stroke.layerIndex],
      this.wetPool,
      this.logicalWidth,
      this.logicalHeight
    );
    this.activeStrokes.delete(pointerId);

    commitActiveStrokeWetTiles({ stroke, pointerId, layerCtxs: this.layerCtxs, wetPool: this.wetPool });
    const cmd = buildStrokeCommandFromActive(this.history.allocateCommandId(), stroke);
    this.history.pushCommand(cmd, tier, () => this.captureLayerForCheckpoint(stroke.layerIndex));
    this.renderImmediate();
    return cmd;
  }

  cancelStroke(pointerId: number): void {
    const stroke = this.activeStrokes.get(pointerId);
    if (!stroke) return;
    this.activeStrokes.delete(pointerId);
    if (stroke.isWet) {
      this.wetPool.rollbackStroke(pointerId);
    }
    this.markDirty();
  }

  clearActiveLayer(tier: StudioTier): StudioCommand {
    const cmd = clearActiveLayerOp({
      layerCtx: this.layerCtxs[this.activeLayerIndex],
      layerIndex: this.activeLayerIndex,
      width: this.logicalWidth,
      height: this.logicalHeight,
      stickers: this.stickers,
      history: this.history,
      tier,
    });
    this.selectedStickerId = null;
    this.renderImmediate();
    return cmd;
  }

  clearAllLayersAndStickers(tier: StudioTier): StudioCommand[] {
    const cmds = clearLayersAndStickersOp({
      layerCtxs: this.layerCtxs,
      layerCount: this.layers.length,
      width: this.logicalWidth,
      height: this.logicalHeight,
      stickers: this.stickers,
      history: this.history,
      tier,
    });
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
    this.activeStrokes.clear();
    this.wetPool.disposeAll();
    this.history.reset();
    this.coloring.clear(this.registry);
    this.stickers.clearInstances();
    this.selectedStickerId = null;
    this.layerVisible = [true, true, true];
    this.activeLayerIndex = 0;
    this.symmetryMode = 'none';
    this.activePatternId = null;
    for (const ctx of this.layerCtxs) {
      ctx.clearRect(0, 0, this.logicalWidth, this.logicalHeight);
    }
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
      setActivePaper: (p) => {
        this.activePaper = p;
      },
      clearSelectedSticker: () => {
        this.selectedStickerId = null;
      },
    };
  }

  async replayFromCommands(commands: readonly StudioCommand[], tier: StudioTier): Promise<void> {
    this.resetBlankArtboard(tier);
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

  renderImmediate(includeTransientOverlays = true): void {
    this.dirty = false;
    const { hasActiveRipples } = compositeDisplayFrame({
      ctx: this.displayCtx,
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
      lineArtCanvas: this.coloring.getLineArtCanvas(),
      stickers: this.stickers,
      selectedStickerId: this.selectedStickerId,
      symmetryMode: this.symmetryMode,
      ripples: this.ripples,
      includeTransientOverlays,
    });
    if (includeTransientOverlays && hasActiveRipples) this.markDirty();
  }

  getPixelHash(): string {
    this.renderImmediate();
    return computeCanvasFnvHash(this.displayCtx, this.logicalWidth, this.logicalHeight);
  }

  readPixel(x: number, y: number): [number, number, number, number] {
    this.renderImmediate();
    return readCanvasRgbaPixel(this.displayCtx, this.logicalWidth, this.logicalHeight, x, y);
  }

  getActiveStrokeCount(): number {
    return this.activeStrokes.size;
  }

  getTotalBackingStoreBytes(): number {
    return this.registry.getTotalBytes() + this.wetPool.getBackingStoreBytes();
  }
}
