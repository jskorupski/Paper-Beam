import { type CDPSession, expect, type Page, test } from '@playwright/test';
import {
  dragStroke,
  openBoxControl,
  openDeskMenuTrigger,
  selectSwatch,
  selectToolIfInactive,
  waitForLayoutSettle,
  waitForStudioReady,
} from './helpers/studio-e2e-helpers';

async function dispatchCdpPinch(
  client: CDPSession,
  page: Page,
  p1Start: { x: number; y: number },
  p2Start: { x: number; y: number },
  p1End: { x: number; y: number },
  p2End: { x: number; y: number },
  steps = 5
): Promise<void> {
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ id: 1, x: Math.round(p1Start.x), y: Math.round(p1Start.y), radiusX: 8, radiusY: 8 }],
  });
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { id: 1, x: Math.round(p1Start.x), y: Math.round(p1Start.y), radiusX: 8, radiusY: 8 },
      { id: 2, x: Math.round(p2Start.x), y: Math.round(p2Start.y), radiusX: 8, radiusY: 8 },
    ],
  });
  for (let i = 1; i <= steps; i++) {
    const u = i / steps;
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [
        {
          id: 1,
          x: Math.round(p1Start.x + (p1End.x - p1Start.x) * u),
          y: Math.round(p1Start.y + (p1End.y - p1Start.y) * u),
          radiusX: 8,
          radiusY: 8,
        },
        {
          id: 2,
          x: Math.round(p2Start.x + (p2End.x - p2Start.x) * u),
          y: Math.round(p2Start.y + (p2End.y - p2Start.y) * u),
          radiusX: 8,
          radiusY: 8,
        },
      ],
    });
    await waitForLayoutSettle(page);
  }
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await waitForLayoutSettle(page);
}

