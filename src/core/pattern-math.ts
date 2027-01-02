import { PATTERN_MAX_RADIUS, PATTERN_TILE_SIZE } from './constants';
import type { PatternTilingMode, StudioTier } from './types';

export { PATTERN_TILE_SIZE };
export const MAX_PATTERN_DAB_RADIUS_PX = PATTERN_MAX_RADIUS;

export const PATTERN_TILING_BY_TIER: Record<StudioTier, readonly PatternTilingMode[]> = {
  play: [],
  create: ['grid', 'brick', 'kaleidoscope'],
  studio: ['grid', 'brick', 'half_drop', 'kaleidoscope'],
};

export interface PatternTilePoint {
  x: number;
  y: number;
  p?: number;
}

export interface PatternTileStroke {
  points: PatternTilePoint[];
  color: string;
  sizePx: number;
  seed: number;
  erase?: boolean;
}

/**
 * Resolves pressure-modulated dab diameter for Pattern Maker (`0.58 + 0.84 * p`,
 * returning exact `sizePx` when `pressure` is omitted, non-positive, or `0.5`).
 */
export function resolvePatternStrokeSizePx(sizePx: number, pressure?: number): number {
  if (pressure === undefined || !Number.isFinite(pressure) || pressure <= 0 || pressure === 0.5) {
    return sizePx;
  }
  const clampedP = Math.max(0.001, Math.min(1, pressure));
  return sizePx * (0.58 + 0.84 * clampedP);
}

export interface WrappedStampPosition {
  x: number;
  y: number;
  copyIndex: number;
}

export function getPatternTilingsForTier(tier: StudioTier): readonly PatternTilingMode[] {
  return PATTERN_TILING_BY_TIER[tier];
}

function wrapCoord(value: number, tileSize: number): number {
  const m = value % tileSize;
  return m < 0 ? m + tileSize : m;
}

/**
 * Computes seamless modulo-wrapped stamp positions for a dab inside a `tileSize × tileSize` tile.
 * Clamps `radiusPx` to `MAX_PATTERN_DAB_RADIUS_PX` so single wrapped stamps never self-overlap identically.
 */
export function getWrappedStampPositions(
  x: number,
  y: number,
  radiusPx: number,
  tiling: PatternTilingMode,
  tileSize = PATTERN_TILE_SIZE
): WrappedStampPosition[] {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(tileSize) || tileSize <= 0) {
    return [];
  }

  const rawRadius = Number.isFinite(radiusPx) ? Math.max(0, radiusPx) : 0;
  const margin = Math.min(rawRadius, MAX_PATTERN_DAB_RADIUS_PX);
  const bx = wrapCoord(x, tileSize);
  const by = wrapCoord(y, tileSize);
  const half = tileSize * 0.5;
  const offsets = [0, -tileSize, tileSize] as const;

  const out: WrappedStampPosition[] = [];
  const seen = new Set<string>();

  const addIfVisible = (px: number, py: number): void => {
    if (px < -margin || px > tileSize + margin || py < -margin || py > tileSize + margin) {
      return;
    }
    const key = `${Math.round(px * 1000)},${Math.round(py * 1000)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ x: px, y: py, copyIndex: out.length });
  };

  if (tiling === 'grid') {
    for (const dy of offsets) {
      for (const dx of offsets) {
        addIfVisible(bx + dx, by + dy);
      }
    }
    return out;
  }

  if (tiling === 'brick') {
    for (const dx of offsets) {
      addIfVisible(bx + dx, by);
    }
    for (const dy of [-tileSize, tileSize] as const) {
      for (const shiftX of [half, -half] as const) {
        for (const dx of offsets) {
          addIfVisible(bx + dx + shiftX, by + dy);
        }
      }
    }
    return out;
  }

  if (tiling === 'half_drop') {
    for (const dy of offsets) {
      addIfVisible(bx, by + dy);
    }
    for (const dx of [-tileSize, tileSize] as const) {
      for (const shiftY of [half, -half] as const) {
        for (const dy of offsets) {
          addIfVisible(bx + dx, by + dy + shiftY);
        }
      }
    }
    return out;
  }

  // 'kaleidoscope': 4-way reflection + periodic edge wraps
  const mirrorSeeds = [
    { sx: bx, sy: by },
    { sx: tileSize - bx, sy: by },
    { sx: bx, sy: tileSize - by },
    { sx: tileSize - bx, sy: tileSize - by },
  ];
  for (const seed of mirrorSeeds) {
    addIfVisible(seed.sx, seed.sy);
  }
  for (const seed of mirrorSeeds) {
    for (const dy of offsets) {
      for (const dx of offsets) {
        addIfVisible(seed.sx + dx, seed.sy + dy);
      }
    }
  }
  return out;
}
