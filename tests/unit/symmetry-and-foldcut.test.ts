import { describe, expect, it } from 'vitest';
import {
  expandSymmetryPoint,
  FOLD_WEDGE_SIZE,
  getFoldModesForTier,
  getFoldWedgePolygon,
  getSymmetryGuideLines,
  getSymmetryModesForTier,
  normalizeScissorSnip,
  pruneDetachedCutoutScraps,
} from '../../src/core/fold-math';
import type { SymmetryMode } from '../../src/core/types';

describe('Symmetry Transforms & Studio Tier Isolation', () => {
  it('enforces exact tier progression for Fold-Cut and Symmetry modes', () => {
    expect(getFoldModesForTier('play')).toEqual(['fold_2', 'fold_4', 'fold_6']);
    expect(getFoldModesForTier('create')).toContain('fold_8');
    expect(getFoldModesForTier('create')).toContain('accordion_4');
    expect(getFoldModesForTier('studio')).toContain('accordion_6');

    expect(getSymmetryModesForTier('play')).toEqual(['none', 'mirror_x', 'quad', 'radial_6']);
    expect(getSymmetryModesForTier('create')).toEqual([
      'none',
      'mirror_x',
      'mirror_y',
      'quad',
      'radial_6',
      'radial_8',
    ]);
    expect(getSymmetryModesForTier('studio')).toHaveLength(10);
    expect(getSymmetryModesForTier('studio')).toContain('pinwheel_8');
    expect(getSymmetryModesForTier('studio')).toContain('spiral');
  });

  it('expands symmetry points with exact dihedral/rotational counts and zero NaNs', () => {
    const expectedCounts: Record<SymmetryMode, number> = {
      none: 1,
      mirror_x: 2,
      mirror_y: 2,
      quad: 4,
      radial_6: 6,
      radial_8: 8,
      radial_12: 12,
      pinwheel_6: 6,
      pinwheel_8: 8,
      spiral: 6,
    };

    const cx = 800;
    const cy = 600;
    for (const [mode, count] of Object.entries(expectedCounts) as [SymmetryMode, number][]) {
      const copies = expandSymmetryPoint(960, 440, cx, cy, mode, 120);
      expect(copies).toHaveLength(count);
      const radius0 = Math.hypot(copies[0].x - cx, copies[0].y - cy);
      for (const c of copies) {
        expect(Number.isFinite(c.x)).toBe(true);
        expect(Number.isFinite(c.y)).toBe(true);
        expect(Math.hypot(c.x - cx, c.y - cy)).toBeCloseTo(radius0, 5);
      }
    }

    // Mirror X reflects across cx; Pinwheel 6 rotates purely without mirror-x
    const mx = expandSymmetryPoint(920, 500, cx, cy, 'mirror_x');
    expect(mx[1].x).toBe(680);
    expect(mx[1].y).toBe(500);

    const p6 = expandSymmetryPoint(900, 600, cx, cy, 'pinwheel_6');
    expect(p6[3].x).toBeCloseTo(700, 4);
    expect(p6[3].y).toBeCloseTo(600, 4);

    expect(getSymmetryGuideLines(cx, cy, 1600, 1200, 'none')).toHaveLength(0);
    expect(getSymmetryGuideLines(cx, cy, 1600, 1200, 'quad')).toHaveLength(2);
    expect(getSymmetryGuideLines(cx, cy, 1600, 1200, 'radial_12')).toHaveLength(6);
  });
});

describe('Folded-Paper Wedge Geometry, Safety Scissors & Scrap Pruning', () => {
  it('generates closed wedge polygons and differentiates edge-to-edge snips from interior safety slits', () => {
    for (const mode of getFoldModesForTier('studio')) {
      const poly = getFoldWedgePolygon(mode);
      expect(poly.length).toBeGreaterThanOrEqual(3);
      for (const pt of poly) {
        expect(pt.x).toBeGreaterThanOrEqual(0);
        expect(pt.x).toBeLessThanOrEqual(FOLD_WEDGE_SIZE);
      }
    }

    // Edge-to-edge snip on fold_2 (vertical spine at x=384 to right edge at x=720)
    const edgeCut = normalizeScissorSnip(
      [
        { x: 386, y: 200 },
        { x: 550, y: 240 },
        { x: 718, y: 210 },
      ],
      'fold_2'
    );
    expect(edgeCut?.kind).toBe('snip');
    expect(edgeCut && edgeCut.kind === 'snip' ? edgeCut.safetySlit : true).toBe(false);

    // Interior short snip stays a non-destructive safety slit
    const internalSlit = normalizeScissorSnip(
      [
        { x: 500, y: 300 },
        { x: 560, y: 340 },
      ],
      'fold_2'
    );
    expect(internalSlit?.kind).toBe('snip');
    expect(internalSlit && internalSlit.kind === 'snip' ? internalSlit.safetySlit : false).toBe(true);
  });

  it('prunes detached small floating scraps while keeping the main connected cutout intact', () => {
    const w = 64;
    const h = 64;
    const rgba = new Uint8ClampedArray(w * h * 4);
    const fillRect = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          rgba[i] = 0;
          rgba[i + 1] = 174;
          rgba[i + 2] = 239;
          rgba[i + 3] = 255;
        }
      }
    };

    // Main connected body (24x24 = 576px) + 2 small detached islands (3x3 = 9px each)
    fillRect(20, 20, 44, 44);
    fillRect(4, 4, 7, 7);
    fillRect(54, 52, 57, 55);

    const res = pruneDetachedCutoutScraps(rgba, w, h);
    expect(res.keptPixels).toBe(576);
    expect(res.prunedScrapCount).toBe(2);
    expect(res.prunedPixels).toBe(18);
    expect(rgba[(5 * w + 5) * 4 + 3]).toBe(0);
    expect(rgba[(30 * w + 30) * 4 + 3]).toBe(255);
  });
});
