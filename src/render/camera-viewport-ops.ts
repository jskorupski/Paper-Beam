import type { LayerBlendMode, PaperId, ShapeCommand, SymmetryMode } from '../core/types';
import {
  computeCoverFillZoom,
  computeDisplayBackingSize,
  computeSheetCameraTransform,
  displayToLogicalPoint,
  logicalToDisplayPoint,
  type SheetCameraTransform,
} from '../core/viewport-canvas-math';
import { sampleCanvasHexColor } from './advanced-brushes';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import type { CommandRunnerHost } from './command-runner';
import {
  compositeDisplayFrame,
  computeCanvasFnvHash,
  type DisplayCompositeInput,
  disposeStarryInkTintCache,
  MAT_BG_DARK,
  MAT_BG_LIGHT,
} from './display-compositor';
import type { DirtyRectTracker } from './stack-dirty-rect';
import type { CachedCanvasRect, DisplayViewportSize, LogicalDirtyBounds, RippleEffect } from './stack-types';
import type { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-dab-stepper';
import { hasActiveSymmetricStroke, type SymmetryGuideFadeController } from './symmetry-guide-fade';
import type { WetTilePool } from './wet-tile-pool';

export type { CachedCanvasRect, DisplayViewportSize };

export interface ViewportCameraHost {
  displayCanvas: HTMLCanvasElement;
  displayCtx: CanvasRenderingContext2D;
  registry: CanvasSurfaceRegistry;
  vp: DisplayViewportSize;
  logicalWidth: number;
  logicalHeight: number;
  zoom: number;
  panX: number;
  panY: number;
  cachedCanvasRect?: CachedCanvasRect | null;
}

/** Computes the current viewport-to-sheet fit, zoom, and pan transform. */
export function getCameraTransformOp(
  h: ViewportCameraHost,
  zoom = h.zoom,
  panX = h.panX,
  panY = h.panY
): SheetCameraTransform {
  return computeSheetCameraTransform(
    h.vp.width || h.logicalWidth,
    h.vp.height || h.logicalHeight,
    h.logicalWidth,
    h.logicalHeight,
    zoom,
    panX,
    panY
  );
}

/** Computes minimum zoom needed so the sheet fills the stage minus rail margin (`COVER_FILL`). */
export function getCoverFillZoomOp(h: ViewportCameraHost, railSlotPx = 0): number {
  const scaledRail = railSlotPx > 0 ? railSlotPx * resolveDisplayBackingScale(h) : 0;
  return computeCoverFillZoom(
    h.vp.width || h.logicalWidth,
    h.vp.height || h.logicalHeight,
    h.logicalWidth,
    h.logicalHeight,
    scaledRail
  );
}

/** Synchronizes display backing to actual `#studio-canvas` CSS box when cached rect was invalidated. */
export function ensureDisplayBackingSyncedOp(
  h: ViewportCameraHost,
  dirtyTracker: DirtyRectTracker
): { resized: boolean; panX: number; panY: number; rect: CachedCanvasRect | null } {
  const cached = h.cachedCanvasRect;
  if (cached && cached.width > 0 && cached.height > 0) {
    return { resized: false, panX: h.panX, panY: h.panY, rect: cached };
  }
  const r = h.displayCanvas.getBoundingClientRect();
  if (r.width < 32 || r.height < 32) {
    return { resized: false, panX: h.panX, panY: h.panY, rect: null };
  }
  const rect: CachedCanvasRect = { left: r.left, top: r.top, width: r.width, height: r.height };
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  const resized = syncViewportCanvasBackingOp(h, r.width, r.height, dpr);
  if (!resized) {
    return { resized: false, panX: h.panX, panY: h.panY, rect };
  }
  dirtyTracker.markFullDirty();
  const cam = getCameraTransformOp(h, h.zoom, h.panX, h.panY);
  return { resized: true, panX: cam.panX, panY: cam.panY, rect };
}

/** Resizes the display canvas backing store when CSS dimensions or DPR change. */
export function syncViewportCanvasBackingOp(
  h: ViewportCameraHost,
  cssWidth: number,
  cssHeight: number,
  dpr = 1
): boolean {
  const next = computeDisplayBackingSize(cssWidth, cssHeight, dpr);
  if (next.width === h.vp.width && next.height === h.vp.height) return false;
  h.vp.width = next.width;
  h.vp.height = next.height;
  h.displayCanvas.width = next.width;
  h.displayCanvas.height = next.height;
  h.registry.trackExistingDisplayCanvas('display', h.displayCanvas);
  return true;
}

/** Maps DOM `clientX`/`clientY` into logical sheet coordinates accounting for zoom and pan. */
export function clientToLogicalWithCameraOp(
  h: ViewportCameraHost,
  clientX: number,
  clientY: number
): { x: number; y: number } {
  const cached = h.cachedCanvasRect;
  const rect =
    cached && cached.width > 0 && cached.height > 0 ? cached : h.displayCanvas.getBoundingClientRect();
  const dw = h.vp.width || h.logicalWidth;
  const dh = h.vp.height || h.logicalHeight;
  const dx = ((clientX - rect.left) / Math.max(1, rect.width)) * dw;
  const dy = ((clientY - rect.top) / Math.max(1, rect.height)) * dh;
  return displayToLogicalPoint(getCameraTransformOp(h), dx, dy);
}

/** Returns the fitted paper sheet rectangle in DOM client CSS pixels. */
export function getSheetClientRectOp(h: ViewportCameraHost): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  const cached = h.cachedCanvasRect;
  const r =
    cached && cached.width > 0 && cached.height > 0 ? cached : h.displayCanvas.getBoundingClientRect();
  const dw = h.vp.width || h.logicalWidth;
  const dh = h.vp.height || h.logicalHeight;
  const cam = getCameraTransformOp(h);
  const sx = r.width / Math.max(1, dw);
  const sy = r.height / Math.max(1, dh);
  return {
    left: r.left + cam.sheetLeft * sx,
    top: r.top + cam.sheetTop * sy,
    width: cam.sheetWidth * sx,
    height: cam.sheetHeight * sy,
  };
}

