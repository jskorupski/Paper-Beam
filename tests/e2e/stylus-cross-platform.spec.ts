import { wedgeToCanvasPoint } from '../../src/core/fold-math';
import {
  openBoxControl,
  openCreativeMode,
  openPatternMakerFromToolbar,
  openReplayModal,
  requireBox,
  requireSheetRect,
  selectSwatch,
  selectToolIfInactive,
  waitForLayoutSettle,
  waitForReplayComplete,
  waitForRestoredAfterReload,
  waitForStoredCommands,
  waitForStudioReady,
} from './helpers/studio-e2e-helpers';
import { expect, test } from './helpers/studio-fixture';
import {
  type BoxRect,
  countCanvasInkBands,
  dispatchCdpPinch,
  getActiveToolbarTool,
  hashCanvasById,
  hoverPen,
  readHoverCursor,
  sendPenEvents,
  strokeFrac,
  strokePen,
} from './helpers/stylus-e2e-helpers';

test.describe('Cross-Platform Stylus (Apple Pencil, S Pen, USI, Wacom)', () => {
  test('1. Pressure, broadside tilt, chisel twist, USB-C Pencil & deterministic Replay parity', async ({
    page,
  }) => {
    await waitForStudioReady(page);
    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.setTier('studio');
      window.__STUDIO_DEBUG__?.setSeed(202701);
    });
    await waitForLayoutSettle(page);
    await selectSwatch(page, 'cobalt');

    const s = await requireSheetRect(page);
    const box: BoxRect = { x: s.left, y: s.top, width: s.width, height: s.height };

    await selectToolIfInactive(page, 'fineliner');
    await strokeFrac(page, box, 0.2, 0.12, 0.8, 0.12, { pointerId: 31, pressure: 0.12, steps: 14 });
    await strokeFrac(page, box, 0.2, 0.24, 0.8, 0.24, { pointerId: 32, pressure: 0.96, steps: 14 });

    await selectToolIfInactive(page, 'crayon');
    await strokeFrac(page, box, 0.2, 0.38, 0.8, 0.38, {
      pointerId: 33,
      pressure: 0.5,
      altitudeAngle: Math.PI / 2,
    });
    await strokeFrac(page, box, 0.2, 0.52, 0.8, 0.52, {
      pointerId: 34,
      pressure: 0.5,
      altitudeAngle: 0.28,
      azimuthAngle: Math.PI / 2,
    });

    await selectToolIfInactive(page, 'marker');
    await strokeFrac(page, box, 0.2, 0.66, 0.8, 0.66, {
      pointerId: 35,
      pressure: 0.5,
      altitudeAngle: 0.25,
      azimuthAngle: 0,
    });
    await strokeFrac(page, box, 0.2, 0.78, 0.8, 0.78, { pointerId: 36, pressure: 0.5, twist: 125 });

    // Pressure-less USB-C Pencil / Logitech Crayon (pressure: 0, buttons: 1 -> anchored neutral 0.5)
    await selectToolIfInactive(page, 'fineliner');
    await strokeFrac(page, box, 0.2, 0.9, 0.8, 0.9, {
      pointerId: 37,
      button: 0,
      buttons: 1,
      pressure: 0,
      steps: 14,
    });
    await waitForStoredCommands(page, 7);

    const bandFracs = [0.12, 0.24, 0.38, 0.52, 0.66, 0.78, 0.9] as const;
    const liveBands = await page.evaluate((fracs) => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return [];
      const { width, height } = dbg.getDimensions();
      return fracs.map((yf) => {
        const cy = Math.round(height * yf);
        const halfH = Math.round(height * 0.055);
        let hits = 0;
        let maxSpan = 0;
        for (let xf = 0.26; xf <= 0.74; xf += 0.04) {
          const x = Math.round(width * xf);
          let lo = halfH + 1;
          let hi = -halfH - 1;
          for (let dy = -halfH; dy <= halfH; dy += 1) {
            const px = dbg.readCanvasPixel(x, Math.max(0, Math.min(height - 1, cy + dy)));
            if (px[2] > px[0] + 18 || px[0] < 225) {
              hits += 1;
              if (dy < lo) lo = dy;
              if (dy > hi) hi = dy;
            }
          }
          if (hi >= lo) maxSpan = Math.max(maxSpan, hi - lo);
        }
        return { hits, maxSpan };
      });
    }, bandFracs);

    const [lightInk, heavyInk, uprightCrayon, tiltedCrayon, thinMarker, wideTwistMarker, usbcInk] = liveBands;
    expect(lightInk.hits).toBeGreaterThan(5);
    expect(heavyInk.hits).toBeGreaterThan(lightInk.hits * 1.45);
    expect(heavyInk.maxSpan).toBeGreaterThan(lightInk.maxSpan);
    expect(tiltedCrayon.hits).toBeGreaterThan(uprightCrayon.hits * 1.35);
    expect(tiltedCrayon.maxSpan).toBeGreaterThan(uprightCrayon.maxSpan + 4);
    expect(wideTwistMarker.hits).toBeGreaterThan(thinMarker.hits * 1.35);
    expect(wideTwistMarker.maxSpan).toBeGreaterThan(thinMarker.maxSpan + 4);
    expect(usbcInk.hits).toBeGreaterThan(lightInk.hits * 1.15);
    expect(usbcInk.hits).toBeLessThan(heavyInk.hits);

    // 0-diff Undo -> Redo and Reload pixel-hash parity
    const liveHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    await page.locator('#btn-undo').click();
    await page.locator('#btn-redo').click();
    await waitForLayoutSettle(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(liveHash);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);
    await waitForLayoutSettle(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(liveHash);

    // Movie Replay parity + 0-diff Replay scrub determinism
    await openReplayModal(page);
    await page.locator('[data-replay-speed="4"]').click();
    await waitForReplayComplete(page, 7);
    await page.waitForFunction(
      () => document.getElementById('btn-replay-playpause')?.getAttribute('aria-pressed') === 'false'
    );
    await waitForLayoutSettle(page);

    const replayHash1 = await hashCanvasById(page, 'replay-canvas');
    const replayParity = await page.evaluate((fracs) => {
      const rc = document.getElementById('replay-canvas') as HTMLCanvasElement | null;
      const ctx = rc?.getContext('2d');
      const dbg = window.__STUDIO_DEBUG__;
      if (!rc || !ctx || !dbg || rc.width === 0) return null;
      const { width, height } = dbg.getDimensions();
      return fracs.map((yf) => {
        const cy = Math.round(rc.height * yf);
        const halfH = Math.max(4, Math.round(rc.height * 0.055));
        let hits = 0;
        let maxCenterDiff = 0;
        for (let xf = 0.26; xf <= 0.74; xf += 0.06) {
          const rx = Math.round(rc.width * xf);
          const livePx = dbg.readCanvasPixel(Math.round(width * xf), Math.round(height * yf));
          let bestDiff = 255;
          for (const oy of [-1, 0, 1]) {
            const ry = Math.max(0, Math.min(rc.height - 1, cy + oy));
            const repPx = ctx.getImageData(rx, ry, 1, 1).data;
            const d = Math.max(
              Math.abs(livePx[0] - repPx[0]),
              Math.abs(livePx[1] - repPx[1]),
              Math.abs(livePx[2] - repPx[2])
            );
            if (d < bestDiff) bestDiff = d;
          }
          maxCenterDiff = Math.max(maxCenterDiff, bestDiff);
          for (let dy = -halfH; dy <= halfH; dy += 1) {
            const p = ctx.getImageData(rx, Math.max(0, Math.min(rc.height - 1, cy + dy)), 1, 1).data;
            if (p[2] > p[0] + 18 || p[0] < 225) hits += 1;
          }
        }
        return { hits, maxCenterDiff };
      });
    }, bandFracs);

    expect(replayParity).not.toBeNull();
    if (replayParity) {
      for (const b of replayParity) {
        expect(b.hits).toBeGreaterThan(3);
        expect(b.maxCenterDiff).toBeLessThanOrEqual(34);
      }
      expect(replayParity[1].hits).toBeGreaterThan(replayParity[0].hits * 1.4);
      expect(replayParity[3].hits).toBeGreaterThan(replayParity[2].hits * 1.3);
      expect(replayParity[5].hits).toBeGreaterThan(replayParity[4].hits * 1.3);
      expect(replayParity[6].hits).toBeGreaterThan(replayParity[0].hits * 1.1);
    }

    for (const target of ['0', 'max'] as const) {
      await page.evaluate((t) => {
        const sc = document.getElementById('replay-scrubber') as HTMLInputElement | null;
        if (!sc) return;
        sc.value = t === '0' ? '0' : sc.max;
        sc.dispatchEvent(new Event('input', { bubbles: true }));
      }, target);
      await waitForLayoutSettle(page);
    }
    expect(await hashCanvasById(page, 'replay-canvas')).toBe(replayHash1);
    await page.locator('#btn-close-replay').click();
  });

  test('2. Hover preview: warm_ivory & starry_midnight, docked trays (P0-2), zoom, chisel rotation, instant hide & clipping', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await waitForLayoutSettle(page);

    expect(
      await page.evaluate(() => ({
        colorHidden: document.getElementById('color-tray-popover')?.hidden ?? true,
        deskHidden: document.getElementById('desk-menu-popover')?.hidden ?? true,
      }))
    ).toEqual({ colorHidden: false, deskHidden: false });

    const s = await requireSheetRect(page);
    const cx = s.left + s.width * 0.5;
    const cy = s.top + s.height * 0.5;

    await selectToolIfInactive(page, 'crayon');
    await sendPenEvents(page, '#studio-canvas', [{ type: 'pointerenter', x: cx, y: cy, pointerId: 40 }]);
    await hoverPen(page, cx, cy, { pointerId: 40 });
    const warm = await readHoverCursor(page);
    expect(warm.mounted && warm.parentIsLayer && !warm.hidden && warm.display !== 'none').toBe(true);
    if (warm.mounted) {
      expect(warm.layerOverflow).toBe('hidden');
      expect(warm.layerInsideMat).toBe(true);
      expect(warm.widthCss).toBeGreaterThanOrEqual(8);
    }

    // Floating popover hides hover immediately & blocks hover updates
    await page.locator('#btn-paper-sheet').click();
    await expect(page.locator('#paper-popover')).toBeVisible();
    let st = await readHoverCursor(page);
    expect(st.mounted && st.hidden).toBe(true);
    await hoverPen(page, cx, cy, { pointerId: 40 });
    st = await readHoverCursor(page);
    expect(st.mounted && st.hidden).toBe(true);

    // starry_midnight paper + 1x vs 2x zoom scaling
    await page.locator('#paper-popover [data-paper-stock="starry_midnight"]').click();
    if (await page.locator('#paper-popover').isVisible())
      await page.locator('#btn-close-paper-popover').click();
    await waitForLayoutSettle(page);
    await hoverPen(page, cx, cy, { pointerId: 40 });
    const mid1x = await readHoverCursor(page);
    expect(mid1x.mounted && !mid1x.hidden).toBe(true);

    const client = await page.context().newCDPSession(page);
    try {
      await dispatchCdpPinch(client, page, cx, cy, 40, 100);
    } finally {
      await client.detach();
    }
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1))
      .toBeGreaterThan(1.6);
    const zoomNow = await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1);
    await waitForLayoutSettle(page);
    await hoverPen(page, cx, cy, { pointerId: 40 });
    const mid2x = await readHoverCursor(page);
    expect(mid2x.mounted && !mid2x.hidden).toBe(true);
    if (mid1x.mounted && mid2x.mounted) {
      expect(mid2x.widthCss).toBeGreaterThan(mid1x.widthCss * (zoomNow * 0.82));
      expect(mid2x.layerOverflow).toBe('hidden');
      expect(mid2x.layerInsideMat).toBe(true);
    }
    await page.locator('#btn-phone-zoom').click();
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 9))
      .toBeLessThanOrEqual(1.01);

    // Sharp Marker chisel rotates with tilt & barrel twist
    await selectToolIfInactive(page, 'marker');
    await hoverPen(page, cx, cy, { pointerId: 41, altitudeAngle: Math.PI / 2 });
    const chisel0 = await readHoverCursor(page);
    await hoverPen(page, cx, cy, { pointerId: 41, altitudeAngle: 0.28, azimuthAngle: 1.15 });
    const chiselTilt = await readHoverCursor(page);
    await hoverPen(page, cx, cy, { pointerId: 42, twist: 95 });
    const chiselTwist = await readHoverCursor(page);
    expect(chisel0.mounted && !chisel0.hidden && chisel0.shape === 'chisel').toBe(true);
    if (chisel0.mounted && chiselTilt.mounted && chiselTwist.mounted) {
      expect(Math.abs(chiselTilt.rotRad - chisel0.rotRad)).toBeGreaterThan(0.4);
      expect(Math.abs(chiselTwist.rotRad - chisel0.rotRad)).toBeGreaterThan(0.5);
    }

    // Immediate hide on pointerdown (checked synchronously before pointerup)
    await sendPenEvents(page, '#studio-canvas', [
      { type: 'pointerdown', x: cx, y: cy, pointerId: 43, buttons: 1, pressure: 0.5 },
    ]);
    st = await readHoverCursor(page);
    expect(st.mounted && st.hidden).toBe(true);
    await sendPenEvents(page, '#studio-canvas', [
      { type: 'pointerup', x: cx, y: cy, pointerId: 43, buttons: 0, pressure: 0 },
    ]);

    // Immediate hide on mouse pointermove & reducedMotion
    await hoverPen(page, cx, cy, { pointerId: 44 });
    st = await readHoverCursor(page);
    expect(st.mounted && !st.hidden).toBe(true);
    await hoverPen(page, cx + 8, cy, { pointerId: 1, pointerType: 'mouse' });
    st = await readHoverCursor(page);
    expect(st.mounted && st.hidden).toBe(true);

    await hoverPen(page, cx, cy, { pointerId: 45 });
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setReducedMotion(true));
    await waitForLayoutSettle(page);
    st = await readHoverCursor(page);
    expect(st.mounted && st.hidden && st.display === 'none').toBe(true);
    await hoverPen(page, cx, cy, { pointerId: 45 });
    st = await readHoverCursor(page);
    expect(st.mounted && st.hidden).toBe(true);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setReducedMotion(false));
  });

  test('3. Hardware eraser tail & barrel: Momentary Soft Eraser, mid-air barrel hover (P0-1), bypasses & Symmetry/Layer', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await waitForLayoutSettle(page);

    const s = await requireSheetRect(page);
    const box: BoxRect = { x: s.left, y: s.top, width: s.width, height: s.height };
    const dims = await page.evaluate(
      () => window.__STUDIO_DEBUG__?.getDimensions() ?? { width: 1600, height: 1200 }
    );
    const cx = s.left + s.width * 0.5;
    const cy = s.top + s.height * 0.5;
    const readLogical = (xf: number, yf: number) =>
      page.evaluate(({ x, y }) => window.__STUDIO_DEBUG__?.readCanvasPixel(x, y) ?? [0, 0, 0, 0], {
        x: Math.round(dims.width * xf),
        y: Math.round(dims.height * yf),
      });

    await selectToolIfInactive(page, 'crayon');
    await selectSwatch(page, 'cobalt');
    await strokeFrac(page, box, 0.25, 0.5, 0.75, 0.5, { pointerId: 50, pressure: 0.85 });
    const beforeMidAirHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    const beforeMidAirUndo = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);

    // P0-1: Mid-air barrel hover (button: 2, buttons: 2, pressure: 0) shows dashed eraser & erases ZERO pixels
    await sendPenEvents(page, '#studio-canvas', [
      { type: 'pointerdown', x: cx - 30, y: cy, pointerId: 51, button: 2, buttons: 2, pressure: 0 },
      { type: 'pointermove', x: cx + 30, y: cy, pointerId: 51, button: -1, buttons: 2, pressure: 0 },
    ]);
    await waitForLayoutSettle(page);
    const bh = await readHoverCursor(page);
    expect(bh.mounted && !bh.hidden && bh.mode === 'eraser' && bh.style === 'dashed').toBe(true);
    await sendPenEvents(page, '#studio-canvas', [
      { type: 'pointerup', x: cx + 30, y: cy, pointerId: 51, button: 2, buttons: 0, pressure: 0 },
    ]);
    await waitForLayoutSettle(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(
      beforeMidAirHash
    );
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBe(beforeMidAirUndo);

    // Barrel + contact erases center WITHOUT mutating active toolbar tool ('crayon')
    await strokePen(page, cx - 20, cy - 18, cx + 20, cy + 18, {
      pointerId: 52,
      button: 2,
      buttons: 3,
      pressure: 0.75,
    });
    expect(await getActiveToolbarTool(page)).toBe('crayon');
    expect((await readLogical(0.5, 0.5))[0]).toBeGreaterThan(220);

    // Bypasses Bucket without flood-filling & keeps active tool = 'bucket'
    await selectToolIfInactive(page, 'bucket');
    await selectSwatch(page, 'vermilion');
    const cornerBefore = await page.evaluate(() => window.__STUDIO_DEBUG__?.readCanvasPixel(60, 60));
    await strokeFrac(page, box, 0.34, 0.46, 0.34, 0.54, {
      pointerId: 53,
      button: 5,
      buttons: 32,
      pressure: 0.75,
    });
    expect(await getActiveToolbarTool(page)).toBe('bucket');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.readCanvasPixel(60, 60))).toEqual(cornerBefore);
    expect((await readLogical(0.34, 0.5))[0]).toBeGreaterThan(220);

    // Bypasses Eyedropper without sampling cobalt into activeColor ('#EE3233')
    await selectToolIfInactive(page, 'eyedropper');
    await strokeFrac(page, box, 0.66, 0.46, 0.66, 0.54, {
      pointerId: 54,
      button: 2,
      buttons: 3,
      pressure: 0.75,
    });
    expect(await getActiveToolbarTool(page)).toBe('eyedropper');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveColor())).toBe('#EE3233');
    expect((await readLogical(0.66, 0.5))[0]).toBeGreaterThan(220);

    // Bypasses armed Shapes without stamping & keeps #shape-active-pill armed
    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'cobalt');
    await strokeFrac(page, box, 0.38, 0.24, 0.62, 0.24, { pointerId: 55, pressure: 0.85 });
    await openBoxControl(page, '#btn-shapes');
    await page.locator('#shapes-popover [data-shape-stamp="star"]').click();
    await expect(page.locator('#shape-active-pill')).toBeVisible();
    await strokeFrac(page, box, 0.5, 0.21, 0.5, 0.27, {
      pointerId: 56,
      button: 5,
      buttons: 32,
      pressure: 0.8,
    });
    await expect(page.locator('#shape-active-pill')).toBeVisible();
    expect((await readLogical(0.5, 0.24))[0]).toBeGreaterThan(220);
    await page.locator('#btn-shape-pill-disarm').click();

    // Bypasses selected Sticker without moving/deleting it
    await page.evaluate(({ x, y }) => window.__STUDIO_DEBUG__?.placeStickerAsset('stk-cat', x, y), {
      x: Math.round(dims.width * 0.5),
      y: Math.round(dims.height * 0.5),
    });
    await expect(page.locator('#btn-sticker-delete')).toBeVisible();
    await strokePen(page, cx - 25, cy, cx + 25, cy, { pointerId: 57, button: 5, buttons: 32, pressure: 0.7 });
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount())).toBe(1);
    await page.locator('#btn-sticker-delete').click();

    // Honors Symmetry (mirror_x) AND active Layer isolation in Studio
    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.clearCanvasConfirmed();
      window.__STUDIO_DEBUG__?.setSymmetryMode('mirror_x');
      window.__STUDIO_DEBUG__?.setActiveLayer(0);
    });
    await waitForLayoutSettle(page);
    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'vermilion');
    await strokeFrac(page, box, 0.24, 0.5, 0.38, 0.5, { pointerId: 58, pressure: 0.9 });
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setActiveLayer(1));
    await selectSwatch(page, 'cobalt');
    await strokeFrac(page, box, 0.24, 0.5, 0.38, 0.5, { pointerId: 59, pressure: 0.9 });
    await strokeFrac(page, box, 0.25, 0.47, 0.37, 0.53, {
      pointerId: 60,
      button: 5,
      buttons: 32,
      pressure: 0.85,
    });
    const leftPx = await readLogical(0.31, 0.5);
    const rightPx = await readLogical(0.69, 0.5);
    expect(leftPx[0]).toBeGreaterThan(leftPx[2] + 30);
    expect(rightPx[0]).toBeGreaterThan(rightPx[2] + 30);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setSymmetryMode('none'));

    // Bypasses Stay-Inside-Lines (No Spill) on fresh Coloring Page while protecting L2 ink
    await page.locator('#btn-quick-new-sheet').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
    await page.locator('.coloring-card-btn[data-page-id="animals-puppy"]').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).not.toBeVisible();
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? ''))
      .toBe('animals-puppy');
    await page.waitForFunction(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return false;
      const { width, height } = dbg.getDimensions();
      return dbg.getColoringRegionAt(Math.round(width * 0.1), Math.round(height * 0.1)) > 0;
    });
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setStayInsideLines(true));
    await waitForLayoutSettle(page);
    const colSheet = await requireSheetRect(page);
    const colDims = await page.evaluate(
      () => window.__STUDIO_DEBUG__?.getDimensions() ?? { width: 1600, height: 1200 }
    );
    const coloringPts = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return null;
      const { width: cw, height: ch } = dbg.getDimensions();
      for (const yf of [0.35, 0.45, 0.55, 0.65]) {
        const y = Math.round(ch * yf);
        for (let x = Math.round(cw * 0.2); x <= Math.round(cw * 0.8); x += 2) {
          if (dbg.readCanvasPixel(x, y)[0] >= 110) continue;
          const x1 = x - 28;
          const x2 = x + 28;
          const reg1 = dbg.getColoringRegionAt(x1, y);
          const reg2 = dbg.getColoringRegionAt(x2, y);
          if (
            reg1 > 0 &&
            reg2 > 0 &&
            reg1 !== reg2 &&
            dbg.readCanvasPixel(x1, y)[0] > 215 &&
            dbg.readCanvasPixel(x2, y)[0] > 215
          ) {
            return { y, x1, x2, wallX: x };
          }
        }
      }
      return null;
    });
    expect(coloringPts).not.toBeNull();
    if (coloringPts) {
      await selectToolIfInactive(page, 'bucket');
      await selectSwatch(page, 'cobalt');
      const toCol = (lx: number, ly: number) => ({
        x: colSheet.left + (lx / colDims.width) * colSheet.width,
        y: colSheet.top + (ly / colDims.height) * colSheet.height,
      });
      const p1 = toCol(coloringPts.x1, coloringPts.y);
      const p2 = toCol(coloringPts.x2, coloringPts.y);
      await page.mouse.click(p1.x, p1.y);
      await page.mouse.click(p2.x, p2.y);
      await waitForLayoutSettle(page);
      await strokePen(page, p1.x - 10, p1.y, p2.x + 10, p2.y, {
        pointerId: 61,
        button: 5,
        buttons: 32,
        pressure: 0.85,
      });
      const res = await page.evaluate(
        ({ y, x1, x2, wallX }) => ({
          r1: window.__STUDIO_DEBUG__?.readCanvasPixel(x1, y) ?? [0, 0, 0, 0],
          r2: window.__STUDIO_DEBUG__?.readCanvasPixel(x2, y) ?? [0, 0, 0, 0],
          wall: window.__STUDIO_DEBUG__?.readCanvasPixel(wallX, y) ?? [255, 255, 255, 255],
        }),
        coloringPts
      );
      expect(res.r1[0]).toBeGreaterThan(215);
      expect(res.r2[0]).toBeGreaterThan(215);
      expect(res.wall[0]).toBeLessThan(165);
    }
  });

  test('4. Contact-only palm cooldown: hovering pen pointermove never blocks immediate 2-finger pinch/pan', async ({
    page,
  }) => {
    await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await waitForLayoutSettle(page);

    const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    const s = await requireSheetRect(page);
    const cx = s.left + s.width * 0.5;
    const cy = s.top + s.height * 0.5;

    await sendPenEvents(
      page,
      '#studio-canvas',
      [0, 1, 2, 3].map((i) => ({ type: 'pointermove' as const, x: cx - 12 + i * 8, y: cy, pointerId: 70 }))
    );
    await waitForLayoutSettle(page);
    const h0 = await readHoverCursor(page);
    expect(h0.mounted && !h0.hidden).toBe(true);

    const client = await page.context().newCDPSession(page);
    try {
      await dispatchCdpPinch(client, page, cx, cy, 40, 100);
      await expect
        .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1))
        .toBeGreaterThan(1.4);
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBe(0);
      const h1 = await readHoverCursor(page);
      expect(!h1.mounted || h1.hidden).toBe(true);

      // Fit All back to 1.0x -> display hash matches blank sheet (0 stray marks)
      await page.locator('#btn-phone-zoom').click();
      await expect
        .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 9))
        .toBeLessThanOrEqual(1.01);
      await waitForLayoutSettle(page);
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(blankHash);
      await selectToolIfInactive(page, 'crayon');
      await strokePen(page, cx - 30, cy - 20, cx + 30, cy - 20, { pointerId: 71, pressure: 0.7, steps: 3 });
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBe(1);
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ id: 11, x: Math.round(cx), y: Math.round(cy + 40), radiusX: 8, radiusY: 8 }],
      });
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ id: 11, x: Math.round(cx + 35), y: Math.round(cy + 40), radiusX: 8, radiusY: 8 }],
      });
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await waitForLayoutSettle(page);
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBe(1);
    } finally {
      await client.detach();
    }
  });

  test('5. Craft studio stylus parity: Sticker Maker, Pattern Maker & Fold Cutout', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await waitForLayoutSettle(page);

    // 5A. Sticker Maker: blank-canvas hardware erase keeps Done disabled; pressure drawing + hardware erase
    await openCreativeMode(page, '#btn-mode-stickers');
    await page.locator('#btn-sticker-tab-own').click();
    await expect(page.locator('#sticker-draw-canvas')).toBeVisible();
    await expect(page.locator('#btn-sticker-commit')).toBeDisabled();

    const stk = await requireBox(page, '#sticker-draw-canvas');
    const stkSel = { selector: '#sticker-draw-canvas', steps: 5 };
    await strokeFrac(page, stk, 0.25, 0.5, 0.75, 0.5, {
      ...stkSel,
      pointerId: 80,
      button: 5,
      buttons: 32,
      pressure: 0.7,
    });
    await expect(page.locator('#btn-sticker-commit')).toBeDisabled();

    await strokeFrac(page, stk, 0.2, 0.28, 0.8, 0.28, { ...stkSel, pointerId: 81, pressure: 0.12 });
    await strokeFrac(page, stk, 0.2, 0.72, 0.8, 0.72, { ...stkSel, pointerId: 82, pressure: 0.96 });
    await expect(page.locator('#btn-sticker-commit')).toBeEnabled();
    const stkInk = await countCanvasInkBands(page, 'sticker-draw-canvas', 'alpha');
    expect(stkInk.light).toBeGreaterThan(200);
    expect(stkInk.heavy).toBeGreaterThan(stkInk.light * 1.45);

    await strokeFrac(page, stk, 0.5, 0.62, 0.5, 0.82, {
      ...stkSel,
      pointerId: 83,
      button: 5,
      buttons: 32,
      pressure: 0.8,
    });
    expect(
      await page.evaluate(() => {
        const cv = document.getElementById('sticker-draw-canvas') as HTMLCanvasElement | null;
        return (
          cv?.getContext('2d')?.getImageData(Math.round(cv.width * 0.5), Math.round(cv.height * 0.72), 1, 1)
            .data[3] ?? 255
        );
      })
    ).toBe(0);
    await page.locator('#btn-close-sticker-studio').click();

    // 5B. Pattern Maker: pressure drawing + hardware erase + Undo
    await openPatternMakerFromToolbar(page);
    await expect(page.locator('#pattern-studio-dialog[open]')).toBeVisible();
    await expect(page.locator('#btn-pattern-commit')).toBeDisabled();
    const pat = await requireBox(page, '#pattern-draw-canvas');
    const patSel = { selector: '#pattern-draw-canvas', steps: 5 };
    await strokeFrac(page, pat, 0.25, 0.5, 0.75, 0.5, {
      ...patSel,
      pointerId: 84,
      button: 5,
      buttons: 32,
      pressure: 0.7,
    });
    await expect(page.locator('#btn-pattern-commit')).toBeDisabled();
    await expect(page.locator('#btn-pattern-undo')).toBeDisabled();

    await strokeFrac(page, pat, 0.18, 0.26, 0.82, 0.26, { ...patSel, pointerId: 85, pressure: 0.12 });
    await strokeFrac(page, pat, 0.18, 0.74, 0.82, 0.74, { ...patSel, pointerId: 86, pressure: 0.96 });
    const patInk = await countCanvasInkBands(page, 'pattern-draw-canvas', 'red');
    expect(patInk.light).toBeGreaterThan(200);
    expect(patInk.heavy).toBeGreaterThan(patInk.light * 1.4);

    await strokeFrac(page, pat, 0.5, 0.62, 0.5, 0.86, {
      ...patSel,
      pointerId: 87,
      button: 2,
      buttons: 3,
      pressure: 0.8,
    });
    const readPatCenter = () =>
      page.evaluate(() => {
        const cv = document.getElementById('pattern-draw-canvas') as HTMLCanvasElement | null;
        return cv
          ? Array.from(
              cv
                .getContext('2d')
                ?.getImageData(Math.round(cv.width * 0.5), Math.round(cv.height * 0.74), 1, 1).data ?? []
            )
          : [0, 0, 0, 0];
      });
    expect((await readPatCenter())[1]).toBeGreaterThan(230);
    await page.locator('#btn-pattern-undo').click();
    await waitForLayoutSettle(page);
    const patAfterUndo = await readPatCenter();
    expect(patAfterUndo[0]).toBeGreaterThan(patAfterUndo[2] + 60);
    await page.locator('#btn-close-pattern-studio').click();

    // 5C. Fold Cutout: button: 2 ignored + eraser_tail undoes last snip once without starting a new snip
    await openCreativeMode(page, '#btn-mode-fold');
    await expect(page.locator('#fold-studio-dialog[open]')).toBeVisible();
    await page.locator('#btn-fold-scissors').click();
    await expect(page.locator('#btn-fold-undo')).toBeDisabled();
    const foldBox = await requireBox(page, '#fold-preview-canvas');
    const foldPt = (wx: number, wy: number) => {
      const cp = wedgeToCanvasPoint(wx, wy, 420, 'fold_4');
      return { x: foldBox.x + (cp.x / 420) * foldBox.width, y: foldBox.y + (cp.y / 420) * foldBox.height };
    };
    const snipA = foldPt(470, 140);
    const snipB = foldPt(590, 260);
    const foldSel = { selector: '#fold-preview-canvas', pressure: 0.6, steps: 5 };
    await strokePen(page, snipA.x, snipA.y, snipB.x, snipB.y, { ...foldSel, pointerId: 88 });
    await expect(page.locator('#btn-fold-undo')).toBeEnabled();
    await expect(page.locator('#btn-fold-commit')).toBeEnabled();
    const hashAfterSnip = await hashCanvasById(page, 'fold-live-unfolded-canvas');

    await strokePen(page, snipA.x, snipA.y, snipB.x, snipB.y, {
      ...foldSel,
      pointerId: 89,
      button: 2,
      buttons: 3,
    });
    expect(await hashCanvasById(page, 'fold-live-unfolded-canvas')).toBe(hashAfterSnip);
    await expect(page.locator('#btn-fold-commit')).toBeEnabled();

    await strokePen(page, snipA.x, snipA.y, snipB.x, snipB.y, {
      ...foldSel,
      pointerId: 90,
      button: 5,
      buttons: 32,
    });
    await expect(page.locator('#btn-fold-undo')).toBeDisabled();
    await expect(page.locator('#btn-fold-commit')).toBeDisabled();
    await page.locator('#btn-close-fold-studio').click();
  });
});
