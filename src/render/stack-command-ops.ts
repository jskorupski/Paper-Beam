import type { CommandHistory } from '../core/command-log';
import { MAX_PAINT_LAYERS_BY_TIER } from '../core/constants';
import type {
  BrushEdgeMode,
  BrushToolId,
  FillCommand,
  FoldCutOp,
  FoldMode,
  PatternAsset,
  PatternFillCommand,
  PlaceStickerCommand,
  QuantizedPoint,
  RainbowSubMode,
  ShapeCommand,
  ShapeKind,
  ShapeStyleMode,
  StampCutoutCommand,
  StickerFinish,
  StudioCommand,
  StudioTier,
  SymmetryMode,
} from '../core/types';
import { nextSmudgeRunId } from './advanced-brushes';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import {
  getReplayMaxLayer,
  placeStickerOp,
  resolvePatternTileCanvas,
  restoreCommandsWithCheckpoint,
  runReplaySequence,
} from './command-runner';
import type { RippleEffect } from './display-compositor';
import {
  type captureLayerCheckpointData,
  executeBucketFillOp,
  executeFoldCutoutOp,
  executeShapeOp,
  loadColoringPageOp,
} from './layer-ops';
import {
  type ActiveStrokeUndoSession,
  releaseDryBackupSurfaces,
  restoreDryStrokeFromBackupTiles,
} from './stack-tile-ops';
import type { StickerLayerManager } from './sticker-layer';
import {
  type ActiveStrokeState,
  advanceActiveStrokeSegments,
  buildStrokeCommandFromActive,
  commitActiveStrokeWetTiles,
  createActiveStrokeState,
  resolvePendingNoSpillStrokeLock,
  stampActiveStrokeDab,
} from './stroke-executor';
import { restoreCompressedUndoTiles } from './tile-undo';
import type { WetTilePool } from './wet-tile-pool';

export interface StackCommandOpsHost {
  registry: CanvasSurfaceRegistry;
  wetPool: WetTilePool;
  history: CommandHistory;
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  customPatternTiles: Map<string, HTMLCanvasElement>;
  customPatternAssets?: Map<string, PatternAsset>;
  layers: HTMLCanvasElement[];
  layerCtxs: CanvasRenderingContext2D[];
  activeStrokes: Map<number, ActiveStrokeState>;
  ripples: RippleEffect[];
  activeLayerIndex: number;
  activePatternId: string | null;
  baseSeed: number;
  logicalWidth: number;
  logicalHeight: number;
  symmetryMode: SymmetryMode;
  currentTier: StudioTier;
  layerVisible?: readonly boolean[];
  layerHasPixels?: boolean[];
  readonly captureCheckpoint?: (layerIndex: number) => ReturnType<typeof captureLayerCheckpointData>;
  executeCommand: (cmd: StudioCommand) => void;
}

/** Executes solid/glitter or pattern flood-fill on the active layer and triggers ripple feedback. */
export function stackBucketFillOp(
  h: StackCommandOpsHost,
  x: number,
  y: number,
  color: string,
  tier: StudioTier,
  glitter: boolean,
  forcedPatternId?: string | null,
  onBeforeCommit?: () => void
): FillCommand | PatternFillCommand | null {
  return executeBucketFillOp({
    x,
    y,
    color,
    tier,
    glitter,
    patternId: forcedPatternId === undefined ? h.activePatternId : forcedPatternId,
    activeLayerIndex: h.activeLayerIndex,
    baseSeed: h.baseSeed,
    logicalWidth: h.logicalWidth,
    logicalHeight: h.logicalHeight,
    layerCtx: h.layerCtxs[h.activeLayerIndex],
    registry: h.registry,
    layerIsBlank: h.layerHasPixels ? !h.layerHasPixels[h.activeLayerIndex] : undefined,
    history: h.history,
    coloring: h.coloring,
    ripples: h.ripples,
    onBeforeCommit,
    resolvePatternTile: (id) => resolvePatternTileCanvas(id, h.customPatternTiles, h.customPatternAssets),
    captureCheckpoint: h.captureCheckpoint
      ? () => h.captureCheckpoint?.(h.activeLayerIndex) ?? null
      : undefined,
  });
}

