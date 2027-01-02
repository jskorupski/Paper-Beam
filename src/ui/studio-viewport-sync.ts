import { REPLAY_MAX_OPS } from '../core/constants';
import { hasReplayableCommandsAfterClear } from '../core/replay-trim';
import type { StudioPreferences, StudioTier } from '../core/types';
import { computeCoverFillZoom, computeScreenMatchedArtboard } from '../core/viewport-canvas-math';
import type { CanvasStack } from '../render/canvas-stack';
import { resolveEffectiveLayerCountForTier } from '../render/command-runner';
import { isCompactTabletViewport, isPhoneViewport, isPortraitPhoneViewport } from './a11y-focus-helpers';
import type { ArtworkSessionManager } from './artwork-session';
import { syncFolioHeaderUi } from './desk-header-and-swatches';
import { scheduleContainerScrollCue } from './desk-tool-grid';
import { syncDeskPopoverTriggers } from './desk-toolbar';
import { byId } from './dom-svg-helpers';
import { hasUserSheetMarks } from './notebook-controller';
import {
  applySelectedColorToPrefs,
  applyStudioBodyPrefs,
  buildPointerControllerParams,
  clampBrushSizeForTier,
  clampTierDowngradePrefs,
  preApplyColdBootLayoutPrefs,
  resolveFreshSheetTool,
  resolveToolAfterEyedropper,
  resolveToolForTier,
  resolveToolOnColorSelect,
  schedulePaintDishHeightVar,
  shouldHighlightSolidSwatch,
  syncBrightsRackSelection,
  syncPaintDishHeightVar,
  syncPaletteCycleButton,
  syncPaletteTabsDom,
} from './studio-pref-resolvers';

export {
  applySelectedColorToPrefs,
  applyStudioBodyPrefs,
  buildPointerControllerParams,
  clampBrushSizeForTier,
  clampTierDowngradePrefs,
  preApplyColdBootLayoutPrefs,
  resolveFreshSheetTool,
  resolveToolAfterEyedropper,
  resolveToolForTier,
  resolveToolOnColorSelect,
  schedulePaintDishHeightVar,
  shouldHighlightSolidSwatch,
  syncBrightsRackSelection,
  syncPaintDishHeightVar,
  syncPaletteCycleButton,
  syncPaletteTabsDom,
};

export interface CachedGridMetrics {
  innerWidth: number;
  innerHeight: number;
  coverRatio: number;
}

/** Computes available inner stage dimensions and aspect cover-to-fit ratio for Cover Fill UI. */
export function measureViewportGridMetrics(viewportGrid: HTMLElement, stack: CanvasStack): CachedGridMetrics {
  const gr = viewportGrid.getBoundingClientRect();
  const cs = getComputedStyle(viewportGrid);
  const padX = (Number.parseFloat(cs.paddingLeft) || 0) + (Number.parseFloat(cs.paddingRight) || 0);
  const padY = (Number.parseFloat(cs.paddingTop) || 0) + (Number.parseFloat(cs.paddingBottom) || 0);
  const innerWidth = Math.max(0, gr.width - padX);
  const innerHeight = Math.max(0, gr.height - padY);
  const dims = stack.getDimensions();
  if (innerWidth <= 20 || innerHeight <= 20 || dims.width <= 0 || dims.height <= 0) {
    return { innerWidth, innerHeight, coverRatio: 1 };
  }
  const fit = Math.min(innerWidth / dims.width, innerHeight / dims.height);
  const cover = Math.max(innerWidth / dims.width, innerHeight / dims.height);
  return { innerWidth, innerHeight, coverRatio: fit > 0 ? cover / fit : 1 };
}

/** Returns `false` for user-only detail zoom: sheets always open cleanly at 1× Fit-All without auto-zoom. */
export function shouldAutoCoverFillViewport(_coverRatio: number, _coloringPageId: string | null): boolean {
  return false;
}

/** Computes Cover Fill zoom using cached stage metrics minus pan rail width. */
export function resolveCoverFillZoomFromMetrics(metrics: CachedGridMetrics, stack: CanvasStack): number {
  const dims = stack.getDimensions();
  const slot = isPhoneViewport() || isCompactTabletViewport() ? 26 : 32;
  if (metrics.innerWidth <= 20 || metrics.innerHeight <= 20 || dims.width <= 0 || dims.height <= 0) {
    return stack.getFillZoom(slot);
  }
  return computeCoverFillZoom(metrics.innerWidth, metrics.innerHeight, dims.width, dims.height, slot);
}

