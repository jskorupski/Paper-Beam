import { computeSmudgeTransferAlpha } from '../core/brush-math';
import { WET_TILE_SIZE } from '../core/constants';
import type { RegionClipMask } from '../core/region-mask';
import type { SampledDab } from '../core/spline';

export const MAX_SMUDGE_RADIUS_PX = 48;
const SMUDGE_CENTER = MAX_SMUDGE_RADIUS_PX;
const SMUDGE_DIM = MAX_SMUDGE_RADIUS_PX * 2;
const MAX_SMUDGE_SLOTS = 24;

interface SmudgeSlot {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  lastSeed: number;
  lastDabIndex: number;
  lastRunId: number;
}

export interface SmudgeDabOptions {
  opacity: number;
  strokeSeed: number;
  dabIndex: number;
  prevX?: number;
  prevY?: number;
  sourceLayerCtx?: CanvasRenderingContext2D;
  clipMask?: RegionClipMask | null;
  wetTileLookup?: (tx: number, ty: number) => HTMLCanvasElement | null;
  maskOutputToClip?: boolean;
  useSmudgePreviewSlot?: boolean;
  smudgeRunId?: number;
}

const smudgeSlots = new Map<number, SmudgeSlot>();
let lastSmudgeSeed = Number.NaN;
let lastSmudgeSlot: SmudgeSlot | null = null;
let smudgeMaskCanvas: HTMLCanvasElement | null = null;
let smudgeSampleCanvas: HTMLCanvasElement | null = null;
let smudgeSampleCtx: CanvasRenderingContext2D | null = null;
let smudgePreviewSlot: SmudgeSlot | null = null;
let smudgeRunCounter = 1;

export function nextSmudgeRunId(): number {
  smudgeRunCounter += 1;
  return smudgeRunCounter;
}

export function resetSmudgeCache(): void {
  smudgeRunCounter += 1;
  for (const slot of smudgeSlots.values()) {
    if (slot.lastSeed === -1) continue;
    slot.lastSeed = -1;
    slot.lastDabIndex = -1;
    slot.lastRunId = -1;
    slot.ctx.setTransform(1, 0, 0, 1, 0, 0);
    slot.ctx.clearRect(0, 0, slot.canvas.width, slot.canvas.height);
  }
  if (smudgePreviewSlot && smudgePreviewSlot.lastSeed !== -1) {
    smudgePreviewSlot.lastSeed = -1;
    smudgePreviewSlot.lastDabIndex = -1;
    smudgePreviewSlot.lastRunId = -1;
    smudgePreviewSlot.ctx.setTransform(1, 0, 0, 1, 0, 0);
    smudgePreviewSlot.ctx.clearRect(0, 0, smudgePreviewSlot.canvas.width, smudgePreviewSlot.canvas.height);
  }
}

export function disposeSmudgeCaches(): void {
  for (const c of [smudgeMaskCanvas, smudgeSampleCanvas, smudgePreviewSlot?.canvas ?? null]) {
    if (c) {
      c.width = 0;
      c.height = 0;
    }
  }
  for (const slot of smudgeSlots.values()) {
    slot.canvas.width = 0;
    slot.canvas.height = 0;
  }
  smudgeSlots.clear();
  lastSmudgeSeed = Number.NaN;
  lastSmudgeSlot = null;
  smudgeMaskCanvas = null;
  smudgeSampleCanvas = null;
  smudgeSampleCtx = null;
  smudgePreviewSlot = null;
}

function getSmudgeMaskCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (smudgeMaskCanvas) return smudgeMaskCanvas;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (!ctx || typeof ctx.fillRect !== 'function' || typeof ctx.createRadialGradient !== 'function') {
    return null;
  }
  const grad = ctx.createRadialGradient(64, 64, 64 * 0.14, 64, 64, 64);
  grad.addColorStop(0, 'rgba(0,0,0,1)');
  grad.addColorStop(0.7, 'rgba(0,0,0,0.68)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  smudgeMaskCanvas = c;
  return c;
}

function getSmudgeSampleScratch(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  if (!smudgeSampleCanvas) {
    smudgeSampleCanvas = document.createElement('canvas');
    smudgeSampleCanvas.width = SMUDGE_DIM;
    smudgeSampleCanvas.height = SMUDGE_DIM;
    smudgeSampleCtx = smudgeSampleCanvas.getContext('2d');
  }
  if (!smudgeSampleCtx) return null;
  return { canvas: smudgeSampleCanvas, ctx: smudgeSampleCtx };
}