/** Stamps a geometric shape or scene stamp onto the active L1 layer. */
export function stackPlaceShapeOp(
  h: StackCommandOpsHost,
  shapeKind: ShapeKind,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  color: string,
  styleMode: ShapeStyleMode,
  strokeWidth: number,
  tier: StudioTier,
  stampPath?: string,
  rotationRad?: number,
  opacity?: number,
  symmetry?: SymmetryMode,
  symmetryArcDist?: number
): ShapeCommand {
  const effectiveSym = symmetry && symmetry !== 'none' ? symmetry : undefined;
  return executeShapeOp({
    shapeKind,
    cx,
    cy,
    rx,
    ry,
    color,
    styleMode,
    strokeWidth,
    tier,
    stampPath,
    rotationRad,
    opacity,
    symmetry: effectiveSym,
    symmetryCenter: effectiveSym
      ? { x: Math.round(h.logicalWidth * 0.5), y: Math.round(h.logicalHeight * 0.5) }
      : undefined,
    symmetryArcDist: effectiveSym ? symmetryArcDist : undefined,
    activeLayerIndex: h.activeLayerIndex,
    history: h.history,
    executeCommand: h.executeCommand,
    captureCheckpoint: h.captureCheckpoint
      ? () => h.captureCheckpoint?.(h.activeLayerIndex) ?? null
      : undefined,
  });
}

/** Stamps a folded paper cutout bitmap onto the active L1 layer. */
export function stackStampCutoutOp(
  h: StackCommandOpsHost,
  foldMode: FoldMode,
  paperColor: string,
  cuts: readonly FoldCutOp[],
  tier: StudioTier,
  sizePx?: number
): StampCutoutCommand {
  return executeFoldCutoutOp({
    foldMode,
    paperColor,
    cuts,
    tier,
    sizePx,
    activeLayerIndex: h.activeLayerIndex,
    logicalWidth: h.logicalWidth,
    logicalHeight: h.logicalHeight,
    history: h.history,
    executeCommand: h.executeCommand,
    captureCheckpoint: h.captureCheckpoint
      ? () => h.captureCheckpoint?.(h.activeLayerIndex) ?? null
      : undefined,
  });
}

/**
 * Promotes any concurrent in-flight dry stroke on `layerIndex` into `WetTilePool` so multi-finger
 * strokes remain fully isolated for independent cancel/undo without ghost ink or peer wipeout.
 */
