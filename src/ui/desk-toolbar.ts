import { SIZE_HIDDEN_TOOLS, SIZE_PEBBLE_PX } from '../core/brush-math';
import { PAPER_STOCKS } from '../core/color-palettes';
import type {
  BrushSizePreset,
  BrushToolId,
  PaperId,
  RainbowSubMode,
  StudioPreferences,
  SymmetryMode,
} from '../core/types';
import { bindTactileButtonTap } from '../input/tactile-tap';
import {
  bindRovingTablist,
  hasOtherOpenDialog,
  isCompactTabletViewport,
  isPhoneViewport,
  isPortraitPhoneViewport,
  prepDialogReturn,
} from './a11y-focus-helpers';
import {
  type FolioHeaderState,
  type PaletteTabId,
  renderDeskSwatches,
  shouldHighlightSolidSwatch,
  syncFolioHeaderUi,
} from './desk-header-and-swatches';
import {
  createStrokeIcon,
  hexToHsv,
  makeRangeInput,
  scheduleContainerScrollCue,
  svgNode,
  syncActiveColorVar,
  syncContainerScrollCue,
  syncMuteButtonUi,
  syncRailBrushSizeButton,
  syncUndoRedoButtons,
  TOOL_BUTTON_META,
} from './desk-tool-grid';
import {
  setAttrIfChanged,
  setElementHidden,
  setTextIfChanged,
  toggleClassIfChanged,
} from './dom-svg-helpers';
import { getPwaInstallController } from './pwa-install-controller';
import { syncSymmetryModifierButtons } from './symmetry-popover';

export {
  createStrokeIcon,
  type FolioHeaderState,
  hexToHsv,
  isCompactTabletViewport,
  isPhoneViewport,
  isPortraitPhoneViewport,
  makeRangeInput,
  type PaletteTabId,
  renderDeskSwatches,
  scheduleContainerScrollCue,
  setElementHidden,
  shouldHighlightSolidSwatch,
  svgNode,
  syncActiveColorVar,
  syncContainerScrollCue,
  syncFolioHeaderUi,
  syncMuteButtonUi,
  syncUndoRedoButtons,
};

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

export const CORE_TABLET_TOOLS = new Set<BrushToolId>([
  'crayon',
  'marker',
  'watercolor',
  'rainbow_glitter',
  'bucket',
  'eraser',
]);
const NON_BRUSH_TOOLS = new Set<BrushToolId>(['bucket', 'eraser', 'eyedropper', 'smudge']);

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
      const isBucketOrEraser =
        selectedBrushTool !== undefined
          ? selectedBrushTool === 'bucket' || selectedBrushTool === 'eraser'
          : Boolean(
              document.querySelector(
                '.tool-btn[data-tool="bucket"].active, .tool-btn[data-tool="eraser"].active'
              )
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
    toggleClassIfChanged(el, 'active', active);
    setAttrIfChanged(el, 'aria-pressed', active ? 'true' : 'false');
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
    toggleClassIfChanged(el, 'active', active);
    setAttrIfChanged(el, 'aria-pressed', active ? 'true' : 'false');
  }
  for (const btn of document.querySelectorAll<HTMLElement>('.tool-btn[data-tool="rainbow_glitter"]')) {
    const pips = btn.querySelectorAll<HTMLElement>('.pips-2-mini .pip');
    if (pips[0]) toggleClassIfChanged(pips[0], 'off', prefs.rainbowSubMode !== 'rainbow');
    if (pips[1]) toggleClassIfChanged(pips[1], 'off', prefs.rainbowSubMode !== 'glitter');
  }
  for (const el of document.querySelectorAll<HTMLButtonElement>('[data-paper-stock]')) {
    const active = el.dataset.paperStock === prefs.activePaper;
    toggleClassIfChanged(el, 'active', active);
    setAttrIfChanged(el, 'aria-pressed', active ? 'true' : 'false');
  }
  syncSymmetryModifierButtons(symmetryMode);
  syncRailBrushSizeButton(prefs);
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
