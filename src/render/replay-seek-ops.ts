import {
  ARTBOARD_LANDSCAPE,
  MAX_ACTIVE_RIPPLES,
  MAX_CHECKPOINTS,
  MAX_PAINT_LAYERS_BY_TIER,
} from '../core/constants';
import { compressRgba32, decompressRgba32Into } from '../core/rle-codec';
import type {
  ColoringPlacementLayout,
  LayerBlendMode,
  PaperId,
  PatternAsset,
  RemapArtboardCommand,
  RleLayerCheckpoint,
  StickerAsset,
  StickerInstance,
  StoredArtworkReplay,
  StudioCommand,
} from '../core/types';
import { resetSmudgeCache } from './advanced-brushes';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import { coloringPlacementsEqual } from './coloring-rasterizer';
import { type CommandRunnerHost, ensureResizedPaintLayers, executeStudioCommand } from './command-runner';
import {
  compositeDisplayFrame,
  disposeStarryInkTintCache,
  type LogicalDirtyBounds,
  type RippleEffect,
} from './display-compositor';
import {
  applyLayerStyleToArrays,
  ensureScratchSurface,
  reorderLayerOp,
  resetLayerStylesOp,
} from './layer-ops';
import type { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-executor';
import type { WetTilePool } from './wet-tile-pool';

export const MAX_RLE_CHECKPOINTS = MAX_CHECKPOINTS;
export const REPLAY_MIN_DURATION_MS = 4000;
export const REPLAY_MAX_DURATION_MS = 18000;
export const REPLAY_BASE_STEP_MS = 450;

export interface ReplayCheckpointData {
  commandCursor: number;
  width: number;
  height: number;
  paperId: PaperId;
  coloringPageId: string | null;
  coloringLayout: ColoringPlacementLayout | null;
  layerCheckpoints: RleLayerCheckpoint[];
  stickerInstances: StickerInstance[];
  layerVisible: boolean[];
  layerOpacity: number[];
  layerBlendMode: LayerBlendMode[];
}

export function computeReplayDurationMs(commandCount: number, speed: 1 | 2 | 4 = 1): number {
  if (commandCount <= 0) return 0;
  const base = Math.max(
    REPLAY_MIN_DURATION_MS,
    Math.min(REPLAY_MAX_DURATION_MS, commandCount * REPLAY_BASE_STEP_MS)
  );
  return Math.round(base / speed);
}

export function createReplaySvgIcon(href: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'btn-svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', href);
  svg.appendChild(use);
  return svg;
}

export function getReplayMaxLayerIndex(commands: readonly StudioCommand[]): number {
  let maxLayer = 0;
  for (const cmd of commands) {
    if ('layerIndex' in cmd && typeof cmd.layerIndex === 'number' && cmd.layerIndex > maxLayer) {
      maxLayer = cmd.layerIndex;
    } else if (cmd.kind === 'reorder_layer') {
      maxLayer = Math.max(maxLayer, cmd.fromIndex, cmd.toIndex);
    }
  }
  return maxLayer;
}

export function mergeLogicalDirtyBounds(
  current: LogicalDirtyBounds | null,
  next: LogicalDirtyBounds
): LogicalDirtyBounds {
  if (!current) return next;
  return {
    minX: Math.min(current.minX, next.minX),
    minY: Math.min(current.minY, next.minY),
    maxX: Math.max(current.maxX, next.maxX),
    maxY: Math.max(current.maxY, next.maxY),
  };
}

/** Binds window, orientationchange, and visualViewport resize listeners for `#replay-dialog`. */
export function bindReplayViewportResizeListeners(onResize: () => void): () => void {
  window.addEventListener('resize', onResize, { passive: true });
  window.addEventListener('orientationchange', onResize, { passive: true });
  const vv = window.visualViewport;
  vv?.addEventListener('resize', onResize, { passive: true });
  return () => {
    window.removeEventListener('resize', onResize);
    window.removeEventListener('orientationchange', onResize);
    vv?.removeEventListener('resize', onResize);
  };
}

