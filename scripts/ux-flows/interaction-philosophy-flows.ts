import { join } from 'node:path';
import { type Browser, type Page, saveActionFilmstrip, type ViewportPreset } from '../lib/agent-harness';
import { dragStroke, type FlowResult, openModeTab, selectSwatch, selectTool } from './types';

function logicalToClient(
  box: { x: number; y: number; width: number; height: number },
  dims: { width: number; height: number },
  lx: number,
  ly: number
): { x: number; y: number } {
  return {
    x: box.x + (lx / dims.width) * box.width,
    y: box.y + (ly / dims.height) * box.height,
  };
}

export async function runEraserCrossRegionAndPlayLayers(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;

  // 1. Multi-layer setup: draw on Create Layer 1, downgrade to Play, verify Play Eraser clears visible L1 paint
  await page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    if (!dbg) return;
    dbg.setTier('create');
    dbg.setActiveLayer(1);
  });
  const blankBox = await page.locator('#studio-canvas').boundingBox();
  if (!blankBox) throw new Error('Missing #studio-canvas boundingBox');
  await selectTool(page, 'marker');
  await selectSwatch(page, 'cobalt');
  await dragStroke(
    page,
    blankBox.x + blankBox.width * 0.25,
    blankBox.y + blankBox.height * 0.5,
    blankBox.x + blankBox.width * 0.75,
    blankBox.y + blankBox.height * 0.5,
    8
  );
  const hashWithL1 = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

  await page.evaluate(() => {
    window.__STUDIO_DEBUG__?.setTier('play');
  });
  await selectTool(page, 'eraser');
  const opacityHiddenForEraser = await page.evaluate(() => {
    const controls = document.getElementById('tier-brush-controls');
    return !controls || controls.hidden || !controls.querySelector('.opacity-chip, input[type="range"]');
  });
  await dragStroke(
    page,
    blankBox.x + blankBox.width * 0.2,
    blankBox.y + blankBox.height * 0.5,
    blankBox.x + blankBox.width * 0.8,
    blankBox.y + blankBox.height * 0.5,
    12
  );
  await page.waitForTimeout(50);
  const hashAfterPlayL1Erase = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const playErasePng = await page.screenshot({ type: 'png' });

  // 2. Load Coloring Book ('animals-puppy'), paint region with Marker, then sweep Eraser across outline
  await page.evaluate(async () => {
    await window.__STUDIO_DEBUG__?.loadColoringPage('animals-puppy');
    window.__STUDIO_DEBUG__?.setStayInsideLines(true);
    window.__STUDIO_DEBUG__?.closeModals();
  });
  await page.waitForTimeout(80);
  const zoomBtn = page.locator('#btn-phone-zoom');
  for (let i = 0; i < 3; i++) {
    if ((await zoomBtn.isVisible()) && (await zoomBtn.getAttribute('aria-pressed')) === 'true') {
      await zoomBtn.click();
    } else {
      break;
    }
  }
  const colorBox = await page.locator('#studio-canvas').boundingBox();
  if (!colorBox) throw new Error('Missing coloring #studio-canvas boundingBox');

  await selectTool(page, 'marker');
  await selectSwatch(page, 'vermilion');
  await dragStroke(
    page,
    colorBox.x + colorBox.width * 0.34,
    colorBox.y + colorBox.height * 0.45,
    colorBox.x + colorBox.width * 0.66,
    colorBox.y + colorBox.height * 0.45,
    10
  );
  const paintedColorPng = await page.screenshot({ type: 'png' });
  const paintedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

  await selectTool(page, 'eraser');
  await dragStroke(
    page,
    colorBox.x + colorBox.width * 0.28,
    colorBox.y + colorBox.height * 0.45,
    colorBox.x + colorBox.width * 0.72,
    colorBox.y + colorBox.height * 0.45,
    14
  );
  await page.waitForTimeout(60);
  const afterSweepPng = await page.screenshot({ type: 'png' });

  const lineartIntactAndClean = await page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    const canvas = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
    if (!dbg || !canvas) return { changedFromPainted: false, darkLinePixels: 0, afterHash: '' };
    const afterHash = dbg.getCanvasPixelHash();
    const cw = canvas.width;
    const ch = canvas.height;
    let darkLinePixels = 0;
    for (let y = Math.round(ch * 0.25); y <= Math.round(ch * 0.75); y += 8) {
      for (let x = Math.round(cw * 0.25); x <= Math.round(cw * 0.75); x += 8) {
        const p = dbg.readCanvasPixel(x, y);
        if (p[0] < 70 && p[1] < 70 && p[2] < 70) darkLinePixels++;
      }
    }
    return { darkLinePixels, afterHash };
  });

  const film = await saveActionFilmstrip(
    browser,
    [
      { label: 'Play Wipes L1 Paint', png: playErasePng },
      { label: 'Painted Coloring Page', png: paintedColorPng },
      { label: 'Cross-Region Sweep (L2 Intact)', png: afterSweepPng },
    ],
    join(outDir, `filmstrip-eraser-${preset.name}.jpg`)
  );

  const passed =
    opacityHiddenForEraser &&
    hashAfterPlayL1Erase !== hashWithL1 &&
    lineartIntactAndClean.afterHash !== paintedHash &&
    lineartIntactAndClean.darkLinePixels >= 4;

  return {
    flow: 'eraser-cross-region-and-play-layers',
    viewport: preset.name,
    passed,
    details: `opHidden=${opacityHiddenForEraser}, playEraseChanged=${hashAfterPlayL1Erase !== hashWithL1}, sweepChanged=${lineartIntactAndClean.afterHash !== paintedHash}, darkInk=${lineartIntactAndClean.darkLinePixels}`,
    filmstripPath: film.path,
    filmstripBytes: film.bytes,
  };
}

