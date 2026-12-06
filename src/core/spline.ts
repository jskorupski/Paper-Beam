import type { QuantizedPoint } from './types';

/**
 * Quantizes logical canvas coordinates to `0.25px` fixed-point BEFORE live rendering
 * so live strokes and Movie Replay consume identical coordinates (`REPLAY-DET-01`).
 */
export function quantizeCoord(value: number): number {
  return Math.round(value * 4) / 4;
}

export function quantizePoint(
  x: number,
  y: number,
  p: number,
  t: number,
  a: number,
  dt: number
): QuantizedPoint {
  return {
    x: quantizeCoord(x),
    y: quantizeCoord(y),
    p: Math.round(Math.max(0, Math.min(1, p)) * 1000) / 1000,
    t: Math.round(Math.max(0, Math.min(1, t)) * 100) / 100,
    a: Math.round(a * 100) / 100,
    dt: Math.max(0, Math.round(dt)),
  };
}

export interface SampledDab {
  x: number;
  y: number;
  p: number;
  t: number;
  a: number;
  arcDist: number;
  velocityPxPerMs: number;
}

function catmullAlphaPoint(
  p0: QuantizedPoint,
  p1: QuantizedPoint,
  p2: QuantizedPoint,
  p3: QuantizedPoint,
  u: number
): { x: number; y: number } {
  const alpha = 0.5;
  const distPow = (ax: number, ay: number, bx: number, by: number): number => {
    const d = Math.hypot(bx - ax, by - ay);
    return Math.max(0.001, d ** alpha);
  };
  const t0 = 0;
  const t1 = t0 + distPow(p0.x, p0.y, p1.x, p1.y);
  const t2 = t1 + distPow(p1.x, p1.y, p2.x, p2.y);
  const t3 = t2 + distPow(p2.x, p2.y, p3.x, p3.y);

  const t = t1 + (t2 - t1) * u;
  const lerpPt = (
    ax: number,
    ay: number,
    bx: number,
    by: number,
    ta: number,
    tb: number
  ): { x: number; y: number } => {
    const w = tb === ta ? 0 : (t - ta) / (tb - ta);
    return { x: ax + (bx - ax) * w, y: ay + (by - ay) * w };
  };

  const a1 = lerpPt(p0.x, p0.y, p1.x, p1.y, t0, t1);
  const a2 = lerpPt(p1.x, p1.y, p2.x, p2.y, t1, t2);
  const a3 = lerpPt(p2.x, p2.y, p3.x, p3.y, t2, t3);
  const b1 = lerpPt(a1.x, a1.y, a2.x, a2.y, t0, t2);
  const b2 = lerpPt(a2.x, a2.y, a3.x, a3.y, t1, t3);
  return lerpPt(b1.x, b1.y, b2.x, b2.y, t1, t2);
}

/**
 * Samples one Catmull-Rom segment `[p1 -> p2]` using exact incoming `carry` and `arcDist`,
 * guaranteeing bit-identical output between live incremental strokes and full-stroke replay.
 */
export function sampleSegmentDabs(
  p0: QuantizedPoint,
  p1: QuantizedPoint,
  p2: QuantizedPoint,
  p3: QuantizedPoint,
  stepPx: number,
  carryIn: number,
  arcDistIn: number
): { dabs: SampledDab[]; nextCarry: number; nextArcDist: number } {
  const safeStep = Math.max(1, stepPx);
  const chord = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const subSteps = Math.max(4, Math.min(64, Math.ceil((chord * 2) / safeStep)));
  const dtMs = Math.max(1, p2.dt - p1.dt);
  const segVel = chord / dtMs;

  const dabs: SampledDab[] = [];
  let carry = carryIn;
  let totalArc = arcDistIn;
  let prevX = p1.x;
  let prevY = p1.y;

  for (let s = 1; s <= subSteps; s++) {
    const u = s / subSteps;
    const pos = catmullAlphaPoint(p0, p1, p2, p3, u);
    const segLen = Math.hypot(pos.x - prevX, pos.y - prevY);
    if (segLen <= 0.0001) continue;

    let distLeft = segLen;
    let cursorX = prevX;
    let cursorY = prevY;
    while (carry + distLeft >= safeStep) {
      const need = safeStep - carry;
      const frac = need / distLeft;
      cursorX += (pos.x - cursorX) * frac;
      cursorY += (pos.y - cursorY) * frac;
      distLeft -= need;
      carry = 0;
      totalArc += safeStep;
      dabs.push({
        x: quantizeCoord(cursorX),
        y: quantizeCoord(cursorY),
        p: p1.p + (p2.p - p1.p) * u,
        t: p1.t + (p2.t - p1.t) * u,
        a: p1.a + (p2.a - p1.a) * u,
        arcDist: totalArc,
        velocityPxPerMs: segVel,
      });
    }
    carry += distLeft;
    prevX = pos.x;
    prevY = pos.y;
  }

  return { dabs, nextCarry: carry, nextArcDist: totalArc };
}

/**
 * Samples a centripetal Catmull-Rom curve through `points` at uniform arc-length `stepPx`.
 */
export function sampleSplineDabs(
  points: readonly QuantizedPoint[],
  stepPx: number,
  initialArc = 0
): SampledDab[] {
  if (points.length === 0) return [];

  const first = points[0];
  const out: SampledDab[] = [
    {
      x: first.x,
      y: first.y,
      p: first.p,
      t: first.t,
      a: first.a,
      arcDist: initialArc,
      velocityPxPerMs: 0,
    },
  ];

  let carry = 0;
  let totalArc = initialArc;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const seg = sampleSegmentDabs(p0, p1, p2, p3, stepPx, carry, totalArc);
    for (const d of seg.dabs) out.push(d);
    carry = seg.nextCarry;
    totalArc = seg.nextArcDist;
  }

  return out;
}
