import { expect, type Page, test } from '@playwright/test';
import {
  applySimulatedSafeArea,
  auditViewportGeometry,
  VIEWPORT_PRESETS,
} from '../../scripts/lib/agent-harness';

async function assertPhoneZoomToggle(page: Page, isPhone: boolean): Promise<void> {
  const zoomBtn = page.locator('#btn-phone-zoom');
  if (isPhone) {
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
}

test.describe('Responsive Cross-Platform Geometry & Ergonomics', () => {
  test('zero overflow, zero rail clip, zero canvas occlusion, touch ergonomics, bezel guard, and phone 2x magnifier', async ({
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

    const report = await auditViewportGeometry(page, 'project-default', {
      state: 'play-default',
      stateKind: 'clean',
      checkReachability: true,
    });

    expect(report.docOverflowPx).toBe(0);
    expect(report.smallHitboxes).toEqual([]);
    expect(report.bezelViolations).toEqual([]);
    expect(report.outOfBoundsControls).toEqual([]);
    expect(report.canvasOcclusions).toEqual([]);
    expect(report.railClips).toEqual([]);
    expect(report.gapViolations).toEqual([]);
    expect(report.reachabilityViolations).toEqual([]);
    expect(report.canvasAreaRatio).toBeGreaterThanOrEqual(report.canvasAreaFloor);

    const isPhone = report.width <= 699 || (report.appHeight <= 450 && report.width > report.appHeight);
    await assertPhoneZoomToggle(page, isPhone);
    expect(externalRequests).toEqual([]);
  });

  test('covers S24 Ultra, iPhone 13 Pro, iPad mini portrait/landscape, and iPad Pro without rail-scroll skips', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Runs matrix sweep once on desktop-chrome');

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.evaluate(() => document.fonts.ready);

    const keys = [
      's24-ultra-portrait',
      's24-ultra-chrome',
      'iphone-13-pro',
      's24-ultra-landscape',
      'ipad-mini-portrait',
      'ipad-mini-landscape',
      'ipad-pro-portrait',
      'ipad-pro-landscape',
    ] as const;

    for (const key of keys) {
      const preset = VIEWPORT_PRESETS[key];
      await page.setViewportSize({ width: preset.width, height: preset.height });
      await applySimulatedSafeArea(page, preset.safeArea);
      await page.waitForTimeout(60);

      const report = await auditViewportGeometry(page, preset.name, {
        state: 'play-default',
        stateKind: 'clean',
        checkReachability: true,
      });
      expect(report.docOverflowPx, `${preset.name} docOverflowPx`).toBe(0);
      expect(report.smallHitboxes, `${preset.name} smallHitboxes`).toEqual([]);
      expect(report.bezelViolations, `${preset.name} bezelViolations`).toEqual([]);
      expect(report.outOfBoundsControls, `${preset.name} outOfBoundsControls`).toEqual([]);
      expect(report.canvasOcclusions, `${preset.name} canvasOcclusions`).toEqual([]);
      expect(report.railClips, `${preset.name} railClips`).toEqual([]);
      expect(report.gapViolations, `${preset.name} gapViolations`).toEqual([]);
      expect(report.reachabilityViolations, `${preset.name} reachabilityViolations`).toEqual([]);
    }
  });
});
