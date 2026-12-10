import { expect, type Page, test } from '@playwright/test';

async function waitForStudioReady(page: Page): Promise<string[]> {
  const externalRequests: string[] = [];
  page.on('request', (req) => {
    const urlStr = req.url();
    if (
      (urlStr.startsWith('http://') || urlStr.startsWith('https://')) &&
      !urlStr.startsWith('http://127.0.0.1')
    ) {
      externalRequests.push(urlStr);
    }
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#app-shell[data-restored="true"]');
  await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
  return externalRequests;
}

async function waitForLayoutSettle(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  );
}

async function dragStroke(
  page: Page,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  steps = 8
): Promise<void> {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps });
  await page.mouse.up();
}

async function holdLocator(page: Page, selector: string, durationMs: number): Promise<void> {
  const loc = page.locator(selector).first();
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  if (!box) throw new Error(`Missing boundingBox for ${selector}`);
  const cx = box.x + box.width * 0.5;
  const cy = box.y + box.height * 0.5;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.waitForTimeout(durationMs);
  await page.mouse.up();
}

async function selectToolIfInactive(page: Page, toolId: string): Promise<void> {
  const railBtn = page.locator(`#tool-rail .tool-btn[data-tool="${toolId}"]`).first();
  if ((await railBtn.isVisible()) && (await railBtn.getAttribute('aria-pressed')) === 'true') return;
  if (await railBtn.isVisible()) {
    await railBtn.click();
    return;
  }
  const brushBtn = page.locator(`#brush-picker-grid .tool-btn[data-tool="${toolId}"]`).first();
  if (!(await brushBtn.isVisible())) {
    await page.locator('#btn-active-brush').click();
  }
  await brushBtn.waitFor({ state: 'visible' });
  await brushBtn.click();
  if (await page.locator('#brush-popover').isVisible()) {
    await page.locator('#btn-close-brush-popover').click();
  }
}

async function selectSwatch(page: Page, swatchId: string): Promise<void> {
  const swatch = page.locator(`[data-swatch-id="${swatchId}"]`).first();
  if (!(await swatch.isVisible())) {
    const pot = page.locator('#btn-color-pot');
    if (await pot.isVisible()) await pot.click();
  }
  await swatch.waitFor({ state: 'visible' });
  await swatch.click();
}

async function openBoxControl(page: Page, selector: string): Promise<void> {
  if (selector === '#btn-symmetry') {
    const mirrorBtn = (await page.locator('#btn-dock-mirror').isVisible())
      ? page.locator('#btn-dock-mirror')
      : page.locator('#btn-tablet-mirror');
    await mirrorBtn.waitFor({ state: 'visible' });
    await mirrorBtn.click();
    return;
  }
  if (selector === '#btn-shapes' && (await page.locator('#btn-tablet-shapes').isVisible())) {
    await page.locator('#btn-tablet-shapes').click();
    return;
  }
  if (selector === '#btn-drawing-to-coloring' && (await page.locator('#btn-tablet-outline').isVisible())) {
    await page.locator('#btn-tablet-outline').click();
    return;
  }
  const target = page.locator(selector).first();
  if (!(await target.isVisible())) {
    await page.locator('#btn-dock-addons').click();
  }
  await target.waitFor({ state: 'visible' });
  await target.click();
}

async function openDeskMenuTrigger(page: Page, selector: string): Promise<string> {
  if (await page.locator(selector).first().isVisible()) return selector;
  if (selector === '#btn-gallery') {
    if (await page.locator('#btn-desk-gallery').isVisible()) return '#btn-desk-gallery';
    const sheetsBtn = page.locator('#btn-sheets-ribbon').first();
    if (await sheetsBtn.isVisible()) {
      await sheetsBtn.click();
      await page.locator('#sheets-ribbon-popover:not([hidden])').waitFor({ state: 'visible' });
      if (await page.locator(selector).first().isVisible()) return selector;
    }
  }
  if (await page.locator('#btn-desk-menu').isVisible()) {
    await page.locator('#btn-desk-menu').click();
  }
  if (selector === '#btn-gallery' && (await page.locator('#btn-desk-gallery').isVisible())) {
    return '#btn-desk-gallery';
  }
  await page.locator(selector).first().waitFor({ state: 'visible' });
  return selector;
}

