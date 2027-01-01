/**
 * Reusable storybook SVG vector primitives (`viewBox="0 0 1600 1200"`).
 * Uses `fill="#FCF9F2"` so PaperBeam's `keyOutWhiteOcclusionFills` painter-order
 * occlusion cleanly masks hidden overlap geometry during rasterization.
 */

export function round1(v: number): string {
  const n = Math.round(v * 10) / 10;
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

export function svgPath(d: string, fill: string | null = null): string {
  const f = fill === 'none' ? ' fill="none"' : fill ? ` fill="${fill}"` : '';
  return `<path d="${d}"${f}/>`;
}

function fmtSvgPath(strs: TemplateStringsArray, vals: readonly (number | string)[]): string {
  let out = strs[0];
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i];
    out += (typeof v === 'number' ? round1(v) : v) + strs[i + 1];
  }
  return out;
}

/** Tagged template `<path d="..."/>` auto-rounding interpolated numeric coordinates via `round1()`. */
export function P(strs: TemplateStringsArray, ...vals: (number | string)[]): string {
  return `<path d="${fmtSvgPath(strs, vals)}"/>`;
}

/** Tagged template `<path d="..." fill="none"/>` auto-rounding interpolated numeric coordinates via `round1()`. */
export function PN(strs: TemplateStringsArray, ...vals: (number | string)[]): string {
  return `<path d="${fmtSvgPath(strs, vals)}" fill="none"/>`;
}

export function svgCircle(
  cx: number,
  cy: number,
  r: number,
  fill: string | null = null,
  noStroke = false
): string {
  const f = fill === 'none' ? ' fill="none"' : fill ? ` fill="${fill}"` : '';
  const s = noStroke ? ' stroke="none"' : '';
  return `<circle cx="${round1(cx)}" cy="${round1(cy)}" r="${round1(r)}"${f}${s}/>`;
}

export function svgEllipse(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rotDeg = 0,
  fill: string | null = null
): string {
  const f = fill === 'none' ? ' fill="none"' : fill ? ` fill="${fill}"` : '';
  const tr = rotDeg !== 0 ? ` transform="rotate(${round1(rotDeg)} ${round1(cx)} ${round1(cy)})"` : '';
  return `<ellipse cx="${round1(cx)}" cy="${round1(cy)}" rx="${round1(rx)}" ry="${round1(ry)}"${f}${tr}/>`;
}

export function svgRect(
  x: number,
  y: number,
  w: number,
  h: number,
  rx = 0,
  fill: string | null = null
): string {
  const f = fill === 'none' ? ' fill="none"' : fill ? ` fill="${fill}"` : '';
  const rAttr = rx > 0 ? ` rx="${round1(rx)}"` : '';
  return `<rect x="${round1(x)}" y="${round1(y)}" width="${round1(w)}" height="${round1(h)}"${rAttr}${f}/>`;
}

export function svgStar(cx: number, cy: number, outerR: number, innerR = outerR * 0.46, points = 5): string {
  const segs: string[] = [];
  const step = Math.PI / points;
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const ang = -Math.PI / 2 + i * step;
    const px = cx + Math.cos(ang) * r;
    const py = cy + Math.sin(ang) * r;
    segs.push(`${i === 0 ? 'M' : 'L'}${round1(px)} ${round1(py)}`);
  }
  return P`${segs.join(' ')} Z`;
}

export function svgSparkle(cx: number, cy: number, r: number): string {
  return svgStar(cx, cy, r, r * 0.28, 4);
}

export function svgHeart(cx: number, cy: number, size: number): string {
  const s = size;
  const topY = cy - s * 0.22;
  const botY = cy + s * 0.72;
  return P`M${cx} ${topY} C${cx - s * 0.48} ${cy - s * 0.78} ${cx - s * 0.98} ${cy - s * 0.12} ${cx} ${botY} C${cx + s * 0.98} ${cy - s * 0.12} ${cx + s * 0.48} ${cy - s * 0.78} ${cx} ${topY} Z`;
}

export function svgCloud(cx: number, cy: number, scale = 1): string {
  const s = scale;
  return P`M${cx - 120 * s} ${cy + 36 * s} C${cx - 165 * s} ${cy + 36 * s} ${cx - 172 * s} ${cy - 18 * s} ${cx - 122 * s} ${cy - 28 * s} C${cx - 114 * s} ${cy - 80 * s} ${cx - 38 * s} ${cy - 95 * s} ${cx} ${cy - 54 * s} C${cx + 42 * s} ${cy - 98 * s} ${cx + 122 * s} ${cy - 72 * s} ${cx + 124 * s} ${cy - 20 * s} C${cx + 172 * s} ${cy - 12 * s} ${cx + 168 * s} ${cy + 36 * s} ${cx + 116 * s} ${cy + 36 * s} Z`;
}

