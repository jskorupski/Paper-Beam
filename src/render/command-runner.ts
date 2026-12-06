import { getStarterPatternById } from '../content/starter-patterns';
import type { CommandHistory } from '../core/command-log';
import { MAX_PAINT_LAYERS_BY_TIER } from '../core/constants';
import { decompressRgba32 } from '../core/rle-codec';
import { renderShapeCommand } from '../core/shapes';
import type { PaperId, PatternAsset, RleLayerCheckpoint, StudioCommand, StudioTier } from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import { stampCutoutOntoLayer } from './fold-renderer';
import { captureLayerCheckpointData } from './layer-ops';
import {
  applyPatternBucketFill,
  createPatternFromRgbaBytes,
  renderStarterPatternTile,
} from './pattern-renderer';
import type { StickerLayerManager } from './sticker-layer';
import { replayStrokeCommand } from './stroke-executor';
import type { WetTilePool } from './wet-tile-pool';

export interface CommandRunnerHost {
  readonly registry: CanvasSurfaceRegistry;
  readonly wetPool: WetTilePool;
  readonly coloring: ColoringLayerController;
  readonly stickers: StickerLayerManager;
  readonly customPatternTiles: Map<string, HTMLCanvasElement>;
  getLogicalSize(): { width: number; height: number };
  getLayerCtx(index: number): CanvasRenderingContext2D | undefined;
  getAllLayerCtxs(): readonly CanvasRenderingContext2D[];
  getInitialPaper?: () => PaperId;
  setActivePaper(paperId: PaperId): void;
  clearSelectedSticker(): void;
}

export function resolvePatternTileCanvas(
  patternId: string,
  customTiles: Map<string, HTMLCanvasElement>,
  registeredAssets?: Map<string, PatternAsset>
): HTMLCanvasElement | null {
  const cachedCustom = customTiles.get(patternId);
  if (cachedCustom) return cachedCustom;

  const starter = getStarterPatternById(patternId);
  if (starter) {
    const tile = renderStarterPatternTile(starter);
    customTiles.set(patternId, tile);
    return tile;
  }

  const asset = registeredAssets?.get(patternId);
  if (asset) {
    const tile = createPatternFromRgbaBytes(asset);
    customTiles.set(patternId, tile);
    return tile;
  }

  return null;
}

export function executeStudioCommand(host: CommandRunnerHost, cmd: StudioCommand): void {
  const { width, height } = host.getLogicalSize();

  if (cmd.kind === 'set_paper') {
    host.setActivePaper(cmd.paperId);
    return;
  }
  if (cmd.kind === 'set_coloring') {
    host.coloring.applyCachedPageSync(cmd.pageId, host.registry);
    return;
  }
  if (cmd.kind === 'clear_layer') {
    host.getLayerCtx(cmd.layerIndex)?.clearRect(0, 0, width, height);
    host.stickers.clearInstances();
    host.clearSelectedSticker();
    return;
  }
  if (cmd.kind === 'fill') {
    host.coloring.executeFillCommand(host.getLayerCtx(cmd.layerIndex), width, height, cmd);
    return;
  }
  if (cmd.kind === 'pattern_fill') {
    const layerCtx = host.getLayerCtx(cmd.layerIndex);
    const tile = resolvePatternTileCanvas(cmd.patternId, host.customPatternTiles);
    if (layerCtx && tile) {
      applyPatternBucketFill(layerCtx, width, height, cmd.x, cmd.y, tile, host.coloring.getRegionMap());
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
        ? resolvePatternTileCanvas(cmd.patternId ?? 'pat-polka', host.customPatternTiles)
        : null;
    replayStrokeCommand({
      cmd,
      targetCtx,
      wetPool: host.wetPool,
      registry: host.registry,
      coloring: host.coloring,
      logicalWidth: width,
      logicalHeight: height,
      patternTile: patTile,
    });
  }
}

export function restoreCommandsWithCheckpoint(
  host: CommandRunnerHost,
  commands: readonly StudioCommand[],
  targetCursor: number,
  checkpoint: RleLayerCheckpoint | null
): void {
  const { width, height } = host.getLogicalSize();
  for (const ctx of host.getAllLayerCtxs()) {
    ctx.clearRect(0, 0, width, height);
  }
  host.stickers.clearInstances();
  host.clearSelectedSticker();
  host.setActivePaper(host.getInitialPaper?.() ?? 'warm_ivory');

  let replayStart = 0;
  if (checkpoint) {
    const targetCtx = host.getLayerCtx(checkpoint.layerIndex);
    if (targetCtx) {
      const rgba = decompressRgba32(checkpoint.rleBytes);
      const imgData = targetCtx.createImageData(checkpoint.width, checkpoint.height);
      imgData.data.set(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength));
      targetCtx.putImageData(imgData, 0, 0);
      replayStart = checkpoint.commandCursor;
    }
    // Replay lightweight L3 scene-graph, paper, and coloring state prior to L1 bitmap checkpoint
    let targetColoringPageId: string | null = null;
    for (let i = 0; i < replayStart && i < targetCursor; i++) {
      const cmd = commands[i];
      if (cmd.kind === 'place_sticker' || cmd.kind === 'transform_sticker' || cmd.kind === 'remove_sticker') {
        executeStudioCommand(host, cmd);
      } else if (cmd.kind === 'set_paper') {
        host.setActivePaper(cmd.paperId);
      } else if (cmd.kind === 'set_coloring') {
        targetColoringPageId = cmd.pageId;
      }
    }
    if (host.coloring.getActivePageId() !== targetColoringPageId) {
      host.coloring.applyCachedPageSync(targetColoringPageId, host.registry);
    }
  } else {
    host.coloring.clear(host.registry);
  }

  for (let i = replayStart; i < targetCursor; i++) {
    executeStudioCommand(host, commands[i]);
  }
}

