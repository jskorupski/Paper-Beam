import { HapticsController } from '../audio/haptics';
import { SoundEngine } from '../audio/sound-engine';
import { SIZE_PEBBLE_PX } from '../core/brush-math';
import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT } from '../core/constants';
import type {
  BrushSizePreset,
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
import { bindDeskToolbarEvents, renderDeskSwatches, syncContainerScrollCue } from './desk-toolbar';
import type { FoldStudioModal } from './fold-studio-ui';
import type { GalleryView } from './gallery-view';
import type { ParentGateModal } from './parent-gate-modal';
import type { PatternStudioModal } from './pattern-maker-ui';
import type { StickerStudioModal } from './sticker-maker-ui';
import { installStudioDebugApi } from './studio-debug-api';
import { createStudioModals } from './studio-modals';
import type { SymmetryPopover } from './symmetry-popover';
import type { TierController } from './tier-controller';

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
  private activeArtworkId: string;
  private storedCommandCount = 0;
  private persistenceRequested = false;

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
    this.sound = new SoundEngine(this.prefs.sfxEnabled);
    this.haptics = new HapticsController(this.sound, this.prefs.hapticsEnabled);

    const isPortraitPhone = window.innerWidth <= 760 && window.innerHeight > window.innerWidth;
    this.stack = new CanvasStack(canvas, isPortraitPhone);
    this.stack.setPaper(this.prefs.activePaper, false);
    this.stack.setStayInsideLines(this.prefs.stayInsideLines);
    this.stack.syncTier(this.prefs.tier);
    this.activeArtworkId = `art-${Date.now()}`;
    this.session = new ArtworkSessionManager(this.db, this.stack);
    const modals = createStudioModals({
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
      setTier: (tier) => this.setTier(tier),
      setSymmetryMode: (mode) => this.setSymmetryMode(mode),
      handleSelectColoringPage: (pageId) => this.handleSelectColoringPage(pageId),
      persistCommand: (cmd) => this.persistCommand(cmd),
      syncUndoRedoUi: () => this.syncUndoRedoUi(),
      syncToolUi: () => this.syncToolUi(),
      syncMuteUi: () => this.syncMuteUi(),
      syncPopoverUi: () => this.syncPopoverUi(),
      renderSwatches: () => this.renderSwatches(),
      applyBodyPrefs: () => this.applyBodyPrefs(),
      closePopovers: () => this.closePopovers(),
      openArtworkById: (id) => this.openArtworkById(id),
      launchReplayForArtwork: (id, speed) => this.launchReplayForArtwork(id, speed),
      startFreshSheet: () => this.startFreshSheet(),
      restoreLatestArtwork: () => this.restoreLatestArtwork(),
    });
    this.coloringPicker = modals.coloringPicker;
    this.foldStudio = modals.foldStudio;
    this.stickerStudio = modals.stickerStudio;
    this.patternStudio = modals.patternStudio;
    this.symmetryPopover = modals.symmetryPopover;
    this.tierController = modals.tierController;
    this.galleryView = modals.galleryView;
    this.replayPlayer = modals.replayPlayer;
    this.parentGate = modals.parentGate;

    this.pointerCtrl = new PointerController(canvas, stage, shell, this.stack, {
      getParams: () => ({
        tier: this.prefs.tier,
        tool: this.prefs.activeTool,
        subMode: this.prefs.rainbowSubMode,
        color: this.prefs.activeColor,
        sizePx: this.prefs.brushSizePx,
        opacity: this.prefs.brushOpacity,
        pinchZoomEnabled: this.prefs.tier !== 'play',
      }),
      onFirstPointerDown: () => {
        this.sound.unlockSync();
        this.closePopovers();
      },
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
        this.prefs.activeColor = hex;
        this.prefs.activeTool = 'crayon';
        savePreferences(this.prefs);
        this.renderSwatches();
        this.syncToolUi();
        this.tierController.sync();
        this.sound.playButtonTap();
        this.haptics.trigger('tap');
      },
      onStrokeEnd: (cmd) => {
        this.syncUndoRedoUi();
        void this.persistCommand(cmd);
      },
    });

    this.applyBodyPrefs();
    this.renderSwatches();
    this.bindControls();
    this.syncToolUi();
    this.syncUndoRedoUi();
    this.syncColoringUi();
    const syncScrolls = () => {
      syncContainerScrollCue(document.getElementById('tool-rail'));
      syncContainerScrollCue(this.rack);
    };
    document.getElementById('tool-rail')?.addEventListener('scroll', syncScrolls, { passive: true });
    this.rack.addEventListener('scroll', syncScrolls, { passive: true });
    window.addEventListener('resize', syncScrolls, { passive: true });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closePopovers();
    });
    installViewportGuard(() => {
      const portrait = window.innerWidth <= 760 && window.innerHeight > window.innerWidth;
      const dims = portrait && !this.stack.getActiveColoringPageId() ? ARTBOARD_PORTRAIT : ARTBOARD_LANDSCAPE;
      const current = this.stack.getDimensions();
      if (
        this.stack.history.getCursor() === 0 &&
        (current.width !== dims.width || current.height !== dims.height)
      ) {
        this.stack.resizeArtboard(dims.width, dims.height, this.prefs.tier);
      }
      syncScrolls();
    });
    syncScrolls();

    void this.restoreLatestArtwork();
    this.installDebugApi();
  }

  private async handleSelectColoringPage(pageId: string | null): Promise<void> {
    await this.stack.loadColoringPage(pageId, this.prefs.tier, true);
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
    }
    this.syncUndoRedoUi();
    this.syncColoringUi();
    this.tierController.sync();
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
    document.body.classList.toggle('high-contrast', this.prefs.highContrast);
    document.body.classList.toggle('reduced-motion', this.prefs.reducedMotion);
    document.body.classList.toggle('color-shape-helpers', this.prefs.colorShapeHelpers);
    document.body.classList.toggle('left-handed', this.prefs.leftHanded);
    this.sound.setEnabled(this.prefs.sfxEnabled);
    this.haptics.setEnabled(this.prefs.hapticsEnabled);
  }

  private renderSwatches(): void {
    renderDeskSwatches(this.rack, this.shell, this.prefs, (hex) => {
      this.prefs.activeColor = hex;
      this.stack.setActivePattern(null);
      savePreferences(this.prefs);
      this.sound.playButtonTap();
      this.haptics.trigger('tap');
    });
  }

  private bindControls(): void {
    bindDeskToolbarEvents(
      this.shell,
      () => this.prefs,
      {
        onSelectColor: (hex) => {
          this.prefs.activeColor = hex;
          this.stack.setActivePattern(null);
          savePreferences(this.prefs);
        },
        onSelectTool: (toolId, alreadyActive) => {
          this.prefs.activeTool = toolId;
          savePreferences(this.prefs);
          this.syncToolUi();
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
          if (alreadyActive && toolId !== 'bucket') this.togglePopover('brush-popover');
          else if (toolId === 'rainbow_glitter') this.openPopover('brush-popover');
          else this.closePopovers();
        },
        onOpenDrawMode: () => {
          this.closePopovers();
          this.currentMode = 'draw';
          this.shell.dataset.mode = 'draw';
          this.syncColoringUi();
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
        },
        onOpenMobileModePopover: () => {
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
          this.togglePopover('mode-popover');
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
          }
        },
        onRedo: () => {
          if (this.stack.redo()) {
            this.sound.playUndoCue(true);
            this.haptics.trigger('undo');
            this.syncUndoRedoUi();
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
          this.sound.playButtonTap();
          this.haptics.trigger('tap');
        },
        onNewSheet: () => {
          void this.startFreshSheet();
        },
        onConvertDrawingToColoring: () => {
          this.stack.convertDrawingToColoringPage();
          this.prefs.stayInsideLines = true;
          this.stack.setStayInsideLines(true);
          savePreferences(this.prefs);
          this.closePopovers();
          this.syncColoringUi();
          this.sound.playBucketPop();
          this.haptics.trigger('bucket');
        },
        onConfirmClear: () => {
          const cmd = this.stack.clearActiveLayer(this.prefs.tier);
          void this.persistCommand(cmd);
          this.syncUndoRedoUi();
          this.sound.playClearWhoosh();
          this.haptics.trigger('clear');
        },
        onTogglePhoneZoom: () => {
          const nextZoom = this.stack.getZoom() > 1.2 ? 1 : 2;
          this.stack.setZoom(nextZoom, 0, 0);
          const zoomBtn = document.getElementById('btn-phone-zoom');
          if (zoomBtn) {
            zoomBtn.classList.toggle('active', nextZoom > 1);
            zoomBtn.setAttribute('aria-pressed', nextZoom > 1 ? 'true' : 'false');
          }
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
        onTapFeedback: () => this.sound.playButtonTap(),
      },
      () => this.closePopovers()
    );

    this.syncMuteUi();
    this.syncPopoverUi();
  }

  private syncColoringUi(): void {
    const hasColoring = this.stack.getActiveColoringPageId() !== null;
    const stayBtn = document.getElementById('btn-stay-inside');
    if (stayBtn) {
      stayBtn.hidden = !hasColoring;
      stayBtn.classList.toggle('active', this.prefs.stayInsideLines);
      stayBtn.setAttribute('aria-pressed', this.prefs.stayInsideLines ? 'true' : 'false');
    }
    for (const [id, active] of [
      ['btn-mode-color', hasColoring],
      ['btn-mobile-mode-color', hasColoring],
      ['btn-mode-draw', !hasColoring],
      ['btn-mobile-mode-draw', !hasColoring],
    ] as const) {
      const btn = document.getElementById(id);
      if (btn) {
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
    }
  }

  private syncToolUi(): void {
    for (const el of document.querySelectorAll<HTMLButtonElement>('.tool-btn')) {
      const active = el.dataset.tool === this.prefs.activeTool;
      el.classList.toggle('active', active);
      el.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    this.syncPopoverUi();
  }

  private syncPopoverUi(): void {
    for (const el of document.querySelectorAll<HTMLButtonElement>('[data-size-preset]')) {
      const preset = el.dataset.sizePreset as BrushSizePreset | undefined;
      const active = preset ? SIZE_PEBBLE_PX[preset] === this.prefs.brushSizePx : false;
      el.classList.toggle('active', active);
      el.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    const subGroup = document.getElementById('rainbow-sub-toggle');
    if (subGroup) {
      subGroup.hidden = this.prefs.activeTool !== 'rainbow_glitter';
    }
    for (const el of document.querySelectorAll<HTMLButtonElement>('[data-rainbow-sub]')) {
      const active = el.dataset.rainbowSub === this.prefs.rainbowSubMode;
      el.classList.toggle('active', active);
      el.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    for (const el of document.querySelectorAll<HTMLButtonElement>('[data-paper-stock]')) {
      const active = el.dataset.paperStock === this.prefs.activePaper;
      el.classList.toggle('active', active);
      el.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    const symBtn = document.getElementById('btn-symmetry');
    if (symBtn) {
      const active = this.stack.getSymmetryMode() !== 'none';
      symBtn.classList.toggle('active', active);
      symBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    this.symmetryPopover.render(this.prefs.tier, this.stack.getSymmetryMode());
  }

  private syncUndoRedoUi(): void {
    const undoBtn = document.getElementById('btn-undo') as HTMLButtonElement | null;
    const redoBtn = document.getElementById('btn-redo') as HTMLButtonElement | null;
    if (undoBtn) {
      const canUndo = this.stack.history.canUndo();
      undoBtn.disabled = !canUndo;
      undoBtn.classList.toggle('is-disabled', !canUndo);
    }
    if (redoBtn) {
      redoBtn.hidden = !this.stack.history.canRedo();
    }
  }

  private syncMuteUi(): void {
    const muteBtn = document.getElementById('btn-mute');
    if (!muteBtn) return;
    muteBtn.setAttribute('aria-pressed', this.prefs.sfxEnabled ? 'true' : 'false');
    muteBtn.classList.toggle('muted', !this.prefs.sfxEnabled);
    const useEl = muteBtn.querySelector('use');
    if (useEl) {
      useEl.setAttribute('href', this.prefs.sfxEnabled ? '#icon-sound-on' : '#icon-sound-off');
    }
  }

  private openPopover(id: string): void {
    this.closePopovers();
    const el = document.getElementById(id);
    if (el) el.hidden = false;
    this.syncPopoverTriggers();
  }

  private togglePopover(id: string): void {
    const el = document.getElementById(id);
    if (!el) return;
    const wasHidden = el.hidden;
    this.closePopovers();
    el.hidden = !wasHidden;
    this.syncPopoverTriggers();
  }

  private closePopovers(): void {
    for (const pop of document.querySelectorAll<HTMLElement>('.desk-popover')) {
      pop.hidden = true;
    }
    this.syncPopoverTriggers();
  }

  private syncPopoverTriggers(): void {
    const map: ReadonlyArray<readonly [string, string]> = [
      ['btn-shapes', 'shapes-popover'],
      ['btn-paper-sheet', 'paper-popover'],
      ['btn-layers', 'layers-popover'],
    ];
    for (const [btnId, popId] of map) {
      const pop = document.getElementById(popId);
      const btn = document.getElementById(btnId);
      if (btn && pop) {
        btn.setAttribute('aria-pressed', pop.hidden ? 'false' : 'true');
      }
    }
  }

  private setSymmetryMode(mode: SymmetryMode): void {
    this.stack.setSymmetryMode(mode);
    this.syncPopoverUi();
  }

  private setTier(tier: StudioTier): void {
    this.prefs.tier = tier;
    savePreferences(this.prefs);
    this.stack.syncTier(tier);
    this.applyBodyPrefs();
    this.renderSwatches();
    this.tierController.sync();
    this.syncPopoverUi();
    syncContainerScrollCue(document.getElementById('tool-rail'));
  }

  private installDebugApi(): void {
    installStudioDebugApi({
      getTier: () => this.prefs.tier,
      setTier: (tier) => this.setTier(tier),
      getMode: () => this.currentMode,
      openMode: (mode) => {
        this.currentMode = mode;
        this.shell.dataset.mode = mode;
        if (mode === 'color') this.coloringPicker.open();
        if (mode === 'fold') this.foldStudio.open(this.prefs.tier);
        if (mode === 'stickers') this.stickerStudio.open(this.prefs.tier);
        if (mode === 'pattern') this.patternStudio.open(this.prefs.tier);
        if (mode === 'gallery') void this.galleryView.open();
      },
      setHighContrast: (enabled) => {
        this.prefs.highContrast = enabled;
        this.applyBodyPrefs();
      },
      setReducedMotion: (enabled) => {
        this.prefs.reducedMotion = enabled;
        this.applyBodyPrefs();
      },
      setColorShapeHelpers: (enabled) => {
        this.prefs.colorShapeHelpers = enabled;
        this.applyBodyPrefs();
      },
      setLeftHanded: (enabled) => {
        this.prefs.leftHanded = enabled;
        this.applyBodyPrefs();
      },
      stack: this.stack,
      getStoredCommandCount: async () => {
        const replay = await this.db.getReplay(this.activeArtworkId);
        return replay ? replay.commands.length : this.storedCommandCount;
      },
      syncUndoRedoUi: () => this.syncUndoRedoUi(),
      handleSelectColoringPage: (pageId) => this.handleSelectColoringPage(pageId),
      setStayInsideLines: (enabled) => {
        this.prefs.stayInsideLines = enabled;
        this.stack.setStayInsideLines(enabled);
        this.syncColoringUi();
      },
      placeShape: (kind, cx, cy, rx, ry) => {
        const cmd = this.stack.placeShape(
          kind,
          cx,
          cy,
          rx,
          ry,
          this.prefs.activeColor,
          'fill',
          6,
          this.prefs.tier
        );
        void this.persistCommand(cmd);
        this.syncUndoRedoUi();
      },
      setSymmetryMode: (mode) => this.setSymmetryMode(mode),
      stampFoldCutout: (foldMode, paperColor, cuts) => {
        const cmd = this.stack.stampFoldCutout(foldMode, paperColor, cuts, this.prefs.tier);
        void this.persistCommand(cmd);
        this.syncUndoRedoUi();
      },
      placeStickerAsset: (assetId, cx, cy, finish) => {
        const cmd = this.stack.placeSticker(assetId, this.prefs.tier, cx, cy, finish);
        void this.persistCommand(cmd);
        this.syncUndoRedoUi();
      },
      setActivePatternId: (patternId) => this.stack.setActivePattern(patternId),
      fillWithPattern: (patternId, x, y) => {
        const cmd = this.stack.applyBucketFill(
          x,
          y,
          this.prefs.activeColor,
          this.prefs.tier,
          false,
          patternId
        );
        if (cmd) void this.persistCommand(cmd);
        this.syncUndoRedoUi();
      },
      openParentGate: () => this.parentGate.open(),
      getActiveColor: () => this.prefs.activeColor,
      getBrushOpacity: () => this.prefs.brushOpacity,
      setBrushOpacity: (alpha) => {
        this.prefs.brushOpacity = Math.max(0.1, Math.min(1, alpha));
        savePreferences(this.prefs);
        this.tierController.sync();
      },
      convertDrawingToColoringPage: async () => this.stack.convertDrawingToColoringPage(),
      getGalleryCount: async () => (await this.db.listArtworks()).length,
      openGallery: async () => {
        await this.session.flushSnapshotNow(this.activeArtworkId, this.prefs);
        await this.galleryView.open();
      },
      openTierSwitcher: () => this.tierController.open(),
      playMovieReplay: async (speed) => {
        await this.launchReplayForArtwork(this.activeArtworkId, speed);
      },
      exportBackupJson: () => this.session.exportBackupJson(this.prefs),
      importBackupJson: async (json) => {
        const res = await this.session.importBackupJson(json, (restored) => {
          this.prefs = restored;
          this.stack.syncTier(restored.tier);
          this.applyBodyPrefs();
          this.renderSwatches();
          this.tierController.sync();
        });
        await this.restoreLatestArtwork();
        return { ok: res.ok, artworks: res.artworks };
      },
      closeAllModals: () => {
        this.closePopovers();
        this.coloringPicker.close();
        this.foldStudio.close();
        this.stickerStudio.close();
        this.patternStudio.close();
        this.tierController.close();
        this.galleryView.close();
        this.replayPlayer.close();
        this.parentGate.close();
        const dlg = document.getElementById('confirm-clear-dialog');
        if (dlg instanceof HTMLDialogElement && dlg.open) dlg.close();
      },
    });
  }
}
