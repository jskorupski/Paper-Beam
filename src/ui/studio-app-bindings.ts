import type { HapticsController } from '../audio/haptics';
import type { SoundEngine } from '../audio/sound-engine';
import { SIZE_PEBBLE_PX } from '../core/brush-math';
import type { BrushToolId, ShapeKind, StudioCommand, StudioMode, StudioPreferences } from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import { savePreferences } from '../storage/prefs-store';
import type { ArtworkSessionManager } from './artwork-session';
import type { ColoringPickerModal } from './coloring-picker';
import { type DeskToolbarActions, isPortraitPhoneViewport, type PaletteTabId } from './desk-toolbar';
import type { FoldStudioModal } from './fold-studio-ui';
import type { GalleryView } from './gallery-view';
import type { PatternStudioModal } from './pattern-maker-ui';
import type { StickerInteractionController } from './sticker-interaction';
import type { StickerStudioModal } from './sticker-maker-ui';
import type { SymmetryPopover } from './symmetry-popover';
import type { TierController } from './tier-controller';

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
  symmetryPopover: SymmetryPopover;
  tierController: TierController;
  galleryView: GalleryView;
  stickerInteraction: StickerInteractionController;
  getPrefs: () => StudioPreferences;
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
  closePopovers: () => void;
  handleSelectColoringPage: (pageId: string | null) => Promise<void>;
  handleStampShape: (kind: ShapeKind, stampPath?: string) => void;
  startFreshSheet: () => Promise<void>;
  persistCommand: (cmd: StudioCommand) => Promise<void>;
}

/**
 * Builds toolbar action handlers cleanly outside `StudioApp` (`ARCH-ERGONOMICS-01`).
 */
