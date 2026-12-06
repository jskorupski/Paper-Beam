import { HapticsController } from '../audio/haptics';
import { SoundEngine } from '../audio/sound-engine';
import { SIZE_PEBBLE_PX } from '../core/brush-math';
import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT } from '../core/constants';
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
import type { ReplayPlayer } from '../render/replay-player';
import { loadPreferences, savePreferences } from '../storage/prefs-store';
import { StudioDatabase } from '../storage/studio-db';
import { ArtworkSessionManager } from './artwork-session';
import type { ColoringPickerModal } from './coloring-picker';
import {
  bindDeskToolbarEvents,
  closeDeskPopovers,
  isPhoneViewport,
  isPortraitPhoneViewport,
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
import type { FoldStudioModal } from './fold-studio-ui';
import type { GalleryView } from './gallery-view';
import type { ParentGateModal } from './parent-gate-modal';
import type { PatternStudioModal } from './pattern-maker-ui';
import type { StickerStudioModal } from './sticker-maker-ui';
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

  private prefs: StudioPreferences;
  private shell: HTMLElement;
  private rack: HTMLElement;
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
    this.prefs = loadPreferences();
    if (this.prefs.activeTool !== 'eyedropper') {
      this.previousDrawingTool = this.prefs.activeTool;
    }
    this.sound = new SoundEngine(this.prefs.sfxEnabled);
    this.haptics = new HapticsController(this.sound, this.prefs.hapticsEnabled);

    this.stack = new CanvasStack(canvas, isPortraitPhoneViewport());
    this.stack.setPaper(this.prefs.activePaper, false);
    this.stack.setStayInsideLines(this.prefs.stayInsideLines);
    this.stack.syncTier(this.prefs.tier);
    this.activeArtworkId = `art-${Date.now()}`;
    this.session = new ArtworkSessionManager(this.db, this.stack);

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
    this.syncToolUi();
    this.syncUndoRedoUi();
    this.syncColoringUi();

    const onViewportChange = () => {
      const nowPhone = isPhoneViewport();
      if (nowPhone !== this.lastPhoneViewport) {
        this.lastPhoneViewport = nowPhone;
        this.syncColorTrayForViewport(true);
        this.tierController.sync(this.activePaletteTab);
      }
      syncContainerScrollCue(document.getElementById('tool-rail'));
      syncContainerScrollCue(this.rack);
    };

    document.getElementById('tool-rail')?.addEventListener('scroll', onViewportChange, { passive: true });
    this.rack.addEventListener('scroll', onViewportChange, { passive: true });
    window.addEventListener('resize', onViewportChange, { passive: true });
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const trigger = findActiveDeskPopoverTrigger();
      this.closePopovers();
      if (trigger && !trigger.hidden && trigger.offsetParent !== null) {
        trigger.focus();
      }
    });
    installViewportGuard(() => {
      const portrait = isPortraitPhoneViewport();
      const dims = portrait && !this.stack.getActiveColoringPageId() ? ARTBOARD_PORTRAIT : ARTBOARD_LANDSCAPE;
      const current = this.stack.getDimensions();
      if (
        this.stack.history.getCursor() === 0 &&
        (current.width !== dims.width || current.height !== dims.height)
      ) {
        this.stack.resizeArtboard(dims.width, dims.height, this.prefs.tier);
      }
      onViewportChange();
    });
    onViewportChange();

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
    const tray = document.getElementById('color-tray-popover');
    if (!tray) return;
    if (!isPhoneViewport()) {
      tray.hidden = false;
    } else if (resetPhoneHidden) {
      tray.hidden = true;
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
    this.stack.setActivePattern(null);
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
    const hasPaintHistory = this.stack.history
      .getActiveCommands()
      .some((c) => c.kind !== 'set_coloring' && c.kind !== 'set_paper');
    const shouldRestorePortrait = pageId === null && isPortraitPhoneViewport() && !hasPaintHistory;
    await this.stack.loadColoringPage(pageId, this.prefs.tier, true);
    if (shouldRestorePortrait) {
      this.stack.resizeArtboard(ARTBOARD_PORTRAIT.width, ARTBOARD_PORTRAIT.height, this.prefs.tier);
    }
    this.stack.setZoom(1, 0, 0);
    this.currentMode = pageId ? 'color' : 'draw';
    this.shell.dataset.mode = this.currentMode;
    this.prefs.stayInsideLines = true;
    this.stack.setStayInsideLines(true);
    savePreferences(this.prefs);
    this.syncColoringUi();
    this.syncUndoRedoUi();
    const lastCmd = this.stack.history.getActiveCommands().at(-1);
    if (lastCmd) void this.persistCommand(lastCmd);
  }

  private async persistCommand(cmd: StudioCommand): Promise<void> {
    try {
      this.storedCommandCount = await this.session.persistCommand(this.activeArtworkId, cmd, this.prefs);
      if (!this.persistenceRequested) {
        this.persistenceRequested = true;
        void this.db.requestPersistence();
      }
    } catch {
      // Non-fatal in private browsing without IDB
    }
  }

  private async startFreshSheet(): Promise<void> {
    await this.session.flushSnapshotNow(this.activeArtworkId, this.prefs);
    this.activeArtworkId = `art-${Date.now()}`;
    this.storedCommandCount = 0;
    this.stack.resetBlankArtboard(this.prefs.tier);
    const targetDims = isPortraitPhoneViewport() ? ARTBOARD_PORTRAIT : ARTBOARD_LANDSCAPE;
    const currentDims = this.stack.getDimensions();
    if (currentDims.width !== targetDims.width || currentDims.height !== targetDims.height) {
      this.stack.resizeArtboard(targetDims.width, targetDims.height, this.prefs.tier);
    }
    this.stack.setZoom(1, 0, 0);
    this.currentMode = 'draw';
    this.shell.dataset.mode = 'draw';
    this.closePopovers();
    this.syncUndoRedoUi();
    this.syncColoringUi();
    this.sound.playClearWhoosh();
    this.haptics.trigger('tap');
  }

  private async openArtworkById(id: string): Promise<void> {
    this.session.cancelPendingSnapshot();
    const replay = await this.db.getReplay(id);
    this.activeArtworkId = id;
    if (replay) {
      this.storedCommandCount = replay.commands.length;
      await this.stack.replayFromCommands(replay.commands, this.prefs.tier);
    } else {
      this.storedCommandCount = 0;
      this.stack.resetBlankArtboard(this.prefs.tier);
      if (isPortraitPhoneViewport()) {
        this.stack.resizeArtboard(ARTBOARD_PORTRAIT.width, ARTBOARD_PORTRAIT.height, this.prefs.tier);
      }
    }
    this.stack.setZoom(1, 0, 0);
    this.syncUndoRedoUi();
    this.syncColoringUi();
    this.tierController.sync(this.activePaletteTab);
  }

  private async launchReplayForArtwork(id: string, speed?: 1 | 2 | 4): Promise<void> {
    await this.session.flushSnapshotNow(this.activeArtworkId, this.prefs);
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
      const replay = await this.db.getReplay(latestId);
      if (!replay || replay.commands.length === 0) return;
      this.activeArtworkId = latestId;
      this.storedCommandCount = replay.commands.length;
      await this.stack.replayFromCommands(replay.commands, this.prefs.tier);
      this.syncUndoRedoUi();
      this.syncColoringUi();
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
    bindDeskToolbarEvents(
      this.shell,
      () => this.prefs,
      {
        onSelectColor: (hex) => this.selectActiveColor(hex),
        onSelectRainbowSwirl: () => {
          this.prefs.activeTool = 'rainbow_glitter';
          this.prefs.rainbowSubMode = 'rainbow';
          savePreferences(this.prefs);
          this.syncToolUi();
        },
        onSelectPaletteTab: (tab) => {
          this.activePaletteTab = tab;
          this.syncPaletteTabsUi();
          this.renderSwatches();
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
        },
        onToggleColorTray: () => {
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
          this.togglePopover('color-tray-popover');
        },
        onSelectTool: (toolId, alreadyActive) => {
          if (toolId === 'eyedropper' && this.prefs.activeTool !== 'eyedropper') {
            this.previousDrawingTool = this.prefs.activeTool;
          } else if (toolId !== 'eyedropper') {
            this.previousDrawingTool = toolId;
          }
          this.prefs.activeTool = toolId;
          savePreferences(this.prefs);
          this.syncToolUi();
          this.renderSwatches();
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
          if (alreadyActive && toolId !== 'bucket' && toolId !== 'eyedropper') {
            this.togglePopover('brush-popover');
          } else if (toolId === 'rainbow_glitter') {
            this.openPopover('brush-popover');
          } else {
            this.closePopovers();
          }
        },
        onOpenDrawMode: () => {
          this.closePopovers();
          if (this.stack.getActiveColoringPageId() !== null) {
            void this.handleSelectColoringPage(null);
          } else {
            this.currentMode = 'draw';
            this.shell.dataset.mode = 'draw';
            this.syncColoringUi();
          }
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
        },
        onOpenColoringPicker: () => {
          this.closePopovers();
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
          this.coloringPicker.open();
        },
        onOpenFoldStudio: () => {
          this.closePopovers();
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
          this.foldStudio.open(this.prefs.tier);
        },
        onOpenStickerStudio: () => {
          this.closePopovers();
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
          this.stickerStudio.open(this.prefs.tier);
        },
        onOpenPatternStudio: () => {
          this.closePopovers();
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
          this.patternStudio.open(this.prefs.tier);
        },
        onToggleSymmetryPopover: () => {
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
          this.symmetryPopover.render(this.prefs.tier, this.stack.getSymmetryMode());
          this.togglePopover('symmetry-popover');
        },
        onToggleStayInside: () => {
          this.prefs.stayInsideLines = !this.prefs.stayInsideLines;
          savePreferences(this.prefs);
          this.stack.setStayInsideLines(this.prefs.stayInsideLines);
          this.syncColoringUi();
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
        },
        onToggleShapesPopover: () => {
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
          this.togglePopover('shapes-popover');
        },
        onStampShape: (kind) => {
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
            this.prefs.tier
          );
          void this.persistCommand(cmd);
          this.closePopovers();
          this.syncUndoRedoUi();
          this.sound.playBucketPop();
          this.haptics.trigger('tap');
        },
        onSelectSizePreset: (preset) => {
          this.prefs.brushSizePx = SIZE_PEBBLE_PX[preset];
          savePreferences(this.prefs);
          this.syncPopoverUi();
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
        },
        onSelectRainbowSub: (sub) => {
          this.prefs.rainbowSubMode = sub;
          savePreferences(this.prefs);
          this.syncPopoverUi();
          this.closePopovers();
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
        },
        onUndo: () => {
          if (this.stack.undo()) {
            this.sound.playUndoCue(false);
            this.haptics.trigger('undo');
            this.syncUndoRedoUi();
            this.syncColoringUi();
          }
        },
        onRedo: () => {
          if (this.stack.redo()) {
            this.sound.playUndoCue(true);
            this.haptics.trigger('undo');
            this.syncUndoRedoUi();
            this.syncColoringUi();
          }
        },
        onToggleMute: () => {
          this.prefs.sfxEnabled = !this.prefs.sfxEnabled;
          savePreferences(this.prefs);
          this.sound.setEnabled(this.prefs.sfxEnabled);
          if (this.prefs.sfxEnabled) this.sound.playButtonTap();
          this.haptics.trigger('tap');
          this.syncMuteUi();
        },
        onTogglePaperPopover: () => {
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
          this.togglePopover('paper-popover');
        },
        onSelectPaperStock: (paperId) => {
          this.prefs.activePaper = paperId;
          savePreferences(this.prefs);
          this.stack.setPaper(paperId, true);
          this.syncPopoverUi();
          this.syncUndoRedoUi();
          this.syncColoringUi();
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
        },
        onNewSheet: () => {
          void this.startFreshSheet();
        },
        onConvertDrawingToColoring: () => {
          const count = this.stack.convertDrawingToColoringPage();
          this.prefs.stayInsideLines = true;
          this.stack.setStayInsideLines(true);
          if (count > 0) {
            this.currentMode = 'color';
            this.shell.dataset.mode = 'color';
          }
          savePreferences(this.prefs);
          this.closePopovers();
          this.syncColoringUi();
          this.syncUndoRedoUi();
          this.sound.playBucketPop();
          this.haptics.trigger('bucket');
        },
        onConfirmClear: () => {
          const cmd = this.stack.clearActiveLayer(this.prefs.tier);
          void this.persistCommand(cmd);
          this.syncUndoRedoUi();
          this.syncColoringUi();
          this.sound.playClearWhoosh();
          this.haptics.trigger('clear');
        },
        onTogglePhoneZoom: () => {
          const nextZoom = this.stack.getZoom() > 1.2 ? 1 : 2;
          this.stack.setZoom(nextZoom, 0, 0);
          this.syncColoringUi();
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
        },
        onOpenGallery: () => {
          this.closePopovers();
          void this.session
            .flushSnapshotNow(this.activeArtworkId, this.prefs)
            .then(() => this.galleryView.open());
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
        },
        onOpenMobileTier: () => {
          this.closePopovers();
          if (this.prefs.tierLocked) {
            this.sound.playUndoCue(false);
            this.haptics.trigger('undo');
            return;
          }
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
          this.tierController.open();
        },
        onDeleteSelectedSticker: () => this.stickerInteraction.deleteSelected(),
        onClosePopovers: () => {
          this.closePopovers();
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
        },
        onTapFeedback: () => this.sound.playButtonTap(),
      },
      () => this.closePopovers()
    );

    this.syncMuteUi();
    this.syncPopoverUi();
  }

  private syncColoringUi(): void {
    syncFolioHeaderUi({
      prefs: this.prefs,
      coloringPageId: this.stack.getActiveColoringPageId(),
      symmetryMode: this.stack.getSymmetryMode(),
      layerIndex: this.stack.getActiveLayerIndex(),
      layerCount: this.stack.getLayerCount(),
      zoom: this.stack.getZoom(),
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
    if (id === 'color-tray-popover' && !isPhoneViewport()) {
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
    this.syncToolUi();
    this.syncColoringUi();
    this.tierController.sync(this.activePaletteTab);
    syncContainerScrollCue(document.getElementById('tool-rail'));
  }
}
