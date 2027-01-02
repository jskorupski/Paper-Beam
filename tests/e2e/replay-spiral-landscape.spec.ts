import {
  dragStroke,
  requireSheetRect,
  selectSwatch,
  selectToolIfInactive,
  waitForLayoutSettle,
  waitForStudioReady,
} from './helpers/studio-e2e-helpers';
import { expect, test } from './helpers/studio-fixture';

test.describe('Unified Replay Timing, Spiral Sub-Modes & Slim Landscape Dock', () => {
  test('replays a 15+ stamp Shape Trail briskly alongside a normal brush stroke at 1x', async ({ page }) => {
    await page.setViewportSize({ width: 1194, height: 834 });
    await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await waitForLayoutSettle(page);

    const sheet = await requireSheetRect(page);
    await selectSwatch(page, 'vermilion');
    await selectToolIfInactive(page, 'crayon');
    await dragStroke(
      page,
      sheet.left + sheet.width * 0.16,
      sheet.top + sheet.height * 0.25,
      sheet.left + sheet.width * 0.66,
      sheet.top + sheet.height * 0.25,
      8
    );

    // Arm rainbow_arc in Trail mode and drag across ~55% of the sheet width
    await page.locator('#btn-compact-shapes').click();
    await page.locator('#shapes-popover').waitFor({ state: 'visible' });
    await page.locator('#shapes-popover [data-shape-mode="trail"]').click();
    await page.locator('#shapes-popover [data-shape-stamp="rainbow_arc"]').first().click();
    await expect(page.locator('#shapes-popover')).toBeHidden();
    await waitForLayoutSettle(page);
    await dragStroke(
      page,
      sheet.left + sheet.width * 0.16,
      sheet.top + sheet.height * 0.6,
      sheet.left + sheet.width * 0.72,
      sheet.top + sheet.height * 0.6,
      16
    );
    await waitForLayoutSettle(page);

    // Open Movie Replay at 1x and measure total wall-clock completion
    const replayBtn = page.locator('#btn-top-replay');
    await expect(replayBtn).toBeVisible();
    const startMs = Date.now();
    await replayBtn.click();
    await page.locator('#replay-dialog[open]').waitFor({ state: 'visible' });
    const cmdCount = await page.evaluate(() => {
      const sc = document.getElementById('replay-scrubber') as HTMLInputElement | null;
      return sc ? Number(sc.max) : 0;
    });
    expect(cmdCount).toBeGreaterThanOrEqual(8);
    await page.waitForFunction(
      () => {
        const sc = document.getElementById('replay-scrubber') as HTMLInputElement | null;
        return Boolean(sc && Number(sc.max) > 0 && Number(sc.value) >= Number(sc.max));
      },
      undefined,
      { timeout: 3500 }
    );
    const elapsedMs = Date.now() - startMs;
    expect(elapsedMs).toBeLessThan(3000);

    await page.locator('#btn-close-replay').click();
    await expect(page.locator('#replay-dialog')).not.toHaveAttribute('open');
  });

  test('exposes contextual 4-style Spiral Symmetry picker with Vortex anchored default', async ({ page }) => {
    await page.setViewportSize({ width: 1194, height: 834 });
    await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await waitForLayoutSettle(page);

    await page.locator('#btn-dock-mirror').click();
    await expect(page.locator('#symmetry-popover')).toBeVisible();
    await page.locator('#symmetry-popover [data-symmetry-mode="spiral"]').click();

    // Tapping Spiral when inactive keeps popover open and reveals #spiral-sub-toggle
    await expect(page.locator('#symmetry-popover')).toBeVisible();
    await expect(page.locator('#spiral-sub-toggle')).toBeVisible();
    await expect(page.locator('#spiral-sub-toggle [data-spiral-mode]')).toHaveCount(4);
    await expect(page.locator('#spiral-sub-toggle [data-spiral-mode="spiral_vortex"]')).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // Cycle to Double Spiral (closes popover) and verify active mode + badge
    await page.locator('#spiral-sub-toggle [data-spiral-mode="spiral_double"]').click();
    await expect(page.locator('#symmetry-popover')).toBeHidden();
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getSymmetryMode())).toBe('spiral_double');
    await expect(page.locator('#btn-dock-mirror .modifier-badge')).toHaveText('∞⇄');

    // Reopen -> switch back to Vortex -> draw -> confirm pixels changed
    await page.locator('#btn-dock-mirror').click();
    await expect(page.locator('#spiral-sub-toggle')).toBeVisible();
    await page.locator('#spiral-sub-toggle [data-spiral-mode="spiral_vortex"]').click();
    await expect(page.locator('#symmetry-popover')).toBeHidden();
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getSymmetryMode())).toBe('spiral_vortex');

    const beforeHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    const sheet = await requireSheetRect(page);
    await selectSwatch(page, 'violet');
    await selectToolIfInactive(page, 'marker');
    await dragStroke(
      page,
      sheet.left + sheet.width * 0.58,
      sheet.top + sheet.height * 0.35,
      sheet.left + sheet.width * 0.68,
      sheet.top + sheet.height * 0.52,
      10
    );
    await waitForLayoutSettle(page);
    const afterHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(afterHash).not.toBe(beforeHash);
  });

  test('renders uncramped iPad Pro 11" (1194x834) Unified Slim Landscape Dock with popover parity and Left-Handed mirror', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 834, height: 1194 });
    await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await waitForLayoutSettle(page);
    const portraitArea = await page.evaluate(() => {
      const r = document.getElementById('studio-canvas')?.getBoundingClientRect();
      return r ? r.width * r.height : 0;
    });

    await page.setViewportSize({ width: 1194, height: 834 });
    await waitForLayoutSettle(page);
    const landMetrics = await page.evaluate(() => {
      const fh = document.getElementById('folio-header');
      const rail = document.getElementById('tool-rail')?.getBoundingClientRect();
      const sizeBtn = document.getElementById('btn-rail-brush-size')?.getBoundingClientRect();
      const cv = document.getElementById('studio-canvas')?.getBoundingClientRect();
      return {
        folioHidden: fh ? getComputedStyle(fh).display === 'none' : true,
        railW: rail ? Math.round(rail.width) : 0,
        sizeH: sizeBtn ? Math.round(sizeBtn.height) : 0,
        canvasArea: cv ? cv.width * cv.height : 0,
        areaRatio: cv ? (cv.width * cv.height) / (window.innerWidth * window.innerHeight) : 0,
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
        overflowY: document.documentElement.scrollHeight - window.innerHeight,
      };
    });

    expect(landMetrics.folioHidden).toBe(true);
    expect(landMetrics.railW).toBeGreaterThanOrEqual(70);
    expect(landMetrics.railW).toBeLessThanOrEqual(78);
    expect(landMetrics.sizeH).toBeGreaterThanOrEqual(46);
    expect(landMetrics.areaRatio).toBeGreaterThanOrEqual(0.72);
    expect(landMetrics.overflowX).toBeLessThanOrEqual(0);
    expect(landMetrics.overflowY).toBeLessThanOrEqual(1);
    expect(landMetrics.canvasArea).toBeGreaterThanOrEqual(portraitArea * 0.92);

    // Check popovers & Left-Handed mirror stay inside viewport
    for (const leftHanded of [false, true]) {
      await page.evaluate((lh) => document.body.classList.toggle('left-handed', lh), leftHanded);
      await waitForLayoutSettle(page);
      for (const [trigger, pop, close] of [
        ['#btn-rail-brush-size', '#brush-popover', '#btn-close-brush-popover'],
        ['#btn-dock-mirror', '#symmetry-popover', '#btn-close-symmetry-popover'],
        ['#btn-compact-shapes', '#shapes-popover', '#btn-close-shapes-popover'],
        ['#btn-paper-sheet', '#paper-popover', '#btn-close-paper-popover'],
        ['#btn-layers', '#layers-popover', '#btn-close-layers-popover'],
        ['#btn-compact-stickers', '#sticker-studio-drawer', '#btn-close-sticker-studio'],
      ] as const) {
        await page.locator(trigger).click();
        await expect(page.locator(pop)).toBeVisible();
        const bounds = await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          const r = el?.getBoundingClientRect();
          return r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null;
        }, pop);
        expect(bounds, `${pop} lh=${leftHanded}`).not.toBeNull();
        expect(bounds?.left ?? -1).toBeGreaterThanOrEqual(0);
        expect(bounds?.top ?? -1).toBeGreaterThanOrEqual(0);
        expect(bounds?.right ?? 9999).toBeLessThanOrEqual(1195);
        expect(bounds?.bottom ?? 9999).toBeLessThanOrEqual(835);
        await page.locator(close).click();
        await expect(page.locator(pop)).toBeHidden();
      }
    }
  });
});
