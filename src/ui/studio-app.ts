import { HapticsController } from '../audio/haptics';
import { SoundEngine } from '../audio/sound-engine';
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
import { installViewportGuard } from '../input/viewport-guard';
import { CanvasStack } from '../render/canvas-stack';
import { loadPreferences, savePreferences, savePreferencesDebounced } from '../storage/prefs-store';
import { StudioDatabase } from '../storage/studio-db';
import { hasOtherOpenDialog, prepDialogReturn } from './a11y-focus-helpers';
import { ArtworkSessionManager } from './artwork-session';
import { renderDynamicDeskControls } from './desk-tool-grid';
import type { PaletteTabId } from './desk-toolbar';
import * as Desk from './desk-toolbar';
import { refreshTopBarSheetsCount } from './gallery-sheet-helpers';
import { hasUserSheetMarks, NotebookController, resolveScreenMatchedSheetDims } from './notebook-controller';
import { PanRailController } from './pan-rail-controller';
import { bindDeskInstallUi } from './pwa-install-controller';
import { getPwaUpdateController } from './pwa-update-lifecycle';
import { ShapeInteractionController } from './shape-interaction';
import * as AppBind from './studio-app-bindings';
import type { StickerInteractionController, StudioModalsContext } from './studio-modals';
import * as Modals from './studio-modals';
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
  private readonly modals: ReturnType<typeof Modals.createStudioModals>;

  private prefs: StudioPreferences;
  private shell: HTMLElement;
  private rack: HTMLElement;
  private viewportGrid: HTMLElement;
  private paperMat: HTMLElement;
  private currentMode: StudioMode = 'draw';
  private activePaletteTab: PaletteTabId = 'brights';
  private previousDrawingTool: BrushToolId = 'crayon';
  private lastActiveSymmetry: SymmetryMode = 'mirror_x';
  private recentColors: string[] = ['#EE3233', '#00AEEF', '#275DAD'];
  private lastViewportClass: 'phone-portrait' | 'phone-landscape' | 'compact' | 'tablet' =
    AppBind.resolveViewportClass();
  private lastFillPan: { x: number; y: number } = { x: 0, y: 0 };
  private activeArtworkId: string;
  private storedCommandCount = 0;
  private persistenceRequested = false;
  private stickerInteraction: StickerInteractionController;
  private shapeInteraction: ShapeInteractionController;
  private syncSurpriseRoller?: (hasMarks: boolean) => void;
  private syncDisplay?: (allowRotationExpand?: boolean, allowSameOrientationFit?: boolean) => void;
  private cachedMetrics: VpSync.CachedGridMetrics = { innerWidth: 0, innerHeight: 0, coverRatio: 1 };
  private cameraUiRaf = 0;
  private lastCameraZoomed = false;
  private replayOpening = false;
  private flushPendingViewportFit?: () => void;
  private markPendingViewportFit?: () => void;

  constructor() {
    const shell = document.getElementById('app-shell');
    const canvas = document.getElementById('studio-canvas');
    const stage = document.getElementById('canvas-stage');
    const rack = document.getElementById('crayon-rack');
    if (!shell || !(canvas instanceof HTMLCanvasElement) || !stage || !rack) {
      throw new Error('Missing required PaperBeam root DOM elements');
    }

    this.shell = shell;
    this.rack = rack;
    this.viewportGrid = stage.querySelector<HTMLElement>('.paper-viewport-grid') ?? stage;
    this.paperMat = stage.querySelector<HTMLElement>('.paper-mat') ?? stage;
    this.prefs = loadPreferences();
    const nonBrush = ['eyedropper', 'eraser', 'smudge', 'bucket', 'pattern_brush', 'rainbow_glitter'];
    if (!nonBrush.includes(this.prefs.activeTool)) this.previousDrawingTool = this.prefs.activeTool;
    this.sound = new SoundEngine(this.prefs.sfxEnabled);
    this.haptics = new HapticsController(this.sound, this.prefs.hapticsEnabled);
    VpSync.preApplyColdBootLayoutPrefs(shell, this.prefs);

    const initialDims =
      this.prefs.lastActiveWidth && this.prefs.lastActiveHeight
        ? { width: this.prefs.lastActiveWidth, height: this.prefs.lastActiveHeight }
        : resolveScreenMatchedSheetDims();
    this.stack = new CanvasStack(canvas, initialDims);
    this.stack.getStageInnerSize = () => {
      const m = VpSync.measureViewportGridMetrics(this.viewportGrid, this.stack);
      return { width: m.innerWidth, height: m.innerHeight };
    };
    this.stack.setColoringCacheStore(this.db);
    this.stack.setPaper(this.prefs.activePaper, false);
    this.stack.setStayInsideLines(this.prefs.stayInsideLines);
    this.stack.syncTier(this.prefs.tier);
    this.activeArtworkId = `art-${Date.now()}`;
    this.session = new ArtworkSessionManager(this.db, this.stack);
    this.session.setOnStorageFull(() =>
      AppBind.showInfoToast(this.shell, 'Device storage is full — delete old sheets or export a backup.')
    );
    this.notebooks = new NotebookController({
      db: this.db,
      stack: this.stack,
      session: this.session,
      shell: this.shell,
      getPrefs: () => this.prefs,
      getMode: () => this.currentMode,
      setMode: (mode) => (this.currentMode = mode),
      getActiveArtworkId: () => this.activeArtworkId,
      setActiveArtworkId: (id) => (this.activeArtworkId = id),
      getStoredCommandCount: () => this.storedCommandCount,
      setStoredCommandCount: (n) => (this.storedCommandCount = n),
      closeStickerDrawer: () => this.modals.stickerStudio.close(),
      closePopovers: () => this.closePopovers(),
      prepareToolForFreshSheet: () => this.prepareToolForFreshSheet(),
      applySmartInitialCamera: () => this.applySmartInitialCamera(),
      syncAllUi: () => this.syncAllUi(),
      playClearFeedback: () => {
        this.sound.playClearWhoosh();
        this.haptics.trigger('tap');
      },
      onSheetLoaded: () => this.syncDisplay?.(true),
    });
    this.notebooks.syncPointersFromPrefs();

    const modalsCtx: StudioModalsContext = {
      shell,
      canvas,
      db: this.db,
      sound: this.sound,
      haptics: this.haptics,
      stack: this.stack,
      session: this.session,
      getPrefs: () => this.prefs,
      setPrefs: (next) => (this.prefs = next),
      getPaletteTab: () => this.activePaletteTab,
      selectActiveColor: (hex, continuous) => this.selectActiveColor(hex, continuous),
      setTier: (tier) => this.setTier(tier),
      setSymmetryMode: (mode) => this.setSymmetryMode(mode),
      handleSelectColoringPage: (pageId) => this.handleSelectColoringPage(pageId),
      persistCommand: (cmd) => this.persistCommand(cmd),
      persistUndoRedo: () => this.persistUndoRedo(),
      syncUndoRedoUi: () => this.syncUndoRedoUi(),
      syncToolUi: () => this.syncToolUi(),
      syncMuteUi: () => this.syncMuteUi(),
      syncPopoverUi: () => this.syncPopoverUi(),
      syncFolioHeader: () => this.syncColoringUi(),
      renderSwatches: () => this.renderSwatches(),
      applyBodyPrefs: () => this.applyBodyPrefs(),
      closePopovers: () => this.closePopovers(),
      openArtworkById: (id) => this.openArtworkById(id),
      getActiveArtworkId: () => this.activeArtworkId,
      flushIfDirty: () => this.notebooks.flushIfDirty(),
      openGalleryModal: async () => {
        await this.notebooks.flushIfDirty();
        await this.modals.galleryView.open();
      },
      launchReplayForArtwork: (id, speed) => this.launchReplayForArtwork(id, speed),
      startFreshSheet: () => this.startFreshSheet(),
      restoreLatestArtwork: (force) => this.restoreLatestArtwork(force),
      setOrientation: (o) => {
        this.stack.setArtboardOrientation(o, this.prefs.tier);
        this.syncColoringUi();
      },
      onArtworkDeleted: (id) => {
        this.notebooks.handleArtworkDeleted(id);
        this.refreshSheetsCount();
      },
      onArtworkRestored: async (id) => {
        await this.notebooks.handleArtworkRestored(id);
        this.refreshSheetsCount();
      },
      onChromePrefsChanged: () => this.onChromePrefsChanged(),
      persistSceneMetaOnly: () => this.persistSceneMetaOnly(),
      openBlankDrawSheet: () => this.notebooks.openBlankDrawSheet(false, { skipStash: true }),
      convertDrawingToColoringPage: () => this.notebooks.convertDrawingToColoringSheet(),
      rerollProceduralPage: (pageId) => this.notebooks.rerollProceduralColoringPage(pageId),
    };
    this.modals = Modals.createStudioModals(modalsCtx);
    this.syncSurpriseRoller = (hasMarks) =>
      this.modals.surpriseRoller.sync({
        mode: this.currentMode,
        activeColoringPageId: this.stack.getActiveColoringPageId(),
        hasMarks,
      });
    this.stickerInteraction = Modals.createStickerInteractionController({
      stack: this.stack,
      sound: this.sound,
      haptics: this.haptics,
      getPrefs: () => this.prefs,
      persistCommand: (cmd) => this.persistCommand(cmd),
      syncUndoRedoUi: () => this.syncUndoRedoUi(),
      syncColoringUi: () => this.syncColoringUi(),
      isStickerDrawerOpen: () => this.modals.stickerStudio.isOpen(),
    });
    this.shapeInteraction = new ShapeInteractionController(
      this.stack,
      this.sound,
      this.haptics,
      () => this.prefs,
      (cmd) => this.persistCommand(cmd),
      () => {
        this.syncUndoRedoUi();
        this.syncColoringUi();
      }
    );
    this.shapeInteraction.syncTier(this.prefs.tier);
    this.shapeInteraction.bindPillControls(
      this.shell,
      () => this.openPopover('shapes-popover'),
      () => this.disarmShapes()
    );

    this.pointerCtrl = new PointerController(canvas, stage, shell, this.stack, {
      getParams: () => VpSync.buildPointerControllerParams(this.prefs, this.stack),
      onGestureActiveChange: (active) => {
        this.panRailCtrl.setGestureActive(active);
        if (!active) {
          VpSync.syncCanvasBackingToDom(this.paperMat, this.stack);
          this.stack.invalidateCachedRect();
          this.syncColoringUi();
          if (this.stack.getZoom() <= 1.01) this.flushPendingViewportFit?.();
        }
      },
      onStrokeActiveChange: (active) => {
        if (!active && this.stack.getZoom() <= 1.01) this.flushPendingViewportFit?.();
      },
      shouldSuppressCanvasTap: () =>
        Modals.dismissOpenDeskPopoverIfAny(() => this.closeDesktopMixIfOpen()) ||
        this.closeDesktopMixIfOpen(),
      onFirstPointerDown: () => {
        this.sound.unlockSync();
        this.closePopovers();
      },
      onBeforeMarkStart: () => this.ensureActiveLayerVisibleForMark(),
      onTrySelectOrDragStickerDown: (pt, displayScale) =>
        this.stickerInteraction.onPointerDown(pt, displayScale),
      onCommitStickerCandidate: (stickerId, pt, beginDrag) =>
        this.stickerInteraction.commitCandidateSelect(stickerId, pt, beginDrag),
      onStickerDragMove: (pt) => this.stickerInteraction.onDragMove(pt),
      onStickerDragEnd: () => this.stickerInteraction.onDragEnd(),
      onStickerDragCancel: () => this.stickerInteraction.onDragCancel(),
      isShapeArmed: () => this.shapeInteraction.isArmed(),
      isShapeTrailMode: () => this.shapeInteraction.getDragMode() === 'trail',
      onShapePointerDown: (pt) => {
        if (!this.shapeInteraction.isArmed()) return false;
        this.ensureActiveLayerVisibleForMark();
        return this.shapeInteraction.onPointerDown(pt);
      },
      onShapePointerMove: (pt) => this.shapeInteraction.onPointerMove(pt),
      onShapePointerUp: (pt) => this.shapeInteraction.onPointerUp(pt),
      onShapePointerCancel: () => this.shapeInteraction.cancelDrag(),
      onStrokeSample: (tool, velocity) => this.sound.playBrushFoley(tool, velocity),
      onBucketFill: (x, y) => {
        this.ensureActiveLayerVisibleForMark();
        const cmd = this.stack.applyBucketFill(x, y, this.prefs.activeColor, this.prefs.tier, false);
        if (!cmd) return;
        this.sound.playBucketPop();
        this.haptics.trigger('bucket');
        this.syncUndoRedoUi();
        this.syncColoringUi();
        void this.persistCommand(cmd);
      },
      onEyedropperSample: (x, y) => {
        const hex = this.stack.sampleDisplayColorAt(x, y);
        if (!hex) return;
        this.prefs.activeTool = VpSync.resolveToolAfterEyedropper(this.prefs.tier, this.previousDrawingTool);
        this.selectActiveColor(hex);
        this.syncToolUi();
        this.modals.tierController.sync(this.activePaletteTab);
        this.sound.playButtonTap();
        this.haptics.trigger('tap');
      },
      onStrokeEnd: (cmd) => {
        this.syncUndoRedoUi();
        this.syncColoringUi();
        void this.persistCommand(cmd);
      },
    });
    this.panRailCtrl = new PanRailController(this.shell, this.viewportGrid, this.paperMat, this.stack, {
      onTapFeedback: () => {
        this.sound.playButtonTap();
        this.haptics.trigger('tap');
      },
    });
    const flushCameraUi = () => {
      this.syncColoringUi();
      this.stack.invalidateCachedRect();
      VpSync.syncCanvasBackingToDom(this.paperMat, this.stack);
    };
    this.stack.onCameraChange = () => {
      const nextZoomed = this.stack.getZoom() > 1.01;
      if (nextZoomed !== this.lastCameraZoomed) {
        this.lastCameraZoomed = nextZoomed;
        if (this.cameraUiRaf !== 0) cancelAnimationFrame(this.cameraUiRaf);
        this.cameraUiRaf = 0;
        this.panRailCtrl.sync();
        flushCameraUi();
        return;
      }
      if (this.cameraUiRaf !== 0) return;
      this.cameraUiRaf = requestAnimationFrame(() => {
        this.cameraUiRaf = 0;
        if (this.panRailCtrl.sync()) flushCameraUi();
      });
    };
    this.applyBodyPrefs();
    AppBind.ensureInfoToast(this.shell);
    installThemeListeners(
      () => this.prefs.themePreference,
      (pref) => {
        this.prefs.themePreference = pref;
        this.modals.parentGate.syncFromPrefs();
      },
      () => this.prefs.highContrast,
      (synced) => this.handleCrossTabPrefs(synced)
    );
    this.syncColorTrayForViewport(true);
    this.syncPaletteTabsUi();
    this.renderSwatches();
    renderDynamicDeskControls();
    this.bindControls();
    this.renderShapesUi();
    this.syncToolUi();
    this.syncUndoRedoUi();
    this.syncColoringUi();
    const onViewportChange = () => {
      VpSync.syncSheetContextMounts(this.stack.getActiveColoringPageId() !== null);
      const nextClass = AppBind.resolveViewportClass();
      if (nextClass !== this.lastViewportClass) {
        this.lastViewportClass = nextClass;
        this.syncColorTrayForViewport(true);
        this.modals.tierController.sync(this.activePaletteTab);
        this.syncToolUi();
        this.syncColoringUi();
      }
      Desk.syncContainerScrollCue(document.getElementById('tool-rail'));
      Desk.syncContainerScrollCue(this.rack);
    };
    const vpLife = VpSync.wireStudioViewportLifecycle({
      shell: this.shell,
      paperMat: this.paperMat,
      viewportGrid: this.viewportGrid,
      rack: this.rack,
      stack: this.stack,
      getPrefs: () => this.prefs,
      getStoredCommandCount: () => this.storedCommandCount,
      getPrevMetrics: () => this.cachedMetrics,
      setPrevMetrics: (m) => (this.cachedMetrics = m),
      isStickerDrawerOpen: () => this.modals.stickerStudio.isOpen(),
      setStickerVisibilityCb: (cb) => this.modals.stickerStudio.setOnVisibilityChange(cb),
      isSheetLoading: () => this.notebooks.isLoadingSheet(),
      isPointerDragging: () => this.pointerCtrl.hasActiveInteractiveDrag(),
      onEmptyColoringOrientationChange: (w, h) => void this.notebooks.reloadEmptyColoringForDimensions(w, h),
      onExpandedArtboard: () => {
        this.syncColoringUi();
        this.syncUndoRedoUi();
      },
      onViewportClassCheck: onViewportChange,
      syncPanRail: () => this.panRailCtrl.sync(),
      syncColoringUi: () => this.syncColoringUi(),
      onEscape: () => AppBind.handleStudioEscapeOp(this.modals.stickerStudio, this.closePopovers),
      onHideFlush: () => {
        if (this.stack.getActiveStrokeCount() === 0) void this.notebooks.flushIfDirty();
      },
      installGuard: installViewportGuard,
    });
    this.syncDisplay = vpLife.syncDisplay;
    this.flushPendingViewportFit = vpLife.flushPendingViewportFit;
    this.markPendingViewportFit = vpLife.markPendingViewportFit;
    getPwaUpdateController()?.registerFlushHook(() => this.notebooks.flushIfDirty());
    bindDeskInstallUi();
    vpLife.syncDisplay(false);
    void this.restoreLatestArtwork();
    Modals.bindAppDebugApi(modalsCtx, this.modals, {
      getMode: () => this.currentMode,
      setMode: (m) => (this.currentMode = m),
      getActiveArtworkId: () => this.activeArtworkId,
      getStoredCommandCount: () => this.storedCommandCount,
      syncPaletteTabsUi: () => this.syncPaletteTabsUi(),
    });
  }

  private handleCrossTabPrefs(synced: StudioPreferences): void {
    AppBind.applyCrossTabPreferencesOp({
      prefs: this.prefs,
      synced,
      applyBodyPrefs: this.applyBodyPrefs,
      syncTierFromStorage: (tier) => this.setTier(tier, false),
      syncTierUi: () => this.modals.tierController.sync(this.activePaletteTab),
      closeTierDialogIfLocked: () => this.modals.tierController.close(),
      syncParentGate: () => this.modals.parentGate.syncFromPrefs(),
      syncMuteUi: this.syncMuteUi,
      onChromeChanged: () => this.onChromePrefsChanged(),
    });
  }

  private onChromePrefsChanged(): void {
    this.markPendingViewportFit?.();
    this.stack.invalidateCachedRect();
    this.syncDisplay?.(true);
    this.flushPendingViewportFit?.();
  }

  private syncColorTrayForViewport = (resetPhoneHidden: boolean) =>
    VpSync.syncColorTrayForViewport(this.stack.getActiveColoringPageId() !== null, resetPhoneHidden);
  private selectActiveColor(hex: string, continuous = false): void {
    Desk.syncActiveColorVar(this.shell, hex);
    const { recentColors, uiChanged } = VpSync.applySelectedColorToPrefs(
      this.prefs,
      this.stack,
      hex,
      this.previousDrawingTool,
      this.recentColors,
      continuous
    );
    this.recentColors = recentColors;
    if (continuous) {
      if (uiChanged) this.syncToolUi();
      savePreferencesDebounced(this.prefs);
      return;
    }
    savePreferences(this.prefs);
    this.syncToolUi();
    if (this.activePaletteTab === 'brights' && this.rack.children.length > 0) {
      VpSync.syncBrightsRackSelection(this.rack, hex, this.prefs, this.stack.getActivePatternId() !== null);
    } else if (this.activePaletteTab !== 'mix') {
      this.renderSwatches();
    }
  }

  private syncPaletteTabsUi(): void {
    this.activePaletteTab = VpSync.syncPaletteTabsDom(this.prefs.tier, this.activePaletteTab, this.rack);
    this.modals.tierController.renderColorControls(this.prefs, this.activePaletteTab);
  }
  private renderShapesUi = () => this.shapeInteraction.renderPopover(this.shell, () => this.closePopovers());
  private disarmShapes = () => {
    this.shapeInteraction.disarm();
    this.renderShapesUi();
    this.syncToolUi();
  };
  private handleSelectColoringPage = async (pageId: string | null): Promise<void> => {
    this.disarmShapes();
    await this.notebooks.selectColoringPage(pageId, true);
  };

  private async finishPersist(targetId: string, op: Promise<number>, requestPersist = false): Promise<void> {
    const prevCount = this.storedCommandCount;
    try {
      const nextCount = await op;
      if (this.activeArtworkId !== targetId) return;
      this.storedCommandCount = nextCount;
      this.notebooks.markActiveNotebookPersisted();
      this.syncColoringUi();
      if (prevCount === 0 && nextCount > 0) this.refreshSheetsCount();
      if (requestPersist && !this.persistenceRequested) {
        this.persistenceRequested = true;
        void this.db.requestPersistence();
      }
    } catch {
      // Non-fatal in private browsing without IDB
    }
  }

  private persistCommand = (cmd: StudioCommand | readonly StudioCommand[]) =>
    this.finishPersist(
      this.activeArtworkId,
      this.session.persistCommand(this.activeArtworkId, cmd, this.prefs),
      true
    );
  private persistUndoRedo = () =>
    this.finishPersist(
      this.activeArtworkId,
      this.session.persistUndoRedoOrReorder(this.activeArtworkId, this.prefs)
    );
  private persistSceneMetaOnly = async (): Promise<void> => {
    if (!hasUserSheetMarks(this.stack) && this.storedCommandCount === 0) return;
    try {
      await this.session.persistSceneMetaOnly(this.activeArtworkId, this.prefs);
    } catch {
      // Non-fatal in private browsing without IDB
    }
  };

  private async startFreshSheet(): Promise<void> {
    if (hasOtherOpenDialog()) return;
    prepDialogReturn('coloring-picker-dialog', ['btn-quick-new-sheet', 'btn-sheets-ribbon'], null, true);
    this.disarmShapes();
    this.closePopovers();
    this.modals.stickerStudio.close();
    this.modals.coloringPicker.open();
  }

  private async openArtworkById(id: string): Promise<void> {
    this.disarmShapes();
    await this.notebooks.openArtworkById(id);
    this.syncDisplay?.(true);
  }

  private applySmartInitialCamera(): void {
    this.lastFillPan = { x: 0, y: 0 };
    this.stack.setZoom(1, 0, 0);
    this.panRailCtrl.sync();
    VpSync.syncCanvasBackingToDom(this.paperMat, this.stack);
    this.cachedMetrics = VpSync.measureViewportGridMetrics(this.viewportGrid, this.stack);
  }

  private openCurrentReplay = () => this.openReplayById(null, 1);
  private launchReplayForArtwork = (id: string, speed?: 1 | 2 | 4) => this.openReplayById(id, speed);
  private async openReplayById(artworkId: string | null, speed: 1 | 2 | 4 = 1): Promise<void> {
    if (this.replayOpening) return;
    this.replayOpening = true;
    try {
      await AppBind.openStudioReplayOp({
        artworkId,
        activeArtworkId: this.activeArtworkId,
        speed,
        shell: this.shell,
        stack: this.stack,
        session: this.session,
        replayPlayer: this.modals.replayPlayer,
        flushIfDirty: () => this.notebooks.flushIfDirty(),
        closePopovers: () => {
          this.closePopovers();
        },
        closeStickerDrawer: () => this.modals.stickerStudio.close(),
      });
    } catch {
      AppBind.showInfoToast(this.shell, 'Could not open Movie Replay.');
    } finally {
      this.replayOpening = false;
    }
  }

  private async restoreLatestArtwork(force = false): Promise<void> {
    try {
      await this.notebooks.restoreLatestOnBoot(force);
    } catch {
      // Fresh canvas on storage unavailable
    } finally {
      this.shell.dataset.restored = 'true';
      this.syncDisplay?.(true);
      this.refreshSheetsCount();
      window.setTimeout(() => void this.session.ensureCustomAssetsHydrated(), 1500);
      window.setTimeout(() => void this.session.enforceStorageQuotaGuard(), 5000);
    }
  }

  private applyBodyPrefs = () =>
    VpSync.applyStudioBodyPrefs({
      shell: this.shell,
      prefs: this.prefs,
      mode: this.currentMode,
      sound: this.sound,
      haptics: this.haptics,
      parentGate: this.modals.parentGate,
      stack: this.stack,
    });

  private ensureActiveLayerVisibleForMark(): void {
    const activeLayerIdx = this.stack.getActiveLayerIndex();
    if (this.stack.getLayerVisibility()[activeLayerIdx] !== false) return;
    const visCmd = this.stack.toggleLayerVisibility(activeLayerIdx);
    if (visCmd) void this.persistCommand(visCmd);
    this.syncUndoRedoUi();
    this.modals.tierController.renderLayersPopover();
    this.syncColoringUi();
  }

  private renderSwatches(): void {
    const finishTap = () => {
      this.sound.playButtonTap();
      this.haptics.trigger('tap');
      if (Desk.isPhoneViewport()) this.closePopovers();
    };
    Desk.renderDeskSwatches(this.rack, this.shell, this.prefs, {
      paletteTab: this.activePaletteTab,
      recentColors: this.recentColors,
      hasActivePattern: this.stack.getActivePatternId() !== null,
      onSelectColor: (hex) => {
        this.selectActiveColor(hex);
        finishTap();
      },
      onSelectRainbowSwirl: () => {
        AppBind.activateRainbowSwirlOp(this.stack, this.prefs, () => this.syncToolUi());
        this.renderSwatches();
        finishTap();
      },
    });
  }

  private bindControls(): void {
    const actions = AppBind.createStudioToolbarActions({
      shell: this.shell,
      sound: this.sound,
      haptics: this.haptics,
      stack: this.stack,
      session: this.session,
      coloringPicker: this.modals.coloringPicker,
      foldStudio: this.modals.foldStudio,
      stickerStudio: this.modals.stickerStudio,
      patternStudio: this.modals.patternStudio,
      patternPicker: this.modals.patternPicker,
      symmetryPopover: this.modals.symmetryPopover,
      tierController: this.modals.tierController,
      galleryView: this.modals.galleryView,
      stickerInteraction: this.stickerInteraction,
      getPrefs: () => this.prefs,
      getLastFillPan: () => this.lastFillPan,
      setLastFillPan: (pan) => (this.lastFillPan = { ...pan }),
      onFitAllReset: () => this.flushPendingViewportFit?.(),
      getActiveArtworkId: () => this.activeArtworkId,
      getPreviousDrawingTool: () => this.previousDrawingTool,
      setPreviousDrawingTool: (t) => (this.previousDrawingTool = t),
      setMode: (m) => {
        this.currentMode = m;
        this.shell.dataset.mode = m;
      },
      setPaletteTab: (t) => (this.activePaletteTab = t),
      selectActiveColor: (hex) => this.selectActiveColor(hex),
      syncPaletteTabsUi: () => this.syncPaletteTabsUi(),
      renderSwatches: () => this.renderSwatches(),
      syncToolUi: () => this.syncToolUi(),
      syncColoringUi: () => this.syncColoringUi(),
      syncUndoRedoUi: () => this.syncUndoRedoUi(),
      syncMuteUi: () => this.syncMuteUi(),
      syncPopoverUi: () => this.syncPopoverUi(),
      openPopover: (id) => this.openPopover(id),
      togglePopover: (id) => this.togglePopover(id),
      closePopovers: () => this.closePopovers(),
      handleSelectColoringPage: (p) => this.handleSelectColoringPage(p),
      disarmShapes: () => this.disarmShapes(),
      armDefaultShape: () => {
        const armed = this.shapeInteraction.ensureArmedDefault();
        if (armed) this.renderShapesUi();
        return armed;
      },
      ensureDefaultSymmetry: () => {
        const allowed = getSymmetryModesForTier(this.prefs.tier);
        const next = allowed.includes(this.lastActiveSymmetry) ? this.lastActiveSymmetry : 'mirror_x';
        this.setSymmetryMode(next);
      },
      startFreshSheet: () => this.startFreshSheet(),
      convertDrawingToColoring: () => this.notebooks.convertDrawingToColoringSheet(),
      openCurrentReplay: () => this.openCurrentReplay(),
      flushIfDirty: () => this.notebooks.flushIfDirty(),
      persistCommand: (cmd) => this.persistCommand(cmd),
      persistUndoRedo: () => this.persistUndoRedo(),
      persistSceneMetaOnly: () => this.persistSceneMetaOnly(),
      hasSheetContent: () =>
        hasUserSheetMarks(this.stack) || this.stack.history.getCursor() > 0 || this.storedCommandCount > 0,
    });
    Desk.bindDeskToolbarEvents(
      this.shell,
      () => this.prefs,
      actions,
      () => this.closePopovers()
    );
    this.syncMuteUi();
    this.syncPopoverUi();
  }

  private syncColoringUi(): void {
    VpSync.syncStudioColoringHeaderOp({
      stack: this.stack,
      session: this.session,
      prefs: this.prefs,
      activeArtworkId: this.activeArtworkId,
      storedCommandCount: this.storedCommandCount,
      coverRatio: this.cachedMetrics.coverRatio,
      hasSelectedSticker: this.stickerInteraction.getSelectedStickerId() !== null,
      syncSurpriseRoller: this.syncSurpriseRoller,
    });
  }

  private syncToolUi(): void {
    AppBind.ensurePatternBrushArmedOp(this.prefs, this.stack, this.modals.patternPicker, this.session);
    Desk.syncToolButtonsUi(this.prefs.activeTool, this.stack.getActivePatternId() !== null);
    this.modals.patternPicker.sync(this.prefs, this.stack.getActivePatternId());
    this.modals.tierController.renderBrushControls(this.prefs);
    this.syncPopoverUi();
  }

  private syncPopoverUi(): void {
    const sym = this.stack.getSymmetryMode();
    Desk.syncPopoverUiState(this.prefs, sym);
    this.modals.symmetryPopover.render(this.prefs.tier, sym);
  }

  private syncUndoRedoUi = () => Desk.syncUndoRedoButtons(this.stack.canUndo(), this.stack.canRedo());
  private syncMuteUi = () => Desk.syncMuteButtonUi(this.prefs.sfxEnabled);

  private onPopoverShown = (id: string): void => {
    if (id === 'layers-popover') this.modals.tierController.renderLayersPopover();
    if (id === 'brush-popover') {
      this.modals.patternPicker.onBrushPopoverOpen(this.prefs, this.stack.getActivePatternId());
    }
  };
  private openPopover = (id: string): void =>
    AppBind.openDeskPopoverOp(id, {
      closeDesktopMix: () => this.closeDesktopMixIfOpen(),
      closeStickerDrawer: () => this.modals.stickerStudio.close(),
      onShown: this.onPopoverShown,
    });
  private togglePopover = (id: string): void =>
    AppBind.toggleDeskPopoverOp(id, {
      closePopovers: this.closePopovers,
      onShown: this.onPopoverShown,
    });

  private refreshSheetsCount = (): void => refreshTopBarSheetsCount(this.db);
  private closeDesktopMixIfOpen(): boolean {
    if (
      !((this.activePaletteTab === 'mix' && !Desk.isPhoneViewport()) || Modals.isDesktopMixPanelVisible())
    ) {
      return false;
    }
    this.activePaletteTab = 'brights';
    this.syncPaletteTabsUi();
    this.renderSwatches();
    VpSync.syncPaintDishHeightVar(this.shell);
    this.stack.invalidateCachedRect();
    VpSync.syncCanvasBackingToDom(this.paperMat, this.stack);
    return true;
  }

  private closePopovers = (): boolean => {
    const a = Desk.closeDeskPopovers();
    return this.closeDesktopMixIfOpen() || a;
  };
  private prepareToolForFreshSheet(): void {
    AppBind.prepareFreshSheetToolStateOp({
      prefs: this.prefs,
      stack: this.stack,
      previousDrawingTool: this.previousDrawingTool,
      disarmShapes: this.disarmShapes,
      syncToolUi: () => this.syncToolUi(),
      renderSwatches: () => this.renderSwatches(),
    });
  }
  private setSymmetryMode(mode: SymmetryMode): void {
    if (mode !== 'none') this.lastActiveSymmetry = mode;
    this.stack.setSymmetryMode(mode);
    this.syncPopoverUi();
    this.syncColoringUi();
  }
  private syncAllUi(): void {
    this.syncToolUi();
    this.syncUndoRedoUi();
    this.syncColoringUi();
    this.modals.tierController.sync(this.activePaletteTab);
    this.refreshSheetsCount();
  }
  private setTier(tier: StudioTier, persist = true): void {
    this.previousDrawingTool = VpSync.clampTierDowngradePrefs(tier, this.prefs, this.previousDrawingTool);
    if (persist) savePreferences(this.prefs);
    if (tier === 'play') {
      if (this.stack.getActivePatternId() !== null) this.stack.setActivePattern(null);
      if (this.stack.getZoom() > 1.01) this.stack.setZoom(1, 0, 0);
      Desk.closeDeskPopovers();
    }
    if (tier !== 'studio' && !this.stack.isLineArtVisible()) this.stack.setLineArtVisible(true);
    this.stack.syncTier(tier);
    this.modals.stickerStudio.setTier(tier);
    this.shapeInteraction.syncTier(tier);
    this.disarmShapes();
    this.syncPaletteTabsUi();
    this.renderSwatches();
    this.applyBodyPrefs();
    this.syncAllUi();
    this.syncDisplay?.(true);
    Desk.syncContainerScrollCue(document.getElementById('tool-rail'));
  }
}
