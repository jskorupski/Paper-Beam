import { round1 } from './svg-primitives';

function round3(v: number): string {
  const n = Math.round(v * 1000) / 1000;
  return Number.isInteger(n) ? String(n) : String(n);
}

export interface SvgRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
}

export interface BuiltProceduralScene {
  title: string;
  backdropSvg: string;
  svgBody: string;
  heroSvg: string;
  sidePropSvg: string;
  accentSvg: string;
  foregroundSvg: string;
  isWide: boolean;
  grounded: boolean;
  propKind: 'floating' | 'grounded';
}

interface BoundsAcc {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  hasPoints: boolean;
}

function addPoint(acc: BoundsAcc, x: number, y: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  if (!acc.hasPoints) {
    acc.minX = x;
    acc.maxX = x;
    acc.minY = y;
    acc.maxY = y;
    acc.hasPoints = true;
    return;
  }
  if (x < acc.minX) acc.minX = x;
  if (x > acc.maxX) acc.maxX = x;
  if (y < acc.minY) acc.minY = y;
  if (y > acc.maxY) acc.maxY = y;
}

function parseAttrNum(attrs: string, name: string, fallback = 0): number {
  const re = new RegExp(`\\b${name}="([^"]+)"`);
  const m = attrs.match(re);
  if (!m) return fallback;
  const n = Number.parseFloat(m[1]);
  return Number.isFinite(n) ? n : fallback;
}

function parseAttrStr(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}="([^"]+)"`);
  const m = attrs.match(re);
  return m ? m[1] : null;
}

function parseRotate(attrs: string): { rad: number; ox: number; oy: number } | null {
  const tr = parseAttrStr(attrs, 'transform');
  if (!tr) return null;
  const m = tr.match(
    /rotate\(\s*([+-]?\d*\.?\d+(?:e[+-]?\d+)?)(?:[\s,]+([+-]?\d*\.?\d+(?:e[+-]?\d+)?)[\s,]+([+-]?\d*\.?\d+(?:e[+-]?\d+)?))?\s*\)/i
  );
  if (!m) return null;
  const deg = Number.parseFloat(m[1]);
  if (!Number.isFinite(deg)) return null;
  const ox = m[2] !== undefined ? Number.parseFloat(m[2]) : 0;
  const oy = m[3] !== undefined ? Number.parseFloat(m[3]) : 0;
  return { rad: (deg * Math.PI) / 180, ox: Number.isFinite(ox) ? ox : 0, oy: Number.isFinite(oy) ? oy : 0 };
}

function rotatePoint(x: number, y: number, rad: number, ox: number, oy: number): [number, number] {
  const dx = x - ox;
  const dy = y - oy;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [ox + dx * c - dy * s, oy + dx * s + dy * c];
}

function sampleCubic(
  acc: BoundsAcc,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number
): void {
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x = mt * mt * mt * x0 + 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t * x3;
    const y = mt * mt * mt * y0 + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t * y3;
    addPoint(acc, x, y);
  }
}

function sampleQuad(
  acc: BoundsAcc,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): void {
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x = mt * mt * x0 + 2 * mt * t * x1 + t * t * x2;
    const y = mt * mt * y0 + 2 * mt * t * y1 + t * t * y2;
    addPoint(acc, x, y);
  }
}

function vectorAngle(ux: number, uy: number, vx: number, vy: number): number {
  const dot = ux * vx + uy * vy;
  const mag = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  if (mag === 0) return 0;
  const cos = Math.max(-1, Math.min(1, dot / mag));
  const ang = Math.acos(cos);
  return ux * vy - uy * vx < 0 ? -ang : ang;
}

