import { expect, type Page, test } from '@playwright/test';
import { computeCrc32Hex, serializeStudioBackup } from '../../src/storage/backup-codec';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import { selectSwatch, selectToolIfInactive, waitForLayoutSettle } from './helpers/studio-e2e-helpers';

async function waitForReady(page: Page): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#app-shell[data-restored="true"]');
  await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  );
}

async function openStickersDrawer(page: Page): Promise<void> {
  for (const id of ['#btn-compact-stickers', '#btn-tablet-stickers']) {
    const tab = page.locator(id);
    if (await tab.isVisible()) {
      await tab.click();
      return;
    }
  }
  await page.locator('#btn-dock-addons').click();
  await page.locator('#btn-mode-stickers').click();
}

async function openPatternModal(page: Page): Promise<void> {
  const activeBrush = page.locator('#btn-active-brush');
  if (await activeBrush.isVisible()) {
    await activeBrush.click();
    if (!(await page.locator('#btn-brush-pattern-maker').isVisible())) {
      await page.locator('#brush-picker-grid .tool-btn[data-tool="bucket"]').click();
    }
  } else {
    const patBtn = page.locator('#tool-rail .tool-btn[data-tool="pattern_brush"]');
    const isPatternActive = (await patBtn.getAttribute('aria-pressed')) === 'true';
    const targetBtn = isPatternActive ? patBtn : page.locator('#tool-rail .tool-btn[data-tool="bucket"]');
    await targetBtn.click();
    if (!(await page.locator('#btn-brush-pattern-maker').isVisible())) {
      await targetBtn.click();
    }
  }
  await page.locator('#btn-brush-pattern-maker').waitFor({ state: 'visible' });
  await page.locator('#btn-brush-pattern-maker').click();
}

async function openGallery(page: Page): Promise<void> {
  await page.locator('#btn-sheets-ribbon').click();
}

async function clickNewBlankSheet(page: Page): Promise<void> {
  await page.locator('#btn-quick-new-sheet').click();
  await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
  await page.locator('[data-sheet-choice="blank"]').click();
  await expect(page.locator('#coloring-picker-dialog[open]')).not.toBeVisible();
}

async function drawOnCanvas(page: Page, x0f: number, y0f: number, x1f: number, y1f: number): Promise<void> {
  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas boundingBox');
  await page.mouse.move(box.x + box.width * x0f, box.y + box.height * y0f);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * x1f, box.y + box.height * y1f, { steps: 6 });
  await page.mouse.up();
}

