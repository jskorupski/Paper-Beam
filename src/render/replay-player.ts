import { ARTBOARD_LANDSCAPE, MAX_PAINT_LAYERS_BY_TIER, WET_TILE_SIZE } from '../core/constants';
import { decompressRgba32Into } from '../core/rle-codec';
import type {
  LayerBlendMode,
  PaperId,
  PatternAsset,
  StickerAsset,
  StoredArtworkReplay,
  StudioCommand,
} from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { ColoringLayerController } from './coloring-layer-controller';
import { executeStudioCommand, resolvePatternTileCanvas } from './command-runner';
import { compositeDisplayFrame, type LogicalDirtyBounds, type RippleEffect } from './display-compositor';
import { applyLayerStyleToArrays, ensureScratchSurface, resetLayerStylesOp } from './layer-ops';
import {
  captureReplayCheckpointData,
  computeReplayDurationMs,
  createReplaySvgIcon,
  getReplayMaxLayerIndex,
  MAX_RLE_CHECKPOINTS,
  REPLAY_BASE_STEP_MS,
  REPLAY_MAX_DURATION_MS,
  REPLAY_MIN_DURATION_MS,
  type ReplayCheckpointData,
  ReplayStrokeAnimator,
} from './replay-stroke-animator';
import { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-executor';
import { WetTilePool } from './wet-tile-pool';

export {
  computeReplayDurationMs,
  MAX_RLE_CHECKPOINTS,
  REPLAY_BASE_STEP_MS,
  REPLAY_MAX_DURATION_MS,
  REPLAY_MIN_DURATION_MS,
};

const REPLAY_MAX_DISPLAY_DIM = 800;

export type ReplaySpeed = 1 | 2 | 4;

export interface ReplayPlayerCallbacks {
  onClose?(): void;
  onTapFeedback(): void;
}

export interface ReplayArtworkMeta {
  width?: number;
  height?: number;
  paperId?: PaperId;
  coloringSheetId?: string;
  layerCount?: number;
  customStickers?: readonly StickerAsset[];
  customPatterns?: readonly PatternAsset[];
}

export interface ReplayOpenOptions {
  speed?: ReplaySpeed;
  autoPlay?: boolean;
}

export interface ReplayProgress {
  cursor: number;
  total: number;
  playing: boolean;
  speed: ReplaySpeed;
}

/**
 * Deterministic Movie Replay Player (`#replay-dialog` / `#replay-dialog-card`).
 * Reconstructs saved artworks at adaptive 1x/2x/4x speed (`4000ms..18000ms` at 1x)
 * with <= 3 bounded paint layers, synchronous pure-JS RLE checkpoints (<= 6),
 * and strict CanvasSurfaceRegistry + WetTilePool teardown on close (`CANVAS-MEM-01`).
 */
export class ReplayPlayer {
  private shell: HTMLElement;
  private callbacks: ReplayPlayerCallbacks;
  private dialog: HTMLDialogElement;
  private card: HTMLElement;
  private replayCanvas: HTMLCanvasElement;
  private replayCtx: CanvasRenderingContext2D;
  private playPauseBtn: HTMLButtonElement;
  private scrubberEl: HTMLInputElement;
  private speedBtns: HTMLButtonElement[] = [];

  private readonly registry = new CanvasSurfaceRegistry();
  private readonly wetPool = new WetTilePool(() => this.registry.getTotalBytes());
  private readonly coloring = new ColoringLayerController();
  private readonly stickers = new StickerLayerManager();
  private readonly customPatternTiles = new Map<string, HTMLCanvasElement>();
  private readonly liveActiveStrokes = new Map<number, ActiveStrokeState>();
  private readonly strokeAnimator = new ReplayStrokeAnimator();
  private readonly ripples: RippleEffect[] = [];

  private layers: HTMLCanvasElement[] = [];
  private layerCtxs: CanvasRenderingContext2D[] = [];
  private layerVisible: boolean[] = [true, true, true];
  private layerOpacity: number[] = [1, 1, 1];
  private layerBlendMode: LayerBlendMode[] = ['normal', 'normal', 'normal'];
  private previewClipTileCanvas: HTMLCanvasElement | null = null;
  private previewClipTileCtx: CanvasRenderingContext2D | null = null;
  private previewScratchCanvas: HTMLCanvasElement | null = null;
  private previewScratchCtx: CanvasRenderingContext2D | null = null;

  private logicalWidth: number = ARTBOARD_LANDSCAPE.width;
  private logicalHeight: number = ARTBOARD_LANDSCAPE.height;
  private displayWidth = 800;
  private displayHeight = 600;
  private initialPaperId: PaperId = 'warm_ivory';
  private activePaper: PaperId = 'warm_ivory';
  private initialColoringPageId: string | null = null;

  private commands: StudioCommand[] = [];
  private cursor = 0;
  private playing = false;
  private speed: ReplaySpeed = 1;
  private checkpoints: ReplayCheckpointData[] = [];
  private checkpointStride = 1;

  private openSeq = 0;
  private rafId: number | null = null;
  private lastTickMs = 0;
  private stepAccumMs = 0;
  private steppingAsync = false;
  private seekingInFlight = false;
  private pendingSeekIndex: number | null = null;

  constructor(shell: HTMLElement, callbacks: ReplayPlayerCallbacks);
  constructor(callbacks: ReplayPlayerCallbacks);
  constructor(shellOrCallbacks: HTMLElement | ReplayPlayerCallbacks, maybeCallbacks?: ReplayPlayerCallbacks) {
    if (shellOrCallbacks instanceof HTMLElement) {
      this.shell = shellOrCallbacks;
      if (!maybeCallbacks) throw new Error('ReplayPlayer callbacks are required');
      this.callbacks = maybeCallbacks;
    } else {
      this.shell = document.getElementById('app-shell') ?? document.body;
      this.callbacks = shellOrCallbacks;
    }

    const dlg = document.getElementById('replay-dialog');
    const card = document.getElementById('replay-dialog-card');
    if (!(dlg instanceof HTMLDialogElement) || !card) {
      throw new Error('Missing replay dialog DOM elements');
    }
    this.dialog = dlg;
    this.card = card;

    const ui = this.buildUi();
    this.replayCanvas = ui.canvas;
    const ctx = this.replayCanvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Failed to acquire 2D context on #replay-canvas');
    this.replayCtx = ctx;
    this.playPauseBtn = ui.playPauseBtn;
    this.scrubberEl = ui.scrubberEl;
    this.speedBtns = ui.speedBtns;

    this.dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.callbacks.onTapFeedback();
      this.close();
    });
  }

  private makeBtn(className: string, label: string, onTap: () => void, id?: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    if (id) btn.id = id;
    btn.className = className;
    btn.dataset.touchRole = 'primary';
    btn.setAttribute('aria-label', label);
    bindTactileButtonTap(btn, this.shell, () => {
      this.callbacks.onTapFeedback();
      onTap();
    });
    return btn;
  }

  private buildUi(): {
    canvas: HTMLCanvasElement;
    playPauseBtn: HTMLButtonElement;
    scrubberEl: HTMLInputElement;
    speedBtns: HTMLButtonElement[];
  } {
    this.card.innerHTML = '';
    const header = document.createElement('div');
    header.className = 'picker-header replay-header';

    const leftControls = document.createElement('div');
    leftControls.className = 'top-group-left replay-controls';

    const playPauseBtn = this.makeBtn(
      'clay-btn replay-playpause-btn',
      'Play Movie Replay',
      () => this.togglePlayPause(),
      'btn-replay-playpause'
    );
    playPauseBtn.setAttribute('aria-pressed', 'false');
    playPauseBtn.appendChild(createReplaySvgIcon('#icon-play'));
    leftControls.appendChild(playPauseBtn);

    const speedGroup = document.createElement('div');
    speedGroup.className = 'replay-speed-group';
    speedGroup.setAttribute('role', 'group');
    speedGroup.setAttribute('aria-label', 'Replay Speed');

    const speedBtns: HTMLButtonElement[] = [];
    for (const sp of [1, 2, 4] as const) {
      const btn = this.makeBtn(
        sp === 1 ? 'clay-btn replay-speed-btn active' : 'clay-btn replay-speed-btn',
        `${sp}x Speed`,
        () => this.setSpeed(sp)
      );
      btn.dataset.replaySpeed = String(sp);
      btn.setAttribute('aria-pressed', sp === 1 ? 'true' : 'false');
      btn.textContent = `${sp}×`;
      speedGroup.appendChild(btn);
      speedBtns.push(btn);
    }
    leftControls.appendChild(speedGroup);
    header.appendChild(leftControls);

    const closeBtn = this.makeBtn(
      'clay-btn modal-close-btn',
      'Close Movie Replay',
      () => this.close(),
      'btn-close-replay'
    );
    closeBtn.appendChild(createReplaySvgIcon('#icon-close'));
    header.appendChild(closeBtn);
    this.card.appendChild(header);

    const stage = document.createElement('div');
    stage.className = 'replay-canvas-stage';
    const canvas = Object.assign(document.createElement('canvas'), {
      id: 'replay-canvas',
      className: 'replay-canvas',
      width: 800,
      height: 600,
    });
    canvas.setAttribute('aria-label', 'Artwork Movie Canvas');
    stage.appendChild(canvas);
    this.card.appendChild(stage);

    const scrubberRow = document.createElement('div');
    scrubberRow.className = 'replay-scrubber-row';
    const scrubberEl = Object.assign(document.createElement('input'), {
      id: 'replay-scrubber',
      className: 'replay-scrubber',
      type: 'range',
      min: '0',
      max: '0',
      value: '0',
      step: '1',
    });
    scrubberEl.setAttribute('aria-label', 'Movie Timeline');
    scrubberEl.addEventListener('input', () => {
      const target = Number(scrubberEl.value);
      this.pause();
      if (Number.isFinite(target)) void this.seekToCommand(target);
    });
    scrubberRow.appendChild(scrubberEl);
    this.card.appendChild(scrubberRow);

    return { canvas, playPauseBtn, scrubberEl, speedBtns };
  }

  async open(
    replay: StoredArtworkReplay,
    meta: ReplayArtworkMeta,
    options?: ReplayOpenOptions
  ): Promise<void> {
    this.openSeq += 1;
    const seq = this.openSeq;

    this.stopAnimationLoop();
    this.teardownSurfaces();

    this.logicalWidth = meta.width && meta.width > 0 ? meta.width : ARTBOARD_LANDSCAPE.width;
    this.logicalHeight = meta.height && meta.height > 0 ? meta.height : ARTBOARD_LANDSCAPE.height;

    const maxLayerInCmds = getReplayMaxLayerIndex(replay.commands);
    const layerCount = Math.min(
      MAX_PAINT_LAYERS_BY_TIER.studio,
      Math.max(1, meta.layerCount ?? 1, maxLayerInCmds + 1)
    );

    const displayScale = Math.min(
      1,
      REPLAY_MAX_DISPLAY_DIM / Math.max(this.logicalWidth, this.logicalHeight)
    );
    this.displayWidth = Math.max(1, Math.round(this.logicalWidth * displayScale));
    this.displayHeight = Math.max(1, Math.round(this.logicalHeight * displayScale));
    this.replayCanvas.width = this.displayWidth;
    this.replayCanvas.height = this.displayHeight;
    this.replayCanvas.style.setProperty('aspect-ratio', `${this.logicalWidth} / ${this.logicalHeight}`);
    this.registry.trackExistingDisplayCanvas('replay-display', this.replayCanvas);

    for (let i = 0; i < layerCount; i++) {
      const canvas = this.registry.allocateCanvas(`replay-layer-${i}`, this.logicalWidth, this.logicalHeight);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error(`Failed creating replay layer ${i}`);
      this.layers.push(canvas);
      this.layerCtxs.push(ctx);
    }
    resetLayerStylesOp(this.layerVisible, this.layerOpacity, this.layerBlendMode);
    this.previewClipTileCanvas = this.registry.allocateCanvas(
      'replay-clip-preview',
      WET_TILE_SIZE,
      WET_TILE_SIZE
    );
    this.previewClipTileCtx = this.previewClipTileCanvas.getContext('2d');

    for (const sticker of meta.customStickers ?? []) {
      if (sticker.id.startsWith('custom-coloring-')) {
        this.coloring.registerCustomAsset(sticker);
      } else {
        this.stickers.registerCustomAsset(sticker);
      }
    }
    if (meta.customPatterns && meta.customPatterns.length > 0) {
      const patMap = new Map<string, PatternAsset>(meta.customPatterns.map((p) => [p.id, p]));
      for (const pat of meta.customPatterns) {
        resolvePatternTileCanvas(pat.id, this.customPatternTiles, patMap);
      }
    }

    const hasSetPaper = replay.commands.some((cmd) => cmd.kind === 'set_paper');
    const hasSetColoring = replay.commands.some((cmd) => cmd.kind === 'set_coloring');
    this.initialPaperId = hasSetPaper ? 'warm_ivory' : (meta.paperId ?? 'warm_ivory');
    this.initialColoringPageId = hasSetColoring ? null : (meta.coloringSheetId ?? null);
    this.activePaper = this.initialPaperId;
    if (this.initialColoringPageId) {
      await this.coloring.loadPage(this.initialColoringPageId, this.registry);
      if (seq !== this.openSeq) {
        this.teardownSurfaces();
        return;
      }
    }
    this.commands = [...replay.commands];
    this.cursor = 0;
    this.checkpoints = [];
    this.checkpointStride =
      this.commands.length < 20
        ? Number.MAX_SAFE_INTEGER
        : Math.max(20, Math.ceil(this.commands.length / MAX_RLE_CHECKPOINTS));
    this.stepAccumMs = 0;
    this.steppingAsync = false;
    this.seekingInFlight = false;
    this.pendingSeekIndex = null;

    this.setSpeed(options?.speed ?? 1);
    this.scrubberEl.min = '0';
    this.scrubberEl.max = String(this.commands.length);
    this.scrubberEl.value = '0';
    this.scrubberEl.disabled = this.commands.length === 0;

    if (!this.dialog.open) this.dialog.showModal();
    if (seq !== this.openSeq) {
      this.teardownSurfaces();
      return;
    }

    this.renderFrame();
    this.syncControlsUi();
    if (options?.autoPlay !== false && this.commands.length > 0) this.play();
  }

  close(): void {
    this.openSeq += 1;
    this.pause(true);
    this.teardownSurfaces();
    this.commands = [];
    this.cursor = 0;
    this.checkpoints = [];
    if (this.dialog.open) this.dialog.close();
    this.callbacks.onClose?.();
  }

  setSpeed(speed: ReplaySpeed): void {
    this.speed = speed;
    this.syncControlsUi();
  }

  play(): void {
    if (this.commands.length === 0) return;
    if (this.cursor >= this.commands.length) {
      void this.seekToCommand(0).then(() => {
        if (this.dialog.open) this.startPlaybackLoop();
      });
      return;
    }
    this.startPlaybackLoop();
  }

  private startPlaybackLoop(): void {
    this.playing = true;
    this.stepAccumMs = 0;
    this.lastTickMs = performance.now();
    this.syncControlsUi();
    this.scheduleNextTick();
  }

  pause(skipRender = false): void {
    const wasPlaying = this.playing;
    this.playing = false;
    this.stopAnimationLoop();
    if (wasPlaying && !skipRender && this.dialog.open) {
      this.renderFrame(null, false);
    }
    this.syncControlsUi();
  }

  togglePlayPause(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  async seekToCommand(index: number): Promise<void> {
    if (this.seekingInFlight) {
      this.pendingSeekIndex = index;
      return;
    }
    this.seekingInFlight = true;
    let nextTarget: number | null = index;
    try {
      while (nextTarget !== null) {
        const clamped = Math.max(0, Math.min(this.commands.length, Math.round(nextTarget)));
        this.pendingSeekIndex = null;
        await this.performSeek(clamped);
        nextTarget = this.pendingSeekIndex;
      }
    } finally {
      this.seekingInFlight = false;
    }
  }

  getProgress(): ReplayProgress {
    return { cursor: this.cursor, total: this.commands.length, playing: this.playing, speed: this.speed };
  }

  getAllocatedLayerCount(): number {
    return this.layers.length;
  }

  getCheckpointCount(): number {
    return this.checkpoints.length;
  }

  getBackingStoreBytes(): number {
    return this.registry.getTotalBytes() + this.wetPool.getBackingStoreBytes();
  }

  private async stepColoringCommand(pageId: string | null, seq: number): Promise<boolean> {
    await this.coloring.loadPage(pageId, this.registry);
    if (seq !== this.openSeq) return false;
    this.cursor += 1;
    this.maybeCaptureCheckpoint(this.cursor);
    return true;
  }

  private async performSeek(targetCursor: number): Promise<void> {
    const seq = this.openSeq;
    this.strokeAnimator.dispose();
    if (targetCursor === this.cursor) {
      this.renderFrame();
      this.syncControlsUi();
      return;
    }

    if (targetCursor < this.cursor) {
      const cp = this.findNearestCheckpoint(targetCursor);
      for (const ctx of this.layerCtxs) ctx.clearRect(0, 0, this.logicalWidth, this.logicalHeight);
      this.stickers.clearInstances();
      this.ripples.length = 0;
      resetLayerStylesOp(this.layerVisible, this.layerOpacity, this.layerBlendMode);

      if (cp) {
        this.activePaper = cp.paperId;
        for (let i = 0; i < 3; i++) {
          if (cp.layerVisible[i] !== undefined) this.layerVisible[i] = cp.layerVisible[i];
          if (cp.layerOpacity[i] !== undefined) this.layerOpacity[i] = cp.layerOpacity[i];
          if (cp.layerBlendMode[i] !== undefined) this.layerBlendMode[i] = cp.layerBlendMode[i];
        }
        if (this.coloring.getActivePageId() !== cp.coloringPageId) {
          await this.coloring.loadPage(cp.coloringPageId, this.registry);
          if (seq !== this.openSeq) return;
        }
        for (const layerCp of cp.layerCheckpoints) {
          const ctx = this.layerCtxs[layerCp.layerIndex];
          if (!ctx) continue;
          const imgData = ctx.createImageData(layerCp.width, layerCp.height);
          decompressRgba32Into(layerCp.rleBytes, new Uint32Array(imgData.data.buffer));
          ctx.putImageData(imgData, 0, 0);
        }
        this.stickers.setInstances(cp.stickerInstances);
        this.cursor = cp.commandCursor;
      } else {
        this.activePaper = this.initialPaperId;
        if (this.initialColoringPageId) {
          if (this.coloring.getActivePageId() !== this.initialColoringPageId) {
            await this.coloring.loadPage(this.initialColoringPageId, this.registry);
            if (seq !== this.openSeq) return;
          }
        } else {
          this.coloring.clear(this.registry);
        }
        this.cursor = 0;
      }
    }

    while (this.cursor < targetCursor) {
      if (seq !== this.openSeq) return;
      const cmd = this.commands[this.cursor];
      if (!cmd) break;
      if (cmd.kind === 'set_coloring') {
        if (!(await this.stepColoringCommand(cmd.pageId, seq))) return;
      } else {
        this.executeSyncCommand(cmd);
      }
    }

    this.renderFrame();
    this.syncControlsUi();
  }

  private executeSyncCommand(cmd: StudioCommand): void {
    executeStudioCommand(
      {
        registry: this.registry,
        wetPool: this.wetPool,
        coloring: this.coloring,
        stickers: this.stickers,
        customPatternTiles: this.customPatternTiles,
        getLogicalSize: () => ({ width: this.logicalWidth, height: this.logicalHeight }),
        getLayerCtx: (idx) => this.layerCtxs[idx],
        getAllLayerCtxs: () => this.layerCtxs,
        getInitialPaper: () => this.initialPaperId,
        getInitialColoringPageId: () => this.initialColoringPageId,
        setActivePaper: (paperId) => {
          this.activePaper = paperId;
        },
        setLayerStyle: (idx, style) =>
          applyLayerStyleToArrays(this.layerVisible, this.layerOpacity, this.layerBlendMode, idx, style),
        resetLayerStyles: () => resetLayerStylesOp(this.layerVisible, this.layerOpacity, this.layerBlendMode),
        clearSelectedSticker: () => undefined,
      },
      cmd
    );
    if (cmd.kind === 'fill' || cmd.kind === 'pattern_fill') {
      this.ripples.push({
        x: cmd.x,
        y: cmd.y,
        color: cmd.kind === 'fill' ? cmd.color : '#E86A33',
        startedAt: performance.now(),
        durationMs: 180,
      });
    }
    this.cursor += 1;
    this.maybeCaptureCheckpoint(this.cursor);
  }

  private maybeCaptureCheckpoint(commandCursor: number): void {
    if (commandCursor <= 0 || commandCursor % this.checkpointStride !== 0) return;
    if (this.checkpoints.length >= MAX_RLE_CHECKPOINTS) return;
    if (this.checkpoints.some((cp) => cp.commandCursor === commandCursor)) return;
    this.checkpoints.push(
      captureReplayCheckpointData({
        commandCursor,
        paperId: this.activePaper,
        coloring: this.coloring,
        stickers: this.stickers,
        layerCtxs: this.layerCtxs,
        logicalWidth: this.logicalWidth,
        logicalHeight: this.logicalHeight,
        layerVisible: this.layerVisible,
        layerOpacity: this.layerOpacity,
        layerBlendMode: this.layerBlendMode,
      })
    );
  }

  private findNearestCheckpoint(targetCursor: number): ReplayCheckpointData | null {
    return this.checkpoints.reduce<ReplayCheckpointData | null>(
      (best, cp) =>
        cp.commandCursor <= targetCursor && (!best || cp.commandCursor > best.commandCursor) ? cp : best,
      null
    );
  }

  private scheduleNextTick(): void {
    if (this.rafId !== null || !this.playing) return;
    this.rafId = requestAnimationFrame((now) => {
      this.rafId = null;
      void this.handleAnimationFrame(now);
    });
  }

  private stopAnimationLoop(): void {
    if (this.rafId === null) return;
    cancelAnimationFrame(this.rafId);
    this.rafId = null;
  }

  private async handleAnimationFrame(now: number): Promise<void> {
    if (!this.playing || !this.dialog.open) return;
    if (this.steppingAsync || this.seekingInFlight) {
      this.lastTickMs = now;
      this.scheduleNextTick();
      return;
    }

    const total = this.commands.length;
    if (total === 0 || this.cursor >= total) {
      this.pause();
      return;
    }

    const totalDurationMs = computeReplayDurationMs(total, this.speed);
    const intervalMs = Math.max(1, totalDurationMs / total);
    const dt = Math.min(100, Math.max(0, now - this.lastTickMs));
    this.lastTickMs = now;
    this.stepAccumMs += dt;

    const frameStartMs = performance.now();
    const seq = this.openSeq;
    let frameDirtyBounds: LogicalDirtyBounds | null = null;
    let allowDirtyClip = true;
    const mergeDirty = (next: LogicalDirtyBounds | null) => {
      if (!allowDirtyClip) return;
      if (!next) {
        allowDirtyClip = false;
        frameDirtyBounds = null;
        return;
      }
      frameDirtyBounds = frameDirtyBounds
        ? {
            minX: Math.min(frameDirtyBounds.minX, next.minX),
            minY: Math.min(frameDirtyBounds.minY, next.minY),
            maxX: Math.max(frameDirtyBounds.maxX, next.maxX),
            maxY: Math.max(frameDirtyBounds.maxY, next.maxY),
          }
        : next;
    };

    if (this.strokeAnimator.isActive()) {
      const res = this.strokeAnimator.advance(this.stepAccumMs);
      mergeDirty(res.dirtyBounds);
      this.stepAccumMs = 0;
      if (res.done) {
        this.cursor += 1;
        this.maybeCaptureCheckpoint(this.cursor);
        this.stepAccumMs += res.overflowMs;
      }
    }

    while (!this.strokeAnimator.isActive() && this.cursor < total && this.playing) {
      const nextCmd = this.commands[this.cursor];
      if (!nextCmd) break;
      if (nextCmd.kind === 'stroke' && nextCmd.points.length >= 2) {
        this.strokeAnimator.begin(
          nextCmd,
          {
            registry: this.registry,
            wetPool: this.wetPool,
            coloring: this.coloring,
            customPatternTiles: this.customPatternTiles,
            activeStrokes: this.liveActiveStrokes,
            layerCtxs: this.layerCtxs,
            logicalWidth: this.logicalWidth,
            logicalHeight: this.logicalHeight,
          },
          this.speed,
          total
        );
        if (this.strokeAnimator.isActive()) {
          const stepMs = Math.max(16, this.stepAccumMs);
          this.stepAccumMs = 0;
          const res = this.strokeAnimator.advance(stepMs);
          mergeDirty(res.dirtyBounds);
          if (res.done) {
            this.cursor += 1;
            this.maybeCaptureCheckpoint(this.cursor);
            this.stepAccumMs += res.overflowMs;
          }
          break;
        }
      }
      if (this.stepAccumMs < intervalMs) break;
      this.stepAccumMs -= intervalMs;
      mergeDirty(null);
      if (nextCmd.kind === 'set_coloring') {
        this.steppingAsync = true;
        let ok = false;
        try {
          ok = await this.stepColoringCommand(nextCmd.pageId, seq);
        } finally {
          this.steppingAsync = false;
        }
        if (!ok || !this.playing) break;
      } else {
        this.executeSyncCommand(nextCmd);
      }
      if (performance.now() - frameStartMs > 12) break;
    }

    if (seq !== this.openSeq) return;
    const finished = this.cursor >= total;
    if (finished) this.playing = false;
    this.renderFrame(finished ? null : frameDirtyBounds, !finished);
    this.syncControlsUi();

    if (finished) return;
    this.scheduleNextTick();
  }

  private renderFrame(dirtyRect: LogicalDirtyBounds | null = null, fastPreview = false): void {
    if (!dirtyRect) {
      this.replayCtx.clearRect(0, 0, this.displayWidth, this.displayHeight);
    }
    compositeDisplayFrame({
      ctx: this.replayCtx,
      logicalWidth: this.logicalWidth,
      logicalHeight: this.logicalHeight,
      outputWidth: this.displayWidth,
      outputHeight: this.displayHeight,
      activePaper: this.activePaper,
      zoom: 1,
      panX: 0,
      panY: 0,
      layers: this.layers,
      layerVisible: this.layerVisible,
      layerOpacity: this.layerOpacity,
      layerBlendMode: this.layerBlendMode,
      activeStrokes: this.liveActiveStrokes,
      wetPool: this.wetPool,
      previewClipTileCtx: this.previewClipTileCtx,
      previewClipTileCanvas: this.previewClipTileCanvas,
      getPreviewScratch: () => {
        const surf = ensureScratchSurface(
          this.registry,
          this.previewScratchCanvas && this.previewScratchCtx
            ? { canvas: this.previewScratchCanvas, ctx: this.previewScratchCtx }
            : null,
          this.logicalWidth,
          this.logicalHeight
        );
        if (!surf) return null;
        this.previewScratchCanvas = surf.canvas;
        this.previewScratchCtx = surf.ctx;
        return surf;
      },
      lineArtCanvas: this.coloring.getLineArtCanvas(),
      stickers: this.stickers,
      selectedStickerId: null,
      symmetryMode: 'none',
      ripples: this.ripples,
      dirtyLogicalRect: dirtyRect,
      fastPreview,
    });
  }

  private syncControlsUi(): void {
    this.scrubberEl.value = String(this.cursor);
    this.playPauseBtn.setAttribute('aria-label', this.playing ? 'Pause Movie Replay' : 'Play Movie Replay');
    this.playPauseBtn.setAttribute('aria-pressed', this.playing ? 'true' : 'false');
    const useEl = this.playPauseBtn.querySelector('use');
    if (useEl) useEl.setAttribute('href', this.playing ? '#icon-pause' : '#icon-play');
    for (const btn of this.speedBtns) {
      const active = Number(btn.dataset.replaySpeed) === this.speed;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  private teardownSurfaces(): void {
    this.strokeAnimator.dispose();
    this.coloring.clear(this.registry);
    this.stickers.dispose();
    for (const tile of this.customPatternTiles.values()) {
      tile.width = 0;
      tile.height = 0;
    }
    this.customPatternTiles.clear();
    this.wetPool.disposeAll();
    this.registry.releaseAllExcept(new Set());
    this.layers = [];
    this.layerCtxs = [];
    this.previewClipTileCanvas = null;
    this.previewClipTileCtx = null;
    this.previewScratchCanvas = null;
    this.previewScratchCtx = null;
    this.ripples.length = 0;
  }
}