/** Fits `#replay-canvas` CSS variables cleanly inside `#canvas-stage` on open, resize, or rotation. */
export function updateReplayDialogCanvasSizeOp(
  card: HTMLElement,
  replayCanvas: HTMLCanvasElement,
  logicalWidth: number,
  logicalHeight: number
): void {
  const safeW = Math.max(1, logicalWidth);
  const safeH = Math.max(1, logicalHeight);
  replayCanvas.style.setProperty('aspect-ratio', `${safeW} / ${safeH}`);
  replayCanvas.style.setProperty('--replay-aspect', String(safeW / safeH));
  const stageEl = document.getElementById('canvas-stage');
  const stageRect = stageEl?.getBoundingClientRect();
  const vpW = window.visualViewport?.width ?? window.innerWidth;
  const vpH = window.visualViewport?.height ?? window.innerHeight;
  const maxCardW = Math.max(120, Math.round((vpW || safeW) - 48));
  const maxCardH = Math.max(120, Math.round((vpH || safeH) - 180));
  const availW = stageRect && stageRect.width > 120 ? Math.min(stageRect.width, maxCardW) : maxCardW;
  const availH = stageRect && stageRect.height > 120 ? Math.min(stageRect.height, maxCardH) : maxCardH;
  const targetH = Math.min(availH, Math.round(availW * (safeH / safeW)));
  const targetW = Math.min(availW, Math.round(targetH * (safeW / safeH)));
  card.style.setProperty('--replay-canvas-w', `${Math.max(120, Math.round(targetW))}px`);
  card.style.setProperty('--replay-canvas-h', `${Math.max(90, Math.round(targetH))}px`);
}

/** Syncs replay layer surfaces, L2/L3 coordinates (on `remap`), and display canvas metrics cleanly. */
export function applyReplayResizeOp(params: {
  width: number;
  height: number;
  maxDisplayDim: number;
  preservePixels: boolean;
  layerCount?: number;
  remap?: RemapArtboardCommand;
  registry: CanvasSurfaceRegistry;
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  layers: HTMLCanvasElement[];
  layerCtxs: CanvasRenderingContext2D[];
  replayCanvas: HTMLCanvasElement;
  card: HTMLElement;
}): { logicalWidth: number; logicalHeight: number; displayWidth: number; displayHeight: number } {
  const {
    width,
    height,
    maxDisplayDim,
    preservePixels,
    layerCount,
    remap,
    registry,
    coloring,
    stickers,
    layers,
    layerCtxs,
    replayCanvas,
    card,
  } = params;
  registry.releaseCanvas('l1-preview-scratch');
  ensureResizedPaintLayers(
    layers,
    layerCtxs,
    Math.max(1, layerCount ?? layers.length),
    width,
    height,
    registry,
    preservePixels,
    remap
  );
  if (remap) {
    coloring.remapToDimensions(width, height, remap, registry);
    stickers.remapInstancesForResize(remap.dx, remap.dy, remap.scale, width, height, remap.sx, remap.sy);
  }
  const displayScale = Math.min(1, maxDisplayDim / Math.max(width, height));
  const displayWidth = Math.max(1, Math.round(width * displayScale));
  const displayHeight = Math.max(1, Math.round(height * displayScale));
  replayCanvas.width = displayWidth;
  replayCanvas.height = displayHeight;
  updateReplayDialogCanvasSizeOp(card, replayCanvas, width, height);
  registry.trackExistingDisplayCanvas('replay-display', replayCanvas);
  return { logicalWidth: width, logicalHeight: height, displayWidth, displayHeight };
}

