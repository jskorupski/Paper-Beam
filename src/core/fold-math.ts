import { FOLD_WEDGE_SIZE } from './constants';
import { normalizeAngleRad } from './stylus-telemetry';
import type { BrushToolId, FoldCutOp, FoldMode, StudioTier, SymmetryMode } from './types';

export { FOLD_WEDGE_SIZE };

export const FOLD_MODES_BY_TIER: Record<StudioTier, readonly FoldMode[]> = {
  play: ['fold_2', 'fold_4', 'fold_6'],
  create: ['fold_2', 'fold_4', 'fold_6', 'fold_8', 'accordion_4'],
  studio: ['fold_2', 'fold_4', 'fold_6', 'fold_8', 'accordion_4', 'accordion_6'],
};

export const SYMMETRY_MODES_BY_TIER: Record<StudioTier, readonly SymmetryMode[]> = {
  play: ['none', 'mirror_x', 'quad', 'radial_6'],
  create: ['none', 'mirror_x', 'mirror_y', 'quad', 'radial_6', 'radial_8'],
  studio: [
    'none',
    'mirror_x',
    'mirror_y',
    'quad',
    'radial_6',
    'radial_8',
    'radial_12',
    'pinwheel_6',
    'pinwheel_8',
    'spiral',
  ],
};

export type SpiralSymmetryMode = 'spiral_vortex' | 'spiral' | 'spiral_ccw' | 'spiral_double';

export const DEFAULT_SPIRAL_MODE: SpiralSymmetryMode = 'spiral_vortex';
export const SPIRAL_SUB_MODES: readonly SpiralSymmetryMode[] = [
  'spiral_vortex',
  'spiral',
  'spiral_ccw',
  'spiral_double',
];
export const VORTEX_MAX_DAB_SCALE = 1.45;
const VORTEX_STEPS = [0, -1, -2, -3, 1, 2] as const;
const VORTEX_STEP_ANGLE = Math.PI / 3;
export const VORTEX_RADIAL_BASE = 1.24;

export interface SymmetryCopy {
  x: number;
  y: number;
  copyIndex: number;
  angleDeltaRad: number;
  reflectX?: boolean;
  reflectY?: boolean;
  scale?: number;
}

export {
  getSymmetryGuideCurves,
  getSymmetryGuideLines,
  type SymmetryGuideCurve,
  type SymmetryGuideSegment,
} from './symmetry-guides';

export function isSpiralSymmetryMode(mode: SymmetryMode): mode is SpiralSymmetryMode {
  return mode === 'spiral' || mode === 'spiral_vortex' || mode === 'spiral_ccw' || mode === 'spiral_double';
}

/** Returns true for spiral modes whose twist angle depends on cumulative stroke arc distance. */
export function isArcTwistSymmetryMode(mode: SymmetryMode): boolean {
  return mode === 'spiral' || mode === 'spiral_ccw' || mode === 'spiral_double';
}

export function isSymmetryModeAllowedForTier(mode: SymmetryMode, tier: StudioTier): boolean {
  if (tier === 'studio' && isSpiralSymmetryMode(mode)) return true;
  return SYMMETRY_MODES_BY_TIER[tier].includes(mode);
}

export function getSymmetryModesForTier(tier: StudioTier): readonly SymmetryMode[] {
  return SYMMETRY_MODES_BY_TIER[tier];
}

export function getFoldModesForTier(tier: StudioTier): readonly FoldMode[] {
  return FOLD_MODES_BY_TIER[tier];
}

export function isAccordionFoldMode(mode: FoldMode): boolean {
  return mode === 'accordion_4' || mode === 'accordion_6';
}

interface TrigEntry {
  ang: number;
  cos: number;
  sin: number;
}

const buildTrigTable = (count: number): readonly TrigEntry[] =>
  Array.from({ length: count }, (_, s) => {
    const ang = (s * Math.PI * 2) / count;
    return { ang, cos: Math.cos(ang), sin: Math.sin(ang) };
  });

const RADIAL_3_TRIG = buildTrigTable(3);
const RADIAL_4_TRIG = buildTrigTable(4);
const RADIAL_6_TRIG = buildTrigTable(6);
const PINWHEEL_8_TRIG = buildTrigTable(8);

