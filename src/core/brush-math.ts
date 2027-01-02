import { hexToRgba } from './prng';
import {
  type AnchoredPressureCurve,
  createAnchoredPressureCurve,
  evalAnchoredPressureCurve,
} from './stylus-telemetry';
import type { BrushEdgeMode, BrushSizePreset, BrushToolId, StudioPreferences } from './types';

export interface BrushSpec {
  id: BrushToolId;
  spacingFactor: number;
  isWetComposite: boolean;
  supportsTiltRub: boolean;
  defaultAlpha: number;
}

/** Tools whose mark does not depend on brush radius (`bucket`, `eyedropper`). */
export const SIZE_HIDDEN_TOOLS: ReadonlySet<BrushToolId> = new Set(['bucket', 'eyedropper']);

/** Studio tier tools that support Sharp vs Soft edge profiles (`marker`, `watercolor`, `spray`, `eraser`). */
export const EDGE_SOFTNESS_TOOLS: ReadonlySet<BrushToolId> = new Set([
  'marker',
  'watercolor',
  'spray',
  'eraser',
]);

/** Tools whose mark is unaffected by stroke opacity controls (`bucket`, `eyedropper`, `eraser`). */
export const OPACITY_HIDDEN_TOOLS: ReadonlySet<BrushToolId> = new Set(['bucket', 'eyedropper', 'eraser']);

/** Resolves effective opacity for a tool, locking Play and opacity-hidden tools strictly to 1. */
export function resolveEffectiveToolOpacity(
  prefs: Pick<StudioPreferences, 'tier' | 'activeTool' | 'brushOpacity' | 'toolOpacities'>,
  tool: BrushToolId = prefs.activeTool
): number {
  if (prefs.tier === 'play' || OPACITY_HIDDEN_TOOLS.has(tool)) return 1;
  const perTool = prefs.toolOpacities?.[tool];
  if (typeof perTool === 'number' && Number.isFinite(perTool) && perTool >= 0.1 && perTool <= 1) {
    return perTool;
  }
  return 1;
}

