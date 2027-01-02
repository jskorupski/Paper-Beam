import { lerpAngleShort } from './stylus-telemetry';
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

function distPowAlpha(ax: number, ay: number, bx: number, by: number): number {
  const d = Math.hypot(bx - ax, by - ay);
  return Math.max(0.001, d ** 0.5);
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

  const t1 = distPowAlpha(p0.x, p0.y, p1.x, p1.y);
  const t2 = t1 + distPowAlpha(p1.x, p1.y, p2.x, p2.y);
  const t3 = t2 + distPowAlpha(p2.x, p2.y, p3.x, p3.y);
  const span01 = t1;
  const span12 = t2 - t1;
  const span23 = t3 - t2;
  const span02 = t2;
  const span13 = t3 - t1;

  const dabs: SampledDab[] = [];
  let carry = carryIn;
  let totalArc = arcDistIn;
  let prevX = p1.x;
  let prevY = p1.y;

  for (let s = 1; s <= subSteps; s++) {
    const u = s / subSteps;
    const t = t1 + span12 * u;
    const w01 = span01 === 0 ? 0 : t / span01;
    const w12 = span12 === 0 ? 0 : (t - t1) / span12;
    const w23 = span23 === 0 ? 0 : (t - t2) / span23;
    const a1x = p0.x + (p1.x - p0.x) * w01;
    const a1y = p0.y + (p1.y - p0.y) * w01;
    const a2x = p1.x + (p2.x - p1.x) * w12;
    const a2y = p1.y + (p2.y - p1.y) * w12;
    const a3x = p2.x + (p3.x - p2.x) * w23;
    const a3y = p2.y + (p3.y - p2.y) * w23;

    const w02 = span02 === 0 ? 0 : t / span02;
    const w13 = span13 === 0 ? 0 : (t - t1) / span13;
    const b1x = a1x + (a2x - a1x) * w02;
    const b1y = a1y + (a2y - a1y) * w02;
    const b2x = a2x + (a3x - a2x) * w13;
    const b2y = a2y + (a3y - a2y) * w13;

    const posX = b1x + (b2x - b1x) * w12;
    const posY = b1y + (b2y - b1y) * w12;

    const segLen = Math.hypot(posX - prevX, posY - prevY);
    if (segLen <= 0.0001) continue;

    let distLeft = segLen;
    let cursorX = prevX;
    let cursorY = prevY;
    while (carry + distLeft >= safeStep) {
      const need = safeStep - carry;
      const frac = need / distLeft;
      cursorX += (posX - cursorX) * frac;
      cursorY += (posY - cursorY) * frac;
      distLeft -= need;
      carry = 0;
      totalArc += safeStep;
      const dabT = p1.t + (p2.t - p1.t) * u;
      let dabA: number;
      if (dabT === 0 && (p1.t > 0 || p2.t > 0)) {
        dabA = 0;
      } else if (p1.t === 0 && p1.a === 0 && p2.t > 0) {
        dabA = p2.a;
      } else if (p2.t === 0 && p2.a === 0 && p1.t > 0) {
        dabA = p1.a;
      } else {
        dabA = lerpAngleShort(p1.a, p2.a, u);
      }
      dabs.push({
        x: quantizeCoord(cursorX),
        y: quantizeCoord(cursorY),
        p: p1.p + (p2.p - p1.p) * u,
        t: dabT,
        a: dabA,
        arcDist: totalArc,
        velocityPxPerMs: segVel,
      });
    }
    carry += distLeft;
    prevX = posX;
    prevY = posY;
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