/** Syncs `#studio-canvas` backing buffer directly to its rendered CSS content box to prevent stretching. */
export function syncCanvasBackingToDom(paperMat: HTMLElement, stack: CanvasStack): boolean {
  const canvasEl = byId('studio-canvas') ?? paperMat.querySelector('#studio-canvas') ?? paperMat;
  const r = canvasEl.getBoundingClientRect();
  if (r.width > 20 && r.height > 20) {
    return stack.syncDisplayViewportSize(r.width, r.height, window.devicePixelRatio || 1, {
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
    });
  }
  return false;
}

/** Matches display backing resolution and triggers non-destructive orientation resizing/expansion. */
function syncPaperMatAndEmptyArtboard(params: {
  paperMat: HTMLElement;
  viewportGrid: HTMLElement;
  stack: CanvasStack;
  tier: StudioTier;
  canResizeBlankSheet: boolean;
  canExpandActiveSheet?: boolean;
  allowRotationExpand?: boolean;
  allowSameOrientationFit?: boolean;
  isSheetLoading?: boolean;
  hasUserMarks?: boolean;
  hasUndoHistory?: boolean;
  activeColoringPageId?: string | null;
  onEmptyColoringOrientationChange?: (width: number, height: number) => void;
  onExpandedArtboard?: () => void;
}): { metrics: CachedGridMetrics } {
  syncCanvasBackingToDom(params.paperMat, params.stack);
  const metrics = measureViewportGridMetrics(params.viewportGrid, params.stack);
  const zoomed = params.stack.getZoom() > 1.01;
  if (!zoomed && !params.isSheetLoading && metrics.innerWidth > 20 && metrics.innerHeight > 20) {
    let resized = false;
    const current = params.stack.getDimensions();
    if (params.canResizeBlankSheet) {
      const target = computeScreenMatchedArtboard(metrics.innerWidth, metrics.innerHeight);
      if (current.width !== target.width || current.height !== target.height) {
        params.stack.resizeArtboard(target.width, target.height, params.tier);
        resized = true;
      }
    } else if (
      params.allowRotationExpand &&
      params.canExpandActiveSheet &&
      params.activeColoringPageId &&
      !params.activeColoringPageId.startsWith('custom-coloring-') &&
      !params.hasUserMarks &&
      !params.hasUndoHistory
    ) {
      const target = computeScreenMatchedArtboard(metrics.innerWidth, metrics.innerHeight);
      const dispAr = metrics.innerWidth / metrics.innerHeight;
      const curAr = current.width / current.height;
      if (Math.max(dispAr / curAr, curAr / dispAr) > 1.035) {
        params.onEmptyColoringOrientationChange?.(target.width, target.height);
        resized = true;
      }
    } else if (
      (params.allowRotationExpand || params.allowSameOrientationFit) &&
      params.canExpandActiveSheet &&
      (params.hasUserMarks ||
        params.hasUndoHistory ||
        Boolean(params.activeColoringPageId?.startsWith('custom-coloring-')))
    ) {
      const expanded = params.stack.syncSameOrientationFreehandForViewport(
        metrics.innerWidth,
        metrics.innerHeight,
        params.tier
      );
      if (expanded) {
        params.onExpandedArtboard?.();
        resized = true;
      }
    }
    if (resized) {
      params.stack.invalidateCachedRect();
      return { metrics: measureViewportGridMetrics(params.viewportGrid, params.stack) };
    }
  }
  return { metrics };
}

