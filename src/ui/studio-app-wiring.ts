import type { HapticsController } from '../audio/haptics';
import type { SoundEngine } from '../audio/sound-engine';
import { getSymmetryModesForTier } from '../core/fold-math';
import type {
  BrushToolId,
  StudioCommand,
  StudioMode,
  StudioPreferences,
  StudioTier,
  SymmetryMode,
} from '../core/types';
import { PointerController } from '../input/pointer-controller';
import type { CanvasStack } from '../render/canvas-stack';
import type { StudioDatabase } from '../storage/studio-db';
import type { ArtworkSessionManager } from './artwork-session';
import type { PaletteTabId } from './desk-toolbar';
import * as Desk from './desk-toolbar';
import { hasUserSheetMarks, NotebookController } from './notebook-controller';
import { PanRailController } from './pan-rail-controller';
import type { ShapeInteractionController } from './shape-interaction';
import * as AppBind from './studio-app-bindings';
import type { StickerInteractionController, StudioModalsBundle, StudioModalsContext } from './studio-modals';
import * as Modals from './studio-modals';
import * as VpSync from './studio-viewport-sync';

export interface StudioWiringHost {
  db: StudioDatabase;
  sound: SoundEngine;
  haptics: HapticsController;
  stack: CanvasStack;
  session: ArtworkSessionManager;
  shell: HTMLElement;
  canvas: HTMLCanvasElement;
  stage: HTMLElement;
  viewportGrid: HTMLElement;
  paperMat: HTMLElement;
  getPrefs: () => StudioPreferences;
  setPrefs: (next: StudioPreferences) => void;
  getMode: () => StudioMode;
  setMode: (mode: StudioMode) => void;
  getPaletteTab: () => PaletteTabId;
  setPaletteTab: (tab: PaletteTabId) => void;
  getPreviousDrawingTool: () => BrushToolId;
  setPreviousDrawingTool: (tool: BrushToolId) => void;
  getLastFillPan: () => { x: number; y: number };
  setLastFillPan: (pan: { x: number; y: number }) => void;
  getLastActiveSymmetry: () => SymmetryMode;
  getActiveArtworkId: () => string;
  setActiveArtworkId: (id: string) => void;
  getStoredCommandCount: () => number;
  setStoredCommandCount: (n: number) => void;
  getModals: () => StudioModalsBundle;
  getNotebooks: () => NotebookController;
  getPanRailCtrl: () => PanRailController;
  getStickerInteraction: () => StickerInteractionController;
  getShapeInteraction: () => ShapeInteractionController;
  flushPendingViewportFit: () => void;
  syncDisplay: (allowRotationExpand?: boolean) => void;
  selectActiveColor: (hex: string, continuous?: boolean) => void;
  setTier: (tier: StudioTier) => void;
  setSymmetryMode: (mode: SymmetryMode) => void;
  handleSelectColoringPage: (pageId: string | null) => Promise<void>;
  persistCommand: (cmd: StudioCommand | readonly StudioCommand[]) => Promise<void>;
  persistUndoRedo: () => Promise<void>;
  persistSceneMetaOnly: () => Promise<void>;
  syncUndoRedoUi: () => void;
  syncToolUi: () => void;
  syncMuteUi: () => void;
  syncPopoverUi: () => void;
  syncColoringUi: () => void;
  syncAllUi: () => void;
  syncPaletteTabsUi: () => void;
  renderSwatches: () => void;
  renderShapesUi: () => void;
  applyBodyPrefs: () => void;
  openPopover: (id: string) => void;
  togglePopover: (id: string) => void;
  closePopovers: () => boolean;
  closeDesktopMixIfOpen: () => boolean;
  disarmShapes: () => void;
  ensureActiveLayerVisibleForMark: () => void;
  prepareToolForFreshSheet: () => void;
  applySmartInitialCamera: () => void;
  openArtworkById: (id: string) => Promise<void>;
  openCurrentReplay: () => Promise<void>;
  launchReplayForArtwork: (id: string, speed?: 1 | 2 | 4) => Promise<void>;
  startFreshSheet: () => Promise<void>;
  restoreLatestArtwork: (force?: boolean) => Promise<void>;
  refreshSheetsCount: () => void;
  onChromePrefsChanged: () => void;
  hideHoverPreview?: () => void;
  refreshHoverPreview?: () => void;
  invalidateHoverLayout?: () => void;
}