export async function runOrientationToggleLockFree(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;

  const box1 = await page.locator('#studio-canvas').boundingBox();
  if (!box1) throw new Error('Missing #studio-canvas boundingBox');
  await selectTool(page, 'marker');
  await selectSwatch(page, 'tangerine');
  await dragStroke(
    page,
    box1.x + box1.width * 0.35,
    box1.y + box1.height * 0.4,
    box1.x + box1.width * 0.65,
    box1.y + box1.height * 0.6,
    8
  );

  const dimsInitial = await page.evaluate(
    () => window.__STUDIO_DEBUG__?.getDimensions() ?? { width: 0, height: 0 }
  );
  const initialPng = await page.screenshot({ type: 'png' });

  // Toggle to Wide Landscape via Craft & Paper Box UI
  await page.locator('#btn-paper-sheet').click();
  await page.locator('#btn-orient-landscape').click();
  await page.locator('#btn-close-paper-popover').click();
  await page.waitForTimeout(60);
  const dimsWide = await page.evaluate(
    () => window.__STUDIO_DEBUG__?.getDimensions() ?? { width: 0, height: 0 }
  );
  const widePng = await page.screenshot({ type: 'png' });

  // Toggle to Tall Portrait via Craft & Paper Box UI
  await page.locator('#btn-paper-sheet').click();
  await page.locator('#btn-orient-portrait').click();
  await page.locator('#btn-close-paper-popover').click();
  await page.waitForTimeout(60);
  const dimsTall = await page.evaluate(
    () => window.__STUDIO_DEBUG__?.getDimensions() ?? { width: 0, height: 0 }
  );
  const tallPng = await page.screenshot({ type: 'png' });

  const film = await saveActionFilmstrip(
    browser,
    [
      { label: `Initial (${dimsInitial.width}x${dimsInitial.height})`, png: initialPng },
      { label: `Wide (${dimsWide.width}x${dimsWide.height})`, png: widePng },
      { label: `Tall (${dimsTall.width}x${dimsTall.height})`, png: tallPng },
    ],
    join(outDir, `filmstrip-orientation-${preset.name}.jpg`)
  );

  const passed = dimsWide.width > dimsWide.height && dimsTall.height > dimsTall.width;

  return {
    flow: 'orientation-toggle-lock-free',
    viewport: preset.name,
    passed,
    details: `wide=${dimsWide.width}x${dimsWide.height}, tall=${dimsTall.width}x${dimsTall.height}`,
    filmstripPath: film.path,
    filmstripBytes: film.bytes,
  };
}

