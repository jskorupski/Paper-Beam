import { getBrushDabMarginPx } from '../core/brush-math';
import type { CommandHistory } from '../core/command-log';
import type { QuantizedPoint, SymmetryMode } from '../core/types';
import type { LogicalDirtyBounds } from './display-compositor';
import { captureDirtyLayersRleCheckpoint } from './layer-ops';
import type { ActiveStrokeState } from './stroke-executor';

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

export class DirtyRectTracker {
  dirtyBounds: LogicalDirtyBounds | null = null;
  prevTailBounds: LogicalDirtyBounds | null = null;
  fullFrameDirty = true;

  markFullDirty(): void {
    this.fullFrameDirty = true;
  }

  clearTailAndMarkFull(): void {
    this.prevTailBounds = null;
    this.fullFrameDirty = true;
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
      dirtyBounds: this.dirtyBounds,
      prevTailBounds: this.prevTailBounds,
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
    this.dirtyBounds = next.dirtyBounds;
    this.prevTailBounds = next.prevTailBounds;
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
    logicalHeight: number
  ): void {
    const next = trackStrokeExtendDirty({
      dirtyBounds: this.dirtyBounds,
      prevTailBounds: this.prevTailBounds,
      fullFrameDirty: this.fullFrameDirty,
      stroke,
      prevLast,
      newPoints,
      activeStrokeCount,
      symmetryMode,
      rippleCount,
      logicalWidth,
      logicalHeight,
    });
    this.dirtyBounds = next.dirtyBounds;
    this.prevTailBounds = next.prevTailBounds;
    this.fullFrameDirty = next.fullFrameDirty;
  }

  consumeCompositeRect(
    includeTransientOverlays: boolean,
    activeStrokeCount: number,
    symmetryMode: SymmetryMode,
    rippleCount: number
  ): LogicalDirtyBounds | null {
    return resolveDirtyCompositeRect({
      fullFrameDirty: this.fullFrameDirty,
      includeTransientOverlays,
      activeStrokeCount,
      symmetryMode,
      rippleCount,
      dirtyBounds: this.dirtyBounds,
    });
  }

  finishRender(hasActiveRipples: boolean): void {
    this.dirtyBounds = null;
    this.fullFrameDirty = hasActiveRipples;
  }
}

export function expandDirtyBounds(
  bounds: LogicalDirtyBounds | null,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  logicalWidth: number,
  logicalHeight: number
): LogicalDirtyBounds {
  const cx0 = Math.max(0, Math.floor(minX));
  const cy0 = Math.max(0, Math.floor(minY));
  const cx1 = Math.min(logicalWidth, Math.ceil(maxX));
  const cy1 = Math.min(logicalHeight, Math.ceil(maxY));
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

export function computeActiveStrokeTailBounds(
  stroke: ActiveStrokeState,
  logicalWidth: number,
  logicalHeight: number
): LogicalDirtyBounds | null {
  const start = Math.max(0, stroke.committedSegIdx - 1);
  const tail = stroke.points.slice(start);
  const pad = getBrushDabMarginPx(stroke.tool, stroke.sizePx) + 6;
  return computePointSpanBounds(tail, pad, logicalWidth, logicalHeight);
}

export function trackStrokeBeginDirty(state: {
  dirtyBounds: LogicalDirtyBounds | null;
  prevTailBounds: LogicalDirtyBounds | null;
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
  dirtyBounds: LogicalDirtyBounds | null;
  prevTailBounds: LogicalDirtyBounds | null;
  fullFrameDirty: boolean;
} {
  if (state.activeStrokeCount > 1 || state.symmetryMode !== 'none' || state.rippleCount > 0) {
    return { dirtyBounds: state.dirtyBounds, prevTailBounds: state.prevTailBounds, fullFrameDirty: true };
  }
  const b = computePointSpanBounds(
    [state.pt],
    getBrushDabMarginPx(state.stroke?.tool ?? 'crayon', state.sizePx) + 6,
    state.logicalWidth,
    state.logicalHeight
  );
  const prevTailBounds = state.stroke
    ? computeActiveStrokeTailBounds(state.stroke, state.logicalWidth, state.logicalHeight)
    : b;
  return {
    dirtyBounds: unionDirtyBounds(state.dirtyBounds, b),
    prevTailBounds,
    fullFrameDirty: state.fullFrameDirty,
  };
}

export function trackStrokeExtendDirty(state: {
  dirtyBounds: LogicalDirtyBounds | null;
  prevTailBounds: LogicalDirtyBounds | null;
  fullFrameDirty: boolean;
  stroke: ActiveStrokeState | undefined;
  prevLast: QuantizedPoint | null;
  newPoints: readonly QuantizedPoint[];
  activeStrokeCount: number;
  symmetryMode: SymmetryMode;
  rippleCount: number;
  logicalWidth: number;
  logicalHeight: number;
}): {
  dirtyBounds: LogicalDirtyBounds | null;
  prevTailBounds: LogicalDirtyBounds | null;
  fullFrameDirty: boolean;
} {
  if (state.activeStrokeCount > 1 || state.symmetryMode !== 'none' || state.rippleCount > 0) {
    return { dirtyBounds: state.dirtyBounds, prevTailBounds: state.prevTailBounds, fullFrameDirty: true };
  }
  if (!state.stroke) {
    return {
      dirtyBounds: state.dirtyBounds,
      prevTailBounds: state.prevTailBounds,
      fullFrameDirty: state.fullFrameDirty,
    };
  }
  const pad = getBrushDabMarginPx(state.stroke.tool, state.stroke.sizePx) + 6;
  const spanPts = state.prevLast ? [state.prevLast, ...state.newPoints] : state.newPoints;
  const nextSpan = computePointSpanBounds(spanPts, pad, state.logicalWidth, state.logicalHeight);
  const nextTail = computeActiveStrokeTailBounds(state.stroke, state.logicalWidth, state.logicalHeight);
  return {
    dirtyBounds: unionDirtyBounds(
      state.dirtyBounds,
      unionDirtyBounds(state.prevTailBounds, unionDirtyBounds(nextSpan, nextTail))
    ),
    prevTailBounds: nextTail,
    fullFrameDirty: state.fullFrameDirty,
  };
}

export function resolveDirtyCompositeRect(params: {
  fullFrameDirty: boolean;
  includeTransientOverlays: boolean;
  activeStrokeCount: number;
  symmetryMode: SymmetryMode;
  rippleCount: number;
  dirtyBounds: LogicalDirtyBounds | null;
}): LogicalDirtyBounds | null {
  if (
    params.fullFrameDirty ||
    !params.includeTransientOverlays ||
    params.activeStrokeCount > 1 ||
    params.symmetryMode !== 'none' ||
    params.rippleCount > 0
  ) {
    return null;
  }
  return params.dirtyBounds;
}
