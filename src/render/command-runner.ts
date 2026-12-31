import { getStarterPatternById } from '../content/starter-patterns';
import type { CommandHistory } from '../core/command-log';
import { MAX_PAINT_LAYERS_BY_TIER } from '../core/constants';
import { decompressRgba32Into } from '../core/rle-codec';
import { renderShapeCommand } from '../core/shapes';
import type {
  LayerBlendMode,
  PaperId,
  PatternAsset,
  RemapArtboardCommand,
  RleLayerCheckpoint,
  StudioCommand,
  StudioTier,
} from '../core/types';
import { resetSmudgeCache } from './advanced-brushes';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import { stampCutoutOntoLayer } from './fold-renderer';
import { captureLayerCheckpointData } from './layer-ops';
import {
  applyPatternBucketFill,
  createPatternFromRgbaBytes,
  renderStarterPatternTile,
} from './pattern-renderer';
import { type StickerLayerManager, sanitizeStickerFinish } from './sticker-layer';
import { replayStrokeCommand } from './stroke-executor';
import type { WetTilePool } from './wet-tile-pool';

export interface CommandRunnerHost {
  readonly registry: CanvasSurfaceRegistry;
  readonly wetPool: WetTilePool;
  readonly coloring: ColoringLayerController;
  readonly stickers: StickerLayerManager;
  readonly customPatternTiles: Map<string, HTMLCanvasElement>;
  readonly customPatternAssets?: Map<string, PatternAsset>;
  getLogicalSize(): { width: number; height: number };
  getLayerCtx(index: number): CanvasRenderingContext2D | undefined;
  getAllLayerCtxs(): readonly CanvasRenderingContext2D[];
  getInitialPaper?: () => PaperId;
  getInitialColoringPageId?: () => string | null;
  setActivePaper(paperId: PaperId): void;
  setLayerStyle?: (
    layerIndex: number,
    style: { opacity?: number; blendMode?: LayerBlendMode; visible?: boolean }
  ) => void;
  resetLayerStyles?: () => void;
  reorderLayer?: (fromIndex: number, toIndex: number) => void;
  remapArtboard?: (cmd: RemapArtboardCommand) => void;
  clearSelectedSticker(): void;
  isLayerBlank?: (layerIndex: number) => boolean;
  layerHasPixels?: boolean[];
  getLayerVisibility?: () => readonly boolean[];
}

const PATTERN_TILE_CACHE_CAP = 16;

function setCappedPatternTile(
  customTiles: Map<string, HTMLCanvasElement>,
  id: string,
  tile: HTMLCanvasElement
): void {
  if (customTiles.has(id)) customTiles.delete(id);
  while (customTiles.size >= PATTERN_TILE_CACHE_CAP) {
    const oldestKey = customTiles.keys().next().value;
    if (oldestKey === undefined) break;
    const old = customTiles.get(oldestKey);
    if (old) {
      old.width = 0;
      old.height = 0;
    }
    customTiles.delete(oldestKey);
  }
  customTiles.set(id, tile);
}

/** Looks up a starter or custom pattern tile, maintaining a 16-slot LRU GPU canvas cache. */
export function resolvePatternTileCanvas(
  patternId: string,
  customTiles: Map<string, HTMLCanvasElement>,
  registeredAssets?: Map<string, PatternAsset>
): HTMLCanvasElement | null {
  const cachedCustom = customTiles.get(patternId);
  if (cachedCustom) {
    customTiles.delete(patternId);
    customTiles.set(patternId, cachedCustom);
    return cachedCustom;
  }

  const starter = getStarterPatternById(patternId);
  if (starter) {
    const tile = renderStarterPatternTile(starter);
    setCappedPatternTile(customTiles, patternId, tile);
    return tile;
  }

  const asset = registeredAssets?.get(patternId);
  if (asset) {
    const tile = createPatternFromRgbaBytes(asset);
    setCappedPatternTile(customTiles, patternId, tile);
    return tile;
  }

  return null;
}

