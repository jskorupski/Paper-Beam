import { BUCKET_FILL_COOLDOWN_MS } from '../core/constants';
import { getShapeSymmetryBoundsList } from '../core/shapes';
import type * as T from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import { deleteStickerOp } from './command-runner';
import {
  stackBucketFillOp,
  stackPlaceShapeOp,
  stackPlaceStickerOp,
  stackStampCutoutOp,
  stackTransformStickerOp,
} from './stack-command-ops';
import type { StackInternalState } from './stack-host-builders';
import { commitUndoCoordsDeltaOp, dryBackupSurfaceId, getFillTouchedUndoCoords } from './stack-tile-ops';
import { recordSceneOnlyUndoWithCtx, type StackMutationCtx } from './stack-undo-wrappers';
import {
  type CompressedUndoTile,
  captureCompressedUndoTiles,
  getTouchedUndoTileCoords,
  restoreCompressedUndoTiles,
  type UndoSceneSnapshot,
} from './tile-undo';

export interface ShapeTrailUndoSession {
  layerIndex: number;
  beforeScene: UndoSceneSnapshot;
  beforeTilesByKey: Map<string, CompressedUndoTile>;
  coordsByKey: Map<string, { layer: number; tx: number; ty: number }>;
  commands: T.ShapeCommand[];
  layerWasBlankAtStart: boolean[];
  useDeferredBackup: boolean;
  dryBackupCanvas: HTMLCanvasElement | null;
}

export type PlaceShapeArgs = [
  T.ShapeKind,
  number,
  number,
  number,
  number,
  string,
  T.ShapeStyleMode,
  number,
  T.StudioTier,
  string?,
  number?,
  number?,
  T.SymmetryMode?,
  number?,
];

/** Collects deduplicated CoW tile coordinates covering all symmetry copies of a stamped shape. */
export function getShapeSymmetryUndoCoords(
  args: PlaceShapeArgs,
  layerIndex: number,
  width: number,
  height: number
): Array<{ layer: number; tx: number; ty: number }> {
  const [, cx, cy, rx, ry, , , strokeWidth, , , , , symmetry, symmetryArcDist] = args;
  const boxes = getShapeSymmetryBoundsList({
    cx,
    cy,
    rx,
    ry,
    strokeWidth,
    symmetry,
    centerX: Math.round(width * 0.5),
    centerY: Math.round(height * 0.5),
    arcDist: symmetryArcDist,
  });
  const seen = new Set<string>();
  const coords: Array<{ layer: number; tx: number; ty: number }> = [];
  for (const bounds of boxes) {
    for (const coord of getTouchedUndoTileCoords(bounds, width, height, [layerIndex])) {
      const key = `${coord.layer}:${coord.tx}:${coord.ty}`;
      if (seen.has(key)) continue;
      seen.add(key);
      coords.push(coord);
    }
  }
  return coords;
}

/** Releases any deferred GPU backup canvas owned by a `ShapeTrailUndoSession`. */
export function releaseShapeTrailBackup(
  session: ShapeTrailUndoSession | null | undefined,
  registry: CanvasSurfaceRegistry
): void {
  if (!session?.dryBackupCanvas) return;
  registry.releaseCanvas(dryBackupSurfaceId(session.layerIndex));
  session.dryBackupCanvas = null;
}

