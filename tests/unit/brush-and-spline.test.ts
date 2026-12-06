import { describe, expect, it } from 'vitest';
import {
  computeDabGeometry,
  computeRainbowHue,
  getDabStepPx,
  SIZE_PEBBLE_PX,
} from '../../src/core/brush-math';
import { createPrng, deriveSeed, hexToRgba } from '../../src/core/prng';
import { quantizeCoord, quantizePoint, sampleSegmentDabs, sampleSplineDabs } from '../../src/core/spline';

describe('Brush Math, Deterministic PRNG & Centripetal Catmull-Rom Spline', () => {
  it('REPLAY-DET-01: produces deterministic seeded PRNG sequences and 0.25px quantized coordinates', () => {
    const a = createPrng(1337);
    const b = createPrng(1337);
    const seqA = Array.from({ length: 12 }, () => a.nextU32());
    const seqB = Array.from({ length: 12 }, () => b.nextU32());
    expect(seqA).toEqual(seqB);
    expect(deriveSeed(1337, 1)).not.toBe(deriveSeed(1337, 2));

    expect(quantizeCoord(100.13)).toBe(100.25);
    expect(quantizeCoord(100.12)).toBe(100);
    const pt = quantizePoint(12.37, 45.64, 0.77, 0.5, 1.23, 18.4);
    expect(pt.x).toBe(12.25);
    expect(pt.y).toBe(45.75);
  });

  it('samples uniform arc-length dabs along a Catmull-Rom spline with zero overshoots', () => {
    const pts = [
      quantizePoint(100, 100, 0.5, 0, 0, 0),
      quantizePoint(180, 140, 0.5, 0, 0, 16),
      quantizePoint(260, 110, 0.5, 0, 0, 32),
      quantizePoint(340, 200, 0.5, 0, 0, 48),
    ];
    const step = getDabStepPx('crayon', SIZE_PEBBLE_PX.m);
    const dabs = sampleSplineDabs(pts, step);
    expect(dabs.length).toBeGreaterThan(15);
    for (const d of dabs) {
      expect(d.x).toBeGreaterThanOrEqual(95);
      expect(d.x).toBeLessThanOrEqual(345);
      expect(d.y).toBeGreaterThanOrEqual(95);
      expect(d.y).toBeLessThanOrEqual(205);
    }
  });

  it('computes stylus tilt broadside stretch, finger velocity swell, and multi-finger rainbow hue offsets', () => {
    const upright = computeDabGeometry('crayon', 24, 1, 0.6, 0.1, 0, 0.5);
    const tilted = computeDabGeometry('crayon', 24, 1, 0.6, 0.8, Math.PI / 4, 0.5);
    expect(tilted.radiusX).toBeGreaterThan(upright.radiusX * 1.8);
    expect(tilted.toothThreshold).toBeGreaterThan(upright.toothThreshold);

    const h0 = computeRainbowHue(0, 0, 10);
    const h1 = computeRainbowHue(1, 0, 10);
    const h2 = computeRainbowHue(2, 0, 10);
    expect(Math.abs(h1 - h0)).toBe(72);
    expect(Math.abs(h2 - h1)).toBe(72);
    expect(hexToRgba('#EE3233')).toEqual([238, 50, 51, 255]);
  });

  it('produces bit-identical dab arrays between incremental segment sampling and full spline replay', () => {
    const pts = [
      quantizePoint(100, 100, 0.5, 0, 0, 0),
      quantizePoint(145, 130, 0.5, 0, 0, 14),
      quantizePoint(210, 118, 0.5, 0, 0, 29),
      quantizePoint(280, 195, 0.5, 0, 0, 46),
      quantizePoint(330, 230, 0.5, 0, 0, 62),
    ];
    const step = getDabStepPx('crayon', SIZE_PEBBLE_PX.m);
    const full = sampleSplineDabs(pts, step);

    const inc = [
      { x: pts[0].x, y: pts[0].y, p: pts[0].p, t: pts[0].t, a: pts[0].a, arcDist: 0, velocityPxPerMs: 0 },
    ];
    let carry = 0;
    let arc = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const seg = sampleSegmentDabs(
        pts[Math.max(0, i - 1)],
        pts[i],
        pts[i + 1],
        pts[Math.min(pts.length - 1, i + 2)],
        step,
        carry,
        arc
      );
      inc.push(...seg.dabs);
      carry = seg.nextCarry;
      arc = seg.nextArcDist;
    }
    expect(inc).toEqual(full);
  });
});
