import { PAPER_STOCKS } from '../core/color-palettes';
import { createPrng, hexToRgba } from '../core/prng';
import type { PaperId } from '../core/types';

const TEX_SIZE = 256;
const MAX_TINTED_TOOTH_TILES = 16;

type ToothMaskKind = 'crayon' | 'crayon_light' | 'chalk';

let cachedHeightmap: Uint8Array | null = null;
const cachedPaperCanvases = new Map<PaperId, HTMLCanvasElement>();
const tintedToothTiles = new Map<string, HTMLCanvasElement>();
let lastTooth0Kind: ToothMaskKind | '' = '';
let lastTooth0R = -1;
let lastTooth0G = -1;
let lastTooth0B = -1;
let lastTooth0Tile: HTMLCanvasElement | null = null;
let lastTooth1Kind: ToothMaskKind | '' = '';
let lastTooth1R = -1;
let lastTooth1G = -1;
let lastTooth1B = -1;
let lastTooth1Tile: HTMLCanvasElement | null = null;
let cachedCrayonMask: HTMLCanvasElement | null = null;
let cachedCrayonLightMask: HTMLCanvasElement | null = null;
let cachedChalkMask: HTMLCanvasElement | null = null;
let cachedWatercolorMask: HTMLCanvasElement | null = null;
let cachedEmbossTile: HTMLCanvasElement | null = null;

const maskPatternCache = new WeakMap<CanvasRenderingContext2D, WeakMap<HTMLCanvasElement, CanvasPattern>>();

function sampleWrappedBilinear(
  grid: Uint8Array,
  gridSize: number,
  x: number,
  y: number,
  div: number
): number {
  const gx = Math.floor(x / div) % gridSize;
  const gy = Math.floor(y / div) % gridSize;
  const gxNext = (gx + 1) % gridSize;
  const gyNext = (gy + 1) % gridSize;
  const fx = (x % div) / div;
  const fy = (y % div) / div;
  const c00 = grid[gy * gridSize + gx];
  const c10 = grid[gy * gridSize + gxNext];
  const c01 = grid[gyNext * gridSize + gx];
  const c11 = grid[gyNext * gridSize + gxNext];
  const top = c00 + (c10 - c00) * fx;
  const bot = c01 + (c11 - c01) * fx;
  return top + (bot - top) * fy;
}

/**
 * Deterministic 3-octave tileable `256x256` paper-tooth heightmap (`0..255`, ~45% valleys `< 115`).
 */
export function getPaperHeightmap(): Uint8Array {
  if (cachedHeightmap) return cachedHeightmap;
  const rng = createPrng(0x50415045);

  const coarseGrid = new Uint8Array(16 * 16);
  for (let i = 0; i < coarseGrid.length; i++) {
    coarseGrid[i] = Math.floor(rng.nextFloat() * 255);
  }
  const medGrid = new Uint8Array(64 * 64);
  for (let i = 0; i < medGrid.length; i++) {
    medGrid[i] = Math.floor(rng.nextFloat() * 255);
  }

  const raw = new Float32Array(TEX_SIZE * TEX_SIZE);
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (let y = 0; y < TEX_SIZE; y++) {
    for (let x = 0; x < TEX_SIZE; x++) {
      const dimples = sampleWrappedBilinear(coarseGrid, 16, x, y, 16);
      const tooth = sampleWrappedBilinear(medGrid, 64, x, y, 4);
      const fiber = rng.nextFloat() * 255;
      const weave = Math.sin(((x + y) * Math.PI * 2) / 16) * 18 + Math.cos(((x - y) * Math.PI * 2) / 16) * 14;
      const combined = dimples * 0.34 + tooth * 0.44 + fiber * 0.22 + weave;
      const idx = y * TEX_SIZE + x;
      raw[idx] = combined;
      if (combined < minVal) minVal = combined;
      if (combined > maxVal) maxVal = combined;
    }
  }

  const span = Math.max(1, maxVal - minVal);
  const map = new Uint8Array(TEX_SIZE * TEX_SIZE);
  for (let i = 0; i < raw.length; i++) {
    map[i] = Math.max(0, Math.min(255, Math.round(((raw[i] - minVal) / span) * 255)));
  }
  cachedHeightmap = map;
  return map;
}

