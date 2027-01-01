import { getColoringPageById } from '../content/coloring';
import { SIZE_HIDDEN_TOOLS, SIZE_PEBBLE_PX } from '../core/brush-math';
import { PAPER_STOCKS, SWATCH_PALETTE } from '../core/color-palettes';
import type {
  BrushSizePreset,
  BrushToolId,
  PaperId,
  RainbowSubMode,
  StudioPreferences,
  SwatchDef,
  SymmetryMode,
} from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import {
  bindRovingTablist,
  captureFocusWithin,
  hasOtherOpenDialog,
  isCompactTabletViewport,
  isLightSwatchHex,
  isPhoneViewport,
  isPortraitPhoneViewport,
  prepDialogReturn,
} from './a11y-focus-helpers';
import {
  createStrokeIcon,
  hexToHsv,
  makeRangeInput,
  PAPER_SHORT_NAMES,
  SYMMETRY_SHORT_NAMES,
  scheduleContainerScrollCue,
  svgNode,
  syncActiveColorVar,
  syncContainerScrollCue,
  syncMuteButtonUi,
  syncRailBrushSizeButton,
  syncUndoRedoButtons,
  TOOL_BUTTON_META,
} from './desk-tool-grid';
import { getPwaInstallController } from './pwa-install-controller';
import { syncSymmetryModifierButtons } from './symmetry-popover';

export {
  createStrokeIcon,
  hexToHsv,
  isCompactTabletViewport,
  isPhoneViewport,
  isPortraitPhoneViewport,
  makeRangeInput,
  scheduleContainerScrollCue,
  svgNode,
  syncActiveColorVar,
  syncContainerScrollCue,
  syncMuteButtonUi,
  syncUndoRedoButtons,
};

export type PaletteTabId = 'brights' | 'softs' | 'mix';

export interface DeskToolbarActions {
  onSelectColor: (hex: string) => void;
  onSelectRainbowSwirl: () => void;
  onSelectPaletteTab: (tab: PaletteTabId) => void;
  onCyclePaletteTab?: () => void;
  onToggleColorTray: () => void;
  onToggleActiveBrushPopover: () => void;
  onToggleRailBrushSize?: () => void;
  onToggleDeskMenu: () => void;
  onToggleLayersPopover: () => void;
  onSelectTool: (toolId: BrushToolId, wasActive: boolean) => void;
  onOpenFoldStudio: () => void;
  onOpenStickerStudio: () => void;
  onOpenPatternStudio: () => void;
  onToggleSymmetryPopover: () => void;
  onToggleStayInside: () => void;
  onToggleShapesPopover: () => void;
  onSelectSizePreset: (preset: BrushSizePreset) => void;
  onSelectRainbowSub: (sub: RainbowSubMode) => void;
  onUndo: () => void;
  onRedo: () => void;
  onToggleMute: () => void;
  onTogglePaperPopover: () => void;
  onToggleAddonsPopover: () => void;
  onSelectPaperStock: (paperId: PaperId) => void;
  onNewSheet: () => void;
  onConvertDrawingToColoring: () => void;
  onBeforeOpenClear?: () => void;
  onConfirmClear: () => void;
  onTogglePhoneZoom: () => void;
  onOpenGallery: () => void;
  onDeleteSelectedSticker?: () => void;
  onOpenCurrentReplay?: () => void;
  onToggleLineArt?: () => void;
  onInstallApp?: () => void;
  onClosePopovers: () => void;
  onTapFeedback: () => void;
}

const CORE_TABLET_TOOLS = new Set<BrushToolId>([
  'crayon',
  'marker',
  'watercolor',
  'rainbow_glitter',
  'bucket',
  'eraser',
]);
const NON_BRUSH_TOOLS = new Set<BrushToolId>(['bucket', 'eraser', 'eyedropper', 'smudge']);

/** Synchronizes both `[hidden]` and inline `display: none` without dirtying unchanged attributes. */
export function setElementHidden(el: HTMLElement | null, hidden: boolean): void {
  if (!el) return;
  if (el.hidden !== hidden) el.hidden = hidden;
  const targetDisplay = hidden ? 'none' : '';
  if (el.style.display !== targetDisplay) {
    if (hidden) el.style.setProperty('display', 'none');
    else el.style.removeProperty('display');
  }
}

function setTextIfChanged(el: Element | null, text: string): void {
  if (el && el.textContent !== text) {
    el.textContent = text;
  }
}

function setAttrIfChanged(el: Element | null, name: string, val: string): void {
  if (el && el.getAttribute(name) !== val) {
    el.setAttribute(name, val);
  }
}

function toggleClassIfChanged(el: Element | null, cls: string, active: boolean): void {
  if (el && el.classList.contains(cls) !== active) {
    el.classList.toggle(cls, active);
  }
}