export function createStudioNotebookController(h: StudioWiringHost): NotebookController {
  return new NotebookController({
    db: h.db,
    stack: h.stack,
    session: h.session,
    shell: h.shell,
    getPrefs: h.getPrefs,
    getMode: h.getMode,
    setMode: h.setMode,
    getActiveArtworkId: h.getActiveArtworkId,
    setActiveArtworkId: h.setActiveArtworkId,
    getStoredCommandCount: h.getStoredCommandCount,
    setStoredCommandCount: h.setStoredCommandCount,
    closeStickerDrawer: () => h.getModals().stickerStudio.close(),
    closePopovers: () => h.closePopovers(),
    prepareToolForFreshSheet: h.prepareToolForFreshSheet,
    applySmartInitialCamera: h.applySmartInitialCamera,
    syncAllUi: h.syncAllUi,
    playClearFeedback: () => {
      h.sound.playClearWhoosh();
      h.haptics.trigger('tap');
    },
    onSheetLoaded: () => h.syncDisplay(true),
  });
}

export function createStudioModalsContext(h: StudioWiringHost): StudioModalsContext {
  return {
    shell: h.shell,
    canvas: h.canvas,
    db: h.db,
    sound: h.sound,
    haptics: h.haptics,
    stack: h.stack,
    session: h.session,
    getPrefs: h.getPrefs,
    setPrefs: h.setPrefs,
    getPaletteTab: h.getPaletteTab,
    selectActiveColor: h.selectActiveColor,
    setTier: h.setTier,
    setSymmetryMode: h.setSymmetryMode,
    handleSelectColoringPage: h.handleSelectColoringPage,
    persistCommand: h.persistCommand,
    persistUndoRedo: h.persistUndoRedo,
    syncUndoRedoUi: h.syncUndoRedoUi,
    syncToolUi: h.syncToolUi,
    syncMuteUi: h.syncMuteUi,
    syncPopoverUi: h.syncPopoverUi,
    syncFolioHeader: h.syncColoringUi,
    renderSwatches: h.renderSwatches,
    applyBodyPrefs: h.applyBodyPrefs,
    closePopovers: h.closePopovers,
    openArtworkById: h.openArtworkById,
    getActiveArtworkId: h.getActiveArtworkId,
    flushIfDirty: () => h.getNotebooks().flushIfDirty(),
    openGalleryModal: async () => {
      h.hideHoverPreview?.();
      await h.getNotebooks().flushIfDirty();
      await h.getModals().galleryView.open();
    },
    launchReplayForArtwork: h.launchReplayForArtwork,
    startFreshSheet: () => {
      void h.startFreshSheet();
    },
    restoreLatestArtwork: h.restoreLatestArtwork,
    setOrientation: (o) => {
      h.stack.setArtboardOrientation(o, h.getPrefs().tier);
      h.invalidateHoverLayout?.();
      h.syncColoringUi();
    },
    onArtworkDeleted: (id) => {
      h.getNotebooks().handleArtworkDeleted(id);
      h.refreshSheetsCount();
    },
    onArtworkRestored: async (id) => {
      await h.getNotebooks().handleArtworkRestored(id);
      h.refreshSheetsCount();
    },
    onChromePrefsChanged: h.onChromePrefsChanged,
    hideHoverPreview: h.hideHoverPreview,
    refreshHoverPreview: h.refreshHoverPreview,
    persistSceneMetaOnly: h.persistSceneMetaOnly,
    openBlankDrawSheet: () => h.getNotebooks().openBlankDrawSheet(false, { skipStash: true }),
    convertDrawingToColoringPage: () => h.getNotebooks().convertDrawingToColoringSheet(),
    rerollProceduralPage: (pageId) => h.getNotebooks().rerollProceduralColoringPage(pageId),
  };
}

