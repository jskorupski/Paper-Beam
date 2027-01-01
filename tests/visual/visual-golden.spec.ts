import {
  dragStroke,
  openBoxControl,
  openCreativeMode,
  requireBox,
  requireSheetRect,
  selectSwatch,
  selectToolIfInactive,
  waitForLayoutSettle,
  waitForRipplesSettled,
  waitForStoredCommands,
} from '../e2e/helpers/studio-e2e-helpers';
import { expect, type Page, test } from '../e2e/helpers/studio-fixture';

const DETERMINISTIC_SEED = 1337;

async function prepareStudioPage(page: Page): Promise<void> {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await page.waitForSelector('#app-shell[data-restored="true"]');
  await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate((seed) => {
    window.__STUDIO_DEBUG__?.setSeed(seed);
    window.__STUDIO_DEBUG__?.closeModals();
  }, DETERMINISTIC_SEED);
}

async function openModeDialog(page: Page, tabBtnSelector: string, dialogSelector: string): Promise<void> {
  await openCreativeMode(page, tabBtnSelector);
  await page.locator(dialogSelector).waitFor({ state: 'visible' });
}

async function snapGolden(page: Page, filename: string): Promise<void> {
  await expect(page).toHaveScreenshot(filename);
}

async function setupKittenStayInsideAndBucket(page: Page): Promise<void> {
  await openModeDialog(page, '#btn-quick-new-sheet', '#coloring-picker-dialog[open]');
  await page.locator('[data-page-id="animals-kitten"]').click();
  await page.locator('#btn-stay-inside[aria-pressed="true"]').waitFor({ state: 'visible' });
  await page.waitForFunction(() => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() === 'animals-kitten');
  await waitForLayoutSettle(page);

  const box = await requireSheetRect(page);
  const regions = await page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    if (!dbg) return null;
    const { width: cw, height: ch } = dbg.getDimensions();
    const isPaperInterior = (x: number, y: number): boolean => {
      const px = dbg.readCanvasPixel(x, y);
      return px[0] > 200 && px[1] > 200 && px[2] > 200;
    };

    const rowY = Math.round(ch * 0.43);
    let ax = Math.round(cw * 0.5);
    let regA = dbg.getColoringRegionAt(ax, rowY);
    if (regA <= 0 || !isPaperInterior(ax, rowY)) {
      regA = 0;
      for (let x = Math.round(cw * 0.4); x <= Math.round(cw * 0.6); x += 8) {
        const cand = dbg.getColoringRegionAt(x, rowY);
        if (cand > 0 && isPaperInterior(x, rowY)) {
          ax = x;
          regA = cand;
          break;
        }
      }
    }

    let bx = -1;
    let by = Math.round(ch * 0.65);
    let regB = 0;
    for (let x = Math.round(cw * 0.35); x <= Math.round(cw * 0.65); x += 8) {
      const cand = dbg.getColoringRegionAt(x, by);
      if (cand > 0 && cand !== regA && isPaperInterior(x, by)) {
        bx = x;
        regB = cand;
        break;
      }
    }
    if (regB <= 0) {
      by = rowY;
      for (let x = ax - 16; x >= Math.round(cw * 0.08); x -= 8) {
        const cand = dbg.getColoringRegionAt(x, by);
        if (cand > 0 && cand !== regA && isPaperInterior(x, by)) {
          bx = x;
          regB = cand;
          break;
        }
      }
    }

    return { cw, ch, ax, ay: rowY, regA, bx, by, regB };
  });

  if (!regions || regions.regA <= 0 || regions.regB <= 0 || regions.bx < 0) {
    throw new Error(`Failed locating two separated coloring regions: ${JSON.stringify(regions)}`);
  }

  const axClient = box.left + (regions.ax / regions.cw) * box.width;
  const ayClient = box.top + (regions.ay / regions.ch) * box.height;
  const bxClient = box.left + (regions.bx / regions.cw) * box.width;
  const byClient = box.top + (regions.by / regions.ch) * box.height;

  await selectToolIfInactive(page, 'marker');
  await selectSwatch(page, 'vermilion');
  await dragStroke(page, axClient, ayClient, bxClient, byClient, 10);

  await selectToolIfInactive(page, 'bucket');
  await selectSwatch(page, 'cobalt');
  await page.mouse.click(bxClient, byClient);
  await waitForRipplesSettled(page);
  await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
}