/** Updates per-layer non-empty flags centrally when a `StudioCommand` mutates L1 paint layers. */
export function markCommandLayerHasPixels(layerHasPixels: boolean[], cmd: StudioCommand): void {
  if (cmd.kind === 'reorder_layer') {
    const { fromIndex, toIndex } = cmd;
    if (
      fromIndex >= 0 &&
      fromIndex < layerHasPixels.length &&
      toIndex >= 0 &&
      toIndex < layerHasPixels.length &&
      fromIndex !== toIndex
    ) {
      const tmp = layerHasPixels[fromIndex] ?? false;
      layerHasPixels[fromIndex] = layerHasPixels[toIndex] ?? false;
      layerHasPixels[toIndex] = tmp;
    }
    return;
  }
  if (cmd.kind === 'set_layer_style') return;
  if (!('layerIndex' in cmd) || typeof cmd.layerIndex !== 'number') return;
  if (cmd.layerIndex < 0 || cmd.layerIndex >= layerHasPixels.length) return;
  if (cmd.kind === 'clear_layer') {
    if (cmd.allLayers) {
      for (let i = 0; i < layerHasPixels.length; i++) layerHasPixels[i] = false;
    } else {
      layerHasPixels[cmd.layerIndex] = false;
    }
    return;
  }
  if (cmd.kind === 'stroke' && cmd.tool === 'eraser') return;
  layerHasPixels[cmd.layerIndex] = true;
}

/** Applies a discrete `StudioCommand` (`stroke`, `fill`, `shape`, `sticker`, or paper/layer change). */
export function executeStudioCommand(host: CommandRunnerHost, cmd: StudioCommand): void {
  executeStudioCommandInner(host, cmd);
  if (host.layerHasPixels) {
    markCommandLayerHasPixels(host.layerHasPixels, cmd);
  }
}

function executeStudioCommandInner(host: CommandRunnerHost, cmd: StudioCommand): void {
  const { width, height } = host.getLogicalSize();

  if (cmd.kind === 'set_paper') {
    host.setActivePaper(cmd.paperId);
    return;
  }
  if (cmd.kind === 'set_layer_style') {
    host.setLayerStyle?.(cmd.layerIndex, {
      opacity: cmd.opacity,
      blendMode: cmd.blendMode,
      visible: cmd.visible,
    });
    return;
  }
  if (cmd.kind === 'reorder_layer') {
    host.reorderLayer?.(cmd.fromIndex, cmd.toIndex);
    return;
  }
  if (cmd.kind === 'remap_artboard') {
    host.remapArtboard?.(cmd);
    return;
  }
  if (cmd.kind === 'set_coloring') {
    host.coloring.applyCachedPageSync(cmd.pageId, host.registry, width, height);
    return;
  }
  if (cmd.kind === 'clear_layer') {
    if (cmd.allLayers) {
      for (const ctx of host.getAllLayerCtxs()) {
        ctx.clearRect(0, 0, width, height);
      }
    } else {
      host.getLayerCtx(cmd.layerIndex)?.clearRect(0, 0, width, height);
    }
    if (cmd.clearStickers !== false) {
      host.stickers.clearInstances();
      host.clearSelectedSticker();
    }
    return;
  }
  if (cmd.kind === 'fill') {
    host.coloring.executeFillCommand(host.getLayerCtx(cmd.layerIndex), width, height, cmd);
    return;
  }
  if (cmd.kind === 'pattern_fill') {
    const layerCtx = host.getLayerCtx(cmd.layerIndex);
    const tile = resolvePatternTileCanvas(cmd.patternId, host.customPatternTiles, host.customPatternAssets);
    if (layerCtx && tile) {
      const regionMap = host.coloring.getRegionMap();
      const useRegions = regionMap !== null && cmd.stayInsideLines !== false;
      const rid = useRegions && regionMap ? host.coloring.getRegionAt(cmd.x, cmd.y) : 0;
      const clipMask = rid > 0 ? host.coloring.getOrBuildRegionClipMask(rid, host.registry) : null;
      applyPatternBucketFill(
        layerCtx,
        width,
        height,
        cmd.x,
        cmd.y,
        tile,
        useRegions ? regionMap : null,
        undefined,
        {
          layerIsBlank: host.isLayerBlank?.(cmd.layerIndex),
          clipMask,
        }
      );
    }
    return;
  }
  if (cmd.kind === 'shape') {
    const ctx = host.getLayerCtx(cmd.layerIndex);
    if (ctx) renderShapeCommand(ctx, cmd);
    return;
  }
  if (cmd.kind === 'stamp_cutout') {
    const ctx = host.getLayerCtx(cmd.layerIndex);
    if (ctx) stampCutoutOntoLayer(ctx, cmd.foldMode, cmd.paperColor, cmd.cuts, cmd.cx, cmd.cy, cmd.sizePx);
    return;
  }
  if (cmd.kind === 'place_sticker') {
    host.stickers.addInstance(cmd.instance);
    return;
  }
  if (cmd.kind === 'transform_sticker') {
    host.stickers.transformInstance(cmd.instanceId, {
      cx: cmd.cx,
      cy: cmd.cy,
      scale: cmd.scale,
      rotationRad: cmd.rotationRad,
    });
    return;
  }
  if (cmd.kind === 'remove_sticker') {
    host.stickers.removeInstance(cmd.instanceId);
    return;
  }
  if (cmd.kind === 'stroke') {
    const targetCtx = host.getLayerCtx(cmd.layerIndex);
    if (!targetCtx) return;
    const patTile =
      cmd.tool === 'pattern_brush'
        ? resolvePatternTileCanvas(
            cmd.patternId ?? 'pat-polka',
            host.customPatternTiles,
            host.customPatternAssets
          )
        : null;
    const vis = host.getLayerVisibility?.();
    const eraseCtxs = cmd.eraseAllLayers
      ? host.getAllLayerCtxs().filter((_, idx) => vis?.[idx] !== false)
      : undefined;
    replayStrokeCommand({
      cmd,
      targetCtx,
      allLayerCtxs: eraseCtxs,
      wetPool: host.wetPool,
      registry: host.registry,
      coloring: host.coloring,
      logicalWidth: width,
      logicalHeight: height,
      patternTile: patTile,
    });
  }
}