/** W3C SVG F.6.5 endpoint-to-center elliptical arc sampling. */
function sampleArc(
  acc: BoundsAcc,
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  xAxisRotDeg: number,
  largeArcFlag: number,
  sweepFlag: number,
  x2: number,
  y2: number
): void {
  if (x1 === x2 && y1 === y2) return;
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0) {
    addPoint(acc, x2, y2);
    return;
  }
  const phi = (xAxisRotDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx2 = (x1 - x2) * 0.5;
  const dy2 = (y1 - y2) * 0.5;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const x1p2 = x1p * x1p;
  const y1p2 = y1p * y1p;
  const lambda = x1p2 / rx2 + y1p2 / ry2;
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
  }

  const rxs = rx * rx;
  const rys = ry * ry;
  const num = Math.max(0, rxs * rys - rxs * y1p2 - rys * x1p2);
  const den = rxs * y1p2 + rys * x1p2;
  const sign = largeArcFlag === sweepFlag ? -1 : 1;
  const coef = den > 0 ? sign * Math.sqrt(num / den) : 0;
  const cxp = coef * ((rx * y1p) / ry);
  const cyp = coef * (-(ry * x1p) / rx);

  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) * 0.5;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) * 0.5;

  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;
  const theta1 = vectorAngle(1, 0, ux, uy);
  let dTheta = vectorAngle(ux, uy, vx, vy);
  if (sweepFlag === 0 && dTheta > 0) dTheta -= Math.PI * 2;
  if (sweepFlag === 1 && dTheta < 0) dTheta += Math.PI * 2;

  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    const ang = theta1 + (dTheta * i) / steps;
    const ca = Math.cos(ang) * rx;
    const sa = Math.sin(ang) * ry;
    addPoint(acc, cosPhi * ca - sinPhi * sa + cx, sinPhi * ca + cosPhi * sa + cy);
  }
}

class PathReader {
  #src: string;
  #idx = 0;

  constructor(src: string) {
    this.#src = src;
  }

  skipSep(): void {
    while (this.#idx < this.#src.length) {
      const ch = this.#src[this.#idx];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ',') {
        this.#idx++;
      } else {
        break;
      }
    }
  }

  eof(): boolean {
    this.skipSep();
    return this.#idx >= this.#src.length;
  }

  peekCommand(): string | null {
    this.skipSep();
    if (this.#idx >= this.#src.length) return null;
    const ch = this.#src[this.#idx];
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) {
      return ch;
    }
    return null;
  }

  readCommand(): string | null {
    const ch = this.peekCommand();
    if (ch) this.#idx++;
    return ch;
  }

  readNumber(): number | null {
    this.skipSep();
    const rest = this.#src.slice(this.#idx);
    const m = rest.match(/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i);
    if (!m) return null;
    this.#idx += m[0].length;
    const n = Number.parseFloat(m[0]);
    return Number.isFinite(n) ? n : null;
  }

  readFlag(): number | null {
    this.skipSep();
    if (this.#idx >= this.#src.length) return null;
    const ch = this.#src[this.#idx];
    if (ch === '0' || ch === '1') {
      this.#idx++;
      return ch === '1' ? 1 : 0;
    }
    return null;
  }
}