function getOrCreatePreviewSlot(): SmudgeSlot | null {
  if (typeof document === 'undefined') return null;
  if (!smudgePreviewSlot) {
    const canvas = document.createElement('canvas');
    canvas.width = SMUDGE_DIM;
    canvas.height = SMUDGE_DIM;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    smudgePreviewSlot = { canvas, ctx, lastSeed: -1, lastDabIndex: -1, lastRunId: -1 };
  }
  return smudgePreviewSlot;
}

/**
 * Clones the committed smudge pickup buffer for `seed` into a single reusable `96x96` preview slot
 * so live tail previews never mutate committed `smudgeSlots` (`FLICKER-ZERO-01`, `REPLAY-DET-01`).
 */
export function cloneSmudgeSlotToPreview(seed: number): boolean {
  const preview = getOrCreatePreviewSlot();
  if (!preview) return false;
  preview.ctx.save();
  preview.ctx.setTransform(1, 0, 0, 1, 0, 0);
  preview.ctx.clearRect(0, 0, SMUDGE_DIM, SMUDGE_DIM);
  const committed = smudgeSlots.get(seed);
  if (committed && committed.lastSeed === seed) {
    preview.ctx.globalCompositeOperation = 'source-over';
    preview.ctx.globalAlpha = 1;
    preview.ctx.drawImage(committed.canvas, 0, 0);
    preview.lastSeed = committed.lastSeed;
    preview.lastDabIndex = committed.lastDabIndex;
    preview.lastRunId = committed.lastRunId;
  } else {
    preview.lastSeed = -1;
    preview.lastDabIndex = -1;
    preview.lastRunId = -1;
  }
  preview.ctx.restore();
  return true;
}

