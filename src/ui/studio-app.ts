import { HapticsController } from '../audio/haptics';
import { SoundEngine } from '../audio/sound-engine';
import { SIZE_PEBBLE_PX } from '../core/brush-math';
import { getSwatchesForTier, PAPER_STOCKS } from '../core/color-palettes';
import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT } from '../core/constants';
import type {
  BrushSizePreset,
  BrushToolId,
  PaperId,
  RainbowSubMode,
  StudioCommand,
  StudioMode,
  StudioPreferences,
  StudioTier,
} from '../core/types';
import { bindTactileButtonTap, PointerController } from '../input/pointer-controller';
import { installViewportGuard } from '../input/viewport-guard';
import { CanvasStack } from '../render/canvas-stack';
import { loadPreferences, savePreferences } from '../storage/prefs-store';
import { StudioDatabase } from '../storage/studio-db';

/**
 * Main Paperbeam application orchestrator (`src/ui/studio-app.ts`).
 */
export class StudioApp {
  readonly db = new StudioDatabase();
  readonly sound: SoundEngine;
  readonly haptics: HapticsController;
  readonly stack: CanvasStack;
  readonly pointerCtrl: PointerController;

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
    this.stack.syncTier(this.prefs.tier);

    this.activeArtworkId = `art-${Date.now()}`;

