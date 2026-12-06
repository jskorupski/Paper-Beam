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
import { compositeDisplayFrame, type DisplayCompositeInput, type RippleEffect } from './display-compositor';
import { applyPatternBucketFill } from './pattern-renderer';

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

/**
 * Extracts visible paint layers into monochrome coloring line-art RGBA bytes without mutating active state.
 */
export function extractColoringLineArtBytesOp(
  layers: readonly HTMLCanvasElement[],
  layerVisible: readonly boolean[],
  layerCount: number,
  width: number,
  height: number,
  registry: CanvasSurfaceRegistry
): { rgbaBytes: ArrayBuffer; width: number; height: number; regionCount: number } {
  const flatCanvas = document.createElement('canvas');
  flatCanvas.width = width;
  flatCanvas.height = height;
  const flatCtx = flatCanvas.getContext('2d');
  if (!flatCtx) return { rgbaBytes: new ArrayBuffer(0), width, height, regionCount: 0 };

  try {
    for (let i = 0; i < layerCount; i++) {
      if (layerVisible[i] && layers[i]) {
        flatCtx.drawImage(layers[i], 0, 0);
      }
    }
    const { lineArtCanvas, regionCount } = convertPaintToColoringLines(flatCtx, width, height, registry);
    const l2Ctx = lineArtCanvas.getContext('2d');
    const imgData = l2Ctx ? l2Ctx.getImageData(0, 0, width, height) : null;
    const rgbaBytes = imgData ? imgData.data.slice().buffer : new ArrayBuffer(0);
    registry.releaseCanvas('l2-coloring-lines');
    return { rgbaBytes, width, height, regionCount };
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

/**
 * Renders a clean 1x unzoomed logical artboard (zero desk-mat bars, zero transient UI overlays)
 * onto an offscreen canvas and generates thumbnail + full composite PNG ArrayBuffers.
 */
export async function captureCleanSnapshotBuffersOp(
  input: Omit<
    DisplayCompositeInput,
    | 'ctx'
    | 'displayWidth'
    | 'displayHeight'
    | 'matBgColor'
    | 'zoom'
    | 'panX'
    | 'panY'
    | 'includeTransientOverlays'
    | 'showLineArt'
  >
): Promise<{ thumbnailBytes: ArrayBuffer; compositeBytes: ArrayBuffer } | null> {
  const cleanCanvas = document.createElement('canvas');
  cleanCanvas.width = input.logicalWidth;
  cleanCanvas.height = input.logicalHeight;
  const ctx = cleanCanvas.getContext('2d', { alpha: false });
  if (!ctx) {
    cleanCanvas.width = 0;
    cleanCanvas.height = 0;
    return null;
  }
  try {
    compositeDisplayFrame({
      ...input,
      ctx,
      zoom: 1,
      panX: 0,
      panY: 0,
      showLineArt: true,
      includeTransientOverlays: false,
    });
    return await captureArtworkSnapshotBuffers(cleanCanvas);
  } finally {
    cleanCanvas.width = 0;
    cleanCanvas.height = 0;
  }
}

export function captureLayerCheckpointData(
  ctx: CanvasRenderingContext2D | undefined,
  layerIndex: number,
  width: number,
  height: number,
  allLayerCtxs?: readonly CanvasRenderingContext2D[]
): {
  layerIndex: number;
  width: number;
  height: number;
  rgba: Uint32Array;
  extraLayers?: Array<{ layerIndex: number; rgba: Uint32Array }>;
} | null {
  if (!ctx) return null;
  const img = ctx.getImageData(0, 0, width, height);
  let extraLayers: Array<{ layerIndex: number; rgba: Uint32Array }> | undefined;
  if (allLayerCtxs && allLayerCtxs.length > 1) {
    extraLayers = [];
    for (let i = 0; i < allLayerCtxs.length; i++) {
      if (i === layerIndex) continue;
      const otherCtx = allLayerCtxs[i];
      if (!otherCtx) continue;
      const otherImg = otherCtx.getImageData(0, 0, width, height);
      extraLayers.push({ layerIndex: i, rgba: new Uint32Array(otherImg.data.buffer) });
    }
  }
  return {
    layerIndex,
    width,
    height,
    rgba: new Uint32Array(img.data.buffer),
    extraLayers,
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
  resolvePatternTile: (patternId: string) => HTMLCanvasElement | null;
  captureCheckpoint: () => ReturnType<typeof captureLayerCheckpointData>;
}): FillCommand | PatternFillCommand | null {
  if (!params.layerCtx) return null;
  if (params.patternId) {
    const tile = params.resolvePatternTile(params.patternId);
    if (!tile) return null;
    const respectLines = params.coloring.isStayInsideLinesEnabled();
    const changed = applyPatternBucketFill(
      params.layerCtx,
      params.logicalWidth,
      params.logicalHeight,
      Math.round(params.x),
      Math.round(params.y),
      tile,
      respectLines ? params.coloring.getRegionMap() : null
    );
    if (!changed) return null;
    const cmd: PatternFillCommand = {
      kind: 'pattern_fill',
      id: params.history.allocateCommandId(),
      layerIndex: params.activeLayerIndex,
      patternId: params.patternId,
      x: Math.round(params.x),
      y: Math.round(params.y),
      stayInsideLines: respectLines,
    };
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
    stayInsideLines: params.coloring.isStayInsideLinesEnabled(),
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

export function executeShapeOp(params: {
  shapeKind: ShapeKind;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  color: string;
  styleMode: ShapeStyleMode;
  strokeWidth: number;
  tier: StudioTier;
  stampPath?: string;
  activeLayerIndex: number;
  history: CommandHistory;
  executeCommand: (cmd: StudioCommand) => void;
  captureCheckpoint: () => ReturnType<typeof captureLayerCheckpointData>;
}): ShapeCommand {
  const cmd = buildShapeCommandOp(
    params.history.allocateCommandId(),
    params.activeLayerIndex,
    params.shapeKind,
    params.cx,
    params.cy,
    params.rx,
    params.ry,
    params.color,
    params.styleMode,
    params.strokeWidth,
    params.stampPath
  );
  params.executeCommand(cmd);
  params.history.pushCommand(cmd, params.tier, params.captureCheckpoint);
  return cmd;
}

export function executeFoldCutoutOp(params: {
  foldMode: FoldMode;
  paperColor: string;
  cuts: readonly FoldCutOp[];
  tier: StudioTier;
  sizePx?: number;
  activeLayerIndex: number;
  logicalWidth: number;
  logicalHeight: number;
  history: CommandHistory;
  executeCommand: (cmd: StudioCommand) => void;
  captureCheckpoint: () => ReturnType<typeof captureLayerCheckpointData>;
}): StampCutoutCommand {
  const cmd: StampCutoutCommand = {
    kind: 'stamp_cutout',
    id: params.history.allocateCommandId(),
    layerIndex: params.activeLayerIndex,
    foldMode: params.foldMode,
    paperColor: params.paperColor,
    cx: Math.round(params.logicalWidth * 0.5),
    cy: Math.round(params.logicalHeight * 0.5),
    sizePx: Math.round(params.sizePx ?? Math.min(params.logicalWidth, params.logicalHeight) * 0.72),
    cuts: params.cuts.map((op) =>
      op.kind === 'punch' ? { ...op } : { ...op, points: op.points.map((p) => ({ ...p })) }
    ),
  };
  params.executeCommand(cmd);
  params.history.pushCommand(cmd, params.tier, params.captureCheckpoint);
  return cmd;
}

export function ensureScratchSurface(
  registry: CanvasSurfaceRegistry,
  existing: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null,
  width: number,
  height: number
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (existing && existing.canvas.width === width && existing.canvas.height === height) {
    return existing;
  }
  const canvas = registry.allocateCanvas('l1-preview-scratch', width, height);
  const ctx = canvas.getContext('2d');
  return ctx ? { canvas, ctx } : null;
}

export type { RegionIdMap };