export function promoteConcurrentDryPeersOp(params: {
  activeStrokes: Map<number, ActiveStrokeState>;
  activeStrokeUndo: Map<number, ActiveStrokeUndoSession>;
  layerCtxs: readonly CanvasRenderingContext2D[];
  layerHasPixels: boolean[];
  registry: CanvasSurfaceRegistry;
  wetPool: WetTilePool;
  layerIndex: number;
  width: number;
  height: number;
}): boolean {
  let hasConcurrent = false;
  const { activeStrokes, activeStrokeUndo, layerCtxs, layerHasPixels, registry, wetPool, width, height } =
    params;
  for (const [peerId, peer] of activeStrokes.entries()) {
    if (peer.layerIndex !== params.layerIndex && !peer.eraseAllLayers) continue;
    hasConcurrent = true;
    if (peer.isWet) continue;
    const peerUndo = activeStrokeUndo.get(peerId);
    if (peerUndo?.dryTouchedCoordsByKey) {
      restoreDryStrokeFromBackupTiles({
        session: peerUndo,
        layerCtxs,
        logicalWidth: width,
        logicalHeight: height,
      });
    } else if (peerUndo && peerUndo.beforeTilesByKey.size > 0) {
      restoreCompressedUndoTiles(Array.from(peerUndo.beforeTilesByKey.values()), layerCtxs, width, height);
    }
    if (peerUndo?.layerWasBlankAtStart?.[peer.layerIndex]) {
      layerHasPixels[peer.layerIndex] = false;
    }
    releaseDryBackupSurfaces(peerUndo, registry);
    if (peerUndo) {
      peerUndo.dryTouchedCoordsByKey = undefined;
      peerUndo.dryBackupLayers = undefined;
      peerUndo.beforeTilesByKey.clear();
    }
    peer.isWet = true;
    if (peer.tool === 'smudge') peer.smudgeRunId = nextSmudgeRunId();
    wetPool.beginStroke(peerId);
    const pt0 = peer.points[0];
    peer.committedSegIdx = 0;
    peer.carry = 0;
    peer.arcDist = 0;
    peer.dabIndex = 0;
    peer.prevCopies?.clear();
    if (pt0) {
      peer.prevX = pt0.x;
      peer.prevY = pt0.y;
      const layerCtx = layerCtxs[peer.layerIndex];
      stampActiveStrokeDab(
        peer,
        { x: pt0.x, y: pt0.y, p: pt0.p, t: pt0.t, a: pt0.a, arcDist: 0, velocityPxPerMs: 0 },
        layerCtx,
        wetPool,
        width,
        height
      );
      if (peer.points.length > 1) {
        advanceActiveStrokeSegments(peer, false, layerCtx, wetPool, width, height);
      }
    }
  }
  return hasConcurrent;
}

/** Starts a multi-finger-safe stroke (`pointerId`) with deterministic per-slot PRNG seeding. */
export function stackBeginStrokeOp(
  h: StackCommandOpsHost,
  pointerId: number,
  slotIndex: number,
  tool: BrushToolId,
  subMode: RainbowSubMode,
  color: string,
  sizePx: number,
  opacity: number,
  pt: QuantizedPoint,
  brushEdge?: BrushEdgeMode,
  forceWet = false
): void {
  const seed = (h.baseSeed ^ ((h.history.getCursor() + 1) * 7919) ^ (slotIndex * 104729)) >>> 0;
  const patId = tool === 'pattern_brush' ? (h.activePatternId ?? 'pat-polka') : undefined;
  const patTile = patId ? resolvePatternTileCanvas(patId, h.customPatternTiles, h.customPatternAssets) : null;
  createActiveStrokeState({
    pointerId,
    slotIndex,
    layerIndex: h.activeLayerIndex,
    tool,
    subMode,
    color,
    patternId: patId,
    patternTile: patTile,
    sizePx,
    opacity,
    brushEdge,
    seed,
    symmetry: h.symmetryMode,
    logicalWidth: h.logicalWidth,
    logicalHeight: h.logicalHeight,
    pt,
    eraseAllLayers: tool === 'eraser' && h.currentTier === 'play',
    forceWet,
    activeStrokes: h.activeStrokes,
    coloring: h.coloring,
    registry: h.registry,
    wetPool: h.wetPool,
    layerCtx: h.layerCtxs[h.activeLayerIndex],
  });
}