export function svgFlower(cx: number, cy: number, scale = 1, petals = 5): string {
  const parts: string[] = [];
  const pDist = 26 * scale;
  const pR = 16 * scale;
  for (let i = 0; i < petals; i++) {
    const a = -Math.PI / 2 + (i * Math.PI * 2) / petals;
    parts.push(svgCircle(cx + Math.cos(a) * pDist, cy + Math.sin(a) * pDist, pR));
  }
  parts.push(svgCircle(cx, cy, 15 * scale));
  return parts.join('');
}

export function svgCrescent(cx: number, cy: number, r: number): string {
  return P`M${cx + r * 0.25} ${cy - r} A${r} ${r} 0 1 0 ${cx + r * 0.25} ${cy + r} A${r * 0.78} ${r * 0.78} 0 1 1 ${cx + r * 0.25} ${cy - r} Z`;
}

export type FaceMood = 'bright' | 'wink' | 'giggle' | 'starry';

export function pickFaceMood(seed: number, variant = ''): FaceMood {
  if (variant === 'jump' || variant === 'playful') return seed % 2 === 0 ? 'giggle' : 'wink';
  if (variant === 'starry') return 'starry';
  const bucket = (seed >>> 3) % 5;
  if (bucket === 1) return 'wink';
  if (bucket === 2) return 'giggle';
  if (bucket === 3) return 'starry';
  return 'bright';
}

export function svgCuteEyes(
  cx: number,
  cy: number,
  spread = 88,
  eyeR = 26,
  lashes = false,
  mood: FaceMood = 'bright'
): string {
  const lx = cx - spread;
  const rx = cx + spread;
  const parts: string[] = [];

  if (mood === 'giggle') {
    parts.push(
      PN`M${lx - eyeR * 0.9} ${cy + eyeR * 0.2} Q${lx} ${cy - eyeR * 0.85} ${lx + eyeR * 0.9} ${cy + eyeR * 0.2}`,
      PN`M${rx - eyeR * 0.9} ${cy + eyeR * 0.2} Q${rx} ${cy - eyeR * 0.85} ${rx + eyeR * 0.9} ${cy + eyeR * 0.2}`,
      svgCircle(lx - eyeR * 0.5, cy + eyeR * 0.95, Math.max(8, eyeR * 0.42)),
      svgCircle(rx + eyeR * 0.5, cy + eyeR * 0.95, Math.max(8, eyeR * 0.42))
    );
    return parts.join('');
  }

  parts.push(svgCircle(lx, cy, eyeR), svgCircle(lx + 4, cy + 2, eyeR * 0.4, '#2B241D', true));
  if (mood === 'starry') {
    parts.push(svgCircle(lx - eyeR * 0.22, cy - eyeR * 0.24, Math.max(4, eyeR * 0.2), '#FCF9F2', true));
  }

  if (mood === 'wink') {
    parts.push(
      PN`M${rx - eyeR * 0.9} ${cy + eyeR * 0.15} Q${rx} ${cy - eyeR * 0.78} ${rx + eyeR * 0.9} ${cy + eyeR * 0.15}`,
      svgCircle(rx + eyeR * 0.4, cy + eyeR * 0.9, Math.max(7, eyeR * 0.36))
    );
  } else {
    parts.push(svgCircle(rx, cy, eyeR), svgCircle(rx - 4, cy + 2, eyeR * 0.4, '#2B241D', true));
    if (mood === 'starry') {
      parts.push(svgCircle(rx - eyeR * 0.22, cy - eyeR * 0.24, Math.max(4, eyeR * 0.2), '#FCF9F2', true));
    }
  }

  if (lashes) {
    parts.push(
      PN`M${lx - eyeR + 2} ${cy - eyeR * 0.55} L${lx - eyeR - 14} ${cy - eyeR * 0.9} M${lx - eyeR * 0.35} ${cy - eyeR} L${lx - eyeR * 0.55} ${cy - eyeR * 1.3}`
    );
    if (mood !== 'wink') {
      parts.push(
        PN`M${rx + eyeR - 2} ${cy - eyeR * 0.55} L${rx + eyeR + 14} ${cy - eyeR * 0.9} M${rx + eyeR * 0.35} ${cy - eyeR} L${rx + eyeR * 0.55} ${cy - eyeR * 1.3}`
      );
    }
  }
  return parts.join('');
}

