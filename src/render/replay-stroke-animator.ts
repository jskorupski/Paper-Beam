import {
  getBrushDabMarginPx,
  getDabStepPx,
  getWetTileDabMarginPx,
  shouldUseWetTileComposite,
} from '../core/brush-math';
import { MAX_CHECKPOINTS } from '../core/constants';
import { expandSymmetryPointInto, type SymmetryCopy } from '../core/fold-math';
import { compressRgba32, decompressRgba32Into } from '../core/rle-codec';
import { type SampledDab, sampleSplineDabs } from '../core/spline';
import type {
  ColoringPlacementLayout,
  LayerBlendMode,
  PaperId,
  PatternAsset,
  RemapArtboardCommand,
  RleLayerCheckpoint,
  StickerInstance,
  StrokeCommand,
  StudioCommand,
} from '../core/types';
import { nextSmudgeRunId, resetSmudgeCache } from './advanced-brushes';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import { coloringPlacementsEqual } from './coloring-rasterizer';
import { type CommandRunnerHost, ensureResizedPaintLayers, resolvePatternTileCanvas } from './command-runner';
import {
  compositeDisplayFrame,
  disposeStarryInkTintCache,
  type LogicalDirtyBounds,
  type RippleEffect,
} from './display-compositor';
import {
  applyLayerStyleToArrays,
  ensureScratchSurface,
  reorderLayerOp,
  resetLayerStylesOp,
} from './layer-ops';
import type { StickerLayerManager } from './sticker-layer';
import { type ActiveStrokeState, commitActiveStrokeWetTiles, stampDabBatch } from './stroke-executor';
import { clearWatercolorStrokeCache, trimWatercolorTailTilePool } from './watercolor-compositor';
import type { WetTilePool } from './wet-tile-pool';

const REPLAY_ANIM_POINTER_ID = -9001;
const replaySymScratch: SymmetryCopy[] = [];
export const MAX_RLE_CHECKPOINTS = MAX_CHECKPOINTS;
export const REPLAY_MIN_DURATION_MS = 4000;
export const REPLAY_MAX_DURATION_MS = 18000;
export const REPLAY_BASE_STEP_MS = 450;

export interface ReplayCheckpointData {
  commandCursor: number;
  width: number;
  height: number;
  paperId: PaperId;
  coloringPageId: string | null;
  coloringLayout: ColoringPlacementLayout | null;
  layerCheckpoints: RleLayerCheckpoint[];
  stickerInstances: StickerInstance[];
  layerVisible: boolean[];
  layerOpacity: number[];
  layerBlendMode: LayerBlendMode[];
}

export function computeReplayDurationMs(commandCount: number, speed: 1 | 2 | 4 = 1): number {
  if (commandCount <= 0) return 0;
  const base = Math.max(
    REPLAY_MIN_DURATION_MS,
    Math.min(REPLAY_MAX_DURATION_MS, commandCount * REPLAY_BASE_STEP_MS)
  );
  return Math.round(base / speed);
}

export function createReplaySvgIcon(href: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'btn-svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', href);
  svg.appendChild(use);
  return svg;
}

export function getReplayMaxLayerIndex(commands: readonly StudioCommand[]): number {
  let maxLayer = 0;
  for (const cmd of commands) {
    if ('layerIndex' in cmd && typeof cmd.layerIndex === 'number' && cmd.layerIndex > maxLayer) {
      maxLayer = cmd.layerIndex;
    } else if (cmd.kind === 'reorder_layer') {
      maxLayer = Math.max(maxLayer, cmd.fromIndex, cmd.toIndex);
    }
  }
  return maxLayer;
}

