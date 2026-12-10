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
import * as CmdRun from './command-runner';
import type { RippleEffect } from './display-compositor';
import * as LayerOps from './layer-ops';
import * as RotExp from './rotation-expansion';
import { stackLoadColoringPageOp, stackReplaySequenceOp } from './stack-command-ops';
import * as CraftUndo from './stack-craft-undo';
import { DirtyRectTracker } from './stack-dirty-rect';
import * as HostBuild from './stack-host-builders';
import type { ActiveStrokeUndoSession, StackTileMutationDelta } from './stack-tile-ops';
import * as StackUndo from './stack-undo-wrappers';
import { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-executor';
import { SymmetryGuideFadeController } from './symmetry-guide-fade';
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
  private initialWidth: number = ARTBOARD_LANDSCAPE.width;
  private initialHeight: number = ARTBOARD_LANDSCAPE.height;
  private initialColoringLayout: T.ColoringPlacementLayout | null = null;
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
  private symmetryGuideFade = new SymmetryGuideFadeController();
  private currentTier: T.StudioTier = 'play';
  private selectedStickerId: string | null = null;
  private activePatternId: string | null = null;
  private restoredFromTileBundle = false;
  private transientShapePreview: T.ShapeCommand | null = null;
  private shapeTrailSession: CraftUndo.ShapeTrailUndoSession | null = null;
  private previewClipTileCanvas: HTMLCanvasElement | null = null;
  private previewClipTileCtx: CanvasRenderingContext2D | null = null;
  private previewScratchCanvas: HTMLCanvasElement | null = null;
  private previewScratchCtx: CanvasRenderingContext2D | null = null;
  private ripples: RippleEffect[] = [];
  private cachedCanvasRect: CamOps.CachedCanvasRect | null = null;
  private readonly dirtyTracker = new DirtyRectTracker();
  private readonly activeStrokeUndo = new Map<number, ActiveStrokeUndoSession>();
  private rotationOrigin: RotExp.RotationOriginSnapshot | null = null;
  private rotationModifiedUndoPending = false;
  private pendingReplaceAllTiles = false;
  private pendingPrependCommands: T.StudioCommand[] = [];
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
    this.initialWidth = dims.width;
    this.initialHeight = dims.height;
    this.resizeArtboard(dims.width, dims.height, 'play');
  }

  getZoom = () => this.zoom;
  getPan = () => ({ x: this.panX, y: this.panY });
  getFillZoom = (railSlotPx = 0) => CamOps.getCoverFillZoomOp(this.getCamHost(), railSlotPx);
  getSheetClientRect = () => CamOps.getSheetClientRectOp(this.getCamHost());
  getInitialSnapshot = () => ({
    width: this.initialWidth,
    height: this.initialHeight,
    paperId: this.initialPaper,
    coloringSheetId: this.initialColoringPageId,
    coloringLayout: this.initialColoringLayout ?? undefined,
  });
  getDimensions = () => ({ width: this.logicalWidth, height: this.logicalHeight });
  getActivePaper = (): T.PaperId => this.activePaper;
  getActiveColoringPageId = () => this.coloring.getActivePageId();
  getColoringPlacementLayout = () => this.coloring.getPlacementLayout();
  getStayInsideLines = () => this.coloring.isStayInsideLinesEnabled();
  setStayInsideLines = (enabled: boolean) => this.coloring.setStayInsideLines(enabled);
  getColoringRegionAt = (x: number, y: number) => this.coloring.getRegionAt(x, y);
  getSymmetryMode = (): T.SymmetryMode => this.symmetryMode;
  getSymmetryGuideOpacity = (): number => this.symmetryGuideFade.getOpacity();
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
  setSeed = (seed: number) => (this.baseSeed = seed >>> 0);
  invalidateCachedRect = () => (this.cachedCanvasRect = null);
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
    this.history
      .getActiveCommands()
      .some((c) => c.kind !== 'set_paper' && c.kind !== 'set_coloring' && c.kind !== 'remap_artboard');
  getLayerMetaSnapshots = (): T.LayerMetaSnapshot[] =>
    this.layers.map((_, i) => ({
      visible: this.layerVisible[i] ?? true,
      opacity: this.layerOpacity[i] ?? 1,
      blendMode: this.layerBlendMode[i] ?? 'normal',
    }));
  consumeLastMutationDelta = (): StackTileMutationDelta => {
    const out = this.lastMutationDelta;
    this.lastMutationDelta = { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: 0 };
    if (this.pendingReplaceAllTiles) {
      out.replaceAllTiles = true;
      this.pendingReplaceAllTiles = false;
    }
    if (this.pendingPrependCommands.length > 0) out.prependCommands = this.pendingPrependCommands.splice(0);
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
  captureSceneSnapshot = (): UndoSceneSnapshot => this.getMutationCtx(false).captureSceneSnapshot();
  private recordSceneOnlyUndo(beforeScene: UndoSceneSnapshot, commandCursorDelta = 1): void {
    StackUndo.recordSceneOnlyUndoWithCtx(this.getMutationCtx(), beforeScene, commandCursorDelta);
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
    if (mode === 'none') this.symmetryGuideFade.reset();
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
      const tile = CmdRun.resolvePatternTileCanvas(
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
    StackUndo.stackTransformStickerWithUndo(this.getMutationCtx(), this.selectedStickerId, cx, cy, options);

  deleteSelectedSticker = (tier: T.StudioTier): T.StudioCommand | null =>
    StackUndo.stackDeleteStickerWithUndo(this.getMutationCtx(), this.history, this.selectedStickerId, tier);

  registerCustomSticker = (asset: T.StickerAsset) => this.stickers.registerCustomAsset(asset);
  placeSticker = (...args: [string, T.StudioTier, number?, number?, T.StickerFinish?, number?]) =>
    StackUndo.stackPlaceStickerWithUndo(this.getMutationCtx(), ...args);

  setPaper(paperId: T.PaperId, recordCommand = true): void {
    if (recordCommand) this.commitRotationOriginIfNeeded();
    const beforeScene = recordCommand ? this.captureSceneSnapshot() : null;
    this.activePaper = paperId;
    if (recordCommand) {
      this.history.pushCommand({ kind: 'set_paper', id: this.history.allocateCommandId(), paperId }, 'play');
      if (beforeScene) this.recordSceneOnlyUndo(beforeScene, 1);
    } else this.initialPaper = paperId;
    this.redraw();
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

  private getCamHost = () => HostBuild.buildCamHostFromState(this.getInternalState());

  getInternalState(): HostBuild.StackInternalState {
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
      symmetryGuideOpacity: this.symmetryGuideFade.getOpacity(),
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

  private getOpsHost = () => HostBuild.buildOpsHostFromState(this.getInternalState());
  private getRunnerHost = () => HostBuild.buildRunnerHostFromState(this.getInternalState());
  private buildCompositeBase = (guideOpacity = this.symmetryGuideFade.getOpacity()) =>
    HostBuild.buildCompositeBaseFromState({ ...this.getInternalState(), symmetryGuideOpacity: guideOpacity });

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
    remap?: Parameters<typeof CmdRun.ensureResizedPaintLayers>[7] & { scale?: number }
  ): void {
    if (this.activeStrokes.size > 0) return;
    if (!remap) {
      this.clearRotationOriginState();
      if (!preservePixels || !this.hasVisualMarks()) {
        this.initialWidth = width;
        this.initialHeight = height;
      }
    }
    this.cachedCanvasRect = null;
    this.logicalWidth = width;
    this.logicalHeight = height;
    this.releasePreviewScratch();
    HostBuild.performStackResizeArtboard(
      this.getInternalState(),
      width,
      height,
      tier,
      MAX_PAINT_LAYERS_BY_TIER,
      (c, keep = preservePixels, r = remap) => this.ensureLayerCount(c, keep, r),
      preservePixels,
      remap ? { ...remap, scale: remap.scale ?? 1 } : undefined
    );
    if (!preservePixels) {
      for (let i = 0; i < this.layerHasPixels.length; i++) this.layerHasPixels[i] = false;
    }
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
  }

  private clearRotationOriginState(): void {
    this.rotationOrigin = null;
    this.rotationModifiedUndoPending = false;
    this.pendingReplaceAllTiles = false;
  }

  private commitRotationOriginIfNeeded(): void {
    const hadOrigin = this.rotationOrigin !== null;
    const res = RotExp.commitRotationOriginOp({
      origin: this.rotationOrigin,
      pendingUndo: this.rotationModifiedUndoPending,
      history: this.history,
      tier: this.currentTier,
      pendingPrepend: this.pendingPrependCommands,
      clearTileUndoAndMarkBundle: () => {
        this.tileUndo.clear();
        this.restoredFromTileBundle = true;
      },
    });
    if (hadOrigin) this.pendingReplaceAllTiles = true;
    this.rotationOrigin = res.origin;
    this.rotationModifiedUndoPending = res.pendingUndo;
  }

  private getRotationHost(): RotExp.RotationSyncHost {
    return {
      state: this.getInternalState(),
      getRotationOrigin: () => this.rotationOrigin,
      setRotationOrigin: (snap, pendingUndo) => {
        this.rotationOrigin = snap;
        this.rotationModifiedUndoPending = pendingUndo;
      },
      resizeArtboardWithRemap: (w, h, t, keep, r) => this.resizeArtboard(w, h, t, keep, r),
      setZoomOne: () => this.setZoom(1, 0, 0),
      markReplaceAllTilesDelta: () => {
        this.lastMutationDelta = { dirtyPersistTiles: [], replaceAllTiles: true, commandCursorDelta: 0 };
      },
    };
  }

  syncRotatedArtboardForViewport(stageW: number, stageH: number, tier: T.StudioTier): boolean {
    return RotExp.syncRotatedArtboardOp(this.getRotationHost(), stageW, stageH, tier);
  }

  revertPendingRotationOrigin = (): boolean =>
    RotExp.revertPendingRotationOriginOp(this.getRotationHost(), this.currentTier);

  releaseTransientCaches = () =>
    HostBuild.performStackReleaseTransientCaches(
      this.getInternalState(),
      this.releasePreviewScratch,
      LayerOps.disposeAllTransientRenderCaches
    );

  private releasePreviewScratch = () => {
    this.previewScratchCanvas = null;
    this.previewScratchCtx = null;
    this.registry.releaseCanvas('l1-preview-scratch');
  };

  private getOrAllocPreviewScratch = () => {
    const s =
      this.previewScratchCanvas && this.previewScratchCtx
        ? { canvas: this.previewScratchCanvas, ctx: this.previewScratchCtx }
        : null;
    const alloc = LayerOps.ensureScratchSurface(this.registry, s, this.logicalWidth, this.logicalHeight);
    if (!alloc) return null;
    this.previewScratchCanvas = alloc.canvas;
    this.previewScratchCtx = alloc.ctx;
    return alloc;
  };

  syncTier(tier: T.StudioTier): void {
    this.currentTier = tier;
    this.activeLayerIndex = HostBuild.performStackSyncTier(
      this.getInternalState(),
      tier,
      MAX_PAINT_LAYERS_BY_TIER[tier],
      SYMMETRY_MODES_BY_TIER[tier],
      (c) => this.ensureLayerCount(c),
      () => {
        this.symmetryMode = 'none';
        this.symmetryGuideFade.reset();
        this.wetPool.setSymmetryWarmReserve(false);
      },
      CmdRun.resolveActiveLayerForTier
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
    if (recordCommand) this.commitRotationOriginIfNeeded();
    return HostBuild.performStackSetLayerStyle(
      this.getInternalState(),
      index,
      style,
      recordCommand,
      (before) => this.recordSceneOnlyUndo(before, 1),
      () => this.captureSceneSnapshot(),
      LayerOps.executeSetLayerStyleOp,
      () => {
        this.dirtyTracker.markFullDirty();
        this.renderImmediate();
      }
    );
  }

  toggleLayerVisibility(index: number): T.SetLayerStyleCommand | null {
    if (index < 0 || index >= this.layers.length) return null;
    return this.setLayerStyle(index, { visible: !this.layerVisible[index] }, true);
  }

  reorderLayer = (fromIndex: number, toIndex: number): T.ReorderLayerCommand | null =>
    StackUndo.stackReorderLayerWithUndo(this.getMutationCtx(), fromIndex, toIndex);

  setLineArtVisible(visible: boolean): void {
    this.lineArtVisible = visible;
    this.dirtyTracker.markFullDirty();
    this.renderImmediate();
  }

  extractDrawingColoringLines = () => HostBuild.extractStackColoringLinesOp(this.getInternalState());

  registerCustomColoringAsset = (asset: T.StickerAsset) => this.coloring.registerCustomAsset(asset);
  flushProceduralColoringCache = () => this.coloring.flushPendingProceduralCache();
  sampleDisplayColorAt = (x: number, y: number): string | null =>
    HostBuild.sampleStackDisplayColorOp(this.getInternalState(), x, y);

  captureSnapshotBuffers = () => LayerOps.captureCleanSnapshotBuffersOp(this.buildCompositeBase());

  renderCleanForExport = (): HTMLCanvasElement => HostBuild.renderStackCleanExportOp(this.getInternalState());

  async setInitialColoringPage(pageId: string | null, tier: T.StudioTier): Promise<void> {
    this.initialColoringPageId = pageId;
    this.lineArtVisible = true;
    await this.loadColoringPage(pageId, tier, false);
    const pl = this.coloring.getPlacementLayout();
    this.initialColoringLayout = pl ? { ...pl } : null;
  }

  private ensureLayerCount(
    count: number,
    preservePixels = true,
    remap?: Parameters<typeof CmdRun.ensureResizedPaintLayers>[7]
  ): void {
    CmdRun.ensureResizedPaintLayers(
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
    if (recordCommand) this.commitRotationOriginIfNeeded();
    else this.clearRotationOriginState();
    await HostBuild.performStackLoadColoringPage({
      pageId,
      tier,
      recordCommand,
      opsHost: this.getOpsHost(),
      resizeArtboard: (w, h, t) => this.resizeArtboard(w, h, t),
      setLineArtVisible: (v) => (this.lineArtVisible = v),
      captureScene: () => this.captureSceneSnapshot(),
      recordSceneUndo: (b) => this.recordSceneOnlyUndo(b, 1),
      loadOp: stackLoadColoringPageOp,
      markAndRender: () => this.redraw(true),
    });
  }

  clientToLogical = (clientX: number, clientY: number) =>
    CamOps.clientToLogicalWithCameraOp(this.getCamHost(), clientX, clientY);

  private getMutationCtx = (commitRotation = true): StackUndo.StackMutationCtx => {
    if (commitRotation) this.commitRotationOriginIfNeeded();
    return StackUndo.buildStackMutationCtxOp(this.getInternalState(), {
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
  };

  applyBucketFill = (
    x: number,
    y: number,
    color: string,
    tier: T.StudioTier,
    glitter = false,
    forcedPatternId?: string | null
  ): T.FillCommand | T.PatternFillCommand | null =>
    StackUndo.stackBucketFillWithUndo(this.getMutationCtx(), x, y, color, tier, glitter, forcedPatternId);

  placeShape = (...args: StackUndo.PlaceShapeArgs): T.ShapeCommand =>
    StackUndo.stackPlaceShapeWithUndo(this.getMutationCtx(), args);

  beginShapeTrail = () => {
    this.shapeTrailSession = CraftUndo.stackBeginShapeTrail(this.getMutationCtx());
  };

  stampShapeTrailItem = (...args: StackUndo.PlaceShapeArgs): T.ShapeCommand | null => {
    if (!this.shapeTrailSession) this.beginShapeTrail();
    return this.shapeTrailSession
      ? CraftUndo.stackStampShapeTrailItem(this.getMutationCtx(), this.shapeTrailSession, args)
      : null;
  };

  endShapeTrail = (tier: T.StudioTier): T.ShapeCommand[] => {
    const sess = this.shapeTrailSession;
    this.shapeTrailSession = null;
    return sess ? CraftUndo.stackEndShapeTrail(this.getMutationCtx(), sess, tier) : [];
  };

  stampFoldCutout = (
    ...args: [T.FoldMode, string, readonly T.FoldCutOp[], T.StudioTier, number?]
  ): T.StampCutoutCommand => StackUndo.stackStampCutoutWithUndo(this.getMutationCtx(), args);

  private finishPixelMutation(layerIndex: number): void {
    if (layerIndex >= 0 && layerIndex < this.layerHasPixels.length) this.layerHasPixels[layerIndex] = true;
    this.redraw(true);
  }

  beginStroke = (
    ...args: [number, number, T.BrushToolId, T.RainbowSubMode, string, number, number, T.QuantizedPoint]
  ) => StackUndo.stackBeginStrokeWithUndo(this.getMutationCtx(false), ...args);

  extendStroke = (pointerId: number, newPoints: readonly T.QuantizedPoint[]) =>
    StackUndo.stackExtendStrokeWithUndo(this.getMutationCtx(false), pointerId, newPoints);

  endStroke = (pointerId: number, tier: T.StudioTier): T.StudioCommand | null => {
    if (this.activeStrokes.has(pointerId)) this.commitRotationOriginIfNeeded();
    return StackUndo.stackEndStrokeWithUndo(this.getMutationCtx(false), pointerId, tier);
  };

  cancelStroke = (pointerId: number) =>
    StackUndo.stackCancelStrokeWithUndo(this.getMutationCtx(false), pointerId);
  clearActiveLayer = (tier: T.StudioTier): T.StudioCommand =>
    StackUndo.stackClearActiveWithUndo(this.getMutationCtx(), tier);
  clearAllLayersAndStickers = (tier: T.StudioTier): T.StudioCommand[] =>
    StackUndo.stackClearAllWithUndo(this.getMutationCtx(), tier);
  undo = (): boolean =>
    RotExp.restoreAndRunHistoryOp(
      this.getRotationHost(),
      this.displayViewport.width,
      this.displayViewport.height,
      this.currentTier,
      () =>
        StackUndo.stackPerformUndoWithFallback(
          this.getMutationCtx(false),
          this.getRunnerHost(),
          this.history,
          !this.restoredFromTileBundle
        )
    );
  redo = (): boolean =>
    RotExp.restoreAndRunHistoryOp(
      this.getRotationHost(),
      this.displayViewport.width,
      this.displayViewport.height,
      this.currentTier,
      () =>
        StackUndo.stackPerformRedoWithFallback(
          this.getMutationCtx(false),
          this.getRunnerHost(),
          this.history,
          (cmd) => this.executeCommand(cmd),
          !this.restoredFromTileBundle
        )
    );

  resetBlankArtboard(tier: T.StudioTier): void {
    this.clearRotationOriginState();
    this.pendingPrependCommands.length = 0;
    this.initialWidth = this.logicalWidth;
    this.initialHeight = this.logicalHeight;
    this.initialColoringLayout = null;
    this.symmetryMode = 'none';
    this.symmetryGuideFade.reset();
    this.wetPool.setSymmetryWarmReserve(false);
    this.transientShapePreview = null;
    this.shapeTrailSession = null;
    this.activePatternId = null;
    this.restoredFromTileBundle = false;
    StackUndo.stackPerformResetBlankWithCtx(this.getMutationCtx(false), this.getInternalState(), tier);
  }

  restoreFromTileBundle(
    meta: T.StoredArtworkMeta,
    tiles: readonly T.StoredTileRecord[],
    tier: T.StudioTier
  ): Promise<void> {
    this.clearRotationOriginState();
    this.pendingPrependCommands.length = 0;
    this.initialWidth = meta.initialWidth ?? meta.width;
    this.initialHeight = meta.initialHeight ?? meta.height;
    this.initialColoringLayout = meta.initialColoringLayout ?? meta.coloringLayout ?? null;
    this.symmetryGuideFade.reset();
    this.restoredFromTileBundle = true;
    return StackUndo.stackRestoreTileBundleWithCtx(this.getMutationCtx(false), meta, tiles, tier);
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
    for (const cmd of commands) StackUndo.markCommandLayerHasPixels(this.layerHasPixels, cmd);
    this.renderImmediate();
  }

  executeCommand = (cmd: T.StudioCommand) => {
    CmdRun.executeStudioCommand(this.getRunnerHost(), cmd);
    StackUndo.markCommandLayerHasPixels(this.layerHasPixels, cmd);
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
  flushRenderIfDirty = () => {
    if (this.dirty) this.renderImmediate();
  };
  renderImmediate(includeTransientOverlays = true): void {
    this.dirty = false;
    const keepAnimating = CamOps.renderStackFrameOp({
      camHost: this.getCamHost(),
      buildBase: (opacity) => this.buildCompositeBase(opacity),
      includeTransientOverlays,
      dirtyTracker: this.dirtyTracker,
      activeStrokes: this.activeStrokes,
      symmetryMode: this.symmetryMode,
      rippleCount: this.ripples.length,
      symmetryGuideFade: this.symmetryGuideFade,
    });
    if (keepAnimating) this.markDirty();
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
