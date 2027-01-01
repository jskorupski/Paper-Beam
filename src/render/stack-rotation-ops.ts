import { PAPER_STOCKS } from '../core/color-palettes';
import type { CommandHistory } from '../core/command-log';
import { MAX_PAINT_LAYERS_BY_TIER } from '../core/constants';
import { encodeColoringInkAlpha, type RegionIdMap } from '../core/region-mask';
import { compressRgba32, decompressRgba32Into, disposeRleScratch } from '../core/rle-codec';
import type * as T from '../core/types';
import type { ExpandedArtboardLayout } from '../core/viewport-canvas-math';
import type { CommandRunnerHost } from './command-runner';
import {
  clearRotationStateStore,
  commitRotationStateStore,
  type RotationOriginSnapshot,
  type RotationStateStore,
  type RotationSyncHost,
  restoreAndRunHistoryOp,
  restoreRotationOriginSnapshot,
  syncRotatedArtboardOp,
} from './rotation-expansion';
import { createStackInternalStateBase } from './stack-host-builders';
import type { StackInternalState } from './stack-types';
import {
  type StackMutationCtx,
  stackPerformRedoWithFallback,
  stackPerformUndoWithFallback,
} from './stack-undo-wrappers';
import type { TileUndoManager, UndoSceneSnapshot } from './tile-undo';

/** Commits pending rotation remap into history, keeping pre-rotation CoW undo history intact. */
export function commitStackRotationOp(params: {
  store: RotationStateStore;
  state: StackInternalState;
  tileUndo: TileUndoManager;
  restoredFromTileBundle?: boolean;
  resetInitialSnapshot?: () => void;
  captureScene: () => UndoSceneSnapshot;
  clearBundleUndo: () => void;
}): void {
  if (
    params.store.origin &&
    !params.restoredFromTileBundle &&
    params.state.history.getCursor() === 0 &&
    !params.store.origin.layerHasPixels.some(Boolean) &&
    params.store.origin.stickers.length === 0 &&
    params.resetInitialSnapshot
  ) {
    params.resetInitialSnapshot();
    clearRotationStateStore(params.store);
    params.store.pendingReplaceAllTiles = true;
    return;
  }
  commitRotationStateStore({
    store: params.store,
    history: params.state.history,
    tier: params.state.currentTier,
    clearTileUndoAndMarkBundle: params.clearBundleUndo,
    pushRemapUndoTransition: (beforeOrigin, afterLayout) => {
      if (!params.tileUndo.canUndo()) return;
      const snap = params.captureScene();
      params.tileUndo.push(
        {
          commandCursorDelta: 1,
          beforeScene: snap,
          afterScene: snap,
          beforeTiles: [],
          afterTiles: [],
          remapTransition: { beforeOrigin, afterLayout },
        },
        params.state.currentTier
      );
    },
  });
}

/** Restores a pre-rotation `RotationOriginSnapshot` onto stack layers without clearing undo. */
function applyStackRemapUndoOriginOp(
  s: StackInternalState,
  orig: RotationOriginSnapshot,
  resizeNoPreserve: (w: number, h: number, t: T.StudioTier) => void
): void {
  restoreRotationOriginSnapshot({
    snapshot: orig,
    tier: s.currentTier,
    layers: s.layers,
    layerCtxs: s.layerCtxs,
    layerHasPixels: s.layerHasPixels,
    coloring: s.coloring,
    stickers: s.stickers,
    registry: s.registry,
    resizeArtboardNoPreserve: resizeNoPreserve,
  });
}

