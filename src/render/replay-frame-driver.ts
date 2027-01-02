import type { ReplayTimelinePlan } from '../core/replay-timing';
import type {
  ColoringPlacementLayout,
  LayerBlendMode,
  PaperId,
  PatternAsset,
  RemapArtboardCommand,
  StudioCommand,
} from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import {
  applyReplayResizeOp,
  captureReplayCheckpointData,
  executeReplaySyncCommandOp,
  findNearestReplayCheckpointOp,
  MAX_RLE_CHECKPOINTS,
  mergeLogicalDirtyBounds,
  type ReplayCheckpointData,
  restoreReplayStateForSeekOp,
} from './replay-seek-ops';
import type { ReplayStrokeAnimator, ReplayStrokeAnimatorDeps } from './replay-stroke-animator';
import type { LogicalDirtyBounds, RippleEffect } from './stack-types';
import type { StickerLayerManager } from './sticker-layer';
import type { WetTilePool } from './wet-tile-pool';

export const REPLAY_MAX_DISPLAY_DIM = 1200;

export interface ReplayFrameDriverHost {
  readonly dialog: HTMLDialogElement;
  readonly card: HTMLElement;
  readonly replayCanvas: HTMLCanvasElement;
  readonly registry: CanvasSurfaceRegistry;
  readonly wetPool: WetTilePool;
  readonly coloring: ColoringLayerController;
  readonly stickers: StickerLayerManager;
  readonly customPatternTiles: Map<string, HTMLCanvasElement>;
  readonly customPatternAssets: Map<string, PatternAsset>;
  readonly strokeAnimator: ReplayStrokeAnimator;
  readonly ripples: RippleEffect[];
  readonly layers: HTMLCanvasElement[];
  readonly layerCtxs: CanvasRenderingContext2D[];
  readonly layerVisible: boolean[];
  readonly layerOpacity: number[];
  readonly layerBlendMode: LayerBlendMode[];
  readonly checkpoints: ReplayCheckpointData[];
  getCommands(): readonly StudioCommand[];
  getTimingPlan(): ReplayTimelinePlan;
  getCursor(): number;
  setCursor(cursor: number): void;
  isPlaying(): boolean;
  setPlaying(playing: boolean): void;
  getSpeed(): 1 | 2 | 4;
  getCheckpointStride(): number;
  getOpenSeq(): number;
  getSeekSeq(): number;
  bumpSeekSeq(): number;
  getLastTickMs(): number;
  setLastTickMs(ms: number): void;
  getStepAccumMs(): number;
  setStepAccumMs(ms: number): void;
  isSteppingAsync(): boolean;
  setSteppingAsync(val: boolean): void;
  isSeekingInFlight(): boolean;
  getInitialDims(): { width: number; height: number };
  getLogicalDims(): { width: number; height: number };
  setLogicalAndDisplayDims(lw: number, lh: number, dw: number, dh: number): void;
  clearPreviewScratch(): void;
  getInitialPaperId(): PaperId;
  getActivePaper(): PaperId;
  setActivePaper(p: PaperId): void;
  getInitialColoringPageId(): string | null;
  getInitialColoringLayout(): ColoringPlacementLayout | undefined;
  getAnimatorDeps(): ReplayStrokeAnimatorDeps;
  pause(skipRender?: boolean): void;
  scheduleNextTick(): void;
  renderFrame(dirtyRect?: LogicalDirtyBounds | null, fastPreview?: boolean): void;
  syncControlsUi(): void;
}

export function applyReplayResizeDriverOp(
  host: ReplayFrameDriverHost,
  width: number,
  height: number,
  remap?: RemapArtboardCommand,
  preservePixels = true
): void {
  host.clearPreviewScratch();
  const sized = applyReplayResizeOp({
    width,
    height,
    maxDisplayDim: REPLAY_MAX_DISPLAY_DIM,
    preservePixels,
    remap,
    registry: host.registry,
    coloring: host.coloring,
    stickers: host.stickers,
    layers: host.layers,
    layerCtxs: host.layerCtxs,
    replayCanvas: host.replayCanvas,
    card: host.card,
  });
  host.setLogicalAndDisplayDims(
    sized.logicalWidth,
    sized.logicalHeight,
    sized.displayWidth,
    sized.displayHeight
  );
}

export function maybeCaptureReplayCheckpointDriverOp(
  host: ReplayFrameDriverHost,
  commandCursor: number
): void {
  if (commandCursor <= 0 || commandCursor % host.getCheckpointStride() !== 0) return;
  if (host.checkpoints.length >= MAX_RLE_CHECKPOINTS) return;
  if (host.checkpoints.some((cp) => cp.commandCursor === commandCursor)) return;
  const dims = host.getLogicalDims();
  host.checkpoints.push(
    captureReplayCheckpointData({
      commandCursor,
      paperId: host.getActivePaper(),
      coloring: host.coloring,
      stickers: host.stickers,
      layerCtxs: host.layerCtxs,
      logicalWidth: dims.width,
      logicalHeight: dims.height,
      layerVisible: host.layerVisible,
      layerOpacity: host.layerOpacity,
      layerBlendMode: host.layerBlendMode,
    })
  );
}

