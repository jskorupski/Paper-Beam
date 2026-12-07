import { join } from 'node:path';
import { type Browser, type Page, saveActionFilmstrip, type ViewportPreset } from '../lib/agent-harness';
import { dragStroke, type FlowResult, openBoxControl, openModeTab, selectSwatch, selectTool } from './types';

export async function runSmartColoringStayInsideAndBucket(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;

  const topBarNoOverflow = await page.evaluate(() => {
    const bar = document.getElementById('top-calm-bar');
    if (!bar) return false;
    return bar.scrollWidth <= bar.clientWidth + 2;
  });

  await openModeTab(page, '#btn-mode-color', '#coloring-picker-dialog[open]');
  const pickerPng = await page.screenshot({ type: 'png' });

  await page.locator('[data-page-id="animals-puppy"]').click();
  await page.locator('#btn-stay-inside[aria-pressed="true"]').waitFor({ state: 'visible' });
  const zoomBtn = page.locator('#btn-phone-zoom');
  for (let i = 0; i < 3; i++) {
    if ((await zoomBtn.isVisible()) && (await zoomBtn.getAttribute('aria-pressed')) === 'true') {
      await zoomBtn.click();
    } else {
      break;
    }
  }
  await page.waitForTimeout(80);

  const box = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
  if (!box) throw new Error('Missing getSheetClientRect for coloring canvas');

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

  if (!regions || regions.regA <= 0 || regions.regB <= 0 || regions.bx < 0) {
    throw new Error(`Failed to locate two separated coloring regions: ${JSON.stringify(regions)}`);
  }

  const axClient = box.left + (regions.ax / regions.cw) * box.width;
  const ayClient = box.top + (regions.ay / regions.ch) * box.height;
  const bxClient = box.left + (regions.bx / regions.cw) * box.width;
  const byClient = box.top + (regions.by / regions.ch) * box.height;

  const beforeB = await page.evaluate(
    ({ x, y }) => window.__STUDIO_DEBUG__?.readCanvasPixel(x, y) ?? [0, 0, 0, 0],
    { x: regions.bx, y: regions.by }
  );

  await selectTool(page, 'marker');
  await selectSwatch(page, 'vermilion');
  await dragStroke(page, axClient, ayClient, bxClient, byClient, 10);

  const afterStroke = await page.evaluate(
    ({ ax, ay, bx, by }) => ({
      a: window.__STUDIO_DEBUG__?.readCanvasPixel(ax, ay) ?? [0, 0, 0, 0],
      b: window.__STUDIO_DEBUG__?.readCanvasPixel(bx, by) ?? [0, 0, 0, 0],
    }),
    { ax: regions.ax, ay: regions.ay, bx: regions.bx, by: regions.by }
  );

  const regionAPainted = afterStroke.a[0] > afterStroke.a[2] + 30;
  const regionBUnchanged =
    afterStroke.b[0] === beforeB[0] && afterStroke.b[1] === beforeB[1] && afterStroke.b[2] === beforeB[2];

  // Verify Magic (rainbow_glitter) activates reliably via real touch/tap in Color mode without shifting to Fill,
  // displays Rainbow/Glitter toggles, paints immediately without closing-click swallow, and respects Stay-Inside
  const tapControl = async (loc: ReturnType<Page['locator']>) => {
    const hasTouch = await page.evaluate(() => navigator.maxTouchPoints > 0);
    if (hasTouch) await loc.tap();
    else await loc.click();
  };
  const railMagic = page.locator('#tool-rail .tool-btn[data-tool="rainbow_glitter"]').first();
  if (await railMagic.isVisible()) {
    await tapControl(railMagic);
  } else {
    await tapControl(page.locator('#btn-active-brush'));
    const gridMagic = page.locator('#brush-picker-grid .tool-btn[data-tool="rainbow_glitter"]');
    await gridMagic.waitFor({ state: 'visible' });
    await tapControl(gridMagic);
  }
  await page.waitForTimeout(50);
  const magicUiOk = await page.evaluate(() => {
    const activeTool =
      document.querySelector('#tool-rail .tool-btn.active')?.getAttribute('data-tool') ??
      document.querySelector('#brush-picker-grid .tool-btn.active')?.getAttribute('data-tool');
    const subRow = document.getElementById('rainbow-sub-toggle');
    return {
      activeTool,
      subVisible: Boolean(subRow && !subRow.hidden),
      glitterVisible: Boolean(document.querySelector('[data-rainbow-sub="glitter"]')),
    };
  });
  const isPointOnCanvas = await page.evaluate(
    ({ x, y }) => {
      const top = document.elementFromPoint(x, y);
      return (
        top?.id === 'studio-canvas' || Boolean(top?.closest('#canvas-stage') && !top.closest('.desk-popover'))
      );
    },
    { x: axClient, y: ayClient }
  );
  if (!isPointOnCanvas) {
    await tapControl(page.locator('[data-rainbow-sub="glitter"]'));
    await page.waitForTimeout(30);
  }
  const beforeMagicHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  await dragStroke(page, axClient, ayClient, bxClient, byClient, 8);
  await page.waitForTimeout(40);
  const afterMagic = await page.evaluate(
    ({ x, y }) => ({
      hash: window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '',
      popHidden: document.getElementById('brush-popover')?.hidden ?? true,
      b: window.__STUDIO_DEBUG__?.readCanvasPixel(x, y) ?? [0, 0, 0, 0],
    }),
    { x: regions.bx, y: regions.by }
  );
  const magicActivatedOk =
    magicUiOk.activeTool === 'rainbow_glitter' &&
    magicUiOk.subVisible &&
    magicUiOk.glitterVisible &&
    afterMagic.hash !== beforeMagicHash &&
    afterMagic.popHidden &&
    afterMagic.b[0] === beforeB[0] &&
    afterMagic.b[1] === beforeB[1] &&
    afterMagic.b[2] === beforeB[2];

  // Verify Rainbow Swirl swatch keeps active highlight on tap
  const swirlLoc = page.locator('[data-swatch-id="rainbow-swirl"]').first();
  if (!(await swirlLoc.isVisible())) {
    const pot = page.locator('#btn-color-pot');
    if (await pot.isVisible()) await tapControl(pot);
  }
  await swirlLoc.waitFor({ state: 'visible' });
  await tapControl(swirlLoc);
  await page.waitForTimeout(40);
  const swirlActive =
    (await page.locator('[data-swatch-id="rainbow-swirl"]').first().getAttribute('aria-pressed')) === 'true';

  await selectTool(page, 'bucket');
  await selectSwatch(page, 'cobalt');
  await page.mouse.click(bxClient, byClient);
  await page.waitForTimeout(40);

  const afterBucketB = await page.evaluate(
    ({ x, y }) => window.__STUDIO_DEBUG__?.readCanvasPixel(x, y) ?? [0, 0, 0, 0],
    { x: regions.bx, y: regions.by }
  );
  const regionBBucketFilled = afterBucketB[2] > afterBucketB[0] + 30;

  // Verify identical repeat tap does not push duplicate undo entry (ZORDER-BLEND-01)
  const undoBeforeRepeat = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
  await page.mouse.click(bxClient, byClient);
  await page.waitForTimeout(40);
  const undoAfterRepeat = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
  const noOpRepeatClean = undoAfterRepeat === undoBeforeRepeat;

  // Verify re-filling existing Cobalt region with Vermilion replaces top fill cleanly beneath L2 ink
  await selectSwatch(page, 'vermilion');
  await page.mouse.click(bxClient, byClient);
  await page.waitForTimeout(40);
  const afterRefillB = await page.evaluate(
    ({ x, y }) => window.__STUDIO_DEBUG__?.readCanvasPixel(x, y) ?? [0, 0, 0, 0],
    { x: regions.bx, y: regions.by }
  );
  const regionBRefilled = afterRefillB[0] > afterRefillB[2] + 30;
  const coloredPng = await page.screenshot({ type: 'png' });

  await page.locator('#btn-stay-inside').click();
  const stayInsideOff = (await page.locator('#btn-stay-inside').getAttribute('aria-pressed')) === 'false';
  const toggledPng = await page.screenshot({ type: 'png' });

  const filmstrip = await saveActionFilmstrip(
    browser,
    [
      { label: 'Coloring Picker', png: pickerPng },
      { label: 'Stay-Inside + Refill', png: coloredPng },
      { label: 'Stay-Inside Toggled', png: toggledPng },
    ],
    join(outDir, `filmstrip-coloring-${preset.name}.jpg`)
  );

  const passed =
    topBarNoOverflow &&
    regionAPainted &&
    regionBUnchanged &&
    magicActivatedOk &&
    swirlActive &&
    regionBBucketFilled &&
    noOpRepeatClean &&
    regionBRefilled &&
    stayInsideOff;

  return {
    flow: 'smart-coloring-stay-inside-and-bucket',
    viewport: preset.name,
    passed,
    details: `topBarOK=${topBarNoOverflow}, aPainted=${regionAPainted}, bClean=${regionBUnchanged}, magicOK=${magicActivatedOk}(${magicUiOk.activeTool}), swirl=${swirlActive}, bBucket=${regionBBucketFilled}, noOpClean=${noOpRepeatClean}, bRefill=${regionBRefilled}, toggleOff=${stayInsideOff}`,
    filmstripPath: filmstrip.path,
    filmstripBytes: filmstrip.bytes,
  };
}