/** Steps remap-undo/redo transitions seamlessly while preserving user undo/redo steps and viewport fit. */
export function runStackHistoryWithRotationOp(params: {
  dir: 'undo' | 'redo';
  rotHost: RotationSyncHost;
  vpW: number;
  vpH: number;
  tier: T.StudioTier;
  getCtx: () => StackMutationCtx;
  getRunnerHost: () => CommandRunnerHost;
  history: CommandHistory;
  allowHistoryFallback: boolean;
  executeCommand: (c: T.StudioCommand) => void;
  onStepRemapUndo?: (beforeOrigin: RotationOriginSnapshot) => void;
  onStepRemapRedo?: (afterLayout: ExpandedArtboardLayout) => void;
}): boolean {
  const fn = (): boolean => {
    const ctx = params.getCtx();
    let totalCursorDelta = 0;
    let steppedRemap = false;
    if (params.dir === 'undo') {
      while (ctx.tileUndo.peekUndoEntry()?.remapTransition && params.onStepRemapUndo) {
        const popped = ctx.tileUndo.stepUndoRemapTransition();
        if (!popped?.remapTransition) break;
        params.onStepRemapUndo(popped.remapTransition.beforeOrigin);
        ctx.shiftHistoryCursor(-popped.commandCursorDelta);
        totalCursorDelta -= popped.commandCursorDelta;
        steppedRemap = true;
      }
      const userEntry = ctx.tileUndo.peekUndoEntry();
      const userDelta = userEntry ? -userEntry.commandCursorDelta : -1;
      const changed = stackPerformUndoWithFallback(
        ctx,
        params.getRunnerHost(),
        params.history,
        params.allowHistoryFallback
      );
      if (steppedRemap) {
        ctx.setDelta({
          dirtyPersistTiles: [],
          replaceAllTiles: true,
          commandCursorDelta: totalCursorDelta + (changed ? userDelta : 0),
        });
        if (params.vpW > 20 && params.vpH > 20 && !params.rotHost.getRotationOrigin()) {
          syncRotatedArtboardOp(params.rotHost, params.vpW, params.vpH, params.tier, true, true, 1.035);
        }
        ctx.renderFull();
        return true;
      }
      return changed;
    }
    while (ctx.tileUndo.peekRedoEntry()?.remapTransition && params.onStepRemapRedo) {
      const stepped = ctx.tileUndo.stepRedoRemapTransition();
      if (!stepped?.remapTransition) break;
      params.onStepRemapRedo(stepped.remapTransition.afterLayout);
      ctx.shiftHistoryCursor(stepped.commandCursorDelta);
      totalCursorDelta += stepped.commandCursorDelta;
      steppedRemap = true;
    }
    const userEntry = ctx.tileUndo.peekRedoEntry();
    const userDelta = userEntry ? userEntry.commandCursorDelta : 1;
    const changed = stackPerformRedoWithFallback(
      ctx,
      params.getRunnerHost(),
      params.history,
      params.executeCommand,
      params.allowHistoryFallback
    );
    if (steppedRemap) {
      ctx.setDelta({
        dirtyPersistTiles: [],
        replaceAllTiles: true,
        commandCursorDelta: totalCursorDelta + (changed ? userDelta : 0),
      });
      if (params.vpW > 20 && params.vpH > 20 && !params.rotHost.getRotationOrigin()) {
        syncRotatedArtboardOp(params.rotHost, params.vpW, params.vpH, params.tier, true, true, 1.035);
      }
      ctx.renderFull();
      return true;
    }
    return changed;
  };
  return restoreAndRunHistoryOp(params.rotHost, params.vpW, params.vpH, params.tier, fn);
}

/** Executes undo/redo with rotation-origin restoration, remap-transition stepping, and zoom re-clamp. */
export function runStackHistoryDirOp(params: {
  dir: 'undo' | 'redo';
  state: StackInternalState;
  rotHost: RotationSyncHost;
  stageSize: { width: number; height: number } | null;
  displayWidth: number;
  displayHeight: number;
  getCtx: () => StackMutationCtx;
  getRunnerHost: () => CommandRunnerHost;
  history: CommandHistory;
  allowHistoryFallback: boolean;
  executeCommand: (c: T.StudioCommand) => void;
  resizeArtboard: (
    w: number,
    h: number,
    t: T.StudioTier,
    preservePixels: boolean,
    remap?: ExpandedArtboardLayout,
    preserveInit?: boolean,
    skipRedraw?: boolean,
    preserveUndo?: boolean
  ) => void;
  reclampZoom: () => void;
}): boolean {
  const { state } = params;
  const prevW = state.logicalWidth;
  const prevH = state.logicalHeight;
  const changed = runStackHistoryWithRotationOp({
    dir: params.dir,
    rotHost: params.rotHost,
    vpW: params.stageSize && params.stageSize.width > 20 ? params.stageSize.width : params.displayWidth,
    vpH: params.stageSize && params.stageSize.height > 20 ? params.stageSize.height : params.displayHeight,
    tier: state.currentTier,
    getCtx: params.getCtx,
    getRunnerHost: params.getRunnerHost,
    history: params.history,
    allowHistoryFallback: params.allowHistoryFallback,
    executeCommand: params.executeCommand,
    onStepRemapUndo: (orig) =>
      applyStackRemapUndoOriginOp(state, orig, (w, h, t) =>
        params.resizeArtboard(w, h, t, false, undefined, true, true, true)
      ),
    onStepRemapRedo: (lay) =>
      params.resizeArtboard(lay.width, lay.height, state.currentTier, true, lay, true),
  });
  if (changed && state.zoom > 1.001 && (state.logicalWidth !== prevW || state.logicalHeight !== prevH)) {
    params.reclampZoom();
  }
  return changed;
}