/** Starts an atomic shape-trail drag session with a deferred GPU dry backup for zero-readback `pointermove`. */
export function stackBeginShapeTrail(c: StackMutationCtx): ShapeTrailUndoSession {
  const layerIndex = c.getActiveLayerIndex();
  const { width, height } = c.getLogicalSize();
  const layerWasBlankAtStart = c.layerHasPixels.map((v) => !v);
  let useDeferredBackup = true;
  let dryBackupCanvas: HTMLCanvasElement | null = null;
  if (!layerWasBlankAtStart[layerIndex] && typeof document !== 'undefined') {
    const srcCanvas = c.layers[layerIndex];
    if (srcCanvas) {
      try {
        const backup = c.registry.allocateCanvas(dryBackupSurfaceId(layerIndex), width, height);
        const bCtx = backup.getContext('2d');
        if (bCtx) {
          bCtx.drawImage(srcCanvas, 0, 0);
          dryBackupCanvas = backup;
        } else {
          c.registry.releaseCanvas(dryBackupSurfaceId(layerIndex));
          useDeferredBackup = false;
        }
      } catch {
        useDeferredBackup = false;
      }
    }
  }
  return {
    layerIndex,
    beforeScene: c.captureSceneSnapshot(),
    beforeTilesByKey: new Map(),
    coordsByKey: new Map(),
    commands: [],
    layerWasBlankAtStart,
    useDeferredBackup,
    dryBackupCanvas,
  };
}

/** Records touched tiles + dirty bounds and stamps one trail item via rAF-coalesced partial composite. */
export function stackStampShapeTrailItem(
  c: StackMutationCtx,
  session: ShapeTrailUndoSession,
  args: PlaceShapeArgs
): T.ShapeCommand {
  const { width, height } = c.getLogicalSize();
  const activeLayer = c.getActiveLayerIndex();
  const [, cx, cy, rx, ry, , , strokeWidth, , , , , symmetry, symmetryArcDist] = args;
  const boxes = getShapeSymmetryBoundsList({
    cx,
    cy,
    rx,
    ry,
    strokeWidth,
    symmetry,
    centerX: Math.round(width * 0.5),
    centerY: Math.round(height * 0.5),
    arcDist: symmetryArcDist,
  });
  const missing: Array<{ layer: number; tx: number; ty: number }> = [];
  for (const bounds of boxes) {
    for (const coord of getTouchedUndoTileCoords(bounds, width, height, [activeLayer])) {
      const key = `${coord.layer}:${coord.tx}:${coord.ty}`;
      if (!session.coordsByKey.has(key)) {
        session.coordsByKey.set(key, coord);
        missing.push(coord);
      }
    }
  }
  const canDefer = session.useDeferredBackup && activeLayer === session.layerIndex;
  if (!canDefer && missing.length > 0) {
    const captured = captureCompressedUndoTiles(c.layers, missing, width, height, c.layerHasPixels);
    for (const snap of captured) {
      session.beforeTilesByKey.set(`${snap.layer}:${snap.tx}:${snap.ty}`, snap);
    }
  }
  const cmd = stackPlaceShapeOp(c.getOpsHost(), ...args);
  session.commands.push(cmd);
  if (cmd.layerIndex >= 0 && cmd.layerIndex < c.layerHasPixels.length) {
    c.layerHasPixels[cmd.layerIndex] = true;
  }
  c.dirtyTracker.addDirtyBoxes(boxes, width, height);
  c.markDirty();
  return cmd;
}

/** Finalizes the shape-trail gesture as a single batched CoW tile-undo and command-cursor step. */
export function stackEndShapeTrail(
  c: StackMutationCtx,
  session: ShapeTrailUndoSession,
  tier: T.StudioTier
): T.ShapeCommand[] {
  try {
    if (session.commands.length === 0) return [];
    const { width, height } = c.getLogicalSize();
    const undoCoords = Array.from(session.coordsByKey.values());
    let beforeTiles: CompressedUndoTile[];
    if (session.useDeferredBackup) {
      const preStrokeHasPixels = session.layerWasBlankAtStart.map((blank) => !blank);
      const beforeLayers = c.layers.map((layerCanvas, idx) =>
        idx === session.layerIndex && session.dryBackupCanvas ? session.dryBackupCanvas : layerCanvas
      );
      beforeTiles = captureCompressedUndoTiles(beforeLayers, undoCoords, width, height, preStrokeHasPixels);
    } else {
      beforeTiles = Array.from(session.beforeTilesByKey.values());
    }
    c.setDelta(
      commitUndoCoordsDeltaOp({
        undoCoords,
        beforeTiles,
        beforeScene: session.beforeScene,
        afterScene: c.captureSceneSnapshot(),
        layers: c.layers,
        logicalWidth: width,
        logicalHeight: height,
        tier,
        tileUndo: c.tileUndo,
        commandCursorDelta: session.commands.length,
      })
    );
    c.renderFull();
    return session.commands;
  } finally {
    releaseShapeTrailBackup(session, c.registry);
  }
}

