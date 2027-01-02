import { getBrushDabMarginPx, getWetTileDabMarginPx } from '../core/brush-math';
import {
  expandSymmetryPointInto,
  isArcTwistSymmetryMode,
  type SymmetryCopy,
  VORTEX_MAX_DAB_SCALE,
} from '../core/fold-math';
import type { QuantizedPoint, SymmetryMode } from '../core/types';
import type { LogicalDirtyBounds } from './stack-types';
import type { ActiveStrokeState } from './stroke-dab-stepper';

/**
 * Tracks damaged logical rectangles across stroke deltas and symmetry arms so composite frames
 * clip cleanly unless coverage exceeds the full-frame threshold.
 */
export class DirtyRectTracker {
  dirtyRects: LogicalDirtyBounds[] = [];
  prevTailRects: LogicalDirtyBounds[] = [];
  fullFrameDirty = true;

  markFullDirty(): void {
    this.fullFrameDirty = true;
  }

  clearTailAndMarkFull(): void {
    this.prevTailRects = [];
    this.fullFrameDirty = true;
  }

  addDirtyBoxes(boxes: readonly LogicalDirtyBounds[], logicalWidth: number, logicalHeight: number): void {
    if (this.fullFrameDirty || boxes.length === 0) return;
    const clamped: LogicalDirtyBounds[] = [];
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      const box = expandDirtyBounds(null, b.minX, b.minY, b.maxX, b.maxY, logicalWidth, logicalHeight);
      if (box) clamped.push(box);
    }
    if (clamped.length === 0) return;
    const merged = mergeDisjointDirtyRects([...this.dirtyRects, ...clamped]);
    if (computeTotalRectArea(merged) > logicalWidth * logicalHeight * SYMMETRY_FULL_FALLBACK_RATIO) {
      this.dirtyRects = [];
      this.fullFrameDirty = true;
      return;
    }
    this.dirtyRects = merged;
  }

  onStrokeBegin(
    stroke: ActiveStrokeState | undefined,
    activeStrokeCount: number,
    symmetryMode: SymmetryMode,
    rippleCount: number,
    sizePx: number,
    pt: QuantizedPoint,
    logicalWidth: number,
    logicalHeight: number
  ): void {
    const next = trackStrokeBeginDirty({
      dirtyRects: this.dirtyRects,
      prevTailRects: this.prevTailRects,
      fullFrameDirty: this.fullFrameDirty,
      stroke,
      activeStrokeCount,
      symmetryMode,
      rippleCount,
      sizePx,
      pt,
      logicalWidth,
      logicalHeight,
    });
    this.dirtyRects = next.dirtyRects;
    this.prevTailRects = next.prevTailRects;
    this.fullFrameDirty = next.fullFrameDirty;
  }

  onStrokeExtend(
    stroke: ActiveStrokeState | undefined,
    prevLast: QuantizedPoint | null,
    newPoints: readonly QuantizedPoint[],
    activeStrokeCount: number,
    symmetryMode: SymmetryMode,
    rippleCount: number,
    logicalWidth: number,
    logicalHeight: number,
    startArcDist?: number,
    prevCommittedSegIdx?: number
  ): void {
    const next = trackStrokeExtendDirty({
      dirtyRects: this.dirtyRects,
      prevTailRects: this.prevTailRects,
      fullFrameDirty: this.fullFrameDirty,
      stroke,
      prevLast,
      newPoints,
      activeStrokeCount,
      symmetryMode,
      rippleCount,
      logicalWidth,
      logicalHeight,
      startArcDist,
      prevCommittedSegIdx,
    });
    this.dirtyRects = next.dirtyRects;
    this.prevTailRects = next.prevTailRects;
    this.fullFrameDirty = next.fullFrameDirty;
  }

  consumeCompositeRects(
    includeTransientOverlays: boolean,
    activeStrokeCount: number,
    symmetryMode: SymmetryMode,
    rippleCount: number
  ): LogicalDirtyBounds[] | null {
    return resolveDirtyCompositeRects({
      fullFrameDirty: this.fullFrameDirty,
      includeTransientOverlays,
      activeStrokeCount,
      symmetryMode,
      rippleCount,
      dirtyRects: this.dirtyRects,
    });
  }

  finishRender(hasActiveRipples: boolean): void {
    this.dirtyRects = [];
    this.fullFrameDirty = hasActiveRipples;
  }
}

