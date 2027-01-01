import type { CommandHistory } from '../core/command-log';
import type * as T from '../core/types';
import type * as CamOps from './camera-viewport-ops';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import type * as CmdRun from './command-runner';
import * as RotExp from './rotation-expansion';
import type { RotationStateStore } from './rotation-snapshot';
import type { StackCommandOpsHost } from './stack-command-ops';
import * as CraftUndo from './stack-craft-undo';
import type { DirtyRectTracker } from './stack-dirty-rect';
import * as HostBuild from './stack-host-builders';
import * as StackRot from './stack-rotation-ops';
import type { ActiveStrokeUndoSession, StackTileMutationDelta } from './stack-tile-ops';
import type { CachedCanvasRect, DisplayViewportSize, RippleEffect, StackInternalState } from './stack-types';
import * as StackUndo from './stack-undo-wrappers';
import type { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-dab-stepper';
import type { SymmetryGuideFadeController } from './symmetry-guide-fade';
import type { TileUndoManager, UndoSceneSnapshot } from './tile-undo';
import type { WetTilePool } from './wet-tile-pool';

/** Internal mutable runtime shape shared between `CanvasStack` and its lifecycle delegates. */
export interface CanvasStackRuntime {
  readonly registry: CanvasSurfaceRegistry;
  readonly wetPool: WetTilePool;
  readonly history: CommandHistory;
  readonly coloring: ColoringLayerController;
  readonly stickers: StickerLayerManager;
  readonly customPatternTiles: Map<string, HTMLCanvasElement>;
  readonly customPatternAssets: Map<string, T.PatternAsset>;
  readonly tileUndo: TileUndoManager;
  displayCanvas: HTMLCanvasElement;
  displayCtx: CanvasRenderingContext2D;
  layers: HTMLCanvasElement[];
  layerCtxs: CanvasRenderingContext2D[];
  layerVisible: boolean[];
  layerOpacity: number[];
  layerBlendMode: T.LayerBlendMode[];
  layerHasPixels: boolean[];
  activeLayerIndex: number;
  initialPaper: T.PaperId;
  activePaper: T.PaperId;
  initialColoringPageId: string | null;
  initialWidth: number;
  initialHeight: number;
  initialColoringLayout: T.ColoringPlacementLayout | null;
  lineArtVisible: boolean;
  logicalWidth: number;
  logicalHeight: number;
  displayViewport: DisplayViewportSize;
  activeStrokes: Map<number, ActiveStrokeState>;
  baseSeed: number;
  zoom: number;
  panX: number;
  panY: number;
  symmetryMode: T.SymmetryMode;
  symmetryGuideFade: SymmetryGuideFadeController;
  currentTier: T.StudioTier;
  selectedStickerId: string | null;
  activePatternId: string | null;
  restoredFromTileBundle: boolean;
  getStageInnerSize?: () => { width: number; height: number } | null;
  transientShapePreview: T.ShapeCommand | null;
  readonly shapeTrailSlot: CraftUndo.ShapeTrailSlot;
  previewClipTile: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null };
  ripples: RippleEffect[];
  lastFreehandFillAt: number;
  cachedCanvasRect: CachedCanvasRect | null;
  internalStateCache: StackInternalState | null;
  mutationCtxCache: StackUndo.StackMutationCtx | null;
  readonly dirtyTracker: DirtyRectTracker;
  readonly activeStrokeUndo: Map<number, ActiveStrokeUndoSession>;
  readonly rotState: RotationStateStore;
  readonly l1Hibernation: StackRot.L1HibernationSlot;
  lastMutationDelta: StackTileMutationDelta;
  dirty: boolean;
  rafId: number;
  getInternalState(measureRect?: boolean): StackInternalState;
  getCamHost(): CamOps.ViewportCameraHost;
  getOpsHost(): StackCommandOpsHost;
  getRunnerHost(): CmdRun.CommandRunnerHost;
  getMutationCtx(commitRotation?: boolean): StackUndo.StackMutationCtx;
  getOrMeasureCanvasRect(): CachedCanvasRect;
  getOrAllocPreviewScratch(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null;
  ensureDisplayBackingSynced(): boolean;
  releasePreviewScratch(): void;
  wakeL1FromReplay(): void;
  hasVisualMarks(): boolean;
  cancelShapeTrail(): void;
  clearRotationOriginState(): void;
  commitRotationOriginIfNeeded(sceneOverride?: UndoSceneSnapshot): void;
  getRotationHost(): RotExp.RotationSyncHost;
  captureSceneSnapshot(): UndoSceneSnapshot;
  recordSceneOnlyUndo(before: UndoSceneSnapshot, delta?: number, isSetPaper?: boolean): void;
  resetInitialSnapshotToCurrent(): void;
  ensureLayerCount(
    count: number,
    preservePixels?: boolean,
    remap?: Parameters<typeof CmdRun.ensureResizedPaintLayers>[7]
  ): void;
  resizeArtboard(
    w: number,
    h: number,
    tier: T.StudioTier,
    keep?: boolean,
    remap?: Parameters<typeof CmdRun.ensureResizedPaintLayers>[7] & { scale?: number },
    keepInit?: boolean,
    skipDraw?: boolean,
    preserveUndo?: boolean
  ): void;
  setInitialColoringPage(
    pageId: string | null,
    tier: T.StudioTier,
    placement?: T.ColoringPlacementLayout
  ): Promise<void>;
  loadColoringPage(
    pageId: string | null,
    tier: T.StudioTier,
    recordCommand?: boolean,
    placement?: T.ColoringPlacementLayout
  ): Promise<void>;
  setLineArtVisibleFlag(v: boolean): void;
  setZoom(zoom: number, panX?: number, panY?: number): void;
  syncTier(tier: T.StudioTier): void;
  executeCommand(cmd: T.StudioCommand): void;
  finishPixelMutation(layerIdx: number, markPixels?: boolean): void;
  resetBlankArtboard(tier: T.StudioTier): void;
  redraw(immediate?: boolean): void;
  markDirty(): void;
  renderImmediate(includeTransientOverlays?: boolean): void;
  scheduleSymmetryHoldWake(delayMs: number): void;
  cancelSymmetryHoldWake(): void;
}

export function resolveCanvasStackInternalStateOp(
  s: CanvasStackRuntime,
  measureRect = true
): StackInternalState {
  const state = StackRot.resolveStackInternalStateOp(
    s.internalStateCache,
    s as unknown as Parameters<typeof StackRot.resolveStackInternalStateOp>[1],
    {
      baseSeed: s.baseSeed,
      ripples: s.ripples,
      transientShapePreview: s.transientShapePreview,
      previewClipTileCtx: s.previewClipTile.ctx,
      previewClipTileCanvas: s.previewClipTile.canvas,
      symmetryGuideOpacity: s.symmetryGuideFade.getOpacity(),
      cachedCanvasRect: measureRect ? s.getOrMeasureCanvasRect() : s.cachedCanvasRect,
      getPreviewScratch: () => s.getOrAllocPreviewScratch(),
      setActivePaper: (p) => (s.activePaper = p),
      clearSelectedSticker: () => (s.selectedStickerId = null),
      executeCommand: (cmd) => s.executeCommand(cmd),
      remapArtboard: (cmd) => s.resizeArtboard(cmd.width, cmd.height, s.currentTier, true, cmd),
      resetToInitialSize: (w, h) => s.resizeArtboard(w, h, s.currentTier, false, undefined, true, true),
    }
  );
  s.internalStateCache = state;
  return state;
}

export function setCanvasStackPaperOp(
  s: CanvasStackRuntime,
  paperId: T.PaperId,
  recordCommand = true
): HostBuild.SetPaperOutcome {
  return HostBuild.stackSetPaperOp({
    paperId,
    activePaper: s.activePaper,
    registry: s.registry,
    recordCommand,
    tileUndo: s.tileUndo,
    history: s.history,
    commitRotation: () => s.commitRotationOriginIfNeeded(),
    setActivePaper: (p) => (s.activePaper = p),
    setInitialPaper: (p) => (s.initialPaper = p),
    setCoalesceDelta: () =>
      (s.lastMutationDelta = { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: -1 }),
    captureScene: () => s.captureSceneSnapshot(),
    recordSceneUndo: (b) => s.recordSceneOnlyUndo(b, 1, true),
    redraw: () => s.redraw(),
  });
}

export function resizeCanvasStackArtboardOp(
  s: CanvasStackRuntime,
  w: number,
  h: number,
  tier: T.StudioTier,
  keep = true,
  remap?: Parameters<typeof CmdRun.ensureResizedPaintLayers>[7] & { scale?: number },
  keepInit = false,
  skipDraw = false,
  preserveUndo = false
): void {
  s.wakeL1FromReplay();
  if (s.activeStrokes.size > 0) return;
  if (!remap) {
    if (w !== s.logicalWidth || h !== s.logicalHeight) {
      if (s.shapeTrailSlot.session) s.cancelShapeTrail();
      if (!preserveUndo) s.tileUndo.clear();
    }
    s.clearRotationOriginState();
    if (!keepInit && (!keep || !s.hasVisualMarks())) [s.initialWidth, s.initialHeight] = [w, h];
  }
  s.cachedCanvasRect = null;
  [s.logicalWidth, s.logicalHeight] = [w, h];
  s.releasePreviewScratch();
  StackRot.performStackResizeArtboard(
    s.getInternalState(),
    w,
    h,
    tier,
    (c, p = keep, r = remap) => s.ensureLayerCount(c, p, r),
    keep,
    remap ? { ...remap, scale: remap.scale ?? 1 } : undefined
  );
  if (!keep) s.layerHasPixels.fill(false);
  if (!skipDraw) s.redraw(true);
}

export function commitCanvasStackRotationOp(s: CanvasStackRuntime, sceneOverride?: UndoSceneSnapshot): void {
  StackRot.commitStackRotationOp({
    store: s.rotState,
    state: s.getInternalState(false),
    tileUndo: s.tileUndo,
    restoredFromTileBundle: s.restoredFromTileBundle,
    resetInitialSnapshot: () => s.resetInitialSnapshotToCurrent(),
    captureScene: () => sceneOverride ?? s.captureSceneSnapshot(),
    clearBundleUndo: () => {
      s.tileUndo.clear();
      s.restoredFromTileBundle = true;
    },
  });
}

export function buildCanvasStackRotationHostOp(s: CanvasStackRuntime): RotExp.RotationSyncHost {
  return RotExp.buildRotationSyncHostOp({
    state: s.getInternalState(),
    store: s.rotState,
    resizeArtboardWithRemap: (w, h, t, k, r, pi, sr, pu) => s.resizeArtboard(w, h, t, k, r, pi, sr, pu),
    setZoomOne: () => s.setZoom(1, 0, 0),
    markReplaceAllTilesDelta: () =>
      (s.lastMutationDelta = { dirtyPersistTiles: [], replaceAllTiles: true, commandCursorDelta: 0 }),
    isShapeTrailActive: () => s.shapeTrailSlot.session !== null,
  });
}

export async function setCanvasStackInitialColoringOp(
  s: CanvasStackRuntime,
  pageId: string | null,
  tier: T.StudioTier,
  placement?: T.ColoringPlacementLayout
): Promise<void> {
  s.initialColoringPageId = pageId;
  s.setLineArtVisibleFlag(true);
  await s.loadColoringPage(pageId, tier, false, placement);
  const pl = s.coloring.getPlacementLayout();
  s.initialColoringLayout = pl ? { ...pl } : placement ? { ...placement } : null;
}

export async function loadCanvasStackColoringOp(
  s: CanvasStackRuntime,
  pageId: string | null,
  tier: T.StudioTier,
  recordCommand = true,
  placement?: T.ColoringPlacementLayout
): Promise<void> {
  if (recordCommand) s.commitRotationOriginIfNeeded();
  else s.clearRotationOriginState();
  await HostBuild.performStackLoadColoringPage({
    pageId,
    tier,
    recordCommand,
    opsHost: s.getOpsHost(),
    resizeArtboard: (w, h, t) => s.resizeArtboard(w, h, t),
    setLineArtVisible: (v) => s.setLineArtVisibleFlag(v),
    captureScene: () => s.captureSceneSnapshot(),
    recordSceneUndo: (b) => s.recordSceneOnlyUndo(b, 1),
    markAndRender: () => s.redraw(true),
    placement,
  });
}

export function resolveCanvasStackMutationCtxOp(
  s: CanvasStackRuntime,
  commitRotation = true
): StackUndo.StackMutationCtx {
  s.wakeL1FromReplay();
  if (commitRotation) s.commitRotationOriginIfNeeded();
  const state = s.getInternalState(false);
  if (s.mutationCtxCache) return s.mutationCtxCache;
  s.mutationCtxCache = StackUndo.buildStackMutationCtxOp(state, {
    getOpsHost: () => s.getOpsHost(),
    syncState: () => s.getInternalState(false),
    tileUndo: s.tileUndo,
    activeStrokeUndo: s.activeStrokeUndo,
    dirtyTracker: s.dirtyTracker,
    setActiveLayerIndex: (idx) => (s.activeLayerIndex = idx),
    setInitialPaper: (p) => (s.initialPaper = p),
    setInitialColoringPageId: (p) => (s.initialColoringPageId = p),
    setLineArtVisible: (v) => s.setLineArtVisibleFlag(v),
    resizeArtboard: (w, h, t, p, pi) => s.resizeArtboard(w, h, t, p, undefined, pi),
    ensureLayerCount: (c) => s.ensureLayerCount(c),
    syncTier: (t) => s.syncTier(t),
    setSelectedStickerId: (id) => (s.selectedStickerId = id),
    setDelta: (delta) => (s.lastMutationDelta = delta),
    finishPixelMutation: (idx, mark) => s.finishPixelMutation(idx, mark),
    markDirty: () => s.markDirty(),
    renderFull: () => s.redraw(true),
  });
  return s.mutationCtxCache;
}

export function runCanvasStackHistoryDirOp(s: CanvasStackRuntime, dir: 'undo' | 'redo'): boolean {
  return StackRot.runStackHistoryDirOp({
    dir,
    state: s.getInternalState(false),
    rotHost: s.getRotationHost(),
    stageSize: s.getStageInnerSize?.() ?? null,
    displayWidth: s.displayViewport.width,
    displayHeight: s.displayViewport.height,
    getCtx: () => s.getMutationCtx(false),
    getRunnerHost: () => s.getRunnerHost(),
    history: s.history,
    allowHistoryFallback: !s.restoredFromTileBundle,
    executeCommand: (c) => s.executeCommand(c),
    resizeArtboard: (w, h, t, p, r, pi, sr, pu) => s.resizeArtboard(w, h, t, p, r, pi, sr, pu),
    reclampZoom: () => s.setZoom(s.zoom, s.panX, s.panY),
  });
}

function clearTransientCraftSessions(s: CanvasStackRuntime): void {
  CraftUndo.releaseShapeTrailBackup(s.shapeTrailSlot.session, s.registry);
  s.shapeTrailSlot.session = null;
  s.clearRotationOriginState();
  s.cancelSymmetryHoldWake();
  s.symmetryGuideFade.reset();
}

export function resetCanvasStackBlankOp(s: CanvasStackRuntime, tier: T.StudioTier): void {
  clearTransientCraftSessions(s);
  const state = s.getInternalState();
  Object.assign(
    s,
    StackRot.performStackResetAndMetaOp(state, {
      width: s.logicalWidth,
      height: s.logicalHeight,
      paperId: s.activePaper,
      coloringLayout: null,
    })
  );
  StackUndo.stackPerformResetBlankWithCtx(s.getMutationCtx(false), state, tier);
}

export async function restoreCanvasStackBundleOp(
  s: CanvasStackRuntime,
  meta: T.StoredArtworkMeta,
  tiles: readonly T.StoredTileRecord[],
  tier: T.StudioTier,
  isCancelled?: () => boolean
): Promise<boolean> {
  if (isCancelled?.()) return false;
  clearTransientCraftSessions(s);
  Object.assign(s, StackRot.resolveRestoredBundleFieldsOp(meta));
  return StackUndo.stackRestoreTileBundleWithCtx(s.getMutationCtx(false), meta, tiles, tier, isCancelled);
}

export function replayCanvasStackCommandsOp(
  s: CanvasStackRuntime,
  commands: readonly T.StudioCommand[],
  tier: T.StudioTier,
  initialColoringPageId: string | null = null,
  initialColoringLayout?: T.ColoringPlacementLayout,
  isCancelled?: () => boolean
): Promise<boolean> {
  return HostBuild.performStackReplayFromCommandsOp(
    StackRot.buildStackReplayArgsOp(
      s.getRunnerHost(),
      s.history,
      s.layerHasPixels,
      commands,
      tier,
      initialColoringPageId,
      initialColoringLayout,
      {
        resetBlank: (t) => s.resetBlankArtboard(t),
        setInitialColoring: (p, t, l) => s.setInitialColoringPage(p, t, l),
        ensureLayers: (c) => s.ensureLayerCount(c),
        loadColoring: (p, t, rec) => s.loadColoringPage(p, t, rec),
        renderImmediate: () => s.renderImmediate(),
      },
      isCancelled
    )
  );
}

export function renderCanvasStackImmediateOp(s: CanvasStackRuntime, includeTransientOverlays = true): void {
  if (s.rafId !== 0) {
    cancelAnimationFrame(s.rafId);
    s.rafId = 0;
  }
  if (s.l1Hibernation.state) {
    s.dirty = false;
    StackRot.fillHibernatedDisplayOp(s.displayCanvas, s.displayCtx, s.activePaper);
    return;
  }
  s.ensureDisplayBackingSynced();
  s.dirty = false;
  if (
    HostBuild.stackRenderImmediateOp(
      s.getInternalState(),
      s.getCamHost(),
      s.dirtyTracker,
      s.symmetryGuideFade,
      s.shapeTrailSlot.session !== null,
      includeTransientOverlays,
      s.scheduleSymmetryHoldWake,
      s.cancelSymmetryHoldWake
    )
  ) {
    s.markDirty();
  }
}