export function createStudioPointerController(h: StudioWiringHost): PointerController {
  return new PointerController(h.canvas, h.stage, h.shell, h.stack, {
    getParams: () => VpSync.buildPointerControllerParams(h.getPrefs(), h.stack),
    isHoverOverlayBlocked: () =>
      h.getModals().stickerStudio.isOpen() ||
      (h.getPaletteTab() === 'mix' && !Desk.isPhoneViewport()) ||
      Modals.isDesktopMixPanelVisible(),
    isReducedMotion: () => Boolean(h.getPrefs().reducedMotion),
    onGestureActiveChange: (active) => {
      h.getPanRailCtrl().setGestureActive(active);
      if (!active) {
        VpSync.syncCanvasBackingToDom(h.paperMat, h.stack);
        h.stack.invalidateCachedRect();
        h.invalidateHoverLayout?.();
        h.syncColoringUi();
        if (h.stack.getZoom() <= 1.01) h.flushPendingViewportFit();
      }
    },
    onStrokeActiveChange: (active) => {
      if (!active && h.stack.getZoom() <= 1.01) h.flushPendingViewportFit();
    },
    shouldSuppressCanvasTap: () =>
      Modals.dismissOpenDeskPopoverIfAny(() => h.closeDesktopMixIfOpen()) || h.closeDesktopMixIfOpen(),
    onFirstPointerDown: () => {
      h.sound.unlockSync();
      h.closePopovers();
    },
    onBeforeMarkStart: h.ensureActiveLayerVisibleForMark,
    onTrySelectOrDragStickerDown: (pt, displayScale) =>
      h.getStickerInteraction().onPointerDown(pt, displayScale),
    onCommitStickerCandidate: (stickerId, pt, beginDrag) =>
      h.getStickerInteraction().commitCandidateSelect(stickerId, pt, beginDrag),
    onStickerDragMove: (pt) => h.getStickerInteraction().onDragMove(pt),
    onStickerDragEnd: () => h.getStickerInteraction().onDragEnd(),
    onStickerDragCancel: () => h.getStickerInteraction().onDragCancel(),
    isShapeArmed: () => h.getShapeInteraction().isArmed(),
    isShapeTrailMode: () => h.getShapeInteraction().getDragMode() === 'trail',
    onShapePointerDown: (pt) => {
      if (!h.getShapeInteraction().isArmed()) return false;
      h.ensureActiveLayerVisibleForMark();
      return h.getShapeInteraction().onPointerDown(pt);
    },
    onShapePointerMove: (pt) => h.getShapeInteraction().onPointerMove(pt),
    onShapePointerUp: (pt) => h.getShapeInteraction().onPointerUp(pt),
    onShapePointerCancel: () => h.getShapeInteraction().cancelDrag(),
    onStrokeSample: (tool, velocity) => h.sound.playBrushFoley(tool, velocity),
    onBucketFill: (x, y) => {
      h.ensureActiveLayerVisibleForMark();
      const prefs = h.getPrefs();
      const cmd = h.stack.applyBucketFill(x, y, prefs.activeColor, prefs.tier, false);
      if (!cmd) return;
      h.sound.playBucketPop();
      h.haptics.trigger('bucket');
      h.syncUndoRedoUi();
      h.syncColoringUi();
      void h.persistCommand(cmd);
    },
    onEyedropperSample: (x, y) => {
      const hex = h.stack.sampleDisplayColorAt(x, y);
      if (!hex) return;
      const prefs = h.getPrefs();
      prefs.activeTool = VpSync.resolveToolAfterEyedropper(prefs.tier, h.getPreviousDrawingTool());
      h.selectActiveColor(hex);
      h.syncToolUi();
      h.getModals().tierController.sync(h.getPaletteTab());
      h.sound.playButtonTap();
      h.haptics.trigger('tap');
    },
    onStrokeEnd: (cmd) => {
      h.syncUndoRedoUi();
      h.syncColoringUi();
      void h.persistCommand(cmd);
    },
  });
}

