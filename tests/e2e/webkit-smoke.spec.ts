import fs from 'node:fs';
import { expect, test, webkit } from '@playwright/test';

test.describe('WebKit Canvas & IndexedDB Smoke', () => {
  test('draws stroke, tests undo to blank, verifies touch lostpointercapture(0,0) zero-streak, and survives reload via IndexedDB', async ({
    browserName,
    baseURL,
  }) => {
    test.skip(browserName !== 'webkit', 'WebKit-only smoke test');
    const executable = webkit.executablePath();
    test.skip(!fs.existsSync(executable), `WebKit binary is not installed at ${executable}`);

    // Launch without blanket skip-catch so a broken runnable WebKit fails loudly instead of silently skipping
    const browser = await webkit.launch({ headless: true });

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

      // Safari touch stroke + lostpointercapture(0,0) must stay active and finish with zero streak to (0,0)
      await page.locator('[data-swatch-id="cobalt"]').click();
      const beforeTouchCorner = await page.evaluate(() => {
        const dbg = window.__STUDIO_DEBUG__;
        if (!dbg) return null;
        const { width: w, height: h } = dbg.getDimensions();
        return {
          corner: dbg.readCanvasPixel(4, 4),
          upperLeft: dbg.readCanvasPixel(Math.round(w * 0.12), Math.round(h * 0.12)),
        };
      });
      const tx0 = canvasBox.x + canvasBox.width * 0.32;
      const ty0 = canvasBox.y + canvasBox.height * 0.62;
      await page.evaluate(
        ({ x, y }) => {
          const c = document.getElementById('studio-canvas');
          if (!c) return;
          c.dispatchEvent(
            new PointerEvent('pointerdown', {
              bubbles: true,
              pointerId: 41,
              pointerType: 'touch',
              clientX: x,
              clientY: y,
              width: 52,
              height: 52,
            })
          );
          c.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              pointerId: 41,
              pointerType: 'touch',
              clientX: x + 120,
              clientY: y + 18,
              width: 52,
              height: 52,
            })
          );
          c.dispatchEvent(
            new PointerEvent('lostpointercapture', {
              bubbles: false,
              pointerId: 41,
              pointerType: 'touch',
              clientX: 0,
              clientY: 0,
              buttons: 0,
            })
          );
        },
        { x: tx0, y: ty0 }
      );
      await expect
        .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? 0))
        .toBe(1);

      await page.evaluate(
        ({ x, y }) => {
          const c = document.getElementById('studio-canvas');
          c?.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              pointerId: 41,
              pointerType: 'touch',
              clientX: x + 220,
              clientY: y + 24,
              width: 52,
              height: 52,
            })
          );
          window.dispatchEvent(
            new PointerEvent('pointerup', {
              bubbles: true,
              pointerId: 41,
              pointerType: 'touch',
              clientX: x + 220,
              clientY: y + 24,
              width: 52,
              height: 52,
            })
          );
        },
        { x: tx0, y: ty0 }
      );
      await expect
        .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? -1))
        .toBe(0);
      await expect(page.locator('#app-shell')).toHaveAttribute('data-stroke-active', 'false');

      const afterTouchCorner = await page.evaluate(() => {
        const dbg = window.__STUDIO_DEBUG__;
        if (!dbg) return null;
        const { width: w, height: h } = dbg.getDimensions();
        return {
          corner: dbg.readCanvasPixel(4, 4),
          upperLeft: dbg.readCanvasPixel(Math.round(w * 0.12), Math.round(h * 0.12)),
        };
      });
      expect(afterTouchCorner).toEqual(beforeTouchCorner);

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