export function executeReplaySyncCommandDriverOp(
  host: ReplayFrameDriverHost,
  cmd: StudioCommand,
  emitRipples = true
): void {
  executeReplaySyncCommandOp({
    cmd,
    emitRipples,
    ripples: host.ripples,
    registry: host.registry,
    wetPool: host.wetPool,
    coloring: host.coloring,
    stickers: host.stickers,
    customPatternTiles: host.customPatternTiles,
    customPatternAssets: host.customPatternAssets,
    layers: host.layers,
    layerCtxs: host.layerCtxs,
    layerVisible: host.layerVisible,
    layerOpacity: host.layerOpacity,
    layerBlendMode: host.layerBlendMode,
    getLogicalSize: () => host.getLogicalDims(),
    getInitialPaper: () => host.getInitialPaperId(),
    getInitialColoringPageId: () => host.getInitialColoringPageId(),
    setActivePaper: (paperId) => host.setActivePaper(paperId),
    remapArtboard: (remap) => applyReplayResizeDriverOp(host, remap.width, remap.height, remap, true),
  });
  const nextCursor = host.getCursor() + 1;
  host.setCursor(nextCursor);
  maybeCaptureReplayCheckpointDriverOp(host, nextCursor);
}

export async function stepReplayColoringCommandDriverOp(
  host: ReplayFrameDriverHost,
  pageId: string | null,
  seq: number,
  expectedSeekSeq = host.getSeekSeq()
): Promise<boolean> {
  const dims = host.getLogicalDims();
  try {
    await host.coloring.loadPage(pageId, host.registry, dims.width, dims.height);
  } catch {
    host.coloring.clear(host.registry);
  }
  if (seq !== host.getOpenSeq() || expectedSeekSeq !== host.getSeekSeq()) return false;
  const nextCursor = host.getCursor() + 1;
  host.setCursor(nextCursor);
  maybeCaptureReplayCheckpointDriverOp(host, nextCursor);
  return true;
}

export async function performReplaySeekDriverOp(
  host: ReplayFrameDriverHost,
  targetCursor: number
): Promise<void> {
  const seq = host.getOpenSeq();
  const mySeekSeq = host.bumpSeekSeq();
  const dirtyDry = host.strokeAnimator.hasDirtyDryLayer();
  host.strokeAnimator.dispose();
  if (!dirtyDry && targetCursor === host.getCursor()) {
    host.ripples.length = 0;
    host.renderFrame();
    host.syncControlsUi();
    return;
  }

  const nearestCp = findNearestReplayCheckpointOp(host.checkpoints, targetCursor);
  if (
    dirtyDry ||
    targetCursor < host.getCursor() ||
    (nearestCp !== null && nearestCp.commandCursor > host.getCursor())
  ) {
    const initDims = host.getInitialDims();
    const curDims = host.getLogicalDims();
    const restored = await restoreReplayStateForSeekOp({
      cp: nearestCp,
      initialWidth: initDims.width,
      initialHeight: initDims.height,
      initialPaperId: host.getInitialPaperId(),
      initialColoringPageId: host.getInitialColoringPageId(),
      initialColoringLayout: host.getInitialColoringLayout(),
      forceReloadColoring: host
        .getCommands()
        .some((c) => c.kind === 'remap_artboard' || c.kind === 'set_coloring'),
      logicalWidth: curDims.width,
      logicalHeight: curDims.height,
      applyResize: (w, h) => applyReplayResizeDriverOp(host, w, h, undefined, false),
      isStale: () => seq !== host.getOpenSeq() || mySeekSeq !== host.getSeekSeq(),
      layerCtxs: host.layerCtxs,
      layerVisible: host.layerVisible,
      layerOpacity: host.layerOpacity,
      layerBlendMode: host.layerBlendMode,
      stickers: host.stickers,
      coloring: host.coloring,
      registry: host.registry,
      ripples: host.ripples,
    });
    if (restored.aborted) return;
    if (restored.activePaper) host.setActivePaper(restored.activePaper);
    if (restored.cursor !== undefined) host.setCursor(restored.cursor);
  }

  const commands = host.getCommands();
  while (host.getCursor() < targetCursor) {
    if (seq !== host.getOpenSeq() || mySeekSeq !== host.getSeekSeq()) return;
    const cmd = commands[host.getCursor()];
    if (!cmd) break;
    if (cmd.kind === 'set_coloring') {
      if (!(await stepReplayColoringCommandDriverOp(host, cmd.pageId, seq, mySeekSeq))) return;
    } else {
      executeReplaySyncCommandDriverOp(host, cmd, false);
    }
  }

  if (seq !== host.getOpenSeq() || mySeekSeq !== host.getSeekSeq()) return;
  host.ripples.length = 0;
  host.renderFrame();
  host.syncControlsUi();
}