/** Fits `#replay-canvas` CSS variables cleanly inside `#canvas-stage` on open, resize, or rotation. */
export function updateReplayDialogCanvasSizeOp(
  card: HTMLElement,
  replayCanvas: HTMLCanvasElement,
  logicalWidth: number,
  logicalHeight: number
): void {
  const safeW = Math.max(1, logicalWidth);
  const safeH = Math.max(1, logicalHeight);
  replayCanvas.style.setProperty('aspect-ratio', `${safeW} / ${safeH}`);
  replayCanvas.style.setProperty('--replay-aspect', String(safeW / safeH));
  const stageEl = document.getElementById('canvas-stage');
  const stageRect = stageEl?.getBoundingClientRect();
  const maxCardW = Math.max(120, Math.round((window.innerWidth || safeW) - 48));
  const maxCardH = Math.max(120, Math.round((window.innerHeight || safeH) - 180));
  const availW = stageRect && stageRect.width > 120 ? Math.min(stageRect.width, maxCardW) : maxCardW;
  const availH = stageRect && stageRect.height > 120 ? Math.min(stageRect.height, maxCardH) : maxCardH;
  const targetH = Math.min(availH, Math.round(availW * (safeH / safeW)));
  const targetW = Math.min(availW, Math.round(targetH * (safeW / safeH)));
  card.style.setProperty('--replay-canvas-w', `${Math.max(120, Math.round(targetW))}px`);
  card.style.setProperty('--replay-canvas-h', `${Math.max(90, Math.round(targetH))}px`);
}

/** Syncs replay layer surfaces, L2/L3 coordinates (on `remap`), and display canvas metrics cleanly. */
export function applyReplayResizeOp(params: {
  width: number;
  height: number;
  maxDisplayDim: number;
  preservePixels: boolean;
  layerCount?: number;
  remap?: RemapArtboardCommand;
  registry: CanvasSurfaceRegistry;
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  layers: HTMLCanvasElement[];
  layerCtxs: CanvasRenderingContext2D[];
  replayCanvas: HTMLCanvasElement;
  card: HTMLElement;
}): { logicalWidth: number; logicalHeight: number; displayWidth: number; displayHeight: number } {
  const {
    width,
    height,
    maxDisplayDim,
    preservePixels,
    layerCount,
    remap,
    registry,
    coloring,
    stickers,
    layers,
    layerCtxs,
    replayCanvas,
    card,
  } = params;
  registry.releaseCanvas('l1-preview-scratch');
  ensureResizedPaintLayers(
    layers,
    layerCtxs,
    Math.max(1, layerCount ?? layers.length),
    width,
    height,
    registry,
    preservePixels,
    remap
  );
  if (remap) {
    coloring.remapToDimensions(width, height, remap, registry);
    stickers.remapInstancesForResize(remap.dx, remap.dy, remap.scale, width, height, remap.sx, remap.sy);
  }
  const displayScale = Math.min(1, maxDisplayDim / Math.max(width, height));
  const displayWidth = Math.max(1, Math.round(width * displayScale));
  const displayHeight = Math.max(1, Math.round(height * displayScale));
  replayCanvas.width = displayWidth;
  replayCanvas.height = displayHeight;
  updateReplayDialogCanvasSizeOp(card, replayCanvas, width, height);
  registry.trackExistingDisplayCanvas('replay-display', replayCanvas);
  return { logicalWidth: width, logicalHeight: height, displayWidth, displayHeight };
}