/** Restores either the nearest RLE checkpoint or initial sheet state when seeking. */
export async function restoreReplayStateForSeekOp(params: {
  cp: ReplayCheckpointData | null;
  initialWidth: number;
  initialHeight: number;
  initialPaperId: PaperId;
  initialColoringPageId: string | null;
  initialColoringLayout?: ColoringPlacementLayout;
  forceReloadColoring?: boolean;
  logicalWidth: number;
  logicalHeight: number;
  applyResize: (w: number, h: number) => void;
  isStale: () => boolean;
  layerCtxs: readonly CanvasRenderingContext2D[];
  layerVisible: boolean[];
  layerOpacity: number[];
  layerBlendMode: LayerBlendMode[];
  stickers: StickerLayerManager;
  coloring: ColoringLayerController;
  registry: CanvasSurfaceRegistry;
  ripples: RippleEffect[];
}): Promise<{ aborted: boolean; activePaper?: PaperId; cursor?: number }> {
  const { cp } = params;
  resetSmudgeCache();
  const targetW = cp ? cp.width : params.initialWidth;
  const targetH = cp ? cp.height : params.initialHeight;
  if (params.logicalWidth !== targetW || params.logicalHeight !== targetH) {
    params.applyResize(targetW, targetH);
  }
  const w = targetW;
  const h = targetH;
  for (const ctx of params.layerCtxs) ctx.clearRect(0, 0, w, h);
  params.stickers.clearInstances();
  params.ripples.length = 0;
  resetLayerStylesOp(params.layerVisible, params.layerOpacity, params.layerBlendMode);

  if (cp) {
    for (let i = 0; i < 3; i++) {
      if (cp.layerVisible[i] !== undefined) params.layerVisible[i] = cp.layerVisible[i];
      if (cp.layerOpacity[i] !== undefined) params.layerOpacity[i] = cp.layerOpacity[i];
      if (cp.layerBlendMode[i] !== undefined) params.layerBlendMode[i] = cp.layerBlendMode[i];
    }
    const curInk = params.coloring.getLineArtCanvas();
    const curLayout = params.coloring.getPlacementLayout();
    if (
      params.coloring.getActivePageId() !== cp.coloringPageId ||
      (cp.coloringPageId &&
        (curInk?.width !== cp.width ||
          curInk?.height !== cp.height ||
          (cp.coloringLayout && !coloringPlacementsEqual(curLayout, cp.coloringLayout))))
    ) {
      try {
        await params.coloring.loadPage(
          cp.coloringPageId,
          params.registry,
          w,
          h,
          cp.coloringLayout ?? undefined
        );
      } catch {
        params.coloring.clear(params.registry);
      }
      if (params.isStale()) return { aborted: true };
    }
    for (const layerCp of cp.layerCheckpoints) {
      const ctx = params.layerCtxs[layerCp.layerIndex];
      if (!ctx) continue;
      const imgData = ctx.createImageData(layerCp.width, layerCp.height);
      decompressRgba32Into(layerCp.rleBytes, new Uint32Array(imgData.data.buffer));
      ctx.putImageData(imgData, 0, 0);
    }
    params.stickers.setInstances(cp.stickerInstances);
    return { aborted: false, activePaper: cp.paperId, cursor: cp.commandCursor };
  }

  if (params.initialColoringPageId) {
    const curInk = params.coloring.getLineArtCanvas();
    const curLayout = params.coloring.getPlacementLayout();
    if (
      params.forceReloadColoring ||
      params.coloring.getActivePageId() !== params.initialColoringPageId ||
      curInk?.width !== w ||
      curInk?.height !== h ||
      (params.initialColoringLayout && !coloringPlacementsEqual(curLayout, params.initialColoringLayout))
    ) {
      try {
        await params.coloring.loadPage(
          params.initialColoringPageId,
          params.registry,
          w,
          h,
          params.initialColoringLayout
        );
      } catch {
        params.coloring.clear(params.registry);
      }
      if (params.isStale()) return { aborted: true };
    }
  } else {
    params.coloring.clear(params.registry);
  }
  return { aborted: false, activePaper: params.initialPaperId, cursor: 0 };
}

export function captureReplayCheckpointData(params: {
  commandCursor: number;
  paperId: PaperId;
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  layerCtxs: readonly CanvasRenderingContext2D[];
  logicalWidth: number;
  logicalHeight: number;
  layerVisible: readonly boolean[];
  layerOpacity: readonly number[];
  layerBlendMode: readonly LayerBlendMode[];
}): ReplayCheckpointData {
  const layerCheckpoints: RleLayerCheckpoint[] = [];
  const staging = document.createElement('canvas');
  staging.width = params.logicalWidth;
  staging.height = params.logicalHeight;
  const sCtx = staging.getContext('2d', { willReadFrequently: true });
  try {
    for (let i = 0; i < params.layerCtxs.length; i++) {
      const ctx = params.layerCtxs[i];
      if (!ctx) continue;
      let img: ImageData;
      if (sCtx) {
        sCtx.clearRect(0, 0, params.logicalWidth, params.logicalHeight);
        sCtx.drawImage(ctx.canvas, 0, 0);
        img = sCtx.getImageData(0, 0, params.logicalWidth, params.logicalHeight);
      } else {
        img = ctx.getImageData(0, 0, params.logicalWidth, params.logicalHeight);
      }
      layerCheckpoints.push({
        commandCursor: params.commandCursor,
        layerIndex: i,
        width: params.logicalWidth,
        height: params.logicalHeight,
        rleBytes: compressRgba32(new Uint32Array(img.data.buffer)),
      });
    }
  } finally {
    staging.width = 0;
    staging.height = 0;
  }
  const pl = params.coloring.getPlacementLayout();
  return {
    commandCursor: params.commandCursor,
    width: params.logicalWidth,
    height: params.logicalHeight,
    paperId: params.paperId,
    coloringPageId: params.coloring.getActivePageId(),
    coloringLayout: pl ? { ...pl } : null,
    layerCheckpoints,
    stickerInstances: params.stickers.getInstances().map((inst) => ({ ...inst })),
    layerVisible: [...params.layerVisible],
    layerOpacity: [...params.layerOpacity],
    layerBlendMode: [...params.layerBlendMode],
  };
}

