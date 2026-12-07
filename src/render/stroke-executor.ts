import {
  BRUSH_SPECS,
  getDabStepPx,
  getMarkerGlazePasses,
  getWetCommitAlpha,
  getWetCompositeOp,
} from '../core/brush-math';
import { ARTBOARD_LANDSCAPE, WET_TILE_SIZE } from '../core/constants';
import { expandSymmetryPoint } from '../core/fold-math';
import { sampleSegmentDabs, sampleSplineDabs } from '../core/spline';
import type { BrushToolId, QuantizedPoint, RainbowSubMode, StrokeCommand, SymmetryMode } from '../core/types';
import { renderBrushDab } from './brush-renderer';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController, RegionClipMask } from './coloring-layer-controller';
import { acquireWatercolorTailTile, compositeWatercolorTiles } from './watercolor-compositor';
import { maskTileCtxWithClip, type StrokeTileEntry, type WetTilePool } from './wet-tile-pool';

export interface ActiveStrokeState {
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
  seed: number;
  symmetry: SymmetryMode;
  symmetryCenter: { x: number; y: number };
  points: QuantizedPoint[];
  committedSegIdx: number;
  carry: number;
  arcDist: number;
  dabIndex: number;
  prevX?: number;
  prevY?: number;
  prevCopies?: Map<number, { x: number; y: number }>;
  isWet: boolean;
  eraseAllLayers?: boolean;
  lockedRegionId: number;
  clipMask: RegionClipMask | null;
}

export interface DabSample {
  x: number;
  y: number;
  p: number;
  t: number;
  a: number;
  arcDist: number;
  velocityPxPerMs: number;
}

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
  seed: number;
  symmetry: SymmetryMode;
  logicalWidth: number;
  logicalHeight: number;
  pt: QuantizedPoint;
  eraseAllLayers?: boolean;
  activeStrokes: Map<number, ActiveStrokeState>;
  coloring: ColoringLayerController;
  registry: CanvasSurfaceRegistry;
  wetPool: WetTilePool;
  layerCtx?: CanvasRenderingContext2D;
}): ActiveStrokeState {
  const isEraser = params.tool === 'eraser';
  let lockedRegionId = 0;
  let clipMask: RegionClipMask | null = null;
  if (!isEraser) {
    const pinnedRegions = new Set<number>();
    for (const active of params.activeStrokes.values()) {
      if (active.lockedRegionId > 0) pinnedRegions.add(active.lockedRegionId);
    }
    const locked = params.coloring.getLockedStrokeRegion(
      params.pt.x,
      params.pt.y,
      params.registry,
      pinnedRegions
    );
    lockedRegionId = locked.lockedRegionId;
    clipMask = locked.clipMask;
  }
  const useWet = BRUSH_SPECS[params.tool].isWetComposite || lockedRegionId > 0;
  if (useWet) params.wetPool.beginStroke(params.pointerId);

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
    seed: params.seed,
    symmetry: isEraser ? 'none' : params.symmetry,
    symmetryCenter: {
      x: Math.round(params.logicalWidth * 0.5),
      y: Math.round(params.logicalHeight * 0.5),
    },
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
    clipMask,
  };
  params.activeStrokes.set(params.pointerId, stroke);
  if (params.layerCtx) {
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

export function buildStrokeCommandFromActive(id: number, stroke: ActiveStrokeState): StrokeCommand {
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
    symmetry: stroke.symmetry,
    symmetryCenter: stroke.symmetryCenter,
    lockedRegionId: stroke.lockedRegionId > 0 ? stroke.lockedRegionId : undefined,
    slotIndex: stroke.slotIndex,
    seed: stroke.seed,
    eraseAllLayers: stroke.eraseAllLayers,
    points: stroke.points,
  };
}

export { getMarkerGlazePasses, getWetCommitAlpha, getWetCompositeOp };

