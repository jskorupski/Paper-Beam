import type { StickerFinish, StickerInstance } from '../core/types';

export const STICKER_SHADOW_PAD_PX = 14;
const OPAQUE_PROBE_OFFSETS = [-8, -4, 0, 4, 8] as const;

export interface CachedStickerCanvas {
  key: string;
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  shadowPad: number;
  alphaBytes?: Uint8Array;
}

export function bakeStickerShadowCanvas(
  srcCanvas: HTMLCanvasElement,
  width: number,
  height: number,
  pad = STICKER_SHADOW_PAD_PX
): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = width + pad * 2;
  out.height = height + pad * 2;
  const octx = out.getContext('2d');
  if (!octx) {
    out.width = 0;
    out.height = 0;
    return srcCanvas;
  }
  octx.shadowColor = 'rgba(43, 36, 29, 0.18)';
  octx.shadowBlur = 10;
  octx.shadowOffsetX = 0;
  octx.shadowOffsetY = 3;
  octx.drawImage(srcCanvas, pad, pad);
  srcCanvas.width = 0;
  srcCanvas.height = 0;
  return out;
}

export function extractAlphaChannel(rgba: ArrayLike<number>): Uint8Array {
  const pxCount = Math.floor(rgba.length / 4);
  const out = new Uint8Array(pxCount);
  for (let i = 0; i < pxCount; i++) {
    out[i] = rgba[i * 4 + 3] ?? 0;
  }
  return out;
}

export function isLocalPointOpaque(cached: CachedStickerCanvas, lx: number, ly: number): boolean {
  const alpha = cached.alphaBytes;
  if (!alpha) return true;
  const cx = Math.round(lx + cached.width * 0.5);
  const cy = Math.round(ly + cached.height * 0.5);
  for (const dy of OPAQUE_PROBE_OFFSETS) {
    const py = cy + dy;
    if (py < 0 || py >= cached.height) continue;
    const row = py * cached.width;
    for (const dx of OPAQUE_PROBE_OFFSETS) {
      const px = cx + dx;
      if (px < 0 || px >= cached.width) continue;
      if ((alpha[row + px] ?? 0) >= 32) return true;
    }
  }
  return false;
}