function writeLayerRleToCtx(
  targetCtx: CanvasRenderingContext2D | undefined,
  rleBytes: Uint8Array,
  width: number,
  height: number
): void {
  if (!targetCtx) return;
  const imgData = targetCtx.createImageData(width, height);
  decompressRgba32Into(rleBytes, new Uint32Array(imgData.data.buffer));
  targetCtx.putImageData(imgData, 0, 0);
}

/** Rebuilds sheet state up to `targetCursor` starting from the nearest RLE layer checkpoint. */
export function restoreCommandsWithCheckpoint(
  host: CommandRunnerHost,
  commands: readonly StudioCommand[],
  targetCursor: number,
  checkpoint: RleLayerCheckpoint | null
): void {
  const { width, height } = host.getLogicalSize();
  resetSmudgeCache();
  for (const ctx of host.getAllLayerCtxs()) {
    ctx.clearRect(0, 0, width, height);
  }
  host.stickers.clearInstances();
  host.clearSelectedSticker();
  host.setActivePaper(host.getInitialPaper?.() ?? 'warm_ivory');
  host.resetLayerStyles?.();

  let replayStart = 0;
  if (checkpoint && checkpoint.width === width && checkpoint.height === height) {
    const targetCtx = host.getLayerCtx(checkpoint.layerIndex);
    if (targetCtx) {
      writeLayerRleToCtx(targetCtx, checkpoint.rleBytes, checkpoint.width, checkpoint.height);
      for (const extra of checkpoint.extraLayers ?? []) {
        writeLayerRleToCtx(
          host.getLayerCtx(extra.layerIndex),
          extra.rleBytes,
          checkpoint.width,
          checkpoint.height
        );
      }
      replayStart = checkpoint.commandCursor;
    }
    // Replay lightweight L3 scene-graph, paper, clear_layer(stickers), and coloring state prior to L1 bitmap checkpoint
    let targetColoringPageId: string | null = host.getInitialColoringPageId?.() ?? null;
    for (let i = 0; i < replayStart && i < targetCursor; i++) {
      const cmd = commands[i];
      if (cmd.kind === 'place_sticker' || cmd.kind === 'transform_sticker' || cmd.kind === 'remove_sticker') {
        executeStudioCommand(host, cmd);
      } else if (cmd.kind === 'clear_layer' && cmd.clearStickers !== false) {
        host.stickers.clearInstances();
        host.clearSelectedSticker();
      } else if (cmd.kind === 'set_paper') {
        host.setActivePaper(cmd.paperId);
      } else if (cmd.kind === 'set_layer_style') {
        host.setLayerStyle?.(cmd.layerIndex, {
          opacity: cmd.opacity,
          blendMode: cmd.blendMode,
          visible: cmd.visible,
        });
      } else if (cmd.kind === 'set_coloring') {
        targetColoringPageId = cmd.pageId;
      }
    }
    if (host.coloring.getActivePageId() !== targetColoringPageId) {
      host.coloring.applyCachedPageSync(targetColoringPageId, host.registry, width, height);
    }
  } else {
    const initialColoring = host.getInitialColoringPageId?.() ?? null;
    if (initialColoring) {
      if (host.coloring.getActivePageId() !== initialColoring) {
        host.coloring.applyCachedPageSync(initialColoring, host.registry, width, height);
      }
    } else {
      host.coloring.clear(host.registry);
    }
  }

  for (let i = replayStart; i < targetCursor; i++) {
    executeStudioCommand(host, commands[i]);
  }
}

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
  finish?: import('../core/types').StickerFinish;
  scale?: number;
  captureCheckpoint?: () => ReturnType<typeof captureLayerCheckpointData>;
}): import('../core/types').PlaceStickerCommand {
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
  const cmd: import('../core/types').PlaceStickerCommand = {
    kind: 'place_sticker',
    id: params.history.allocateCommandId(),
    instance: { ...created },
  };
  params.history.pushCommand(cmd, params.tier, params.captureCheckpoint);
  return cmd;
}

