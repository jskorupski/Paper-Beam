import { isSpiralSymmetryMode, VORTEX_RADIAL_BASE } from './fold-math';
import type { SymmetryMode } from './types';

export interface SymmetryGuideSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export type SymmetryGuideCurve = ReadonlyArray<{ x: number; y: number }>;

const GUIDE_LINE_CACHE = new Map<string, SymmetryGuideSegment[]>();
const GUIDE_CURVE_CACHE = new Map<string, SymmetryGuideCurve[]>();

/** Returns cached straight symmetry guide axes for display overlays. */
export function getSymmetryGuideLines(
  cx: number,
  cy: number,
  width: number,
  height: number,
  mode: SymmetryMode
): SymmetryGuideSegment[] {
  if (mode === 'none') return [];
  const cacheKey = `${cx}:${cy}:${width}:${height}:${mode}`;
  const cached = GUIDE_LINE_CACHE.get(cacheKey);
  if (cached) return cached;

  const radius = Math.hypot(width, height);
  let segments: SymmetryGuideSegment[];
  if (mode === 'mirror_x') {
    segments = [{ x1: cx, y1: 0, x2: cx, y2: height }];
  } else if (mode === 'mirror_y') {
    segments = [{ x1: 0, y1: cy, x2: width, y2: cy }];
  } else if (mode === 'quad') {
    segments = [
      { x1: cx, y1: 0, x2: cx, y2: height },
      { x1: 0, y1: cy, x2: width, y2: cy },
    ];
  } else {
    const axes =
      mode === 'radial_6' || mode === 'pinwheel_6' || isSpiralSymmetryMode(mode)
        ? 3
        : mode === 'radial_8' || mode === 'pinwheel_8'
          ? 4
          : 6;
    segments = [];
    for (let i = 0; i < axes; i++) {
      const ang = (i * Math.PI) / axes - Math.PI / 2;
      segments.push({
        x1: cx - Math.cos(ang) * radius,
        y1: cy - Math.sin(ang) * radius,
        x2: cx + Math.cos(ang) * radius,
        y2: cy + Math.sin(ang) * radius,
      });
    }
  }
  if (GUIDE_LINE_CACHE.size > 24) GUIDE_LINE_CACHE.clear();
  GUIDE_LINE_CACHE.set(cacheKey, segments);
  return segments;
}

/**
 * Generates curved dashed guide arcs for the 4 spiral symmetry modes (`[]` for non-spiral modes).
 */
export function getSymmetryGuideCurves(
  cx: number,
  cy: number,
  width: number,
  height: number,
  mode: SymmetryMode
): readonly SymmetryGuideCurve[] {
  if (!isSpiralSymmetryMode(mode)) return [];
  const cacheKey = `${cx}:${cy}:${width}:${height}:${mode}`;
  const cached = GUIDE_CURVE_CACHE.get(cacheKey);
  if (cached) return cached;

  const maxR = Math.hypot(width * 0.5, height * 0.5) * 0.96;
  const curves: SymmetryGuideCurve[] = [];

  if (mode === 'spiral_vortex') {
    const armCount = 3;
    const baseR = Math.max(18, Math.min(width, height) * 0.032);
    const steps = 42;
    for (let a = 0; a < armCount; a++) {
      const startAng = (a * Math.PI * 2) / armCount - Math.PI / 2;
      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i <= steps; i++) {
        const theta = (i / steps) * (Math.PI * 3.1);
        const r = baseR * VORTEX_RADIAL_BASE ** ((theta * 3) / Math.PI);
        if (r > maxR) break;
        const ang = startAng + theta;
        pts.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r });
      }
      if (pts.length >= 2) curves.push(pts);
    }
  } else {
    const armCount = 6;
    const steps = 28;
    const maxTwist = mode === 'spiral_double' ? Math.PI * 0.58 : Math.PI * 0.68;
    for (let a = 0; a < armCount; a++) {
      const baseAng = (a * Math.PI * 2) / armCount - Math.PI / 2;
      const dir = mode === 'spiral_ccw' ? -1 : mode === 'spiral_double' ? (a % 2 === 0 ? 1 : -1) : 1;
      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const r = t * maxR;
        const ang = baseAng + dir * t * maxTwist;
        pts.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r });
      }
      curves.push(pts);
    }
  }

  if (GUIDE_CURVE_CACHE.size > 24) GUIDE_CURVE_CACHE.clear();
  GUIDE_CURVE_CACHE.set(cacheKey, curves);
  return curves;
}
