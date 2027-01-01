import {
  getBrushDabMarginPx,
  getDabStepPx,
  getWetTileDabMarginPx,
  shouldUseWetTileComposite,
} from '../core/brush-math';
import { expandSymmetryPointInto, type SymmetryCopy } from '../core/fold-math';
import { type SampledDab, sampleSplineDabs } from '../core/spline';
import type { PatternAsset, StrokeCommand } from '../core/types';
import { nextSmudgeRunId } from './advanced-brushes';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import { resolveStrokePatternTile } from './command-runner';
import type { LogicalDirtyBounds } from './display-compositor';
import { computeReplayDurationMs } from './replay-seek-ops';
import { type ActiveStrokeState, commitActiveStrokeWetTiles, stampDabBatch } from './stroke-executor';
import { clearWatercolorStrokeCache, trimWatercolorTailTilePool } from './watercolor-compositor';
import type { WetTilePool } from './wet-tile-pool';

export {
  applyReplayResizeOp,
  buildReplayRunnerHostOp,
  captureReplayCheckpointData,
  computeReplayDurationMs,
  createReplaySvgIcon,
  getReplayMaxLayerIndex,
  MAX_RLE_CHECKPOINTS,
  REPLAY_BASE_STEP_MS,
  REPLAY_MAX_DURATION_MS,
  REPLAY_MIN_DURATION_MS,
  type ReplayCheckpointData,
  renderReplayDisplayFrameOp,
  restoreReplayStateForSeekOp,
  teardownReplaySurfacesOp,
  updateReplayDialogCanvasSizeOp,
} from './replay-seek-ops';

const REPLAY_ANIM_POINTER_ID = -9001;
const replaySymScratch: SymmetryCopy[] = [];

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

    const patternTile = resolveStrokePatternTile(
      cmd.tool,
      cmd.patternId,
      deps.customPatternTiles,
      deps.customPatternAssets
    );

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
    const coloring = this.deps.coloring;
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
      coloring.releaseUnionClipMask(this.stroke.clipMask.surfaceId, this.deps.registry);
    }
    clearWatercolorStrokeCache(REPLAY_ANIM_POINTER_ID);
    this.deps.activeStrokes.delete(REPLAY_ANIM_POINTER_ID);
    this.resetFields();
    coloring.flushPendingCrispRefresh?.();
  }

  dispose(): void {
    clearWatercolorStrokeCache(REPLAY_ANIM_POINTER_ID);
    let coloring: ColoringLayerController | null = null;
    if (this.stroke && this.deps) {
      coloring = this.deps.coloring;
      if (this.stroke.clipMask?.surfaceId) {
        coloring.releaseUnionClipMask(this.stroke.clipMask.surfaceId, this.deps.registry);
      }
      this.deps.activeStrokes.delete(REPLAY_ANIM_POINTER_ID);
      if (this.stroke.isWet) {
        this.deps.wetPool.rollbackStroke(REPLAY_ANIM_POINTER_ID);
        trimWatercolorTailTilePool();
      }
    }
    this.resetFields();
    coloring?.flushPendingCrispRefresh?.();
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
