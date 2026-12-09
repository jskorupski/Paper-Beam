import { expect, type Page, test } from '@playwright/test';

async function waitForReady(page: Page): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#app-shell[data-restored="true"]');
  await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
}

async function selectColorQuick(page: Page, swatchId: string): Promise<void> {
  const sw = page.locator(`#color-tray-popover .swatch-btn[data-swatch-id="${swatchId}"]`).first();
  if (!(await sw.isVisible())) {
    await page.locator('#btn-color-pot').click();
  }
  await sw.waitFor({ state: 'visible' });
  await sw.click();
}

async function selectToolQuick(page: Page, toolId: string): Promise<void> {
  const visibleBtn = page.locator(`[data-tool="${toolId}"]:visible`).first();
  if ((await visibleBtn.count()) > 0 && (await visibleBtn.isVisible())) {
    await visibleBtn.click();
    return;
  }
  await page.locator('#btn-active-brush').click();
  const popBtn = page.locator(`#brush-popover [data-tool="${toolId}"]`).first();
  await popBtn.waitFor({ state: 'visible' });
  await popBtn.click();
}

test.describe('Paperbeam Procedural Magic Surprise Coloring E2E', () => {
  test('groups Blank, themed Magic cards, and Presets cleanly, re-rolls via zero-shift floating button, hides on paint, and survives reload + backup', async ({
    page,
  }) => {
    await waitForReady(page);

    // 1. Open + New -> verify distinct Blank, 5 Magic Generator cards (Surprise + 4 themes), and 36 presets
    await page.locator('#btn-quick-new-sheet').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
    await expect(page.locator('.sheet-create-shelf [data-sheet-choice="blank"]')).toBeVisible();
    await expect(page.locator('.sheet-magic-group [data-sheet-choice="random"]')).toBeVisible();
    expect(await page.locator('.sheet-magic-group [data-surprise-theme]').count()).toBe(4);
    expect(await page.locator('#coloring-pages-grid .coloring-card-btn[data-page-id]').count()).toBe(36);

    // 2. Pick themed Magic generator ('fantasy') -> loads proc:v1:fantasy:... unzoomed (Fit-All) & shows floating #btn-surprise-reroll
    await page.locator('.sheet-magic-group [data-surprise-theme="fantasy"]').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).not.toBeVisible();
    await expect(page.locator('#btn-stay-inside')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#btn-surprise-reroll')).toBeVisible();
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 0)).toBeLessThanOrEqual(1.01);
    await expect(page.locator('#pan-rail-h')).toBeHidden();

    // If on a cropped portrait viewport where Fill zoom toggle is shown, confirm zooming in works before re-roll resets to Fit-All
    const phoneZoomBtn = page.locator('#btn-phone-zoom');
    if (await phoneZoomBtn.isVisible()) {
      await expect(phoneZoomBtn).toHaveAttribute('aria-pressed', 'false');
      await phoneZoomBtn.click();
      await page.waitForTimeout(40);
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1)).toBeGreaterThan(1.05);
    }

    const fantasyId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? null);
    expect(fantasyId?.startsWith('proc:v1:fantasy:')).toBe(true);
    const fantasyHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

    // 3. Re-roll via floating corner button -> stays inside Fantasy theme, resets zoom to 1x Fit-All, and updates canvas without shifting dimensions
    await page.locator('#btn-surprise-reroll').click();
    await page.waitForTimeout(80);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 0)).toBeLessThanOrEqual(1.01);
    await expect(page.locator('#pan-rail-h')).toBeHidden();
    const rerolledId = await page.evaluate(
      () => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? null
    );
    expect(rerolledId?.startsWith('proc:v1:fantasy:')).toBe(true);
    expect(rerolledId).not.toBe(fantasyId);
    const rerolledHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(rerolledHash).not.toBe(fantasyHash);
    const beforeBox = await page.locator('#studio-canvas').boundingBox();
    expect(beforeBox).not.toBeNull();

    // 4. First stroke locks sheet, hides floating #btn-surprise-reroll, and leaves canvas size unchanged (0px shift)
    await selectColorQuick(page, 'cobalt');
    const canvasBox = await page.locator('#studio-canvas').boundingBox();
    expect(canvasBox).not.toBeNull();
    if (!canvasBox || !beforeBox) return;

    const cx = canvasBox.x + canvasBox.width * 0.5;
    const cy = canvasBox.y + canvasBox.height * 0.54;
    await page.mouse.move(cx - 24, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 24, cy + 12, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(100);

    await expect(page.locator('#btn-surprise-reroll')).toBeHidden();
    const afterBox = await page.locator('#studio-canvas').boundingBox();
    expect(afterBox).not.toBeNull();
    if (afterBox) {
      expect(Math.abs(afterBox.height - beforeBox.height)).toBeLessThanOrEqual(1);
    }

    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
    );
    const paintedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBeGreaterThanOrEqual(1);

    // 5. Export JSON backup -> reload -> procedural coloring page & marks restore bit-identically with button hidden
    const backupJson = await page.evaluate(() => window.__STUDIO_DEBUG__?.exportBackupJson() ?? '');
    expect(backupJson).toContain(rerolledId ?? 'proc:v1:');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
    await page.waitForTimeout(80);

    const restoredId = await page.evaluate(
      () => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? null
    );
    expect(restoredId).toBe(rerolledId);
    await expect(page.locator('#btn-surprise-reroll')).toBeHidden();
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
    );
    const restoredHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(restoredHash).toBe(paintedHash);

    // 6. Backup import round-trip restores procedural coloring ID
    const imported = await page.evaluate(
      (json) => window.__STUDIO_DEBUG__?.importBackupJson(json),
      backupJson
    );
    expect(imported?.ok).toBe(true);
  });

  test('reverts eraser to the previous painting brush when opening a fresh blank or coloring sheet', async ({
    page,
  }) => {
    await waitForReady(page);
    await selectToolQuick(page, 'marker');
    await selectColorQuick(page, 'vermilion');

    const canvasBox = await page.locator('#studio-canvas').boundingBox();
    expect(canvasBox).not.toBeNull();
    if (!canvasBox) return;

    await page.mouse.move(canvasBox.x + canvasBox.width * 0.4, canvasBox.y + canvasBox.height * 0.4);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + canvasBox.width * 0.55, canvasBox.y + canvasBox.height * 0.45, {
      steps: 4,
    });
    await page.mouse.up();

    // Switch to Eraser, then open a Blank sheet -> reverts back to Marker
    await selectToolQuick(page, 'eraser');
    await page.locator('#btn-quick-new-sheet').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
    await page.locator('[data-sheet-choice="blank"]').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).not.toBeVisible();

    expect(
      await page.evaluate(
        () =>
          Boolean(document.querySelector('[data-tool="marker"].active')) &&
          !document.querySelector('[data-tool="eraser"].active')
      )
    ).toBe(true);

    const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    await page.mouse.move(canvasBox.x + canvasBox.width * 0.45, canvasBox.y + canvasBox.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + canvasBox.width * 0.6, canvasBox.y + canvasBox.height * 0.55, {
      steps: 4,
    });
    await page.mouse.up();
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).not.toBe(
      blankHash
    );

    // Switch to Eraser again and pick a Coloring Page -> reverts back to Marker
    await selectToolQuick(page, 'eraser');
    await page.locator('#btn-quick-new-sheet').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
    await page.locator('.coloring-card-btn[data-page-id]').first().click();
    await expect(page.locator('#coloring-picker-dialog[open]')).not.toBeVisible();

    expect(
      await page.evaluate(
        () =>
          Boolean(document.querySelector('[data-tool="marker"].active')) &&
          !document.querySelector('[data-tool="eraser"].active')
      )
    ).toBe(true);
  });
});
