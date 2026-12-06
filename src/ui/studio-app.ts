import { HapticsController } from '../audio/haptics';
import { SoundEngine } from '../audio/sound-engine';
import type {
  BrushToolId,
  ShapeKind,
  StudioCommand,
  StudioMode,
  StudioPreferences,
  StudioTier,
  SymmetryMode,
} from '../core/types';
import { computeScreenMatchedArtboard } from '../core/viewport-canvas-math';
import { PointerController } from '../input/pointer-controller';
import { installViewportGuard } from '../input/viewport-guard';
import { CanvasStack } from '../render/canvas-stack';
import type { ReplayPlayer } from '../render/replay-player';
import { loadPreferences, savePreferences } from '../storage/prefs-store';
import { StudioDatabase } from '../storage/studio-db';
import { ArtworkSessionManager } from './artwork-session';
import type { ColoringPickerModal } from './coloring-picker';
import {
  bindDeskToolbarEvents,
  closeDeskPopovers,
  isPhoneViewport,
  type PaletteTabId,
  renderDeskSwatches,
  renderShapesPopoverGrid,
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
import type { FoldStudioModal } from './fold-studio-ui';
import type { GalleryView } from './gallery-view';
import { hasUserSheetMarks, NotebookController, resolveScreenMatchedSheetDims } from './notebook-controller';
import type { ParentGateModal } from './parent-gate-modal';
import type { PatternStudioModal } from './pattern-maker-ui';
import type { StickerStudioModal } from './sticker-maker-ui';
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
import type { SymmetryPopover } from './symmetry-popover';
import { applyThemePreference, installThemeListeners } from './theme-controller';
import type { TierController } from './tier-controller';

const PLAY_TOOLS = new Set<BrushToolId>([
  'crayon',
  'marker',
  'watercolor',
  'rainbow_glitter',
  'bucket',
  'eraser',
]);
const CREATE_TOOLS = new Set<BrushToolId>([...PLAY_TOOLS, 'chalk', 'spray', 'eyedropper', 'pattern_brush']);

/**
 * Main Paperbeam application orchestrator (`src/ui/studio-app.ts`).
 */
export class StudioApp {
  readonly db = new StudioDatabase();
  readonly sound: SoundEngine;
  readonly haptics: HapticsController;
  readonly stack: CanvasStack;
  readonly pointerCtrl: PointerController;
  readonly coloringPicker: ColoringPickerModal;
  readonly foldStudio: FoldStudioModal;
  readonly stickerStudio: StickerStudioModal;
  readonly patternStudio: PatternStudioModal;
  readonly symmetryPopover: SymmetryPopover;
  readonly tierController: TierController;
  readonly galleryView: GalleryView;
  readonly replayPlayer: ReplayPlayer;
  readonly parentGate: ParentGateModal;
  readonly session: ArtworkSessionManager;
  readonly notebooks: NotebookController;

  private prefs: StudioPreferences;
  private shell: HTMLElement;
  private rack: HTMLElement;
  private paperMat: HTMLElement;
  private currentMode: StudioMode = 'draw';
  private activePaletteTab: PaletteTabId = 'brights';
  private previousDrawingTool: BrushToolId = 'crayon';
  private recentColors: string[] = ['#EE3233', '#00AEEF', '#275DAD'];
  private lastPhoneViewport = isPhoneViewport();
  private activeArtworkId: string;
  private storedCommandCount = 0;
  private persistenceRequested = false;
  private stickerInteraction: StickerInteractionController;

  constructor() {
    const shell = document.getElementById('app-shell');
    const canvas = document.getElementById('studio-canvas');
    const stage = document.getElementById('canvas-stage');
    const rack = document.getElementById('crayon-rack');
    if (!shell || !(canvas instanceof HTMLCanvasElement) || !stage || !rack) {
      throw new Error('Missing required Paperbeam root DOM elements');
    }

    this.shell = shell;
    this.rack = rack;
    this.paperMat = stage.querySelector<HTMLElement>('.paper-mat') ?? stage;
    this.prefs = loadPreferences();
    if (this.prefs.activeTool !== 'eyedropper') {
      this.previousDrawingTool = this.prefs.activeTool;
    }
    this.sound = new SoundEngine(this.prefs.sfxEnabled);
    this.haptics = new HapticsController(this.sound, this.prefs.hapticsEnabled);

    this.stack = new CanvasStack(canvas, resolveScreenMatchedSheetDims());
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
      closeStickerDrawer: () => this.stickerStudio.close(),
      closePopovers: () => this.closePopovers(),
      syncAllUi: () => {
        this.syncToolUi();
        this.syncUndoRedoUi();
        this.syncColoringUi();
        this.tierController.sync(this.activePaletteTab);
      },
      playClearFeedback: () => {
        this.sound.playClearWhoosh();
        this.haptics.trigger('tap');
      },
      openColoringPicker: () => this.coloringPicker.open(),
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
      selectActiveColor: (hex) => this.selectActiveColor(hex),
      setTier: (tier) => this.setTier(tier),
      setSymmetryMode: (mode) => this.setSymmetryMode(mode),
      handleSelectColoringPage: (pageId) => this.handleSelectColoringPage(pageId),
      persistCommand: (cmd) => this.persistCommand(cmd),
      syncUndoRedoUi: () => this.syncUndoRedoUi(),
      syncToolUi: () => this.syncToolUi(),
      syncMuteUi: () => this.syncMuteUi(),
      syncPopoverUi: () => this.syncPopoverUi(),
      syncFolioHeader: () => this.syncColoringUi(),
      renderSwatches: () => this.renderSwatches(),
      applyBodyPrefs: () => this.applyBodyPrefs(),
      closePopovers: () => this.closePopovers(),
      openArtworkById: (id) => this.openArtworkById(id),
      launchReplayForArtwork: (id, speed) => this.launchReplayForArtwork(id, speed),
      startFreshSheet: () => this.startFreshSheet(),
      restoreLatestArtwork: () => this.restoreLatestArtwork(),
      setOrientation: (o) => {
        this.stack.setArtboardOrientation(o, this.prefs.tier);
        this.syncColoringUi();
      },
      onArtworkDeleted: (id) => this.notebooks.handleArtworkDeleted(id),
      getStartedColoringThumbnails: () => this.notebooks.getStartedColoringThumbnails(),
      convertDrawingToColoringPage: () => this.notebooks.convertDrawingToColoringSheet(),
    };
    const modals = createStudioModals(modalsCtx);
    this.coloringPicker = modals.coloringPicker;
    this.foldStudio = modals.foldStudio;
    this.stickerStudio = modals.stickerStudio;
    this.patternStudio = modals.patternStudio;
    this.symmetryPopover = modals.symmetryPopover;
    this.tierController = modals.tierController;
    this.galleryView = modals.galleryView;
    this.replayPlayer = modals.replayPlayer;
    this.parentGate = modals.parentGate;
    this.stickerInteraction = createStickerInteractionController({
      stack: this.stack,
      sound: this.sound,
      haptics: this.haptics,
      getPrefs: () => this.prefs,
      persistCommand: (cmd) => this.persistCommand(cmd),
      syncUndoRedoUi: () => this.syncUndoRedoUi(),
      syncColoringUi: () => this.syncColoringUi(),
      isStickerDrawerOpen: () => this.stickerStudio.isOpen(),
    });

    this.pointerCtrl = new PointerController(canvas, stage, shell, this.stack, {
      getParams: () => ({
        tier: this.prefs.tier,
        tool: this.prefs.activeTool,
        subMode: this.prefs.rainbowSubMode,
        color: this.prefs.activeColor,
        sizePx: this.prefs.brushSizePx,
        opacity: this.prefs.brushOpacity,
        pinchZoomEnabled: this.prefs.tier !== 'play',
        allowTwoFingerPan: this.stack.getZoom() > 1,
      }),
      shouldSuppressCanvasTap: () => dismissOpenDeskPopoverIfAny(),
      onFirstPointerDown: () => {
        this.sound.unlockSync();
        this.closePopovers();
        const activeLayerIdx = this.stack.getActiveLayerIndex();
        if (this.stack.getLayerVisibility()[activeLayerIdx] === false) {
          this.stack.toggleLayerVisibility(activeLayerIdx);
          this.tierController.renderLayersPopover();
          this.syncColoringUi();
        }
      },
      onTrySelectOrDragStickerDown: (pt) => this.stickerInteraction.onPointerDown(pt),
      onStickerDragMove: (pt) => this.stickerInteraction.onDragMove(pt),
      onStickerDragEnd: () => this.stickerInteraction.onDragEnd(),
      onStrokeSample: (tool, velocity) => {
        this.sound.playBrushFoley(tool, velocity);
      },
      onBucketFill: (x, y) => {
        const glitter =
          this.prefs.activeTool === 'rainbow_glitter' && this.prefs.rainbowSubMode === 'glitter';
        const cmd = this.stack.applyBucketFill(x, y, this.prefs.activeColor, this.prefs.tier, glitter);
        if (cmd) {
          this.sound.playBucketPop();
          this.haptics.trigger('bucket');
          this.syncUndoRedoUi();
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
        this.tierController.sync(this.activePaletteTab);
        this.sound.playButtonTap();
        this.haptics.trigger('tap');
      },
      onStrokeEnd: (cmd) => {
        this.syncUndoRedoUi();
        void this.persistCommand(cmd);
      },
    });

    this.applyBodyPrefs();
    installThemeListeners(
      () => this.prefs.themePreference,
      (pref) => {
        this.prefs.themePreference = pref;
        this.parentGate.syncFromPrefs();
      }
    );
    this.syncColorTrayForViewport(true);
    this.syncPaletteTabsUi();
    this.renderSwatches();
    this.bindControls();
    renderShapesPopoverGrid(this.shell, this.prefs.tier, (k, sp) => this.handleStampShape(k, sp));
    this.syncToolUi();
    this.syncUndoRedoUi();
    this.syncColoringUi();

    const onViewportChange = () => {
      const nowPhone = isPhoneViewport();
      if (nowPhone !== this.lastPhoneViewport) {
        this.lastPhoneViewport = nowPhone;
        this.syncColorTrayForViewport(true);
        this.tierController.sync(this.activePaletteTab);
        this.syncToolUi();
        this.syncColoringUi();
      }
      syncContainerScrollCue(document.getElementById('tool-rail'));
      syncContainerScrollCue(this.rack);
    };

    document.getElementById('tool-rail')?.addEventListener('scroll', onViewportChange, { passive: true });
    this.rack.addEventListener('scroll', onViewportChange, { passive: true });
    window.addEventListener('resize', onViewportChange, { passive: true });
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (this.stickerStudio.isOpen()) {
        this.stickerStudio.close();
        return;
      }
      const trigger = findActiveDeskPopoverTrigger();
      this.closePopovers();
      if (trigger && !trigger.hidden && trigger.offsetParent !== null) {
        trigger.focus();
      }
    });
    const syncDisplayAndEmptySheet = () => {
      const matRect = this.paperMat.getBoundingClientRect();
      if (matRect.width > 20 && matRect.height > 20) {
        this.stack.syncDisplayViewportSize(matRect.width, matRect.height, window.devicePixelRatio || 1);
        if (
          !hasUserSheetMarks(this.stack) &&
          !this.stack.getActiveColoringPageId() &&
          !this.stickerStudio.isOpen()
        ) {
          const target = computeScreenMatchedArtboard(matRect.width, matRect.height);
          const current = this.stack.getDimensions();
          if (current.width !== target.width || current.height !== target.height) {
            this.stack.resizeArtboard(target.width, target.height, this.prefs.tier);
          }
        }
      }
      onViewportChange();
    };
    if (typeof ResizeObserver !== 'undefined') {
      const matObserver = new ResizeObserver(() => syncDisplayAndEmptySheet());
      matObserver.observe(this.paperMat);
    }
    installViewportGuard(() => syncDisplayAndEmptySheet());
    syncDisplayAndEmptySheet();

    void this.restoreLatestArtwork();
    bindAppDebugApi(modalsCtx, modals, {
      getMode: () => this.currentMode,
      setMode: (mode) => {
        this.currentMode = mode;
      },
      getActiveArtworkId: () => this.activeArtworkId,
      getStoredCommandCount: () => this.storedCommandCount,
      syncPaletteTabsUi: () => this.syncPaletteTabsUi(),
    });
  }

  private syncColorTrayForViewport(resetPhoneHidden: boolean): void {
    const phone = isPhoneViewport();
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

  private selectActiveColor(hex: string): void {
    this.prefs.activeColor = hex;
    this.recentColors = [
      hex,
      ...this.recentColors.filter((c) => c.toUpperCase() !== hex.toUpperCase()),
    ].slice(0, 6);
    syncActiveColorVar(this.shell, hex);
    if (this.prefs.activeTool !== 'pattern_brush') {
      this.stack.setActivePattern(null);
    }
    savePreferences(this.prefs);
    this.syncToolUi();
    if (this.activePaletteTab !== 'mix') {
      this.renderSwatches();
    }
  }

  private syncPaletteTabsUi(): void {
    if (this.prefs.tier === 'play') {
      this.activePaletteTab = 'brights';
    } else if (this.prefs.tier === 'create' && this.activePaletteTab === 'mix') {
      this.activePaletteTab = 'brights';
    }
    const isMix = this.prefs.tier === 'studio' && this.activePaletteTab === 'mix';
    for (const tabBtn of document.querySelectorAll<HTMLButtonElement>('[data-palette-tab]')) {
      const active = tabBtn.dataset.paletteTab === this.activePaletteTab;
      tabBtn.classList.toggle('active', active);
      tabBtn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    setElementHidden(this.rack, isMix);
    this.tierController.renderColorControls(this.prefs, this.activePaletteTab);
  }

  private async handleSelectColoringPage(pageId: string | null): Promise<void> {
    await this.notebooks.selectColoringPage(pageId);
  }

  private async persistCommand(cmd: StudioCommand): Promise<void> {
    try {
      this.storedCommandCount = await this.session.persistCommand(this.activeArtworkId, cmd, this.prefs);
      this.notebooks.markActiveNotebookPersisted();
      if (!this.persistenceRequested) {
        this.persistenceRequested = true;
        void this.db.requestPersistence();
      }
    } catch {
      // Non-fatal in private browsing without IDB
    }
  }

  private async startFreshSheet(): Promise<void> {
    await this.notebooks.startFreshSheet();
  }

  private async openArtworkById(id: string): Promise<void> {
    await this.notebooks.openArtworkById(id);
  }

  private async launchReplayForArtwork(id: string, speed?: 1 | 2 | 4): Promise<void> {
    await this.notebooks.flushIfDirty();
    this.stack.releaseTransientCaches();
    const payload = await this.session.loadReplayPayload(id);
    if (!payload) return;
    await this.replayPlayer.open(payload.replay, payload.meta, { speed, autoPlay: true });
  }

  private async restoreLatestArtwork(): Promise<void> {
    try {
      await this.session.hydrateCustomAssets();
      const latestId = await this.db.getLatestArtworkId();
      if (!latestId) return;
      const [replay, meta] = await Promise.all([
        this.db.getReplay(latestId),
        this.db.getArtworkMeta(latestId),
      ]);
      if (!replay || replay.commands.length === 0) return;
      this.activeArtworkId = latestId;
      const hasSetColoring = replay.commands.some((c) => c.kind === 'set_coloring');
      const initialColoringId = !hasSetColoring ? (meta?.coloringSheetId ?? null) : null;
      if (meta?.width && meta?.height) {
        this.stack.resizeArtboard(meta.width, meta.height, this.prefs.tier);
      }
      if (meta?.paperId) {
        this.stack.setPaper(meta.paperId, false);
      }
      this.storedCommandCount = replay.commands.length;
      await this.stack.replayFromCommands(replay.commands, this.prefs.tier, initialColoringId);
      this.currentMode = this.stack.getActiveColoringPageId() ? 'color' : 'draw';
      this.shell.dataset.mode = this.currentMode;
      this.notebooks.markActiveNotebookPersisted();
      this.notebooks.syncPointersFromPrefs();
      this.syncUndoRedoUi();
      this.syncColoringUi();
      this.tierController.sync(this.activePaletteTab);
    } catch {
      // Fresh canvas on storage unavailable
    } finally {
      this.shell.dataset.restored = 'true';
    }
  }

  private applyBodyPrefs(): void {
    this.shell.dataset.tier = this.prefs.tier;
    this.shell.dataset.mode = this.currentMode;
    syncActiveColorVar(this.shell, this.prefs.activeColor);
    applyThemePreference(this.prefs.themePreference);
    document.body.classList.toggle('high-contrast', this.prefs.highContrast);
    document.body.classList.toggle('reduced-motion', this.prefs.reducedMotion);
    document.body.classList.toggle('color-shape-helpers', this.prefs.colorShapeHelpers);
    document.body.classList.toggle('left-handed', this.prefs.leftHanded);
    this.sound.setEnabled(this.prefs.sfxEnabled);
    this.haptics.setEnabled(this.prefs.hapticsEnabled);
    this.parentGate.syncFromPrefs();
  }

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
      coloringPicker: this.coloringPicker,
      foldStudio: this.foldStudio,
      stickerStudio: this.stickerStudio,
      patternStudio: this.patternStudio,
      symmetryPopover: this.symmetryPopover,
      tierController: this.tierController,
      galleryView: this.galleryView,
      stickerInteraction: this.stickerInteraction,
      getPrefs: () => this.prefs,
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
      handleSelectColoringPage: (p) => this.handleSelectColoringPage(p),
      handleStampShape: (k, sp) => this.handleStampShape(k, sp),
      startFreshSheet: () => this.startFreshSheet(),
      switchToDrawMode: () => this.notebooks.switchToDrawNotebook(),
      switchToColorModeOrPicker: () => this.notebooks.switchToColorNotebookOrPicker(),
      convertDrawingToColoring: () => this.notebooks.convertDrawingToColoringSheet(),
      flushIfDirty: () => this.notebooks.flushIfDirty(),
      persistCommand: (cmd) => this.persistCommand(cmd),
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

  private handleStampShape(kind: ShapeKind, stampPath?: string): void {
    const dims = this.stack.getDimensions();
    const r = Math.round(Math.min(dims.width, dims.height) * 0.11);
    const cmd = this.stack.placeShape(
      kind,
      dims.width * 0.5,
      dims.height * 0.5,
      r,
      r,
      this.prefs.activeColor,
      'fill',
      6,
      this.prefs.tier,
      stampPath
    );
    void this.persistCommand(cmd);
    this.closePopovers();
    this.syncUndoRedoUi();
    this.sound.playBucketPop();
    this.haptics.trigger('tap');
  }

  private syncColoringUi(): void {
    const dims = this.stack.getDimensions();
    syncFolioHeaderUi({
      prefs: this.prefs,
      coloringPageId: this.stack.getActiveColoringPageId(),
      symmetryMode: this.stack.getSymmetryMode(),
      layerIndex: this.stack.getActiveLayerIndex(),
      layerCount: this.stack.getLayerCount(),
      zoom: this.stack.getZoom(),
      isPortraitSheet: dims.height >= dims.width,
      hasSelectedSticker: this.stickerInteraction.getSelectedStickerId() !== null,
    });
  }

  private syncToolUi(): void {
    syncToolButtonsUi(this.prefs.activeTool, this.stack.getActivePatternId() !== null);
    this.syncPopoverUi();
  }

  private syncPopoverUi(): void {
    const sym = this.stack.getSymmetryMode();
    syncPopoverUiState(this.prefs, sym !== 'none');
    this.symmetryPopover.render(this.prefs.tier, sym);
  }

  private syncUndoRedoUi(): void {
    syncUndoRedoButtons(this.stack.history.canUndo(), this.stack.history.canRedo());
  }

  private syncMuteUi(): void {
    syncMuteButtonUi(this.prefs.sfxEnabled);
  }

  private openPopover(id: string): void {
    this.closePopovers();
    const el = document.getElementById(id);
    if (el) el.hidden = false;
    syncDeskPopoverTriggers();
  }

  private togglePopover(id: string): void {
    const el = document.getElementById(id);
    if (!el) return;
    const wasHidden = el.hidden;
    this.closePopovers();
    if ((id === 'color-tray-popover' || id === 'desk-menu-popover') && !isPhoneViewport()) {
      el.hidden = false;
    } else {
      el.hidden = !wasHidden;
    }
    syncDeskPopoverTriggers();
  }

  private closePopovers(): void {
    closeDeskPopovers();
  }

  private setSymmetryMode(mode: SymmetryMode): void {
    this.stack.setSymmetryMode(mode);
    this.syncPopoverUi();
    this.syncColoringUi();
  }

  private setTier(tier: StudioTier): void {
    this.prefs.tier = tier;
    if (tier === 'play' && !PLAY_TOOLS.has(this.prefs.activeTool)) {
      this.prefs.activeTool = 'crayon';
    } else if (tier === 'create' && !CREATE_TOOLS.has(this.prefs.activeTool)) {
      this.prefs.activeTool = 'crayon';
    }
    savePreferences(this.prefs);
    this.stack.syncTier(tier);
    this.applyBodyPrefs();
    this.syncPaletteTabsUi();
    this.renderSwatches();
    renderShapesPopoverGrid(this.shell, tier, (k, sp) => this.handleStampShape(k, sp));
    this.syncToolUi();
    this.syncColoringUi();
    this.tierController.sync(this.activePaletteTab);
    syncContainerScrollCue(document.getElementById('tool-rail'));
  }
}
