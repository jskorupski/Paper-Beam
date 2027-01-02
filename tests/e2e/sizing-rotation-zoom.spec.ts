import {
  dragStroke,
  requireBox,
  requireSheetRect,
  waitForAspectSynced,
  waitForLayoutSettle,
  waitForRestoredAfterReload,
  waitForStoredCommands,
  waitForStudioReady,
} from './helpers/studio-e2e-helpers';
import { expect, type Page, test } from './helpers/studio-fixture';

async function waitForReady(page: Page): Promise<void> {
  await waitForStudioReady(page);
  await waitForLayoutSettle(page);
}

test.describe('Canvas Sizing, Rotation, Display Backing & Detail Zoom Regressions', () => {
  test('auto-fills mismatched legacy dimensions losslessly on reload and preserves Desk Menu 2x Zoom', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForReady(page);

    // Seed a saved 3:4 (1200x1600) artwork on a narrower 390x844 phone to simulate aspect mismatch (> 1.15)
    const box = await requireBox(page);

    await dragStroke(
      page,
      box.x + box.width * 0.45,
      box.y + box.height * 0.45,
      box.x + box.width * 0.55,
      box.y + box.height * 0.5,
      4
    );
    await waitForStoredCommands(page, 1);

    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.setOrientation('portrait');
    });
    await dragStroke(
      page,
      box.x + box.width * 0.48,
      box.y + box.height * 0.48,
      box.x + box.width * 0.6,
      box.y + box.height * 0.54,
      4
    );
    await waitForStoredCommands(page, 2);

    const readRawIdbDims = () =>
      page.evaluate(async () => {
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
    await expect.poll(readRawIdbDims).toEqual({ width: 1200, height: 1600 });

    // Reload: auto-fills viewport visually without mutating IDB dimensions from 1200x1600
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const d = window.__STUDIO_DEBUG__?.getDimensions();
          return d ? d.height / Math.max(1, d.width) : 0;
        })
      )
      .toBeGreaterThan(1.85);
    await waitForLayoutSettle(page);

    const dims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
    expect(dims).not.toEqual({ width: 1200, height: 1600 });
    expect((dims?.height ?? 0) / Math.max(1, dims?.width ?? 1)).toBeGreaterThan(1.85);
    expect(await readRawIdbDims()).toEqual({ width: 1200, height: 1600 });
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 0)).toBeLessThanOrEqual(1.01);
    await expect(page.locator('#btn-phone-zoom')).toBeHidden();

    // Tap Desk Menu 2x Zoom -> auto-closes menu and stays zoomed near 2.0x (never bounces back to 1x!)
    await page.locator('#btn-desk-menu').click();
    await page.locator('#btn-desk-zoom').click();
    await expect(page.locator('#desk-menu-popover')).toBeHidden();
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1))
      .toBeGreaterThan(1.9);
    await expect(page.locator('#btn-phone-zoom')).toBeVisible();
    await expect(page.locator('#zoom-label')).toHaveText('Fit All');
    await waitForLayoutSettle(page);

    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1)).toBeGreaterThan(1.9);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions())).toEqual(dims);

    // Tapping Fit All returns cleanly to 1x and hides #btn-phone-zoom
    await page.locator('#btn-phone-zoom').click();
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 9))
      .toBeLessThanOrEqual(1.01);
    await expect(page.locator('#btn-phone-zoom')).toBeHidden();
  });

  test('keeps display backing aspect locked to CSS box and preserves unstretched coloring placement across cache hits and dialog rotation', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForReady(page);

    const assertCanvasNotStretched = async (label: string) => {
      const metrics = await page.evaluate(() => {
        const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
        if (!c || c.clientWidth <= 0 || c.clientHeight <= 0 || c.height <= 0) return null;
        const domAr = c.clientWidth / c.clientHeight;
        const backAr = c.width / c.height;
        return {
          domAr,
          backAr,
          drift: Math.abs(backAr - domAr) / Math.max(domAr, backAr),
        };
      });
      expect(metrics, label).not.toBeNull();
      expect(metrics?.drift ?? 1, `${label} backing aspect drift`).toBeLessThan(0.02);
    };

    // Load animals-puppy twice to exercise compiled coloring_cache readback path
    await page.locator('#btn-quick-new-sheet').click();
    await page.locator('.coloring-card-btn[data-page-id="animals-puppy"]').click();
    await expect(page.locator('#btn-stay-inside')).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? null))
      .toBe('animals-puppy');
    await waitForLayoutSettle(page);
    await page.locator('#btn-quick-new-sheet').click();
    await page.locator('.coloring-card-btn[data-page-id="animals-puppy"]').click();
    await expect(page.locator('#btn-stay-inside')).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? null))
      .toBe('animals-puppy');
    await waitForLayoutSettle(page);

    await assertCanvasNotStretched('portrait-coloring-cached');
    // Draw a stroke first so artwork persists & exports, then check stored coloringLayout aspect
    const sheet = await requireSheetRect(page);
    await dragStroke(
      page,
      sheet.left + sheet.width * 0.5,
      sheet.top + sheet.height * 0.5,
      sheet.left + sheet.width * 0.56,
      sheet.top + sheet.height * 0.56,
      4
    );
    await waitForStoredCommands(page, 1);
    await waitForLayoutSettle(page);

    const placementCheck = await page.evaluate(async () => {
      const dims = window.__STUDIO_DEBUG__?.getDimensions() ?? { width: 1, height: 1 };
      const json = (await window.__STUDIO_DEBUG__?.exportBackupJson()) ?? '{}';
      const parsed = JSON.parse(json) as {
        artworks?: Array<{
          coloringLayout?: {
            drawW: number;
            drawH: number;
            framing?: string;
            sourceWidth?: number;
            sourceHeight?: number;
          };
        }>;
      };
      const p = parsed.artworks?.[0]?.coloringLayout;
      if (!p) return null;
      return {
        framing: p.framing,
        sourceMatchesDraw: p.sourceWidth === p.drawW && p.sourceHeight === p.drawH,
        placementAr: p.drawW / Math.max(1, p.drawH),
        sheetAr: dims.width / Math.max(1, dims.height),
      };
    });
    // Decision 2: adaptive full-bleed coloring matches active sheet aspect ratio with zero stretch
    if (!placementCheck) throw new Error('Missing coloringLayout placement metadata');
    expect(placementCheck.framing).toBe('adaptive');
    expect(placementCheck.sourceMatchesDraw).toBe(true);
    expect(Math.abs(placementCheck.placementAr - placementCheck.sheetAr)).toBeLessThan(0.03);

    // Rotate P -> L -> P, then rotate while Gallery dialog is open and close it
    await page.setViewportSize({ width: 844, height: 390 });
    await waitForAspectSynced(page, 'landscape');
    await assertCanvasNotStretched('landscape-after-rotate');

    await page.setViewportSize({ width: 390, height: 844 });
    await waitForAspectSynced(page, 'portrait');
    await assertCanvasNotStretched('portrait-after-roundtrip');

    await page.evaluate(() => window.__STUDIO_DEBUG__?.openGallery());
    await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForFunction(() => window.innerWidth === 844 && window.innerHeight === 390);
    await waitForLayoutSettle(page);
    await page.locator('#btn-close-gallery').click();
    await expect(page.locator('#gallery-dialog[open]')).toBeHidden();
    await waitForAspectSynced(page, 'landscape');
    await assertCanvasNotStretched('landscape-after-dialog-close');
  });

  test('accidental rotation without drawing never writes expanded dimensions to IDB across reload', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForReady(page);

    const box = await requireBox(page);
    await dragStroke(
      page,
      box.x + box.width * 0.4,
      box.y + box.height * 0.4,
      box.x + box.width * 0.55,
      box.y + box.height * 0.52,
      5
    );
    await waitForStoredCommands(page, 1);
    await waitForLayoutSettle(page);

    const originDims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
    const originHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

    // Rotate to landscape WITHOUT making any new mark
    await page.setViewportSize({ width: 844, height: 390 });
    await waitForAspectSynced(page, 'landscape');
    const expandedDims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
    expect(expandedDims?.width ?? 0).toBeGreaterThan(expandedDims?.height ?? 9999);

    // Reload back in portrait -> original portrait dimensions & pixels remain completely uncorrupted in IDB
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForAspectSynced(page, 'portrait');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);
    await waitForAspectSynced(page, 'portrait');

    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions())).toEqual(originDims);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(originHash);
  });

  test('stays unstretched and unclipped across rapid desktop breakpoint resizes right after drawing + exposes wide-rail Size control', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await waitForReady(page);

    // Wide-rail Size button works across Crayon, Eraser, and disables cleanly on Fill without trapping Magic
    const sizeBtn = page.locator('#btn-rail-brush-size');
    await expect(sizeBtn).toBeVisible();
    await expect(page.locator('#rail-size-label')).toHaveText(/Size ([SML]|XL|\d+)/);

    await sizeBtn.click();
    await expect(page.locator('#brush-popover')).toBeVisible();
    await expect(page.locator('#brush-picker-grid')).toBeHidden();
    await page.locator('[data-size-preset="l"]').click();
    await expect(page.locator('#rail-size-label')).toHaveText('Size L');
    await page.locator('#btn-close-brush-popover').click();

    await page.locator('#tool-rail .tool-btn[data-tool="eraser"]').click();
    await expect(sizeBtn).toBeEnabled();
    await sizeBtn.click();
    await expect(page.locator('#brush-popover')).toBeVisible();
    await page.locator('#btn-close-brush-popover').click();

    await page.locator('#tool-rail .tool-btn[data-tool="rainbow_glitter"]').click();
    await expect(page.locator('#brush-popover')).toBeHidden();

    await page.locator('#tool-rail .tool-btn[data-tool="bucket"]').click();
    await expect(sizeBtn).toBeDisabled();
    await page.locator('#tool-rail .tool-btn[data-tool="crayon"]').click();
    await page.locator('[data-swatch-id="vermilion"]').first().click();

    // Draw bold vermilion mark right before a rapid burst of window resizes across breakpoints
    const sheetBefore = await requireSheetRect(page);
    await dragStroke(
      page,
      sheetBefore.left + sheetBefore.width * 0.25,
      sheetBefore.top + sheetBefore.height * 0.3,
      sheetBefore.left + sheetBefore.width * 0.75,
      sheetBefore.top + sheetBefore.height * 0.7,
      8
    );

    for (const vp of [
      { width: 1060, height: 700 },
      { width: 840, height: 720 },
      { width: 640, height: 760 },
      { width: 1920, height: 1080 },
    ]) {
      await page.setViewportSize(vp);
      await waitForLayoutSettle(page);
    }
    await page.waitForFunction(() => window.innerWidth === 1920 && window.innerHeight === 1080);
    await waitForAspectSynced(page, 'landscape');

    // Immediately verify zero CSS/backing aspect stretch and that diagonal mark survived unclipped
    const afterMetrics = await page.evaluate(() => {
      const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
      const dbg = window.__STUDIO_DEBUG__;
      if (!c || c.clientHeight <= 0 || c.height <= 0 || !dbg) return null;
      const domAr = c.clientWidth / c.clientHeight;
      const backAr = c.width / c.height;
      const { width, height } = dbg.getDimensions();
      const centerPx = dbg.readCanvasPixel(Math.round(width * 0.5), Math.round(height * 0.5));
      return {
        domAr,
        backAr,
        drift: Math.abs(domAr - backAr) / Math.max(domAr, backAr),
        undoDepth: dbg.getUndoDepth(),
        centerPx,
      };
    });
    expect(afterMetrics?.drift ?? 1).toBeLessThan(0.02);
    expect(afterMetrics?.undoDepth ?? 0).toBeGreaterThanOrEqual(1);
    expect(afterMetrics?.centerPx[0] ?? 0).toBeGreaterThan((afterMetrics?.centerPx[2] ?? 255) + 40);

    const sheetAfter = await requireSheetRect(page);
    const hitX = sheetAfter.left + sheetAfter.width * 0.8;
    const hitY = sheetAfter.top + sheetAfter.height * 0.22;
    await dragStroke(page, hitX - 10, hitY, hitX + 10, hitY, 3);
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0))
      .toBeGreaterThanOrEqual(2);
    await waitForLayoutSettle(page);

    const paintedPixel = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return [255, 255, 255, 255];
      const { width, height } = dbg.getDimensions();
      return dbg.readCanvasPixel(Math.round(width * 0.8), Math.round(height * 0.22));
    });
    expect(paintedPixel[0]).toBeGreaterThan(paintedPixel[2] + 40);
  });

  test('S24 Ultra saved freehand sheets fill edge-to-edge across Chrome/PWA height drift without mutating IDB until draw', async ({
    page,
  }) => {
    const readSheetFillMetrics = () =>
      page.evaluate(() => {
        const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
        const dbg = window.__STUDIO_DEBUG__;
        const sheet = dbg?.getSheetClientRect?.() ?? null;
        if (!c || !sheet || !dbg) return null;
        const cr = c.getBoundingClientRect();
        return {
          dims: dbg.getDimensions(),
          sheetInset: c.dataset.sheetInset,
          gapX: Math.abs(cr.width - sheet.width),
          gapY: Math.abs(cr.height - sheet.height),
        };
      });

    const readIdbDims = () =>
      page.evaluate(async () => {
        const id = window.__STUDIO_DEBUG__?.getActiveArtworkId?.();
        const json = (await window.__STUDIO_DEBUG__?.exportBackupJson()) ?? '{}';
        const parsed = JSON.parse(json) as {
          artworks?: Array<{ id: string; width: number; height: number }>;
        };
        const art = parsed.artworks?.find((a) => a.id === id);
        return art ? { width: art.width, height: art.height } : null;
      });

    const transitions = [
      { saveVp: { width: 412, height: 783 }, loadVp: { width: 412, height: 915 }, label: '783->915' },
      { saveVp: { width: 412, height: 860 }, loadVp: { width: 412, height: 915 }, label: '860->915' },
      { saveVp: { width: 412, height: 915 }, loadVp: { width: 412, height: 783 }, label: '915->783' },
    ];

    for (const tr of transitions) {
      await page.setViewportSize(tr.saveVp);
      await waitForReady(page);
      await page.locator('#btn-quick-new-sheet').click();
      await page.locator('[data-sheet-choice="blank"]').click();
      await expect(page.locator('#coloring-picker-dialog[open]')).toBeHidden();
      await waitForAspectSynced(page, 'portrait');

      const box = await requireBox(page);
      await dragStroke(
        page,
        box.x + box.width * 0.35,
        box.y + box.height * 0.35,
        box.x + box.width * 0.65,
        box.y + box.height * 0.65,
        5
      );
      await waitForStoredCommands(page, 1);
      await waitForLayoutSettle(page);

      const savedDims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
      expect(savedDims?.width ?? 0, `${tr.label} width > 0`).toBeGreaterThan(0);
      expect(savedDims?.height ?? 0, `${tr.label} height > width`).toBeGreaterThan(savedDims?.width ?? 9999);
      await expect.poll(readIdbDims).toEqual(savedDims);

      await page.setViewportSize(tr.loadVp);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitForRestoredAfterReload(page);
      await expect
        .poll(async () => {
          const m = await readSheetFillMetrics();
          return Boolean(m && m.sheetInset === 'false' && m.gapX <= 3 && m.gapY <= 3);
        })
        .toBe(true);
      await waitForLayoutSettle(page);

      const loaded = await readSheetFillMetrics();
      expect(loaded?.sheetInset, `${tr.label} sheetInset`).toBe('false');
      expect(loaded?.gapX ?? 99, `${tr.label} gapX`).toBeLessThanOrEqual(3);
      expect(loaded?.gapY ?? 99, `${tr.label} gapY`).toBeLessThanOrEqual(3);
      // IDB metadata stays untouched at original saved dimensions until the user draws
      expect(await readIdbDims(), `${tr.label} IDB dims unmutated`).toEqual(savedDims);
    }
  });

  test('S24 Ultra transient landscape rotate + Studio Layer switch + visibilitychange never corrupts portrait artwork', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 412, height: 915 });
    await waitForReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await expect(page.locator('#app-shell')).toHaveAttribute('data-tier', 'studio');
    await waitForLayoutSettle(page);

    // Paint a bold vermilion vertical stroke extending down into the lower portrait sheet (y > 880)
    await page.locator('#btn-color-pot').click();
    await page.locator('[data-swatch-id="vermilion"]').first().click();
    const box = await requireBox(page);
    await dragStroke(
      page,
      box.x + box.width * 0.5,
      box.y + box.height * 0.15,
      box.x + box.width * 0.5,
      box.y + box.height * 0.88,
      10
    );
    await waitForStoredCommands(page, 1);
    await waitForLayoutSettle(page);

    const originDims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
    expect(originDims).toEqual({ width: 960, height: 2000 });

    // Rotate to landscape WITHOUT drawing, switch to Layer 2 (persistSceneMetaOnly), and trigger visibilitychange
    await page.setViewportSize({ width: 915, height: 412 });
    await waitForAspectSynced(page, 'landscape');
    const transientDims = await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions());
    expect(transientDims?.width ?? 0).toBeGreaterThan(transientDims?.height ?? 9999);

    await page.locator('#btn-layers').click();
    await page.locator('#layers-popover [data-layer-index="1"] .layer-select-btn').click();
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveLayerIndex() ?? -1))
      .toBe(1);
    await waitForLayoutSettle(page);

    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitForLayoutSettle(page);

    const prefsDims = await page.evaluate(() => {
      const raw = window.localStorage.getItem('paperbeam.prefs.v1');
      if (!raw) return null;
      const p = JSON.parse(raw) as { lastActiveWidth?: number; lastActiveHeight?: number };
      return { width: p.lastActiveWidth, height: p.lastActiveHeight };
    });
    expect(prefsDims).toEqual(originDims);

    // Rotate back to portrait and reload: portrait dims and lower-sheet pixels (y ~ 1686) must survive intact
    await page.setViewportSize({ width: 412, height: 915 });
    await waitForAspectSynced(page, 'portrait');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);
    await waitForAspectSynced(page, 'portrait');

    const restored = await page.evaluate(() => {
      const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
      const dbg = window.__STUDIO_DEBUG__;
      if (!c || !dbg) return null;
      const dims = dbg.getDimensions();
      const lowerPx = dbg.readCanvasPixel(Math.round(dims.width * 0.5), Math.round(dims.height * 0.85));
      return { dims, sheetInset: c.dataset.sheetInset, lowerPx };
    });
    expect(restored?.dims).toEqual(originDims);
    expect(restored?.sheetInset).toBe('false');
    // Lower vermilion stroke pixel (y ≈ 1686 > 880) was NOT cropped off
    expect(restored?.lowerPx[0] ?? 0).toBeGreaterThan((restored?.lowerPx[2] ?? 255) + 40);
  });

  test('S24 Ultra zoomed 2x -> + New -> Blank resets zoom to 1x and hides pan rails on both blank and marked sheets', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 412, height: 915 });
    await waitForReady(page);

    const zoomTo2xAndOpenBlank = async (drawFirst: boolean) => {
      if (drawFirst) {
        const box = await requireBox(page);
        await dragStroke(
          page,
          box.x + box.width * 0.4,
          box.y + box.height * 0.4,
          box.x + box.width * 0.6,
          box.y + box.height * 0.55,
          4
        );
        await waitForStoredCommands(page, 1);
        await waitForLayoutSettle(page);
      }

      await page.locator('#btn-desk-menu').click();
      await page.locator('#btn-desk-zoom').click();
      await expect(page.locator('#desk-menu-popover')).toBeHidden();
      await expect
        .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1))
        .toBeGreaterThan(1.9);
      await expect(page.locator('#pan-rail-h')).toBeVisible();
      await expect(page.locator('#pan-rail-v')).toBeVisible();
      await waitForLayoutSettle(page);

      await page.locator('#btn-quick-new-sheet').click();
      await page.locator('[data-sheet-choice="blank"]').click();
      await expect(page.locator('#coloring-picker-dialog[open]')).toBeHidden();
      await expect
        .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 9))
        .toBeLessThanOrEqual(1.01);
      await expect(page.locator('#pan-rail-h')).toBeHidden();
      await expect(page.locator('#pan-rail-v')).toBeHidden();
      await expect(page.locator('#btn-phone-zoom')).toBeHidden();
      await waitForLayoutSettle(page);
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getDimensions())).toEqual({
        width: 960,
        height: 2000,
      });
    };

    // Path A: early-return blank draw sheet while zoomed 2x
    await zoomTo2xAndOpenBlank(false);
    // Path B: marked sheet while zoomed 2x -> fresh blank sheet
    await zoomTo2xAndOpenBlank(true);
  });

  test('Clear->Rotate->Undo, 2xZoom->Rotate->FitAll, floating phone sticker drawer, and 744x820 auto-fill stay intact', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForReady(page);
    await page.locator('#btn-color-pot').click();
    await page.locator('[data-swatch-id="vermilion"]').first().click();
    const s0 = await requireSheetRect(page);
    await dragStroke(
      page,
      s0.left + s0.width * 0.3,
      s0.top + s0.height * 0.5,
      s0.left + s0.width * 0.7,
      s0.top + s0.height * 0.5,
      5
    );
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0))
      .toBeGreaterThanOrEqual(1);
    await waitForLayoutSettle(page);
    // Clear -> Rotate -> Undo restores vermilion mark across landscape sheet
    await page.evaluate(() => window.__STUDIO_DEBUG__?.clearCanvasConfirmed());
    await page.setViewportSize({ width: 844, height: 390 });
    await waitForAspectSynced(page, 'landscape');
    await page.locator('#btn-undo').click();
    await waitForLayoutSettle(page);
    const restoredPx = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return [0, 0, 0, 0];
      const { width, height } = dbg.getDimensions();
      return dbg.readCanvasPixel(Math.round(width * 0.5), Math.round(height * 0.5));
    });
    expect(restoredPx[0], 'Undo after Clear+Rotate restores red stroke').toBeGreaterThan(restoredPx[2] + 40);

    // Phone portrait floating sticker drawer must NOT resize #studio-canvas backing height
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForAspectSynced(page, 'portrait');
    const beforeDrawer = await page.evaluate(() => {
      const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
      return c ? { w: c.width, h: c.height } : null;
    });
    expect(beforeDrawer).not.toBeNull();
    await page.locator('#btn-dock-addons').click();
    await page.locator('#btn-mode-stickers').click();
    await page.locator('#sticker-studio-drawer').waitFor({ state: 'visible' });
    await waitForLayoutSettle(page);
    const duringDrawer = await page.evaluate(() => {
      const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
      return c ? { w: c.width, h: c.height } : null;
    });
    expect(duringDrawer).toEqual(beforeDrawer);
    await page.locator('#btn-close-sticker-studio').click();
    await expect(page.locator('#sticker-studio-drawer')).toBeHidden();

    // 2x Zoom -> Rotate -> Fit All returns to 1x and auto-fills viewport
    await page.locator('#btn-desk-menu').click();
    await page.locator('#btn-desk-zoom').click();
    await expect(page.locator('#desk-menu-popover')).toBeHidden();
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1))
      .toBeGreaterThan(1.9);
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForFunction(() => window.innerWidth === 844 && window.innerHeight === 390);
    await waitForLayoutSettle(page);
    await expect(page.locator('#btn-phone-zoom')).toBeVisible();
    await page.locator('#btn-phone-zoom').click();
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 9))
      .toBeLessThanOrEqual(1.01);

    // Compact split tablet (744x820) auto-fills with zero stretch
    await page.setViewportSize({ width: 744, height: 820 });
    await waitForAspectSynced(page);
    const readSplitMetrics = () =>
      page.evaluate(() => {
        const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
        const sheet = window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null;
        if (!c || !sheet || c.height <= 0 || c.clientHeight <= 0) return { fill: 0, drift: 1 };
        const cr = c.getBoundingClientRect();
        return {
          fill: Math.min(sheet.width / Math.max(1, cr.width), sheet.height / Math.max(1, cr.height)),
          drift:
            Math.abs(c.clientWidth / c.clientHeight - c.width / c.height) /
            Math.max(0.01, c.width / c.height),
        };
      });
    await expect.poll(async () => (await readSplitMetrics()).fill).toBeGreaterThanOrEqual(0.94);
    const splitMetrics = await readSplitMetrics();
    expect(splitMetrics.fill).toBeGreaterThanOrEqual(0.94);
    expect(splitMetrics.drift).toBeLessThanOrEqual(0.025);
  });
});