function getOrCreateCachedPattern(
  ctx: CanvasRenderingContext2D,
  tile: HTMLCanvasElement
): CanvasPattern | null {
  let map = maskPatternCache.get(ctx);
  if (!map) {
    map = new WeakMap<HTMLCanvasElement, CanvasPattern>();
    maskPatternCache.set(ctx, map);
  }
  const existing = map.get(tile);
  if (existing) return existing;
  const created = ctx.createPattern(tile, 'repeat');
  if (created) map.set(tile, created);
  return created;
}

function buildAlphaMaskTile(alphaMapper: (heightValue: number) => number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = TEX_SIZE;
  canvas.height = TEX_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const heightmap = getPaperHeightmap();
  const img = ctx.createImageData(TEX_SIZE, TEX_SIZE);
  const data = img.data;
  for (let i = 0; i < TEX_SIZE * TEX_SIZE; i++) {
    const p = i * 4;
    data[p] = 255;
    data[p + 1] = 255;
    data[p + 2] = 255;
    data[p + 3] = Math.max(0, Math.min(255, Math.round(alphaMapper(heightmap[i]))));
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function getCrayonMaskCanvas(): HTMLCanvasElement {
  if (!cachedCrayonMask) {
    cachedCrayonMask = buildAlphaMaskTile((h) => {
      if (h < 94) return 18;
      if (h >= 216) return 255;
      return 38 + ((h - 94) / (216 - 94)) * 217;
    });
  }
  return cachedCrayonMask;
}

function getCrayonLightMaskCanvas(): HTMLCanvasElement {
  if (!cachedCrayonLightMask) {
    cachedCrayonLightMask = buildAlphaMaskTile((h) => {
      if (h < 138) return 0;
      if (h >= 224) return 255;
      return ((h - 138) / (224 - 138)) * 255;
    });
  }
  return cachedCrayonLightMask;
}

function getChalkMaskCanvas(): HTMLCanvasElement {
  if (!cachedChalkMask) {
    cachedChalkMask = buildAlphaMaskTile((h) => {
      if (h < 118) return 0;
      if (h >= 232) return 255;
      return ((h - 118) / (232 - 118)) * 255;
    });
  }
  return cachedChalkMask;
}

function rememberToothMru(
  maskKind: ToothMaskKind,
  r: number,
  g: number,
  b: number,
  tile: HTMLCanvasElement
): void {
  if (lastTooth0Tile !== tile) {
    lastTooth1Kind = lastTooth0Kind;
    lastTooth1R = lastTooth0R;
    lastTooth1G = lastTooth0G;
    lastTooth1B = lastTooth0B;
    lastTooth1Tile = lastTooth0Tile;
  }
  lastTooth0Kind = maskKind;
  lastTooth0R = r;
  lastTooth0G = g;
  lastTooth0B = b;
  lastTooth0Tile = tile;
}

function getTintedMaskPattern(
  ctx: CanvasRenderingContext2D,
  maskKind: ToothMaskKind,
  r: number,
  g: number,
  b: number
): CanvasPattern | null {
  if (typeof document === 'undefined' || typeof ctx.createPattern !== 'function') return null;
  if (
    lastTooth0Tile &&
    lastTooth0Kind === maskKind &&
    lastTooth0R === r &&
    lastTooth0G === g &&
    lastTooth0B === b
  ) {
    return getOrCreateCachedPattern(ctx, lastTooth0Tile);
  }
  if (
    lastTooth1Tile &&
    lastTooth1Kind === maskKind &&
    lastTooth1R === r &&
    lastTooth1G === g &&
    lastTooth1B === b
  ) {
    return getOrCreateCachedPattern(ctx, lastTooth1Tile);
  }
  const key = `${maskKind}:${r},${g},${b}`;
  const existing = tintedToothTiles.get(key);
  if (existing) {
    tintedToothTiles.delete(key);
    tintedToothTiles.set(key, existing);
    rememberToothMru(maskKind, r, g, b, existing);
    return getOrCreateCachedPattern(ctx, existing);
  }
  if (tintedToothTiles.size >= MAX_TINTED_TOOTH_TILES) {
    const oldestKey = tintedToothTiles.keys().next().value;
    if (oldestKey !== undefined) {
      const old = tintedToothTiles.get(oldestKey);
      if (old) {
        if (lastTooth0Tile === old) {
          lastTooth0Kind = '';
          lastTooth0Tile = null;
        }
        if (lastTooth1Tile === old) {
          lastTooth1Kind = '';
          lastTooth1Tile = null;
        }
        old.width = 0;
        old.height = 0;
      }
      tintedToothTiles.delete(oldestKey);
    }
  }
  const baseMask =
    maskKind === 'crayon'
      ? getCrayonMaskCanvas()
      : maskKind === 'crayon_light'
        ? getCrayonLightMaskCanvas()
        : getChalkMaskCanvas();
  const tile = document.createElement('canvas');
  tile.width = TEX_SIZE;
  tile.height = TEX_SIZE;
  const tctx = tile.getContext('2d');
  if (!tctx || typeof tctx.fillRect !== 'function') return null;
  tctx.fillStyle = `rgb(${r},${g},${b})`;
  tctx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);
  tctx.globalCompositeOperation = 'destination-in';
  tctx.drawImage(baseMask, 0, 0);
  tctx.globalCompositeOperation = 'source-over';
  tintedToothTiles.set(key, tile);
  rememberToothMru(maskKind, r, g, b, tile);
  return getOrCreateCachedPattern(ctx, tile);
}

/**
 * Pre-tinted world-space crayon wax-tooth pattern (0 FBO switches per dab).
 */
export function getTintedCrayonToothPattern(
  ctx: CanvasRenderingContext2D,
  r: number,
  g: number,
  b: number,
  variant: 'normal' | 'light' = 'normal'
): CanvasPattern | null {
  return getTintedMaskPattern(ctx, variant === 'light' ? 'crayon_light' : 'crayon', r, g, b);
}

/**
 * Pre-tinted world-space chalk tooth pattern (0 FBO switches per dab).
 */
export function getTintedChalkToothPattern(
  ctx: CanvasRenderingContext2D,
  r: number,
  g: number,
  b: number
): CanvasPattern | null {
  return getTintedMaskPattern(ctx, 'chalk', r, g, b);
}

/**
 * Smooth watercolor cold-press granulation settling mask (`0.68..1.0` alpha).
 */
export function getWatercolorGranulationPattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  if (!cachedWatercolorMask) {
    cachedWatercolorMask = buildAlphaMaskTile((h) => 174 + (h / 255) * 81);
  }
  return getOrCreateCachedPattern(ctx, cachedWatercolorMask);
}