export async function runShapesAndSceneStamps(ctx: {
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

  const beforeHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const beforePng = await page.screenshot({ type: 'png' });

  await selectSwatch(page, 'sunshine');
  await openBoxControl(page, '#btn-shapes');
  await page.locator('[data-shape-stamp="star"]').waitFor({ state: 'visible' });
  await page.locator('[data-shape-stamp="star"]').click();

  let afterStampHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  if (afterStampHash === beforeHash) {
    const box = await page.locator('#studio-canvas').boundingBox();
    if (!box) throw new Error('Missing #studio-canvas boundingBox');
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.waitForTimeout(40);
    afterStampHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  }
  const midPng = await page.screenshot({ type: 'png' });

  await page.locator('#btn-undo').click();
  await page.waitForTimeout(40);
  const afterUndoHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const afterPng = await page.screenshot({ type: 'png' });

  const filmstrip = await saveActionFilmstrip(
    browser,
    [
      { label: 'Create Tier Ready', png: beforePng },
      { label: 'Star Stamped', png: midPng },
      { label: 'After Undo', png: afterPng },
    ],
    join(outDir, `filmstrip-shapes-${preset.name}.jpg`)
  );

  const stampedDiff = afterStampHash !== beforeHash;
  const undoRestored = afterUndoHash === beforeHash;

  return {
    flow: 'shapes-and-scene-stamps',
    viewport: preset.name,
    passed: stampedDiff && undoRestored,
    details: `stampedDiff=${stampedDiff}, undoRestored=${undoRestored}`,
    filmstripPath: filmstrip.path,
    filmstripBytes: filmstrip.bytes,
  };
}
