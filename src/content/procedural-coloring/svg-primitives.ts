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
  return svgPath(`${segs.join(' ')} Z`);
}

export function svgSparkle(cx: number, cy: number, r: number): string {
  return svgStar(cx, cy, r, r * 0.28, 4);
}

export function svgHeart(cx: number, cy: number, size: number): string {
  const s = size;
  const topY = cy - s * 0.22;
  const botY = cy + s * 0.72;
  return svgPath(
    `M${round1(cx)} ${round1(topY)} ` +
      `C${round1(cx - s * 0.48)} ${round1(cy - s * 0.78)} ${round1(cx - s * 0.98)} ${round1(cy - s * 0.12)} ${round1(cx)} ${round1(botY)} ` +
      `C${round1(cx + s * 0.98)} ${round1(cy - s * 0.12)} ${round1(cx + s * 0.48)} ${round1(cy - s * 0.78)} ${round1(cx)} ${round1(topY)} Z`
  );
}

export function svgCloud(cx: number, cy: number, scale = 1): string {
  const s = scale;
  return svgPath(
    `M${round1(cx - 120 * s)} ${round1(cy + 36 * s)} ` +
      `C${round1(cx - 165 * s)} ${round1(cy + 36 * s)} ${round1(cx - 172 * s)} ${round1(cy - 18 * s)} ${round1(cx - 122 * s)} ${round1(cy - 28 * s)} ` +
      `C${round1(cx - 114 * s)} ${round1(cy - 80 * s)} ${round1(cx - 38 * s)} ${round1(cy - 95 * s)} ${round1(cx)} ${round1(cy - 54 * s)} ` +
      `C${round1(cx + 42 * s)} ${round1(cy - 98 * s)} ${round1(cx + 122 * s)} ${round1(cy - 72 * s)} ${round1(cx + 124 * s)} ${round1(cy - 20 * s)} ` +
      `C${round1(cx + 172 * s)} ${round1(cy - 12 * s)} ${round1(cx + 168 * s)} ${round1(cy + 36 * s)} ${round1(cx + 116 * s)} ${round1(cy + 36 * s)} Z`
  );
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
  return svgPath(
    `M${round1(cx + r * 0.25)} ${round1(cy - r)} ` +
      `A${round1(r)} ${round1(r)} 0 1 0 ${round1(cx + r * 0.25)} ${round1(cy + r)} ` +
      `A${round1(r * 0.78)} ${round1(r * 0.78)} 0 1 1 ${round1(cx + r * 0.25)} ${round1(cy - r)} Z`
  );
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
      svgPath(
        `M${round1(lx - eyeR * 0.9)} ${round1(cy + eyeR * 0.2)} Q${round1(lx)} ${round1(cy - eyeR * 0.85)} ${round1(lx + eyeR * 0.9)} ${round1(cy + eyeR * 0.2)}`,
        'none'
      ),
      svgPath(
        `M${round1(rx - eyeR * 0.9)} ${round1(cy + eyeR * 0.2)} Q${round1(rx)} ${round1(cy - eyeR * 0.85)} ${round1(rx + eyeR * 0.9)} ${round1(cy + eyeR * 0.2)}`,
        'none'
      ),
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
      svgPath(
        `M${round1(rx - eyeR * 0.9)} ${round1(cy + eyeR * 0.15)} Q${round1(rx)} ${round1(cy - eyeR * 0.78)} ${round1(rx + eyeR * 0.9)} ${round1(cy + eyeR * 0.15)}`,
        'none'
      ),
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
      svgPath(
        `M${round1(lx - eyeR + 2)} ${round1(cy - eyeR * 0.55)} L${round1(lx - eyeR - 14)} ${round1(cy - eyeR * 0.9)} ` +
          `M${round1(lx - eyeR * 0.35)} ${round1(cy - eyeR)} L${round1(lx - eyeR * 0.55)} ${round1(cy - eyeR * 1.3)}`,
        'none'
      )
    );
    if (mood !== 'wink') {
      parts.push(
        svgPath(
          `M${round1(rx + eyeR - 2)} ${round1(cy - eyeR * 0.55)} L${round1(rx + eyeR + 14)} ${round1(cy - eyeR * 0.9)} ` +
            `M${round1(rx + eyeR * 0.35)} ${round1(cy - eyeR)} L${round1(rx + eyeR * 0.55)} ${round1(cy - eyeR * 1.3)}`,
          'none'
        )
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
      svgPath(
        `M${round1(cx)} ${round1(cy - 4)} V${round1(cy + 14)} ` +
          `M${round1(cx - width)} ${round1(cy + 12)} Q${round1(cx - width * 0.45)} ${round1(cy + 36)} ${round1(cx)} ${round1(cy + 14)} ` +
          `Q${round1(cx + width * 0.45)} ${round1(cy + 36)} ${round1(cx + width)} ${round1(cy + 12)}`,
        'none'
      )
    );
  } else {
    parts.push(
      svgPath(
        `M${round1(cx - width)} ${round1(cy)} Q${round1(cx)} ${round1(cy + width * 0.9)} ${round1(cx + width)} ${round1(cy)}`,
        'none'
      )
    );
  }
  return parts.join('');
}

export function svgToadstool(cx: number, groundY: number, scale = 1, spots = true): string {
  const s = scale;
  const capY = groundY - 120 * s;
  const parts: string[] = [
    svgPath(
      `M${round1(cx - 32 * s)} ${round1(capY + 12 * s)} ` +
        `Q${round1(cx - 40 * s)} ${round1(groundY - 40 * s)} ${round1(cx - 46 * s)} ${round1(groundY)} ` +
        `H${round1(cx + 46 * s)} ` +
        `Q${round1(cx + 40 * s)} ${round1(groundY - 40 * s)} ${round1(cx + 32 * s)} ${round1(capY + 12 * s)} Z`
    ),
    svgPath(
      `M${round1(cx - 108 * s)} ${round1(capY + 14 * s)} ` +
        `C${round1(cx - 115 * s)} ${round1(capY - 82 * s)} ${round1(cx + 115 * s)} ${round1(capY - 82 * s)} ${round1(cx + 108 * s)} ${round1(capY + 14 * s)} Z`
    ),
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
    parts.push(svgPath(`M${round1(x1)} ${round1(y1)} L${round1(x2)} ${round1(y2)}`, 'none'));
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
  return svgPath(
    `M${round1(baseX - k.hb)} ${round1(baseY)} ` +
      `C${round1(baseX - k.c1 + lean * 0.4)} ${round1(midY)} ${round1(baseX - k.c2x + lean)} ${round1(topY + k.c2y)} ${round1(baseX + lean)} ${round1(topY)} ` +
      `C${round1(baseX + k.c3x + lean)} ${round1(topY + k.c3y)} ${round1(baseX + k.c4x + lean * 0.5)} ${round1(midY + k.c4y)} ${round1(baseX + k.hb)} ${round1(baseY)} Z`
  );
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
  return svgPath(`${d} V${h + 24} H${x0} Z`);
}
