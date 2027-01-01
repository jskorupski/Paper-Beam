import type { HapticsController } from '../audio/haptics';
import type { SoundEngine } from '../audio/sound-engine';
import type { StudioCommand, StudioPreferences } from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';

import type { UndoSceneSnapshot } from '../render/tile-undo';

export type StickerPointerResult =
  'handled' | 'deselected' | { kind: 'candidate'; stickerId: string } | false;

export interface StickerInteractionController {
  getSelectedStickerId: () => string | null;
  clearSelection: () => void;
  onPointerDown: (pt: { x: number; y: number }, displayScale?: number) => StickerPointerResult;
  commitCandidateSelect: (stickerId: string, pt: { x: number; y: number }, beginDrag: boolean) => boolean;
  onDragMove: (pt: { x: number; y: number }) => void;
  onDragEnd: () => void;
  onDragCancel: () => void;
  deleteSelected: () => void;
}

interface ActiveDragState {
  mode: 'move' | 'scale' | 'rotate';
  id: string;
  offsetX: number;
  offsetY: number;
  startCx: number;
  startCy: number;
  startScale: number;
  startRotationRad: number;
  startDist: number;
  startAngle: number;
  beforeScene: UndoSceneSnapshot;
  moved: boolean;
}

/**
 * Interactive L3 Sticker & Paper Cutout transform controller (`INTERACT-04`, `INTERACT-08`).
 * - Supports move, 4-corner scale (`0.35..3.0`), and top-lollipop rotation handles.
 * - Drawer closed: dragging over an unselected sticker never hijacks brush strokes;
 *   tapping or holding on an opaque sticker pixel selects/grabs it cleanly in Draw & Color modes.
 */
