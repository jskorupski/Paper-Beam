import { CommandHistory } from '../core/command-log';
import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT, WET_TILE_SIZE } from '../core/constants';
import type * as T from '../core/types';
import * as CamOps from './camera-viewport-ops';
import { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { type ColoringCacheStore, ColoringLayerController } from './coloring-layer-controller';
import * as CmdRun from './command-runner';
import * as LayerOps from './layer-ops';
import * as RotExp from './rotation-expansion';
import type { StackCommandOpsHost } from './stack-command-ops';
import * as CraftUndo from './stack-craft-undo';
import { DirtyRectTracker } from './stack-dirty-rect';
import * as HostBuild from './stack-host-builders';
import * as StackLife from './stack-lifecycle-ops';
import * as StackRot from './stack-rotation-ops';
import type { ActiveStrokeUndoSession, StackTileMutationDelta } from './stack-tile-ops';
import type { RippleEffect } from './stack-types';
import * as StackUndo from './stack-undo-wrappers';
import { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-dab-stepper';
import { SymmetryGuideFadeController } from './symmetry-guide-fade';
import { captureAllPersistTiles } from './tile-store';
import { TileUndoManager, type UndoSceneSnapshot } from './tile-undo';
import { trimWatercolorTailTilePool } from './watercolor-compositor';
import { WetTilePool } from './wet-tile-pool';

/**
 * Coordinates L0 (Paper), L1 (Paint Layers 1..3), L2 (Coloring Line-Art + RegionIdMap),
 * L3 Stickers, Pattern Fills, per-stroke WetTilePool Stay-Inside-Lines clipping, and RLE Undo/Redo.
 */
export class CanvasStack {
  readonly registry = new CanvasSurfaceRegistry();
  readonly wetPool = new WetTilePool(
    () => this.registry.getOwnBytes() + this.stickers.getBackingStoreBytes(),
    () => this.onMemoryPressure()
  );
  readonly history = new CommandHistory();

  private displayCanvas: HTMLCanvasElement;
  protected displayCtx: CanvasRenderingContext2D;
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
  protected displayViewport: CamOps.DisplayViewportSize = { width: 0, height: 0 };
  private activeStrokes = new Map<number, ActiveStrokeState>();
  private dirty = true;
  private rafId = 0;
  #symmetryHoldTimer = 0;
  #suppressRaf = false;
  protected baseSeed = 1337;
  private zoom = 1;
  private panX = 0;
  private panY = 0;

  readonly coloring = new ColoringLayerController();
  readonly stickers = new StickerLayerManager();
  readonly customPatternTiles = new Map<string, HTMLCanvasElement>();
  readonly customPatternAssets = new Map<string, T.PatternAsset>();
  readonly tileUndo = new TileUndoManager();
  private symmetryMode: T.SymmetryMode = 'none';
  private symmetryGuideFade = new SymmetryGuideFadeController();
  private currentTier: T.StudioTier = 'play';
  private selectedStickerId: string | null = null;
  private activePatternId: string | null = null;
  private restoredFromTileBundle = false;
  getStageInnerSize?: () => { width: number; height: number } | null;
  protected transientShapePreview: T.ShapeCommand | null = null;
  private readonly shapeTrailSlot: CraftUndo.ShapeTrailSlot = { session: null };
  protected previewClipTile: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null };
  #previewScratch: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null = null;
  protected ripples: RippleEffect[] = [];
  private lastFreehandFillAt = 0;
  private cachedCanvasRect: CamOps.CachedCanvasRect | null = null;
  protected internalStateCache: HostBuild.StackInternalState | null = null;
  #camHostCache: CamOps.ViewportCameraHost | null = null;
  #opsHostCache: StackCommandOpsHost | null = null;
  protected mutationCtxCache: StackUndo.StackMutationCtx | null = null;
  private readonly dirtyTracker = new DirtyRectTracker();
  private readonly activeStrokeUndo = new Map<number, ActiveStrokeUndoSession>();
  private readonly rotState = HostBuild.createRotationStateStoreOp();
  private readonly l1Hibernation: StackRot.L1HibernationSlot = { state: null };
  private lastMutationDelta = HostBuild.createEmptyMutationDeltaOp();

  constructor(
    displayCanvas: HTMLCanvasElement,
    initialSizeOrPortrait: boolean | { width: number; height: number } = false
  ) {
    this.displayCanvas = displayCanvas;
    const ctx = displayCanvas.getContext('2d', { alpha: false, desynchronized: false });
    if (!ctx) throw new Error('Failed to acquire 2D context on #studio-canvas');
    this.displayCtx = ctx;
    this.registry.setExternalBytesProvider(
      () => this.wetPool.getBackingStoreBytes() + this.stickers.getBackingStoreBytes()
    );
    const clipCanvas = this.registry.allocateCanvas('l4-clip-preview', WET_TILE_SIZE, WET_TILE_SIZE);
    this.previewClipTile = { canvas: clipCanvas, ctx: clipCanvas.getContext('2d') };
    this.coloring.setOnCrispRefresh(() => this.redraw(true));
    this.coloring.setHasActiveStrokes(() => this.activeStrokes.size > 0);
    const dims = HostBuild.resolveInitialArtboardDimsOp(initialSizeOrPortrait);
    [this.initialWidth, this.initialHeight] = [dims.width, dims.height];
    this.resizeArtboard(dims.width, dims.height, 'play');
  }
  #asRuntime = (): StackLife.CanvasStackRuntime => this as unknown as StackLife.CanvasStackRuntime;
  getZoom = () => this.zoom;
  getPan = () => ({ x: this.panX, y: this.panY });
  getDisplayCanvas = () => this.displayCanvas;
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
  getLayerHasPixels = (): readonly boolean[] => this.layerHasPixels.slice(0, this.layers.length);
  getLayerCanvases = (): readonly HTMLCanvasElement[] => this.layers;
  isLineArtVisible = () => this.lineArtVisible;
  getActiveStrokeCount = () => this.activeStrokes.size;
  getActiveRippleCount = () => this.ripples.length;
  hasPendingRotationOrigin = () => this.rotState.origin !== null;
  getPersistSnapshotSource = () => RotExp.buildOriginPersistSourceOp(this.rotState.origin);
  clearCustomAssets = () =>
    HostBuild.clearStackCustomAssetsOp(this.getInternalState(), () => {
      this.activePatternId = null;
    });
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
  hasVisualMarks = () => HostBuild.stackHasVisualMarksOp(this.getInternalState());
  hasActiveLayerPixels = () => Boolean(this.layerHasPixels[this.activeLayerIndex]);
  getLayerMetaSnapshots = (): T.LayerMetaSnapshot[] =>
    HostBuild.getStackLayerMetaSnapshotsOp(this.getInternalState(false));
  consumeLastMutationDelta = (): StackTileMutationDelta => {
    const out = this.lastMutationDelta;
    this.lastMutationDelta = HostBuild.createEmptyMutationDeltaOp();
    return RotExp.mergeRotationDeltaOp(this.rotState, out);
  };
  captureAllPersistTiles = (id: string) => {
    this.wakeL1FromReplay();
    return captureAllPersistTiles(
      this.layers,
      id,
      this.logicalWidth,
      this.logicalHeight,
      this.layerHasPixels
    );
  };
  captureSceneSnapshot = (): UndoSceneSnapshot => this.getMutationCtx(false).captureSceneSnapshot();
  private recordSceneOnlyUndo = (before: UndoSceneSnapshot, delta = 1, isSetPaper = false) =>
    StackUndo.recordSceneOnlyUndoWithCtx(this.getMutationCtx(), before, delta, isSetPaper);
  getTotalBackingStoreBytes = () => this.registry.getTotalBytes();
  onMemoryPressure = (): number => {
    const evicted = HostBuild.evictStackUnpinnedRegionMasksOp(
      this.activeStrokes,
      this.coloring,
      this.registry
    );
    if (this.activeStrokes.size === 0) {
      LayerOps.disposeAllTransientRenderCaches(this.registry);
    } else {
      trimWatercolorTailTilePool();
    }
    return evicted;
  };
  scheduleSymmetryHoldWake = (delayMs: number): void => {
    this.cancelSymmetryHoldWake();
    const waitMs = Math.max(1, Math.ceil(delayMs));
    this.#symmetryHoldTimer = globalThis.setTimeout(() => {
      this.#symmetryHoldTimer = 0;
      this.markDirty();
    }, waitMs) as unknown as number;
  };
  cancelSymmetryHoldWake = (): void => {
    if (this.#symmetryHoldTimer !== 0) {
      globalThis.clearTimeout(this.#symmetryHoldTimer);
      this.#symmetryHoldTimer = 0;
    }
  };

  redraw = (immediate = false) => {
    this.dirtyTracker.markFullDirty();
    if (immediate) this.renderImmediate();
    else this.markDirty();
  };
  setSymmetryMode(mode: T.SymmetryMode): void {
    this.symmetryMode = mode;
    if (mode === 'none') {
      this.cancelSymmetryHoldWake();
      this.symmetryGuideFade.reset();
    }
    this.wetPool.setSymmetryWarmReserve(mode !== 'none');
    this.redraw(true);
  }
  setTransientShapePreview = (cmd: T.ShapeCommand | null) => {
    this.transientShapePreview = cmd;
    this.redraw();
  };
  registerCustomPattern = (asset: T.PatternAsset) => this.customPatternAssets.set(asset.id, asset);
  setActivePattern(patternId: string | null, customAsset?: T.PatternAsset): void {
    this.activePatternId = patternId;
    if (patternId && customAsset) {
      this.customPatternAssets.set(patternId, customAsset);
      HostBuild.registerCustomPatternTileOp(this.customPatternTiles, patternId, customAsset);
    }
    this.redraw();
  }
  selectSticker = (instanceId: string | null) => {
    this.selectedStickerId = instanceId;
    this.redraw();
  };
  selectStickerAt(x: number, y: number): string | null {
    const hit = this.stickers.hitTest(x, y);
    this.selectedStickerId = hit ? hit.instanceId : null;
    this.redraw(true);
    return this.selectedStickerId;
  }

  transformSelectedSticker = (
    cx: number,
    cy: number,
    options?: Parameters<typeof CraftUndo.stackTransformStickerWithUndo>[4]
  ): T.StudioCommand | null =>
    CraftUndo.stackTransformStickerWithUndo(
      this.getMutationCtx(Boolean(options?.recordCommand)),
      this.selectedStickerId,
      cx,
      cy,
      options
    );
  deleteSelectedSticker = (tier: T.StudioTier): T.StudioCommand | null =>
    this.selectedStickerId
      ? CraftUndo.stackDeleteStickerWithUndo(
          this.getMutationCtx(),
          this.history,
          this.selectedStickerId,
          tier
        )
      : null;
  registerCustomSticker = (asset: T.StickerAsset) => this.stickers.registerCustomAsset(asset);
  placeSticker = (...args: [string, T.StudioTier, number?, number?, T.StickerFinish?, number?]) =>
    CraftUndo.stackPlaceStickerWithUndo(this.getMutationCtx(), ...args);

  setPaper = (paperId: T.PaperId, recordCommand = true) =>
    StackLife.setCanvasStackPaperOp(this.#asRuntime(), paperId, recordCommand);

  protected getOrMeasureCanvasRect = () => {
    const res = HostBuild.measureStackCanvasRectOp(this.displayCanvas, this.cachedCanvasRect);
    this.cachedCanvasRect = res.cached;
    return res.rect;
  };
  private ensureDisplayBackingSynced = () => {
    if (this.cachedCanvasRect && this.cachedCanvasRect.width > 0) return false;
    const res = HostBuild.syncStackDisplayBackingOp(this.getInternalState(false), this.dirtyTracker);
    if (res.rect) this.cachedCanvasRect = res.rect;
    if (res.resized) [this.panX, this.panY] = [res.panX, res.panY];
    return res.resized;
  };
  private getCamHost = () =>
    (this.#camHostCache = HostBuild.buildCamHostFromState(this.getInternalState(), this.#camHostCache));
  protected getOpsHost = () =>
    (this.#opsHostCache = HostBuild.buildOpsHostFromState(this.getInternalState(false), this.#opsHostCache));
  private getRunnerHost = () => HostBuild.buildRunnerHostFromState(this.getInternalState(false));
  #buildCompositeBase = (guideOpacity = this.symmetryGuideFade.getOpacity()) => {
    const s = this.getInternalState();
    s.symmetryGuideOpacity = guideOpacity;
    return HostBuild.buildCompositeBaseFromState(s);
  };

  getInternalState(measureRect = true): HostBuild.StackInternalState {
    return StackLife.resolveCanvasStackInternalStateOp(this.#asRuntime(), measureRect);
  }

  setZoom(zoom: number, panX = 0, panY = 0): void {
    const clampedZoom = Math.max(1, Math.min(4, zoom));
    const cam = CamOps.getCameraTransformOp(this.getCamHost(), clampedZoom, panX, panY);
    [this.zoom, this.panX, this.panY] = [clampedZoom, cam.panX, cam.panY];
    this.dirtyTracker.markFullDirty();
    this.markDirty();
    this.onCameraChange?.();
  }

  syncDisplayViewportSize(
    cssWidth: number,
    cssHeight: number,
    dpr = 1,
    measuredRect?: CamOps.CachedCanvasRect
  ): boolean {
    this.cachedCanvasRect = measuredRect ?? null;
    if (CamOps.syncViewportCanvasBackingOp(this.getCamHost(), cssWidth, cssHeight, dpr)) {
      this.dirtyTracker.markFullDirty();
      this.setZoom(this.zoom, this.panX, this.panY);
      this.renderImmediate();
      return true;
    }
    return false;
  }

  setArtboardOrientation(orientation: 'portrait' | 'landscape', tier: T.StudioTier): void {
    const dims = orientation === 'portrait' ? ARTBOARD_PORTRAIT : ARTBOARD_LANDSCAPE;
    if (this.logicalWidth !== dims.width || this.logicalHeight !== dims.height)
      this.resizeArtboard(dims.width, dims.height, tier);
  }

  /** Resizes L1/L2/L3 to logical dimensions, preserving or remapping pixels safely. */
  resizeArtboard(
    w: number,
    h: number,
    tier: T.StudioTier,
    keep = true,
    remap?: Parameters<typeof CmdRun.ensureResizedPaintLayers>[7] & { scale?: number },
    keepInit = false,
    skipDraw = false,
    preserveUndo = false
  ): void {
    StackLife.resizeCanvasStackArtboardOp(
      this.#asRuntime(),
      w,
      h,
      tier,
      keep,
      remap,
      keepInit,
      skipDraw,
      preserveUndo
    );
  }

  protected clearRotationOriginState = () => StackRot.clearRotationStateStore(this.rotState);
  private commitRotationOriginIfNeeded = (sceneOverride?: UndoSceneSnapshot) =>
    StackLife.commitCanvasStackRotationOp(this.#asRuntime(), sceneOverride);
  private getRotationHost = (): RotExp.RotationSyncHost =>
    StackLife.buildCanvasStackRotationHostOp(this.#asRuntime());
  syncRotatedArtboardForViewport = (sw: number, sh: number, t: T.StudioTier) =>
    RotExp.syncRotatedArtboardOp(this.getRotationHost(), sw, sh, t);
  syncSameOrientationFreehandForViewport = (sw: number, sh: number, t: T.StudioTier) =>
    RotExp.syncViewportArtboardFitOp(this.getRotationHost(), sw, sh, t);
  revertPendingRotationOrigin = (skipRedraw = false) =>
    RotExp.revertPendingRotationOriginOp(this.getRotationHost(), this.currentTier, skipRedraw);
  hibernateL1ForReplay = () =>
    StackRot.performStackHibernateSlotOp(
      this.l1Hibernation,
      this.getInternalState(false),
      this.releaseTransientCaches
    );
  wakeL1FromReplay = () =>
    StackRot.performStackWakeSlotOp(
      this.l1Hibernation,
      this.getInternalState(false),
      (c, p) => this.ensureLayerCount(c, p),
      () => this.redraw(true)
    );
  releaseTransientCaches = () =>
    HostBuild.performStackReleaseTransientCaches(this.getInternalState(), this.releasePreviewScratch);
  private releasePreviewScratch = () => {
    this.#previewScratch = null;
    this.registry.releaseCanvas('l1-preview-scratch');
  };
  protected getOrAllocPreviewScratch = () => {
    const alloc = LayerOps.ensureScratchSurface(
      this.registry,
      this.#previewScratch,
      this.logicalWidth,
      this.logicalHeight,
      this.onMemoryPressure
    );
    if (alloc) this.#previewScratch = alloc;
    return alloc;
  };

  syncTier(tier: T.StudioTier): void {
    this.currentTier = tier;
    if (tier === 'play') this.activePatternId = null;
    if (tier !== 'studio') this.setLineArtVisibleFlag(true);
    this.activeLayerIndex = HostBuild.performStackSyncTier(
      this.getInternalState(),
      tier,
      (c) => this.ensureLayerCount(c),
      () => {
        this.symmetryMode = 'none';
        this.cancelSymmetryHoldWake();
        this.symmetryGuideFade.reset();
        this.wetPool.setSymmetryWarmReserve(false);
      }
    );
    this.redraw();
  }

  setActiveLayer(index: number): void {
    if (index < 0 || index >= this.layers.length) return;
    this.activeLayerIndex = index;
    this.redraw();
  }
  applyRestoredActiveLayer(tier: T.StudioTier): void {
    this.activeLayerIndex = CmdRun.resolveRestoredActiveLayer(
      tier,
      this.layers.length,
      this.layerVisible,
      this.layerHasPixels
    );
    this.syncTier(tier);
  }
  setLayerStyle(
    index: number,
    style: { opacity?: number; blendMode?: T.LayerBlendMode; visible?: boolean },
    recordCommand = true
  ): T.SetLayerStyleCommand | null {
    return HostBuild.performStackSetLayerStyle(
      this.getInternalState(),
      index,
      style,
      recordCommand,
      (before) => this.recordSceneOnlyUndo(before, 1),
      this.captureSceneSnapshot,
      () => this.redraw(true),
      (idx) => (this.activeLayerIndex = idx),
      recordCommand ? (before) => this.commitRotationOriginIfNeeded(before ?? undefined) : undefined
    );
  }
  toggleLayerVisibility = (index: number): T.SetLayerStyleCommand | null =>
    index >= 0 && index < this.layers.length
      ? this.setLayerStyle(index, { visible: !this.layerVisible[index] }, true)
      : null;
  reorderLayer = (from: number, to: number): T.ReorderLayerCommand | null =>
    from !== to && from >= 0 && from < this.layers.length && to >= 0 && to < this.layers.length
      ? StackUndo.stackReorderLayerWithUndo(this.getMutationCtx(), from, to)
      : null;
  private setLineArtVisibleFlag = (v: boolean) => {
    this.lineArtVisible = v;
    this.coloring.setLineArtVisible(v);
  };
  setLineArtVisible = (visible: boolean) => {
    this.setLineArtVisibleFlag(visible);
    this.redraw(true);
  };
  extractDrawingColoringLines = () => HostBuild.extractStackColoringLinesOp(this.getInternalState());
  registerCustomColoringAsset = (asset: T.StickerAsset) => this.coloring.registerCustomAsset(asset);
  flushProceduralColoringCache = () => this.coloring.flushPendingProceduralCache();
  sampleDisplayColorAt = (x: number, y: number): string | null =>
    HostBuild.sampleStackDisplayColorOp(this.getInternalState(), x, y);
  captureSnapshotBuffers = () => {
    this.wakeL1FromReplay();
    return LayerOps.captureCleanSnapshotBuffersOp(this.#buildCompositeBase());
  };
  renderCleanForExport = (): HTMLCanvasElement => {
    this.wakeL1FromReplay();
    return HostBuild.renderStackCleanExportOp(this.getInternalState());
  };
  setInitialColoringPage = (
    pageId: string | null,
    tier: T.StudioTier,
    placement?: T.ColoringPlacementLayout
  ): Promise<void> => StackLife.setCanvasStackInitialColoringOp(this.#asRuntime(), pageId, tier, placement);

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
  loadColoringPage = (
    pageId: string | null,
    tier: T.StudioTier,
    recordCommand = true,
    placement?: T.ColoringPlacementLayout
  ): Promise<void> =>
    StackLife.loadCanvasStackColoringOp(this.#asRuntime(), pageId, tier, recordCommand, placement);

  clientToLogical = (clientX: number, clientY: number) => {
    if (this.ensureDisplayBackingSynced()) this.markDirty();
    return CamOps.clientToLogicalWithCameraOp(this.getCamHost(), clientX, clientY);
  };

  private getMutationCtx = (commitRotation = true): StackUndo.StackMutationCtx =>
    StackLife.resolveCanvasStackMutationCtxOp(this.#asRuntime(), commitRotation);

  applyBucketFill = (...args: [number, number, string, T.StudioTier, boolean?, (string | null)?]) =>
    CraftUndo.stackBucketFillWithCooldown({
      getCtx: () => this.getMutationCtx(false),
      activePageId: this.coloring.getActivePageId(),
      lastFreehandFillAt: this.lastFreehandFillAt,
      setLastFreehandFillAt: (ts) => (this.lastFreehandFillAt = ts),
      commitRotation: this.commitRotationOriginIfNeeded,
      args,
    });
  placeShape = (...args: CraftUndo.PlaceShapeArgs) =>
    CraftUndo.stackPlaceShapeWithUndo(this.getMutationCtx(), args);
  beginShapeTrail = () => CraftUndo.beginShapeTrailSlotOp(this.shapeTrailSlot, this.getMutationCtx(false));
  stampShapeTrailItem = (...args: CraftUndo.PlaceShapeArgs) =>
    CraftUndo.stampShapeTrailSlotOp(this.shapeTrailSlot, this.getMutationCtx(false), args);
  endShapeTrail = (tier: T.StudioTier) =>
    CraftUndo.endShapeTrailSlotOp(
      this.shapeTrailSlot,
      this.getMutationCtx(false),
      tier,
      this.rotState.origin !== null,
      this.commitRotationOriginIfNeeded
    );
  cancelShapeTrail = () => CraftUndo.cancelShapeTrailSlotOp(this.shapeTrailSlot, this.getMutationCtx(false));
  stampFoldCutout = (...args: [T.FoldMode, string, readonly T.FoldCutOp[], T.StudioTier, number?]) =>
    CraftUndo.stackStampCutoutWithUndo(this.getMutationCtx(), args);
  protected finishPixelMutation(layerIndex: number, markPixels = true): void {
    if (markPixels && layerIndex >= 0 && layerIndex < this.layerHasPixels.length)
      this.layerHasPixels[layerIndex] = true;
    this.redraw(true);
  }
  beginStroke = (...args: StackUndo.BeginStrokeArgs) =>
    StackUndo.stackBeginStrokeWithUndo(this.getMutationCtx(false), ...args);
  extendStroke = (pointerId: number, newPoints: readonly T.QuantizedPoint[]) =>
    StackUndo.stackExtendStrokeWithUndo(this.getMutationCtx(false), pointerId, newPoints);
  endStroke = (pointerId: number, tier: T.StudioTier) => {
    const st = this.activeStrokes.get(pointerId);
    if (st && !st.pendingNoSpillLock)
      this.commitRotationOriginIfNeeded(this.activeStrokeUndo.get(pointerId)?.beforeScene);
    return StackUndo.stackEndStrokeWithUndo(this.getMutationCtx(false), pointerId, tier);
  };
  cancelStroke = (pointerId: number) =>
    StackUndo.stackCancelStrokeWithUndo(this.getMutationCtx(false), pointerId);
  clearActiveLayer = (tier: T.StudioTier) => {
    if (this.shapeTrailSlot.session) this.cancelShapeTrail();
    return StackUndo.stackClearActiveWithUndo(this.getMutationCtx(), tier);
  };
  clearAllLayersAndStickers = (tier: T.StudioTier) => {
    if (this.shapeTrailSlot.session) this.cancelShapeTrail();
    return StackUndo.stackClearAllWithUndo(this.getMutationCtx(), tier);
  };
  resetInitialSnapshotToCurrent = () =>
    Object.assign(this, StackRot.captureInitialSnapshotFieldsOp(this.getInternalState(false)));
  undo = () => StackLife.runCanvasStackHistoryDirOp(this.#asRuntime(), 'undo');
  redo = () => StackLife.runCanvasStackHistoryDirOp(this.#asRuntime(), 'redo');
  resetBlankArtboard = (tier: T.StudioTier) => StackLife.resetCanvasStackBlankOp(this.#asRuntime(), tier);
  restoreFromTileBundle = (
    meta: T.StoredArtworkMeta,
    tiles: readonly T.StoredTileRecord[],
    tier: T.StudioTier,
    isCancelled?: () => boolean
  ): Promise<boolean> =>
    StackLife.restoreCanvasStackBundleOp(this.#asRuntime(), meta, tiles, tier, isCancelled);
  replayFromCommands = (
    commands: readonly T.StudioCommand[],
    tier: T.StudioTier,
    initialColoringPageId: string | null = null,
    initialColoringLayout?: T.ColoringPlacementLayout,
    isCancelled?: () => boolean
  ): Promise<boolean> =>
    StackLife.replayCanvasStackCommandsOp(
      this.#asRuntime(),
      commands,
      tier,
      initialColoringPageId,
      initialColoringLayout,
      isCancelled
    );
  executeCommand = (cmd: T.StudioCommand) => CmdRun.executeStudioCommand(this.getRunnerHost(), cmd);

  markDirty = () => {
    this.dirty = true;
    if (this.#suppressRaf || this.rafId !== 0) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      if (this.dirty) this.renderImmediate();
    });
  };
  runBatchedRender(fn: () => void): void {
    const prev = this.#suppressRaf;
    this.#suppressRaf = true;
    try {
      fn();
    } finally {
      this.#suppressRaf = prev;
    }
    if (!prev && this.dirty) this.renderImmediate();
  }
  flushRenderIfDirty = () => {
    if (this.dirty) this.renderImmediate();
  };
  renderImmediate = (includeTransientOverlays = true): void =>
    StackLife.renderCanvasStackImmediateOp(this.#asRuntime(), includeTransientOverlays);
  getPixelHash = (): string => {
    if (this.dirty) this.renderImmediate();
    return CamOps.computeDisplayPixelHashOp(this.getCamHost(), this.#buildCompositeBase());
  };
  readPixel = (x: number, y: number): [number, number, number, number] => {
    if (this.dirty) this.renderImmediate();
    return CamOps.readPixelWithCameraOp(this.getCamHost(), x, y);
  };
}
