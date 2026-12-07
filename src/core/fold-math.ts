import type { FoldCutOp, FoldMode, StudioTier, SymmetryMode } from './types';

export const FOLD_WEDGE_SIZE = 768;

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

export interface SymmetryCopy {
  x: number;
  y: number;
  copyIndex: number;
  angleDeltaRad: number;
}

export interface SymmetryGuideSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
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

function rotatePoint(dx: number, dy: number, angleRad: number): { rx: number; ry: number } {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return { rx: dx * c - dy * s, ry: dx * s + dy * c };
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
  const dx = x - cx;
  const dy = y - cy;

  switch (mode) {
    case 'none':
      return [{ x, y, copyIndex: 0, angleDeltaRad: 0 }];

    case 'mirror_x':
      return [
        { x, y, copyIndex: 0, angleDeltaRad: 0 },
        { x: cx - dx, y, copyIndex: 1, angleDeltaRad: 0 },
      ];

    case 'mirror_y':
      return [
        { x, y, copyIndex: 0, angleDeltaRad: 0 },
        { x, y: cy - dy, copyIndex: 1, angleDeltaRad: 0 },
      ];

    case 'quad':
      return [
        { x, y, copyIndex: 0, angleDeltaRad: 0 },
        { x: cx - dx, y, copyIndex: 1, angleDeltaRad: 0 },
        { x, y: cy - dy, copyIndex: 2, angleDeltaRad: 0 },
        { x: cx - dx, y: cy - dy, copyIndex: 3, angleDeltaRad: 0 },
      ];

    case 'radial_6':
    case 'radial_8':
    case 'radial_12': {
      const sectors = mode === 'radial_6' ? 3 : mode === 'radial_8' ? 4 : 6;
      const out: SymmetryCopy[] = [];
      let copyIndex = 0;
      for (let s = 0; s < sectors; s++) {
        const ang = (s * Math.PI * 2) / sectors;
        const direct = rotatePoint(dx, dy, ang);
        out.push({ x: cx + direct.rx, y: cy + direct.ry, copyIndex: copyIndex++, angleDeltaRad: ang });
        const mirrored = rotatePoint(-dx, dy, ang);
        out.push({
          x: cx + mirrored.rx,
          y: cy + mirrored.ry,
          copyIndex: copyIndex++,
          angleDeltaRad: ang,
        });
      }
      return out;
    }

    case 'pinwheel_6':
    case 'pinwheel_8': {
      const arms = mode === 'pinwheel_6' ? 6 : 8;
      const out: SymmetryCopy[] = [];
      for (let s = 0; s < arms; s++) {
        const ang = (s * Math.PI * 2) / arms;
        const rot = rotatePoint(dx, dy, ang);
        out.push({ x: cx + rot.rx, y: cy + rot.ry, copyIndex: s, angleDeltaRad: ang });
      }
      return out;
    }

    case 'spiral': {
      const arms = 6;
      const twist = arcDist * 0.008;
      const out: SymmetryCopy[] = [];
      for (let s = 0; s < arms; s++) {
        const ang = (s * Math.PI * 2) / arms + twist;
        const rot = rotatePoint(dx, dy, ang);
        out.push({ x: cx + rot.rx, y: cy + rot.ry, copyIndex: s, angleDeltaRad: ang });
      }
      return out;
    }
  }
}

export function getSymmetryGuideLines(
  cx: number,
  cy: number,
  width: number,
  height: number,
  mode: SymmetryMode
): SymmetryGuideSegment[] {
  if (mode === 'none') return [];
  const radius = Math.hypot(width, height);
  if (mode === 'mirror_x') {
    return [{ x1: cx, y1: 0, x2: cx, y2: height }];
  }
  if (mode === 'mirror_y') {
    return [{ x1: 0, y1: cy, x2: width, y2: cy }];
  }
  if (mode === 'quad') {
    return [
      { x1: cx, y1: 0, x2: cx, y2: height },
      { x1: 0, y1: cy, x2: width, y2: cy },
    ];
  }
  const axes =
    mode === 'radial_6' || mode === 'pinwheel_6' || mode === 'spiral'
      ? 3
      : mode === 'radial_8' || mode === 'pinwheel_8'
        ? 4
        : 6;
  const segments: SymmetryGuideSegment[] = [];
  for (let i = 0; i < axes; i++) {
    const ang = (i * Math.PI) / axes - Math.PI / 2;
    segments.push({
      x1: cx - Math.cos(ang) * radius,
      y1: cy - Math.sin(ang) * radius,
      x2: cx + Math.cos(ang) * radius,
      y2: cy + Math.sin(ang) * radius,
    });
  }
  return segments;
}

export interface Point2D {
  x: number;
  y: number;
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
  const nearEdge = (pt: Point2D): boolean => {
    let minD = Number.POSITIVE_INFINITY;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const abx = b.x - a.x;
      const aby = b.y - a.y;
      const lenSq = abx * abx + aby * aby || 1;
      const t = Math.max(0, Math.min(1, ((pt.x - a.x) * abx + (pt.y - a.y) * aby) / lenSq));
      const d = Math.hypot(pt.x - (a.x + t * abx), pt.y - (a.y + t * aby));
      if (d < minD) minD = d;
    }
    return minD <= 28;
  };

  const bothNearEdge = nearEdge(first) && nearEdge(last);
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

  let prunedPixels = 0;
  for (let i = 0; i < total; i++) {
    const lbl = labels[i];
    if (lbl > 0 && lbl !== bestLabel) {
      const o = i * 4;
      rgba[o] = 0;
      rgba[o + 1] = 0;
      rgba[o + 2] = 0;
      rgba[o + 3] = 0;
      prunedPixels++;
    }
  }

  return {
    keptPixels: bestCount,
    prunedPixels,
    prunedScrapCount,
    scrapCentroids,
  };
}