export function createStudioToolbarActions(h: StudioAppActionHost): DeskToolbarActions {
  const tapFeedback = () => {
    h.sound.playButtonTap();
    h.haptics.trigger('tap');
  };

  return {
    onSelectColor: (hex) => h.selectActiveColor(hex),
    onSelectRainbowSwirl: () => {
      const prefs = h.getPrefs();
      prefs.activeTool = 'rainbow_glitter';
      prefs.rainbowSubMode = 'rainbow';
      savePreferences(prefs);
      h.syncToolUi();
    },
    onSelectPaletteTab: (tab) => {
      h.setPaletteTab(tab);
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
      tapFeedback();
      const prefs = h.getPrefs();
      if (prefs.activeTool === 'eraser') {
        const prev = h.getPreviousDrawingTool();
        prefs.activeTool = prev === 'eraser' ? 'crayon' : prev;
        savePreferences(prefs);
        h.syncToolUi();
      }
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
    onSelectOrientation: (orientation) => {
      h.stack.setArtboardOrientation(orientation, h.getPrefs().tier);
      h.syncColoringUi();
      tapFeedback();
    },
    onSelectTool: (toolId, alreadyActive) => {
      h.stickerStudio.close();
      const prefs = h.getPrefs();
      if (toolId === 'eyedropper' && prefs.activeTool !== 'eyedropper') {
        h.setPreviousDrawingTool(prefs.activeTool);
      } else if (toolId !== 'eyedropper') {
        h.setPreviousDrawingTool(toolId);
      }
      prefs.activeTool = toolId;
      savePreferences(prefs);
      h.syncToolUi();
      h.renderSwatches();
      tapFeedback();
      if (alreadyActive && toolId !== 'bucket' && toolId !== 'eyedropper') {
        h.togglePopover('brush-popover');
      } else if (toolId === 'rainbow_glitter') {
        h.openPopover('brush-popover');
      } else {
        h.closePopovers();
      }
    },
    onOpenDrawMode: () => {
      h.closePopovers();
      h.stickerStudio.close();
      if (h.stack.getActiveColoringPageId() !== null) {
        void h.handleSelectColoringPage(null);
      } else {
        h.setMode('draw');
        h.shell.dataset.mode = 'draw';
        h.syncColoringUi();
      }
      tapFeedback();
    },
    onOpenColoringPicker: () => {
      h.closePopovers();
      h.stickerStudio.close();
      tapFeedback();
      h.coloringPicker.open();
    },
    onOpenFoldStudio: () => {
      h.closePopovers();
      h.stickerStudio.close();
      tapFeedback();
      h.foldStudio.open(h.getPrefs().tier);
    },
    onOpenStickerStudio: () => {
      h.closePopovers();
      tapFeedback();
      if (h.stickerStudio.isOpen()) h.stickerStudio.close();
      else h.stickerStudio.open(h.getPrefs().tier);
    },
    onOpenPatternStudio: () => {
      h.closePopovers();
      h.stickerStudio.close();
      tapFeedback();
      h.patternStudio.open(h.getPrefs().tier);
    },
    onToggleSymmetryPopover: () => {
      h.stickerStudio.close();
      tapFeedback();
      h.symmetryPopover.render(h.getPrefs().tier, h.stack.getSymmetryMode());
      h.togglePopover('symmetry-popover');
    },
    onToggleStayInside: () => {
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
      h.togglePopover('shapes-popover');
    },
    onStampShape: (kind, stampPath) => h.handleStampShape(kind, stampPath),
    onSelectSizePreset: (preset) => {
      const prefs = h.getPrefs();
      prefs.brushSizePx = SIZE_PEBBLE_PX[preset];
      savePreferences(prefs);
      h.syncPopoverUi();
      tapFeedback();
    },
    onSelectRainbowSub: (sub) => {
      const prefs = h.getPrefs();
      prefs.rainbowSubMode = sub;
      savePreferences(prefs);
      h.syncPopoverUi();
      h.closePopovers();
      tapFeedback();
    },
    onUndo: () => {
      if (h.stack.undo()) {
        void h.session.syncReplayCommands(
          h.getActiveArtworkId(),
          h.stack.history.getActiveCommands(),
          h.getPrefs()
        );
        h.sound.playUndoCue(false);
        h.haptics.trigger('undo');
        h.syncUndoRedoUi();
        h.syncColoringUi();
      }
    },
    onRedo: () => {
      if (h.stack.redo()) {
        void h.session.syncReplayCommands(
          h.getActiveArtworkId(),
          h.stack.history.getActiveCommands(),
          h.getPrefs()
        );
        h.sound.playUndoCue(true);
        h.haptics.trigger('undo');
        h.syncUndoRedoUi();
        h.syncColoringUi();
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
    onSelectPaperStock: (paperId) => {
      const prefs = h.getPrefs();
      prefs.activePaper = paperId;
      savePreferences(prefs);
      h.stack.setPaper(paperId, true);
      const lastCmd = h.stack.history.getActiveCommands().at(-1);
      if (lastCmd?.kind === 'set_paper') void h.persistCommand(lastCmd);
      h.syncPopoverUi();
      h.syncUndoRedoUi();
      h.syncColoringUi();
      tapFeedback();
    },
    onNewSheet: () => {
      void h.startFreshSheet();
    },
    onConvertDrawingToColoring: () => {
      const prefs = h.getPrefs();
      const count = h.stack.convertDrawingToColoringPage();
      prefs.stayInsideLines = true;
      h.stack.setStayInsideLines(true);
      if (count > 0) {
        h.setMode('color');
        h.shell.dataset.mode = 'color';
      }
      savePreferences(prefs);
      h.closePopovers();
      h.syncColoringUi();
      h.syncUndoRedoUi();
      h.sound.playBucketPop();
      h.haptics.trigger('bucket');
    },
    onConfirmClear: () => {
      const prefs = h.getPrefs();
      if (prefs.tier === 'play') {
        h.stack.clearAllLayersAndStickers(prefs.tier);
        void h.session.syncReplayCommands(h.getActiveArtworkId(), h.stack.history.getActiveCommands(), prefs);
      } else {
        const cmd = h.stack.clearActiveLayer(prefs.tier);
        void h.persistCommand(cmd);
      }
      h.syncUndoRedoUi();
      h.syncColoringUi();
      h.sound.playClearWhoosh();
      h.haptics.trigger('clear');
    },
    onTogglePhoneZoom: () => {
      const defaultColorZoom = h.stack.getActiveColoringPageId() && isPortraitPhoneViewport() ? 1.35 : 2;
      const nextZoom = h.stack.getZoom() > 1.05 ? 1 : defaultColorZoom;
      h.stack.setZoom(nextZoom, 0, 0);
      h.syncColoringUi();
      tapFeedback();
    },
    onOpenGallery: () => {
      h.closePopovers();
      h.stickerStudio.close();
      void h.session.flushSnapshotNow(h.getActiveArtworkId(), h.getPrefs()).then(() => h.galleryView.open());
      tapFeedback();
    },
    onDeleteSelectedSticker: () => h.stickerInteraction.deleteSelected(),
    onClosePopovers: () => {
      h.closePopovers();
      tapFeedback();
    },
    onTapFeedback: () => h.sound.playButtonTap(),
  };
}
