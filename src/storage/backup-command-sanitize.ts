import { BRUSH_SPECS } from '../core/brush-math';
import type {
  BrushToolId,
  FoldCutOp,
  FoldMode,
  FoldPunchKind,
  LayerBlendMode,
  PaperId,
  QuantizedPoint,
  ShapeKind,
  ShapeStyleMode,
  StickerFinish,
  StudioCommand,
  SymmetryMode,
} from '../core/types';

export const MAX_BACKUP_DIM_PX = 4096;
export const MAX_STICKER_DIM_PX = 384;
export const MAX_CUSTOM_COLORING_DIM_PX = 2304;
export const MAX_PATTERN_DIM_PX = 512;

export const VALID_PAPERS = new Set<PaperId>(['warm_ivory', 'cold_press', 'kraft_tan', 'starry_midnight']);
export const VALID_FINISHES = new Set<StickerFinish>(['matte', 'sparkle', 'holo']);
export const VALID_BLEND_MODES = new Set<LayerBlendMode>(['normal', 'multiply', 'screen']);

const VALID_SYMMETRIES = new Set<SymmetryMode>([
  'none',
  'mirror_x',
  'mirror_y',
  'quad',
  'radial_6',
  'radial_8',
  'radial_12',
  'pinwheel_6',
  'pinwheel_8',
  'spiral',
  'spiral_vortex',
  'spiral_ccw',
  'spiral_double',
]);
const VALID_SHAPE_KINDS = new Set<ShapeKind>([
  'circle',
  'rounded_square',
  'triangle',
  'heart',
  'star',
  'cloud',
  'rainbow_arc',
  'speech_bubble',
  'diamond',
  'moon',
  'flower',
  'arrow',
  'polygon',
]);
const VALID_SHAPE_STYLES = new Set<ShapeStyleMode>(['fill', 'outline', 'both']);
const VALID_FOLD_MODES = new Set<FoldMode>([
  'fold_2',
  'fold_4',
  'fold_6',
  'fold_8',
  'accordion_4',
  'accordion_6',
]);
const VALID_FOLD_PUNCHES = new Set<FoldPunchKind>([
  'circle',
  'star',
  'heart',
  'diamond',
  'crescent',
  'scallop',
]);

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isValidDim(value: unknown, maxDim = MAX_BACKUP_DIM_PX): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maxDim;
}

function isLayerIdx(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 8;
}

function sanitizePoint(raw: unknown): QuantizedPoint | null {
  if (
    !isPlainObject(raw) ||
    !isFiniteNum(raw.x) ||
    !isFiniteNum(raw.y) ||
    !isFiniteNum(raw.p) ||
    !isFiniteNum(raw.t) ||
    !isFiniteNum(raw.a) ||
    !isFiniteNum(raw.dt)
  ) {
    return null;
  }
  return { x: raw.x, y: raw.y, p: raw.p, t: raw.t, a: raw.a, dt: raw.dt };
}

function sanitizeCenter(raw: unknown): { x: number; y: number } | null {
  if (!isPlainObject(raw) || !isFiniteNum(raw.x) || !isFiniteNum(raw.y)) return null;
  return { x: raw.x, y: raw.y };
}

function sanitizeFoldCutOp(raw: unknown): FoldCutOp | null {
  if (!isPlainObject(raw)) return null;
  if (raw.kind === 'punch') {
    if (
      typeof raw.punch !== 'string' ||
      !VALID_FOLD_PUNCHES.has(raw.punch as FoldPunchKind) ||
      !isFiniteNum(raw.x) ||
      !isFiniteNum(raw.y) ||
      !isFiniteNum(raw.radius) ||
      raw.radius <= 0
    ) {
      return null;
    }
    return { kind: 'punch', punch: raw.punch as FoldPunchKind, x: raw.x, y: raw.y, radius: raw.radius };
  }
  if (raw.kind === 'snip') {
    if (!Array.isArray(raw.points) || raw.points.length === 0) return null;
    const pts: { x: number; y: number }[] = [];
    for (const pt of raw.points) {
      const clean = sanitizeCenter(pt);
      if (!clean) return null;
      pts.push(clean);
    }
    const out: FoldCutOp = { kind: 'snip', points: pts };
    if (typeof raw.safetySlit === 'boolean') out.safetySlit = raw.safetySlit;
    return out;
  }
  return null;
}