function commitWetToolStroke(params: {
  wetPool: WetTilePool;
  pointerId: number;
  tool: BrushToolId;
  color: string;
  opacity: number;
  targetCtx: CanvasRenderingContext2D;
  allLayerCtxs?: readonly CanvasRenderingContext2D[];
  clipMask: RegionClipMask | null;
}): void {
  const { wetPool, pointerId, tool, color, opacity, targetCtx, allLayerCtxs, clipMask } = params;
  if (tool === 'watercolor') {
    compositeWatercolorTiles({
      tiles: wetPool.getStrokeTiles(pointerId),
      getNeighborCanvas: (tx, ty) => wetPool.getStrokeTile(pointerId, tx, ty)?.tile.canvas ?? null,
      targetCtx,
      compositeOp: getWetCompositeOp(tool, color),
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
  const targets = tool === 'eraser' && allLayerCtxs && allLayerCtxs.length > 0 ? allLayerCtxs : [targetCtx];
  const alpha = getWetCommitAlpha(tool, opacity);
  for (let i = 0; i < targets.length; i++) {
    wetPool.commitStroke(pointerId, targets[i], compositeOp, alpha, clipMask, i < targets.length - 1);
  }
}

export function commitActiveStrokeWetTiles(params: {
  stroke: ActiveStrokeState;
  pointerId: number;
  layerCtxs: readonly CanvasRenderingContext2D[];
  wetPool: WetTilePool;
}): void {
  const { stroke, pointerId, layerCtxs, wetPool } = params;
  if (!stroke.isWet) return;
  const layerCtx = layerCtxs[stroke.layerIndex];
  if (!layerCtx) return;
  commitWetToolStroke({
    wetPool,
    pointerId,
    tool: stroke.tool,
    color: stroke.color,
    opacity: stroke.opacity,
    targetCtx: layerCtx,
    allLayerCtxs: stroke.eraseAllLayers ? layerCtxs : undefined,
    clipMask: stroke.clipMask,
  });
}

export function stampStrokeDab(params: {
  layerCtx: CanvasRenderingContext2D;
  wetPool: WetTilePool;
  poolStrokeId: number;
  tool: BrushToolId;
  subMode: RainbowSubMode;
  color: string;
  patternTile?: HTMLCanvasElement | null;
  sizePx: number;
  opacity: number;
  slotIndex: number;
  seed: number;
  dabIndex: number;
  dab: DabSample;
  prevX?: number;
  prevY?: number;
  prevCopies?: Map<number, { x: number; y: number }>;
  isWet: boolean;
  hasClipMask: boolean;
  logicalWidth: number;
  logicalHeight: number;
  symmetry?: SymmetryMode;
  symmetryCenter?: { x: number; y: number };
}): void {
  const sym = params.symmetry ?? 'none';
  const cx = params.symmetryCenter?.x ?? params.logicalWidth * 0.5;
  const cy = params.symmetryCenter?.y ?? params.logicalHeight * 0.5;
  const copies = expandSymmetryPoint(params.dab.x, params.dab.y, cx, cy, sym, params.dab.arcDist);

  for (const copy of copies) {
    const copyDab: DabSample = {
      ...params.dab,
      x: copy.x,
      y: copy.y,
      a: params.dab.a + copy.angleDeltaRad,
    };
    const copySeed =
      copy.copyIndex === 0 ? params.seed : (params.seed ^ Math.imul(copy.copyIndex, 0x9e3779b9)) >>> 0;
    const prevCopy = params.prevCopies?.get(copy.copyIndex);
    const copyPrevX = prevCopy ? prevCopy.x : copy.copyIndex === 0 ? params.prevX : undefined;
    const copyPrevY = prevCopy ? prevCopy.y : copy.copyIndex === 0 ? params.prevY : undefined;

    if (params.isWet) {
      const margin = Math.ceil(params.sizePx * 1.15) + 6;
      const entries = params.wetPool.touchBounds(
        params.poolStrokeId,
        copyDab.x - margin,
        copyDab.y - margin,
        copyDab.x + margin,
        copyDab.y + margin,
        params.logicalWidth,
        params.logicalHeight
      );
      for (const entry of entries) {
        renderBrushDab(
          entry.tile.ctx,
          copyDab,
          {
            tool: params.tool,
            subMode: params.subMode,
            color: params.color,
            sizePx: params.sizePx,
            opacity: params.opacity,
            slotIndex: params.slotIndex,
            strokeSeed: copySeed,
            dabIndex: params.dabIndex,
            prevX: copyPrevX,
            prevY: copyPrevY,
            patternTile: params.patternTile,
            eraseAsMask: params.tool === 'eraser',
            sourceLayerCtx: params.tool === 'smudge' ? params.layerCtx : undefined,
          },
          entry.tx * WET_TILE_SIZE,
          entry.ty * WET_TILE_SIZE
        );
      }
    } else {
      renderBrushDab(params.layerCtx, copyDab, {
        tool: params.tool,
        subMode: params.subMode,
        color: params.color,
        sizePx: params.sizePx,
        opacity: params.opacity,
        slotIndex: params.slotIndex,
        strokeSeed: copySeed,
        dabIndex: params.dabIndex,
        prevX: copyPrevX,
        prevY: copyPrevY,
        patternTile: params.patternTile,
      });
    }

    params.prevCopies?.set(copy.copyIndex, { x: copy.x, y: copy.y });
  }
}

export function stampActiveStrokeDab(
  stroke: ActiveStrokeState,
  dab: DabSample,
  layerCtx: CanvasRenderingContext2D | undefined,
  wetPool: WetTilePool,
  logicalWidth: number,
  logicalHeight: number
): void {
  if (!layerCtx) return;
  if (!stroke.prevCopies) {
    stroke.prevCopies = new Map();
  }
  stampStrokeDab({
    layerCtx,
    wetPool,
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
    prevCopies: stroke.prevCopies,
    isWet: stroke.isWet,
    hasClipMask: stroke.clipMask !== null,
    logicalWidth,
    logicalHeight,
    symmetry: stroke.symmetry,
    symmetryCenter: stroke.symmetryCenter,
  });
  stroke.prevX = dab.x;
  stroke.prevY = dab.y;
  stroke.dabIndex += 1;
}

export function advanceActiveStrokeSegments(
  stroke: ActiveStrokeState,
  flushFinal: boolean,
  layerCtx: CanvasRenderingContext2D | undefined,
  wetPool: WetTilePool,
  logicalWidth: number,
  logicalHeight: number
): void {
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
      stampActiveStrokeDab(stroke, dab, layerCtx, wetPool, logicalWidth, logicalHeight);
    }
    stroke.carry = seg.nextCarry;
    stroke.arcDist = seg.nextArcDist;
    stroke.committedSegIdx += 1;
  }
}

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
  const spec = BRUSH_SPECS[cmd.tool];
  const step = getDabStepPx(cmd.tool, cmd.size);
  const dabs = sampleSplineDabs(cmd.points, step);
  const clipMask =
    cmd.lockedRegionId && cmd.tool !== 'eraser'
      ? coloring.getOrBuildRegionClipMask(cmd.lockedRegionId, registry)
      : null;
  const useWet = spec.isWetComposite || clipMask !== null;
  const tempId = -1000 - cmd.id;
  const prevCopies = new Map<number, { x: number; y: number }>();

  if (useWet) {
    wetPool.beginStroke(tempId);
  }
  for (let i = 0; i < dabs.length; i++) {
    const prev = i > 0 ? dabs[i - 1] : dabs[0];
    stampStrokeDab({
      layerCtx: targetCtx,
      wetPool,
      poolStrokeId: tempId,
      tool: cmd.tool,
      subMode: cmd.subMode ?? 'rainbow',
      color: cmd.color,
      patternTile,
      sizePx: cmd.size,
      opacity: cmd.opacity,
      slotIndex: cmd.slotIndex,
      seed: cmd.seed,
      dabIndex: i,
      dab: dabs[i],
      prevX: prev?.x,
      prevY: prev?.y,
      prevCopies,
      isWet: useWet,
      hasClipMask: clipMask !== null,
      logicalWidth,
      logicalHeight,
      symmetry: cmd.tool === 'eraser' ? 'none' : cmd.symmetry,
      symmetryCenter: cmd.symmetryCenter,
    });
  }
  if (useWet) {
    commitWetToolStroke({
      wetPool,
      pointerId: tempId,
      tool: cmd.tool,
      color: cmd.color,
      opacity: cmd.opacity,
      targetCtx,
      allLayerCtxs: cmd.eraseAllLayers ? allLayerCtxs : undefined,
      clipMask,
    });
  }
}

