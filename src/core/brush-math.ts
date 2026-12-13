import { hexToRgba } from './prng';
import type { BrushSizePreset, BrushToolId } from './types';

export interface BrushSpec {
  id: BrushToolId;
  spacingFactor: number;
  isWetComposite: boolean;
  supportsTiltRub: boolean;
  defaultAlpha: number;
}

/** Studio tier tools that support Crisp (`sharp`) vs Feathered (`soft`) edge profiles. */
export const EDGE_SOFTNESS_TOOLS: ReadonlySet<BrushToolId> = new Set([
  'marker',
  'watercolor',
  'fineliner',
  'spray',
  'eraser',
]);

/** Tools whose mark is unaffected by stroke opacity controls (`bucket`, `eyedropper`, `eraser`). */
export const OPACITY_HIDDEN_TOOLS: ReadonlySet<BrushToolId> = new Set(['bucket', 'eyedropper', 'eraser']);

export const BRUSH_SPECS: Record<BrushToolId, BrushSpec> = {
  crayon: {
    id: 'crayon',
    spacingFactor: 0.22,
    isWetComposite: false,
    supportsTiltRub: true,
    defaultAlpha: 0.94,
  },
  marker: {
    id: 'marker',
    spacingFactor: 0.14,
    isWetComposite: true,
    supportsTiltRub: false,
    defaultAlpha: 0.78,
  },
  watercolor: {
    id: 'watercolor',
    spacingFactor: 0.24,
    isWetComposite: true,
    supportsTiltRub: false,
    defaultAlpha: 0.42,
  },
  rainbow_glitter: {
    id: 'rainbow_glitter',
    spacingFactor: 0.18,
    isWetComposite: false,
    supportsTiltRub: false,
    defaultAlpha: 0.96,
  },
  bucket: {
    id: 'bucket',
    spacingFactor: 1.0,
    isWetComposite: false,
    supportsTiltRub: false,
    defaultAlpha: 1.0,
  },
  eraser: {
    id: 'eraser',
    spacingFactor: 0.16,
    isWetComposite: true,
    supportsTiltRub: false,
    defaultAlpha: 1.0,
  },
  chalk: {
    id: 'chalk',
    spacingFactor: 0.34,
    isWetComposite: false,
    supportsTiltRub: true,
    defaultAlpha: 0.9,
  },
  spray: {
    id: 'spray',
    spacingFactor: 0.34,
    isWetComposite: false,
    supportsTiltRub: false,
    defaultAlpha: 0.84,
  },
  eyedropper: {
    id: 'eyedropper',
    spacingFactor: 1.0,
    isWetComposite: false,
    supportsTiltRub: false,
    defaultAlpha: 1.0,
  },
  pattern_brush: {
    id: 'pattern_brush',
    spacingFactor: 0.18,
    isWetComposite: true,
    supportsTiltRub: false,
    defaultAlpha: 0.96,
  },
  fineliner: {
    id: 'fineliner',
    spacingFactor: 0.12,
    isWetComposite: false,
    supportsTiltRub: false,
    defaultAlpha: 1.0,
  },
  smudge: {
    id: 'smudge',
    spacingFactor: 0.38,
    isWetComposite: false,
    supportsTiltRub: false,
    defaultAlpha: 0.55,
  },
};

export const MIN_STUDIO_BRUSH_SIZE_PX = 3;
export const MAX_STUDIO_BRUSH_SIZE_PX = 96;

export const SIZE_PEBBLE_PX: Record<BrushSizePreset, number> = {
  s: 9,
  m: 26,
  l: 48,
  xl: 72,
};

export interface DabGeometry {
  radiusX: number;
  radiusY: number;
  angleRad: number;
  alpha: number;
  toothThreshold: number;
}

/**
 * Computes responsive dab geometry from pressure, stylus tilt, and finger velocity.
 */
