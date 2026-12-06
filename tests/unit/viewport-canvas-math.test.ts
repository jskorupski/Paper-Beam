import { describe, expect, it } from 'vitest';
import {
  ARTBOARD_TARGET_PIXELS,
  computeCoverFillZoom,
  computeDisplayBackingSize,
  computeScreenMatchedArtboard,
  computeSheetCameraTransform,
  DISPLAY_MAX_PIXELS,
  displayToLogicalPoint,
  logicalToDisplayPoint,
} from '../../src/core/viewport-canvas-math';

describe('Full-Stage Camera Viewport & Screen-Matched Sheet Math (CANVAS-VIEWPORT-01)', () => {
  it('computes 16px-aligned screen-matched logical artboards within ~1.92 MP across phone and tablet orientations', () => {
    const viewports = [
      { w: 390, h: 660 }, // portrait phone
      { w: 1024, h: 700 }, // landscape tablet
      { w: 320, h: 480 }, // compact SE phone
      { w: 600, h: 600 }, // square stage
    ];
    for (const vp of viewports) {
      const dims = computeScreenMatchedArtboard(vp.w, vp.h);
      expect(dims.width % 16).toBe(0);
      expect(dims.height % 16).toBe(0);
      expect(dims.width * dims.height).toBeLessThanOrEqual(ARTBOARD_TARGET_PIXELS + 80_000);
      const vpAr = vp.w / vp.h;
      const sheetAr = dims.width / dims.height;
      expect(Math.abs(sheetAr - vpAr) / vpAr).toBeLessThan(0.03);
    }
  });

  it('caps DPR-aware display canvas backing store to <= DISPLAY_MAX_PIXELS while preserving CSS aspect ratio', () => {
    const s24 = computeDisplayBackingSize(412, 780, 3);
    expect(s24.width * s24.height).toBeLessThanOrEqual(DISPLAY_MAX_PIXELS + 10);
    expect(Math.abs(s24.width / s24.height - 412 / 780)).toBeLessThan(0.01);

    const ipadPro = computeDisplayBackingSize(1366, 940, 2);
    expect(ipadPro.width * ipadPro.height).toBeLessThanOrEqual(DISPLAY_MAX_PIXELS + 10);
    expect(Math.abs(ipadPro.width / ipadPro.height - 1366 / 940)).toBeLessThan(0.01);
  });

  it('roundtrips logical <-> display coordinates accurately and bounds pan cleanly inside the viewport', () => {
    const coverZoom = computeCoverFillZoom(390, 680, 1600, 1200);
    expect(coverZoom).toBeGreaterThan(1.3);

    const matchedZoom = computeCoverFillZoom(800, 600, 1600, 1200);
    expect(matchedZoom).toBe(2);

    for (const zoom of [1, 1.5, coverZoom]) {
      const cam = computeSheetCameraTransform(390, 680, 1600, 1200, zoom, 9999, -9999);
      const disp = logicalToDisplayPoint(cam, 800, 600);
      const roundtrip = displayToLogicalPoint(cam, disp.x, disp.y);
      expect(Math.abs(roundtrip.x - 800)).toBeLessThan(0.5);
      expect(Math.abs(roundtrip.y - 600)).toBeLessThan(0.5);

      if (zoom <= 1.001) {
        expect(cam.panX).toBe(0);
        expect(cam.panY).toBe(0);
      } else {
        expect(cam.sheetLeft).toBeLessThanOrEqual(1);
        expect(cam.sheetLeft + cam.sheetWidth).toBeGreaterThanOrEqual(389);
      }
    }
  });
});
