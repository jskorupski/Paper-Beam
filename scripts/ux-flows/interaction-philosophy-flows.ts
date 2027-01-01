import { join } from 'node:path';
import {
  captureSheetFrame,
  dragStroke,
  type FlowContext,
  type FlowResult,
  openModeTab,
  saveFlowFilmstrip,
  selectSwatch,
  selectTool,
  waitForLayoutSettle,
} from './types';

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

export async function runEraserCrossRegionAndPlayLayers(ctx: FlowContext): Promise<FlowResult> {
  const { page, preset, outDir } = ctx;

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
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? -1) === 0);
  await waitForLayoutSettle(page);
  const hashAfterPlayL1Erase = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const playErasePng = await captureSheetFrame(page);

  // 2. Load Coloring Book ('animals-puppy'), paint region with Marker, then sweep Eraser across outline
  await page.evaluate(async () => {
    await window.__STUDIO_DEBUG__?.loadColoringPage('animals-puppy');
    window.__STUDIO_DEBUG__?.setStayInsideLines(true);
    window.__STUDIO_DEBUG__?.closeModals();
  });
  await page.waitForFunction(() => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() === 'animals-puppy');
  await waitForLayoutSettle(page);
  const zoomBtn = page.locator('#btn-phone-zoom');
  for (let i = 0; i < 3; i++) {
    if ((await zoomBtn.isVisible()) && (await zoomBtn.getAttribute('aria-pressed')) === 'true') {
      await zoomBtn.click();
    } else {
      break;
    }
  }
  const colorBox = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
  if (!colorBox) throw new Error('Missing coloring getSheetClientRect');

  await selectTool(page, 'marker');
  await selectSwatch(page, 'vermilion');
  await dragStroke(
    page,
    colorBox.left + colorBox.width * 0.34,
    colorBox.top + colorBox.height * 0.45,
    colorBox.left + colorBox.width * 0.66,
    colorBox.top + colorBox.height * 0.45,
    10
  );
  const paintedColorPng = await captureSheetFrame(page);
  const paintedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

  await selectTool(page, 'eraser');
  await dragStroke(
    page,
    colorBox.left + colorBox.width * 0.28,
    colorBox.top + colorBox.height * 0.45,
    colorBox.left + colorBox.width * 0.72,
    colorBox.top + colorBox.height * 0.45,
    14
  );
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? -1) === 0);
  await waitForLayoutSettle(page);
  const afterSweepPng = await captureSheetFrame(page);

  const lineartIntactAndClean = await page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    if (!dbg) return { darkLinePixels: 0, afterHash: '' };
    const afterHash = dbg.getCanvasPixelHash();
    const { width: cw, height: ch } = dbg.getDimensions();
    let darkLinePixels = 0;
    for (let y = Math.round(ch * 0.25); y <= Math.round(ch * 0.75); y += 8) {
      for (let x = Math.round(cw * 0.25); x <= Math.round(cw * 0.75); x += 8) {
        const p = dbg.readCanvasPixel(x, y);
        if (p[0] < 70 && p[1] < 70 && p[2] < 70) darkLinePixels++;
      }
    }
    return { darkLinePixels, afterHash };
  });

  const film = await saveFlowFilmstrip(
    ctx,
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

export async function runStickerLivePlacementAndHandoff(ctx: FlowContext): Promise<FlowResult> {
  const { page, preset, outDir } = ctx;

  // 1. Open Live Half-Sheet Stickers Drawer and verify live artboard stays visible & roomy
  await openModeTab(page, '#btn-mode-stickers', '#sticker-studio-drawer');
  const stageBox = await page.locator('#studio-canvas').boundingBox();
  await page.locator('.sticker-card-btn').first().click();
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getStickerCount() ?? 0) === 1);
  await waitForLayoutSettle(page);
  const drawerAndPlacedPng = await captureSheetFrame(page);
  await page.locator('#btn-close-sticker-studio').click();
  await waitForLayoutSettle(page);

  const sheetRect = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
  if (!sheetRect) throw new Error('Missing getSheetClientRect');
  const canvasBox = { x: sheetRect.left, y: sheetRect.top, width: sheetRect.width, height: sheetRect.height };
  const dims = await page.evaluate(
    () => window.__STUDIO_DEBUG__?.getDimensions() ?? { width: 1600, height: 1200 }
  );
  const undoAfterPlace = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);

  // 2. Tap outside selected sticker -> must deselect WITHOUT painting a brush stroke
  const cornerPt = logicalToClient(canvasBox, dims, 80, 80);
  await page.mouse.click(cornerPt.x, cornerPt.y);
  await waitForLayoutSettle(page);
  const deleteVisibleAfterDeselect = await page.locator('#btn-sticker-delete').isVisible();
  const undoAfterDeselect = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);

  // 3. Dragging Crayon across unselected sticker (>= 30px) paints L1 without hijacking; quick tap (< 6px) selects in Draw & Color
  const centerPt = logicalToClient(canvasBox, dims, dims.width * 0.5, dims.height * 0.5);
  const undoBeforeDrag = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
  await page.mouse.move(centerPt.x - 24, centerPt.y);
  await page.mouse.down();
  await page.mouse.move(centerPt.x + 24, centerPt.y, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction((prev) => (window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0) > prev, undoBeforeDrag);
  await waitForLayoutSettle(page);
  const undoAfterDrag = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
  const noDragHijack =
    !(await page.locator('#btn-sticker-delete').isVisible()) && undoAfterDrag > undoBeforeDrag;

  // Quick stationary tap in Draw mode selects sticker cleanly without stray paint stroke
  const undoBeforeTapDraw = undoAfterDrag;
  await page.mouse.click(centerPt.x, centerPt.y);
  await waitForLayoutSettle(page);
  const drawTapSelected = await page.locator('#btn-sticker-delete').isVisible();
  const undoAfterTapDraw = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
  const drawTapNoStrayPaint = undoAfterTapDraw === undoBeforeTapDraw;

  // Deselect sheet sticker, open a new coloring sheet via + New, place a sticker, and verify tap selects cleanly
  const firstSheetId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '');
  await page.mouse.click(cornerPt.x, cornerPt.y);
  await waitForLayoutSettle(page);
  await page.locator('#btn-quick-new-sheet').click();
  await page.locator('#coloring-picker-dialog[open]').waitFor({ state: 'visible' });
  await page.locator('#coloring-picker-dialog .coloring-card-btn[data-page-id]').first().click();
  await page.locator('#btn-stay-inside').waitFor({ state: 'visible' });
  await openModeTab(page, '#btn-mode-stickers', '#sticker-studio-drawer');
  await page.locator('.sticker-card-btn').first().click();
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getStickerCount() ?? 0) === 1);
  await waitForLayoutSettle(page);
  await page.locator('#btn-close-sticker-studio').click();
  await page.locator('#sticker-studio-drawer').waitFor({ state: 'hidden' });
  await waitForLayoutSettle(page);

  const colorCanvasBox = (await page.locator('#studio-canvas').boundingBox()) ?? canvasBox;
  const colorSheetRect = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
  await page.mouse.click(colorCanvasBox.x + 24, colorCanvasBox.y + 24);
  await waitForLayoutSettle(page);

  const centerPtColor = colorSheetRect
    ? {
        x: colorSheetRect.left + colorSheetRect.width * 0.5,
        y: colorSheetRect.top + colorSheetRect.height * 0.5,
      }
    : logicalToClient(colorCanvasBox, dims, dims.width * 0.5, dims.height * 0.5);
  const undoBeforeTapColor = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
  await page.mouse.click(centerPtColor.x, centerPtColor.y);
  await waitForLayoutSettle(page);
  const colorTapSelected = await page.locator('#btn-sticker-delete').isVisible();
  const undoAfterTapColor = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
  const colorTapNoStrayPaint = undoAfterTapColor === undoBeforeTapColor;

  await page.locator('#btn-sheets-ribbon').click();
  await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
  await page.locator(`.gallery-card[data-artwork-id="${firstSheetId}"] .gallery-thumb-btn`).click();
  await page.waitForFunction(
    (expectedId) => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() === expectedId,
    firstSheetId
  );
  const noBrushHijack =
    noDragHijack && drawTapSelected && drawTapNoStrayPaint && colorTapSelected && colorTapNoStrayPaint;

  await openModeTab(page, '#btn-mode-stickers', '#sticker-studio-drawer');
  await waitForLayoutSettle(page);
  const drawerSheetRect = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
  if (!drawerSheetRect) throw new Error('Missing drawerSheetRect');
  const canvasBoxWithDrawer = {
    x: drawerSheetRect.left,
    y: drawerSheetRect.top,
    width: drawerSheetRect.width,
    height: drawerSheetRect.height,
  };
  const centerWithDrawer = logicalToClient(canvasBoxWithDrawer, dims, dims.width * 0.5, dims.height * 0.5);
  await page.mouse.click(centerWithDrawer.x, centerWithDrawer.y);
  await waitForLayoutSettle(page);
  const deleteVisibleOnSelect = await page.locator('#btn-sticker-delete').isVisible();

  await waitForLayoutSettle(page);
  const postSelectRect =
    (await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null)) ?? drawerSheetRect;
  const dragStart = logicalToClient(
    {
      x: postSelectRect.left,
      y: postSelectRect.top,
      width: postSelectRect.width,
      height: postSelectRect.height,
    },
    dims,
    dims.width * 0.5,
    dims.height * 0.5
  );
  await dragStroke(page, dragStart.x, dragStart.y, dragStart.x + 40, dragStart.y + 30, 6);
  await page.locator('#btn-close-sticker-studio').click();
  const draggedPng = await captureSheetFrame(page);

  await openModeTab(page, '#btn-mode-fold', '#fold-studio-dialog[open]');
  await page.locator('#fold-preview-canvas').scrollIntoViewIfNeeded();
  const foldBox = await page.locator('#fold-preview-canvas').boundingBox();
  if (!foldBox) throw new Error('Missing #fold-preview-canvas boundingBox');
  await page.mouse.click(foldBox.x + foldBox.width * 0.56, foldBox.y + foldBox.height * 0.34);
  const liveCutoutValid = await page.locator('#fold-live-unfolded-canvas').isVisible();
  await page.locator('#btn-fold-commit').click();
  await page.locator('#fold-studio-dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getStickerCount() ?? 0) === 2);
  await waitForLayoutSettle(page);
  const stickerCountWithCutout = await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount() ?? 0);
  const cutoutDropPng = await captureSheetFrame(page);

  const film = await saveFlowFilmstrip(
    ctx,
    [
      { label: 'Live Drawer + Placed', png: drawerAndPlacedPng },
      { label: 'Moved Selected L3 Sticker', png: draggedPng },
      { label: 'L3 Cutout Added to Page', png: cutoutDropPng },
    ],
    join(outDir, `filmstrip-live-stickers-${preset.name}.jpg`)
  );

  const zeroCanvasShift =
    Math.abs(postSelectRect.top - drawerSheetRect.top) <= 1 &&
    Math.abs(postSelectRect.height - drawerSheetRect.height) <= 1;
  const canvasRemainedVisible = Boolean(stageBox && stageBox.height >= 120);
  const deselectedCleanly = !deleteVisibleAfterDeselect && undoAfterDeselect === undoAfterPlace;
  const passed =
    canvasRemainedVisible &&
    zeroCanvasShift &&
    deselectedCleanly &&
    noBrushHijack &&
    deleteVisibleOnSelect &&
    liveCutoutValid &&
    stickerCountWithCutout === 2;

  return {
    flow: 'sticker-live-placement-and-handoff',
    viewport: preset.name,
    passed,
    details: `canvasH=${Math.round(stageBox?.height ?? 0)}, zeroShift=${zeroCanvasShift}, deselectClean=${deselectedCleanly}, noHijack=${noBrushHijack}(drag=${noDragHijack},dTap=${drawTapSelected}/${drawTapNoStrayPaint},cTap=${colorTapSelected}/${colorTapNoStrayPaint}), reselect=${deleteVisibleOnSelect}, livePreview=${liveCutoutValid}, count=${stickerCountWithCutout}`,
    filmstripPath: film.path,
    filmstripBytes: film.bytes,
  };
}
