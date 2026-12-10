import { expect, test } from '@playwright/test';

async function waitForReady(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#app-shell[data-restored="true"]');
  await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  );
}

test.describe('Canvas Sizing, Rotation, Display Backing & Detail Zoom Regressions', () => {
  test('never zoom-unzooms on Desk Menu 2x Zoom across mismatched legacy dimensions or expands on reload', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForReady(page);

    // Seed a saved 3:4 (1200x1600) artwork on a narrower 390x844 phone to simulate aspect mismatch (> 1.15)
    const box = await page.locator('#studio-canvas').boundingBox();
    expect(box).not.toBeNull();
    if (!box) return;

    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.45);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.5, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(80);

    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.setOrientation('portrait');
    });
    await page.mouse.move(box.x + box.width * 0.48, box.y + box.height * 0.48);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.54, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(180);

    // Reload: must keep exact 1200x1600 dimensions at 1x Fit-All without auto-expanding
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
    await page.waitForTimeout(200);

    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions())).toEqual({
      width: 1200,
      height: 1600,
    });
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 0)).toBeLessThanOrEqual(1.01);
    await expect(page.locator('#btn-phone-zoom')).toBeHidden();

    // Tap Desk Menu 2x Zoom -> stays zoomed near 2.0x (never bounces back to 1x!)
    await page.locator('#btn-desk-menu').click();
    await page.locator('#btn-desk-zoom').click();
    await page.locator('#btn-close-desk-menu').click();
    await page.waitForTimeout(300);

    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1)).toBeGreaterThan(1.9);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions())).toEqual({
      width: 1200,
      height: 1600,
    });
    await expect(page.locator('#btn-phone-zoom')).toBeVisible();
    await expect(page.locator('#zoom-label')).toHaveText('Fit All');

    // Tapping Fit All returns cleanly to 1x and hides #btn-phone-zoom
    await page.locator('#btn-phone-zoom').click();
    await page.waitForTimeout(120);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 0)).toBeLessThanOrEqual(1.01);
    await expect(page.locator('#btn-phone-zoom')).toBeHidden();
  });

  test('keeps display backing aspect locked to CSS box and preserves unstretched coloring placement across cache hits and dialog rotation', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForReady(page);

    const assertCanvasNotStretched = async (label: string) => {
      const metrics = await page.evaluate(() => {
        const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
        if (!c || c.clientWidth <= 0 || c.clientHeight <= 0 || c.height <= 0) return null;
        const domAr = c.clientWidth / c.clientHeight;
        const backAr = c.width / c.height;
        return {
          domAr,
          backAr,
          drift: Math.abs(backAr - domAr) / Math.max(domAr, backAr),
        };
      });
      expect(metrics, label).not.toBeNull();
      expect(metrics?.drift ?? 1, `${label} backing aspect drift`).toBeLessThan(0.02);
    };

    // Load animals-puppy twice to exercise compiled coloring_cache readback path
    await page.locator('#btn-quick-new-sheet').click();
    await page.locator('.coloring-card-btn[data-page-id="animals-puppy"]').click();
    await expect(page.locator('#btn-stay-inside')).toBeVisible();
    await page.waitForTimeout(80);
    await page.locator('#btn-quick-new-sheet').click();
    await page.locator('.coloring-card-btn[data-page-id="animals-puppy"]').click();
    await expect(page.locator('#btn-stay-inside')).toBeVisible();
    await page.waitForTimeout(80);

    await assertCanvasNotStretched('portrait-coloring-cached');
    // Draw a stroke first so artwork persists & exports, then check stored coloringLayout aspect
    const box = await page.locator('#studio-canvas').boundingBox();
    if (!box) return;
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.56, box.y + box.height * 0.56, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(150);

    const placementRatio = await page.evaluate(async () => {
      const json = (await window.__STUDIO_DEBUG__?.exportBackupJson()) ?? '{}';
      const parsed = JSON.parse(json) as {
        artworks?: Array<{ coloringLayout?: { drawW: number; drawH: number } }>;
      };
      const p = parsed.artworks?.[0]?.coloringLayout;
      return p ? p.drawW / Math.max(1, p.drawH) : 0;
    });
    // Native portrait puppy SVG is 1200x1600 (0.75); stretched cache bug produced ~0.525
    expect(placementRatio).toBeGreaterThan(0.72);
    expect(placementRatio).toBeLessThan(0.78);

    // Rotate P -> L -> P, then rotate while Gallery dialog is open and close it

    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(160);
    await assertCanvasNotStretched('landscape-after-rotate');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(160);
    await assertCanvasNotStretched('portrait-after-roundtrip');

    await page.evaluate(() => window.__STUDIO_DEBUG__?.openGallery());
    await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(140);
    await page.locator('#btn-close-gallery').click();
    await page.waitForTimeout(160);
    await assertCanvasNotStretched('landscape-after-dialog-close');
  });

  test('accidental rotation without drawing never writes expanded dimensions to IDB across reload', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForReady(page);

    const box = await page.locator('#studio-canvas').boundingBox();
    expect(box).not.toBeNull();
    if (!box) return;

    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.4);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.52, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(160);

    const originDims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
    const originHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

    // Rotate to landscape WITHOUT making any new mark
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(200);
    const expandedDims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
    expect(expandedDims?.width ?? 0).toBeGreaterThan(expandedDims?.height ?? 9999);

    // Reload back in portrait -> original portrait dimensions & pixels remain completely uncorrupted in IDB
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(100);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
    await page.waitForTimeout(140);

    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions())).toEqual(originDims);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(originHash);
  });
});