export function createStickerInteractionController(ctx: {
  stack: CanvasStack;
  sound: SoundEngine;
  haptics: HapticsController;
  getPrefs: () => StudioPreferences;
  persistCommand: (cmd: StudioCommand) => Promise<void>;
  syncUndoRedoUi: () => void;
  syncColoringUi: () => void;
  isStickerDrawerOpen?: () => boolean;
}): StickerInteractionController {
  let drag: ActiveDragState | null = null;

  const beginDragForInstance = (
    id: string,
    mode: 'move' | 'scale' | 'rotate',
    pt: { x: number; y: number }
  ): StickerPointerResult => {
    const inst = ctx.stack.stickers.getInstanceById(id);
    if (!inst) return false;
    drag = {
      mode,
      id,
      offsetX: inst.cx - pt.x,
      offsetY: inst.cy - pt.y,
      startCx: inst.cx,
      startCy: inst.cy,
      startScale: inst.scale,
      startRotationRad: inst.rotationRad,
      startDist: Math.max(18, Math.hypot(pt.x - inst.cx, pt.y - inst.cy)),
      startAngle: Math.atan2(pt.y - inst.cy, pt.x - inst.cx),
      beforeScene: ctx.stack.captureSceneSnapshot(),
      moved: false,
    };
    ctx.sound.playButtonTap();
    ctx.haptics.trigger('tap');
    return 'handled';
  };

  return {
    getSelectedStickerId: () => ctx.stack.getSelectedStickerId(),
    clearSelection: () => {
      if (ctx.stack.getSelectedStickerId() !== null) {
        ctx.stack.selectSticker(null);
        ctx.syncColoringUi();
      }
    },
    onPointerDown: (pt, displayScale = 1) => {
      const tool = ctx.getPrefs().activeTool;
      if (tool === 'eyedropper' || ctx.stack.stickers.getInstances().length === 0) {
        return false;
      }

      const drawerOpen = Boolean(ctx.isStickerDrawerOpen?.());
      const currentId = ctx.stack.getSelectedStickerId();
      if (currentId !== null) {
        const handleMode = ctx.stack.stickers.hitTestHandle(currentId, pt.x, pt.y, displayScale);
        if (handleMode) {
          return beginDragForInstance(currentId, handleMode, pt);
        }
        const hitOther = ctx.stack.stickers.hitTest(pt.x, pt.y, { opaqueOnly: !drawerOpen });
        if (hitOther) {
          ctx.stack.selectSticker(hitOther.instanceId);
          ctx.syncColoringUi();
          return beginDragForInstance(hitOther.instanceId, 'move', pt);
        }
        ctx.stack.selectSticker(null);
        ctx.syncColoringUi();
        return 'deselected';
      }

      if (drawerOpen) {
        const hitId = ctx.stack.selectStickerAt(pt.x, pt.y);
        ctx.syncColoringUi();
        if (!hitId) return false;
        return beginDragForInstance(hitId, 'move', pt);
      }

      const opaqueHit = ctx.stack.stickers.hitTest(pt.x, pt.y, { opaqueOnly: true });
      if (opaqueHit) {
        return { kind: 'candidate', stickerId: opaqueHit.instanceId };
      }

      return false;
    },
    commitCandidateSelect: (stickerId, pt, beginDrag) => {
      const inst = ctx.stack.stickers.getInstanceById(stickerId);
      if (!inst) return false;
      ctx.stack.selectSticker(stickerId);
      ctx.syncColoringUi();
      if (beginDrag) {
        return beginDragForInstance(stickerId, 'move', pt) === 'handled';
      }
      ctx.sound.playButtonTap();
      ctx.haptics.trigger('tap');
      return false;
    },
    onDragMove: (pt) => {
      if (!drag) return;
      const inst = ctx.stack.stickers.getInstanceById(drag.id);
      if (!inst) return;

      if (drag.mode === 'scale') {
        const dist = Math.hypot(pt.x - drag.startCx, pt.y - drag.startCy);
        const minScale = Math.min(0.35, drag.startScale);
        const nextScale = Math.max(minScale, Math.min(3.0, drag.startScale * (dist / drag.startDist)));
        if (Math.abs(nextScale - drag.startScale) >= 0.01) drag.moved = true;
        ctx.stack.transformSelectedSticker(drag.startCx, drag.startCy, {
          scale: Math.round(nextScale * 1000) / 1000,
          recordCommand: false,
        });
        return;
      }

      if (drag.mode === 'rotate') {
        const angle = Math.atan2(pt.y - drag.startCy, pt.x - drag.startCx);
        const nextRot = drag.startRotationRad + (angle - drag.startAngle);
        if (Math.abs(angle - drag.startAngle) >= 0.01) drag.moved = true;
        ctx.stack.transformSelectedSticker(drag.startCx, drag.startCy, {
          rotationRad: Math.round(nextRot * 1000) / 1000,
          recordCommand: false,
        });
        return;
      }

      const dims = ctx.stack.getDimensions();
      const padX = Math.min(24, dims.width * 0.08);
      const padY = Math.min(24, dims.height * 0.08);
      const nextCx = Math.round(Math.max(padX, Math.min(dims.width - padX, pt.x + drag.offsetX)));
      const nextCy = Math.round(Math.max(padY, Math.min(dims.height - padY, pt.y + drag.offsetY)));
      if (Math.hypot(nextCx - drag.startCx, nextCy - drag.startCy) >= 1) {
        drag.moved = true;
      }
      ctx.stack.transformSelectedSticker(nextCx, nextCy, { recordCommand: false });
    },
    onDragCancel: () => {
      const current = drag;
      drag = null;
      if (!current) return;
      ctx.stack.transformSelectedSticker(current.startCx, current.startCy, {
        scale: current.startScale,
        rotationRad: current.startRotationRad,
        recordCommand: false,
      });
    },
    onDragEnd: () => {
      const current = drag;
      drag = null;
      if (!current?.moved) return;
      const inst = ctx.stack.stickers.getInstanceById(current.id);
      if (!inst) return;
      const cmd = ctx.stack.transformSelectedSticker(inst.cx, inst.cy, {
        scale: inst.scale,
        rotationRad: inst.rotationRad,
        tier: ctx.getPrefs().tier,
        recordCommand: true,
        beforeScene: current.beforeScene,
      });
      if (cmd) {
        ctx.syncUndoRedoUi();
        void ctx.persistCommand(cmd);
      }
    },
    deleteSelected: () => {
      const cmd = ctx.stack.deleteSelectedSticker(ctx.getPrefs().tier);
      if (cmd) {
        void ctx.persistCommand(cmd);
        ctx.syncUndoRedoUi();
        ctx.syncColoringUi();
        ctx.sound.playClearWhoosh();
        ctx.haptics.trigger('undo');
      }
    },
  };
}
