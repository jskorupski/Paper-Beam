import { CommandHistory } from '../core/command-log';
import {
  ARTBOARD_LANDSCAPE,
  ARTBOARD_PORTRAIT,
  MAX_PAINT_LAYERS_BY_TIER,
  WET_TILE_SIZE,
} from '../core/constants';
import { SYMMETRY_MODES_BY_TIER } from '../core/fold-math';
import type * as T from '../core/types';
import * as CamOps from './camera-viewport-ops';
import { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { type ColoringCacheStore, ColoringLayerController } from './coloring-layer-controller';
import {
  ensureResizedPaintLayers,
  executeStudioCommand,
  resolveActiveLayerForTier,
  resolvePatternTileCanvas,
} from './command-runner';
import type { RippleEffect } from './display-compositor';
import {
  captureCleanSnapshotBuffersOp,
  disposeAllTransientRenderCaches,
  ensureScratchSurface,
  executeSetLayerStyleOp,
  extractColoringLineArtBytesOp,
} from './layer-ops';
import { stackLoadColoringPageOp, stackReplaySequenceOp } from './stack-command-ops';
import {
  type ShapeTrailUndoSession,
  stackBeginShapeTrail,
  stackEndShapeTrail,
  stackStampShapeTrailItem,
} from './stack-craft-undo';
import { DirtyRectTracker } from './stack-dirty-rect';
import {
  buildCompositeBaseFromState,
  buildOpsHostFromState,
  buildRunnerHostFromState,
  performStackResizeArtboard,
  type StackInternalState,
} from './stack-host-builders';
import type { ActiveStrokeUndoSession, StackTileMutationDelta } from './stack-tile-ops';
import {
  buildStackMutationCtxOp,
  markCommandLayerHasPixels,
  type PlaceShapeArgs,
  recordSceneOnlyUndoWithCtx,
  type StackMutationCtx,
  stackBeginStrokeWithUndo,
  stackBucketFillWithUndo,
  stackCancelStrokeWithUndo,
  stackClearActiveWithUndo,
  stackClearAllWithUndo,
  stackDeleteStickerWithUndo,
  stackEndStrokeWithUndo,
  stackExtendStrokeWithUndo,
  stackPerformRedoWithFallback,
  stackPerformResetBlankWithCtx,
  stackPerformUndoWithFallback,
  stackPlaceShapeWithUndo,
  stackPlaceStickerWithUndo,
  stackReorderLayerWithUndo,
  stackRestoreTileBundleWithCtx,
  stackStampCutoutWithUndo,
  stackTransformStickerWithUndo,
} from './stack-undo-wrappers';
import { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-executor';
import { captureAllPersistTiles } from './tile-store';
import { TileUndoManager, type UndoSceneSnapshot } from './tile-undo';
import { WetTilePool } from './wet-tile-pool';

/**
 * Coordinates L0 (Paper), L1 (Paint Layers 1..3), L2 (Coloring Line-Art + RegionIdMap),
 * L3 Stickers, Pattern Fills, per-stroke WetTilePool Stay-Inside-Lines clipping, and RLE Undo/Redo.
 */
export class CanvasStack {
  readonly registry = new CanvasSurfaceRegistry();
  readonly wetPool = new WetTilePool(
    () => this.registry.getTotalBytes() + this.stickers.getBackingStoreBytes()
  );
  readonly history = new CommandHistory();

  private displayCanvas: HTMLCanvasElement;
  private displayCtx: CanvasRenderingContext2D;
  private layers: HTMLCanvasElement[] = [];
  private layerCtxs: CanvasRenderingContext2D[] = [];
  private layerVisible: boolean[] = [true, true, true];
  private layerOpacity: number[] = [1, 1, 1];
  private layerBlendMode: T.LayerBlendMode[] = ['normal', 'normal', 'normal'];
  private layerHasPixels: boolean[] = [false, false, false];
  onCameraChange?: () => void;
  private activeLayerIndex = 0;
  private initialPaper: T.PaperId = 'warm_ivory';
  private activePaper: T.PaperId = 'warm_ivory';
  private initialColoringPageId: string | null = null;
  private lineArtVisible = true;
  private logicalWidth: number = ARTBOARD_LANDSCAPE.width;
  private logicalHeight: number = ARTBOARD_LANDSCAPE.height;
  private displayViewport: CamOps.DisplayViewportSize = { width: 0, height: 0 };
  private activeStrokes = new Map<number, ActiveStrokeState>();
  private dirty = true;
  private rafScheduled = false;
  private baseSeed = 1337;
  private zoom = 1;
  private panX = 0;
  private panY = 0;

  readonly coloring = new ColoringLayerController();
  readonly stickers = new StickerLayerManager();
  readonly customPatternTiles = new Map<string, HTMLCanvasElement>();
  readonly tileUndo = new TileUndoManager();
  private symmetryMode: T.SymmetryMode = 'none';
  private currentTier: T.StudioTier = 'play';
  private selectedStickerId: string | null = null;
  private activePatternId: string | null = null;
  private restoredFromTileBundle = false;
  private transientShapePreview: T.ShapeCommand | null = null;
  private shapeTrailSession: ShapeTrailUndoSession | null = null;
  private previewClipTileCanvas: HTMLCanvasElement | null = null;
  private previewClipTileCtx: CanvasRenderingContext2D | null = null;
  private previewScratchCanvas: HTMLCanvasElement | null = null;
  private previewScratchCtx: CanvasRenderingContext2D | null = null;
  private ripples: RippleEffect[] = [];
  private cachedCanvasRect: CamOps.CachedCanvasRect | null = null;
  private readonly dirtyTracker = new DirtyRectTracker();
  private readonly activeStrokeUndo = new Map<number, ActiveStrokeUndoSession>();
  private lastMutationDelta: StackTileMutationDelta = {
    dirtyPersistTiles: [],
    replaceAllTiles: false,
    commandCursorDelta: 0,
  };

  constructor(
    displayCanvas: HTMLCanvasElement,
    initialSizeOrPortrait: boolean | { width: number; height: number } = false
  ) {
    this.displayCanvas = displayCanvas;
    const ctx = displayCanvas.getContext('2d', { alpha: false, desynchronized: false });
    if (!ctx) throw new Error('Failed to acquire 2D context on #studio-canvas');
    this.displayCtx = ctx;
    this.previewClipTileCanvas = this.registry.allocateCanvas(
      'l4-clip-preview',
      WET_TILE_SIZE,
      WET_TILE_SIZE
    );
    this.previewClipTileCtx = this.previewClipTileCanvas.getContext('2d');
    const dims =
      typeof initialSizeOrPortrait === 'object'
        ? initialSizeOrPortrait
        : initialSizeOrPortrait
          ? ARTBOARD_PORTRAIT
          : ARTBOARD_LANDSCAPE;
    this.resizeArtboard(dims.width, dims.height, 'play');
  }

  getZoom = () => this.zoom;
  getPan = () => ({ x: this.panX, y: this.panY });
  getFillZoom = (railSlotPx = 0) => CamOps.getCoverFillZoomOp(this.getCamHost(), railSlotPx);
  getSheetClientRect = () => CamOps.getSheetClientRectOp(this.getCamHost());
  getDimensions = () => ({ width: this.logicalWidth, height: this.logicalHeight });
  getActivePaper = (): T.PaperId => this.activePaper;
  getActiveColoringPageId = () => this.coloring.getActivePageId();
  getStayInsideLines = () => this.coloring.isStayInsideLinesEnabled();
  setStayInsideLines = (enabled: boolean) => this.coloring.setStayInsideLines(enabled);
  getColoringRegionAt = (x: number, y: number) => this.coloring.getRegionAt(x, y);
  getSymmetryMode = (): T.SymmetryMode => this.symmetryMode;
  getActivePatternId = () => this.activePatternId;
  getSelectedStickerId = () => this.selectedStickerId;
  getActiveLayerIndex = () => this.activeLayerIndex;
  getLayerCount = () => this.layers.length;
  getLayerVisibility = (): readonly boolean[] => this.layerVisible.slice(0, this.layers.length);
  getLayerOpacities = (): readonly number[] => this.layerOpacity.slice(0, this.layers.length);
  getLayerBlendModes = (): readonly T.LayerBlendMode[] => this.layerBlendMode.slice(0, this.layers.length);
  getLayerCanvases = (): readonly HTMLCanvasElement[] => this.layers;
  isLineArtVisible = () => this.lineArtVisible;
  getActiveStrokeCount = () => this.activeStrokes.size;
  setSeed = (seed: number) => {
    this.baseSeed = seed >>> 0;
  };
  invalidateCachedRect = () => {
    this.cachedCanvasRect = null;
  };
  setColoringCacheStore = (store: ColoringCacheStore | null) => this.coloring.setCacheStore(store);
  isRestoredFromTileBundle = () => this.restoredFromTileBundle;
  canUndo = () => this.tileUndo.canUndo() || (!this.restoredFromTileBundle && this.history.canUndo());
  canRedo = () => this.tileUndo.canRedo() || (!this.restoredFromTileBundle && this.history.canRedo());
  getUndoDepth = () =>
    this.tileUndo.getUndoDepth() || (!this.restoredFromTileBundle ? this.history.getCursor() : 0);
  getRedoDepth = () =>
    this.tileUndo.getRedoDepth() || (!this.restoredFromTileBundle ? this.history.getRedoDepth() : 0);
  hasVisualMarks = () =>
    this.layerHasPixels.some(Boolean) ||
    this.stickers.getInstances().length > 0 ||
    this.history.getActiveCommands().some((c) => c.kind !== 'set_paper' && c.kind !== 'set_coloring');
  getLayerMetaSnapshots = (): T.LayerMetaSnapshot[] =>
    this.layers.map((_, i) => ({
      visible: this.layerVisible[i] ?? true,
      opacity: this.layerOpacity[i] ?? 1,
      blendMode: this.layerBlendMode[i] ?? 'normal',
    }));
  consumeLastMutationDelta = (): StackTileMutationDelta => {
    const out = this.lastMutationDelta;
    this.lastMutationDelta = { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: 0 };
    return out;
  };
  captureAllPersistTiles = (artworkId: string) =>
    captureAllPersistTiles(
      this.layers,
      artworkId,
      this.logicalWidth,
      this.logicalHeight,
      this.layerHasPixels
    );
  captureSceneSnapshot = (): UndoSceneSnapshot => this.getMutationCtx().captureSceneSnapshot();
  private recordSceneOnlyUndo(beforeScene: UndoSceneSnapshot, commandCursorDelta = 1): void {
    recordSceneOnlyUndoWithCtx(this.getMutationCtx(), beforeScene, commandCursorDelta);
  }

  getTotalBackingStoreBytes(): number {
    return (
      this.registry.getTotalBytes() +
      this.wetPool.getBackingStoreBytes() +
      this.stickers.getBackingStoreBytes()
    );
  }

  redraw = (immediate = false) => {
    this.dirtyTracker.markFullDirty();
    if (immediate) this.renderImmediate();
    else this.markDirty();
  };

  setSymmetryMode(mode: T.SymmetryMode): void {
    this.symmetryMode = mode;
    this.wetPool.setSymmetryWarmReserve(mode !== 'none');
    this.redraw(true);
  }

  setTransientShapePreview(cmd: T.ShapeCommand | null): void {
    this.transientShapePreview = cmd;
    this.redraw();
  }

  setActivePattern(patternId: string | null, customAsset?: T.PatternAsset): void {
    this.activePatternId = patternId;
    if (patternId && customAsset) {
      const tile = resolvePatternTileCanvas(
        patternId,
        this.customPatternTiles,
        new Map([[patternId, customAsset]])
      );
      if (tile) this.customPatternTiles.set(patternId, tile);
    }
    this.redraw();
  }

  selectSticker(instanceId: string | null): void {
    this.selectedStickerId = instanceId;
    this.redraw();
  }

  selectStickerAt(x: number, y: number): string | null {
    const hit = this.stickers.hitTest(x, y);
    this.selectedStickerId = hit ? hit.instanceId : null;
    this.redraw(true);
    return this.selectedStickerId;
  }

  transformSelectedSticker = (
    cx: number,
    cy: number,
    options?: {
      scale?: number;
      rotationRad?: number;
      tier?: T.StudioTier;
      recordCommand?: boolean;
      beforeScene?: UndoSceneSnapshot;
    }
  ): T.StudioCommand | null =>
    stackTransformStickerWithUndo(this.getMutationCtx(), this.selectedStickerId, cx, cy, options);

  deleteSelectedSticker = (tier: T.StudioTier): T.StudioCommand | null =>
    stackDeleteStickerWithUndo(this.getMutationCtx(), this.history, this.selectedStickerId, tier);

  registerCustomSticker = (asset: T.StickerAsset) => this.stickers.registerCustomAsset(asset);
  placeSticker = (...args: [string, T.StudioTier, number?, number?, T.StickerFinish?, number?]) =>
    stackPlaceStickerWithUndo(this.getMutationCtx(), ...args);

  setPaper(paperId: T.PaperId, recordCommand = true): void {
    const beforeScene = recordCommand ? this.captureSceneSnapshot() : null;
    this.activePaper = paperId;
    if (recordCommand) {
      this.history.pushCommand({ kind: 'set_paper', id: this.history.allocateCommandId(), paperId }, 'play');
      if (beforeScene) this.recordSceneOnlyUndo(beforeScene, 1);
    } else {
      this.initialPaper = paperId;
    }
    this.dirtyTracker.markFullDirty();
    this.markDirty();
  }

  private getOrMeasureCanvasRect(): CamOps.CachedCanvasRect {
    if (!this.cachedCanvasRect) {
      const r = this.displayCanvas.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0)
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      this.cachedCanvasRect = { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    return this.cachedCanvasRect;
  }

  private getCamHost(): CamOps.ViewportCameraHost {
    return {
      displayCanvas: this.displayCanvas,
      displayCtx: this.displayCtx,
      registry: this.registry,
      vp: this.displayViewport,
      logicalWidth: this.logicalWidth,
      logicalHeight: this.logicalHeight,
      zoom: this.zoom,
      panX: this.panX,
      panY: this.panY,
      cachedCanvasRect: this.getOrMeasureCanvasRect(),
    };
  }

  getInternalState(): StackInternalState {
    return {
      displayCanvas: this.displayCanvas,
      displayCtx: this.displayCtx,
      registry: this.registry,
      wetPool: this.wetPool,
      history: this.history,
      coloring: this.coloring,
      stickers: this.stickers,
      customPatternTiles: this.customPatternTiles,
      layers: this.layers,
      layerCtxs: this.layerCtxs,
      layerVisible: this.layerVisible,
      layerOpacity: this.layerOpacity,
      layerBlendMode: this.layerBlendMode,
      layerHasPixels: this.layerHasPixels,
      activeLayerIndex: this.activeLayerIndex,
      initialPaper: this.initialPaper,
      activePaper: this.activePaper,
      initialColoringPageId: this.initialColoringPageId,
      lineArtVisible: this.lineArtVisible,
      logicalWidth: this.logicalWidth,
      logicalHeight: this.logicalHeight,
      displayViewport: this.displayViewport,
      activeStrokes: this.activeStrokes,
      previewClipTileCtx: this.previewClipTileCtx,
      previewClipTileCanvas: this.previewClipTileCanvas,
      getPreviewScratch: () => this.getOrAllocPreviewScratch(),
      ripples: this.ripples,
      baseSeed: this.baseSeed,
      zoom: this.zoom,
      panX: this.panX,
      panY: this.panY,
      symmetryMode: this.symmetryMode,
      currentTier: this.currentTier,
      selectedStickerId: this.selectedStickerId,
      activePatternId: this.activePatternId,
      cachedCanvasRect: this.getOrMeasureCanvasRect(),
      transientShapePreview: this.transientShapePreview,
      setActivePaper: (p) => {
        this.activePaper = p;
      },
      clearSelectedSticker: () => {
        this.selectedStickerId = null;
      },
      executeCommand: (cmd) => this.executeCommand(cmd),
    };
  }

  private getOpsHost = () => buildOpsHostFromState(this.getInternalState());
  private getRunnerHost = () => buildRunnerHostFromState(this.getInternalState());
  private buildCompositeBase = () => buildCompositeBaseFromState(this.getInternalState());

  setZoom(zoom: number, panX = 0, panY = 0): void {
    const clampedZoom = Math.max(1, Math.min(4, zoom));
    const cam = CamOps.getCameraTransformOp(this.getCamHost(), clampedZoom, panX, panY);
    this.zoom = clampedZoom;
    this.panX = cam.panX;
    this.panY = cam.panY;
    this.dirtyTracker.markFullDirty();
    this.markDirty();
    this.onCameraChange?.();
  }

  syncDisplayViewportSize(cssWidth: number, cssHeight: number, dpr = 1): void {
    this.cachedCanvasRect = null;
    if (CamOps.syncViewportCanvasBackingOp(this.getCamHost(), cssWidth, cssHeight, dpr)) {
      this.dirtyTracker.markFullDirty();
      this.setZoom(this.zoom, this.panX, this.panY);
      this.renderImmediate();
    }
  }

  setArtboardOrientation(orientation: 'portrait' | 'landscape', tier: T.StudioTier): void {
    const dims = orientation === 'portrait' ? ARTBOARD_PORTRAIT : ARTBOARD_LANDSCAPE;
    if (this.logicalWidth !== dims.width || this.logicalHeight !== dims.height) {
      this.resizeArtboard(dims.width, dims.height, tier);
    }
  }

  resizeArtboard(
    width: number,
    height: number,
    tier: T.StudioTier,
    preservePixels = true,
    remap?: { dx: number; dy: number; drawW: number; drawH: number; scale: number }
  ): void {
    if (this.activeStrokes.size > 0) return;
    this.cachedCanvasRect = null;
    this.logicalWidth = width;
    this.logicalHeight = height;
    this.releasePreviewScratch();
    performStackResizeArtboard(
      this.getInternalState(),
      width,
      height,
      tier,
      MAX_PAINT_LAYERS_BY_TIER,
      (c, keep = preservePixels, r = remap) => this.ensureLayerCount(c, keep, r),
      preservePixels,
      remap
    );
    if (!preservePixels) {
      for (let i = 0; i < this.layerHasPixels.length; i++) this.layerHasPixels[i] = false;
    }
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
  }

  expandArtboardPreserveContent(
    layout: {
      width: number;
      height: number;
      dx: number;
      dy: number;
      drawW: number;
      drawH: number;
      scale: number;
    },
    tier: T.StudioTier
  ): void {
    if (this.activeStrokes.size > 0) return;
    this.tileUndo.clear();
    this.restoredFromTileBundle = true;
    this.lastMutationDelta = { dirtyPersistTiles: [], replaceAllTiles: true, commandCursorDelta: 0 };
    this.resizeArtboard(layout.width, layout.height, tier, true, layout);
    this.setZoom(1, 0, 0);
  }

  releaseTransientCaches = () => {
    this.coloring.clearRegionMaskCache(this.registry);
    this.stickers.clearCache();
    this.wetPool.setSymmetryWarmReserve(false);
    this.wetPool.disposeAll();
    this.releasePreviewScratch();
    disposeAllTransientRenderCaches();
  };

  private releasePreviewScratch = () => {
    this.previewScratchCanvas = null;
    this.previewScratchCtx = null;
    this.registry.releaseCanvas('l1-preview-scratch');
  };

  private getOrAllocPreviewScratch(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
    const surface =
      this.previewScratchCanvas && this.previewScratchCtx
        ? { canvas: this.previewScratchCanvas, ctx: this.previewScratchCtx }
        : null;
    const allocated = ensureScratchSurface(this.registry, surface, this.logicalWidth, this.logicalHeight);
    if (!allocated) return null;
    this.previewScratchCanvas = allocated.canvas;
    this.previewScratchCtx = allocated.ctx;
    return allocated;
  }

  syncTier(tier: T.StudioTier): void {
    this.currentTier = tier;
    const needed = MAX_PAINT_LAYERS_BY_TIER[tier];
    if (needed > this.layers.length) this.ensureLayerCount(needed);
    if (!SYMMETRY_MODES_BY_TIER[tier].includes(this.symmetryMode)) {
      this.symmetryMode = 'none';
      this.wetPool.setSymmetryWarmReserve(false);
    }
    this.activeLayerIndex = resolveActiveLayerForTier(
      tier,
      this.layers.length,
      this.layerVisible,
      this.activeLayerIndex
    );
    this.dirtyTracker.markFullDirty();
    this.markDirty();
  }

  setActiveLayer(index: number): void {
    if (index < 0 || index >= this.layers.length) return;
    this.activeLayerIndex = index;
    this.dirtyTracker.markFullDirty();
    this.markDirty();
  }

  setLayerStyle(
    index: number,
    style: { opacity?: number; blendMode?: T.LayerBlendMode; visible?: boolean },
    recordCommand = true
  ): T.SetLayerStyleCommand | null {
    const beforeScene = recordCommand ? this.captureSceneSnapshot() : null;
    const cmd = executeSetLayerStyleOp({
      layerIndex: index,
      style,
      recordCommand,
      tier: this.currentTier,
      layerVisible: this.layerVisible,
      layerOpacity: this.layerOpacity,
      layerBlendMode: this.layerBlendMode,
      history: this.history,
    });
    if (index >= 0 && index < this.layers.length) {
      if (cmd && beforeScene) this.recordSceneOnlyUndo(beforeScene, 1);
      this.dirtyTracker.markFullDirty();
      this.renderImmediate();
    }
    return cmd;
  }

  toggleLayerVisibility(index: number): T.SetLayerStyleCommand | null {
    if (index < 0 || index >= this.layers.length) return null;
    return this.setLayerStyle(index, { visible: !this.layerVisible[index] }, true);
  }

  reorderLayer = (fromIndex: number, toIndex: number): boolean =>
    stackReorderLayerWithUndo(this.getMutationCtx(), fromIndex, toIndex);

  setLineArtVisible(visible: boolean): void {
    this.lineArtVisible = visible;
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
  }

  extractDrawingColoringLines = () =>
    extractColoringLineArtBytesOp(
      this.layers,
      this.layerVisible,
      this.layers.length,
      this.logicalWidth,
      this.logicalHeight,
      this.registry
    );

  registerCustomColoringAsset = (asset: T.StickerAsset) => this.coloring.registerCustomAsset(asset);
  flushProceduralColoringCache = () => this.coloring.flushPendingProceduralCache();
  sampleDisplayColorAt = (x: number, y: number): string | null =>
    CamOps.sampleDisplayColorOp(
      this.buildCompositeBase(),
      this.getOrAllocPreviewScratch(),
      x,
      y,
      this.logicalWidth,
      this.logicalHeight
    );

  captureSnapshotBuffers = () => captureCleanSnapshotBuffersOp(this.buildCompositeBase());

  renderCleanForExport(): HTMLCanvasElement {
    const scratch = this.getOrAllocPreviewScratch();
    return scratch
      ? CamOps.renderCleanExportToCanvasOp(this.buildCompositeBase(), scratch)
      : this.displayCanvas;
  }

  async setInitialColoringPage(pageId: string | null, tier: T.StudioTier): Promise<void> {
    this.initialColoringPageId = pageId;
    this.lineArtVisible = true;
    await this.loadColoringPage(pageId, tier, false);
  }

  private ensureLayerCount(
    count: number,
    preservePixels = true,
    remap?: { dx: number; dy: number; drawW: number; drawH: number }
  ): void {
    ensureResizedPaintLayers(
      this.layers,
      this.layerCtxs,
      count,
      this.logicalWidth,
      this.logicalHeight,
      this.registry,
      preservePixels,
      remap
    );
  }

  async loadColoringPage(pageId: string | null, tier: T.StudioTier, recordCommand = true): Promise<void> {
    const beforeScene = recordCommand ? this.captureSceneSnapshot() : null;
    await stackLoadColoringPageOp(
      this.getOpsHost(),
      pageId,
      tier,
      recordCommand,
      (w, h, t) => this.resizeArtboard(w, h, t),
      (v) => {
        this.lineArtVisible = v;
      }
    );
    if (recordCommand && beforeScene) this.recordSceneOnlyUndo(beforeScene, 1);
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
  }

  clientToLogical = (clientX: number, clientY: number) =>
    CamOps.clientToLogicalWithCameraOp(this.getCamHost(), clientX, clientY);

  private getMutationCtx = (): StackMutationCtx =>
    buildStackMutationCtxOp(this.getInternalState(), {
      tileUndo: this.tileUndo,
      activeStrokeUndo: this.activeStrokeUndo,
      dirtyTracker: this.dirtyTracker,
      setActiveLayerIndex: (idx) => (this.activeLayerIndex = idx),
      setInitialPaper: (p) => (this.initialPaper = p),
      setInitialColoringPageId: (p) => (this.initialColoringPageId = p),
      setLineArtVisible: (v) => (this.lineArtVisible = v),
      resizeArtboard: (w, h, t, p) => this.resizeArtboard(w, h, t, p),
      syncTier: (t) => this.syncTier(t),
      setSelectedStickerId: (id) => (this.selectedStickerId = id),
      setDelta: (delta) => (this.lastMutationDelta = delta),
      finishPixelMutation: (idx) => this.finishPixelMutation(idx),
      markDirty: () => this.markDirty(),
      renderFull: () => this.redraw(true),
    });

  applyBucketFill = (
    x: number,
    y: number,
    color: string,
    tier: T.StudioTier,
    glitter = false,
    forcedPatternId?: string | null
  ): T.FillCommand | T.PatternFillCommand | null =>
    stackBucketFillWithUndo(this.getMutationCtx(), x, y, color, tier, glitter, forcedPatternId);

  placeShape = (...args: PlaceShapeArgs): T.ShapeCommand =>
    stackPlaceShapeWithUndo(this.getMutationCtx(), args);

  beginShapeTrail = () => {
    this.shapeTrailSession = stackBeginShapeTrail(this.getMutationCtx());
  };

  stampShapeTrailItem = (...args: PlaceShapeArgs): T.ShapeCommand | null => {
    if (!this.shapeTrailSession) this.beginShapeTrail();
    return this.shapeTrailSession
      ? stackStampShapeTrailItem(this.getMutationCtx(), this.shapeTrailSession, args)
      : null;
  };

  endShapeTrail = (tier: T.StudioTier): T.ShapeCommand[] => {
    const sess = this.shapeTrailSession;
    this.shapeTrailSession = null;
    return sess ? stackEndShapeTrail(this.getMutationCtx(), sess, tier) : [];
  };

  stampFoldCutout = (
    ...args: [T.FoldMode, string, readonly T.FoldCutOp[], T.StudioTier, number?]
  ): T.StampCutoutCommand => stackStampCutoutWithUndo(this.getMutationCtx(), args);

  private finishPixelMutation(layerIndex: number): void {
    if (layerIndex >= 0 && layerIndex < this.layerHasPixels.length) this.layerHasPixels[layerIndex] = true;
    this.redraw(true);
  }

  beginStroke = (
    ...args: [number, number, T.BrushToolId, T.RainbowSubMode, string, number, number, T.QuantizedPoint]
  ) => stackBeginStrokeWithUndo(this.getMutationCtx(), ...args);

  extendStroke = (pointerId: number, newPoints: readonly T.QuantizedPoint[]) =>
    stackExtendStrokeWithUndo(this.getMutationCtx(), pointerId, newPoints);

  endStroke = (pointerId: number, tier: T.StudioTier): T.StudioCommand | null =>
    stackEndStrokeWithUndo(this.getMutationCtx(), pointerId, tier);

  cancelStroke = (pointerId: number) => stackCancelStrokeWithUndo(this.getMutationCtx(), pointerId);
  clearActiveLayer = (tier: T.StudioTier): T.StudioCommand =>
    stackClearActiveWithUndo(this.getMutationCtx(), tier);
  clearAllLayersAndStickers = (tier: T.StudioTier): T.StudioCommand[] =>
    stackClearAllWithUndo(this.getMutationCtx(), tier);
  undo = (): boolean =>
    stackPerformUndoWithFallback(
      this.getMutationCtx(),
      this.getRunnerHost(),
      this.history,
      !this.restoredFromTileBundle
    );
  redo = (): boolean =>
    stackPerformRedoWithFallback(
      this.getMutationCtx(),
      this.getRunnerHost(),
      this.history,
      (cmd) => this.executeCommand(cmd),
      !this.restoredFromTileBundle
    );

  resetBlankArtboard(tier: T.StudioTier): void {
    this.symmetryMode = 'none';
    this.wetPool.setSymmetryWarmReserve(false);
    this.transientShapePreview = null;
    this.shapeTrailSession = null;
    this.activePatternId = null;
    this.restoredFromTileBundle = false;
    stackPerformResetBlankWithCtx(this.getMutationCtx(), this.getInternalState(), tier);
  }

  restoreFromTileBundle(
    meta: T.StoredArtworkMeta,
    tiles: readonly T.StoredTileRecord[],
    tier: T.StudioTier
  ): Promise<void> {
    this.restoredFromTileBundle = true;
    return stackRestoreTileBundleWithCtx(this.getMutationCtx(), meta, tiles, tier);
  }

  async replayFromCommands(
    commands: readonly T.StudioCommand[],
    tier: T.StudioTier,
    initialColoringPageId: string | null = null
  ): Promise<void> {
    await stackReplaySequenceOp(
      this.getRunnerHost(),
      this.history,
      commands,
      tier,
      initialColoringPageId,
      (t) => this.resetBlankArtboard(t),
      (p, t) => this.setInitialColoringPage(p, t),
      (c) => this.ensureLayerCount(c),
      (p, t, rec) => this.loadColoringPage(p, t, rec)
    );
    this.renderImmediate();
  }

  executeCommand = (cmd: T.StudioCommand) => {
    executeStudioCommand(this.getRunnerHost(), cmd);
    markCommandLayerHasPixels(this.layerHasPixels, cmd);
  };

  markDirty = () => {
    this.dirty = true;
    if (this.rafScheduled) return;
    this.rafScheduled = true;
    requestAnimationFrame(() => {
      this.rafScheduled = false;
      if (this.dirty) this.renderImmediate();
    });
  };

  renderImmediate(includeTransientOverlays = true): void {
    this.dirty = false;
    const dirtyRects = this.dirtyTracker.consumeCompositeRects(
      includeTransientOverlays,
      this.activeStrokes.size,
      this.symmetryMode,
      this.ripples.length
    );
    const { hasActiveRipples } = CamOps.renderViewportCompositeOp(
      this.getCamHost(),
      this.buildCompositeBase(),
      includeTransientOverlays,
      dirtyRects
    );
    this.dirtyTracker.finishRender(hasActiveRipples);
    if (includeTransientOverlays && hasActiveRipples) this.markDirty();
  }

  getPixelHash = (): string => {
    if (this.dirty) this.renderImmediate();
    return CamOps.computeDisplayPixelHashOp(this.getCamHost(), this.buildCompositeBase());
  };

  readPixel = (x: number, y: number): [number, number, number, number] => {
    if (this.dirty) this.renderImmediate();
    return CamOps.readPixelWithCameraOp(this.getCamHost(), x, y);
  };
}
