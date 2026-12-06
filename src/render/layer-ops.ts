import type { CommandHistory } from '../core/command-log';
import type { RegionIdMap } from '../core/region-mask';
import type {
  FillCommand,
  FoldCutOp,
  FoldMode,
  PatternFillCommand,
  ShapeCommand,
  ShapeKind,
  ShapeStyleMode,
  StampCutoutCommand,
  StudioCommand,
  StudioTier,
} from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { convertPaintToColoringLines } from './coloring-converter';
import type { ColoringLayerController } from './coloring-layer-controller';
import type { RippleEffect } from './display-compositor';

/**
 * Swaps two paint layer surfaces/contexts/visibility flags cleanly and returns updated `activeLayerIndex`.
 */
export function reorderLayerOp(
  layers: HTMLCanvasElement[],
  layerCtxs: CanvasRenderingContext2D[],
  layerVisible: boolean[],
  activeLayerIndex: number,
  fromIndex: number,
  toIndex: number,
  layerCount: number
): number {
  if (
    fromIndex < 0 ||
    fromIndex >= layerCount ||
    toIndex < 0 ||
    toIndex >= layerCount ||
    fromIndex === toIndex
  ) {
    return activeLayerIndex;
  }
  const tmpCanvas = layers[fromIndex];
  const tmpCtx = layerCtxs[fromIndex];
  const tmpVis = layerVisible[fromIndex] ?? true;

  layers[fromIndex] = layers[toIndex];
  layerCtxs[fromIndex] = layerCtxs[toIndex];
  layerVisible[fromIndex] = layerVisible[toIndex] ?? true;

  layers[toIndex] = tmpCanvas;
  layerCtxs[toIndex] = tmpCtx;
  layerVisible[toIndex] = tmpVis;

  if (activeLayerIndex === fromIndex) return toIndex;
  if (activeLayerIndex === toIndex) return fromIndex;
  return activeLayerIndex;
}

/**
 * Flattens visible paint layers into Sobel closed ink lines on L2 Coloring Layer and builds a fresh RegionIdMap.
 */
export function convertLayersToColoringPageOp(
  layers: readonly HTMLCanvasElement[],
  layerVisible: readonly boolean[],
  layerCount: number,
  width: number,
  height: number,
  coloring: ColoringLayerController,
  registry: CanvasSurfaceRegistry
): number {
  coloring.clearRegionMaskCache(registry);
  const flatCanvas = document.createElement('canvas');
  flatCanvas.width = width;
  flatCanvas.height = height;
  const flatCtx = flatCanvas.getContext('2d');
  if (!flatCtx) return 0;

  try {
    for (let i = 0; i < layerCount; i++) {
      if (layerVisible[i] && layers[i]) {
        flatCtx.drawImage(layers[i], 0, 0);
      }
    }
    const { lineArtCanvas, regionMap, regionCount } = convertPaintToColoringLines(
      flatCtx,
      width,
      height,
      registry
    );
    coloring.setCustomColoringLayer(`custom-coloring-${Date.now()}`, lineArtCanvas, regionMap, registry);
    return regionCount;
  } finally {
    flatCanvas.width = 0;
    flatCanvas.height = 0;
  }
}

async function canvasToPngArrayBuffer(canvas: HTMLCanvasElement): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('toBlob returned null'));
        return;
      }
      void blob.arrayBuffer().then(resolve, reject);
    }, 'image/png');
  });
}

/**
 * Generates Safari-safe `ArrayBuffer` thumbnail + composite PNG payloads and tears down temporary buffers.
 */
export async function captureArtworkSnapshotBuffers(
  displayCanvas: HTMLCanvasElement,
  maxThumbWidth = 360
): Promise<{ thumbnailBytes: ArrayBuffer; compositeBytes: ArrayBuffer } | null> {
  if (displayCanvas.width === 0 || displayCanvas.height === 0) return null;
  const ratio = Math.min(1, maxThumbWidth / displayCanvas.width);
  const tw = Math.max(64, Math.round(displayCanvas.width * ratio));
  const th = Math.max(48, Math.round(displayCanvas.height * ratio));
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = tw;
  thumbCanvas.height = th;
  const tCtx = thumbCanvas.getContext('2d');
  if (!tCtx) return null;

  try {
    tCtx.drawImage(displayCanvas, 0, 0, tw, th);
    const [thumbnailBytes, compositeBytes] = await Promise.all([
      canvasToPngArrayBuffer(thumbCanvas),
      canvasToPngArrayBuffer(displayCanvas),
    ]);
    return { thumbnailBytes, compositeBytes };
  } finally {
    thumbCanvas.width = 0;
    thumbCanvas.height = 0;
  }
}

