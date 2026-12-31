import { getMarkerGlazePasses, getWetCommitAlpha, getWetCompositeOp } from '../core/brush-math';
import type { BrushEdgeMode, BrushToolId } from '../core/types';
import type { RegionClipMask } from './coloring-layer-controller';
import { compositePatternWetTiles } from './pattern-wet-compositor';
import type { ActiveStrokeState } from './stroke-executor';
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
