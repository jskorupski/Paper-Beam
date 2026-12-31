import type { CommandHistory } from '../core/command-log';
import { MAX_ACTIVE_RIPPLES } from '../core/constants';
import { releaseFloodScratch } from '../core/flood-scratch';
import type { RegionIdMap } from '../core/region-mask';
import { compressRgba32, disposeRleScratch } from '../core/rle-codec';
import type {
  FillCommand,
  FoldCutOp,
  FoldMode,
  LayerBlendMode,
  PatternFillCommand,
  RleLayerCheckpoint,
  ShapeCommand,
  ShapeKind,
  ShapeStyleMode,
  StampCutoutCommand,
  StudioCommand,
  StudioTier,
  SymmetryMode,
} from '../core/types';
import { disposeAdvancedBrushCaches } from './advanced-brushes';
import { disposeReusableDabScratch } from './brush-renderer';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { convertPaintToColoringLines, extractColoringLineArtRgba } from './coloring-converter';
import type { ColoringLayerController } from './coloring-layer-controller';
import {
  compositeDisplayFrame,
  type DisplayCompositeInput,
  disposeStarryInkTintCache,
  type RippleEffect,
} from './display-compositor';
import { disposePaperTextureCaches } from './paper-textures';
import { applyPatternBucketFill } from './pattern-renderer';
import { disposeTileStoreScratch } from './tile-store';
import { disposeTileUndoScratch } from './tile-undo';
import { disposeWatercolorWorkScratches } from './watercolor-compositor';

export function disposeAllTransientRenderCaches(registry?: CanvasSurfaceRegistry): void {
  disposeStarryInkTintCache(registry);
  disposeAdvancedBrushCaches();
  disposePaperTextureCaches();
  disposeReusableDabScratch();
  disposeWatercolorWorkScratches();
  disposeTileStoreScratch();
  disposeTileUndoScratch();
  disposeRleScratch();
  releaseFloodScratch();
}

/**
 * Swaps two paint layer surfaces/contexts/visibility/style flags cleanly and returns updated `activeLayerIndex`.
 */
export function reorderLayerOp(
  layers: HTMLCanvasElement[],
  layerCtxs: CanvasRenderingContext2D[],
  layerVisible: boolean[],
  activeLayerIndex: number,
  fromIndex: number,
  toIndex: number,
  layerCount: number,
  layerOpacity?: number[],
  layerBlendMode?: LayerBlendMode[],
  registry?: CanvasSurfaceRegistry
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
  registry?.swapCanvasIds(`l1-layer-${fromIndex}`, `l1-layer-${toIndex}`);

  if (layerOpacity) {
    const tmpOp = layerOpacity[fromIndex] ?? 1;
    layerOpacity[fromIndex] = layerOpacity[toIndex] ?? 1;
    layerOpacity[toIndex] = tmpOp;
  }
  if (layerBlendMode) {
    const tmpBlend = layerBlendMode[fromIndex] ?? 'normal';
    layerBlendMode[fromIndex] = layerBlendMode[toIndex] ?? 'normal';
    layerBlendMode[toIndex] = tmpBlend;
  }

  if (activeLayerIndex === fromIndex) return toIndex;
  if (activeLayerIndex === toIndex) return fromIndex;
  return activeLayerIndex;
}

export function applyLayerStyleToArrays(
  layerVisible: boolean[],
  layerOpacity: number[],
  layerBlendMode: LayerBlendMode[],
  layerIndex: number,
  style: { opacity?: number; blendMode?: LayerBlendMode; visible?: boolean }
): void {
  if (layerIndex < 0 || layerIndex >= layerOpacity.length) return;
  if (typeof style.visible === 'boolean') {
    layerVisible[layerIndex] = style.visible;
  }
  if (typeof style.opacity === 'number' && Number.isFinite(style.opacity)) {
    layerOpacity[layerIndex] = Math.max(0.1, Math.min(1, style.opacity));
  }
  if (style.blendMode === 'normal' || style.blendMode === 'multiply' || style.blendMode === 'screen') {
    layerBlendMode[layerIndex] = style.blendMode;
  }
}

export function executeSetLayerStyleOp(params: {
  layerIndex: number;
  style: { opacity?: number; blendMode?: LayerBlendMode; visible?: boolean };
  recordCommand: boolean;
  tier: StudioTier;
  layerVisible: boolean[];
  layerOpacity: number[];
  layerBlendMode: LayerBlendMode[];
  history: CommandHistory;
}) {
  const { layerIndex, style, recordCommand, tier, layerVisible, layerOpacity, layerBlendMode } = params;
  if (layerIndex < 0 || layerIndex >= layerOpacity.length) return null;
  applyLayerStyleToArrays(layerVisible, layerOpacity, layerBlendMode, layerIndex, style);
  if (!recordCommand) return null;
  const cmd = {
    kind: 'set_layer_style' as const,
    id: params.history.allocateCommandId(),
    layerIndex,
    ...(style.opacity !== undefined ? { opacity: style.opacity } : {}),
    ...(style.blendMode !== undefined ? { blendMode: style.blendMode } : {}),
    ...(style.visible !== undefined ? { visible: style.visible } : {}),
  };
  params.history.pushCommand(cmd, tier);
  return cmd;
}

