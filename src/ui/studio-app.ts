import { HapticsController } from '../audio/haptics';
import { SoundEngine } from '../audio/sound-engine';
import type {
  BrushToolId,
  StudioCommand,
  StudioMode,
  StudioPreferences,
  StudioTier,
  SymmetryMode,
} from '../core/types';
import type { PointerController } from '../input/pointer-controller';
import { installViewportGuard } from '../input/viewport-guard';
import { CanvasStack } from '../render/canvas-stack';
import { loadPreferences, savePreferences, savePreferencesDebounced } from '../storage/prefs-store';
import { StudioDatabase } from '../storage/studio-db';
import { hasOtherOpenDialog, prepDialogReturn } from './a11y-focus-helpers';
import { ArtworkSessionManager } from './artwork-session';
import { renderDynamicDeskControls } from './desk-tool-grid';
import type { PaletteTabId } from './desk-toolbar';
import * as Desk from './desk-toolbar';
import { byId } from './dom-svg-helpers';
import { refreshTopBarSheetsCount } from './gallery-sheet-helpers';
import {
  hasUserSheetMarks,
  type NotebookController,
  resolveScreenMatchedSheetDims,
} from './notebook-controller';
import type { PanRailController } from './pan-rail-controller';
import { bindDeskInstallUi } from './pwa-install-controller';
import { getPwaUpdateController } from './pwa-update-lifecycle';
import { ShapeInteractionController } from './shape-interaction';
import * as AppBind from './studio-app-bindings';
import {
  bindStudioAppControls,
  createStudioModalsContext,
  createStudioNotebookController,
  createStudioPanRailAndCameraSync,
  createStudioPointerController,
  type StudioWiringHost,
} from './studio-app-wiring';
import { hydrateStudioDialogShells } from './studio-dialog-shells';
import type { StickerInteractionController } from './studio-modals';
import * as Modals from './studio-modals';
import { ensureInfoToast, showInfoToast } from './studio-toast';
import * as VpSync from './studio-viewport-sync';
import { installThemeListeners } from './theme-controller';

/** Main PaperBeam application orchestrator (`src/ui/studio-app.ts`). */
export class StudioApp {
  readonly db = new StudioDatabase();
  readonly sound: SoundEngine;
  readonly haptics: HapticsController;
  readonly stack: CanvasStack;
  readonly pointerCtrl: PointerController;
  readonly session: ArtworkSessionManager;
  readonly notebooks: NotebookController;
  readonly panRailCtrl: PanRailController;
  readonly #modals: ReturnType<typeof Modals.createStudioModals>;

  #prefs: StudioPreferences;
  #shell: HTMLElement;
  #rack: HTMLElement;
  #viewportGrid: HTMLElement;
  #paperMat: HTMLElement;
  #currentMode: StudioMode = 'draw';
  #activePaletteTab: PaletteTabId = 'brights';
  #previousDrawingTool: BrushToolId = 'crayon';
  #lastActiveSymmetry: SymmetryMode = 'mirror_x';
  #recentColors: string[] = ['#EE3233', '#00AEEF', '#275DAD'];
  #lastViewportClass: 'phone-portrait' | 'phone-landscape' | 'compact' | 'tablet' =
    AppBind.resolveViewportClass();
  #lastFillPan: { x: number; y: number } = { x: 0, y: 0 };
  #activeArtworkId: string;
  #storedCommandCount = 0;
  #persistenceRequested = false;
  #stickerInteraction: StickerInteractionController;
  #shapeInteraction: ShapeInteractionController;
  #syncSurpriseRoller?: (hasMarks: boolean) => void;
  #syncDisplay?: (allowRotationExpand?: boolean, allowSameOrientationFit?: boolean) => void;
  #cachedMetrics: VpSync.CachedGridMetrics = { innerWidth: 0, innerHeight: 0, coverRatio: 1 };
  #replayOpening = false;
  #flushPendingViewportFit?: () => void;
  #markPendingViewportFit?: () => void;

