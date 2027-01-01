import { getStarterPatternById } from '../content/starter-patterns';
import { decompressRgba32Into } from '../core/rle-codec';
import { renderShapeCommand } from '../core/shapes';
import type {
  BrushToolId,
  LayerBlendMode,
  PaperId,
  PatternAsset,
  RemapArtboardCommand,
  RleLayerCheckpoint,
  StudioCommand,
} from '../core/types';
import { resetSmudgeCache } from './advanced-brushes';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import { stampCutoutOntoLayer } from './fold-renderer';
import {
  applyPatternBucketFill,
  createPatternFromRgbaBytes,
  renderStarterPatternTile,
} from './pattern-renderer';
import type { StickerLayerManager } from './sticker-layer';
import { replayStrokeCommand } from './stroke-executor';
import type { WetTilePool } from './wet-tile-pool';

export {
  deleteStickerOp,
  ensureResizedPaintLayers,
  hasPaintedPixels,
  placeStickerOp,
  resolveActiveLayerForTier,
  resolveDefaultActiveLayer,
  resolveEffectiveLayerCountForTier,
  resolveRestoredActiveLayer,
} from './layer-tier-ops';

export interface CommandRunnerHost {
  readonly registry: CanvasSurfaceRegistry;
  readonly wetPool: WetTilePool;
  readonly coloring: ColoringLayerController;
  readonly stickers: StickerLayerManager;
  readonly customPatternTiles: Map<string, HTMLCanvasElement>;
  readonly customPatternAssets?: Map<string, PatternAsset>;
  getLogicalSize(): { width: number; height: number };
  getInitialSize?: () => { width: number; height: number };
  resetToInitialSize?: (width: number, height: number) => void;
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
    try {
      const tile = createPatternFromRgbaBytes(asset);
      setCappedPatternTile(customTiles, patternId, tile);
      return tile;
    } catch {
      return null;
    }
  }

  return null;
}

/** Resolves a `pattern_brush` stroke tile with consistent `'pat-polka'` fallback across live, animated, and sync replay. */
export function resolveStrokePatternTile(
  tool: BrushToolId,
  patternId: string | undefined,
  customTiles: Map<string, HTMLCanvasElement>,
  registeredAssets?: Map<string, PatternAsset>
): HTMLCanvasElement | null {
  if (tool !== 'pattern_brush') return null;
  return (
    resolvePatternTileCanvas(patternId ?? 'pat-polka', customTiles, registeredAssets) ??
    resolvePatternTileCanvas('pat-polka', customTiles)
  );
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
    const patTile = resolveStrokePatternTile(
      cmd.tool,
      cmd.patternId,
      host.customPatternTiles,
      host.customPatternAssets
    );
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
  let { width, height } = host.getLogicalSize();
  resetSmudgeCache();

  const canUseCheckpoint =
    checkpoint !== null &&
    checkpoint.width === width &&
    checkpoint.height === height &&
    Boolean(host.getLayerCtx(checkpoint.layerIndex));

  if (!canUseCheckpoint && host.getInitialSize && host.resetToInitialSize) {
    const initSize = host.getInitialSize();
    if (
      initSize.width > 0 &&
      initSize.height > 0 &&
      (initSize.width !== width || initSize.height !== height)
    ) {
      host.resetToInitialSize(initSize.width, initSize.height);
      const updated = host.getLogicalSize();
      width = updated.width;
      height = updated.height;
    }
  }

  for (const ctx of host.getAllLayerCtxs()) {
    ctx.clearRect(0, 0, width, height);
  }
  host.stickers.clearInstances();
  host.clearSelectedSticker();
  host.setActivePaper(host.getInitialPaper?.() ?? 'warm_ivory');
  host.resetLayerStyles?.();

  let replayStart = 0;
  if (canUseCheckpoint && checkpoint) {
    writeLayerRleToCtx(
      host.getLayerCtx(checkpoint.layerIndex),
      checkpoint.rleBytes,
      checkpoint.width,
      checkpoint.height
    );
    for (const extra of checkpoint.extraLayers ?? []) {
      writeLayerRleToCtx(
        host.getLayerCtx(extra.layerIndex),
        extra.rleBytes,
        checkpoint.width,
        checkpoint.height
      );
    }
    replayStart = checkpoint.commandCursor;
    // Replay lightweight L3 scene-graph, paper, clear_layer(stickers), layer styles, and coloring state prior to checkpoint
    let targetColoringPageId: string | null = host.getInitialColoringPageId?.() ?? null;
    const styleSlots: Array<{ visible: boolean; opacity: number; blendMode: LayerBlendMode }> = [
      { visible: true, opacity: 1, blendMode: 'normal' },
      { visible: true, opacity: 1, blendMode: 'normal' },
      { visible: true, opacity: 1, blendMode: 'normal' },
    ];
    let hasStyleMutation = false;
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
        const slot = styleSlots[cmd.layerIndex];
        if (slot) {
          if (typeof cmd.visible === 'boolean') slot.visible = cmd.visible;
          if (typeof cmd.opacity === 'number' && Number.isFinite(cmd.opacity)) {
            slot.opacity = Math.max(0.1, Math.min(1, cmd.opacity));
          }
          if (cmd.blendMode === 'normal' || cmd.blendMode === 'multiply' || cmd.blendMode === 'screen') {
            slot.blendMode = cmd.blendMode;
          }
          hasStyleMutation = true;
        }
      } else if (cmd.kind === 'reorder_layer') {
        if (
          cmd.fromIndex >= 0 &&
          cmd.fromIndex < styleSlots.length &&
          cmd.toIndex >= 0 &&
          cmd.toIndex < styleSlots.length &&
          cmd.fromIndex !== cmd.toIndex
        ) {
          const tmp = styleSlots[cmd.fromIndex];
          styleSlots[cmd.fromIndex] = styleSlots[cmd.toIndex];
          styleSlots[cmd.toIndex] = tmp;
          hasStyleMutation = true;
        }
      } else if (cmd.kind === 'set_coloring') {
        targetColoringPageId = cmd.pageId;
      }
    }
    if (hasStyleMutation && host.setLayerStyle) {
      for (let idx = 0; idx < styleSlots.length; idx++) {
        host.setLayerStyle(idx, styleSlots[idx]);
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
