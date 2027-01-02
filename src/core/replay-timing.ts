import type { ShapeCommand, StudioCommand } from './types';

export const REPLAY_MAX_DURATION_MS = 18000;
export const REPLAY_STROKE_PX_PER_SEC = 1650;
export const REPLAY_STROKE_LEAD_MS = 95;

const STROKE_MIN_DURATION_MS = 120;
const STROKE_MAX_DURATION_MS = 620;
const TRAIL_MIN_DURATION_MS = 140;
const TRAIL_MAX_DURATION_MS = 820;
const TRAIL_STAMP_MIN_MS = 12;

const DISCRETE_SINGLE_POINT_STROKE_MS = 180;
const DISCRETE_MARK_MS = 260;
const DISCRETE_CLEAR_MS = 320;
const DISCRETE_SCENE_MS = 280;
const DISCRETE_META_MS = 160;
const LEGACY_TRAIL_MAX_GAP_MIN_PX = 240;
const LEGACY_TRAIL_MAX_GAP_RADIUS_MUL = 6.5;

export interface ReplayTimelinePlan {
  readonly cmdDurationMsAt1x: readonly number[];
  readonly totalDurationMsAt1x: number;
  readonly scaleFactor: number;
  readonly trailGroupCount: number;
}

/** Computes total Euclidean path length across a sequence of 2D coordinates. */
export function computePolylineArcLength(points: readonly { x: number; y: number }[]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return len;
}

function isMatchingLegacyTrailPair(prev: ShapeCommand, next: ShapeCommand): boolean {
  if (prev.trailId !== undefined || next.trailId !== undefined) return false;
  if (prev.layerIndex !== next.layerIndex) return false;
  if (prev.shapeKind !== next.shapeKind) return false;
  if ((prev.stampPath ?? '') !== (next.stampPath ?? '')) return false;
  if (prev.styleMode !== next.styleMode) return false;
  if ((prev.symmetry ?? 'none') !== (next.symmetry ?? 'none')) return false;
  const dist = Math.hypot(next.cx - prev.cx, next.cy - prev.cy);
  const maxR = Math.max(prev.rx, prev.ry, next.rx, next.ry);
  const maxGap = Math.max(LEGACY_TRAIL_MAX_GAP_MIN_PX, maxR * LEGACY_TRAIL_MAX_GAP_RADIUS_MUL);
  return dist > 0.5 && dist <= maxGap;
}

/**
 * Returns the consecutive ShapeCommand run length starting at `startIndex` belonging
 * to a single Shape Trail gesture (using explicit `trailId` for new art and a safe
 * spatial/style continuity heuristic for legacy saved drawings without `trailId`).
 */
export function detectReplayShapeTrailRun(commands: readonly StudioCommand[], startIndex: number): number {
  const first = commands[startIndex];
  if (first?.kind !== 'shape') return 1;

  if (first.trailId !== undefined) {
    let end = startIndex + 1;
    while (end < commands.length) {
      const next = commands[end];
      if (next?.kind !== 'shape' || next.trailId !== first.trailId) break;
      end++;
    }
    return end - startIndex;
  }

  let prev = first;
  let end = startIndex + 1;
  while (end < commands.length) {
    const next = commands[end];
    if (next?.kind !== 'shape' || !isMatchingLegacyTrailPair(prev, next)) break;
    prev = next;
    end++;
  }
  return end - startIndex;
}

function getDiscreteCommandDurationMs(cmd: StudioCommand): number {
  switch (cmd.kind) {
    case 'stroke':
      return DISCRETE_SINGLE_POINT_STROKE_MS;
    case 'fill':
    case 'pattern_fill':
    case 'shape':
    case 'place_sticker':
    case 'stamp_cutout':
      return DISCRETE_MARK_MS;
    case 'clear_layer':
      return DISCRETE_CLEAR_MS;
    case 'set_paper':
    case 'set_coloring':
      return DISCRETE_SCENE_MS;
    case 'transform_sticker':
    case 'remove_sticker':
    case 'set_layer_style':
    case 'reorder_layer':
      return DISCRETE_META_MS;
    case 'remap_artboard':
      return 0;
  }
}

