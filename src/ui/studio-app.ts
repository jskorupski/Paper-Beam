import { HapticsController } from '../audio/haptics';
import { SoundEngine } from '../audio/sound-engine';
import { EDGE_SOFTNESS_TOOLS } from '../core/brush-math';
import { getSymmetryModesForTier } from '../core/fold-math';
import { hasReplayableCommandsAfterClear } from '../core/replay-trim';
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
import { ArtworkSessionManager } from './artwork-session';
import { renderDynamicDeskControls } from './desk-tool-grid';
import {
  bindDeskToolbarEvents,
  closeDeskPopovers,
  isCompactTabletViewport,
  isPhoneViewport,
  type PaletteTabId,
  renderDeskSwatches,
  setElementHidden,
  syncActiveColorVar,
  syncContainerScrollCue,
  syncDeskPopoverTriggers,
  syncFolioHeaderUi,
  syncMuteButtonUi,
  syncPopoverUiState,
  syncToolButtonsUi,
  syncUndoRedoButtons,
} from './desk-toolbar';
import { hasUserSheetMarks, NotebookController, resolveScreenMatchedSheetDims } from './notebook-controller';
import { PanRailController } from './pan-rail-controller';
import { bindDeskInstallUi } from './pwa-install-controller';
import { getPwaUpdateController } from './pwa-update-lifecycle';
import { ShapeInteractionController } from './shape-interaction';
import { createStudioToolbarActions } from './studio-app-bindings';
import {
  bindAppDebugApi,
  createStickerInteractionController,
  createStudioModals,
  dismissOpenDeskPopoverIfAny,
  findActiveDeskPopoverTrigger,
  type StickerInteractionController,
  type StudioModalsContext,
} from './studio-modals';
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
  private readonly modals: ReturnType<typeof createStudioModals>;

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
  private lastViewportClass = isPhoneViewport() ? 'phone' : isCompactTabletViewport() ? 'compact' : 'tablet';
  private lastFillPan: { x: number; y: number } = { x: 0, y: 0 };
  private activeArtworkId: string;
  private storedCommandCount = 0;
  private persistenceRequested = false;
  private stickerInteraction: StickerInteractionController;
  private shapeInteraction: ShapeInteractionController;
  private syncSurpriseRoller?: (hasMarks: boolean) => void;
  private cachedMetrics: VpSync.CachedGridMetrics = { innerWidth: 0, innerHeight: 0, coverRatio: 1 };
  private cameraUiRaf = 0;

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
    if (!['eyedropper', 'eraser', 'smudge', 'bucket'].includes(this.prefs.activeTool)) {
      this.previousDrawingTool = this.prefs.activeTool;
    }
    this.sound = new SoundEngine(this.prefs.sfxEnabled);
    this.haptics = new HapticsController(this.sound, this.prefs.hapticsEnabled);

    const initialDims =
      this.prefs.lastActiveWidth && this.prefs.lastActiveHeight
        ? { width: this.prefs.lastActiveWidth, height: this.prefs.lastActiveHeight }
        : resolveScreenMatchedSheetDims();
    this.stack = new CanvasStack(canvas, initialDims);
    this.stack.setColoringCacheStore(this.db);
    this.stack.setPaper(this.prefs.activePaper, false);
    this.stack.setStayInsideLines(this.prefs.stayInsideLines);
    this.stack.syncTier(this.prefs.tier);
    this.activeArtworkId = `art-${Date.now()}`;
    this.session = new ArtworkSessionManager(this.db, this.stack);
    this.notebooks = new NotebookController({
      db: this.db,
      stack: this.stack,
      session: this.session,
      shell: this.shell,
      getPrefs: () => this.prefs,
      getMode: () => this.currentMode,
      setMode: (mode) => {
        this.currentMode = mode;
      },
      getActiveArtworkId: () => this.activeArtworkId,
      setActiveArtworkId: (id) => {
        this.activeArtworkId = id;
      },
      getStoredCommandCount: () => this.storedCommandCount,
      setStoredCommandCount: (n) => {
        this.storedCommandCount = n;
      },
      closeStickerDrawer: () => this.modals.stickerStudio.close(),
      closePopovers: () => this.closePopovers(),
      prepareToolForFreshSheet: () => this.prepareToolForFreshSheet(),
      applySmartInitialCamera: () => this.applySmartInitialCamera(),
      syncAllUi: () => this.syncAllUi(),
      playClearFeedback: () => {
        this.sound.playClearWhoosh();
        this.haptics.trigger('tap');
      },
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
      setPrefs: (next) => {
        this.prefs = next;
      },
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
      restoreLatestArtwork: (force) => this.restoreLatestArtwork(undefined, force),
      setOrientation: (o) => {
        this.stack.setArtboardOrientation(o, this.prefs.tier);
        this.syncColoringUi();
      },
      onArtworkDeleted: (id) => this.notebooks.handleArtworkDeleted(id),
      onArtworkRestored: (id) => this.notebooks.handleArtworkRestored(id),
      persistSceneMetaOnly: () => this.persistSceneMetaOnly(),
      openBlankDrawSheet: () => this.notebooks.openBlankDrawSheet(false, { skipStash: true }),
      convertDrawingToColoringPage: () => this.notebooks.convertDrawingToColoringSheet(),
      rerollProceduralPage: (pageId) => this.notebooks.rerollProceduralColoringPage(pageId),
    };
    this.modals = createStudioModals(modalsCtx);
    this.syncSurpriseRoller = (hasMarks) =>
      this.modals.surpriseRoller.sync({
        mode: this.currentMode,
        activeColoringPageId: this.stack.getActiveColoringPageId(),
        hasMarks,
      });
    this.stickerInteraction = createStickerInteractionController({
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
      getParams: () => {
        const p = this.prefs;
        return {
          tier: p.tier,
          tool: p.activeTool,
          subMode: p.rainbowSubMode,
          color: p.activeColor,
          sizePx: p.brushSizePx,
          opacity: p.brushOpacity,
          brushEdge: p.tier === 'studio' && EDGE_SOFTNESS_TOOLS.has(p.activeTool) ? p.brushEdge : 'sharp',
          pinchZoomEnabled: p.tier !== 'play',
          allowTwoFingerPan: this.stack.getZoom() > 1,
          maxPinchZoom: p.tier === 'play' ? 2.5 : 4,
        };
      },
      onGestureActiveChange: (active) => {
        this.panRailCtrl.setGestureActive(active);
        if (!active) {
          VpSync.syncCanvasBackingToDom(this.paperMat, this.stack);
          this.stack.invalidateCachedRect();
          this.syncColoringUi();
        }
      },
      shouldSuppressCanvasTap: () => dismissOpenDeskPopoverIfAny(),
      onFirstPointerDown: () => {
        this.sound.unlockSync();
        this.closePopovers();
        const activeLayerIdx = this.stack.getActiveLayerIndex();
        if (this.stack.getLayerVisibility()[activeLayerIdx] === false) {
          const visCmd = this.stack.toggleLayerVisibility(activeLayerIdx);
          if (visCmd) void this.persistCommand(visCmd);
          this.syncUndoRedoUi();
          this.modals.tierController.renderLayersPopover();
          this.syncColoringUi();
        }
      },
      onTrySelectOrDragStickerDown: (pt, displayScale) =>
        this.stickerInteraction.onPointerDown(pt, displayScale),
      onCommitStickerCandidate: (stickerId, pt, beginDrag) =>
        this.stickerInteraction.commitCandidateSelect(stickerId, pt, beginDrag),
      onStickerDragMove: (pt) => this.stickerInteraction.onDragMove(pt),
      onStickerDragEnd: () => this.stickerInteraction.onDragEnd(),
      onShapePointerDown: (pt) => this.shapeInteraction.onPointerDown(pt),
      onShapePointerMove: (pt) => this.shapeInteraction.onPointerMove(pt),
      onShapePointerUp: (pt) => this.shapeInteraction.onPointerUp(pt),
      onShapePointerCancel: () => this.shapeInteraction.cancelDrag(),
      onStrokeSample: (tool, velocity) => {
        this.sound.playBrushFoley(tool, velocity);
      },
      onBucketFill: (x, y) => {
        const cmd = this.stack.applyBucketFill(x, y, this.prefs.activeColor, this.prefs.tier, false);
        if (cmd) {
          this.sound.playBucketPop();
          this.haptics.trigger('bucket');
          this.syncUndoRedoUi();
          this.syncColoringUi();
          void this.persistCommand(cmd);
        }
      },
      onEyedropperSample: (x, y) => {
        const hex = this.stack.sampleDisplayColorAt(x, y);
        if (!hex) return;
        this.prefs.activeTool =
          this.previousDrawingTool === 'eyedropper' ? 'crayon' : this.previousDrawingTool;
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

    const onTap = () => {
      this.sound.playButtonTap();
      this.haptics.trigger('tap');
    };
    this.panRailCtrl = new PanRailController(this.shell, this.viewportGrid, this.paperMat, this.stack, {
      onTapFeedback: onTap,
    });
    this.stack.onCameraChange = () => {
      if (this.cameraUiRaf !== 0) return;
      this.cameraUiRaf = requestAnimationFrame(() => {
        this.cameraUiRaf = 0;
        this.panRailCtrl.sync();
        this.stack.invalidateCachedRect();
        this.syncColoringUi();
      });
    };
    this.applyBodyPrefs();
    installThemeListeners(
      () => this.prefs.themePreference,
      (pref) => {
        this.prefs.themePreference = pref;
        this.modals.parentGate.syncFromPrefs();
      },
      () => this.prefs.highContrast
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
      const nextClass = isPhoneViewport() ? 'phone' : isCompactTabletViewport() ? 'compact' : 'tablet';
      if (nextClass !== this.lastViewportClass) {
        this.lastViewportClass = nextClass;
        this.syncColorTrayForViewport(true);
        this.modals.tierController.sync(this.activePaletteTab);
        this.syncToolUi();
        this.syncColoringUi();
      }
      syncContainerScrollCue(document.getElementById('tool-rail'));
      syncContainerScrollCue(this.rack);
    };

    const syncDisplayAndEmptySheet = (allowRotationExpand = false) => {
      const next = VpSync.syncStudioViewportLayout({
        shell: this.shell,
        paperMat: this.paperMat,
        viewportGrid: this.viewportGrid,
        stack: this.stack,
        tier: this.prefs.tier,
        lastActiveArtworkId: this.prefs.lastActiveArtworkId,
        stickerStudioOpen: this.modals.stickerStudio.isOpen(),
        hasUserMarks: hasUserSheetMarks(this.stack),
        isSheetLoading: this.notebooks.isLoadingSheet(),
        allowRotationExpand,
        prevMetrics: this.cachedMetrics,
        onEmptyColoringOrientationChange: (w, h) =>
          void this.notebooks.reloadEmptyColoringForDimensions(w, h),
        onExpandedArtboard: () => {
          // Defer IDB write until user draws so accidental rotations stay 100% lossless across reload
          this.syncUndoRedoUi();
          this.syncColoringUi();
        },
        onAfterSync: (coverChanged) => {
          this.panRailCtrl.sync();
          if (coverChanged) this.syncColoringUi();
          onViewportChange();
        },
      });
      this.cachedMetrics = next.metrics;
    };
    const onEscape = () => {
      if (this.modals.stickerStudio.isOpen()) return this.modals.stickerStudio.close();
      const trigger = findActiveDeskPopoverTrigger();
      this.closePopovers();
      if (trigger && !trigger.hidden && trigger.offsetParent !== null) trigger.focus();
    };
    const scheduleViewportSync = VpSync.attachStudioViewportObservers({
      paperMat: this.paperMat,
      rack: this.rack,
      stack: this.stack,
      syncDisplay: syncDisplayAndEmptySheet,
      onEscape,
      onScrollOrResize: onViewportChange,
      onHideFlush: () => {
        if (this.stack.getActiveStrokeCount() === 0) void this.notebooks.flushIfDirty();
      },
    });
    installViewportGuard(() => scheduleViewportSync(true));
    getPwaUpdateController()?.registerFlushHook(() => this.notebooks.flushIfDirty());
    bindDeskInstallUi();
    syncDisplayAndEmptySheet(false);
    void this.restoreLatestArtwork(() => syncDisplayAndEmptySheet(false));
    bindAppDebugApi(modalsCtx, this.modals, {
      getMode: () => this.currentMode,
      setMode: (m) => {
        this.currentMode = m;
      },
      getActiveArtworkId: () => this.activeArtworkId,
      getStoredCommandCount: () => this.storedCommandCount,
      syncPaletteTabsUi: () => this.syncPaletteTabsUi(),
    });
  }

  private syncColorTrayForViewport(resetPhoneHidden: boolean): void {
    const phone = isPhoneViewport();
    VpSync.syncSheetContextMounts(this.stack.getActiveColoringPageId() !== null);
    const tray = document.getElementById('color-tray-popover');
    if (tray) {
      if (!phone) tray.hidden = false;
      else if (resetPhoneHidden) tray.hidden = true;
    }
    const deskMenu = document.getElementById('desk-menu-popover');
    if (deskMenu) {
      if (!phone) deskMenu.hidden = false;
      else if (resetPhoneHidden) deskMenu.hidden = true;
    }
    syncDeskPopoverTriggers();
  }

  private selectActiveColor(hex: string, continuous = false): void {
    this.prefs.activeColor = hex;
    syncActiveColorVar(this.shell, hex);
    if (this.prefs.activeTool !== 'pattern_brush' && this.stack.getActivePatternId() !== null) {
      this.stack.setActivePattern(null);
    }
    if (continuous) {
      savePreferencesDebounced(this.prefs);
      return;
    }
    if (this.prefs.activeTool === 'rainbow_glitter' && this.prefs.rainbowSubMode === 'rainbow') {
      const prev = this.previousDrawingTool;
      this.prefs.activeTool =
        prev === 'eraser' || prev === 'eyedropper' || prev === 'rainbow_glitter' ? 'crayon' : prev;
    }
    this.recentColors = [
      hex,
      ...this.recentColors.filter((c) => c.toUpperCase() !== hex.toUpperCase()),
    ].slice(0, 6);
    savePreferences(this.prefs);
    this.syncToolUi();
    if (this.activePaletteTab === 'brights' && this.rack.children.length > 0) {
      VpSync.syncBrightsRackSelection(this.rack, hex, this.prefs);
    } else if (this.activePaletteTab !== 'mix') {
      this.renderSwatches();
    }
  }

  private syncPaletteTabsUi(): void {
    if (this.prefs.tier !== 'studio' && this.activePaletteTab === 'mix') {
      this.activePaletteTab = 'brights';
    }
    const isMix = this.prefs.tier === 'studio' && this.activePaletteTab === 'mix';
    for (const tabBtn of document.querySelectorAll<HTMLButtonElement>('[data-palette-tab]')) {
      const active = tabBtn.dataset.paletteTab === this.activePaletteTab;
      tabBtn.classList.toggle('active', active);
      tabBtn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    VpSync.syncPaletteCycleButton(this.activePaletteTab);
    setElementHidden(this.rack, isMix);
    this.modals.tierController.renderColorControls(this.prefs, this.activePaletteTab);
  }

  private renderShapesUi = () => this.shapeInteraction.renderPopover(this.shell, () => this.closePopovers());
  private disarmShapes = () => {
    this.shapeInteraction.disarm();
    this.renderShapesUi();
    syncDeskPopoverTriggers();
  };
  private handleSelectColoringPage = async (pageId: string | null): Promise<void> => {
    this.disarmShapes();
    await this.notebooks.selectColoringPage(pageId, true);
  };

  private async finishPersist(targetId: string, op: Promise<number>, requestPersist = false): Promise<void> {
    try {
      const nextCount = await op;
      if (this.activeArtworkId !== targetId) return;
      this.storedCommandCount = nextCount;
      this.notebooks.markActiveNotebookPersisted();
      this.syncColoringUi();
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
    const targetId = this.activeArtworkId;
    try {
      await this.session.persistSceneMetaOnly(targetId, this.prefs);
    } catch {
      // Non-fatal in private browsing without IDB
    }
  };

  private async startFreshSheet(): Promise<void> {
    this.disarmShapes();
    this.closePopovers();
    this.modals.stickerStudio.close();
    this.modals.coloringPicker.open();
  }

  private async openArtworkById(id: string): Promise<void> {
    this.disarmShapes();
    await this.notebooks.openArtworkById(id);
  }

  private applySmartInitialCamera(): void {
    this.lastFillPan = { x: 0, y: 0 };
    this.stack.setZoom(1, 0, 0);
    VpSync.syncCanvasBackingToDom(this.paperMat, this.stack);
    this.cachedMetrics = VpSync.measureViewportGridMetrics(this.viewportGrid, this.stack);
    this.panRailCtrl.sync();
  }

  private openCurrentReplay = () => this.openReplayById(null, 1);
  private launchReplayForArtwork = (id: string, speed?: 1 | 2 | 4) => this.openReplayById(id, speed);
  private async openReplayById(artworkId: string | null, speed: 1 | 2 | 4 = 1): Promise<void> {
    await this.notebooks.flushIfDirty();
    this.stack.releaseTransientCaches();
    const payload = artworkId
      ? await this.session.loadReplayPayload(artworkId)
      : await this.session.buildReplayForOpen(
          this.activeArtworkId,
          this.stack.history.getActiveCommands(),
          this.stack.isRestoredFromTileBundle()
        );
    if (payload) await this.modals.replayPlayer.open(payload.replay, payload.meta, { speed, autoPlay: true });
  }

  private async restoreLatestArtwork(onRestored?: () => void, force = false): Promise<void> {
    try {
      await this.notebooks.restoreLatestOnBoot(force);
    } catch {
      // Fresh canvas on storage unavailable
    } finally {
      this.shell.dataset.restored = 'true';
      onRestored?.();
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
    });

  private renderSwatches(): void {
    renderDeskSwatches(this.rack, this.shell, this.prefs, {
      paletteTab: this.activePaletteTab,
      recentColors: this.recentColors,
      onSelectColor: (hex) => {
        this.selectActiveColor(hex);
        this.sound.playButtonTap();
        this.haptics.trigger('tap');
        if (isPhoneViewport()) this.closePopovers();
      },
      onSelectRainbowSwirl: () => {
        this.prefs.activeTool = 'rainbow_glitter';
        this.prefs.rainbowSubMode = 'rainbow';
        savePreferences(this.prefs);
        this.syncToolUi();
        this.renderSwatches();
        this.sound.playButtonTap();
        this.haptics.trigger('tap');
        if (isPhoneViewport()) this.closePopovers();
      },
    });
  }

  private bindControls(): void {
    const actions = createStudioToolbarActions({
      shell: this.shell,
      sound: this.sound,
      haptics: this.haptics,
      stack: this.stack,
      session: this.session,
      coloringPicker: this.modals.coloringPicker,
      foldStudio: this.modals.foldStudio,
      stickerStudio: this.modals.stickerStudio,
      patternStudio: this.modals.patternStudio,
      symmetryPopover: this.modals.symmetryPopover,
      tierController: this.modals.tierController,
      galleryView: this.modals.galleryView,
      stickerInteraction: this.stickerInteraction,
      getPrefs: () => this.prefs,
      getLastFillPan: () => this.lastFillPan,
      setLastFillPan: (pan) => {
        this.lastFillPan = { ...pan };
      },
      getActiveArtworkId: () => this.activeArtworkId,
      getPreviousDrawingTool: () => this.previousDrawingTool,
      setPreviousDrawingTool: (t) => {
        this.previousDrawingTool = t;
      },
      setMode: (m) => {
        this.currentMode = m;
        this.shell.dataset.mode = m;
      },
      setPaletteTab: (t) => {
        this.activePaletteTab = t;
      },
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
      toggleSheetsRibbon: () => this.toggleSheetsRibbon(),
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
      hasSheetContent: () => hasUserSheetMarks(this.stack) || this.storedCommandCount > 0,
    });
    bindDeskToolbarEvents(
      this.shell,
      () => this.prefs,
      actions,
      () => this.closePopovers()
    );
    this.syncMuteUi();
    this.syncPopoverUi();
  }

  private syncColoringUi(): void {
    const coloringPageId = this.stack.getActiveColoringPageId();
    VpSync.syncSheetContextMounts(coloringPageId !== null);
    const dims = this.stack.getDimensions();
    const hasMarks = hasUserSheetMarks(this.stack);
    const liveCmds = this.stack.history.getActiveCommands();
    const canReplay =
      this.session.isArtworkReplaySupported(this.activeArtworkId) &&
      (hasMarks || (liveCmds.length > 0 && hasReplayableCommandsAfterClear(liveCmds)));
    syncFolioHeaderUi({
      prefs: this.prefs,
      coloringPageId,
      symmetryMode: this.stack.getSymmetryMode(),
      layerIndex: this.stack.getActiveLayerIndex(),
      layerCount: this.stack.getLayerCount(),
      zoom: this.stack.getZoom(),
      coverRatio: this.cachedMetrics.coverRatio,
      canReplay,
      lineArtVisible: this.stack.isLineArtVisible(),
      isPortraitSheet: dims.height >= dims.width,
      hasSelectedSticker: this.stickerInteraction.getSelectedStickerId() !== null,
    });
    this.syncSurpriseRoller?.(hasMarks || this.storedCommandCount > 0);
  }

  private syncToolUi(): void {
    syncToolButtonsUi(this.prefs.activeTool, this.stack.getActivePatternId() !== null);
    this.modals.tierController.renderBrushControls(this.prefs);
    this.syncPopoverUi();
  }

  private syncPopoverUi(): void {
    const sym = this.stack.getSymmetryMode();
    syncPopoverUiState(this.prefs, sym);
    this.modals.symmetryPopover.render(this.prefs.tier, sym);
  }

  private syncUndoRedoUi = () => syncUndoRedoButtons(this.stack.canUndo(), this.stack.canRedo());
  private syncMuteUi = () => syncMuteButtonUi(this.prefs.sfxEnabled);

  private openPopover(id: string): void {
    closeDeskPopovers(id);
    const el = document.getElementById(id);
    if (el) el.hidden = false;
    if (id === 'layers-popover') this.modals.tierController.renderLayersPopover();
    syncDeskPopoverTriggers();
  }

  private togglePopover(id: string): void {
    const el = document.getElementById(id);
    if (!el) return;
    const wasHidden = el.hidden;
    this.closePopovers();
    const keepTray = (id === 'color-tray-popover' || id === 'desk-menu-popover') && !isPhoneViewport();
    el.hidden = keepTray ? false : !wasHidden;
    if (!el.hidden && id === 'layers-popover') this.modals.tierController.renderLayersPopover();
    syncDeskPopoverTriggers();
  }

  private toggleSheetsRibbon(): void {
    const reopen = !this.modals.sheetsRibbon.isOpen();
    this.closePopovers();
    if (reopen) void this.modals.sheetsRibbon.open();
  }

  private closePopovers = () => {
    this.modals.sheetsRibbon.close();
    closeDeskPopovers();
    if (this.activePaletteTab === 'mix' && !isPhoneViewport()) {
      this.activePaletteTab = 'brights';
      this.syncPaletteTabsUi();
      this.renderSwatches();
    }
  };
  private prepareToolForFreshSheet(): void {
    this.disarmShapes();
    const next = VpSync.resolveFreshSheetTool(
      this.prefs.tier,
      this.prefs.activeTool,
      this.previousDrawingTool
    );
    if (next === this.prefs.activeTool) return;
    this.prefs.activeTool = next;
    savePreferences(this.prefs);
    this.syncToolUi();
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
  }
  private setTier(tier: StudioTier): void {
    this.prefs.tier = tier;
    this.prefs.activeTool = VpSync.resolveToolForTier(tier, this.prefs.activeTool);
    savePreferences(this.prefs);
    this.stack.syncTier(tier);
    this.modals.stickerStudio.setTier(tier);
    this.shapeInteraction.syncTier(tier);
    this.disarmShapes();
    this.applyBodyPrefs();
    this.syncPaletteTabsUi();
    this.renderSwatches();
    this.syncAllUi();
    syncContainerScrollCue(document.getElementById('tool-rail'));
  }
}