async function countNonPaperPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    if (!dbg) return 0;
    const { width, height } = dbg.getDimensions();
    let hits = 0;
    for (let y = 0.2; y <= 0.8; y += 0.025) {
      for (let x = 0.2; x <= 0.8; x += 0.025) {
        const px = dbg.readCanvasPixel(Math.round(width * x), Math.round(height * y));
        if (px[0] < 235 || px[1] < 235 || px[2] < 225) hits += 1;
      }
    }
    return hits;
  });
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
    const patBox = await page.locator('#pattern-draw-canvas').boundingBox();
    expect(patBox).not.toBeNull();
    if (patBox) {
      await page.mouse.move(patBox.x + patBox.width * 0.25, patBox.y + patBox.height * 0.25);
      await page.mouse.down();
      await page.mouse.move(patBox.x + patBox.width * 0.75, patBox.y + patBox.height * 0.75, { steps: 6 });
      await page.mouse.up();
    }
    await page.locator('#btn-pattern-commit').click();
    await expect(page.locator('#pattern-studio-dialog[open]')).not.toBeVisible();

    const patId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActivePatternId() ?? null);
    expect(patId?.startsWith('pat-custom-')).toBe(true);
    await drawOnCanvas(page, 0.25, 0.3, 0.45, 0.45);
    await page.waitForTimeout(80);

    // Create and commit a custom sticker (stk-custom-*)
    await openStickersDrawer(page);
    await expect(page.locator('#sticker-studio-drawer')).toBeVisible();
    await page.locator('#btn-sticker-tab-own').click();
    const stkBox = await page.locator('#sticker-draw-canvas').boundingBox();
    expect(stkBox).not.toBeNull();
    if (stkBox) {
      await page.mouse.move(stkBox.x + stkBox.width * 0.3, stkBox.y + stkBox.height * 0.3);
      await page.mouse.down();
      await page.mouse.move(stkBox.x + stkBox.width * 0.7, stkBox.y + stkBox.height * 0.7, { steps: 6 });
      await page.mouse.up();
    }
    await page.locator('#btn-sticker-commit').click();
    await page.locator('#btn-close-sticker-studio').click();
    // Undo + Redo deselects the active sticker handle overlay without altering artwork pixels
    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.triggerUndo();
      window.__STUDIO_DEBUG__?.triggerRedo();
    });
    await page.waitForTimeout(220);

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
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
    const afterBootHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(afterBootHash).toBe(beforeHash);

    // Play Movie Replay -> end frame must render non-blank custom assets cleanly
    await page.evaluate(() => window.__STUDIO_DEBUG__?.playMovieReplay(4));
    await expect(page.locator('#replay-dialog[open]')).toBeVisible();
    await page.waitForFunction(() => {
      const scrubber = document.querySelector(
        '#replay-dialog input[type="range"]'
      ) as HTMLInputElement | null;
      return Boolean(scrubber && Number(scrubber.value) >= Number(scrubber.max));
    });
    const replayNonWhite = await page.evaluate(() => {
      const c = document.getElementById('replay-canvas') as HTMLCanvasElement | null;
      const ctx = c?.getContext('2d');
      if (!c || !ctx || c.width === 0) return 0;
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let ink = 0;
      for (let i = 0; i < data.length; i += 4 * 17) {
        if (data[i] < 220 || data[i + 1] < 215 || data[i + 2] < 200) ink += 1;
      }
      return ink;
    });
    expect(replayNonWhite).toBeGreaterThan(20);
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
    await page.waitForTimeout(120);
    // After swapping L0 (cobalt) above L1 (vermilion), center pixel must be blue-dominant
    await page.setViewportSize({ width: 412, height: 915 });
    await page.waitForTimeout(250);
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
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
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
    await page.waitForTimeout(100);
    const hashBeforeDowngrade = await page.evaluate(
      () => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? ''
    );

    // Downgrade to Play tier and draw on Layer 0 -> Layer 1 must remain intact in IDB after reload
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('play'));
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getLayerCount() ?? 0)).toBeGreaterThanOrEqual(
      2
    );
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(
      hashBeforeDowngrade
    );

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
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
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount() ?? 0)).toBe(3);

    // Rotate viewport -> Undo -> cursor must drop to 2 and stay 2 after reload
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(260);
    await page.locator('#btn-undo').click();
    await page.waitForTimeout(220);

    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? -1)).toBe(2);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount() ?? -1)).toBe(2);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount() ?? -1)).toBe(2);
  });

  test('rotates active canvas to clean sheet on deleting active artwork and restores via Undo', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForReady(page);
    await drawOnCanvas(page, 0.3, 0.3, 0.7, 0.7);
    await page.waitForTimeout(150);
    const activeId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '');
    const originalHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

    await openGallery(page);
    await expect(page.locator('#gallery-dialog[open]')).toBeVisible();
    const delBtn = page.locator(`.gallery-card[data-artwork-id="${activeId}"] .gallery-delete-btn`);
    await delBtn.waitFor({ state: 'visible' });
    const box = await delBtn.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
      await page.mouse.down();
      await page.waitForTimeout(1750);
      await page.mouse.up();
    }

    await expect(page.locator('#btn-undo-delete')).toBeVisible();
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
    await page.waitForTimeout(180);

    const hiddenInkHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    const backupJson = await page.evaluate(
      async () => (await window.__STUDIO_DEBUG__?.exportBackupJson()) ?? ''
    );

    // Mutate workspace completely, then import backup
    await clickNewBlankSheet(page);
    await drawOnCanvas(page, 0.2, 0.2, 0.8, 0.8);
    await page.waitForTimeout(120);

    const imported = await page.evaluate(
      (json) => window.__STUDIO_DEBUG__?.importBackupJson(json),
      backupJson
    );
    expect(imported?.ok).toBe(true);
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(
      hiddenInkHash
    );

    // Importing a signed 0-artwork backup clears the active workspace back to blank
    const importedEmpty = await page.evaluate(
      (json) => window.__STUDIO_DEBUG__?.importBackupJson(json),
      emptyBackupJson
    );
    expect(importedEmpty?.ok).toBe(true);
    expect(importedEmpty?.artworks).toBe(0);
    await page.waitForTimeout(180);
    expect(await countNonPaperPixels(page)).toBe(0);
  });

  test('does not overwrite Sheet A thumbnail when switching to Blank sheet within 2.5s', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForReady(page);
    await drawOnCanvas(page, 0.25, 0.25, 0.75, 0.75);
    await page.waitForTimeout(80);
    const sheetAId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '');

    // Switch immediately (< 2.5s) to a Blank sheet and wait 2.7s for any stray snapshot timer
    await clickNewBlankSheet(page);
    await page.waitForTimeout(2700);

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

  test('trims Movie Replay on full-sheet Clear while keeping Undo rescue before reload', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForReady(page);

    // Draw Stroke A near top -> Replay enabled
    await drawOnCanvas(page, 0.25, 0.25, 0.75, 0.25);
    await expect(page.locator('#btn-top-replay')).toBeEnabled();

    // Clear canvas -> Replay disables immediately; Undo brings Stroke A & Replay back
    await page.evaluate(() => window.__STUDIO_DEBUG__?.clearCanvasConfirmed());
    await expect(page.locator('#btn-top-replay')).toBeDisabled();

    await page.evaluate(() => window.__STUDIO_DEBUG__?.triggerUndo());
    await expect(page.locator('#btn-top-replay')).toBeEnabled();

    // Redo Clear, then draw Stroke B near bottom -> Replay plays only Stroke B (top stays paper-clean)
    await page.evaluate(() => window.__STUDIO_DEBUG__?.triggerRedo());
    await expect(page.locator('#btn-top-replay')).toBeDisabled();
    await drawOnCanvas(page, 0.25, 0.75, 0.75, 0.75);
    await expect(page.locator('#btn-top-replay')).toBeEnabled();

    await page.evaluate(() => window.__STUDIO_DEBUG__?.playMovieReplay(4));
    await expect(page.locator('#replay-dialog[open]')).toBeVisible();
    await page.waitForFunction(() => {
      const s = document.querySelector('#replay-dialog input[type="range"]') as HTMLInputElement | null;
      return Boolean(s && Number(s.max) > 0 && Number(s.value) >= Number(s.max));
    });

    const bandInk = await page.evaluate(() => {
      const c = document.getElementById('replay-canvas') as HTMLCanvasElement | null;
      const ctx = c?.getContext('2d');
      if (!c || !ctx) return { topInk: -1, bottomInk: 0 };
      const countBand = (yf: number) => {
        const y = Math.round(c.height * yf);
        const row = ctx.getImageData(0, y, c.width, 1).data;
        let hits = 0;
        for (let i = 0; i < row.length; i += 4) {
          if (row[i] < 225 || row[i + 1] < 215 || row[i + 2] < 200) hits += 1;
        }
        return hits;
      };
      return { topInk: countBand(0.25), bottomInk: countBand(0.75) };
    });
    expect(bandInk.topInk).toBe(0);
    expect(bandInk.bottomInk).toBeGreaterThan(20);
  });

  test('hides Replay on legacy pre-v2 backups while preserving canvas and upgrading on Clear', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForReady(page);

    await drawOnCanvas(page, 0.3, 0.4, 0.7, 0.4);
    await page.waitForTimeout(150);
    const drawnHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    const rawBackup = await page.evaluate(
      async () => (await window.__STUDIO_DEBUG__?.exportBackupJson()) ?? ''
    );
    const obj = JSON.parse(rawBackup) as {
      exportedAt: number;
      preferences: unknown;
      artworks: Array<Record<string, unknown>>;
      replays: unknown[];
      stickers: unknown[];
      patterns: unknown[];
    };
    delete obj.artworks[0].replayVersion;
    const legacyBackup = JSON.stringify({
      schemaVersion: 1,
      exportedAt: obj.exportedAt,
      crc32: computeCrc32Hex(
        JSON.stringify({
          schemaVersion: 1,
          exportedAt: obj.exportedAt,
          preferences: obj.preferences,
          artworks: obj.artworks,
          replays: obj.replays,
          stickers: obj.stickers,
          patterns: obj.patterns,
        })
      ),
      preferences: obj.preferences,
      artworks: obj.artworks,
      replays: obj.replays,
      stickers: obj.stickers,
      patterns: obj.patterns,
    });

    const imported = await page.evaluate(
      (json) => window.__STUDIO_DEBUG__?.importBackupJson(json),
      legacyBackup
    );
    expect(imported?.ok).toBe(true);
    await page.waitForTimeout(180);

    // Canvas art stays intact, but Replay is hidden in toolbar and Gallery
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(drawnHash);
    await expect(page.locator('#btn-top-replay')).toBeDisabled();
    await openGallery(page);
    await expect(page.locator('#gallery-dialog[open]')).toBeVisible();
    expect(await page.locator('.gallery-play-btn').count()).toBe(0);
    await page.locator('#btn-close-gallery').click();

    // Full-sheet Clear + new stroke upgrades the sheet to v2 and re-enables Replay
    await page.evaluate(() => window.__STUDIO_DEBUG__?.clearCanvasConfirmed());
    await page.waitForTimeout(120);
    await drawOnCanvas(page, 0.3, 0.6, 0.7, 0.6);
    await expect(page.locator('#btn-top-replay')).toBeEnabled();
    await page.evaluate(() => window.__STUDIO_DEBUG__?.playMovieReplay(4));
    await expect(page.locator('#replay-dialog[open]')).toBeVisible();
  });

  test('enforces Studio->Play tier downgrade isolation across tools, size, patterns, lines, and Create layer badges', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await waitForReady(page);

    // Enter Studio, load coloring page, hide Lines, pick fineliner + 96px size + Rainbow Swirl + Pattern Fill
    await page.evaluate(async () => {
      window.__STUDIO_DEBUG__?.setTier('studio');
      await window.__STUDIO_DEBUG__?.loadColoringPage('animals-puppy');
    });
    await page.locator('#btn-tablet-ink-lines').click();
    await expect(page.locator('#btn-tablet-ink-lines')).toHaveAttribute('aria-pressed', 'false');

    await page.locator('#tool-rail .tool-btn[data-tool="fineliner"]').click();
    await page.locator('#btn-rail-brush-size').click();
    await page.locator('#tier-brush-controls input[aria-label="Brush Size"]').fill('96');
    await page.locator('#tier-brush-controls input[aria-label="Brush Size"]').dispatchEvent('input');
    await page.locator('#btn-close-brush-popover').click();
    await page.locator('#crayon-rack [data-swatch-id="rainbow-swirl"]').click();

    // Downgrade to Play directly from Rainbow Swirl (previousDrawingTool was fineliner): red swatch must activate crayon, not fineliner
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('play'));
    await expect(page.locator('#rail-size-label')).not.toHaveText(/XL/i);
    await page.locator('#crayon-rack .swatch-btn[data-swatch-id="vermilion"]').click();
    const afterPlayState = await page.evaluate(() => ({
      activeTool: document.querySelector('#tool-rail .tool-btn.active')?.getAttribute('data-tool') ?? '',
      finelinerActive: document
        .querySelector('#tool-rail .tool-btn[data-tool="fineliner"]')
        ?.classList.contains('active'),
      linesPressed: document.getElementById('btn-tablet-ink-lines')?.getAttribute('aria-pressed'),
    }));
    expect(afterPlayState.activeTool).toBe('crayon');
    expect(afterPlayState.finelinerActive).toBe(false);
    expect(afterPlayState.linesPressed).toBe('true');

    // Studio -> Create clamps layer badge to /2 (never /3), and Create Pattern Fill clears on downgrade to Play
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await expect(page.locator('#layers-label')).toHaveText(/^L[12]\/2$/);

    await openPatternModal(page);
    await page.locator('#pattern-studio-dialog[open]').waitFor({ state: 'visible' });
    await page.locator('[data-pattern-bg="sky"]').click();
    await page.locator('#btn-pattern-commit').click();
    await expect(page.locator('#tool-rail .tool-btn[data-tool="bucket"]')).toHaveClass(/pattern-active/);

    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('play'));
    await expect(page.locator('#tool-rail .tool-btn[data-tool="bucket"]')).not.toHaveClass(/pattern-active/);
  });

  test('dismissing Layers or Brush popover on canvas preserves hidden layers and paints zero stray marks', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await waitForReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));

    // Hide Layer 1 in #layers-popover -> tap canvas to dismiss -> Layer 1 stays hidden & Undo depth unchanged
    await page.locator('#btn-layers').click();
    await expect(page.locator('#layers-popover')).toBeVisible();
    const eyeBtn = page.locator('#layers-popover .layer-eye-btn').first();
    await eyeBtn.click();
    await expect(eyeBtn).toHaveAttribute('aria-pressed', 'false');
    const undoBeforeDismiss = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? -1);

    const box = await page.locator('#studio-canvas').boundingBox();
    expect(box).not.toBeNull();
    if (!box) return;
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await expect(page.locator('#layers-popover')).toBeHidden();
    const undoAfterDismiss = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? -1);
    expect(undoAfterDismiss).toBe(undoBeforeDismiss);

    await page.locator('#btn-layers').click();
    await expect(page.locator('#layers-popover .layer-eye-btn').first()).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    await page.locator('#layers-popover .layer-eye-btn').first().click();
    await page.locator('#btn-layers').click();

    // Open #brush-popover -> tap canvas to dismiss -> zero stray mark painted
    const hashBeforeBrushDismiss = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash());
    await page.locator('#btn-rail-brush-size').click();
    await expect(page.locator('#brush-popover')).toBeVisible();
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await expect(page.locator('#brush-popover')).toBeHidden();
    const hashAfterBrushDismiss = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash());
    expect(hashAfterBrushDismiss).toBe(hashBeforeBrushDismiss);
  });

  test('Pattern Maker handles drag-out release without phantom hover and preserves Pattern Brush on commit', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await waitForReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));

    // Activate Pattern Brush first, then open Pattern Maker from inline #btn-brush-pattern-maker
    await page.locator('#tool-rail .tool-btn[data-tool="pattern_brush"]').click();
    await expect(page.locator('#tool-rail .tool-btn[data-tool="pattern_brush"]')).toHaveClass(/active/);

    await openPatternModal(page);
    await page.locator('#pattern-studio-dialog[open]').waitFor({ state: 'visible' });

    const drawBox = await page.locator('#pattern-draw-canvas').boundingBox();
    expect(drawBox).not.toBeNull();
    if (!drawBox) return;

    // Draw inside tile, release outside tile border, then hover back over tile with buttons=0
    await page.mouse.move(drawBox.x + 40, drawBox.y + 40);
    await page.mouse.down();
    await page.mouse.move(drawBox.x + 140, drawBox.y + 120, { steps: 4 });
    await page.mouse.move(drawBox.x + drawBox.width + 40, drawBox.y + drawBox.height + 40);
    await page.mouse.up();

    const dataAfterRelease = await page.evaluate(() => {
      const c = document.getElementById('pattern-draw-canvas') as HTMLCanvasElement | null;
      return c ? c.toDataURL() : '';
    });
    await page.mouse.move(drawBox.x + 200, drawBox.y + 50, { steps: 4 });
    const dataAfterHover = await page.evaluate(() => {
      const c = document.getElementById('pattern-draw-canvas') as HTMLCanvasElement | null;
      return c ? c.toDataURL() : '';
    });
    expect(dataAfterHover).toBe(dataAfterRelease);

    // Committing while pattern_brush is active MUST keep pattern_brush active!
    await page.locator('#btn-pattern-commit').click();
    await expect(page.locator('#pattern-studio-dialog')).not.toHaveAttribute('open');
    await expect(page.locator('#tool-rail .tool-btn[data-tool="pattern_brush"]')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.locator('#tool-rail .tool-btn[data-tool="bucket"]')).toHaveAttribute(
      'aria-pressed',
      'false'
    );

    // Committing while Crayon is active MUST still default to bucket (Fill)
    await page.locator('#tool-rail .tool-btn[data-tool="crayon"]').click();
    await openPatternModal(page);
    await page.locator('#pattern-studio-dialog[open]').waitFor({ state: 'visible' });
    await page.locator('[data-pattern-bg="mint"]').click();
    await page.locator('#btn-pattern-commit').click();
    await expect(page.locator('#tool-rail .tool-btn[data-tool="bucket"]')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  test('BUG-A1: Studio 3-layer artwork with painted L3 stays accessible and paints ON TOP in Create and after reload', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForReady(page);

    // Fresh Create sheet still exposes strictly 2 layers (L1/2, L2/2)
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await expect(page.locator('#layers-label')).toHaveText('L1/2');
    await page.locator('#btn-layers').click();
    await expect(page.locator('#layers-popover .layer-row')).toHaveCount(2);
    await page.locator('#btn-close-layers-popover').click();

    // Paint Layer 3 Mint Green in Studio, then switch to Create
    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.setTier('studio');
      window.__STUDIO_DEBUG__?.setActiveLayer(2);
    });
    await selectToolIfInactive(page, 'bucket');
    await selectSwatch(page, 'mint');
    await drawOnCanvas(page, 0.45, 0.45, 0.55, 0.55);
    await page.waitForTimeout(350);

    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await waitForLayoutSettle(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveLayerIndex())).toBe(2);
    await expect(page.locator('#layers-label')).toHaveText('L3/3');
    await page.locator('#btn-layers').click();
    await expect(page.locator('#layers-popover .layer-row')).toHaveCount(3);
    await page.locator('#btn-close-layers-popover').click();

    // Reload in Create -> L3 remains active & accessible, Vermilion stroke lands ON TOP of Mint L3
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
    await waitForLayoutSettle(page);

    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getTier())).toBe('create');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveLayerIndex())).toBe(2);
    await expect(page.locator('#layers-label')).toHaveText('L3/3');

    await selectToolIfInactive(page, 'crayon');
    await selectSwatch(page, 'vermilion');
    await drawOnCanvas(page, 0.3, 0.5, 0.7, 0.5);
    await waitForLayoutSettle(page);

    const centerPx = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return [0, 0, 0, 0];
      const { width, height } = dbg.getDimensions();
      return dbg.readCanvasPixel(Math.round(width * 0.5), Math.round(height * 0.5));
    });
    expect(centerPx[0], 'Vermilion red channel on top of Mint L3').toBeGreaterThan(170);
    expect(centerPx[1], 'Vermilion green channel suppressed on top of Mint L3').toBeLessThan(120);
  });

  test('BUG-A2: legacy IDB artwork missing activeLayerIndex restores to topmost populated layer and paints ON TOP', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForReady(page);
    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.setTier('create');
      window.__STUDIO_DEBUG__?.setActiveLayer(1);
    });
    await selectToolIfInactive(page, 'bucket');
    await selectSwatch(page, 'mint');
    await drawOnCanvas(page, 0.45, 0.45, 0.55, 0.55);
    await page.waitForTimeout(350);

    // Strip activeLayerIndex from active IDB artwork record to simulate legacy save
    await page.evaluate(async () => {
      const activeId = window.__STUDIO_DEBUG__?.getActiveArtworkId?.();
      if (!activeId) throw new Error('Missing activeId');
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('DrawingStudioDB');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('artworks', 'readwrite');
          const store = tx.objectStore('artworks');
          const getReq = store.get(activeId);
          getReq.onsuccess = () => {
            const rec = getReq.result as Record<string, unknown> | undefined;
            if (rec) {
              delete rec.activeLayerIndex;
              store.put(rec);
            }
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
    await waitForLayoutSettle(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveLayerIndex())).toBe(1);
    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'vermilion');
    await drawOnCanvas(page, 0.3, 0.5, 0.7, 0.5);
    await waitForLayoutSettle(page);
    const centerPx = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return [0, 0, 0, 0];
      const { width, height } = dbg.getDimensions();
      return dbg.readCanvasPixel(Math.round(width * 0.5), Math.round(height * 0.5));
    });
    expect(centerPx[0], 'Vermilion marker red channel on top of Mint L2').toBeGreaterThan(170);
    expect(centerPx[1], 'Vermilion marker green channel suppressed on top of Mint L2').toBeLessThan(120);
  });
});