/**
 * Neutral-grey (`#808080 ± tooth`) tile for single-pass `overlay` paper embossing.
 */
export function getPaperEmbossPattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  if (!cachedEmbossTile) {
    const canvas = document.createElement('canvas');
    canvas.width = TEX_SIZE;
    canvas.height = TEX_SIZE;
    const tctx = canvas.getContext('2d');
    if (tctx) {
      const heightmap = getPaperHeightmap();
      const img = tctx.createImageData(TEX_SIZE, TEX_SIZE);
      const data = img.data;
      for (let i = 0; i < TEX_SIZE * TEX_SIZE; i++) {
        const shade = Math.max(82, Math.min(174, Math.round(128 + (heightmap[i] - 128) * 0.34)));
        const p = i * 4;
        data[p] = shade;
        data[p + 1] = shade;
        data[p + 2] = shade;
        data[p + 3] = 255;
      }
      tctx.putImageData(img, 0, 0);
    }
    cachedEmbossTile = canvas;
  }
  return getOrCreateCachedPattern(ctx, cachedEmbossTile);
}

export function getPaperBaseRgb(paperId: PaperId = 'warm_ivory'): readonly [number, number, number] {
  const [r, g, b] = hexToRgba(PAPER_STOCKS[paperId].baseHex);
  return [r, g, b];
}

