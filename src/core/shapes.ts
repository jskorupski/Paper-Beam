import { expandSymmetryPointInto, type SymmetryCopy } from './fold-math';
import type { ShapeCommand, ShapeKind, StudioTier, SymmetryMode } from './types';

export const PLAY_SHAPES: readonly ShapeKind[] = [
  'circle',
  'rounded_square',
  'triangle',
  'heart',
  'star',
  'cloud',
  'moon',
  'flower',
  'rainbow_arc',
];

export const CREATE_SHAPES: readonly ShapeKind[] = [...PLAY_SHAPES, 'diamond', 'arrow', 'speech_bubble'];

export const STUDIO_SHAPES: readonly ShapeKind[] = [...CREATE_SHAPES, 'polygon'];

export type ShapeDragMode = 'stamp' | 'grow' | 'box' | 'trail';
export type ShapeSizePreset = 's' | 'm' | 'l';

export interface ArmedShapeSpec {
  kind: ShapeKind;
  stampPath?: string;
  label: string;
}

export function getAllowedShapeModesForTier(tier: StudioTier): readonly ShapeDragMode[] {
  if (tier === 'play') return ['trail', 'stamp'];
  if (tier === 'create') return ['grow', 'trail'];
  return ['grow', 'box', 'trail'];
}

export function getDefaultShapeModeForTier(tier: StudioTier): ShapeDragMode {
  return tier === 'play' ? 'trail' : 'grow';
}

export function shouldShowShapeSizePresets(tier: StudioTier): boolean {
  return tier === 'play';
}

export function getShapesForTier(tier: StudioTier): readonly ShapeKind[] {
  if (tier === 'play') return PLAY_SHAPES;
  if (tier === 'create') return CREATE_SHAPES;
  return STUDIO_SHAPES;
}

/**
 * Traces a normalized shape geometry centered at `(0, 0)` with half-extents `(rx, ry)`.
 */