/** Restores either the nearest RLE checkpoint or initial sheet state when seeking backward. */
export async function restoreReplayStateForSeekOp(params: {
  cp: ReplayCheckpointData | null;
  initialWidth: number;
  initialHeight: number;
  initialPaperId: PaperId;
  initialColoringPageId: string | null;
  initialColoringLayout?: ColoringPlacementLayout;
  forceReloadColoring?: boolean;
  logicalWidth: number;
  logicalHeight: number;
  applyResize: (w: number, h: number) => void;
  isStale: () => boolean;
  layerCtxs: readonly CanvasRenderingContext2D[];
  layerVisible: boolean[];
  layerOpacity: number[];
  layerBlendMode: LayerBlendMode[];
  stickers: StickerLayerManager;
  coloring: ColoringLayerController;
  registry: CanvasSurfaceRegistry;
  ripples: RippleEffect[];
}): Promise<{ aborted: boolean; activePaper?: PaperId; cursor?: number }> {
  const { cp } = params;
  resetSmudgeCache();
  const targetW = cp ? cp.width : params.initialWidth;
  const targetH = cp ? cp.height : params.initialHeight;
  if (params.logicalWidth !== targetW || params.logicalHeight !== targetH) {
    params.applyResize(targetW, targetH);
  }
  const w = targetW;
  const h = targetH;
  for (const ctx of params.layerCtxs) ctx.clearRect(0, 0, w, h);
  params.stickers.clearInstances();
  params.ripples.length = 0;
  resetLayerStylesOp(params.layerVisible, params.layerOpacity, params.layerBlendMode);

  if (cp) {
    for (let i = 0; i < 3; i++) {
      if (cp.layerVisible[i] !== undefined) params.layerVisible[i] = cp.layerVisible[i];
      if (cp.layerOpacity[i] !== undefined) params.layerOpacity[i] = cp.layerOpacity[i];
      if (cp.layerBlendMode[i] !== undefined) params.layerBlendMode[i] = cp.layerBlendMode[i];
    }
    const curInk = params.coloring.getLineArtCanvas();
    const curLayout = params.coloring.getPlacementLayout();
    if (
      params.coloring.getActivePageId() !== cp.coloringPageId ||
      (cp.coloringPageId &&
        (curInk?.width !== cp.width ||
          curInk?.height !== cp.height ||
          (cp.coloringLayout && !coloringPlacementsEqual(curLayout, cp.coloringLayout))))
    ) {
      await params.coloring.loadPage(
        cp.coloringPageId,
        params.registry,
        w,
        h,
        cp.coloringLayout ?? undefined
      );
      if (params.isStale()) return { aborted: true };
    }
    for (const layerCp of cp.layerCheckpoints) {
      const ctx = params.layerCtxs[layerCp.layerIndex];
      if (!ctx) continue;
      const imgData = ctx.createImageData(layerCp.width, layerCp.height);
      decompressRgba32Into(layerCp.rleBytes, new Uint32Array(imgData.data.buffer));
      ctx.putImageData(imgData, 0, 0);
    }
    params.stickers.setInstances(cp.stickerInstances);
    return { aborted: false, activePaper: cp.paperId, cursor: cp.commandCursor };
  }

  if (params.initialColoringPageId) {
    const curInk = params.coloring.getLineArtCanvas();
    const curLayout = params.coloring.getPlacementLayout();
    if (
      params.forceReloadColoring ||
      params.coloring.getActivePageId() !== params.initialColoringPageId ||
      curInk?.width !== w ||
      curInk?.height !== h ||
      (params.initialColoringLayout && !coloringPlacementsEqual(curLayout, params.initialColoringLayout))
    ) {
      await params.coloring.loadPage(
        params.initialColoringPageId,
        params.registry,
        w,
        h,
        params.initialColoringLayout
      );
      if (params.isStale()) return { aborted: true };
    }
  } else {
    params.coloring.clear(params.registry);
  }
  return { aborted: false, activePaper: params.initialPaperId, cursor: 0 };
}