function accumulatePath(acc: BoundsAcc, d: string): void {
  const r = new PathReader(d);
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;

  while (!r.eof()) {
    const nextCmd = r.peekCommand();
    if (nextCmd) {
      cmd = r.readCommand() ?? cmd;
    } else if (!cmd) {
      break;
    }

    if (cmd === 'Z' || cmd === 'z') {
      cx = sx;
      cy = sy;
      cmd = '';
      continue;
    }

    const isRel = cmd >= 'a' && cmd <= 'z';
    const upper = cmd.toUpperCase();

    if (upper === 'M') {
      const x = r.readNumber();
      const y = r.readNumber();
      if (x === null || y === null) break;
      cx = isRel ? cx + x : x;
      cy = isRel ? cy + y : y;
      sx = cx;
      sy = cy;
      addPoint(acc, cx, cy);
      cmd = isRel ? 'l' : 'L';
    } else if (upper === 'L') {
      const x = r.readNumber();
      const y = r.readNumber();
      if (x === null || y === null) break;
      cx = isRel ? cx + x : x;
      cy = isRel ? cy + y : y;
      addPoint(acc, cx, cy);
    } else if (upper === 'H') {
      const x = r.readNumber();
      if (x === null) break;
      cx = isRel ? cx + x : x;
      addPoint(acc, cx, cy);
    } else if (upper === 'V') {
      const y = r.readNumber();
      if (y === null) break;
      cy = isRel ? cy + y : y;
      addPoint(acc, cx, cy);
    } else if (upper === 'C') {
      const x1 = r.readNumber();
      const y1 = r.readNumber();
      const x2 = r.readNumber();
      const y2 = r.readNumber();
      const x = r.readNumber();
      const y = r.readNumber();
      if (x1 === null || y1 === null || x2 === null || y2 === null || x === null || y === null) break;
      const ax1 = isRel ? cx + x1 : x1;
      const ay1 = isRel ? cy + y1 : y1;
      const ax2 = isRel ? cx + x2 : x2;
      const ay2 = isRel ? cy + y2 : y2;
      const ax = isRel ? cx + x : x;
      const ay = isRel ? cy + y : y;
      sampleCubic(acc, cx, cy, ax1, ay1, ax2, ay2, ax, ay);
      cx = ax;
      cy = ay;
    } else if (upper === 'Q') {
      const x1 = r.readNumber();
      const y1 = r.readNumber();
      const x = r.readNumber();
      const y = r.readNumber();
      if (x1 === null || y1 === null || x === null || y === null) break;
      const ax1 = isRel ? cx + x1 : x1;
      const ay1 = isRel ? cy + y1 : y1;
      const ax = isRel ? cx + x : x;
      const ay = isRel ? cy + y : y;
      sampleQuad(acc, cx, cy, ax1, ay1, ax, ay);
      cx = ax;
      cy = ay;
    } else if (upper === 'A') {
      const rx = r.readNumber();
      const ry = r.readNumber();
      const rot = r.readNumber();
      const laf = r.readFlag();
      const sf = r.readFlag();
      const x = r.readNumber();
      const y = r.readNumber();
      if (
        rx === null ||
        ry === null ||
        rot === null ||
        laf === null ||
        sf === null ||
        x === null ||
        y === null
      ) {
        break;
      }
      const ax = isRel ? cx + x : x;
      const ay = isRel ? cy + y : y;
      sampleArc(acc, cx, cy, rx, ry, rot, laf, sf, ax, ay);
      cx = ax;
      cy = ay;
    } else {
      break;
    }
  }
}

/**
 * Computes a tight axis-aligned bounding box for SVG markup containing
 * `<circle>`, `<ellipse>`, `<rect>`, `<line>`, and `<path>` elements.
 */
