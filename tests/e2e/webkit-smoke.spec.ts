import fs from 'node:fs';
import { webkit } from '@playwright/test';
import {
  dragStroke,
  requireBox,
  waitForRestoredAfterReload,
  waitForStoredCommands,
  waitForStudioReady,
} from './helpers/studio-e2e-helpers';
import { attachStudioPageGuards, expect, test } from './helpers/studio-fixture';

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
    const guards = attachStudioPageGuards(page);

    try {
      await waitForStudioReady(page);
      const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

      const canvasBox = await requireBox(page);

      await page.locator('[data-swatch-id="vermilion"]').click();
      await dragStroke(
        page,
        canvasBox.x + canvasBox.width * 0.25,
        canvasBox.y + canvasBox.height * 0.35,
        canvasBox.x + canvasBox.width * 0.72,
        canvasBox.y + canvasBox.height * 0.45,
        8
      );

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

      await waitForStoredCommands(page, 1);

      const persistedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
      expect(persistedHash).not.toBe(blankHash);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitForRestoredAfterReload(page);

      const reloadedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
      const reloadedCmdCount = await page.evaluate(
        async () => (await window.__STUDIO_DEBUG__?.getStoredCommandCount()) ?? 0
      );
      expect(reloadedHash).toBe(persistedHash);
      expect(reloadedCmdCount).toBeGreaterThanOrEqual(1);
      guards.assertClean();
    } finally {
      guards.detach();
      await context.close();
      await browser.close();
    }
  });

  test('keeps iPad 9th Gen standalone WebApp within visible viewport bounds with 0px bottom cutoff', async ({
    browserName,
    baseURL,
  }) => {
    test.skip(browserName !== 'webkit', 'WebKit-only smoke test');
    const executable = webkit.executablePath();
    test.skip(!fs.existsSync(executable), `WebKit binary is not installed at ${executable}`);

    const browser = await webkit.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 810, height: 1050 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      baseURL: baseURL ?? 'http://127.0.0.1:4178',
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { configurable: true, get: () => true });
      const origMatchMedia = window.matchMedia?.bind(window);
      if (origMatchMedia) {
        window.matchMedia = (q: string) =>
          q === '(display-mode: standalone)'
            ? ({
                matches: true,
                media: q,
                onchange: null,
                addListener: () => undefined,
                removeListener: () => undefined,
                addEventListener: () => undefined,
                removeEventListener: () => undefined,
                dispatchEvent: () => false,
              } as MediaQueryList)
            : origMatchMedia(q);
      }
    });
    const guards = attachStudioPageGuards(page);

    try {
      await waitForStudioReady(page);
      for (const vp of [
        { width: 810, height: 1050 },
        { width: 1080, height: 780 },
      ]) {
        await page.setViewportSize(vp);
        await page.waitForFunction(
          ([w, h]) =>
            window.innerWidth === w &&
            window.innerHeight === h &&
            document.documentElement.dataset.iosStandalone === 'true' &&
            getComputedStyle(document.documentElement).getPropertyValue('--app-height').trim() === `${h}px`,
          [vp.width, vp.height]
        );
        const metrics = await page.evaluate(() => {
          const shell = document.getElementById('app-shell');
          const guard = document.getElementById('ios-top-edge-guard');
          const topBar = document.getElementById('top-calm-bar');
          const swatches = Array.from(document.querySelectorAll<HTMLElement>('.swatch-btn')).filter((el) => {
            const cs = getComputedStyle(el);
            return cs.display !== 'none' && cs.visibility !== 'hidden';
          });
          return {
            innerH: window.innerHeight,
            scrollH: document.documentElement.scrollHeight,
            shellBottom: shell?.getBoundingClientRect().bottom ?? 9999,
            guardDisplay: guard ? getComputedStyle(guard).display : 'none',
            guardBottom: guard?.getBoundingClientRect().bottom ?? 0,
            topBarTop: topBar?.getBoundingClientRect().top ?? 0,
            swatchCount: swatches.length,
            maxSwatchBottom: Math.max(0, ...swatches.map((el) => el.getBoundingClientRect().bottom)),
          };
        });
        expect(metrics.swatchCount, `${vp.width}x${vp.height} visible swatches`).toBeGreaterThan(0);
        expect(metrics.scrollH, `${vp.width}x${vp.height} scrollHeight`).toBeLessThanOrEqual(
          metrics.innerH + 1
        );
        expect(metrics.shellBottom, `${vp.width}x${vp.height} shell bottom`).toBeLessThanOrEqual(
          metrics.innerH + 0.5
        );
        expect(metrics.maxSwatchBottom, `${vp.width}x${vp.height} swatches bottom`).toBeLessThanOrEqual(
          metrics.innerH + 0.5
        );
        expect(metrics.guardDisplay, `${vp.width}x${vp.height} top guard visible`).toBe('block');
        expect(metrics.guardBottom, `${vp.width}x${vp.height} top guard clears top bar`).toBeLessThanOrEqual(
          metrics.topBarTop + 0.5
        );
      }
      guards.assertClean();
    } finally {
      guards.detach();
      await context.close();
      await browser.close();
    }
  });
});