export function traceShapePath(ctx: CanvasRenderingContext2D, kind: ShapeKind, rx: number, ry: number): void {
  const ax = Math.max(8, Math.abs(rx));
  const ay = Math.max(8, Math.abs(ry));
  ctx.beginPath();

  switch (kind) {
    case 'circle':
      ctx.ellipse(0, 0, ax, ay, 0, 0, Math.PI * 2);
      break;
    case 'rounded_square': {
      const r = Math.min(ax, ay) * 0.28;
      ctx.roundRect(-ax, -ay, ax * 2, ay * 2, r);
      break;
    }
    case 'triangle':
      ctx.moveTo(0, -ay);
      ctx.lineTo(ax, ay);
      ctx.lineTo(-ax, ay);
      ctx.closePath();
      break;
    case 'diamond':
      ctx.moveTo(0, -ay);
      ctx.lineTo(ax, 0);
      ctx.lineTo(0, ay);
      ctx.lineTo(-ax, 0);
      ctx.closePath();
      break;
    case 'heart':
      ctx.moveTo(0, ay * 0.88);
      ctx.bezierCurveTo(-ax * 1.15, ay * 0.2, -ax * 1.05, -ay * 0.85, 0, -ay * 0.35);
      ctx.bezierCurveTo(ax * 1.05, -ay * 0.85, ax * 1.15, ay * 0.2, 0, ay * 0.88);
      ctx.closePath();
      break;
    case 'star': {
      const spikes = 5;
      const outer = Math.min(ax, ay);
      const inner = outer * 0.44;
      for (let i = 0; i < spikes * 2; i++) {
        const rad = i % 2 === 0 ? outer : inner;
        const ang = -Math.PI / 2 + (i * Math.PI) / spikes;
        const px = Math.cos(ang) * rad * (ax / outer);
        const py = Math.sin(ang) * rad * (ay / outer);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
    case 'cloud':
      ctx.ellipse(-ax * 0.45, ay * 0.14, ax * 0.42, ay * 0.42, 0, Math.PI * 0.5, 4.525);
      ctx.ellipse(-ax * 0.05, -ay * 0.22, ax * 0.48, ay * 0.48, 0, 3.229, -0.208);
      ctx.ellipse(ax * 0.44, ay * 0.12, ax * 0.44, ay * 0.44, 0, -1.619, Math.PI * 0.5);
      ctx.closePath();
      break;
    case 'moon':
      ctx.ellipse(0, 0, ax, ay, 0, -0.8103, 0.8103, true);
      ctx.ellipse(ax * 0.35, 0, ax * 0.8, ay * 0.8, 0, 1.1328, -1.1328, false);
      ctx.closePath();
      break;
    case 'flower': {
      const petals = 6;
      const r = Math.min(ax, ay);
      for (let i = 0; i < petals; i++) {
        const ang = (i * Math.PI * 2) / petals;
        const px = Math.cos(ang) * r * 0.55;
        const py = Math.sin(ang) * r * 0.55;
        ctx.moveTo(px + r * 0.4, py);
        ctx.arc(px, py, r * 0.4, 0, Math.PI * 2);
      }
      break;
    }
    case 'speech_bubble': {
      const top = -ay * 0.85;
      const bot = ay * 0.58;
      const r = Math.min(ax * 0.42, (bot - top) * 0.36);
      const tailLeft = Math.max(-ax + r + 2, -ax * 0.32);
      const tailRight = Math.min(ax - r - 2, Math.max(tailLeft + ax * 0.25, ax * 0.05));
      ctx.moveTo(-ax + r, top);
      ctx.lineTo(ax - r, top);
      ctx.quadraticCurveTo(ax, top, ax, top + r);
      ctx.lineTo(ax, bot - r);
      ctx.quadraticCurveTo(ax, bot, ax - r, bot);
      ctx.lineTo(tailRight, bot);
      ctx.lineTo(-ax * 0.52, ay);
      ctx.lineTo(tailLeft, bot);
      ctx.lineTo(-ax + r, bot);
      ctx.quadraticCurveTo(-ax, bot, -ax, bot - r);
      ctx.lineTo(-ax, top + r);
      ctx.quadraticCurveTo(-ax, top, -ax + r, top);
      ctx.closePath();
      break;
    }
    case 'arrow':
      ctx.moveTo(-ax, -ay * 0.36);
      ctx.lineTo(ax * 0.15, -ay * 0.36);
      ctx.lineTo(ax * 0.15, -ay * 0.82);
      ctx.lineTo(ax, 0);
      ctx.lineTo(ax * 0.15, ay * 0.82);
      ctx.lineTo(ax * 0.15, ay * 0.36);
      ctx.lineTo(-ax, ay * 0.36);
      ctx.closePath();
      break;
    case 'polygon': {
      const sides = 6;
      for (let i = 0; i < sides; i++) {
        const ang = -Math.PI / 2 + (i * Math.PI * 2) / sides;
        const px = Math.cos(ang) * ax;
        const py = Math.sin(ang) * ay;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
    case 'rainbow_arc':
      ctx.arc(0, ay * 0.45, Math.min(ax, ay), Math.PI, 0, false);
      break;
  }
}

const SHAPE_SYM_SCRATCH: SymmetryCopy[] = [];
const MAX_STAMP_PATH_CACHE = 48;
const stampPathCache = new Map<string, Path2D>();

function getCachedStampPath(pathData: string): Path2D | null {
  if (typeof Path2D === 'undefined') return null;
  const hit = stampPathCache.get(pathData);
  if (hit) return hit;
  if (stampPathCache.size >= MAX_STAMP_PATH_CACHE) {
    const oldest = stampPathCache.keys().next().value;
    if (oldest !== undefined) stampPathCache.delete(oldest);
  }
  const created = new Path2D(pathData);
  stampPathCache.set(pathData, created);
  return created;
}

function resolveShapeSymmetryFlips(mode: SymmetryMode, copyIndex: number): { flipX: number; flipY: number } {
  if (mode === 'mirror_x') return { flipX: copyIndex === 1 ? -1 : 1, flipY: 1 };
  if (mode === 'mirror_y') return { flipX: 1, flipY: copyIndex === 1 ? -1 : 1 };
  if (mode === 'quad') {
    return { flipX: copyIndex === 1 || copyIndex === 3 ? -1 : 1, flipY: copyIndex >= 2 ? -1 : 1 };
  }
  if (mode === 'radial_6' || mode === 'radial_8' || mode === 'radial_12') {
    return { flipX: copyIndex % 2 === 1 ? -1 : 1, flipY: 1 };
  }
  return { flipX: 1, flipY: 1 };
}

function renderSingleShape(
  ctx: CanvasRenderingContext2D,
  cmd: ShapeCommand,
  cx: number,
  cy: number,
  angleDeltaRad: number,
  flipX: number,
  flipY: number,
  copyScale = 1
): void {
  const s = Math.max(0.25, copyScale);
  const rx = cmd.rx * s;
  const ry = cmd.ry * s;
  const strokeW = cmd.strokeWidth * s;
  ctx.save();
  if (cmd.opacity !== undefined && cmd.opacity < 1) {
    ctx.globalAlpha *= Math.max(0.05, Math.min(1, cmd.opacity));
  }
  ctx.translate(cx, cy);
  ctx.rotate(angleDeltaRad);
  if (flipX !== 1 || flipY !== 1) ctx.scale(flipX, flipY);
  ctx.rotate(cmd.rotationRad);

  if (cmd.stampPath) {
    const path = getCachedStampPath(cmd.stampPath);
    if (path) {
      const scale = Math.min(rx, ry) / 48;
      ctx.scale(scale, scale);
      ctx.translate(-50, -50);
      ctx.fillStyle = cmd.color;
      ctx.strokeStyle = cmd.color;
      ctx.lineWidth = Math.max(3, strokeW / Math.max(0.5, scale));
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (cmd.styleMode === 'fill' || cmd.styleMode === 'both') ctx.fill(path);
      if (cmd.styleMode === 'outline' || cmd.styleMode === 'both') ctx.stroke(path);
    }
    ctx.restore();
    return;
  }

  if (cmd.shapeKind === 'rainbow_arc') {
    const bands = ['#EE3233', '#FF7A1A', '#FCD116', '#00A86B', '#00AEEF', '#7B4BB7'];
    const baseR = Math.min(rx, ry);
    const bandW = Math.max(1.5, (baseR * 0.68) / bands.length);
    ctx.lineCap = 'round';
    for (let i = 0; i < bands.length; i++) {
      ctx.strokeStyle = bands[i];
      ctx.lineWidth = bandW;
      ctx.beginPath();
      ctx.arc(0, ry * 0.45, Math.max(2, baseR - i * bandW), Math.PI, 0, false);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  traceShapePath(ctx, cmd.shapeKind, rx, ry);
  ctx.fillStyle = cmd.color;
  ctx.strokeStyle = cmd.color;
  ctx.lineWidth = Math.max(4, strokeW);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (cmd.styleMode === 'fill' || cmd.styleMode === 'both') {
    ctx.fill();
  }
  if (cmd.styleMode === 'outline' || cmd.styleMode === 'both') {
    ctx.stroke();
  }
  ctx.restore();
}

/** Expands all mirrored copies of a shape into logical bounding boxes for CoW tile undo. */
export function getShapeSymmetryBoundsList(params: {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  strokeWidth: number;
  symmetry?: SymmetryMode;
  centerX: number;
  centerY: number;
  arcDist?: number;
}): Array<{ minX: number; minY: number; maxX: number; maxY: number }> {
  const maxR = Math.ceil(Math.hypot(params.rx, params.ry) * 1.15) + params.strokeWidth + 16;
  const mode = params.symmetry ?? 'none';
  if (mode === 'none') {
    return [
      { minX: params.cx - maxR, minY: params.cy - maxR, maxX: params.cx + maxR, maxY: params.cy + maxR },
    ];
  }
  const copies: SymmetryCopy[] = [];
  const count = expandSymmetryPointInto(
    params.cx,
    params.cy,
    params.centerX,
    params.centerY,
    mode,
    params.arcDist ?? 0,
    copies
  );
  const out: Array<{ minX: number; minY: number; maxX: number; maxY: number }> = [];
  for (let i = 0; i < count; i++) {
    const c = copies[i];
    const scaledR = Math.ceil(maxR * Math.max(1, c.scale ?? 1));
    out.push({ minX: c.x - scaledR, minY: c.y - scaledR, maxX: c.x + scaledR, maxY: c.y + scaledR });
  }
  return out;
}

export function renderShapeCommand(ctx: CanvasRenderingContext2D, cmd: ShapeCommand): void {
  const mode = cmd.symmetry ?? 'none';
  if (mode === 'none') {
    renderSingleShape(ctx, cmd, cmd.cx, cmd.cy, 0, 1, 1);
    return;
  }
  const centerX = cmd.symmetryCenter?.x ?? ctx.canvas.width * 0.5;
  const centerY = cmd.symmetryCenter?.y ?? ctx.canvas.height * 0.5;
  const count = expandSymmetryPointInto(
    cmd.cx,
    cmd.cy,
    centerX,
    centerY,
    mode,
    cmd.symmetryArcDist ?? 0,
    SHAPE_SYM_SCRATCH
  );
  for (let i = 0; i < count; i++) {
    const copy = SHAPE_SYM_SCRATCH[i];
    const { flipX, flipY } = resolveShapeSymmetryFlips(mode, copy.copyIndex);
    renderSingleShape(ctx, cmd, copy.x, copy.y, copy.angleDeltaRad, flipX, flipY, copy.scale ?? 1);
  }
}