export async function runStickerLivePlacementAndHandoff(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;

  // 1. Open Live Half-Sheet Stickers Drawer and verify live artboard stays visible & roomy
  await openModeTab(page, '#btn-mode-stickers', '#sticker-studio-drawer');
  const stageBox = await page.locator('#studio-canvas').boundingBox();
  await page.locator('.sticker-card-btn').first().click();
  await page.waitForTimeout(60);
  const drawerAndPlacedPng = await page.screenshot({ type: 'png' });
  await page.locator('#btn-close-sticker-studio').click();

  const canvasBox = await page.locator('#studio-canvas').boundingBox();
  if (!canvasBox) throw new Error('Missing #studio-canvas boundingBox');
  const dims = await page.evaluate(
    () => window.__STUDIO_DEBUG__?.getDimensions() ?? { width: 1600, height: 1200 }
  );
  const undoAfterPlace = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);

  // 2. Tap outside selected sticker -> must deselect WITHOUT painting a brush stroke
  const cornerPt = logicalToClient(canvasBox, dims, 80, 80);
  await page.mouse.click(cornerPt.x, cornerPt.y);
  await page.waitForTimeout(50);
  const deleteVisibleAfterDeselect = await page.locator('#btn-sticker-delete').isVisible();
  const undoAfterDeselect = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);

  // 3. Tapping unselected sticker with Crayon (drawer closed) must NOT hijack brush; opening Stickers re-selects!
  const centerPt = logicalToClient(canvasBox, dims, dims.width * 0.5, dims.height * 0.5);
  await page.mouse.click(centerPt.x, centerPt.y);
  await page.waitForTimeout(40);
  const noBrushHijack = !(await page.locator('#btn-sticker-delete').isVisible());

  await openModeTab(page, '#btn-mode-stickers', '#sticker-studio-drawer');
  const canvasBoxWithDrawer = await page.locator('#studio-canvas').boundingBox();
  if (!canvasBoxWithDrawer) throw new Error('Missing canvasBoxWithDrawer');
  const centerWithDrawer = logicalToClient(canvasBoxWithDrawer, dims, dims.width * 0.5, dims.height * 0.5);
  await page.mouse.click(centerWithDrawer.x, centerWithDrawer.y);
  await page.waitForTimeout(40);
  const deleteVisibleOnSelect = await page.locator('#btn-sticker-delete').isVisible();

  await dragStroke(
    page,
    centerWithDrawer.x,
    centerWithDrawer.y,
    centerWithDrawer.x + 50,
    centerWithDrawer.y + 40,
    6
  );
  await page.locator('#btn-close-sticker-studio').click();
  const draggedPng = await page.screenshot({ type: 'png' });

  await openModeTab(page, '#btn-mode-fold', '#fold-studio-dialog[open]');
  await page.locator('#fold-preview-canvas').scrollIntoViewIfNeeded();
  const foldBox = await page.locator('#fold-preview-canvas').boundingBox();
  if (!foldBox) throw new Error('Missing #fold-preview-canvas boundingBox');
  await page.mouse.click(foldBox.x + foldBox.width * 0.56, foldBox.y + foldBox.height * 0.34);
  const liveCutoutValid = await page.locator('#fold-live-unfolded-canvas').isVisible();
  await page.locator('#btn-fold-commit').click();
  await page.waitForTimeout(70);
  const stickerCountWithCutout = await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount() ?? 0);
  const cutoutDropPng = await page.screenshot({ type: 'png' });

  const film = await saveActionFilmstrip(
    browser,
    [
      { label: 'Live Drawer + Placed', png: drawerAndPlacedPng },
      { label: 'Moved Selected L3 Sticker', png: draggedPng },
      { label: 'L3 Cutout Added to Page', png: cutoutDropPng },
    ],
    join(outDir, `filmstrip-live-stickers-${preset.name}.jpg`)
  );

  const canvasRemainedVisible = Boolean(stageBox && stageBox.height >= 120);
  const deselectedCleanly = !deleteVisibleAfterDeselect && undoAfterDeselect === undoAfterPlace;
  const passed =
    canvasRemainedVisible &&
    deselectedCleanly &&
    noBrushHijack &&
    deleteVisibleOnSelect &&
    liveCutoutValid &&
    stickerCountWithCutout === 2;

  return {
    flow: 'sticker-live-placement-and-handoff',
    viewport: preset.name,
    passed,
    details: `canvasH=${Math.round(stageBox?.height ?? 0)}, deselectClean=${deselectedCleanly}, noHijack=${noBrushHijack}, reselect=${deleteVisibleOnSelect}, livePreview=${liveCutoutValid}, count=${stickerCountWithCutout}`,
    filmstripPath: film.path,
    filmstripBytes: film.bytes,
  };
}