/** Composites the active ReplayPlayer frame onto `#replay-canvas`. */
export function renderReplayDisplayFrameOp(params: {
  ctx: CanvasRenderingContext2D;
  logicalWidth: number;
  logicalHeight: number;
  displayWidth: number;
  displayHeight: number;
  activePaper: PaperId;
  layers: readonly HTMLCanvasElement[];
  layerVisible: readonly boolean[];
  layerOpacity: readonly number[];
  layerBlendMode: readonly LayerBlendMode[];
  activeStrokes: Map<number, ActiveStrokeState>;
  wetPool: WetTilePool;
  previewClipTileCtx: CanvasRenderingContext2D | null;
  previewClipTileCanvas: HTMLCanvasElement | null;
  registry: CanvasSurfaceRegistry;
  scratchCanvas: HTMLCanvasElement | null;
  scratchCtx: CanvasRenderingContext2D | null;
  lineArtCanvas: HTMLCanvasElement | null;
  lineArtVersion?: number;
  onMemoryPressure?: () => void;
  stickers: StickerLayerManager;
  ripples: RippleEffect[];
  dirtyLogicalRect: LogicalDirtyBounds | null;
  fastPreview: boolean;
}): { scratchCanvas: HTMLCanvasElement | null; scratchCtx: CanvasRenderingContext2D | null } {
  if (!params.dirtyLogicalRect) {
    params.ctx.clearRect(0, 0, params.displayWidth, params.displayHeight);
  }
  let nextScratchCanvas = params.scratchCanvas;
  let nextScratchCtx = params.scratchCtx;
  compositeDisplayFrame({
    ctx: params.ctx,
    registry: params.registry,
    logicalWidth: params.logicalWidth,
    logicalHeight: params.logicalHeight,
    outputWidth: params.displayWidth,
    outputHeight: params.displayHeight,
    activePaper: params.activePaper,
    zoom: 1,
    panX: 0,
    panY: 0,
    layers: params.layers,
    layerVisible: params.layerVisible,
    layerOpacity: params.layerOpacity,
    layerBlendMode: params.layerBlendMode,
    activeStrokes: params.activeStrokes,
    wetPool: params.wetPool,
    previewClipTileCtx: params.previewClipTileCtx,
    previewClipTileCanvas: params.previewClipTileCanvas,
    getPreviewScratch: () => {
      const surf = ensureScratchSurface(
        params.registry,
        nextScratchCanvas && nextScratchCtx ? { canvas: nextScratchCanvas, ctx: nextScratchCtx } : null,
        params.logicalWidth,
        params.logicalHeight,
        params.onMemoryPressure
      );
      if (!surf) return null;
      nextScratchCanvas = surf.canvas;
      nextScratchCtx = surf.ctx;
      return surf;
    },
    lineArtCanvas: params.lineArtCanvas,
    lineArtVersion: params.lineArtVersion,
    stickers: params.stickers,
    selectedStickerId: null,
    symmetryMode: 'none',
    ripples: params.ripples,
    dirtyLogicalRect: params.dirtyLogicalRect,
    fastPreview: params.fastPreview,
  });
  return { scratchCanvas: nextScratchCanvas, scratchCtx: nextScratchCtx };
}

