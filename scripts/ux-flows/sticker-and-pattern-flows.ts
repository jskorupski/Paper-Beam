import { join } from 'node:path';
import { type Browser, type Page, saveActionFilmstrip, type ViewportPreset } from '../lib/agent-harness';
import { dragStroke, type FlowResult } from './types';

export async function runStickerMakerRoundtrip(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;
  const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

  // Open Sticker Studio (handles desktop mode pill & portrait phone mode popover)
  const desktopStickersBtn = page.locator('#btn-mode-stickers');
  if (await desktopStickersBtn.isVisible()) {
    await desktopStickersBtn.click();
  } else {
    await page.locator('#btn-mode-draw').click();
    await page.locator('#btn-mobile-mode-stickers').click();
  }
  await page.locator('#sticker-studio-dialog[open]').waitFor({ state: 'visible' });

  // Click first curated sticker card
  await page.locator('.sticker-card-btn').first().click();
  await page.waitForTimeout(60);
  const curatedPng = await page.screenshot({ type: 'png' });
  const countAfterCurated = await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount() ?? 0);

  // Reopen Sticker Studio and draw custom sparkle die-cut sticker
  if (await desktopStickersBtn.isVisible()) {
    await desktopStickersBtn.click();
  } else {
    await page.locator('#btn-mode-draw').click();
    await page.locator('#btn-mobile-mode-stickers').click();
  }
  await page.locator('#sticker-studio-dialog[open]').waitFor({ state: 'visible' });
  const drawBox = await page.locator('#sticker-draw-canvas').boundingBox();
  if (!drawBox) throw new Error('Missing #sticker-draw-canvas boundingBox');

  await dragStroke(
    page,
    drawBox.x + drawBox.width * 0.28,
    drawBox.y + drawBox.height * 0.32,
    drawBox.x + drawBox.width * 0.72,
    drawBox.y + drawBox.height * 0.68,
    10
  );
  await dragStroke(
    page,
    drawBox.x + drawBox.width * 0.72,
    drawBox.y + drawBox.height * 0.32,
    drawBox.x + drawBox.width * 0.28,
    drawBox.y + drawBox.height * 0.68,
    10
  );
  await page.locator('[data-sticker-finish="sparkle"]').click();
  const makerOpenPng = await page.screenshot({ type: 'png' });

  await page.locator('#btn-sticker-commit').click();
  await page.waitForTimeout(60);

  const afterCommit = await page.evaluate(() => ({
    count: window.__STUDIO_DEBUG__?.getStickerCount() ?? 0,
    hash: window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '',
  }));
  const placedBothPng = await page.screenshot({ type: 'png' });

  // Verify Undo removes custom sticker -> 1 left -> Undo again -> blank
  await page.locator('#btn-undo').click();
  await page.locator('#btn-undo').click();
  await page.waitForTimeout(40);
  const afterUndoHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const afterUndoCount = await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount() ?? 0);

  const filmstrip = await saveActionFilmstrip(
    browser,
    [
      { label: 'Curated Sticker Placed', png: curatedPng },
      { label: 'Custom Sparkle Maker', png: makerOpenPng },
      { label: 'Curated + Custom Vinyl', png: placedBothPng },
    ],
    join(outDir, `filmstrip-sticker-${preset.name}.jpg`)
  );

  const passed =
    countAfterCurated === 1 &&
    afterCommit.count === 2 &&
    afterCommit.hash !== blankHash &&
    afterUndoCount === 0 &&
    afterUndoHash === blankHash;

  return {
    flow: 'sticker-maker-roundtrip',
    viewport: preset.name,
    passed,
    details: `c1=${countAfterCurated}, c2=${afterCommit.count}, undoC=${afterUndoCount}, undoExact=${afterUndoHash === blankHash}`,
    filmstripPath: filmstrip.path,
    filmstripBytes: filmstrip.bytes,
  };
}

export async function runPatternMakerWrapAndFill(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;

  await page.evaluate(() => {
    window.__STUDIO_DEBUG__?.setTier('create');
  });
  await page.locator('#app-shell[data-tier="create"]').waitFor({ state: 'attached' });
  const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

  const desktopPatBtn = page.locator('#btn-mode-pattern');
  if (await desktopPatBtn.isVisible()) {
    await desktopPatBtn.click();
  } else {
    await page.locator('#btn-mode-draw').click();
    await page.locator('#btn-mobile-mode-pattern').click();
  }
  await page.locator('#pattern-studio-dialog[open]').waitFor({ state: 'visible' });

  await page.locator('[data-pattern-tiling="brick"]').click();
  const patBox = await page.locator('#pattern-draw-canvas').boundingBox();
  if (!patBox) throw new Error('Missing #pattern-draw-canvas boundingBox');

  // Draw near left/top seam edge so periodic wrapping shows across 2x2 preview
  await dragStroke(
    page,
    patBox.x + 8,
    patBox.y + patBox.height * 0.25,
    patBox.x + patBox.width * 0.48,
    patBox.y + patBox.height * 0.72,
    8
  );
  const makerPng = await page.screenshot({ type: 'png' });

  await page.locator('#btn-pattern-commit').click();
  await page.waitForTimeout(50);

  const canvasBox = await page.locator('#studio-canvas').boundingBox();
  if (!canvasBox) throw new Error('Missing #studio-canvas boundingBox');
  await page.mouse.click(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.5);
  await page.waitForTimeout(60);

  const afterFillHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const filledPng = await page.screenshot({ type: 'png' });

  await page.locator('#btn-undo').click();
  await page.waitForTimeout(40);
  const afterUndoHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const undoPng = await page.screenshot({ type: 'png' });

  const filmstrip = await saveActionFilmstrip(
    browser,
    [
      { label: 'Brick Pattern + 2x2 Wrap', png: makerPng },
      { label: 'Pattern Fill on Paper', png: filledPng },
      { label: 'After Undo', png: undoPng },
    ],
    join(outDir, `filmstrip-pattern-${preset.name}.jpg`)
  );

  const passed = afterFillHash !== blankHash && afterUndoHash === blankHash;

  return {
    flow: 'pattern-maker-wrap-and-fill',
    viewport: preset.name,
    passed,
    details: `filled=${afterFillHash !== blankHash}, undoExact=${afterUndoHash === blankHash}`,
    filmstripPath: filmstrip.path,
    filmstripBytes: filmstrip.bytes,
  };
}
