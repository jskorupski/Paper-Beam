import type { HapticsController } from '../audio/haptics';
import type { SoundEngine } from '../audio/sound-engine';
import { SIZE_HIDDEN_TOOLS, SIZE_PEBBLE_PX } from '../core/brush-math';
import type { BrushToolId, StudioCommand, StudioMode, StudioPreferences } from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import { savePreferences } from '../storage/prefs-store';
import {
  findActiveDeskPopoverTrigger,
  findStickerDrawerTrigger,
  focusNoScroll,
  hasOtherOpenDialog,
  rememberBrushPopoverTrigger,
  rememberDialogReturnFocus,
  resolveVisibleReturnTrigger,
} from './a11y-focus-helpers';
import type { ArtworkSessionManager } from './artwork-session';
import type { ColoringPickerModal } from './coloring-picker';
import type { DeskToolbarActions, PaletteTabId } from './desk-toolbar';
import {
  closeDeskPopovers,
  getPickerRememberedBrushes,
  isCompactTabletViewport,
  isPhoneViewport,
} from './desk-toolbar';
import { byId } from './dom-svg-helpers';
import type { FoldStudioModal } from './fold-studio-ui';
import type { GalleryView } from './gallery-view';
import type { PatternStudioModal } from './pattern-maker-ui';
import type { PatternPickerPopover } from './pattern-picker-popover';
import { getPwaInstallController } from './pwa-install-controller';
import type { StickerInteractionController } from './sticker-interaction';
import type { StickerStudioModal } from './sticker-maker-ui';
import {
  activateRainbowSwirlOp,
  applyCrossTabPreferencesOp,
  ensurePatternBrushArmedOp,
  getDefaultActiveBrushForPicker,
  handleStudioEscapeOp,
  openDeskPopoverOp,
  openStudioReplayOp,
  prepareFreshSheetToolStateOp,
  resolveViewportClass,
  shouldClearActivePatternOnToolChange,
  toggleDeskPopoverOp,
} from './studio-app-helpers';
import { ensureInfoToast, showInfoToast } from './studio-toast';
import { resolveToolForTier } from './studio-viewport-sync';
import type { SymmetryPopover } from './symmetry-popover';
import type { TierController } from './tier-controller';

export {
  activateRainbowSwirlOp,
  applyCrossTabPreferencesOp,
  ensureInfoToast,
  ensurePatternBrushArmedOp,
  getDefaultActiveBrushForPicker,
  handleStudioEscapeOp,
  openDeskPopoverOp,
  openStudioReplayOp,
  prepareFreshSheetToolStateOp,
  resolveViewportClass,
  shouldClearActivePatternOnToolChange,
  showInfoToast,
  toggleDeskPopoverOp,
};

export interface StudioAppActionHost {
  shell: HTMLElement;
  sound: SoundEngine;
  haptics: HapticsController;
  stack: CanvasStack;
  session: ArtworkSessionManager;
  coloringPicker: ColoringPickerModal;
  foldStudio: FoldStudioModal;
  stickerStudio: StickerStudioModal;
  patternStudio: PatternStudioModal;
  patternPicker: PatternPickerPopover;
  symmetryPopover: SymmetryPopover;
  tierController: TierController;
  galleryView: GalleryView;
  stickerInteraction: StickerInteractionController;
  getPrefs: () => StudioPreferences;
  getLastFillPan: () => { x: number; y: number };
  setLastFillPan: (pan: { x: number; y: number }) => void;
  onFitAllReset?: () => void;
  getCoverFillZoom?: () => number;
  getActiveArtworkId: () => string;
  getPreviousDrawingTool: () => BrushToolId;
  setPreviousDrawingTool: (tool: BrushToolId) => void;
  setMode: (mode: StudioMode) => void;
  setPaletteTab: (tab: PaletteTabId) => void;
  selectActiveColor: (hex: string) => void;
  syncPaletteTabsUi: () => void;
  renderSwatches: () => void;
  syncToolUi: () => void;
  syncColoringUi: () => void;
  syncUndoRedoUi: () => void;
  syncMuteUi: () => void;
  syncPopoverUi: () => void;
  openPopover: (id: string) => void;
  togglePopover: (id: string) => void;
  closePopovers: () => boolean;
  handleSelectColoringPage: (pageId: string | null) => Promise<void>;
  disarmShapes: () => void;
  armDefaultShape: () => boolean;
  ensureDefaultSymmetry: () => void;
  startFreshSheet: () => Promise<void>;
  convertDrawingToColoring: () => Promise<number>;
  openCurrentReplay: () => Promise<void>;
  flushIfDirty: () => Promise<void>;
  persistCommand: (cmd: StudioCommand | readonly StudioCommand[]) => Promise<void>;
  persistUndoRedo: () => Promise<void>;
  persistSceneMetaOnly: () => Promise<void>;
  hasSheetContent: () => boolean;
  clearAutoFillPending?: () => void;
  hideHoverPreview?: () => void;
  refreshHoverPreview?: () => void;
}