export function computeSvgBounds(svg: string): SvgRect | null {
  const acc: BoundsAcc = { minX: 0, minY: 0, maxX: 0, maxY: 0, hasPoints: false };
  const tagRe = /<(circle|ellipse|rect|line|path)\b([^>]*?)\/?>/gi;
  let match = tagRe.exec(svg);
  while (match !== null) {
    const tag = match[1].toLowerCase();
    const attrs = match[2];
    if (tag === 'circle') {
      const cx = parseAttrNum(attrs, 'cx');
      const cy = parseAttrNum(attrs, 'cy');
      const rad = Math.abs(parseAttrNum(attrs, 'r'));
      addPoint(acc, cx - rad, cy - rad);
      addPoint(acc, cx + rad, cy + rad);
    } else if (tag === 'ellipse') {
      let cx = parseAttrNum(attrs, 'cx');
      let cy = parseAttrNum(attrs, 'cy');
      const rx = Math.abs(parseAttrNum(attrs, 'rx'));
      const ry = Math.abs(parseAttrNum(attrs, 'ry'));
      const rot = parseRotate(attrs);
      if (rot) {
        [cx, cy] = rotatePoint(cx, cy, rot.rad, rot.ox, rot.oy);
        const c = Math.cos(rot.rad);
        const s = Math.sin(rot.rad);
        const hw = Math.hypot(rx * c, ry * s);
        const hh = Math.hypot(rx * s, ry * c);
        addPoint(acc, cx - hw, cy - hh);
        addPoint(acc, cx + hw, cy + hh);
      } else {
        addPoint(acc, cx - rx, cy - ry);
        addPoint(acc, cx + rx, cy + ry);
      }
    } else if (tag === 'rect') {
      const x = parseAttrNum(attrs, 'x');
      const y = parseAttrNum(attrs, 'y');
      const w = parseAttrNum(attrs, 'width');
      const h = parseAttrNum(attrs, 'height');
      const rot = parseRotate(attrs);
      const corners: [number, number][] = [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h],
      ];
      for (const [px, py] of corners) {
        const [rx, ry] = rot ? rotatePoint(px, py, rot.rad, rot.ox, rot.oy) : [px, py];
        addPoint(acc, rx, ry);
      }
    } else if (tag === 'line') {
      addPoint(acc, parseAttrNum(attrs, 'x1'), parseAttrNum(attrs, 'y1'));
      addPoint(acc, parseAttrNum(attrs, 'x2'), parseAttrNum(attrs, 'y2'));
    } else if (tag === 'path') {
      const d = parseAttrStr(attrs, 'd');
      if (d) accumulatePath(acc, d);
    }
    match = tagRe.exec(svg);
  }
  if (!acc.hasPoints) return null;
  const width = Math.max(0, acc.maxX - acc.minX);
  const height = Math.max(0, acc.maxY - acc.minY);
  return {
    minX: acc.minX,
    minY: acc.minY,
    maxX: acc.maxX,
    maxY: acc.maxY,
    width,
    height,
    cx: (acc.minX + acc.maxX) * 0.5,
    cy: (acc.minY + acc.maxY) * 0.5,
  };
}

export function rectsIntersect(a: SvgRect, b: SvgRect, pad = 0): boolean {
  return a.minX - pad < b.maxX && a.maxX + pad > b.minX && a.minY - pad < b.maxY && a.maxY + pad > b.minY;
}

export interface HeroPlacement {
  scale: number;
  tx: number;
  ty: number;
  heroRect: SvgRect;
  heroStroke: number;
  transform: string;
}

export function computeHeroPlacement(opts: {
  heroBounds: SvgRect;
  safeLeft: number;
  safeRight: number;
  safeTop: number;
  safeBottom: number;
  grounded: boolean;
  groundAnchorY: number;
  maxScale: number;
  targetStroke: number;
  anchorCenterX?: number;
}): HeroPlacement {
  const {
    heroBounds,
    safeLeft,
    safeRight,
    safeTop,
    safeBottom,
    grounded,
    groundAnchorY,
    maxScale,
    targetStroke,
    anchorCenterX,
  } = opts;
  const safeW = Math.max(1, safeRight - safeLeft);
  const safeH = Math.max(1, safeBottom - safeTop);
  const targetCenterX = anchorCenterX ?? heroBounds.cx;
  const fitW =
    anchorCenterX !== undefined
      ? Math.max(1, 2 * Math.max(anchorCenterX - heroBounds.minX, heroBounds.maxX - anchorCenterX))
      : Math.max(1, heroBounds.width);
  const rawScale = Math.min(safeW / fitW, safeH / Math.max(1, heroBounds.height), maxScale);
  const scale = Math.round(rawScale * 1000) / 1000;
  const tx = Math.round(((safeLeft + safeRight) * 0.5 - targetCenterX * scale) * 10) / 10;
  let ty = Math.round(((safeTop + safeBottom) * 0.5 - heroBounds.cy * scale) * 10) / 10;
  if (grounded) {
    ty = Math.round((groundAnchorY - heroBounds.maxY * scale) * 10) / 10;
    const minYAfter = heroBounds.minY * scale + ty;
    const maxYAfter = heroBounds.maxY * scale + ty;
    if (maxYAfter > safeBottom) {
      ty = Math.round((ty - (maxYAfter - safeBottom)) * 10) / 10;
    }
    if (heroBounds.minY * scale + ty < safeTop) {
      ty = Math.round((safeTop - heroBounds.minY * scale) * 10) / 10;
    }
    if (minYAfter < safeTop && maxYAfter - minYAfter <= safeH) {
      ty = Math.round((safeTop - heroBounds.minY * scale) * 10) / 10;
    }
  }
  const minX = heroBounds.minX * scale + tx;
  const minY = heroBounds.minY * scale + ty;
  const maxX = heroBounds.maxX * scale + tx;
  const maxY = heroBounds.maxY * scale + ty;
  const heroRect: SvgRect = {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
  };
  const heroStroke = Number(round1(Math.max(5.5, Math.min(16, targetStroke / Math.max(0.45, scale)))));
  return {
    scale,
    tx,
    ty,
    heroRect,
    heroStroke,
    transform: `translate(${round1(tx)} ${round1(ty)}) scale(${round3(scale)})`,
  };
}