export function getPaperTileCanvas(paperId: PaperId): HTMLCanvasElement {
  const existing = cachedPaperCanvases.get(paperId);
  if (existing) return existing;

  const stock = PAPER_STOCKS[paperId];
  const canvas = document.createElement('canvas');
  canvas.width = TEX_SIZE;
  canvas.height = TEX_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const [br, bg, bb] = hexToRgba(stock.baseHex);
  const img = ctx.createImageData(TEX_SIZE, TEX_SIZE);
  const data = img.data;
  const heightmap = getPaperHeightmap();
  const contrastBoost = paperId === 'cold_press' ? 0.92 : paperId === 'kraft_tan' ? 0.78 : 0.62;

  for (let i = 0; i < TEX_SIZE * TEX_SIZE; i++) {
    const h = heightmap[i] - 128;
    const delta = Math.round(h * stock.grainAlpha * contrastBoost);
    const p = i * 4;
    data[p] = Math.max(0, Math.min(255, br + delta));
    data[p + 1] = Math.max(0, Math.min(255, bg + delta));
    data[p + 2] = Math.max(0, Math.min(255, bb + delta));
    data[p + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);

  if (paperId === 'warm_ivory' || paperId === 'cold_press') {
    const rng = createPrng(paperId === 'warm_ivory' ? 41021 : 41099);
    for (let f = 0; f < 42; f++) {
      const fx = rng.range(4, TEX_SIZE - 4);
      const fy = rng.range(4, TEX_SIZE - 4);
      ctx.fillStyle = paperId === 'cold_press' ? 'rgba(182, 174, 160, 0.14)' : 'rgba(198, 178, 146, 0.14)';
      ctx.fillRect(fx, fy, rng.range(1.2, 2.4), rng.range(1, 2));
    }
  } else if (paperId === 'kraft_tan') {
    const rng = createPrng(77213);
    ctx.save();
    for (let f = 0; f < 64; f++) {
      const fx = rng.range(6, TEX_SIZE - 6);
      const fy = rng.range(6, TEX_SIZE - 6);
      const ang = rng.range(0, Math.PI * 2);
      const len = rng.range(4, 11);
      ctx.strokeStyle = f % 3 === 0 ? 'rgba(255, 240, 214, 0.22)' : 'rgba(104, 72, 42, 0.18)';
      ctx.lineWidth = rng.range(0.8, 1.5);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.quadraticCurveTo(
        fx + Math.cos(ang + 0.4) * len * 0.5,
        fy + Math.sin(ang + 0.4) * len * 0.5,
        fx + Math.cos(ang) * len,
        fy + Math.sin(ang) * len
      );
      ctx.stroke();
    }
    ctx.restore();
  } else if (paperId === 'starry_midnight') {
    const rng = createPrng(99173);
    for (let s = 0; s < 22; s++) {
      const sx = rng.range(8, TEX_SIZE - 8);
      const sy = rng.range(8, TEX_SIZE - 8);
      const sr = rng.range(0.7, 1.7);
      ctx.fillStyle = `rgba(255, 248, 214, ${rng.range(0.32, 0.8).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  cachedPaperCanvases.set(paperId, canvas);
  return canvas;
}

export function disposePaperTextureCaches(): void {
  for (const canvas of cachedPaperCanvases.values()) {
    canvas.width = 0;
    canvas.height = 0;
  }
  cachedPaperCanvases.clear();
  for (const tile of tintedToothTiles.values()) {
    tile.width = 0;
    tile.height = 0;
  }
  tintedToothTiles.clear();
  lastTooth0Kind = '';
  lastTooth0R = -1;
  lastTooth0G = -1;
  lastTooth0B = -1;
  lastTooth0Tile = null;
  lastTooth1Kind = '';
  lastTooth1R = -1;
  lastTooth1G = -1;
  lastTooth1B = -1;
  lastTooth1Tile = null;
  for (const mask of [
    cachedCrayonMask,
    cachedCrayonLightMask,
    cachedChalkMask,
    cachedWatercolorMask,
    cachedEmbossTile,
  ]) {
    if (mask) {
      mask.width = 0;
      mask.height = 0;
    }
  }
  cachedCrayonMask = null;
  cachedCrayonLightMask = null;
  cachedChalkMask = null;
  cachedWatercolorMask = null;
  cachedEmbossTile = null;
  cachedHeightmap = null;
}
