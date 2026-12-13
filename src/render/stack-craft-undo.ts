import { getShapeSymmetryBoundsList } from '../core/shapes';
import type * as T from '../core/types';
import { deleteStickerOp } from './command-runner';
import {
  stackPlaceShapeOp,
  stackPlaceStickerOp,
  stackStampCutoutOp,
  stackTransformStickerOp,
} from './stack-command-ops';
import type { StackInternalState } from './stack-host-builders';
import { commitUndoCoordsDeltaOp } from './stack-tile-ops';
import { recordSceneOnlyUndoWithCtx, type StackMutationCtx } from './stack-undo-wrappers';
import {
  type CompressedUndoTile,
  captureCompressedUndoTiles,
  getTouchedUndoTileCoords,
  type UndoSceneSnapshot,
} from './tile-undo';

export interface ShapeTrailUndoSession {
  beforeScene: UndoSceneSnapshot;
  beforeTilesByKey: Map<string, CompressedUndoTile>;
  coordsByKey: Map<string, { layer: number; tx: number; ty: number }>;
  commands: T.ShapeCommand[];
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
];

/** Collects deduplicated CoW tile coordinates covering all symmetry copies of a stamped shape. */
export function getShapeSymmetryUndoCoords(
  args: PlaceShapeArgs,
  layerIndex: number,
  width: number,
  height: number
): Array<{ layer: number; tx: number; ty: number }> {
  const [, cx, cy, rx, ry, , , strokeWidth, , , , , symmetry] = args;
  const boxes = getShapeSymmetryBoundsList({
    cx,
    cy,
    rx,
    ry,
    strokeWidth,
    symmetry,
    centerX: Math.round(width * 0.5),
    centerY: Math.round(height * 0.5),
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

/** Starts an atomic shape-trail drag session that groups all stamped shapes into one undo step. */
export function stackBeginShapeTrail(c: StackMutationCtx): ShapeTrailUndoSession {
  return {
    beforeScene: c.captureSceneSnapshot(),
    beforeTilesByKey: new Map(),
    coordsByKey: new Map(),
    commands: [],
  };
}

/** Lazily snapshots newly touched `128x128` tiles before stamping each trail shape. */
export function stackStampShapeTrailItem(
  c: StackMutationCtx,
  session: ShapeTrailUndoSession,
  args: PlaceShapeArgs
): T.ShapeCommand {
  const { width, height } = c.getLogicalSize();
  const touched = getShapeSymmetryUndoCoords(args, c.getActiveLayerIndex(), width, height);
  const missing: Array<{ layer: number; tx: number; ty: number }> = [];
  for (const coord of touched) {
    const key = `${coord.layer}:${coord.tx}:${coord.ty}`;
    if (!session.coordsByKey.has(key)) {
      session.coordsByKey.set(key, coord);
      missing.push(coord);
    }
  }
  if (missing.length > 0) {
    const captured = captureCompressedUndoTiles(c.layers, missing, width, height, c.layerHasPixels);
    for (const snap of captured) {
      session.beforeTilesByKey.set(`${snap.layer}:${snap.tx}:${snap.ty}`, snap);
    }
  }
  const cmd = stackPlaceShapeOp(c.getOpsHost(), ...args);
  session.commands.push(cmd);
  c.finishPixelMutation(cmd.layerIndex);
  return cmd;
}

/** Finalizes the shape-trail gesture as a single batched CoW tile-undo and command-cursor step. */
export function stackEndShapeTrail(
  c: StackMutationCtx,
  session: ShapeTrailUndoSession,
  tier: T.StudioTier
): T.ShapeCommand[] {
  if (session.commands.length === 0) return [];
  const { width, height } = c.getLogicalSize();
  c.setDelta(
    commitUndoCoordsDeltaOp({
      undoCoords: Array.from(session.coordsByKey.values()),
      beforeTiles: Array.from(session.beforeTilesByKey.values()),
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
  return session.commands;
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