export function placeNonOverlappingSideProp(opts: {
  propSvg: string;
  propKind: 'floating' | 'grounded';
  canvasW: number;
  canvasH: number;
  heroRect: SvgRect;
  heroScale: number;
  skyBottomY: number;
  groundY: number;
  sunOnLeft: boolean;
  targetStroke: number;
  avoidBottomRightReroll: boolean;
  preferBesideHero: boolean;
}): string {
  const {
    propSvg,
    propKind,
    canvasW,
    canvasH,
    heroRect,
    heroScale,
    skyBottomY,
    groundY,
    sunOnLeft,
    targetStroke,
    avoidBottomRightReroll,
    preferBesideHero,
  } = opts;
  if (!propSvg) return '';
  const pb = computeSvgBounds(propSvg);
  if (!pb || pb.width < 1 || pb.height < 1) return '';

  const pad = Math.max(14, canvasW * 0.015);
  const marginX = Math.max(24, canvasW * 0.035);
  const marginY = Math.max(24, canvasH * 0.03);
  const rerollBox: SvgRect = {
    minX: canvasW * 0.73,
    minY: canvasH * 0.83,
    maxX: canvasW,
    maxY: canvasH,
    width: canvasW * 0.27,
    height: canvasH * 0.17,
    cx: canvasW * 0.865,
    cy: canvasH * 0.915,
  };

  interface Slot {
    cx: number;
    cy: number;
    maxW: number;
    maxH: number;
    maxScale: number;
  }
  const slots: Slot[] = [];

  if (preferBesideHero) {
    const rightSpace = canvasW - marginX - (heroRect.maxX + pad);
    const leftSpace = heroRect.minX - pad - marginX;
    const baseMaxH = canvasH * 0.34;
    const maxScale = heroScale * 0.92;
    const targetY =
      propKind === 'grounded'
        ? Math.min(canvasH - marginY - baseMaxH * 0.5, Math.max(groundY, heroRect.maxY) - baseMaxH * 0.36)
        : Math.max(marginY + baseMaxH * 0.5, heroRect.cy - heroRect.height * 0.08);
    if (rightSpace >= 48) {
      slots.push({
        cx: heroRect.maxX + pad + Math.min(rightSpace * 0.45, Math.max(50, canvasW * 0.11)),
        cy: targetY,
        maxW: rightSpace,
        maxH: baseMaxH,
        maxScale,
      });
    }
    if (leftSpace >= 48) {
      slots.push({
        cx: heroRect.minX - pad - Math.min(leftSpace * 0.45, Math.max(50, canvasW * 0.11)),
        cy: targetY,
        maxW: leftSpace,
        maxH: baseMaxH,
        maxScale,
      });
    }
    // High corners as fallback when hero fills horizontal space
    slots.push(
      {
        cx: canvasW * 0.88,
        cy: Math.max(marginY + baseMaxH * 0.35, skyBottomY),
        maxW: canvasW * 0.16,
        maxH: canvasH * 0.24,
        maxScale: heroScale * 0.72,
      },
      {
        cx: canvasW * 0.12,
        cy: Math.max(marginY + baseMaxH * 0.35, skyBottomY),
        maxW: canvasW * 0.16,
        maxH: canvasH * 0.24,
        maxScale: heroScale * 0.72,
      }
    );
  } else {
    const maxW = canvasW * 0.24;
    const maxH = canvasH * 0.13;
    const maxScale = heroScale * 0.78;
    const upperY = Math.max(marginY + maxH * 0.5, skyBottomY - maxH * 0.3);
    const groundSlotY = Math.min(
      canvasH - marginY - maxH * 0.5,
      Math.max(groundY + pad * 0.5, heroRect.maxY + pad + maxH * 0.45)
    );
    const oppX = sunOnLeft ? canvasW * 0.81 : canvasW * 0.19;
    const sameX = sunOnLeft ? canvasW * 0.19 : canvasW * 0.81;

    if (propKind === 'floating') {
      slots.push(
        { cx: oppX, cy: upperY, maxW, maxH, maxScale },
        { cx: sameX, cy: upperY, maxW, maxH, maxScale },
        {
          cx: canvasW * 0.5,
          cy: Math.max(marginY + maxH * 0.5, Math.min(upperY, heroRect.minY - pad - maxH * 0.5)),
          maxW,
          maxH,
          maxScale,
        },
        { cx: canvasW * 0.22, cy: groundSlotY, maxW, maxH, maxScale }
      );
    } else {
      const sideGroundY = Math.min(
        canvasH - marginY - maxH * 0.5,
        Math.max(groundY, heroRect.maxY) - maxH * 0.45
      );
      slots.push(
        { cx: canvasW * 0.22, cy: groundSlotY, maxW, maxH, maxScale },
        { cx: canvasW * 0.48, cy: groundSlotY, maxW, maxH, maxScale },
        {
          cx: Math.max(marginX + maxW * 0.5, heroRect.minX - pad - maxW * 0.45),
          cy: sideGroundY,
          maxW,
          maxH,
          maxScale,
        },
        {
          cx: Math.min(canvasW - marginX - maxW * 0.5, heroRect.maxX + pad + maxW * 0.45),
          cy: sideGroundY,
          maxW,
          maxH,
          maxScale,
        }
      );
    }
  }

  for (const slot of slots) {
    if (slot.maxW < 36 || slot.maxH < 36) continue;
    const rawScale = Math.min(slot.maxScale, slot.maxW / pb.width, slot.maxH / pb.height);
    if (rawScale < 0.28) continue;
    const scale = Math.round(rawScale * 1000) / 1000;
    const w = pb.width * scale;
    const h = pb.height * scale;
    let cx = slot.cx;
    let cy = slot.cy;
    if (cx - w * 0.5 < marginX) cx = marginX + w * 0.5;
    if (cx + w * 0.5 > canvasW - marginX) cx = canvasW - marginX - w * 0.5;
    if (cy - h * 0.5 < marginY) cy = marginY + h * 0.5;
    if (cy + h * 0.5 > canvasH - marginY) cy = canvasH - marginY - h * 0.5;

    const tx = Math.round((cx - pb.cx * scale) * 10) / 10;
    const ty = Math.round((cy - pb.cy * scale) * 10) / 10;
    const placed: SvgRect = {
      minX: pb.minX * scale + tx,
      minY: pb.minY * scale + ty,
      maxX: pb.maxX * scale + tx,
      maxY: pb.maxY * scale + ty,
      width: w,
      height: h,
      cx: pb.cx * scale + tx,
      cy: pb.cy * scale + ty,
    };
    if (rectsIntersect(placed, heroRect, pad)) continue;
    if (avoidBottomRightReroll && rectsIntersect(placed, rerollBox, 0)) continue;
    if (placed.minX < marginX - 1 || placed.maxX > canvasW - marginX + 1) continue;
    if (placed.minY < marginY - 1 || placed.maxY > canvasH - marginY + 1) continue;

    const propStroke = round1(Math.max(5.5, Math.min(16, targetStroke / Math.max(0.45, scale))));
    return `<g stroke="#2B241D" stroke-width="${propStroke}" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2" transform="translate(${round1(tx)} ${round1(ty)}) scale(${round3(scale)})">${propSvg}</g>`;
  }

  return '';
}
