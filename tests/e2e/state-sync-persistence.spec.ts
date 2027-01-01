import { serializeStudioBackup } from '../../src/storage/backup-codec';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import {
  countNonPaperPixels,
  dragStroke,
  drawOnCanvasFrac as drawOnCanvas,
  holdUntilVisible,
  openCreativeMode,
  openPatternMakerFromToolbar as openPatternModal,
  requireBox,
  selectSwatch,
  waitForAspectSynced,
  waitForExactStoredCommands,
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

const openStickersDrawer = (page: Page) => openCreativeMode(page, '#btn-mode-stickers');
const openGallery = (page: Page) => page.locator('#btn-sheets-ribbon').click();

async function clickNewBlankSheet(page: Page): Promise<void> {
  await page.locator('#btn-quick-new-sheet').click();
  await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
  await page.locator('[data-sheet-choice="blank"]').click();
  await expect(page.locator('#coloring-picker-dialog[open]')).not.toBeVisible();
}

test.describe('State-Tracking, Sync & Persistence Regressions', () => {
  test('persists custom stk-custom stickers and pat-custom patterns across reload and Movie Replay', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));

    // Create and commit a custom pattern (pat-custom-*)
    await openPatternModal(page);
    await expect(page.locator('#pattern-studio-dialog[open]')).toBeVisible();
    const patBox = await requireBox(page, '#pattern-draw-canvas');
    await dragStroke(
      page,
      patBox.x + patBox.width * 0.25,
      patBox.y + patBox.height * 0.25,
      patBox.x + patBox.width * 0.75,
      patBox.y + patBox.height * 0.75,
      6
    );
    await page.locator('#btn-pattern-commit').click();
    await expect(page.locator('#pattern-studio-dialog[open]')).not.toBeVisible();

    const patId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActivePatternId() ?? null);
    expect(patId?.startsWith('pat-custom-')).toBe(true);
    await drawOnCanvas(page, 0.25, 0.3, 0.45, 0.45);
    await waitForStoredCommands(page, 1);

    // Create and commit a custom sticker (stk-custom-*)
    await openStickersDrawer(page);
    await expect(page.locator('#sticker-studio-drawer')).toBeVisible();
    await page.locator('#btn-sticker-tab-own').click();
    const stkBox = await requireBox(page, '#sticker-draw-canvas');
    await dragStroke(
      page,
      stkBox.x + stkBox.width * 0.3,
      stkBox.y + stkBox.height * 0.3,
      stkBox.x + stkBox.width * 0.7,
      stkBox.y + stkBox.height * 0.7,
      6
    );
    await page.locator('#btn-sticker-commit').click();
    await page.locator('#btn-close-sticker-studio').click();
    // Undo + Redo deselects the active sticker handle overlay without altering artwork pixels
    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.triggerUndo();
      window.__STUDIO_DEBUG__?.triggerRedo();
    });
    await waitForStoredCommands(page, 2);
    await waitForLayoutSettle(page);

    const beforeHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    const beforeBackup = await page.evaluate(async () => {
      const raw = (await window.__STUDIO_DEBUG__?.exportBackupJson()) ?? '{}';
      return JSON.parse(raw) as { artworks?: Array<{ referencedAssetIds?: string[] }> };
    });
    const refs = beforeBackup.artworks?.[0]?.referencedAssetIds ?? [];
    expect(refs.some((id) => id.startsWith('stk-custom-'))).toBe(true);
    expect(refs.some((id) => id.startsWith('pat-custom-'))).toBe(true);

    // Reload: custom sticker & pattern must render on boot before the 1500ms timer
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);
    const afterBootHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(afterBootHash).toBe(beforeHash);

    // Play Movie Replay -> end frame must render non-blank custom assets cleanly
    await page.evaluate(() => window.__STUDIO_DEBUG__?.playMovieReplay(4));
    await expect(page.locator('#replay-dialog[open]')).toBeVisible();
    await page.waitForFunction(() => {
      const scrubber = document.getElementById('replay-scrubber') as HTMLInputElement | null;
      return Boolean(scrubber && Number(scrubber.max) >= 2 && Number(scrubber.value) >= Number(scrubber.max));
    });
    const replayRegions = await page.evaluate(() => {
      const c = document.getElementById('replay-canvas') as HTMLCanvasElement | null;
      const ctx = c?.getContext('2d');
      if (!c || !ctx || c.width === 0) return { total: 0, patternZone: 0, stickerZone: 0 };
      const countBox = (x0f: number, y0f: number, x1f: number, y1f: number, step = 2) => {
        const x0 = Math.max(0, Math.floor(c.width * x0f));
        const y0 = Math.max(0, Math.floor(c.height * y0f));
        const w = Math.max(1, Math.floor(c.width * x1f) - x0);
        const h = Math.max(1, Math.floor(c.height * y1f) - y0);
        const data = ctx.getImageData(x0, y0, w, h).data;
        let ink = 0;
        for (let i = 0; i < data.length; i += 4 * step) {
          if (data[i] < 220 || data[i + 1] < 215 || data[i + 2] < 200) ink += 1;
        }
        return ink;
      };
      return {
        total: countBox(0, 0, 1, 1, 17),
        patternZone: countBox(0.22, 0.26, 0.48, 0.48, 3),
        stickerZone: countBox(0.42, 0.42, 0.58, 0.58, 3),
      };
    });
    expect(replayRegions.total).toBeGreaterThan(20);
    expect(replayRegions.patternZone, 'custom pattern stroke rendered in replay').toBeGreaterThan(10);
    expect(replayRegions.stickerZone, 'custom sticker rendered in replay').toBeGreaterThan(10);
    await page.locator('#btn-close-replay').click();
  });

  test('preserves swapped layers across reorder + orientation change + reload', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));

    await selectSwatch(page, 'cobalt');
    await drawOnCanvas(page, 0.3, 0.5, 0.7, 0.5);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setActiveLayer(1));
    await selectSwatch(page, 'vermilion');
    await drawOnCanvas(page, 0.5, 0.3, 0.5, 0.7);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.reorderLayer(0, 1));
    await waitForStoredCommands(page, 3);
    // After swapping L0 (cobalt) above L1 (vermilion), center pixel must be blue-dominant
    await page.setViewportSize({ width: 412, height: 915 });
    await waitForAspectSynced(page, 'portrait');
    expect(await countNonPaperPixels(page)).toBeGreaterThanOrEqual(4);
    const readCenter = () =>
      page.evaluate(() => {
        const dbg = window.__STUDIO_DEBUG__;
        if (!dbg) return [0, 0, 0, 0];
        const { width, height } = dbg.getDimensions();
        return dbg.readCanvasPixel(Math.round(width * 0.5), Math.round(height * 0.5));
      });
    const rotPx = await readCenter();
    expect(rotPx[2], 'swapped cobalt layer stays on top after rotation').toBeGreaterThan(rotPx[0] + 30);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);
    expect(await countNonPaperPixels(page)).toBeGreaterThanOrEqual(4);
    const reloadPx = await readCenter();
    expect(reloadPx[2], 'swapped cobalt layer stays on top after reload').toBeGreaterThan(reloadPx[0] + 30);
  });

  test('preserves upper layers across Play tier downgrade and reload (TIER-ISOLATION-01)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setActiveLayer(1));
    await drawOnCanvas(page, 0.3, 0.35, 0.7, 0.65);
    await waitForStoredCommands(page, 1);
    const hashBeforeDowngrade = await page.evaluate(
      () => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? ''
    );

    // Downgrade to Play tier -> Layer 1 must remain intact in IDB after reload
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('play'));
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getLayerCount() ?? 0)).toBeGreaterThanOrEqual(
      2
    );
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(
      hashBeforeDowngrade
    );

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getTier())).toBe('play');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getLayerCount() ?? 0)).toBeGreaterThanOrEqual(
      2
    );
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(
      hashBeforeDowngrade
    );
  });

  test('keeps Undo cursor & reload parity intact after pending viewport rotation', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForReady(page);
    await drawOnCanvas(page, 0.3, 0.3, 0.6, 0.3);
    await drawOnCanvas(page, 0.3, 0.5, 0.6, 0.5);
    await drawOnCanvas(page, 0.3, 0.7, 0.6, 0.7);
    await waitForExactStoredCommands(page, 3);

    // Rotate viewport -> Undo -> cursor must drop to 2 and stay 2 after reload
    await page.setViewportSize({ width: 844, height: 390 });
    await waitForAspectSynced(page, 'landscape');
    await page.locator('#btn-undo').click();
    await waitForExactStoredCommands(page, 2);

    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? -1)).toBe(2);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount() ?? -1)).toBe(2);
  });

  test('rotates active canvas to clean sheet on deleting active artwork and restores via Undo', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForReady(page);
    await drawOnCanvas(page, 0.3, 0.3, 0.7, 0.7);
    await waitForStoredCommands(page, 1);
    const activeId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '');
    const originalHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

    await openGallery(page);
    await expect(page.locator('#gallery-dialog[open]')).toBeVisible();
    const delBtn = page.locator(`.gallery-card[data-artwork-id="${activeId}"] .gallery-delete-btn`);
    await delBtn.waitFor({ state: 'visible' });
    await holdUntilVisible(page, delBtn, '#btn-undo-delete');

    // Active artwork ID rotated to a clean blank sheet immediately
    await page.waitForFunction(
      (oldId) => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() !== oldId,
      activeId
    );
    expect(await countNonPaperPixels(page)).toBe(0);

    // Undo Delete restores the deleted artwork back cleanly and preserves slot-0 "Now" pin
    await page.locator('#btn-undo-delete').click();
    await page.waitForFunction(
      (oldId) => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() === oldId,
      activeId
    );
    const firstCard = page.locator('.gallery-grid .gallery-card').first();
    await expect(firstCard).toHaveAttribute('data-artwork-id', activeId);
    await expect(firstCard).toHaveClass(/is-current/);
    await expect(firstCard.locator('.gallery-now-badge')).toHaveText('Now');
    await page.locator('#btn-close-gallery').click();
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(originalHash);
  });

  test('round-trips lineArtVisible=false and remapped artwork in JSON backup, and clears on 0-artwork backup', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForReady(page);
    const emptyBackupJson = serializeStudioBackup({
      preferences: createDefaultPreferences(),
      artworks: [],
      replays: [],
      stickers: [],
      patterns: [],
    });
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await page.evaluate(() => window.__STUDIO_DEBUG__?.loadColoringPage('animals-puppy'));
    await expect(page.locator('#btn-stay-inside')).toBeVisible();
    await drawOnCanvas(page, 0.35, 0.4, 0.65, 0.6);
    await page.locator('#btn-layers').click();
    await expect(page.locator('#btn-toggle-lineart')).toBeVisible();
    await page.locator('#btn-toggle-lineart').click();
    await page.locator('#btn-close-layers-popover').click();
    await waitForStoredCommands(page, 1);
    await waitForLayoutSettle(page);

    const hiddenInkHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    const backupJson = await page.evaluate(
      async () => (await window.__STUDIO_DEBUG__?.exportBackupJson()) ?? ''
    );

    // Mutate workspace completely, then import backup
    await clickNewBlankSheet(page);
    await drawOnCanvas(page, 0.2, 0.2, 0.8, 0.8);
    await waitForStoredCommands(page, 1);

    const imported = await page.evaluate(
      (json) => window.__STUDIO_DEBUG__?.importBackupJson(json),
      backupJson
    );
    expect(imported?.ok).toBe(true);
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? ''))
      .toBe(hiddenInkHash);

    // Importing a signed 0-artwork backup clears the active workspace back to blank
    const importedEmpty = await page.evaluate(
      (json) => window.__STUDIO_DEBUG__?.importBackupJson(json),
      emptyBackupJson
    );
    expect(importedEmpty?.ok).toBe(true);
    expect(importedEmpty?.artworks).toBe(0);
    await expect.poll(() => countNonPaperPixels(page)).toBe(0);
  });

  test('does not overwrite Sheet A thumbnail when switching to Blank sheet within 2.5s', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.clock.install();
    await waitForReady(page);
    await drawOnCanvas(page, 0.25, 0.25, 0.75, 0.75);
    await waitForStoredCommands(page, 1);
    const sheetAId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '');

    // Switch immediately (< 2.5s) to a Blank sheet and advance clock past 2500ms SNAPSHOT_DEBOUNCE_MS
    await clickNewBlankSheet(page);
    await page.clock.fastForward(2700);
    await waitForLayoutSettle(page);

    await openGallery(page);
    await expect(page.locator('#gallery-dialog[open]')).toBeVisible();
    const sheetABytes = await page.evaluate(async (id) => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return 0;
      const json = JSON.parse(await dbg.exportBackupJson()) as {
        artworks: Array<{ id: string; thumbnailB64: string }>;
      };
      const row = json.artworks.find((a) => a.id === id);
      return row?.thumbnailB64.length ?? 0;
    }, sheetAId);
    expect(sheetABytes).toBeGreaterThan(200);

    // Compare Sheet A thumb against a freshly exported blank-only thumb via canvas pixel variance
    const isNonUniformThumb = await page.evaluate(async (id) => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return false;
      const json = JSON.parse(await dbg.exportBackupJson()) as {
        artworks: Array<{ id: string; thumbnailB64: string }>;
      };
      const b64 = json.artworks.find((a) => a.id === id)?.thumbnailB64;
      if (!b64) return false;
      return new Promise<boolean>((resolve) => {
        const img = new Image();
        img.onerror = () => resolve(false);
        img.onload = () => {
          const c = document.createElement('canvas');
          c.width = img.width;
          c.height = img.height;
          const ctx = c.getContext('2d');
          if (!ctx) return resolve(false);
          ctx.drawImage(img, 0, 0);
          const d = ctx.getImageData(0, 0, c.width, c.height).data;
          let dark = 0;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i] < 220 && d[i + 1] < 220) dark += 1;
            else if (d[i] > 180 && d[i + 1] < 100) dark += 1;
          }
          resolve(dark > 10);
        };
        img.src = `data:image/jpeg;base64,${b64}`;
      });
    }, sheetAId);
    expect(isNonUniformThumb).toBe(true);
  });
});