export function computeDabGeometry(
  tool: BrushToolId,
  baseSizePx: number,
  baseOpacity: number,
  pressure: number,
  tiltMag: number,
  tiltAzimuth: number,
  velocityPxPerMs: number
): DabGeometry {
  const spec = BRUSH_SPECS[tool];
  const baseRadius = Math.max(1.5, baseSizePx * 0.5);
  const effectivePressure = pressure > 0 ? pressure : 0.5;

  let radiusScale = 0.72 + 0.56 * effectivePressure ** 0.8;
  if (tool === 'fineliner') {
    const velTaper = Math.max(0.36, 1.15 - Math.min(velocityPxPerMs, 1.8) * 0.44);
    radiusScale *= velTaper;
  } else if (tool === 'watercolor' && pressure === 0.5) {
    const slowSwell = 1.0 + Math.max(0, 0.24 - velocityPxPerMs * 0.28);
    radiusScale *= slowSwell;
  }

  let radiusX = baseRadius * radiusScale;
  let radiusY = radiusX;
  let toothThreshold = Math.round(90 - effectivePressure * 55);

  if (spec.supportsTiltRub && tiltMag > 0.35) {
    radiusX *= 1 + 1.6 * tiltMag;
    radiusY *= 0.78;
    toothThreshold = Math.min(180, toothThreshold + Math.round(tiltMag * 55));
  }

  const alpha = Math.max(
    0.08,
    Math.min(1, spec.defaultAlpha * baseOpacity * (0.65 + 0.35 * effectivePressure))
  );

  return {
    radiusX,
    radiusY,
    angleRad: tiltAzimuth,
    alpha,
    toothThreshold,
  };
}

/**
 * Computes multi-finger parallel rainbow hue so simultaneous fingers paint distinct rainbow bands.
 */
export function computeRainbowHue(slotIndex: number, arcDist: number, baseSeed: number): number {
  const baseHue = ((baseSeed % 360) + slotIndex * 72) % 360;
  return (baseHue + arcDist * 0.42) % 360;
}

export function getDabStepPx(tool: BrushToolId, sizePx: number): number {
  const spec = BRUSH_SPECS[tool];
  return Math.max(1.25, Math.min(18, sizePx * 0.5 * spec.spacingFactor));
}

/**
 * Returns worst-case logical half-extent padding (px) around a dab center for tile checkout,
 * dirty-rect bounds, and CoW undo snapshots across tilt/spray/chalk extents.
 */
export function getBrushDabMarginPx(tool: BrushToolId, sizePx: number): number {
  if (tool === 'chalk') return Math.ceil(sizePx * 2.6) + 12;
  if (tool === 'crayon') return Math.ceil(sizePx * 1.9) + 10;
  if (tool === 'spray') return Math.ceil(sizePx * 1.5) + 10;
  return Math.ceil(sizePx * 1.25) + 10;
}

/**
 * Tighter per-dab half-extent padding (px) for `128x128` `WetTilePool` checkouts so
 * marker and wet strokes do not spill into excess neighbor tiles (`GPU-FBO-01`).
 */
export function getWetTileDabMarginPx(tool: BrushToolId, sizePx: number): number {
  if (tool === 'marker') return Math.ceil(sizePx * 0.74) + 4;
  if (tool === 'eraser' || tool === 'pattern_brush') return Math.ceil(sizePx * 0.68) + 4;
  if (tool === 'watercolor') return Math.ceil(sizePx * 0.95) + 6;
  return getBrushDabMarginPx(tool, sizePx);
}

function isNearWhiteInk(color?: string): boolean {
  if (!color) return false;
  const [r, g, b] = hexToRgba(color);
  return Math.min(r, g, b) > 220;
}

export function getWetCompositeOp(tool: BrushToolId, color?: string): GlobalCompositeOperation {
  if (tool === 'eraser') return 'destination-out';
  if ((tool === 'marker' || tool === 'watercolor') && !isNearWhiteInk(color)) {
    return 'multiply';
  }
  return 'source-over';
}

export function getWetCommitAlpha(tool: BrushToolId, opacity: number): number {
  const spec = BRUSH_SPECS[tool];
  return spec.isWetComposite ? spec.defaultAlpha * opacity : 1;
}

/**
 * Two-pass hybrid glaze sequence for Marker so later strokes visually layer on top of earlier ones
 * with translucent vibrancy instead of purely commutative `multiply` darkening (`FLICKER-ZERO-01`).
 */
export function getMarkerGlazePasses(
  color: string | undefined,
  opacity: number
): Array<{ op: GlobalCompositeOperation; alpha: number }> {
  if (!isNearWhiteInk(color)) {
    return [
      { op: 'multiply', alpha: Math.max(0.04, Math.min(0.95, 0.22 * opacity)) },
      { op: 'source-over', alpha: Math.max(0.06, Math.min(0.96, 0.72 * opacity)) },
    ];
  }
  return [{ op: 'source-over', alpha: getWetCommitAlpha('marker', opacity) }];
}
