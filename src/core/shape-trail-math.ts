import { createPrng, deriveSeed } from './prng';
import type { ShapeKind } from './types';

export const TRAIL_RAINBOW_COLORS = [
  '#EE3233',
  '#FF7A1A',
  '#FCD116',
  '#00A86B',
  '#00AEEF',
  '#7B4BB7',
  '#FF69B4',
] as const;

export interface ShapeTrailStepInput {
  kind: ShapeKind;
  hasStampPath: boolean;
  baseR: number;
  baseColor: string;
  isRainbowSwirl: boolean;
  stepIndex: number;
  moveAngle: number;
  seed: number;
}

export interface ShapeTrailStepResult {
  spacingMul: number;
  offsetPerp: number;
  rx: number;
  ry: number;
  rotationRad: number;
  opacity: number;
  color: string;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function hexToRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  const n = Number.parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) =>
    Math.round(clamp(v, 0, 255))
      .toString(16)
      .padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`.toUpperCase();
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) * 0.5;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(hDeg: number, s: number, l: number): [number, number, number] {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  if (s <= 0.0001) {
    const v = l * 255;
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t: number) => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };
  return [hue2rgb(h + 1 / 3) * 255, hue2rgb(h) * 255, hue2rgb(h - 1 / 3) * 255];
}

/**
 * Pure deterministic HSL tint shift for trail sparkle.
 * Neutral grays/whites/blacks keep low saturation instead of picking up false hue.
 */
export function shiftHexColorHsl(hex: string, hueDeltaDeg: number, lightDelta: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  if (s < 0.16) {
    // Keep neutral paper white and Charcoal Ink clean without wild hue swings
    const neutralLight =
      l > 0.9 ? clamp(l - Math.abs(lightDelta) * 0.4, 0.85, 1) : clamp(l + lightDelta * 0.6, 0.1, 0.9);
    const [nr, ng, nb] = hslToRgb(h, 0, neutralLight);
    return rgbToHex(nr, ng, nb);
  }
  const nextHue = (h + hueDeltaDeg + 360) % 360;
  const nextLight = clamp(l + lightDelta, 0.2, 0.88);
  const [rr, rg, rb] = hslToRgb(nextHue, clamp(s, 0.2, 0.98), nextLight);
  return rgbToHex(rr, rg, rb);
}

interface TrailProfile {
  spacingMul: number;
  sizeMin: number;
  sizeMax: number;
  aspectJitter: number;
  scatterMax: number;
  opacityMin: number;
  opacityMax: number;
  tiltMode: 'spin' | 'gentle' | 'upright' | 'follow' | 'full';
  tiltRange: number;
  hueRangeDeg: number;
  lightRange: number;
}

const STAMP_PROFILE: TrailProfile = {
  spacingMul: 1.2,
  sizeMin: 0.76,
  sizeMax: 1.14,
  aspectJitter: 0,
  scatterMax: 0.18,
  opacityMin: 0.76,
  opacityMax: 1.0,
  tiltMode: 'gentle',
  tiltRange: 0.26,
  hueRangeDeg: 14,
  lightRange: 0.06,
};

const DEFAULT_PROFILE: TrailProfile = {
  spacingMul: 1.1,
  sizeMin: 0.64,
  sizeMax: 1.18,
  aspectJitter: 0.06,
  scatterMax: 0.24,
  opacityMin: 0.58,
  opacityMax: 1.0,
  tiltMode: 'spin',
  tiltRange: 0.52,
  hueRangeDeg: 18,
  lightRange: 0.08,
};

const SHAPE_PROFILES: Partial<Record<ShapeKind, TrailProfile>> = {
  star: {
    spacingMul: 1.05,
    sizeMin: 0.52,
    sizeMax: 1.28,
    aspectJitter: 0,
    scatterMax: 0.4,
    opacityMin: 0.48,
    opacityMax: 1.0,
    tiltMode: 'spin',
    tiltRange: 0.9,
    hueRangeDeg: 22,
    lightRange: 0.08,
  },
  heart: {
    spacingMul: 1.14,
    sizeMin: 0.7,
    sizeMax: 1.18,
    aspectJitter: 0.04,
    scatterMax: 0.28,
    opacityMin: 0.55,
    opacityMax: 0.98,
    tiltMode: 'gentle',
    tiltRange: 0.38,
    hueRangeDeg: 14,
    lightRange: 0.07,
  },
  circle: {
    spacingMul: 0.94,
    sizeMin: 0.45,
    sizeMax: 1.28,
    aspectJitter: 0.05,
    scatterMax: 0.44,
    opacityMin: 0.38,
    opacityMax: 0.88,
    tiltMode: 'upright',
    tiltRange: 0.1,
    hueRangeDeg: 18,
    lightRange: 0.1,
  },
  flower: {
    spacingMul: 1.12,
    sizeMin: 0.66,
    sizeMax: 1.18,
    aspectJitter: 0,
    scatterMax: 0.26,
    opacityMin: 0.66,
    opacityMax: 1.0,
    tiltMode: 'full',
    tiltRange: Math.PI,
    hueRangeDeg: 20,
    lightRange: 0.08,
  },
  cloud: {
    spacingMul: 0.92,
    sizeMin: 0.85,
    sizeMax: 1.32,
    aspectJitter: 0.18,
    scatterMax: 0.24,
    opacityMin: 0.42,
    opacityMax: 0.82,
    tiltMode: 'upright',
    tiltRange: 0.08,
    hueRangeDeg: 8,
    lightRange: 0.06,
  },
  moon: {
    spacingMul: 1.12,
    sizeMin: 0.68,
    sizeMax: 1.15,
    aspectJitter: 0,
    scatterMax: 0.32,
    opacityMin: 0.55,
    opacityMax: 0.98,
    tiltMode: 'spin',
    tiltRange: 0.65,
    hueRangeDeg: 16,
    lightRange: 0.08,
  },
  arrow: {
    spacingMul: 1.15,
    sizeMin: 0.8,
    sizeMax: 1.12,
    aspectJitter: 0,
    scatterMax: 0.1,
    opacityMin: 0.62,
    opacityMax: 1.0,
    tiltMode: 'follow',
    tiltRange: 0.08,
    hueRangeDeg: 12,
    lightRange: 0.05,
  },
  rainbow_arc: {
    spacingMul: 1.06,
    sizeMin: 0.78,
    sizeMax: 1.15,
    aspectJitter: 0,
    scatterMax: 0.18,
    opacityMin: 0.68,
    opacityMax: 0.98,
    tiltMode: 'gentle',
    tiltRange: 0.28,
    hueRangeDeg: 0,
    lightRange: 0,
  },
  speech_bubble: {
    ...DEFAULT_PROFILE,
    tiltMode: 'upright',
    tiltRange: 0.14,
  },
};

/**
 * Computes deterministic, shape-specific trail rhythm, opacity shimmer, size wave,
 * rotation tilt, and subtle color variation (`REPLAY-DET-01`).
 */
export function computeShapeTrailStep(input: ShapeTrailStepInput): ShapeTrailStepResult {
  const profile = input.hasStampPath ? STAMP_PROFILE : (SHAPE_PROFILES[input.kind] ?? DEFAULT_PROFILE);
  const prng = createPrng(deriveSeed(input.seed, input.stepIndex + 1) || 1);
  const rand = () => prng.nextFloat();

  const wave = Math.sin(input.stepIndex * 0.9) * 0.5 + 0.5;
  const sizeRand = rand();
  const sizeBlend = sizeRand * 0.65 + wave * 0.35;
  const scale = profile.sizeMin + (profile.sizeMax - profile.sizeMin) * sizeBlend;
  const aspectBias = profile.aspectJitter > 0 ? 1 - profile.aspectJitter * (0.4 + rand() * 0.6) : 1;
  const rx = Math.max(12, Math.round(input.baseR * scale));
  const ry = Math.max(12, Math.round(input.baseR * scale * aspectBias));

  const signedScatter = (rand() * 2 - 1) * profile.scatterMax * input.baseR;
  const opacity = Number(
    (profile.opacityMin + (profile.opacityMax - profile.opacityMin) * (0.3 + rand() * 0.7)).toFixed(2)
  );

  let rotationRad = 0;
  if (profile.tiltMode === 'follow') {
    rotationRad = input.moveAngle + (rand() * 2 - 1) * profile.tiltRange;
  } else if (profile.tiltMode === 'full') {
    rotationRad = rand() * Math.PI * 2;
  } else {
    rotationRad = (rand() * 2 - 1) * profile.tiltRange;
  }

  let color = input.baseColor;
  if (input.isRainbowSwirl) {
    const rainbowBase =
      TRAIL_RAINBOW_COLORS[input.stepIndex % TRAIL_RAINBOW_COLORS.length] ?? input.baseColor;
    color = shiftHexColorHsl(rainbowBase, 0, (rand() * 2 - 1) * 0.06);
  } else if (profile.hueRangeDeg > 0 || profile.lightRange > 0) {
    const hueShift = (rand() * 2 - 1) * profile.hueRangeDeg;
    const lightShift = (rand() * 2 - 1) * profile.lightRange;
    color = shiftHexColorHsl(input.baseColor, hueShift, lightShift);
  }

  return {
    spacingMul: profile.spacingMul,
    offsetPerp: signedScatter,
    rx,
    ry,
    rotationRad: Number(rotationRad.toFixed(3)),
    opacity,
    color,
  };
}