export async function driveReplayAnimationFrameOp(host: ReplayFrameDriverHost, now: number): Promise<void> {
  if (!host.isPlaying() || !host.dialog.open) return;
  if (host.isSteppingAsync() || host.isSeekingInFlight()) {
    host.setLastTickMs(now);
    host.scheduleNextTick();
    return;
  }

  const commands = host.getCommands();
  const total = commands.length;
  if (total === 0 || host.getCursor() >= total) {
    host.pause();
    return;
  }

  const speed = host.getSpeed();
  const timingPlan = host.getTimingPlan();
  const dt = Math.min(100, Math.max(0, now - host.getLastTickMs()));
  host.setLastTickMs(now);
  host.setStepAccumMs(host.getStepAccumMs() + dt);

  const frameStartMs = performance.now();
  const seq = host.getOpenSeq();
  let frameDirtyBounds: LogicalDirtyBounds | null = null;
  let allowDirtyClip = true;
  const mergeDirty = (next: LogicalDirtyBounds | null) => {
    if (!allowDirtyClip) return;
    if (!next) {
      allowDirtyClip = false;
      frameDirtyBounds = null;
      return;
    }
    frameDirtyBounds = mergeLogicalDirtyBounds(frameDirtyBounds, next);
  };

  if (host.strokeAnimator.isActive()) {
    const res = host.strokeAnimator.advance(host.getStepAccumMs());
    mergeDirty(res.dirtyBounds);
    host.setStepAccumMs(0);
    if (res.done) {
      const nextCursor = host.getCursor() + 1;
      host.setCursor(nextCursor);
      maybeCaptureReplayCheckpointDriverOp(host, nextCursor);
      host.setStepAccumMs(host.getStepAccumMs() + res.overflowMs);
    }
  }

  while (!host.strokeAnimator.isActive() && host.getCursor() < total && host.isPlaying()) {
    const curIdx = host.getCursor();
    const nextCmd = commands[curIdx];
    if (!nextCmd) break;
    const baseWaitMs = timingPlan.cmdDurationMsAt1x[curIdx] ?? 260;
    if (nextCmd.kind === 'stroke' && nextCmd.points.length >= 2) {
      host.strokeAnimator.begin(nextCmd, host.getAnimatorDeps(), speed, total, baseWaitMs);
      if (host.strokeAnimator.isActive()) {
        const stepMs = Math.max(16, host.getStepAccumMs());
        host.setStepAccumMs(0);
        const res = host.strokeAnimator.advance(stepMs);
        mergeDirty(res.dirtyBounds);
        if (res.done) {
          const nextCursor = host.getCursor() + 1;
          host.setCursor(nextCursor);
          maybeCaptureReplayCheckpointDriverOp(host, nextCursor);
          host.setStepAccumMs(host.getStepAccumMs() + res.overflowMs);
          if (host.getStepAccumMs() > 0 && performance.now() - frameStartMs <= 12) continue;
        }
        break;
      }
    }
    const stepWaitMs = baseWaitMs <= 0 ? 0 : baseWaitMs / Math.max(1, speed);
    if (stepWaitMs > 0 && host.getStepAccumMs() < stepWaitMs) break;
    if (stepWaitMs > 0) host.setStepAccumMs(host.getStepAccumMs() - stepWaitMs);
    mergeDirty(null);
    if (nextCmd.kind === 'set_coloring') {
      host.setSteppingAsync(true);
      const stepSeekSeq = host.getSeekSeq();
      let ok = false;
      try {
        ok = await stepReplayColoringCommandDriverOp(host, nextCmd.pageId, seq, stepSeekSeq);
      } finally {
        if (seq === host.getOpenSeq()) host.setSteppingAsync(false);
      }
      if (!ok || !host.isPlaying() || stepSeekSeq !== host.getSeekSeq()) break;
    } else {
      executeReplaySyncCommandDriverOp(host, nextCmd);
    }
    if (performance.now() - frameStartMs > 12) break;
  }

  if (seq !== host.getOpenSeq()) return;
  const finished = host.getCursor() >= total;
  if (finished) {
    host.setPlaying(false);
    host.ripples.length = 0;
  }
  host.renderFrame(finished ? null : frameDirtyBounds, !finished);
  host.syncControlsUi();

  if (finished) return;
  host.scheduleNextTick();
}