export function captureReplayCheckpointData(params: {
  commandCursor: number;
  paperId: PaperId;
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  layerCtxs: readonly CanvasRenderingContext2D[];
  logicalWidth: number;
  logicalHeight: number;
  layerVisible: readonly boolean[];
  layerOpacity: readonly number[];
  layerBlendMode: readonly LayerBlendMode[];
}): ReplayCheckpointData {
  const layerCheckpoints: RleLayerCheckpoint[] = [];
  const staging = document.createElement('canvas');
  staging.width = params.logicalWidth;
  staging.height = params.logicalHeight;
  const sCtx = staging.getContext('2d', { willReadFrequently: true });
  try {
    for (let i = 0; i < params.layerCtxs.length; i++) {
      const ctx = params.layerCtxs[i];
      if (!ctx) continue;
      let img: ImageData;
      if (sCtx) {
        sCtx.clearRect(0, 0, params.logicalWidth, params.logicalHeight);
        sCtx.drawImage(ctx.canvas, 0, 0);
        img = sCtx.getImageData(0, 0, params.logicalWidth, params.logicalHeight);
      } else {
        img = ctx.getImageData(0, 0, params.logicalWidth, params.logicalHeight);
      }
      layerCheckpoints.push({
        commandCursor: params.commandCursor,
        layerIndex: i,
        width: params.logicalWidth,
        height: params.logicalHeight,
        rleBytes: compressRgba32(new Uint32Array(img.data.buffer)),
      });
    }
  } finally {
    staging.width = 0;
    staging.height = 0;
  }
  const pl = params.coloring.getPlacementLayout();
  return {
    commandCursor: params.commandCursor,
    width: params.logicalWidth,
    height: params.logicalHeight,
    paperId: params.paperId,
    coloringPageId: params.coloring.getActivePageId(),
    coloringLayout: pl ? { ...pl } : null,
    layerCheckpoints,
    stickerInstances: params.stickers.getInstances().map((inst) => ({ ...inst })),
    layerVisible: [...params.layerVisible],
    layerOpacity: [...params.layerOpacity],
    layerBlendMode: [...params.layerBlendMode],
  };
}

export interface ReplayStrokeAnimatorDeps {
  registry: CanvasSurfaceRegistry;
  wetPool: WetTilePool;
  coloring: ColoringLayerController;
  customPatternTiles: Map<string, HTMLCanvasElement>;
  customPatternAssets?: Map<string, PatternAsset>;
  activeStrokes: Map<number, ActiveStrokeState>;
  layerCtxs: readonly CanvasRenderingContext2D[];
  layerVisible?: readonly boolean[];
  logicalWidth: number;
  logicalHeight: number;
}

/**
 * Progressive dab-by-dab stroke animator for Movie Replay (`REPLAY-DET-01`),
 * reusing live `ActiveStrokeState`, `WetTilePool`, and `commitActiveStrokeWetTiles`
 * without storing extra points or triggering `getImageData` readbacks.
 */
export class ReplayStrokeAnimator {
  private cmd: StrokeCommand | null = null;
  private dabs: SampledDab[] = [];
  private stroke: ActiveStrokeState | null = null;
  private prevCopies = new Map<number, { x: number; y: number }>();
  private nextDabIdx = 0;
  private elapsedMs = 0;
  private durationMs = 200;
  private deps: ReplayStrokeAnimatorDeps | null = null;
  private wroteDryDabs = false;
  private strokeDirtyBounds: LogicalDirtyBounds | null = null;

  isActive(): boolean {
    return this.stroke !== null;
  }

  hasDirtyDryLayer(): boolean {
    return this.wroteDryDabs;
  }

  getCommand(): StrokeCommand | null {
    return this.cmd;
  }