/** Finalizes a shape trail, committing any pending rotation BEFORE trail commands in history. */
export function stackEndShapeTrailWithRotation(
  c: StackMutationCtx,
  session: ShapeTrailUndoSession,
  tier: T.StudioTier,
  hasPendingRotation: boolean,
  commitRotation: (beforeScene: UndoSceneSnapshot) => void
): T.ShapeCommand[] {
  if (session.commands.length > 0 && hasPendingRotation) {
    const history = c.getHistory();
    history.popRecentCommands(session.commands.length);
    commitRotation(session.beforeScene);
    for (const cmd of session.commands) history.pushCommand(cmd, tier);
  }
  return stackEndShapeTrail(c, session, tier);
}

/** Rolls back an aborted shape trail: restores L1 pixels, unwinds history, and releases dry backup. */
export function stackCancelShapeTrail(c: StackMutationCtx, session: ShapeTrailUndoSession): void {
  try {
    const { width, height } = c.getLogicalSize();
    if (session.commands.length > 0) {
      if (session.useDeferredBackup) {
        const ctx = c.layerCtxs[session.layerIndex];
        if (ctx) {
          ctx.save();
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = 1;
          ctx.clearRect(0, 0, width, height);
          if (session.dryBackupCanvas) ctx.drawImage(session.dryBackupCanvas, 0, 0);
          ctx.restore();
        }
      }
      if (session.beforeTilesByKey.size > 0) {
        restoreCompressedUndoTiles(Array.from(session.beforeTilesByKey.values()), c.layerCtxs, width, height);
      }
      for (let i = 0; i < session.layerWasBlankAtStart.length && i < c.layerHasPixels.length; i++) {
        if (session.layerWasBlankAtStart[i]) c.layerHasPixels[i] = false;
      }
      c.getHistory().popRecentCommands(session.commands.length);
    }
    c.dirtyTracker.clearTailAndMarkFull();
    c.renderFull();
  } finally {
    releaseShapeTrailBackup(session, c.registry);
  }
}

/** Stamps a symmetry-folded cutout onto the active paint layer with a tight CoW tile undo step. */
export function stackStampCutoutWithUndo(
  c: StackMutationCtx,
  args: [T.FoldMode, string, readonly T.FoldCutOp[], T.StudioTier, number?]
): T.StampCutoutCommand {
  const { width, height } = c.getLogicalSize();
  const [, , , tier, sizeOpt] = args;
  const sizePx = Math.round(sizeOpt ?? Math.min(width, height) * 0.72);
  const r = Math.ceil(sizePx * 0.75) + 16;
  const cx = Math.round(width * 0.5);
  const cy = Math.round(height * 0.5);
  const bounds = { minX: cx - r, minY: cy - r, maxX: cx + r, maxY: cy + r };
  const beforeScene = c.captureSceneSnapshot();
  const undoCoords = getTouchedUndoTileCoords(bounds, width, height, [c.getActiveLayerIndex()]);
  const beforeTiles = captureCompressedUndoTiles(c.layers, undoCoords, width, height, c.layerHasPixels);
  const cmd = stackStampCutoutOp(c.getOpsHost(), ...args);
  c.finishPixelMutation(cmd.layerIndex);
  c.setDelta(
    commitUndoCoordsDeltaOp({
      undoCoords,
      beforeTiles,
      beforeScene,
      afterScene: c.captureSceneSnapshot(),
      layers: c.layers,
      logicalWidth: width,
      logicalHeight: height,
      tier,
      tileUndo: c.tileUndo,
      commandCursorDelta: 1,
    })
  );
  return cmd;
}

