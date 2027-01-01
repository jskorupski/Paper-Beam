import type { HapticsController } from '../audio/haptics';
import type { SoundEngine } from '../audio/sound-engine';
import { resolveEffectiveToolEdge, resolveEffectiveToolOpacity, SIZE_PEBBLE_PX } from '../core/brush-math';
import { REPLAY_MAX_OPS } from '../core/constants';
import { hasReplayableCommandsAfterClear } from '../core/replay-trim';
import type { BrushToolId, StudioMode, StudioPreferences, StudioTier } from '../core/types';
import { computeCoverFillZoom, computeScreenMatchedArtboard } from '../core/viewport-canvas-math';
import type { CanvasStack } from '../render/canvas-stack';
import { resolveEffectiveLayerCountForTier } from '../render/command-runner';
import type { ArtworkSessionManager } from './artwork-session';
import {
  clampPickerRememberedBrushes,
  isCompactTabletViewport,
  isPhoneViewport,
  isPortraitPhoneViewport,
  type PaletteTabId,
  scheduleContainerScrollCue,
  setElementHidden,
  shouldHighlightSolidSwatch,
  syncActiveColorVar,
  syncDeskPopoverTriggers,
  syncFolioHeaderUi,
} from './desk-toolbar';
import { hasUserSheetMarks } from './notebook-controller';
import type { ParentGateModal } from './parent-gate-modal';
import { applyThemePreference } from './theme-controller';

export { shouldHighlightSolidSwatch };

const PLAY_TOOLS = new Set<BrushToolId>([
  'crayon',
  'marker',
  'watercolor',
  'rainbow_glitter',
  'chalk',
  'spray',
  'bucket',
  'eraser',
]);
const CREATE_TOOLS = new Set<BrushToolId>([...PLAY_TOOLS, 'eyedropper', 'pattern_brush']);

const NON_MARKING_TOOLS = new Set<BrushToolId>(['eraser', 'eyedropper', 'smudge']);

/** Resolves pointer-controller drawing and pinch-zoom parameters from current preferences & zoom state. */
export function buildPointerControllerParams(p: StudioPreferences, stack: CanvasStack) {
  return {
    tier: p.tier,
    tool: p.activeTool,
    subMode: p.rainbowSubMode,
    color: p.activeColor,
    sizePx: p.brushSizePx,
    opacity: resolveEffectiveToolOpacity(p),
    brushEdge: resolveEffectiveToolEdge(p),
    pinchZoomEnabled: p.tier !== 'play',
    allowTwoFingerPan: stack.getZoom() > 1,
    maxPinchZoom: p.tier === 'play' ? 2.5 : 4,
  };
}

/** Downgrades Studio/Create-only brushes cleanly to `'crayon'` when entering an earlier tier. */
export function resolveToolForTier(tier: StudioTier, tool: BrushToolId): BrushToolId {
  if (tier === 'play' && !PLAY_TOOLS.has(tool)) return 'crayon';
  if (tier === 'create' && !CREATE_TOOLS.has(tool)) return 'crayon';
  return tool;
}

/** Resolves the active tool after picking a solid swatch (exiting Rainbow Swirl & Pattern Brush safely per tier). */
export function resolveToolOnColorSelect(
  tier: StudioTier,
  activeTool: BrushToolId,
  rainbowSubMode: StudioPreferences['rainbowSubMode'],
  previousDrawingTool: BrushToolId
): BrushToolId {
  const isRainbowSwirl = activeTool === 'rainbow_glitter' && rainbowSubMode === 'rainbow';
  const isPatternBrush = activeTool === 'pattern_brush';
  if (!isRainbowSwirl && !isPatternBrush) return activeTool;
  const candidate =
    previousDrawingTool === 'eraser' ||
    previousDrawingTool === 'eyedropper' ||
    previousDrawingTool === 'smudge' ||
    previousDrawingTool === 'bucket' ||
    previousDrawingTool === 'rainbow_glitter' ||
    previousDrawingTool === 'pattern_brush'
      ? 'crayon'
      : previousDrawingTool;
  return resolveToolForTier(tier, candidate);
}

/** Resolves the active tool after an Eyedropper sample, clamped to the current tier. */
export function resolveToolAfterEyedropper(tier: StudioTier, previousDrawingTool: BrushToolId): BrushToolId {
  return resolveToolForTier(tier, previousDrawingTool === 'eyedropper' ? 'crayon' : previousDrawingTool);
}

