import { BRUSH_SPECS, getDabStepPx } from '../core/brush-math';
import { MAX_CHECKPOINTS } from '../core/constants';
import { compressRgba32 } from '../core/rle-codec';
import { type SampledDab, sampleSplineDabs } from '../core/spline';
import type {
  LayerBlendMode,
  PaperId,
  PatternAsset,
  RleLayerCheckpoint,
  StickerInstance,
  StrokeCommand,
  StudioCommand,
} from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import { resolvePatternTileCanvas } from './command-runner';
import type { LogicalDirtyBounds } from './display-compositor';
import type { StickerLayerManager } from './sticker-layer';
import { type ActiveStrokeState, commitActiveStrokeWetTiles, stampStrokeDab } from './stroke-executor';
import type { WetTilePool } from './wet-tile-pool';

const REPLAY_ANIM_POINTER_ID = -9001;
export const MAX_RLE_CHECKPOINTS = MAX_CHECKPOINTS;
export const REPLAY_MIN_DURATION_MS = 4000;
export const REPLAY_MAX_DURATION_MS = 18000;
export const REPLAY_BASE_STEP_MS = 450;

export interface ReplayCheckpointData {
  commandCursor: number;
  paperId: PaperId;
  coloringPageId: string | null;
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
    }
  }
  return maxLayer;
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
  return {
    commandCursor: params.commandCursor,
    paperId: params.paperId,
    coloringPageId: params.coloring.getActivePageId(),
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

    const spec = BRUSH_SPECS[cmd.tool];
    const step = getDabStepPx(cmd.tool, cmd.size);
    const dabs = sampleSplineDabs(cmd.points, step);
    if (dabs.length === 0) return;

    const clipMask =
      cmd.lockedRegionId && cmd.tool !== 'eraser'
        ? deps.coloring.getOrBuildRegionClipMask(cmd.lockedRegionId, deps.registry)
        : null;
    const isWet = spec.isWetComposite || clipMask !== null;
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

    const symCenter = cmd.symmetryCenter ?? {
      x: Math.round(deps.logicalWidth * 0.5),
      y: Math.round(deps.logicalHeight * 0.5),
    };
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
      seed: cmd.seed,
      symmetry: cmd.tool === 'eraser' ? 'none' : cmd.symmetry,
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

    const trackBounds = this.stroke.symmetry === 'none' && !this.stroke.isWet;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    while (this.nextDabIdx < targetCount) {
      const i = this.nextDabIdx;
      const dab = this.dabs[i];
      const prev = i > 0 ? this.dabs[i - 1] : this.dabs[0];
      if (trackBounds) {
        if (dab.x < minX) minX = dab.x;
        if (dab.y < minY) minY = dab.y;
        if (dab.x > maxX) maxX = dab.x;
        if (dab.y > maxY) maxY = dab.y;
      }
      stampStrokeDab({
        layerCtx: targetCtx,
        wetPool: this.deps.wetPool,
        poolStrokeId: REPLAY_ANIM_POINTER_ID,
        tool: this.cmd.tool,
        subMode: this.cmd.subMode ?? 'rainbow',
        color: this.cmd.color,
        patternTile: this.stroke.patternTile,
        sizePx: this.cmd.size,
        opacity: this.cmd.opacity,
        slotIndex: this.cmd.slotIndex,
        seed: this.cmd.seed,
        dabIndex: i,
        dab,
        prevX: prev.x,
        prevY: prev.y,
        prevCopies: this.prevCopies,
        isWet: this.stroke.isWet,
        hasClipMask: this.stroke.clipMask !== null,
        logicalWidth: this.deps.logicalWidth,
        logicalHeight: this.deps.logicalHeight,
        symmetry: this.stroke.symmetry,
        symmetryCenter: this.stroke.symmetryCenter,
      });
      this.nextDabIdx += 1;
      if (!this.stroke.isWet) this.wroteDryDabs = true;
      this.stroke.dabIndex = this.nextDabIdx;
      this.stroke.prevX = dab.x;
      this.stroke.prevY = dab.y;
    }

    const pad = Math.ceil(this.cmd.size * 2.6 + 24);
    const dirtyBounds: LogicalDirtyBounds | null =
      trackBounds && Number.isFinite(minX)
        ? {
            minX: Math.max(0, Math.floor(minX - pad)),
            minY: Math.max(0, Math.floor(minY - pad)),
            maxX: Math.min(this.deps.logicalWidth, Math.ceil(maxX + pad)),
            maxY: Math.min(this.deps.logicalHeight, Math.ceil(maxY + pad)),
          }
        : null;

    if (this.nextDabIdx >= this.dabs.length) {
      const overflowMs = Math.max(0, this.elapsedMs - this.durationMs);
      this.commit();
      return { done: true, overflowMs, dirtyBounds };
    }
    return { done: false, overflowMs: 0, dirtyBounds };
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
        wetPool: this.deps.wetPool,
      });
    }
    this.deps.activeStrokes.delete(REPLAY_ANIM_POINTER_ID);
    this.resetFields();
  }

  dispose(): void {
    if (this.stroke && this.deps) {
      this.deps.activeStrokes.delete(REPLAY_ANIM_POINTER_ID);
      if (this.stroke.isWet) {
        this.deps.wetPool.rollbackStroke(REPLAY_ANIM_POINTER_ID);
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
  }
}
