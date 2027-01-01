import { ARTBOARD_LANDSCAPE } from './constants';
import type { ColoringPlacementLayout, LayerMetaSnapshot, PaperId, StudioCommand } from './types';

export interface ReplayTrimMeta {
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
}

export interface TrimReplayResult {
  commands: StudioCommand[];
  meta: ReplayTrimMeta;
  hadFullClear: boolean;
}

function defaultLayerStyles(): LayerMetaSnapshot[] {
  return [
    { visible: true, opacity: 1, blendMode: 'normal' },
    { visible: true, opacity: 1, blendMode: 'normal' },
    { visible: true, opacity: 1, blendMode: 'normal' },
  ];
}

/**
 * Trims replay history to start after the last full-sheet `clear_layer` (when all paint layers
 * and stickers become empty), carrying forward the active artboard dimensions, paper, coloring
 * sheet, and non-default layer styles as the new replay starting state.
 */
export function trimReplayAfterFullClear(
  commands: readonly StudioCommand[],
  meta: ReplayTrimMeta
): TrimReplayResult {
  const hasSetPaper = commands.some((cmd) => cmd.kind === 'set_paper');
  const hasSetColoring = commands.some((cmd) => cmd.kind === 'set_coloring');
  const hasRemap = commands.some((cmd) => cmd.kind === 'remap_artboard');
  let coloringLayoutDerived = false;

  let width =
    meta.initialWidth && meta.initialWidth > 0
      ? meta.initialWidth
      : meta.width && meta.width > 0
        ? meta.width
        : ARTBOARD_LANDSCAPE.width;
  let height =
    meta.initialHeight && meta.initialHeight > 0
      ? meta.initialHeight
      : meta.height && meta.height > 0
        ? meta.height
        : ARTBOARD_LANDSCAPE.height;
  let paperId: PaperId = meta.initialPaperId ?? (hasSetPaper ? 'warm_ivory' : (meta.paperId ?? 'warm_ivory'));
  let coloringSheetId: string | null =
    meta.initialColoringSheetId !== undefined
      ? meta.initialColoringSheetId
      : hasSetColoring
        ? null
        : (meta.coloringSheetId ?? null);
  let coloringLayout: ColoringPlacementLayout | undefined =
    meta.initialColoringLayout ?? (hasRemap ? undefined : meta.coloringLayout);

  const dirtyLayers = new Set<number>();
  const stickerIds = new Set<string>();
  const layerStyles = defaultLayerStyles();

  let cutIndex = 0;
  let cutWidth = width;
  let cutHeight = height;
  let cutPaperId = paperId;
  let cutColoringSheetId = coloringSheetId;
  let cutColoringLayout = coloringLayout;
  let cutColoringLayoutDerived = false;
  let cutLayerStyles = defaultLayerStyles();

  for (let i = 0; i < commands.length; i++) {
    const cmd = commands[i];
    if (cmd.kind === 'set_paper') {
      paperId = cmd.paperId;
    } else if (cmd.kind === 'set_coloring') {
      coloringSheetId = cmd.pageId;
      coloringLayout = undefined;
      coloringLayoutDerived = false;
    } else if (cmd.kind === 'remap_artboard') {
      const prevWidth = width;
      const prevHeight = height;
      width = cmd.width;
      height = cmd.height;
      const sx = cmd.sx ?? 0;
      const sy = cmd.sy ?? 0;
      if (coloringLayout) {
        coloringLayout = {
          ...coloringLayout,
          orientation: coloringLayout.orientation,
          dx: Math.round(cmd.dx + (coloringLayout.dx - sx) * cmd.scale),
          dy: Math.round(cmd.dy + (coloringLayout.dy - sy) * cmd.scale),
          drawW: Math.round(coloringLayout.drawW * cmd.scale),
          drawH: Math.round(coloringLayout.drawH * cmd.scale),
        };
      } else if (coloringSheetId) {
        coloringLayout = {
          orientation: prevHeight > prevWidth ? 'portrait' : 'landscape',
          dx: Math.round(cmd.dx - sx * cmd.scale),
          dy: Math.round(cmd.dy - sy * cmd.scale),
          drawW: Math.round(prevWidth * cmd.scale),
          drawH: Math.round(prevHeight * cmd.scale),
        };
        coloringLayoutDerived = true;
      }
    } else if (cmd.kind === 'stroke') {
      if (cmd.tool !== 'eraser') dirtyLayers.add(cmd.layerIndex);
    } else if (
      cmd.kind === 'fill' ||
      cmd.kind === 'pattern_fill' ||
      cmd.kind === 'shape' ||
      cmd.kind === 'stamp_cutout'
    ) {
      dirtyLayers.add(cmd.layerIndex);
    } else if (cmd.kind === 'place_sticker') {
      stickerIds.add(cmd.instance.instanceId);
    } else if (cmd.kind === 'remove_sticker') {
      stickerIds.delete(cmd.instanceId);
    } else if (cmd.kind === 'reorder_layer') {
      const fromDirty = dirtyLayers.has(cmd.fromIndex);
      const toDirty = dirtyLayers.has(cmd.toIndex);
      if (toDirty) dirtyLayers.add(cmd.fromIndex);
      else dirtyLayers.delete(cmd.fromIndex);
      if (fromDirty) dirtyLayers.add(cmd.toIndex);
      else dirtyLayers.delete(cmd.toIndex);
      if (
        cmd.fromIndex >= 0 &&
        cmd.fromIndex < layerStyles.length &&
        cmd.toIndex >= 0 &&
        cmd.toIndex < layerStyles.length
      ) {
        const tmp = layerStyles[cmd.fromIndex];
        layerStyles[cmd.fromIndex] = layerStyles[cmd.toIndex];
        layerStyles[cmd.toIndex] = tmp;
      }
    } else if (cmd.kind === 'set_layer_style') {
      const target = layerStyles[cmd.layerIndex];
      if (target) {
        if (typeof cmd.visible === 'boolean') target.visible = cmd.visible;
        if (typeof cmd.opacity === 'number' && Number.isFinite(cmd.opacity)) {
          target.opacity = Math.max(0.1, Math.min(1, cmd.opacity));
        }
        if (cmd.blendMode === 'normal' || cmd.blendMode === 'multiply' || cmd.blendMode === 'screen') {
          target.blendMode = cmd.blendMode;
        }
      }
    } else if (cmd.kind === 'clear_layer') {
      if (cmd.allLayers) {
        dirtyLayers.clear();
      } else {
        dirtyLayers.delete(cmd.layerIndex);
      }
      if (cmd.clearStickers !== false) {
        stickerIds.clear();
      }
      if (dirtyLayers.size === 0 && stickerIds.size === 0) {
        cutIndex = i + 1;
        cutWidth = width;
        cutHeight = height;
        cutPaperId = paperId;
        cutColoringSheetId = coloringSheetId;
        cutColoringLayout = coloringLayout ? { ...coloringLayout } : undefined;
        cutColoringLayoutDerived = coloringLayoutDerived;
        cutLayerStyles = layerStyles.map((l) => ({ ...l }));
      }
    }
  }

  if (cutIndex === 0) {
    return {
      commands: [...commands],
      meta: { ...meta },
      hadFullClear: false,
    };
  }

  const tail = commands.slice(cutIndex);
  const canUseMetaLayout =
    Boolean(cutColoringSheetId) &&
    Boolean(meta.coloringLayout) &&
    (!cutColoringLayout || cutColoringLayoutDerived) &&
    (!meta.width || meta.width === cutWidth) &&
    (!meta.height || meta.height === cutHeight) &&
    !tail.some((c) => c.kind === 'remap_artboard' || c.kind === 'set_coloring');
  const finalLayout =
    canUseMetaLayout && meta.coloringLayout ? { ...meta.coloringLayout } : cutColoringLayout;

  const updatedMeta: ReplayTrimMeta = {
    ...meta,
    initialWidth: cutWidth,
    initialHeight: cutHeight,
    initialPaperId: cutPaperId,
    initialColoringSheetId: cutColoringSheetId,
    initialColoringLayout: finalLayout,
  };

  if (tail.length === 0) {
    return { commands: [], meta: updatedMeta, hadFullClear: true };
  }

  const stylePrefix: StudioCommand[] = [];
  for (let idx = 0; idx < cutLayerStyles.length; idx++) {
    const s = cutLayerStyles[idx];
    if (!s.visible || s.opacity !== 1 || s.blendMode !== 'normal') {
      stylePrefix.push({
        kind: 'set_layer_style',
        id: 0,
        layerIndex: idx,
        visible: s.visible,
        opacity: s.opacity,
        blendMode: s.blendMode,
      });
    }
  }

  return {
    commands: [...stylePrefix, ...tail],
    meta: updatedMeta,
    hadFullClear: true,
  };
}

export function isVisualDrawingCommand(cmd: StudioCommand): boolean {
  return (
    (cmd.kind === 'stroke' && cmd.tool !== 'eraser') ||
    cmd.kind === 'fill' ||
    cmd.kind === 'pattern_fill' ||
    cmd.kind === 'shape' ||
    cmd.kind === 'stamp_cutout' ||
    cmd.kind === 'place_sticker'
  );
}

/** Returns true when at least one visual drawing/sticker/cutout command exists after any trailing full-sheet clear. */
export function hasReplayableCommandsAfterClear(commands: readonly StudioCommand[]): boolean {
  return trimReplayAfterFullClear(commands, {}).commands.some(isVisualDrawingCommand);
}