function writeSymmetryCopy(
  out: SymmetryCopy[],
  index: number,
  x: number,
  y: number,
  copyIndex: number,
  angleDeltaRad: number,
  reflectX = false,
  reflectY = false,
  scale = 1
): void {
  const existing = out[index];
  if (existing) {
    existing.x = x;
    existing.y = y;
    existing.copyIndex = copyIndex;
    existing.angleDeltaRad = angleDeltaRad;
    existing.reflectX = reflectX;
    existing.reflectY = reflectY;
    existing.scale = scale;
  } else {
    out[index] = { x, y, copyIndex, angleDeltaRad, reflectX, reflectY, scale };
  }
}

/**
 * Transforms an azimuth angle (rad) under a symmetry copy's reflection (`reflectX`/`reflectY`)
 * followed by rotation (`angleDeltaRad`), normalized into `(-PI, PI]`.
 */
export function transformSymmetryAngle(
  angleRad: number,
  copy: Pick<SymmetryCopy, 'angleDeltaRad' | 'reflectX' | 'reflectY'>
): number {
  const rx = Boolean(copy.reflectX);
  const ry = Boolean(copy.reflectY);
  if (rx && ry) {
    return normalizeAngleRad(angleRad + Math.PI + copy.angleDeltaRad);
  }
  if (rx) {
    return normalizeAngleRad(Math.PI - angleRad + copy.angleDeltaRad);
  }
  if (ry) {
    return normalizeAngleRad(-angleRad + copy.angleDeltaRad);
  }
  return normalizeAngleRad(angleRad + copy.angleDeltaRad);
}

/**
 * Resolves a symmetry arm's encoded dab angle (`copyDab.a`) with 0-degree jump across all 10 modes:
 * - Finger/mouse (`t === 0, a === 0`): Marker keeps `0` (cached sprite); others keep `angleDeltaRad`.
 * - Marker Tilt mode (`t > 0`): transforms target azimuth so `resolveMarkerChiselAngle` blends seamlessly.
 * - Marker Twist mode (`t === 0, a !== 0`): reflects roll chirality (`reflectX !== reflectY ? -a : a`).
 * - Other tilted tools (`crayon`, `chalk`, etc.): transforms azimuth via `transformSymmetryAngle`.
 */
export function resolveSymmetryDabAngle(
  tool: BrushToolId,
  tiltMag: number,
  angleRad: number,
  copy: Pick<SymmetryCopy, 'angleDeltaRad' | 'reflectX' | 'reflectY'>
): number {
  if (tool === 'marker') {
    if (tiltMag > 0) {
      return transformSymmetryAngle(angleRad, copy);
    }
    if (angleRad === 0) return 0;
    const mirrored = Boolean(copy.reflectX) !== Boolean(copy.reflectY);
    const out = mirrored ? -angleRad : angleRad;
    return Object.is(out, -0) ? 0 : out;
  }
  if (tiltMag === 0 && angleRad === 0) {
    return copy.angleDeltaRad;
  }
  return transformSymmetryAngle(angleRad, copy);
}

/**
 * Expands one logical canvas coordinate into `out` without allocating fresh arrays/objects
 * on hot pointer-move loops; returns the active copy count.
 */