/** Releases all ReplayPlayer offscreen surfaces, custom caches, wet tiles, and ripples cleanly. */
export function teardownReplaySurfacesOp(params: {
  strokeAnimator: { dispose(): void };
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  customPatternTiles: Map<string, HTMLCanvasElement>;
  customPatternAssets: Map<string, PatternAsset>;
  wetPool: WetTilePool;
  registry: CanvasSurfaceRegistry;
  layers: HTMLCanvasElement[];
  layerCtxs: CanvasRenderingContext2D[];
  replayCanvas: HTMLCanvasElement;
  ripples: RippleEffect[];
}): void {
  params.strokeAnimator.dispose();
  resetSmudgeCache();
  params.coloring.dispose(params.registry);
  params.stickers.dispose();
  params.stickers.clearCustomAssets();
  for (const tile of params.customPatternTiles.values()) {
    tile.width = 0;
    tile.height = 0;
  }
  params.customPatternTiles.clear();
  params.customPatternAssets.clear();
  params.wetPool.disposeAll();
  disposeStarryInkTintCache(params.registry);
  params.registry.releaseAllExcept(new Set());
  params.layers.length = 0;
  params.layerCtxs.length = 0;
  params.replayCanvas.width = 0;
  params.replayCanvas.height = 0;
  params.ripples.length = 0;
}

export function findNearestReplayCheckpointOp(
  checkpoints: readonly ReplayCheckpointData[],
  targetCursor: number
): ReplayCheckpointData | null {
  return checkpoints.reduce<ReplayCheckpointData | null>(
    (best, cp) =>
      cp.commandCursor <= targetCursor && (!best || cp.commandCursor > best.commandCursor) ? cp : best,
    null
  );
}

export function pushReplayFillRippleOp(ripples: RippleEffect[], cmd: StudioCommand): void {
  if (cmd.kind !== 'fill' && cmd.kind !== 'pattern_fill') return;
  while (ripples.length >= MAX_ACTIVE_RIPPLES) ripples.shift();
  ripples.push({
    x: cmd.x,
    y: cmd.y,
    color: cmd.kind === 'fill' ? cmd.color : '#E86A33',
    startedAt: performance.now(),
    durationMs: 180,
  });
}