export async function runIaModePurityAndSinglePopover(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;

  const isPhonePortrait = preset.width <= 699 && preset.height > preset.width;
  const iaCheck = await page.evaluate(() => {
    const modeBtns = document.querySelectorAll('#studio-mode-switch .mode-pill').length;
    const legacyTabs = document.getElementById('studio-tabs');
    const folioHeader = document.getElementById('folio-header');
    const stageRect = document.getElementById('canvas-stage')?.getBoundingClientRect();
    const safeTop =
      Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-top')) || 0;
    return {
      modeBtns,
      hasLegacyTabs: Boolean(legacyTabs),
      hasPhoneHud: folioHeader?.dataset.hasPhoneHud ?? '',
      canvasTopOffset: stageRect ? Math.round(stageRect.top - safeTop) : 999,
    };
  });
  const cleanPng = await page.screenshot({ type: 'png' });

  // Place a sticker, verify Draw <-> Color mode switch preserves sticker, and check single-popover exclusivity
  await openModeTab(page, '#btn-mode-stickers', '#sticker-studio-drawer');
  await page.locator('.sticker-card-btn').first().click();
  await page.locator('#btn-close-sticker-studio').click();

  if (await page.locator('#btn-color-pot').isVisible()) {
    await page.locator('#btn-color-pot').click();
  }
  await page.locator('#btn-paper-sheet').click();
  await page.waitForTimeout(40);
  const popoverCountWithCraft = await page.evaluate(
    () =>
      Array.from(document.querySelectorAll<HTMLElement>('.desk-popover')).filter((el) => {
        if (el.id === 'desk-menu-popover' && window.innerWidth >= 700 && window.innerHeight >= 451)
          return false;
        if (el.id === 'color-tray-popover' && window.innerWidth >= 700 && window.innerHeight >= 451)
          return false;
        return !el.hidden && getComputedStyle(el).display !== 'none';
      }).length
  );
  const craftOpenPng = await page.screenshot({ type: 'png' });
  await page.locator('#btn-close-paper-popover').click();

  await page.locator('#btn-mode-color').click();
  await page.locator('#coloring-picker-dialog[open]').waitFor({ state: 'visible' });
  await page.locator('#btn-close-coloring-picker').click();
  const stickersAfterModeRoundtrip = await page.evaluate(
    () => window.__STUDIO_DEBUG__?.getStickerCount() ?? 0
  );
  const afterModePng = await page.screenshot({ type: 'png' });

  const film = await saveActionFilmstrip(
    browser,
    [
      { label: `Clean 2-Mode (${iaCheck.canvasTopOffset}px)`, png: cleanPng },
      { label: 'Single Craft Popover', png: craftOpenPng },
      { label: 'Sticker Preserved', png: afterModePng },
    ],
    join(outDir, `filmstrip-ia-purity-${preset.name}.jpg`)
  );

  const phoneBudgetOk =
    !isPhonePortrait || (iaCheck.hasPhoneHud === 'false' && iaCheck.canvasTopOffset <= 124);
  const passed =
    iaCheck.modeBtns === 2 &&
    !iaCheck.hasLegacyTabs &&
    phoneBudgetOk &&
    popoverCountWithCraft <= 1 &&
    stickersAfterModeRoundtrip === 1;

  return {
    flow: 'ia-mode-purity-and-single-popover',
    viewport: preset.name,
    passed,
    details: `modes=${iaCheck.modeBtns}, topPx=${iaCheck.canvasTopOffset}, phoneBudget=${phoneBudgetOk}, openPopovers=${popoverCountWithCraft}, stickers=${stickersAfterModeRoundtrip}`,
    filmstripPath: film.path,
    filmstripBytes: film.bytes,
  };
}