async function waitGalleryThumbsDecoded(page: Page): Promise<void> {
  await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
  await page.locator('.gallery-card').first().waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const imgs = Array.from(
      document.querySelectorAll<HTMLImageElement>('#gallery-dialog .gallery-thumb-img')
    );
    return imgs.length > 0 && imgs.every((img) => img.complete && img.naturalWidth > 0);
  });
}

test.describe('golden-ipad-landscape', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'golden-ipad-landscape', 'Only runs on golden-ipad-landscape');
    await prepareStudioPage(page);
  });

  test('1. play-desk-default', async ({ page }) => {
    await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
    await waitForLayoutSettle(page);
    await snapGolden(page, 'play-desk-default.png');
  });

  test('2. coloring-picker-animals', async ({ page }) => {
    await openModeDialog(page, '#btn-quick-new-sheet', '#coloring-picker-dialog[open]');
    await page.locator('[data-page-id="animals-kitten"]').waitFor({ state: 'visible' });
    await waitForLayoutSettle(page);
    await snapGolden(page, 'coloring-picker-animals.png');
  });

  test('3. coloring-stay-inside-and-bucket', async ({ page }) => {
    await setupKittenStayInsideAndBucket(page);
    await snapGolden(page, 'coloring-stay-inside-and-bucket.png');
  });

  test('4. fold-studio-snowflake-unfolded', async ({ page }) => {
    await openModeDialog(page, '#btn-mode-fold', '#fold-studio-dialog[open]');
    await page.locator('[data-fold-mode="fold_6"]').click();
    const foldBox = await requireBox(page, '#fold-preview-canvas');

    await page.locator('[data-fold-punch="heart"]').click();
    await page.mouse.click(foldBox.x + foldBox.width * 0.54, foldBox.y + foldBox.height * 0.3);
    await page.locator('[data-fold-punch="star"]').click();
    await page.mouse.click(foldBox.x + foldBox.width * 0.62, foldBox.y + foldBox.height * 0.38);
    await expect(page.locator('#btn-fold-commit')).toBeEnabled();
    await waitForLayoutSettle(page);
    await snapGolden(page, 'fold-studio-snowflake-unfolded.png');
  });

  test('5. stickers-and-pattern-studio', async ({ page }) => {
    await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      dbg?.setTier('create');
      dbg?.fillWithPattern('pat-waves', 800, 600);
    });
    await waitForRipplesSettled(page);
    await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      dbg?.placeStickerAsset('stk-cat', 440, 560, 'matte');
      dbg?.placeStickerAsset('stk-fox', 800, 580, 'sparkle');
      dbg?.placeStickerAsset('stk-unicorn', 1160, 540, 'holo');
      dbg?.closeModals();
    });
    await page.waitForFunction(() => window.__STUDIO_DEBUG__?.getStickerCount() === 3);
    await waitForLayoutSettle(page);
    await snapGolden(page, 'stickers-and-pattern-studio.png');
  });

  test('6. parent-gate-high-contrast', async ({ page }) => {
    const box = await requireBox(page);
    await selectToolIfInactive(page, 'crayon');
    await page.locator('[data-swatch-id="vermilion"]').click();
    await dragStroke(
      page,
      box.x + box.width * 0.25,
      box.y + box.height * 0.45,
      box.x + box.width * 0.72,
      box.y + box.height * 0.52,
      8
    );

    await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
    await page.locator('#parent-gate-dialog[open]').waitFor({ state: 'visible' });
    await page.locator('.parent-switch-input[data-pref-key="highContrast"]').click();
    await page.locator('.parent-switch-input[data-pref-key="leftHanded"]').click();
    await page.locator('.parent-switch-input[data-pref-key="colorShapeHelpers"]').click();
    await page.locator('#btn-close-parent-gate').click();
    await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
    await page.waitForFunction(
      () =>
        document.body.classList.contains('high-contrast') &&
        document.body.classList.contains('left-handed') &&
        document.body.classList.contains('color-shape-helpers')
    );
    await waitForLayoutSettle(page);
    await snapGolden(page, 'parent-gate-high-contrast.png');
  });

  test('19. ipad-landscape-dark-atelier', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setThemePreference('system'));
    await setupKittenStayInsideAndBucket(page);
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await waitForLayoutSettle(page);
    await snapGolden(page, 'ipad-landscape-dark-atelier.png');
  });
});

