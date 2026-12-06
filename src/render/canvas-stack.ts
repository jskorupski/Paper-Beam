import { BRUSH_SPECS, getDabStepPx } from '../core/brush-math';
import { CommandHistory } from '../core/command-log';
import {
  ARTBOARD_LANDSCAPE,
  ARTBOARD_PORTRAIT,
  MAX_PAINT_LAYERS_BY_TIER,
  WET_TILE_SIZE,
} from '../core/constants';
import { sampleSegmentDabs } from '../core/spline';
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
  executeStudioCommand,
  resolvePatternTileCanvas,
  restoreCommandsWithCheckpoint,
  runReplaySequence,
} from './command-runner';
import {
  compositeDisplayFrame,
  computeCanvasFnvHash,
  type RippleEffect,
  readCanvasRgbaPixel,
} from './display-compositor';
import {
  buildFoldCutoutCommandOp,
  buildShapeCommandOp,
  captureArtworkSnapshotBuffers,
  captureLayerCheckpointData,
  convertLayersToColoringPageOp,
  executeBucketFillOp,
  reorderLayerOp,
} from './layer-ops';
import { StickerLayerManager } from './sticker-layer';
import { type ActiveStrokeState, getWetCompositeOp, stampStrokeDab } from './stroke-executor';
import { WetTilePool } from './wet-tile-pool';

/**
 * Coordinates L0 (Paper), L1 (Paint Layers 1..3), L2 (Coloring Line-Art + RegionIdMap),
 * L3 Stickers, Pattern Fills, per-stroke WetTilePool Stay-Inside-Lines clipping, and RLE Undo/Redo.
 */
export class CanvasStack {
  readonly registry = new CanvasSurfaceRegistry();
  readonly wetPool = new WetTilePool();
  readonly history = new CommandHistory();

  private displayCanvas: HTMLCanvasElement;
  private displayCtx: CanvasRenderingContext2D;
  private layers: HTMLCanvasElement[] = [];
  private layerCtxs: CanvasRenderingContext2D[] = [];
  private layerVisible: boolean[] = [true, true, true];
  private activeLayerIndex = 0;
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
  private selectedStickerId: string | null = null;
  private activePatternId: string | null = null;
  private previewClipTileCanvas: HTMLCanvasElement | null = null;
  private previewClipTileCtx: CanvasRenderingContext2D | null = null;
  private ripples: RippleEffect[] = [];

