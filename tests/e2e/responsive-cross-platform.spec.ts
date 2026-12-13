import { expect, type Page, test } from '@playwright/test';
import {
  applySimulatedSafeArea,
  auditThemeContrast,
  auditViewportGeometry,
  VIEWPORT_PRESETS,
} from '../../scripts/lib/agent-harness';

async function assertPhoneZoomToggle(page: Page, isPhone: boolean): Promise<void> {
  const zoomBtn = page.locator('#btn-phone-zoom');
  if (isPhone) {
    await expect(zoomBtn).not.toBeVisible();
    await page.locator('#btn-desk-menu').click();
    await page.locator('#btn-desk-zoom').click();
    await page.locator('#btn-close-desk-menu').click();
    await expect(zoomBtn).toBeVisible();
    await expect(zoomBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(zoomBtn).toHaveClass(/active/);
    await zoomBtn.click();
    await expect(zoomBtn).not.toBeVisible();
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
      'iphone-13-pro-safari',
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

  test('supports system dark mode, persists Parent Settings override across reload, and preserves canvas true colors', async ({
    page,
  }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.evaluate(() => document.fonts.ready);

    const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(blankHash);

    const autoDarkContrast = await auditThemeContrast(page, 'dark');
    expect(autoDarkContrast.violations).toEqual([]);
    expect(autoDarkContrast.passed).toBe(true);

    // Override to light while OS remains dark -> survives reload without auto-clearing
    await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
    await page.locator('#parent-gate-dialog[open]').waitFor({ state: 'visible' });
    await page.locator('.parent-theme-btn[data-theme-pref="light"]').click();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getThemePreference())).toBe('light');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getResolvedTheme())).toBe('light');

    // Switch explicitly to dark while OS is light and check contrast
    await page.emulateMedia({ colorScheme: 'light' });
    await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
    await page.locator('#parent-gate-dialog[open]').waitFor({ state: 'visible' });
    await page.locator('.parent-theme-btn[data-theme-pref="dark"]').click();
    await page.locator('#btn-close-parent-gate').click();
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getResolvedTheme())).toBe('dark');
    const overrideDarkContrast = await auditThemeContrast(page, 'dark');
    expect(overrideDarkContrast.violations).toEqual([]);
    expect(overrideDarkContrast.passed).toBe(true);
  });

  test('PANEL-OVERFLOW-01 & SCROLL-THEME-01: verifies Desk Menu, Craft, Stickers, Gallery & Parent Settings flex cleanly with themed scrollbars', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Runs panel/drawer matrix once on desktop-chrome');

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.evaluate(() => document.fonts.ready);

    for (const key of [
      'iphone-se',
      's24-ultra-chrome',
      'iphone-13-pro-safari',
      'ipad-mini-portrait',
      'ipad-mini-landscape',
      'ipad-landscape',
    ] as const) {
      const preset = VIEWPORT_PRESETS[key];
      const isPhone = preset.width <= 699 || (preset.height <= 450 && preset.width > preset.height);
      await page.setViewportSize({ width: preset.width, height: preset.height });
      await applySimulatedSafeArea(page, preset.safeArea);
      await page.waitForTimeout(50);

      if (isPhone) {
        await page.locator('#btn-desk-menu').click();
        const deskRep = await auditViewportGeometry(page, `${preset.name}-desk`, {
          state: 'desk-menu',
          stateKind: 'popover',
        });
        expect(deskRep.railClips, `${preset.name} desk-menu clips`).toEqual([]);
        expect(deskRep.outOfBoundsControls, `${preset.name} desk-menu oob`).toEqual([]);
        await page.locator('#btn-close-desk-menu').click();
      }

      await page.locator('#btn-paper-sheet').click();
      const craftRep = await auditViewportGeometry(page, `${preset.name}-paper`, {
        state: 'paper-popover',
        stateKind: 'popover',
      });
      expect(craftRep.railClips, `${preset.name} paper clips`).toEqual([]);
      await page.locator('#btn-close-paper-popover').click();

      if (await page.locator('#btn-dock-addons').isVisible()) {
        await page.locator('#btn-dock-addons').click();
        const addonsRep = await auditViewportGeometry(page, `${preset.name}-addons`, {
          state: 'addons-popover',
          stateKind: 'popover',
        });
        expect(addonsRep.railClips, `${preset.name} addons clips`).toEqual([]);
        await page.locator('#btn-mode-stickers').click();
      } else if (await page.locator('#btn-compact-stickers').isVisible()) {
        await page.locator('#btn-compact-stickers').click();
      } else {
        await page.locator('#btn-tablet-stickers').click();
      }
      const stickerRep = await auditViewportGeometry(page, `${preset.name}-stickers`, {
        state: 'stickers-drawer',
        stateKind: 'popover',
      });
      expect(stickerRep.railClips, `${preset.name} stickers clips`).toEqual([]);
      expect(stickerRep.gapViolations, `${preset.name} stickers gaps`).toEqual([]);
      await page.locator('#btn-close-sticker-studio').click();

      await page.evaluate(() => window.__STUDIO_DEBUG__?.openGallery());
      await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
      const galleryRep = await auditViewportGeometry(page, `${preset.name}-gallery`, {
        state: 'gallery',
        stateKind: 'modal',
      });
      expect(galleryRep.railClips, `${preset.name} gallery clips`).toEqual([]);
      expect(galleryRep.outOfBoundsControls, `${preset.name} gallery oob`).toEqual([]);
      await page.locator('#btn-close-gallery').click();

      await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
      await page.locator('#parent-gate-dialog[open]').waitFor({ state: 'visible' });
      const parentRep = await auditViewportGeometry(page, `${preset.name}-parent`, {
        state: 'parent-gate',
        stateKind: 'modal',
      });
      expect(parentRep.railClips, `${preset.name} parent clips`).toEqual([]);
      expect(parentRep.outOfBoundsControls, `${preset.name} parent oob`).toEqual([]);
      await page.locator('#btn-close-parent-gate').click();
    }
  });
});
