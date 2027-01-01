import type { CommandHistory, LayerCheckpointRgba } from '../core/command-log';
import { MAX_PAINT_LAYERS_BY_TIER } from '../core/constants';
import type { PlaceStickerCommand, StickerFinish, StudioCommand, StudioTier } from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { type StickerLayerManager, sanitizeStickerFinish } from './sticker-layer';

/** Scans layer alpha via an isolated `willReadFrequently` buffer without demoting the layer surface. */
export function hasPaintedPixels(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  const tmp = document.createElement('canvas');
  tmp.width = width;
  tmp.height = height;
  const rCtx = tmp.getContext('2d', { willReadFrequently: true });
  try {
    let data: Uint32Array;
    if (rCtx) {
      rCtx.drawImage(ctx.canvas, 0, 0);
      data = new Uint32Array(rCtx.getImageData(0, 0, width, height).data.buffer);
    } else {
      data = new Uint32Array(ctx.getImageData(0, 0, width, height).data.buffer);
    }
    for (let i = 0; i < data.length; i++) {
      if (data[i] >>> 24 !== 0) return true;
    }
    return false;
  } finally {
    tmp.width = 0;
    tmp.height = 0;
  }
}

/** Allocates missing L1 layers or remaps existing pixels cleanly across artboard resizes. */
export function ensureResizedPaintLayers(
  layers: HTMLCanvasElement[],
  layerCtxs: CanvasRenderingContext2D[],
  count: number,
  logicalWidth: number,
  logicalHeight: number,
  registry: CanvasSurfaceRegistry,
  preservePixels = true,
  remap?: {
    sx?: number;
    sy?: number;
    sw?: number;
    sh?: number;
    dx: number;
    dy: number;
    drawW: number;
    drawH: number;
  }
): void {
  const captured: Array<{ canvas: HTMLCanvasElement; oldW: number; oldH: number } | null> = [];
  const needsResize: boolean[] = [];
  try {
    for (let i = 0; i < count; i++) {
      const existing = layers[i];
      const remapShifts =
        Boolean(remap && existing) &&
        ((remap?.sx ?? 0) !== 0 ||
          (remap?.sy ?? 0) !== 0 ||
          remap?.dx !== 0 ||
          remap?.dy !== 0 ||
          (remap?.sw ?? existing.width) !== existing.width ||
          (remap?.sh ?? existing.height) !== existing.height ||
          remap?.drawW !== existing.width ||
          remap?.drawH !== existing.height);
      const dirty =
        !existing || existing.width !== logicalWidth || existing.height !== logicalHeight || remapShifts;
      needsResize[i] = dirty;
      let preserved: { canvas: HTMLCanvasElement; oldW: number; oldH: number } | null = null;
      if (dirty && preservePixels && existing && existing.width > 0 && existing.height > 0) {
        const oldCtx = layerCtxs[i];
        if (oldCtx && hasPaintedPixels(oldCtx, existing.width, existing.height)) {
          const snap = document.createElement('canvas');
          snap.width = existing.width;
          snap.height = existing.height;
          snap.getContext('2d')?.drawImage(existing, 0, 0);
          preserved = { canvas: snap, oldW: existing.width, oldH: existing.height };
        }
      }
      captured[i] = preserved;
    }

    for (let i = 0; i < count; i++) {
      if (!needsResize[i]) continue;
      const canvas = registry.allocateCanvas(`l1-layer-${i}`, logicalWidth, logicalHeight);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error(`Failed creating paint layer ${i}`);
      ctx.clearRect(0, 0, logicalWidth, logicalHeight);
      const preserved = captured[i];
      if (preserved) {
        const sx = remap?.sx ?? 0;
        const sy = remap?.sy ?? 0;
        const sw = remap?.sw ?? preserved.oldW;
        const sh = remap?.sh ?? preserved.oldH;
        const dx = remap ? remap.dx : Math.round((logicalWidth - preserved.oldW) / 2);
        const dy = remap ? remap.dy : Math.round((logicalHeight - preserved.oldH) / 2);
        const dw = remap ? remap.drawW : preserved.oldW;
        const dh = remap ? remap.drawH : preserved.oldH;
        ctx.drawImage(preserved.canvas, sx, sy, sw, sh, dx, dy, dw, dh);
        preserved.canvas.width = 0;
        preserved.canvas.height = 0;
      }
      layers[i] = canvas;
      layerCtxs[i] = ctx;
    }
  } finally {
    for (const preserved of captured) {
      if (preserved && (preserved.canvas.width > 0 || preserved.canvas.height > 0)) {
        preserved.canvas.width = 0;
        preserved.canvas.height = 0;
      }
    }
  }
}

/** Places a sticker onto L3 (spiraling auto-placed repeats) and pushes its undo command. */
export function placeStickerOp(params: {
  stickers: StickerLayerManager;
  history: CommandHistory;
  assetId: string;
  tier: StudioTier;
  logicalWidth: number;
  logicalHeight: number;
  cx?: number;
  cy?: number;
  finish?: StickerFinish;
  scale?: number;
  captureCheckpoint?: () => LayerCheckpointRgba | null;
}): PlaceStickerCommand {
  let px = Math.round(params.cx ?? params.logicalWidth * 0.5);
  let py = Math.round(params.cy ?? params.logicalHeight * 0.5);
  if (params.cx === undefined && params.cy === undefined) {
    const idx = params.stickers.getInstances().length;
    if (idx > 0) {
      const angle = ((idx - 1) % 8) * (Math.PI / 4);
      const radius = 34 + Math.floor((idx - 1) / 8) * 28;
      px = Math.round(Math.max(96, Math.min(params.logicalWidth - 96, px + Math.cos(angle) * radius)));
      py = Math.round(Math.max(96, Math.min(params.logicalHeight - 96, py + Math.sin(angle) * radius)));
    }
  }
  const created = params.stickers.addInstance({
    assetId: params.assetId,
    cx: px,
    cy: py,
    scale: params.scale ?? 1,
    rotationRad: 0,
    finish: sanitizeStickerFinish(params.finish),
  });
  const cmd: PlaceStickerCommand = {
    kind: 'place_sticker',
    id: params.history.allocateCommandId(),
    instance: { ...created },
  };
  params.history.pushCommand(cmd, params.tier, params.captureCheckpoint);
  return cmd;
}

