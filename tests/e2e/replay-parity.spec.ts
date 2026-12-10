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
  const quickNew = page.locator('#btn-quick-new-sheet');
  if (await quickNew.isVisible()) {
    await quickNew.click();
    return;
  }
  await page.locator('#btn-sheets-ribbon').click();
  await expect(page.locator('#sheets-ribbon-popover')).toBeVisible();
  await page.locator('#btn-ribbon-new-sheet').click();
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

    // 3. Switch to a blank sheet and switch back via Sheets Ribbon (restoredFromTiles = true path), then draw again
    await openNewSheetChooser(page);
    await page.locator('[data-sheet-choice="blank"]').click();
    await page.waitForFunction(
      (prevId) => (window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '') !== prevId,
      artId
    );
    await page.locator('#btn-sheets-ribbon').click();
    await expect(page.locator('#sheets-ribbon-popover')).toBeVisible();
    await page.locator(`.sheets-ribbon-card[data-artwork-id="${artId}"]`).click();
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

    await page.locator('#btn-close-replay').click();
  });
});