/** Syncs Brights / Softs / Mix palette tab buttons and returns the tier-clamped active tab. */
export function syncPaletteTabsDom(
  tier: StudioTier,
  activeTab: PaletteTabId,
  rack: HTMLElement
): PaletteTabId {
  const nextTab: PaletteTabId = tier !== 'studio' && activeTab === 'mix' ? 'brights' : activeTab;
  const isMix = tier === 'studio' && nextTab === 'mix';
  for (const tabBtn of document.querySelectorAll<HTMLButtonElement>('[data-palette-tab]')) {
    const active = tabBtn.dataset.paletteTab === nextTab;
    tabBtn.classList.toggle('active', active);
    tabBtn.setAttribute('aria-selected', active ? 'true' : 'false');
  }
  syncPaletteCycleButton(nextTab);
  setElementHidden(rack, isMix);
  return nextTab;
}

/** Clamps brush diameter when downgrading to Play (`<= L = 48px`, `TIER-ISOLATION-01`). */
export function clampBrushSizeForTier(tier: StudioTier, brushSizePx: number): number {
  return tier === 'play' ? Math.min(brushSizePx, SIZE_PEBBLE_PX.l) : brushSizePx;
}

/** Applies centralized tier-downgrade isolation to preferences and remembered picker brushes. */
export function clampTierDowngradePrefs(
  tier: StudioTier,
  prefs: StudioPreferences,
  previousDrawingTool: BrushToolId
): BrushToolId {
  prefs.tier = tier;
  prefs.activeTool = resolveToolForTier(tier, prefs.activeTool);
  prefs.brushSizePx = clampBrushSizeForTier(tier, prefs.brushSizePx);
  clampPickerRememberedBrushes((tool) => resolveToolForTier(tier, tool));
  return resolveToolForTier(tier, previousDrawingTool);
}

/** Resets Eraser/Eyedropper/Smudge back to the child's prior marking brush on fresh sheets. */
export function resolveFreshSheetTool(
  tier: StudioTier,
  activeTool: BrushToolId,
  previousDrawingTool: BrushToolId
): BrushToolId {
  const candidate = NON_MARKING_TOOLS.has(activeTool)
    ? NON_MARKING_TOOLS.has(previousDrawingTool)
      ? 'crayon'
      : previousDrawingTool
    : activeTool;
  return resolveToolForTier(tier, candidate);
}

/** Updates prefs + stack pattern state for a solid swatch or Mixer color selection. */
export function applySelectedColorToPrefs(
  prefs: StudioPreferences,
  stack: CanvasStack,
  hex: string,
  previousDrawingTool: BrushToolId,
  recentColors: string[],
  continuous: boolean
): { recentColors: string[]; uiChanged: boolean } {
  prefs.activeColor = hex;
  const hadPattern = stack.getActivePatternId() !== null;
  if (hadPattern) stack.setActivePattern(null);
  const nextTool = resolveToolOnColorSelect(
    prefs.tier,
    prefs.activeTool,
    prefs.rainbowSubMode,
    previousDrawingTool
  );
  const toolChanged = nextTool !== prefs.activeTool;
  prefs.activeTool = nextTool;
  if (continuous) {
    return { recentColors, uiChanged: hadPattern || toolChanged };
  }
  const nextRecent = [hex, ...recentColors.filter((c) => c.toUpperCase() !== hex.toUpperCase())].slice(0, 6);
  return { recentColors: nextRecent, uiChanged: true };
}