export function hashStickerId(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function sanitizeStickerFinish(finish: unknown): StickerFinish {
  return finish === 'sparkle' || finish === 'holo' || finish === 'matte' ? finish : 'matte';
}

export function hitTestStickerGeometry(params: {
  inst: StickerInstance;
  dims: { width: number; height: number };
  x: number;
  y: number;
  includeHandles: boolean;
  displayScale: number;
  opaqueOnly: boolean;
  getCachedCanvas: () => CachedStickerCanvas | null;
}): 'move' | 'scale' | 'rotate' | null {
  const { inst, dims, x, y, includeHandles, displayScale, opaqueOnly } = params;
  const scale = Math.max(0.15, inst.scale);
  const cssScale = scale * Math.max(0.15, displayScale);
  const dx = x - inst.cx;
  const dy = y - inst.cy;
  const cos = Math.cos(-inst.rotationRad);
  const sin = Math.sin(-inst.rotationRad);
  const lx = (dx * cos - dy * sin) / scale;
  const ly = (dx * sin + dy * cos) / scale;
  const hw = dims.width * 0.5;
  const hh = dims.height * 0.5;

  if (includeHandles) {
    const innerRx = Math.max(1, hw * 0.5);
    const innerRy = Math.max(1, hh * 0.5);
    if ((lx / innerRx) ** 2 + (ly / innerRy) ** 2 <= 1) {
      return 'move';
    }
    const handleR = Math.max(28, 22 / cssScale);
    const drawR = Math.max(7, Math.min(18, 7 / Math.max(0.25, cssScale)));
    const stemOffset = displayScale === 1 ? 26 : Math.max(26, drawR * 2.8);
    let bestHandle: 'scale' | 'rotate' | null = null;
    let bestDist = Infinity;
    const rotDist = Math.hypot(lx, ly - (-hh - stemOffset));
    if (rotDist <= handleR + 4) {
      bestHandle = 'rotate';
      bestDist = rotDist;
    }
    const corners: [number, number][] = [
      [-hw, -hh],
      [hw, -hh],
      [hw, hh],
      [-hw, hh],
    ];
    for (const [cx, cy] of corners) {
      const d = Math.hypot(lx - cx, ly - cy);
      if (d <= handleR && d < bestDist) {
        bestHandle = 'scale';
        bestDist = d;
      }
    }
    if (
      bestHandle === 'scale' &&
      Math.abs(lx) <= hw * 0.7 &&
      Math.abs(ly) <= hh * 0.7 &&
      Math.hypot(lx, ly) < bestDist
    ) {
      return 'move';
    }
    if (bestHandle) return bestHandle;
  }

  if (opaqueOnly) {
    if (Math.abs(lx) > hw || Math.abs(ly) > hh) return null;
    const cached = params.getCachedCanvas();
    if (cached?.alphaBytes) {
      return isLocalPointOpaque(cached, lx, ly) ? 'move' : null;
    }
    return Math.abs(lx) <= dims.width * 0.44 && Math.abs(ly) <= dims.height * 0.44 ? 'move' : null;
  }

  const minHalf = 28 / scale;
  const halfW = Math.max(minHalf, dims.width * 0.46);
  const halfH = Math.max(minHalf, dims.height * 0.46);
  if (Math.abs(lx) <= halfW && Math.abs(ly) <= halfH) {
    return 'move';
  }
  return null;
}

export function stickerIntersectsDirtyClips(
  inst: StickerInstance,
  dims: { width: number; height: number },
  shadowPad: number,
  dirtyClips: readonly { minX: number; minY: number; maxX: number; maxY: number }[]
): boolean {
  const hw = (dims.width * 0.5 + shadowPad + 2) * inst.scale;
  const hh = (dims.height * 0.5 + shadowPad + 2) * inst.scale;
  let aabbHw = hw;
  let aabbHh = hh;
  if (inst.rotationRad !== 0) {
    const cos = Math.abs(Math.cos(inst.rotationRad));
    const sin = Math.abs(Math.sin(inst.rotationRad));
    aabbHw = hw * cos + hh * sin;
    aabbHh = hw * sin + hh * cos;
  }
  const sMinX = inst.cx - aabbHw;
  const sMaxX = inst.cx + aabbHw;
  const sMinY = inst.cy - aabbHh;
  const sMaxY = inst.cy + aabbHh;
  for (let i = 0; i < dirtyClips.length; i++) {
    const r = dirtyClips[i];
    if (sMaxX >= r.minX && sMinX <= r.maxX && sMaxY >= r.minY && sMinY <= r.maxY) {
      return true;
    }
  }
  return false;
}

export function drawStickerSelectionOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  instScale = 1,
  displayScale = 1
): void {
  const hw = width / 2;
  const hh = height / 2;
  const eff = Math.max(0.25, instScale * Math.max(0.15, displayScale));
  const drawR = Math.max(7, Math.min(18, 7 / eff));
  const stemOffset = displayScale === 1 ? 26 : Math.max(26, drawR * 2.8);
  const lineW = Math.max(2.5, Math.min(5, 2.5 / Math.max(0.35, eff)));

  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;

  ctx.strokeStyle = '#FF7A1A';
  ctx.lineWidth = lineW;
  ctx.setLineDash([8, 6]);
  ctx.strokeRect(-hw, -hh, width, height);
  ctx.setLineDash([]);

  // Rotate lollipop handle at top center
  ctx.beginPath();
  ctx.moveTo(0, -hh);
  ctx.lineTo(0, -hh - stemOffset);
  ctx.strokeStyle = '#FF7A1A';
  ctx.lineWidth = lineW;
  ctx.stroke();

  const handles: [number, number][] = [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
    [0, -hh - stemOffset],
  ];
  for (const [hx, hy] of handles) {
    ctx.beginPath();
    ctx.arc(hx, hy, drawR, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFDF9';
    ctx.fill();
    ctx.lineWidth = lineW;
    ctx.strokeStyle = '#FF7A1A';
    ctx.stroke();
  }
}
