import { ARTBOARD_LANDSCAPE, WET_TILE_SIZE } from '../core/constants';
import type {
  ColoringPlacementLayout,
  LayerBlendMode,
  PaperId,
  PatternAsset,
  StickerAsset,
  StoredArtworkReplay,
  StudioCommand,
} from '../core/types';
import { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { type ColoringCacheStore, ColoringLayerController } from './coloring-layer-controller';
import { disposeAllTransientRenderCaches, resetLayerStylesOp } from './layer-ops';
import {
  driveReplayAnimationFrameOp,
  performReplaySeekDriverOp,
  REPLAY_MAX_DISPLAY_DIM,
  type ReplayFrameDriverHost,
} from './replay-frame-driver';
import {
  applyReplayResizeOp,
  bindReplayViewportResizeListeners,
  MAX_RLE_CHECKPOINTS,
  type ReplayCheckpointData,
  renderReplayDisplayFrameOp,
  resolveReplayOpenConfigOp,
  syncReplayControlsUiOp,
  teardownReplaySurfacesOp,
  updateReplayDialogCanvasSizeOp,
} from './replay-seek-ops';
import { ReplayStrokeAnimator } from './replay-stroke-animator';
import { mountReplayDialogOp } from './replay-ui-builder';
import type { LogicalDirtyBounds, RippleEffect } from './stack-types';
import { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-dab-stepper';
import { trimWatercolorTailTilePool } from './watercolor-compositor';
import { WetTilePool } from './wet-tile-pool';

export type ReplaySpeed = 1 | 2 | 4;

export interface ReplayPlayerCallbacks {
  onClose?(): void;
  onTapFeedback(): void;
  getExternalBackingBytes?(): number;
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
  private callbacks: ReplayPlayerCallbacks;
  private dialog: HTMLDialogElement;
  private card: HTMLElement;
  private replayCanvas: HTMLCanvasElement;
  private replayCtx: CanvasRenderingContext2D;
  private playPauseBtn: HTMLButtonElement;
  private scrubberEl: HTMLInputElement;
  private speedBtns: HTMLButtonElement[] = [];

  private readonly registry = new CanvasSurfaceRegistry();
  private readonly wetPool = new WetTilePool(
    () =>
      this.registry.getOwnBytes() +
      this.stickers.getBackingStoreBytes() +
      (this.callbacks.getExternalBackingBytes?.() ?? 0),
    () => this.handleMemoryPressure()
  );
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
  private unbindResizeListeners: (() => void) | null = null;
  private readonly driverHost: ReplayFrameDriverHost;
  private onWindowResize = () => {
    if (!this.dialog.open) return;
    updateReplayDialogCanvasSizeOp(this.card, this.replayCanvas, this.logicalWidth, this.logicalHeight);
  };

  constructor(shell: HTMLElement, callbacks: ReplayPlayerCallbacks);
  constructor(callbacks: ReplayPlayerCallbacks);
  constructor(shellOrCallbacks: HTMLElement | ReplayPlayerCallbacks, maybeCallbacks?: ReplayPlayerCallbacks) {
    const { callbacks, mount } = mountReplayDialogOp({
      shellOrCallbacks,
      maybeCallbacks,
      onTogglePlayPause: () => this.togglePlayPause(),
      onSelectSpeed: (sp) => this.setSpeed(sp),
      onClose: () => this.close(),
      onScrub: (target) => {
        this.restartPlayToken += 1;
        this.pause();
        void this.seekToCommand(target);
      },
    });
    this.callbacks = callbacks;
    [this.dialog, this.card, this.replayCanvas, this.replayCtx] = [
      mount.dialog,
      mount.card,
      mount.canvas,
      mount.ctx,
    ];
    [this.playPauseBtn, this.scrubberEl, this.speedBtns] = [
      mount.playPauseBtn,
      mount.scrubberEl,
      mount.speedBtns,
    ];
    this.registry.setExternalBytesProvider(
      () =>
        this.wetPool.getBackingStoreBytes() +
        this.stickers.getBackingStoreBytes() +
        (this.callbacks.getExternalBackingBytes?.() ?? 0)
    );
    this.coloring.setHasActiveStrokes(() => this.liveActiveStrokes.size > 0);
    this.coloring.setOnCrispRefresh(() => {
      if (!this.playing && this.dialog.open) this.renderFrame();
    });
    this.driverHost = {
      dialog: this.dialog,
      card: this.card,
      replayCanvas: this.replayCanvas,
      registry: this.registry,
      wetPool: this.wetPool,
      coloring: this.coloring,
      stickers: this.stickers,
      customPatternTiles: this.customPatternTiles,
      customPatternAssets: this.customPatternAssets,
      strokeAnimator: this.strokeAnimator,
      ripples: this.ripples,
      layers: this.layers,
      layerCtxs: this.layerCtxs,
      layerVisible: this.layerVisible,
      layerOpacity: this.layerOpacity,
      layerBlendMode: this.layerBlendMode,
      checkpoints: this.checkpoints,
      getCommands: () => this.commands,
      getCursor: () => this.cursor,
      setCursor: (c) => (this.cursor = c),
      isPlaying: () => this.playing,
      setPlaying: (p) => (this.playing = p),
      getSpeed: () => this.speed,
      getCheckpointStride: () => this.checkpointStride,
      getOpenSeq: () => this.openSeq,
      getSeekSeq: () => this.seekSeq,
      bumpSeekSeq: () => ++this.seekSeq,
      getLastTickMs: () => this.lastTickMs,
      setLastTickMs: (ms) => (this.lastTickMs = ms),
      getStepAccumMs: () => this.stepAccumMs,
      setStepAccumMs: (ms) => (this.stepAccumMs = ms),
      isSteppingAsync: () => this.steppingAsync,
      setSteppingAsync: (v) => (this.steppingAsync = v),
      isSeekingInFlight: () => this.seekingInFlight,
      getInitialDims: () => ({ width: this.initialWidth, height: this.initialHeight }),
      getLogicalDims: () => ({ width: this.logicalWidth, height: this.logicalHeight }),
      setLogicalAndDisplayDims: (lw, lh, dw, dh) => {
        [this.logicalWidth, this.logicalHeight, this.displayWidth, this.displayHeight] = [lw, lh, dw, dh];
      },
      clearPreviewScratch: () => {
        this.previewScratchCanvas = null;
        this.previewScratchCtx = null;
      },
      getInitialPaperId: () => this.initialPaperId,
      getActivePaper: () => this.activePaper,
      setActivePaper: (p) => (this.activePaper = p),
      getInitialColoringPageId: () => this.initialColoringPageId,
      getInitialColoringLayout: () => this.initialColoringLayout,
      getAnimatorDeps: () => this.getAnimatorDeps(),
      pause: (skip) => this.pause(skip),
      scheduleNextTick: () => this.scheduleNextTick(),
      renderFrame: (rect, fast) => this.renderFrame(rect, fast),
      syncControlsUi: () => this.syncControlsUi(),
    };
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

    try {
      const cfg = resolveReplayOpenConfigOp({
        replay,
        meta,
        coloring: this.coloring,
        stickers: this.stickers,
        customPatternAssets: this.customPatternAssets,
      });
      this.initialWidth = cfg.initialWidth;
      this.initialHeight = cfg.initialHeight;
      [this.logicalWidth, this.logicalHeight] = [cfg.initialWidth, cfg.initialHeight];
      this.initialPaperId = cfg.initialPaperId;
      this.initialColoringPageId = cfg.initialColoringPageId;
      this.initialColoringLayout = cfg.initialColoringLayout;
      this.activePaper = this.initialPaperId;

      const sized = applyReplayResizeOp({
        width: this.logicalWidth,
        height: this.logicalHeight,
        maxDisplayDim: REPLAY_MAX_DISPLAY_DIM,
        preservePixels: false,
        layerCount: cfg.layerCount,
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
    } catch (err) {
      this.teardownSurfaces();
      throw err;
    }
    this.commands = [...replay.commands];
    this.cursor = 0;
    this.checkpoints.length = 0;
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
    if (!this.unbindResizeListeners) {
      this.unbindResizeListeners = bindReplayViewportResizeListeners(this.onWindowResize);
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
    this.pendingSeekIndex = null;
    this.seekingInFlight = false;
    this.steppingAsync = false;
    this.pause(true);
    this.teardownSurfaces();
    this.commands = [];
    this.cursor = 0;
    this.checkpoints.length = 0;
    if (this.unbindResizeListeners) {
      this.unbindResizeListeners();
      this.unbindResizeListeners = null;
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
      this.ripples.length = 0;
      this.renderFrame(null, false);
    }
    this.syncControlsUi();
  }

  togglePlayPause(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  async seekToCommand(index: number): Promise<void> {
    const seq = this.openSeq;
    if (this.seekingInFlight) {
      this.pendingSeekIndex = index;
      return;
    }
    this.seekingInFlight = true;
    let nextTarget: number | null = index;
    try {
      while (nextTarget !== null && seq === this.openSeq) {
        const clamped = Math.max(0, Math.min(this.commands.length, Math.round(nextTarget)));
        this.pendingSeekIndex = null;
        await performReplaySeekDriverOp(this.driverHost, clamped);
        if (seq !== this.openSeq) break;
        nextTarget = this.pendingSeekIndex;
      }
    } finally {
      if (seq === this.openSeq) this.seekingInFlight = false;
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
  getBackingStoreBytes = () =>
    this.registry.getOwnBytes() + this.wetPool.getBackingStoreBytes() + this.stickers.getBackingStoreBytes();

  private scheduleNextTick(): void {
    if (this.rafId !== null || !this.playing) return;
    this.rafId = requestAnimationFrame((now) => {
      this.rafId = null;
      void driveReplayAnimationFrameOp(this.driverHost, now);
    });
  }

  private stopAnimationLoop(): void {
    if (this.rafId === null) return;
    cancelAnimationFrame(this.rafId);
    this.rafId = null;
  }

  private getAnimatorDeps() {
    return {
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
    };
  }

  private renderFrame(dirtyRect: LogicalDirtyBounds | null = null, fastPreview = false): void {
    const out = renderReplayDisplayFrameOp({
      ...this.getAnimatorDeps(),
      ctx: this.replayCtx,
      displayWidth: this.displayWidth,
      displayHeight: this.displayHeight,
      activePaper: this.activePaper,
      layers: this.layers,
      layerOpacity: this.layerOpacity,
      layerBlendMode: this.layerBlendMode,
      previewClipTileCtx: this.previewClipTileCtx,
      previewClipTileCanvas: this.previewClipTileCanvas,
      scratchCanvas: this.previewScratchCanvas,
      scratchCtx: this.previewScratchCtx,
      lineArtCanvas: this.coloring.getLineArtCanvas(),
      lineArtVersion: this.coloring.getLineArtVersion(),
      onMemoryPressure: () => this.handleMemoryPressure(),
      stickers: this.stickers,
      ripples: this.ripples,
      dirtyLogicalRect: dirtyRect,
      fastPreview,
    });
    this.previewScratchCanvas = out.scratchCanvas;
    this.previewScratchCtx = out.scratchCtx;
  }

  private handleMemoryPressure(): void {
    this.coloring.evictUnpinnedRegionMasks(this.registry);
    if (this.liveActiveStrokes.size === 0) {
      disposeAllTransientRenderCaches(this.registry);
    } else {
      trimWatercolorTailTilePool();
    }
  }

  private syncControlsUi(): void {
    syncReplayControlsUiOp({
      scrubberEl: this.scrubberEl,
      playPauseBtn: this.playPauseBtn,
      speedBtns: this.speedBtns,
      cursor: this.cursor,
      playing: this.playing,
      speed: this.speed,
    });
  }

  private teardownSurfaces(): void {
    teardownReplaySurfacesOp({
      strokeAnimator: this.strokeAnimator,
      coloring: this.coloring,
      stickers: this.stickers,
      customPatternTiles: this.customPatternTiles,
      customPatternAssets: this.customPatternAssets,
      wetPool: this.wetPool,
      registry: this.registry,
      layers: this.layers,
      layerCtxs: this.layerCtxs,
      replayCanvas: this.replayCanvas,
      ripples: this.ripples,
    });
    this.previewClipTileCanvas = null;
    this.previewClipTileCtx = null;
    this.previewScratchCanvas = null;
    this.previewScratchCtx = null;
  }
}
