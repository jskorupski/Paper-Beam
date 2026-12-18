import { expect, test } from '@playwright/test';
import {
  dragStroke,
  selectSwatch,
  selectToolIfInactive,
  waitForLayoutSettle,
  waitForStudioReady,
} from './helpers/studio-e2e-helpers';

test.describe('Wave 6 Persistent Pattern Swatch & Quick Pattern Picker', () => {
  test('is hidden in Play and visible across Brights, Softs, and Mix in Create & Studio', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await waitForStudioReady(page);

    await expect(page.locator('#app-shell')).toHaveAttribute('data-tier', 'play');
    await expect(page.locator('#pattern-swatch-slot')).toBeHidden();
    await expect(page.locator('#btn-pattern-swatch')).toBeHidden();

    // Create tier: visible on Brights & Softs
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await waitForLayoutSettle(page);
    await expect(page.locator('#btn-pattern-swatch')).toBeVisible();
    await expect(page.locator('#btn-pattern-swatch')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#pattern-swatch-name')).toHaveText('Polka Dots');

    await page.locator('[data-palette-tab="softs"]').click();
    await expect(page.locator('#btn-pattern-swatch')).toBeVisible();

    // Studio tier: stays visible across Brights, Softs, and Mix
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await waitForLayoutSettle(page);
    await expect(page.locator('#btn-pattern-swatch')).toBeVisible();

    await page.locator('[data-palette-tab="mix"]').click();
    await expect(page.locator('#tier-color-controls')).toBeVisible();
    await expect(page.locator('#crayon-rack')).toBeHidden();
    await expect(page.locator('#btn-pattern-swatch')).toBeVisible();
  });

  test('switches starter & custom patterns, preserves pattern_brush vs defaults to bucket, and clears on solid/rainbow', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await waitForLayoutSettle(page);

    // Selecting a starter pattern while Crayon is active switches to bucket (Fill)
    await selectToolIfInactive(page, 'crayon');
    await page.locator('#btn-pattern-swatch').click();
    await expect(page.locator('#pattern-picker-popover')).toBeVisible();
    await expect(page.locator('#pattern-picker-grid .pattern-picker-card')).toHaveCount(12);

    await page.locator('#pattern-picker-grid [data-pattern-id="pat-stars"]').click();
    await expect(page.locator('#pattern-picker-popover')).toBeHidden();
    await expect(page.locator('#btn-pattern-swatch')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#btn-pattern-swatch')).toHaveClass(/active/);
    await expect(page.locator('#pattern-swatch-name')).toHaveText('Twinkle Stars');
    await expect(page.locator('#tool-rail .tool-btn[data-tool="bucket"]')).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // Selecting a solid color clears activePatternId but remembers last-used pattern preview
    await selectSwatch(page, 'vermilion');
    await expect(page.locator('#btn-pattern-swatch')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#btn-pattern-swatch')).not.toHaveClass(/active/);
    await expect(page.locator('#pattern-swatch-name')).toHaveText('Twinkle Stars');

    // Selecting pattern_brush, then picking another pattern preserves pattern_brush
    await selectToolIfInactive(page, 'pattern_brush');
    await page.locator('#btn-pattern-swatch').click();
    await expect(page.locator('#pattern-picker-popover')).toBeVisible();
    await page.locator('#pattern-picker-grid [data-pattern-id="pat-hearts"]').click();
    await expect(page.locator('#pattern-picker-popover')).toBeHidden();
    await expect(page.locator('#tool-rail .tool-btn[data-tool="pattern_brush"]')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.locator('#btn-pattern-swatch')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#pattern-swatch-name')).toHaveText('Happy Hearts');

    // Rainbow Swirl clears activePatternId
    await selectSwatch(page, 'rainbow-swirl');
    await expect(page.locator('#btn-pattern-swatch')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#pattern-swatch-name')).toHaveText('Happy Hearts');

    // + Make Pattern opens #pattern-studio-dialog and custom commit appears in #pattern-picker-grid across reload
    await page.locator('#btn-pattern-swatch').click();
    await expect(page.locator('#pattern-picker-popover')).toBeVisible();
    await page.locator('#btn-pattern-picker-make').click();
    await expect(page.locator('#pattern-picker-popover')).toBeHidden();
    await page.locator('#pattern-studio-dialog[open]').waitFor({ state: 'visible' });

    const drawBox = await page.locator('#pattern-draw-canvas').boundingBox();
    expect(drawBox).not.toBeNull();
    if (!drawBox) return;
    await dragStroke(
      page,
      drawBox.x + 24,
      drawBox.y + 24,
      drawBox.x + drawBox.width - 24,
      drawBox.y + drawBox.height - 24,
      6
    );
    await page.locator('#btn-pattern-commit').click();
    await expect(page.locator('#pattern-studio-dialog')).not.toHaveAttribute('open');
    await expect(page.locator('#btn-pattern-swatch')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#pattern-swatch-name')).toHaveText('My Pattern');

    await page.locator('#btn-pattern-swatch').click();
    await expect(page.locator('#pattern-picker-grid .pattern-picker-card')).toHaveCount(13);
    await expect(page.locator('#pattern-picker-grid [data-pattern-custom="true"]')).toHaveCount(1);
    await expect(page.locator('#pattern-picker-grid [data-pattern-custom="true"]')).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // Reloading keeps custom pattern available in #pattern-picker-grid
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await waitForLayoutSettle(page);
    await page.locator('#btn-pattern-swatch').click();
    await expect(page.locator('#pattern-picker-grid [data-pattern-custom="true"]')).toHaveCount(1);
    await page.locator('#btn-close-pattern-picker').click();
  });

  test('enforces INTERACT-11 exclusivity and phone color-pot armed preview', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await waitForLayoutSettle(page);

    // Open Color Tray on phone: full-width Pattern pill sits below #crayon-rack across Brights & Softs
    await page.locator('#btn-color-pot').click();
    await expect(page.locator('#color-tray-popover')).toBeVisible();
    await expect(page.locator('#btn-pattern-swatch')).toBeVisible();
    const swatchBox = await page.locator('#btn-pattern-swatch').boundingBox();
    const rackBox = await page.locator('#crayon-rack').boundingBox();
    expect(swatchBox && rackBox).toBeTruthy();
    if (swatchBox && rackBox) {
      expect(swatchBox.height).toBeGreaterThanOrEqual(43.5);
      expect(swatchBox.y).toBeGreaterThanOrEqual(rackBox.y + rackBox.height - 1);
    }

    // Opening #pattern-picker-popover closes #color-tray-popover cleanly (INTERACT-11)
    await page.locator('#btn-pattern-swatch').click();
    await expect(page.locator('#pattern-picker-popover')).toBeVisible();
    await expect(page.locator('#color-tray-popover')).toBeHidden();

    // Selecting a pattern updates #btn-color-pot[data-pattern-armed="true"] and closes popovers
    await page.locator('#pattern-picker-grid [data-pattern-id="pat-waves"]').click();
    await expect(page.locator('#pattern-picker-popover')).toBeHidden();
    await expect(page.locator('#btn-color-pot')).toHaveAttribute('data-pattern-armed', 'true');

    // Opening another popover closes #pattern-picker-popover cleanly
    await page.locator('#btn-color-pot').click();
    await page.locator('#btn-pattern-swatch').click();
    await expect(page.locator('#pattern-picker-popover')).toBeVisible();
    await page.locator('#btn-paper-sheet').click();
    await expect(page.locator('#paper-popover')).toBeVisible();
    await expect(page.locator('#pattern-picker-popover')).toBeHidden();
    await page.locator('#btn-close-paper-popover').click();

    // Downgrading to Play clears activePatternId & #btn-color-pot[data-pattern-armed]
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('play'));
    await expect(page.locator('#btn-color-pot')).not.toHaveAttribute('data-pattern-armed', 'true');
  });

  test('maintains 0px horizontal overflow and clean anchoring across tight viewports & left-handed', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'ipad-landscape', 'Runs viewport matrix once on ipad-landscape');

    await waitForStudioReady(page);
    const viewports = [
      { name: '320x568', width: 320, height: 568, phone: true },
      { name: '412x915', width: 412, height: 915, phone: true },
      { name: '844x390', width: 844, height: 390, phone: true },
      { name: '744x1133', width: 744, height: 1133, phone: false },
      { name: '1133x744', width: 1133, height: 744, phone: false },
      { name: '1024x768', width: 1024, height: 768, phone: false },
      { name: '1280x800', width: 1280, height: 800, phone: false },
    ] as const;

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
      await waitForLayoutSettle(page);

      for (const leftHanded of [false, true]) {
        await page.evaluate((lh) => {
          document.body.classList.toggle('left-handed', lh);
        }, leftHanded);
        await waitForLayoutSettle(page);

        if (vp.phone) {
          await page.locator('#btn-color-pot').click();
          await expect(page.locator('#color-tray-popover')).toBeVisible();
        }
        await expect(page.locator('#btn-pattern-swatch')).toBeVisible();

        const trayCheck = await page.evaluate(() => {
          const tray = document.getElementById('color-tray-popover');
          const swatch = document.getElementById('btn-pattern-swatch');
          const sr = swatch?.getBoundingClientRect();
          return {
            docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            trayOverflow: tray ? tray.scrollWidth - tray.clientWidth : 999,
            swatchW: sr ? Math.round(sr.width) : 0,
            swatchH: sr ? Math.round(sr.height) : 0,
            swatchOut: sr ? sr.left < 0 || sr.right > window.innerWidth + 1 : true,
          };
        });
        expect(trayCheck.docOverflow, `${vp.name} lh=${leftHanded} docOverflow`).toBeLessThanOrEqual(0);
        expect(trayCheck.trayOverflow, `${vp.name} lh=${leftHanded} trayOverflow`).toBeLessThanOrEqual(2);
        expect(trayCheck.swatchW, `${vp.name} swatchW`).toBeGreaterThanOrEqual(44);
        expect(trayCheck.swatchH, `${vp.name} swatchH`).toBeGreaterThanOrEqual(44);
        expect(trayCheck.swatchOut, `${vp.name} swatchOut`).toBe(false);

        await page.locator('#btn-pattern-swatch').click();
        await expect(page.locator('#pattern-picker-popover')).toBeVisible();

        const popCheck = await page.evaluate(() => {
          const pop = document.getElementById('pattern-picker-popover');
          const grid = document.getElementById('pattern-picker-grid');
          const rail = document.getElementById('tool-rail');
          const pr = pop?.getBoundingClientRect();
          const rr = rail?.getBoundingClientRect();
          const railOverlap =
            pr && rr && rr.width > 0 && rr.height > 0
              ? Math.max(0, Math.min(pr.right, rr.right) - Math.max(pr.left, rr.left)) *
                Math.max(0, Math.min(pr.bottom, rr.bottom) - Math.max(pr.top, rr.top))
              : 0;
          return {
            docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            popOverflow: pop ? pop.scrollWidth - pop.clientWidth : 999,
            gridOverflow: grid ? grid.scrollWidth - grid.clientWidth : 999,
            railOverlap: Math.round(railOverlap),
            oob: pr
              ? pr.left < -1 ||
                pr.right > window.innerWidth + 1 ||
                pr.top < -1 ||
                pr.bottom > window.innerHeight + 1
              : true,
          };
        });
        expect(popCheck.docOverflow, `${vp.name} lh=${leftHanded} pop docOverflow`).toBeLessThanOrEqual(0);
        expect(popCheck.popOverflow, `${vp.name} lh=${leftHanded} popOverflow`).toBeLessThanOrEqual(2);
        expect(popCheck.gridOverflow, `${vp.name} lh=${leftHanded} gridOverflow`).toBeLessThanOrEqual(2);
        expect(popCheck.railOverlap, `${vp.name} lh=${leftHanded} railOverlap`).toBe(0);
        expect(popCheck.oob, `${vp.name} lh=${leftHanded} pop oob`).toBe(false);

        await page.locator('#btn-close-pattern-picker').click();
      }
    }
  });
});