/** Validates and clones a `StudioCommand` using explicit allowlisted fields (strips `__proto__`/extras). */
export function sanitizeStudioCommand(raw: unknown): StudioCommand | null {
  if (!isPlainObject(raw) || typeof raw.kind !== 'string' || !isFiniteNum(raw.id)) return null;
  switch (raw.kind) {
    case 'stroke': {
      if (
        !isLayerIdx(raw.layerIndex) ||
        typeof raw.tool !== 'string' ||
        !Object.hasOwn(BRUSH_SPECS, raw.tool) ||
        typeof raw.color !== 'string' ||
        !isFiniteNum(raw.size) ||
        raw.size <= 0 ||
        raw.size > 1024 ||
        !isFiniteNum(raw.opacity) ||
        raw.opacity < 0 ||
        raw.opacity > 1 ||
        typeof raw.symmetry !== 'string' ||
        !VALID_SYMMETRIES.has(raw.symmetry as SymmetryMode) ||
        !isFiniteNum(raw.slotIndex) ||
        !Number.isInteger(raw.slotIndex) ||
        raw.slotIndex < 0 ||
        !isFiniteNum(raw.seed) ||
        !Array.isArray(raw.points)
      ) {
        return null;
      }
      const points: QuantizedPoint[] = [];
      for (const pt of raw.points) {
        const clean = sanitizePoint(pt);
        if (!clean) return null;
        points.push(clean);
      }
      const cmd: Extract<StudioCommand, { kind: 'stroke' }> = {
        kind: 'stroke',
        id: raw.id,
        layerIndex: raw.layerIndex,
        tool: raw.tool as BrushToolId,
        color: raw.color,
        size: raw.size,
        opacity: raw.opacity,
        symmetry: raw.symmetry as SymmetryMode,
        slotIndex: raw.slotIndex,
        seed: raw.seed,
        points,
      };
      if (raw.subMode !== undefined) {
        if (raw.subMode !== 'rainbow' && raw.subMode !== 'glitter') return null;
        cmd.subMode = raw.subMode;
      }
      if (raw.patternId !== undefined) {
        if (typeof raw.patternId !== 'string') return null;
        cmd.patternId = raw.patternId;
      }
      if (raw.brushEdge !== undefined) {
        if (raw.brushEdge !== 'sharp' && raw.brushEdge !== 'soft') return null;
        cmd.brushEdge = raw.brushEdge;
      }
      if (raw.symmetryCenter !== undefined) {
        const c = sanitizeCenter(raw.symmetryCenter);
        if (!c) return null;
        cmd.symmetryCenter = c;
      }
      if (raw.lockedRegionId !== undefined) {
        if (
          !isFiniteNum(raw.lockedRegionId) ||
          !Number.isInteger(raw.lockedRegionId) ||
          raw.lockedRegionId < 0
        )
          return null;
        cmd.lockedRegionId = raw.lockedRegionId;
      }
      if (raw.lockedRegionIds !== undefined) {
        if (!Array.isArray(raw.lockedRegionIds)) return null;
        const ids: number[] = [];
        for (const rid of raw.lockedRegionIds) {
          if (!isFiniteNum(rid) || !Number.isInteger(rid) || rid < 0) return null;
          ids.push(rid);
        }
        cmd.lockedRegionIds = ids;
      }
      if (raw.eraseAllLayers !== undefined) {
        if (typeof raw.eraseAllLayers !== 'boolean') return null;
        cmd.eraseAllLayers = raw.eraseAllLayers;
      }
      return cmd;
    }
    case 'fill': {
      if (
        !isLayerIdx(raw.layerIndex) ||
        !isFiniteNum(raw.x) ||
        !isFiniteNum(raw.y) ||
        typeof raw.color !== 'string' ||
        !isFiniteNum(raw.seed)
      ) {
        return null;
      }
      const cmd: Extract<StudioCommand, { kind: 'fill' }> = {
        kind: 'fill',
        id: raw.id,
        layerIndex: raw.layerIndex,
        x: raw.x,
        y: raw.y,
        color: raw.color,
        seed: raw.seed,
      };
      if (raw.patternId !== undefined) {
        if (typeof raw.patternId !== 'string') return null;
        cmd.patternId = raw.patternId;
      }
      if (raw.glitter !== undefined) {
        if (typeof raw.glitter !== 'boolean') return null;
        cmd.glitter = raw.glitter;
      }
      if (raw.stayInsideLines !== undefined) {
        if (typeof raw.stayInsideLines !== 'boolean') return null;
        cmd.stayInsideLines = raw.stayInsideLines;
      }
      return cmd;
    }
    case 'pattern_fill': {
      if (
        !isLayerIdx(raw.layerIndex) ||
        typeof raw.patternId !== 'string' ||
        !isFiniteNum(raw.x) ||
        !isFiniteNum(raw.y)
      ) {
        return null;
      }
      const cmd: Extract<StudioCommand, { kind: 'pattern_fill' }> = {
        kind: 'pattern_fill',
        id: raw.id,
        layerIndex: raw.layerIndex,
        patternId: raw.patternId,
        x: raw.x,
        y: raw.y,
      };
      if (raw.stayInsideLines !== undefined) {
        if (typeof raw.stayInsideLines !== 'boolean') return null;
        cmd.stayInsideLines = raw.stayInsideLines;
      }
      return cmd;
    }
    case 'shape': {
      if (
        !isLayerIdx(raw.layerIndex) ||
        typeof raw.shapeKind !== 'string' ||
        !VALID_SHAPE_KINDS.has(raw.shapeKind as ShapeKind) ||
        !isFiniteNum(raw.cx) ||
        !isFiniteNum(raw.cy) ||
        !isFiniteNum(raw.rx) ||
        raw.rx <= 0 ||
        !isFiniteNum(raw.ry) ||
        raw.ry <= 0 ||
        !isFiniteNum(raw.rotationRad) ||
        typeof raw.color !== 'string' ||
        typeof raw.styleMode !== 'string' ||
        !VALID_SHAPE_STYLES.has(raw.styleMode as ShapeStyleMode) ||
        !isFiniteNum(raw.strokeWidth) ||
        raw.strokeWidth < 0 ||
        raw.strokeWidth > 512
      ) {
        return null;
      }
      const cmd: Extract<StudioCommand, { kind: 'shape' }> = {
        kind: 'shape',
        id: raw.id,
        layerIndex: raw.layerIndex,
        shapeKind: raw.shapeKind as ShapeKind,
        cx: raw.cx,
        cy: raw.cy,
        rx: raw.rx,
        ry: raw.ry,
        rotationRad: raw.rotationRad,
        color: raw.color,
        styleMode: raw.styleMode as ShapeStyleMode,
        strokeWidth: raw.strokeWidth,
      };
      if (raw.stampPath !== undefined) {
        if (typeof raw.stampPath !== 'string') return null;
        cmd.stampPath = raw.stampPath;
      }
      if (raw.opacity !== undefined) {
        if (!isFiniteNum(raw.opacity) || raw.opacity < 0 || raw.opacity > 1) return null;
        cmd.opacity = raw.opacity;
      }
      if (raw.symmetry !== undefined) {
        if (typeof raw.symmetry !== 'string' || !VALID_SYMMETRIES.has(raw.symmetry as SymmetryMode))
          return null;
        cmd.symmetry = raw.symmetry as SymmetryMode;
      }
      if (raw.symmetryCenter !== undefined) {
        const c = sanitizeCenter(raw.symmetryCenter);
        if (!c) return null;
        cmd.symmetryCenter = c;
      }
      if (raw.symmetryArcDist !== undefined) {
        if (!isFiniteNum(raw.symmetryArcDist) || raw.symmetryArcDist < 0) return null;
        cmd.symmetryArcDist = raw.symmetryArcDist;
      }
      if (raw.trailId !== undefined) {
        if (!isFiniteNum(raw.trailId) || !Number.isInteger(raw.trailId) || raw.trailId <= 0) return null;
        cmd.trailId = raw.trailId;
      }
      return cmd;
    }
    case 'stamp_cutout': {
      if (
        !isLayerIdx(raw.layerIndex) ||
        typeof raw.foldMode !== 'string' ||
        !VALID_FOLD_MODES.has(raw.foldMode as FoldMode) ||
        typeof raw.paperColor !== 'string' ||
        !isFiniteNum(raw.cx) ||
        !isFiniteNum(raw.cy) ||
        !isFiniteNum(raw.sizePx) ||
        raw.sizePx <= 0 ||
        raw.sizePx > MAX_BACKUP_DIM_PX ||
        !Array.isArray(raw.cuts)
      ) {
        return null;
      }
      const cuts: FoldCutOp[] = [];
      for (const item of raw.cuts) {
        const clean = sanitizeFoldCutOp(item);
        if (!clean) return null;
        cuts.push(clean);
      }
      return {
        kind: 'stamp_cutout',
        id: raw.id,
        layerIndex: raw.layerIndex,
        foldMode: raw.foldMode as FoldMode,
        paperColor: raw.paperColor,
        cx: raw.cx,
        cy: raw.cy,
        sizePx: raw.sizePx,
        cuts,
      };
    }
    case 'place_sticker': {
      if (
        !isPlainObject(raw.instance) ||
        typeof raw.instance.instanceId !== 'string' ||
        typeof raw.instance.assetId !== 'string' ||
        !isFiniteNum(raw.instance.cx) ||
        !isFiniteNum(raw.instance.cy) ||
        !isFiniteNum(raw.instance.scale) ||
        raw.instance.scale <= 0 ||
        raw.instance.scale > 20 ||
        !isFiniteNum(raw.instance.rotationRad) ||
        typeof raw.instance.finish !== 'string' ||
        !VALID_FINISHES.has(raw.instance.finish as StickerFinish)
      ) {
        return null;
      }
      return {
        kind: 'place_sticker',
        id: raw.id,
        instance: {
          instanceId: raw.instance.instanceId,
          assetId: raw.instance.assetId,
          cx: raw.instance.cx,
          cy: raw.instance.cy,
          scale: raw.instance.scale,
          rotationRad: raw.instance.rotationRad,
          finish: raw.instance.finish as StickerFinish,
        },
      };
    }
    case 'transform_sticker': {
      if (
        typeof raw.instanceId !== 'string' ||
        !isFiniteNum(raw.cx) ||
        !isFiniteNum(raw.cy) ||
        !isFiniteNum(raw.scale) ||
        raw.scale <= 0 ||
        raw.scale > 20 ||
        !isFiniteNum(raw.rotationRad)
      ) {
        return null;
      }
      return {
        kind: 'transform_sticker',
        id: raw.id,
        instanceId: raw.instanceId,
        cx: raw.cx,
        cy: raw.cy,
        scale: raw.scale,
        rotationRad: raw.rotationRad,
      };
    }
    case 'remove_sticker':
      return typeof raw.instanceId === 'string'
        ? { kind: 'remove_sticker', id: raw.id, instanceId: raw.instanceId }
        : null;
    case 'set_coloring':
      return raw.pageId === null || typeof raw.pageId === 'string'
        ? { kind: 'set_coloring', id: raw.id, pageId: raw.pageId }
        : null;
    case 'clear_layer': {
      if (!isLayerIdx(raw.layerIndex)) return null;
      const cmd: Extract<StudioCommand, { kind: 'clear_layer' }> = {
        kind: 'clear_layer',
        id: raw.id,
        layerIndex: raw.layerIndex,
      };
      if (raw.allLayers !== undefined) {
        if (typeof raw.allLayers !== 'boolean') return null;
        cmd.allLayers = raw.allLayers;
      }
      if (raw.clearStickers !== undefined) {
        if (typeof raw.clearStickers !== 'boolean') return null;
        cmd.clearStickers = raw.clearStickers;
      }
      return cmd;
    }
    case 'set_paper':
      return typeof raw.paperId === 'string' && VALID_PAPERS.has(raw.paperId as PaperId)
        ? { kind: 'set_paper', id: raw.id, paperId: raw.paperId as PaperId }
        : null;
    case 'set_layer_style': {
      if (!isLayerIdx(raw.layerIndex)) return null;
      const cmd: Extract<StudioCommand, { kind: 'set_layer_style' }> = {
        kind: 'set_layer_style',
        id: raw.id,
        layerIndex: raw.layerIndex,
      };
      if (raw.opacity !== undefined) {
        if (!isFiniteNum(raw.opacity) || raw.opacity < 0 || raw.opacity > 1) return null;
        cmd.opacity = raw.opacity;
      }
      if (raw.blendMode !== undefined) {
        if (typeof raw.blendMode !== 'string' || !VALID_BLEND_MODES.has(raw.blendMode as LayerBlendMode))
          return null;
        cmd.blendMode = raw.blendMode as LayerBlendMode;
      }
      if (raw.visible !== undefined) {
        if (typeof raw.visible !== 'boolean') return null;
        cmd.visible = raw.visible;
      }
      return cmd;
    }
    case 'reorder_layer':
      return isLayerIdx(raw.fromIndex) && isLayerIdx(raw.toIndex)
        ? { kind: 'reorder_layer', id: raw.id, fromIndex: raw.fromIndex, toIndex: raw.toIndex }
        : null;
    case 'remap_artboard':
      if (
        !isValidDim(raw.width) ||
        !isValidDim(raw.height) ||
        !isFiniteNum(raw.sx) ||
        !isFiniteNum(raw.sy) ||
        !isFiniteNum(raw.sw) ||
        raw.sw <= 0 ||
        !isFiniteNum(raw.sh) ||
        raw.sh <= 0 ||
        !isFiniteNum(raw.dx) ||
        !isFiniteNum(raw.dy) ||
        !isFiniteNum(raw.drawW) ||
        raw.drawW <= 0 ||
        !isFiniteNum(raw.drawH) ||
        raw.drawH <= 0 ||
        !isFiniteNum(raw.scale) ||
        raw.scale <= 0
      ) {
        return null;
      }
      return {
        kind: 'remap_artboard',
        id: raw.id,
        width: raw.width,
        height: raw.height,
        sx: raw.sx,
        sy: raw.sy,
        sw: raw.sw,
        sh: raw.sh,
        dx: raw.dx,
        dy: raw.dy,
        drawW: raw.drawW,
        drawH: raw.drawH,
        scale: raw.scale,
      };
    default:
      return null;
  }
}