test.describe('golden-ipad-portrait', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'golden-ipad-portrait', 'Only runs on golden-ipad-portrait');
    await prepareStudioPage(page);
  });

  test('7. ipad-portrait-play-desk', async ({ page }) => {
    await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
    await waitForLayoutSettle(page);
    await snapGolden(page, 'ipad-portrait-play-desk.png');
  });

  test('8. ipad-portrait-gallery', async ({ page }) => {
    const box = await requireBox(page);
    await page.locator('[data-swatch-id="vermilion"]').click();
    await dragStroke(
      page,
      box.x + box.width * 0.22,
      box.y + box.height * 0.34,
      box.x + box.width * 0.76,
      box.y + box.height * 0.44,
      8
    );
    await selectToolIfInactive(page, 'marker');
    await page.locator('[data-swatch-id="cobalt"]').click();
    await dragStroke(
      page,
      box.x + box.width * 0.28,
      box.y + box.height * 0.64,
      box.x + box.width * 0.74,
      box.y + box.height * 0.56,
      8
    );

    await page.evaluate(() => window.__STUDIO_DEBUG__?.openGallery());
    await waitGalleryThumbsDecoded(page);
    await waitForLayoutSettle(page);
    await snapGolden(page, 'ipad-portrait-gallery.png');
  });
});

test.describe('golden-android-tablet', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'golden-android-tablet', 'Only runs on golden-android-tablet');
    await prepareStudioPage(page);
  });

  test('9. android-tablet-create-tier', async ({ page }) => {
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await page.locator('#app-shell[data-tier="create"]').waitFor({ state: 'attached' });
    const box = await requireBox(page);
    await selectToolIfInactive(page, 'chalk');
    await selectSwatch(page, 'tangerine');
    await dragStroke(
      page,
      box.x + box.width * 0.22,
      box.y + box.height * 0.32,
      box.x + box.width * 0.55,
      box.y + box.height * 0.66,
      8
    );
    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.placeShape('star', 1020, 560, 160, 160);
      window.__STUDIO_DEBUG__?.closeModals();
    });
    await waitForLayoutSettle(page);
    await snapGolden(page, 'android-tablet-create-tier.png');
  });

  test('10. android-tablet-symmetry-mandala', async ({ page }) => {
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await page.locator('#app-shell[data-tier="create"]').waitFor({ state: 'attached' });
    await openBoxControl(page, '#btn-symmetry');
    await page.locator('[data-symmetry-mode="radial_6"]').click();

    const box = await requireBox(page);
    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'violet');
    await dragStroke(
      page,
      box.x + box.width * 0.62,
      box.y + box.height * 0.34,
      box.x + box.width * 0.72,
      box.y + box.height * 0.45,
      10
    );

    await selectToolIfInactive(page, 'crayon');
    await selectSwatch(page, 'cyan');
    await dragStroke(
      page,
      box.x + box.width * 0.58,
      box.y + box.height * 0.25,
      box.x + box.width * 0.67,
      box.y + box.height * 0.35,
      10
    );

    await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
    await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getSymmetryGuideOpacity?.() ?? 1) === 0);
    await waitForLayoutSettle(page);
    await snapGolden(page, 'android-tablet-symmetry-mandala.png');
  });
});