/** Resolves effective edge profile for a tool, gating `Soft` strictly to supported Studio tools. */
export function resolveEffectiveToolEdge(
  prefs: Pick<StudioPreferences, 'tier' | 'activeTool' | 'brushEdge' | 'toolEdges'>,
  tool: BrushToolId = prefs.activeTool
): BrushEdgeMode {
  if (prefs.tier !== 'studio' || !EDGE_SOFTNESS_TOOLS.has(tool)) return 'sharp';
  return prefs.toolEdges?.[tool] === 'soft' ? 'soft' : 'sharp';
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

const ANCHORED_RADIUS_BASE = 0.72 + 0.56 * 0.5 ** 0.8;
const ANCHORED_ALPHA_BASE = 0.825;

const TOOL_RADIUS_CURVES: Record<BrushToolId, AnchoredPressureCurve> = {
  crayon: createAnchoredPressureCurve(0.72, 1.24),
  chalk: createAnchoredPressureCurve(0.74, 1.24),
  marker: createAnchoredPressureCurve(0.78, 1.2),
  watercolor: createAnchoredPressureCurve(0.64, 1.32),
  fineliner: createAnchoredPressureCurve(0.48, 1.42),
  rainbow_glitter: createAnchoredPressureCurve(0.68, 1.28),
  spray: createAnchoredPressureCurve(0.7, 1.26),
  pattern_brush: createAnchoredPressureCurve(0.68, 1.26),
  smudge: createAnchoredPressureCurve(0.72, 1.22),
  eraser: createAnchoredPressureCurve(0.7, 1.26),
  bucket: createAnchoredPressureCurve(0.72, 1.24),
  eyedropper: createAnchoredPressureCurve(0.72, 1.24),
};

const SOFT_MARKER_RADIUS_CURVE = createAnchoredPressureCurve(0.7, 1.24);

const TOOL_ALPHA_CURVES: Partial<Record<BrushToolId, AnchoredPressureCurve>> = {
  crayon: createAnchoredPressureCurve(0.62, 1.21),
  chalk: createAnchoredPressureCurve(0.58, 1.21),
  fineliner: createAnchoredPressureCurve(0.78, 1.21),
  spray: createAnchoredPressureCurve(0.5, 1.21),
  rainbow_glitter: createAnchoredPressureCurve(0.85, 1.21),
};

export interface DabGeometry {
  radiusX: number;
  radiusY: number;
  angleRad: number;
  alpha: number;
  toothThreshold: number;
}

export function computeDabGeometryInto(
  tool: BrushToolId,
  baseSizePx: number,
  baseOpacity: number,
  pressure: number,
  tiltMag: number,
  tiltAzimuth: number,
  velocityPxPerMs: number,
  out: DabGeometry,
  brushEdge?: BrushEdgeMode
): DabGeometry {
  const spec = BRUSH_SPECS[tool];
  const baseRadius = Math.max(1.5, baseSizePx * 0.5);
  const effectivePressure = pressure > 0 ? pressure : 0.5;
  const isNeutralAnchor = effectivePressure === 0.5 && tiltMag <= 0.35;

  let radiusScale: number;
  if (isNeutralAnchor) {
    radiusScale = ANCHORED_RADIUS_BASE;
  } else {
    const curve =
      tool === 'marker' && brushEdge === 'soft' ? SOFT_MARKER_RADIUS_CURVE : TOOL_RADIUS_CURVES[tool];
    radiusScale = ANCHORED_RADIUS_BASE * evalAnchoredPressureCurve(curve, effectivePressure);
  }

  if (tool === 'fineliner') {
    const velTaper = Math.max(0.36, 1.15 - Math.min(velocityPxPerMs, 1.8) * 0.44);
    radiusScale *= velTaper;
  } else if (tool === 'watercolor') {
    const touchLike = Math.max(0, 1 - Math.abs(effectivePressure - 0.5) / 0.08);
    if (touchLike > 0) {
      const slowSwell = 1.0 + Math.max(0, 0.24 - velocityPxPerMs * 0.28) * touchLike;
      radiusScale *= slowSwell;
    }
  }

  let radiusX = tool === 'fineliner' ? Math.max(0.75, baseRadius * radiusScale) : baseRadius * radiusScale;
  let radiusY = radiusX;
  let toothThreshold = Math.round(90 - effectivePressure * 55);

  if (tiltMag > 0.35) {
    const tiltNorm = Math.min(1, (tiltMag - 0.35) / 0.65);
    if (spec.supportsTiltRub) {
      radiusX *= 1 + 1.45 * tiltNorm;
      radiusY *= 1 - 0.22 * tiltNorm;
      toothThreshold = Math.min(180, toothThreshold + Math.round(tiltNorm * 65));
    } else if (tool === 'watercolor') {
      const spread = 1 + 0.12 * tiltNorm;
      radiusX *= spread;
      radiusY *= spread;
    } else if (tool === 'spray') {
      const flare = 1 + 0.18 * tiltNorm;
      radiusX *= flare;
      radiusY *= flare;
    }
  }

  let alphaScale: number;
  if (isNeutralAnchor) {
    alphaScale = ANCHORED_ALPHA_BASE;
  } else {
    const alphaCurve = TOOL_ALPHA_CURVES[tool];
    alphaScale = alphaCurve
      ? ANCHORED_ALPHA_BASE * evalAnchoredPressureCurve(alphaCurve, effectivePressure)
      : 0.65 + 0.35 * effectivePressure;
  }

  let alpha = Math.max(0.08, Math.min(1, spec.defaultAlpha * baseOpacity * alphaScale));
  if (tool === 'rainbow_glitter' && !isNeutralAnchor) {
    alpha = Math.max(Math.min(1, 0.75 * baseOpacity), alpha);
  }

  out.radiusX = radiusX;
  out.radiusY = radiusY;
  out.angleRad = tiltAzimuth;
  out.alpha = alpha;
  out.toothThreshold = toothThreshold;
  return out;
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
  velocityPxPerMs: number,
  brushEdge?: BrushEdgeMode
): DabGeometry {
  return computeDabGeometryInto(
    tool,
    baseSizePx,
    baseOpacity,
    pressure,
    tiltMag,
    tiltAzimuth,
    velocityPxPerMs,
    { radiusX: 0, radiusY: 0, angleRad: 0, alpha: 1, toothThreshold: 0 },
    brushEdge
  );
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
  if (tool === 'chalk') return Math.ceil(sizePx * 3.4) + 12;
  if (tool === 'crayon') return Math.ceil(sizePx * 2.0) + 10;
  if (tool === 'spray') return Math.ceil(sizePx * 1.65) + 10;
  if (tool === 'watercolor') return Math.ceil(sizePx * 1.28) + 10;
  return Math.ceil(sizePx * 1.25) + 10;
}

/**
 * Tighter per-dab half-extent padding (px) for `128x128` `WetTilePool` checkouts so
 * marker and wet strokes do not spill into excess neighbor tiles (`GPU-FBO-01`).
 */
export function getWetTileDabMarginPx(tool: BrushToolId, sizePx: number): number {
  if (tool === 'marker') return Math.ceil(sizePx * 0.76) + 6;
  if (tool === 'eraser' || tool === 'pattern_brush') return Math.ceil(sizePx * 0.72) + 6;
  if (tool === 'watercolor') return Math.ceil(sizePx * 1.18) + 8;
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

/**
 * Determines whether a stroke must be isolated in `WetTilePool` before single-pass compositing.
 * Routes dry brushes (< 100% opacity) through `WetTilePool` so translucent strokes never blotch on overlap.
 */
export function shouldUseWetTileComposite(tool: BrushToolId, opacity: number, hasClipMask: boolean): boolean {
  if (BRUSH_SPECS[tool].isWetComposite || hasClipMask) return true;
  return tool !== 'smudge' && opacity < 0.99;
}

/**
 * Returns per-dab opacity passed into `renderBrushDab`: wet-pooled strokes render texture dabs at
 * full opacity inside the pool and apply stroke opacity once on commit/preview.
 */
export function getWetDabOpacity(tool: BrushToolId, opacity: number): number {
  return tool === 'smudge' ? opacity : 1;
}

/** Maps Studio Blend slider opacity (`0.15..1`) smoothly across blend transfer strength (`0.10..0.72`). */
export function computeSmudgeTransferAlpha(opacity: number): number {
  const clamped = Math.max(0.15, Math.min(1, opacity));
  return 0.1 + ((clamped - 0.15) / 0.85) * 0.62;
}

export function getWetCommitAlpha(tool: BrushToolId, opacity: number): number {
  const spec = BRUSH_SPECS[tool];
  if (spec.isWetComposite) return spec.defaultAlpha * opacity;
  if (tool === 'smudge') return 1;
  return Math.max(0.05, Math.min(1, opacity));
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