export function syncReplayControlsUiOp(params: {
  scrubberEl: HTMLInputElement;
  playPauseBtn: HTMLButtonElement;
  speedBtns: readonly HTMLButtonElement[];
  cursor: number;
  playing: boolean;
  speed: 1 | 2 | 4;
}): void {
  params.scrubberEl.value = String(params.cursor);
  params.playPauseBtn.setAttribute('aria-label', params.playing ? 'Pause Movie Replay' : 'Play Movie Replay');
  params.playPauseBtn.setAttribute('aria-pressed', params.playing ? 'true' : 'false');
  const useEl = params.playPauseBtn.querySelector('use');
  if (useEl) useEl.setAttribute('href', params.playing ? '#icon-pause' : '#icon-play');
  for (const btn of params.speedBtns) {
    const active = Number(btn.dataset.replaySpeed) === params.speed;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

export function resolveReplayOpenConfigOp(params: {
  replay: StoredArtworkReplay;
  meta: {
    width?: number;
    height?: number;
    paperId?: PaperId;
    coloringSheetId?: string;
    coloringLayout?: ColoringPlacementLayout;
    initialWidth?: number;
    initialHeight?: number;
    initialPaperId?: PaperId;
    initialColoringSheetId?: string | null;
    initialColoringLayout?: ColoringPlacementLayout;
    layerCount?: number;
    customStickers?: readonly StickerAsset[];
    customPatterns?: readonly PatternAsset[];
  };
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  customPatternAssets: Map<string, PatternAsset>;
}): {
  initialWidth: number;
  initialHeight: number;
  layerCount: number;
  initialPaperId: PaperId;
  initialColoringPageId: string | null;
  initialColoringLayout: ColoringPlacementLayout | undefined;
} {
  const { replay, meta } = params;
  const hasRemap = replay.commands.some((cmd) => cmd.kind === 'remap_artboard');
  const initialWidth =
    meta.initialWidth && meta.initialWidth > 0
      ? meta.initialWidth
      : meta.width && meta.width > 0
        ? meta.width
        : ARTBOARD_LANDSCAPE.width;
  const initialHeight =
    meta.initialHeight && meta.initialHeight > 0
      ? meta.initialHeight
      : meta.height && meta.height > 0
        ? meta.height
        : ARTBOARD_LANDSCAPE.height;
  const maxLayerInCmds = getReplayMaxLayerIndex(replay.commands);
  const layerCount = Math.min(
    MAX_PAINT_LAYERS_BY_TIER.studio,
    Math.max(1, meta.layerCount ?? 1, maxLayerInCmds + 1)
  );
  for (const sticker of meta.customStickers ?? []) {
    if (sticker.id.startsWith('custom-coloring-')) params.coloring.registerCustomAsset(sticker);
    else params.stickers.registerCustomAsset(sticker);
  }
  for (const pat of meta.customPatterns ?? []) {
    params.customPatternAssets.set(pat.id, pat);
  }
  resetSmudgeCache();
  const hasSetPaper = replay.commands.some((cmd) => cmd.kind === 'set_paper');
  const hasSetColoring = replay.commands.some((cmd) => cmd.kind === 'set_coloring');
  const initialPaperId = meta.initialPaperId ?? (hasSetPaper ? 'warm_ivory' : (meta.paperId ?? 'warm_ivory'));
  const initialColoringPageId =
    meta.initialColoringSheetId !== undefined
      ? meta.initialColoringSheetId
      : hasSetColoring
        ? null
        : (meta.coloringSheetId ?? null);
  const initialColoringLayout = meta.initialColoringLayout ?? (hasRemap ? undefined : meta.coloringLayout);
  return {
    initialWidth,
    initialHeight,
    layerCount,
    initialPaperId,
    initialColoringPageId,
    initialColoringLayout,
  };
}

/** Executes a single non-animated replay command and pushes fill ripples when requested. */
export function executeReplaySyncCommandOp(params: {
  cmd: StudioCommand;
  emitRipples: boolean;
  ripples: RippleEffect[];
  registry: CanvasSurfaceRegistry;
  wetPool: WetTilePool;
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  customPatternTiles: Map<string, HTMLCanvasElement>;
  customPatternAssets: Map<string, PatternAsset>;
  layers: HTMLCanvasElement[];
  layerCtxs: CanvasRenderingContext2D[];
  layerVisible: boolean[];
  layerOpacity: number[];
  layerBlendMode: LayerBlendMode[];
  getLogicalSize: () => { width: number; height: number };
  getInitialPaper: () => PaperId;
  getInitialColoringPageId: () => string | null;
  setActivePaper: (paperId: PaperId) => void;
  remapArtboard: (remap: RemapArtboardCommand) => void;
}): void {
  executeStudioCommand(buildReplayRunnerHostOp(params), params.cmd);
  if (params.emitRipples) pushReplayFillRippleOp(params.ripples, params.cmd);
}

/** Builds a `CommandRunnerHost` bound to `ReplayPlayer` surfaces and layer style arrays. */
export function buildReplayRunnerHostOp(params: {
  registry: CanvasSurfaceRegistry;
  wetPool: WetTilePool;
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  customPatternTiles: Map<string, HTMLCanvasElement>;
  customPatternAssets: Map<string, PatternAsset>;
  layers: HTMLCanvasElement[];
  layerCtxs: CanvasRenderingContext2D[];
  layerVisible: boolean[];
  layerOpacity: number[];
  layerBlendMode: LayerBlendMode[];
  getLogicalSize: () => { width: number; height: number };
  getInitialPaper: () => PaperId;
  getInitialColoringPageId: () => string | null;
  setActivePaper: (paperId: PaperId) => void;
  remapArtboard: (remap: RemapArtboardCommand) => void;
}): CommandRunnerHost {
  return {
    registry: params.registry,
    wetPool: params.wetPool,
    coloring: params.coloring,
    stickers: params.stickers,
    customPatternTiles: params.customPatternTiles,
    customPatternAssets: params.customPatternAssets,
    getLogicalSize: params.getLogicalSize,
    getLayerCtx: (idx) => params.layerCtxs[idx],
    getAllLayerCtxs: () => params.layerCtxs,
    getInitialPaper: params.getInitialPaper,
    getInitialColoringPageId: params.getInitialColoringPageId,
    setActivePaper: params.setActivePaper,
    setLayerStyle: (idx, style) =>
      applyLayerStyleToArrays(params.layerVisible, params.layerOpacity, params.layerBlendMode, idx, style),
    resetLayerStyles: () =>
      resetLayerStylesOp(params.layerVisible, params.layerOpacity, params.layerBlendMode),
    reorderLayer: (fromIndex, toIndex) =>
      reorderLayerOp(
        params.layers,
        params.layerCtxs,
        params.layerVisible,
        0,
        fromIndex,
        toIndex,
        params.layers.length,
        params.layerOpacity,
        params.layerBlendMode,
        params.registry
      ),
    remapArtboard: params.remapArtboard,
    clearSelectedSticker: () => undefined,
    getLayerVisibility: () => params.layerVisible,
  };
}
