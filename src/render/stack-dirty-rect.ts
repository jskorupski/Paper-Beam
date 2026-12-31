import { getBrushDabMarginPx, getWetTileDabMarginPx } from '../core/brush-math';
import type { CommandHistory } from '../core/command-log';
import { expandSymmetryPointInto, type SymmetryCopy } from '../core/fold-math';
import type { QuantizedPoint, SymmetryMode } from '../core/types';
import type { LogicalDirtyBounds } from './display-compositor';
import { captureDirtyLayersRleCheckpoint } from './layer-ops';
import type { ActiveStrokeState } from './stroke-executor';

/**
 * Schedules off-stroke RLE Movie Replay checkpoints once all active pointers settle at the
 * matching history cursor.
 */
export class DeferredCheckpointScheduler {
  readonly dirtyLayers = new Set<number>();
  readonly paintedLayers = new Set<number>();
  private timer = 0;

  cancel(): void {
    if (this.timer !== 0) {
      window.clearTimeout(this.timer);
      this.timer = 0;
    }
  }

  reset(): void {
    this.cancel();
    this.dirtyLayers.clear();
    this.paintedLayers.clear();
  }

  markAllLayers(count: number, markDirty: boolean): void {
    if (markDirty) this.dirtyLayers.clear();
    for (let i = 0; i < count; i++) {
      if (markDirty) this.dirtyLayers.add(i);
      this.paintedLayers.add(i);
    }
  }

  markPixelDirty(
    layerIndex: number,
    history: CommandHistory,
    activeStrokes: ReadonlyMap<number, ActiveStrokeState>,
    layerCtxs: readonly CanvasRenderingContext2D[],
    width: number,
    height: number
  ): void {
    this.dirtyLayers.add(layerIndex);
    this.paintedLayers.add(layerIndex);
    this.schedule(layerIndex, history, activeStrokes, layerCtxs, width, height);
  }

  schedule(
    primaryLayerIndex: number,
    history: CommandHistory,
    activeStrokes: ReadonlyMap<number, ActiveStrokeState>,
    layerCtxs: readonly CanvasRenderingContext2D[],
    width: number,
    height: number
  ): void {
    if (!history.needsCheckpointAtCursor()) return;
    this.cancel();
    const expectedCursor = history.getCursor();
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      if (activeStrokes.size > 0 || history.getCursor() !== expectedCursor) return;
      const cp = captureDirtyLayersRleCheckpoint({
        commandCursor: expectedCursor,
        primaryLayerIndex,
        width,
        height,
        layerCtxs,
        dirtyLayers: this.dirtyLayers,
        paintedLayers: this.paintedLayers,
        prevCheckpoint: history.getLatestCheckpoint(),
      });
      if (cp && history.recordDeferredCheckpoint(expectedCursor, cp)) {
        this.dirtyLayers.clear();
      }
    }, 0);
  }
}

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

