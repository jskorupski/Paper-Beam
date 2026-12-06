import { type Browser, expect, test, webkit } from '@playwright/test';

test.describe('WebKit Canvas & IndexedDB Smoke', () => {
  test('draws stroke, tests undo to blank, redraws, and survives reload via IndexedDB', async ({
    browserName,
    baseURL,
  }) => {
    test.skip(browserName !== 'webkit', 'WebKit-only smoke test');

    let browser: Browser | null = null;
    try {
      browser = await webkit.launch({ headless: true });
    } catch (err) {
      test.skip(true, `WebKit did not launch cleanly: ${String(err)}`);
      return;
    }

    const context = await browser.newContext({
      viewport: { width: 1024, height: 768 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      baseURL: baseURL ?? 'http://127.0.0.1:4178',
    });
    const page = await context.newPage();

    try {
      const externalRequests: string[] = [];
      page.on('request', (req) => {
        const urlStr = req.url();
        if (
          (urlStr.startsWith('http://') || urlStr.startsWith('https://')) &&
          !urlStr.startsWith('http://127.0.0.1')
        ) {
          externalRequests.push(urlStr);
        }
      });

      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#app-shell[data-restored="true"]');
      await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));

      const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

      const canvasBox = await page.locator('#studio-canvas').boundingBox();
      expect(canvasBox).not.toBeNull();
      if (!canvasBox) return;

      await page.locator('[data-swatch-id="vermilion"]').click();
      await page.mouse.move(canvasBox.x + canvasBox.width * 0.25, canvasBox.y + canvasBox.height * 0.35);
      await page.mouse.down();
      await page.mouse.move(canvasBox.x + canvasBox.width * 0.72, canvasBox.y + canvasBox.height * 0.45, {
        steps: 8,
      });
      await page.mouse.up();

      const firstStrokeHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
      expect(firstStrokeHash).not.toBe(blankHash);

      await page.locator('#btn-undo').click();
      const afterUndoHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
      expect(afterUndoHash).toBe(blankHash);

      await page.locator('[data-swatch-id="cobalt"]').click();
      await page.mouse.move(canvasBox.x + canvasBox.width * 0.28, canvasBox.y + canvasBox.height * 0.6);
      await page.mouse.down();
      await page.mouse.move(canvasBox.x + canvasBox.width * 0.74, canvasBox.y + canvasBox.height * 0.65, {
        steps: 8,
      });
      await page.mouse.up();

      await expect
        .poll(async () => (await page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount())) ?? 0)
        .toBeGreaterThanOrEqual(1);

      const persistedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
      expect(persistedHash).not.toBe(blankHash);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#app-shell[data-restored="true"]');
      await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));

      const reloadedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
      const reloadedCmdCount = await page.evaluate(
        async () => (await window.__STUDIO_DEBUG__?.getStoredCommandCount()) ?? 0
      );
      expect(reloadedHash).toBe(persistedHash);
      expect(reloadedCmdCount).toBeGreaterThanOrEqual(1);
      expect(externalRequests).toEqual([]);
    } finally {
      await context.close();
      await browser.close();
    }
  });
});