  begin(cmd: StrokeCommand, deps: ReplayStrokeAnimatorDeps, speed: number, totalCommands: number): void {
    this.dispose();
    const targetCtx = deps.layerCtxs[cmd.layerIndex];
    if (!targetCtx) return;

    const step = getDabStepPx(cmd.tool, cmd.size);
    const dabs = sampleSplineDabs(cmd.points, step);
    if (dabs.length === 0) return;

    const symCenter = cmd.symmetryCenter ?? {
      x: Math.round(deps.logicalWidth * 0.5),
      y: Math.round(deps.logicalHeight * 0.5),
    };
    const clipMask =
      (cmd.lockedRegionId || (cmd.lockedRegionIds && cmd.lockedRegionIds.length > 0)) && cmd.tool !== 'eraser'
        ? deps.coloring.resolveReplayRegionClipMask(
            cmd.lockedRegionId,
            cmd.points[0],
            deps.registry,
            cmd.lockedRegionIds,
            cmd.symmetry,
            symCenter
          )
        : null;
    const isWet = shouldUseWetTileComposite(cmd.tool, cmd.opacity, clipMask !== null);
    if (isWet) deps.wetPool.beginStroke(REPLAY_ANIM_POINTER_ID);

    const patternTile =
      cmd.tool === 'pattern_brush' || cmd.patternId
        ? (resolvePatternTileCanvas(
            cmd.patternId ?? 'pat-polka',
            deps.customPatternTiles,
            deps.customPatternAssets
          ) ?? resolvePatternTileCanvas('pat-polka', deps.customPatternTiles))
        : null;

    this.cmd = cmd;
    this.dabs = dabs;
    this.deps = deps;
    this.prevCopies = new Map();
    this.nextDabIdx = 0;
    this.elapsedMs = 0;
    const budgetPerCmd = computeReplayDurationMs(totalCommands, 1) / Math.max(1, totalCommands);
    const rawDuration = Math.min(
      640,
      Math.max(16, Math.min(budgetPerCmd * 1.4, Math.max(40, dabs.length * 6)))
    );
    this.durationMs = Math.max(8, rawDuration / Math.max(1, speed));

    const stroke: ActiveStrokeState = {
      pointerId: REPLAY_ANIM_POINTER_ID,
      slotIndex: cmd.slotIndex,
      layerIndex: cmd.layerIndex,
      tool: cmd.tool,
      subMode: cmd.subMode ?? 'rainbow',
      color: cmd.color,
      patternId: cmd.patternId,
      patternTile,
      sizePx: cmd.size,
      opacity: cmd.opacity,
      brushEdge: cmd.brushEdge,
      seed: cmd.seed,
      symmetry: cmd.symmetry,
      symmetryCenter: symCenter,
      points: cmd.points,
      committedSegIdx: Math.max(0, cmd.points.length - 1),
      carry: 0,
      arcDist: 0,
      dabIndex: 0,
      prevX: dabs[0].x,
      prevY: dabs[0].y,
      prevCopies: this.prevCopies,
      isWet,
      eraseAllLayers: cmd.tool === 'eraser' && cmd.eraseAllLayers ? true : undefined,
      lockedRegionId: cmd.lockedRegionId ?? 0,
      clipMask,
      smudgeRunId: cmd.tool === 'smudge' ? nextSmudgeRunId() : undefined,
    };
    this.stroke = stroke;
    deps.activeStrokes.set(REPLAY_ANIM_POINTER_ID, stroke);
  }

