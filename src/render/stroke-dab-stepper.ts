import { getWetDabOpacity, getWetTileDabMarginPx } from '../core/brush-math';
import { WET_TILE_SIZE } from '../core/constants';
import { expandSymmetryPointInto, resolveSymmetryDabAngle, type SymmetryCopy } from '../core/fold-math';
import type { RegionClipMask } from '../core/region-mask';
import type { BrushEdgeMode, BrushToolId, QuantizedPoint, RainbowSubMode, SymmetryMode } from '../core/types';
import { type DabRenderParams, renderBrushDab } from './brush-renderer';
import type { StrokeTileEntry, WetTilePool } from './wet-tile-pool';

/**
 * Per-pointer state tracked across an in-flight brush stroke until `pointerup` commit.
 */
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
  brushEdge?: BrushEdgeMode;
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
  lockedRegionIds?: number[];
  pendingNoSpillLock?: boolean;
  clipMask: RegionClipMask | null;
  smudgeRunId?: number;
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

interface QueuedWetDab {
  dab: DabSample;
  seed: number;
  dabIndex: number;
  sizePx?: number;
  prevX?: number;
  prevY?: number;
}

const symCopyScratch: SymmetryCopy[] = [];
const tileEntryScratch: StrokeTileEntry[] = [];
const copyDabScratch: DabSample = { x: 0, y: 0, p: 0.5, t: 0, a: 0, arcDist: 0, velocityPxPerMs: 0 };
const renderParamsScratch: DabRenderParams = {
  tool: 'crayon',
  subMode: 'rainbow',
  color: '#000000',
  sizePx: 20,
  opacity: 1,
  slotIndex: 0,
  strokeSeed: 0,
  dabIndex: 0,
};
const tileQueuesScratch = new Map<StrokeTileEntry, QueuedWetDab[]>();
const queuedWetDabArrayPool: QueuedWetDab[][] = [];

function clearDabRenderScratchRefs(): void {
  renderParamsScratch.patternTile = undefined;
  renderParamsScratch.sourceLayerCtx = undefined;
  renderParamsScratch.clipMask = undefined;
  renderParamsScratch.wetTileLookup = undefined;
}

function updatePrevCopy(
  prevCopies: Map<number, { x: number; y: number }> | undefined,
  copyIndex: number,
  x: number,
  y: number
): void {
  if (!prevCopies) return;
  const existing = prevCopies.get(copyIndex);
  if (existing) {
    existing.x = x;
    existing.y = y;
  } else {
    prevCopies.set(copyIndex, { x, y });
  }
}

