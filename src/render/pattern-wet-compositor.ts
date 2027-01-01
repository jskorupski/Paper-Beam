import { getWetCommitAlpha } from '../core/brush-math';
import { WET_TILE_SIZE } from '../core/constants';
import { hexToRgba } from '../core/prng';
import type { RegionClipMask } from '../core/region-mask';
import type { SampledDab } from '../core/spline';
import type { PatternTilingMode } from '../core/types';
import { disposeExpandedPatternCaches, getExpandedPatternCanvas } from './pattern-bucket-fill';
import { maskTileCtxWithClip, type StrokeTileEntry } from './wet-tile-pool';

let patternFeatherCanvas: HTMLCanvasElement | null = null;
let patternTileScratchCanvas: HTMLCanvasElement | null = null;
let patternTileScratchCtx: CanvasRenderingContext2D | null = null;
const patternBrushCache = new WeakMap<CanvasRenderingContext2D, WeakMap<HTMLCanvasElement, CanvasPattern>>();

const SOFT_SPRITE_DIM = 128;
const MAX_SOFT_TINT_SPRITES = 16;
export type SoftRadialProfile = 'marker' | 'watercolor' | 'spray' | 'fineliner';
const softBaseMasks = new Map<SoftRadialProfile, HTMLCanvasElement>();
const softTintedSprites = new Map<string, HTMLCanvasElement>();
let lastSoftProfile: SoftRadialProfile | '' = '';
let lastSoftColor = '';
let lastSoftSprite: HTMLCanvasElement | null = null;

export function disposePatternWetCaches(): void {
  for (const c of [patternFeatherCanvas, patternTileScratchCanvas]) {
    if (c) {
      c.width = 0;
      c.height = 0;
    }
  }
  patternFeatherCanvas = null;
  patternTileScratchCanvas = null;
  patternTileScratchCtx = null;
  for (const c of softBaseMasks.values()) {
    c.width = 0;
    c.height = 0;
  }
  softBaseMasks.clear();
  for (const c of softTintedSprites.values()) {
    c.width = 0;
    c.height = 0;
  }
  softTintedSprites.clear();
  lastSoftProfile = '';
  lastSoftColor = '';
  lastSoftSprite = null;
  disposeExpandedPatternCaches();
}

function getSoftBaseMask(profile: SoftRadialProfile): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const cached = softBaseMasks.get(profile);
  if (cached) return cached;
  const c = document.createElement('canvas');
  c.width = SOFT_SPRITE_DIM;
  c.height = SOFT_SPRITE_DIM;
  const ctx = c.getContext('2d');
  if (
    !ctx ||
    typeof ctx.createRadialGradient !== 'function' ||
    typeof ctx.arc !== 'function' ||
    typeof ctx.fill !== 'function'
  ) {
    c.width = 0;
    c.height = 0;
    return null;
  }
  const half = SOFT_SPRITE_DIM * 0.5;
  const innerMul =
    profile === 'marker' ? 0.18 : profile === 'watercolor' ? 0.08 : profile === 'spray' ? 0.04 : 0.25;
  const grad = ctx.createRadialGradient(half, half, half * innerMul, half, half, half);
  if (profile === 'marker') {
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.62, 'rgba(255,255,255,0.62)');
  } else if (profile === 'watercolor') {
    grad.addColorStop(0, 'rgba(255,255,255,0.92)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.55)');
  } else if (profile === 'spray') {
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.38, 'rgba(255,255,255,0.5217)');
    grad.addColorStop(0.7, 'rgba(255,255,255,0.1739)');
  } else {
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.65, 'rgba(255,255,255,0.48)');
  }
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(half, half, half, 0, Math.PI * 2);
  ctx.fill();
  softBaseMasks.set(profile, c);
  return c;
}

