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

test.describe('PaperBeam Procedural Magic Surprise Coloring E2E', () => {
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

    // On phone viewports where Desk Menu exposes 2x Zoom, verify manual zoom engages cleanly before re-roll resets to 1x Fit-All
    const deskMenuBtn = page.locator('#btn-desk-menu');
    if (await deskMenuBtn.isVisible()) {
      await deskMenuBtn.click();
      await page.locator('#btn-desk-zoom').click();
      await page.locator('#btn-close-desk-menu').click();
      await page.waitForTimeout(80);
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1)).toBeGreaterThan(1.05);
      await expect(page.locator('#btn-phone-zoom')).toBeVisible();
      await expect(page.locator('#btn-phone-zoom')).toHaveAttribute('aria-pressed', 'true');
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

    await expect
      .poll(() =>
        page.evaluate(
          () =>
            Boolean(document.querySelector('[data-tool="marker"].active')) &&
            !document.querySelector('[data-tool="eraser"].active')
        )
      )
      .toBe(true);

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
    await expect(page.locator('#btn-stay-inside')).toBeVisible();

    await expect
      .poll(() =>
        page.evaluate(
          () =>
            Boolean(document.querySelector('[data-tool="marker"].active')) &&
            !document.querySelector('[data-tool="eraser"].active')
        )
      )
      .toBe(true);
  });

  test('opens curated and procedural coloring sheets natively in portrait on phones and expands canvas with paintable whitespace on mid-drawing rotation', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForReady(page);

    // 1. Curated preset opens natively portrait (height > width) unzoomed without pan bars
    await page.locator('#btn-quick-new-sheet').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
    await page.locator('.coloring-card-btn[data-page-id="animals-puppy"]').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).not.toBeVisible();

    const curatedDims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
    expect(curatedDims?.height ?? 0).toBeGreaterThan(curatedDims?.width ?? 9999);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 0)).toBeLessThanOrEqual(1.01);
    await expect(page.locator('#pan-rail-h')).toBeHidden();

    // 2. Procedural Magic Surprise also opens natively portrait unzoomed
    await page.locator('#btn-quick-new-sheet').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
    await page.locator('.sheet-magic-group [data-surprise-theme="animals"]').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).not.toBeVisible();

    const procPortraitDims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
    expect(procPortraitDims?.height ?? 0).toBeGreaterThan(procPortraitDims?.width ?? 9999);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 0)).toBeLessThanOrEqual(1.01);

    // 3. On the unrotated adaptive portrait page, verify Magic Bucket stays bounded inside sky without leaking into bottom ground
    const pSheet = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
    expect(pSheet).not.toBeNull();
    if (!pSheet) return;
    const beforeFillBot = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return [255, 255, 255, 255];
      const { width, height } = dbg.getDimensions();
      return dbg.readCanvasPixel(Math.round(width * 0.92), Math.round(height * 0.95));
    });
    await selectToolQuick(page, 'bucket');
    await selectColorQuick(page, 'cobalt');
    await page.mouse.click(pSheet.left + pSheet.width * 0.08, pSheet.top + pSheet.height * 0.06);
    await page.waitForTimeout(120);
    const afterFill = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return { top: [0, 0, 0, 0], bot: [0, 0, 0, 0] };
      const { width, height } = dbg.getDimensions();
      return {
        top: dbg.readCanvasPixel(Math.round(width * 0.08), Math.round(height * 0.06)),
        bot: dbg.readCanvasPixel(Math.round(width * 0.92), Math.round(height * 0.95)),
      };
    });
    expect(afterFill.top[2], 'sky bucket fill blue').toBeGreaterThan(afterFill.top[0] + 30);
    expect(Math.abs(afterFill.bot[2] - beforeFillBot[2]), 'ground unaffected by sky fill').toBeLessThan(25);
    await selectToolQuick(page, 'crayon');
    await selectColorQuick(page, 'vermilion');

    // 4. Draw on the portrait coloring page, then rotate mid-drawing to landscape -> non-destructive expansion
    const portraitBox = await page.locator('#studio-canvas').boundingBox();
    expect(portraitBox).not.toBeNull();
    if (!portraitBox) return;
    await page.mouse.move(pSheet.left + pSheet.width * 0.5, pSheet.top + pSheet.height * 0.52);
    await page.mouse.down();
    await page.mouse.move(pSheet.left + pSheet.width * 0.56, pSheet.top + pSheet.height * 0.56, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(80);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBeGreaterThanOrEqual(1);

    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(160);

    const rotatedDims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
    expect(rotatedDims?.width ?? 0).toBeGreaterThan(rotatedDims?.height ?? 9999);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 0)).toBeLessThanOrEqual(1.01);
    await expect(page.locator('#btn-stay-inside')).toHaveAttribute('aria-pressed', 'true');

    const lSheet = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
    expect(lSheet).not.toBeNull();
    if (!lSheet) return;

    // 5. Newly expanded outer whitespace margin on the left is freely paintable even with No Spill ON
    const expandedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    await page.mouse.move(lSheet.left + lSheet.width * 0.08, lSheet.top + lSheet.height * 0.45);
    await page.mouse.down();
    await page.mouse.move(lSheet.left + lSheet.width * 0.14, lSheet.top + lSheet.height * 0.58, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(80);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).not.toBe(
      expandedHash
    );
    // 6. Post-rotation reload parity keeps adaptive landscape page dimensions intact
    const hashBeforeReload = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    await page.waitForTimeout(200);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
    await page.waitForTimeout(140);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions())).toEqual(rotatedDims);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(
      hashBeforeReload
    );
  });

  test('preserves exact dimensions on accidental rotation round-trips and avoids continuous shrinking on repeated active rotations + reload', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForReady(page);

    await page.locator('#btn-quick-new-sheet').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
    await page.locator('.coloring-card-btn[data-page-id="animals-puppy"]').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).not.toBeVisible();

    await selectColorQuick(page, 'vermilion');
    const pBox = await page.locator('#studio-canvas').boundingBox();
    expect(pBox).not.toBeNull();
    if (!pBox) return;

    await page.mouse.move(pBox.x + pBox.width * 0.48, pBox.y + pBox.height * 0.52);
    await page.mouse.down();
    await page.mouse.move(pBox.x + pBox.width * 0.56, pBox.y + pBox.height * 0.56, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(80);

    const originDims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
    const originHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    const originUndo = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
    expect(originUndo).toBeGreaterThanOrEqual(1);

    // 1. Accidental rotations (P -> L -> P -> L -> P without drawing while rotated) restore bit-exact origin
    for (const vp of [
      { width: 844, height: 390 },
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(140);
    }
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions())).toEqual(originDims);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(originHash);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBe(originUndo);

    // 2. Active-drawing rotation loop (L -> draw -> P -> L -> P -> L -> P -> L) must NOT ratchet smaller
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(160);
    const lBox = await page.locator('#studio-canvas').boundingBox();
    expect(lBox).not.toBeNull();
    if (!lBox) return;

    await page.mouse.move(lBox.x + lBox.width * 0.14, lBox.y + lBox.height * 0.45);
    await page.mouse.down();
    await page.mouse.move(lBox.x + lBox.width * 0.19, lBox.y + lBox.height * 0.55, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(100);

    const measureContentExtent = async () =>
      page.evaluate(() => {
        const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
        const dbg = window.__STUDIO_DEBUG__;
        if (!c || !dbg) return { w: 0, h: 0 };
        const rect = dbg.getSheetClientRect?.();
        const cRect = c.getBoundingClientRect();
        const tmp = document.createElement('canvas');
        const tw = 320;
        const th = Math.max(120, Math.round((c.height / Math.max(1, c.width)) * tw));
        tmp.width = tw;
        tmp.height = th;
        const ctx = tmp.getContext('2d', { willReadFrequently: true });
        if (!ctx || !rect) return { w: 0, h: 0 };
        ctx.drawImage(c, 0, 0, tw, th);
        const relL = rect.left - cRect.left;
        const relT = rect.top - cRect.top;
        const sx0 = Math.max(0, Math.floor((relL / Math.max(1, c.clientWidth)) * tw) + 4);
        const sx1 = Math.min(tw - 1, Math.ceil(((relL + rect.width) / Math.max(1, c.clientWidth)) * tw) - 4);
        const sy0 = Math.max(0, Math.floor((relT / Math.max(1, c.clientHeight)) * th) + 4);
        const sy1 = Math.min(
          th - 1,
          Math.ceil(((relT + rect.height) / Math.max(1, c.clientHeight)) * th) - 4
        );
        const d = ctx.getImageData(0, 0, tw, th).data;
        let minX = tw;
        let maxX = -1;
        let minY = th;
        let maxY = -1;
        for (let y = sy0; y <= sy1; y++) {
          for (let x = sx0; x <= sx1; x++) {
            const o = (y * tw + x) * 4;
            if (Math.abs(d[o] - 252) > 28 || Math.abs(d[o + 1] - 249) > 28 || Math.abs(d[o + 2] - 242) > 28) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        tmp.width = 0;
        tmp.height = 0;
        if (maxX < minX || maxY < minY) return { w: 0, h: 0 };
        return {
          w: (maxX - minX) / Math.max(1, sx1 - sx0),
          h: (maxY - minY) / Math.max(1, sy1 - sy0),
        };
      });

    const baselineExtent = await measureContentExtent();
    expect(baselineExtent.w).toBeGreaterThan(0.2);
    expect(baselineExtent.h).toBeGreaterThan(0.35);

    for (const vp of [
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 390, height: 844 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(140);
    }

    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const d = window.__STUDIO_DEBUG__?.getDimensions();
            return (d?.width ?? 0) > (d?.height ?? 9999);
          }),
        { timeout: 2500 }
      )
      .toBe(true);
    const afterLoopDims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
    const afterLoopExtent = await measureContentExtent();
    expect(afterLoopDims?.width ?? 0).toBeGreaterThan(afterLoopDims?.height ?? 9999);
    expect(afterLoopExtent.w).toBeGreaterThanOrEqual(baselineExtent.w * 0.92);
    expect(afterLoopExtent.h).toBeGreaterThanOrEqual(baselineExtent.h * 0.92);

    // 3. Reload after rotation expansion restores aligned dimensions & No Spill cleanly
    await page.waitForTimeout(220);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
    await page.waitForTimeout(100);
    const restoredDims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
    expect(restoredDims?.width ?? 0).toBeGreaterThan(restoredDims?.height ?? 9999);
    await expect(page.locator('#btn-stay-inside')).toHaveAttribute('aria-pressed', 'true');
  });
});
