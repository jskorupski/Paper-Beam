import type { HapticsController } from '../audio/haptics';
import type { SoundEngine } from '../audio/sound-engine';
import { isProceduralColoringId } from '../content/procedural-coloring';
import type { BrushToolId, StudioMode, StudioPreferences, StudioTier } from '../core/types';
import { computeCoverFillZoom, computeScreenMatchedArtboard } from '../core/viewport-canvas-math';
import type { CanvasStack } from '../render/canvas-stack';
import { isPhoneViewport, syncActiveColorVar } from './desk-toolbar';
import type { ParentGateModal } from './parent-gate-modal';
import { applyThemePreference } from './theme-controller';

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

/** Downgrades Studio/Create-only brushes cleanly to `'crayon'` when entering an earlier tier. */
export function resolveToolForTier(tier: StudioTier, tool: BrushToolId): BrushToolId {
  if (tier === 'play' && !PLAY_TOOLS.has(tool)) return 'crayon';
  if (tier === 'create' && !CREATE_TOOLS.has(tool)) return 'crayon';
  return tool;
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

/** Highlights the matching solid swatch or Rainbow Swirl pill in the active swatch rack. */
export function syncBrightsRackSelection(rack: HTMLElement, hex: string, prefs: StudioPreferences): void {
  const targetHex = hex.toUpperCase();
  const allowColorActive = prefs.activeTool !== 'rainbow_glitter' || prefs.rainbowSubMode === 'glitter';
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

/** Applies tier, theme, accessibility body flags, audio/haptics state, and active color vars. */
export function applyStudioBodyPrefs(params: {
  shell: HTMLElement;
  prefs: StudioPreferences;
  mode: StudioMode;
  sound: SoundEngine;
  haptics: HapticsController;
  parentGate: ParentGateModal;
}): void {
  const { shell, prefs, mode, sound, haptics, parentGate } = params;
  shell.dataset.tier = prefs.tier;
  shell.dataset.mode = mode;
  syncActiveColorVar(shell, prefs.activeColor);
  applyThemePreference(prefs.themePreference);
  document.body.classList.toggle('high-contrast', prefs.highContrast);
  document.body.classList.toggle('reduced-motion', prefs.reducedMotion);
  document.body.classList.toggle('color-shape-helpers', prefs.colorShapeHelpers);
  document.body.classList.toggle('left-handed', prefs.leftHanded);
  sound.setEnabled(prefs.sfxEnabled);
  haptics.setEnabled(prefs.hapticsEnabled);
  parentGate.syncFromPrefs();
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

/** Skips initial Cover Fill zoom on procedural Magic Surprise pages so full framing stays visible. */
export function shouldAutoCoverFillViewport(coverRatio: number, coloringPageId: string | null): boolean {
  if (coverRatio <= 1.18) return false;
  if (coloringPageId !== null && isProceduralColoringId(coloringPageId)) {
    return false;
  }
  return true;
}

/** Computes Cover Fill zoom using cached stage metrics minus pan rail width. */
export function resolveCoverFillZoomFromMetrics(metrics: CachedGridMetrics, stack: CanvasStack): number {
  const dims = stack.getDimensions();
  const slot = isPhoneViewport() ? 26 : 32;
  if (metrics.innerWidth <= 20 || metrics.innerHeight <= 20 || dims.width <= 0 || dims.height <= 0) {
    return stack.getFillZoom(slot);
  }
  return computeCoverFillZoom(metrics.innerWidth, metrics.innerHeight, dims.width, dims.height, slot);
}

/** Matches display backing resolution and triggers non-destructive orientation resizing/expansion. */
export function syncPaperMatAndEmptyArtboard(params: {
  paperMat: HTMLElement;
  viewportGrid: HTMLElement;
  stack: CanvasStack;
  tier: StudioTier;
  canResizeBlankSheet: boolean;
  canExpandActiveSheet?: boolean;
  hasUserMarks?: boolean;
  activeColoringPageId?: string | null;
  onEmptyColoringOrientationChange?: (width: number, height: number) => void;
  onExpandedArtboard?: () => void;
  autoFillPending: boolean;
}): { metrics: CachedGridMetrics; consumedAutoFill: boolean } {
  const matRect = params.paperMat.getBoundingClientRect();
  if (matRect.width > 20 && matRect.height > 20) {
    params.stack.syncDisplayViewportSize(matRect.width, matRect.height, window.devicePixelRatio || 1);
    const current = params.stack.getDimensions();
    if (params.canResizeBlankSheet) {
      const target = computeScreenMatchedArtboard(matRect.width, matRect.height);
      if (current.width !== target.width || current.height !== target.height) {
        params.stack.resizeArtboard(target.width, target.height, params.tier);
      }
    } else if (
      params.canExpandActiveSheet &&
      params.activeColoringPageId &&
      !params.activeColoringPageId.startsWith('custom-coloring-') &&
      !params.hasUserMarks
    ) {
      const target = computeScreenMatchedArtboard(matRect.width, matRect.height);
      const dispAr = matRect.width / matRect.height;
      const curAr = current.width / current.height;
      if (Math.max(dispAr / curAr, curAr / dispAr) > 1.15) {
        params.onEmptyColoringOrientationChange?.(target.width, target.height);
      }
    } else if (params.canExpandActiveSheet && params.hasUserMarks) {
      if (params.stack.syncRotatedArtboardForViewport(matRect.width, matRect.height, params.tier)) {
        params.onExpandedArtboard?.();
      }
    }
    const metrics = measureViewportGridMetrics(params.viewportGrid, params.stack);
    let consumedAutoFill = false;
    if (params.autoFillPending) {
      consumedAutoFill = true;
      if (metrics.coverRatio > 1.18) {
        const targetFill = resolveCoverFillZoomFromMetrics(metrics, params.stack);
        if (Math.abs(targetFill - params.stack.getZoom()) > 0.02) {
          params.stack.setZoom(targetFill, 0, 0);
        }
      }
    }
    params.stack.invalidateCachedRect();
    return { metrics, consumedAutoFill };
  }
  return {
    metrics: measureViewportGridMetrics(params.viewportGrid, params.stack),
    consumedAutoFill: false,
  };
}

/** Coordinates safe artboard resizing, orientation rotation expansion, and Cover Fill updates. */
export function syncStudioViewportLayout(params: {
  shell: HTMLElement;
  paperMat: HTMLElement;
  viewportGrid: HTMLElement;
  stack: CanvasStack;
  tier: StudioTier;
  lastActiveArtworkId: string | undefined;
  stickerStudioOpen: boolean;
  hasUserMarks: boolean;
  prevMetrics: CachedGridMetrics;
  autoFillPending: boolean;
  onEmptyColoringOrientationChange: (width: number, height: number) => void;
  onExpandedArtboard: () => void;
  onAfterSync: (coverChanged: boolean) => void;
}): { metrics: CachedGridMetrics; autoFillPending: boolean } {
  const ready =
    (params.shell.dataset.restored === 'true' || !params.lastActiveArtworkId) &&
    !params.stickerStudioOpen &&
    !document.querySelector('dialog[open]');
  const activeColoringId = params.stack.getActiveColoringPageId();
  const prevCover = params.prevMetrics.coverRatio > 1.18;
  const { metrics, consumedAutoFill } = syncPaperMatAndEmptyArtboard({
    paperMat: params.paperMat,
    viewportGrid: params.viewportGrid,
    stack: params.stack,
    tier: params.tier,
    canResizeBlankSheet: ready && !params.hasUserMarks && !activeColoringId,
    canExpandActiveSheet: ready,
    hasUserMarks: params.hasUserMarks,
    activeColoringPageId: activeColoringId,
    onEmptyColoringOrientationChange: params.onEmptyColoringOrientationChange,
    onExpandedArtboard: params.onExpandedArtboard,
    autoFillPending: params.autoFillPending,
  });
  params.onAfterSync(metrics.coverRatio > 1.18 !== prevCover);
  return { metrics, autoFillPending: consumedAutoFill ? false : params.autoFillPending };
}

/** Attaches rAF-coalesced window/container resize observers and returns a manual sync trigger. */
export function attachStudioViewportObservers(params: {
  paperMat: HTMLElement;
  rack: HTMLElement;
  stack: CanvasStack;
  syncDisplay: () => void;
  onEscape: () => void;
  onScrollOrResize: () => void;
}): () => void {
  let resizeRaf = 0;
  const scheduleViewportSync = () => {
    params.stack.invalidateCachedRect();
    if (resizeRaf !== 0) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      params.syncDisplay();
    });
  };

  document
    .getElementById('tool-rail')
    ?.addEventListener('scroll', params.onScrollOrResize, { passive: true });
  params.rack.addEventListener('scroll', params.onScrollOrResize, { passive: true });
  window.addEventListener('resize', scheduleViewportSync, { passive: true });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
      params.onEscape();
    }
  });
  if (typeof ResizeObserver !== 'undefined') {
    const matObserver = new ResizeObserver(() => scheduleViewportSync());
    matObserver.observe(params.paperMat);
  }
  return scheduleViewportSync;
}