/** Returns a bounded pre-tinted `128x128` radial soft-edge sprite (0 per-dab `CanvasGradient` allocs). */
export function getSoftRadialSprite(profile: SoftRadialProfile, color: string): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (lastSoftSprite && lastSoftProfile === profile && lastSoftColor === color) {
    return lastSoftSprite;
  }
  const key = `${profile}:${color.toUpperCase()}`;
  const hit = softTintedSprites.get(key);
  if (hit) {
    softTintedSprites.delete(key);
    softTintedSprites.set(key, hit);
    lastSoftProfile = profile;
    lastSoftColor = color;
    lastSoftSprite = hit;
    return hit;
  }
  const mask = getSoftBaseMask(profile);
  if (!mask) return null;
  const [r, g, b] = hexToRgba(color);
  const c = document.createElement('canvas');
  c.width = SOFT_SPRITE_DIM;
  c.height = SOFT_SPRITE_DIM;
  const tctx = c.getContext('2d');
  if (!tctx || typeof tctx.fillRect !== 'function' || typeof tctx.drawImage !== 'function') {
    c.width = 0;
    c.height = 0;
    return null;
  }
  tctx.fillStyle = `rgb(${r},${g},${b})`;
  tctx.fillRect(0, 0, SOFT_SPRITE_DIM, SOFT_SPRITE_DIM);
  tctx.globalCompositeOperation = 'destination-in';
  tctx.drawImage(mask, 0, 0);
  if (softTintedSprites.size >= MAX_SOFT_TINT_SPRITES) {
    const oldest = softTintedSprites.keys().next().value;
    if (oldest !== undefined) {
      const drop = softTintedSprites.get(oldest);
      if (drop) {
        if (lastSoftSprite === drop) {
          lastSoftProfile = '';
          lastSoftColor = '';
          lastSoftSprite = null;
        }
        drop.width = 0;
        drop.height = 0;
      }
      softTintedSprites.delete(oldest);
    }
  }
  softTintedSprites.set(key, c);
  lastSoftProfile = profile;
  lastSoftColor = color;
  lastSoftSprite = c;
  return c;
}

function getCachedPatternBrushPattern(
  ctx: CanvasRenderingContext2D,
  tile: HTMLCanvasElement
): CanvasPattern | null {
  const rawTiling = tile.dataset?.patternTiling as PatternTilingMode | undefined;
  const tiling: PatternTilingMode =
    rawTiling === 'brick' || rawTiling === 'half_drop' || rawTiling === 'kaleidoscope' ? rawTiling : 'grid';
  const repeatCanvas = getExpandedPatternCanvas(tile, tiling);
  let map = patternBrushCache.get(ctx);
  if (!map) {
    map = new WeakMap<HTMLCanvasElement, CanvasPattern>();
    patternBrushCache.set(ctx, map);
  }
  const existing = map.get(repeatCanvas);
  if (existing) return existing;
  const created = ctx.createPattern(repeatCanvas, 'repeat');
  if (created) map.set(repeatCanvas, created);
  return created;
}

function getPatternFeatherCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (patternFeatherCanvas) return patternFeatherCanvas;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (!ctx || typeof ctx.fillRect !== 'function' || typeof ctx.createRadialGradient !== 'function') {
    c.width = 0;
    c.height = 0;
    return null;
  }
  const feather = ctx.createRadialGradient(64, 64, 64 * 0.72, 64, 64, 64);
  feather.addColorStop(0, 'rgba(0,0,0,1)');
  feather.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = feather;
  ctx.fillRect(0, 0, 128, 128);
  patternFeatherCanvas = c;
  return c;
}

function getPatternTileScratch(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  if (!patternTileScratchCanvas) {
    patternTileScratchCanvas = document.createElement('canvas');
    patternTileScratchCanvas.width = WET_TILE_SIZE;
    patternTileScratchCanvas.height = WET_TILE_SIZE;
    patternTileScratchCtx = patternTileScratchCanvas.getContext('2d');
  }
  if (!patternTileScratchCtx) return null;
  return { canvas: patternTileScratchCanvas, ctx: patternTileScratchCtx };
}