/** Updates a selected L3 sticker's position/scale/rotation and optionally records undo history. */
export function transformStickerOp(params: {
  stickers: StickerLayerManager;
  history: CommandHistory;
  selectedStickerId: string | null;
  cx: number;
  cy: number;
  options?: { scale?: number; rotationRad?: number; tier?: StudioTier; recordCommand?: boolean };
}): StudioCommand | null {
  const inst = params.selectedStickerId
    ? params.stickers.getInstanceById(params.selectedStickerId)
    : undefined;
  if (!inst) return null;
  const updated = params.stickers.transformInstance(inst.instanceId, {
    cx: Math.round(params.cx),
    cy: Math.round(params.cy),
    scale: params.options?.scale ?? inst.scale,
    rotationRad: params.options?.rotationRad ?? inst.rotationRad,
  });
  if (!updated || params.options?.recordCommand === false) return null;
  const cmd: StudioCommand = {
    kind: 'transform_sticker',
    id: params.history.allocateCommandId(),
    instanceId: updated.instanceId,
    cx: updated.cx,
    cy: updated.cy,
    scale: updated.scale,
    rotationRad: updated.rotationRad,
  };
  params.history.pushCommand(cmd, params.options?.tier ?? 'play');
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

/** Clears L1 paint on the active layer (preserving L3 stickers) and records a clear command. */
export function clearActiveLayerOp(params: {
  layerCtx: CanvasRenderingContext2D | undefined;
  layerIndex: number;
  width: number;
  height: number;
  stickers: StickerLayerManager;
  history: CommandHistory;
  tier: StudioTier;
  captureCheckpoint?: () => ReturnType<typeof captureLayerCheckpointData>;
}): StudioCommand {
  params.layerCtx?.clearRect(0, 0, params.width, params.height);
  const cmd: StudioCommand = {
    kind: 'clear_layer',
    id: params.history.allocateCommandId(),
    layerIndex: params.layerIndex,
    clearStickers: false,
  };
  params.history.pushCommand(
    cmd,
    params.tier,
    params.captureCheckpoint ??
      (() => captureLayerCheckpointData(params.layerCtx, params.layerIndex, params.width, params.height))
  );
  return cmd;
}

/** Clears every paint layer and removes all L3 stickers atomically. */
export function clearLayersAndStickersOp(params: {
  layerCtxs: readonly CanvasRenderingContext2D[];
  layerCount: number;
  width: number;
  height: number;
  stickers: StickerLayerManager;
  history: CommandHistory;
  tier: StudioTier;
  captureCheckpoint?: () => ReturnType<typeof captureLayerCheckpointData>;
}): StudioCommand[] {
  for (let i = 0; i < params.layerCount; i++) {
    params.layerCtxs[i]?.clearRect(0, 0, params.width, params.height);
  }
  params.stickers.clearInstances();
  const cmd: StudioCommand = {
    kind: 'clear_layer',
    id: params.history.allocateCommandId(),
    layerIndex: 0,
    allLayers: true,
    clearStickers: true,
  };
  params.history.pushCommand(
    cmd,
    params.tier,
    params.captureCheckpoint ??
      (() => captureLayerCheckpointData(params.layerCtxs[0], 0, params.width, params.height))
  );
  return [cmd];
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

/** Returns the highest L1 layer index referenced across a persisted command stream. */
export function getReplayMaxLayer(commands: readonly StudioCommand[]): number {
  let maxLayer = 0;
  for (const cmd of commands) {
    if ('layerIndex' in cmd && cmd.layerIndex > maxLayer) maxLayer = cmd.layerIndex;
    else if (cmd.kind === 'reorder_layer') {
      maxLayer = Math.max(maxLayer, cmd.fromIndex, cmd.toIndex);
    }
  }
  return maxLayer;
}

/** Replays an entire command list asynchronously, awaiting async coloring page loads in order. */
export async function runReplaySequence(
  host: CommandRunnerHost,
  commands: readonly StudioCommand[],
  loadColoringPage: (pageId: string | null) => Promise<void>,
  isCancelled?: () => boolean
): Promise<boolean> {
  for (const cmd of commands) {
    if (isCancelled?.()) return false;
    if (cmd.kind === 'set_coloring') {
      await loadColoringPage(cmd.pageId);
      if (isCancelled?.()) return false;
    } else {
      executeStudioCommand(host, cmd);
    }
  }
  return !isCancelled?.();
}