/**
 * Stamps a single dab and all its symmetry reflections onto either wet tiles or the target layer.
 */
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
  brushEdge?: BrushEdgeMode;
  slotIndex: number;
  seed: number;
  dabIndex: number;
  dab: DabSample;
  prevX?: number;
  prevY?: number;
  prevCopies?: Map<number, { x: number; y: number }>;
  isWet: boolean;
  hasClipMask: boolean;
  clipMask?: RegionClipMask | null;
  smudgeRunId?: number;
  logicalWidth: number;
  logicalHeight: number;
  symmetry?: SymmetryMode;
  symmetryCenter?: { x: number; y: number };
}): void {
  const sym = params.symmetry ?? 'none';
  const cx = params.symmetryCenter?.x ?? params.logicalWidth * 0.5;
  const cy = params.symmetryCenter?.y ?? params.logicalHeight * 0.5;
  const copyCount = expandSymmetryPointInto(
    params.dab.x,
    params.dab.y,
    cx,
    cy,
    sym,
    params.dab.arcDist,
    symCopyScratch
  );
  const margin = params.isWet ? getWetTileDabMarginPx(params.tool, params.sizePx) : 0;
  const isSmudge = params.tool === 'smudge';
  const wetOpacity = params.isWet ? getWetDabOpacity(params.tool, params.opacity) : params.opacity;
  const eraseAsMask = params.tool === 'eraser';
  const wetTileLookup =
    params.isWet && isSmudge
      ? (tx: number, ty: number) =>
          params.wetPool.getStrokeTile(params.poolStrokeId, tx, ty)?.tile.canvas ?? null
      : undefined;

  renderParamsScratch.tool = params.tool;
  renderParamsScratch.subMode = params.subMode;
  renderParamsScratch.color = params.color;
  renderParamsScratch.sizePx = params.sizePx;
  renderParamsScratch.opacity = wetOpacity;
  renderParamsScratch.brushEdge = params.brushEdge;
  renderParamsScratch.slotIndex = params.slotIndex;
  renderParamsScratch.dabIndex = params.dabIndex;
  renderParamsScratch.patternTile = params.patternTile;
  renderParamsScratch.eraseAsMask = params.isWet ? eraseAsMask : undefined;
  renderParamsScratch.sourceLayerCtx = params.isWet && isSmudge ? params.layerCtx : undefined;
  renderParamsScratch.clipMask = isSmudge ? params.clipMask : undefined;
  renderParamsScratch.wetTileLookup = wetTileLookup;
  renderParamsScratch.maskOutputToClip = undefined;
  renderParamsScratch.useSmudgePreviewSlot = undefined;
  renderParamsScratch.smudgeRunId = params.smudgeRunId;

  copyDabScratch.p = params.dab.p;
  copyDabScratch.t = params.dab.t;
  copyDabScratch.arcDist = params.dab.arcDist;
  copyDabScratch.velocityPxPerMs = params.dab.velocityPxPerMs;

  for (let ci = 0; ci < copyCount; ci++) {
    const copy = symCopyScratch[ci];
    const copyScale = copy.scale ?? 1;
    const copySizePx = copyScale === 1 ? params.sizePx : Math.max(2, params.sizePx * copyScale);
    const copyMargin =
      params.isWet && copyScale !== 1 ? getWetTileDabMarginPx(params.tool, copySizePx) : margin;
    copyDabScratch.x = copy.x;
    copyDabScratch.y = copy.y;
    copyDabScratch.a = resolveSymmetryDabAngle(params.tool, params.dab.t, params.dab.a, copy);
    // Decorrelate deterministic PRNG textures across mirrored arms without losing replay determinism.
    const copySeed =
      copy.copyIndex === 0 ? params.seed : (params.seed ^ Math.imul(copy.copyIndex, 0x9e3779b9)) >>> 0;
    const prevCopy = params.prevCopies?.get(copy.copyIndex);
    renderParamsScratch.sizePx = copySizePx;
    renderParamsScratch.strokeSeed = copySeed;
    renderParamsScratch.prevX = prevCopy ? prevCopy.x : copy.copyIndex === 0 ? params.prevX : undefined;
    renderParamsScratch.prevY = prevCopy ? prevCopy.y : copy.copyIndex === 0 ? params.prevY : undefined;

    if (params.isWet) {
      const touchedCount = params.wetPool.touchBoundsInto(
        params.poolStrokeId,
        copyDabScratch.x - copyMargin,
        copyDabScratch.y - copyMargin,
        copyDabScratch.x + copyMargin,
        copyDabScratch.y + copyMargin,
        params.logicalWidth,
        params.logicalHeight,
        tileEntryScratch
      );
      for (let ti = 0; ti < touchedCount; ti++) {
        const entry = tileEntryScratch[ti];
        entry.version += 1;
        renderBrushDab(
          entry.tile.ctx,
          copyDabScratch,
          renderParamsScratch,
          entry.tx * WET_TILE_SIZE,
          entry.ty * WET_TILE_SIZE
        );
      }
    } else {
      renderBrushDab(params.layerCtx, copyDabScratch, renderParamsScratch);
    }

    updatePrevCopy(params.prevCopies, copy.copyIndex, copy.x, copy.y);
  }
  clearDabRenderScratchRefs();
}