function removeAttrIfPresent(el: Element, attr: string): void {
  if (typeof el.getAttribute === 'function' && el.getAttribute(attr) != null) {
    el.removeAttribute?.(attr);
  }
}

/** Syncs `aria-pressed`, `aria-expanded`, and `.active` highlights for all popover trigger buttons. */
export function syncDeskPopoverTriggers(): void {
  const map: ReadonlyArray<readonly [string, string]> = [
    ['btn-shapes', 'shapes-popover'],
    ['btn-tablet-shapes', 'shapes-popover'],
    ['btn-compact-shapes', 'shapes-popover'],
    ['btn-dock-mirror', 'symmetry-popover'],
    ['btn-tablet-mirror', 'symmetry-popover'],
    ['btn-dock-addons', 'addons-popover'],
    ['btn-paper-sheet', 'paper-popover'],
    ['btn-layers', 'layers-popover'],
    ['btn-desk-layers', 'layers-popover'],
    ['btn-active-brush', 'brush-popover'],
    ['btn-rail-brush-size', 'brush-popover'],
    ['btn-desk-menu', 'desk-menu-popover'],
  ];
  const phone = isPhoneViewport();
  const compactTablet = isCompactTabletViewport();
  const drawerOpen = document.getElementById('app-shell')?.dataset.stickerDrawerOpen === 'true';
  const shapeArmed = document.getElementById('btn-shapes')?.dataset.shapeArmed === 'true';
  const selectedBrushTool = document.querySelector?.<HTMLElement>('#brush-picker-grid .tool-btn.active')
    ?.dataset.tool;
  for (const railTool of document.querySelectorAll?.<HTMLButtonElement>('#tool-rail .tool-btn[data-tool]') ??
    []) {
    const isSel = !shapeArmed && railTool.dataset.tool === selectedBrushTool;
    toggleClassIfChanged(railTool, 'active', isSel);
    setAttrIfChanged(railTool, 'aria-pressed', isSel ? 'true' : 'false');
    if (railTool.dataset.tool === 'bucket' && !isSel) {
      toggleClassIfChanged(railTool, 'pattern-active', false);
      if (railTool.dataset.patternArmed !== undefined) delete railTool.dataset.patternArmed;
    }
  }
  if (shapeArmed) {
    for (const bucketBtn of document.querySelectorAll?.<HTMLButtonElement>(
      '#brush-picker-grid .tool-btn[data-tool="bucket"]'
    ) ?? []) {
      toggleClassIfChanged(bucketBtn, 'pattern-active', false);
      if (bucketBtn.dataset.patternArmed !== undefined) delete bucketBtn.dataset.patternArmed;
    }
  }
  for (const [btnId, popId] of map) {
    const pop = document.getElementById(popId);
    const btn = document.getElementById(btnId);
    if (!btn || !pop) continue;
    const isDisabled =
      ('disabled' in btn && Boolean((btn as HTMLButtonElement).disabled)) ||
      btn.getAttribute?.('aria-disabled') === 'true';
    const isOpen = !isDisabled && !pop.hidden && (btnId !== 'btn-desk-menu' || phone);
    setAttrIfChanged(btn, 'aria-controls', popId);
    setAttrIfChanged(btn, 'aria-expanded', isOpen ? 'true' : 'false');
    if (isDisabled) {
      toggleClassIfChanged(btn, 'active', false);
      toggleClassIfChanged(btn, 'popover-open', false);
      if (btn.getAttribute?.('aria-pressed') === 'true') setAttrIfChanged(btn, 'aria-pressed', 'false');
      continue;
    }
    if (btnId === 'btn-dock-mirror' || btnId === 'btn-tablet-mirror') {
      const symOn = btn.dataset.symmetryActive === 'true';
      btn.classList.toggle('modifier-active', symOn);
      btn.classList.toggle('popover-open', isOpen);
      setAttrIfChanged(btn, 'aria-pressed', symOn ? 'true' : 'false');
    } else if (btnId === 'btn-active-brush') {
      const isBucketOrEraser = Boolean(
        document.querySelector('.tool-btn[data-tool="bucket"].active, .tool-btn[data-tool="eraser"].active')
      );
      const isExtra = btn.dataset.extraBrushActive === 'true';
      const brushToolActive = !shapeArmed && (phone ? true : compactTablet ? !isBucketOrEraser : isExtra);
      toggleClassIfChanged(
        btn,
        'active',
        brushToolActive || (!shapeArmed && !phone && !compactTablet && isOpen)
      );
      setAttrIfChanged(btn, 'aria-pressed', brushToolActive ? 'true' : 'false');
      if (shapeArmed && btn.dataset.patternArmed !== undefined) delete btn.dataset.patternArmed;
    } else if (btnId === 'btn-dock-addons') {
      toggleClassIfChanged(btn, 'active', isOpen || shapeArmed || drawerOpen);
      setAttrIfChanged(btn, 'aria-pressed', shapeArmed || drawerOpen ? 'true' : 'false');
    } else if (btnId === 'btn-shapes' || btnId === 'btn-tablet-shapes' || btnId === 'btn-compact-shapes') {
      toggleClassIfChanged(btn, 'active', isOpen || shapeArmed);
      setAttrIfChanged(btn, 'aria-pressed', shapeArmed ? 'true' : 'false');
    } else {
      toggleClassIfChanged(btn, 'active', isOpen);
      removeAttrIfPresent(btn, 'aria-pressed');
    }
  }
  const potBtn = document.getElementById('btn-color-pot');
  const colorTray = document.getElementById('color-tray-popover');
  if (potBtn && colorTray) {
    const openOnPhone = phone && !colorTray.hidden;
    toggleClassIfChanged(potBtn, 'active', openOnPhone);
    setAttrIfChanged(potBtn, 'aria-controls', 'color-tray-popover');
    setAttrIfChanged(potBtn, 'aria-expanded', openOnPhone ? 'true' : 'false');
    removeAttrIfPresent(potBtn, 'aria-pressed');
  }
}