/** Builds toolbar action handlers cleanly outside `StudioApp` (`ARCH-ERGONOMICS-01`). */
export function createStudioToolbarActions(h: StudioAppActionHost): DeskToolbarActions {
  let galleryOpening = false;
  let stickerOpening = false;
  let patternOpening = false;
  const tapFeedback = () => {
    h.sound.playButtonTap();
    h.haptics.trigger('tap');
  };
  const openAsyncDialog = (
    key: 'pattern' | 'gallery',
    dlgId: string,
    fallbacks: readonly string[],
    prepare: () => Promise<unknown>,
    onOpen: () => unknown,
    disarm = false
  ) => {
    const busy = key === 'pattern' ? patternOpening : galleryOpening;
    if (busy || hasOtherOpenDialog()) return;
    if (key === 'pattern') patternOpening = true;
    else galleryOpening = true;
    const ret = resolveVisibleReturnTrigger(null, fallbacks);
    h.hideHoverPreview?.();
    h.closePopovers();
    if (disarm) h.disarmShapes();
    h.stickerStudio.close();
    tapFeedback();
    void prepare()
      .then(() => {
        if (h.shell.dataset.strokeActive === 'true' || hasOtherOpenDialog()) return;
        h.hideHoverPreview?.();
        h.closePopovers();
        h.stickerStudio.close();
        rememberDialogReturnFocus(dlgId, ret);
        return onOpen();
      })
      .finally(() => {
        if (key === 'pattern') patternOpening = false;
        else galleryOpening = false;
      });
  };

  return {
    onSelectColor: (hex) => h.selectActiveColor(hex),
    onSelectRainbowSwirl: () => {
      activateRainbowSwirlOp(h.stack, h.getPrefs(), () => h.syncToolUi());
    },
    onSelectPaletteTab: (tab) => {
      if (tab === 'mix') {
        h.stickerStudio.close();
        closeDeskPopovers('color-tray-popover');
      }
      h.setPaletteTab(tab);
      h.syncPaletteTabsUi();
      h.renderSwatches();
      tapFeedback();
    },
    onCyclePaletteTab: () => {
      const isBrights = byId('btn-palette-brights')?.classList.contains('active') ?? true;
      h.setPaletteTab(isBrights ? 'softs' : 'brights');
      h.syncPaletteTabsUi();
      h.renderSwatches();
      tapFeedback();
    },
    onToggleColorTray: () => {
      h.stickerStudio.close();
      tapFeedback();
      h.togglePopover('color-tray-popover');
    },
    onToggleActiveBrushPopover: () => {
      h.stickerStudio.close();
      h.disarmShapes();
      tapFeedback();
      const prefs = h.getPrefs();
      const mem = getPickerRememberedBrushes();
      const picked = getDefaultActiveBrushForPicker(prefs.activeTool, h.getPreviousDrawingTool(), {
        compactBrush: mem.compact,
        extraBrush: mem.extra,
      });
      const resolvedTool = resolveToolForTier(prefs.tier, picked);
      if (prefs.activeTool !== resolvedTool) {
        const prevTool = prefs.activeTool;
        prefs.activeTool = resolvedTool;
        if (
          shouldClearActivePatternOnToolChange(prevTool, resolvedTool) &&
          h.stack.getActivePatternId() !== null
        ) {
          h.stack.setActivePattern(null);
        }
        savePreferences(prefs);
        h.syncToolUi();
        h.renderSwatches();
      }
      rememberBrushPopoverTrigger('btn-active-brush');
      h.togglePopover('brush-popover');
    },
    onToggleRailBrushSize: () => {
      const prefs = h.getPrefs();
      if (SIZE_HIDDEN_TOOLS.has(prefs.activeTool)) return;
      h.stickerStudio.close();
      h.disarmShapes();
      tapFeedback();
      rememberBrushPopoverTrigger('btn-rail-brush-size');
      h.togglePopover('brush-popover');
    },
    onToggleDeskMenu: () => {
      h.stickerStudio.close();
      tapFeedback();
      h.togglePopover('desk-menu-popover');
    },
    onToggleLayersPopover: () => {
      h.stickerStudio.close();
      tapFeedback();
      h.tierController.renderLayersPopover();
      h.togglePopover('layers-popover');
    },
    onSelectTool: (toolId, alreadyActive) => {
      h.stickerStudio.close();
      h.disarmShapes();
      const prefs = h.getPrefs();
      const nonBrush = (t: BrushToolId) =>
        t === 'eyedropper' || t === 'eraser' || t === 'smudge' || t === 'bucket';
      if (nonBrush(toolId)) {
        if (
          !nonBrush(prefs.activeTool) &&
          prefs.activeTool !== 'rainbow_glitter' &&
          prefs.activeTool !== 'pattern_brush'
        ) {
          h.setPreviousDrawingTool(prefs.activeTool);
        }
      } else if (toolId !== 'rainbow_glitter' && toolId !== 'pattern_brush') {
        h.setPreviousDrawingTool(toolId);
      }
      const prevTool = prefs.activeTool;
      prefs.activeTool = toolId;
      if (shouldClearActivePatternOnToolChange(prevTool, toolId) && h.stack.getActivePatternId() !== null) {
        h.stack.setActivePattern(null);
      }
      ensurePatternBrushArmedOp(prefs, h.stack, h.patternPicker, h.session);
      savePreferences(prefs);
      h.syncToolUi();
      h.renderSwatches();
      tapFeedback();
      if (alreadyActive && (toolId !== 'bucket' || prefs.tier !== 'play') && toolId !== 'eyedropper') {
        h.togglePopover('brush-popover');
      } else if (
        (toolId === 'rainbow_glitter' || toolId === 'pattern_brush') &&
        (isPhoneViewport() || isCompactTabletViewport())
      ) {
        h.openPopover('brush-popover');
        const focusEl =
          toolId === 'rainbow_glitter' ? byId('rainbow-sub-toggle') : byId('brush-pattern-picker');
        focusEl?.scrollIntoView({ block: 'nearest' });
      } else {
        h.closePopovers();
      }
    },
    onOpenFoldStudio: () => {
      if (hasOtherOpenDialog()) return;
      const ret = resolveVisibleReturnTrigger(null, [
        'btn-tablet-cutout',
        'btn-compact-cutout',
        'btn-dock-addons',
      ]);
      h.hideHoverPreview?.();
      h.closePopovers();
      h.disarmShapes();
      h.stickerStudio.close();
      tapFeedback();
      rememberDialogReturnFocus('fold-studio-dialog', ret);
      h.foldStudio.open(h.getPrefs().tier);
    },
    onOpenStickerStudio: () => {
      h.hideHoverPreview?.();
      h.closePopovers();
      h.disarmShapes();
      tapFeedback();
      if (h.stickerStudio.isOpen()) {
        h.stickerStudio.close();
        focusNoScroll(findStickerDrawerTrigger());
        return;
      }
      if (stickerOpening || hasOtherOpenDialog()) return;
      stickerOpening = true;
      void h.session
        .ensureCustomAssetsHydrated()
        .then(() => {
          if (h.shell.dataset.strokeActive === 'true' || hasOtherOpenDialog()) return;
          h.hideHoverPreview?.();
          h.closePopovers();
          h.stickerStudio.open(h.getPrefs().tier);
        })
        .finally(() => {
          stickerOpening = false;
        });
    },
    onOpenPatternStudio: () =>
      openAsyncDialog(
        'pattern',
        'pattern-studio-dialog',
        ['btn-dock-addons', 'btn-active-brush'],
        () => h.session.ensureCustomAssetsHydrated(),
        () => h.patternStudio.open(h.getPrefs().tier),
        true
      ),
    onToggleSymmetryPopover: () => {
      h.stickerStudio.close();
      tapFeedback();
      const wasOpen = !(byId('symmetry-popover')?.hidden ?? true);
      if (!wasOpen && h.stack.getSymmetryMode() === 'none') {
        h.ensureDefaultSymmetry();
      }
      h.symmetryPopover.render(h.getPrefs().tier, h.stack.getSymmetryMode());
      h.togglePopover('symmetry-popover');
    },
    onToggleStayInside: () => {
      if (!h.stack.isLineArtVisible()) return;
      const prefs = h.getPrefs();
      prefs.stayInsideLines = !prefs.stayInsideLines;
      savePreferences(prefs);
      h.stack.setStayInsideLines(prefs.stayInsideLines);
      h.syncColoringUi();
      tapFeedback();
    },
    onToggleShapesPopover: () => {
      h.stickerStudio.close();
      tapFeedback();
      const wasOpen = !(byId('shapes-popover')?.hidden ?? true);
      if (!wasOpen) {
        if (h.stack.getSelectedStickerId() !== null) {
          h.stack.selectSticker(null);
          h.syncColoringUi();
        }
        h.armDefaultShape();
      }
      h.togglePopover('shapes-popover');
    },
    onSelectSizePreset: (preset) => {
      const prefs = h.getPrefs();
      prefs.brushSizePx = SIZE_PEBBLE_PX[preset];
      savePreferences(prefs);
      h.tierController.renderBrushControls(prefs);
      h.syncPopoverUi();
      h.refreshHoverPreview?.();
      tapFeedback();
    },
    onSelectRainbowSub: (sub) => {
      const prefs = h.getPrefs();
      prefs.rainbowSubMode = sub;
      savePreferences(prefs);
      h.syncPopoverUi();
      h.renderSwatches();
      h.closePopovers();
      h.refreshHoverPreview?.();
      tapFeedback();
    },
    onUndo: () => {
      if (h.stack.undo()) {
        void h.persistUndoRedo();
        const p = h.getPrefs();
        const livePaper = h.stack.getActivePaper();
        if (p.activePaper !== livePaper) {
          p.activePaper = livePaper;
          savePreferences(p);
        }
        h.setMode(h.stack.getActiveColoringPageId() ? 'color' : 'draw');
        h.sound.playUndoCue(false);
        h.haptics.trigger('undo');
        h.syncUndoRedoUi();
        h.syncPopoverUi();
        h.syncColoringUi();
        if (!byId('layers-popover')?.hidden) {
          h.tierController.renderLayersPopover();
        }
      }
    },
    onRedo: () => {
      if (h.stack.redo()) {
        void h.persistUndoRedo();
        const p = h.getPrefs();
        const livePaper = h.stack.getActivePaper();
        if (p.activePaper !== livePaper) {
          p.activePaper = livePaper;
          savePreferences(p);
        }
        h.setMode(h.stack.getActiveColoringPageId() ? 'color' : 'draw');
        h.sound.playUndoCue(true);
        h.haptics.trigger('undo');
        h.syncUndoRedoUi();
        h.syncPopoverUi();
        h.syncColoringUi();
        if (!byId('layers-popover')?.hidden) {
          h.tierController.renderLayersPopover();
        }
      }
    },
    onToggleMute: () => {
      const prefs = h.getPrefs();
      prefs.sfxEnabled = !prefs.sfxEnabled;
      savePreferences(prefs);
      h.sound.setEnabled(prefs.sfxEnabled);
      if (prefs.sfxEnabled) h.sound.playButtonTap();
      h.haptics.trigger('tap');
      h.syncMuteUi();
    },
    onTogglePaperPopover: () => {
      h.stickerStudio.close();
      tapFeedback();
      h.togglePopover('paper-popover');
    },
    onToggleAddonsPopover: () => {
      h.stickerStudio.close();
      tapFeedback();
      h.togglePopover('addons-popover');
    },
    onSelectPaperStock: (paperId) => {
      const prefs = h.getPrefs();
      prefs.activePaper = paperId;
      savePreferences(prefs);
      const recordCmd = h.hasSheetContent();
      if (paperId !== h.stack.getActivePaper()) {
        const outcome = h.stack.setPaper(paperId, recordCmd);
        if (recordCmd) {
          if (outcome === 'popped') {
            void h.persistCommand([]);
          } else if (outcome === 'pushed' || outcome === 'coalesced') {
            const lastCmd = h.stack.history.getActiveCommands().at(-1);
            if (lastCmd?.kind === 'set_paper') void h.persistCommand(lastCmd);
          }
        }
      }
      h.syncPopoverUi();
      h.syncUndoRedoUi();
      h.syncColoringUi();
      h.refreshHoverPreview?.();
      tapFeedback();
    },
    onNewSheet: () => {
      h.hideHoverPreview?.();
      h.closePopovers();
      h.stickerStudio.close();
      tapFeedback();
      void h.startFreshSheet();
    },
    onConvertDrawingToColoring: () => {
      h.stickerStudio.close();
      void h.convertDrawingToColoring().then((count) => {
        if (count < 0) return;
        h.closePopovers();
        h.syncColoringUi();
        h.syncUndoRedoUi();
        if (count > 0) {
          h.sound.playBucketPop();
          h.haptics.trigger('bucket');
          showInfoToast(h.shell, 'Outline page ready — original saved in Sheets');
        } else {
          h.sound.playUndoCue(false);
          showInfoToast(h.shell, 'Draw something first to make an Outline Page!');
        }
      });
    },
    onBeforeOpenClear: () => {
      h.hideHoverPreview?.();
      h.stickerStudio.close();
    },
    onConfirmClear: () => {
      const prefs = h.getPrefs();
      if (prefs.tier === 'play') {
        const cmds = h.stack.clearAllLayersAndStickers(prefs.tier);
        if (cmds[0]) void h.persistCommand(cmds[0]);
      } else {
        const cmd = h.stack.clearActiveLayer(prefs.tier);
        void h.persistCommand(cmd);
      }
      h.syncUndoRedoUi();
      h.syncColoringUi();
      if (!byId('layers-popover')?.hidden) {
        h.tierController.renderLayersPopover();
      }
      h.sound.playClearWhoosh();
      h.haptics.trigger('clear');
    },
    onTogglePhoneZoom: () => {
      h.clearAutoFillPending?.();
      h.closePopovers();
      const zoomed = h.stack.getZoom() > 1.01;
      if (zoomed) {
        h.setLastFillPan(h.stack.getPan());
        h.stack.setZoom(1, 0, 0);
        h.onFitAllReset?.();
      } else {
        const savedPan = h.getLastFillPan();
        h.stack.setZoom(2, savedPan.x, savedPan.y);
      }
      h.syncColoringUi();
      tapFeedback();
    },
    onOpenGallery: () =>
      openAsyncDialog(
        'gallery',
        'gallery-dialog',
        ['btn-sheets-ribbon', 'btn-desk-menu'],
        () => h.flushIfDirty(),
        () => h.galleryView.open()
      ),
    onOpenCurrentReplay: () => {
      if (hasOtherOpenDialog()) return;
      h.hideHoverPreview?.();
      h.closePopovers();
      h.stickerStudio.close();
      tapFeedback();
      void h.openCurrentReplay();
    },
    onToggleLineArt: () => {
      h.stack.setLineArtVisible(!h.stack.isLineArtVisible());
      void h.persistSceneMetaOnly();
      h.syncColoringUi();
      if (!byId('layers-popover')?.hidden) {
        h.tierController.renderLayersPopover();
      }
      tapFeedback();
    },
    onDeleteSelectedSticker: () => h.stickerInteraction.deleteSelected(),
    onInstallApp: () => {
      if (hasOtherOpenDialog()) return;
      const ret = resolveVisibleReturnTrigger(null, ['btn-desk-menu']);
      h.hideHoverPreview?.();
      h.closePopovers();
      h.stickerStudio.close();
      tapFeedback();
      const install = getPwaInstallController();
      if (!install) return;
      if (install.canPromptNatively()) {
        void install.triggerNativeInstall();
      } else {
        install.openInstallHelpDialog(ret);
      }
    },
    onClosePopovers: () => {
      const trigger = findActiveDeskPopoverTrigger();
      const closed = h.closePopovers();
      tapFeedback();
      if (closed && trigger) focusNoScroll(trigger);
    },
    onTapFeedback: () => h.sound.playButtonTap(),
  };
}