test.describe('golden-iphone-pro', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'golden-iphone-pro', 'Only runs on golden-iphone-pro');
    await prepareStudioPage(page);
  });

  test('11. iphone-pro-play-desk', async ({ page }) => {
    await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
    await waitForLayoutSettle(page);
    await snapGolden(page, 'iphone-pro-play-desk.png');
  });

  test('12. iphone-pro-sticker-studio', async ({ page }) => {
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await openModeDialog(page, '#btn-mode-stickers', '#sticker-studio-drawer');
    await page.locator('#btn-sticker-tab-own').click();
    const drawBox = await requireBox(page, '#sticker-draw-canvas');
    await dragStroke(
      page,
      drawBox.x + drawBox.width * 0.26,
      drawBox.y + drawBox.height * 0.28,
      drawBox.x + drawBox.width * 0.74,
      drawBox.y + drawBox.height * 0.72,
      10
    );
    await dragStroke(
      page,
      drawBox.x + drawBox.width * 0.74,
      drawBox.y + drawBox.height * 0.28,
      drawBox.x + drawBox.width * 0.26,
      drawBox.y + drawBox.height * 0.72,
      10
    );
    await page.locator('button[data-sticker-finish="sparkle"]').click();
    await expect(page.locator('button[data-sticker-finish="sparkle"]')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await waitForLayoutSettle(page);
    await snapGolden(page, 'iphone-pro-sticker-studio.png');
  });

  test('13. iphone-pro-pattern-studio', async ({ page }) => {
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await page.locator('#app-shell[data-tier="create"]').waitFor({ state: 'attached' });
    await openModeDialog(page, '#btn-mode-pattern', '#pattern-studio-dialog[open]');
    await page.locator('[data-pattern-tiling="brick"]').click();
    const patBox = await requireBox(page, '#pattern-draw-canvas');
    await dragStroke(
      page,
      patBox.x + 8,
      patBox.y + patBox.height * 0.25,
      patBox.x + patBox.width * 0.5,
      patBox.y + patBox.height * 0.72,
      8
    );
    await expect(page.locator('#btn-pattern-commit')).toBeEnabled();
    await waitForLayoutSettle(page);
    await snapGolden(page, 'iphone-pro-pattern-studio.png');
  });

  test('21. iphone-pro-desk-menu', async ({ page }) => {
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await page.locator('#btn-desk-menu').click();
    await page.locator('#desk-menu-popover').waitFor({ state: 'visible' });
    await waitForLayoutSettle(page);
    await snapGolden(page, 'iphone-pro-desk-menu.png');
  });

  test('22. iphone-pro-gallery-modal', async ({ page }) => {
    const box = await requireBox(page);
    await dragStroke(
      page,
      box.x + box.width * 0.25,
      box.y + box.height * 0.35,
      box.x + box.width * 0.75,
      box.y + box.height * 0.65,
      8
    );
    await waitForStoredCommands(page, 1);
    const firstId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '');

    await page.locator('#btn-quick-new-sheet').click();
    await page.locator('[data-sheet-choice="blank"]').click();
    await page.waitForFunction(
      (prevId) => (window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '') !== prevId,
      firstId
    );
    await dragStroke(
      page,
      box.x + box.width * 0.3,
      box.y + box.height * 0.6,
      box.x + box.width * 0.7,
      box.y + box.height * 0.35,
      8
    );
    await waitForStoredCommands(page, 1);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.openGallery());
    await waitGalleryThumbsDecoded(page);
    await waitForLayoutSettle(page);
    await snapGolden(page, 'iphone-pro-gallery-modal.png');
  });

  test('23. iphone-pro-parent-settings', async ({ page }) => {
    await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
    await page.locator('#parent-gate-dialog[open]').waitFor({ state: 'visible' });
    await waitForLayoutSettle(page);
    await snapGolden(page, 'iphone-pro-parent-settings.png');
  });

  test('20. iphone-pro-dark-studio-box', async ({ page }) => {
    await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return;
      dbg.setThemePreference('dark');
      dbg.setTier('studio');
    });
    await page.locator('#app-shell[data-tier="studio"]').waitFor({ state: 'attached' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.locator('#btn-paper-sheet').click();
    await page.locator('#paper-popover').waitFor({ state: 'visible' });
    await waitForLayoutSettle(page);
    await snapGolden(page, 'iphone-pro-dark-studio-box.png');
  });
});

test.describe('golden-iphone-landscape', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'golden-iphone-landscape', 'Only runs on golden-iphone-landscape');
    await prepareStudioPage(page);
  });

  test('14. iphone-landscape-play-desk', async ({ page }) => {
    await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
    await waitForLayoutSettle(page);
    await snapGolden(page, 'iphone-landscape-play-desk.png');
  });

  test('15. iphone-landscape-fold-studio', async ({ page }) => {
    await openModeDialog(page, '#btn-mode-fold', '#fold-studio-dialog[open]');
    const foldBox = await requireBox(page, '#fold-preview-canvas');
    await page.locator('[data-fold-punch="heart"]').click();
    await page.mouse.click(foldBox.x + foldBox.width * 0.55, foldBox.y + foldBox.height * 0.32);
    await expect(page.locator('#btn-fold-commit')).toBeEnabled();
    await waitForLayoutSettle(page);
    await snapGolden(page, 'iphone-landscape-fold-studio.png');
  });
});