  /**
   * Advances animated stroke by `dtMs` and stamps any newly unlocked spline dabs.
   * Returns `{ done, overflowMs }` where `overflowMs` preserves timing accuracy across strokes.
   */
  advance(dtMs: number): { done: boolean; overflowMs: number; dirtyBounds: LogicalDirtyBounds | null } {
    if (!this.stroke || !this.cmd || !this.deps) {
      return { done: true, overflowMs: dtMs, dirtyBounds: null };
    }
    const targetCtx = this.deps.layerCtxs[this.cmd.layerIndex];
    if (!targetCtx) {
      this.dispose();
      return { done: true, overflowMs: dtMs, dirtyBounds: null };
    }

    this.elapsedMs += dtMs;
    const progress = Math.max(0, Math.min(1, this.elapsedMs / this.durationMs));
    const targetCount = Math.max(1, Math.min(this.dabs.length, Math.ceil(progress * this.dabs.length)));

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    if (this.nextDabIdx < targetCount) {
      const startIdx = this.nextDabIdx;
      const batchDabs = this.dabs.slice(startIdx, targetCount);
      const prevDab = startIdx > 0 ? this.dabs[startIdx - 1] : this.dabs[0];
      const sym = this.stroke.symmetry;
      const symCx = this.stroke.symmetryCenter.x;
      const symCy = this.stroke.symmetryCenter.y;
      for (let bi = 0; bi < batchDabs.length; bi++) {
        const dab = batchDabs[bi];
        const copyCount = expandSymmetryPointInto(
          dab.x,
          dab.y,
          symCx,
          symCy,
          sym,
          dab.arcDist,
          replaySymScratch
        );
        for (let ci = 0; ci < copyCount; ci++) {
          const cp = replaySymScratch[ci];
          if (cp.x < minX) minX = cp.x;
          if (cp.y < minY) minY = cp.y;
          if (cp.x > maxX) maxX = cp.x;
          if (cp.y > maxY) maxY = cp.y;
        }
      }

      stampDabBatch({
        layerCtx: targetCtx,
        wetPool: this.deps.wetPool,
        poolStrokeId: REPLAY_ANIM_POINTER_ID,
        tool: this.cmd.tool,
        subMode: this.cmd.subMode ?? 'rainbow',
        color: this.cmd.color,
        patternTile: this.stroke.patternTile,
        sizePx: this.cmd.size,
        opacity: this.cmd.opacity,
        brushEdge: this.cmd.brushEdge,
        slotIndex: this.cmd.slotIndex,
        seed: this.cmd.seed,
        startDabIndex: startIdx,
        dabs: batchDabs,
        initialPrevX: prevDab.x,
        initialPrevY: prevDab.y,
        prevCopies: this.prevCopies,
        isWet: this.stroke.isWet,
        hasClipMask: this.stroke.clipMask !== null,
        clipMask: this.stroke.clipMask,
        smudgeRunId: this.stroke.smudgeRunId,
        logicalWidth: this.deps.logicalWidth,
        logicalHeight: this.deps.logicalHeight,
        symmetry: sym,
        symmetryCenter: this.stroke.symmetryCenter,
      });

      const lastDab = batchDabs[batchDabs.length - 1];
      this.nextDabIdx = targetCount;
      if (!this.stroke.isWet) this.wroteDryDabs = true;
      this.stroke.dabIndex = this.nextDabIdx;
      this.stroke.prevX = lastDab.x;
      this.stroke.prevY = lastDab.y;
    }

    const baseMargin = this.stroke.isWet
      ? getWetTileDabMarginPx(this.cmd.tool, this.cmd.size)
      : getBrushDabMarginPx(this.cmd.tool, this.cmd.size);
    const pad = Math.ceil(baseMargin + 24);
    const batchDirtyBounds: LogicalDirtyBounds | null = Number.isFinite(minX)
      ? {
          minX: Math.max(0, Math.floor(minX - pad)),
          minY: Math.max(0, Math.floor(minY - pad)),
          maxX: Math.min(this.deps.logicalWidth, Math.ceil(maxX + pad)),
          maxY: Math.min(this.deps.logicalHeight, Math.ceil(maxY + pad)),
        }
      : null;

    if (batchDirtyBounds) {
      this.strokeDirtyBounds = this.strokeDirtyBounds
        ? {
            minX: Math.min(this.strokeDirtyBounds.minX, batchDirtyBounds.minX),
            minY: Math.min(this.strokeDirtyBounds.minY, batchDirtyBounds.minY),
            maxX: Math.max(this.strokeDirtyBounds.maxX, batchDirtyBounds.maxX),
            maxY: Math.max(this.strokeDirtyBounds.maxY, batchDirtyBounds.maxY),
          }
        : batchDirtyBounds;
    }

    if (this.nextDabIdx >= this.dabs.length) {
      const overflowMs = Math.max(0, this.elapsedMs - this.durationMs);
      const finalBounds = this.cmd.tool === 'watercolor' ? this.strokeDirtyBounds : batchDirtyBounds;
      this.commit();
      return { done: true, overflowMs, dirtyBounds: finalBounds };
    }
    return { done: false, overflowMs: 0, dirtyBounds: batchDirtyBounds };
  }

  commit(): void {
    if (!this.stroke || !this.deps) {
      this.dispose();
      return;
    }
    if (this.stroke.isWet) {
      commitActiveStrokeWetTiles({
        stroke: this.stroke,
        pointerId: REPLAY_ANIM_POINTER_ID,
        layerCtxs: this.deps.layerCtxs,
        layerVisible: this.deps.layerVisible,
        wetPool: this.deps.wetPool,
      });
    }
    if (this.stroke.clipMask?.surfaceId) {
      this.deps.coloring.releaseUnionClipMask(this.stroke.clipMask.surfaceId, this.deps.registry);
    }
    clearWatercolorStrokeCache(REPLAY_ANIM_POINTER_ID);
    this.deps.activeStrokes.delete(REPLAY_ANIM_POINTER_ID);
    this.resetFields();
  }

