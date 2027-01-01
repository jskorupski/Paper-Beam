import { getWetDabOpacity, getWetTileDabMarginPx } from '../core/brush-math';
import { WET_TILE_SIZE } from '../core/constants';
import { expandSymmetryPointInto, type SymmetryCopy } from '../core/fold-math';
import type { RegionClipMask } from '../core/region-mask';
import type { BrushEdgeMode, BrushToolId, QuantizedPoint, RainbowSubMode, SymmetryMode } from '../core/types';
import { renderBrushDab } from './brush-renderer';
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
  prevX?: number;
  prevY?: number;
}

const symCopyScratch: SymmetryCopy[] = [];
const tileEntryScratch: StrokeTileEntry[] = [];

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

  for (let ci = 0; ci < copyCount; ci++) {
    const copy = symCopyScratch[ci];
    const copyDab: DabSample = {
      ...params.dab,
      x: copy.x,
      y: copy.y,
      a: params.dab.a + copy.angleDeltaRad,
    };
    // Decorrelate deterministic PRNG textures across mirrored arms without losing replay determinism.
    const copySeed =
      copy.copyIndex === 0 ? params.seed : (params.seed ^ Math.imul(copy.copyIndex, 0x9e3779b9)) >>> 0;
    const prevCopy = params.prevCopies?.get(copy.copyIndex);
    const copyPrevX = prevCopy ? prevCopy.x : copy.copyIndex === 0 ? params.prevX : undefined;
    const copyPrevY = prevCopy ? prevCopy.y : copy.copyIndex === 0 ? params.prevY : undefined;

    if (params.isWet) {
      const touchedCount = params.wetPool.touchBoundsInto(
        params.poolStrokeId,
        copyDab.x - margin,
        copyDab.y - margin,
        copyDab.x + margin,
        copyDab.y + margin,
        params.logicalWidth,
        params.logicalHeight,
        tileEntryScratch
      );
      for (let ti = 0; ti < touchedCount; ti++) {
        const entry = tileEntryScratch[ti];
        entry.version += 1;
        renderBrushDab(
          entry.tile.ctx,
          copyDab,
          {
            tool: params.tool,
            subMode: params.subMode,
            color: params.color,
            sizePx: params.sizePx,
            opacity: getWetDabOpacity(params.tool, params.opacity),
            brushEdge: params.brushEdge,
            slotIndex: params.slotIndex,
            strokeSeed: copySeed,
            dabIndex: params.dabIndex,
            prevX: copyPrevX,
            prevY: copyPrevY,
            patternTile: params.patternTile,
            eraseAsMask: params.tool === 'eraser',
            sourceLayerCtx: params.tool === 'smudge' ? params.layerCtx : undefined,
            clipMask: params.tool === 'smudge' ? params.clipMask : undefined,
            wetTileLookup:
              params.tool === 'smudge'
                ? (tx, ty) => params.wetPool.getStrokeTile(params.poolStrokeId, tx, ty)?.tile.canvas ?? null
                : undefined,
            smudgeRunId: params.smudgeRunId,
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
        brushEdge: params.brushEdge,
        slotIndex: params.slotIndex,
        strokeSeed: copySeed,
        dabIndex: params.dabIndex,
        prevX: copyPrevX,
        prevY: copyPrevY,
        patternTile: params.patternTile,
        clipMask: params.tool === 'smudge' ? params.clipMask : undefined,
        smudgeRunId: params.smudgeRunId,
      });
    }

    updatePrevCopy(params.prevCopies, copy.copyIndex, copy.x, copy.y);
  }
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
    for (let i = 0; i < dabs.length; i++) {
      const dab = dabs[i];
      stampStrokeDab({ ...params, dabIndex: params.startDabIndex + i, dab, prevX, prevY });
      prevX = dab.x;
      prevY = dab.y;
    }
    return;
  }

  // Group wet dabs per tile so each tile canvas FBO stays bound across all symmetry arms & dabs
  const margin = getWetTileDabMarginPx(params.tool, params.sizePx);
  const tileQueues = new Map<StrokeTileEntry, QueuedWetDab[]>();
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
      const copyDab: DabSample = { ...dab, x: copy.x, y: copy.y, a: dab.a + copy.angleDeltaRad };
      const copySeed =
        copy.copyIndex === 0 ? params.seed : (params.seed ^ Math.imul(copy.copyIndex, 0x9e3779b9)) >>> 0;
      const prevCopy = params.prevCopies.get(copy.copyIndex);
      const copyPrevX = prevCopy ? prevCopy.x : copy.copyIndex === 0 ? prevX : undefined;
      const copyPrevY = prevCopy ? prevCopy.y : copy.copyIndex === 0 ? prevY : undefined;

      const touchedCount = params.wetPool.touchBoundsInto(
        params.poolStrokeId,
        copyDab.x - margin,
        copyDab.y - margin,
        copyDab.x + margin,
        copyDab.y + margin,
        params.logicalWidth,
        params.logicalHeight,
        tileEntryScratch
      );
      const item: QueuedWetDab = {
        dab: copyDab,
        seed: copySeed,
        dabIndex: dabIdx,
        prevX: copyPrevX,
        prevY: copyPrevY,
      };
      for (let ti = 0; ti < touchedCount; ti++) {
        const entry = tileEntryScratch[ti];
        let q = tileQueues.get(entry);
        if (!q) {
          q = [];
          tileQueues.set(entry, q);
        }
        q.push(item);
      }
      updatePrevCopy(params.prevCopies, copy.copyIndex, copy.x, copy.y);
    }
    prevX = dab.x;
    prevY = dab.y;
  }

  for (const [entry, queue] of tileQueues) {
    entry.version += 1;
    const originX = entry.tx * WET_TILE_SIZE;
    const originY = entry.ty * WET_TILE_SIZE;
    const tileCtx = entry.tile.ctx;
    for (let qi = 0; qi < queue.length; qi++) {
      const item = queue[qi];
      renderBrushDab(
        tileCtx,
        item.dab,
        {
          tool: params.tool,
          subMode: params.subMode,
          color: params.color,
          sizePx: params.sizePx,
          opacity: getWetDabOpacity(params.tool, params.opacity),
          brushEdge: params.brushEdge,
          slotIndex: params.slotIndex,
          strokeSeed: item.seed,
          dabIndex: item.dabIndex,
          prevX: item.prevX,
          prevY: item.prevY,
          patternTile: params.patternTile,
          eraseAsMask: params.tool === 'eraser',
        },
        originX,
        originY
      );
    }
  }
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
