import { computeCrc32Hex } from '../../src/storage/backup-codec';
import {
  drawOnCanvasFrac as drawOnCanvas,
  openPatternMakerFromToolbar as openPatternModal,
  requireBox,
  selectSwatch,
  selectToolIfInactive,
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

const openGallery = (page: Page) => page.locator('#btn-sheets-ribbon').click();

test.describe('State-Sync Replay, Tier Isolation & Layer Regressions', () => {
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
      const s = document.getElementById('replay-scrubber') as HTMLInputElement | null;
      return Boolean(s && Number(s.max) >= 1 && Number(s.value) >= Number(s.max));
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
    await page.locator('#btn-close-replay').click();
  });

  test('hides Replay on legacy pre-v2 backups while preserving canvas and upgrading on Clear', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForReady(page);

    await drawOnCanvas(page, 0.3, 0.4, 0.7, 0.4);
    await waitForStoredCommands(page, 1);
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
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? ''))
      .toBe(drawnHash);

    // Canvas art stays intact, but Replay is hidden in toolbar and Gallery
    await expect(page.locator('#btn-top-replay')).toBeDisabled();
    await openGallery(page);
    await expect(page.locator('#gallery-dialog[open]')).toBeVisible();
    expect(await page.locator('.gallery-play-btn').count()).toBe(0);
    await page.locator('#btn-close-gallery').click();

    // Full-sheet Clear + new stroke upgrades the sheet to v2 and re-enables Replay
    await page.evaluate(() => window.__STUDIO_DEBUG__?.clearCanvasConfirmed());
    await waitForStoredCommands(page, 2);
    await drawOnCanvas(page, 0.3, 0.6, 0.7, 0.6);
    await expect(page.locator('#btn-top-replay')).toBeEnabled();
    await page.evaluate(() => window.__STUDIO_DEBUG__?.playMovieReplay(4));
    await expect(page.locator('#replay-dialog[open]')).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const s = document.getElementById('replay-scrubber') as HTMLInputElement | null;
          return s ? Number(s.max) : 0;
        })
      )
      .toBeGreaterThanOrEqual(1);
    await page.locator('#btn-close-replay').click();
  });

  test('enforces Studio->Play tier downgrade isolation across tools, size, patterns, lines, and Create layer badges', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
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
    const eyeBtn = page.locator('#layers-popover [data-layer-index="0"] .layer-eye-btn');
    await eyeBtn.click();
    await expect(eyeBtn).toHaveAttribute('aria-pressed', 'false');
    const undoBeforeDismiss = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? -1);

    const box = await requireBox(page);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await expect(page.locator('#layers-popover')).toBeHidden();
    const undoAfterDismiss = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? -1);
    expect(undoAfterDismiss).toBe(undoBeforeDismiss);

    await page.locator('#btn-layers').click();
    await expect(page.locator('#layers-popover [data-layer-index="0"] .layer-eye-btn')).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    await page.locator('#layers-popover [data-layer-index="0"] .layer-eye-btn').click();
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
    await page.setViewportSize({ width: 1920, height: 1080 });
    await waitForReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));

    // Activate Pattern Brush first, then open Pattern Maker from inline #btn-brush-pattern-maker
    await page.locator('#tool-rail .tool-btn[data-tool="pattern_brush"]').click();
    await expect(page.locator('#tool-rail .tool-btn[data-tool="pattern_brush"]')).toHaveClass(/active/);

    await openPatternModal(page);
    await page.locator('#pattern-studio-dialog[open]').waitFor({ state: 'visible' });

    const drawBox = await requireBox(page, '#pattern-draw-canvas');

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
    await waitForStoredCommands(page, 1);

    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await waitForLayoutSettle(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveLayerIndex())).toBe(2);
    await expect(page.locator('#layers-label')).toHaveText('L3/3');
    await page.locator('#btn-layers').click();
    await expect(page.locator('#layers-popover .layer-row')).toHaveCount(3);
    await page.locator('#btn-close-layers-popover').click();

    // Reload in Create -> L3 remains active & accessible, Vermilion stroke lands ON TOP of Mint L3
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);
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
    await waitForStoredCommands(page, 1);

    // Strip activeLayerIndex from active IDB artwork record to simulate legacy save (fail fast if missing)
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
            if (!rec) {
              tx.abort();
              db.close();
              reject(new Error(`Missing IDB artwork record for ${activeId}`));
              return;
            }
            delete rec.activeLayerIndex;
            store.put(rec);
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        };
      });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);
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
