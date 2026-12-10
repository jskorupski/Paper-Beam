import type * as T from '../core/types';
import { stackPlaceShapeOp } from './stack-command-ops';
import { commitUndoCoordsDeltaOp } from './stack-tile-ops';
import type { PlaceShapeArgs, StackMutationCtx } from './stack-undo-wrappers';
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
  const [, cx, cy, rx, ry, , , strokeWidth] = args;
  const maxR = Math.ceil(Math.hypot(rx, ry) * 1.15) + strokeWidth + 16;
  const bounds = { minX: cx - maxR, minY: cy - maxR, maxX: cx + maxR, maxY: cy + maxR };
  const touched = getTouchedUndoTileCoords(bounds, width, height, [c.getActiveLayerIndex()]);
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
