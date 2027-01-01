import { expect, type Page, test } from '@playwright/test';
import {
  dragStroke,
  selectSwatch,
  selectToolIfInactive,
  waitForLayoutSettle,
  waitForStudioReady,
} from './helpers/studio-e2e-helpers';

async function drawFraction(page: Page, x0f: number, y0f: number, x1f: number, y1f: number): Promise<void> {
  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas boundingBox');
  await dragStroke(
    page,
    box.x + box.width * x0f,
    box.y + box.height * y0f,
    box.x + box.width * x1f,
    box.y + box.height * y1f,
    6
  );
}

async function readCenterPixel(page: Page, xf = 0.5, yf = 0.5): Promise<[number, number, number, number]> {
  return page.evaluate(
    ([pxf, pyf]) => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return [0, 0, 0, 0];
      const { width, height } = dbg.getDimensions();
      return dbg.readCanvasPixel(Math.round(width * pxf), Math.round(height * pyf));
    },
    [xf, yf]
  );
}

test.describe('Wave 6b: Natural Layer Selection & Cross-State Hardening', () => {
  test('multi-layer artwork saved while L1 (0) is selected beneath painted L2 re-opens and reloads on L2 (1) so new strokes land ON TOP', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForStudioReady(page);
    await waitForLayoutSettle(page);

    // Paint Mint Green on L2 (1), then switch active selection down to L1 (0) and draw underneath
    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.setTier('create');
      window.__STUDIO_DEBUG__?.setActiveLayer(1);
    });
    await selectToolIfInactive(page, 'bucket');
    await selectSwatch(page, 'mint');
    await drawFraction(page, 0.5, 0.5, 0.51, 0.51);
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount() ?? Promise.resolve(0)))
      .toBeGreaterThanOrEqual(1);
    await waitForLayoutSettle(page);

    await page.evaluate(() => window.__STUDIO_DEBUG__?.setActiveLayer(0));
    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'cobalt');
    await drawFraction(page, 0.25, 0.25, 0.4, 0.25);
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount() ?? Promise.resolve(0)))
      .toBeGreaterThanOrEqual(2);
    await waitForLayoutSettle(page);

    const savedId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '');
    expect(savedId).not.toBe('');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveLayerIndex())).toBe(0);

    // Open a fresh Blank sheet, then re-open the saved artwork from My Art -> must land on L2 (1)
    await page.locator('#btn-quick-new-sheet').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
    await page.locator('[data-sheet-choice="blank"]').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).not.toBeVisible();

    await page.locator('#btn-sheets-ribbon').click();
    await expect(page.locator('#gallery-dialog[open]')).toBeVisible();
    await page.locator(`.gallery-card[data-artwork-id="${savedId}"] .gallery-thumb-btn`).click();
    await expect(page.locator('#gallery-dialog[open]')).not.toBeVisible();
    await waitForLayoutSettle(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveLayerIndex())).toBe(1);

    // Cold reload must also land on L2 (1) so new Vermilion stroke paints ON TOP of Mint L2
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
    await waitForLayoutSettle(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveLayerIndex())).toBe(1);

    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'vermilion');
    await drawFraction(page, 0.3, 0.5, 0.7, 0.5);
    await waitForLayoutSettle(page);

    const centerPx = await readCenterPixel(page, 0.5, 0.5);
    expect(centerPx[0], 'Vermilion red channel on top of Mint L2').toBeGreaterThan(170);
    expect(centerPx[1], 'Vermilion green channel suppressed on top of Mint L2').toBeLessThan(120);
  });

  test('hiding the active layer (L2) shifts activeLayerIndex to L1 (0) and drawing afterwards keeps L2 hidden', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForStudioReady(page);
    await waitForLayoutSettle(page);

    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.setTier('create');
      window.__STUDIO_DEBUG__?.setActiveLayer(1);
    });
    await selectToolIfInactive(page, 'bucket');
    await selectSwatch(page, 'mint');
    await drawFraction(page, 0.5, 0.5, 0.51, 0.51);
    await waitForLayoutSettle(page);

    const mintPx = await readCenterPixel(page, 0.5, 0.5);
    expect(mintPx[0]).toBeLessThan(80);
    expect(mintPx[1]).toBeGreaterThan(150);

    // Hide active L2 in #layers-popover -> active shifts to L1 (0)
    await page.locator('#btn-layers').click();
    await expect(page.locator('#layers-popover')).toBeVisible();
    const l2Eye = page.locator('#layers-popover .layer-row[data-layer-index="1"] .layer-eye-btn');
    await l2Eye.click();
    await expect(l2Eye).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#layers-label')).toHaveText('L1/2');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveLayerIndex())).toBe(0);
    await page.locator('#btn-close-layers-popover').click();

    // Draw on L1 afterwards -> L2 must stay hidden (no unexpected un-hide)
    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'vermilion');
    await drawFraction(page, 0.25, 0.25, 0.75, 0.25);
    await waitForLayoutSettle(page);

    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveLayerIndex())).toBe(0);
    const centerAfterDraw = await readCenterPixel(page, 0.5, 0.5);
    expect(centerAfterDraw[0], 'Center stays warm ivory paper while L2 remains hidden').toBeGreaterThan(235);
    expect(centerAfterDraw[1]).toBeGreaterThan(235);

    await page.locator('#btn-layers').click();
    await expect(
      page.locator('#layers-popover .layer-row[data-layer-index="1"] .layer-eye-btn')
    ).toHaveAttribute('aria-pressed', 'false');
  });

  test('switching a 1-layer Create drawing (paint on L1 only) to Play keeps strokes and Fill operating on L1 (0)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForStudioReady(page);
    await waitForLayoutSettle(page);

    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await expect(page.locator('#layers-label')).toHaveText('L1/2');

    // Draw a closed Charcoal Ink box on L1 only (L2 stays completely empty)
    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'ink');
    await drawFraction(page, 0.28, 0.28, 0.72, 0.28);
    await drawFraction(page, 0.72, 0.28, 0.72, 0.72);
    await drawFraction(page, 0.72, 0.72, 0.28, 0.72);
    await drawFraction(page, 0.28, 0.72, 0.28, 0.28);
    await waitForLayoutSettle(page);

    // Switch to Play -> active layer must stay on L1 (0) rather than jumping to empty L2 (1)
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('play'));
    await waitForLayoutSettle(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveLayerIndex())).toBe(0);

    // Bucket Fill inside the L1 ink box must stop at the L1 box boundary
    await selectToolIfInactive(page, 'bucket');
    await selectSwatch(page, 'vermilion');
    await drawFraction(page, 0.5, 0.5, 0.51, 0.51);
    await waitForLayoutSettle(page);

    const insidePx = await readCenterPixel(page, 0.5, 0.5);
    const outsidePx = await readCenterPixel(page, 0.1, 0.1);
    expect(insidePx[0], 'Inside L1 box filled Vermilion').toBeGreaterThan(170);
    expect(insidePx[1]).toBeLessThan(120);
    expect(outsidePx[0], 'Outside L1 box stays Warm Ivory').toBeGreaterThan(235);
    expect(outsidePx[1]).toBeGreaterThan(235);
    expect(outsidePx[2]).toBeGreaterThan(225);
  });
});
