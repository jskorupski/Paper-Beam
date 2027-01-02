import type { HapticsController } from '../audio/haptics';
import type { SoundEngine } from '../audio/sound-engine';
import { resolveEffectiveToolEdge, resolveEffectiveToolOpacity, SIZE_PEBBLE_PX } from '../core/brush-math';
import type { BrushToolId, StudioMode, StudioPreferences, StudioTier } from '../core/types';
import type { ActiveBrushParams } from '../input/pointer-helpers';
import { resolveViewportHeightPx, syncIosStandaloneRootFlag } from '../input/viewport-guard';
import type { CanvasStack } from '../render/canvas-stack';
import { resolveToolForTier } from '../storage/prefs-store';
import { isPhoneViewport, syncRovingTablist } from './a11y-focus-helpers';
import { type PaletteTabId, shouldHighlightSolidSwatch } from './desk-header-and-swatches';
import { syncActiveColorVar } from './desk-tool-grid';
import { clampPickerRememberedBrushes } from './desk-toolbar';
import { byId, setElementHidden } from './dom-svg-helpers';
import type { ParentGateModal } from './parent-gate-modal';
import { applyThemePreference } from './theme-controller';

export { resolveToolForTier, shouldHighlightSolidSwatch };

const NON_MARKING_TOOLS = new Set<BrushToolId>(['eraser', 'eyedropper', 'smudge']);

/** Resolves pointer-controller drawing and pinch-zoom parameters from current preferences & zoom state. */
export function buildPointerControllerParams(p: StudioPreferences, stack: CanvasStack): ActiveBrushParams {
  return {
    tier: p.tier,
    tool: p.activeTool,
    subMode: p.rainbowSubMode,
    color: p.activeColor,
    sizePx: p.brushSizePx,
    opacity: resolveEffectiveToolOpacity(p),
    brushEdge: resolveEffectiveToolEdge(p),
    eraserBrushEdge: resolveEffectiveToolEdge(p, 'eraser'),
    pinchZoomEnabled: p.tier !== 'play',
    allowTwoFingerPan: stack.getZoom() > 1,
    maxPinchZoom: p.tier === 'play' ? 2.5 : 4,
    reducedMotion: p.reducedMotion,
  };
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

/** Updates `#btn-palette-cycle` dot swatches & label so 1-row portrait dish toggles Brights/Softs cleanly. */
export function syncPaletteCycleButton(activeTab: PaletteTabId): void {
  const btn = byId('btn-palette-cycle');
  if (!btn) return;
  const dots = btn.querySelector<HTMLElement>('.palette-dots');
  const label = byId('palette-cycle-label');
  const isSofts = activeTab === 'softs';
  dots?.classList.toggle('palette-dots-soft', isSofts);
  dots?.classList.toggle('palette-dots-bright', !isSofts);
  if (label) label.textContent = isSofts ? 'Softs' : 'Brights';
  btn.classList.toggle('active', activeTab !== 'mix');
  btn.setAttribute('aria-pressed', activeTab !== 'mix' ? 'true' : 'false');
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
  syncRovingTablist(byId('palette-tabs'));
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

let paintDishHeightRaf = 0;

/** Publishes the live docked Paint Dish height onto `#app-shell` so bottom popovers clear 1- or 2-row dishes. */
export function syncPaintDishHeightVar(shell: HTMLElement | null = byId('app-shell')): void {
  if (!shell) return;
  const tray = byId('color-tray-popover');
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

/** Coalesces `--paint-dish-height` measurements onto one rAF to avoid post-write forced reflows. */
export function schedulePaintDishHeightVar(shell: HTMLElement | null = byId('app-shell')): void {
  if (!shell) return;
  if (typeof requestAnimationFrame !== 'function') {
    syncPaintDishHeightVar(shell);
    return;
  }
  if (paintDishHeightRaf !== 0) return;
  paintDishHeightRaf = requestAnimationFrame(() => {
    paintDishHeightRaf = 0;
    syncPaintDishHeightVar(shell);
  });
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
    syncIosStandaloneRootFlag();
    const h = resolveViewportHeightPx();
    if (h > 0) document.documentElement.style.setProperty('--app-height', `${h}px`);
    if (!isPhoneViewport()) {
      for (const id of ['color-tray-popover', 'desk-menu-popover']) {
        const el = byId(id);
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
  schedulePaintDishHeightVar(shell);
  stack?.invalidateCachedRect();
  if (visualThemeChanged) stack?.redraw(true);
}
