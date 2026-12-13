import { describe, expect, it } from 'vitest';
import {
  ARTBOARD_TARGET_PIXELS,
  computeCoverFillZoom,
  computeDisplayBackingSize,
  computeExpandedArtboardForViewport,
  computePanOverflowAxes,
  computeScreenMatchedArtboard,
  computeSheetCameraTransform,
  DISPLAY_MAX_PIXELS,
  displayToLogicalPoint,
  EXPANDED_ARTBOARD_MAX_PIXELS,
  logicalToDisplayPoint,
  panFromRailNorm,
  resolvePanRailLayout,
  solveAnchoredPinchPan,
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
    const coverZoom = computeCoverFillZoom(390, 660, 1600, 1200);
    expect(coverZoom).toBeGreaterThan(2);
    expect(coverZoom).toBeLessThanOrEqual(3.2);

    const matchedZoom = computeCoverFillZoom(800, 600, 1600, 1200);
    expect(matchedZoom).toBe(2);

    // Letterboxed sheets center symmetrically with >= 8px mat margin on all 4 sides (S24 Ultra + iPad mini)
    for (const box of [
      { dispW: 412, dispH: 783, logW: 1600, logH: 1200 },
      { dispW: 744, dispH: 1133, logW: 1600, logH: 1200 },
      { dispW: 1133, dispH: 744, logW: 1200, logH: 1600 },
    ]) {
      const cam = computeSheetCameraTransform(box.dispW, box.dispH, box.logW, box.logH, 1, 0, 0);
      const left = cam.sheetLeft;
      const right = box.dispW - (cam.sheetLeft + cam.sheetWidth);
      const top = cam.sheetTop;
      const bottom = box.dispH - (cam.sheetTop + cam.sheetHeight);
      expect(Math.abs(left - right)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(top - bottom)).toBeLessThanOrEqual(0.5);
      expect(Math.min(left, right, top, bottom)).toBeGreaterThanOrEqual(8);
    }

    const ov = computePanOverflowAxes(390, 660, 1600, 1200, coverZoom, 0, 0);
    expect(ov.canPanX).toBe(true);
    expect(ov.canPanY).toBe(false);
    expect(ov.normX).toBeCloseTo(0.5, 4);
    expect(panFromRailNorm(ov.maxPanX, 0)).toBeCloseTo(ov.maxPanX, 4);
    expect(panFromRailNorm(ov.maxPanX, 1)).toBeCloseTo(-ov.maxPanX, 4);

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

  it('keeps cross-axis pan overflow at 0 with railSlotPx and maintains fixed-point zero oscillation across zoom/pan sweeps', () => {
    const coverWithSlot = computeCoverFillZoom(390, 660, 1600, 1200, 26);
    const settled = resolvePanRailLayout({
      gridWidth: 390,
      gridHeight: 660,
      logicalWidth: 1600,
      logicalHeight: 1200,
      zoom: coverWithSlot,
      panX: 0,
      panY: 0,
      railSlotPx: 26,
      prevShowH: false,
      prevShowV: false,
    });
    expect(settled.showH).toBe(true);
    expect(settled.showV).toBe(false);
    expect(settled.maxPanY).toBe(0);

    const viewports = [
      { w: 412, h: 783 },
      { w: 390, h: 715 },
      { w: 320, h: 568 },
      { w: 844, h: 390 },
    ];
    for (const vp of viewports) {
      let prevShowH = false;
      let prevShowV = false;
      let flipH = 0;
      let flipV = 0;
      for (let z = 100; z <= 400; z += 2) {
        const res = resolvePanRailLayout({
          gridWidth: vp.w,
          gridHeight: vp.h,
          logicalWidth: 1600,
          logicalHeight: 1200,
          zoom: z / 100,
          panX: 0,
          panY: 0,
          railSlotPx: 26,
          prevShowH,
          prevShowV,
        });
        if (prevShowH && !res.showH) flipH++;
        if (prevShowV && !res.showV) flipV++;
        prevShowH = res.showH;
        prevShowV = res.showV;
      }
      expect(flipH).toBe(0);
      expect(flipV).toBe(0);

      // Horizontal scrub at cover-fill zoom must never toggle showV
      const zCover = computeCoverFillZoom(vp.w, vp.h, 1600, 1200, 26);
      const base = resolvePanRailLayout({
        gridWidth: vp.w,
        gridHeight: vp.h,
        logicalWidth: 1600,
        logicalHeight: 1200,
        zoom: zCover,
        panX: 0,
        panY: 0,
        railSlotPx: 26,
        prevShowH: false,
        prevShowV: false,
      });
      for (let step = 0; step <= 10; step++) {
        const norm = step / 10;
        const scrubbed = resolvePanRailLayout({
          gridWidth: vp.w,
          gridHeight: vp.h,
          logicalWidth: 1600,
          logicalHeight: 1200,
          zoom: zCover,
          panX: panFromRailNorm(base.maxPanX, norm),
          panY: 0,
          railSlotPx: 26,
          prevShowH: base.showH,
          prevShowV: base.showV,
        });
        expect(scrubbed.showH).toBe(base.showH);
        expect(scrubbed.showV).toBe(base.showV);
      }
    }
  });

  it('keeps tight unclipped craft-paper margins on letterboxed sheets while keeping matched blank sheets full-bleed', () => {
    const desktopInset = computeSheetCameraTransform(1080, 545, 1600, 1200, 1, 0, 0);
    expect(desktopInset.sheetLeft).toBeGreaterThanOrEqual(6);
    expect(desktopInset.sheetTop).toBeGreaterThanOrEqual(6);
    expect(desktopInset.sheetLeft + desktopInset.sheetWidth).toBeLessThanOrEqual(1080 - 6);
    expect(desktopInset.sheetTop + desktopInset.sheetHeight).toBeLessThanOrEqual(545 - 8);

    const phoneInset = computeSheetCameraTransform(760, 1240, 1600, 1200, 1, 0, 0);
    expect(phoneInset.sheetLeft).toBeGreaterThanOrEqual(6);
    expect(phoneInset.sheetTop).toBeGreaterThanOrEqual(6);
    expect(phoneInset.sheetLeft + phoneInset.sheetWidth).toBeLessThanOrEqual(760 - 6);
    expect(phoneInset.sheetTop + phoneInset.sheetHeight).toBeLessThanOrEqual(1240 - 8);

    const matched = computeScreenMatchedArtboard(1080, 545);
    const fullBleed = computeSheetCameraTransform(1080, 545, matched.width, matched.height, 1, 0, 0);
    expect(fullBleed.sheetWidth / 1080).toBeGreaterThanOrEqual(0.98);
    expect(fullBleed.sheetHeight / 545).toBeGreaterThanOrEqual(0.98);
  });

  it('expands artboards non-destructively on significant rotation within EXPANDED_ARTBOARD_MAX_PIXELS and ignores minor aspect drift', () => {
    expect(computeExpandedArtboardForViewport(1600, 1200, 800, 620)).toBeNull();

    const phoneToLand = computeExpandedArtboardForViewport(1200, 1600, 844, 390);
    expect(phoneToLand).not.toBeNull();
    if (phoneToLand) {
      expect(phoneToLand.width).toBeGreaterThan(phoneToLand.height);
      expect(phoneToLand.width % 16).toBe(0);
      expect(phoneToLand.height % 16).toBe(0);
      expect(phoneToLand.width * phoneToLand.height).toBeLessThanOrEqual(
        EXPANDED_ARTBOARD_MAX_PIXELS + 90_000
      );
      expect(phoneToLand.dx).toBeGreaterThanOrEqual(0);
      expect(phoneToLand.dy).toBeGreaterThanOrEqual(0);
      expect(phoneToLand.dx * 2 + phoneToLand.drawW).toBeLessThanOrEqual(phoneToLand.width + 1);
    }

    const landToPortrait = computeExpandedArtboardForViewport(1600, 1200, 390, 844);
    expect(landToPortrait).not.toBeNull();
    if (landToPortrait) {
      expect(landToPortrait.height).toBeGreaterThan(landToPortrait.width);
      expect(landToPortrait.width * landToPortrait.height).toBeLessThanOrEqual(
        EXPANDED_ARTBOARD_MAX_PIXELS + 90_000
      );
      expect(landToPortrait.dy).toBeGreaterThan(0);
    }
  });

  it('smoothly blends letterbox padding across 1.00..1.06x zoom and keeps pinch focal point locked', () => {
    const z1 = computeSheetCameraTransform(1080, 545, 1600, 1200, 1.0, 0, 0);
    const z103 = computeSheetCameraTransform(1080, 545, 1600, 1200, 1.03, 0, 0);
    const z106 = computeSheetCameraTransform(1080, 545, 1600, 1200, 1.06, 0, 0);

    expect(z103.sheetWidth).toBeGreaterThan(z1.sheetWidth);
    expect(z106.sheetWidth).toBeGreaterThan(z103.sheetWidth);
    const ratio1 = z103.sheetWidth - z1.sheetWidth;
    const ratio2 = z106.sheetWidth - z103.sheetWidth;
    expect(Math.abs(ratio1 - ratio2)).toBeLessThan(8);

    // Anchored pinch focal solver keeps interior focal logical coordinate under current screen midpoint
    const startFocal = displayToLogicalPoint(z1, 540, 272);
    const targetPan = solveAnchoredPinchPan({
      displayWidth: 1080,
      displayHeight: 545,
      logicalWidth: 1600,
      logicalHeight: 1200,
      nextZoom: 2.2,
      anchorLogicalX: startFocal.x,
      anchorLogicalY: startFocal.y,
      targetDispX: 565,
      targetDispY: 290,
    });
    const zoomed = computeSheetCameraTransform(1080, 545, 1600, 1200, 2.2, targetPan.panX, targetPan.panY);
    const mapped = logicalToDisplayPoint(zoomed, startFocal.x, startFocal.y);
    expect(Math.abs(mapped.x - 565)).toBeLessThan(2);
    expect(Math.abs(mapped.y - 290)).toBeLessThan(2);
  });
});
