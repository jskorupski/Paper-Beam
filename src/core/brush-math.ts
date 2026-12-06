import type { BrushSizePreset, BrushToolId } from './types';

export interface BrushSpec {
  id: BrushToolId;
  spacingFactor: number;
  isWetComposite: boolean;
  supportsTiltRub: boolean;
  defaultAlpha: number;
}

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
    spacingFactor: 0.15,
    isWetComposite: true,
    supportsTiltRub: false,
    defaultAlpha: 0.82,
  },
  watercolor: {
    id: 'watercolor',
    spacingFactor: 0.26,
    isWetComposite: true,
    supportsTiltRub: false,
    defaultAlpha: 0.65,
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
    isWetComposite: false,
    supportsTiltRub: false,
    defaultAlpha: 1.0,
  },
  chalk: {
    id: 'chalk',
    spacingFactor: 0.25,
    isWetComposite: false,
    supportsTiltRub: true,
    defaultAlpha: 0.88,
  },
  spray: {
    id: 'spray',
    spacingFactor: 0.45,
    isWetComposite: false,
    supportsTiltRub: false,
    defaultAlpha: 0.65,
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
    isWetComposite: false,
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
    spacingFactor: 0.2,
    isWetComposite: false,
    supportsTiltRub: false,
    defaultAlpha: 0.55,
  },
};

export const SIZE_PEBBLE_PX: Record<BrushSizePreset, number> = {
  s: 12,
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
    const velTaper = Math.max(0.42, 1.0 - Math.min(velocityPxPerMs, 1.6) * 0.35);
    radiusScale *= velTaper;
  } else if (tool === 'watercolor' && pressure === 0.5) {
    const slowSwell = 1.0 + Math.max(0, 0.22 - velocityPxPerMs * 0.25);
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