/** Dismisses floating toolbar popovers except `exceptId` (preserving docked desktop color tray). */
export function closeDeskPopovers(exceptId?: string): boolean {
  const phone = isPhoneViewport();
  let changed = false;
  for (const pop of document.querySelectorAll<HTMLElement>('.desk-popover')) {
    if (exceptId && pop.id === exceptId) continue;
    const keepVisible = (pop.id === 'color-tray-popover' || pop.id === 'desk-menu-popover') && !phone;
    const nextHidden = !keepVisible;
    if (pop.hidden !== nextHidden) {
      pop.hidden = nextHidden;
      changed = true;
    }
    if (pop.style.display) {
      pop.style.removeProperty('display');
      changed = true;
    }
  }
  if (changed) syncDeskPopoverTriggers();
  return changed;
}

let lastCompactTabletBrush: BrushToolId = 'crayon';
let lastExtraTabletBrush: BrushToolId = 'chalk';

export function getPickerRememberedBrushes(): { compact: BrushToolId; extra: BrushToolId } {
  return { compact: lastCompactTabletBrush, extra: lastExtraTabletBrush };
}

/** Clamps remembered dock/extra picker brushes when downgrading tiers (`TIER-ISOLATION-01`). */
export function clampPickerRememberedBrushes(resolveTool: (tool: BrushToolId) => BrushToolId): void {
  const nextCompact = resolveTool(lastCompactTabletBrush);
  lastCompactTabletBrush = NON_BRUSH_TOOLS.has(nextCompact) ? 'crayon' : nextCompact;
  const nextExtra = resolveTool(lastExtraTabletBrush);
  lastExtraTabletBrush =
    nextExtra !== lastExtraTabletBrush || CORE_TABLET_TOOLS.has(nextExtra) ? 'chalk' : nextExtra;
}

/** Resolves which tool `#btn-active-brush` represents across phone, compact tablet, and wide viewports. */
export function resolveActiveBrushDisplayTool(activeTool: BrushToolId): BrushToolId {
  if (isPhoneViewport()) return activeTool;
  if (isCompactTabletViewport()) {
    return activeTool === 'bucket' || activeTool === 'eraser' ? lastCompactTabletBrush : activeTool;
  }
  return CORE_TABLET_TOOLS.has(activeTool) ? lastExtraTabletBrush : activeTool;
}

