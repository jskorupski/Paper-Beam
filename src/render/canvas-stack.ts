import { BRUSH_SPECS, getDabStepPx } from '../core/brush-math';
import { CommandHistory } from '../core/command-log';
import {
  ARTBOARD_LANDSCAPE,
  ARTBOARD_PORTRAIT,
  MAX_PAINT_LAYERS_BY_TIER,
  WET_TILE_SIZE,
} from '../core/constants';
import { getSymmetryGuideLines } from '../core/fold-math';
import { decompressRgba32 } from '../core/rle-codec';
import { renderShapeCommand } from '../core/shapes';
import { sampleSegmentDabs } from '../core/spline';
import type {
  BrushToolId,
  FillCommand,
  FoldCutOp,
  FoldMode,
  PaperId,
  QuantizedPoint,
  RainbowSubMode,
  ShapeCommand,
  ShapeKind,
  ShapeStyleMode,
  StampCutoutCommand,
  StudioCommand,
  StudioTier,
  SymmetryMode,
} from '../core/types';
import { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { ColoringLayerController } from './coloring-layer-controller';
import { stampCutoutOntoLayer } from './fold-renderer';
import { getPaperTileCanvas } from './paper-textures';
import {
  type ActiveStrokeState,
  getWetCompositeOp,
  renderLiveStrokePreview,
  replayStrokeCommand,
  stampStrokeDab,
} from './stroke-executor';
import { WetTilePool } from './wet-tile-pool';

interface RippleEffect {
  x: number;
  y: number;
  color: string;
  startedAt: number;
  durationMs: number;
}

/**
 * Coordinates L0 (Paper), L1 (Paint Layers 1..3), L2 (Coloring Line-Art + RegionIdMap),
 * per-stroke WetTilePool Stay-Inside-Lines clipping, Shapes, RLE Undo/Redo, and rAF compositing.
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

  // L2 Smart Coloring & Symmetry State
  private readonly coloring = new ColoringLayerController();
  private symmetryMode: SymmetryMode = 'none';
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
    }
    this.markDirty();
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
    glitter = false
  ): FillCommand | null {
    const layerCtx = this.layerCtxs[this.activeLayerIndex];
    if (!layerCtx) return null;

    const seed = (this.baseSeed ^ ((this.history.getCursor() + 1) * 31337)) >>> 0;
    const cmd: FillCommand = {
      kind: 'fill',
      id: this.history.allocateCommandId(),
      layerIndex: this.activeLayerIndex,
      x: Math.round(x),
      y: Math.round(y),
      color,
      glitter,
      seed,
    };

    const changed = this.coloring.executeFillCommand(layerCtx, this.logicalWidth, this.logicalHeight, cmd);
    if (!changed) return null;

    this.history.pushCommand(cmd, tier, () => this.captureLayerForCheckpoint(this.activeLayerIndex));
    this.ripples.push({
      x: cmd.x,
      y: cmd.y,
      color,
      startedAt: performance.now(),
      durationMs: 160,
    });
    this.markDirty();
    this.renderImmediate();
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
    const cmd: ShapeCommand = {
      kind: 'shape',
      id: this.history.allocateCommandId(),
      layerIndex: this.activeLayerIndex,
      shapeKind,
      stampPath,
      cx: Math.round(cx),
      cy: Math.round(cy),
      rx: Math.round(rx),
      ry: Math.round(ry),
      rotationRad: 0,
      color,
      styleMode,
      strokeWidth,
    };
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
    const dim = Math.round(sizePx ?? Math.min(this.logicalWidth, this.logicalHeight) * 0.72);
    const cmd: StampCutoutCommand = {
      kind: 'stamp_cutout',
      id: this.history.allocateCommandId(),
      layerIndex: this.activeLayerIndex,
      foldMode,
      paperColor,
      cx: Math.round(this.logicalWidth * 0.5),
      cy: Math.round(this.logicalHeight * 0.5),
      sizePx: dim,
      cuts: cuts.map((op) =>
        op.kind === 'punch' ? { ...op } : { ...op, points: op.points.map((p) => ({ ...p })) }
      ),
    };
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

    const stroke: ActiveStrokeState = {
      pointerId,
      slotIndex,
      layerIndex: this.activeLayerIndex,
      tool,
      subMode,
      color,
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
    for (const cmd of commands) {
      if (cmd.kind === 'set_coloring') {
        await this.loadColoringPage(cmd.pageId, tier, false);
      } else {
        this.executeCommand(cmd);
      }
    }
    this.markDirty();
    this.renderImmediate();
  }

  private restoreAndReplay(
    targetCursor: number,
    checkpoint: ReturnType<CommandHistory['findNearestCheckpoint']>
  ): void {
    for (const ctx of this.layerCtxs) {
      ctx.clearRect(0, 0, this.logicalWidth, this.logicalHeight);
    }
    let replayStart = 0;
    if (checkpoint) {
      const targetCtx = this.layerCtxs[checkpoint.layerIndex];
      if (targetCtx) {
        const rgba = decompressRgba32(checkpoint.rleBytes);
        const imgData = targetCtx.createImageData(checkpoint.width, checkpoint.height);
        imgData.data.set(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength));
        targetCtx.putImageData(imgData, 0, 0);
        replayStart = checkpoint.commandCursor;
      }
    }
    const cmds = this.history.getActiveCommands();
    for (let i = replayStart; i < targetCursor; i++) {
      this.executeCommand(cmds[i]);
    }
    this.markDirty();
    this.renderImmediate();
  }

  executeCommand(cmd: StudioCommand): void {
    if (cmd.kind === 'set_paper') {
      this.activePaper = cmd.paperId;
      return;
    }
    if (cmd.kind === 'clear_layer') {
      this.layerCtxs[cmd.layerIndex]?.clearRect(0, 0, this.logicalWidth, this.logicalHeight);
      return;
    }
    if (cmd.kind === 'fill') {
      this.coloring.executeFillCommand(
        this.layerCtxs[cmd.layerIndex],
        this.logicalWidth,
        this.logicalHeight,
        cmd
      );
      return;
    }
    if (cmd.kind === 'shape') {
      const ctx = this.layerCtxs[cmd.layerIndex];
      if (ctx) renderShapeCommand(ctx, cmd);
      return;
    }
    if (cmd.kind === 'stamp_cutout') {
      const ctx = this.layerCtxs[cmd.layerIndex];
      if (ctx) stampCutoutOntoLayer(ctx, cmd.foldMode, cmd.paperColor, cmd.cuts, cmd.cx, cmd.cy, cmd.sizePx);
      return;
    }
    if (cmd.kind === 'stroke') {
      const targetCtx = this.layerCtxs[cmd.layerIndex];
      if (!targetCtx) return;
      replayStrokeCommand({
        cmd,
        targetCtx,
        wetPool: this.wetPool,
        registry: this.registry,
        coloring: this.coloring,
        logicalWidth: this.logicalWidth,
        logicalHeight: this.logicalHeight,
      });
    }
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
      sizePx: stroke.sizePx,
      opacity: stroke.opacity,
      slotIndex: stroke.slotIndex,
      seed: stroke.seed,
      dabIndex: stroke.dabIndex,
      dab,
      isWet: stroke.isWet,
      hasClipMask: stroke.clipMask !== null,
      logicalWidth: this.logicalWidth,
      logicalHeight: this.logicalHeight,
      symmetry: stroke.symmetry,
      symmetryCenter: stroke.symmetryCenter,
    });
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

  private captureLayerForCheckpoint(layerIndex: number): {
    layerIndex: number;
    width: number;
    height: number;
    rgba: Uint32Array;
  } | null {
    const ctx = this.layerCtxs[layerIndex];
    if (!ctx) return null;
    const img = ctx.getImageData(0, 0, this.logicalWidth, this.logicalHeight);
    return {
      layerIndex,
      width: this.logicalWidth,
      height: this.logicalHeight,
      rgba: new Uint32Array(img.data.buffer),
    };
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
    const ctx = this.displayCtx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    const paperTile = getPaperTileCanvas(this.activePaper);
    const pat = ctx.createPattern(paperTile, 'repeat');
    ctx.fillStyle = pat ?? '#FCF9F2';
    ctx.fillRect(0, 0, this.logicalWidth, this.logicalHeight);

    if (this.zoom !== 1 || this.panX !== 0 || this.panY !== 0) {
      ctx.translate(this.logicalWidth * 0.5 + this.panX, this.logicalHeight * 0.5 + this.panY);
      ctx.scale(this.zoom, this.zoom);
      ctx.translate(-this.logicalWidth * 0.5, -this.logicalHeight * 0.5);
    }

    for (let i = 0; i < this.layers.length; i++) {
      if (!this.layerVisible[i]) continue;
      ctx.drawImage(this.layers[i], 0, 0);

      for (const stroke of this.activeStrokes.values()) {
        if (stroke.layerIndex !== i) continue;
        renderLiveStrokePreview({
          ctx,
          stroke,
          wetPool: this.wetPool,
          previewClipTileCtx: this.previewClipTileCtx,
          previewClipTileCanvas: this.previewClipTileCanvas,
        });
      }
    }

    // L2: Crisp Ink Coloring Line-Art Overlay (always above L1 paint)
    const lineArtCanvas = this.coloring.getLineArtCanvas();
    if (lineArtCanvas) {
      ctx.drawImage(lineArtCanvas, 0, 0);
    }

    // Display-only faint dashed Symmetry guide overlay (zero ink committed to L1)
    if (this.symmetryMode !== 'none') {
      const cx = this.logicalWidth * 0.5;
      const cy = this.logicalHeight * 0.5;
      const guides = getSymmetryGuideLines(cx, cy, this.logicalWidth, this.logicalHeight, this.symmetryMode);
      ctx.save();
      ctx.strokeStyle = 'rgba(232, 106, 51, 0.34)';
      ctx.lineWidth = 3;
      ctx.setLineDash([12, 10]);
      for (const seg of guides) {
        ctx.beginPath();
        ctx.moveTo(seg.x1, seg.y1);
        ctx.lineTo(seg.x2, seg.y2);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(232, 106, 51, 0.55)';
      ctx.beginPath();
      ctx.arc(cx, cy, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Brief 160ms bucket fill ripple
    const now = performance.now();
    this.ripples = this.ripples.filter((r) => now - r.startedAt < r.durationMs);
    for (const r of this.ripples) {
      const t = (now - r.startedAt) / r.durationMs;
      ctx.save();
      ctx.strokeStyle = r.color;
      ctx.globalAlpha = (1 - t) * 0.55;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(r.x, r.y, 18 + t * 90, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      this.markDirty();
    }

    ctx.restore();
  }

  getPixelHash(): string {
    this.renderImmediate();
    const data = this.displayCtx.getImageData(0, 0, this.logicalWidth, this.logicalHeight).data;
    let hash = 2166136261;
    for (let i = 0; i < data.length; i += 17) {
      hash ^= data[i];
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16);
  }

  readPixel(x: number, y: number): [number, number, number, number] {
    this.renderImmediate();
    const ix = Math.max(0, Math.min(this.logicalWidth - 1, Math.round(x)));
    const iy = Math.max(0, Math.min(this.logicalHeight - 1, Math.round(y)));
    const d = this.displayCtx.getImageData(ix, iy, 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  }

  getActiveStrokeCount(): number {
    return this.activeStrokes.size;
  }

  getTotalBackingStoreBytes(): number {
    return this.registry.getTotalBytes() + this.wetPool.getBackingStoreBytes();
  }
}