test.describe('golden-android-phone', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'golden-android-phone', 'Only runs on golden-android-phone');
    await prepareStudioPage(page);
  });

  test('16. android-phone-studio-tier', async ({ page }) => {
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await page.locator('#app-shell[data-tier="studio"]').waitFor({ state: 'attached' });
    const box = await requireBox(page);
    await selectToolIfInactive(page, 'fineliner');
    await selectSwatch(page, 'violet');
    await dragStroke(
      page,
      box.x + box.width * 0.2,
      box.y + box.height * 0.3,
      box.x + box.width * 0.78,
      box.y + box.height * 0.65,
      8
    );
    await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
    await waitForLayoutSettle(page);
    await snapGolden(page, 'android-phone-studio-tier.png');
  });

  test('17. android-phone-movie-replay', async ({ page }) => {
    const box = await requireBox(page);
    await selectSwatch(page, 'vermilion');
    await dragStroke(
      page,
      box.x + box.width * 0.24,
      box.y + box.height * 0.28,
      box.x + box.width * 0.74,
      box.y + box.height * 0.38,
      8
    );
    await selectSwatch(page, 'cobalt');
    await dragStroke(
      page,
      box.x + box.width * 0.24,
      box.y + box.height * 0.5,
      box.x + box.width * 0.76,
      box.y + box.height * 0.5,
      8
    );
    await selectSwatch(page, 'sunshine');
    await dragStroke(
      page,
      box.x + box.width * 0.26,
      box.y + box.height * 0.72,
      box.x + box.width * 0.74,
      box.y + box.height * 0.62,
      8
    );

    await waitForStoredCommands(page, 3);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.playMovieReplay(4));
    await page.locator('#replay-dialog[open]').waitFor({ state: 'visible' });
    await page.locator('#replay-scrubber').waitFor({ state: 'visible' });

    // Wait deterministically for 4x playback to finish all 3 strokes and pause at end of timeline
    await page.waitForFunction(
      () => {
        const scrubber = document.getElementById('replay-scrubber') as HTMLInputElement | null;
        const playBtn = document.getElementById('btn-replay-playpause');
        if (!scrubber || !playBtn) return false;
        const max = Number(scrubber.max);
        const val = Number(scrubber.value);
        return max >= 3 && val === max && playBtn.getAttribute('aria-pressed') === 'false';
      },
      { timeout: 6000 }
    );
    await waitForLayoutSettle(page);
    await snapGolden(page, 'android-phone-movie-replay.png');
  });
});

test.describe('golden-desktop', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'golden-desktop', 'Only runs on golden-desktop');
    await prepareStudioPage(page);
  });

  test('18. desktop-studio-layers-drawing-to-coloring', async ({ page }) => {
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await page.locator('#app-shell[data-tier="studio"]').waitFor({ state: 'attached' });

    const box = await requireBox(page);
    const cx = box.x + box.width * 0.5;
    const cy = box.y + box.height * 0.5;
    const rx = box.width * 0.22;
    const ry = box.height * 0.22;

    await selectToolIfInactive(page, 'fineliner');
    await selectSwatch(page, 'ink');
    await dragStroke(page, cx - rx, cy - ry, cx + rx, cy - ry, 8);
    await dragStroke(page, cx + rx, cy - ry, cx + rx, cy + ry, 8);
    await dragStroke(page, cx + rx, cy + ry, cx - rx, cy + ry, 8);
    await dragStroke(page, cx - rx, cy + ry, cx - rx, cy - ry, 8);

    await page.evaluate(() => window.__STUDIO_DEBUG__?.setActiveLayer(1));
    await selectToolIfInactive(page, 'fineliner');
    await selectSwatch(page, 'ink');
    await dragStroke(page, cx - rx, cy, cx + rx, cy, 8);

    await openBoxControl(page, '#btn-drawing-to-coloring');
    await page.locator('#btn-stay-inside[aria-pressed="true"]').waitFor({ state: 'visible' });

    await selectToolIfInactive(page, 'bucket');
    await selectSwatch(page, 'cyan');
    await page.mouse.click(cx, cy - ry * 0.45);
    await waitForRipplesSettled(page);

    await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
    await waitForLayoutSettle(page);
    await snapGolden(page, 'desktop-studio-layers-drawing-to-coloring.png');
  });
});
