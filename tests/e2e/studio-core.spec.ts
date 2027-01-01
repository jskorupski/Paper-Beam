import {
  dragStroke,
  openCreativeMode,
  openReplayModal,
  requireBox,
  requireSheetRect,
  selectSwatch,
  selectToolIfInactive,
  waitForLayoutSettle,
  waitForReplayComplete,
  waitForStudioReady,
} from './helpers/studio-e2e-helpers';
import { expect, test } from './helpers/studio-fixture';

test.describe('PaperBeam Studio Core Flows', () => {
  test('freehand crayon/watercolor strokes, undo/redo, visual clear confirm, and 1-tap undo rescue', async ({
    page,
  }) => {
    await waitForStudioReady(page);
    const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    await expect(page.locator('#btn-clear-trigger')).toBeDisabled();

    const canvasBox = await requireBox(page);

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
    await expect(page.locator('#btn-clear-trigger')).toBeEnabled();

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
  });

  test('smart coloring No Spill locks first region and Magic Bucket always obeys lines cleanly', async ({
    page,
  }) => {
    await waitForStudioReady(page);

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

    const sheetRect = await requireSheetRect(page);
    const regions = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return null;
      const { width: cw, height: ch } = dbg.getDimensions();
      const isPaperInterior = (x: number, y: number): boolean => {
        const px = dbg.readCanvasPixel(x, y);
        return px[0] > 200 && px[1] > 200 && px[2] > 200;
      };
      for (const yf of [0.34, 0.45, 0.54, 0.62]) {
        const cy = Math.round(ch * yf);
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
        if (regA <= 0) continue;
        for (let x = ax - 16; x >= Math.round(cw * 0.08); x -= 8) {
          const candidate = dbg.getColoringRegionAt(x, cy);
          if (candidate > 0 && candidate !== regA && isPaperInterior(x, cy)) {
            return { cw, ch, ax, ay: cy, regA, bx: x, by: cy, regB: candidate };
          }
        }
      }
      return { cw, ch, ax: -1, ay: -1, regA: 0, bx: -1, by: -1, regB: 0 };
    });

    if (!regions) throw new Error('Failed to sample coloring regions');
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
  });

  test('Play tier shows Brights and Softs tabs (Mix hidden); Replay preserves crayon, marker, and eraser pixel removal', async ({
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

    // 2. Draw with crayon -> switch to marker -> switch to eraser -> verify pixel removal & Movie Replay
    const sr = await requireSheetRect(page);
    const strokeFrac = (x0: number, y0: number, x1: number, y1: number) =>
      dragStroke(
        page,
        sr.left + sr.width * x0,
        sr.top + sr.height * y0,
        sr.left + sr.width * x1,
        sr.top + sr.height * y1
      );

    await selectToolIfInactive(page, 'crayon');
    await selectSwatch(page, 'vermilion');
    await strokeFrac(0.25, 0.42, 0.75, 0.42);
    const beforeErase = await page.evaluate(() => {
      const d = window.__STUDIO_DEBUG__;
      if (!d) return [255, 255, 255, 255];
      const { width: w, height: h } = d.getDimensions();
      return d.readCanvasPixel(Math.round(w * 0.45), Math.round(h * 0.42));
    });
    expect(beforeErase[0], 'Vermilion crayon painted before erase').toBeGreaterThan(beforeErase[2] + 35);

    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'cyan');
    await strokeFrac(0.25, 0.58, 0.75, 0.58);

    await selectToolIfInactive(page, 'eraser');
    await strokeFrac(0.45, 0.34, 0.45, 0.66);
    await waitForLayoutSettle(page);
    const afterErase = await page.evaluate(() => {
      const d = window.__STUDIO_DEBUG__;
      if (!d) return null;
      const { width: w, height: h } = d.getDimensions();
      return {
        erased: d.readCanvasPixel(Math.round(w * 0.45), Math.round(h * 0.42)),
        intact: d.readCanvasPixel(Math.round(w * 0.66), Math.round(h * 0.42)),
      };
    });
    expect(afterErase?.erased[0] ?? 0, 'Erased intersection returned to paper').toBeGreaterThan(230);
    expect(afterErase?.erased[2] ?? 0).toBeGreaterThan(220);
    expect(afterErase?.intact[0] ?? 0, 'Untouched crayon stays painted').toBeGreaterThan(
      (afterErase?.intact[2] ?? 0) + 35
    );

    await openReplayModal(page);
    await page.locator('[data-replay-speed="4"]').click();
    await waitForReplayComplete(page, 3);
    const rm = await page.evaluate(() => {
      const scrub = document.getElementById('replay-scrubber') as HTMLInputElement | null;
      const rcEl = document.getElementById('replay-canvas') as HTMLCanvasElement | null;
      const rctx = rcEl?.getContext('2d');
      const px = (xf: number, yf: number) =>
        rcEl && rctx
          ? Array.from(
              rctx.getImageData(Math.round(rcEl.width * xf), Math.round(rcEl.height * yf), 1, 1).data
            )
          : [0, 0, 0, 0];
      return {
        maxOps: Number(scrub?.max ?? '0'),
        replayW: rcEl?.getBoundingClientRect().width ?? 0,
        stageW: document.getElementById('canvas-stage')?.getBoundingClientRect().width ?? 0,
        vw: window.innerWidth,
        erasedPx: px(0.45, 0.42),
        intactPx: px(0.66, 0.42),
      };
    });
    expect(rm.maxOps).toBeGreaterThanOrEqual(3);
    expect(rm.erasedPx[0], 'Replay preserves erased gap').toBeGreaterThan(230);
    expect(rm.erasedPx[2]).toBeGreaterThan(220);
    expect(rm.intactPx[0], 'Replay preserves untouched vermilion').toBeGreaterThan(rm.intactPx[2] + 35);
    expect(rm.replayW).toBeGreaterThanOrEqual((rm.vw < 700 ? rm.vw : rm.stageW) * 0.8);
    await page.locator('#btn-close-replay').click();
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

    const box = await requireBox(page);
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
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? -1))
      .toBe(0);
    await waitForLayoutSettle(page);

    const afterOutsideUpHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(afterOutsideUpHash).not.toBe(cleanHash);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBeGreaterThanOrEqual(1);

    // 3. Color another stroke and dispatch synthetic lostpointercapture(0,0) before pointerup -> committed with zero (0,0) streak
    const beforeLostCaptureRay = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return null;
      const { width: w, height: h } = dbg.getDimensions();
      return [
        dbg.readCanvasPixel(4, 4),
        dbg.readCanvasPixel(Math.round(w * 0.12), Math.round(h * 0.12)),
        dbg.readCanvasPixel(Math.round(w * 0.24), Math.round(h * 0.24)),
      ];
    });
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
          clientX: 0,
          clientY: 0,
          buttons: 0,
        })
      );
    });
    await page.mouse.up();
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? -1))
      .toBe(0);
    await expect(page.locator('#app-shell')).toHaveAttribute('data-stroke-active', 'false');

    const afterLostCaptureRay = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return null;
      const { width: w, height: h } = dbg.getDimensions();
      return [
        dbg.readCanvasPixel(4, 4),
        dbg.readCanvasPixel(Math.round(w * 0.12), Math.round(h * 0.12)),
        dbg.readCanvasPixel(Math.round(w * 0.24), Math.round(h * 0.24)),
      ];
    });
    expect(afterLostCaptureRay).toEqual(beforeLostCaptureRay);

    const afterLostCaptureHash = await page.evaluate(
      () => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? ''
    );
    expect(afterLostCaptureHash).not.toBe(afterOutsideUpHash);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0)).toBeGreaterThanOrEqual(2);
  });
});
