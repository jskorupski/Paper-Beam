import {
  getDabStepPx,
  getMarkerGlazePasses,
  getWetCommitAlpha,
  getWetCompositeOp,
  shouldUseWetTileComposite,
} from '../core/brush-math';
import { expandSymmetryPoint } from '../core/fold-math';
import type { RegionClipMask } from '../core/region-mask';
import { sampleSegmentDabs, sampleSplineDabs } from '../core/spline';
import type {
  BrushEdgeMode,
  BrushToolId,
  QuantizedPoint,
  RainbowSubMode,
  StrokeCommand,
  SymmetryMode,
} from '../core/types';
import { nextSmudgeRunId, resetSmudgeCache } from './advanced-brushes';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import {
  collectPinnedRegionsAndSymSurface,
  commitActiveStrokeWetTiles,
  commitWetToolStroke,
  resolvePendingNoSpillStrokeLock,
} from './stroke-commit';
import {
  type ActiveStrokeState,
  type DabSample,
  stampActiveStrokeDab,
  stampDabBatch,
  stampStrokeDab,
} from './stroke-dab-stepper';
import type { WetTilePool } from './wet-tile-pool';

export { renderLiveStrokePreview } from './stroke-preview';
export {
  type ActiveStrokeState,
  commitActiveStrokeWetTiles,
  type DabSample,
  getMarkerGlazePasses,
  getWetCommitAlpha,
  getWetCompositeOp,
  resolvePendingNoSpillStrokeLock,
  stampActiveStrokeDab,
  stampDabBatch,
  stampStrokeDab,
};

/**
 * Allocates live stroke tracking state, resolves Stay-Inside-Lines region locking (including multi-arm
 * Symmetry union masks and thick-ink deferred locks), and stamps the initial touchdown dab synchronously.
 */
export function createActiveStrokeState(params: {
  pointerId: number;
  slotIndex: number;
  layerIndex: number;
  tool: BrushToolId;
  subMode: RainbowSubMode;
  color: string;
  patternId?: string;
  patternTile?: HTMLCanvasElement | null;
  sizePx: number;
  opacity: number;
  brushEdge?: BrushEdgeMode;
  seed: number;
  symmetry: SymmetryMode;
  logicalWidth: number;
  logicalHeight: number;
  pt: QuantizedPoint;
  eraseAllLayers?: boolean;
  forceWet?: boolean;
  activeStrokes: Map<number, ActiveStrokeState>;
  coloring: ColoringLayerController;
  registry: CanvasSurfaceRegistry;
  wetPool: WetTilePool;
  layerCtx?: CanvasRenderingContext2D;
}): ActiveStrokeState {
  const isEraser = params.tool === 'eraser';
  const symmetryCenter = {
    x: Math.round(params.logicalWidth * 0.5),
    y: Math.round(params.logicalHeight * 0.5),
  };
  let lockedRegionId = 0;
  let lockedRegionIds: number[] | undefined;
  let clipMask: RegionClipMask | null = null;
  let pendingNoSpillLock = false;
  // Eraser cuts freely across regions and symmetry arms to prevent accidental mirrored gaps.
  if (
    !isEraser &&
    params.coloring.isStayInsideLinesEnabled() &&
    params.coloring.isLineArtVisible() &&
    params.coloring.getRegionMap() !== null
  ) {
    const touchPts =
      params.symmetry !== 'none'
        ? expandSymmetryPoint(
            params.pt.x,
            params.pt.y,
            symmetryCenter.x,
            symmetryCenter.y,
            params.symmetry,
            0
          )
        : [params.pt];
    const { pinnedRegions, symMaskSurfaceId } = collectPinnedRegionsAndSymSurface(
      params.activeStrokes,
      params.pointerId
    );
    const locked = params.coloring.getLockedStrokeRegions(
      touchPts,
      params.registry,
      pinnedRegions,
      symMaskSurfaceId
    );
    if (locked.lockedRegionId > 0 && locked.clipMask) {
      lockedRegionId = locked.lockedRegionId;
      lockedRegionIds = locked.lockedRegionIds;
      clipMask = locked.clipMask;
    } else if (touchPts.every((p) => params.coloring.getRegionAt(p.x, p.y) === 0)) {
      pendingNoSpillLock = true;
    }
  }
  const useWet =
    Boolean(params.forceWet) ||
    shouldUseWetTileComposite(params.tool, params.opacity, lockedRegionId > 0 || pendingNoSpillLock);
  if (useWet) params.wetPool.beginStroke(params.pointerId);
  let smudgeRunId: number | undefined;
  if (params.tool === 'smudge') {
    let activeSmudges = 0;
    for (const active of params.activeStrokes.values()) {
      if (active.tool === 'smudge') activeSmudges += 1;
    }
    if (activeSmudges === 0) resetSmudgeCache();
    smudgeRunId = nextSmudgeRunId();
  }

  const stroke: ActiveStrokeState = {
    pointerId: params.pointerId,
    slotIndex: params.slotIndex,
    layerIndex: params.layerIndex,
    tool: params.tool,
    subMode: params.subMode,
    color: params.color,
    patternId: params.patternId,
    patternTile: params.patternTile,
    sizePx: params.sizePx,
    opacity: params.opacity,
    brushEdge: params.brushEdge,
    seed: params.seed,
    symmetry: params.symmetry,
    symmetryCenter,
    points: [params.pt],
    committedSegIdx: 0,
    carry: 0,
    arcDist: 0,
    dabIndex: 0,
    prevX: params.pt.x,
    prevY: params.pt.y,
    prevCopies: new Map(),
    isWet: useWet,
    eraseAllLayers: isEraser && params.eraseAllLayers ? true : undefined,
    lockedRegionId,
    lockedRegionIds,
    pendingNoSpillLock: pendingNoSpillLock || undefined,
    clipMask,
    smudgeRunId,
  };
  params.activeStrokes.set(params.pointerId, stroke);
  if (params.layerCtx && !pendingNoSpillLock) {
    stampActiveStrokeDab(
      stroke,
      {
        x: params.pt.x,
        y: params.pt.y,
        p: params.pt.p,
        t: params.pt.t,
        a: params.pt.a,
        arcDist: 0,
        velocityPxPerMs: 0,
      },
      params.layerCtx,
      params.wetPool,
      params.logicalWidth,
      params.logicalHeight
    );
  }
  return stroke;
}

