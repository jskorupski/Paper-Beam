import type { CommandHistory } from '../core/command-log';
import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT, MAX_PAINT_LAYERS_BY_TIER } from '../core/constants';
import { isSymmetryModeAllowedForTier } from '../core/fold-math';
import type {
  ColoringPlacementLayout,
  LayerBlendMode,
  LayerMetaSnapshot,
  PaperId,
  StudioCommand,
  StudioTier,
} from '../core/types';
import { resetSmudgeCache } from './advanced-brushes';
import {
  buildStackCompositeBaseOp,
  renderCleanExportToCanvasOp,
  renderStackFrameOp,
  sampleDisplayColorOp,
  type ViewportCameraHost,
} from './camera-viewport-ops';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import {
  type CommandRunnerHost,
  markCommandLayerHasPixels,
  resolveActiveLayerForTier,
  resolveDefaultActiveLayer,
  resolveEffectiveLayerCountForTier,
} from './command-runner';
import { disposeStarryInkTintCache } from './display-compositor';
import {
  disposeAllTransientRenderCaches,
  executeSetLayerStyleOp,
  extractColoringLineArtBytesOp,
  resetLayerStylesOp,
} from './layer-ops';
import type { RotationStateStore } from './rotation-snapshot';
import {
  type StackCommandOpsHost,
  stackLoadColoringPageOp,
  stackReplaySequenceOp,
} from './stack-command-ops';
import type { DirtyRectTracker } from './stack-dirty-rect';
import type { StackTileMutationDelta } from './stack-tile-ops';
import type { StackInternalState } from './stack-types';
import type { ActiveStrokeState } from './stroke-dab-stepper';
import type { SymmetryGuideFadeController } from './symmetry-guide-fade';
import type { TileUndoManager, UndoSceneSnapshot } from './tile-undo';

/** Builds the overlay-ready `DisplayCompositeInput` payload from `StackInternalState`. */
export function buildCompositeBaseFromState(s: StackInternalState) {
  return buildStackCompositeBaseOp({
    logicalWidth: s.logicalWidth,
    logicalHeight: s.logicalHeight,
    activePaper: s.activePaper,
    zoom: s.zoom,
    panX: s.panX,
    panY: s.panY,
    layers: s.layers,
    layerVisible: s.layerVisible,
    layerOpacity: s.layerOpacity,
    layerBlendMode: s.layerBlendMode,
    layerHasPixels: s.layerHasPixels,
    activeStrokes: s.activeStrokes,
    wetPool: s.wetPool,
    previewClipTileCtx: s.previewClipTileCtx,
    previewClipTileCanvas: s.previewClipTileCanvas,
    getPreviewScratch: s.getPreviewScratch,
    coloring: s.coloring,
    lineArtVisible: s.lineArtVisible,
    stickers: s.stickers,
    selectedStickerId: s.selectedStickerId,
    symmetryMode: s.symmetryMode,
    symmetryGuideOpacity: s.symmetryGuideOpacity,
    ripples: s.ripples,
    transientShapePreview: s.transientShapePreview ?? null,
  });
}

/** Resets layer styles, pixel flags, wet tiles, coloring ink, and stickers to a blank sheet. */
export function performStackResetBlank(s: StackInternalState): void {
  disposeStarryInkTintCache(s.registry);
  resetSmudgeCache();
  s.ripples.length = 0;
  resetLayerStylesOp(s.layerVisible, s.layerOpacity, s.layerBlendMode);
  for (let i = 0; i < s.layerHasPixels.length; i++) s.layerHasPixels[i] = false;
  s.activeStrokes.clear();
  s.wetPool.disposeAll();
  s.coloring.clear(s.registry);
  s.stickers.clearInstances();
  for (const ctx of s.layerCtxs) {
    ctx.clearRect(0, 0, s.logicalWidth, s.logicalHeight);
  }
}