test.describe('Multi-Touch Co-Draw, Pinch Takeover, Pan Rails & Interruption Recovery', () => {
  test('Play 5-finger CDP co-draw enforces 6th-finger cap and unlocks data-stroke-active cleanly', async ({
    page,
  }) => {
    const externalRequests = await waitForStudioReady(page);
    await selectToolIfInactive(page, 'crayon');
    await selectSwatch(page, 'vermilion');
    await waitForLayoutSettle(page);

    const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    const sheet = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
    expect(sheet).not.toBeNull();
    if (!sheet) return;

    const client = await page.context().newCDPSession(page);
    try {
      const y0 = Math.round(sheet.top + sheet.height * 0.25);
      const fiveStart = [0.14, 0.32, 0.5, 0.68, 0.86].map((xf, idx) => ({
        id: idx + 1,
        x: Math.round(sheet.left + sheet.width * xf),
        y: y0,
        radiusX: 8,
        radiusY: 8,
      }));
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fiveStart });

      const fiveMoved = fiveStart.map((p) => ({ ...p, y: p.y + 32 }));
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fiveMoved });

      await expect
        .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? 0))
        .toBe(5);
      await expect(page.locator('#app-shell')).toHaveAttribute('data-stroke-active', 'true');

      // 6th finger lands while 5 are drawing -> capped strictly at 5 active strokes
      const sixthStart = {
        id: 6,
        x: Math.round(sheet.left + sheet.width * 0.5),
        y: Math.round(sheet.top + sheet.height * 0.62),
        radiusX: 8,
        radiusY: 8,
      };
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [...fiveMoved, sixthStart],
      });
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          ...fiveMoved.map((p) => ({ ...p, y: p.y + 18 })),
          { ...sixthStart, y: sixthStart.y + 28 },
        ],
      });
      await waitForLayoutSettle(page);
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? 0)).toBe(5);

      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect
        .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? -1))
        .toBe(0);
      await expect(page.locator('#app-shell')).toHaveAttribute('data-stroke-active', 'false');

      const afterHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
      expect(afterHash).not.toBe(blankHash);
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBeGreaterThanOrEqual(
        5
      );
      expect(externalRequests).toEqual([]);
    } finally {
      await client.detach();
    }
  });

  test('Create 2-finger CDP pinch, <1.04x snap-back, armed Shapes takeover, and open popover 2-finger dismiss leave zero stray marks', async ({
    page,
  }) => {
    const externalRequests = await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await waitForLayoutSettle(page);

    const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    const sheet = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
    expect(sheet).not.toBeNull();
    if (!sheet) return;
    const cx = sheet.left + sheet.width * 0.5;
    const cy = sheet.top + sheet.height * 0.5;

    const client = await page.context().newCDPSession(page);
    try {
      // 1. 2-finger pinch zooms cleanly above 1.5x with zero strokes
      await dispatchCdpPinch(
        client,
        page,
        { x: cx - 45, y: cy },
        { x: cx + 45, y: cy },
        { x: cx - 105, y: cy },
        { x: cx + 105, y: cy }
      );
      await expect
        .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1))
        .toBeGreaterThan(1.5);
      await expect(page.locator('#app-shell')).toHaveAttribute('data-stroke-active', 'false');
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBe(0);

      await page.locator('#btn-phone-zoom').click();
      await expect
        .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 9))
        .toBeLessThanOrEqual(1.01);

      // 2. Tiny <1.04x pinch snaps cleanly back to 1.0x on release
      await dispatchCdpPinch(
        client,
        page,
        { x: cx - 50, y: cy },
        { x: cx + 50, y: cy },
        { x: cx - 51, y: cy },
        { x: cx + 51, y: cy },
        2
      );
      await expect.poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 9)).toBe(1);
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBe(0);

      // 3. Armed Shapes 2-finger pinch takeover leaves zero stray shape
      await openBoxControl(page, '#btn-shapes');
      await page.locator('#shapes-popover-grid [data-shape-stamp]').first().click();
      await expect(page.locator('#shape-active-pill')).toBeVisible();
      await waitForLayoutSettle(page);

      await dispatchCdpPinch(
        client,
        page,
        { x: cx - 45, y: cy },
        { x: cx + 45, y: cy },
        { x: cx - 100, y: cy },
        { x: cx + 100, y: cy }
      );
      await expect
        .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1))
        .toBeGreaterThan(1.4);
      await page.locator('#btn-phone-zoom').click();
      await expect
        .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 9))
        .toBeLessThanOrEqual(1.01);
      await waitForLayoutSettle(page);
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBe(0);
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(blankHash);
      await page.locator('#btn-shape-pill-disarm').click();
      await expect(page.locator('#shape-active-pill')).toBeHidden();

      // 4. Open popover 2-finger dismissal leaves zero stray stroke or zoom
      await openBoxControl(page, '#btn-paper-sheet');
      await expect(page.locator('#paper-popover')).toBeVisible();
      await dispatchCdpPinch(
        client,
        page,
        { x: cx - 40, y: cy },
        { x: cx + 40, y: cy },
        { x: cx - 80, y: cy + 20 },
        { x: cx + 80, y: cy + 20 },
        3
      );
      await expect(page.locator('#paper-popover')).toBeHidden();
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBe(0);
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 9)).toBeLessThanOrEqual(1.01);
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(blankHash);
      expect(externalRequests).toEqual([]);
    } finally {
      await client.detach();
    }
  });

  test('Pan-rail scrubbing in Left-Handed zoomed view, Fit All (>1.01 threshold), and Play tier zoom reset to 1.0x', async ({
    page,
  }) => {
    await waitForStudioReady(page);
    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.setTier('create');
      window.__STUDIO_DEBUG__?.setLeftHanded(true);
    });
    await waitForLayoutSettle(page);
    await expect(page.locator('body')).toHaveClass(/left-handed/);

    const sheet0 = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
    expect(sheet0).not.toBeNull();
    if (!sheet0) return;
    const cx = sheet0.left + sheet0.width * 0.5;
    const cy = sheet0.top + sheet0.height * 0.5;

    const client = await page.context().newCDPSession(page);
    try {
      await dispatchCdpPinch(
        client,
        page,
        { x: cx - 45, y: cy },
        { x: cx + 45, y: cy },
        { x: cx - 105, y: cy },
        { x: cx + 105, y: cy }
      );
      await expect
        .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1))
        .toBeGreaterThan(1.5);
      await expect(page.locator('#pan-rail-h')).toBeVisible();
      await expect(page.locator('#pan-rail-v')).toBeVisible();
      await expect(page.locator('#btn-phone-zoom')).toBeVisible();

      const beforeLeft = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.().left ?? 0);
      const railBox = await page.locator('#pan-rail-h').boundingBox();
      expect(railBox).not.toBeNull();
      if (!railBox) return;

      await page.mouse.move(railBox.x + railBox.width * 0.5, railBox.y + railBox.height * 0.5);
      await page.mouse.down();
      await page.mouse.move(railBox.x + railBox.width * 0.88, railBox.y + railBox.height * 0.5, { steps: 6 });
      await page.mouse.up();
      await waitForLayoutSettle(page);

      const afterLeft = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.().left ?? 0);
      expect(afterLeft).toBeLessThan(beforeLeft - 10);

      // Fit All resets zoom <= 1.01 and hides pan rails & Fit All button
      await page.locator('#btn-phone-zoom').click();
      await expect
        .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 9))
        .toBeLessThanOrEqual(1.01);
      await expect(page.locator('#pan-rail-h')).toBeHidden();
      await expect(page.locator('#pan-rail-v')).toBeHidden();
      await expect(page.locator('#btn-phone-zoom')).toBeHidden();

      // Pinch zoom again, then switch to Play tier -> resets zoom cleanly to 1.0x
      await dispatchCdpPinch(
        client,
        page,
        { x: cx - 45, y: cy },
        { x: cx + 45, y: cy },
        { x: cx - 100, y: cy },
        { x: cx + 100, y: cy }
      );
      await expect
        .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1))
        .toBeGreaterThan(1.4);
      await expect(page.locator('#pan-rail-h')).toBeVisible();

      await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('play'));
      await expect.poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 9)).toBe(1);
      await expect(page.locator('#pan-rail-h')).toBeHidden();
      await expect(page.locator('#pan-rail-v')).toBeHidden();
      await expect(page.locator('#btn-phone-zoom')).toBeHidden();
    } finally {
      await page.evaluate(() => window.__STUDIO_DEBUG__?.setLeftHanded(false));
      await client.detach();
    }
  });

  test('Mid-stroke blur, visibilitychange(hidden), pointercancel, and touch lostpointercapture(0,0) recover with zero streaks', async ({
    page,
  }) => {
    await waitForStudioReady(page);
    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'vermilion');
    await waitForLayoutSettle(page);

    const sheet = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
    expect(sheet).not.toBeNull();
    if (!sheet) return;
    const cx = sheet.left + sheet.width * 0.5;
    const cy = sheet.top + sheet.height * 0.5;

    // 1. Mid-stroke window blur
    await page.mouse.move(cx - 40, cy - 35);
    await page.mouse.down();
    await page.mouse.move(cx + 40, cy - 35, { steps: 5 });
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? 0))
      .toBe(1);
    await expect(page.locator('#app-shell')).toHaveAttribute('data-stroke-active', 'true');
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? -1))
      .toBe(0);
    await expect(page.locator('#app-shell')).toHaveAttribute('data-stroke-active', 'false');
    await page.mouse.up();
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBeGreaterThanOrEqual(1);

    // 2. Mid-stroke visibilitychange(hidden)
    await page.mouse.move(cx - 40, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 40, cy, { steps: 5 });
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? 0))
      .toBe(1);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    });
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? -1))
      .toBe(0);
    await expect(page.locator('#app-shell')).toHaveAttribute('data-stroke-active', 'false');
    await page.mouse.up();

    // 3. Mid-stroke pointercancel
    await page.evaluate(
      ({ x, y }) => {
        const c = document.getElementById('studio-canvas');
        if (!c) return;
        c.dispatchEvent(
          new PointerEvent('pointerdown', {
            bubbles: true,
            pointerId: 77,
            pointerType: 'touch',
            clientX: x - 30,
            clientY: y + 35,
            width: 48,
            height: 48,
          })
        );
        c.dispatchEvent(
          new PointerEvent('pointermove', {
            bubbles: true,
            pointerId: 77,
            pointerType: 'touch',
            clientX: x + 20,
            clientY: y + 35,
            width: 48,
            height: 48,
          })
        );
      },
      { x: cx, y: cy }
    );
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? 0))
      .toBe(1);
    await page.evaluate(() => {
      window.dispatchEvent(
        new PointerEvent('pointercancel', { bubbles: true, pointerId: 77, pointerType: 'touch' })
      );
    });
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? -1))
      .toBe(0);
    await expect(page.locator('#app-shell')).toHaveAttribute('data-stroke-active', 'false');

    // 4. Touch lostpointercapture(0,0) keeps stroke active and commits cleanly with ZERO (0,0) streak
    const beforeSamples = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return null;
      const { width: w, height: h } = dbg.getDimensions();
      return {
        corner: dbg.readCanvasPixel(4, 4),
        upperLeft: dbg.readCanvasPixel(Math.round(w * 0.12), Math.round(h * 0.12)),
      };
    });
    expect(beforeSamples).not.toBeNull();

    await page.evaluate(
      ({ x, y }) => {
        const c = document.getElementById('studio-canvas');
        if (!c) return;
        c.dispatchEvent(
          new PointerEvent('pointerdown', {
            bubbles: true,
            pointerId: 88,
            pointerType: 'touch',
            clientX: x - 35,
            clientY: y + 70,
            width: 52,
            height: 52,
          })
        );
        c.dispatchEvent(
          new PointerEvent('pointermove', {
            bubbles: true,
            pointerId: 88,
            pointerType: 'touch',
            clientX: x + 20,
            clientY: y + 70,
            width: 52,
            height: 52,
          })
        );
      },
      { x: cx, y: cy }
    );
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? 0))
      .toBe(1);

    await page.evaluate(() => {
      const c = document.getElementById('studio-canvas');
      c?.dispatchEvent(
        new PointerEvent('lostpointercapture', {
          bubbles: false,
          pointerId: 88,
          pointerType: 'touch',
          clientX: 0,
          clientY: 0,
          buttons: 0,
        })
      );
    });
    await waitForLayoutSettle(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? 0)).toBe(1);

    await page.evaluate(
      ({ x, y }) => {
        const c = document.getElementById('studio-canvas');
        c?.dispatchEvent(
          new PointerEvent('pointermove', {
            bubbles: true,
            pointerId: 88,
            pointerType: 'touch',
            clientX: x + 55,
            clientY: y + 70,
            width: 52,
            height: 52,
          })
        );
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            bubbles: true,
            pointerId: 88,
            pointerType: 'touch',
            clientX: x + 55,
            clientY: y + 70,
            width: 52,
            height: 52,
          })
        );
      },
      { x: cx, y: cy }
    );
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? -1))
      .toBe(0);
    await expect(page.locator('#app-shell')).toHaveAttribute('data-stroke-active', 'false');

    const afterSamples = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return null;
      const { width: w, height: h } = dbg.getDimensions();
      return {
        corner: dbg.readCanvasPixel(4, 4),
        upperLeft: dbg.readCanvasPixel(Math.round(w * 0.12), Math.round(h * 0.12)),
      };
    });
    expect(afterSamples).toEqual(beforeSamples);
  });

  test('Interrupted timed hold rings (0.8s Tier drag-off & blur, 1.5s Gallery delete blur, 2.0s Parent Gate blur) cancel cleanly', async ({
    page,
  }) => {
    await waitForStudioReady(page);
    const sheet = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
    expect(sheet).not.toBeNull();
    if (!sheet) return;

    await dragStroke(
      page,
      sheet.left + sheet.width * 0.35,
      sheet.top + sheet.height * 0.45,
      sheet.left + sheet.width * 0.65,
      sheet.top + sheet.height * 0.45
    );
    await expect
      .poll(async () => (await page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount())) ?? 0)
      .toBeGreaterThanOrEqual(1);

    // 1. 0.8s Tier hold: drag-off > 28px and blur both cancel without opening #tier-dialog
    const tierSel = await openDeskMenuTrigger(page, '#btn-tier');
    const tierBtn = page.locator(tierSel).first();
    const tierBox = await tierBtn.boundingBox();
    expect(tierBox).not.toBeNull();
    if (!tierBox) return;
    const tcx = tierBox.x + tierBox.width * 0.5;
    const tcy = tierBox.y + tierBox.height * 0.5;
    const driftTargetX = tcx > 180 ? tcx - 46 : tcx + 46;

    await page.mouse.move(tcx, tcy);
    await page.mouse.down();
    await expect(tierBtn).toHaveClass(/is-holding/);
    await page.mouse.move(driftTargetX, tcy, { steps: 3 });
    await expect(tierBtn).not.toHaveClass(/is-holding/);
    await page.mouse.up();
    await expect(page.locator('#tier-dialog[open]')).toHaveCount(0);

    await page.mouse.move(tcx, tcy);
    await page.mouse.down();
    await expect(tierBtn).toHaveClass(/is-holding/);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(tierBtn).not.toHaveClass(/is-holding/);
    await page.mouse.up();
    await expect(page.locator('#tier-dialog[open]')).toHaveCount(0);

    // 2. 2.0s Parent Gate hold: blur cancels cleanly without opening #parent-gate-dialog
    const parentSel = await openDeskMenuTrigger(page, '#btn-parent-gate');
    const parentBtn = page.locator(parentSel).first();
    const parentBox = await parentBtn.boundingBox();
    expect(parentBox).not.toBeNull();
    if (!parentBox) return;

    await page.mouse.move(parentBox.x + parentBox.width * 0.5, parentBox.y + parentBox.height * 0.5);
    await page.mouse.down();
    await expect(parentBtn).toHaveClass(/is-holding/);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(parentBtn).not.toHaveClass(/is-holding/);
    await page.mouse.up();
    await expect(page.locator('#parent-gate-dialog[open]')).toHaveCount(0);

    if (await page.locator('#btn-close-desk-menu').isVisible()) {
      await page.locator('#btn-close-desk-menu').click();
    }

    // 3. 1.5s Gallery Delete hold: blur cancels cleanly without deleting artwork or showing undo toast
    await page.locator('#btn-sheets-ribbon').click();
    await expect(page.locator('#gallery-dialog[open]')).toBeVisible();
    const delBtn = page.locator('.gallery-delete-btn').first();
    await expect(delBtn).toBeVisible();
    const delBox = await delBtn.boundingBox();
    expect(delBox).not.toBeNull();
    if (!delBox) return;

    const cardsBefore = await page.locator('.gallery-card').count();
    await page.mouse.move(delBox.x + delBox.width * 0.5, delBox.y + delBox.height * 0.5);
    await page.mouse.down();
    await expect(delBtn).toHaveClass(/is-holding/);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(delBtn).not.toHaveClass(/is-holding/);
    await page.mouse.up();
    expect(await page.locator('.gallery-card').count()).toBe(cardsBefore);
    await expect(page.locator('#studio-undo-toast')).toBeHidden();
    await page.locator('#btn-close-gallery').click();
  });
});
