import { BRUSH_SPECS, getDabStepPx } from '../core/brush-math';
import { CommandHistory } from '../core/command-log';
import {
  ARTBOARD_LANDSCAPE,
  ARTBOARD_PORTRAIT,
  MAX_PAINT_LAYERS_BY_TIER,
  WET_TILE_SIZE,
} from '../core/constants';
import { decompressRgba32 } from '../core/rle-codec';
import { sampleSegmentDabs, sampleSplineDabs } from '../core/spline';
import type {
  BrushToolId,
  PaperId,
  QuantizedPoint,
  RainbowSubMode,
  StudioCommand,
  StudioTier,
} from '../core/types';
import { renderBrushDab } from './brush-renderer';
import { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { getPaperTileCanvas } from './paper-textures';
import { WetTilePool } from './wet-tile-pool';

export interface ActiveStrokeState {
  pointerId: number;
  slotIndex: number;
  layerIndex: number;
  tool: BrushToolId;
  subMode: RainbowSubMode;
  color: string;
  sizePx: number;
  opacity: number;
  seed: number;
  points: QuantizedPoint[];
  committedSegIdx: number;
  carry: number;
  arcDist: number;
  dabIndex: number;
  isWet: boolean;
}

/**
 * Coordinates L0 (Paper), L1 (Paint Layers 1..3), WetTilePool scratch tiles,
 * synchronous RLE Undo/Redo, and dirty-rect rAF compositing onto `#studio-canvas`.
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

  constructor(displayCanvas: HTMLCanvasElement, initialPortrait = false) {
    this.displayCanvas = displayCanvas;
    const isWebKit =
      /AppleWebKit/i.test(navigator.userAgent) && !/Chrome|Chromium|Edg/i.test(navigator.userAgent);
    const ctx = displayCanvas.getContext('2d', { alpha: false, desynchronized: !isWebKit });
    if (!ctx) {
      throw new Error('Failed to acquire 2D context on #studio-canvas');
    }
    this.displayCtx = ctx;
    const dims = initialPortrait ? ARTBOARD_PORTRAIT : ARTBOARD_LANDSCAPE;
    this.resizeArtboard(dims.width, dims.height, 'play');
  }

  getDimensions(): { width: number; height: number } {
    return { width: this.logicalWidth, height: this.logicalHeight };
  }

  getActivePaper(): PaperId {
    return this.activePaper;
  }

  setPaper(paperId: PaperId, recordCommand = true): void {
    this.activePaper = paperId;
    if (recordCommand) {
      this.history.pushCommand(
        {
          kind: 'set_paper',
          id: this.history.allocateCommandId(),
          paperId,
        },
        'play'
      );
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
    const maxLayers = MAX_PAINT_LAYERS_BY_TIER[tier];
    this.ensureLayerCount(maxLayers);

    this.displayCanvas.width = width;
    this.displayCanvas.height = height;
    this.registry.trackExistingDisplayCanvas('display', this.displayCanvas);
    this.markDirty();
    this.renderImmediate();
  }

  /**
   * Non-destructive tier switch (`TIER-ISOLATION-01`): never deletes hidden upper layers;
   * automatically binds `activeLayerIndex` to topmost visible layer on downgrade to `play`.
   */
  syncTier(tier: StudioTier): void {
    const needed = MAX_PAINT_LAYERS_BY_TIER[tier];
    if (needed > this.layers.length) {
      this.ensureLayerCount(needed);
    }
    if (tier === 'play') {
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
      points: [pt],
      committedSegIdx: 0,
      carry: 0,
      arcDist: 0,
      dabIndex: 0,
      isWet: spec.isWetComposite,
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
      const compOp = stroke.tool === 'marker' || stroke.tool === 'watercolor' ? 'multiply' : 'source-over';
      this.wetPool.commitStroke(pointerId, layerCtx, compOp, spec.defaultAlpha * stroke.opacity);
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
      symmetry: 'none',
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
    if (layerCtx) {
      layerCtx.clearRect(0, 0, this.logicalWidth, this.logicalHeight);
    }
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
    for (const ctx of this.layerCtxs) {
      ctx.clearRect(0, 0, this.logicalWidth, this.logicalHeight);
    }
    this.syncTier(tier);
    this.markDirty();
    this.renderImmediate();
  }

  replayFromCommands(commands: readonly StudioCommand[], tier: StudioTier): void {
    this.resetBlankArtboard(tier);
    this.history.loadPersistedCommands(commands);
    for (const cmd of commands) {
      this.executeCommand(cmd);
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
      const ctx = this.layerCtxs[cmd.layerIndex];
      ctx?.clearRect(0, 0, this.logicalWidth, this.logicalHeight);
      return;
    }
    if (cmd.kind === 'stroke') {
      const targetCtx = this.layerCtxs[cmd.layerIndex];
      if (!targetCtx) return;
      const spec = BRUSH_SPECS[cmd.tool];
      const step = getDabStepPx(cmd.tool, cmd.size);
      const dabs = sampleSplineDabs(cmd.points, step);

      if (spec.isWetComposite) {
        const tempId = -1000 - cmd.id;
        this.wetPool.beginStroke(tempId);
        const margin = cmd.size * 1.4;
        for (let i = 0; i < dabs.length; i++) {
          const dab = dabs[i];
          const entries = this.wetPool.touchBounds(
            tempId,
            dab.x - margin,
            dab.y - margin,
            dab.x + margin,
            dab.y + margin,
            this.logicalWidth,
            this.logicalHeight
          );
          for (const entry of entries) {
            renderBrushDab(
              entry.tile.ctx,
              dab,
              {
                tool: cmd.tool,
                subMode: cmd.subMode,
                color: cmd.color,
                sizePx: cmd.size,
                opacity: cmd.opacity,
                slotIndex: cmd.slotIndex,
                strokeSeed: cmd.seed,
                dabIndex: i,
              },
              entry.tx * WET_TILE_SIZE,
              entry.ty * WET_TILE_SIZE
            );
          }
        }
        const compOp = cmd.tool === 'marker' || cmd.tool === 'watercolor' ? 'multiply' : 'source-over';
        this.wetPool.commitStroke(tempId, targetCtx, compOp, spec.defaultAlpha * cmd.opacity);
      } else {
        for (let i = 0; i < dabs.length; i++) {
          renderBrushDab(targetCtx, dabs[i], {
            tool: cmd.tool,
            subMode: cmd.subMode,
            color: cmd.color,
            sizePx: cmd.size,
            opacity: cmd.opacity,
            slotIndex: cmd.slotIndex,
            strokeSeed: cmd.seed,
            dabIndex: i,
          });
        }
      }
    }
  }

  private stampDabForStroke(
    stroke: ActiveStrokeState,
    dab: { x: number; y: number; p: number; t: number; a: number; arcDist: number; velocityPxPerMs: number }
  ): void {
    const layerCtx = this.layerCtxs[stroke.layerIndex];
    if (!layerCtx) return;
    const margin = stroke.sizePx * 1.5;
    if (stroke.isWet) {
      const entries = this.wetPool.touchBounds(
        stroke.pointerId,
        dab.x - margin,
        dab.y - margin,
        dab.x + margin,
        dab.y + margin,
        this.logicalWidth,
        this.logicalHeight
      );
      for (const entry of entries) {
        renderBrushDab(
          entry.tile.ctx,
          dab,
          {
            tool: stroke.tool,
            subMode: stroke.subMode,
            color: stroke.color,
            sizePx: stroke.sizePx,
            opacity: stroke.opacity,
            slotIndex: stroke.slotIndex,
            strokeSeed: stroke.seed,
            dabIndex: stroke.dabIndex,
          },
          entry.tx * WET_TILE_SIZE,
          entry.ty * WET_TILE_SIZE
        );
      }
    } else {
      renderBrushDab(layerCtx, dab, {
        tool: stroke.tool,
        subMode: stroke.subMode,
        color: stroke.color,
        sizePx: stroke.sizePx,
        opacity: stroke.opacity,
        slotIndex: stroke.slotIndex,
        strokeSeed: stroke.seed,
        dabIndex: stroke.dabIndex,
      });
    }
    stroke.dabIndex += 1;
  }

  private advanceCommittedSegments(stroke: ActiveStrokeState, flushFinal: boolean): void {
    const pts = stroke.points;
    const step = getDabStepPx(stroke.tool, stroke.sizePx);
    // Segment i depends on p3 = pts[i + 2]. Wait until pts[i + 2] arrives unless flushing on pointerup.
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

    // L0: Tileable paper stock
    const paperTile = getPaperTileCanvas(this.activePaper);
    const pat = ctx.createPattern(paperTile, 'repeat');
    ctx.fillStyle = pat ?? '#FCF9F2';
    ctx.fillRect(0, 0, this.logicalWidth, this.logicalHeight);

    // Apply CanvasViewportTransform affine matrix
    if (this.zoom !== 1 || this.panX !== 0 || this.panY !== 0) {
      ctx.translate(this.logicalWidth * 0.5 + this.panX, this.logicalHeight * 0.5 + this.panY);
      ctx.scale(this.zoom, this.zoom);
      ctx.translate(-this.logicalWidth * 0.5, -this.logicalHeight * 0.5);
    }

    // L1: Paint layers + live active WetTilePool strokes
    for (let i = 0; i < this.layers.length; i++) {
      if (!this.layerVisible[i]) continue;
      ctx.drawImage(this.layers[i], 0, 0);

      for (const stroke of this.activeStrokes.values()) {
        if (stroke.layerIndex !== i) continue;
        if (stroke.isWet) {
          const spec = BRUSH_SPECS[stroke.tool];
          ctx.save();
          ctx.globalCompositeOperation =
            stroke.tool === 'marker' || stroke.tool === 'watercolor' ? 'multiply' : 'source-over';
          ctx.globalAlpha = spec.defaultAlpha * stroke.opacity;
          for (const entry of this.wetPool.getStrokeTiles(stroke.pointerId)) {
            ctx.drawImage(entry.tile.canvas, entry.tx * WET_TILE_SIZE, entry.ty * WET_TILE_SIZE);
          }
          ctx.restore();
        }
        // Live display-only preview of trailing uncommitted segment so 0ms visual lag stays bit-exact on commit
        if (stroke.committedSegIdx < stroke.points.length - 1 && stroke.tool !== 'eraser') {
          const pts = stroke.points;
          const tailStart = pts[stroke.committedSegIdx];
          const tailEnd = pts[pts.length - 1];
          ctx.save();
          ctx.strokeStyle = stroke.color;
          ctx.globalAlpha = 0.55 * stroke.opacity;
          ctx.lineCap = 'round';
          ctx.lineWidth = stroke.sizePx;
          ctx.beginPath();
          ctx.moveTo(tailStart.x, tailStart.y);
          ctx.lineTo(tailEnd.x, tailEnd.y);
          ctx.stroke();
          ctx.restore();
        }
      }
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
