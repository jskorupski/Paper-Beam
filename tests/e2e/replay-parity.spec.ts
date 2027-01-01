import { expect, type Page, test } from '@playwright/test';

async function waitForStudioReady(page: Page): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#app-shell[data-restored="true"]');
  await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
}

async function waitForLayoutSettle(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  );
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
  const closeTray = page.locator('#btn-close-color-tray');
  if (await closeTray.isVisible()) await closeTray.click();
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

async function openNewSheetChooser(page: Page): Promise<void> {
  await page.locator('#btn-quick-new-sheet').click();
}

async function openCurrentReplay(page: Page): Promise<void> {
  const topBtn = page.locator('#btn-top-replay');
  if (await topBtn.isVisible()) {
    await topBtn.click();
    return;
  }
  await page.locator('#btn-desk-menu').click();
  await page.locator('#btn-desk-replay').click();
}

test.describe('Movie Replay & Persistence Parity', () => {
  test('preserves interior No Spill coloring strokes, undo+redraw, and sheet reload in Movie Replay', async ({
    page,
  }) => {
    await waitForStudioReady(page);

    // 1. Open Surprise procedural coloring page with No Spill: ON
    await openNewSheetChooser(page);
    await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
    await page.locator('[data-sheet-choice="random"]').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).not.toBeVisible();
    await expect(page.locator('#btn-stay-inside')).toHaveAttribute('aria-pressed', 'true');

    const zoomToggle = page.locator('#btn-phone-zoom');
    if ((await zoomToggle.isVisible()) && (await zoomToggle.getAttribute('aria-pressed')) === 'true') {
      await zoomToggle.click();
    }
    await waitForLayoutSettle(page);

    const sheetRect = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
    expect(sheetRect).not.toBeNull();
    if (!sheetRect) return;

    // Locate two distinct clear interior points in different regions of the coloring sheet
    const pts = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return null;
      const { width: cw, height: ch } = dbg.getDimensions();
      const hits: Array<{ x: number; y: number; reg: number }> = [];
      for (const yf of [0.35, 0.5, 0.65, 0.25, 0.78]) {
        const y = Math.round(ch * yf);
        for (let xf = 0.2; xf <= 0.82; xf += 0.06) {
          const x = Math.round(cw * xf);
          const reg = dbg.getColoringRegionAt(x, y);
          if (reg <= 0 || hits.some((h) => h.reg === reg)) continue;
          const px = dbg.readCanvasPixel(x, y);
          if (px[0] > 210 && px[1] > 210 && px[2] > 210) {
            hits.push({ x, y, reg });
            if (hits.length >= 2) return { cw, ch, first: hits[0], second: hits[1] };
          }
        }
      }
      return null;
    });
    expect(pts).not.toBeNull();
    if (!pts) return;

    const toClient = (lx: number, ly: number) => ({
      x: sheetRect.left + (lx / pts.cw) * sheetRect.width,
      y: sheetRect.top + (ly / pts.ch) * sheetRect.height,
    });
    const c1 = toClient(pts.first.x, pts.first.y);
    const c2 = toClient(pts.second.x, pts.second.y);

    // 2. Stroke region 1 in marker (vermilion), undo it, redraw in cobalt, then stroke region 2 in violet
    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'vermilion');
    await dragStroke(page, c1.x - 4, c1.y - 4, c1.x + 8, c1.y + 4, 6);

    await page.locator('#btn-undo').click();
    await selectSwatch(page, 'cobalt');
    await dragStroke(page, c1.x - 4, c1.y - 4, c1.x + 8, c1.y + 4, 6);

    await selectToolIfInactive(page, 'crayon');
    await selectSwatch(page, 'vermilion');
    await dragStroke(page, c2.x - 4, c2.y - 4, c2.x + 8, c2.y + 4, 6);

    const artId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '');

    // 3. Switch to a blank sheet and switch back via Unified Sheets Browser (restoredFromTiles = true path), then draw again
    await openNewSheetChooser(page);
    await page.locator('[data-sheet-choice="blank"]').click();
    await page.waitForFunction(
      (prevId) => (window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '') !== prevId,
      artId
    );
    await page.locator('#btn-sheets-ribbon').click();
    await expect(page.locator('#gallery-dialog[open]')).toBeVisible();
    await page.locator(`.gallery-card[data-artwork-id="${artId}"] .gallery-thumb-btn`).click();
    await page.waitForFunction(
      (expectedId) => (window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '') === expectedId,
      artId
    );
    await waitForLayoutSettle(page);

    if ((await zoomToggle.isVisible()) && (await zoomToggle.getAttribute('aria-pressed')) === 'true') {
      await zoomToggle.click();
    }
    await waitForLayoutSettle(page);
    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'mint');
    await dragStroke(page, c2.x - 2, c2.y + 2, c2.x + 10, c2.y + 6, 6);

    const liveSamples = await page.evaluate(
      ({ p1, p2 }) => ({
        live1: window.__STUDIO_DEBUG__?.readCanvasPixel(p1.x, p1.y) ?? [0, 0, 0, 0],
        live2: window.__STUDIO_DEBUG__?.readCanvasPixel(p2.x, p2.y) ?? [0, 0, 0, 0],
      }),
      { p1: pts.first, p2: pts.second }
    );
    // Live pixels must have cobalt (blue-heavy) in p1 and pigment in p2
    expect(liveSamples.live1[2]).toBeGreaterThan(liveSamples.live1[0] + 25);
    expect(Math.max(liveSamples.live2[0], liveSamples.live2[1])).toBeGreaterThan(liveSamples.live2[2] + 10);

    // 4. Open Movie Replay, play at 4x until completion, and compare pixels against live canvas
    await openCurrentReplay(page);
    await expect(page.locator('#replay-dialog[open]')).toBeVisible();
    await page.locator('[data-replay-speed="4"]').click();
    await page.waitForFunction(() => {
      const scrub = document.getElementById('replay-scrubber') as HTMLInputElement | null;
      const playBtn = document.getElementById('btn-replay-playpause');
      return (
        Boolean(scrub) &&
        Number(scrub?.max ?? '0') >= 3 &&
        scrub?.value === scrub?.max &&
        playBtn?.getAttribute('aria-pressed') === 'false'
      );
    });
    await waitForLayoutSettle(page);

    const replaySamples = await page.evaluate(
      ({ cw, ch, p1, p2 }) => {
        const rc = document.getElementById('replay-canvas') as HTMLCanvasElement | null;
        const ctx = rc?.getContext('2d');
        if (!rc || !ctx) return null;
        const sample = (lx: number, ly: number) => {
          const rx = Math.max(0, Math.min(rc.width - 1, Math.round((lx / cw) * rc.width)));
          const ry = Math.max(0, Math.min(rc.height - 1, Math.round((ly / ch) * rc.height)));
          const d = ctx.getImageData(rx, ry, 1, 1).data;
          return [d[0], d[1], d[2], d[3]];
        };
        return { r1: sample(p1.x, p1.y), r2: sample(p2.x, p2.y) };
      },
      { cw: pts.cw, ch: pts.ch, p1: pts.first, p2: pts.second }
    );
    expect(replaySamples).not.toBeNull();
    if (!replaySamples) return;

    expect(Math.abs(replaySamples.r1[0] - liveSamples.live1[0])).toBeLessThanOrEqual(24);
    expect(Math.abs(replaySamples.r1[1] - liveSamples.live1[1])).toBeLessThanOrEqual(24);
    expect(Math.abs(replaySamples.r1[2] - liveSamples.live1[2])).toBeLessThanOrEqual(24);
    expect(replaySamples.r1[2]).toBeGreaterThan(replaySamples.r1[0] + 25);

    expect(Math.abs(replaySamples.r2[0] - liveSamples.live2[0])).toBeLessThanOrEqual(24);
    expect(Math.abs(replaySamples.r2[1] - liveSamples.live2[1])).toBeLessThanOrEqual(24);
    expect(Math.abs(replaySamples.r2[2] - liveSamples.live2[2])).toBeLessThanOrEqual(24);
    const replayAr = await page.evaluate(() => {
      const rc = document.getElementById('replay-canvas') as HTMLCanvasElement | null;
      const dbg = window.__STUDIO_DEBUG__;
      if (!rc || !dbg || rc.height <= 0) return 1;
      const { width, height } = dbg.getDimensions();
      const target = width / Math.max(1, height);
      const actual = rc.width / rc.height;
      return Math.abs(actual - target) / Math.max(actual, target);
    });
    expect(replayAr, 'replay canvas AR matches active sheet AR').toBeLessThanOrEqual(0.03);

    await page.locator('#btn-close-replay').click();
  });

  test('maintains 5x5 grid parity and AR lock in Movie Replay after mid-drawing rotation', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForStudioReady(page);
    const pSheet = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
    expect(pSheet).not.toBeNull();
    if (!pSheet) return;
    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'cobalt');
    await dragStroke(
      page,
      pSheet.left + pSheet.width * 0.2,
      pSheet.top + pSheet.height * 0.5,
      pSheet.left + pSheet.width * 0.8,
      pSheet.top + pSheet.height * 0.5,
      8
    );
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForFunction(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return false;
      const dims = dbg.getDimensions();
      const sheet = dbg.getSheetClientRect?.();
      return dims.width > dims.height && Boolean(sheet && sheet.width > sheet.height);
    });
    await waitForLayoutSettle(page);
    const lSheet = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
    expect(lSheet).not.toBeNull();
    if (!lSheet) return;
    await selectSwatch(page, 'vermilion');
    await dragStroke(
      page,
      lSheet.left + lSheet.width * 0.5,
      lSheet.top + lSheet.height * 0.2,
      lSheet.left + lSheet.width * 0.5,
      lSheet.top + lSheet.height * 0.8,
      8
    );
    await waitForLayoutSettle(page);
    await openCurrentReplay(page);
    await expect(page.locator('#replay-dialog[open]')).toBeVisible();
    await page.locator('[data-replay-speed="4"]').click();
    await page.waitForFunction(() => {
      const scrub = document.getElementById('replay-scrubber') as HTMLInputElement | null;
      const playBtn = document.getElementById('btn-replay-playpause');
      return (
        Boolean(scrub) &&
        Number(scrub?.max ?? '0') >= 2 &&
        scrub?.value === scrub?.max &&
        playBtn?.getAttribute('aria-pressed') === 'false'
      );
    });
    const gridResult = await page.evaluate(() => {
      const rc = document.getElementById('replay-canvas') as HTMLCanvasElement | null;
      const ctx = rc?.getContext('2d');
      const dbg = window.__STUDIO_DEBUG__;
      if (!rc || !ctx || !dbg || rc.height <= 0) return { arDrift: 1, maxDiff: 255, matched: 0 };
      const { width, height } = dbg.getDimensions();
      const target = width / Math.max(1, height);
      const actual = rc.width / rc.height;
      const arDrift = Math.abs(actual - target) / Math.max(actual, target);
      let matched = 0;
      let maxDiff = 0;
      for (const yf of [0.2, 0.35, 0.5, 0.65, 0.8]) {
        for (const xf of [0.2, 0.35, 0.5, 0.65, 0.8]) {
          const lx = Math.round(width * xf);
          const ly = Math.round(height * yf);
          const live = dbg.readCanvasPixel(lx, ly);
          const rx = Math.max(0, Math.min(rc.width - 1, Math.round(rc.width * xf)));
          const ry = Math.max(0, Math.min(rc.height - 1, Math.round(rc.height * yf)));
          const rpx = ctx.getImageData(rx, ry, 1, 1).data;
          const diff = Math.max(
            Math.abs(live[0] - rpx[0]),
            Math.abs(live[1] - rpx[1]),
            Math.abs(live[2] - rpx[2])
          );
          if (diff > maxDiff) maxDiff = diff;
          if (diff <= 30) matched++;
        }
      }
      return { arDrift, maxDiff, matched };
    });
    expect(gridResult.arDrift).toBeLessThanOrEqual(0.03);
    expect(gridResult.matched, `5x5 replay parity (maxDiff=${gridResult.maxDiff})`).toBeGreaterThanOrEqual(
      23
    );
    await page.locator('#btn-close-replay').click();
  });

  test('eyedropper samples painted center color rather than logical (0, 0) paper ivory', async ({ page }) => {
    await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await waitForLayoutSettle(page);

    const sheetRect = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
    expect(sheetRect).not.toBeNull();
    if (!sheetRect) return;

    const cx = sheetRect.left + sheetRect.width * 0.5;
    const cy = sheetRect.top + sheetRect.height * 0.5;

    // Paint thick cobalt cross at dead center while leaving (0, 0) untouched ivory
    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'cobalt');
    await dragStroke(page, cx - 50, cy, cx + 50, cy, 8);
    await dragStroke(page, cx, cy - 50, cx, cy + 50, 8);

    // Switch away to red, then use Eyedropper at dead center
    await selectSwatch(page, 'vermilion');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveColor())).toBe('#EE3233');

    await selectToolIfInactive(page, 'eyedropper');
    await page.mouse.click(cx, cy);
    await waitForLayoutSettle(page);

    const sampledHex = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveColor() ?? '');
    expect(sampledHex).toMatch(/^#[0-9A-F]{6}$/i);
    const r = Number.parseInt(sampledHex.slice(1, 3), 16);
    const b = Number.parseInt(sampledHex.slice(5, 7), 16);
    // Sampled cobalt must be strongly blue-dominant (not #FCF9F2/#FFFDF6 ivory or #EE3233 red)
    expect(b).toBeGreaterThan(r + 40);
  });

  test('first wet Marker stroke -> Undo -> Redo -> Stroke 2 -> Undo preserves Stroke 1 tiles intact', async ({
    page,
  }) => {
    await waitForStudioReady(page);
    await waitForLayoutSettle(page);

    const sheetRect = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
    const dims = await page.evaluate(
      () => window.__STUDIO_DEBUG__?.getDimensions() ?? { width: 1600, height: 1200 }
    );
    expect(sheetRect).not.toBeNull();
    if (!sheetRect) return;

    const cx = sheetRect.left + sheetRect.width * 0.5;
    const cy = sheetRect.top + sheetRect.height * 0.5;

    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'cobalt');
    await dragStroke(page, cx - sheetRect.width * 0.25, cy, cx + sheetRect.width * 0.25, cy, 10);
    await waitForLayoutSettle(page);

    const afterStroke1Hash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    const afterStroke1Px = await page.evaluate(
      ({ w, h }) =>
        window.__STUDIO_DEBUG__?.readCanvasPixel(Math.round(w * 0.5), Math.round(h * 0.5)) ?? [0, 0, 0, 0],
      { w: dims.width, h: dims.height }
    );
    expect(afterStroke1Px[2]).toBeGreaterThan(afterStroke1Px[0] + 40);

    // Undo then Redo the very first wet stroke
    await page.locator('#btn-undo').click();
    await page.locator('#btn-redo').click();
    await waitForLayoutSettle(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash())).toBe(afterStroke1Hash);

    // Draw Stroke 2 across the middle in red, then Undo Stroke 2
    await selectSwatch(page, 'vermilion');
    await dragStroke(page, cx, cy - sheetRect.height * 0.25, cx, cy + sheetRect.height * 0.25, 10);
    await page.locator('#btn-undo').click();
    await waitForLayoutSettle(page);

    // Stroke 1 must remain completely intact across the center intersection
    const finalHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    const finalPx = await page.evaluate(
      ({ w, h }) =>
        window.__STUDIO_DEBUG__?.readCanvasPixel(Math.round(w * 0.5), Math.round(h * 0.5)) ?? [0, 0, 0, 0],
      { w: dims.width, h: dims.height }
    );
    expect(finalPx[2]).toBeGreaterThan(finalPx[0] + 40);
    expect(finalHash).toBe(afterStroke1Hash);
  });

  test('placing a sticker after reload allocates a unique instanceId so deleting Sticker 2 leaves Sticker 1 intact', async ({
    page,
  }) => {
    await waitForStudioReady(page);
    await waitForLayoutSettle(page);

    const dims = await page.evaluate(
      () => window.__STUDIO_DEBUG__?.getDimensions() ?? { width: 1600, height: 1200 }
    );
    const leftX = Math.round(dims.width * 0.25);
    const rightX = Math.round(dims.width * 0.75);
    const midY = Math.round(dims.height * 0.5);

    const blankLeft = await page.evaluate(
      ({ x, y }) => window.__STUDIO_DEBUG__?.readCanvasPixel(x, y) ?? [0, 0, 0, 0],
      { x: leftX, y: midY }
    );

    // 1. Place Sticker 1 on the left and wait for IDB persistence
    await page.evaluate(({ x, y }) => window.__STUDIO_DEBUG__?.placeStickerAsset('stk-cat', x, y), {
      x: leftX,
      y: midY,
    });
    await page.waitForFunction(async () => {
      const count = (await window.__STUDIO_DEBUG__?.getStoredCommandCount()) ?? 0;
      return count >= 1;
    });

    // 2. Reload page so Sticker 1 restores via setInstances()
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getStickerCount() ?? 0) === 1);
    await waitForLayoutSettle(page);

    // 3. Place Sticker 2 on the right (selected automatically) and delete it via toolbar
    await page.evaluate(({ x, y }) => window.__STUDIO_DEBUG__?.placeStickerAsset('stk-puppy', x, y), {
      x: rightX,
      y: midY,
    });
    await expect(page.locator('#btn-sticker-delete')).toBeVisible();
    await page.locator('#btn-sticker-delete').click();
    await waitForLayoutSettle(page);

    // 4. Exactly 1 sticker remains, right spot is blank paper, and left spot still has Sticker 1 pixels
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount())).toBe(1);
    const afterDelete = await page.evaluate(
      ({ lx, rx, y }) => ({
        leftPx: window.__STUDIO_DEBUG__?.readCanvasPixel(lx, y) ?? [0, 0, 0, 0],
        rightPx: window.__STUDIO_DEBUG__?.readCanvasPixel(rx, y) ?? [0, 0, 0, 0],
      }),
      { lx: leftX, rx: rightX, y: midY }
    );
    const leftDiff =
      Math.abs(afterDelete.leftPx[0] - blankLeft[0]) +
      Math.abs(afterDelete.leftPx[1] - blankLeft[1]) +
      Math.abs(afterDelete.leftPx[2] - blankLeft[2]);
    const rightDiff =
      Math.abs(afterDelete.rightPx[0] - blankLeft[0]) +
      Math.abs(afterDelete.rightPx[1] - blankLeft[1]) +
      Math.abs(afterDelete.rightPx[2] - blankLeft[2]);
    expect(leftDiff).toBeGreaterThan(25);
    expect(rightDiff).toBeLessThan(20);
  });
});