/** Coordinates safe artboard resizing, orientation rotation expansion, and final backing sync. */
function syncStudioViewportLayout(params: {
  shell: HTMLElement;
  paperMat: HTMLElement;
  viewportGrid: HTMLElement;
  stack: CanvasStack;
  tier: StudioTier;
  lastActiveArtworkId: string | undefined;
  stickerStudioOpen: boolean;
  hasUserMarks: boolean;
  hasUndoHistory?: boolean;
  isSheetLoading: boolean;
  allowRotationExpand: boolean;
  allowSameOrientationFit?: boolean;
  prevMetrics: CachedGridMetrics;
  onEmptyColoringOrientationChange: (width: number, height: number) => void;
  onExpandedArtboard: () => void;
  onBeforeSync?: () => void;
  onAfterSync: (coverChanged: boolean) => boolean;
}): { metrics: CachedGridMetrics } {
  params.onBeforeSync?.();
  const ready =
    (params.shell.dataset.restored === 'true' || !params.lastActiveArtworkId) &&
    !params.stickerStudioOpen &&
    !document.querySelector('dialog[open]');
  const activeColoringId = params.stack.getActiveColoringPageId();
  const hasHistory = Boolean(params.hasUndoHistory);
  const prevCover = params.prevMetrics.coverRatio > 1.18;
  const { metrics } = syncPaperMatAndEmptyArtboard({
    paperMat: params.paperMat,
    viewportGrid: params.viewportGrid,
    stack: params.stack,
    tier: params.tier,
    canResizeBlankSheet: ready && !params.hasUserMarks && !activeColoringId && !hasHistory,
    canExpandActiveSheet: ready,
    allowRotationExpand: ready && params.allowRotationExpand,
    allowSameOrientationFit: ready && Boolean(params.allowSameOrientationFit),
    isSheetLoading: params.isSheetLoading,
    hasUserMarks: params.hasUserMarks,
    hasUndoHistory: hasHistory,
    activeColoringPageId: activeColoringId,
    onEmptyColoringOrientationChange: params.onEmptyColoringOrientationChange,
    onExpandedArtboard: params.onExpandedArtboard,
  });
  const layoutShifted = Boolean(params.onAfterSync(metrics.coverRatio > 1.18 !== prevCover));
  // Re-sync display backing only when header/pan-rail changes inside `onAfterSync` altered the canvas box
  if (layoutShifted) {
    syncCanvasBackingToDom(params.paperMat, params.stack);
  }
  schedulePaintDishHeightVar(params.shell);
  return { metrics };
}

export interface StudioViewportObserverHandle {
  scheduleViewportSync: (isWindowResize?: boolean) => void;
  flushPendingViewportFit: () => void;
  markPendingViewportFit: () => void;
  dispose: () => void;
}