/** Applies live `CanvasStack` field values onto a cached `StackInternalState` object. */
function syncInternalStateFieldsOp(
  s: StackInternalState,
  fields: Partial<StackInternalState>
): StackInternalState {
  return Object.assign(s, fields);
}

/** Resizes L1 layers and remaps L2 coloring ink and L3 sticker coordinates coherently. */
export function performStackResizeArtboard(
  s: StackInternalState,
  width: number,
  height: number,
  tier: T.StudioTier,
  ensureLayers: (
    count: number,
    preservePixels?: boolean,
    remap?: {
      sx?: number;
      sy?: number;
      sw?: number;
      sh?: number;
      dx: number;
      dy: number;
      drawW: number;
      drawH: number;
    }
  ) => void,
  preservePixels = true,
  remap?: {
    sx?: number;
    sy?: number;
    sw?: number;
    sh?: number;
    dx: number;
    dy: number;
    drawW: number;
    drawH: number;
    scale: number;
  }
): void {
  ensureLayers(Math.max(s.layers.length, MAX_PAINT_LAYERS_BY_TIER[tier]), preservePixels, remap);
  if (remap) {
    s.coloring.remapToDimensions(width, height, remap, s.registry);
    s.stickers.remapInstancesForResize(
      remap.dx,
      remap.dy,
      remap.scale,
      width,
      height,
      remap.sx ?? 0,
      remap.sy ?? 0
    );
  } else {
    const ink = s.coloring.getLineArtCanvas();
    const reg = s.coloring.getRegionMap();
    if (
      (ink && (ink.width !== width || ink.height !== height)) ||
      (reg && (reg.width !== width || reg.height !== height))
    ) {
      const activePageId = s.coloring.getActivePageId();
      if (!activePageId || !s.coloring.applyCachedPageSync(activePageId, s.registry, width, height)) {
        s.coloring.clear(s.registry);
      }
    }
    s.stickers.clampInstancesToBounds(width, height);
  }
  if (s.displayViewport.width <= 0 || s.displayViewport.height <= 0) {
    s.displayCanvas.width = width;
    s.displayCanvas.height = height;
    s.registry.trackExistingDisplayCanvas('display', s.displayCanvas);
  }
}

/** Fills the display canvas with active paper color when resized while L1 is hibernated for Replay. */
export function fillHibernatedDisplayOp(
  displayCanvas: HTMLCanvasElement,
  displayCtx: CanvasRenderingContext2D,
  activePaper: T.PaperId
): void {
  const w = displayCanvas.width;
  const h = displayCanvas.height;
  if (w <= 0 || h <= 0 || typeof displayCtx.fillRect !== 'function') return;
  displayCtx.save();
  if (typeof displayCtx.setTransform === 'function') displayCtx.setTransform(1, 0, 0, 1, 0, 0);
  displayCtx.fillStyle = PAPER_STOCKS[activePaper].baseHex;
  displayCtx.fillRect(0, 0, w, h);
  displayCtx.restore();
}

/** Runs `CanvasStack.applyRestoredMeta` dim-check to prevent poisoned post-rotation `initialColoringLayout`. */
export function resolveRestoredInitialColoringLayout(
  meta: T.StoredArtworkMeta
): T.ColoringPlacementLayout | null {
  const initW = meta.initialWidth ?? meta.width;
  const initH = meta.initialHeight ?? meta.height;
  const dimsUnchanged = meta.width === initW && meta.height === initH;
  return meta.initialColoringLayout ?? (dimsUnchanged ? meta.coloringLayout : null) ?? null;
}

export function resolveRestoredBundleFieldsOp(meta: T.StoredArtworkMeta): {
  initialWidth: number;
  initialHeight: number;
  initialColoringLayout: T.ColoringPlacementLayout | null;
  restoredFromTileBundle: true;
} {
  return {
    initialWidth: meta.initialWidth ?? meta.width,
    initialHeight: meta.initialHeight ?? meta.height,
    initialColoringLayout: resolveRestoredInitialColoringLayout(meta),
    restoredFromTileBundle: true,
  };
}

/** Builds `StackInternalState` field updates and clears `rotationOrigin` safely. */
export { clearRotationStateStore };