  dispose(): void {
    clearWatercolorStrokeCache(REPLAY_ANIM_POINTER_ID);
    if (this.stroke && this.deps) {
      if (this.stroke.clipMask?.surfaceId) {
        this.deps.coloring.releaseUnionClipMask(this.stroke.clipMask.surfaceId, this.deps.registry);
      }
      this.deps.activeStrokes.delete(REPLAY_ANIM_POINTER_ID);
      if (this.stroke.isWet) {
        this.deps.wetPool.rollbackStroke(REPLAY_ANIM_POINTER_ID);
        trimWatercolorTailTilePool();
      }
    }
    this.resetFields();
  }

  private resetFields(): void {
    this.cmd = null;
    this.dabs = [];
    this.stroke = null;
    this.prevCopies.clear();
    this.nextDabIdx = 0;
    this.elapsedMs = 0;
    this.deps = null;
    this.wroteDryDabs = false;
    this.strokeDirtyBounds = null;
  }
}

/** Composites the active ReplayPlayer frame onto `#replay-canvas`. */
export function renderReplayDisplayFrameOp(params: {
  ctx: CanvasRenderingContext2D;
  logicalWidth: number;
  logicalHeight: number;
  displayWidth: number;
  displayHeight: number;
  activePaper: PaperId;
  layers: readonly HTMLCanvasElement[];
  layerVisible: readonly boolean[];
  layerOpacity: readonly number[];
  layerBlendMode: readonly LayerBlendMode[];
  activeStrokes: Map<number, ActiveStrokeState>;
  wetPool: WetTilePool;
  previewClipTileCtx: CanvasRenderingContext2D | null;
  previewClipTileCanvas: HTMLCanvasElement | null;
  registry: CanvasSurfaceRegistry;
  scratchCanvas: HTMLCanvasElement | null;
  scratchCtx: CanvasRenderingContext2D | null;
  lineArtCanvas: HTMLCanvasElement | null;
  lineArtVersion?: number;
  onMemoryPressure?: () => void;
  stickers: StickerLayerManager;
  ripples: RippleEffect[];
  dirtyLogicalRect: LogicalDirtyBounds | null;
  fastPreview: boolean;
}): { scratchCanvas: HTMLCanvasElement | null; scratchCtx: CanvasRenderingContext2D | null } {
  if (!params.dirtyLogicalRect) {
    params.ctx.clearRect(0, 0, params.displayWidth, params.displayHeight);
  }
  let nextScratchCanvas = params.scratchCanvas;
  let nextScratchCtx = params.scratchCtx;
  compositeDisplayFrame({
    ctx: params.ctx,
    registry: params.registry,
    logicalWidth: params.logicalWidth,
    logicalHeight: params.logicalHeight,
    outputWidth: params.displayWidth,
    outputHeight: params.displayHeight,
    activePaper: params.activePaper,
    zoom: 1,
    panX: 0,
    panY: 0,
    layers: params.layers,
    layerVisible: params.layerVisible,
    layerOpacity: params.layerOpacity,
    layerBlendMode: params.layerBlendMode,
    activeStrokes: params.activeStrokes,
    wetPool: params.wetPool,
    previewClipTileCtx: params.previewClipTileCtx,
    previewClipTileCanvas: params.previewClipTileCanvas,
    getPreviewScratch: () => {
      const surf = ensureScratchSurface(
        params.registry,
        nextScratchCanvas && nextScratchCtx ? { canvas: nextScratchCanvas, ctx: nextScratchCtx } : null,
        params.logicalWidth,
        params.logicalHeight,
        params.onMemoryPressure
      );
      if (!surf) return null;
      nextScratchCanvas = surf.canvas;
      nextScratchCtx = surf.ctx;
      return surf;
    },
    lineArtCanvas: params.lineArtCanvas,
    lineArtVersion: params.lineArtVersion,
    stickers: params.stickers,
    selectedStickerId: null,
    symmetryMode: 'none',
    ripples: params.ripples,
    dirtyLogicalRect: params.dirtyLogicalRect,
    fastPreview: params.fastPreview,
  });
  return { scratchCanvas: nextScratchCanvas, scratchCtx: nextScratchCtx };
}