/** Sets layer visibility, opacity, or blend mode and records undo snapshots when requested. */
export function performStackSetLayerStyle(
  s: StackInternalState,
  index: number,
  style: { opacity?: number; blendMode?: LayerBlendMode; visible?: boolean },
  recordCommand: boolean,
  recordSceneUndo: (before: UndoSceneSnapshot) => void,
  captureScene: () => UndoSceneSnapshot,
  markAndRender: () => void,
  setActiveLayerIndex?: (idx: number) => void,
  onBeforeCommit?: (before: UndoSceneSnapshot | null) => void
) {
  if (index < 0 || index >= s.layers.length) return null;
  const beforeScene = recordCommand ? captureScene() : null;
  const prevVis = s.layerVisible[index];
  const prevOp = s.layerOpacity[index];
  const prevBlend = s.layerBlendMode[index];
  const cmd = executeSetLayerStyleOp({
    layerIndex: index,
    style,
    recordCommand,
    tier: s.currentTier,
    layerVisible: s.layerVisible,
    layerOpacity: s.layerOpacity,
    layerBlendMode: s.layerBlendMode,
    history: s.history,
    layerCount: s.layers.length,
    onBeforeCommit: onBeforeCommit ? () => onBeforeCommit(beforeScene) : undefined,
  });
  const changed =
    s.layerVisible[index] !== prevVis ||
    s.layerOpacity[index] !== prevOp ||
    s.layerBlendMode[index] !== prevBlend;
  if (!changed) return null;
  if (style.visible === false && index === s.activeLayerIndex && setActiveLayerIndex) {
    const effectiveCount = resolveEffectiveLayerCountForTier(
      s.currentTier,
      s.layers.length,
      s.layerHasPixels
    );
    let hasOtherVisible = false;
    for (let i = 0; i < effectiveCount; i++) {
      if (i !== index && s.layerVisible[i] === true) {
        hasOtherVisible = true;
        break;
      }
    }
    if (hasOtherVisible) {
      const nextIdx = resolveDefaultActiveLayer(s.layerVisible, s.layerHasPixels, effectiveCount);
      s.activeLayerIndex = nextIdx;
      setActiveLayerIndex(nextIdx);
    }
  }
  if (cmd && beforeScene) recordSceneUndo(beforeScene);
  markAndRender();
  return cmd;
}

/** Loads a coloring template into L2 and records an undo snapshot + history entry when tracked. */
export async function performStackLoadColoringPage(params: {
  pageId: string | null;
  tier: StudioTier;
  recordCommand: boolean;
  opsHost: StackCommandOpsHost;
  resizeArtboard: (w: number, h: number, t: StudioTier) => void;
  setLineArtVisible: (v: boolean) => void;
  captureScene: () => UndoSceneSnapshot;
  recordSceneUndo: (before: UndoSceneSnapshot) => void;
  markAndRender: () => void;
  placement?: ColoringPlacementLayout;
}): Promise<void> {
  const beforeScene = params.recordCommand ? params.captureScene() : null;
  await stackLoadColoringPageOp(
    params.opsHost,
    params.pageId,
    params.tier,
    params.recordCommand,
    params.resizeArtboard,
    params.setLineArtVisible,
    params.placement
  );
  if (params.recordCommand && beforeScene) params.recordSceneUndo(beforeScene);
  params.markAndRender();
}

/** Resolves initial artboard logical dimensions from constructor options. */
export function resolveInitialArtboardDimsOp(
  initialSizeOrPortrait: boolean | { width: number; height: number }
): { width: number; height: number } {
  return typeof initialSizeOrPortrait === 'object'
    ? initialSizeOrPortrait
    : initialSizeOrPortrait
      ? ARTBOARD_PORTRAIT
      : ARTBOARD_LANDSCAPE;
}

/** Captures per-layer metadata snapshots from `StackInternalState`. */
export function getStackLayerMetaSnapshotsOp(s: StackInternalState): LayerMetaSnapshot[] {
  return s.layers.map((_, i) => ({
    visible: s.layerVisible[i] ?? true,
    opacity: s.layerOpacity[i] ?? 1,
    blendMode: s.layerBlendMode[i] ?? 'normal',
  }));
}

/** Replays a command sequence, refreshes per-layer pixel flags, and renders immediately. */
export async function performStackReplayFromCommandsOp(params: {
  runnerHost: CommandRunnerHost;
  history: CommandHistory;
  layerHasPixels: boolean[];
  commands: readonly StudioCommand[];
  tier: StudioTier;
  initialColoringPageId: string | null;
  initialColoringLayout?: ColoringPlacementLayout;
  resetBlank: (t: StudioTier) => void;
  setInitialColoring: (p: string | null, t: StudioTier, l?: ColoringPlacementLayout) => Promise<void>;
  ensureLayers: (count: number) => void;
  loadColoring: (p: string | null, t: StudioTier, rec: boolean) => Promise<void>;
  renderImmediate: () => void;
  isCancelled?: () => boolean;
}): Promise<boolean> {
  const ok = await stackReplaySequenceOp(
    params.runnerHost,
    params.history,
    params.commands,
    params.tier,
    params.initialColoringPageId,
    params.resetBlank,
    (p, t) => params.setInitialColoring(p, t, params.initialColoringLayout),
    params.ensureLayers,
    params.loadColoring,
    params.isCancelled
  );
  if (!ok || params.isCancelled?.()) return false;
  for (const cmd of params.commands) markCommandLayerHasPixels(params.layerHasPixels, cmd);
  params.renderImmediate();
  return true;
}