function collectPendingTailDabs(stroke: ActiveStrokeState): DabSample[] {
  const pts = stroke.points;
  if (pts.length < 2 || stroke.committedSegIdx >= pts.length - 1 || stroke.tool === 'smudge') {
    return [];
  }
  const step = getDabStepPx(stroke.tool, stroke.sizePx);
  let carry = stroke.carry;
  let arcDist = stroke.arcDist;
  const out: DabSample[] = [];
  for (let i = stroke.committedSegIdx; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const seg = sampleSegmentDabs(p0, p1, p2, p3, step, carry, arcDist);
    for (const dab of seg.dabs) out.push(dab);
    carry = seg.nextCarry;
    arcDist = seg.nextArcDist;
  }
  return out;
}

export function renderLiveStrokePreview(params: {
  ctx: CanvasRenderingContext2D;
  stroke: ActiveStrokeState;
  wetPool: WetTilePool;
  previewClipTileCtx: CanvasRenderingContext2D | null;
  previewClipTileCanvas: HTMLCanvasElement | null;
  logicalWidth?: number;
  logicalHeight?: number;
  clipBounds?: { minX: number; minY: number; maxX: number; maxY: number } | null;
}): void {
  const { ctx, stroke, wetPool, previewClipTileCtx, previewClipTileCanvas, clipBounds } = params;
  const logicalW = params.logicalWidth ?? ARTBOARD_LANDSCAPE.width;
  const logicalH = params.logicalHeight ?? ARTBOARD_LANDSCAPE.height;
  const tailDabs = collectPendingTailDabs(stroke);

  if (stroke.isWet) {
    const committedByKey = wetPool.getStrokeTileMap(stroke.pointerId);
    const clipTx0 = clipBounds ? Math.floor(clipBounds.minX / WET_TILE_SIZE) : 0;
    const clipTy0 = clipBounds ? Math.floor(clipBounds.minY / WET_TILE_SIZE) : 0;
    const clipTx1 = clipBounds ? Math.floor(clipBounds.maxX / WET_TILE_SIZE) : 0x7fff;
    const clipTy1 = clipBounds ? Math.floor(clipBounds.maxY / WET_TILE_SIZE) : 0x7fff;

    const tailByTile = new Map<
      string,
      {
        tx: number;
        ty: number;
        items: Array<{
          dab: DabSample;
          seed: number;
          dabIndex: number;
          prevX?: number;
          prevY?: number;
        }>;
      }
    >();
    const livePrevCopies = new Map<number, { x: number; y: number }>();
    if (stroke.prevCopies) {
      for (const [k, v] of stroke.prevCopies) livePrevCopies.set(k, v);
    }
    if (tailDabs.length > 0 && previewClipTileCtx && previewClipTileCanvas) {
      const margin = Math.ceil(stroke.sizePx * 1.15) + 6;
      const maxTx = Math.floor((logicalW - 1) / WET_TILE_SIZE);
      const maxTy = Math.floor((logicalH - 1) / WET_TILE_SIZE);
      for (let i = 0; i < tailDabs.length; i++) {
        const dab = tailDabs[i];
        const dabIdx = stroke.dabIndex + i;
        const rawPrevX = i > 0 ? tailDabs[i - 1].x : stroke.prevX;
        const rawPrevY = i > 0 ? tailDabs[i - 1].y : stroke.prevY;
        const copies = expandSymmetryPoint(
          dab.x,
          dab.y,
          stroke.symmetryCenter.x,
          stroke.symmetryCenter.y,
          stroke.symmetry,
          dab.arcDist
        );
        for (const copy of copies) {
          const copyDab: DabSample = { ...dab, x: copy.x, y: copy.y, a: dab.a + copy.angleDeltaRad };
          const copySeed =
            copy.copyIndex === 0 ? stroke.seed : (stroke.seed ^ Math.imul(copy.copyIndex, 0x9e3779b9)) >>> 0;
          const prevCopy = livePrevCopies.get(copy.copyIndex);
          const copyPrevX = prevCopy ? prevCopy.x : copy.copyIndex === 0 ? rawPrevX : undefined;
          const copyPrevY = prevCopy ? prevCopy.y : copy.copyIndex === 0 ? rawPrevY : undefined;
          const tx0 = Math.max(0, Math.floor((copyDab.x - margin) / WET_TILE_SIZE));
          const ty0 = Math.max(0, Math.floor((copyDab.y - margin) / WET_TILE_SIZE));
          const tx1 = Math.min(maxTx, Math.floor((copyDab.x + margin) / WET_TILE_SIZE));
          const ty1 = Math.min(maxTy, Math.floor((copyDab.y + margin) / WET_TILE_SIZE));
          for (let ty = ty0; ty <= ty1; ty++) {
            for (let tx = tx0; tx <= tx1; tx++) {
              const key = `${tx}:${ty}`;
              let bucket = tailByTile.get(key);
              if (!bucket) {
                bucket = { tx, ty, items: [] };
                tailByTile.set(key, bucket);
              }
              bucket.items.push({
                dab: copyDab,
                seed: copySeed,
                dabIndex: dabIdx,
                prevX: copyPrevX,
                prevY: copyPrevY,
              });
            }
          }
          livePrevCopies.set(copy.copyIndex, { x: copy.x, y: copy.y });
        }
      }
    }

    const wetOp = getWetCompositeOp(stroke.tool, stroke.color);
    if (stroke.tool === 'watercolor') {
      const clonedTailTiles = new Map<string, HTMLCanvasElement>();
      const allEntries: StrokeTileEntry[] = [];
      const wcTx0 = clipTx0 - 1;
      const wcTy0 = clipTy0 - 1;
      const wcTx1 = clipTx1 + 1;
      const wcTy1 = clipTy1 + 1;
      if (committedByKey) {
        for (const [key, entry] of committedByKey.entries()) {
          if (tailByTile.has(key)) continue;
          if (entry.tx < wcTx0 || entry.tx > wcTx1 || entry.ty < wcTy0 || entry.ty > wcTy1) continue;
          allEntries.push(entry);
        }
      }
      let pooledIdx = 0;
      for (const [key, bucket] of tailByTile.entries()) {
        if (bucket.tx < wcTx0 || bucket.tx > wcTx1 || bucket.ty < wcTy0 || bucket.ty > wcTy1) continue;
        const slot = acquireWatercolorTailTile(pooledIdx++);
        if (!slot) continue;
        const committed = committedByKey?.get(key);
        if (committed) slot.ctx.drawImage(committed.tile.canvas, 0, 0);
        const originX = bucket.tx * WET_TILE_SIZE;
        const originY = bucket.ty * WET_TILE_SIZE;
        for (const item of bucket.items) {
          renderBrushDab(
            slot.ctx,
            item.dab,
            {
              tool: stroke.tool,
              subMode: stroke.subMode,
              color: stroke.color,
              sizePx: stroke.sizePx,
              opacity: stroke.opacity,
              slotIndex: stroke.slotIndex,
              strokeSeed: item.seed,
              dabIndex: item.dabIndex,
              prevX: item.prevX,
              prevY: item.prevY,
              patternTile: stroke.patternTile,
            },
            originX,
            originY
          );
        }
        clonedTailTiles.set(key, slot.canvas);
        allEntries.push({ tx: bucket.tx, ty: bucket.ty, tile: { canvas: slot.canvas, ctx: slot.ctx } });
      }
      compositeWatercolorTiles({
        tiles: allEntries,
        getNeighborCanvas: (tx, ty) => {
          const k = `${tx}:${ty}`;
          return clonedTailTiles.get(k) ?? committedByKey?.get(k)?.tile.canvas ?? null;
        },
        targetCtx: ctx,
        compositeOp: wetOp,
        opacity: stroke.opacity,
        clipMask: stroke.clipMask,
      });
      return;
    }

    const passes =
      stroke.tool === 'marker'
        ? getMarkerGlazePasses(stroke.color, stroke.opacity)
        : [{ op: wetOp, alpha: getWetCommitAlpha(stroke.tool, stroke.opacity) }];
    const drawWithPasses = (srcCanvas: HTMLCanvasElement, dx: number, dy: number) => {
      for (const pass of passes) {
        ctx.globalCompositeOperation = pass.op;
        ctx.globalAlpha = pass.alpha;
        ctx.drawImage(srcCanvas, dx, dy);
      }
    };

    ctx.save();

    if (committedByKey) {
      for (const [key, entry] of committedByKey.entries()) {
        if (tailByTile.has(key)) continue;
        if (entry.tx < clipTx0 || entry.tx > clipTx1 || entry.ty < clipTy0 || entry.ty > clipTy1) continue;
        if (stroke.clipMask && previewClipTileCtx && previewClipTileCanvas) {
          previewClipTileCtx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
          previewClipTileCtx.globalCompositeOperation = 'source-over';
          previewClipTileCtx.globalAlpha = 1;
          previewClipTileCtx.drawImage(entry.tile.canvas, 0, 0);
          if (maskTileCtxWithClip(previewClipTileCtx, entry.tx, entry.ty, stroke.clipMask)) {
            drawWithPasses(previewClipTileCanvas, entry.tx * WET_TILE_SIZE, entry.ty * WET_TILE_SIZE);
          }
        } else {
          drawWithPasses(entry.tile.canvas, entry.tx * WET_TILE_SIZE, entry.ty * WET_TILE_SIZE);
        }
      }
    }

    if (previewClipTileCtx && previewClipTileCanvas) {
      for (const [key, bucket] of tailByTile.entries()) {
        if (bucket.tx < clipTx0 || bucket.tx > clipTx1 || bucket.ty < clipTy0 || bucket.ty > clipTy1)
          continue;
        previewClipTileCtx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
        previewClipTileCtx.globalCompositeOperation = 'source-over';
        previewClipTileCtx.globalAlpha = 1;
        const committed = committedByKey?.get(key);
        if (committed) {
          previewClipTileCtx.drawImage(committed.tile.canvas, 0, 0);
        }
        const originX = bucket.tx * WET_TILE_SIZE;
        const originY = bucket.ty * WET_TILE_SIZE;
        for (const item of bucket.items) {
          renderBrushDab(
            previewClipTileCtx,
            item.dab,
            {
              tool: stroke.tool,
              subMode: stroke.subMode,
              color: stroke.color,
              sizePx: stroke.sizePx,
              opacity: stroke.opacity,
              slotIndex: stroke.slotIndex,
              strokeSeed: item.seed,
              dabIndex: item.dabIndex,
              prevX: item.prevX,
              prevY: item.prevY,
              patternTile: stroke.patternTile,
              eraseAsMask: stroke.tool === 'eraser',
            },
            originX,
            originY
          );
        }
        if (
          !stroke.clipMask ||
          maskTileCtxWithClip(previewClipTileCtx, bucket.tx, bucket.ty, stroke.clipMask)
        ) {
          drawWithPasses(previewClipTileCanvas, originX, originY);
        }
      }
    }

    ctx.restore();
    return;
  }

  if (tailDabs.length > 0) {
    ctx.save();
    ctx.globalCompositeOperation = getWetCompositeOp(stroke.tool, stroke.color);
    ctx.globalAlpha = 1;
    const dryPrevCopies = new Map<number, { x: number; y: number }>();
    if (stroke.prevCopies) {
      for (const [k, v] of stroke.prevCopies) dryPrevCopies.set(k, v);
    }
    for (let i = 0; i < tailDabs.length; i++) {
      const dab = tailDabs[i];
      const dabIdx = stroke.dabIndex + i;
      const rawPrevX = i > 0 ? tailDabs[i - 1].x : stroke.prevX;
      const rawPrevY = i > 0 ? tailDabs[i - 1].y : stroke.prevY;
      const copies = expandSymmetryPoint(
        dab.x,
        dab.y,
        stroke.symmetryCenter.x,
        stroke.symmetryCenter.y,
        stroke.symmetry,
        dab.arcDist
      );
      for (const copy of copies) {
        const copyDab: DabSample = { ...dab, x: copy.x, y: copy.y, a: dab.a + copy.angleDeltaRad };
        const copySeed =
          copy.copyIndex === 0 ? stroke.seed : (stroke.seed ^ Math.imul(copy.copyIndex, 0x9e3779b9)) >>> 0;
        const prevCopy = dryPrevCopies.get(copy.copyIndex);
        renderBrushDab(ctx, copyDab, {
          tool: stroke.tool,
          subMode: stroke.subMode,
          color: stroke.color,
          sizePx: stroke.sizePx,
          opacity: stroke.opacity,
          slotIndex: stroke.slotIndex,
          strokeSeed: copySeed,
          dabIndex: dabIdx,
          prevX: prevCopy ? prevCopy.x : copy.copyIndex === 0 ? rawPrevX : undefined,
          prevY: prevCopy ? prevCopy.y : copy.copyIndex === 0 ? rawPrevY : undefined,
          patternTile: stroke.patternTile,
        });
        dryPrevCopies.set(copy.copyIndex, { x: copy.x, y: copy.y });
      }
    }
    ctx.restore();
  }
}
