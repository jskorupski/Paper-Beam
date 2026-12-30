import { ARTBOARD_LANDSCAPE, MAX_PAINT_LAYERS_BY_TIER, WET_TILE_SIZE } from '../core/constants';
import type {
  ColoringPlacementLayout,
  LayerBlendMode,
  PaperId,
  PatternAsset,
  RemapArtboardCommand,
  StickerAsset,
  StoredArtworkReplay,
  StudioCommand,
} from '../core/types';
import { resetSmudgeCache } from './advanced-brushes';
import { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { type ColoringCacheStore, ColoringLayerController } from './coloring-layer-controller';
import { executeStudioCommand } from './command-runner';
import type { LogicalDirtyBounds, RippleEffect } from './display-compositor';
import { applyLayerStyleToArrays, reorderLayerOp, resetLayerStylesOp } from './layer-ops';
import {
  applyReplayResizeOp,
  captureReplayCheckpointData,
  computeReplayDurationMs,
  getReplayMaxLayerIndex,
  MAX_RLE_CHECKPOINTS,
  REPLAY_BASE_STEP_MS,
  REPLAY_MAX_DURATION_MS,
  REPLAY_MIN_DURATION_MS,
  type ReplayCheckpointData,
  ReplayStrokeAnimator,
  renderReplayDisplayFrameOp,
  restoreReplayStateForSeekOp,
  updateReplayDialogCanvasSizeOp,
} from './replay-stroke-animator';
import { buildReplayDialogUi } from './replay-ui-builder';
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

const REPLAY_MAX_DISPLAY_DIM = 1200;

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
  coloringLayout?: ColoringPlacementLayout;
  initialWidth?: number;
  initialHeight?: number;
  initialPaperId?: PaperId;
  initialColoringSheetId?: string | null;
  initialColoringLayout?: ColoringPlacementLayout;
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
  private readonly customPatternAssets = new Map<string, PatternAsset>();
  private readonly liveActiveStrokes = new Map<number, ActiveStrokeState>();
  private readonly strokeAnimator = new ReplayStrokeAnimator();
  private readonly ripples: RippleEffect[] = [];

  private readonly layers: HTMLCanvasElement[] = [];
  private readonly layerCtxs: CanvasRenderingContext2D[] = [];
  private readonly layerVisible: boolean[] = [true, true, true];
  private readonly layerOpacity: number[] = [1, 1, 1];
  private readonly layerBlendMode: LayerBlendMode[] = ['normal', 'normal', 'normal'];
  private previewClipTileCanvas: HTMLCanvasElement | null = null;
  private previewClipTileCtx: CanvasRenderingContext2D | null = null;
  private previewScratchCanvas: HTMLCanvasElement | null = null;
  private previewScratchCtx: CanvasRenderingContext2D | null = null;

  private initialWidth: number = ARTBOARD_LANDSCAPE.width;
  private initialHeight: number = ARTBOARD_LANDSCAPE.height;
  private logicalWidth: number = ARTBOARD_LANDSCAPE.width;
  private logicalHeight: number = ARTBOARD_LANDSCAPE.height;
  private displayWidth = 800;
  private displayHeight = 600;
  private initialPaperId: PaperId = 'warm_ivory';
  private activePaper: PaperId = 'warm_ivory';
  private initialColoringPageId: string | null = null;
  private initialColoringLayout: ColoringPlacementLayout | undefined = undefined;

  private commands: StudioCommand[] = [];
  private cursor = 0;
  private playing = false;
  private speed: ReplaySpeed = 1;
  private checkpoints: ReplayCheckpointData[] = [];
  private checkpointStride = 1;

  private openSeq = 0;
  private seekSeq = 0;
  private restartPlayToken = 0;
  private rafId: number | null = null;
  private lastTickMs = 0;
  private stepAccumMs = 0;
  private steppingAsync = false;
  private seekingInFlight = false;
  private pendingSeekIndex: number | null = null;
  private resizeListenerBound = false;
  private onWindowResize = () => {
    if (!this.dialog.open) return;
    updateReplayDialogCanvasSizeOp(this.card, this.replayCanvas, this.logicalWidth, this.logicalHeight);
  };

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
    if (!(dlg instanceof HTMLDialogElement) || !card) throw new Error('Missing replay dialog DOM elements');
    this.dialog = dlg;
    this.card = card;
    const ui = buildReplayDialogUi({
      card: this.card,
      shell: this.shell,
      onTapFeedback: () => this.callbacks.onTapFeedback(),
      onTogglePlayPause: () => this.togglePlayPause(),
      onSelectSpeed: (sp) => this.setSpeed(sp),
      onClose: () => this.close(),
      onScrub: (target) => {
        this.restartPlayToken += 1;
        this.pause();
        void this.seekToCommand(target);
      },
    });
    this.replayCanvas = ui.canvas;
    const ctx = this.replayCanvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Failed to acquire 2D context on #replay-canvas');
    [this.replayCtx, this.playPauseBtn, this.scrubberEl, this.speedBtns] = [
      ctx,
      ui.playPauseBtn,
      ui.scrubberEl,
      ui.speedBtns,
    ];
    this.dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.callbacks.onTapFeedback();
      this.close();
    });
  }

  setColoringCacheStore(store: ColoringCacheStore | null): void {
    this.coloring.setCacheStore(store);
  }

  async open(
    replay: StoredArtworkReplay,
    meta: ReplayArtworkMeta,
    options?: ReplayOpenOptions
  ): Promise<void> {
    this.openSeq += 1;
    this.seekSeq += 1;
    this.restartPlayToken += 1;
    const seq = this.openSeq;

    this.stopAnimationLoop();
    this.teardownSurfaces();

    const hasRemap = replay.commands.some((cmd) => cmd.kind === 'remap_artboard');
    this.initialWidth =
      meta.initialWidth && meta.initialWidth > 0
        ? meta.initialWidth
        : meta.width && meta.width > 0
          ? meta.width
          : ARTBOARD_LANDSCAPE.width;
    this.initialHeight =
      meta.initialHeight && meta.initialHeight > 0
        ? meta.initialHeight
        : meta.height && meta.height > 0
          ? meta.height
          : ARTBOARD_LANDSCAPE.height;
    [this.logicalWidth, this.logicalHeight] = [this.initialWidth, this.initialHeight];

    const maxLayerInCmds = getReplayMaxLayerIndex(replay.commands);
    const layerCount = Math.min(
      MAX_PAINT_LAYERS_BY_TIER.studio,
      Math.max(1, meta.layerCount ?? 1, maxLayerInCmds + 1)
    );

    const sized = applyReplayResizeOp({
      width: this.logicalWidth,
      height: this.logicalHeight,
      maxDisplayDim: REPLAY_MAX_DISPLAY_DIM,
      preservePixels: false,
      layerCount,
      registry: this.registry,
      coloring: this.coloring,
      stickers: this.stickers,
      layers: this.layers,
      layerCtxs: this.layerCtxs,
      replayCanvas: this.replayCanvas,
      card: this.card,
    });
    this.displayWidth = sized.displayWidth;
    this.displayHeight = sized.displayHeight;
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
      for (const pat of meta.customPatterns) {
        this.customPatternAssets.set(pat.id, pat);
      }
    }
    resetSmudgeCache();

    const hasSetPaper = replay.commands.some((cmd) => cmd.kind === 'set_paper');
    const hasSetColoring = replay.commands.some((cmd) => cmd.kind === 'set_coloring');
    this.initialPaperId =
      meta.initialPaperId ?? (hasSetPaper ? 'warm_ivory' : (meta.paperId ?? 'warm_ivory'));
    this.initialColoringPageId =
      meta.initialColoringSheetId !== undefined
        ? meta.initialColoringSheetId
        : hasSetColoring
          ? null
          : (meta.coloringSheetId ?? null);
    this.initialColoringLayout = meta.initialColoringLayout ?? (hasRemap ? undefined : meta.coloringLayout);
    this.activePaper = this.initialPaperId;
    if (this.initialColoringPageId) {
      await this.coloring.loadPage(
        this.initialColoringPageId,
        this.registry,
        this.logicalWidth,
        this.logicalHeight,
        this.initialColoringLayout
      );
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
    if (!this.resizeListenerBound) {
      window.addEventListener('resize', this.onWindowResize, { passive: true });
      this.resizeListenerBound = true;
    }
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
    this.seekSeq += 1;
    this.restartPlayToken += 1;
    this.pause(true);
    this.teardownSurfaces();
    this.commands = [];
    this.cursor = 0;
    this.checkpoints = [];
    if (this.resizeListenerBound) {
      window.removeEventListener('resize', this.onWindowResize);
      this.resizeListenerBound = false;
    }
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
      const token = ++this.restartPlayToken;
      const seq = this.openSeq;
      void this.seekToCommand(0).then(() => {
        if (token === this.restartPlayToken && seq === this.openSeq && this.dialog.open) {
          this.startPlaybackLoop();
        }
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
    this.restartPlayToken += 1;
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

  getProgress = (): ReplayProgress => ({
    cursor: this.cursor,
    total: this.commands.length,
    playing: this.playing,
    speed: this.speed,
  });
  getAllocatedLayerCount = () => this.layers.length;
  getCheckpointCount = () => this.checkpoints.length;
  getBackingStoreBytes = () => this.registry.getTotalBytes() + this.wetPool.getBackingStoreBytes();

  private async stepColoringCommand(
    pageId: string | null,
    seq: number,
    expectedSeekSeq = this.seekSeq
  ): Promise<boolean> {
    await this.coloring.loadPage(pageId, this.registry, this.logicalWidth, this.logicalHeight);
    if (seq !== this.openSeq || expectedSeekSeq !== this.seekSeq) return false;
    this.cursor += 1;
    this.maybeCaptureCheckpoint(this.cursor);
    return true;
  }

  private async performSeek(targetCursor: number): Promise<void> {
    const seq = this.openSeq;
    const mySeekSeq = ++this.seekSeq;
    const dirtyDry = this.strokeAnimator.hasDirtyDryLayer();
    this.strokeAnimator.dispose();
    if (!dirtyDry && targetCursor === this.cursor) {
      this.renderFrame();
      this.syncControlsUi();
      return;
    }

    if (dirtyDry || targetCursor < this.cursor) {
      const restored = await restoreReplayStateForSeekOp({
        cp: this.findNearestCheckpoint(targetCursor),
        initialWidth: this.initialWidth,
        initialHeight: this.initialHeight,
        initialPaperId: this.initialPaperId,
        initialColoringPageId: this.initialColoringPageId,
        initialColoringLayout: this.initialColoringLayout,
        forceReloadColoring: this.commands.some(
          (c) => c.kind === 'remap_artboard' || c.kind === 'set_coloring'
        ),
        logicalWidth: this.logicalWidth,
        logicalHeight: this.logicalHeight,
        applyResize: (w, h) => this.applyReplayResize(w, h, undefined, false),
        isStale: () => seq !== this.openSeq || mySeekSeq !== this.seekSeq,
        layerCtxs: this.layerCtxs,
        layerVisible: this.layerVisible,
        layerOpacity: this.layerOpacity,
        layerBlendMode: this.layerBlendMode,
        stickers: this.stickers,
        coloring: this.coloring,
        registry: this.registry,
        ripples: this.ripples,
      });
      if (restored.aborted) return;
      if (restored.activePaper) this.activePaper = restored.activePaper;
      if (restored.cursor !== undefined) this.cursor = restored.cursor;
    }

    while (this.cursor < targetCursor) {
      if (seq !== this.openSeq || mySeekSeq !== this.seekSeq) return;
      const cmd = this.commands[this.cursor];
      if (!cmd) break;
      if (cmd.kind === 'set_coloring') {
        if (!(await this.stepColoringCommand(cmd.pageId, seq, mySeekSeq))) return;
      } else {
        this.executeSyncCommand(cmd);
      }
    }

    if (seq !== this.openSeq || mySeekSeq !== this.seekSeq) return;
    this.renderFrame();
    this.syncControlsUi();
  }

  private applyReplayResize(
    width: number,
    height: number,
    remap?: RemapArtboardCommand,
    preservePixels = true
  ): void {
    this.previewScratchCanvas = null;
    this.previewScratchCtx = null;
    const sized = applyReplayResizeOp({
      width,
      height,
      maxDisplayDim: REPLAY_MAX_DISPLAY_DIM,
      preservePixels,
      remap,
      registry: this.registry,
      coloring: this.coloring,
      stickers: this.stickers,
      layers: this.layers,
      layerCtxs: this.layerCtxs,
      replayCanvas: this.replayCanvas,
      card: this.card,
    });
    this.logicalWidth = sized.logicalWidth;
    this.logicalHeight = sized.logicalHeight;
    this.displayWidth = sized.displayWidth;
    this.displayHeight = sized.displayHeight;
  }

  private executeSyncCommand(cmd: StudioCommand): void {
    executeStudioCommand(
      {
        registry: this.registry,
        wetPool: this.wetPool,
        coloring: this.coloring,
        stickers: this.stickers,
        customPatternTiles: this.customPatternTiles,
        customPatternAssets: this.customPatternAssets,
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
        reorderLayer: (fromIndex, toIndex) =>
          reorderLayerOp(
            this.layers,
            this.layerCtxs,
            this.layerVisible,
            0,
            fromIndex,
            toIndex,
            this.layers.length,
            this.layerOpacity,
            this.layerBlendMode,
            this.registry
          ),
        remapArtboard: (remap) => this.applyReplayResize(remap.width, remap.height, remap, true),
        clearSelectedSticker: () => undefined,
        getLayerVisibility: () => this.layerVisible,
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
            customPatternAssets: this.customPatternAssets,
            activeStrokes: this.liveActiveStrokes,
            layerCtxs: this.layerCtxs,
            layerVisible: this.layerVisible,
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
            if (this.stepAccumMs > 0 && performance.now() - frameStartMs <= 12) continue;
          }
          break;
        }
      }
      const stepWaitMs = Math.min(intervalMs, 420 / Math.max(1, this.speed));
      if (this.stepAccumMs < stepWaitMs) break;
      this.stepAccumMs -= stepWaitMs;
      mergeDirty(null);
      if (nextCmd.kind === 'set_coloring') {
        this.steppingAsync = true;
        const stepSeekSeq = this.seekSeq;
        let ok = false;
        try {
          ok = await this.stepColoringCommand(nextCmd.pageId, seq, stepSeekSeq);
        } finally {
          this.steppingAsync = false;
        }
        if (!ok || !this.playing || stepSeekSeq !== this.seekSeq) break;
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
    const out = renderReplayDisplayFrameOp({
      ctx: this.replayCtx,
      logicalWidth: this.logicalWidth,
      logicalHeight: this.logicalHeight,
      displayWidth: this.displayWidth,
      displayHeight: this.displayHeight,
      activePaper: this.activePaper,
      layers: this.layers,
      layerVisible: this.layerVisible,
      layerOpacity: this.layerOpacity,
      layerBlendMode: this.layerBlendMode,
      activeStrokes: this.liveActiveStrokes,
      wetPool: this.wetPool,
      previewClipTileCtx: this.previewClipTileCtx,
      previewClipTileCanvas: this.previewClipTileCanvas,
      registry: this.registry,
      scratchCanvas: this.previewScratchCanvas,
      scratchCtx: this.previewScratchCtx,
      lineArtCanvas: this.coloring.getLineArtCanvas(),
      stickers: this.stickers,
      ripples: this.ripples,
      dirtyLogicalRect: dirtyRect,
      fastPreview,
    });
    this.previewScratchCanvas = out.scratchCanvas;
    this.previewScratchCtx = out.scratchCtx;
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
    resetSmudgeCache();
    this.coloring.dispose(this.registry);
    this.stickers.dispose();
    this.stickers.clearCustomAssets();
    for (const tile of this.customPatternTiles.values()) {
      tile.width = 0;
      tile.height = 0;
    }
    this.customPatternTiles.clear();
    this.customPatternAssets.clear();
    this.wetPool.disposeAll();
    this.registry.releaseAllExcept(new Set());
    this.layers.length = 0;
    this.layerCtxs.length = 0;
    this.previewClipTileCanvas = null;
    this.previewClipTileCtx = null;
    this.previewScratchCanvas = null;
    this.previewScratchCtx = null;
    this.replayCanvas.width = 0;
    this.replayCanvas.height = 0;
    this.ripples.length = 0;
  }
}