/**
 * Builds a per-command 1x timing plan so every brush stroke (regardless of dab spacing)
 * and every Shape Trail swipe plays back at a consistent arc-length velocity while
 * invisible `remap_artboard` commands take 0ms and long movies stay capped at 18s (`REPLAY-DET-01`).
 */
export function buildReplayTimelinePlan(commands: readonly StudioCommand[]): ReplayTimelinePlan {
  const count = commands.length;
  if (count === 0) {
    return { cmdDurationMsAt1x: [], totalDurationMsAt1x: 0, scaleFactor: 1, trailGroupCount: 0 };
  }

  const raw: number[] = new Array(count).fill(0);
  const isAnimatedStroke: boolean[] = new Array(count).fill(false);
  let trailGroupCount = 0;

  let i = 0;
  while (i < count) {
    const cmd = commands[i];
    if (cmd.kind === 'stroke' && cmd.points.length >= 2) {
      const arcLenPx = computePolylineArcLength(cmd.points);
      const ms = REPLAY_STROKE_LEAD_MS + (arcLenPx / REPLAY_STROKE_PX_PER_SEC) * 1000;
      raw[i] = Math.max(STROKE_MIN_DURATION_MS, Math.min(STROKE_MAX_DURATION_MS, ms));
      isAnimatedStroke[i] = true;
      i++;
      continue;
    }

    if (cmd.kind === 'shape') {
      const runLen = detectReplayShapeTrailRun(commands, i);
      if (runLen >= 2) {
        trailGroupCount++;
        const stepDists: number[] = new Array(runLen).fill(0);
        let arcLenPx = 0;
        for (let k = 1; k < runLen; k++) {
          const prev = commands[i + k - 1] as ShapeCommand;
          const cur = commands[i + k] as ShapeCommand;
          const d = Math.hypot(cur.cx - prev.cx, cur.cy - prev.cy);
          stepDists[k] = d;
          arcLenPx += d;
        }
        const runTotalMs = Math.max(
          TRAIL_MIN_DURATION_MS,
          Math.min(
            TRAIL_MAX_DURATION_MS,
            REPLAY_STROKE_LEAD_MS + (arcLenPx / REPLAY_STROKE_PX_PER_SEC) * 1000
          )
        );
        const avgDist = arcLenPx / Math.max(1, runLen - 1);
        const leadWeight = Math.max(8, avgDist * 0.5);
        const weights: number[] = new Array(runLen);
        let totalWeight = 0;
        for (let k = 0; k < runLen; k++) {
          const w = k === 0 ? leadWeight : Math.max(8, stepDists[k]);
          weights[k] = w;
          totalWeight += w;
        }
        for (let k = 0; k < runLen; k++) {
          raw[i + k] = Math.max(TRAIL_STAMP_MIN_MS, (runTotalMs * weights[k]) / totalWeight);
        }
        i += runLen;
        continue;
      }
    }

    raw[i] = getDiscreteCommandDurationMs(cmd);
    i++;
  }

  let rawTotal = 0;
  for (let k = 0; k < count; k++) rawTotal += raw[k];

  if (rawTotal <= REPLAY_MAX_DURATION_MS) {
    return {
      cmdDurationMsAt1x: raw,
      totalDurationMsAt1x: rawTotal,
      scaleFactor: 1,
      trailGroupCount,
    };
  }

  const scaleFactor = REPLAY_MAX_DURATION_MS / rawTotal;
  const scaled: number[] = new Array(count);
  let total = 0;
  for (let k = 0; k < count; k++) {
    if (raw[k] <= 0) {
      scaled[k] = 0;
      continue;
    }
    const minMs = isAnimatedStroke[k] ? 8 : 4;
    scaled[k] = Math.max(minMs, raw[k] * scaleFactor);
    total += scaled[k];
  }

  return {
    cmdDurationMsAt1x: scaled,
    totalDurationMsAt1x: total,
    scaleFactor,
    trailGroupCount,
  };
}
