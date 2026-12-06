import { getStarterPatternById } from '../content/starter-patterns';
import { decompressRgba32 } from '../core/rle-codec';
import { renderShapeCommand } from '../core/shapes';
import type { PatternAsset, RleLayerCheckpoint, StudioCommand } from '../core/types';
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

export interface CommandRunnerHost {
  readonly registry: CanvasSurfaceRegistry;
  readonly wetPool: WetTilePool;
  readonly coloring: ColoringLayerController;
  readonly stickers: StickerLayerManager;
  readonly customPatternTiles: Map<string, HTMLCanvasElement>;
  getLogicalSize(): { width: number; height: number };
  getLayerCtx(index: number): CanvasRenderingContext2D | undefined;
  getAllLayerCtxs(): readonly CanvasRenderingContext2D[];
  setActivePaper(paperId: StudioCommand extends never ? never : import('../core/types').PaperId): void;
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
  if (cmd.kind === 'clear_layer') {
    host.getLayerCtx(cmd.layerIndex)?.clearRect(0, 0, width, height);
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
    // Replay lightweight L3 scene-graph ops prior to L1 bitmap checkpoint
    for (let i = 0; i < replayStart && i < targetCursor; i++) {
      const cmd = commands[i];
      if (cmd.kind === 'place_sticker' || cmd.kind === 'transform_sticker' || cmd.kind === 'remove_sticker') {
        executeStudioCommand(host, cmd);
      }
    }
  }

  for (let i = replayStart; i < targetCursor; i++) {
    executeStudioCommand(host, commands[i]);
  }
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