/** Attaches rAF-coalesced resize observers plus settled orientation-change detection and blocked-fit latch. */
function attachStudioViewportObservers(params: {
  paperMat: HTMLElement;
  rack: HTMLElement;
  stack: CanvasStack;
  syncDisplay: (allowRotationExpand: boolean) => void;
  isBlocked?: () => boolean;
  onEscape: () => void;
  onScrollOrResize?: () => void;
  onLayoutInvalidated?: () => void;
  onHideFlush?: () => void;
}): StudioViewportObserverHandle {
  const abort = new AbortController();
  const { signal } = abort;
  const readVisualH = () => Math.round(window.visualViewport?.height ?? window.innerHeight);
  const readMatSize = () => {
    const r = params.paperMat.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height) };
  };
  let resizeRaf = 0;
  let rotationSettleTimer = 0;
  let pendingWindowResize = false;
  let lastVpW = window.innerWidth;
  let lastVpH = window.innerHeight;
  let lastVisualH = readVisualH();
  let lastMatW = 0;
  let lastMatH = 0;
  let pendingViewportFit = false;

  const isCurrentlyBlocked = () => Boolean(params.isBlocked?.());
  const runSettledFit = () => {
    rotationSettleTimer = 0;
    if (signal.aborted) return;
    lastVpW = window.innerWidth;
    lastVpH = window.innerHeight;
    lastVisualH = readVisualH();
    const mat = readMatSize();
    lastMatW = mat.w;
    lastMatH = mat.h;
    if (isCurrentlyBlocked()) {
      pendingViewportFit = true;
      return;
    }
    pendingViewportFit = false;
    params.syncDisplay(true);
  };

  const markPendingViewportFit = () => {
    pendingViewportFit = true;
  };

  const flushPendingViewportFit = () => {
    if (signal.aborted || isCurrentlyBlocked()) return;
    const mat = readMatSize();
    const matChanged = Math.abs(mat.w - lastMatW) > 1 || Math.abs(mat.h - lastMatH) > 1;
    if (!pendingViewportFit && !matChanged) return;
    window.clearTimeout(rotationSettleTimer);
    rotationSettleTimer = 0;
    lastMatW = mat.w;
    lastMatH = mat.h;
    pendingViewportFit = false;
    params.stack.invalidateCachedRect();
    params.onLayoutInvalidated?.();
    params.syncDisplay(true);
  };

  const scheduleViewportSync = (isWindowResize = false) => {
    if (signal.aborted) return;
    params.stack.invalidateCachedRect();
    params.onLayoutInvalidated?.();
    if (isWindowResize) {
      pendingWindowResize = true;
      if (isCurrentlyBlocked()) pendingViewportFit = true;
    }
    if (resizeRaf !== 0) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      if (signal.aborted) return;
      const hadWindowResize = pendingWindowResize;
      pendingWindowResize = false;
      const curW = window.innerWidth;
      const curH = window.innerHeight;
      const curVisualH = readVisualH();
      const mat = readMatSize();
      const vpChanged = curW !== lastVpW || curH !== lastVpH || curVisualH !== lastVisualH;
      const matChanged =
        mat.w > 20 && mat.h > 20 && (Math.abs(mat.w - lastMatW) > 1 || Math.abs(mat.h - lastMatH) > 1);
      if (hadWindowResize || vpChanged || matChanged) {
        if (isCurrentlyBlocked()) pendingViewportFit = true;
        lastVpW = curW;
        lastVpH = curH;
        lastVisualH = curVisualH;
        lastMatW = mat.w;
        lastMatH = mat.h;
        window.clearTimeout(rotationSettleTimer);
        rotationSettleTimer = window.setTimeout(runSettledFit, 110);
      }
      params.syncDisplay(false);
    });
  };

  const toolRailEl = byId('tool-rail');
  toolRailEl?.addEventListener('scroll', () => scheduleContainerScrollCue(toolRailEl), {
    passive: true,
    signal,
  });
  params.rack.addEventListener('scroll', () => scheduleContainerScrollCue(params.rack), {
    passive: true,
    signal,
  });
  window.addEventListener(
    'orientationchange',
    () => {
      if (isCurrentlyBlocked()) pendingViewportFit = true;
      window.clearTimeout(rotationSettleTimer);
      rotationSettleTimer = window.setTimeout(runSettledFit, 95);
    },
    { passive: true, signal }
  );
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
        params.onEscape();
      }
    },
    { signal }
  );
  let matObserver: ResizeObserver | null = null;
  let trayObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    matObserver = new ResizeObserver(() => scheduleViewportSync(false));
    matObserver.observe(params.paperMat);
    const canvasEl = params.stack.getDisplayCanvas();
    if (canvasEl && canvasEl !== params.paperMat) {
      matObserver.observe(canvasEl);
    }
    const colorTrayEl = byId('color-tray-popover');
    if (colorTrayEl) {
      trayObserver = new ResizeObserver(() => schedulePaintDishHeightVar());
      trayObserver.observe(colorTrayEl);
    }
  }
  if (params.onHideFlush) {
    const flushOnHide = params.onHideFlush;
    window.addEventListener('pagehide', flushOnHide, { passive: true, signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState === 'hidden') flushOnHide();
      },
      { passive: true, signal }
    );
  }
  return {
    scheduleViewportSync,
    flushPendingViewportFit,
    markPendingViewportFit,
    dispose: () => {
      abort.abort();
      if (resizeRaf !== 0) {
        cancelAnimationFrame(resizeRaf);
        resizeRaf = 0;
      }
      window.clearTimeout(rotationSettleTimer);
      rotationSettleTimer = 0;
      matObserver?.disconnect();
      trayObserver?.disconnect();
    },
  };
}

/**
 * Mounts `#btn-stay-inside`, `#btn-phone-zoom`, and `#btn-layers` cleanly per viewport:
 * - Desktop / Large Tablet: `#folio-controls` (`#folio-header`)
 * - Compact Tablet & Phone Landscape: `#compact-top-context` inside `#top-calm-bar` (`0px` `#folio-header`)
 * - Phone Portrait (`>= 405px`): `#btn-stay-inside` + icon-only `#btn-layers` in `#compact-top-context` (Layers tucked during Coloring `< 510px`),
 *   and `#btn-phone-zoom` floating top-right inside `.paper-mat` only while zoomed
 * - Phone Portrait (`<= 404px`): `#btn-stay-inside` + `#btn-phone-zoom` floating in `.paper-mat`
 */