/** Appends quantized points and advances spline interpolation onto active tiles/layers. */
export function stackExtendStrokeOp(
  h: StackCommandOpsHost,
  pointerId: number,
  newPoints: readonly QuantizedPoint[]
): boolean {
  const stroke = h.activeStrokes.get(pointerId);
  if (!stroke || newPoints.length === 0) return false;
  let appended = false;
  for (const pt of newPoints) {
    if (stroke.pendingNoSpillLock) {
      if (
        resolvePendingNoSpillStrokeLock({
          stroke,
          pt,
          activeStrokes: h.activeStrokes,
          coloring: h.coloring,
          registry: h.registry,
          wetPool: h.wetPool,
          layerCtx: h.layerCtxs[stroke.layerIndex],
          logicalWidth: h.logicalWidth,
          logicalHeight: h.logicalHeight,
        })
      ) {
        appended = true;
      }
      continue;
    }
    const prev = stroke.points[stroke.points.length - 1];
    if (prev && prev.x === pt.x && prev.y === pt.y) continue;
    stroke.points.push(pt);
    appended = true;
  }
  if (!appended || stroke.pendingNoSpillLock) return appended;
  advanceActiveStrokeSegments(
    stroke,
    false,
    h.layerCtxs[stroke.layerIndex],
    h.wetPool,
    h.logicalWidth,
    h.logicalHeight
  );
  return true;
}

/** Flushes final spline lookahead, commits wet tiles, and pushes the serialized `StrokeCommand`. */
export function stackEndStrokeOp(
  h: StackCommandOpsHost,
  pointerId: number,
  tier: StudioTier,
  beforeWetCommit?: (stroke: ActiveStrokeState) => void
): StudioCommand | null {
  const stroke = h.activeStrokes.get(pointerId);
  if (!stroke) return null;
  if (stroke.pendingNoSpillLock) {
    h.activeStrokes.delete(pointerId);
    if (stroke.isWet) h.wetPool.rollbackStroke(pointerId);
    return null;
  }
  advanceActiveStrokeSegments(
    stroke,
    true,
    h.layerCtxs[stroke.layerIndex],
    h.wetPool,
    h.logicalWidth,
    h.logicalHeight
  );
  h.activeStrokes.delete(pointerId);
  beforeWetCommit?.(stroke);
  commitActiveStrokeWetTiles({
    stroke,
    pointerId,
    layerCtxs: h.layerCtxs,
    layerVisible: h.layerVisible,
    wetPool: h.wetPool,
  });
  const cmd = buildStrokeCommandFromActive(h.history.allocateCommandId(), stroke);
  if (stroke.clipMask?.surfaceId) {
    h.coloring.releaseUnionClipMask(stroke.clipMask.surfaceId, h.registry);
  }
  h.history.pushCommand(
    cmd,
    tier,
    h.captureCheckpoint ? () => h.captureCheckpoint?.(stroke.layerIndex) ?? null : undefined
  );
  return cmd;
}

/** Clears only the currently selected layer without touching stickers. */
export function stackClearActiveLayerOp(h: StackCommandOpsHost, tier: StudioTier): StudioCommand {
  h.layerCtxs[h.activeLayerIndex]?.clearRect(0, 0, h.logicalWidth, h.logicalHeight);
  const cmd: StudioCommand = {
    kind: 'clear_layer',
    id: h.history.allocateCommandId(),
    layerIndex: h.activeLayerIndex,
    clearStickers: false,
  };
  h.history.pushCommand(cmd, tier, () => null);
  return cmd;
}

/** Clears all paint layers and L3 stickers (used when resetting a blank sheet). */
export function stackClearAllOp(h: StackCommandOpsHost, tier: StudioTier): StudioCommand[] {
  for (let i = 0; i < h.layers.length; i++) {
    h.layerCtxs[i]?.clearRect(0, 0, h.logicalWidth, h.logicalHeight);
  }
  h.stickers.clearInstances();
  const cmd: StudioCommand = {
    kind: 'clear_layer',
    id: h.history.allocateCommandId(),
    layerIndex: 0,
    allLayers: true,
    clearStickers: true,
  };
  h.history.pushCommand(cmd, tier, () => null);
  return [cmd];
}

/** Falls back to command-history replay undo when tile-level undo stack has no entry. */
export function stackUndoOp(
  runnerHost: Parameters<typeof restoreCommandsWithCheckpoint>[0],
  history: CommandHistory
): boolean {
  const step = history.stepUndo();
  if (!step) return false;
  restoreCommandsWithCheckpoint(runnerHost, history.getActiveCommands(), step.targetCursor, step.checkpoint);
  return true;
}