export function expandSymmetryPointInto(
  x: number,
  y: number,
  cx: number,
  cy: number,
  mode: SymmetryMode,
  arcDist: number,
  out: SymmetryCopy[]
): number {
  const dx = x - cx;
  const dy = y - cy;

  switch (mode) {
    case 'none':
      writeSymmetryCopy(out, 0, x, y, 0, 0);
      return 1;

    case 'mirror_x':
      writeSymmetryCopy(out, 0, x, y, 0, 0, false, false);
      writeSymmetryCopy(out, 1, cx - dx, y, 1, 0, true, false);
      return 2;

    case 'mirror_y':
      writeSymmetryCopy(out, 0, x, y, 0, 0, false, false);
      writeSymmetryCopy(out, 1, x, cy - dy, 1, 0, false, true);
      return 2;

    case 'quad':
      writeSymmetryCopy(out, 0, x, y, 0, 0, false, false);
      writeSymmetryCopy(out, 1, cx - dx, y, 1, 0, true, false);
      writeSymmetryCopy(out, 2, x, cy - dy, 2, 0, false, true);
      writeSymmetryCopy(out, 3, cx - dx, cy - dy, 3, 0, true, true);
      return 4;

    case 'radial_6':
    case 'radial_8':
    case 'radial_12': {
      const table = mode === 'radial_6' ? RADIAL_3_TRIG : mode === 'radial_8' ? RADIAL_4_TRIG : RADIAL_6_TRIG;
      let idx = 0;
      for (let s = 0; s < table.length; s++) {
        const { ang, cos: c, sin: sn } = table[s];
        writeSymmetryCopy(out, idx, cx + dx * c - dy * sn, cy + dx * sn + dy * c, idx, ang, false, false);
        idx++;
        writeSymmetryCopy(out, idx, cx - dx * c - dy * sn, cy - dx * sn + dy * c, idx, ang, true, false);
        idx++;
      }
      return idx;
    }

    case 'pinwheel_6':
    case 'pinwheel_8': {
      const table = mode === 'pinwheel_6' ? RADIAL_6_TRIG : PINWHEEL_8_TRIG;
      for (let s = 0; s < table.length; s++) {
        const { ang, cos: c, sin: sn } = table[s];
        writeSymmetryCopy(out, s, cx + dx * c - dy * sn, cy + dx * sn + dy * c, s, ang);
      }
      return table.length;
    }

    case 'spiral': {
      const arms = 6;
      const twist = arcDist * 0.008;
      for (let s = 0; s < arms; s++) {
        const ang = (s * Math.PI * 2) / arms + twist;
        const c = Math.cos(ang);
        const sn = Math.sin(ang);
        writeSymmetryCopy(out, s, cx + dx * c - dy * sn, cy + dx * sn + dy * c, s, ang);
      }
      return arms;
    }

    case 'spiral_ccw': {
      const arms = 6;
      const twist = -arcDist * 0.008;
      for (let s = 0; s < arms; s++) {
        const ang = (s * Math.PI * 2) / arms + twist;
        const c = Math.cos(ang);
        const sn = Math.sin(ang);
        writeSymmetryCopy(out, s, cx + dx * c - dy * sn, cy + dx * sn + dy * c, s, ang);
      }
      return arms;
    }

    case 'spiral_double': {
      const arms = 6;
      const twistMag = arcDist * 0.006;
      for (let s = 0; s < arms; s++) {
        const dir = s % 2 === 0 ? 1 : -1;
        const ang = (s * Math.PI * 2) / arms + dir * twistMag;
        const c = Math.cos(ang);
        const sn = Math.sin(ang);
        writeSymmetryCopy(out, s, cx + dx * c - dy * sn, cy + dx * sn + dy * c, s, ang);
      }
      return arms;
    }

    case 'spiral_vortex': {
      for (let i = 0; i < VORTEX_STEPS.length; i++) {
        const k = VORTEX_STEPS[i];
        if (k === 0) {
          writeSymmetryCopy(out, i, x, y, i, 0, false, false, 1);
          continue;
        }
        const ang = k * VORTEX_STEP_ANGLE;
        const rScale = VORTEX_RADIAL_BASE ** k;
        const dabScale = Math.max(0.5, Math.min(1.42, rScale ** 0.85));
        const c = Math.cos(ang) * rScale;
        const sn = Math.sin(ang) * rScale;
        writeSymmetryCopy(
          out,
          i,
          cx + dx * c - dy * sn,
          cy + dx * sn + dy * c,
          i,
          ang,
          false,
          false,
          dabScale
        );
      }
      return VORTEX_STEPS.length;
    }
  }
}

/**
 * Expands one logical canvas coordinate into deterministic symmetry copies around `(cx, cy)`.
 */