export function stampDabBatch(params: {
  layerCtx: CanvasRenderingContext2D;
  wetPool: WetTilePool;
  poolStrokeId: number;
  tool: BrushToolId;
  subMode: RainbowSubMode;
  color: string;
  patternTile?: HTMLCanvasElement | null;
  sizePx: number;
  opacity: number;
  brushEdge?: BrushEdgeMode;
  slotIndex: number;
  seed: number;
  startDabIndex: number;
  dabs: readonly DabSample[];
  initialPrevX?: number;
  initialPrevY?: number;
  prevCopies: Map<number, { x: number; y: number }>;
  isWet: boolean;
  hasClipMask: boolean;
  clipMask?: RegionClipMask | null;
  smudgeRunId?: number;
  logicalWidth: number;
  logicalHeight: number;
  symmetry: SymmetryMode;
  symmetryCenter: { x: number; y: number };
}): void {
  const { dabs, isWet, symmetry, symmetryCenter } = params;
  if (dabs.length === 0) return;

  if (!isWet || params.tool === 'smudge' || (dabs.length === 1 && symmetry === 'none')) {
    let prevX = params.initialPrevX;
    let prevY = params.initialPrevY;
    const singleParams = {
      layerCtx: params.layerCtx,
      wetPool: params.wetPool,
      poolStrokeId: params.poolStrokeId,
      tool: params.tool,
      subMode: params.subMode,
      color: params.color,
      patternTile: params.patternTile,
      sizePx: params.sizePx,
      opacity: params.opacity,
      brushEdge: params.brushEdge,
      slotIndex: params.slotIndex,
      seed: params.seed,
      dabIndex: params.startDabIndex,
      dab: dabs[0],
      prevX,
      prevY,
      prevCopies: params.prevCopies,
      isWet: params.isWet,
      hasClipMask: params.hasClipMask,
      clipMask: params.clipMask,
      smudgeRunId: params.smudgeRunId,
      logicalWidth: params.logicalWidth,
      logicalHeight: params.logicalHeight,
      symmetry: params.symmetry,
      symmetryCenter: params.symmetryCenter,
    };
    for (let i = 0; i < dabs.length; i++) {
      const dab = dabs[i];
      singleParams.dabIndex = params.startDabIndex + i;
      singleParams.dab = dab;
      singleParams.prevX = prevX;
      singleParams.prevY = prevY;
      stampStrokeDab(singleParams);
      prevX = dab.x;
      prevY = dab.y;
    }
    return;
  }

  // Group wet dabs per tile so each tile canvas FBO stays bound across all symmetry arms & dabs
  const margin = getWetTileDabMarginPx(params.tool, params.sizePx);
  tileQueuesScratch.clear();
  let prevX = params.initialPrevX;
  let prevY = params.initialPrevY;

  for (let i = 0; i < dabs.length; i++) {
    const dab = dabs[i];
    const dabIdx = params.startDabIndex + i;
    const copyCount = expandSymmetryPointInto(
      dab.x,
      dab.y,
      symmetryCenter.x,
      symmetryCenter.y,
      symmetry,
      dab.arcDist,
      symCopyScratch
    );
    for (let ci = 0; ci < copyCount; ci++) {
      const copy = symCopyScratch[ci];
      const copyDab: DabSample = {
        x: copy.x,
        y: copy.y,
        p: dab.p,
        t: dab.t,
        a: resolveSymmetryDabAngle(params.tool, dab.t, dab.a, copy),
        arcDist: dab.arcDist,
        velocityPxPerMs: dab.velocityPxPerMs,
      };
      const copySeed =
        copy.copyIndex === 0 ? params.seed : (params.seed ^ Math.imul(copy.copyIndex, 0x9e3779b9)) >>> 0;
      const prevCopy = params.prevCopies.get(copy.copyIndex);
      const copyPrevX = prevCopy ? prevCopy.x : copy.copyIndex === 0 ? prevX : undefined;
      const copyPrevY = prevCopy ? prevCopy.y : copy.copyIndex === 0 ? prevY : undefined;

      const copyScale = copy.scale ?? 1;
      const copySizePx = copyScale === 1 ? params.sizePx : Math.max(2, params.sizePx * copyScale);
      const copyMargin = copyScale === 1 ? margin : getWetTileDabMarginPx(params.tool, copySizePx);
      const touchedCount = params.wetPool.touchBoundsInto(
        params.poolStrokeId,
        copyDab.x - copyMargin,
        copyDab.y - copyMargin,
        copyDab.x + copyMargin,
        copyDab.y + copyMargin,
        params.logicalWidth,
        params.logicalHeight,
        tileEntryScratch
      );
      const item: QueuedWetDab = {
        dab: copyDab,
        seed: copySeed,
        dabIndex: dabIdx,
        sizePx: copySizePx,
        prevX: copyPrevX,
        prevY: copyPrevY,
      };
      for (let ti = 0; ti < touchedCount; ti++) {
        const entry = tileEntryScratch[ti];
        let q = tileQueuesScratch.get(entry);
        if (!q) {
          q = queuedWetDabArrayPool.pop() ?? [];
          tileQueuesScratch.set(entry, q);
        }
        q.push(item);
      }
      updatePrevCopy(params.prevCopies, copy.copyIndex, copy.x, copy.y);
    }
    prevX = dab.x;
    prevY = dab.y;
  }

  renderParamsScratch.tool = params.tool;
  renderParamsScratch.subMode = params.subMode;
  renderParamsScratch.color = params.color;
  renderParamsScratch.sizePx = params.sizePx;
  renderParamsScratch.opacity = getWetDabOpacity(params.tool, params.opacity);
  renderParamsScratch.brushEdge = params.brushEdge;
  renderParamsScratch.slotIndex = params.slotIndex;
  renderParamsScratch.patternTile = params.patternTile;
  renderParamsScratch.eraseAsMask = params.tool === 'eraser';
  renderParamsScratch.sourceLayerCtx = undefined;
  renderParamsScratch.clipMask = undefined;
  renderParamsScratch.wetTileLookup = undefined;
  renderParamsScratch.maskOutputToClip = undefined;
  renderParamsScratch.useSmudgePreviewSlot = undefined;
  renderParamsScratch.smudgeRunId = undefined;

  for (const [entry, queue] of tileQueuesScratch) {
    entry.version += 1;
    const originX = entry.tx * WET_TILE_SIZE;
    const originY = entry.ty * WET_TILE_SIZE;
    const tileCtx = entry.tile.ctx;
    for (let qi = 0; qi < queue.length; qi++) {
      const item = queue[qi];
      renderParamsScratch.sizePx = item.sizePx ?? params.sizePx;
      renderParamsScratch.strokeSeed = item.seed;
      renderParamsScratch.dabIndex = item.dabIndex;
      renderParamsScratch.prevX = item.prevX;
      renderParamsScratch.prevY = item.prevY;
      renderBrushDab(tileCtx, item.dab, renderParamsScratch, originX, originY);
    }
    queue.length = 0;
    if (queuedWetDabArrayPool.length < 64) queuedWetDabArrayPool.push(queue);
  }
  tileQueuesScratch.clear();
  clearDabRenderScratchRefs();
}

/**
 * Stamps a live stroke dab and updates segment continuity state (`prevX`/`prevY`/`dabIndex`).
 */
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
    brushEdge: stroke.brushEdge,
    slotIndex: stroke.slotIndex,
    seed: stroke.seed,
    dabIndex: stroke.dabIndex,
    dab,
    prevX: stroke.prevX,
    prevY: stroke.prevY,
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
  stroke.prevX = dab.x;
  stroke.prevY = dab.y;
  stroke.dabIndex += 1;
}
