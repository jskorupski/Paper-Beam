import { expect, test } from '@playwright/test';

test.describe('Responsive Cross-Platform Geometry & Ergonomics', () => {
  test('zero overflow, touch target floors, bezel guard, canvas area, and phone 2x magnifier', async ({
    page,
  }) => {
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
    await page.evaluate(() => document.fonts.ready);

    const geom = await page.evaluate(() => {
      const width = window.innerWidth;
      const height = window.innerHeight;
      const scrollWidth = document.documentElement.scrollWidth;
      const scrollHeight = document.documentElement.scrollHeight;
      const isTabletOrDesktop = Math.min(width, height) >= 700;
      const minTargetPx = isTabletOrDesktop ? 54 : 46;
      const minBezelPx = 14;

      const smallTargets: string[] = [];
      const bezelViolations: string[] = [];
      const clippedControls: string[] = [];

      const controls = document.querySelectorAll<HTMLElement>('[data-touch-role="primary"]');
      for (const ctrl of controls) {
        if (ctrl.closest('[hidden]')) continue;
        const cs = getComputedStyle(ctrl);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const r = ctrl.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;

        const label = ctrl.id ? `#${ctrl.id}` : ctrl.getAttribute('aria-label') || ctrl.tagName.toLowerCase();

        if (r.width < minTargetPx || r.height < minTargetPx) {
          smallTargets.push(`${label}(${Math.round(r.width)}x${Math.round(r.height)}<${minTargetPx})`);
        }

        let insideHScroll = false;
        let insideVScroll = false;
        let cur = ctrl.parentElement;
        while (cur) {
          const curStyle = getComputedStyle(cur);
          if (curStyle.overflowX === 'auto' || curStyle.overflowX === 'scroll') {
            insideHScroll = true;
          }
          if (curStyle.overflowY === 'auto' || curStyle.overflowY === 'scroll') {
            insideVScroll = true;
          }
          cur = cur.parentElement;
        }

        if (
          (!insideHScroll && (r.left < -1 || r.right > width + 1)) ||
          (!insideVScroll && (r.top < -1 || r.bottom > height + 1))
        ) {
          clippedControls.push(label);
        }

        if (!insideHScroll && (r.left < minBezelPx || width - r.right < minBezelPx)) {
          bezelViolations.push(`${label}(left=${Math.round(r.left)},right=${Math.round(width - r.right)})`);
        }
      }

      const canvas = document.getElementById('studio-canvas');
      let canvasAreaRatio = 0;
      if (canvas) {
        const cr = canvas.getBoundingClientRect();
        canvasAreaRatio = (cr.width * cr.height) / (width * height);
      }

      return {
        width,
        height,
        scrollWidth,
        scrollHeight,
        isPhoneViewport: width <= 760,
        smallTargets,
        bezelViolations,
        clippedControls,
        canvasAreaRatio,
      };
    });

    expect(geom.scrollWidth).toBeLessThanOrEqual(geom.width);
    expect(geom.scrollHeight).toBeLessThanOrEqual(geom.height + 1);
    expect(geom.smallTargets).toEqual([]);
    expect(geom.bezelViolations).toEqual([]);
    expect(geom.clippedControls).toEqual([]);
    expect(geom.canvasAreaRatio).toBeGreaterThanOrEqual(0.35);

    const zoomBtn = page.locator('#btn-phone-zoom');
    if (geom.isPhoneViewport) {
      await expect(zoomBtn).toBeVisible();
      await expect(zoomBtn).toHaveAttribute('aria-pressed', 'false');
      await zoomBtn.click();
      await expect(zoomBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(zoomBtn).toHaveClass(/active/);
      await zoomBtn.click();
      await expect(zoomBtn).toHaveAttribute('aria-pressed', 'false');
    } else {
      await expect(zoomBtn).not.toBeVisible();
    }

    expect(externalRequests).toEqual([]);
  });
});
