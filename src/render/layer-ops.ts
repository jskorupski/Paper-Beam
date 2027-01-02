import type { CommandHistory, LayerCheckpointRgba } from '../core/command-log';
import { MAX_ACTIVE_RIPPLES } from '../core/constants';
import { releaseFloodScratch } from '../core/flood-scratch';
import type { RegionIdMap } from '../core/region-mask';
import { disposeRleScratch } from '../core/rle-codec';
import type {
  FillCommand,
  FoldCutOp,
  FoldMode,
  LayerBlendMode,
  PatternFillCommand,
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
import { disposePixelProbeScratch } from './camera-viewport-ops';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import {
  convertLayersToColoringPageOp,
  extractColoringLineArtBytesOp,
  type FlattenColoringSceneOptions,
} from './coloring-converter';
import type { ColoringLayerController } from './coloring-layer-controller';
import {
  compositeDisplayFrame,
  type DisplayCompositeInput,
  disposeStarryInkTintCache,
} from './display-compositor';
import { disposePaperTextureCaches } from './paper-textures';
import { applyPatternBucketFill } from './pattern-renderer';
import type { RippleEffect } from './stack-types';
import { disposeTileStoreScratch } from './tile-store';
import { disposeTileUndoScratch } from './tile-undo';
import { disposeWatercolorWorkScratches } from './watercolor-compositor';

export { convertLayersToColoringPageOp, extractColoringLineArtBytesOp, type FlattenColoringSceneOptions };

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
  disposePixelProbeScratch();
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
  layerCount?: number;
  onBeforeCommit?: () => void;
}) {
  const { layerIndex, style, recordCommand, tier, layerVisible, layerOpacity, layerBlendMode } = params;
  const maxLayers = Math.min(layerOpacity.length, params.layerCount ?? layerOpacity.length);
  if (layerIndex < 0 || layerIndex >= maxLayers) return null;
  const prevVis = layerVisible[layerIndex];
  const prevOp = layerOpacity[layerIndex];
  const prevBlend = layerBlendMode[layerIndex];
  applyLayerStyleToArrays(layerVisible, layerOpacity, layerBlendMode, layerIndex, style);
  if (
    layerVisible[layerIndex] === prevVis &&
    layerOpacity[layerIndex] === prevOp &&
    layerBlendMode[layerIndex] === prevBlend
  ) {
    return null;
  }
  if (!recordCommand) return null;
  params.onBeforeCommit?.();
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

function isDuplicatePatternRegionFill(
  history: CommandHistory,
  layerIndex: number,
  patternId: string,
  rid: number,
  coloring: ColoringLayerController
): boolean {
  const active = history.getActiveCommands();
  for (let i = active.length - 1; i >= 0; i--) {
    const cmd = active[i];
    if (cmd.kind === 'set_paper' || cmd.kind === 'set_layer_style') continue;
    if (cmd.kind === 'place_sticker' || cmd.kind === 'transform_sticker' || cmd.kind === 'remove_sticker') {
      continue;
    }
    if (cmd.kind === 'set_coloring' || cmd.kind === 'reorder_layer' || cmd.kind === 'remap_artboard') {
      return false;
    }
    if (cmd.kind === 'clear_layer') {
      if (cmd.allLayers || cmd.layerIndex === layerIndex) return false;
      continue;
    }
    if ('layerIndex' in cmd && cmd.layerIndex !== layerIndex) continue;
    if (cmd.kind === 'pattern_fill' && cmd.stayInsideLines !== false) {
      if (coloring.getRegionAt(cmd.x, cmd.y) === rid) {
        return cmd.patternId === patternId;
      }
      continue;
    }
    if (cmd.kind === 'fill' && cmd.stayInsideLines !== false) {
      if (coloring.getRegionAt(cmd.x, cmd.y) === rid) return false;
      continue;
    }
    return false;
  }
  return false;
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
  captureCheckpoint?: () => LayerCheckpointRgba | null;
}): FillCommand | PatternFillCommand | null {
  if (!params.layerCtx) return null;
  const activeRegionMap = params.coloring.getActiveRegionMapForFill();
  if (params.patternId) {
    const tile = params.resolvePatternTile(params.patternId);
    if (!tile) return null;
    const rid = activeRegionMap ? params.coloring.getRegionAt(params.x, params.y) : 0;
    if (
      activeRegionMap &&
      rid > 0 &&
      isDuplicatePatternRegionFill(
        params.history,
        params.activeLayerIndex,
        params.patternId,
        rid,
        params.coloring
      )
    ) {
      return null;
    }
    const clipMask = rid > 0 ? params.coloring.getOrBuildRegionClipMask(rid, params.registry) : null;
    const changed = applyPatternBucketFill(
      params.layerCtx,
      params.logicalWidth,
      params.logicalHeight,
      Math.round(params.x),
      Math.round(params.y),
      tile,
      activeRegionMap,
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
      stayInsideLines: Boolean(activeRegionMap),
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
    stayInsideLines: Boolean(activeRegionMap),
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

function buildShapeCommandOp(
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
  symmetryCenter?: { x: number; y: number },
  symmetryArcDist?: number,
  trailId?: number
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
    if (symmetryArcDist !== undefined && symmetryArcDist > 0) {
      cmd.symmetryArcDist = Math.round(symmetryArcDist * 100) / 100;
    }
  }
  if (trailId !== undefined && Number.isInteger(trailId) && trailId > 0) {
    cmd.trailId = trailId;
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
  symmetryArcDist?: number;
  trailId?: number;
  activeLayerIndex: number;
  history: CommandHistory;
  executeCommand: (cmd: StudioCommand) => void;
  captureCheckpoint?: () => LayerCheckpointRgba | null;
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
    params.symmetryCenter,
    params.symmetryArcDist,
    params.trailId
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
  captureCheckpoint?: () => LayerCheckpointRgba | null;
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