/**
 * Serializes an active in-memory stroke into an immutable command for history and Movie Replay.
 */
export function buildStrokeCommandFromActive(id: number, stroke: ActiveStrokeState): StrokeCommand {
  const hasLock = stroke.lockedRegionId > 0 && stroke.clipMask !== null;
  return {
    kind: 'stroke',
    id,
    layerIndex: stroke.layerIndex,
    tool: stroke.tool,
    subMode: stroke.subMode,
    color: stroke.color,
    patternId: stroke.patternId,
    size: stroke.sizePx,
    opacity: stroke.opacity,
    brushEdge: stroke.brushEdge,
    symmetry: stroke.symmetry,
    symmetryCenter: stroke.symmetryCenter,
    lockedRegionId: hasLock ? stroke.lockedRegionId : undefined,
    lockedRegionIds:
      hasLock && stroke.lockedRegionIds && stroke.lockedRegionIds.length > 1
        ? [...stroke.lockedRegionIds]
        : undefined,
    slotIndex: stroke.slotIndex,
    seed: stroke.seed,
    eraseAllLayers: stroke.eraseAllLayers,
    points: stroke.points,
  };
}

/**
 * Advances committed Catmull-Rom spline segments into batched dabs (`flushFinal` emits the last
 * lookahead segment on stroke completion).
 */