/** Creates an empty `RotationStateStore` for `CanvasStack`. */
export function createRotationStateStoreOp(): RotationStateStore {
  return {
    origin: null,
    modifiedUndoPending: false,
    pendingReplaceAllTiles: false,
    pendingPrependCommands: [],
    committedDownscale: 1,
  };
}

/** Creates an empty `StackTileMutationDelta`. */
export function createEmptyMutationDeltaOp(): StackTileMutationDelta {
  return { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: 0 };
}

/** Releases transient offscreen caches and backup surfaces held on the stack. */
let tempCleanExportCanvas: HTMLCanvasElement | null = null;

function disposeTempCleanExportCanvas(): void {
  if (tempCleanExportCanvas) {
    tempCleanExportCanvas.width = 0;
    tempCleanExportCanvas.height = 0;
    tempCleanExportCanvas = null;
  }
}

export function evictStackUnpinnedRegionMasksOp(
  activeStrokes: ReadonlyMap<number, ActiveStrokeState>,
  coloring: ColoringLayerController,
  registry: CanvasSurfaceRegistry
): number {
  const pinned = new Set<number>();
  for (const st of activeStrokes.values()) {
    if (st.lockedRegionId > 0) pinned.add(st.lockedRegionId);
    if (st.lockedRegionIds) {
      for (const rid of st.lockedRegionIds) {
        if (rid > 0) pinned.add(rid);
      }
    }
  }
  return coloring.evictUnpinnedRegionMasks(registry, pinned);
}

export function performStackReleaseTransientCaches(
  s: StackInternalState,
  releasePreviewScratch: () => void
): void {
  s.coloring.clearRegionMaskCache(s.registry);
  s.stickers.clearCache();
  s.wetPool.setSymmetryWarmReserve(false);
  s.wetPool.disposeAll();
  for (let i = 0; i < s.layers.length; i++) s.registry.releaseCanvas(`l1-dry-backup-${i}`);
  releasePreviewScratch();
  disposeTempCleanExportCanvas();
  disposeAllTransientRenderCaches(s.registry);
}

/** Synchronizes layer count, symmetry eligibility, and active layer index on tier changes. */
export function performStackSyncTier(
  s: StackInternalState,
  tier: StudioTier,
  ensureLayerCount: (count: number) => void,
  resetSymmetry: () => void
): number {
  if (MAX_PAINT_LAYERS_BY_TIER[tier] > s.layers.length) ensureLayerCount(MAX_PAINT_LAYERS_BY_TIER[tier]);
  if (!isSymmetryModeAllowedForTier(s.symmetryMode, tier)) resetSymmetry();
  return resolveActiveLayerForTier(
    tier,
    s.layers.length,
    s.layerVisible,
    s.activeLayerIndex,
    s.layerHasPixels
  );
}

/** Extracts L1 ink lines as monochrome PNG/RLE bytes from active stack state. */
export const extractStackColoringLinesOp = (s: StackInternalState) =>
  extractColoringLineArtBytesOp(
    s.layers,
    s.layerVisible,
    s.layers.length,
    s.logicalWidth,
    s.logicalHeight,
    s.registry,
    {
      layerOpacity: s.layerOpacity,
      layerBlendMode: s.layerBlendMode,
      activePaper: s.activePaper,
      stickers: s.stickers,
    }
  );

/** Samples the composited pixel hex color at logical `(x, y)` on active stack state. */
export const sampleStackDisplayColorOp = (s: StackInternalState, x: number, y: number) =>
  sampleDisplayColorOp(
    buildCompositeBaseFromState(s),
    s.getPreviewScratch(),
    x,
    y,
    s.logicalWidth,
    s.logicalHeight
  );