export function syncSheetContextMounts(hasColoring: boolean): void {
  const phone = isPhoneViewport();
  const compactTablet = isCompactTabletViewport();
  const w = window.innerWidth;
  const phoneLandscape = phone && !isPortraitPhoneViewport();
  const topContext = byId('compact-top-context');
  const folioControls = byId('folio-controls');
  const paperMat = document.querySelector<HTMLElement>('.paper-mat');
  if (!topContext || !folioControls || !paperMat) return;

  const stayBtn = byId('btn-stay-inside');
  const zoomBtn = byId('btn-phone-zoom');
  const layersBtn = byId('btn-layers');

  const mount = (el: HTMLElement | null, parent: HTMLElement) => {
    if (el && el.parentElement !== parent) parent.appendChild(el);
  };

  if (compactTablet || phoneLandscape) {
    mount(stayBtn, topContext);
    mount(zoomBtn, topContext);
    mount(layersBtn, topContext);
    delete topContext.dataset.hideLayers;
    return;
  }

  if (phone) {
    if (w >= 405) {
      mount(stayBtn, topContext);
      mount(layersBtn, topContext);
      if (w < 510 && hasColoring) topContext.dataset.hideLayers = 'true';
      else delete topContext.dataset.hideLayers;
    } else {
      mount(stayBtn, paperMat);
      mount(layersBtn, folioControls);
      delete topContext.dataset.hideLayers;
    }
    mount(zoomBtn, paperMat);
    return;
  }

  delete topContext.dataset.hideLayers;
  mount(stayBtn, folioControls);
  mount(zoomBtn, folioControls);
  mount(layersBtn, folioControls);
}

/** Syncs folio header, compact context mounts, replay/clear state, and surprise roller visibility. */
export function syncStudioColoringHeaderOp(opts: {
  stack: CanvasStack;
  session: ArtworkSessionManager;
  prefs: StudioPreferences;
  activeArtworkId: string;
  storedCommandCount: number;
  coverRatio: number;
  hasSelectedSticker: boolean;
  syncSurpriseRoller?: (hasMarks: boolean) => void;
}): void {
  const coloringPageId = opts.stack.getActiveColoringPageId();
  syncSheetContextMounts(coloringPageId !== null);
  const dims = opts.stack.getDimensions();
  const hasMarks = hasUserSheetMarks(opts.stack);
  const liveCmds = opts.stack.history.getActiveCommands();
  const opCount = Math.max(
    opts.storedCommandCount,
    opts.session.getArtworkCommandCursor(opts.activeArtworkId),
    liveCmds.length
  );
  const canReplay =
    opts.session.isArtworkReplaySupported(opts.activeArtworkId) &&
    opCount <= REPLAY_MAX_OPS &&
    (hasMarks || (liveCmds.length > 0 && hasReplayableCommandsAfterClear(liveCmds)));
  const canClear = opts.prefs.tier === 'play' ? hasMarks : opts.stack.hasActiveLayerPixels();
  const activeLayerIndex = opts.stack.getActiveLayerIndex();
  const rawLayerCount = opts.stack.getLayerCount();
  const layerHasPixels = opts.stack.getLayerHasPixels();
  const layerVisible = opts.stack.getLayerVisibility();
  const effectiveLayerCount = Math.max(
    resolveEffectiveLayerCountForTier(opts.prefs.tier, rawLayerCount, layerHasPixels),
    opts.prefs.tier === 'play' ? 1 : Math.min(rawLayerCount, activeLayerIndex + 1)
  );
  const hasVisibleUpperLayer = layerHasPixels.some(
    (hasPx, idx) => idx > activeLayerIndex && hasPx && layerVisible[idx] !== false
  );
  syncFolioHeaderUi({
    prefs: opts.prefs,
    coloringPageId,
    symmetryMode: opts.stack.getSymmetryMode(),
    layerIndex: activeLayerIndex,
    layerCount: effectiveLayerCount,
    hasVisibleUpperLayer,
    zoom: opts.stack.getZoom(),
    coverRatio: opts.coverRatio,
    canReplay,
    canClear,
    lineArtVisible: opts.stack.isLineArtVisible(),
    isPortraitSheet: dims.height >= dims.width,
    hasSelectedSticker: opts.hasSelectedSticker,
  });
  opts.syncSurpriseRoller?.(hasMarks || opts.storedCommandCount > 0);
}

/** Shows docked color tray / desk menu on tablets+desktop and hides on phone reset. */
export function syncColorTrayForViewport(hasColoring: boolean, resetPhoneHidden: boolean): void {
  const phone = isPhoneViewport();
  syncSheetContextMounts(hasColoring);
  for (const id of ['color-tray-popover', 'desk-menu-popover']) {
    const el = byId(id);
    if (!el) continue;
    if (!phone) el.hidden = false;
    else if (resetPhoneHidden) el.hidden = true;
  }
  syncDeskPopoverTriggers();
  schedulePaintDishHeightVar();
}

