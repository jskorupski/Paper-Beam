/**
 * Deterministic 32-bit PRNG (`mulberry32`) and pure color conversion helpers (`REPLAY-DET-01`).
 */

export interface Prng {
  nextU32(): number;
  nextFloat(): number;
  range(min: number, max: number): number;
}

export function createPrng(seed: number): Prng {
  let state = seed >>> 0;
  return {
    nextU32(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (t ^ (t >>> 14)) >>> 0;
    },
    nextFloat(): number {
      return this.nextU32() / 4294967296;
    },
    range(min: number, max: number): number {
      return min + (max - min) * this.nextFloat();
    },
  };
}

export function deriveSeed(baseSeed: number, salt: number): number {
  let h = (baseSeed ^ Math.imul(salt >>> 0, 0x9e3779b9)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

const HEX_RGBA_CACHE_CAP = 32;
const hexRgbaCache = new Map<string, [number, number, number, number]>();
let lastHexKey = '';
let lastHexTuple: [number, number, number, number] | null = null;

export function hexToRgba(hex: string): [number, number, number, number] {
  if (hex === lastHexKey && lastHexTuple) {
    return lastHexTuple;
  }
  const cached = hexRgbaCache.get(hex);
  if (cached) {
    lastHexKey = hex;
    lastHexTuple = cached;
    return cached;
  }
  const clean = hex.replace('#', '').trim();
  let tuple: [number, number, number, number];
  if (clean.length === 3) {
    const r = Number.parseInt(clean[0] + clean[0], 16);
    const g = Number.parseInt(clean[1] + clean[1], 16);
    const b = Number.parseInt(clean[2] + clean[2], 16);
    tuple = [r, g, b, 255];
  } else {
    const r = Number.parseInt(clean.slice(0, 2), 16) || 0;
    const g = Number.parseInt(clean.slice(2, 4), 16) || 0;
    const b = Number.parseInt(clean.slice(4, 6), 16) || 0;
    tuple = [r, g, b, 255];
  }
  if (hexRgbaCache.size >= HEX_RGBA_CACHE_CAP) {
    const oldest = hexRgbaCache.keys().next().value;
    if (oldest !== undefined) hexRgbaCache.delete(oldest);
  }
  hexRgbaCache.set(hex, tuple);
  lastHexKey = hex;
  lastHexTuple = tuple;
  return tuple;
}

export function hslToCss(hueDeg: number, satPct = 90, lightPct = 54, alpha = 1): string {
  const h = ((hueDeg % 360) + 360) % 360;
  return `hsla(${h.toFixed(1)}, ${satPct}%, ${lightPct}%, ${alpha})`;
}