export function deleteStickerOp(
  stickers: StickerLayerManager,
  history: CommandHistory,
  instanceId: string | null,
  tier: StudioTier = 'play'
): StudioCommand | null {
  if (!instanceId || !stickers.removeInstance(instanceId)) return null;
  const cmd: StudioCommand = { kind: 'remove_sticker', id: history.allocateCommandId(), instanceId };
  history.pushCommand(cmd, tier);
  return cmd;
}

/**
 * Computes the effective exposed paint layer count for a tier, expanding Create beyond 2
 * when an imported/opened Studio sheet already has paint pixels on an upper layer.
 */
export function resolveEffectiveLayerCountForTier(
  tier: StudioTier,
  layerCount: number,
  layerHasPixels?: readonly boolean[]
): number {
  const safeCount = Math.max(1, layerCount);
  const baseMax = MAX_PAINT_LAYERS_BY_TIER[tier];
  if (tier === 'play' || tier === 'studio') return Math.min(safeCount, baseMax);
  let highestPopulated = -1;
  if (layerHasPixels) {
    for (let i = Math.min(safeCount, layerHasPixels.length) - 1; i >= 0; i--) {
      if (layerHasPixels[i]) {
        highestPopulated = i;
        break;
      }
    }
  }
  return Math.min(safeCount, Math.max(baseMax, highestPopulated + 1));
}

/**
 * Picks the highest visible layer that already has paint pixels (falling back to highest visible
 * layer index or 0) when saved artwork metadata omits `activeLayerIndex`.
 */
export function resolveDefaultActiveLayer(
  layerVisible: readonly boolean[],
  layerHasPixels?: readonly boolean[],
  layerCount = layerVisible.length
): number {
  const count = Math.max(0, Math.min(layerCount, layerVisible.length));
  if (count <= 0) return 0;
  if (layerHasPixels) {
    for (let i = count - 1; i >= 0; i--) {
      if (layerVisible[i] && layerHasPixels[i]) return i;
    }
  }
  for (let i = count - 1; i >= 0; i--) {
    if (layerVisible[i]) return i;
  }
  return 0;
}

/**
 * Resolves the natural active layer when opening or reloading a saved artwork:
 * lands on the topmost visible populated layer (or Layer 1 / 0 on blank sheets),
 * sanitized for the active Studio Tier.
 */
export function resolveRestoredActiveLayer(
  tier: StudioTier,
  layerCount: number,
  layerVisible: boolean[],
  layerHasPixels?: readonly boolean[]
): number {
  const count = Math.max(0, Math.min(layerCount, layerVisible.length));
  let hasVisiblePainted = false;
  if (layerHasPixels) {
    for (let i = 0; i < count; i++) {
      if (layerVisible[i] && layerHasPixels[i]) {
        hasVisiblePainted = true;
        break;
      }
    }
  }
  const targetLayer = hasVisiblePainted
    ? resolveDefaultActiveLayer(layerVisible, layerHasPixels, layerCount)
    : layerVisible[0]
      ? 0
      : resolveDefaultActiveLayer(layerVisible, layerHasPixels, layerCount);
  return resolveActiveLayerForTier(tier, layerCount, layerVisible, targetLayer, layerHasPixels);
}

/** Binds Play tier to the topmost visible populated layer (or Layer 1) and sanitizes Create/Studio active layer indices. */
export function resolveActiveLayerForTier(
  tier: StudioTier,
  layerCount: number,
  layerVisible: boolean[],
  activeLayerIndex: number,
  layerHasPixels?: readonly boolean[]
): number {
  if (layerCount <= 0) return 0;
  if (tier === 'play') {
    let target = -1;
    if (layerHasPixels) {
      for (let i = layerCount - 1; i >= 0; i--) {
        if (layerVisible[i] && layerHasPixels[i]) {
          target = i;
          break;
        }
      }
    }
    if (target < 0) {
      if (layerVisible[0]) {
        target = 0;
      } else {
        for (let i = layerCount - 1; i >= 0; i--) {
          if (layerVisible[i]) {
            target = i;
            break;
          }
        }
      }
    }
    if (target < 0) target = 0;
    layerVisible[target] = true;
    return target;
  }
  const maxAllowed = resolveEffectiveLayerCountForTier(tier, layerCount, layerHasPixels);
  const clamped =
    activeLayerIndex >= maxAllowed || activeLayerIndex < 0
      ? resolveDefaultActiveLayer(layerVisible, layerHasPixels, maxAllowed)
      : activeLayerIndex;
  if (!layerVisible[clamped]) {
    for (let i = 0; i < maxAllowed; i++) {
      if (layerVisible[i]) {
        return resolveDefaultActiveLayer(layerVisible, layerHasPixels, maxAllowed);
      }
    }
  }
  return clamped;
}