async function openCreativeMode(page: Page, tabSelector: string): Promise<void> {
  if (tabSelector === '#btn-mode-stickers' && (await page.locator('#btn-tablet-stickers').isVisible())) {
    await page.locator('#btn-tablet-stickers').click();
    return;
  }
  if (tabSelector === '#btn-mode-fold' && (await page.locator('#btn-tablet-cutout').isVisible())) {
    await page.locator('#btn-tablet-cutout').click();
    return;
  }
  if (tabSelector === '#btn-mode-pattern' && (await page.locator('#btn-tablet-pattern').isVisible())) {
    await page.locator('#btn-tablet-pattern').click();
    return;
  }
  const btn = page.locator(tabSelector).first();
  if (!(await btn.isVisible())) {
    await page.locator('#btn-dock-addons').click();
  }
  await btn.waitFor({ state: 'visible' });
  await btn.click();
}

test.describe('PaperBeam Studio Core Flows', () => {
  test('freehand crayon/watercolor strokes, undo/redo, visual clear confirm, and 1-tap undo rescue', async ({
    page,
  }) => {
    const externalRequests = await waitForStudioReady(page);
    const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

    const canvasBox = await page.locator('#studio-canvas').boundingBox();
    expect(canvasBox).not.toBeNull();
    if (!canvasBox) return;

    await selectToolIfInactive(page, 'crayon');
    await selectSwatch(page, 'vermilion');
    await dragStroke(
      page,
      canvasBox.x + canvasBox.width * 0.2,
      canvasBox.y + canvasBox.height * 0.3,
      canvasBox.x + canvasBox.width * 0.72,
      canvasBox.y + canvasBox.height * 0.36
    );
    const afterFirstStrokeHash = await page.evaluate(
      () => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? ''
    );
    expect(afterFirstStrokeHash).not.toBe(blankHash);

    await selectToolIfInactive(page, 'watercolor');
    await selectSwatch(page, 'mint');
    await dragStroke(
      page,
      canvasBox.x + canvasBox.width * 0.22,
      canvasBox.y + canvasBox.height * 0.62,
      canvasBox.x + canvasBox.width * 0.75,
      canvasBox.y + canvasBox.height * 0.68
    );

    const afterBothStrokesHash = await page.evaluate(
      () => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? ''
    );
    const undoDepthAfterDraw = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
    expect(afterBothStrokesHash).not.toBe(afterFirstStrokeHash);
    expect(undoDepthAfterDraw).toBeGreaterThanOrEqual(2);

    await page.locator('#btn-undo').click();
    await expect(page.locator('#btn-redo')).toBeVisible();
    const afterOneUndoHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(afterOneUndoHash).toBe(afterFirstStrokeHash);

    await page.locator('#btn-undo').click();
    const afterTwoUndosHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(afterTwoUndosHash).toBe(blankHash);

    await page.locator('#btn-redo').click();
    await page.locator('#btn-redo').click();
    const afterRedosHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(afterRedosHash).toBe(afterBothStrokesHash);

    await page.locator('#btn-clear-trigger').click();
    await expect(page.locator('#confirm-clear-dialog[open]')).toBeVisible();
    await page.locator('#btn-confirm-clear-yes').click();

    const clearedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(clearedHash).toBe(blankHash);

    await page.locator('#btn-undo').click();
    const rescuedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(rescuedHash).toBe(afterBothStrokesHash);
    expect(externalRequests).toEqual([]);
  });

  test('smart coloring No Spill locks first region and Magic Bucket always obeys lines cleanly', async ({
    page,
  }) => {
    const externalRequests = await waitForStudioReady(page);

    await openCreativeMode(page, '#btn-quick-new-sheet');
    await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
    await expect(page.locator('[data-sheet-choice="blank"]')).toBeVisible();
    await expect(page.locator('[data-sheet-choice="random"]')).toBeVisible();
    expect(await page.locator('#coloring-pages-grid .coloring-card-btn[data-page-id]').count()).toBe(36);
    await page.locator('[data-page-id="animals-puppy"]').click();
    await expect(page.locator('#btn-stay-inside[aria-pressed="true"]')).toBeVisible();
    const zoomToggle = page.locator('#btn-phone-zoom');
    if ((await zoomToggle.isVisible()) && (await zoomToggle.getAttribute('aria-pressed')) === 'true') {
      await zoomToggle.click();
    }
    await waitForLayoutSettle(page);

    const sheetRect = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
    expect(sheetRect).not.toBeNull();
    if (!sheetRect) return;

    const regions = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return null;
      const { width: cw, height: ch } = dbg.getDimensions();
      const cy = Math.round(ch * 0.34);
      const isPaperInterior = (x: number, y: number): boolean => {
        const px = dbg.readCanvasPixel(x, y);
        return px[0] > 200 && px[1] > 200 && px[2] > 200;
      };
      let ax = Math.round(cw * 0.5);
      let regA = dbg.getColoringRegionAt(ax, cy);
      if (regA <= 0 || !isPaperInterior(ax, cy)) {
        regA = 0;
        for (let x = Math.round(cw * 0.35); x <= Math.round(cw * 0.65); x += 8) {
          const candidate = dbg.getColoringRegionAt(x, cy);
          if (candidate > 0 && isPaperInterior(x, cy)) {
            ax = x;
            regA = candidate;
            break;
          }
        }
      }
      let bx = -1;
      let regB = 0;
      for (let x = ax - 16; x >= Math.round(cw * 0.08); x -= 8) {
        const candidate = dbg.getColoringRegionAt(x, cy);
        if (candidate > 0 && candidate !== regA && isPaperInterior(x, cy)) {
          bx = x;
          regB = candidate;
          break;
        }
      }
      return { cw, ch, ax, ay: cy, regA, bx, by: cy, regB };
    });

    expect(regions).not.toBeNull();
    if (!regions) return;
    expect(regions.regA).toBeGreaterThan(0);
    expect(regions.regB).toBeGreaterThan(0);
    expect(regions.bx).toBeGreaterThanOrEqual(0);

    const axClient = sheetRect.left + (regions.ax / regions.cw) * sheetRect.width;
    const ayClient = sheetRect.top + (regions.ay / regions.ch) * sheetRect.height;
    const bxClient = sheetRect.left + (regions.bx / regions.cw) * sheetRect.width;
    const byClient = sheetRect.top + (regions.by / regions.ch) * sheetRect.height;

    const beforeB = await page.evaluate(
      ({ x, y }) => window.__STUDIO_DEBUG__?.readCanvasPixel(x, y) ?? [0, 0, 0, 0],
      { x: regions.bx, y: regions.by }
    );

    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'vermilion');
    await dragStroke(page, axClient, ayClient, bxClient, byClient, 10);

    const afterStroke = await page.evaluate(
      ({ ax, ay, bx, by }) => ({
        a: window.__STUDIO_DEBUG__?.readCanvasPixel(ax, ay) ?? [0, 0, 0, 0],
        b: window.__STUDIO_DEBUG__?.readCanvasPixel(bx, by) ?? [0, 0, 0, 0],
      }),
      { ax: regions.ax, ay: regions.ay, bx: regions.bx, by: regions.by }
    );

    expect(afterStroke.a[0]).toBeGreaterThan(afterStroke.a[2] + 30);
    expect(afterStroke.b).toEqual(beforeB);

    await selectToolIfInactive(page, 'bucket');
    await selectSwatch(page, 'cobalt');
    await page.mouse.click(bxClient, byClient);

    const afterBucketB = await page.evaluate(
      ({ x, y }) => window.__STUDIO_DEBUG__?.readCanvasPixel(x, y) ?? [0, 0, 0, 0],
      { x: regions.bx, y: regions.by }
    );
    expect(afterBucketB[2]).toBeGreaterThan(afterBucketB[0] + 30);
    expect(externalRequests).toEqual([]);
  });

  test('Fold-Cut Studio, Live Symmetry, curated & custom sparkle Sticker Maker, and Pattern Maker fill', async ({
    page,
  }) => {
    const externalRequests = await waitForStudioReady(page);
    const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

    // 1. Fold-Cut Studio: Play punch-only -> Create safety scissors snip + commit + undo
    await openCreativeMode(page, '#btn-mode-fold');
    await expect(page.locator('#fold-studio-dialog[open]')).toBeVisible();
    await expect(page.locator('#btn-fold-scissors')).toBeHidden();
    await page.locator('#btn-close-fold-studio').click();

    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await waitForLayoutSettle(page);
    const foldBlankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    await openCreativeMode(page, '#btn-mode-fold');
    await expect(page.locator('#fold-studio-dialog[open]')).toBeVisible();
    const foldBox = await page.locator('#fold-preview-canvas').boundingBox();
    expect(foldBox).not.toBeNull();
    if (!foldBox) return;

    await page.locator('[data-fold-punch="heart"]').click();
    await page.mouse.click(foldBox.x + foldBox.width * 0.54, foldBox.y + foldBox.height * 0.3);
    await page.locator('#btn-fold-scissors').click();
    await dragStroke(
      page,
      foldBox.x + foldBox.width * 0.5,
      foldBox.y + foldBox.height * 0.16,
      foldBox.x + foldBox.width * 0.72,
      foldBox.y + foldBox.height * 0.24
    );
    await expect(page.locator('#fold-live-unfolded-canvas')).toBeVisible();
    await page.locator('#btn-fold-commit').click();

    const afterFoldHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(afterFoldHash).not.toBe(foldBlankHash);
    await page.locator('#btn-undo').click();
    await waitForLayoutSettle(page);
    const afterFoldUndoHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(afterFoldUndoHash).toBe(foldBlankHash);

    // 2. Live Symmetry in Create tier
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await expect(page.locator('#app-shell[data-tier="create"]')).toBeAttached();
    await page.waitForTimeout(60);
    const createBlankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

    await openBoxControl(page, '#btn-symmetry');
    await page.locator('[data-symmetry-mode="radial_6"]').click();
    const sheetRect = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
    expect(sheetRect).not.toBeNull();
    if (!sheetRect) return;

    await selectSwatch(page, 'violet');
    await selectToolIfInactive(page, 'marker');
    await dragStroke(
      page,
      sheetRect.left + sheetRect.width * 0.62,
      sheetRect.top + sheetRect.height * 0.36,
      sheetRect.left + sheetRect.width * 0.7,
      sheetRect.top + sheetRect.height * 0.44,
      10
    );

    const symmetryProbe = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return null;
      const { width: cw, height: ch } = dbg.getDimensions();
      let rightInk = false;
      let leftMirrorInk = false;
      for (let y = Math.round(ch * 0.32); y <= Math.round(ch * 0.48); y += 6) {
        for (let x = Math.round(cw * 0.6); x <= Math.round(cw * 0.72); x += 6) {
          const p = dbg.readCanvasPixel(x, y);
          if (p[2] > p[1] + 25) rightInk = true;
        }
        for (let x = Math.round(cw * 0.28); x <= Math.round(cw * 0.4); x += 6) {
          const p = dbg.readCanvasPixel(x, y);
          if (p[2] > p[1] + 25) leftMirrorInk = true;
        }
      }
      return { rightInk, leftMirrorInk, mode: dbg.getSymmetryMode() };
    });

    expect(symmetryProbe?.mode).toBe('radial_6');
    expect(symmetryProbe?.rightInk).toBe(true);
    expect(symmetryProbe?.leftMirrorInk).toBe(true);

    await page.locator('#btn-undo').click();
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setSymmetryMode('none'));
    const afterSymUndoHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(afterSymUndoHash).toBe(createBlankHash);

    // 3. Sticker Maker: curated sticker + custom sparkle die-cut sticker in live drawer
    await openCreativeMode(page, '#btn-mode-stickers');
    await expect(page.locator('#sticker-studio-drawer')).toBeVisible();
    await page.locator('.sticker-card-btn').first().click();
    const stickerCount1 = await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount() ?? 0);
    expect(stickerCount1).toBe(1);

    await page.locator('#btn-sticker-tab-own').click();
    await expect(page.locator('#sticker-draw-canvas')).toBeVisible();
    const stickerBox = await page.locator('#sticker-draw-canvas').boundingBox();
    expect(stickerBox).not.toBeNull();
    if (!stickerBox) return;

    await dragStroke(
      page,
      stickerBox.x + stickerBox.width * 0.28,
      stickerBox.y + stickerBox.height * 0.32,
      stickerBox.x + stickerBox.width * 0.72,
      stickerBox.y + stickerBox.height * 0.68,
      10
    );
    await page.locator('#sticker-studio-drawer [data-sticker-finish="sparkle"]').click();
    await page.locator('#btn-sticker-commit').click();
    await page.locator('#btn-close-sticker-studio').click();

    const stickerCount2 = await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount() ?? 0);
    const afterStickersHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(stickerCount2).toBe(2);
    expect(afterStickersHash).not.toBe(blankHash);

    await page.locator('#btn-undo').click();
    await page.locator('#btn-undo').click();
    const stickerCountAfterUndo = await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount() ?? 0);
    expect(stickerCountAfterUndo).toBe(0);

    // 4. Pattern Maker fill
    await openCreativeMode(page, '#btn-mode-pattern');
    await expect(page.locator('#pattern-studio-dialog[open]')).toBeVisible();
    await page.locator('[data-pattern-tiling="brick"]').click();
    const patBox = await page.locator('#pattern-draw-canvas').boundingBox();
    expect(patBox).not.toBeNull();
    if (!patBox) return;

    await dragStroke(
      page,
      patBox.x + 8,
      patBox.y + patBox.height * 0.25,
      patBox.x + patBox.width * 0.48,
      patBox.y + patBox.height * 0.72
    );
    await page.locator('#btn-pattern-commit').click();
    await page.mouse.click(sheetRect.left + sheetRect.width * 0.5, sheetRect.top + sheetRect.height * 0.5);

    const afterPatternHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(afterPatternHash).not.toBe(blankHash);
    expect(externalRequests).toEqual([]);
  });

  test('Create & Studio Tier switch (0.8s hold), 3 Layers, Drawing-to-Coloring, Gallery & 4x Replay, and 2000ms Parent Gate', async ({
    page,
  }) => {
    const externalRequests = await waitForStudioReady(page);

    // 1. Short tap on #btn-tier stays closed; >= 800ms hold switches Play -> Create -> Studio
    const tierTarget1 = await openDeskMenuTrigger(page, '#btn-tier');
    await holdLocator(page, tierTarget1, 180);
    await expect(page.locator('#tier-dialog[open]')).not.toBeVisible();
    await holdLocator(page, tierTarget1, 920);
    await expect(page.locator('#tier-dialog[open]')).toBeVisible();
    await page.locator('[data-tier-option="create"]').click();
    const tierCreateInfo = await page.evaluate(() => ({
      tier: window.__STUDIO_DEBUG__?.getTier(),
      layers: window.__STUDIO_DEBUG__?.getLayerCount() ?? 0,
    }));
    expect(tierCreateInfo.tier).toBe('create');
    expect(tierCreateInfo.layers).toBe(2);

    const tierTarget2 = await openDeskMenuTrigger(page, '#btn-tier');
    await holdLocator(page, tierTarget2, 920);
    await expect(page.locator('#tier-dialog[open]')).toBeVisible();
    await page.locator('[data-tier-option="studio"]').click();
    const tierStudioInfo = await page.evaluate(() => ({
      tier: window.__STUDIO_DEBUG__?.getTier(),
      layers: window.__STUDIO_DEBUG__?.getLayerCount() ?? 0,
    }));
    expect(tierStudioInfo.tier).toBe('studio');
    expect(tierStudioInfo.layers).toBe(3);

    // 2. Draw closed shape across 3 layers and convert Drawing-to-Coloring
    const canvasBox = await page.locator('#studio-canvas').boundingBox();
    expect(canvasBox).not.toBeNull();
    if (!canvasBox) return;

    const cx = canvasBox.x + canvasBox.width * 0.5;
    const cy = canvasBox.y + canvasBox.height * 0.5;
    const rx = canvasBox.width * 0.22;
    const ry = canvasBox.height * 0.22;

    await selectToolIfInactive(page, 'fineliner');
    await selectSwatch(page, 'ink');
    await dragStroke(page, cx - rx, cy - ry, cx + rx, cy - ry);
    await dragStroke(page, cx + rx, cy - ry, cx + rx, cy + ry);
    await dragStroke(page, cx + rx, cy + ry, cx - rx, cy + ry);
    await dragStroke(page, cx - rx, cy + ry, cx - rx, cy - ry);

    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.setActiveLayer(1);
      window.__STUDIO_DEBUG__?.setActiveLayer(2);
      window.__STUDIO_DEBUG__?.reorderLayer(1, 2);
    });
    await selectToolIfInactive(page, 'chalk');
    await selectSwatch(page, 'tangerine');
    await dragStroke(page, cx - rx * 0.4, cy, cx + rx * 0.4, cy);

    // 3. Direct Front-and-Center Replay on active 5-stroke Draw sheet BEFORE sheet fork
    const topReplay = page.locator('#btn-top-replay');
    if (await topReplay.isVisible()) {
      await topReplay.click();
      await expect(page.locator('#replay-dialog[open]')).toBeVisible();
      await page.locator('#btn-close-replay').click();
    } else if (await page.locator('#btn-desk-menu').isVisible()) {
      await page.locator('#btn-desk-menu').click();
      const deskReplay = page.locator('#btn-desk-replay');
      if (await deskReplay.isVisible()) {
        await deskReplay.click();
        await expect(page.locator('#replay-dialog[open]')).toBeVisible();
        await page.locator('#btn-close-replay').click();
      }
    }

    const regionCount = await page.evaluate(
      () => window.__STUDIO_DEBUG__?.convertDrawingToColoringPage() ?? 0
    );
    expect(regionCount).toBeGreaterThanOrEqual(2);

    const galleryTarget = await openDeskMenuTrigger(page, '#btn-gallery');
    await page.locator(galleryTarget).click();
    await expect(page.locator('#gallery-dialog[open]')).toBeVisible();
    await expect(page.locator('.gallery-card').first()).toBeVisible();

    await page.locator('.gallery-play-btn').first().click();
    await expect(page.locator('#replay-dialog[open]')).toBeVisible();
    await page.locator('[data-replay-speed="4"]').click();
    await page.waitForFunction(
      () =>
        Number((document.getElementById('replay-scrubber') as HTMLInputElement | null)?.value ?? '0') >= 1,
      { timeout: 5000 }
    );
    const replayNonBlank = await page.evaluate(() => {
      const c = document.getElementById('replay-canvas') as HTMLCanvasElement | null;
      if (!c) return false;
      const ctx = c.getContext('2d');
      if (!ctx) return false;
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let minCh = 255;
      let maxCh = 0;
      for (let i = 0; i < d.length; i += 64) {
        minCh = Math.min(minCh, d[i], d[i + 1], d[i + 2]);
        maxCh = Math.max(maxCh, d[i], d[i + 1], d[i + 2]);
      }
      return maxCh - minCh > 25;
    });
    expect(replayNonBlank).toBe(true);
    await page.locator('#btn-close-replay').click();

    // 4. Parent Gate: 400ms hold stays closed, 2000ms continuous hold unlocks
    const parentTarget = await openDeskMenuTrigger(page, '#btn-parent-gate');
    await holdLocator(page, parentTarget, 400);
    await expect(page.locator('#parent-gate-dialog[open]')).not.toBeVisible();

    await holdLocator(page, parentTarget, 2150);
    await expect(page.locator('#parent-gate-dialog[open]')).toBeVisible();
    await page.locator('#btn-close-parent-gate').click();

    expect(externalRequests).toEqual([]);
  });

  test('Play tier hides lone Brights tab; Replay preserves crayon+marker+eraser strokes and scales cleanly', async ({
    page,
  }) => {
    await waitForStudioReady(page);

    // 1. Play tier shows Brights + Softs (Mix hidden); Create tier keeps Brights + Softs
    const potBtn = page.locator('#btn-color-pot');
    const wasPhone = await potBtn.isVisible();
    if (wasPhone) await potBtn.click();
    await expect(page.locator('#palette-tabs')).toBeVisible();
    await expect(page.locator('#btn-palette-softs')).toBeVisible();
    await expect(page.locator('#btn-palette-mix')).toBeHidden();
    await page.locator('#btn-palette-softs').click();
    await expect(page.locator('[data-swatch-id="peach"]')).toBeVisible();
    await page.locator('#btn-palette-brights').click();
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await expect(page.locator('#btn-palette-softs')).toBeVisible();
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('play'));
    if (wasPhone && (await page.locator('#btn-close-color-tray').isVisible())) {
      await page.locator('#btn-close-color-tray').click();
    }

    // 2. Draw with crayon -> switch to marker -> switch to eraser -> immediate Movie Replay
    const canvasBox = await page.locator('#studio-canvas').boundingBox();
    expect(canvasBox).not.toBeNull();
    if (!canvasBox) return;

    const cx = canvasBox.x + canvasBox.width * 0.5;
    const cy = canvasBox.y + canvasBox.height * 0.5;
    await selectToolIfInactive(page, 'crayon');
    await selectSwatch(page, 'vermilion');
    await dragStroke(page, cx - 90, cy - 40, cx + 90, cy - 40);

    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'cyan');
    await dragStroke(page, cx - 90, cy + 40, cx + 90, cy + 40);

    await selectToolIfInactive(page, 'eraser');
    await dragStroke(page, cx - 20, cy - 50, cx - 20, cy + 50);

    const replayBtn = page.locator('#btn-top-replay');
    if (await replayBtn.isVisible()) {
      await replayBtn.click();
    } else {
      await page.locator('#btn-desk-menu').click();
      await page.locator('#btn-desk-replay').click();
    }
    await expect(page.locator('#replay-dialog[open]')).toBeVisible();

    const replayMetrics = await page.evaluate(() => {
      const scrub = document.getElementById('replay-scrubber') as HTMLInputElement | null;
      const rc = document.getElementById('replay-canvas')?.getBoundingClientRect();
      const stage = document.getElementById('canvas-stage')?.getBoundingClientRect();
      return {
        maxOps: Number(scrub?.max ?? '0'),
        replayW: rc?.width ?? 0,
        replayH: rc?.height ?? 0,
        stageW: stage?.width ?? 0,
        vw: window.innerWidth,
        vh: window.innerHeight,
      };
    });
    expect(replayMetrics.maxOps).toBeGreaterThanOrEqual(3);
    if (replayMetrics.vw < 700) {
      expect(replayMetrics.replayW).toBeGreaterThanOrEqual(replayMetrics.vw * 0.8);
    } else {
      expect(replayMetrics.replayW).toBeGreaterThanOrEqual(replayMetrics.stageW * 0.8);
    }
    await page.locator('#btn-close-replay').click();
  });

  test('Peek Sketchbook Ribbon creates a new sheet in 1 tap and switches back to the last sheet', async ({
    page,
  }) => {
    await waitForStudioReady(page);

    const canvasBox = await page.locator('#studio-canvas').boundingBox();
    expect(canvasBox).not.toBeNull();
    if (!canvasBox) return;
    const cx = canvasBox.x + canvasBox.width * 0.5;
    const cy = canvasBox.y + canvasBox.height * 0.5;

    // 1. Draw Sheet 1 (horizontal stroke)
    await selectToolIfInactive(page, 'crayon');
    await selectSwatch(page, 'vermilion');
    await dragStroke(page, cx - 80, cy - 35, cx + 80, cy - 35);
    const sheet1State = await page.evaluate(async () => ({
      id: window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '',
      hash: window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '',
      cmds: (await window.__STUDIO_DEBUG__?.getStoredCommandCount()) ?? 0,
    }));
    expect(sheet1State.cmds).toBeGreaterThanOrEqual(1);

    // 2. Tap + New -> pick Blank Paper -> Sheet 2 starts clean
    const quickNew = page.locator('#btn-quick-new-sheet');
    if (await quickNew.isVisible()) {
      await quickNew.click();
    } else {
      await page.locator('#btn-sheets-ribbon').click();
      await expect(page.locator('#sheets-ribbon-popover')).toBeVisible();
      await page.locator('#btn-ribbon-new-sheet').click();
    }
    await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
    await expect(page.locator('[data-sheet-choice="random"]')).toBeVisible();
    await page.locator('[data-sheet-choice="blank"]').click();
    await page.waitForFunction(
      (prevId) => (window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '') !== prevId,
      sheet1State.id
    );

    // 3. Draw two marks on Sheet 2 so both sheets have distinct thumbnails & pixel hashes
    await selectSwatch(page, 'cobalt');
    await dragStroke(page, cx - 50, cy + 25, cx + 50, cy + 25);
    await dragStroke(page, cx, cy - 55, cx, cy + 55);
    const sheet2Hash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(sheet2Hash).not.toBe(sheet1State.hash);

    // 4. Open Peek Sketchbook Ribbon -> verify compact height + Now + Last badges -> click Last to jump back to Sheet 1
    await page.locator('#btn-sheets-ribbon').click();
    await expect(page.locator('#sheets-ribbon-popover')).toBeVisible();
    const ribbonBox = await page.locator('#sheets-ribbon-popover').boundingBox();
    expect(ribbonBox).not.toBeNull();
    expect(ribbonBox?.height ?? 0).toBeGreaterThan(50);
    expect(ribbonBox?.height ?? 999).toBeLessThanOrEqual(140);
    const sheetCards = page.locator('.sheets-ribbon-card[data-artwork-id]');
    await expect(sheetCards.nth(1)).toBeVisible();
    await expect(sheetCards.nth(0).locator('.sheets-ribbon-label')).toHaveText('Now');
    await expect(sheetCards.nth(1).locator('.sheets-ribbon-label')).toHaveText('Last');
    await sheetCards.nth(1).click();
    await expect(page.locator('#sheets-ribbon-popover')).toBeHidden();
    await page.waitForFunction(
      (expectedId) => (window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '') === expectedId,
      sheet1State.id
    );
    const restoredHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(restoredHash).toBe(sheet1State.hash);

    // 5. Gallery remains accessible inside the open Sheets ribbon (and Desk menu on phone)
    await page.locator('#btn-sheets-ribbon').click();
    await expect(page.locator('#btn-gallery')).toBeVisible();
    await page.locator('#btn-gallery').click();
    await expect(page.locator('#gallery-dialog[open]')).toBeVisible();
    await expect(page.locator('.gallery-card').nth(1)).toBeVisible();
    await page.locator('#btn-close-gallery').click();
  });

  test('Coloring inside a No Spill section persists after edge-release and premature lostpointercapture', async ({
    page,
  }) => {
    await waitForStudioReady(page);

    // 1. Open New Sheet chooser -> verify Blank + Surprise + select first coloring template
    await page.locator('#btn-quick-new-sheet').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
    await page.locator('.coloring-card-btn[data-page-id]').first().click();
    await expect(page.locator('#coloring-picker-dialog[open]')).not.toBeVisible();
    await expect(page.locator('#btn-stay-inside')).toHaveAttribute('aria-pressed', 'true');

    const box = await page.locator('#studio-canvas').boundingBox();
    expect(box).not.toBeNull();
    if (!box) return;

    const cleanHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    await selectToolIfInactive(page, 'crayon');
    await selectSwatch(page, 'vermilion');

    // 2. Start coloring inside section then drag outside canvas bounds and release mouse
    const startX = box.x + box.width * 0.5;
    const startY = box.y + box.height * 0.52;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 26, startY + 12, { steps: 5 });
    await page.mouse.move(box.x + box.width + 24, startY + 18, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(80);

    const afterOutsideUpHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(afterOutsideUpHash).not.toBe(cleanHash);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBeGreaterThanOrEqual(1);

    // 3. Color another stroke and dispatch synthetic lostpointercapture before pointerup -> stroke must remain committed
    await selectSwatch(page, 'cobalt');
    await page.mouse.move(startX - 18, startY + 20);
    await page.mouse.down();
    await page.mouse.move(startX + 18, startY + 20, { steps: 5 });
    await page.evaluate(() => {
      const c = document.getElementById('studio-canvas');
      c?.dispatchEvent(
        new PointerEvent('lostpointercapture', {
          bubbles: false,
          pointerId: 1,
          pointerType: 'mouse',
          buttons: 0,
        })
      );
    });
    await page.mouse.up();
    await page.waitForTimeout(80);

    const afterLostCaptureHash = await page.evaluate(
      () => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? ''
    );
    expect(afterLostCaptureHash).not.toBe(afterOutsideUpHash);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBeGreaterThanOrEqual(2);
  });
});
