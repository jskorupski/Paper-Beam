import { getMarkerGlazePasses, getWetCommitAlpha, getWetCompositeOp } from '../core/brush-math';
import { expandSymmetryPoint } from '../core/fold-math';
import type { RegionClipMask } from '../core/region-mask';
import type { BrushEdgeMode, BrushToolId, QuantizedPoint } from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import { compositePatternWetTiles } from './pattern-wet-compositor';
import { type ActiveStrokeState, stampActiveStrokeDab } from './stroke-dab-stepper';
import {
  clearWatercolorStrokeCache,
  compositeWatercolorTiles,
  trimWatercolorTailTilePool,
} from './watercolor-compositor';
import type { WetTilePool } from './wet-tile-pool';

/**
 * Commits a wet-tile stroke (`watercolor`, `pattern_brush`, `marker`, `eraser`, or translucent/masked dry)
 * onto its target paint context(s) using the exact multi-pass/glaze compositor.
 */
export function commitWetToolStroke(params: {
  wetPool: WetTilePool;
  pointerId: number;
  tool: BrushToolId;
  color: string;
  opacity: number;
  brushEdge?: BrushEdgeMode;
  targetCtx: CanvasRenderingContext2D;
  allLayerCtxs?: readonly CanvasRenderingContext2D[];
  clipMask: RegionClipMask | null;
  patternTile?: HTMLCanvasElement | null;
}): void {
  const {
    wetPool,
    pointerId,
    tool,
    color,
    opacity,
    brushEdge,
    targetCtx,
    allLayerCtxs,
    clipMask,
    patternTile,
  } = params;
  if (tool === 'watercolor') {
    compositeWatercolorTiles({
      tiles: wetPool.getStrokeTiles(pointerId),
      getNeighborCanvas: (tx, ty) => wetPool.getStrokeTile(pointerId, tx, ty)?.tile.canvas ?? null,
      targetCtx,
      compositeOp: getWetCompositeOp(tool, color),
      opacity,
      softEdge: brushEdge === 'soft',
      clipMask,
      strokeCacheId: pointerId >= 0 ? pointerId : undefined,
      getNeighborVersion: (tx, ty) => wetPool.getStrokeTile(pointerId, tx, ty)?.version ?? -1,
      populateCache: false,
    });
    if (pointerId >= 0) clearWatercolorStrokeCache(pointerId);
    wetPool.rollbackStroke(pointerId);
    return;
  }
  if (tool === 'pattern_brush') {
    compositePatternWetTiles({
      tiles: wetPool.getStrokeTiles(pointerId),
      targetCtx,
      patternTile,
      color,
      opacity,
      clipMask,
    });
    wetPool.rollbackStroke(pointerId);
    return;
  }
  if (tool === 'marker') {
    const passes = getMarkerGlazePasses(color, opacity);
    for (let pi = 0; pi < passes.length; pi++) {
      const pass = passes[pi];
      wetPool.commitStroke(
        pointerId,
        targetCtx,
        pass.op,
        pass.alpha,
        pi === 0 ? clipMask : null,
        pi < passes.length - 1
      );
    }
    return;
  }
  const compositeOp = getWetCompositeOp(tool, color);
  const targets = tool === 'eraser' && allLayerCtxs !== undefined ? allLayerCtxs : [targetCtx];
  if (targets.length === 0) {
    wetPool.rollbackStroke(pointerId);
    return;
  }
  const alpha = getWetCommitAlpha(tool, opacity);
  for (let i = 0; i < targets.length; i++) {
    wetPool.commitStroke(pointerId, targets[i], compositeOp, alpha, clipMask, i < targets.length - 1);
  }
}

/**
 * Flushes an isolated wet-tile stroke (`marker`, `watercolor`, `pattern_brush`, masked fill, or
 * `eraser`) onto its destination layer context(s) using its exact multi-pass/glaze compositor.
 */