export async function loadColoringPageOp(params: {
  pageId: string | null;
  tier: StudioTier;
  recordCommand: boolean;
  logicalWidth: number;
  logicalHeight: number;
  coloring: ColoringLayerController;
  registry: CanvasSurfaceRegistry;
  history: CommandHistory;
  resizeArtboard: (w: number, h: number, tier: StudioTier) => void;
  setLineArtVisible: (v: boolean) => void;
  placement?: import('../core/types').ColoringPlacementLayout;
}): Promise<void> {
  const { pageId, tier, recordCommand, logicalWidth, logicalHeight } = params;
  params.setLineArtVisible(true);
  await params.coloring.loadPage(pageId, params.registry, logicalWidth, logicalHeight, params.placement);
  if (recordCommand) {
    params.history.pushCommand(
      { kind: 'set_coloring', id: params.history.allocateCommandId(), pageId },
      tier
    );
  }
}

export function resetLayerStylesOp(
  layerVisible: boolean[],
  layerOpacity: number[],
  layerBlendMode: LayerBlendMode[]
): void {
  for (let i = 0; i < layerVisible.length; i++) layerVisible[i] = true;
  for (let i = 0; i < layerOpacity.length; i++) layerOpacity[i] = 1;
  for (let i = 0; i < layerBlendMode.length; i++) layerBlendMode[i] = 'normal';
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
  const flatCtx = flatCanvas.getContext('2d', { willReadFrequently: true });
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
  _registry: CanvasSurfaceRegistry
): { rgbaBytes: ArrayBuffer; width: number; height: number; regionCount: number } {
  const flatCanvas = document.createElement('canvas');
  flatCanvas.width = width;
  flatCanvas.height = height;
  const flatCtx = flatCanvas.getContext('2d', { willReadFrequently: true });
  if (!flatCtx) return { rgbaBytes: new ArrayBuffer(0), width, height, regionCount: 0 };

  try {
    for (let i = 0; i < layerCount; i++) {
      if (layerVisible[i] && layers[i]) {
        flatCtx.drawImage(layers[i], 0, 0);
      }
    }
    const { rgba, regionCount } = extractColoringLineArtRgba(flatCtx, width, height, true);
    const compressed = compressRgba32(new Uint32Array(rgba.buffer));
    const rgbaBytes =
      compressed.byteOffset === 0 && compressed.byteLength === compressed.buffer.byteLength
        ? (compressed.buffer as ArrayBuffer)
        : compressed.slice().buffer;
    return { rgbaBytes, width, height, regionCount };
  } finally {
    flatCanvas.width = 0;
    flatCanvas.height = 0;
  }
}

