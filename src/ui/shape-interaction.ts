import type { HapticsController } from '../audio/haptics';
import type { SoundEngine } from '../audio/sound-engine';
import { computeShapeTrailStep } from '../core/shape-trail-math';
import type {
  ShapeCommand,
  ShapeKind,
  ShapeStyleMode,
  StudioCommand,
  StudioPreferences,
} from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import { syncDeskPopoverTriggers } from './desk-toolbar';
import { renderShapesPopover } from './shapes-popover';

export type ShapeDragMode = 'drag' | 'trail';

export interface ArmedShapeSpec {
  kind: ShapeKind;
  stampPath?: string;
  label: string;
}

const TAP_THRESHOLD_PX = 14;
const MAX_TRAIL_STEPS_PER_MOVE = 6;

/**
 * Interactive Shape Tool state machine: Drag-to-size (zero-jump tap preview + drag)
 * and magical Marker-Trail dragging (grouped single-step CoW Undo) with Fill | Outline styling.
 */
export class ShapeInteractionController {
  private armedShape: ArmedShapeSpec | null = null;
  private styleMode: ShapeStyleMode = 'fill';
  private dragMode: ShapeDragMode = 'drag';
  private dragStart: { x: number; y: number } | null = null;
  private hasDraggedBeyondTap = false;
  private lastTrailPt: { x: number; y: number } | null = null;
  private trailStepIdx = 0;
  private trailSeed = 1;

  constructor(
    private readonly stack: CanvasStack,
    private readonly sound: SoundEngine,
    private readonly haptics: HapticsController,
    private readonly getPrefs: () => StudioPreferences,
    private readonly persistCommand: (cmd: StudioCommand) => Promise<void>,
    private readonly onSyncUi: () => void
  ) {}

  isArmed = (): boolean => this.armedShape !== null;
  getArmedShape = (): ArmedShapeSpec | null => this.armedShape;
  getStyleMode = (): ShapeStyleMode => this.styleMode;
  getDragMode = (): ShapeDragMode => this.dragMode;

  setStyleMode(mode: ShapeStyleMode): void {
    this.styleMode = mode;
  }

  setDragMode(mode: ShapeDragMode): void {
    this.dragMode = mode;
  }

  armShape(spec: ArmedShapeSpec): boolean {
    const same =
      this.armedShape?.kind === spec.kind && (this.armedShape.stampPath ?? '') === (spec.stampPath ?? '');
    if (same) {
      this.armedShape = null;
    } else {
      this.armedShape = spec;
    }
    this.syncTriggerAttrs();
    return this.armedShape !== null;
  }

  disarm(): void {
    if (!this.armedShape && !this.dragStart && !this.lastTrailPt) return;
    this.armedShape = null;
    this.cancelDrag();
    this.syncTriggerAttrs();
  }

  syncTriggerAttrs(): void {
    const val = this.armedShape ? 'true' : 'false';
    for (const id of ['btn-shapes', 'btn-tablet-shapes', 'btn-quick-shapes']) {
      const btn = document.getElementById(id);
      if (btn) btn.dataset.shapeArmed = val;
    }
    syncDeskPopoverTriggers();
  }

  renderPopover(shell: HTMLElement, onShapePicked: () => void): void {
    renderShapesPopover({
      shell,
      tier: this.getPrefs().tier,
      styleMode: this.styleMode,
      dragMode: this.dragMode,
      armed: this.armedShape,
      onChangeStyle: (style) => {
        this.setStyleMode(style);
        this.renderPopover(shell, onShapePicked);
        this.sound.playButtonTap();
      },
      onChangeDragMode: (mode) => {
        this.setDragMode(mode);
        this.renderPopover(shell, onShapePicked);
        this.sound.playButtonTap();
      },
      onSelectShape: (spec) => {
        this.armShape(spec);
        this.renderPopover(shell, onShapePicked);
        onShapePicked();
        this.sound.playButtonTap();
        this.haptics.trigger('tap');
      },
    });
    this.syncTriggerAttrs();
  }