/** Syncs active brush highlights, phone/compact dock brush icon/label, and Pattern Fill badges. */
export function syncToolButtonsUi(activeTool: BrushToolId, patternActive = false): void {
  const shapeArmed = document.getElementById('btn-shapes')?.dataset.shapeArmed === 'true';
  for (const el of document.querySelectorAll<HTMLButtonElement>('.tool-btn')) {
    const inRail = Boolean(el.closest('#tool-rail'));
    const active = el.dataset.tool === activeTool && !(shapeArmed && inRail);
    toggleClassIfChanged(el, 'active', active);
    setAttrIfChanged(el, 'aria-pressed', active ? 'true' : 'false');
  }

  const phone = isPhoneViewport();
  const compactTablet = isCompactTabletViewport();
  if (compactTablet && !NON_BRUSH_TOOLS.has(activeTool)) lastCompactTabletBrush = activeTool;
  if (!CORE_TABLET_TOOLS.has(activeTool)) lastExtraTabletBrush = activeTool;
  const activeBrushBtn = document.getElementById('btn-active-brush');
  if (activeBrushBtn) {
    const isExtra = !CORE_TABLET_TOOLS.has(activeTool);
    const meta = TOOL_BUTTON_META[resolveActiveBrushDisplayTool(activeTool)];
    const nextEraser = phone && activeTool === 'eraser' ? 'true' : 'false';
    const nextExtra = isExtra ? 'true' : 'false';
    if (activeBrushBtn.dataset.eraserActive !== nextEraser) activeBrushBtn.dataset.eraserActive = nextEraser;
    if (activeBrushBtn.dataset.extraBrushActive !== nextExtra)
      activeBrushBtn.dataset.extraBrushActive = nextExtra;
    setAttrIfChanged(document.querySelector('#active-brush-icon > use'), 'href', meta.icon);
    setTextIfChanged(
      document.getElementById('active-brush-label'),
      phone || compactTablet ? `${meta.label} ▾` : isExtra ? meta.label : 'Brushes'
    );
  }

  const bucketPatternActive = !shapeArmed && activeTool === 'bucket' && patternActive;
  const nextPat = bucketPatternActive ? 'true' : 'false';
  for (const bucketBtn of document.querySelectorAll<HTMLButtonElement>('.tool-btn[data-tool="bucket"]')) {
    toggleClassIfChanged(bucketBtn, 'pattern-active', bucketPatternActive);
    if (bucketBtn.dataset.patternActive !== nextPat) bucketBtn.dataset.patternActive = nextPat;
  }
  syncDeskPopoverTriggers();
}