export function createStudioPanRailAndCameraSync(h: StudioWiringHost): PanRailController {
  const panRailCtrl = new PanRailController(h.shell, h.viewportGrid, h.paperMat, h.stack, {
    onTapFeedback: () => {
      h.sound.playButtonTap();
      h.haptics.trigger('tap');
    },
  });
  let cameraUiRaf = 0;
  let lastCameraZoomed = false;
  let pendingZoomTransition = false;
  const flushCameraUi = () => {
    h.syncColoringUi();
    VpSync.syncCanvasBackingToDom(h.paperMat, h.stack);
    h.invalidateHoverLayout?.();
  };
  const runCameraUiTick = () => {
    cameraUiRaf = 0;
    const zoomedChanged = pendingZoomTransition;
    pendingZoomTransition = false;
    const railsChanged = panRailCtrl.sync();
    if (zoomedChanged || railsChanged) flushCameraUi();
  };
  h.stack.onCameraChange = () => {
    h.invalidateHoverLayout?.();
    const nextZoomed = h.stack.getZoom() > 1.01;
    if (nextZoomed !== lastCameraZoomed) {
      lastCameraZoomed = nextZoomed;
      pendingZoomTransition = true;
    }
    if (typeof requestAnimationFrame !== 'function') {
      runCameraUiTick();
      return;
    }
    if (cameraUiRaf !== 0) return;
    cameraUiRaf = requestAnimationFrame(runCameraUiTick);
  };
  return panRailCtrl;
}

export function bindStudioAppControls(h: StudioWiringHost): void {
  const modals = h.getModals();
  const actions = AppBind.createStudioToolbarActions({
    shell: h.shell,
    sound: h.sound,
    haptics: h.haptics,
    stack: h.stack,
    session: h.session,
    coloringPicker: modals.coloringPicker,
    foldStudio: modals.foldStudio,
    stickerStudio: modals.stickerStudio,
    patternStudio: modals.patternStudio,
    patternPicker: modals.patternPicker,
    symmetryPopover: modals.symmetryPopover,
    tierController: modals.tierController,
    galleryView: modals.galleryView,
    stickerInteraction: h.getStickerInteraction(),
    getPrefs: h.getPrefs,
    getLastFillPan: h.getLastFillPan,
    setLastFillPan: h.setLastFillPan,
    onFitAllReset: h.flushPendingViewportFit,
    getActiveArtworkId: h.getActiveArtworkId,
    getPreviousDrawingTool: h.getPreviousDrawingTool,
    setPreviousDrawingTool: h.setPreviousDrawingTool,
    setMode: (m) => {
      h.setMode(m);
      h.shell.dataset.mode = m;
    },
    setPaletteTab: h.setPaletteTab,
    selectActiveColor: (hex) => h.selectActiveColor(hex),
    syncPaletteTabsUi: h.syncPaletteTabsUi,
    renderSwatches: h.renderSwatches,
    syncToolUi: h.syncToolUi,
    syncColoringUi: h.syncColoringUi,
    syncUndoRedoUi: h.syncUndoRedoUi,
    syncMuteUi: h.syncMuteUi,
    syncPopoverUi: h.syncPopoverUi,
    openPopover: h.openPopover,
    togglePopover: h.togglePopover,
    closePopovers: h.closePopovers,
    handleSelectColoringPage: h.handleSelectColoringPage,
    disarmShapes: h.disarmShapes,
    armDefaultShape: () => {
      const armed = h.getShapeInteraction().ensureArmedDefault();
      if (armed) {
        h.renderShapesUi();
        h.refreshHoverPreview?.();
      }
      return armed;
    },
    ensureDefaultSymmetry: () => {
      const allowed = getSymmetryModesForTier(h.getPrefs().tier);
      const last = h.getLastActiveSymmetry();
      h.setSymmetryMode(allowed.includes(last) ? last : 'mirror_x');
    },
    startFreshSheet: h.startFreshSheet,
    convertDrawingToColoring: () => h.getNotebooks().convertDrawingToColoringSheet(),
    openCurrentReplay: h.openCurrentReplay,
    flushIfDirty: () => h.getNotebooks().flushIfDirty(),
    persistCommand: h.persistCommand,
    persistUndoRedo: h.persistUndoRedo,
    persistSceneMetaOnly: h.persistSceneMetaOnly,
    hasSheetContent: () =>
      hasUserSheetMarks(h.stack) || h.stack.history.getCursor() > 0 || h.getStoredCommandCount() > 0,
    hideHoverPreview: h.hideHoverPreview,
    refreshHoverPreview: h.refreshHoverPreview,
  });
  Desk.bindDeskToolbarEvents(h.shell, h.getPrefs, actions, () => h.closePopovers());
  h.syncMuteUi();
  h.syncPopoverUi();
}
