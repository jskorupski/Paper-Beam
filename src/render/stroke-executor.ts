import { BRUSH_SPECS, getDabStepPx } from '../core/brush-math';
import { ARTBOARD_LANDSCAPE, WET_TILE_SIZE } from '../core/constants';
import { expandSymmetryPoint } from '../core/fold-math';
import { sampleSegmentDabs, sampleSplineDabs } from '../core/spline';
import type { BrushToolId, QuantizedPoint, RainbowSubMode, StrokeCommand, SymmetryMode } from '../core/types';
import { renderBrushDab } from './brush-renderer';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController, RegionClipMask } from './coloring-layer-controller';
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

export function getWetCompositeOp(tool: BrushToolId): GlobalCompositeOperation {
  if (tool === 'eraser') return 'destination-out';
  return 'source-over';
}

export function getWetCommitAlpha(tool: BrushToolId, opacity: number): number {
  const spec = BRUSH_SPECS[tool];
  return spec.isWetComposite ? spec.defaultAlpha * opacity : 1;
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
  const targets =
    stroke.tool === 'eraser' && stroke.eraseAllLayers && layerCtxs.length > 0 ? layerCtxs : [layerCtx];
  const compositeOp = getWetCompositeOp(stroke.tool);
  const alpha = getWetCommitAlpha(stroke.tool, stroke.opacity);
  for (let i = 0; i < targets.length; i++) {
    wetPool.commitStroke(pointerId, targets[i], compositeOp, alpha, stroke.clipMask, i < targets.length - 1);
  }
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
      const margin = params.sizePx * 1.5;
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
    const targets =
      cmd.tool === 'eraser' && cmd.eraseAllLayers && allLayerCtxs && allLayerCtxs.length > 0
        ? allLayerCtxs
        : [targetCtx];
    for (let t = 0; t < targets.length; t++) {
      wetPool.commitStroke(
        tempId,
        targets[t],
        getWetCompositeOp(cmd.tool),
        getWetCommitAlpha(cmd.tool, cmd.opacity),
        clipMask,
        t < targets.length - 1
      );
    }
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
}): void {
  const { ctx, stroke, wetPool, previewClipTileCtx, previewClipTileCanvas } = params;
  const logicalW = params.logicalWidth ?? ARTBOARD_LANDSCAPE.width;
  const logicalH = params.logicalHeight ?? ARTBOARD_LANDSCAPE.height;
  const tailDabs = collectPendingTailDabs(stroke);

  if (stroke.isWet) {
    const committedByKey = new Map<string, StrokeTileEntry>();
    for (const entry of wetPool.getStrokeTiles(stroke.pointerId)) {
      committedByKey.set(`${entry.tx}:${entry.ty}`, entry);
    }

    const tailByTile = new Map<
      string,
      { tx: number; ty: number; items: Array<{ dab: DabSample; seed: number; dabIndex: number }> }
    >();
    if (tailDabs.length > 0 && previewClipTileCtx && previewClipTileCanvas) {
      const margin = stroke.sizePx * 1.5;
      const maxTx = Math.floor((logicalW - 1) / WET_TILE_SIZE);
      const maxTy = Math.floor((logicalH - 1) / WET_TILE_SIZE);
      for (let i = 0; i < tailDabs.length; i++) {
        const dab = tailDabs[i];
        const dabIdx = stroke.dabIndex + i;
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
              bucket.items.push({ dab: copyDab, seed: copySeed, dabIndex: dabIdx });
            }
          }
        }
      }
    }

    ctx.save();
    ctx.globalCompositeOperation = getWetCompositeOp(stroke.tool);
    ctx.globalAlpha = getWetCommitAlpha(stroke.tool, stroke.opacity);

    for (const [key, entry] of committedByKey.entries()) {
      if (tailByTile.has(key)) continue;
      if (stroke.clipMask && previewClipTileCtx && previewClipTileCanvas) {
        previewClipTileCtx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
        previewClipTileCtx.globalCompositeOperation = 'source-over';
        previewClipTileCtx.globalAlpha = 1;
        previewClipTileCtx.drawImage(entry.tile.canvas, 0, 0);
        if (maskTileCtxWithClip(previewClipTileCtx, entry.tx, entry.ty, stroke.clipMask)) {
          ctx.drawImage(previewClipTileCanvas, entry.tx * WET_TILE_SIZE, entry.ty * WET_TILE_SIZE);
        }
      } else {
        ctx.drawImage(entry.tile.canvas, entry.tx * WET_TILE_SIZE, entry.ty * WET_TILE_SIZE);
      }
    }

    if (previewClipTileCtx && previewClipTileCanvas) {
      for (const [key, bucket] of tailByTile.entries()) {
        previewClipTileCtx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
        previewClipTileCtx.globalCompositeOperation = 'source-over';
        previewClipTileCtx.globalAlpha = 1;
        const committed = committedByKey.get(key);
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
          ctx.drawImage(previewClipTileCanvas, originX, originY);
        }
      }
    }

    ctx.restore();
    return;
  }

  if (tailDabs.length > 0) {
    ctx.save();
    ctx.globalCompositeOperation = getWetCompositeOp(stroke.tool);
    ctx.globalAlpha = 1;
    for (let i = 0; i < tailDabs.length; i++) {
      const dab = tailDabs[i];
      const dabIdx = stroke.dabIndex + i;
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
        renderBrushDab(ctx, copyDab, {
          tool: stroke.tool,
          subMode: stroke.subMode,
          color: stroke.color,
          sizePx: stroke.sizePx,
          opacity: stroke.opacity,
          slotIndex: stroke.slotIndex,
          strokeSeed: copySeed,
          dabIndex: dabIdx,
          patternTile: stroke.patternTile,
        });
      }
    }
    ctx.restore();
  }
}
