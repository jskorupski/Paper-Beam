import type { HapticsController } from '../audio/haptics';
import type { SoundEngine } from '../audio/sound-engine';
import { SCENE_STAMPS } from '../content/scene-stamps';
import { computeShapeTrailStep, type ShapeTrailStepResult } from '../core/shape-trail-math';
import {
  type ArmedShapeSpec,
  getAllowedShapeModesForTier,
  getDefaultShapeModeForTier,
  getShapesForTier,
  PLAY_SHAPES,
  type ShapeDragMode,
  type ShapeSizePreset,
  shouldShowShapeSizePresets,
} from '../core/shapes';
import type {
  ShapeCommand,
  ShapeStyleMode,
  StudioCommand,
  StudioPreferences,
  StudioTier,
} from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import type { CanvasStack } from '../render/canvas-stack';
import { syncDeskPopoverTriggers } from './desk-toolbar';
import { byId } from './dom-svg-helpers';
import { renderShapesPopover, SHAPE_META } from './shapes-popover';

export {
  type ArmedShapeSpec,
  getAllowedShapeModesForTier,
  getDefaultShapeModeForTier,
  type ShapeDragMode,
  type ShapeSizePreset,
  shouldShowShapeSizePresets,
};

const TAP_THRESHOLD_PX = 14;
const MAX_TRAIL_STEPS_PER_MOVE = 6;
const MODE_SHORT_LABEL: Record<ShapeDragMode, string> = {
  trail: 'Trail',
  stamp: 'Stamp',
  grow: 'Grow',
  box: 'Box',
};

export function isShapeAllowedForTier(spec: ArmedShapeSpec, tier: StudioTier): boolean {
  if (spec.stampPath) {
    const stampLimit = tier === 'play' ? 0 : tier === 'studio' ? 12 : 6;
    return SCENE_STAMPS.slice(0, stampLimit).some((st) => st.pathData === spec.stampPath);
  }
  return getShapesForTier(tier).includes(spec.kind);
}

export function resolveShapeStampRadius(
  dims: { width: number; height: number },
  tier: StudioTier,
  sizePreset: ShapeSizePreset,
  brushSizePx: number
): number {
  const base = Math.min(dims.width, dims.height) * 0.085;
  const mul =
    tier === 'play'
      ? sizePreset === 's'
        ? 0.65
        : sizePreset === 'l'
          ? 1.45
          : 1
      : brushSizePx <= 16
        ? 0.72
        : brushSizePx >= 36
          ? 1.32
          : 1;
  return Math.max(40, Math.min(175, Math.round(base * mul)));
}

export function resolveShapeTrailBaseRadius(
  tier: StudioTier,
  sizePreset: ShapeSizePreset,
  brushSizePx: number,
  dims?: { width: number; height: number }
): number {
  const base =
    tier === 'play'
      ? sizePreset === 's'
        ? 22
        : sizePreset === 'l'
          ? 50
          : 34
      : Math.max(18, Math.min(58, Math.round(brushSizePx * 1.25)));
  if (!dims || dims.width <= 0 || dims.height <= 0) return base;
  const scale = Math.max(0.72, Math.min(1.15, Math.min(dims.width, dims.height) / 1200));
  return Math.max(16, Math.round(base * scale));
}

/**
 * Interactive Shape Tool controller across age tiers:
 * Play defaults to Magic Trail (+ Aim & Drop Stamp), Create adds smooth center-out Grow,
 * and Studio adds Freeform stretch Box, with a live floating active-shape HUD pill.
 */