  private getTapRadius(): number {
    const dims = this.stack.getDimensions();
    return Math.round(Math.min(dims.width, dims.height) * 0.085);
  }

  private buildPreviewCommand(cx: number, cy: number, rx: number, ry: number): ShapeCommand | null {
    if (!this.armedShape) return null;
    const prefs = this.getPrefs();
    const strokeWidth = Math.max(6, Math.round(Math.min(rx, ry) * 0.09));
    return {
      kind: 'shape',
      id: 0,
      layerIndex: this.stack.getActiveLayerIndex(),
      shapeKind: this.armedShape.kind,
      cx,
      cy,
      rx,
      ry,
      color: prefs.activeColor,
      styleMode: this.styleMode,
      strokeWidth,
      rotationRad: 0,
      stampPath: this.armedShape.stampPath,
    };
  }

  private stampTrailItemAt(x: number, y: number, moveAngle: number): number {
    if (!this.armedShape) return 44;
    const prefs = this.getPrefs();
    const dims = this.stack.getDimensions();
    const baseR = Math.max(18, Math.min(58, Math.round(prefs.brushSizePx * 1.25)));
    const isRainbowSwirl = prefs.activeTool === 'rainbow_glitter' && prefs.rainbowSubMode === 'rainbow';
    const step = computeShapeTrailStep({
      kind: this.armedShape.kind,
      hasStampPath: Boolean(this.armedShape.stampPath),
      baseR,
      baseColor: prefs.activeColor,
      isRainbowSwirl,
      stepIndex: this.trailStepIdx++,
      moveAngle,
      seed: this.trailSeed,
    });
    const nx = -Math.sin(moveAngle) * step.offsetPerp;
    const ny = Math.cos(moveAngle) * step.offsetPerp;
    const cx = Math.max(8, Math.min(dims.width - 8, x + nx));
    const cy = Math.max(8, Math.min(dims.height - 8, y + ny));
    const minR = Math.min(step.rx, step.ry);
    const strokeW = Math.max(4, Math.round(minR * 0.14));

    this.stack.stampShapeTrailItem(
      this.armedShape.kind,
      cx,
      cy,
      step.rx,
      step.ry,
      step.color,
      this.styleMode,
      strokeW,
      prefs.tier,
      this.armedShape.stampPath,
      step.rotationRad,
      step.opacity
    );
    return Math.max(16, baseR * step.spacingMul);
  }

  onPointerDown(pt: { x: number; y: number }): boolean {
    if (!this.armedShape) return false;
    if (this.stack.getSelectedStickerId() !== null) {
      this.stack.selectSticker(null);
      this.onSyncUi();
    }

    if (this.dragMode === 'trail') {
      this.stack.beginShapeTrail();
      this.trailStepIdx = 0;
      this.trailSeed = (Math.round(pt.x * 13 + pt.y * 31) ^ 0x517cc1b7) >>> 0;
      this.stampTrailItemAt(pt.x, pt.y, 0);
      this.lastTrailPt = { x: pt.x, y: pt.y };
      this.sound.playBucketPop();
      this.haptics.trigger('tap');
      return true;
    }

    this.dragStart = { x: pt.x, y: pt.y };
    this.hasDraggedBeyondTap = false;
    const tapR = this.getTapRadius();
    this.stack.setTransientShapePreview(this.buildPreviewCommand(pt.x, pt.y, tapR, tapR));
    return true;
  }