/** Releases all ReplayPlayer offscreen surfaces, custom caches, wet tiles, and ripples cleanly. */
export function teardownReplaySurfacesOp(params: {
  strokeAnimator: ReplayStrokeAnimator;
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  customPatternTiles: Map<string, HTMLCanvasElement>;
  customPatternAssets: Map<string, PatternAsset>;
  wetPool: WetTilePool;
  registry: CanvasSurfaceRegistry;
  layers: HTMLCanvasElement[];
  layerCtxs: CanvasRenderingContext2D[];
  replayCanvas: HTMLCanvasElement;
  ripples: RippleEffect[];
}): void {
  params.strokeAnimator.dispose();
  resetSmudgeCache();
  params.coloring.dispose(params.registry);
  params.stickers.dispose();
  params.stickers.clearCustomAssets();
  for (const tile of params.customPatternTiles.values()) {
    tile.width = 0;
    tile.height = 0;
  }
  params.customPatternTiles.clear();
  params.customPatternAssets.clear();
  params.wetPool.disposeAll();
  disposeStarryInkTintCache(params.registry);
  params.registry.releaseAllExcept(new Set());
  params.layers.length = 0;
  params.layerCtxs.length = 0;
  params.replayCanvas.width = 0;
  params.replayCanvas.height = 0;
  params.ripples.length = 0;
}

/** Builds a `CommandRunnerHost` bound to `ReplayPlayer` surfaces and layer style arrays. */
export function buildReplayRunnerHostOp(params: {
  registry: CanvasSurfaceRegistry;
  wetPool: WetTilePool;
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  customPatternTiles: Map<string, HTMLCanvasElement>;
  customPatternAssets: Map<string, PatternAsset>;
  layers: HTMLCanvasElement[];
  layerCtxs: CanvasRenderingContext2D[];
  layerVisible: boolean[];
  layerOpacity: number[];
  layerBlendMode: LayerBlendMode[];
  getLogicalSize: () => { width: number; height: number };
  getInitialPaper: () => PaperId;
  getInitialColoringPageId: () => string | null;
  setActivePaper: (paperId: PaperId) => void;
  remapArtboard: (remap: RemapArtboardCommand) => void;
}): CommandRunnerHost {
  return {
    registry: params.registry,
    wetPool: params.wetPool,
    coloring: params.coloring,
    stickers: params.stickers,
    customPatternTiles: params.customPatternTiles,
    customPatternAssets: params.customPatternAssets,
    getLogicalSize: params.getLogicalSize,
    getLayerCtx: (idx) => params.layerCtxs[idx],
    getAllLayerCtxs: () => params.layerCtxs,
    getInitialPaper: params.getInitialPaper,
    getInitialColoringPageId: params.getInitialColoringPageId,
    setActivePaper: params.setActivePaper,
    setLayerStyle: (idx, style) =>
      applyLayerStyleToArrays(params.layerVisible, params.layerOpacity, params.layerBlendMode, idx, style),
    resetLayerStyles: () =>
      resetLayerStylesOp(params.layerVisible, params.layerOpacity, params.layerBlendMode),
    reorderLayer: (fromIndex, toIndex) =>
      reorderLayerOp(
        params.layers,
        params.layerCtxs,
        params.layerVisible,
        0,
        fromIndex,
        toIndex,
        params.layers.length,
        params.layerOpacity,
        params.layerBlendMode,
        params.registry
      ),
    remapArtboard: params.remapArtboard,
    clearSelectedSticker: () => undefined,
    getLayerVisibility: () => params.layerVisible,
  };
}