export function advanceActiveStrokeSegments(
  stroke: ActiveStrokeState,
  flushFinal: boolean,
  layerCtx: CanvasRenderingContext2D | undefined,
  wetPool: WetTilePool,
  logicalWidth: number,
  logicalHeight: number
): void {
  if (!layerCtx) return;
  if (!stroke.prevCopies) {
    stroke.prevCopies = new Map();
  }
  const pts = stroke.points;
  const step = getDabStepPx(stroke.tool, stroke.sizePx);
  const limit = flushFinal ? pts.length - 1 : Math.max(0, pts.length - 2);
  let batchDabs: DabSample[] | null = null;
  while (stroke.committedSegIdx < limit) {
    const i = stroke.committedSegIdx;
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const seg = sampleSegmentDabs(p0, p1, p2, p3, step, stroke.carry, stroke.arcDist);
    if (seg.dabs.length > 0) {
      if (!batchDabs) batchDabs = [...seg.dabs];
      else batchDabs.push(...seg.dabs);
    }
    stroke.carry = seg.nextCarry;
    stroke.arcDist = seg.nextArcDist;
    stroke.committedSegIdx += 1;
  }
  if (batchDabs && batchDabs.length > 0) {
    stampDabBatch({
      layerCtx,
      wetPool,
      poolStrokeId: stroke.pointerId,
      tool: stroke.tool,
      subMode: stroke.subMode,
      color: stroke.color,
      patternTile: stroke.patternTile,
      sizePx: stroke.sizePx,
      opacity: stroke.opacity,
      brushEdge: stroke.brushEdge,
      slotIndex: stroke.slotIndex,
      seed: stroke.seed,
      startDabIndex: stroke.dabIndex,
      dabs: batchDabs,
      initialPrevX: stroke.prevX,
      initialPrevY: stroke.prevY,
      prevCopies: stroke.prevCopies,
      isWet: stroke.isWet,
      hasClipMask: stroke.clipMask !== null,
      clipMask: stroke.clipMask,
      smudgeRunId: stroke.smudgeRunId,
      logicalWidth,
      logicalHeight,
      symmetry: stroke.symmetry,
      symmetryCenter: stroke.symmetryCenter,
    });
    const lastDab = batchDabs[batchDabs.length - 1];
    stroke.prevX = lastDab.x;
    stroke.prevY = lastDab.y;
    stroke.dabIndex += batchDabs.length;
  }
}

/**
 * Re-executes a persisted `StrokeCommand` deterministically into `targetCtx` during replay or rebuild.
 */
export function replayStrokeCommand(params: {
  cmd: StrokeCommand;
  targetCtx: CanvasRenderingContext2D;
  allLayerCtxs?: readonly CanvasRenderingContext2D[];
  wetPool: WetTilePool;
  registry: CanvasSurfaceRegistry;
  coloring: ColoringLayerController;
  logicalWidth: number;
  logicalHeight: number;
  patternTile?: HTMLCanvasElement | null;
}): void {
  const {
    cmd,
    targetCtx,
    allLayerCtxs,
    wetPool,
    registry,
    coloring,
    logicalWidth,
    logicalHeight,
    patternTile,
  } = params;
  const step = getDabStepPx(cmd.tool, cmd.size);
  const dabs = sampleSplineDabs(cmd.points, step);
  const symCenter = cmd.symmetryCenter ?? { x: logicalWidth * 0.5, y: logicalHeight * 0.5 };
  const clipMask =
    (cmd.lockedRegionId || (cmd.lockedRegionIds && cmd.lockedRegionIds.length > 0)) && cmd.tool !== 'eraser'
      ? coloring.resolveReplayRegionClipMask(
          cmd.lockedRegionId,
          cmd.points[0],
          registry,
          cmd.lockedRegionIds,
          cmd.symmetry ?? 'none',
          symCenter
        )
      : null;
  const useWet = shouldUseWetTileComposite(cmd.tool, cmd.opacity, clipMask !== null);
  const tempId = -1000 - cmd.id;
  const prevCopies = new Map<number, { x: number; y: number }>();

  try {
    if (useWet) {
      wetPool.beginStroke(tempId);
    }
    stampDabBatch({
      layerCtx: targetCtx,
      wetPool,
      poolStrokeId: tempId,
      tool: cmd.tool,
      subMode: cmd.subMode ?? 'rainbow',
      color: cmd.color,
      patternTile,
      sizePx: cmd.size,
      opacity: cmd.opacity,
      brushEdge: cmd.brushEdge,
      slotIndex: cmd.slotIndex,
      seed: cmd.seed,
      startDabIndex: 0,
      dabs,
      initialPrevX: dabs[0]?.x,
      initialPrevY: dabs[0]?.y,
      prevCopies,
      isWet: useWet,
      hasClipMask: clipMask !== null,
      clipMask,
      smudgeRunId: cmd.tool === 'smudge' ? nextSmudgeRunId() : undefined,
      logicalWidth,
      logicalHeight,
      symmetry: cmd.symmetry ?? 'none',
      symmetryCenter: symCenter,
    });
    if (useWet) {
      commitWetToolStroke({
        wetPool,
        pointerId: tempId,
        tool: cmd.tool,
        color: cmd.color,
        opacity: cmd.opacity,
        brushEdge: cmd.brushEdge,
        targetCtx,
        allLayerCtxs: cmd.eraseAllLayers ? allLayerCtxs : undefined,
        clipMask,
        patternTile,
      });
    }
  } finally {
    if (clipMask?.surfaceId) {
      coloring.releaseUnionClipMask(clipMask.surfaceId, registry);
    }
  }
}