/** Transforms selected sticker with lazy scene-undo capture when committed. */
export function stackTransformStickerWithUndo(
  c: StackMutationCtx,
  selectedStickerId: string | null,
  cx: number,
  cy: number,
  options?: {
    scale?: number;
    rotationRad?: number;
    tier?: T.StudioTier;
    recordCommand?: boolean;
    beforeScene?: UndoSceneSnapshot;
  }
): T.StudioCommand | null {
  const beforeScene =
    options?.recordCommand !== false ? (options?.beforeScene ?? c.captureSceneSnapshot()) : null;
  const cmd = stackTransformStickerOp(c.getOpsHost(), selectedStickerId, cx, cy, options);
  if (options?.recordCommand === false) {
    c.dirtyTracker.markFullDirty();
    c.markDirty();
  } else if (cmd) {
    if (beforeScene) recordSceneOnlyUndoWithCtx(c, beforeScene, 1);
    c.renderFull();
  }
  return cmd;
}

/** Deletes the active sticker instance and pushes an L3 scene undo step. */
export function stackDeleteStickerWithUndo(
  c: StackMutationCtx,
  history: StackInternalState['history'],
  selectedStickerId: string | null,
  tier: T.StudioTier
): T.StudioCommand | null {
  const beforeScene = c.captureSceneSnapshot();
  const cmd = deleteStickerOp(c.stickers, history, selectedStickerId, tier);
  c.setSelectedStickerId(null);
  if (cmd) {
    recordSceneOnlyUndoWithCtx(c, beforeScene, 1);
    c.renderFull();
  } else {
    c.dirtyTracker.markFullDirty();
    c.markDirty();
  }
  return cmd;
}

/** Places a sticker onto L3 and records an atomic scene undo step. */
export function stackPlaceStickerWithUndo(
  c: StackMutationCtx,
  assetId: string,
  tier: T.StudioTier,
  cx?: number,
  cy?: number,
  finish: T.StickerFinish = 'matte',
  scale = 1
): T.PlaceStickerCommand {
  const beforeScene = c.captureSceneSnapshot();
  const cmd = stackPlaceStickerOp(c.getOpsHost(), assetId, tier, cx, cy, finish, scale);
  c.setSelectedStickerId(cmd.instance.instanceId);
  recordSceneOnlyUndoWithCtx(c, beforeScene, 1);
  c.renderFull();
  return cmd;
}

/** Places a single shape/stamp with CoW undo capture across symmetry bounds. */
export function stackPlaceShapeWithUndo(c: StackMutationCtx, args: PlaceShapeArgs): T.ShapeCommand {
  const { width, height } = c.getLogicalSize();
  const [, , , , , , , , tier] = args;
  const beforeScene = c.captureSceneSnapshot();
  const undoCoords = getShapeSymmetryUndoCoords(args, c.getActiveLayerIndex(), width, height);
  const beforeTiles = captureCompressedUndoTiles(c.layers, undoCoords, width, height, c.layerHasPixels);
  const cmd = stackPlaceShapeOp(c.getOpsHost(), ...args);
  c.finishPixelMutation(cmd.layerIndex);
  c.setDelta(
    commitUndoCoordsDeltaOp({
      undoCoords,
      beforeTiles,
      beforeScene,
      afterScene: c.captureSceneSnapshot(),
      layers: c.layers,
      logicalWidth: width,
      logicalHeight: height,
      tier,
      tileUndo: c.tileUndo,
      commandCursorDelta: 1,
    })
  );
  return cmd;
}