/**
 * Stamps one pattern-brush alpha dab into the active `WetTilePool` tile (single sprite stamp).
 */
export function renderPatternBrushDab(
  ctx: CanvasRenderingContext2D,
  _dab: SampledDab,
  lx: number,
  ly: number,
  color: string,
  radiusX: number,
  alpha: number,
  patternTile: HTMLCanvasElement | null | undefined
): void {
  const featherSprite = getPatternFeatherCanvas();
  if (featherSprite && typeof ctx.drawImage === 'function') {
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.drawImage(featherSprite, lx - radiusX, ly - radiusX, radiusX * 2, radiusX * 2);
    ctx.restore();
    return;
  }

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(lx, ly, radiusX, 0, Math.PI * 2);
  if (patternTile && typeof ctx.createPattern === 'function') {
    ctx.fill();
  } else {
    const [r, g, b] = hexToRgba(color);
    ctx.fillStyle = `rgba(${r},${g},${b},0.28)`;
    ctx.fill();
  }
  ctx.restore();
}

/**
 * Composites a single `128x128` wet pattern tile onto `targetCtx`, applying the world-aligned
 * `CanvasPattern` once per tile instead of per dab (`20x-50x` faster mobile rendering).
 */
export function compositePatternWetTile(params: {
  tileCanvas: HTMLCanvasElement;
  tx: number;
  ty: number;
  targetCtx: CanvasRenderingContext2D;
  patternTile?: HTMLCanvasElement | null;
  color: string;
  alpha: number;
  clipMask?: RegionClipMask | null;
}): void {
  const { tileCanvas, tx, ty, targetCtx, patternTile, color, alpha, clipMask } = params;
  const scratch = getPatternTileScratch();
  if (!scratch) return;
  const sctx = scratch.ctx;
  const ox = tx * WET_TILE_SIZE;
  const oy = ty * WET_TILE_SIZE;

  sctx.save();
  sctx.setTransform(1, 0, 0, 1, 0, 0);
  sctx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
  sctx.globalCompositeOperation = 'source-over';
  sctx.globalAlpha = 1;
  sctx.drawImage(tileCanvas, 0, 0);

  if (clipMask && !maskTileCtxWithClip(sctx, tx, ty, clipMask)) {
    sctx.restore();
    return;
  }

  sctx.globalCompositeOperation = 'source-in';
  const pattern = patternTile ? getCachedPatternBrushPattern(sctx, patternTile) : null;
  if (pattern) {
    sctx.translate(-ox, -oy);
    sctx.fillStyle = pattern;
    sctx.fillRect(ox, oy, WET_TILE_SIZE, WET_TILE_SIZE);
  } else {
    sctx.fillStyle = color;
    sctx.fillRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
  }
  sctx.restore();

  targetCtx.save();
  targetCtx.globalCompositeOperation = 'source-over';
  targetCtx.globalAlpha = alpha;
  targetCtx.drawImage(scratch.canvas, ox, oy);
  targetCtx.restore();
}

/**
 * Composites all committed wet tiles for a `pattern_brush` stroke onto `targetCtx`.
 */
export function compositePatternWetTiles(params: {
  tiles: readonly StrokeTileEntry[];
  targetCtx: CanvasRenderingContext2D;
  patternTile?: HTMLCanvasElement | null;
  color: string;
  opacity: number;
  clipMask?: RegionClipMask | null;
}): void {
  const alpha = getWetCommitAlpha('pattern_brush', params.opacity);
  for (const entry of params.tiles) {
    compositePatternWetTile({
      tileCanvas: entry.tile.canvas,
      tx: entry.tx,
      ty: entry.ty,
      targetCtx: params.targetCtx,
      patternTile: params.patternTile,
      color: params.color,
      alpha,
      clipMask: params.clipMask,
    });
  }
}