/** Expands `bounds` (or creates new bounds) clamped to the logical sheet rectangle. */
export function expandDirtyBounds(
  bounds: LogicalDirtyBounds | null,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  logicalWidth: number,
  logicalHeight: number
): LogicalDirtyBounds | null {
  const cx0 = Math.max(0, Math.floor(minX));
  const cy0 = Math.max(0, Math.floor(minY));
  const cx1 = Math.min(logicalWidth, Math.ceil(maxX));
  const cy1 = Math.min(logicalHeight, Math.ceil(maxY));
  if (cx1 <= cx0 || cy1 <= cy0) return bounds;
  if (!bounds) {
    return { minX: cx0, minY: cy0, maxX: cx1, maxY: cy1 };
  }
  return {
    minX: Math.min(bounds.minX, cx0),
    minY: Math.min(bounds.minY, cy0),
    maxX: Math.max(bounds.maxX, cx1),
    maxY: Math.max(bounds.maxY, cy1),
  };
}

function rectsOverlap(a: LogicalDirtyBounds, b: LogicalDirtyBounds): boolean {
  return a.minX <= b.maxX + 2 && a.maxX + 2 >= b.minX && a.minY <= b.maxY + 2 && a.maxY + 2 >= b.minY;
}

/** Coalesces touching/overlapping bounds so composite clipping never double-draws seams. */
export function mergeDisjointDirtyRects(rects: readonly LogicalDirtyBounds[]): LogicalDirtyBounds[] {
  const out: LogicalDirtyBounds[] = [];
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    out.push({ minX: r.minX, minY: r.minY, maxX: r.maxX, maxY: r.maxY });
  }
  let changed = true;
  while (changed && out.length > 1) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      const a = out[i];
      for (let j = i + 1; j < out.length; j++) {
        const b = out[j];
        if (rectsOverlap(a, b)) {
          if (b.minX < a.minX) a.minX = b.minX;
          if (b.minY < a.minY) a.minY = b.minY;
          if (b.maxX > a.maxX) a.maxX = b.maxX;
          if (b.maxY > a.maxY) a.maxY = b.maxY;
          out.splice(j, 1);
          changed = true;
          break;
        }
      }
      if (changed) break;
    }
  }
  return out;
}

const dirtySymScratch: SymmetryCopy[] = [];
const SYMMETRY_FULL_FALLBACK_RATIO = 0.78;

function expandDirtyBoundsInPlace(
  boxes: Array<LogicalDirtyBounds | null>,
  index: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  logicalWidth: number,
  logicalHeight: number
): void {
  const cx0 = Math.max(0, Math.floor(minX));
  const cy0 = Math.max(0, Math.floor(minY));
  const cx1 = Math.min(logicalWidth, Math.ceil(maxX));
  const cy1 = Math.min(logicalHeight, Math.ceil(maxY));
  if (cx1 <= cx0 || cy1 <= cy0) return;
  const existing = boxes[index];
  if (!existing) {
    boxes[index] = { minX: cx0, minY: cy0, maxX: cx1, maxY: cy1 };
    return;
  }
  if (cx0 < existing.minX) existing.minX = cx0;
  if (cy0 < existing.minY) existing.minY = cy0;
  if (cx1 > existing.maxX) existing.maxX = cx1;
  if (cy1 > existing.maxY) existing.maxY = cy1;
}

function recordSymmetryPointInPlace(
  copyBoxes: Array<LogicalDirtyBounds | null>,
  px: number,
  py: number,
  dist: number,
  padPx: number,
  symmetry: SymmetryMode,
  cx: number,
  cy: number,
  logicalWidth: number,
  logicalHeight: number
): void {
  const copyCount = expandSymmetryPointInto(px, py, cx, cy, symmetry, dist, dirtySymScratch);
  for (let c = 0; c < copyCount; c++) {
    const cp = dirtySymScratch[c];
    expandDirtyBoundsInPlace(
      copyBoxes,
      c,
      cp.x - padPx,
      cp.y - padPx,
      cp.x + padPx,
      cp.y + padPx,
      logicalWidth,
      logicalHeight
    );
  }
}