async function canvasToThumbnailArrayBuffer(canvas: HTMLCanvasElement): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('toBlob returned null'));
          return;
        }
        void blob.arrayBuffer().then(resolve, reject);
      },
      'image/jpeg',
      0.78
    );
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
      canvasToThumbnailArrayBuffer(thumbCanvas),
      Promise.resolve(new ArrayBuffer(0)),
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
    | 'isDarkTheme'
    | 'displayScale'
    | 'zoom'
    | 'panX'
    | 'panY'
    | 'includeTransientOverlays'
  > & { showLineArt?: boolean }
): Promise<{ thumbnailBytes: ArrayBuffer; compositeBytes: ArrayBuffer } | null> {
  const srcW = Math.max(1, input.logicalWidth);
  const srcH = Math.max(1, input.logicalHeight);
  const rawRatio = Math.min(1, Math.sqrt(97_200 / (srcW * srcH)), 440 / Math.max(srcW, srcH));
  let tw = Math.max(1, Math.round(srcW * rawRatio));
  let th = Math.max(1, Math.round(srcH * rawRatio));
  const minEdge = Math.min(tw, th);
  const minAllowed = Math.min(120, srcW, srcH);
  if (minEdge < minAllowed && minEdge > 0) {
    const boost = Math.min(440 / Math.max(tw, th), minAllowed / minEdge);
    tw = Math.max(1, Math.round(tw * boost));
    th = Math.max(1, Math.round(th * boost));
  }
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = tw;
  thumbCanvas.height = th;
  const ctx = thumbCanvas.getContext('2d', { alpha: false });
  if (!ctx) {
    thumbCanvas.width = 0;
    thumbCanvas.height = 0;
    return null;
  }
  try {
    compositeDisplayFrame({
      ...input,
      ctx,
      outputWidth: tw,
      outputHeight: th,
      zoom: 1,
      panX: 0,
      panY: 0,
      showLineArt: input.showLineArt ?? true,
      includeTransientOverlays: false,
    });
    const thumbnailBytes = await canvasToThumbnailArrayBuffer(thumbCanvas);
    return { thumbnailBytes, compositeBytes: new ArrayBuffer(0) };
  } finally {
    if (!input.registry && input.activePaper === 'starry_midnight') {
      disposeStarryInkTintCache();
    }
    thumbCanvas.width = 0;
    thumbCanvas.height = 0;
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
  const readback = document.createElement('canvas');
  readback.width = width;
  readback.height = height;
  const rCtx = readback.getContext('2d', { willReadFrequently: true });
  const readLayer = (src: CanvasRenderingContext2D): Uint32Array => {
    if (!rCtx || !src.canvas || src.canvas.width === 0 || src.canvas.height === 0) {
      return new Uint32Array(src.getImageData(0, 0, width, height).data.buffer);
    }
    rCtx.clearRect(0, 0, width, height);
    rCtx.drawImage(src.canvas, 0, 0);
    return new Uint32Array(rCtx.getImageData(0, 0, width, height).data.buffer);
  };

  try {
    const rgba = readLayer(ctx);
    let extraLayers: Array<{ layerIndex: number; rgba: Uint32Array }> | undefined;
    if (allLayerCtxs && allLayerCtxs.length > 1) {
      extraLayers = [];
      for (let i = 0; i < allLayerCtxs.length; i++) {
        if (i === layerIndex) continue;
        const otherCtx = allLayerCtxs[i];
        if (!otherCtx) continue;
        extraLayers.push({ layerIndex: i, rgba: readLayer(otherCtx) });
      }
    }
    return { layerIndex, width, height, rgba, extraLayers };
  } finally {
    readback.width = 0;
    readback.height = 0;
  }
}

export function captureDirtyLayersRleCheckpoint(params: {
  commandCursor: number;
  primaryLayerIndex: number;
  width: number;
  height: number;
  layerCtxs: readonly CanvasRenderingContext2D[];
  dirtyLayers: ReadonlySet<number>;
  paintedLayers: ReadonlySet<number>;
  prevCheckpoint: RleLayerCheckpoint | null;
}): RleLayerCheckpoint | null {
  const {
    commandCursor,
    primaryLayerIndex,
    width,
    height,
    layerCtxs,
    dirtyLayers,
    paintedLayers,
    prevCheckpoint,
  } = params;
  if (!layerCtxs[primaryLayerIndex]) return null;

  const findPrevRle = (idx: number): Uint8Array | null => {
    if (!prevCheckpoint || prevCheckpoint.width !== width || prevCheckpoint.height !== height) return null;
    if (prevCheckpoint.layerIndex === idx) return prevCheckpoint.rleBytes;
    return prevCheckpoint.extraLayers?.find((e) => e.layerIndex === idx)?.rleBytes ?? null;
  };

  let readback: HTMLCanvasElement | null = null;
  let rCtx: CanvasRenderingContext2D | null = null;
  const encodeLayer = (idx: number): Uint8Array => {
    const isDirty = dirtyLayers.has(idx);
    if (!isDirty) {
      const reused = findPrevRle(idx);
      if (reused) return reused;
      if (!paintedLayers.has(idx)) {
        return compressRgba32(new Uint32Array(width * height));
      }
    }
    const ctx = layerCtxs[idx];
    if (!ctx) return compressRgba32(new Uint32Array(width * height));
    if (!readback) {
      readback = document.createElement('canvas');
      readback.width = width;
      readback.height = height;
      rCtx = readback.getContext('2d', { willReadFrequently: true });
    }
    if (rCtx && ctx.canvas && ctx.canvas.width > 0 && ctx.canvas.height > 0) {
      rCtx.clearRect(0, 0, width, height);
      rCtx.drawImage(ctx.canvas, 0, 0);
      return compressRgba32(new Uint32Array(rCtx.getImageData(0, 0, width, height).data.buffer));
    }
    return compressRgba32(new Uint32Array(ctx.getImageData(0, 0, width, height).data.buffer));
  };

  try {
    const primaryRle = encodeLayer(primaryLayerIndex);
    const extraLayers: Array<{ layerIndex: number; rleBytes: Uint8Array }> = [];
    for (let i = 0; i < layerCtxs.length; i++) {
      if (i === primaryLayerIndex) continue;
      if (!dirtyLayers.has(i) && !paintedLayers.has(i) && !findPrevRle(i)) continue;
      extraLayers.push({ layerIndex: i, rleBytes: encodeLayer(i) });
    }
    return {
      commandCursor,
      layerIndex: primaryLayerIndex,
      width,
      height,
      rleBytes: primaryRle,
      extraLayers: extraLayers.length > 0 ? extraLayers : undefined,
    };
  } finally {
    if (readback) {
      (readback as HTMLCanvasElement).width = 0;
      (readback as HTMLCanvasElement).height = 0;
    }
  }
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
  registry: CanvasSurfaceRegistry;
  layerIsBlank?: boolean;
  history: CommandHistory;
  coloring: ColoringLayerController;
  ripples: RippleEffect[];
  resolvePatternTile: (patternId: string) => HTMLCanvasElement | null;
  onBeforeCommit?: () => void;
  captureCheckpoint?: () => ReturnType<typeof captureLayerCheckpointData>;
}): FillCommand | PatternFillCommand | null {
  if (!params.layerCtx) return null;
  if (params.patternId) {
    const tile = params.resolvePatternTile(params.patternId);
    if (!tile) return null;
    const regionMap = params.coloring.getRegionMap();
    const rid = regionMap ? params.coloring.getRegionAt(params.x, params.y) : 0;
    const clipMask = rid > 0 ? params.coloring.getOrBuildRegionClipMask(rid, params.registry) : null;
    const changed = applyPatternBucketFill(
      params.layerCtx,
      params.logicalWidth,
      params.logicalHeight,
      Math.round(params.x),
      Math.round(params.y),
      tile,
      regionMap,
      undefined,
      { layerIsBlank: params.layerIsBlank, clipMask }
    );
    if (!changed) return null;
    params.onBeforeCommit?.();
    const cmd: PatternFillCommand = {
      kind: 'pattern_fill',
      id: params.history.allocateCommandId(),
      layerIndex: params.activeLayerIndex,
      patternId: params.patternId,
      x: Math.round(params.x),
      y: Math.round(params.y),
      stayInsideLines: Boolean(regionMap),
    };
    params.history.pushCommand(cmd, params.tier, params.captureCheckpoint);
    while (params.ripples.length >= MAX_ACTIVE_RIPPLES) params.ripples.shift();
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
    id: 0,
    layerIndex: params.activeLayerIndex,
    x: Math.round(params.x),
    y: Math.round(params.y),
    color: params.color,
    glitter: params.glitter,
    stayInsideLines: Boolean(params.coloring.getRegionMap()),
    seed,
  };
  const changed = params.coloring.executeFillCommand(
    params.layerCtx,
    params.logicalWidth,
    params.logicalHeight,
    cmd
  );
  if (!changed) return null;
  params.onBeforeCommit?.();
  cmd.id = params.history.allocateCommandId();
  params.history.pushCommand(cmd, params.tier, params.captureCheckpoint);
  while (params.ripples.length >= MAX_ACTIVE_RIPPLES) params.ripples.shift();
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
  stampPath?: string,
  rotationRad = 0,
  opacity?: number,
  symmetry?: SymmetryMode,
  symmetryCenter?: { x: number; y: number }
): ShapeCommand {
  const cmd: ShapeCommand = {
    kind: 'shape',
    id,
    layerIndex,
    shapeKind,
    stampPath,
    cx: Math.round(cx),
    cy: Math.round(cy),
    rx: Math.round(rx),
    ry: Math.round(ry),
    rotationRad,
    color,
    styleMode,
    strokeWidth,
  };
  if (opacity !== undefined && opacity < 1) {
    cmd.opacity = opacity;
  }
  if (symmetry && symmetry !== 'none') {
    cmd.symmetry = symmetry;
    if (symmetryCenter) cmd.symmetryCenter = symmetryCenter;
  }
  return cmd;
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
  rotationRad?: number;
  opacity?: number;
  symmetry?: SymmetryMode;
  symmetryCenter?: { x: number; y: number };
  activeLayerIndex: number;
  history: CommandHistory;
  executeCommand: (cmd: StudioCommand) => void;
  captureCheckpoint?: () => ReturnType<typeof captureLayerCheckpointData>;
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
    params.stampPath,
    params.rotationRad ?? 0,
    params.opacity,
    params.symmetry,
    params.symmetryCenter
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
  captureCheckpoint?: () => ReturnType<typeof captureLayerCheckpointData>;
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
  height: number,
  onMemoryPressure?: () => void
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (existing && existing.canvas.width === width && existing.canvas.height === height) {
    return existing;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const canvas = registry.allocateCanvas('l1-preview-scratch', width, height);
      const ctx = canvas.getContext('2d');
      return ctx ? { canvas, ctx } : null;
    } catch {
      if (attempt === 0 && onMemoryPressure) {
        onMemoryPressure();
        continue;
      }
      return null;
    }
  }
  return null;
}

export type { RegionIdMap };