/** Renders a clean unzoomed export canvas from active stack state (reusing tracked temp surface if scratch is null). */
export const renderStackCleanExportOp = (s: StackInternalState): HTMLCanvasElement => {
  const baseInput = { ...buildCompositeBaseFromState(s), registry: s.registry };
  const scratch = s.getPreviewScratch();
  if (scratch) return renderCleanExportToCanvasOp(baseInput, scratch);
  if (!tempCleanExportCanvas) tempCleanExportCanvas = document.createElement('canvas');
  if (tempCleanExportCanvas.width !== s.logicalWidth || tempCleanExportCanvas.height !== s.logicalHeight) {
    tempCleanExportCanvas.width = s.logicalWidth;
    tempCleanExportCanvas.height = s.logicalHeight;
  }
  const ctx = tempCleanExportCanvas.getContext('2d');
  if (!ctx) {
    disposeTempCleanExportCanvas();
    return s.displayCanvas;
  }
  return renderCleanExportToCanvasOp(baseInput, {
    canvas: tempCleanExportCanvas,
    ctx,
  });
};

export type SetPaperOutcome = 'none' | 'initial' | 'pushed' | 'coalesced' | 'popped';

/** Updates paper stock cleanly, skipping no-ops and coalescing consecutive `set_paper` undo entries. */
export function stackSetPaperOp(opts: {
  paperId: PaperId;
  activePaper: PaperId;
  registry?: CanvasSurfaceRegistry;
  recordCommand: boolean;
  tileUndo: TileUndoManager;
  history: CommandHistory;
  commitRotation: () => void;
  setActivePaper: (p: PaperId) => void;
  setInitialPaper: (p: PaperId) => void;
  setCoalesceDelta: () => void;
  captureScene: () => UndoSceneSnapshot;
  recordSceneUndo: (b: UndoSceneSnapshot) => void;
  redraw: () => void;
}): SetPaperOutcome {
  if (opts.recordCommand && opts.paperId === opts.activePaper) return 'none';
  if (opts.activePaper === 'starry_midnight' && opts.paperId !== 'starry_midnight') {
    disposeStarryInkTintCache(opts.registry);
  }
  if (opts.recordCommand) opts.commitRotation();
  if (opts.recordCommand && opts.tileUndo.canCoalesceTopSetPaper()) {
    if (opts.tileUndo.getTopBeforePaper() === opts.paperId && opts.history.popLastPaper()) {
      opts.tileUndo.popTopSetPaper();
      opts.setActivePaper(opts.paperId);
      opts.setCoalesceDelta();
      opts.redraw();
      return 'popped';
    }
    if (opts.history.replaceLastPaper(opts.paperId)) {
      opts.setActivePaper(opts.paperId);
      opts.tileUndo.updateTopAfterPaper(opts.paperId);
      opts.setCoalesceDelta();
      opts.redraw();
      return 'coalesced';
    }
  }
  const beforeScene = opts.recordCommand ? opts.captureScene() : null;
  opts.setActivePaper(opts.paperId);
  if (opts.recordCommand) {
    opts.history.pushCommand(
      { kind: 'set_paper', id: opts.history.allocateCommandId(), paperId: opts.paperId },
      'play'
    );
    if (beforeScene) opts.recordSceneUndo(beforeScene);
    opts.redraw();
    return 'pushed';
  }
  opts.setInitialPaper(opts.paperId);
  opts.redraw();
  return 'initial';
}

/** Composites the active frame and returns whether transient animations require another rAF tick. */
export function stackRenderImmediateOp(
  s: StackInternalState,
  camHost: ViewportCameraHost,
  dirtyTracker: DirtyRectTracker,
  symmetryGuideFade: SymmetryGuideFadeController,
  shapeTrailSessionActive: boolean,
  includeTransientOverlays: boolean,
  onScheduleHoldWake?: (delayMs: number) => void,
  onCancelHoldWake?: () => void
): boolean {
  const symmetryActiveShape =
    shapeTrailSessionActive ||
    (s.transientShapePreview?.symmetry !== undefined && s.transientShapePreview.symmetry !== 'none');
  return renderStackFrameOp({
    camHost,
    buildBase: (symmetryGuideOpacity) => {
      s.symmetryGuideOpacity = symmetryGuideOpacity;
      return buildStackCompositeBaseOp(s);
    },
    includeTransientOverlays,
    dirtyTracker,
    activeStrokes: s.activeStrokes,
    symmetryMode: s.symmetryMode,
    rippleCount: s.ripples.length,
    symmetryGuideFade,
    symmetryActiveShape,
    onScheduleHoldWake,
    onCancelHoldWake,
  });
}