let pixelProbeCanvas: HTMLCanvasElement | null = null;
let pixelProbeCtx: CanvasRenderingContext2D | null = null;
let pixelProbeDoc: Document | null = null;

function getPixelProbeCtx(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (
    !pixelProbeCanvas ||
    !pixelProbeCtx ||
    pixelProbeDoc !== document ||
    pixelProbeCanvas.width !== 1 ||
    pixelProbeCanvas.height !== 1
  ) {
    const c = document.createElement('canvas');
    c.width = 1;
    c.height = 1;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      c.width = 0;
      c.height = 0;
      return null;
    }
    pixelProbeCanvas = c;
    pixelProbeCtx = ctx;
    pixelProbeDoc = document;
  }
  return pixelProbeCtx;
}

/** Releases the shared 1×1 pixel-probe scratch canvas used for eyedropper & readback checks. */
export function disposePixelProbeScratch(): void {
  if (pixelProbeCanvas) {
    pixelProbeCanvas.width = 0;
    pixelProbeCanvas.height = 0;
  }
  pixelProbeCanvas = null;
  pixelProbeCtx = null;
  pixelProbeDoc = null;
}

/** Reads a single RGBA display pixel at logical `(lx, ly)` without demoting `#studio-canvas`. */
export function readPixelWithCameraOp(
  h: ViewportCameraHost,
  lx: number,
  ly: number
): [number, number, number, number] {
  const dw = h.vp.width || h.logicalWidth;
  const dh = h.vp.height || h.logicalHeight;
  const pt = logicalToDisplayPoint(getCameraTransformOp(h), lx, ly);
  const ix = Math.max(0, Math.min(dw - 1, Math.round(pt.x)));
  const iy = Math.max(0, Math.min(dh - 1, Math.round(pt.y)));
  const rCtx = getPixelProbeCtx();
  if (!rCtx) return [0, 0, 0, 255];
  if (typeof rCtx.setTransform === 'function') rCtx.setTransform(1, 0, 0, 1, 0, 0);
  if (typeof rCtx.clearRect === 'function') rCtx.clearRect(0, 0, 1, 1);
  rCtx.drawImage(h.displayCanvas, ix, iy, 1, 1, 0, 0, 1, 1);
  const d = rCtx.getImageData(0, 0, 1, 1).data;
  return [d[0], d[1], d[2], d[3]];
}

