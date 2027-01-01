import { join } from 'node:path';
import { type Browser, type Page, saveActionFilmstrip, type ViewportPreset } from '../lib/agent-harness';
import {
  dragStroke,
  type FlowResult,
  openBoxControl,
  openModeTab,
  selectSwatch,
  selectTool,
  waitForLayoutSettle,
} from './types';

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

  await openModeTab(page, '#btn-quick-new-sheet', '#coloring-picker-dialog[open]');
  const unifiedChooserOk = await page.evaluate(() => {
    const hasBlank = document.querySelectorAll('[data-sheet-choice="blank"]').length === 1;
    const hasRandom = document.querySelectorAll('[data-sheet-choice="random"]').length === 1;
    const pageCount = document.querySelectorAll(
      '#coloring-pages-grid .coloring-card-btn[data-page-id]'
    ).length;
    const noThemeTabs = document.getElementById('coloring-theme-tabs') === null;
    return hasBlank && hasRandom && pageCount === 36 && noThemeTabs;
  });
  const pickerPng = await page.screenshot({ type: 'png' });

  await page.locator('[data-page-id="animals-puppy"]').click();
  await page.locator('#btn-stay-inside[aria-pressed="true"]').waitFor({ state: 'visible' });
  const noSpillLabelOn = (await page.locator('#stay-inside-label').textContent()) === 'No Spill: ON';
  const zoomBtn = page.locator('#btn-phone-zoom');
  for (let i = 0; i < 3; i++) {
    if ((await zoomBtn.isVisible()) && (await zoomBtn.getAttribute('aria-pressed')) === 'true') {
      await zoomBtn.click();
    } else {
      break;
    }
  }
  await page.waitForFunction(
    () =>
      window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() === 'animals-puppy' &&
      (window.__STUDIO_DEBUG__?.getZoom?.() ?? 1) <= 1.01
  );
  await waitForLayoutSettle(page);

  const box = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
  if (!box) throw new Error('Missing getSheetClientRect for coloring canvas');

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
    const sizeBtn = page.locator('#btn-rail-brush-size');
    if (await sizeBtn.isVisible()) {
      await tapControl(sizeBtn);
    } else if (!(await page.locator('#brush-popover').isVisible())) {
      await tapControl(railMagic);
    }
  } else {
    await tapControl(page.locator('#btn-active-brush'));
    const gridMagic = page.locator('#brush-picker-grid .tool-btn[data-tool="rainbow_glitter"]');
    await gridMagic.waitFor({ state: 'visible' });
    await tapControl(gridMagic);
  }
  await page.locator('#rainbow-sub-toggle').waitFor({ state: 'visible' });
  await waitForLayoutSettle(page);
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
  const beforeMagicHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  let dismissClean = true;
  if (!isPointOnCanvas) {
    await tapControl(page.locator('[data-rainbow-sub="glitter"]'));
    await page.locator('[data-rainbow-sub="glitter"][aria-pressed="true"]').waitFor({ state: 'visible' });
    await waitForLayoutSettle(page);
  } else {
    // Tapping canvas while #brush-popover is open must dismiss cleanly without painting a stray mark
    await page.mouse.click(axClient, ayClient);
    await page.locator('#brush-popover').waitFor({ state: 'hidden' });
    await waitForLayoutSettle(page);
    const afterDismiss = await page.evaluate(() => ({
      hash: window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '',
      popHidden: document.getElementById('brush-popover')?.hidden ?? true,
    }));
    dismissClean = afterDismiss.popHidden && afterDismiss.hash === beforeMagicHash;
  }
  await dragStroke(page, axClient, ayClient, bxClient, byClient, 8);
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? -1) === 0);
  await waitForLayoutSettle(page);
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
    dismissClean &&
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
  await waitForLayoutSettle(page);
  const swirlActive =
    (await page.locator('[data-swatch-id="rainbow-swirl"]').first().getAttribute('aria-pressed')) === 'true';

  await selectTool(page, 'bucket');
  await selectSwatch(page, 'cobalt');
  const undoBeforeBucket1 = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
  await page.mouse.click(bxClient, byClient);
  await page.waitForFunction(
    (prev) => (window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0) > prev,
    undoBeforeBucket1
  );
  await waitForLayoutSettle(page);

  const afterBucketB = await page.evaluate(
    ({ x, y }) => window.__STUDIO_DEBUG__?.readCanvasPixel(x, y) ?? [0, 0, 0, 0],
    { x: regions.bx, y: regions.by }
  );
  const regionBBucketFilled = afterBucketB[2] > afterBucketB[0] + 30;

  // Verify identical repeat tap does not push duplicate undo entry (ZORDER-BLEND-01)
  const undoBeforeRepeat = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
  await page.mouse.click(bxClient, byClient);
  await waitForLayoutSettle(page);
  const undoAfterRepeat = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
  const noOpRepeatClean = undoAfterRepeat === undoBeforeRepeat;

  // Verify re-filling existing Cobalt region with Vermilion replaces top fill cleanly beneath L2 ink
  await selectSwatch(page, 'vermilion');
  const undoBeforeRefill = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
  await page.mouse.click(bxClient, byClient);
  await page.waitForFunction(
    (prev) => (window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0) > prev,
    undoBeforeRefill
  );
  await waitForLayoutSettle(page);
  const afterRefillB = await page.evaluate(
    ({ x, y }) => window.__STUDIO_DEBUG__?.readCanvasPixel(x, y) ?? [0, 0, 0, 0],
    { x: regions.bx, y: regions.by }
  );
  const regionBRefilled = afterRefillB[0] > afterRefillB[2] + 30;
  const coloredPng = await page.screenshot({ type: 'png' });

  await page.locator('#btn-stay-inside').click();
  const stayInsideOff = (await page.locator('#btn-stay-inside').getAttribute('aria-pressed')) === 'false';
  const noSpillLabelOff = (await page.locator('#stay-inside-label').textContent()) === 'No Spill: OFF';
  // Verify Paint Bucket STILL obeys coloring outlines even when brush No Spill is OFF
  const bBeforeOffBucket = await page.evaluate(
    ({ x, y }) => window.__STUDIO_DEBUG__?.readCanvasPixel(x, y) ?? [0, 0, 0, 0],
    { x: regions.bx, y: regions.by }
  );
  await selectTool(page, 'bucket');
  await selectSwatch(page, 'cyan');
  const undoBeforeOffBucket = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
  await page.mouse.click(axClient, ayClient);
  await page.waitForFunction(
    (prev) => (window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0) > prev,
    undoBeforeOffBucket
  );
  await waitForLayoutSettle(page);
  const aAfterOffBucket = await page.evaluate(
    ({ x, y }) => window.__STUDIO_DEBUG__?.readCanvasPixel(x, y) ?? [0, 0, 0, 0],
    { x: regions.ax, y: regions.ay }
  );
  const bAfterOffBucket = await page.evaluate(
    ({ x, y }) => window.__STUDIO_DEBUG__?.readCanvasPixel(x, y) ?? [0, 0, 0, 0],
    { x: regions.bx, y: regions.by }
  );
  const bucketObeyedWithOff =
    aAfterOffBucket[2] > aAfterOffBucket[0] + 30 &&
    Math.abs(bAfterOffBucket[0] - bBeforeOffBucket[0]) <= 2 &&
    Math.abs(bAfterOffBucket[2] - bBeforeOffBucket[2]) <= 2;
  const toggledPng = await page.screenshot({ type: 'png' });

  const filmstrip = await saveActionFilmstrip(
    browser,
    [
      { label: 'New Sheet Chooser', png: pickerPng },
      { label: 'No Spill + Refill', png: coloredPng },
      { label: 'No Spill OFF + Bucket Neat', png: toggledPng },
    ],
    join(outDir, `filmstrip-coloring-${preset.name}.jpg`)
  );

  const passed =
    topBarNoOverflow &&
    unifiedChooserOk &&
    noSpillLabelOn &&
    regionAPainted &&
    regionBUnchanged &&
    magicActivatedOk &&
    swirlActive &&
    regionBBucketFilled &&
    noOpRepeatClean &&
    regionBRefilled &&
    stayInsideOff &&
    noSpillLabelOff &&
    bucketObeyedWithOff;

  return {
    flow: 'smart-coloring-stay-inside-and-bucket',
    viewport: preset.name,
    passed,
    details: `topBarOK=${topBarNoOverflow}, chooser=${unifiedChooserOk}, labels=${noSpillLabelOn}/${noSpillLabelOff}, aPainted=${regionAPainted}, bClean=${regionBUnchanged}, magicOK=${magicActivatedOk}(${magicUiOk.activeTool}), swirl=${swirlActive}, bBucket=${regionBBucketFilled}, noOpClean=${noOpRepeatClean}, bRefill=${regionBRefilled}, bucketObeyOff=${bucketObeyedWithOff}`,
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
    window.__STUDIO_DEBUG__?.setTier('play');
  });
  await page.locator('#app-shell[data-tier="play"]').waitFor({ state: 'attached' });
  await openBoxControl(page, '#btn-shapes');
  await page.locator('[data-shape-mode="trail"].active').waitFor({ state: 'visible' });
  await page.locator('[data-shape-size="m"].active').waitFor({ state: 'visible' });
  const playSizesVisible =
    (await page.locator('[data-shape-size="s"]').isVisible()) &&
    (await page.locator('[data-shape-size="l"]').isVisible());
  await page.locator('[data-shape-size="l"]').click();
  await page.locator('[data-shape-size="l"].active').waitFor({ state: 'visible' });
  const playPopoverPng = await page.screenshot({ type: 'png' });
  const playShapeInvariantsOk =
    playSizesVisible &&
    (await page.locator('[data-shape-style="fill"]').isVisible()) &&
    (await page.locator('[data-shape-style="outline"]').isVisible()) &&
    !(await page.locator('[data-shape-mode="grow"]').isVisible());
  await page.locator('#btn-close-shapes-popover').click();

  await page.evaluate(() => {
    window.__STUDIO_DEBUG__?.setTier('create');
  });
  await page.locator('#app-shell[data-tier="create"]').waitFor({ state: 'attached' });
  await waitForLayoutSettle(page);

  const beforeHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

  await selectSwatch(page, 'sunshine');
  await openBoxControl(page, '#btn-shapes');
  await page.locator('[data-shape-mode="grow"].active').waitFor({ state: 'visible' });
  const createHidesPlayControls =
    !(await page.locator('[data-shape-mode="stamp"]').isVisible()) &&
    !(await page.locator('[data-shape-size="m"]').isVisible());
  await page.locator('[data-shape-stamp="star"]').waitFor({ state: 'visible' });
  await page.locator('[data-shape-stamp="star"]').click();
  const pillActiveOk = await page.locator('#shape-active-pill').isVisible();

  const canvasBox = await page.locator('#studio-canvas').boundingBox();
  if (!canvasBox) throw new Error('Missing #studio-canvas boundingBox');
  const undoBeforeTap = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
  await page.mouse.click(canvasBox.x + canvasBox.width * 0.35, canvasBox.y + canvasBox.height * 0.45);
  await page.waitForFunction((prev) => (window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0) > prev, undoBeforeTap);
  await waitForLayoutSettle(page);
  const afterTapHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const tapPng = await page.screenshot({ type: 'png' });

  // Switch to Outline + Drag-to-size circle
  await openBoxControl(page, '#btn-shapes');
  await page.locator('[data-shape-style="outline"]').click();
  await page.locator('[data-shape-stamp="circle"]').click();
  const undoBeforeDrag = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
  await dragStroke(
    page,
    canvasBox.x + canvasBox.width * 0.52,
    canvasBox.y + canvasBox.height * 0.38,
    canvasBox.x + canvasBox.width * 0.72,
    canvasBox.y + canvasBox.height * 0.58,
    8
  );
  await page.waitForFunction((prev) => (window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0) > prev, undoBeforeDrag);
  await waitForLayoutSettle(page);
  const afterDragHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

  // Switch to Trail mode + Heart trail + single-step Undo restore
  await openBoxControl(page, '#btn-shapes');
  await page.locator('[data-shape-style="fill"]').click();
  await page.locator('[data-shape-mode="trail"]').click();
  await page.locator('[data-shape-stamp="heart"]').click();
  const undoBeforeTrail = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
  await dragStroke(
    page,
    canvasBox.x + canvasBox.width * 0.25,
    canvasBox.y + canvasBox.height * 0.72,
    canvasBox.x + canvasBox.width * 0.75,
    canvasBox.y + canvasBox.height * 0.72,
    12
  );
  await page.waitForFunction(
    (prev) => (window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0) > prev,
    undoBeforeTrail
  );
  await waitForLayoutSettle(page);
  const afterTrailHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const midPng = await page.screenshot({ type: 'png' });

  // Disarm Shapes via floating HUD pill, then Undo trail in ONE tap, then Undo circle & star back to blank
  await page.locator('#btn-shape-pill-disarm').click();
  const pillDisarmedOk = !(await page.locator('#shape-active-pill').isVisible());
  await page.locator('#btn-undo').click();
  await waitForLayoutSettle(page);
  const afterTrailUndoHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  await page.locator('#btn-undo').click();
  await page.locator('#btn-undo').click();
  await waitForLayoutSettle(page);
  const afterUndoHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

  // Regression guard: active Shape Trail dragged right over a placed sticker must not hijack sticker
  await openModeTab(page, '#btn-mode-stickers', '#sticker-studio-drawer');
  await page.locator('.sticker-card-btn').first().click();
  await page.locator('#btn-close-sticker-studio').click();
  await page.locator('#sticker-studio-drawer').waitFor({ state: 'hidden' });
  await waitForLayoutSettle(page);
  const beforeOverStickerHash = await page.evaluate(
    () => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? ''
  );
  await openBoxControl(page, '#btn-shapes');
  await page.locator('[data-shape-mode="trail"]').click();
  await page.locator('[data-shape-stamp="star"]').click();
  await dragStroke(
    page,
    canvasBox.x + canvasBox.width * 0.5,
    canvasBox.y + canvasBox.height * 0.5,
    canvasBox.x + canvasBox.width * 0.82,
    canvasBox.y + canvasBox.height * 0.52,
    10
  );
  await waitForLayoutSettle(page);
  const overStickerTrailOk = await page.evaluate((prev) => {
    const curHash = window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '';
    const deleteHidden = document.getElementById('btn-sticker-delete')?.hidden !== false;
    return curHash !== prev && deleteHidden;
  }, beforeOverStickerHash);
  await selectTool(page, 'crayon');
  await page.locator('#btn-undo').click();
  const afterPng = await page.screenshot({ type: 'png' });

  // Verify Shapes Trail mirrors symmetrically when Mirror X is ON and undoes cleanly
  await page.evaluate(() => window.__STUDIO_DEBUG__?.setSymmetryMode('mirror_x'));
  await openBoxControl(page, '#btn-shapes');
  await page.locator('[data-shape-mode="trail"]').click();
  await page.locator('[data-shape-stamp="circle"]').click();
  const symBefore = await page.evaluate(() => {
    const hash = window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '';
    const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return { hash, roi: [] as number[] };
    const x0 = Math.round(c.width * 0.16);
    const x1 = Math.round(c.width * 0.3);
    const y0 = Math.max(0, Math.round(c.height * 0.4) - 30);
    const y1 = Math.min(c.height - 1, Math.round(c.height * 0.4) + 30);
    const img = ctx.getImageData(x0, y0, Math.max(1, x1 - x0 + 1), Math.max(1, y1 - y0 + 1)).data;
    const roi: number[] = [];
    for (let i = 0; i < img.length; i += 16) roi.push(img[i] ?? 0, img[i + 1] ?? 0, img[i + 2] ?? 0);
    return { hash, roi };
  });
  await dragStroke(
    page,
    canvasBox.x + canvasBox.width * 0.72,
    canvasBox.y + canvasBox.height * 0.35,
    canvasBox.x + canvasBox.width * 0.82,
    canvasBox.y + canvasBox.height * 0.45,
    6
  );
  await waitForLayoutSettle(page);
  const symShapeMirroredOk = await page.evaluate((baseRoi) => {
    const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
    const ctx = c?.getContext('2d');
    if (!c || !ctx || baseRoi.length === 0) return false;
    const x0 = Math.round(c.width * 0.16);
    const x1 = Math.round(c.width * 0.3);
    const y0 = Math.max(0, Math.round(c.height * 0.4) - 30);
    const y1 = Math.min(c.height - 1, Math.round(c.height * 0.4) + 30);
    const img = ctx.getImageData(x0, y0, Math.max(1, x1 - x0 + 1), Math.max(1, y1 - y0 + 1)).data;
    let changedSamples = 0;
    for (let i = 0, k = 0; i < img.length && k + 2 < baseRoi.length; i += 16, k += 3) {
      const delta =
        Math.abs((img[i] ?? 0) - baseRoi[k]) +
        Math.abs((img[i + 1] ?? 0) - baseRoi[k + 1]) +
        Math.abs((img[i + 2] ?? 0) - baseRoi[k + 2]);
      if (delta >= 30) changedSamples++;
    }
    return changedSamples >= 3;
  }, symBefore.roi);
  await page.locator('#btn-undo').click();
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getSymmetryGuideOpacity?.() ?? 0) < 0.01, {
    timeout: 1500,
  });
  await waitForLayoutSettle(page);
  const symShapeUndoClean =
    (await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')) === symBefore.hash;
  await page.evaluate(() => window.__STUDIO_DEBUG__?.setSymmetryMode('none'));
  await selectTool(page, 'crayon');

  const filmstrip = await saveActionFilmstrip(
    browser,
    [
      { label: 'Play Shapes + Sizes', png: playPopoverPng },
      { label: 'Tap Shape Stamp', png: tapPng },
      { label: 'Drag + Shape Trail', png: midPng },
      { label: 'Over-Sticker Trail', png: afterPng },
    ],
    join(outDir, `filmstrip-shapes-${preset.name}.jpg`)
  );

  const stampedDiff =
    afterTapHash !== beforeHash && afterDragHash !== afterTapHash && afterTrailHash !== afterDragHash;
  const trailSingleUndo = afterTrailUndoHash === afterDragHash;
  const undoRestored = afterUndoHash === beforeHash;

  return {
    flow: 'shapes-and-scene-stamps',
    viewport: preset.name,
    passed:
      playShapeInvariantsOk &&
      createHidesPlayControls &&
      pillActiveOk &&
      pillDisarmedOk &&
      stampedDiff &&
      trailSingleUndo &&
      undoRestored &&
      overStickerTrailOk &&
      symShapeMirroredOk &&
      symShapeUndoClean,
    details: `playOk=${playShapeInvariantsOk}, createHide=${createHidesPlayControls}, pill=${pillActiveOk}/${pillDisarmedOk}, stampedDiff=${stampedDiff}, trailUndo=${trailSingleUndo}, undoRestored=${undoRestored}, overStickerTrail=${overStickerTrailOk}, symShape=${symShapeMirroredOk}/${symShapeUndoClean}`,
    filmstripPath: filmstrip.path,
    filmstripBytes: filmstrip.bytes,
  };
}