export function commitActiveStrokeWetTiles(params: {
  stroke: ActiveStrokeState;
  pointerId: number;
  layerCtxs: readonly CanvasRenderingContext2D[];
  layerVisible?: readonly boolean[];
  wetPool: WetTilePool;
}): void {
  const { stroke, pointerId, layerCtxs, layerVisible, wetPool } = params;
  if (!stroke.isWet) return;
  const layerCtx = layerCtxs[stroke.layerIndex];
  if (!layerCtx) return;
  const visibleEraseCtxs = stroke.eraseAllLayers
    ? layerCtxs.filter((_, idx) => layerVisible?.[idx] !== false)
    : undefined;
  commitWetToolStroke({
    wetPool,
    pointerId,
    tool: stroke.tool,
    color: stroke.color,
    opacity: stroke.opacity,
    brushEdge: stroke.brushEdge,
    targetCtx: layerCtx,
    allLayerCtxs: visibleEraseCtxs,
    clipMask: stroke.clipMask,
    patternTile: stroke.patternTile,
  });
  trimWatercolorTailTilePool();
}

export function collectPinnedRegionsAndSymSurface(
  activeStrokes: ReadonlyMap<number, ActiveStrokeState>,
  pointerId: number
): { pinnedRegions: Set<number>; symMaskSurfaceId: string } {
  const pinnedRegions = new Set<number>();
  let hasPrimarySymMask = false;
  for (const active of activeStrokes.values()) {
    if (active.pointerId === pointerId) continue;
    if (active.lockedRegionId > 0) pinnedRegions.add(active.lockedRegionId);
    if (active.lockedRegionIds) {
      for (const rid of active.lockedRegionIds) {
        if (rid > 0) pinnedRegions.add(rid);
      }
    }
    if (active.clipMask?.surfaceId === 'l2-sym-mask') hasPrimarySymMask = true;
  }
  return {
    pinnedRegions,
    symMaskSurfaceId: hasPrimarySymMask ? `l2-sym-mask-${pointerId}` : 'l2-sym-mask',
  };
}

/**
 * Attempts to resolve a deferred thick-ink `No Spill` lock when an in-flight stroke enters a valid region.
 * Returns `true` when the stroke is now locked/unlocked and ready to stamp; `false` if still on thick ink.
 */
export function resolvePendingNoSpillStrokeLock(params: {
  stroke: ActiveStrokeState;
  pt: QuantizedPoint;
  activeStrokes: ReadonlyMap<number, ActiveStrokeState>;
  coloring: ColoringLayerController;
  registry: CanvasSurfaceRegistry;
  wetPool: WetTilePool;
  layerCtx: CanvasRenderingContext2D | undefined;
  logicalWidth: number;
  logicalHeight: number;
}): boolean {
  const { stroke, pt, activeStrokes, coloring, registry, wetPool, layerCtx, logicalWidth, logicalHeight } =
    params;
  if (!stroke.pendingNoSpillLock) return true;
  const touchPts =
    stroke.symmetry !== 'none'
      ? expandSymmetryPoint(pt.x, pt.y, stroke.symmetryCenter.x, stroke.symmetryCenter.y, stroke.symmetry, 0)
      : [pt];
  const { pinnedRegions, symMaskSurfaceId } = collectPinnedRegionsAndSymSurface(
    activeStrokes,
    stroke.pointerId
  );
  const locked = coloring.getLockedStrokeRegions(touchPts, registry, pinnedRegions, symMaskSurfaceId);
  if (locked.lockedRegionId > 0 && locked.clipMask) {
    stroke.lockedRegionId = locked.lockedRegionId;
    stroke.lockedRegionIds = locked.lockedRegionIds;
    stroke.clipMask = locked.clipMask;
    stroke.pendingNoSpillLock = false;
  } else if (touchPts.every((p) => coloring.getRegionAt(p.x, p.y) === 0)) {
    return false;
  } else {
    stroke.lockedRegionId = 0;
    stroke.lockedRegionIds = undefined;
    stroke.clipMask = null;
    stroke.pendingNoSpillLock = false;
  }
  stroke.points = [pt];
  stroke.committedSegIdx = 0;
  stroke.carry = 0;
  stroke.arcDist = 0;
  stroke.dabIndex = 0;
  stroke.prevX = pt.x;
  stroke.prevY = pt.y;
  stroke.prevCopies?.clear();
  if (layerCtx) {
    stampActiveStrokeDab(
      stroke,
      { x: pt.x, y: pt.y, p: pt.p, t: pt.t, a: pt.a, arcDist: 0, velocityPxPerMs: 0 },
      layerCtx,
      wetPool,
      logicalWidth,
      logicalHeight
    );
  }
  return true;
}