/** Syncs size pebbles, Rainbow/Glitter 2-pip indicator, paper stocks, and Mirror modifier state. */
export function syncPopoverUiState(prefs: StudioPreferences, symmetryMode: SymmetryMode): void {
  for (const el of document.querySelectorAll<HTMLButtonElement>('[data-size-preset]')) {
    const preset = el.dataset.sizePreset as (BrushSizePreset | 'xl') | undefined;
    const px = prefs.brushSizePx;
    const active =
      preset === 's'
        ? px <= 17
        : preset === 'm'
          ? px > 17 && px <= 37
          : preset === 'l'
            ? px > 37 && px < 60
            : preset === 'xl'
              ? px >= 60
              : false;
    el.classList.toggle('active', active);
    el.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  const pebblesRow = document.getElementById('brush-size-pebbles-row');
  if (pebblesRow) {
    setElementHidden(pebblesRow, SIZE_HIDDEN_TOOLS.has(prefs.activeTool));
  }
  const subGroup = document.getElementById('rainbow-sub-toggle');
  if (subGroup) {
    setElementHidden(subGroup, prefs.activeTool !== 'rainbow_glitter');
  }
  for (const el of document.querySelectorAll<HTMLButtonElement>('[data-rainbow-sub]')) {
    const active = el.dataset.rainbowSub === prefs.rainbowSubMode;
    el.classList.toggle('active', active);
    el.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  for (const btn of document.querySelectorAll<HTMLElement>('.tool-btn[data-tool="rainbow_glitter"]')) {
    const pips = btn.querySelectorAll<HTMLElement>('.pips-2-mini .pip');
    if (pips[0]) toggleClassIfChanged(pips[0], 'off', prefs.rainbowSubMode !== 'rainbow');
    if (pips[1]) toggleClassIfChanged(pips[1], 'off', prefs.rainbowSubMode !== 'glitter');
  }
  for (const el of document.querySelectorAll<HTMLButtonElement>('[data-paper-stock]')) {
    const active = el.dataset.paperStock === prefs.activePaper;
    el.classList.toggle('active', active);
    el.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  syncSymmetryModifierButtons(symmetryMode);
  syncRailBrushSizeButton(prefs);
}

export interface FolioHeaderState {
  prefs: StudioPreferences;
  coloringPageId: string | null;
  symmetryMode: SymmetryMode;
  layerIndex: number;
  layerCount: number;
  hasVisibleUpperLayer?: boolean;
  zoom: number;
  coverRatio?: number;
  canReplay?: boolean;
  canClear?: boolean;
  lineArtVisible?: boolean;
  isPortraitSheet?: boolean;
  hasSelectedSticker?: boolean;
}

/** Updates the contextual folio header (coloring pills, zoom/fill controls, layer badge, sticker delete). */
export function syncFolioHeaderUi(state: FolioHeaderState): void {
  const { prefs, coloringPageId, symmetryMode, layerIndex, layerCount, zoom } = state;
  const hasColoring = coloringPageId !== null;
  const isPhone = isPhoneViewport();
  const canReplay = Boolean(state.canReplay);

  const linesHidden = hasColoring && state.lineArtVisible === false;
  const stayEffectiveOn = prefs.stayInsideLines && !linesHidden;
  const stayBtn = document.getElementById('btn-stay-inside');
  if (stayBtn) {
    setElementHidden(stayBtn, !hasColoring);
    if (stayBtn instanceof HTMLButtonElement && stayBtn.disabled !== linesHidden) {
      stayBtn.disabled = linesHidden;
    }
    toggleClassIfChanged(stayBtn, 'is-disabled', linesHidden);
    setAttrIfChanged(stayBtn, 'aria-disabled', linesHidden ? 'true' : 'false');
    toggleClassIfChanged(stayBtn, 'active', stayEffectiveOn);
    setAttrIfChanged(stayBtn, 'aria-pressed', stayEffectiveOn ? 'true' : 'false');
    setAttrIfChanged(
      stayBtn,
      'aria-label',
      linesHidden ? 'No Spill paused while ink lines are hidden' : 'No Spill (Keep Brushes in Lines)'
    );
    setAttrIfChanged(
      stayBtn.querySelector('use'),
      'href',
      stayEffectiveOn ? '#icon-stay-inside' : '#icon-stay-inside-off'
    );
  }
  setTextIfChanged(
    document.getElementById('stay-inside-label'),
    linesHidden ? 'No Spill: Paused' : prefs.stayInsideLines ? 'No Spill: ON' : 'No Spill: OFF'
  );

  for (const inkLinesBtn of [
    document.getElementById('btn-tablet-ink-lines'),
    document.getElementById('btn-paper-ink-lines'),
  ]) {
    if (!inkLinesBtn) continue;
    setElementHidden(inkLinesBtn, !(prefs.tier === 'studio' && hasColoring));
    const lineVis = state.lineArtVisible ?? true;
    toggleClassIfChanged(inkLinesBtn, 'active', lineVis);
    setAttrIfChanged(inkLinesBtn, 'aria-pressed', lineVis ? 'true' : 'false');
    setAttrIfChanged(inkLinesBtn.querySelector('use'), 'href', lineVis ? '#icon-eye-open' : '#icon-eye-off');
  }
  toggleClassIfChanged(
    document.getElementById('btn-paper-sheet'),
    'has-page-tools',
    prefs.tier === 'studio' && isCompactTabletViewport() && hasColoring
  );

  const zoomed = zoom > 1.01;
  const zoomIconHref = zoomed ? '#icon-zoom-out' : '#icon-zoom';
  const zoomAria = zoomed ? 'Fit Whole Sheet on Screen' : 'Zoom In 2\u00d7';
  const zoomLabel = zoomed ? 'Fit All' : '2\u00d7 Zoom';
  for (const [id, hideUnzoomed] of [
    ['btn-phone-zoom', true],
    ['btn-desk-zoom', false],
  ] as const) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    if (hideUnzoomed) setElementHidden(btn, !zoomed);
    toggleClassIfChanged(btn, 'active', zoomed);
    setAttrIfChanged(btn, 'aria-pressed', zoomed ? 'true' : 'false');
    setAttrIfChanged(btn, 'aria-label', zoomAria);
    setAttrIfChanged(btn.querySelector('use'), 'href', zoomIconHref);
  }
  setTextIfChanged(document.getElementById('zoom-label'), zoomLabel);
  setTextIfChanged(document.getElementById('desk-zoom-label'), zoomLabel);

  const effectiveLayerCount = Math.max(1, layerCount);
  const layerBadgeText = `L${layerIndex + 1}/${effectiveLayerCount}`;
  const layerAria = `Paint Layers (Layer ${layerIndex + 1} of ${effectiveLayerCount})`;
  const nextActiveLayer = String(layerIndex + 1);
  setTextIfChanged(document.getElementById('layers-label'), layerBadgeText);
  const deskLayersBtn = document.getElementById('btn-desk-layers');
  setTextIfChanged(deskLayersBtn?.querySelector('.cta-label') ?? null, layerBadgeText);
  for (const lBtn of [document.getElementById('btn-layers'), deskLayersBtn]) {
    if (!lBtn) continue;
    setAttrIfChanged(lBtn, 'aria-label', layerAria);
    if (lBtn.dataset.activeLayer !== nextActiveLayer) lBtn.dataset.activeLayer = nextActiveLayer;
    if (state.hasVisibleUpperLayer) {
      if (lBtn.dataset.layerUnder !== 'true') lBtn.dataset.layerUnder = 'true';
    } else if (lBtn.dataset.layerUnder !== undefined) {
      delete lBtn.dataset.layerUnder;
    }
  }

  for (const rId of ['btn-top-replay', 'btn-desk-replay']) {
    const btn = document.getElementById(rId);
    if (!(btn instanceof HTMLButtonElement)) continue;
    if (btn.disabled !== !canReplay) btn.disabled = !canReplay;
    toggleClassIfChanged(btn, 'is-disabled', !canReplay);
    setAttrIfChanged(btn, 'aria-disabled', canReplay ? 'false' : 'true');
  }
  const clearBtn = document.getElementById('btn-clear-trigger');
  if (clearBtn instanceof HTMLButtonElement) {
    const canClear = state.canClear ?? true;
    if (clearBtn.disabled !== !canClear) clearBtn.disabled = !canClear;
    toggleClassIfChanged(clearBtn, 'is-disabled', !canClear);
    setAttrIfChanged(clearBtn, 'aria-disabled', canClear ? 'false' : 'true');
  }

  const statusLabel = document.getElementById('folio-status-label');
  if (statusLabel) {
    const symName = SYMMETRY_SHORT_NAMES[symmetryMode];
    let nextStatus = symName
      ? `${PAPER_SHORT_NAMES[prefs.activePaper]} \u00b7 ${symName}`
      : PAPER_SHORT_NAMES[prefs.activePaper];
    if (coloringPageId) {
      const title = getColoringPageById(coloringPageId)?.title ?? 'My Coloring Page';
      nextStatus = symName ? `${title} \u00b7 ${symName}` : title;
    } else if (prefs.tier === 'studio' || prefs.tier === 'create') {
      const layerText = `Layer ${layerIndex + 1} / ${Math.max(1, layerCount)}`;
      nextStatus = symName ? `${layerText} \u00b7 ${symName}` : layerText;
    }
    setTextIfChanged(statusLabel, nextStatus);
  }

  setElementHidden(document.getElementById('btn-sticker-delete'), !state.hasSelectedSticker);

  const folioHeader = document.getElementById('folio-header');
  if (folioHeader) {
    const nextHud = isPhone ? (hasColoring || zoomed ? 'true' : 'false') : 'true';
    if (folioHeader.dataset.hasPhoneHud !== nextHud) folioHeader.dataset.hasPhoneHud = nextHud;
    const needsCompactHud = hasColoring || zoomed || prefs.tier !== 'play';
    const nextCompactHud = isCompactTabletViewport() ? (needsCompactHud ? 'true' : 'false') : 'true';
    if (folioHeader.dataset.hasCompactHud !== nextCompactHud) {
      folioHeader.dataset.hasCompactHud = nextCompactHud;
    }
  }
}

function appendSwatchButton(
  rack: HTMLElement,
  shell: HTMLElement,
  sw: SwatchDef,
  isActive: boolean,
  onClick: () => void
): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = isActive ? 'swatch-btn active' : 'swatch-btn';
  btn.dataset.touchRole = 'primary';
  btn.dataset.swatchId = sw.id;
  btn.dataset.swatchHex = sw.hex.toUpperCase();
  btn.dataset.shapeHint = sw.shapeHint;
  btn.setAttribute('aria-label', sw.label);
  btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  btn.style.setProperty('background-color', sw.hex);
  bindTactileButtonTap(btn, shell, onClick);
  rack.appendChild(btn);
  return btn;
}

/** Returns true when a solid swatch in `#crayon-rack` should display its active ring. */
export function shouldHighlightSolidSwatch(
  activeTool: BrushToolId,
  rainbowSubMode: RainbowSubMode,
  hasActivePattern: boolean
): boolean {
  if (activeTool === 'rainbow_glitter' && rainbowSubMode === 'rainbow') return false;
  if (activeTool === 'pattern_brush') return false;
  if (activeTool === 'bucket' && hasActivePattern) return false;
  return true;
}

/** Renders the desktop/mobile swatch strip for Brights (with Rainbow Swirl) or Softs + recent colors. */
export function renderDeskSwatches(
  rack: HTMLElement,
  shell: HTMLElement,
  prefs: StudioPreferences,
  opts: {
    paletteTab: PaletteTabId;
    recentColors: readonly string[];
    hasActivePattern?: boolean;
    onSelectColor: (hex: string) => void;
    onSelectRainbowSwirl: () => void;
  }
): void {
  const restoreFocus = captureFocusWithin(rack);
  rack.innerHTML = '';
  const whiteSwatch = SWATCH_PALETTE.find((s) => s.id === 'white');
  const effectiveTab: PaletteTabId =
    opts.paletteTab === 'mix' && prefs.tier !== 'studio' ? 'brights' : opts.paletteTab;

  const allowSolidActive = shouldHighlightSolidSwatch(
    prefs.activeTool,
    prefs.rainbowSubMode,
    Boolean(opts.hasActivePattern)
  );

  if (effectiveTab === 'softs') {
    const softList = SWATCH_PALETTE.filter((s) => s.tab === 'pastel' || s.tab === 'nature');
    const softHexSet = new Set(softList.map((s) => s.hex.toUpperCase()));
    if (whiteSwatch) softHexSet.add(whiteSwatch.hex.toUpperCase());

    for (const sw of softList) {
      const isActive = allowSolidActive && sw.hex.toUpperCase() === prefs.activeColor.toUpperCase();
      appendSwatchButton(rack, shell, sw, isActive, () => {
        opts.onSelectColor(sw.hex);
      });
    }
    if (whiteSwatch) {
      const isWhiteActive =
        allowSolidActive && whiteSwatch.hex.toUpperCase() === prefs.activeColor.toUpperCase();
      appendSwatchButton(rack, shell, whiteSwatch, isWhiteActive, () => {
        opts.onSelectColor(whiteSwatch.hex);
      });
    }
    const recentShapes: readonly SwatchDef['shapeHint'][] = ['circle', 'triangle', 'square'];
    const recentExtra = opts.recentColors.filter((hex) => !softHexSet.has(hex.toUpperCase())).slice(0, 3);
    recentExtra.forEach((hex, idx) => {
      const isActive = allowSolidActive && hex.toUpperCase() === prefs.activeColor.toUpperCase();
      const recSw: SwatchDef = {
        id: `recent-${idx}`,
        hex,
        label: `Recent Color ${hex}`,
        shapeHint: recentShapes[idx % recentShapes.length],
        tab: 'pastel',
      };
      const recBtn = appendSwatchButton(rack, shell, recSw, isActive, () => {
        opts.onSelectColor(hex);
      });
      recBtn.dataset.swatchTone = isLightSwatchHex(hex) ? 'light' : 'dark';
    });
  } else {
    const coreSwatches = SWATCH_PALETTE.filter((s) => s.tab === 'play');
    for (const sw of coreSwatches) {
      const isActive = allowSolidActive && sw.hex.toUpperCase() === prefs.activeColor.toUpperCase();
      appendSwatchButton(rack, shell, sw, isActive, () => {
        opts.onSelectColor(sw.hex);
      });
    }
    // 12th slot: Rainbow Swirl trigger for rainbow_glitter (Rainbow Ribbon)
    const rainbowBtn = document.createElement('button');
    rainbowBtn.type = 'button';
    const isRainbow = prefs.activeTool === 'rainbow_glitter' && prefs.rainbowSubMode === 'rainbow';
    rainbowBtn.className = isRainbow ? 'swatch-btn active' : 'swatch-btn';
    rainbowBtn.dataset.touchRole = 'primary';
    rainbowBtn.dataset.swatchId = 'rainbow-swirl';
    rainbowBtn.setAttribute('aria-label', 'Rainbow Magic Brush');
    rainbowBtn.setAttribute('aria-pressed', isRainbow ? 'true' : 'false');
    rainbowBtn.style.setProperty(
      'background',
      'conic-gradient(#ee3233, #ff7a1a, #fcd116, #00a86b, #00aeef, #7b4bb7, #ff69b4, #ee3233)'
    );
    bindTactileButtonTap(rainbowBtn, shell, () => {
      opts.onSelectRainbowSwirl();
    });
    rack.appendChild(rainbowBtn);
  }

  syncContainerScrollCue(rack);
  restoreFocus();
}

/** Wires pointer-safe tap listeners for tools, popovers, undo/redo/clear, and craft triggers. */
export function bindDeskToolbarEvents(
  shell: HTMLElement,
  getPrefs: () => StudioPreferences,
  actions: DeskToolbarActions,
  closePopovers: () => void
): void {
  for (const toolBtn of document.querySelectorAll<HTMLButtonElement>('.tool-btn')) {
    bindTactileButtonTap(toolBtn, shell, () => {
      const toolId = toolBtn.dataset.tool as BrushToolId | undefined;
      if (!toolId) return;
      const shapeArmed = document.getElementById('btn-shapes')?.dataset.shapeArmed === 'true';
      actions.onSelectTool(toolId, getPrefs().activeTool === toolId && !shapeArmed);
    });
  }

  const bindById = (id: string, fn: () => void) => {
    const el = document.getElementById(id);
    if (el instanceof HTMLButtonElement) bindTactileButtonTap(el, shell, fn);
  };
  const idBindings: ReadonlyArray<readonly [string, () => void]> = [
    ['btn-mode-fold', actions.onOpenFoldStudio],
    ['btn-mode-stickers', actions.onOpenStickerStudio],
    ['btn-tablet-stickers', actions.onOpenStickerStudio],
    ['btn-compact-stickers', actions.onOpenStickerStudio],
    ['btn-tablet-cutout', actions.onOpenFoldStudio],
    ['btn-compact-cutout', actions.onOpenFoldStudio],
    ['btn-tablet-shapes', actions.onToggleShapesPopover],
    ['btn-compact-shapes', actions.onToggleShapesPopover],
    ['btn-tablet-mirror', actions.onToggleSymmetryPopover],
    ['btn-tablet-outline', actions.onConvertDrawingToColoring],
    ['btn-paper-outline', actions.onConvertDrawingToColoring],
    ['btn-tablet-ink-lines', () => actions.onToggleLineArt?.()],
    ['btn-paper-ink-lines', () => actions.onToggleLineArt?.()],
    ['btn-palette-cycle', () => actions.onCyclePaletteTab?.()],
    ['btn-top-replay', () => actions.onOpenCurrentReplay?.()],
    ['btn-desk-replay', () => actions.onOpenCurrentReplay?.()],
    ['btn-mode-pattern', actions.onOpenPatternStudio],
    ['btn-color-pot', actions.onToggleColorTray],
    ['btn-active-brush', actions.onToggleActiveBrushPopover],
    ['btn-rail-brush-size', () => actions.onToggleRailBrushSize?.()],
    ['btn-close-brush-popover', actions.onClosePopovers],
    ['btn-close-shapes-popover', actions.onClosePopovers],
    ['btn-close-symmetry-popover', actions.onClosePopovers],
    ['btn-desk-menu', actions.onToggleDeskMenu],
    ['btn-close-desk-menu', actions.onClosePopovers],
    ['btn-desk-install', () => actions.onInstallApp?.()],
    [
      'btn-close-install-help',
      () => {
        actions.onTapFeedback();
        getPwaInstallController()?.closeInstallHelpDialog();
      },
    ],
    ['btn-desk-gallery', actions.onOpenGallery],
    ['btn-desk-zoom', actions.onTogglePhoneZoom],
    ['btn-desk-layers', actions.onToggleLayersPopover],
    ['btn-close-color-tray', actions.onClosePopovers],
    ['btn-close-addons-popover', actions.onClosePopovers],
    ['btn-close-paper-popover', actions.onClosePopovers],
    ['btn-dock-mirror', actions.onToggleSymmetryPopover],
    ['btn-dock-addons', actions.onToggleAddonsPopover],
    ['btn-stay-inside', actions.onToggleStayInside],
    ['btn-shapes', actions.onToggleShapesPopover],
    ['btn-undo', actions.onUndo],
    ['btn-redo', actions.onRedo],
    ['btn-mute', actions.onToggleMute],
    ['btn-paper-sheet', actions.onTogglePaperPopover],
    ['btn-quick-new-sheet', actions.onNewSheet],
    ['btn-sheets-ribbon', actions.onOpenGallery],
    ['btn-drawing-to-coloring', actions.onConvertDrawingToColoring],
    ['btn-phone-zoom', actions.onTogglePhoneZoom],
    ['btn-sticker-delete', () => actions.onDeleteSelectedSticker?.()],
  ];
  for (const [id, fn] of idBindings) bindById(id, fn);

  const bindQuery = (selector: string, handler: (btn: HTMLButtonElement) => void) => {
    for (const el of document.querySelectorAll<HTMLButtonElement>(selector)) {
      bindTactileButtonTap(el, shell, () => handler(el));
    }
  };
  bindQuery('[data-palette-tab]', (b) => {
    const tab = b.dataset.paletteTab as PaletteTabId | undefined;
    if (tab) actions.onSelectPaletteTab(tab);
  });
  bindRovingTablist(document.getElementById('palette-tabs'), (b) => {
    const tab = b.dataset.paletteTab as PaletteTabId | undefined;
    if (tab) actions.onSelectPaletteTab(tab);
  });
  bindQuery('[data-size-preset]', (b) => {
    const preset = b.dataset.sizePreset as BrushSizePreset | undefined;
    if (preset && SIZE_PEBBLE_PX[preset]) actions.onSelectSizePreset(preset);
  });
  bindQuery('[data-rainbow-sub]', (b) => {
    const sub = b.dataset.rainbowSub as RainbowSubMode | undefined;
    if (sub) actions.onSelectRainbowSub(sub);
  });
  bindQuery('[data-paper-stock]', (b) => {
    const paperId = b.dataset.paperStock as PaperId | undefined;
    if (paperId && PAPER_STOCKS[paperId]) actions.onSelectPaperStock(paperId);
  });

  const clearTriggerBtn = document.getElementById('btn-clear-trigger');
  const clearDialog = document.getElementById('confirm-clear-dialog');
  if (clearTriggerBtn instanceof HTMLButtonElement && clearDialog instanceof HTMLDialogElement) {
    bindTactileButtonTap(clearTriggerBtn, shell, () => {
      if (hasOtherOpenDialog(clearDialog)) return;
      prepDialogReturn(clearDialog, [], clearTriggerBtn, true);
      closePopovers();
      actions.onBeforeOpenClear?.();
      if (!clearDialog.open) clearDialog.showModal();
      actions.onTapFeedback();
    });
  }
  bindById('btn-confirm-clear-yes', () => {
    if (clearDialog instanceof HTMLDialogElement) clearDialog.close();
    actions.onConfirmClear();
  });
  bindById('btn-confirm-clear-no', () => {
    if (clearDialog instanceof HTMLDialogElement) clearDialog.close();
    actions.onTapFeedback();
  });
}