    this.pointerCtrl = new PointerController(canvas, stage, shell, this.stack, {
      getParams: () => ({
        tier: this.prefs.tier,
        tool: this.prefs.activeTool,
        subMode: this.prefs.rainbowSubMode,
        color: this.prefs.activeColor,
        sizePx: this.prefs.brushSizePx,
        opacity: 1,
        pinchZoomEnabled: this.prefs.tier !== 'play',
      }),
      onFirstPointerDown: () => {
        this.sound.unlockSync();
        this.closePopovers();
      },
      onStrokeSample: (tool, velocity) => {
        this.sound.playBrushFoley(tool, velocity);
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
    installViewportGuard(() => {
      const portrait = window.innerWidth <= 760 && window.innerHeight > window.innerWidth;
      const dims = portrait ? ARTBOARD_PORTRAIT : ARTBOARD_LANDSCAPE;
      const current = this.stack.getDimensions();
      if (
        this.stack.history.getCursor() === 0 &&
        (current.width !== dims.width || current.height !== dims.height)
      ) {
        this.stack.resizeArtboard(dims.width, dims.height, this.prefs.tier);
      }
    });

    void this.restoreLatestArtwork();
    this.installDebugApi();
  }

  private async persistCommand(cmd: StudioCommand): Promise<void> {
    try {
      const dims = this.stack.getDimensions();
      this.storedCommandCount = await this.db.appendReplayCommand(this.activeArtworkId, cmd, 1337, {
        width: dims.width,
        height: dims.height,
        layerCount: 1,
        paperId: this.prefs.activePaper,
      });
      if (!this.persistenceRequested) {
        this.persistenceRequested = true;
        void this.db.requestPersistence();
      }
    } catch {
      // Non-fatal in private browsing without IDB
    }
  }

  private async restoreLatestArtwork(): Promise<void> {
    try {
      const latestId = await this.db.getLatestArtworkId();
      if (!latestId) return;
      const replay = await this.db.getReplay(latestId);
      if (!replay || replay.commands.length === 0) return;
      this.activeArtworkId = latestId;
      this.storedCommandCount = replay.commands.length;
      this.stack.replayFromCommands(replay.commands, this.prefs.tier);
      this.syncUndoRedoUi();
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
    this.rack.innerHTML = '';
    const swatches = getSwatchesForTier(this.prefs.tier);
    for (const sw of swatches) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isActive = sw.hex.toUpperCase() === this.prefs.activeColor.toUpperCase();
      btn.className = isActive ? 'swatch-btn active' : 'swatch-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.swatchId = sw.id;
      btn.dataset.shapeHint = sw.shapeHint;
      btn.setAttribute('aria-label', sw.label);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      btn.style.setProperty('background-color', sw.hex);
      bindTactileButtonTap(btn, this.shell, () => {
        this.prefs.activeColor = sw.hex;
        savePreferences(this.prefs);
        this.sound.playButtonTap();
        this.haptics.trigger('tap');
        for (const el of this.rack.querySelectorAll('.swatch-btn')) {
          const active = el === btn;
          el.classList.toggle('active', active);
          el.setAttribute('aria-pressed', active ? 'true' : 'false');
        }
      });
      this.rack.appendChild(btn);
    }
  }

  private bindControls(): void {
    for (const toolBtn of document.querySelectorAll<HTMLButtonElement>('.tool-btn')) {
      bindTactileButtonTap(toolBtn, this.shell, () => {
        const toolId = toolBtn.dataset.tool as BrushToolId | undefined;
        if (!toolId) return;
        const alreadyActive = this.prefs.activeTool === toolId;
        this.prefs.activeTool = toolId;
        savePreferences(this.prefs);
        this.syncToolUi();
        this.sound.playButtonTap();
        this.haptics.trigger('tap');
        if (alreadyActive && toolId !== 'bucket') {
          this.togglePopover('brush-popover');
        } else if (toolId === 'rainbow_glitter') {
          this.openPopover('brush-popover');
        } else {
          this.closePopovers();
        }
      });
    }

    const sizeBtns = document.querySelectorAll<HTMLButtonElement>('[data-size-preset]');
    for (const btn of sizeBtns) {
      bindTactileButtonTap(btn, this.shell, () => {
        const preset = btn.dataset.sizePreset as BrushSizePreset | undefined;
        if (!preset) return;
        this.prefs.brushSizePx = SIZE_PEBBLE_PX[preset];
        savePreferences(this.prefs);
        this.syncPopoverUi();
        this.sound.playButtonTap();
        this.haptics.trigger('tap');
      });
    }

    const subBtns = document.querySelectorAll<HTMLButtonElement>('[data-rainbow-sub]');
    for (const btn of subBtns) {
      bindTactileButtonTap(btn, this.shell, () => {
        const sub = btn.dataset.rainbowSub as RainbowSubMode | undefined;
        if (!sub) return;
        this.prefs.rainbowSubMode = sub;
        savePreferences(this.prefs);
        this.syncPopoverUi();
        this.sound.playButtonTap();
        this.haptics.trigger('tap');
      });
    }

    const undoBtn = document.getElementById('btn-undo');
    if (undoBtn instanceof HTMLButtonElement) {
      bindTactileButtonTap(undoBtn, this.shell, () => {
        if (this.stack.undo()) {
          this.sound.playUndoCue(false);
          this.haptics.trigger('undo');
          this.syncUndoRedoUi();
        }
      });
    }

    const redoBtn = document.getElementById('btn-redo');
    if (redoBtn instanceof HTMLButtonElement) {
      bindTactileButtonTap(redoBtn, this.shell, () => {
        if (this.stack.redo()) {
          this.sound.playUndoCue(true);
          this.haptics.trigger('undo');
          this.syncUndoRedoUi();
        }
      });
    }

    const muteBtn = document.getElementById('btn-mute');
    if (muteBtn instanceof HTMLButtonElement) {
      bindTactileButtonTap(muteBtn, this.shell, () => {
        this.prefs.sfxEnabled = !this.prefs.sfxEnabled;
        savePreferences(this.prefs);
        this.sound.setEnabled(this.prefs.sfxEnabled);
        if (this.prefs.sfxEnabled) this.sound.playButtonTap();
        this.haptics.trigger('tap');
        this.syncMuteUi();
      });
    }

    const paperBtn = document.getElementById('btn-paper-sheet');
    if (paperBtn instanceof HTMLButtonElement) {
      bindTactileButtonTap(paperBtn, this.shell, () => {
        this.sound.playButtonTap();
        this.haptics.trigger('tap');
        this.togglePopover('paper-popover');
      });
    }

    for (const stockBtn of document.querySelectorAll<HTMLButtonElement>('[data-paper-stock]')) {
      bindTactileButtonTap(stockBtn, this.shell, () => {
        const paperId = stockBtn.dataset.paperStock as PaperId | undefined;
        if (!paperId || !PAPER_STOCKS[paperId]) return;
        this.prefs.activePaper = paperId;
        savePreferences(this.prefs);
        this.stack.setPaper(paperId, true);
        this.syncPopoverUi();
        this.syncUndoRedoUi();
        this.sound.playButtonTap();
        this.haptics.trigger('tap');
      });
    }

    const newSheetBtn = document.getElementById('btn-new-sheet');
    if (newSheetBtn instanceof HTMLButtonElement) {
      bindTactileButtonTap(newSheetBtn, this.shell, () => {
        this.activeArtworkId = `art-${Date.now()}`;
        this.storedCommandCount = 0;
        this.stack.resetBlankArtboard(this.prefs.tier);
        this.closePopovers();
        this.syncUndoRedoUi();
        this.sound.playClearWhoosh();
        this.haptics.trigger('tap');
      });
    }

    const clearTriggerBtn = document.getElementById('btn-clear-trigger');
    const clearDialog = document.getElementById('confirm-clear-dialog');
    if (clearTriggerBtn instanceof HTMLButtonElement && clearDialog instanceof HTMLDialogElement) {
      bindTactileButtonTap(clearTriggerBtn, this.shell, () => {
        this.closePopovers();
        clearDialog.showModal();
        this.sound.playButtonTap();
      });
    }

    const clearConfirmBtn = document.getElementById('btn-confirm-clear-yes');
    if (clearConfirmBtn instanceof HTMLButtonElement && clearDialog instanceof HTMLDialogElement) {
      bindTactileButtonTap(clearConfirmBtn, this.shell, () => {
        const cmd = this.stack.clearActiveLayer(this.prefs.tier);
        void this.persistCommand(cmd);
        clearDialog.close();
        this.syncUndoRedoUi();
        this.sound.playClearWhoosh();
        this.haptics.trigger('clear');
      });
    }

    const clearCancelBtn = document.getElementById('btn-confirm-clear-no');
    if (clearCancelBtn instanceof HTMLButtonElement && clearDialog instanceof HTMLDialogElement) {
      bindTactileButtonTap(clearCancelBtn, this.shell, () => {
        clearDialog.close();
        this.sound.playButtonTap();
      });
    }

    const zoomBtn = document.getElementById('btn-phone-zoom');
    if (zoomBtn instanceof HTMLButtonElement) {
      bindTactileButtonTap(zoomBtn, this.shell, () => {
        const nextZoom = this.stack.getZoom() > 1.2 ? 1 : 2;
        this.stack.setZoom(nextZoom, 0, 0);
        zoomBtn.classList.toggle('active', nextZoom > 1);
        zoomBtn.setAttribute('aria-pressed', nextZoom > 1 ? 'true' : 'false');
        this.sound.playButtonTap();
        this.haptics.trigger('tap');
      });
    }

    this.syncMuteUi();
    this.syncPopoverUi();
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
      const canRedo = this.stack.history.canRedo();
      redoBtn.hidden = !canRedo;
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
  }

  private togglePopover(id: string): void {
    const el = document.getElementById(id);
    if (!el) return;
    const wasHidden = el.hidden;
    this.closePopovers();
    el.hidden = !wasHidden;
  }

  private closePopovers(): void {
    for (const pop of document.querySelectorAll<HTMLElement>('.desk-popover')) {
      pop.hidden = true;
    }
  }

  private setTier(tier: StudioTier): void {
    this.prefs.tier = tier;
    savePreferences(this.prefs);
    this.stack.syncTier(tier);
    this.applyBodyPrefs();
    this.renderSwatches();
  }

  private installDebugApi(): void {
    window.__STUDIO_DEBUG__ = {
      getTier: () => this.prefs.tier,
      setTier: (tier) => this.setTier(tier),
      getMode: () => this.currentMode,
      openMode: (mode) => {
        this.currentMode = mode;
        this.shell.dataset.mode = mode;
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
      setSeed: (seed) => this.stack.setSeed(seed),
      getCanvasPixelHash: () => this.stack.getPixelHash(),
      readCanvasPixel: (x, y) => this.stack.readPixel(x, y),
      getUndoDepth: () => this.stack.history.getCursor(),
      getRedoDepth: () => this.stack.history.getRedoDepth(),
      getBackingStoreBytes: () => this.stack.getTotalBackingStoreBytes(),
      getWetTileCount: () => this.stack.wetPool.getAllocatedTileCount(),
      getActiveStrokeCount: () => this.stack.getActiveStrokeCount(),
      getStoredCommandCount: async () => {
        const replay = await this.db.getReplay(this.activeArtworkId);
        return replay ? replay.commands.length : this.storedCommandCount;
      },
      triggerUndo: () => {
        this.stack.undo();
        this.syncUndoRedoUi();
      },
      triggerRedo: () => {
        this.stack.redo();
        this.syncUndoRedoUi();
      },
      clearCanvasConfirmed: () => {
        this.stack.clearActiveLayer(this.prefs.tier);
        this.syncUndoRedoUi();
      },
      openParentGate: () => undefined,
      closeModals: () => {
        this.closePopovers();
        const dlg = document.getElementById('confirm-clear-dialog');
        if (dlg instanceof HTMLDialogElement && dlg.open) dlg.close();
      },
    };
  }
}