/**
 * Hashes the rendered display frame via an isolated `{ willReadFrequently: true }` buffer so
 * debug pixel checks remain 100% deterministic across calls without triggering GPU-to-CPU
 * canvas demotion on `#studio-canvas`.
 */
function resolveDisplayBackingScale(h: ViewportCameraHost): number {
  const cw =
    h.cachedCanvasRect && h.cachedCanvasRect.width > 0
      ? h.cachedCanvasRect.width
      : h.displayCanvas.clientWidth;
  if (cw > 0 && h.vp.width > 0) {
    return Math.min(2, h.vp.width / cw);
  }
  return 1;
}

/** Composites to an isolated light-mat offscreen buffer and hashes every 17th channel byte. */
export function computeDisplayPixelHashOp(
  h: ViewportCameraHost,
  baseInput: Omit<DisplayCompositeInput, 'ctx'>
): string {
  const dw = Math.max(1, h.vp.width || h.logicalWidth);
  const dh = Math.max(1, h.vp.height || h.logicalHeight);
  const tmp = document.createElement('canvas');
  tmp.width = dw;
  tmp.height = dh;
  try {
    const rCtx = tmp.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!rCtx) return computeCanvasFnvHash(h.displayCtx, dw, dh);
    compositeDisplayFrame({
      ...baseInput,
      ctx: rCtx,
      registry: h.registry,
      displayWidth: h.vp.width || undefined,
      displayHeight: h.vp.height || undefined,
      matBgColor: MAT_BG_LIGHT,
      isDarkTheme: false,
      displayScale: resolveDisplayBackingScale(h),
      includeTransientOverlays: true,
    });
    return computeCanvasFnvHash(rCtx, dw, dh);
  } finally {
    tmp.width = 0;
    tmp.height = 0;
  }
}

/** Renders a display frame to `#studio-canvas` using active theme mat colors and inset status. */
export function renderViewportCompositeOp(
  h: ViewportCameraHost,
  baseInput: Omit<DisplayCompositeInput, 'ctx'>,
  includeTransientOverlays: boolean,
  dirtyLogicalRects?: readonly LogicalDirtyBounds[] | null
): { hasActiveRipples: boolean } {
  let activeDirtyRects = dirtyLogicalRects ?? null;
  let activeBaseInput = baseInput;
  if (typeof window !== 'undefined') {
    const cached = h.cachedCanvasRect;
    const cw = cached && cached.width > 20 ? cached.width : h.displayCanvas.clientWidth;
    const ch = cached && cached.height > 20 ? cached.height : h.displayCanvas.clientHeight;
    if (cw > 20 && ch > 20) {
      const expected = computeDisplayBackingSize(cw, ch, window.devicePixelRatio || 1);
      if (
        h.vp.width <= 0 ||
        h.vp.height <= 0 ||
        Math.abs(h.vp.width - expected.width) > 2 ||
        Math.abs(h.vp.height - expected.height) > 2
      ) {
        syncViewportCanvasBackingOp(h, cw, ch, window.devicePixelRatio || 1);
        const clampedCam = getCameraTransformOp(h, h.zoom, h.panX, h.panY);
        activeBaseInput = { ...baseInput, panX: clampedCam.panX, panY: clampedCam.panY };
        activeDirtyRects = null;
      }
    }
  }
  const isDarkTheme = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
  const result = compositeDisplayFrame({
    ...activeBaseInput,
    ctx: h.displayCtx,
    registry: h.registry,
    displayWidth: h.vp.width || undefined,
    displayHeight: h.vp.height || undefined,
    matBgColor: isDarkTheme ? MAT_BG_DARK : MAT_BG_LIGHT,
    isDarkTheme,
    displayScale: resolveDisplayBackingScale(h),
    includeTransientOverlays,
    dirtyLogicalRects: activeDirtyRects,
    allowPartialClip: Boolean(activeDirtyRects && activeDirtyRects.length > 0),
  });
  const nextInset = result.isInset ? 'true' : 'false';
  if (h.displayCanvas.dataset.sheetInset !== nextInset) {
    h.displayCanvas.dataset.sheetInset = nextInset;
  }
  return { hasActiveRipples: result.hasActiveRipples };
}