export function captureLayerCheckpointData(
  ctx: CanvasRenderingContext2D | undefined,
  layerIndex: number,
  width: number,
  height: number
): {
  layerIndex: number;
  width: number;
  height: number;
  rgba: Uint32Array;
} | null {
  if (!ctx) return null;
  const img = ctx.getImageData(0, 0, width, height);
  return {
    layerIndex,
    width,
    height,
    rgba: new Uint32Array(img.data.buffer),
  };
}

export function executeBucketFillOp(params: {
  x: number;
  y: number;
  color: string;
  tier: StudioTier;
  glitter: boolean;
  patternId: string | null;
  activeLayerIndex: number;
  baseSeed: number;
  logicalWidth: number;
  logicalHeight: number;
  layerCtx: CanvasRenderingContext2D | undefined;
  history: CommandHistory;
  coloring: ColoringLayerController;
  ripples: RippleEffect[];
  executeCommand: (cmd: StudioCommand) => void;
  captureCheckpoint: () => ReturnType<typeof captureLayerCheckpointData>;
}): FillCommand | PatternFillCommand | null {
  if (!params.layerCtx) return null;
  if (params.patternId) {
    const cmd: PatternFillCommand = {
      kind: 'pattern_fill',
      id: params.history.allocateCommandId(),
      layerIndex: params.activeLayerIndex,
      patternId: params.patternId,
      x: Math.round(params.x),
      y: Math.round(params.y),
    };
    params.executeCommand(cmd);
    params.history.pushCommand(cmd, params.tier, params.captureCheckpoint);
    params.ripples.push({
      x: cmd.x,
      y: cmd.y,
      color: params.color,
      startedAt: performance.now(),
      durationMs: 160,
    });
    return cmd;
  }

  const seed = (params.baseSeed ^ ((params.history.getCursor() + 1) * 31337)) >>> 0;
  const cmd: FillCommand = {
    kind: 'fill',
    id: params.history.allocateCommandId(),
    layerIndex: params.activeLayerIndex,
    x: Math.round(params.x),
    y: Math.round(params.y),
    color: params.color,
    glitter: params.glitter,
    seed,
  };
  const changed = params.coloring.executeFillCommand(
    params.layerCtx,
    params.logicalWidth,
    params.logicalHeight,
    cmd
  );
  if (!changed) return null;
  params.history.pushCommand(cmd, params.tier, params.captureCheckpoint);
  params.ripples.push({
    x: cmd.x,
    y: cmd.y,
    color: params.color,
    startedAt: performance.now(),
    durationMs: 160,
  });
  return cmd;
}

export function buildShapeCommandOp(
  id: number,
  layerIndex: number,
  shapeKind: ShapeKind,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  color: string,
  styleMode: ShapeStyleMode,
  strokeWidth: number,
  stampPath?: string
): ShapeCommand {
  return {
    kind: 'shape',
    id,
    layerIndex,
    shapeKind,
    stampPath,
    cx: Math.round(cx),
    cy: Math.round(cy),
    rx: Math.round(rx),
    ry: Math.round(ry),
    rotationRad: 0,
    color,
    styleMode,
    strokeWidth,
  };
}

export function buildFoldCutoutCommandOp(
  id: number,
  layerIndex: number,
  logicalWidth: number,
  logicalHeight: number,
  foldMode: FoldMode,
  paperColor: string,
  cuts: readonly FoldCutOp[],
  sizePx?: number
): StampCutoutCommand {
  return {
    kind: 'stamp_cutout',
    id,
    layerIndex,
    foldMode,
    paperColor,
    cx: Math.round(logicalWidth * 0.5),
    cy: Math.round(logicalHeight * 0.5),
    sizePx: Math.round(sizePx ?? Math.min(logicalWidth, logicalHeight) * 0.72),
    cuts: cuts.map((op) =>
      op.kind === 'punch' ? { ...op } : { ...op, points: op.points.map((p) => ({ ...p })) }
    ),
  };
}

export type { RegionIdMap };