/** Applies a solid, glitter, or pattern bucket fill with tight CoW tile undo capture. */
export function stackBucketFillWithUndo(
  c: StackMutationCtx,
  x: number,
  y: number,
  color: string,
  tier: T.StudioTier,
  glitter: boolean,
  forcedPatternId?: string | null,
  onBeforeCommit?: () => void
): T.FillCommand | T.PatternFillCommand | null {
  const { width, height } = c.getLogicalSize();
  const beforeScene = c.captureSceneSnapshot();
  const undoCoords = getFillTouchedUndoCoords({
    x,
    y,
    layerIndex: c.getActiveLayerIndex(),
    coloring: c.coloring,
    logicalWidth: width,
    logicalHeight: height,
  });
  const beforeTiles = captureCompressedUndoTiles(c.layers, undoCoords, width, height, c.layerHasPixels);
  const cmd = stackBucketFillOp(c.getOpsHost(), x, y, color, tier, glitter, forcedPatternId, onBeforeCommit);
  if (!cmd) return null;
  c.finishPixelMutation(cmd.layerIndex);
  c.setDelta(
    commitUndoCoordsDeltaOp({
      undoCoords,
      beforeTiles,
      beforeScene,
      afterScene: c.captureSceneSnapshot(),
      layers: c.layers,
      logicalWidth: width,
      logicalHeight: height,
      tier,
      tileUndo: c.tileUndo,
      commandCursorDelta: 1,
    })
  );
  return cmd;
}

/** Applies a bucket fill, throttling rapid freehand spam while allowing coloring fills freely. */
export function stackBucketFillWithCooldown(opts: {
  getCtx: () => StackMutationCtx;
  activePageId: string | null;
  lastFreehandFillAt: number;
  setLastFreehandFillAt: (ts: number) => void;
  commitRotation: () => void;
  args: [number, number, string, T.StudioTier, boolean?, (string | null)?];
}): T.FillCommand | T.PatternFillCommand | null {
  if (opts.activePageId === null) {
    const now = performance.now();
    if (now - opts.lastFreehandFillAt < BUCKET_FILL_COOLDOWN_MS) return null;
    opts.setLastFreehandFillAt(now);
  }
  const [x, y, color, tier, glitter, forcedPatternId] = opts.args;
  return stackBucketFillWithUndo(
    opts.getCtx(),
    x,
    y,
    color,
    tier,
    Boolean(glitter),
    forcedPatternId,
    opts.commitRotation
  );
}

export interface ShapeTrailSlot {
  session: ShapeTrailUndoSession | null;
}

export function beginShapeTrailSlotOp(slot: ShapeTrailSlot, ctx: StackMutationCtx): void {
  if (slot.session) releaseShapeTrailBackup(slot.session, ctx.registry);
  slot.session = stackBeginShapeTrail(ctx);
}

export function stampShapeTrailSlotOp(
  slot: ShapeTrailSlot,
  ctx: StackMutationCtx,
  args: PlaceShapeArgs
): T.ShapeCommand | null {
  if (!slot.session) beginShapeTrailSlotOp(slot, ctx);
  return slot.session ? stackStampShapeTrailItem(ctx, slot.session, args) : null;
}

export function endShapeTrailSlotOp(
  slot: ShapeTrailSlot,
  ctx: StackMutationCtx,
  tier: T.StudioTier,
  hasPendingRotation: boolean,
  commitRotation: (sceneOverride?: UndoSceneSnapshot) => void
): T.ShapeCommand[] {
  const sess = slot.session;
  slot.session = null;
  return sess ? stackEndShapeTrailWithRotation(ctx, sess, tier, hasPendingRotation, commitRotation) : [];
}

export function cancelShapeTrailSlotOp(slot: ShapeTrailSlot, ctx: StackMutationCtx): void {
  const sess = slot.session;
  slot.session = null;
  if (sess) stackCancelShapeTrail(ctx, sess);
}