/** Steps the symmetry guide fade timer, consumes dirty rects, and composites one display frame. */
export function renderStackFrameOp(params: {
  camHost: ViewportCameraHost;
  buildBase: (symmetryGuideOpacity: number) => Omit<DisplayCompositeInput, 'ctx'>;
  includeTransientOverlays: boolean;
  dirtyTracker: DirtyRectTracker;
  activeStrokes: ReadonlyMap<number, ActiveStrokeState>;
  symmetryMode: SymmetryMode;
  rippleCount: number;
  symmetryGuideFade: SymmetryGuideFadeController;
  symmetryActiveShape?: boolean;
  onScheduleHoldWake?: (delayMs: number) => void;
  onCancelHoldWake?: () => void;
}): boolean {
  const {
    camHost,
    buildBase,
    includeTransientOverlays,
    dirtyTracker,
    activeStrokes,
    symmetryMode,
    rippleCount,
    symmetryGuideFade,
    symmetryActiveShape,
    onScheduleHoldWake,
    onCancelHoldWake,
  } = params;
  const hasContentDirty = dirtyTracker.fullFrameDirty || dirtyTracker.dirtyRects.length > 0;
  const guide = includeTransientOverlays
    ? symmetryGuideFade.step(
        symmetryMode,
        Boolean(symmetryActiveShape) || hasActiveSymmetricStroke(activeStrokes, symmetryMode)
      )
    : { opacity: 0, animating: false, changed: false };
  const holdRemainingMs = includeTransientOverlays ? symmetryGuideFade.getHoldRemainingMs() : 0;
  if (
    includeTransientOverlays &&
    holdRemainingMs > 0 &&
    !guide.changed &&
    rippleCount === 0 &&
    !hasContentDirty
  ) {
    onScheduleHoldWake?.(holdRemainingMs);
    return false;
  }
  const guideForcesFull = guide.changed || (guide.animating && holdRemainingMs === 0);
  const dirtyRects = dirtyTracker.consumeCompositeRects(
    includeTransientOverlays,
    activeStrokes.size,
    symmetryMode,
    rippleCount + (guideForcesFull ? 1 : 0)
  );
  const { hasActiveRipples } = renderViewportCompositeOp(
    camHost,
    buildBase(guide.opacity),
    includeTransientOverlays,
    dirtyRects
  );
  if (includeTransientOverlays && !hasActiveRipples && holdRemainingMs > 0 && onScheduleHoldWake) {
    dirtyTracker.finishRender(false);
    onScheduleHoldWake(holdRemainingMs);
    return false;
  }
  if (holdRemainingMs === 0) {
    onCancelHoldWake?.();
  }
  const keepAnimating = hasActiveRipples || guide.animating;
  dirtyTracker.finishRender(keepAnimating);
  return includeTransientOverlays && keepAnimating;
}

/** Renders a zoom-free, overlay-free flat composite onto `scratch` for PNG export/thumbnails. */
export function renderCleanExportToCanvasOp(
  baseInput: Omit<DisplayCompositeInput, 'ctx'>,
  scratch: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D }
): HTMLCanvasElement {
  try {
    compositeDisplayFrame({
      ...baseInput,
      ctx: scratch.ctx,
      zoom: 1,
      panX: 0,
      panY: 0,
      showLineArt: baseInput.showLineArt ?? true,
      includeTransientOverlays: false,
    });
  } finally {
    if (!baseInput.registry) disposeStarryInkTintCache();
  }
  return scratch.canvas;
}

/** Samples a 1×1 flattened logical pixel for Eyedropper color picking (including stickers/ink). */
export function sampleDisplayColorOp(
  baseInput: Omit<DisplayCompositeInput, 'ctx'>,
  _scratch: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null,
  x: number,
  y: number,
  width: number,
  height: number
): string | null {
  const px = Math.max(0, Math.min(width - 1, Math.round(x)));
  const py = Math.max(0, Math.min(height - 1, Math.round(y)));
  const pCtx = getPixelProbeCtx();
  if (!pCtx) return null;
  if (typeof pCtx.setTransform === 'function') pCtx.setTransform(1, 0, 0, 1, 0, 0);
  if (typeof pCtx.clearRect === 'function') pCtx.clearRect(0, 0, 1, 1);
  compositeDisplayFrame({
    ...baseInput,
    ctx: pCtx,
    displayWidth: undefined,
    displayHeight: undefined,
    outputWidth: undefined,
    outputHeight: undefined,
    zoom: 1,
    panX: 0,
    panY: 0,
    showLineArt: baseInput.showLineArt ?? true,
    includeTransientOverlays: false,
    ripples: [],
    transientShapePreview: null,
    dirtyLogicalRect: null,
    dirtyLogicalRects: null,
    samplePoint: { x: px, y: py },
  });
  return sampleCanvasHexColor(pCtx, 0, 0, 1, 1);
}