  constructor(displayCanvas: HTMLCanvasElement, initialPortrait = false) {
    this.displayCanvas = displayCanvas;
    const isWebKit =
      /AppleWebKit/i.test(navigator.userAgent) && !/Chrome|Chromium|Edg/i.test(navigator.userAgent);
    const ctx = displayCanvas.getContext('2d', { alpha: false, desynchronized: !isWebKit });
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
    this.markDirty();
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

  selectSticker(instanceId: string | null): void {
    this.selectedStickerId = instanceId;
    this.markDirty();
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
    const px = Math.round(cx ?? this.logicalWidth * 0.5);
    const py = Math.round(cy ?? this.logicalHeight * 0.5);
    const created = this.stickers.addInstance({
      assetId,
      cx: px,
      cy: py,
      scale,
      rotationRad: 0,
      finish,
    });
    this.selectedStickerId = created.instanceId;
    const cmd: PlaceStickerCommand = {
      kind: 'place_sticker',
      id: this.history.allocateCommandId(),
      instance: created,
    };
    this.history.pushCommand(cmd, tier, () => this.captureLayerForCheckpoint(this.activeLayerIndex));
    this.markDirty();
    this.renderImmediate();
    return cmd;
  }

  setPaper(paperId: PaperId, recordCommand = true): void {
    this.activePaper = paperId;
    if (recordCommand) {
      this.history.pushCommand({ kind: 'set_paper', id: this.history.allocateCommandId(), paperId }, 'play');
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

  resizeArtboard(width: number, height: number, tier: StudioTier): void {
    this.logicalWidth = width;
    this.logicalHeight = height;
    this.ensureLayerCount(MAX_PAINT_LAYERS_BY_TIER[tier]);
    this.displayCanvas.width = width;
    this.displayCanvas.height = height;
    this.registry.trackExistingDisplayCanvas('display', this.displayCanvas);
    this.markDirty();
    this.renderImmediate();
  }

  syncTier(tier: StudioTier): void {
    const needed = MAX_PAINT_LAYERS_BY_TIER[tier];
    if (needed > this.layers.length) {
      this.ensureLayerCount(needed);
    }
    if (tier === 'play') {
      this.symmetryMode = 'none';
      let topVisible = 0;
      for (let i = this.layers.length - 1; i >= 0; i--) {
        if (this.layerVisible[i]) {
          topVisible = i;
          break;
        }
      }
      this.layerVisible[topVisible] = true;
      this.activeLayerIndex = topVisible;
    } else if (this.activeLayerIndex >= needed) {
      this.activeLayerIndex = needed - 1;
    }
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
    this.markDirty();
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
    this.markDirty();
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
    this.markDirty();
    this.renderImmediate();
    return count;
  }

  sampleDisplayColorAt(x: number, y: number): string | null {
    this.renderImmediate();
    return sampleCanvasHexColor(this.displayCtx, x, y, this.logicalWidth, this.logicalHeight);
  }

  captureSnapshotBuffers(): Promise<{ thumbnailBytes: ArrayBuffer; compositeBytes: ArrayBuffer } | null> {
    this.renderImmediate();
    return captureArtworkSnapshotBuffers(this.displayCanvas);
  }

  private ensureLayerCount(count: number): void {
    for (let i = 0; i < count; i++) {
      const existing = this.layers[i];
      if (!existing || existing.width !== this.logicalWidth || existing.height !== this.logicalHeight) {
        const canvas = this.registry.allocateCanvas(`l1-layer-${i}`, this.logicalWidth, this.logicalHeight);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error(`Failed creating paint layer ${i}`);
        this.layers[i] = canvas;
        this.layerCtxs[i] = ctx;
      }
    }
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
    this.markDirty();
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
      executeCommand: (c) => this.executeCommand(c),
      captureCheckpoint: () => this.captureLayerForCheckpoint(this.activeLayerIndex),
    });
    if (cmd) {
      this.markDirty();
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
    const cmd = buildShapeCommandOp(
      this.history.allocateCommandId(),
      this.activeLayerIndex,
      shapeKind,
      cx,
      cy,
      rx,
      ry,
      color,
      styleMode,
      strokeWidth,
      stampPath
    );
    this.executeCommand(cmd);
    this.history.pushCommand(cmd, tier, () => this.captureLayerForCheckpoint(this.activeLayerIndex));
    this.markDirty();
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
    const cmd = buildFoldCutoutCommandOp(
      this.history.allocateCommandId(),
      this.activeLayerIndex,
      this.logicalWidth,
      this.logicalHeight,
      foldMode,
      paperColor,
      cuts,
      sizePx
    );
    this.executeCommand(cmd);
    this.history.pushCommand(cmd, tier, () => this.captureLayerForCheckpoint(this.activeLayerIndex));
    this.markDirty();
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
    const spec = BRUSH_SPECS[tool];
    const seed = (this.baseSeed ^ ((this.history.getCursor() + 1) * 7919) ^ (slotIndex * 104729)) >>> 0;
    const { lockedRegionId, clipMask } = this.coloring.getLockedStrokeRegion(pt.x, pt.y, this.registry);
    const useWet = spec.isWetComposite || lockedRegionId > 0;

    const patId = tool === 'pattern_brush' ? (this.activePatternId ?? 'pat-polka') : undefined;
    const patTile = patId ? resolvePatternTileCanvas(patId, this.customPatternTiles) : null;

    const stroke: ActiveStrokeState = {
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
      symmetryCenter: {
        x: Math.round(this.logicalWidth * 0.5),
        y: Math.round(this.logicalHeight * 0.5),
      },
      points: [pt],
      committedSegIdx: 0,
      carry: 0,
      arcDist: 0,
      dabIndex: 0,
      prevX: pt.x,
      prevY: pt.y,
      isWet: useWet,
      lockedRegionId,
      clipMask,
    };
    if (stroke.isWet) {
      this.wetPool.beginStroke(pointerId);
    }
    this.activeStrokes.set(pointerId, stroke);
    this.stampDabForStroke(stroke, {
      x: pt.x,
      y: pt.y,
      p: pt.p,
      t: pt.t,
      a: pt.a,
      arcDist: 0,
      velocityPxPerMs: 0,
    });
    this.markDirty();
  }

  extendStroke(pointerId: number, newPoints: readonly QuantizedPoint[]): void {
    const stroke = this.activeStrokes.get(pointerId);
    if (!stroke || newPoints.length === 0) return;
    for (const pt of newPoints) {
      stroke.points.push(pt);
    }
    this.advanceCommittedSegments(stroke, false);
    this.markDirty();
  }

  endStroke(pointerId: number, tier: StudioTier): StudioCommand | null {
    const stroke = this.activeStrokes.get(pointerId);
    if (!stroke) return null;
    this.advanceCommittedSegments(stroke, true);
    this.activeStrokes.delete(pointerId);

    const layerCtx = this.layerCtxs[stroke.layerIndex];
    if (stroke.isWet && layerCtx) {
      const spec = BRUSH_SPECS[stroke.tool];
      this.wetPool.commitStroke(
        pointerId,
        layerCtx,
        getWetCompositeOp(stroke.tool),
        spec.defaultAlpha * stroke.opacity,
        stroke.clipMask
      );
    }

    const cmd: StudioCommand = {
      kind: 'stroke',
      id: this.history.allocateCommandId(),
      layerIndex: stroke.layerIndex,
      tool: stroke.tool,
      subMode: stroke.subMode,
      color: stroke.color,
      patternId: stroke.patternId,
      size: stroke.sizePx,
      opacity: stroke.opacity,
      symmetry: stroke.symmetry,
      symmetryCenter: stroke.symmetryCenter,
      lockedRegionId: stroke.lockedRegionId > 0 ? stroke.lockedRegionId : undefined,
      slotIndex: stroke.slotIndex,
      seed: stroke.seed,
      points: stroke.points,
    };

    this.history.pushCommand(cmd, tier, () => this.captureLayerForCheckpoint(stroke.layerIndex));
    this.markDirty();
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
    const layerCtx = this.layerCtxs[this.activeLayerIndex];
    layerCtx?.clearRect(0, 0, this.logicalWidth, this.logicalHeight);
    const cmd: StudioCommand = {
      kind: 'clear_layer',
      id: this.history.allocateCommandId(),
      layerIndex: this.activeLayerIndex,
    };
    this.history.pushCommand(cmd, tier, () => this.captureLayerForCheckpoint(this.activeLayerIndex));
    this.markDirty();
    this.renderImmediate();
    return cmd;
  }

  undo(): boolean {
    const step = this.history.stepUndo();
    if (!step) return false;
    this.restoreAndReplay(step.targetCursor, step.checkpoint);
    return true;
  }

  redo(): boolean {
    const step = this.history.stepRedo();
    if (!step) return false;
    this.executeCommand(step.command);
    this.markDirty();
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
    for (const ctx of this.layerCtxs) {
      ctx.clearRect(0, 0, this.logicalWidth, this.logicalHeight);
    }
    this.syncTier(tier);
    this.markDirty();
    this.renderImmediate();
  }

  async replayFromCommands(commands: readonly StudioCommand[], tier: StudioTier): Promise<void> {
    this.resetBlankArtboard(tier);
    this.history.loadPersistedCommands(commands);
    await runReplaySequence(this.getRunnerHost(), commands, (pageId) =>
      this.loadColoringPage(pageId, tier, false)
    );
    this.markDirty();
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
      setActivePaper: (paperId) => {
        this.activePaper = paperId;
      },
      clearSelectedSticker: () => {
        this.selectedStickerId = null;
      },
    };
  }

  private restoreAndReplay(
    targetCursor: number,
    checkpoint: ReturnType<CommandHistory['findNearestCheckpoint']>
  ): void {
    restoreCommandsWithCheckpoint(
      this.getRunnerHost(),
      this.history.getActiveCommands(),
      targetCursor,
      checkpoint
    );
    this.markDirty();
    this.renderImmediate();
  }

  executeCommand(cmd: StudioCommand): void {
    executeStudioCommand(this.getRunnerHost(), cmd);
  }

  private stampDabForStroke(
    stroke: ActiveStrokeState,
    dab: { x: number; y: number; p: number; t: number; a: number; arcDist: number; velocityPxPerMs: number }
  ): void {
    const layerCtx = this.layerCtxs[stroke.layerIndex];
    if (!layerCtx) return;
    stampStrokeDab({
      layerCtx,
      wetPool: this.wetPool,
      poolStrokeId: stroke.pointerId,
      tool: stroke.tool,
      subMode: stroke.subMode,
      color: stroke.color,
      patternTile: stroke.patternTile,
      sizePx: stroke.sizePx,
      opacity: stroke.opacity,
      slotIndex: stroke.slotIndex,
      seed: stroke.seed,
      dabIndex: stroke.dabIndex,
      dab,
      prevX: stroke.prevX,
      prevY: stroke.prevY,
      isWet: stroke.isWet,
      hasClipMask: stroke.clipMask !== null,
      logicalWidth: this.logicalWidth,
      logicalHeight: this.logicalHeight,
      symmetry: stroke.symmetry,
      symmetryCenter: stroke.symmetryCenter,
    });
    stroke.prevX = dab.x;
    stroke.prevY = dab.y;
    stroke.dabIndex += 1;
  }

  private advanceCommittedSegments(stroke: ActiveStrokeState, flushFinal: boolean): void {
    const pts = stroke.points;
    const step = getDabStepPx(stroke.tool, stroke.sizePx);
    const limit = flushFinal ? pts.length - 1 : Math.max(0, pts.length - 2);
    while (stroke.committedSegIdx < limit) {
      const i = stroke.committedSegIdx;
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];
      const seg = sampleSegmentDabs(p0, p1, p2, p3, step, stroke.carry, stroke.arcDist);
      for (const dab of seg.dabs) {
        this.stampDabForStroke(stroke, dab);
      }
      stroke.carry = seg.nextCarry;
      stroke.arcDist = seg.nextArcDist;
      stroke.committedSegIdx += 1;
    }
  }

  private captureLayerForCheckpoint(layerIndex: number) {
    return captureLayerCheckpointData(
      this.layerCtxs[layerIndex],
      layerIndex,
      this.logicalWidth,
      this.logicalHeight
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

  renderImmediate(): void {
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
      lineArtCanvas: this.coloring.getLineArtCanvas(),
      stickers: this.stickers,
      selectedStickerId: this.selectedStickerId,
      symmetryMode: this.symmetryMode,
      ripples: this.ripples,
    });
    if (hasActiveRipples) {
      this.markDirty();
    }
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