/** Highlights the matching solid swatch or Rainbow Swirl pill in the active swatch rack. */
export function syncBrightsRackSelection(
  rack: HTMLElement,
  hex: string,
  prefs: StudioPreferences,
  hasActivePattern = false
): void {
  const targetHex = hex.toUpperCase();
  const allowColorActive = shouldHighlightSolidSwatch(
    prefs.activeTool,
    prefs.rainbowSubMode,
    hasActivePattern
  );
  const rainbowSwirlActive = prefs.activeTool === 'rainbow_glitter' && prefs.rainbowSubMode === 'rainbow';
  for (const btn of rack.querySelectorAll<HTMLButtonElement>('.swatch-btn')) {
    const active =
      btn.dataset.swatchId === 'rainbow-swirl'
        ? rainbowSwirlActive
        : allowColorActive && btn.dataset.swatchHex === targetHex;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

const lastAppliedThemeHc = new WeakMap<HTMLElement, { theme: string; hc: boolean }>();

/** Pre-applies tier, theme, a11y classes, `--app-height`, and docked tray visibility before cold-boot measurement. */
export function preApplyColdBootLayoutPrefs(shell: HTMLElement, prefs: StudioPreferences): void {
  shell.dataset.tier = prefs.tier;
  shell.dataset.mode = 'draw';
  applyThemePreference(prefs.themePreference, prefs.highContrast);
  document.body.classList.toggle('high-contrast', prefs.highContrast);
  document.body.classList.toggle('reduced-motion', prefs.reducedMotion);
  document.body.classList.toggle('color-shape-helpers', prefs.colorShapeHelpers);
  document.body.classList.toggle('left-handed', prefs.leftHanded);
  if (typeof window !== 'undefined') {
    const h = window.visualViewport?.height ?? window.innerHeight;
    if (h > 0) document.documentElement.style.setProperty('--app-height', `${Math.round(h)}px`);
    if (!isPhoneViewport()) {
      for (const id of ['color-tray-popover', 'desk-menu-popover']) {
        const el = document.getElementById(id);
        if (el) el.hidden = false;
      }
    }
  }
}

/** Applies tier, theme, accessibility body flags, audio/haptics state, and active color vars. */
export function applyStudioBodyPrefs(params: {
  shell: HTMLElement;
  prefs: StudioPreferences;
  mode: StudioMode;
  sound: SoundEngine;
  haptics: HapticsController;
  parentGate: ParentGateModal;
  stack?: CanvasStack;
}): void {
  const { shell, prefs, mode, sound, haptics, parentGate, stack } = params;
  shell.dataset.tier = prefs.tier;
  shell.dataset.mode = mode;
  syncActiveColorVar(shell, prefs.activeColor);
  applyThemePreference(prefs.themePreference, prefs.highContrast);
  const nextTheme = document.documentElement.dataset.theme ?? '';
  const prev = lastAppliedThemeHc.get(shell);
  const visualThemeChanged =
    prev !== undefined && (prev.theme !== nextTheme || prev.hc !== prefs.highContrast);
  lastAppliedThemeHc.set(shell, { theme: nextTheme, hc: prefs.highContrast });
  document.body.classList.toggle('high-contrast', prefs.highContrast);
  document.body.classList.toggle('reduced-motion', prefs.reducedMotion);
  document.body.classList.toggle('color-shape-helpers', prefs.colorShapeHelpers);
  document.body.classList.toggle('left-handed', prefs.leftHanded);
  sound.setEnabled(prefs.sfxEnabled);
  haptics.setEnabled(prefs.hapticsEnabled);
  parentGate.syncFromPrefs();
  syncPaintDishHeightVar(shell);
  stack?.invalidateCachedRect();
  if (visualThemeChanged) stack?.redraw(true);
}

/** Publishes the live docked Paint Dish height onto `#app-shell` so bottom popovers clear 1- or 2-row dishes. */
export function syncPaintDishHeightVar(
  shell: HTMLElement | null = document.getElementById('app-shell')
): void {
  if (!shell) return;
  const tray = document.getElementById('color-tray-popover');
  if (!tray || tray.hidden || isPhoneViewport()) {
    shell.style.removeProperty('--paint-dish-height');
    return;
  }
  const h = Math.ceil(tray.getBoundingClientRect().height);
  if (h > 20) {
    const val = `${h}px`;
    if (shell.style.getPropertyValue('--paint-dish-height') !== val) {
      shell.style.setProperty('--paint-dish-height', val);
    }
  }
}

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
export function syncCanvasBackingToDom(paperMat: HTMLElement, stack: CanvasStack): void {
  const canvasEl =
    document.getElementById('studio-canvas') ?? paperMat.querySelector('#studio-canvas') ?? paperMat;
  const r = canvasEl.getBoundingClientRect();
  if (r.width > 20 && r.height > 20) {
    stack.syncDisplayViewportSize(r.width, r.height, window.devicePixelRatio || 1);
  }
}

/** Matches display backing resolution and triggers non-destructive orientation resizing/expansion. */
export function syncPaperMatAndEmptyArtboard(params: {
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
    const current = params.stack.getDimensions();
    if (params.canResizeBlankSheet) {
      const target = computeScreenMatchedArtboard(metrics.innerWidth, metrics.innerHeight);
      if (current.width !== target.width || current.height !== target.height) {
        params.stack.resizeArtboard(target.width, target.height, params.tier);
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
      }
    }
    params.stack.invalidateCachedRect();
    return { metrics: measureViewportGridMetrics(params.viewportGrid, params.stack) };
  }
  return { metrics };
}

/** Coordinates safe artboard resizing, orientation rotation expansion, and final backing sync. */
export function syncStudioViewportLayout(params: {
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
  onAfterSync: (coverChanged: boolean) => void;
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
  params.onAfterSync(metrics.coverRatio > 1.18 !== prevCover);
  // Re-sync display backing after header/pan-rail changes inside `onAfterSync` so DOM box never stretches
  syncCanvasBackingToDom(params.paperMat, params.stack);
  syncPaintDishHeightVar(params.shell);
  params.stack.invalidateCachedRect();
  return { metrics };
}

export interface StudioViewportObserverHandle {
  scheduleViewportSync: (isWindowResize?: boolean) => void;
  flushPendingViewportFit: () => void;
  markPendingViewportFit: () => void;
}

/** Attaches rAF-coalesced resize observers plus settled orientation-change detection and blocked-fit latch. */
export function attachStudioViewportObservers(params: {
  paperMat: HTMLElement;
  rack: HTMLElement;
  stack: CanvasStack;
  syncDisplay: (allowRotationExpand: boolean) => void;
  isBlocked?: () => boolean;
  onEscape: () => void;
  onScrollOrResize?: () => void;
  onHideFlush?: () => void;
}): StudioViewportObserverHandle {
  const readVisualH = () => Math.round(window.visualViewport?.height ?? window.innerHeight);
  const readMatSize = () => {
    const r = params.paperMat.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height) };
  };
  let resizeRaf = 0;
  let rotationSettleTimer = 0;
  let lastVpW = window.innerWidth;
  let lastVpH = window.innerHeight;
  let lastVisualH = readVisualH();
  let { w: lastMatW, h: lastMatH } = readMatSize();
  let pendingViewportFit = false;

  const isCurrentlyBlocked = () => Boolean(params.isBlocked?.());
  const runSettledFit = () => {
    rotationSettleTimer = 0;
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
    if (isCurrentlyBlocked()) return;
    const mat = readMatSize();
    const matChanged = Math.abs(mat.w - lastMatW) > 1 || Math.abs(mat.h - lastMatH) > 1;
    if (!pendingViewportFit && !matChanged) return;
    window.clearTimeout(rotationSettleTimer);
    rotationSettleTimer = 0;
    lastMatW = mat.w;
    lastMatH = mat.h;
    pendingViewportFit = false;
    params.stack.invalidateCachedRect();
    params.syncDisplay(true);
  };

  const scheduleViewportSync = (isWindowResize = false) => {
    params.stack.invalidateCachedRect();
    const curW = window.innerWidth;
    const curH = window.innerHeight;
    const curVisualH = readVisualH();
    const mat = readMatSize();
    const vpChanged = curW !== lastVpW || curH !== lastVpH || curVisualH !== lastVisualH;
    const matChanged =
      mat.w > 20 && mat.h > 20 && (Math.abs(mat.w - lastMatW) > 1 || Math.abs(mat.h - lastMatH) > 1);
    if (isWindowResize || vpChanged || matChanged) {
      if (isCurrentlyBlocked()) pendingViewportFit = true;
      lastVpW = curW;
      lastVpH = curH;
      lastVisualH = curVisualH;
      lastMatW = mat.w;
      lastMatH = mat.h;
      window.clearTimeout(rotationSettleTimer);
      rotationSettleTimer = window.setTimeout(runSettledFit, 110);
    }
    if (resizeRaf !== 0) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      params.syncDisplay(false);
    });
  };

  const toolRailEl = document.getElementById('tool-rail');
  toolRailEl?.addEventListener('scroll', () => scheduleContainerScrollCue(toolRailEl), { passive: true });
  params.rack.addEventListener('scroll', () => scheduleContainerScrollCue(params.rack), { passive: true });
  window.addEventListener('resize', () => scheduleViewportSync(true), { passive: true });
  window.visualViewport?.addEventListener('resize', () => scheduleViewportSync(true), { passive: true });
  window.addEventListener(
    'orientationchange',
    () => {
      if (isCurrentlyBlocked()) pendingViewportFit = true;
      window.clearTimeout(rotationSettleTimer);
      rotationSettleTimer = window.setTimeout(runSettledFit, 95);
    },
    { passive: true }
  );
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
      params.onEscape();
    }
  });
  if (typeof ResizeObserver !== 'undefined') {
    const matObserver = new ResizeObserver(() => scheduleViewportSync(false));
    matObserver.observe(params.paperMat);
    const canvasEl = params.stack.getDisplayCanvas();
    if (canvasEl && canvasEl !== params.paperMat) {
      matObserver.observe(canvasEl);
    }
    const colorTrayEl = document.getElementById('color-tray-popover');
    if (colorTrayEl) {
      const trayObserver = new ResizeObserver(() => syncPaintDishHeightVar());
      trayObserver.observe(colorTrayEl);
    }
  }
  if (params.onHideFlush) {
    const flushOnHide = params.onHideFlush;
    window.addEventListener('pagehide', flushOnHide, { passive: true });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState === 'hidden') flushOnHide();
      },
      { passive: true }
    );
  }
  return { scheduleViewportSync, flushPendingViewportFit, markPendingViewportFit };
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
  const topContext = document.getElementById('compact-top-context');
  const folioControls = document.getElementById('folio-controls');
  const paperMat = document.querySelector<HTMLElement>('.paper-mat');
  if (!topContext || !folioControls || !paperMat) return;

  const stayBtn = document.getElementById('btn-stay-inside');
  const zoomBtn = document.getElementById('btn-phone-zoom');
  const layersBtn = document.getElementById('btn-layers');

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