function computeSymmetryArmRects(
  points: readonly QuantizedPoint[],
  startIdx: number,
  padPx: number,
  symmetry: SymmetryMode,
  cx: number,
  cy: number,
  logicalWidth: number,
  logicalHeight: number,
  startArcDist = 0,
  leadingPoint: QuantizedPoint | null = null
): LogicalDirtyBounds[] {
  const hasLeading = leadingPoint !== null;
  const totalCount = (hasLeading ? 1 : 0) + Math.max(0, points.length - startIdx);
  if (totalCount === 0) return [];
  let arcDist = startArcDist;
  const copyBoxes: Array<LogicalDirtyBounds | null> = [];
  let prevPt: QuantizedPoint | null = null;
  for (let stepIdx = 0; stepIdx < totalCount; stepIdx++) {
    const pt =
      hasLeading && stepIdx === 0
        ? (leadingPoint as QuantizedPoint)
        : points[startIdx + stepIdx - (hasLeading ? 1 : 0)];
    if (prevPt) {
      const segLen = Math.hypot(pt.x - prevPt.x, pt.y - prevPt.y);
      if (isArcTwistSymmetryMode(symmetry) && segLen > 24) {
        const steps = Math.ceil(segLen / 24);
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          recordSymmetryPointInPlace(
            copyBoxes,
            prevPt.x + (pt.x - prevPt.x) * t,
            prevPt.y + (pt.y - prevPt.y) * t,
            arcDist + segLen * t,
            padPx,
            symmetry,
            cx,
            cy,
            logicalWidth,
            logicalHeight
          );
        }
      }
      arcDist += segLen;
    }
    recordSymmetryPointInPlace(
      copyBoxes,
      pt.x,
      pt.y,
      arcDist,
      padPx,
      symmetry,
      cx,
      cy,
      logicalWidth,
      logicalHeight
    );
    prevPt = pt;
  }
  const nonNull: LogicalDirtyBounds[] = [];
  for (let i = 0; i < copyBoxes.length; i++) {
    const box = copyBoxes[i];
    if (box) nonNull.push(box);
  }
  return mergeDisjointDirtyRects(nonNull);
}

function resolveStrokeDirtyPad(stroke: ActiveStrokeState): number {
  const baseMargin = stroke.isWet
    ? getWetTileDabMarginPx(stroke.tool, stroke.sizePx)
    : getBrushDabMarginPx(stroke.tool, stroke.sizePx);
  const margin =
    stroke.symmetry === 'spiral_vortex' ? Math.ceil(baseMargin * VORTEX_MAX_DAB_SCALE) : baseMargin;
  return margin + (isArcTwistSymmetryMode(stroke.symmetry) ? 18 : 6);
}

function computeTotalRectArea(rects: readonly LogicalDirtyBounds[]): number {
  let area = 0;
  for (const r of rects) {
    area += Math.max(0, r.maxX - r.minX) * Math.max(0, r.maxY - r.minY);
  }
  return area;
}

/** Computes dirty bounds for the uncommitted spline tail across active symmetry arms. */
function computeActiveStrokeTailRects(
  stroke: ActiveStrokeState,
  logicalWidth: number,
  logicalHeight: number
): LogicalDirtyBounds[] {
  const start = Math.min(Math.max(0, stroke.points.length - 1), stroke.committedSegIdx);
  const pad = resolveStrokeDirtyPad(stroke);
  return computeSymmetryArmRects(
    stroke.points,
    start,
    pad,
    stroke.symmetry,
    stroke.symmetryCenter.x,
    stroke.symmetryCenter.y,
    logicalWidth,
    logicalHeight,
    stroke.arcDist
  );
}

/** Updates dirty bounds on initial stroke `pointerdown`, falling back to full-frame when dense. */
export function trackStrokeBeginDirty(state: {
  dirtyRects: LogicalDirtyBounds[];
  prevTailRects: LogicalDirtyBounds[];
  fullFrameDirty: boolean;
  stroke: ActiveStrokeState | undefined;
  activeStrokeCount: number;
  symmetryMode: SymmetryMode;
  rippleCount: number;
  sizePx: number;
  pt: QuantizedPoint;
  logicalWidth: number;
  logicalHeight: number;
}): {
  dirtyRects: LogicalDirtyBounds[];
  prevTailRects: LogicalDirtyBounds[];
  fullFrameDirty: boolean;
} {
  if (state.activeStrokeCount > 1 || state.rippleCount > 0) {
    return { dirtyRects: state.dirtyRects, prevTailRects: state.prevTailRects, fullFrameDirty: true };
  }
  const symmetry = state.stroke?.symmetry ?? state.symmetryMode;
  const cx = state.stroke?.symmetryCenter.x ?? state.logicalWidth * 0.5;
  const cy = state.stroke?.symmetryCenter.y ?? state.logicalHeight * 0.5;
  const pad = state.stroke
    ? resolveStrokeDirtyPad(state.stroke)
    : (symmetry === 'spiral_vortex'
        ? Math.ceil(getBrushDabMarginPx('crayon', state.sizePx) * VORTEX_MAX_DAB_SCALE)
        : getBrushDabMarginPx('crayon', state.sizePx)) + (isArcTwistSymmetryMode(symmetry) ? 18 : 6);
  const pointRects = computeSymmetryArmRects(
    [state.pt],
    0,
    pad,
    symmetry,
    cx,
    cy,
    state.logicalWidth,
    state.logicalHeight,
    0
  );
  const prevTailRects = state.stroke
    ? computeActiveStrokeTailRects(state.stroke, state.logicalWidth, state.logicalHeight)
    : pointRects;
  const merged = mergeDisjointDirtyRects([...state.dirtyRects, ...pointRects]);
  const tooLarge =
    computeTotalRectArea(merged) > state.logicalWidth * state.logicalHeight * SYMMETRY_FULL_FALLBACK_RATIO;
  return {
    dirtyRects: tooLarge ? [] : merged,
    prevTailRects,
    fullFrameDirty: state.fullFrameDirty || tooLarge,
  };
}