export function expandSymmetryPoint(
  x: number,
  y: number,
  cx: number,
  cy: number,
  mode: SymmetryMode,
  arcDist = 0
): SymmetryCopy[] {
  const out: SymmetryCopy[] = [];
  expandSymmetryPointInto(x, y, cx, cy, mode, arcDist, out);
  return out;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface FoldWedgeViewTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Returns the polygon boundary (in `0..size` wedge space) of the clickable folded paper sheet.
 */
export function getFoldWedgePolygon(mode: FoldMode, size = FOLD_WEDGE_SIZE): Point2D[] {
  const pad = Math.round(size * 0.0625);
  const cx = size * 0.5;
  const cy = size * 0.5;
  const r = cx - pad;

  switch (mode) {
    case 'fold_2':
      return [
        { x: cx, y: pad },
        { x: size - pad, y: pad },
        { x: size - pad, y: size - pad },
        { x: cx, y: size - pad },
      ];
    case 'fold_4':
      return [
        { x: cx, y: pad },
        { x: size - pad, y: pad },
        { x: size - pad, y: cy },
        { x: cx, y: cy },
      ];
    case 'fold_6': {
      const ang = Math.PI / 3;
      return [
        { x: cx, y: cy },
        { x: cx, y: cy - r },
        { x: cx + r * Math.sin(ang), y: cy - r * Math.cos(ang) },
      ];
    }
    case 'fold_8': {
      const ang = Math.PI / 4;
      return [
        { x: cx, y: cy },
        { x: cx, y: cy - r },
        { x: cx + r * Math.sin(ang), y: cy - r * Math.cos(ang) },
      ];
    }
    case 'accordion_4':
    case 'accordion_6': {
      const halfW = mode === 'accordion_4' ? size * 0.16 : size * 0.12;
      return [
        { x: cx - halfW, y: pad },
        { x: cx + halfW, y: pad },
        { x: cx + halfW, y: size - pad },
        { x: cx - halfW, y: size - pad },
      ];
    }
  }
}

/**
 * Computes a zoomed, tightly centered view transform mapping `FOLD_WEDGE_SIZE` wedge coordinates
 * onto a `canvasSize × canvasSize` preview canvas so every fold fills ~78–82% of the frame.
 */
export function computeFoldWedgeViewTransform(mode: FoldMode, canvasSize: number): FoldWedgeViewTransform {
  const poly = getFoldWedgePolygon(mode, FOLD_WEDGE_SIZE);
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const margin = canvasSize * 0.11;
  const avail = Math.max(1, canvasSize - margin * 2);
  const scale = Math.min(avail / spanX, avail / spanY);
  const drawnW = spanX * scale;
  const drawnH = spanY * scale;
  return {
    scale,
    offsetX: (canvasSize - drawnW) * 0.5 - minX * scale,
    offsetY: (canvasSize - drawnH) * 0.5 - minY * scale,
    minX,
    minY,
    maxX,
    maxY,
  };
}

export function wedgeToCanvasPoint(wx: number, wy: number, canvasSize: number, mode: FoldMode): Point2D {
  const t = computeFoldWedgeViewTransform(mode, canvasSize);
  return { x: wx * t.scale + t.offsetX, y: wy * t.scale + t.offsetY };
}

export function canvasToWedgePoint(
  canvasX: number,
  canvasY: number,
  canvasSize: number,
  mode: FoldMode
): Point2D {
  const t = computeFoldWedgeViewTransform(mode, canvasSize);
  return {
    x: Math.max(0, Math.min(FOLD_WEDGE_SIZE, Math.round((canvasX - t.offsetX) / t.scale))),
    y: Math.max(0, Math.min(FOLD_WEDGE_SIZE, Math.round((canvasY - t.offsetY) / t.scale))),
  };
}

/**
 * Returns folded spine segments in `FOLD_WEDGE_SIZE` coordinates so UI guides can highlight
 * which edges mirror when unfolded.
 */
export function getFoldCreaseEdges(mode: FoldMode): Array<[Point2D, Point2D]> {
  const poly = getFoldWedgePolygon(mode, FOLD_WEDGE_SIZE);
  switch (mode) {
    case 'fold_2':
      return [[poly[3], poly[0]]];
    case 'fold_4':
      return [
        [poly[0], poly[3]],
        [poly[3], poly[2]],
      ];
    case 'fold_6':
    case 'fold_8':
      return [
        [poly[0], poly[1]],
        [poly[0], poly[2]],
      ];
    case 'accordion_4':
    case 'accordion_6':
      return [
        [poly[0], poly[3]],
        [poly[1], poly[2]],
      ];
  }
}

function pointInPolygon(pt: Point2D, poly: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function nearestPointOnSegment(pt: Point2D, a: Point2D, b: Point2D): Point2D {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 1e-6) return { x: a.x, y: a.y };
  const t = Math.max(0, Math.min(1, ((pt.x - a.x) * abx + (pt.y - a.y) * aby) / lenSq));
  return { x: Math.round(a.x + t * abx), y: Math.round(a.y + t * aby) };
}

function getRadialSectorSpec(
  mode: FoldMode,
  size: number
): { cx: number; cy: number; r: number; ang: number } | null {
  if (mode !== 'fold_6' && mode !== 'fold_8') return null;
  const pad = Math.round(size * 0.0625);
  const cx = size * 0.5;
  const cy = size * 0.5;
  return { cx, cy, r: cx - pad, ang: mode === 'fold_6' ? Math.PI / 3 : Math.PI / 4 };
}

function isPointInFoldWedge(pt: Point2D, mode: FoldMode, size: number, poly: readonly Point2D[]): boolean {
  const sector = getRadialSectorSpec(mode, size);
  if (sector) {
    const dx = pt.x - sector.cx;
    const dy = pt.y - sector.cy;
    if (dx < 0 || dy > 0) return false;
    if (dx * dx + dy * dy > sector.r * sector.r) return false;
    return Math.atan2(dx, -dy) <= sector.ang + 1e-6;
  }
  return pointInPolygon(pt, poly);
}

function nearestPointOnFoldBoundary(
  pt: Point2D,
  mode: FoldMode,
  size: number,
  poly: readonly Point2D[]
): { point: Point2D; dist: number } {
  let bestDist = Number.POSITIVE_INFINITY;
  let bestPt: Point2D = { x: Math.round(pt.x), y: Math.round(pt.y) };
  const consider = (cand: Point2D) => {
    const dist = Math.hypot(cand.x - pt.x, cand.y - pt.y);
    if (dist < bestDist) {
      bestDist = dist;
      bestPt = cand;
    }
  };
  const sector = getRadialSectorSpec(mode, size);
  if (sector) {
    consider(nearestPointOnSegment(pt, poly[0], poly[1]));
    consider(nearestPointOnSegment(pt, poly[0], poly[2]));
    const dx = pt.x - sector.cx;
    const dy = pt.y - sector.cy;
    const rawAng = Math.atan2(dx, -dy);
    const clampedAng = Math.max(0, Math.min(sector.ang, rawAng));
    consider({
      x: Math.round(sector.cx + sector.r * Math.sin(clampedAng)),
      y: Math.round(sector.cy - sector.r * Math.cos(clampedAng)),
    });
    return { point: bestPt, dist: bestDist };
  }
  for (let i = 0; i < poly.length; i++) {
    consider(nearestPointOnSegment(pt, poly[i], poly[(i + 1) % poly.length]));
  }
  return { point: bestPt, dist: bestDist };
}

/**
 * Resolves a wedge tap/click: returns `pt` if inside the folded sheet, snaps near-edge taps onto
 * the perimeter so scalloped border punches are effortless, and ignores far-away outer mat taps.
 */
export function resolveFoldTapPoint(pt: Point2D, mode: FoldMode, snapRadius = 48): Point2D | null {
  const poly = getFoldWedgePolygon(mode, FOLD_WEDGE_SIZE);
  if (isPointInFoldWedge(pt, mode, FOLD_WEDGE_SIZE, poly)) return pt;
  const nearest = nearestPointOnFoldBoundary(pt, mode, FOLD_WEDGE_SIZE, poly);
  return nearest.dist <= snapRadius ? nearest.point : null;
}

/**
 * Keeps scissor snips child-safe: short/internal drags become an `18px` safety slit (`safetySlit: true`)
 * rather than accidentally severing the entire folded sheet.
 */
export function normalizeScissorSnip(
  rawPoints: readonly Point2D[],
  mode: FoldMode,
  size = FOLD_WEDGE_SIZE
): FoldCutOp | null {
  if (rawPoints.length < 2) return null;
  const clean = rawPoints.map((p) => ({
    x: Math.max(0, Math.min(size, Math.round(p.x))),
    y: Math.max(0, Math.min(size, Math.round(p.y))),
  }));
  const first = clean[0];
  const last = clean[clean.length - 1];
  const span = Math.hypot(last.x - first.x, last.y - first.y);
  if (span < 12) return null;

  const poly = getFoldWedgePolygon(mode, size);
  const nearOrOutsideEdge = (pt: Point2D): boolean =>
    !isPointInFoldWedge(pt, mode, size, poly) || nearestPointOnFoldBoundary(pt, mode, size, poly).dist <= 28;

  const bothNearEdge = nearOrOutsideEdge(first) && nearOrOutsideEdge(last);
  return {
    kind: 'snip',
    points: clean,
    safetySlit: !bothNearEdge,
  };
}

export interface PruneScrapsResult {
  keptPixels: number;
  prunedPixels: number;
  prunedScrapCount: number;
  scrapCentroids: Point2D[];
}

/**
 * Runs 4-connected component labeling on the unfolded cutout's alpha channel (`alpha >= 96`),
 * keeps the single main connected component (`>= 12%` of total solid area), and clears any
 * detached trim scraps while reporting confetti centroids.
 */
export function pruneDetachedCutoutScraps(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): PruneScrapsResult {
  const total = width * height;
  const labels = new Int32Array(total);
  const stack = new Int32Array(total);
  const compCounts: number[] = [0];
  const compSumX: number[] = [0];
  const compSumY: number[] = [0];
  let nextLabel = 1;

  for (let i = 0; i < total; i++) {
    if (labels[i] !== 0 || rgba[i * 4 + 3] < 96) continue;
    const label = nextLabel++;
    let count = 0;
    let sumX = 0;
    let sumY = 0;
    let sp = 0;
    stack[sp++] = i;
    labels[i] = label;

    while (sp > 0) {
      const idx = stack[--sp];
      const x = idx % width;
      const y = (idx / width) | 0;
      count++;
      sumX += x;
      sumY += y;

      if (x > 0 && labels[idx - 1] === 0 && rgba[(idx - 1) * 4 + 3] >= 96) {
        labels[idx - 1] = label;
        stack[sp++] = idx - 1;
      }
      if (x + 1 < width && labels[idx + 1] === 0 && rgba[(idx + 1) * 4 + 3] >= 96) {
        labels[idx + 1] = label;
        stack[sp++] = idx + 1;
      }
      if (y > 0 && labels[idx - width] === 0 && rgba[(idx - width) * 4 + 3] >= 96) {
        labels[idx - width] = label;
        stack[sp++] = idx - width;
      }
      if (y + 1 < height && labels[idx + width] === 0 && rgba[(idx + width) * 4 + 3] >= 96) {
        labels[idx + width] = label;
        stack[sp++] = idx + width;
      }
    }

    compCounts.push(count);
    compSumX.push(sumX);
    compSumY.push(sumY);
  }

  let bestLabel = 0;
  let bestCount = 0;
  for (let l = 1; l < compCounts.length; l++) {
    if (compCounts[l] > bestCount) {
      bestCount = compCounts[l];
      bestLabel = l;
    }
  }

  const scrapCentroids: Point2D[] = [];
  let prunedScrapCount = 0;
  for (let l = 1; l < compCounts.length; l++) {
    if (l !== bestLabel && compCounts[l] > 0) {
      prunedScrapCount++;
      scrapCentroids.push({
        x: Math.round(compSumX[l] / compCounts[l]),
        y: Math.round(compSumY[l] / compCounts[l]),
      });
    }
  }

  const hasKeptNeighbor = (idx: number): boolean => {
    if (bestLabel <= 0) return false;
    const x = idx % width;
    const y = (idx / width) | 0;
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(height - 1, y + 1);
    const x0 = Math.max(0, x - 1);
    const x1 = Math.min(width - 1, x + 1);
    for (let ny = y0; ny <= y1; ny++) {
      const row = ny * width;
      for (let nx = x0; nx <= x1; nx++) {
        if (labels[row + nx] === bestLabel) return true;
      }
    }
    return false;
  };

  let prunedPixels = 0;
  for (let i = 0; i < total; i++) {
    const lbl = labels[i];
    if (lbl === bestLabel && bestLabel > 0) continue;
    const o = i * 4;
    if (rgba[o + 3] === 0) continue;
    if (lbl === 0 && hasKeptNeighbor(i)) continue;
    rgba[o] = 0;
    rgba[o + 1] = 0;
    rgba[o + 2] = 0;
    rgba[o + 3] = 0;
    prunedPixels++;
  }

  return {
    keptPixels: bestCount,
    prunedPixels,
    prunedScrapCount,
    scrapCentroids,
  };
}
