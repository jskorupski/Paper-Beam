import {
  dragStroke,
  requireBox,
  requireSheetRect,
  selectSwatch,
  selectToolIfInactive,
  waitForAspectSynced,
  waitForLayoutSettle,
  waitForRestoredAfterReload,
  waitForStoredCommands,
  waitForStudioReady,
} from './helpers/studio-e2e-helpers';
import { expect, type Page, test } from './helpers/studio-fixture';

async function readActiveIdbDims(page: Page): Promise<{ width: number; height: number } | null> {
  return page.evaluate(async () => {
    const id = window.__STUDIO_DEBUG__?.getActiveArtworkId?.();
    if (!id) return null;
    return new Promise<{ width: number; height: number } | null>((resolve) => {
      const req = indexedDB.open('DrawingStudioDB');
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('artworks', 'readonly');
        const g = tx.objectStore('artworks').get(id);
        g.onsuccess = () => {
          const r = g.result as { width: number; height: number } | undefined;
          db.close();
          resolve(r ? { width: r.width, height: r.height } : null);
        };
        g.onerror = () => {
          db.close();
          resolve(null);
        };
      };
      req.onerror = () => resolve(null);
    });
  });
}

test.describe('PaperBeam Procedural Magic Surprise Coloring E2E', () => {
  test('groups Blank, themed Magic cards, and Presets cleanly, re-rolls via zero-shift floating button, hides on paint, and survives reload + backup', async ({
    page,
  }) => {
    await waitForStudioReady(page);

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
      await expect(page.locator('#desk-menu-popover')).toBeHidden();
      await expect
        .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1))
        .toBeGreaterThan(1.05);
      await waitForLayoutSettle(page);
      await expect(page.locator('#btn-phone-zoom')).toBeVisible();
      await expect(page.locator('#btn-phone-zoom')).toHaveAttribute('aria-pressed', 'true');
    }

    const fantasyId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? null);
    expect(fantasyId?.startsWith('proc:v1:fantasy:')).toBe(true);
    const fantasyHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

    // 3. Re-roll via floating corner button -> stays inside Fantasy theme, resets zoom to 1x Fit-All, and updates canvas without shifting dimensions
    await page.locator('#btn-surprise-reroll').click();
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? null))
      .not.toBe(fantasyId);
    await waitForLayoutSettle(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 0)).toBeLessThanOrEqual(1.01);
    await expect(page.locator('#pan-rail-h')).toBeHidden();
    const rerolledId = await page.evaluate(
      () => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? null
    );
    expect(rerolledId?.startsWith('proc:v1:fantasy:')).toBe(true);
    expect(rerolledId).not.toBe(fantasyId);
    const rerolledHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(rerolledHash).not.toBe(fantasyHash);
    const beforeBox = await requireBox(page);

    // 4. First stroke locks sheet, hides floating #btn-surprise-reroll, and leaves canvas size unchanged (0px shift)
    await selectSwatch(page, 'cobalt');
    const canvasBox = await requireBox(page);

    const cx = canvasBox.x + canvasBox.width * 0.5;
    const cy = canvasBox.y + canvasBox.height * 0.54;
    await dragStroke(page, cx - 24, cy, cx + 24, cy + 12, 6);
    await waitForStoredCommands(page, 1);
    await expect(page.locator('#btn-surprise-reroll')).toBeHidden();
    await waitForLayoutSettle(page);

    const afterBox = await requireBox(page);
    expect(Math.abs(afterBox.height - beforeBox.height)).toBeLessThanOrEqual(1);

    const paintedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBeGreaterThanOrEqual(1);

    // 5. Export JSON backup -> reload -> procedural coloring page & marks restore bit-identically with button hidden
    const backupJson = await page.evaluate(() => window.__STUDIO_DEBUG__?.exportBackupJson() ?? '');
    expect(backupJson).toContain(rerolledId ?? 'proc:v1:');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);
    await waitForLayoutSettle(page);

    const restoredId = await page.evaluate(
      () => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? null
    );
    expect(restoredId).toBe(rerolledId);
    await expect(page.locator('#btn-surprise-reroll')).toBeHidden();
    const restoredHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(restoredHash).toBe(paintedHash);

    // 6. Clear workspace, then verify backup import round-trip restores procedural coloring ID & exact pixels
    await page.evaluate(async () => {
      window.__STUDIO_DEBUG__?.clearCanvasConfirmed();
      await window.__STUDIO_DEBUG__?.loadColoringPage(null);
    });
    await waitForLayoutSettle(page);
    expect(
      await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? null)
    ).toBeNull();
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).not.toBe(
      paintedHash
    );

    const imported = await page.evaluate(
      (json) => window.__STUDIO_DEBUG__?.importBackupJson(json),
      backupJson
    );
    expect(imported?.ok).toBe(true);
    await waitForLayoutSettle(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? null)).toBe(
      rerolledId
    );
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(paintedHash);
  });

  test('reverts eraser to the previous painting brush when opening a fresh blank or coloring sheet', async ({
    page,
  }) => {
    await waitForStudioReady(page);
    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'vermilion');

    const canvasBox = await requireBox(page);
    await dragStroke(
      page,
      canvasBox.x + canvasBox.width * 0.4,
      canvasBox.y + canvasBox.height * 0.4,
      canvasBox.x + canvasBox.width * 0.55,
      canvasBox.y + canvasBox.height * 0.45,
      4
    );

    // Switch to Eraser, then open a Blank sheet -> reverts back to Marker
    await selectToolIfInactive(page, 'eraser');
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
    await dragStroke(
      page,
      canvasBox.x + canvasBox.width * 0.45,
      canvasBox.y + canvasBox.height * 0.5,
      canvasBox.x + canvasBox.width * 0.6,
      canvasBox.y + canvasBox.height * 0.55,
      4
    );
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).not.toBe(
      blankHash
    );

    // Switch to Eraser again and pick a Coloring Page -> reverts back to Marker
    await selectToolIfInactive(page, 'eraser');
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
    await waitForStudioReady(page);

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
    const pSheet = await requireSheetRect(page);
    const beforeFillBot = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return [255, 255, 255, 255];
      const { width, height } = dbg.getDimensions();
      return dbg.readCanvasPixel(Math.round(width * 0.92), Math.round(height * 0.95));
    });
    await selectToolIfInactive(page, 'bucket');
    await selectSwatch(page, 'cobalt');
    await page.mouse.click(pSheet.left + pSheet.width * 0.08, pSheet.top + pSheet.height * 0.06);
    await waitForStoredCommands(page, 1);
    await waitForLayoutSettle(page);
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
    await selectToolIfInactive(page, 'crayon');
    await selectSwatch(page, 'vermilion');

    // 4. Draw on the portrait coloring page, then rotate mid-drawing to landscape -> non-destructive expansion
    await requireBox(page);
    await dragStroke(
      page,
      pSheet.left + pSheet.width * 0.5,
      pSheet.top + pSheet.height * 0.52,
      pSheet.left + pSheet.width * 0.56,
      pSheet.top + pSheet.height * 0.56,
      5
    );
    await waitForStoredCommands(page, 2);
    await waitForLayoutSettle(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBeGreaterThanOrEqual(1);

    await page.setViewportSize({ width: 844, height: 390 });
    await waitForAspectSynced(page, 'landscape');

    const rotatedDims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
    expect(rotatedDims?.width ?? 0).toBeGreaterThan(rotatedDims?.height ?? 9999);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 0)).toBeLessThanOrEqual(1.01);
    await expect(page.locator('#btn-stay-inside')).toHaveAttribute('aria-pressed', 'true');

    const lSheet = await requireSheetRect(page);

    // 5. Newly expanded outer whitespace margin on the left is freely paintable even with No Spill ON
    const expandedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    await dragStroke(
      page,
      lSheet.left + lSheet.width * 0.08,
      lSheet.top + lSheet.height * 0.45,
      lSheet.left + lSheet.width * 0.14,
      lSheet.top + lSheet.height * 0.58,
      5
    );
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? ''))
      .not.toBe(expandedHash);
    await waitForLayoutSettle(page);

    // 6. Post-rotation reload parity keeps adaptive landscape page dimensions intact
    const hashBeforeReload = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    await waitForStoredCommands(page, 3);
    await expect.poll(() => readActiveIdbDims(page)).toEqual(rotatedDims);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);
    await waitForAspectSynced(page, 'landscape');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions())).toEqual(rotatedDims);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(
      hashBeforeReload
    );
  });

  test('preserves exact dimensions on accidental rotation round-trips and avoids continuous shrinking on repeated active rotations + reload', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForStudioReady(page);

    await page.locator('#btn-quick-new-sheet').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
    await page.locator('.coloring-card-btn[data-page-id="animals-puppy"]').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).not.toBeVisible();

    await selectSwatch(page, 'vermilion');
    const pBox = await requireBox(page);
    await dragStroke(
      page,
      pBox.x + pBox.width * 0.48,
      pBox.y + pBox.height * 0.52,
      pBox.x + pBox.width * 0.56,
      pBox.y + pBox.height * 0.56,
      5
    );
    await waitForStoredCommands(page, 1);
    await waitForLayoutSettle(page);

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
      await waitForAspectSynced(page, vp.width > vp.height ? 'landscape' : 'portrait');
    }
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions())).toEqual(originDims);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(originHash);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBe(originUndo);

    // 2. Active-drawing rotation loop (L -> draw -> P -> L -> P -> L -> P -> L) must NOT ratchet smaller
    await page.setViewportSize({ width: 844, height: 390 });
    await waitForAspectSynced(page, 'landscape');
    const lBox = await requireBox(page);

    await dragStroke(
      page,
      lBox.x + lBox.width * 0.14,
      lBox.y + lBox.height * 0.45,
      lBox.x + lBox.width * 0.19,
      lBox.y + lBox.height * 0.55,
      5
    );
    await waitForStoredCommands(page, 2);
    await waitForLayoutSettle(page);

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
      await waitForAspectSynced(page, vp.width > vp.height ? 'landscape' : 'portrait');
    }

    const afterLoopDims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
    const afterLoopExtent = await measureContentExtent();
    expect(afterLoopDims?.width ?? 0).toBeGreaterThan(afterLoopDims?.height ?? 9999);
    expect(afterLoopExtent.w).toBeGreaterThanOrEqual(baselineExtent.w * 0.92);
    expect(afterLoopExtent.h).toBeGreaterThanOrEqual(baselineExtent.h * 0.92);

    // 3. Reload after rotation expansion restores aligned dimensions & No Spill cleanly
    await waitForStoredCommands(page, 2);
    await expect
      .poll(async () => {
        const d = await readActiveIdbDims(page);
        return Boolean(d && d.width > d.height);
      })
      .toBe(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);
    await waitForAspectSynced(page, 'landscape');
    const restoredDims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
    expect(restoredDims?.width ?? 0).toBeGreaterThan(restoredDims?.height ?? 9999);
    await expect(page.locator('#btn-stay-inside')).toHaveAttribute('aria-pressed', 'true');
  });
});
