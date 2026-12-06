import { SIZE_PEBBLE_PX } from '../core/brush-math';
import { getSwatchesForTier, PAPER_STOCKS } from '../core/color-palettes';
import type {
  BrushSizePreset,
  BrushToolId,
  PaperId,
  RainbowSubMode,
  ShapeKind,
  StudioPreferences,
} from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';

export interface DeskToolbarActions {
  onSelectColor: (hex: string) => void;
  onSelectTool: (toolId: BrushToolId, wasActive: boolean) => void;
  onOpenDrawMode: () => void;
  onOpenMobileModePopover: () => void;
  onOpenColoringPicker: () => void;
  onOpenFoldStudio: () => void;
  onOpenStickerStudio: () => void;
  onOpenPatternStudio: () => void;
  onToggleSymmetryPopover: () => void;
  onToggleStayInside: () => void;
  onToggleShapesPopover: () => void;
  onStampShape: (kind: ShapeKind) => void;
  onSelectSizePreset: (preset: BrushSizePreset) => void;
  onSelectRainbowSub: (sub: RainbowSubMode) => void;
  onUndo: () => void;
  onRedo: () => void;
  onToggleMute: () => void;
  onTogglePaperPopover: () => void;
  onSelectPaperStock: (paperId: PaperId) => void;
  onNewSheet: () => void;
  onConvertDrawingToColoring: () => void;
  onConfirmClear: () => void;
  onTogglePhoneZoom: () => void;
  onOpenGallery: () => void;
  onOpenMobileTier: () => void;
  onTapFeedback: () => void;
}

export function syncContainerScrollCue(el: HTMLElement | null): void {
  if (!el) return;
  const horizontal = el.scrollWidth > el.clientWidth + 4;
  const vertical = el.scrollHeight > el.clientHeight + 4;
  const hasMoreX = horizontal && el.scrollLeft + el.clientWidth < el.scrollWidth - 6;
  const hasMoreY = vertical && el.scrollTop + el.clientHeight < el.scrollHeight - 6;
  el.classList.toggle('can-scroll-end', hasMoreX || hasMoreY);
}

export function renderDeskSwatches(
  rack: HTMLElement,
  shell: HTMLElement,
  prefs: StudioPreferences,
  onSelectColor: (hex: string) => void
): void {
  rack.innerHTML = '';
  const swatches = getSwatchesForTier(prefs.tier);
  for (const sw of swatches) {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive = sw.hex.toUpperCase() === prefs.activeColor.toUpperCase();
    btn.className = isActive ? 'swatch-btn active' : 'swatch-btn';
    btn.dataset.touchRole = 'primary';
    btn.dataset.swatchId = sw.id;
    btn.dataset.shapeHint = sw.shapeHint;
    btn.setAttribute('aria-label', sw.label);
    btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    btn.style.setProperty('background-color', sw.hex);
    bindTactileButtonTap(btn, shell, () => {
      onSelectColor(sw.hex);
      for (const el of rack.querySelectorAll('.swatch-btn')) {
        const active = el === btn;
        el.classList.toggle('active', active);
        el.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
    });
    rack.appendChild(btn);
  }
  syncContainerScrollCue(rack);
}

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
      actions.onSelectTool(toolId, getPrefs().activeTool === toolId);
    });
  }

  const bindById = (id: string, fn: () => void) => {
    const el = document.getElementById(id);
    if (el instanceof HTMLButtonElement) bindTactileButtonTap(el, shell, fn);
  };

  bindById('btn-mode-draw', () => {
    if (window.innerWidth <= 760) actions.onOpenMobileModePopover();
    else actions.onOpenDrawMode();
  });
  bindById('btn-mobile-mode-draw', actions.onOpenDrawMode);

  for (const id of ['btn-mode-color', 'btn-mobile-mode-color']) {
    bindById(id, actions.onOpenColoringPicker);
  }
  for (const id of ['btn-mode-fold', 'btn-mobile-mode-fold']) {
    bindById(id, actions.onOpenFoldStudio);
  }
  for (const id of ['btn-mode-stickers', 'btn-mobile-mode-stickers']) {
    bindById(id, actions.onOpenStickerStudio);
  }
  for (const id of ['btn-mode-pattern', 'btn-mobile-mode-pattern']) {
    bindById(id, actions.onOpenPatternStudio);
  }

  bindById('btn-symmetry', actions.onToggleSymmetryPopover);
  bindById('btn-stay-inside', actions.onToggleStayInside);
  bindById('btn-shapes', actions.onToggleShapesPopover);
  bindById('btn-undo', actions.onUndo);
  bindById('btn-redo', actions.onRedo);
  bindById('btn-mute', actions.onToggleMute);
  bindById('btn-paper-sheet', actions.onTogglePaperPopover);
  bindById('btn-new-sheet', actions.onNewSheet);
  bindById('btn-drawing-to-coloring', actions.onConvertDrawingToColoring);
  bindById('btn-phone-zoom', actions.onTogglePhoneZoom);
  bindById('btn-gallery', actions.onOpenGallery);
  bindById('btn-mobile-tier', actions.onOpenMobileTier);

  for (const stampBtn of document.querySelectorAll<HTMLButtonElement>('[data-shape-stamp]')) {
    bindTactileButtonTap(stampBtn, shell, () => {
      const kind = stampBtn.dataset.shapeStamp as ShapeKind | undefined;
      if (kind) actions.onStampShape(kind);
    });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-size-preset]')) {
    bindTactileButtonTap(btn, shell, () => {
      const preset = btn.dataset.sizePreset as BrushSizePreset | undefined;
      if (preset && SIZE_PEBBLE_PX[preset]) actions.onSelectSizePreset(preset);
    });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-rainbow-sub]')) {
    bindTactileButtonTap(btn, shell, () => {
      const sub = btn.dataset.rainbowSub as RainbowSubMode | undefined;
      if (sub) actions.onSelectRainbowSub(sub);
    });
  }

  for (const stockBtn of document.querySelectorAll<HTMLButtonElement>('[data-paper-stock]')) {
    bindTactileButtonTap(stockBtn, shell, () => {
      const paperId = stockBtn.dataset.paperStock as PaperId | undefined;
      if (paperId && PAPER_STOCKS[paperId]) actions.onSelectPaperStock(paperId);
    });
  }

  const clearTriggerBtn = document.getElementById('btn-clear-trigger');
  const clearDialog = document.getElementById('confirm-clear-dialog');
  if (clearTriggerBtn instanceof HTMLButtonElement && clearDialog instanceof HTMLDialogElement) {
    bindTactileButtonTap(clearTriggerBtn, shell, () => {
      closePopovers();
      clearDialog.showModal();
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