export class ShapeInteractionController {
  #armedShape: ArmedShapeSpec | null = null;
  #lastSelectedShape: ArmedShapeSpec = {
    kind: PLAY_SHAPES[0],
    label: SHAPE_META[PLAY_SHAPES[0]].label,
  };
  #styleMode: ShapeStyleMode = 'fill';
  #dragMode: ShapeDragMode = 'trail';
  #sizePreset: ShapeSizePreset = 'm';
  #dragStart: { x: number; y: number } | null = null;
  #hasDraggedBeyondTap = false;
  #lastTrailPt: { x: number; y: number } | null = null;
  #trailStepIdx = 0;
  #trailSeed = 1;
  #trailArcDist = 0;
  #activeTrailId: number | null = null;
  #nextTrailId = 1;
  #pillBound = false;

  readonly #stack: CanvasStack;
  readonly #sound: SoundEngine;
  readonly #haptics: HapticsController;
  readonly #getPrefs: () => StudioPreferences;
  readonly #persistCommand: (cmd: StudioCommand | readonly StudioCommand[]) => Promise<void>;
  readonly #onSyncUi: () => void;

  constructor(
    stack: CanvasStack,
    sound: SoundEngine,
    haptics: HapticsController,
    getPrefs: () => StudioPreferences,
    persistCommand: (cmd: StudioCommand | readonly StudioCommand[]) => Promise<void>,
    onSyncUi: () => void
  ) {
    this.#stack = stack;
    this.#sound = sound;
    this.#haptics = haptics;
    this.#getPrefs = getPrefs;
    this.#persistCommand = persistCommand;
    this.#onSyncUi = onSyncUi;
  }

  isArmed = (): boolean => this.#armedShape !== null;
  getArmedShape = (): ArmedShapeSpec | null => this.#armedShape;
  getStyleMode = (): ShapeStyleMode => this.#styleMode;
  getDragMode = (): ShapeDragMode => this.#dragMode;
  getSizePreset = (): ShapeSizePreset => this.#sizePreset;

  syncTier(tier: StudioTier): void {
    this.#dragMode = getDefaultShapeModeForTier(tier);
    if (!isShapeAllowedForTier(this.#lastSelectedShape, tier)) {
      this.#lastSelectedShape = {
        kind: PLAY_SHAPES[0],
        label: SHAPE_META[PLAY_SHAPES[0]].label,
      };
    }
    if (this.#armedShape && !isShapeAllowedForTier(this.#armedShape, tier)) {
      this.#armedShape = null;
      this.cancelDrag();
      this.syncTriggerAttrs();
    } else {
      this.#syncActivePill();
    }
  }

  bindPillControls(shell: HTMLElement, onOpenPopover: () => void, onDisarm: () => void): void {
    if (this.#pillBound) return;
    this.#pillBound = true;
    const openBtn = byId('btn-shape-pill-open');
    const disarmBtn = byId('btn-shape-pill-disarm');
    if (openBtn instanceof HTMLButtonElement) {
      bindTactileButtonTap(openBtn, shell, () => {
        onOpenPopover();
        this.#sound.playButtonTap();
      });
    }
    if (disarmBtn instanceof HTMLButtonElement) {
      bindTactileButtonTap(disarmBtn, shell, () => {
        onDisarm();
        this.#sound.playButtonTap();
      });
    }
  }

  setStyleMode(mode: ShapeStyleMode): void {
    this.#styleMode = mode;
    this.#syncActivePill();
  }

  setDragMode(mode: ShapeDragMode): void {
    const allowed = getAllowedShapeModesForTier(this.#getPrefs().tier);
    this.#dragMode = allowed.includes(mode) ? mode : allowed[0];
    this.#syncActivePill();
  }

  setSizePreset(size: ShapeSizePreset): void {
    this.#sizePreset = size;
  }

  #clearSelectedStickerIfAny(): void {
    if (this.#stack.getSelectedStickerId?.() != null) {
      this.#stack.selectSticker?.(null);
      this.#onSyncUi();
    }
  }

  armShape(spec: ArmedShapeSpec): boolean {
    this.#armedShape = spec;
    this.#lastSelectedShape = spec;
    this.#clearSelectedStickerIfAny();
    this.syncTriggerAttrs();
    return true;
  }

  /** Arms the remembered (or first) shape immediately if Shapes is not currently armed. */
  ensureArmedDefault(): boolean {
    if (this.#armedShape) return false;
    const tier = this.#getPrefs().tier;
    if (!isShapeAllowedForTier(this.#lastSelectedShape, tier)) {
      this.#lastSelectedShape = {
        kind: PLAY_SHAPES[0],
        label: SHAPE_META[PLAY_SHAPES[0]].label,
      };
    }
    this.#armedShape = this.#lastSelectedShape;
    this.#clearSelectedStickerIfAny();
    this.syncTriggerAttrs();
    return true;
  }

  disarm(): void {
    if (!this.#armedShape && !this.#dragStart && !this.#lastTrailPt) return;
    this.#armedShape = null;
    this.cancelDrag();
    this.syncTriggerAttrs();
  }

  #syncActivePill(): void {
    const pill = byId('shape-active-pill');
    if (!pill) return;
    if (!this.#armedShape) {
      pill.hidden = true;
      return;
    }
    pill.hidden = false;
    const lbl = byId('shape-pill-label');
    if (lbl) {
      lbl.textContent = `${this.#armedShape.label} · ${MODE_SHORT_LABEL[this.#dragMode]}`;
    }
    const iconUse = byId('shape-pill-icon');
    if (iconUse) {
      const href = this.#armedShape.stampPath ? '#icon-shape-star' : SHAPE_META[this.#armedShape.kind].icon;
      iconUse.setAttribute('href', href);
    }
  }

  syncTriggerAttrs(): void {
    const val = this.#armedShape ? 'true' : 'false';
    for (const id of ['btn-shapes', 'btn-tablet-shapes', 'btn-compact-shapes', 'btn-quick-shapes']) {
      const btn = byId(id);
      if (btn) btn.dataset.shapeArmed = val;
    }
    this.#syncActivePill();
    syncDeskPopoverTriggers();
  }

  renderPopover(shell: HTMLElement, onShapePicked: () => void): void {
    renderShapesPopover({
      shell,
      tier: this.#getPrefs().tier,
      styleMode: this.#styleMode,
      dragMode: this.#dragMode,
      sizePreset: this.#sizePreset,
      armed: this.#armedShape,
      onChangeStyle: (style) => {
        this.setStyleMode(style);
        this.renderPopover(shell, onShapePicked);
        this.#sound.playButtonTap();
      },
      onChangeDragMode: (mode) => {
        this.setDragMode(mode);
        this.renderPopover(shell, onShapePicked);
        this.#sound.playButtonTap();
      },
      onChangeSizePreset: (size) => {
        this.setSizePreset(size);
        this.renderPopover(shell, onShapePicked);
        this.#sound.playButtonTap();
      },
      onSelectShape: (spec) => {
        this.armShape(spec);
        this.renderPopover(shell, onShapePicked);
        onShapePicked();
        this.#sound.playButtonTap();
        this.#haptics.trigger('tap');
      },
    });
    this.syncTriggerAttrs();
  }

  #getTapThresholdLogical(): number {
    if (
      typeof this.#stack.getSheetClientRect === 'function' &&
      typeof this.#stack.getDimensions === 'function'
    ) {
      const sheetRect = this.#stack.getSheetClientRect();
      const dims = this.#stack.getDimensions();
      if (sheetRect && sheetRect.width > 0 && dims && dims.width > 0) {
        const displayScale = sheetRect.width / Math.max(1, dims.width);
        return Math.max(12, Math.min(56, 10 / Math.max(0.15, displayScale)));
      }
    }
    return TAP_THRESHOLD_PX;
  }

  #getStampRadius(): number {
    const prefs = this.#getPrefs();
    return resolveShapeStampRadius(
      this.#stack.getDimensions(),
      prefs.tier,
      this.#sizePreset,
      prefs.brushSizePx
    );
  }

  #getTrailBaseRadius(): number {
    const prefs = this.#getPrefs();
    return resolveShapeTrailBaseRadius(
      prefs.tier,
      this.#sizePreset,
      prefs.brushSizePx,
      this.#stack.getDimensions()
    );
  }

  #buildPreviewCommand(cx: number, cy: number, rx: number, ry: number): ShapeCommand | null {
    if (!this.#armedShape) return null;
    const prefs = this.#getPrefs();
    const dims = this.#stack.getDimensions();
    const sym = this.#dragMode === 'stamp' ? this.#stack.getSymmetryMode() : 'none';
    const strokeWidth = Math.max(6, Math.round(Math.min(rx, ry) * 0.09));
    return {
      kind: 'shape',
      id: 0,
      layerIndex: this.#stack.getActiveLayerIndex(),
      shapeKind: this.#armedShape.kind,
      cx,
      cy,
      rx,
      ry,
      color: prefs.activeColor,
      styleMode: this.#styleMode,
      strokeWidth,
      rotationRad: 0,
      stampPath: this.#armedShape.stampPath,
      ...(sym !== 'none'
        ? {
            symmetry: sym,
            symmetryCenter: { x: Math.round(dims.width * 0.5), y: Math.round(dims.height * 0.5) },
          }
        : {}),
    };
  }

  #stampTrailItemAt(x: number, y: number, moveAngle: number, precomputed?: ShapeTrailStepResult): number {
    if (!this.#armedShape) return 44;
    const prefs = this.#getPrefs();
    const dims = this.#stack.getDimensions();
    const baseR = this.#getTrailBaseRadius();
    const step =
      precomputed ??
      computeShapeTrailStep({
        kind: this.#armedShape.kind,
        hasStampPath: Boolean(this.#armedShape.stampPath),
        baseR,
        baseColor: prefs.activeColor,
        isRainbowSwirl: prefs.activeTool === 'rainbow_glitter' && prefs.rainbowSubMode === 'rainbow',
        stepIndex: this.#trailStepIdx,
        moveAngle,
        seed: this.#trailSeed,
      });
    this.#trailStepIdx += 1;
    const nx = -Math.sin(moveAngle) * step.offsetPerp;
    const ny = Math.cos(moveAngle) * step.offsetPerp;
    const cx = Math.max(8, Math.min(dims.width - 8, x + nx));
    const cy = Math.max(8, Math.min(dims.height - 8, y + ny));
    const minR = Math.min(step.rx, step.ry);
    const strokeW = Math.max(4, Math.round(minR * 0.14));

    this.#stack.stampShapeTrailItem(
      this.#armedShape.kind,
      cx,
      cy,
      step.rx,
      step.ry,
      step.color,
      this.#styleMode,
      strokeW,
      prefs.tier,
      this.#armedShape.stampPath,
      step.rotationRad,
      step.opacity,
      this.#stack.getSymmetryMode(),
      this.#trailArcDist,
      this.#activeTrailId ?? undefined
    );
    return Math.max(16, baseR * step.spacingMul);
  }

  onPointerDown(pt: { x: number; y: number }): boolean {
    if (!this.#armedShape) return false;
    if (this.#stack.getSelectedStickerId() !== null) {
      this.#stack.selectSticker(null);
      this.#onSyncUi();
    }

    if (this.#dragMode === 'trail') {
      this.#stack.beginShapeTrail();
      this.#activeTrailId = this.#nextTrailId++;
      this.#trailStepIdx = 0;
      this.#trailArcDist = 0;
      this.#trailSeed = (Math.round(pt.x * 13 + pt.y * 31) ^ 0x517cc1b7) >>> 0;
      this.#stampTrailItemAt(pt.x, pt.y, 0);
      this.#lastTrailPt = { x: pt.x, y: pt.y };
      this.#sound.playBucketPop();
      this.#haptics.trigger('tap');
      return true;
    }

    this.#dragStart = { x: pt.x, y: pt.y };
    this.#hasDraggedBeyondTap = false;
    const stampR = this.#getStampRadius();
    const initR =
      this.#dragMode === 'stamp'
        ? stampR
        : this.#dragMode === 'box'
          ? 24
          : Math.max(26, Math.round(stampR * 0.45));
    this.#stack.setTransientShapePreview(this.#buildPreviewCommand(pt.x, pt.y, initR, initR));
    return true;
  }

  onPointerMove(pt: { x: number; y: number }): void {
    if (!this.#armedShape) return;
    if (this.#dragMode === 'trail' && this.#lastTrailPt) {
      const dx = pt.x - this.#lastTrailPt.x;
      const dy = pt.y - this.#lastTrailPt.y;
      let dist = Math.hypot(dx, dy);
      if (dist < 1) return;

      const ux = dx / dist;
      const uy = dy / dist;
      const moveAngle = Math.atan2(dy, dx);
      const prefs = this.#getPrefs();
      const baseR = this.#getTrailBaseRadius();
      const isRainbowSwirl = prefs.activeTool === 'rainbow_glitter' && prefs.rainbowSubMode === 'rainbow';

      let spawned = 0;
      while (spawned < MAX_TRAIL_STEPS_PER_MOVE) {
        const step = computeShapeTrailStep({
          kind: this.#armedShape.kind,
          hasStampPath: Boolean(this.#armedShape.stampPath),
          baseR,
          baseColor: prefs.activeColor,
          isRainbowSwirl,
          stepIndex: this.#trailStepIdx,
          moveAngle,
          seed: this.#trailSeed,
        });
        const stepDist = Math.max(16, baseR * step.spacingMul);
        if (dist < stepDist) break;

        const nextX: number = this.#lastTrailPt.x + ux * stepDist;
        const nextY: number = this.#lastTrailPt.y + uy * stepDist;
        this.#trailArcDist += stepDist;
        this.#stampTrailItemAt(nextX, nextY, moveAngle, step);
        this.#lastTrailPt = { x: nextX, y: nextY };
        dist -= stepDist;
        spawned++;
      }
      if (spawned > 0) this.#sound.playButtonTap();
      return;
    }

    if (!this.#dragStart) return;
    if (this.#dragMode === 'stamp') {
      const r = this.#getStampRadius();
      this.#stack.setTransientShapePreview(this.#buildPreviewCommand(pt.x, pt.y, r, r));
      return;
    }
    const dist = Math.hypot(pt.x - this.#dragStart.x, pt.y - this.#dragStart.y);
    if (!this.#hasDraggedBeyondTap && dist < this.#getTapThresholdLogical()) return;
    this.#hasDraggedBeyondTap = true;

    if (this.#dragMode === 'box') {
      const cx = (this.#dragStart.x + pt.x) * 0.5;
      const cy = (this.#dragStart.y + pt.y) * 0.5;
      const rx = Math.max(20, Math.round(Math.abs(pt.x - this.#dragStart.x) * 0.5));
      const ry = Math.max(20, Math.round(Math.abs(pt.y - this.#dragStart.y) * 0.5));
      this.#stack.setTransientShapePreview(this.#buildPreviewCommand(cx, cy, rx, ry));
      return;
    }

    const r = Math.max(26, Math.round(dist));
    this.#stack.setTransientShapePreview(
      this.#buildPreviewCommand(this.#dragStart.x, this.#dragStart.y, r, r)
    );
  }

  onPointerUp(pt: { x: number; y: number }): void {
    const prefs = this.#getPrefs();
    if (this.#dragMode === 'trail' && this.#lastTrailPt) {
      this.#lastTrailPt = null;
      this.#trailArcDist = 0;
      this.#activeTrailId = null;
      const cmds = this.#stack.endShapeTrail(prefs.tier);
      this.#onSyncUi();
      if (cmds.length > 0) void this.#persistCommand(cmds);
      return;
    }

    const start = this.#dragStart;
    const dragged = this.#hasDraggedBeyondTap;
    this.#dragStart = null;
    this.#hasDraggedBeyondTap = false;
    this.#stack.setTransientShapePreview(null);
    if (!start || !this.#armedShape) return;

    const stampR = this.#getStampRadius();
    const dist = Math.hypot(pt.x - start.x, pt.y - start.y);
    const isTap = !dragged && dist < this.#getTapThresholdLogical();
    let cx = start.x;
    let cy = start.y;
    let rx = stampR;
    let ry = stampR;
    if (this.#dragMode === 'stamp') {
      cx = pt.x;
      cy = pt.y;
    } else if (!isTap && this.#dragMode === 'box') {
      cx = (start.x + pt.x) * 0.5;
      cy = (start.y + pt.y) * 0.5;
      rx = Math.max(20, Math.round(Math.abs(pt.x - start.x) * 0.5));
      ry = Math.max(20, Math.round(Math.abs(pt.y - start.y) * 0.5));
    } else if (!isTap) {
      rx = Math.max(26, Math.round(dist));
      ry = rx;
    }
    const strokeW = Math.max(6, Math.round(Math.min(rx, ry) * 0.09));
    const cmd = this.#stack.placeShape(
      this.#armedShape.kind,
      cx,
      cy,
      rx,
      ry,
      prefs.activeColor,
      this.#styleMode,
      strokeW,
      prefs.tier,
      this.#armedShape.stampPath,
      0,
      1,
      this.#dragMode === 'stamp' ? this.#stack.getSymmetryMode() : 'none'
    );
    void this.#persistCommand(cmd);
    this.#onSyncUi();
    this.#sound.playBucketPop();
    this.#haptics.trigger('tap');
  }

  cancelDrag(): void {
    this.#dragStart = null;
    this.#hasDraggedBeyondTap = false;
    this.#stack.setTransientShapePreview(null);
    if (this.#lastTrailPt) {
      this.#lastTrailPt = null;
      this.#trailArcDist = 0;
      this.#activeTrailId = null;
      this.#stack.cancelShapeTrail?.();
      this.#onSyncUi();
    }
  }
}