/** Resets stack state and replays persisted commands to reconstruct an artwork from history. */
export async function stackReplaySequenceOp(
  runnerHost: Parameters<typeof runReplaySequence>[0],
  history: CommandHistory,
  commands: readonly StudioCommand[],
  tier: StudioTier,
  initialColoringPageId: string | null,
  resetBlank: (tier: StudioTier) => void,
  setInitialPage: (pageId: string | null, tier: StudioTier) => Promise<void>,
  ensureLayerCount: (count: number) => void,
  loadPage: (pageId: string | null, tier: StudioTier, record: boolean) => Promise<void>,
  isCancelled?: () => boolean
): Promise<boolean> {
  if (isCancelled?.()) return false;
  resetBlank(tier);
  if (initialColoringPageId) {
    await setInitialPage(initialColoringPageId, tier);
    if (isCancelled?.()) return false;
  }
  const maxLayer = getReplayMaxLayer(commands);
  ensureLayerCount(Math.max(MAX_PAINT_LAYERS_BY_TIER[tier], maxLayer + 1));
  history.loadPersistedCommands(commands);
  return runReplaySequence(runnerHost, commands, (p) => loadPage(p, tier, false), isCancelled);
}

/** Places a matte/glitter/holo sticker on L3 at default cascade or explicit coordinates. */
export function stackPlaceStickerOp(
  h: StackCommandOpsHost,
  assetId: string,
  tier: StudioTier,
  cx?: number,
  cy?: number,
  finish: StickerFinish = 'matte',
  scale = 1
): PlaceStickerCommand {
  return placeStickerOp({
    stickers: h.stickers,
    history: h.history,
    assetId,
    tier,
    logicalWidth: h.logicalWidth,
    logicalHeight: h.logicalHeight,
    cx,
    cy,
    finish,
    scale,
  });
}

/** Translates, scales, or rotates the currently selected sticker on L3. */
export function stackTransformStickerOp(
  h: StackCommandOpsHost,
  selectedStickerId: string | null,
  cx: number,
  cy: number,
  options?: { scale?: number; rotationRad?: number; tier?: StudioTier; recordCommand?: boolean }
): StudioCommand | null {
  const inst = selectedStickerId ? h.stickers.getInstanceById(selectedStickerId) : undefined;
  if (!inst) return null;
  const updated = h.stickers.transformInstance(inst.instanceId, {
    cx: Math.round(cx),
    cy: Math.round(cy),
    scale: options?.scale ?? inst.scale,
    rotationRad: options?.rotationRad ?? inst.rotationRad,
  });
  if (!updated || options?.recordCommand === false) return null;
  const cmd: StudioCommand = {
    kind: 'transform_sticker',
    id: h.history.allocateCommandId(),
    instanceId: updated.instanceId,
    cx: updated.cx,
    cy: updated.cy,
    scale: updated.scale,
    rotationRad: updated.rotationRad,
  };
  h.history.pushCommand(cmd, options?.tier ?? 'play');
  return cmd;
}

/** Loads a curated or procedural coloring template, syncing orientation expansion and ink mask. */
export async function stackLoadColoringPageOp(
  h: StackCommandOpsHost,
  pageId: string | null,
  tier: StudioTier,
  recordCommand: boolean,
  resizeArtboard: (w: number, h: number, t: StudioTier) => void,
  setLineArtVisible: (v: boolean) => void,
  placement?: import('../core/types').ColoringPlacementLayout
): Promise<void> {
  await loadColoringPageOp({
    pageId,
    tier,
    recordCommand,
    logicalWidth: h.logicalWidth,
    logicalHeight: h.logicalHeight,
    coloring: h.coloring,
    registry: h.registry,
    history: h.history,
    resizeArtboard,
    setLineArtVisible,
    placement,
  });
}
