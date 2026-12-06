import { join } from 'node:path';
import { type Browser, type Page, saveActionFilmstrip, type ViewportPreset } from '../lib/agent-harness';
import { dragStroke, type FlowResult } from './types';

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

  const desktopColorBtn = page.locator('#btn-mode-color');
  if (await desktopColorBtn.isVisible()) {
    await desktopColorBtn.click();
  } else {
    await page.locator('#btn-mode-draw').click();
    await page.locator('#btn-mobile-mode-color').click();
  }
  await page.locator('#coloring-picker-dialog[open]').waitFor({ state: 'visible' });
  const pickerPng = await page.screenshot({ type: 'png' });

  await page.locator('[data-page-id="animals-puppy"]').click();
  await page.locator('#btn-stay-inside[aria-pressed="true"]').waitFor({ state: 'visible' });
  await page.waitForTimeout(80);

  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas boundingBox');

  const regions = await page.evaluate(() => {
    const canvas = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
    const dbg = window.__STUDIO_DEBUG__;
    if (!canvas || !dbg) return null;
    const cw = canvas.width;
    const ch = canvas.height;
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

  const axClient = box.x + (regions.ax / regions.cw) * box.width;
  const ayClient = box.y + (regions.ay / regions.ch) * box.height;
  const bxClient = box.x + (regions.bx / regions.cw) * box.width;
  const byClient = box.y + (regions.by / regions.ch) * box.height;

  const beforeB = await page.evaluate(
    ({ x, y }) => window.__STUDIO_DEBUG__?.readCanvasPixel(x, y) ?? [0, 0, 0, 0],
    { x: regions.bx, y: regions.by }
  );

  await page.locator('[data-tool="marker"]').click();
  await page.locator('[data-swatch-id="vermilion"]').click();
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

  await page.locator('[data-tool="bucket"]').click();
  await page.locator('[data-swatch-id="cobalt"]').click();
  await page.mouse.click(bxClient, byClient);
  await page.waitForTimeout(40);

  const afterBucketB = await page.evaluate(
    ({ x, y }) => window.__STUDIO_DEBUG__?.readCanvasPixel(x, y) ?? [0, 0, 0, 0],
    { x: regions.bx, y: regions.by }
  );
  const regionBBucketFilled = afterBucketB[2] > afterBucketB[0] + 30;
  const coloredPng = await page.screenshot({ type: 'png' });

  await page.locator('#btn-stay-inside').click();
  const stayInsideOff = (await page.locator('#btn-stay-inside').getAttribute('aria-pressed')) === 'false';
  const toggledPng = await page.screenshot({ type: 'png' });

  const filmstrip = await saveActionFilmstrip(
    browser,
    [
      { label: 'Coloring Picker', png: pickerPng },
      { label: 'Stay-Inside + Bucket', png: coloredPng },
      { label: 'Stay-Inside Toggled', png: toggledPng },
    ],
    join(outDir, `filmstrip-coloring-${preset.name}.jpg`)
  );

  const passed =
    topBarNoOverflow && regionAPainted && regionBUnchanged && regionBBucketFilled && stayInsideOff;

  return {
    flow: 'smart-coloring-stay-inside-and-bucket',
    viewport: preset.name,
    passed,
    details: `topBarOK=${topBarNoOverflow}, aPainted=${regionAPainted}, bClean=${regionBUnchanged}, bBucket=${regionBBucketFilled}, toggleOff=${stayInsideOff}`,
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
  await page.locator('#btn-shapes').waitFor({ state: 'visible' });

  const beforeHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const beforePng = await page.screenshot({ type: 'png' });

  await page.locator('[data-swatch-id="sunshine"]').click();
  await page.locator('#btn-shapes').click();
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