/** Adapts internal stack references into a `DisplayCompositeInput` payload. */
export function buildStackCompositeBaseOp(state: {
  logicalWidth: number;
  logicalHeight: number;
  activePaper: PaperId;
  zoom: number;
  panX: number;
  panY: number;
  layers: readonly HTMLCanvasElement[];
  layerVisible: readonly boolean[];
  layerOpacity: readonly number[];
  layerBlendMode: readonly LayerBlendMode[];
  layerHasPixels?: readonly boolean[];
  activeStrokes: Map<number, ActiveStrokeState>;
  wetPool: WetTilePool;
  previewClipTileCtx: CanvasRenderingContext2D | null;
  previewClipTileCanvas: HTMLCanvasElement | null;
  getPreviewScratch: () => { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null;
  coloring: ColoringLayerController;
  lineArtVisible: boolean;
  stickers: StickerLayerManager;
  selectedStickerId: string | null;
  symmetryMode: SymmetryMode;
  symmetryGuideOpacity?: number;
  ripples: RippleEffect[];
  transientShapePreview?: ShapeCommand | null;
}): Omit<DisplayCompositeInput, 'ctx'> {
  return {
    logicalWidth: state.logicalWidth,
    logicalHeight: state.logicalHeight,
    activePaper: state.activePaper,
    zoom: state.zoom,
    panX: state.panX,
    panY: state.panY,
    layers: state.layers,
    layerVisible: state.layerVisible,
    layerOpacity: state.layerOpacity,
    layerBlendMode: state.layerBlendMode,
    layerHasPixels: state.layerHasPixels,
    activeStrokes: state.activeStrokes,
    wetPool: state.wetPool,
    previewClipTileCtx: state.previewClipTileCtx,
    previewClipTileCanvas: state.previewClipTileCanvas,
    getPreviewScratch: state.getPreviewScratch,
    lineArtCanvas: state.coloring.getLineArtCanvas(),
    lineArtVersion: state.coloring.getLineArtVersion(),
    showLineArt: state.lineArtVisible,
    stickers: state.stickers,
    selectedStickerId: state.selectedStickerId,
    symmetryMode: state.symmetryMode,
    symmetryGuideOpacity: state.symmetryGuideOpacity,
    ripples: state.ripples,
    transientShapePreview: state.transientShapePreview ?? null,
  };
}

/** Returns `state` typed cleanly as a `CommandRunnerHost`. */
export function buildStackRunnerHostOp(state: {
  registry: CanvasSurfaceRegistry;
  wetPool: WetTilePool;
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  customPatternTiles: Map<string, HTMLCanvasElement>;
  getLogicalSize: () => { width: number; height: number };
  getLayerCtx: (idx: number) => CanvasRenderingContext2D | undefined;
  getAllLayerCtxs: () => readonly CanvasRenderingContext2D[];
  getInitialPaper: () => PaperId;
  getInitialColoringPageId: () => string | null;
  setActivePaper: (p: PaperId) => void;
  clearSelectedSticker: () => void;
}): CommandRunnerHost {
  return state;
}

/** Clears active strokes, wet tile pools, coloring ink, L3 stickers, and all L1 layers. */
export function resetBlankStackStateOp(state: {
  activeStrokes: Map<number, ActiveStrokeState>;
  wetPool: WetTilePool;
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  registry: CanvasSurfaceRegistry;
  layerCtxs: readonly CanvasRenderingContext2D[];
  logicalWidth: number;
  logicalHeight: number;
}): void {
  state.activeStrokes.clear();
  state.wetPool.disposeAll();
  state.coloring.clear(state.registry);
  state.stickers.clearInstances();
  for (const ctx of state.layerCtxs) {
    ctx.clearRect(0, 0, state.logicalWidth, state.logicalHeight);
  }
}