  constructor() {
    const shell = byId('app-shell');
    const canvas = byId('studio-canvas');
    const stage = byId('canvas-stage');
    const rack = byId('crayon-rack');
    if (!shell || !(canvas instanceof HTMLCanvasElement) || !stage || !rack) {
      throw new Error('Missing required PaperBeam root DOM elements');
    }
    hydrateStudioDialogShells();

    this.#shell = shell;
    this.#rack = rack;
    this.#viewportGrid = stage.querySelector<HTMLElement>('.paper-viewport-grid') ?? stage;
    this.#paperMat = stage.querySelector<HTMLElement>('.paper-mat') ?? stage;
    this.#prefs = loadPreferences();
    const nonBrush = ['eyedropper', 'eraser', 'smudge', 'bucket', 'pattern_brush', 'rainbow_glitter'];
    if (!nonBrush.includes(this.#prefs.activeTool)) this.#previousDrawingTool = this.#prefs.activeTool;
    this.sound = new SoundEngine(this.#prefs.sfxEnabled);
    this.haptics = new HapticsController(this.sound, this.#prefs.hapticsEnabled);
    VpSync.preApplyColdBootLayoutPrefs(shell, this.#prefs);

    const initialDims =
      this.#prefs.lastActiveWidth && this.#prefs.lastActiveHeight
        ? { width: this.#prefs.lastActiveWidth, height: this.#prefs.lastActiveHeight }
        : resolveScreenMatchedSheetDims();
    this.stack = new CanvasStack(canvas, initialDims);
    this.stack.getStageInnerSize = () => {
      const m = VpSync.measureViewportGridMetrics(this.#viewportGrid, this.stack);
      return { width: m.innerWidth, height: m.innerHeight };
    };
    this.stack.setColoringCacheStore(this.db);
    this.stack.setPaper(this.#prefs.activePaper, false);
    this.stack.setStayInsideLines(this.#prefs.stayInsideLines);
    this.stack.syncTier(this.#prefs.tier);
    this.#activeArtworkId = `art-${Date.now()}`;
    this.session = new ArtworkSessionManager(this.db, this.stack);
    this.session.setOnStorageFull(() =>
      showInfoToast(this.#shell, 'Device storage is full — delete old sheets or export a backup.')
    );
    const wiringHost: StudioWiringHost = {
      db: this.db,
      sound: this.sound,
      haptics: this.haptics,
      stack: this.stack,
      session: this.session,
      shell: this.#shell,
      canvas,
      stage,
      viewportGrid: this.#viewportGrid,
      paperMat: this.#paperMat,
      getPrefs: () => this.#prefs,
      setPrefs: (next) => (this.#prefs = next),
      getMode: () => this.#currentMode,
      setMode: (mode) => (this.#currentMode = mode),
      getPaletteTab: () => this.#activePaletteTab,
      setPaletteTab: (t) => (this.#activePaletteTab = t),
      getPreviousDrawingTool: () => this.#previousDrawingTool,
      setPreviousDrawingTool: (t) => (this.#previousDrawingTool = t),
      getLastFillPan: () => this.#lastFillPan,
      setLastFillPan: (pan) => (this.#lastFillPan = { ...pan }),
      getLastActiveSymmetry: () => this.#lastActiveSymmetry,
      getActiveArtworkId: () => this.#activeArtworkId,
      setActiveArtworkId: (id) => (this.#activeArtworkId = id),
      getStoredCommandCount: () => this.#storedCommandCount,
      setStoredCommandCount: (n) => (this.#storedCommandCount = n),
      getModals: () => this.#modals,
      getNotebooks: () => this.notebooks,
      getPanRailCtrl: () => this.panRailCtrl,
      getStickerInteraction: () => this.#stickerInteraction,
      getShapeInteraction: () => this.#shapeInteraction,
      flushPendingViewportFit: () => this.#flushPendingViewportFit?.(),
      syncDisplay: (allow) => this.#syncDisplay?.(allow),
      selectActiveColor: (hex, continuous) => this.#selectActiveColor(hex, continuous),
      setTier: (tier) => this.#setTier(tier),
      setSymmetryMode: (mode) => this.#setSymmetryMode(mode),
      handleSelectColoringPage: (pageId) => this.#handleSelectColoringPage(pageId),
      persistCommand: (cmd) => this.#persistCommand(cmd),
      persistUndoRedo: () => this.#persistUndoRedo(),
      persistSceneMetaOnly: () => this.#persistSceneMetaOnly(),
      syncUndoRedoUi: () => this.#syncUndoRedoUi(),
      syncToolUi: () => this.#syncToolUi(),
      syncMuteUi: () => this.#syncMuteUi(),
      syncPopoverUi: () => this.#syncPopoverUi(),
      syncColoringUi: () => this.#syncColoringUi(),
      syncAllUi: () => this.#syncAllUi(),
      syncPaletteTabsUi: () => this.#syncPaletteTabsUi(),
      renderSwatches: () => this.#renderSwatches(),
      renderShapesUi: () => this.#renderShapesUi(),
      applyBodyPrefs: () => this.#applyBodyPrefs(),
      openPopover: (id) => this.#openPopover(id),
      togglePopover: (id) => this.#togglePopover(id),
      closePopovers: () => this.#closePopovers(),
      closeDesktopMixIfOpen: () => this.#closeDesktopMixIfOpen(),
      disarmShapes: () => this.#disarmShapes(),
      ensureActiveLayerVisibleForMark: () => this.#ensureActiveLayerVisibleForMark(),
      prepareToolForFreshSheet: () => this.#prepareToolForFreshSheet(),
      applySmartInitialCamera: () => this.#applySmartInitialCamera(),
      openArtworkById: (id) => this.#openArtworkById(id),
      openCurrentReplay: () => this.#openCurrentReplay(),
      launchReplayForArtwork: (id, speed) => this.#launchReplayForArtwork(id, speed),
      startFreshSheet: () => this.#startFreshSheet(),
      restoreLatestArtwork: (force) => this.#restoreLatestArtwork(force),
      refreshSheetsCount: () => this.#refreshSheetsCount(),
      onChromePrefsChanged: () => this.#onChromePrefsChanged(),
      hideHoverPreview: () => this.pointerCtrl?.hideHoverPreview(),
      refreshHoverPreview: () => this.pointerCtrl?.refreshHoverPreview(),
      invalidateHoverLayout: () => this.pointerCtrl?.invalidateHoverLayout(),
    };
    this.notebooks = createStudioNotebookController(wiringHost);
    this.notebooks.syncPointersFromPrefs();
    const modalsCtx = createStudioModalsContext(wiringHost);
    this.#modals = Modals.createStudioModals(modalsCtx);
    this.#syncSurpriseRoller = (hasMarks) =>
      this.#modals.surpriseRoller.sync({
        mode: this.#currentMode,
        activeColoringPageId: this.stack.getActiveColoringPageId(),
        hasMarks,
      });
    this.#stickerInteraction = Modals.createStickerInteractionController({
      stack: this.stack,
      sound: this.sound,
      haptics: this.haptics,
      getPrefs: () => this.#prefs,
      persistCommand: (cmd) => this.#persistCommand(cmd),
      syncUndoRedoUi: () => this.#syncUndoRedoUi(),
      syncColoringUi: () => this.#syncColoringUi(),
      isStickerDrawerOpen: () => this.#modals.stickerStudio.isOpen(),
    });
    this.#shapeInteraction = new ShapeInteractionController(
      this.stack,
      this.sound,
      this.haptics,
      () => this.#prefs,
      (cmd) => this.#persistCommand(cmd),
      () => {
        this.#syncUndoRedoUi();
        this.#syncColoringUi();
      }
    );
    this.#shapeInteraction.syncTier(this.#prefs.tier);
    this.#shapeInteraction.bindPillControls(
      this.#shell,
      () => this.#openPopover('shapes-popover'),
      () => this.#disarmShapes()
    );

    this.pointerCtrl = createStudioPointerController(wiringHost);
    this.panRailCtrl = createStudioPanRailAndCameraSync(wiringHost);
    this.#applyBodyPrefs();
    ensureInfoToast(this.#shell);
    installThemeListeners(
      () => this.#prefs.themePreference,
      (pref) => {
        this.#prefs.themePreference = pref;
        this.#modals.parentGate.syncFromPrefs();
      },
      () => this.#prefs.highContrast,
      (synced) => this.#handleCrossTabPrefs(synced)
    );
    this.#syncColorTrayForViewport(true);
    this.#syncPaletteTabsUi();
    this.#renderSwatches();
    renderDynamicDeskControls();
    bindStudioAppControls(wiringHost);
    this.#renderShapesUi();
    this.#syncToolUi();
    this.#syncUndoRedoUi();
    this.#syncColoringUi();
    const onViewportChange = () => {
      VpSync.syncSheetContextMounts(this.stack.getActiveColoringPageId() !== null);
      const nextClass = AppBind.resolveViewportClass();
      if (nextClass !== this.#lastViewportClass) {
        this.#lastViewportClass = nextClass;
        this.#syncColorTrayForViewport(true);
        this.#modals.tierController.sync(this.#activePaletteTab);
        this.#syncToolUi();
        this.#syncColoringUi();
      }
      Desk.scheduleContainerScrollCue(byId('tool-rail'));
      Desk.scheduleContainerScrollCue(this.#rack);
    };
    const vpLife = VpSync.wireStudioViewportLifecycle({
      shell: this.#shell,
      paperMat: this.#paperMat,
      viewportGrid: this.#viewportGrid,
      rack: this.#rack,
      stack: this.stack,
      getPrefs: () => this.#prefs,
      getStoredCommandCount: () => this.#storedCommandCount,
      getPrevMetrics: () => this.#cachedMetrics,
      setPrevMetrics: (m) => (this.#cachedMetrics = m),
      isStickerDrawerOpen: () => this.#modals.stickerStudio.isOpen(),
      setStickerVisibilityCb: (cb) => this.#modals.stickerStudio.setOnVisibilityChange(cb),
      isSheetLoading: () => this.notebooks.isLoadingSheet(),
      isPointerDragging: () => this.pointerCtrl.hasActiveInteractiveDrag(),
      onEmptyColoringOrientationChange: (w, h) => void this.notebooks.reloadEmptyColoringForDimensions(w, h),
      onExpandedArtboard: () => {
        this.#syncColoringUi();
        this.#syncUndoRedoUi();
      },
      onViewportClassCheck: onViewportChange,
      syncPanRail: () => this.panRailCtrl.sync(),
      syncColoringUi: () => this.#syncColoringUi(),
      onEscape: () => AppBind.handleStudioEscapeOp(this.#modals.stickerStudio, this.#closePopovers),
      onStickerDrawerOpen: () => this.pointerCtrl?.hideHoverPreview(),
      onLayoutInvalidated: () => this.pointerCtrl?.invalidateHoverLayout(),
      onHideFlush: () => {
        if (this.stack.getActiveStrokeCount() === 0) void this.notebooks.flushIfDirty();
      },
      installGuard: installViewportGuard,
    });
    this.#syncDisplay = vpLife.syncDisplay;
    this.#flushPendingViewportFit = vpLife.flushPendingViewportFit;
    this.#markPendingViewportFit = vpLife.markPendingViewportFit;
    getPwaUpdateController()?.registerFlushHook(() => this.notebooks.flushIfDirty());
    bindDeskInstallUi();
    vpLife.syncDisplay(false);
    void this.#restoreLatestArtwork();
    Modals.bindAppDebugApi(modalsCtx, this.#modals, {
      getMode: () => this.#currentMode,
      setMode: (m) => (this.#currentMode = m),
      getActiveArtworkId: () => this.#activeArtworkId,
      getStoredCommandCount: () => this.#storedCommandCount,
      syncPaletteTabsUi: () => this.#syncPaletteTabsUi(),
    });
  }

  #handleCrossTabPrefs(synced: StudioPreferences): void {
    AppBind.applyCrossTabPreferencesOp({
      prefs: this.#prefs,
      synced,
      applyBodyPrefs: this.#applyBodyPrefs,
      syncTierFromStorage: (tier) => this.#setTier(tier, false),
      syncTierUi: () => this.#modals.tierController.sync(this.#activePaletteTab),
      closeTierDialogIfLocked: () => this.#modals.tierController.close(),
      syncParentGate: () => this.#modals.parentGate.syncFromPrefs(),
      syncMuteUi: this.#syncMuteUi,
      onChromeChanged: () => this.#onChromePrefsChanged(),
    });
  }

  #onChromePrefsChanged(): void {
    this.#markPendingViewportFit?.();
    this.stack.invalidateCachedRect();
    this.pointerCtrl?.invalidateHoverLayout();
    this.#syncDisplay?.(true);
    this.#flushPendingViewportFit?.();
  }

  #syncColorTrayForViewport = (resetPhoneHidden: boolean) =>
    VpSync.syncColorTrayForViewport(this.stack.getActiveColoringPageId() !== null, resetPhoneHidden);
  #selectActiveColor(hex: string, continuous = false): void {
    Desk.syncActiveColorVar(this.#shell, hex);
    const { recentColors, uiChanged } = VpSync.applySelectedColorToPrefs(
      this.#prefs,
      this.stack,
      hex,
      this.#previousDrawingTool,
      this.#recentColors,
      continuous
    );
    this.#recentColors = recentColors;
    if (continuous) {
      if (uiChanged) this.#syncToolUi();
      this.pointerCtrl?.refreshHoverPreview();
      savePreferencesDebounced(this.#prefs);
      return;
    }
    savePreferences(this.#prefs);
    this.#syncToolUi();
    this.pointerCtrl?.refreshHoverPreview();
    if (this.#activePaletteTab === 'brights' && this.#rack.children.length > 0) {
      VpSync.syncBrightsRackSelection(this.#rack, hex, this.#prefs, this.stack.getActivePatternId() !== null);
    } else if (this.#activePaletteTab !== 'mix') {
      this.#renderSwatches();
    }
  }

  #syncPaletteTabsUi(): void {
    this.#activePaletteTab = VpSync.syncPaletteTabsDom(this.#prefs.tier, this.#activePaletteTab, this.#rack);
    this.#modals.tierController.renderColorControls(this.#prefs, this.#activePaletteTab);
    if (this.#activePaletteTab === 'mix' && !Desk.isPhoneViewport()) {
      this.pointerCtrl?.hideHoverPreview();
    }
  }
  #renderShapesUi = () => this.#shapeInteraction.renderPopover(this.#shell, () => this.#closePopovers());
  #disarmShapes = () => {
    this.#shapeInteraction.disarm();
    this.#renderShapesUi();
    this.#syncToolUi();
  };
  #handleSelectColoringPage = async (pageId: string | null): Promise<void> => {
    this.#disarmShapes();
    await this.notebooks.selectColoringPage(pageId, true);
  };

  async #finishPersist(targetId: string, op: Promise<number>, requestPersist = false): Promise<void> {
    const prevCount = this.#storedCommandCount;
    try {
      const nextCount = await op;
      if (this.#activeArtworkId !== targetId) return;
      this.#storedCommandCount = nextCount;
      this.notebooks.markActiveNotebookPersisted();
      this.#syncColoringUi();
      if (prevCount === 0 && nextCount > 0) this.#refreshSheetsCount();
      if (requestPersist && !this.#persistenceRequested) {
        this.#persistenceRequested = true;
        void this.db.requestPersistence();
      }
    } catch {
      // Non-fatal in private browsing without IDB
    }
  }

  #persistCommand = (cmd: StudioCommand | readonly StudioCommand[]) =>
    this.#finishPersist(
      this.#activeArtworkId,
      this.session.persistCommand(this.#activeArtworkId, cmd, this.#prefs),
      true
    );
  #persistUndoRedo = () =>
    this.#finishPersist(
      this.#activeArtworkId,
      this.session.persistUndoRedoOrReorder(this.#activeArtworkId, this.#prefs)
    );
  #persistSceneMetaOnly = async (): Promise<void> => {
    if (!hasUserSheetMarks(this.stack) && this.#storedCommandCount === 0) return;
    try {
      await this.session.persistSceneMetaOnly(this.#activeArtworkId, this.#prefs);
    } catch {
      // Non-fatal in private browsing without IDB
    }
  };

  async #startFreshSheet(): Promise<void> {
    if (hasOtherOpenDialog()) return;
    prepDialogReturn('coloring-picker-dialog', ['btn-quick-new-sheet', 'btn-sheets-ribbon'], null, true);
    this.pointerCtrl?.hideHoverPreview();
    this.#disarmShapes();
    this.#closePopovers();
    this.#modals.stickerStudio.close();
    this.#modals.coloringPicker.open();
  }

  async #openArtworkById(id: string): Promise<void> {
    this.#disarmShapes();
    await this.notebooks.openArtworkById(id);
    this.#syncDisplay?.(true);
  }

  #applySmartInitialCamera(): void {
    this.#lastFillPan = { x: 0, y: 0 };
    this.stack.setZoom(1, 0, 0);
    this.panRailCtrl.sync();
    VpSync.syncCanvasBackingToDom(this.#paperMat, this.stack);
    this.pointerCtrl?.invalidateHoverLayout();
    this.#cachedMetrics = VpSync.measureViewportGridMetrics(this.#viewportGrid, this.stack);
  }

  #openCurrentReplay = () => this.#openReplayById(null, 1);
  #launchReplayForArtwork = (id: string, speed?: 1 | 2 | 4) => this.#openReplayById(id, speed);
  async #openReplayById(artworkId: string | null, speed: 1 | 2 | 4 = 1): Promise<void> {
    if (this.#replayOpening) return;
    this.#replayOpening = true;
    this.pointerCtrl?.hideHoverPreview();
    try {
      await AppBind.openStudioReplayOp({
        artworkId,
        activeArtworkId: this.#activeArtworkId,
        speed,
        shell: this.#shell,
        stack: this.stack,
        session: this.session,
        replayPlayer: this.#modals.replayPlayer,
        flushIfDirty: () => this.notebooks.flushIfDirty(),
        closePopovers: () => {
          this.#closePopovers();
        },
        closeStickerDrawer: () => this.#modals.stickerStudio.close(),
      });
    } catch {
      AppBind.showInfoToast(this.#shell, 'Could not open Movie Replay.');
    } finally {
      this.#replayOpening = false;
    }
  }

  async #restoreLatestArtwork(force = false): Promise<void> {
    try {
      await this.notebooks.restoreLatestOnBoot(force);
    } catch {
      // Fresh canvas on storage unavailable
    } finally {
      this.#shell.dataset.restored = 'true';
      this.#syncDisplay?.(true);
      this.#refreshSheetsCount();
      window.setTimeout(() => void this.session.ensureCustomAssetsHydrated(), 1500);
      window.setTimeout(() => void this.session.enforceStorageQuotaGuard(), 5000);
    }
  }

  #applyBodyPrefs = () => {
    VpSync.applyStudioBodyPrefs({
      shell: this.#shell,
      prefs: this.#prefs,
      mode: this.#currentMode,
      sound: this.sound,
      haptics: this.haptics,
      parentGate: this.#modals.parentGate,
      stack: this.stack,
    });
    this.pointerCtrl?.invalidateHoverLayout();
    if (this.#prefs.reducedMotion) this.pointerCtrl?.hideHoverPreview();
    else this.pointerCtrl?.refreshHoverPreview();
  };

  #ensureActiveLayerVisibleForMark(): void {
    const activeLayerIdx = this.stack.getActiveLayerIndex();
    if (this.stack.getLayerVisibility()[activeLayerIdx] !== false) return;
    const visCmd = this.stack.toggleLayerVisibility(activeLayerIdx);
    if (visCmd) void this.#persistCommand(visCmd);
    this.#syncUndoRedoUi();
    this.#modals.tierController.renderLayersPopover();
    this.#syncColoringUi();
  }

  #renderSwatches(): void {
    const finishTap = () => {
      this.sound.playButtonTap();
      this.haptics.trigger('tap');
      if (Desk.isPhoneViewport()) this.#closePopovers();
    };
    Desk.renderDeskSwatches(this.#rack, this.#shell, this.#prefs, {
      paletteTab: this.#activePaletteTab,
      recentColors: this.#recentColors,
      hasActivePattern: this.stack.getActivePatternId() !== null,
      onSelectColor: (hex) => {
        this.#selectActiveColor(hex);
        finishTap();
      },
      onSelectRainbowSwirl: () => {
        AppBind.activateRainbowSwirlOp(this.stack, this.#prefs, () => this.#syncToolUi());
        this.#renderSwatches();
        finishTap();
      },
    });
  }

  #syncColoringUi(): void {
    VpSync.syncStudioColoringHeaderOp({
      stack: this.stack,
      session: this.session,
      prefs: this.#prefs,
      activeArtworkId: this.#activeArtworkId,
      storedCommandCount: this.#storedCommandCount,
      coverRatio: this.#cachedMetrics.coverRatio,
      hasSelectedSticker: this.#stickerInteraction.getSelectedStickerId() !== null,
      syncSurpriseRoller: this.#syncSurpriseRoller,
    });
  }

  #syncToolUi(): void {
    AppBind.ensurePatternBrushArmedOp(this.#prefs, this.stack, this.#modals.patternPicker, this.session);
    Desk.syncToolButtonsUi(this.#prefs.activeTool, this.stack.getActivePatternId() !== null);
    this.#modals.patternPicker.sync(this.#prefs, this.stack.getActivePatternId());
    this.#modals.tierController.renderBrushControls(this.#prefs);
    this.#syncPopoverUi();
    this.pointerCtrl?.refreshHoverPreview();
  }

  #syncPopoverUi(): void {
    const sym = this.stack.getSymmetryMode();
    Desk.syncPopoverUiState(this.#prefs, sym);
    this.#modals.symmetryPopover.render(this.#prefs.tier, sym);
    this.pointerCtrl?.refreshHoverPreview();
  }

  #syncUndoRedoUi = () => Desk.syncUndoRedoButtons(this.stack.canUndo(), this.stack.canRedo());
  #syncMuteUi = () => Desk.syncMuteButtonUi(this.#prefs.sfxEnabled);

  #onPopoverShown = (id: string): void => {
    const isDockedDesktopTray =
      (id === 'color-tray-popover' || id === 'desk-menu-popover') && !Desk.isPhoneViewport();
    if (!isDockedDesktopTray) this.pointerCtrl?.hideHoverPreview();
    if (id === 'layers-popover') this.#modals.tierController.renderLayersPopover();
    if (id === 'brush-popover') {
      this.#modals.tierController.renderBrushControls(this.#prefs);
      this.#modals.patternPicker.onBrushPopoverOpen(this.#prefs, this.stack.getActivePatternId());
    }
    if (id === 'symmetry-popover') {
      this.#modals.symmetryPopover.render(this.#prefs.tier, this.stack.getSymmetryMode());
    }
  };
  #openPopover = (id: string): void =>
    AppBind.openDeskPopoverOp(id, {
      closeDesktopMix: () => this.#closeDesktopMixIfOpen(),
      closeStickerDrawer: () => this.#modals.stickerStudio.close(),
      onShown: this.#onPopoverShown,
    });
  #togglePopover = (id: string): void =>
    AppBind.toggleDeskPopoverOp(id, {
      closePopovers: this.#closePopovers,
      onShown: this.#onPopoverShown,
    });

  #refreshSheetsCount = (): void => refreshTopBarSheetsCount(this.db);
  #closeDesktopMixIfOpen(): boolean {
    if (
      !((this.#activePaletteTab === 'mix' && !Desk.isPhoneViewport()) || Modals.isDesktopMixPanelVisible())
    ) {
      return false;
    }
    this.#activePaletteTab = 'brights';
    this.#syncPaletteTabsUi();
    this.#renderSwatches();
    VpSync.schedulePaintDishHeightVar(this.#shell);
    this.stack.invalidateCachedRect();
    VpSync.syncCanvasBackingToDom(this.#paperMat, this.stack);
    this.pointerCtrl?.invalidateHoverLayout();
    return true;
  }

  #closePopovers = (): boolean => {
    const a = Desk.closeDeskPopovers();
    return this.#closeDesktopMixIfOpen() || a;
  };
  #prepareToolForFreshSheet(): void {
    AppBind.prepareFreshSheetToolStateOp({
      prefs: this.#prefs,
      stack: this.stack,
      previousDrawingTool: this.#previousDrawingTool,
      disarmShapes: this.#disarmShapes,
      syncToolUi: () => this.#syncToolUi(),
      renderSwatches: () => this.#renderSwatches(),
    });
  }
  #setSymmetryMode(mode: SymmetryMode): void {
    if (mode !== 'none') this.#lastActiveSymmetry = mode;
    this.stack.setSymmetryMode(mode);
    this.#syncPopoverUi();
    this.#syncColoringUi();
  }
  #syncAllUi(): void {
    this.#syncToolUi();
    this.#syncUndoRedoUi();
    this.#syncColoringUi();
    this.#modals.tierController.sync(this.#activePaletteTab);
    this.#refreshSheetsCount();
  }
  #setTier(tier: StudioTier, persist = true): void {
    this.#previousDrawingTool = VpSync.clampTierDowngradePrefs(tier, this.#prefs, this.#previousDrawingTool);
    if (persist) savePreferences(this.#prefs);
    if (tier === 'play') {
      if (this.stack.getActivePatternId() !== null) this.stack.setActivePattern(null);
      if (this.stack.getZoom() > 1.01) this.stack.setZoom(1, 0, 0);
      Desk.closeDeskPopovers();
    }
    if (tier !== 'studio' && !this.stack.isLineArtVisible()) this.stack.setLineArtVisible(true);
    this.stack.syncTier(tier);
    this.#modals.stickerStudio.setTier(tier);
    this.#shapeInteraction.syncTier(tier);
    this.#disarmShapes();
    this.#syncPaletteTabsUi();
    this.#renderSwatches();
    this.#applyBodyPrefs();
    this.#syncAllUi();
    this.#syncDisplay?.(true);
    this.pointerCtrl?.invalidateHoverLayout();
    this.pointerCtrl?.refreshHoverPreview();
    Desk.scheduleContainerScrollCue(byId('tool-rail'));
  }
}