export function hasPaintedPixels(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  const data = new Uint32Array(ctx.getImageData(0, 0, width, height).data.buffer);
  for (let i = 0; i < data.length; i++) {
    if (data[i] >>> 24 !== 0) return true;
  }
  return false;
}

export function ensureResizedPaintLayers(
  layers: HTMLCanvasElement[],
  layerCtxs: CanvasRenderingContext2D[],
  count: number,
  logicalWidth: number,
  logicalHeight: number,
  registry: CanvasSurfaceRegistry
): void {
  for (let i = 0; i < count; i++) {
    const existing = layers[i];
    if (!existing || existing.width !== logicalWidth || existing.height !== logicalHeight) {
      const oldW = existing?.width ?? 0;
      const oldH = existing?.height ?? 0;
      const oldCtx = layerCtxs[i];
      let preserved: HTMLCanvasElement | null = null;
      if (existing && oldW > 0 && oldH > 0 && oldCtx && hasPaintedPixels(oldCtx, oldW, oldH)) {
        preserved = document.createElement('canvas');
        preserved.width = oldW;
        preserved.height = oldH;
        preserved.getContext('2d')?.drawImage(existing, 0, 0);
      }
      const canvas = registry.allocateCanvas(`l1-layer-${i}`, logicalWidth, logicalHeight);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error(`Failed creating paint layer ${i}`);
      if (preserved) {
        ctx.drawImage(
          preserved,
          Math.round((logicalWidth - oldW) / 2),
          Math.round((logicalHeight - oldH) / 2)
        );
        preserved.width = 0;
        preserved.height = 0;
      }
      layers[i] = canvas;
      layerCtxs[i] = ctx;
    }
  }
}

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

export function clearActiveLayerOp(params: {
  layerCtx: CanvasRenderingContext2D | undefined;
  layerIndex: number;
  width: number;
  height: number;
  stickers: StickerLayerManager;
  history: CommandHistory;
  tier: StudioTier;
}): StudioCommand {
  params.layerCtx?.clearRect(0, 0, params.width, params.height);
  params.stickers.clearInstances();
  const cmd: StudioCommand = {
    kind: 'clear_layer',
    id: params.history.allocateCommandId(),
    layerIndex: params.layerIndex,
  };
  params.history.pushCommand(cmd, params.tier, () =>
    captureLayerCheckpointData(params.layerCtx, params.layerIndex, params.width, params.height)
  );
  return cmd;
}

export function clearLayersAndStickersOp(params: {
  layerCtxs: readonly CanvasRenderingContext2D[];
  layerCount: number;
  width: number;
  height: number;
  stickers: StickerLayerManager;
  history: CommandHistory;
  tier: StudioTier;
}): StudioCommand[] {
  const cmds: StudioCommand[] = [];
  for (let i = 0; i < params.layerCount; i++) {
    const ctx = params.layerCtxs[i];
    ctx?.clearRect(0, 0, params.width, params.height);
    const cmd: StudioCommand = { kind: 'clear_layer', id: params.history.allocateCommandId(), layerIndex: i };
    params.history.pushCommand(cmd, params.tier, () =>
      captureLayerCheckpointData(ctx, i, params.width, params.height)
    );
    cmds.push(cmd);
  }
  params.stickers.clearInstances();
  return cmds;
}

export function resolveActiveLayerForTier(
  tier: StudioTier,
  layerCount: number,
  layerVisible: boolean[],
  activeLayerIndex: number
): number {
  const needed = MAX_PAINT_LAYERS_BY_TIER[tier];
  if (tier === 'play') {
    let topVisible = 0;
    for (let i = layerCount - 1; i >= 0; i--) {
      if (layerVisible[i]) {
        topVisible = i;
        break;
      }
    }
    layerVisible[topVisible] = true;
    return topVisible;
  }
  return activeLayerIndex >= needed ? needed - 1 : activeLayerIndex;
}

export async function runReplaySequence(
  host: CommandRunnerHost,
  commands: readonly StudioCommand[],
  loadColoringPage: (pageId: string | null) => Promise<void>
): Promise<void> {
  for (const cmd of commands) {
    if (cmd.kind === 'set_coloring') {
      await loadColoringPage(cmd.pageId);
    } else {
      executeStudioCommand(host, cmd);
    }
  }
}