  onPointerMove(pt: { x: number; y: number }): void {
    if (!this.armedShape) return;
    if (this.dragMode === 'trail' && this.lastTrailPt) {
      const dx = pt.x - this.lastTrailPt.x;
      const dy = pt.y - this.lastTrailPt.y;
      let dist = Math.hypot(dx, dy);
      if (dist < 1) return;

      const ux = dx / dist;
      const uy = dy / dist;
      const moveAngle = Math.atan2(dy, dx);
      const prefs = this.getPrefs();
      const baseR = Math.max(18, Math.min(58, Math.round(prefs.brushSizePx * 1.25)));
      const isRainbowSwirl = prefs.activeTool === 'rainbow_glitter' && prefs.rainbowSubMode === 'rainbow';

      let spawned = 0;
      while (spawned < MAX_TRAIL_STEPS_PER_MOVE) {
        const peek = computeShapeTrailStep({
          kind: this.armedShape.kind,
          hasStampPath: Boolean(this.armedShape.stampPath),
          baseR,
          baseColor: prefs.activeColor,
          isRainbowSwirl,
          stepIndex: this.trailStepIdx,
          moveAngle,
          seed: this.trailSeed,
        });
        const stepDist = Math.max(16, baseR * peek.spacingMul);
        if (dist < stepDist) break;

        const nextX: number = this.lastTrailPt.x + ux * stepDist;
        const nextY: number = this.lastTrailPt.y + uy * stepDist;
        this.stampTrailItemAt(nextX, nextY, moveAngle);
        this.lastTrailPt = { x: nextX, y: nextY };
        dist -= stepDist;
        spawned++;
      }
      if (spawned > 0) {
        this.sound.playButtonTap();
      }
      return;
    }

    if (this.dragStart) {
      const dist = Math.hypot(pt.x - this.dragStart.x, pt.y - this.dragStart.y);
      if (!this.hasDraggedBeyondTap && dist < TAP_THRESHOLD_PX) {
        return;
      }
      this.hasDraggedBeyondTap = true;
      const cx = (this.dragStart.x + pt.x) * 0.5;
      const cy = (this.dragStart.y + pt.y) * 0.5;
      const r = Math.max(24, Math.round(dist * 0.6));
      this.stack.setTransientShapePreview(this.buildPreviewCommand(cx, cy, r, r));
    }
  }

  onPointerUp(pt: { x: number; y: number }): void {
    const prefs = this.getPrefs();
    if (this.dragMode === 'trail' && this.lastTrailPt) {
      this.lastTrailPt = null;
      const cmds = this.stack.endShapeTrail(prefs.tier);
      this.onSyncUi();
      for (const cmd of cmds) {
        void this.persistCommand(cmd);
      }
      return;
    }

    const start = this.dragStart;
    const dragged = this.hasDraggedBeyondTap;
    this.dragStart = null;
    this.hasDraggedBeyondTap = false;
    this.stack.setTransientShapePreview(null);
    if (!start || !this.armedShape) return;

    const dist = Math.hypot(pt.x - start.x, pt.y - start.y);
    const isTap = !dragged && dist < TAP_THRESHOLD_PX;
    const cx = isTap ? start.x : (start.x + pt.x) * 0.5;
    const cy = isTap ? start.y : (start.y + pt.y) * 0.5;
    const r = isTap ? this.getTapRadius() : Math.max(24, Math.round(dist * 0.6));
    const strokeW = Math.max(6, Math.round(r * 0.09));
    const cmd = this.stack.placeShape(
      this.armedShape.kind,
      cx,
      cy,
      r,
      r,
      prefs.activeColor,
      this.styleMode,
      strokeW,
      prefs.tier,
      this.armedShape.stampPath
    );
    void this.persistCommand(cmd);
    this.onSyncUi();
    this.sound.playBucketPop();
    this.haptics.trigger('tap');
  }

  cancelDrag(): void {
    this.dragStart = null;
    this.hasDraggedBeyondTap = false;
    this.stack.setTransientShapePreview(null);
    if (this.lastTrailPt) {
      this.lastTrailPt = null;
      const cmds = this.stack.endShapeTrail(this.getPrefs().tier);
      this.onSyncUi();
      for (const cmd of cmds) {
        void this.persistCommand(cmd);
      }
    }
  }
}
