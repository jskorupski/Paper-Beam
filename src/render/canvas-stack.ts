import { CommandHistory } from '../core/command-log';
import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT, WET_TILE_SIZE } from '../core/constants';
import type * as T from '../core/types';
import * as CamOps from './camera-viewport-ops';
import { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { type ColoringCacheStore, ColoringLayerController } from './coloring-layer-controller';
import * as CmdRun from './command-runner';
import type { RippleEffect } from './display-compositor';
import * as LayerOps from './layer-ops';
import * as RotExp from './rotation-expansion';
import type { StackCommandOpsHost } from './stack-command-ops';
import * as CraftUndo from './stack-craft-undo';
import { DirtyRectTracker } from './stack-dirty-rect';
import * as HostBuild from './stack-host-builders';
import * as StackRot from './stack-rotation-ops';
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
    () => this.registry.getOwnBytes() + this.stickers.getBackingStoreBytes(),
    () => this.evictUnpinnedRegionMasks()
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
  private rafId = 0;
  private suppressRaf = false;
  private baseSeed = 1337;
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
  private transientShapePreview: T.ShapeCommand | null = null;
  private readonly shapeTrailSlot: CraftUndo.ShapeTrailSlot = { session: null };
  private previewClipTile: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null };
  private previewScratch: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null = null;
  private ripples: RippleEffect[] = [];
  private lastFreehandFillAt = 0;
  private cachedCanvasRect: CamOps.CachedCanvasRect | null = null;
  private internalStateCache: HostBuild.StackInternalState | null = null;
  private camHostCache: CamOps.ViewportCameraHost | null = null;
  private opsHostCache: StackCommandOpsHost | null = null;
  private mutationCtxCache: StackUndo.StackMutationCtx | null = null;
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
  private evictUnpinnedRegionMasks = () =>
    HostBuild.evictStackUnpinnedRegionMasksOp(this.activeStrokes, this.coloring, this.registry);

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
    HostBuild.stackSetPaperOp({
      paperId,
      activePaper: this.activePaper,
      registry: this.registry,
      recordCommand,
      tileUndo: this.tileUndo,
      history: this.history,
      commitRotation: this.commitRotationOriginIfNeeded,
      setActivePaper: (p) => (this.activePaper = p),
      setInitialPaper: (p) => (this.initialPaper = p),
      setCoalesceDelta: () =>
        (this.lastMutationDelta = { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: -1 }),
      captureScene: this.captureSceneSnapshot,
      recordSceneUndo: (b) => this.recordSceneOnlyUndo(b, 1, true),
      redraw: this.redraw,
    });

  private getOrMeasureCanvasRect = () => {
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
    (this.camHostCache = HostBuild.buildCamHostFromState(this.getInternalState(), this.camHostCache));
  private getOpsHost = () =>
    (this.opsHostCache = HostBuild.buildOpsHostFromState(this.getInternalState(false), this.opsHostCache));
  private getRunnerHost = () => HostBuild.buildRunnerHostFromState(this.getInternalState(false));
  private buildCompositeBase = (guideOpacity = this.symmetryGuideFade.getOpacity()) => {
    const s = this.getInternalState();
    s.symmetryGuideOpacity = guideOpacity;
    return HostBuild.buildCompositeBaseFromState(s);
  };

  getInternalState(measureRect = true): HostBuild.StackInternalState {
    const s = StackRot.resolveStackInternalStateOp(
      this.internalStateCache,
      this as unknown as Parameters<typeof StackRot.resolveStackInternalStateOp>[1],
      {
        baseSeed: this.baseSeed,
        ripples: this.ripples,
        transientShapePreview: this.transientShapePreview,
        previewClipTileCtx: this.previewClipTile.ctx,
        previewClipTileCanvas: this.previewClipTile.canvas,
        symmetryGuideOpacity: this.symmetryGuideFade.getOpacity(),
        cachedCanvasRect: measureRect ? this.getOrMeasureCanvasRect() : this.cachedCanvasRect,
        getPreviewScratch: this.getOrAllocPreviewScratch,
        setActivePaper: (p) => (this.activePaper = p),
        clearSelectedSticker: () => (this.selectedStickerId = null),
        executeCommand: (cmd) => this.executeCommand(cmd),
        remapArtboard: (cmd) => this.resizeArtboard(cmd.width, cmd.height, this.currentTier, true, cmd),
        resetToInitialSize: (w, h) =>
          this.resizeArtboard(w, h, this.currentTier, false, undefined, true, true),
      }
    );
    this.internalStateCache = s;
    return s;
  }

  setZoom(zoom: number, panX = 0, panY = 0): void {
    const clampedZoom = Math.max(1, Math.min(4, zoom));
    const cam = CamOps.getCameraTransformOp(this.getCamHost(), clampedZoom, panX, panY);
    [this.zoom, this.panX, this.panY] = [clampedZoom, cam.panX, cam.panY];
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
    this.wakeL1FromReplay();
    if (this.activeStrokes.size > 0) return;
    if (!remap) {
      if (w !== this.logicalWidth || h !== this.logicalHeight) {
        if (this.shapeTrailSlot.session) this.cancelShapeTrail();
        if (!preserveUndo) this.tileUndo.clear();
      }
      this.clearRotationOriginState();
      if (!keepInit && (!keep || !this.hasVisualMarks())) [this.initialWidth, this.initialHeight] = [w, h];
    }
    this.cachedCanvasRect = null;
    [this.logicalWidth, this.logicalHeight] = [w, h];
    this.releasePreviewScratch();
    StackRot.performStackResizeArtboard(
      this.getInternalState(),
      w,
      h,
      tier,
      (c, p = keep, r = remap) => this.ensureLayerCount(c, p, r),
      keep,
      remap ? { ...remap, scale: remap.scale ?? 1 } : undefined
    );
    if (!keep) this.layerHasPixels.fill(false);
    if (!skipDraw) this.redraw(true);
  }

  private clearRotationOriginState = () => StackRot.clearRotationStateStore(this.rotState);
  private commitRotationOriginIfNeeded = (sceneOverride?: UndoSceneSnapshot) =>
    StackRot.commitStackRotationOp({
      store: this.rotState,
      state: this.getInternalState(false),
      tileUndo: this.tileUndo,
      restoredFromTileBundle: this.restoredFromTileBundle,
      resetInitialSnapshot: this.resetInitialSnapshotToCurrent,
      captureScene: () => sceneOverride ?? this.captureSceneSnapshot(),
      clearBundleUndo: () => {
        this.tileUndo.clear();
        this.restoredFromTileBundle = true;
      },
    });
  private getRotationHost = (): RotExp.RotationSyncHost =>
    RotExp.buildRotationSyncHostOp({
      state: this.getInternalState(),
      store: this.rotState,
      resizeArtboardWithRemap: (w, h, t, k, r, pi, sr, pu) => this.resizeArtboard(w, h, t, k, r, pi, sr, pu),
      setZoomOne: () => this.setZoom(1, 0, 0),
      markReplaceAllTilesDelta: () =>
        (this.lastMutationDelta = { dirtyPersistTiles: [], replaceAllTiles: true, commandCursorDelta: 0 }),
      isShapeTrailActive: () => this.shapeTrailSlot.session !== null,
    });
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
    this.previewScratch = null;
    this.registry.releaseCanvas('l1-preview-scratch');
  };
  private getOrAllocPreviewScratch = () => {
    const alloc = LayerOps.ensureScratchSurface(
      this.registry,
      this.previewScratch,
      this.logicalWidth,
      this.logicalHeight,
      this.evictUnpinnedRegionMasks
    );
    if (alloc) this.previewScratch = alloc;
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
    return LayerOps.captureCleanSnapshotBuffersOp(this.buildCompositeBase());
  };
  renderCleanForExport = (): HTMLCanvasElement => {
    this.wakeL1FromReplay();
    return HostBuild.renderStackCleanExportOp(this.getInternalState());
  };
  async setInitialColoringPage(
    pageId: string | null,
    tier: T.StudioTier,
    placement?: T.ColoringPlacementLayout
  ): Promise<void> {
    this.initialColoringPageId = pageId;
    this.setLineArtVisibleFlag(true);
    await this.loadColoringPage(pageId, tier, false, placement);
    const pl = this.coloring.getPlacementLayout();
    this.initialColoringLayout = pl ? { ...pl } : placement ? { ...placement } : null;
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
  async loadColoringPage(
    pageId: string | null,
    tier: T.StudioTier,
    recordCommand = true,
    placement?: T.ColoringPlacementLayout
  ): Promise<void> {
    if (recordCommand) this.commitRotationOriginIfNeeded();
    else this.clearRotationOriginState();
    await HostBuild.performStackLoadColoringPage({
      pageId,
      tier,
      recordCommand,
      opsHost: this.getOpsHost(),
      resizeArtboard: (w, h, t) => this.resizeArtboard(w, h, t),
      setLineArtVisible: this.setLineArtVisibleFlag,
      captureScene: this.captureSceneSnapshot,
      recordSceneUndo: (b) => this.recordSceneOnlyUndo(b, 1),
      markAndRender: () => this.redraw(true),
      placement,
    });
  }

  clientToLogical = (clientX: number, clientY: number) => {
    if (this.ensureDisplayBackingSynced()) this.markDirty();
    return CamOps.clientToLogicalWithCameraOp(this.getCamHost(), clientX, clientY);
  };

  private getMutationCtx = (commitRotation = true): StackUndo.StackMutationCtx => {
    this.wakeL1FromReplay();
    if (commitRotation) this.commitRotationOriginIfNeeded();
    const s = this.getInternalState(false);
    if (this.mutationCtxCache) return this.mutationCtxCache;
    this.mutationCtxCache = StackUndo.buildStackMutationCtxOp(s, {
      getOpsHost: this.getOpsHost,
      syncState: () => this.getInternalState(false),
      tileUndo: this.tileUndo,
      activeStrokeUndo: this.activeStrokeUndo,
      dirtyTracker: this.dirtyTracker,
      setActiveLayerIndex: (idx) => (this.activeLayerIndex = idx),
      setInitialPaper: (p) => (this.initialPaper = p),
      setInitialColoringPageId: (p) => (this.initialColoringPageId = p),
      setLineArtVisible: this.setLineArtVisibleFlag,
      resizeArtboard: (w, h, t, p, pi) => this.resizeArtboard(w, h, t, p, undefined, pi),
      ensureLayerCount: (c) => this.ensureLayerCount(c),
      syncTier: (t) => this.syncTier(t),
      setSelectedStickerId: (id) => (this.selectedStickerId = id),
      setDelta: (delta) => (this.lastMutationDelta = delta),
      finishPixelMutation: (idx, mark) => this.finishPixelMutation(idx, mark),
      markDirty: this.markDirty,
      renderFull: () => this.redraw(true),
    });
    return this.mutationCtxCache;
  };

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
  private finishPixelMutation(layerIndex: number, markPixels = true): void {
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
  private runHistoryDir = (dir: 'undo' | 'redo'): boolean =>
    StackRot.runStackHistoryDirOp({
      dir,
      state: this.getInternalState(false),
      rotHost: this.getRotationHost(),
      stageSize: this.getStageInnerSize?.() ?? null,
      displayWidth: this.displayViewport.width,
      displayHeight: this.displayViewport.height,
      getCtx: () => this.getMutationCtx(false),
      getRunnerHost: () => this.getRunnerHost(),
      history: this.history,
      allowHistoryFallback: !this.restoredFromTileBundle,
      executeCommand: (c) => this.executeCommand(c),
      resizeArtboard: (w, h, t, p, r, pi, sr, pu) => this.resizeArtboard(w, h, t, p, r, pi, sr, pu),
      reclampZoom: () => this.setZoom(this.zoom, this.panX, this.panY),
    });
  resetInitialSnapshotToCurrent = () =>
    Object.assign(this, StackRot.captureInitialSnapshotFieldsOp(this.getInternalState(false)));
  undo = () => this.runHistoryDir('undo');
  redo = () => this.runHistoryDir('redo');
  private clearTransientCraftSessions(): void {
    CraftUndo.releaseShapeTrailBackup(this.shapeTrailSlot.session, this.registry);
    this.shapeTrailSlot.session = null;
    this.clearRotationOriginState();
    this.symmetryGuideFade.reset();
  }
  resetBlankArtboard(tier: T.StudioTier): void {
    this.clearTransientCraftSessions();
    const s = this.getInternalState();
    Object.assign(
      this,
      StackRot.performStackResetAndMetaOp(s, {
        width: this.logicalWidth,
        height: this.logicalHeight,
        paperId: this.activePaper,
        coloringLayout: null,
      })
    );
    StackUndo.stackPerformResetBlankWithCtx(this.getMutationCtx(false), s, tier);
  }
  async restoreFromTileBundle(
    meta: T.StoredArtworkMeta,
    tiles: readonly T.StoredTileRecord[],
    tier: T.StudioTier,
    isCancelled?: () => boolean
  ): Promise<boolean> {
    if (isCancelled?.()) return false;
    this.clearTransientCraftSessions();
    Object.assign(this, StackRot.resolveRestoredBundleFieldsOp(meta));
    return StackUndo.stackRestoreTileBundleWithCtx(
      this.getMutationCtx(false),
      meta,
      tiles,
      tier,
      isCancelled
    );
  }

  replayFromCommands = (
    commands: readonly T.StudioCommand[],
    tier: T.StudioTier,
    initialColoringPageId: string | null = null,
    initialColoringLayout?: T.ColoringPlacementLayout,
    isCancelled?: () => boolean
  ): Promise<boolean> =>
    HostBuild.performStackReplayFromCommandsOp(
      StackRot.buildStackReplayArgsOp(
        this.getRunnerHost(),
        this.history,
        this.layerHasPixels,
        commands,
        tier,
        initialColoringPageId,
        initialColoringLayout,
        {
          resetBlank: (t) => this.resetBlankArtboard(t),
          setInitialColoring: (p, t, l) => this.setInitialColoringPage(p, t, l),
          ensureLayers: (c) => this.ensureLayerCount(c),
          loadColoring: (p, t, rec) => this.loadColoringPage(p, t, rec),
          renderImmediate: () => this.renderImmediate(),
        },
        isCancelled
      )
    );

  executeCommand = (cmd: T.StudioCommand) => CmdRun.executeStudioCommand(this.getRunnerHost(), cmd);

  markDirty = () => {
    this.dirty = true;
    if (this.suppressRaf || this.rafId !== 0) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      if (this.dirty) this.renderImmediate();
    });
  };
  runBatchedRender(fn: () => void): void {
    const prev = this.suppressRaf;
    this.suppressRaf = true;
    try {
      fn();
    } finally {
      this.suppressRaf = prev;
    }
    if (!prev && this.dirty) this.renderImmediate();
  }
  flushRenderIfDirty = () => {
    if (this.dirty) this.renderImmediate();
  };
  renderImmediate(includeTransientOverlays = true): void {
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.l1Hibernation.state) {
      this.dirty = false;
      StackRot.fillHibernatedDisplayOp(this.displayCanvas, this.displayCtx, this.activePaper);
      return;
    }
    this.ensureDisplayBackingSynced();
    this.dirty = false;
    if (
      HostBuild.stackRenderImmediateOp(
        this.getInternalState(),
        this.getCamHost(),
        this.dirtyTracker,
        this.symmetryGuideFade,
        this.shapeTrailSlot.session !== null,
        includeTransientOverlays
      )
    )
      this.markDirty();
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