function getSmudgePickup(seed: number): SmudgeSlot | null {
  if (typeof document === 'undefined') return null;
  if (lastSmudgeSlot && lastSmudgeSeed === seed) {
    return lastSmudgeSlot;
  }
  const existing = smudgeSlots.get(seed);
  if (existing) {
    smudgeSlots.delete(seed);
    smudgeSlots.set(seed, existing);
    lastSmudgeSeed = seed;
    lastSmudgeSlot = existing;
    return existing;
  }
  if (smudgeSlots.size >= MAX_SMUDGE_SLOTS) {
    const oldestKey = smudgeSlots.keys().next().value;
    if (oldestKey !== undefined) {
      const oldest = smudgeSlots.get(oldestKey);
      smudgeSlots.delete(oldestKey);
      if (oldest) {
        if (lastSmudgeSlot === oldest) {
          lastSmudgeSeed = Number.NaN;
          lastSmudgeSlot = null;
        }
        oldest.lastSeed = -1;
        oldest.lastDabIndex = -1;
        oldest.lastRunId = -1;
        oldest.ctx.setTransform(1, 0, 0, 1, 0, 0);
        oldest.ctx.clearRect(0, 0, oldest.canvas.width, oldest.canvas.height);
        smudgeSlots.set(seed, oldest);
        lastSmudgeSeed = seed;
        lastSmudgeSlot = oldest;
        return oldest;
      }
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = SMUDGE_DIM;
  canvas.height = SMUDGE_DIM;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const slot: SmudgeSlot = { canvas, ctx, lastSeed: -1, lastDabIndex: -1, lastRunId: -1 };
  smudgeSlots.set(seed, slot);
  lastSmudgeSeed = seed;
  lastSmudgeSlot = slot;
  return slot;
}

function maskRectCtxWithClip(
  targetCtx: CanvasRenderingContext2D,
  rectGlobalX: number,
  rectGlobalY: number,
  rectW: number,
  rectH: number,
  clipMask: RegionClipMask
): boolean {
  const ix0 = Math.max(rectGlobalX, clipMask.offsetX);
  const iy0 = Math.max(rectGlobalY, clipMask.offsetY);
  const ix1 = Math.min(rectGlobalX + rectW, clipMask.offsetX + clipMask.width);
  const iy1 = Math.min(rectGlobalY + rectH, clipMask.offsetY + clipMask.height);
  const iw = ix1 - ix0;
  const ih = iy1 - iy0;
  if (iw <= 0 || ih <= 0) {
    targetCtx.clearRect(0, 0, rectW, rectH);
    return false;
  }
  const dx = ix0 - rectGlobalX;
  const dy = iy0 - rectGlobalY;
  if (dx > 0) targetCtx.clearRect(0, 0, dx, rectH);
  if (dx + iw < rectW) targetCtx.clearRect(dx + iw, 0, rectW - (dx + iw), rectH);
  if (dy > 0) targetCtx.clearRect(dx, 0, iw, dy);
  if (dy + ih < rectH) targetCtx.clearRect(dx, dy + ih, iw, rectH - (dy + ih));
  targetCtx.globalCompositeOperation = 'destination-in';
  targetCtx.globalAlpha = 1;
  targetCtx.drawImage(
    clipMask.canvas,
    ix0 - clipMask.offsetX,
    iy0 - clipMask.offsetY,
    iw,
    ih,
    dx,
    dy,
    iw,
    ih
  );
  return true;
}

function drawSmudgePickupPatch(params: {
  pickupCtx: CanvasRenderingContext2D;
  alpha: number;
  srcCanvas: HTMLCanvasElement;
  sx0: number;
  sy0: number;
  sw: number;
  sh: number;
  destX: number;
  destY: number;
  gx0: number;
  gy0: number;
  isWetTile: boolean;
  tileCanvas: HTMLCanvasElement | undefined;
  tileOriginX: number;
  tileOriginY: number;
  wetTileLookup?: (tx: number, ty: number) => HTMLCanvasElement | null;
  clipMask?: RegionClipMask | null;
}): void {
  const { pickupCtx, alpha, srcCanvas, sx0, sy0, sw, sh, destX, destY, gx0, gy0 } = params;
  if (sw <= 0 || sh <= 0) return;

  if (!params.isWetTile && !params.clipMask) {
    pickupCtx.globalCompositeOperation = 'source-over';
    pickupCtx.globalAlpha = alpha;
    pickupCtx.drawImage(srcCanvas, sx0, sy0, sw, sh, destX, destY, sw, sh);
    return;
  }

  const sample = getSmudgeSampleScratch();
  if (!sample) return;
  const sCtx = sample.ctx;
  sCtx.save();
  sCtx.setTransform(1, 0, 0, 1, 0, 0);
  sCtx.clearRect(0, 0, SMUDGE_DIM, SMUDGE_DIM);
  sCtx.globalCompositeOperation = 'source-over';
  sCtx.globalAlpha = 1;
  sCtx.drawImage(srcCanvas, sx0, sy0, sw, sh, destX, destY, sw, sh);

  if (params.isWetTile) {
    const gx1 = gx0 + sw;
    const gy1 = gy0 + sh;
    if (params.wetTileLookup) {
      const tx0 = Math.floor(gx0 / WET_TILE_SIZE);
      const ty0 = Math.floor(gy0 / WET_TILE_SIZE);
      const tx1 = Math.floor((gx1 - 1) / WET_TILE_SIZE);
      const ty1 = Math.floor((gy1 - 1) / WET_TILE_SIZE);
      for (let ty = ty0; ty <= ty1; ty++) {
        for (let tx = tx0; tx <= tx1; tx++) {
          const tileCanvas = params.wetTileLookup(tx, ty);
          if (!tileCanvas || tileCanvas.width <= 0 || tileCanvas.height <= 0) continue;
          const tileX = tx * WET_TILE_SIZE;
          const tileY = ty * WET_TILE_SIZE;
          const ix0 = Math.max(gx0, tileX);
          const iy0 = Math.max(gy0, tileY);
          const ix1 = Math.min(gx1, tileX + tileCanvas.width);
          const iy1 = Math.min(gy1, tileY + tileCanvas.height);
          const iw = ix1 - ix0;
          const ih = iy1 - iy0;
          if (iw > 0 && ih > 0) {
            sCtx.drawImage(
              tileCanvas,
              ix0 - tileX,
              iy0 - tileY,
              iw,
              ih,
              destX + (ix0 - gx0),
              destY + (iy0 - gy0),
              iw,
              ih
            );
          }
        }
      }
    } else if (params.tileCanvas && params.tileCanvas.width > 0 && params.tileCanvas.height > 0) {
      const ix0 = Math.max(gx0, params.tileOriginX);
      const iy0 = Math.max(gy0, params.tileOriginY);
      const ix1 = Math.min(gx1, params.tileOriginX + params.tileCanvas.width);
      const iy1 = Math.min(gy1, params.tileOriginY + params.tileCanvas.height);
      const iw = ix1 - ix0;
      const ih = iy1 - iy0;
      if (iw > 0 && ih > 0) {
        sCtx.drawImage(
          params.tileCanvas,
          ix0 - params.tileOriginX,
          iy0 - params.tileOriginY,
          iw,
          ih,
          destX + (ix0 - gx0),
          destY + (iy0 - gy0),
          iw,
          ih
        );
      }
    }
  }

  let hasMaskedSample = true;
  if (params.clipMask) {
    hasMaskedSample = maskRectCtxWithClip(
      sCtx,
      gx0 - destX,
      gy0 - destY,
      SMUDGE_DIM,
      SMUDGE_DIM,
      params.clipMask
    );
  }
  sCtx.restore();

  if (hasMaskedSample) {
    pickupCtx.globalCompositeOperation = 'source-over';
    pickupCtx.globalAlpha = alpha;
    pickupCtx.drawImage(sample.canvas, 0, 0);
  }
}

export function renderSmudgeDab(
  ctx: CanvasRenderingContext2D,
  dab: SampledDab,
  lx: number,
  ly: number,
  radiusX: number,
  params: SmudgeDabOptions,
  originX: number,
  originY: number,
  getScratch: (neededDim: number) => { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null
): void {
  const tileW = ctx.canvas?.width ?? 0;
  const tileH = ctx.canvas?.height ?? 0;
  if (tileW <= 0 || tileH <= 0) return;

  const srcCtx = params.sourceLayerCtx ?? ctx;
  const isWetTile = srcCtx !== ctx;
  const srcW = srcCtx.canvas?.width ?? 0;
  const srcH = srcCtx.canvas?.height ?? 0;
  if (srcW <= 0 || srcH <= 0) return;

  const pickup = params.useSmudgePreviewSlot ? getOrCreatePreviewSlot() : getSmudgePickup(params.strokeSeed);
  const scratch = getScratch(SMUDGE_DIM);
  if (!pickup || !scratch) return;

  const r = Math.min(MAX_SMUDGE_RADIUS_PX, Math.max(4, Math.round(radiusX)));
  const diam = r * 2;
  const prevGlobalX = params.prevX ?? dab.x;
  const prevGlobalY = params.prevY ?? dab.y;
  const srcOriginX = isWetTile ? 0 : originX;
  const srcOriginY = isWetTile ? 0 : originY;
  const sxCenter = Math.round(prevGlobalX - srcOriginX);
  const syCenter = Math.round(prevGlobalY - srcOriginY);

  const sx0 = Math.max(0, sxCenter - r);
  const sy0 = Math.max(0, syCenter - r);
  const sx1 = Math.min(srcW, sxCenter + r);
  const sy1 = Math.min(srcH, syCenter + r);
  const sw = sx1 - sx0;
  const sh = sy1 - sy0;
  const destX = SMUDGE_CENTER - (sxCenter - sx0);
  const destY = SMUDGE_CENTER - (syCenter - sy0);
  const gx0 = sx0 + srcOriginX;
  const gy0 = sy0 + srcOriginY;
  const runId = params.smudgeRunId ?? 0;

  const shouldUpdatePickup =
    params.strokeSeed !== pickup.lastSeed ||
    params.dabIndex !== pickup.lastDabIndex ||
    runId !== pickup.lastRunId;

  if (params.dabIndex === 0) {
    if (shouldUpdatePickup) {
      pickup.lastSeed = params.strokeSeed;
      pickup.lastDabIndex = params.dabIndex;
      pickup.lastRunId = runId;
      pickup.ctx.save();
      pickup.ctx.setTransform(1, 0, 0, 1, 0, 0);
      pickup.ctx.clearRect(0, 0, SMUDGE_DIM, SMUDGE_DIM);
      drawSmudgePickupPatch({
        pickupCtx: pickup.ctx,
        alpha: 1,
        srcCanvas: srcCtx.canvas,
        sx0,
        sy0,
        sw,
        sh,
        destX,
        destY,
        gx0,
        gy0,
        isWetTile,
        tileCanvas: ctx.canvas,
        tileOriginX: originX,
        tileOriginY: originY,
        wetTileLookup: params.wetTileLookup,
        clipMask: params.clipMask,
      });
      pickup.ctx.restore();
    }
    return;
  }

  const dist = Math.hypot(dab.x - prevGlobalX, dab.y - prevGlobalY);
  if (dist < 0.4) return;
  const moveAngle = Math.atan2(dab.y - prevGlobalY, dab.x - prevGlobalX);

  if (shouldUpdatePickup && (params.dabIndex & 1) === 1) {
    pickup.lastSeed = params.strokeSeed;
    pickup.lastDabIndex = params.dabIndex;
    pickup.lastRunId = runId;
    pickup.ctx.save();
    pickup.ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (typeof pickup.ctx.fillRect === 'function') {
      pickup.ctx.globalCompositeOperation = 'destination-out';
      pickup.ctx.globalAlpha = 1;
      pickup.ctx.fillStyle = 'rgba(0,0,0,0.22)';
      pickup.ctx.fillRect(0, 0, SMUDGE_DIM, SMUDGE_DIM);
    }
    drawSmudgePickupPatch({
      pickupCtx: pickup.ctx,
      alpha: 0.38,
      srcCanvas: srcCtx.canvas,
      sx0,
      sy0,
      sw,
      sh,
      destX,
      destY,
      gx0,
      gy0,
      isWetTile,
      tileCanvas: ctx.canvas,
      tileOriginX: originX,
      tileOriginY: originY,
      wetTileLookup: params.wetTileLookup,
      clipMask: params.clipMask,
    });
    pickup.ctx.restore();
  }

  // Mask carried pigment concentrically around (48, 48) through directional bristle oval onto advScratch
  scratch.ctx.save();
  scratch.ctx.setTransform(1, 0, 0, 1, 0, 0);
  scratch.ctx.clearRect(0, 0, diam, diam);
  scratch.ctx.globalCompositeOperation = 'source-over';
  scratch.ctx.globalAlpha = 1;
  scratch.ctx.drawImage(pickup.canvas, SMUDGE_CENTER - r, SMUDGE_CENTER - r, diam, diam, 0, 0, diam, diam);

  scratch.ctx.globalCompositeOperation = 'destination-in';
  scratch.ctx.save();
  scratch.ctx.translate(r, r);
  scratch.ctx.rotate(moveAngle);
  const smudgeMask = getSmudgeMaskCanvas();
  if (smudgeMask) {
    scratch.ctx.drawImage(smudgeMask, -r, -r * 0.82, diam, diam * 0.82);
  } else if (typeof scratch.ctx.arc === 'function') {
    if (typeof scratch.ctx.scale === 'function') {
      scratch.ctx.scale(1, 0.82);
    }
    const maskGrad = scratch.ctx.createRadialGradient(0, 0, r * 0.14, 0, 0, r);
    maskGrad.addColorStop(0, 'rgba(0,0,0,1)');
    maskGrad.addColorStop(0.7, 'rgba(0,0,0,0.68)');
    maskGrad.addColorStop(1, 'rgba(0,0,0,0)');
    scratch.ctx.fillStyle = maskGrad;
    scratch.ctx.beginPath();
    scratch.ctx.arc(0, 0, r, 0, Math.PI * 2);
    scratch.ctx.fill();
  }
  scratch.ctx.restore();

  let hasClippedOutput = true;
  if (params.maskOutputToClip && params.clipMask) {
    hasClippedOutput = maskRectCtxWithClip(
      scratch.ctx,
      Math.round(lx) - r + originX,
      Math.round(ly) - r + originY,
      diam,
      diam,
      params.clipMask
    );
  }
  scratch.ctx.restore();

  if (!hasClippedOutput) return;

  const effP = dab.p > 0 ? dab.p : 0.5;
  const pressureScale = effP === 0.5 ? 1 : Math.max(0.08, Math.min(1.35, 0.65 + 0.7 * effP));
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = Math.max(
    0.06,
    Math.min(0.95, computeSmudgeTransferAlpha(params.opacity) * pressureScale)
  );
  ctx.drawImage(scratch.canvas, 0, 0, diam, diam, Math.round(lx) - r, Math.round(ly) - r, diam, diam);
  ctx.restore();
}