/** Wires viewport resize observers, blocked-fit latching, sticker drawer flush, and dialog close guard. */
export function wireStudioViewportLifecycle(params: {
  shell: HTMLElement;
  paperMat: HTMLElement;
  viewportGrid: HTMLElement;
  rack: HTMLElement;
  stack: CanvasStack;
  getPrefs: () => StudioPreferences;
  getStoredCommandCount: () => number;
  getPrevMetrics: () => CachedGridMetrics;
  setPrevMetrics: (m: CachedGridMetrics) => void;
  isStickerDrawerOpen: () => boolean;
  setStickerVisibilityCb: (cb: (open: boolean) => void) => void;
  isSheetLoading: () => boolean;
  isPointerDragging?: () => boolean;
  onEmptyColoringOrientationChange: (w: number, h: number) => void;
  onExpandedArtboard: () => void;
  onViewportClassCheck: () => void;
  syncPanRail: () => boolean;
  syncColoringUi: () => void;
  onEscape: () => void;
  onHideFlush: () => void;
  onStickerDrawerOpen?: () => void;
  onLayoutInvalidated?: () => void;
  installGuard: (onResize: () => void, onClose: () => void) => { dispose: () => void } | undefined;
}): {
  syncDisplay: (allowRotationExpand?: boolean, allowSameOrientationFit?: boolean) => void;
  flushPendingViewportFit: () => void;
  markPendingViewportFit: () => void;
  dispose: () => void;
} {
  const syncDisplay = (allowRotationExpand = false, allowSameOrientationFit = false) => {
    const next = syncStudioViewportLayout({
      shell: params.shell,
      paperMat: params.paperMat,
      viewportGrid: params.viewportGrid,
      stack: params.stack,
      tier: params.getPrefs().tier,
      lastActiveArtworkId: params.getPrefs().lastActiveArtworkId,
      stickerStudioOpen: params.isStickerDrawerOpen(),
      hasUserMarks: hasUserSheetMarks(params.stack),
      hasUndoHistory: params.stack.canUndo() || params.stack.canRedo() || params.getStoredCommandCount() > 0,
      isSheetLoading: params.isSheetLoading(),
      allowRotationExpand,
      allowSameOrientationFit,
      prevMetrics: params.getPrevMetrics(),
      onEmptyColoringOrientationChange: params.onEmptyColoringOrientationChange,
      onExpandedArtboard: params.onExpandedArtboard,
      onBeforeSync: params.onViewportClassCheck,
      onAfterSync: (coverChanged) => {
        const railsChanged = Boolean(params.syncPanRail());
        if (coverChanged) params.syncColoringUi();
        return railsChanged || coverChanged;
      },
    });
    params.setPrevMetrics(next.metrics);
    params.onLayoutInvalidated?.();
  };
  const vpObs = attachStudioViewportObservers({
    paperMat: params.paperMat,
    rack: params.rack,
    stack: params.stack,
    syncDisplay,
    isBlocked: () =>
      Boolean(document.querySelector('dialog[open]')) ||
      params.isStickerDrawerOpen() ||
      params.isSheetLoading() ||
      params.stack.getZoom() > 1.01 ||
      params.stack.getActiveStrokeCount() > 0 ||
      Boolean(params.isPointerDragging?.()),
    onEscape: params.onEscape,
    onLayoutInvalidated: params.onLayoutInvalidated,
    onHideFlush: params.onHideFlush,
  });
  params.setStickerVisibilityCb((open) => {
    if (open) {
      params.onStickerDrawerOpen?.();
      return;
    }
    params.stack.invalidateCachedRect();
    syncCanvasBackingToDom(params.paperMat, params.stack);
    params.onLayoutInvalidated?.();
    vpObs.flushPendingViewportFit();
  });
  const guardHandle = params.installGuard(
    () => vpObs.scheduleViewportSync(true),
    () => vpObs.flushPendingViewportFit()
  );
  return {
    syncDisplay,
    flushPendingViewportFit: vpObs.flushPendingViewportFit,
    markPendingViewportFit: vpObs.markPendingViewportFit,
    dispose: () => {
      vpObs.dispose();
      guardHandle?.dispose();
    },
  };
}