/** Accumulates dirty bounds across extended spline points plus the previous transient tail. */
export function trackStrokeExtendDirty(state: {
  dirtyRects: LogicalDirtyBounds[];
  prevTailRects: LogicalDirtyBounds[];
  fullFrameDirty: boolean;
  stroke: ActiveStrokeState | undefined;
  prevLast: QuantizedPoint | null;
  newPoints: readonly QuantizedPoint[];
  activeStrokeCount: number;
  symmetryMode: SymmetryMode;
  rippleCount: number;
  logicalWidth: number;
  logicalHeight: number;
  startArcDist?: number;
  prevCommittedSegIdx?: number;
}): {
  dirtyRects: LogicalDirtyBounds[];
  prevTailRects: LogicalDirtyBounds[];
  fullFrameDirty: boolean;
} {
  if (state.activeStrokeCount > 1 || state.rippleCount > 0) {
    return { dirtyRects: state.dirtyRects, prevTailRects: state.prevTailRects, fullFrameDirty: true };
  }
  if (!state.stroke) {
    return {
      dirtyRects: state.dirtyRects,
      prevTailRects: state.prevTailRects,
      fullFrameDirty: state.fullFrameDirty,
    };
  }
  const pad = resolveStrokeDirtyPad(state.stroke);
  const useCommittedSpan =
    state.prevCommittedSegIdx !== undefined && state.stroke.points.length > state.prevCommittedSegIdx;
  const nextSpan = useCommittedSpan
    ? computeSymmetryArmRects(
        state.stroke.points,
        state.prevCommittedSegIdx ?? 0,
        pad,
        state.stroke.symmetry,
        state.stroke.symmetryCenter.x,
        state.stroke.symmetryCenter.y,
        state.logicalWidth,
        state.logicalHeight,
        state.startArcDist ?? state.stroke.arcDist
      )
    : computeSymmetryArmRects(
        state.newPoints,
        0,
        pad,
        state.stroke.symmetry,
        state.stroke.symmetryCenter.x,
        state.stroke.symmetryCenter.y,
        state.logicalWidth,
        state.logicalHeight,
        state.startArcDist ?? state.stroke.arcDist,
        state.prevLast
      );
  const nextTail = computeActiveStrokeTailRects(state.stroke, state.logicalWidth, state.logicalHeight);
  const merged = mergeDisjointDirtyRects([
    ...state.dirtyRects,
    ...state.prevTailRects,
    ...nextSpan,
    ...nextTail,
  ]);
  const tooLarge =
    computeTotalRectArea(merged) > state.logicalWidth * state.logicalHeight * SYMMETRY_FULL_FALLBACK_RATIO;
  return {
    dirtyRects: tooLarge ? [] : merged,
    prevTailRects: nextTail,
    fullFrameDirty: state.fullFrameDirty || tooLarge,
  };
}

/** Returns coalesced dirty rects for clipped rendering, or `null` when a full redraw is required. */
function resolveDirtyCompositeRects(params: {
  fullFrameDirty: boolean;
  includeTransientOverlays: boolean;
  activeStrokeCount: number;
  symmetryMode: SymmetryMode;
  rippleCount: number;
  dirtyRects: readonly LogicalDirtyBounds[];
}): LogicalDirtyBounds[] | null {
  if (
    params.fullFrameDirty ||
    !params.includeTransientOverlays ||
    params.activeStrokeCount > 1 ||
    params.rippleCount > 0 ||
    params.dirtyRects.length === 0
  ) {
    return null;
  }
  return [...params.dirtyRects];
}
