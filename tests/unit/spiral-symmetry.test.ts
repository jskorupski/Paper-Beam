import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SPIRAL_MODE,
  expandSymmetryPoint,
  expandSymmetryPointInto,
  getSymmetryGuideCurves,
  isArcTwistSymmetryMode,
  isSpiralSymmetryMode,
  isSymmetryModeAllowedForTier,
  SPIRAL_SUB_MODES,
  type SymmetryCopy,
} from '../../src/core/fold-math';
import { sanitizeStudioCommand } from '../../src/storage/backup-command-sanitize';

describe('Spiral Symmetry Sub-Modes & Curved Guides', () => {
  const cx = 800;
  const cy = 600;

  it('keeps legacy spiral math unchanged and supports ccw and counter-spin double spiral', () => {
    const cw = expandSymmetryPoint(950, 520, cx, cy, 'spiral', 100);
    const ccw = expandSymmetryPoint(950, 520, cx, cy, 'spiral_ccw', 100);
    const dbl = expandSymmetryPoint(950, 520, cx, cy, 'spiral_double', 100);

    expect(cw).toHaveLength(6);
    expect(ccw).toHaveLength(6);
    expect(dbl).toHaveLength(6);

    // Exact legacy CW twist = +0.8 rad
    expect(cw[0].angleDeltaRad).toBeCloseTo(0.8, 6);
    // Exact CCW twist = -0.8 rad
    expect(ccw[0].angleDeltaRad).toBeCloseTo(-0.8, 6);
    // Double spiral interleaves CW (+0.6) and CCW (-0.6) arms
    expect(dbl[0].angleDeltaRad).toBeCloseTo(0.6, 6);
    expect(dbl[1].angleDeltaRad).toBeCloseTo(Math.PI / 3 - 0.6, 6);
    expect(dbl[2].angleDeltaRad).toBeCloseTo((2 * Math.PI) / 3 + 0.6, 6);
  });

  it('anchors Arm 0 directly under the pen/finger in spiral_vortex and scales echoes smoothly', () => {
    const px = 980;
    const py = 470;
    const vortex0 = expandSymmetryPoint(px, py, cx, cy, 'spiral_vortex', 0);
    const vortex200 = expandSymmetryPoint(px, py, cx, cy, 'spiral_vortex', 200);

    expect(vortex0).toHaveLength(6);
    expect(vortex0[0].x).toBe(px);
    expect(vortex0[0].y).toBe(py);
    expect(vortex0[0].angleDeltaRad).toBe(0);
    expect(vortex0[0].scale).toBe(1);

    // Vortex is invariant to arcDist so dragging in any direction feels responsive
    expect(vortex200[0].x).toBe(px);
    expect(vortex200[0].y).toBe(py);

    const innerScales = vortex0.slice(1, 4).map((c) => c.scale ?? 1);
    const outerScales = vortex0.slice(4).map((c) => c.scale ?? 1);
    for (const s of innerScales) {
      expect(s).toBeGreaterThanOrEqual(0.5);
      expect(s).toBeLessThan(1);
    }
    for (const s of outerScales) {
      expect(s).toBeGreaterThan(1);
      expect(s).toBeLessThanOrEqual(1.42);
    }
  });

  it('resets pooled SymmetryCopy.scale back to 1 when switching away from spiral_vortex', () => {
    const pool: SymmetryCopy[] = [];
    expandSymmetryPointInto(950, 500, cx, cy, 'spiral_vortex', 0, pool);
    expect(pool[3].scale).toBeLessThan(1);
    expandSymmetryPointInto(950, 500, cx, cy, 'radial_6', 0, pool);
    for (let i = 0; i < 6; i++) {
      expect(pool[i].scale).toBe(1);
    }
    expandSymmetryPointInto(950, 500, cx, cy, 'none', 0, pool);
    expect(pool[0].scale).toBe(1);
  });

  it('enforces tier gating, helper predicates, and curved canvas guides for all 4 spiral modes', () => {
    expect(DEFAULT_SPIRAL_MODE).toBe('spiral_vortex');
    expect(SPIRAL_SUB_MODES).toEqual(['spiral_vortex', 'spiral', 'spiral_ccw', 'spiral_double']);
    expect(getSymmetryGuideCurves(cx, cy, 1600, 1200, 'radial_6')).toHaveLength(0);
    expect(getSymmetryGuideCurves(cx, cy, 1600, 1200, 'none')).toHaveLength(0);

    for (const mode of SPIRAL_SUB_MODES) {
      expect(isSpiralSymmetryMode(mode)).toBe(true);
      expect(isSymmetryModeAllowedForTier(mode, 'studio')).toBe(true);
      expect(isSymmetryModeAllowedForTier(mode, 'create')).toBe(false);
      expect(isSymmetryModeAllowedForTier(mode, 'play')).toBe(false);
      const curves = getSymmetryGuideCurves(cx, cy, 1600, 1200, mode);
      expect(curves.length).toBeGreaterThanOrEqual(3);
      for (const pts of curves) {
        expect(pts.length).toBeGreaterThanOrEqual(4);
      }
      const sanitized = sanitizeStudioCommand({
        kind: 'shape',
        id: 1,
        layerIndex: 0,
        shapeKind: 'star',
        cx: 400,
        cy: 300,
        rx: 40,
        ry: 40,
        rotationRad: 0,
        color: '#EE3233',
        styleMode: 'fill',
        strokeWidth: 4,
        symmetry: mode,
      });
      expect(sanitized).not.toBeNull();
    }

    expect(isArcTwistSymmetryMode('spiral_vortex')).toBe(false);
    expect(isArcTwistSymmetryMode('spiral')).toBe(true);
    expect(isArcTwistSymmetryMode('spiral_ccw')).toBe(true);
    expect(isArcTwistSymmetryMode('spiral_double')).toBe(true);
  });
});