export interface HibernatedL1State {
  width: number;
  height: number;
  layerCount: number;
  layersRle: Array<Uint8Array | null>;
  lineArtAlphaRle?: Uint8Array | null;
  regionMap?: RegionIdMap | null;
  coloringPageId?: string | null;
  coloringLayout?: T.ColoringPlacementLayout | null;
}

/** RLE-compresses L1 paint layers (and L2 coloring lines) and releases their IOSurface backing stores during Movie Replay (`CANVAS-MEM-01 <= 96 MB`). */
export function hibernateStackL1Op(
  s: StackInternalState,
  releaseTransientCaches: () => void
): HibernatedL1State | null {
  if (typeof document === 'undefined' || s.layers.length === 0) return null;
  releaseTransientCaches();
  const w = s.logicalWidth;
  const h = s.logicalHeight;
  const layerCount = s.layers.length;
  const layersRle: Array<Uint8Array | null> = [];
  const lineArt = s.coloring?.getLineArtCanvas?.() ?? null;
  const coloringPageId = s.coloring?.getActivePageId?.() ?? null;
  const regionMap = s.coloring?.getRegionMap?.() ?? null;
  const coloringLayout = s.coloring?.getPlacementLayout?.() ?? null;
  let lineArtAlphaRle: Uint8Array | null = null;
  const staging = document.createElement('canvas');
  staging.width = w;
  staging.height = h;
  try {
    const sCtx = staging.getContext('2d', { willReadFrequently: true });
    if (!sCtx) return null;
    for (let i = 0; i < layerCount; i++) {
      if (!s.layerHasPixels[i] || !s.layers[i] || s.layers[i].width <= 0) {
        layersRle.push(null);
        continue;
      }
      sCtx.clearRect(0, 0, w, h);
      sCtx.drawImage(s.layers[i], 0, 0, w, h);
      const raw = sCtx.getImageData(0, 0, w, h).data;
      layersRle.push(compressRgba32(new Uint32Array(raw.buffer, raw.byteOffset, w * h)));
    }
    if (lineArt && coloringPageId && regionMap && lineArt.width === w && lineArt.height === h) {
      sCtx.clearRect(0, 0, w, h);
      sCtx.drawImage(lineArt, 0, 0, w, h);
      lineArtAlphaRle = encodeColoringInkAlpha(sCtx.getImageData(0, 0, w, h).data);
    }
  } finally {
    staging.width = 0;
    staging.height = 0;
    disposeRleScratch();
  }
  for (let i = 0; i < layerCount; i++) {
    s.registry.releaseCanvas(`l1-layer-${i}`);
  }
  if (lineArtAlphaRle) {
    s.registry.releaseCanvas('l2-coloring-lines');
  }
  s.layers.length = 0;
  s.layerCtxs.length = 0;
  return {
    width: w,
    height: h,
    layerCount,
    layersRle,
    lineArtAlphaRle,
    regionMap,
    coloringPageId,
    coloringLayout: coloringLayout ? { ...coloringLayout } : null,
  };
}