/** Returns the smallest bounding box enclosing `a` and `b`, or `null` if both are null. */
export function unionDirtyBounds(
  a: LogicalDirtyBounds | null,
  b: LogicalDirtyBounds | null
): LogicalDirtyBounds | null {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

/** Computes padded logical bounds covering all points in a span. */
export function computePointSpanBounds(
  points: readonly QuantizedPoint[],
  padPx: number,
  logicalWidth: number,
  logicalHeight: number
): LogicalDirtyBounds | null {
  if (points.length === 0) return null;
  let minX = points[0].x;
  let minY = points[0].y;
  let maxX = points[0].x;
  let maxY = points[0].y;
  for (let i = 1; i < points.length; i++) {
    const pt = points[i];
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  return {
    minX: Math.max(0, Math.floor(minX - padPx)),
    minY: Math.max(0, Math.floor(minY - padPx)),
    maxX: Math.min(logicalWidth, Math.ceil(maxX + padPx)),
    maxY: Math.min(logicalHeight, Math.ceil(maxY + padPx)),
  };
}

function rectsOverlap(a: LogicalDirtyBounds, b: LogicalDirtyBounds): boolean {
  return a.minX <= b.maxX + 2 && a.maxX + 2 >= b.minX && a.minY <= b.maxY + 2 && a.maxY + 2 >= b.minY;
}

/** Coalesces touching/overlapping bounds so composite clipping never double-draws seams. */
export function mergeDisjointDirtyRects(rects: readonly LogicalDirtyBounds[]): LogicalDirtyBounds[] {
  const out = rects.map((r) => ({ ...r }));
  let changed = true;
  while (changed && out.length > 1) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        if (rectsOverlap(out[i], out[j])) {
          out[i] = {
            minX: Math.min(out[i].minX, out[j].minX),
            minY: Math.min(out[i].minY, out[j].minY),
            maxX: Math.max(out[i].maxX, out[j].maxX),
            maxY: Math.max(out[i].maxY, out[j].maxY),
          };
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

function computeSymmetryArmRects(
  points: readonly QuantizedPoint[],
  padPx: number,
  symmetry: SymmetryMode,
  cx: number,
  cy: number,
  logicalWidth: number,
  logicalHeight: number,
  startArcDist = 0
): LogicalDirtyBounds[] {
  if (points.length === 0) return [];
  let arcDist = startArcDist;
  const copyBoxes: Array<LogicalDirtyBounds | null> = [];
  const recordPoint = (px: number, py: number, dist: number) => {
    const copyCount = expandSymmetryPointInto(px, py, cx, cy, symmetry, dist, dirtySymScratch);
    for (let c = 0; c < copyCount; c++) {
      const cp = dirtySymScratch[c];
      copyBoxes[c] = expandDirtyBounds(
        copyBoxes[c] ?? null,
        cp.x - padPx,
        cp.y - padPx,
        cp.x + padPx,
        cp.y + padPx,
        logicalWidth,
        logicalHeight
      );
    }
  };
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (i > 0) {
      const prev = points[i - 1];
      const segLen = Math.hypot(pt.x - prev.x, pt.y - prev.y);
      if (symmetry === 'spiral' && segLen > 24) {
        const steps = Math.ceil(segLen / 24);
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          recordPoint(prev.x + (pt.x - prev.x) * t, prev.y + (pt.y - prev.y) * t, arcDist + segLen * t);
        }
      }
      arcDist += segLen;
    }
    recordPoint(pt.x, pt.y, arcDist);
  }
  return mergeDisjointDirtyRects(copyBoxes.filter((b): b is LogicalDirtyBounds => b !== null));
}

function resolveStrokeDirtyPad(stroke: ActiveStrokeState): number {
  const margin = stroke.isWet
    ? getWetTileDabMarginPx(stroke.tool, stroke.sizePx)
    : getBrushDabMarginPx(stroke.tool, stroke.sizePx);
  return margin + (stroke.symmetry === 'spiral' ? 18 : 6);
}

function computeTotalRectArea(rects: readonly LogicalDirtyBounds[]): number {
  let area = 0;
  for (const r of rects) {
    area += Math.max(0, r.maxX - r.minX) * Math.max(0, r.maxY - r.minY);
  }
  return area;
}

/** Computes dirty bounds for the uncommitted spline tail across active symmetry arms. */
export function computeActiveStrokeTailRects(
  stroke: ActiveStrokeState,
  logicalWidth: number,
  logicalHeight: number
): LogicalDirtyBounds[] {
  const start = Math.min(Math.max(0, stroke.points.length - 1), stroke.committedSegIdx);
  const tail = stroke.points.slice(start);
  const pad = resolveStrokeDirtyPad(stroke);
  return computeSymmetryArmRects(
    tail,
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
    : getBrushDabMarginPx('crayon', state.sizePx) + (symmetry === 'spiral' ? 18 : 6);
  const pointRects = computeSymmetryArmRects(
    [state.pt],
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
  const spanPts =
    state.prevCommittedSegIdx !== undefined && state.stroke.points.length > state.prevCommittedSegIdx
      ? state.stroke.points.slice(state.prevCommittedSegIdx)
      : state.prevLast
        ? [state.prevLast, ...state.newPoints]
        : state.newPoints;
  const nextSpan = computeSymmetryArmRects(
    spanPts,
    pad,
    state.stroke.symmetry,
    state.stroke.symmetryCenter.x,
    state.stroke.symmetryCenter.y,
    state.logicalWidth,
    state.logicalHeight,
    state.startArcDist ?? state.stroke.arcDist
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
export function resolveDirtyCompositeRects(params: {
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