export function svgSmile(cx: number, cy: number, width = 34, noseOval = false): string {
  const parts: string[] = [];
  if (noseOval) {
    parts.push(svgEllipse(cx, cy - 16, 18, 12));
    parts.push(
      PN`M${cx} ${cy - 4} V${cy + 14} M${cx - width} ${cy + 12} Q${cx - width * 0.45} ${cy + 36} ${cx} ${cy + 14} Q${cx + width * 0.45} ${cy + 36} ${cx + width} ${cy + 12}`
    );
  } else {
    parts.push(PN`M${cx - width} ${cy} Q${cx} ${cy + width * 0.9} ${cx + width} ${cy}`);
  }
  return parts.join('');
}

export function svgToadstool(cx: number, groundY: number, scale = 1, spots = true): string {
  const s = scale;
  const capY = groundY - 120 * s;
  const parts: string[] = [
    P`M${cx - 32 * s} ${capY + 12 * s} Q${cx - 40 * s} ${groundY - 40 * s} ${cx - 46 * s} ${groundY} H${cx + 46 * s} Q${cx + 40 * s} ${groundY - 40 * s} ${cx + 32 * s} ${capY + 12 * s} Z`,
    P`M${cx - 108 * s} ${capY + 14 * s} C${cx - 115 * s} ${capY - 82 * s} ${cx + 115 * s} ${capY - 82 * s} ${cx + 108 * s} ${capY + 14 * s} Z`,
  ];
  if (spots) {
    parts.push(
      svgCircle(cx - 46 * s, capY - 22 * s, 18 * s),
      svgCircle(cx + 44 * s, capY - 18 * s, 16 * s),
      svgCircle(cx, capY - 44 * s, 21 * s)
    );
  }
  return parts.join('');
}

export function svgSunWithRays(
  cx: number,
  cy: number,
  r: number,
  rayCount = 8,
  innerPad = 14,
  outerPad = 38
): string {
  const parts: string[] = [svgCircle(cx, cy, r)];
  for (let i = 0; i < rayCount; i++) {
    const a = (i * Math.PI * 2) / rayCount;
    const x1 = cx + Math.cos(a) * (r + innerPad);
    const y1 = cy + Math.sin(a) * (r + innerPad);
    const x2 = cx + Math.cos(a) * (r + outerPad);
    const y2 = cy + Math.sin(a) * (r + outerPad);
    parts.push(PN`M${x1} ${y1} L${x2} ${y2}`);
  }
  return parts.join('');
}

const KELP_STYLE = {
  landscape: { hb: 18, c1: 38, c2x: 12, c2y: 45, c3x: 34, c3y: 35, c4x: 32, c4y: 15 },
  portrait: { hb: 16, c1: 34, c2x: 10, c2y: 42, c3x: 30, c3y: 34, c4x: 28, c4y: 14 },
  adaptive: { hb: 16, c1: 34, c2x: 10, c2y: 38, c3x: 30, c3y: 30, c4x: 28, c4y: 12 },
} as const;

export function svgKelpFrond(
  baseX: number,
  baseY: number,
  height: number,
  lean: number,
  style: keyof typeof KELP_STYLE = 'landscape'
): string {
  const k = KELP_STYLE[style];
  const topY = baseY - height;
  const midY = baseY - height * 0.52;
  return P`M${baseX - k.hb} ${baseY} C${baseX - k.c1 + lean * 0.4} ${midY} ${baseX - k.c2x + lean} ${topY + k.c2y} ${baseX + lean} ${topY} C${baseX + k.c3x + lean} ${topY + k.c3y} ${baseX + k.c4x + lean * 0.5} ${midY + k.c4y} ${baseX + k.hb} ${baseY} Z`;
}

export function svgHorizonBand(w: number, h: number, baseY: number, amp: number, peaks = 2): string {
  const x0 = -24;
  const x1 = w + 24;
  const segW = (x1 - x0) / peaks;
  let d = `M${x0} ${round1(baseY)}`;
  for (let i = 0; i < peaks; i++) {
    const cx = x0 + segW * (i + 0.5);
    const ex = x0 + segW * (i + 1);
    const dir = i % 2 === 0 ? -1 : 1;
    d += ` Q${round1(cx)} ${round1(baseY + dir * amp)} ${round1(ex)} ${round1(baseY)}`;
  }
  return P`${d} V${h + 24} H${x0} Z`;
}