/** Restores hibernated L1 paint layers (and L2 coloring lines) back into `CanvasSurfaceRegistry` after Movie Replay closes. */
export function wakeStackL1Op(
  hibernated: HibernatedL1State | null,
  s: StackInternalState,
  ensureLayerCount: (count: number, preservePixels: boolean) => void
): void {
  if (!hibernated) return;
  const { width, height, layerCount, layersRle } = hibernated;
  s.layers.length = 0;
  s.layerCtxs.length = 0;
  ensureLayerCount(layerCount, false);
  const staging = document.createElement('canvas');
  staging.width = width;
  staging.height = height;
  try {
    const sCtx = staging.getContext('2d', { willReadFrequently: true });
    for (let i = 0; i < layersRle.length; i++) {
      const rle = layersRle[i];
      const ctx = s.layerCtxs[i];
      if (!rle || !ctx || !sCtx) continue;
      const img = sCtx.createImageData(width, height);
      decompressRgba32Into(rle, new Uint32Array(img.data.buffer));
      sCtx.putImageData(img, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(staging, 0, 0);
    }
  } finally {
    staging.width = 0;
    staging.height = 0;
  }
  if (
    hibernated.coloringPageId &&
    hibernated.lineArtAlphaRle &&
    hibernated.regionMap &&
    s.coloring &&
    typeof s.coloring.restoreOriginLineArt === 'function'
  ) {
    s.coloring.restoreOriginLineArt(
      width,
      height,
      hibernated.lineArtAlphaRle,
      hibernated.regionMap,
      hibernated.coloringPageId,
      hibernated.coloringLayout ?? null,
      s.registry
    );
  }
}

export interface L1HibernationSlot {
  state: HibernatedL1State | null;
}

export function performStackHibernateSlotOp(
  slot: L1HibernationSlot,
  s: StackInternalState,
  releaseTransientCaches: () => void
): void {
  if (!slot.state) slot.state = hibernateStackL1Op(s, releaseTransientCaches);
}

export function performStackWakeSlotOp(
  slot: L1HibernationSlot,
  s: StackInternalState,
  ensureLayerCount: (count: number, preservePixels: boolean) => void,
  redraw: () => void
): void {
  if (!slot.state) return;
  const h = slot.state;
  slot.state = null;
  wakeStackL1Op(h, s, ensureLayerCount);
  redraw();
}

export function captureInitialSnapshotFieldsOp(s: StackInternalState): {
  initialWidth: number;
  initialHeight: number;
  initialPaper: T.PaperId;
  initialColoringPageId: string | null;
  initialColoringLayout: T.ColoringPlacementLayout | null;
} {
  const pl = s.coloring.getPlacementLayout();
  return {
    initialWidth: s.logicalWidth,
    initialHeight: s.logicalHeight,
    initialPaper: s.activePaper,
    initialColoringPageId: s.coloring.getActivePageId(),
    initialColoringLayout: pl ? { ...pl } : null,
  };
}

export function performStackResetAndMetaOp(
  s: StackInternalState,
  meta: {
    width: number;
    height: number;
    paperId: T.PaperId;
    coloringLayout: T.ColoringPlacementLayout | null;
  }
): {
  initialWidth: number;
  initialHeight: number;
  initialPaper: T.PaperId;
  initialColoringLayout: T.ColoringPlacementLayout | null;
  symmetryMode: T.SymmetryMode;
  transientShapePreview: null;
  activePatternId: null;
  restoredFromTileBundle: false;
} {
  s.symmetryMode = 'none';
  s.transientShapePreview = null;
  s.activePatternId = null;
  s.wetPool.setSymmetryWarmReserve(false);
  return {
    initialWidth: meta.width,
    initialHeight: meta.height,
    initialPaper: meta.paperId,
    initialColoringLayout: meta.coloringLayout,
    symmetryMode: 'none',
    transientShapePreview: null,
    activePatternId: null,
    restoredFromTileBundle: false,
  };
}

export function buildStackReplayArgsOp(
  runnerHost: CommandRunnerHost,
  history: CommandHistory,
  layerHasPixels: boolean[],
  commands: readonly T.StudioCommand[],
  tier: T.StudioTier,
  initialColoringPageId: string | null,
  initialColoringLayout: T.ColoringPlacementLayout | undefined,
  cbs: {
    resetBlank: (t: T.StudioTier) => void;
    setInitialColoring: (p: string | null, t: T.StudioTier, l?: T.ColoringPlacementLayout) => Promise<void>;
    ensureLayers: (c: number) => void;
    loadColoring: (p: string | null, t: T.StudioTier, rec: boolean) => Promise<void>;
    renderImmediate: () => void;
  },
  isCancelled?: () => boolean
) {
  return {
    runnerHost,
    history,
    layerHasPixels,
    commands,
    tier,
    initialColoringPageId,
    initialColoringLayout,
    ...cbs,
    isCancelled,
  };
}

/** Lazily constructs and syncs `StackInternalState` outside `CanvasStack` (`ARCH-ERGONOMICS-01`). */
export function resolveStackInternalStateOp(
  cached: StackInternalState | null,
  src: Parameters<typeof createStackInternalStateBase>[0] & Partial<StackInternalState>,
  overrides: Partial<StackInternalState>
): StackInternalState {
  const s = cached ?? createStackInternalStateBase(src);
  return syncInternalStateFieldsOp(s, {
    activeLayerIndex: src.activeLayerIndex,
    initialPaper: src.initialPaper,
    activePaper: src.activePaper,
    initialColoringPageId: src.initialColoringPageId,
    initialWidth: src.initialWidth,
    initialHeight: src.initialHeight,
    lineArtVisible: src.lineArtVisible,
    logicalWidth: src.logicalWidth,
    logicalHeight: src.logicalHeight,
    displayCtx: src.displayCtx,
    ripples: src.ripples,
    baseSeed: src.baseSeed,
    zoom: src.zoom,
    panX: src.panX,
    panY: src.panY,
    symmetryMode: src.symmetryMode,
    currentTier: src.currentTier,
    selectedStickerId: src.selectedStickerId,
    activePatternId: src.activePatternId,
    transientShapePreview: src.transientShapePreview,
    ...overrides,
  });
}