/** Updates `#btn-palette-cycle` dot swatches & label so 1-row portrait dish toggles Brights/Softs cleanly. */
export function syncPaletteCycleButton(activeTab: PaletteTabId): void {
  const btn = document.getElementById('btn-palette-cycle');
  if (!btn) return;
  const dots = btn.querySelector<HTMLElement>('.palette-dots');
  const label = document.getElementById('palette-cycle-label');
  const isSofts = activeTab === 'softs';
  if (dots) {
    dots.classList.toggle('palette-dots-soft', isSofts);
    dots.classList.toggle('palette-dots-bright', !isSofts);
  }
  if (label) {
    label.textContent = isSofts ? 'Softs' : 'Brights';
  }
  btn.classList.toggle('active', activeTab !== 'mix');
  btn.setAttribute('aria-pressed', activeTab !== 'mix' ? 'true' : 'false');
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
    const el = document.getElementById(id);
    if (!el) continue;
    if (!phone) el.hidden = false;
    else if (resetPhoneHidden) el.hidden = true;
  }
  syncDeskPopoverTriggers();
  syncPaintDishHeightVar();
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
  syncPanRail: () => void;
  syncColoringUi: () => void;
  onEscape: () => void;
  onHideFlush: () => void;
  installGuard: (onResize: () => void, onClose: () => void) => void;
}): {
  syncDisplay: (allowRotationExpand?: boolean, allowSameOrientationFit?: boolean) => void;
  flushPendingViewportFit: () => void;
  markPendingViewportFit: () => void;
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
        params.syncPanRail();
        if (coverChanged) params.syncColoringUi();
        params.onViewportClassCheck();
      },
    });
    params.setPrevMetrics(next.metrics);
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
    onHideFlush: params.onHideFlush,
  });
  params.setStickerVisibilityCb((open) => {
    if (open) return;
    params.stack.invalidateCachedRect();
    syncCanvasBackingToDom(params.paperMat, params.stack);
    vpObs.flushPendingViewportFit();
  });
  params.installGuard(
    () => vpObs.scheduleViewportSync(true),
    () => vpObs.flushPendingViewportFit()
  );
  return {
    syncDisplay,
    flushPendingViewportFit: vpObs.flushPendingViewportFit,
    markPendingViewportFit: vpObs.markPendingViewportFit,
  };
}
