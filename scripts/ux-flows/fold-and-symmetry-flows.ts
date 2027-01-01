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

export async function runFoldcutSnipUnfoldAndHandoff(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;

  await openModeTab(page, '#btn-mode-fold', '#fold-studio-dialog[open]');

  const badgeText = (await page.locator('#fold-wedge-badge').textContent()) ?? '';
  const playPunchOnly =
    !(await page.locator('#btn-fold-scissors').isVisible()) &&
    !(await page.locator('#fold-finish-row').isVisible()) &&
    !badgeText.includes('Snip');
  const hintShown = await page.locator('#fold-status-hint').isVisible();
  await page.locator('#btn-close-fold-studio').click();

  await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
  await waitForLayoutSettle(page);
  const createBlankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  await openModeTab(page, '#btn-mode-fold', '#fold-studio-dialog[open]');

  const freshFoldBox = async () => {
    await page.locator('#fold-preview-canvas').scrollIntoViewIfNeeded();
    const box = await page.locator('#fold-preview-canvas').boundingBox();
    if (!box) throw new Error('Missing #fold-preview-canvas boundingBox');
    return box;
  };
  await freshFoldBox();
  const modalBox = await page.locator('.fold-studio-card').boundingBox();
  if (!modalBox) throw new Error('Missing .fold-studio-card boundingBox');

  const vpHeight = page.viewportSize()?.height ?? 800;
  const fitsViewport = modalBox.y >= -1 && modalBox.y + modalBox.height <= vpHeight + 2;

  // Punch 2 heart/star cutouts on the folded wedge
  await page.locator('[data-fold-punch="heart"]').click();
  let foldBox = await freshFoldBox();
  await page.mouse.click(foldBox.x + foldBox.width * 0.54, foldBox.y + foldBox.height * 0.3);
  await page.locator('[data-fold-punch="star"]').click();
  foldBox = await freshFoldBox();
  await page.mouse.click(foldBox.x + foldBox.width * 0.62, foldBox.y + foldBox.height * 0.36);

  // Switch to Safety Scissors in Create and snip across the zoomed wedge corner
  await page.locator('#btn-fold-scissors').click();
  foldBox = await freshFoldBox();
  await dragStroke(
    page,
    foldBox.x + foldBox.width * 0.45,
    foldBox.y + foldBox.height * 0.11,
    foldBox.x + foldBox.width * 0.89,
    foldBox.y + foldBox.height * 0.35,
    8
  );
  const foldedPng = await page.screenshot({ type: 'png' });
  const livePreviewVisible = await page.locator('#fold-live-unfolded-canvas').isVisible();

  // Commit ("Unfold & Add!") onto main canvas
  await page.locator('#btn-fold-commit').click();
  await waitForLayoutSettle(page);
  const cutoutStickerCount = await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount() ?? 0);
  const stampedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const stampedPng = await page.screenshot({ type: 'png' });

  // Undo cutout cleanly restores blank paper
  await page.locator('#btn-undo').click();
  await waitForLayoutSettle(page);
  const afterUndoHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

  // Verify Studio (8-9) exposes Glitter & Metallic Foil paper stocks
  await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
  await openModeTab(page, '#btn-mode-fold', '#fold-studio-dialog[open]');
  const studioFinishVisible = await page.locator('#fold-finish-row').isVisible();
  await page.locator('[data-fold-finish="glitter"]').click();
  const studioGlitterActive = await page.locator('[data-fold-finish="glitter"]').getAttribute('aria-pressed');
  await page.locator('#btn-close-fold-studio').click();
  await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));

  const filmstrip = await saveActionFilmstrip(
    browser,
    [
      { label: 'Play Punch + Live', png: foldedPng },
      { label: 'Add to Page', png: stampedPng },
    ],
    join(outDir, `filmstrip-foldcut-${preset.name}.jpg`)
  );

  const passed =
    playPunchOnly &&
    hintShown &&
    livePreviewVisible &&
    fitsViewport &&
    studioFinishVisible &&
    studioGlitterActive === 'true' &&
    cutoutStickerCount === 1 &&
    stampedHash !== createBlankHash &&
    afterUndoHash === createBlankHash;

  return {
    flow: 'foldcut-snip-unfold-and-handoff',
    viewport: preset.name,
    passed,
    details: `playPunch=${playPunchOnly}, hint=${hintShown}, studioFinish=${studioFinishVisible}/${studioGlitterActive}, fitsVp=${fitsViewport}, cutoutStickers=${cutoutStickerCount}, stampedDiff=${stampedHash !== createBlankHash}, undoRestored=${afterUndoHash === createBlankHash}`,
    filmstripPath: filmstrip.path,
    filmstripBytes: filmstrip.bytes,
  };
}

export async function runSymmetryMandalaLive(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;

  // Verify Play tier unlocks Mirror X / 4-Way / 6-Way (while keeping radial_8 & spiral gated)
  await openBoxControl(page, '#btn-symmetry');
  const playSymModes = await page
    .locator('#symmetry-popover-grid [data-symmetry-mode]')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.symmetryMode ?? ''));
  const playSymGateOk =
    playSymModes.includes('mirror_x') &&
    playSymModes.includes('quad') &&
    playSymModes.includes('radial_6') &&
    !playSymModes.includes('radial_8') &&
    !playSymModes.includes('spiral');

  await page.locator('[data-symmetry-mode="mirror_x"]').click();
  await waitForLayoutSettle(page);
  const playSheetBox = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
  if (!playSheetBox) throw new Error('Missing getSheetClientRect for Play mirror check');
  await selectSwatch(page, 'vermilion');
  await selectTool(page, 'marker');
  await dragStroke(
    page,
    playSheetBox.left + playSheetBox.width * 0.62,
    playSheetBox.top + playSheetBox.height * 0.36,
    playSheetBox.left + playSheetBox.width * 0.7,
    playSheetBox.top + playSheetBox.height * 0.44,
    8
  );
  const playMirroredUndo = await page.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
  await page.locator('#btn-undo').click();
  await waitForLayoutSettle(page);
  await page.evaluate(() => window.__STUDIO_DEBUG__?.setSymmetryMode('none'));

  await page.evaluate(() => {
    window.__STUDIO_DEBUG__?.setTier('create');
  });
  await page.locator('#app-shell[data-tier="create"]').waitFor({ state: 'attached' });
  await waitForLayoutSettle(page);

  const initialBlankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

  await openBoxControl(page, '#btn-symmetry');
  const createSymModes = await page
    .locator('#symmetry-popover-grid [data-symmetry-mode]')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.symmetryMode ?? ''));
  const createSymExpanded =
    createSymModes.includes('mirror_y') &&
    createSymModes.includes('radial_8') &&
    !createSymModes.includes('spiral');
  await page.locator('[data-symmetry-mode="radial_6"]').click();
  await waitForLayoutSettle(page);
  const idleOpacity = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSymmetryGuideOpacity?.() ?? -1);
  const beforeDrawHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const symBefore = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSymmetryMode());

  const box = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
  if (!box) throw new Error('Missing getSheetClientRect');

  await selectSwatch(page, 'violet');
  await selectTool(page, 'marker');

  // Stroke strictly inside top-right area around center; poll until symmetry guidelines fade in smoothly
  const startX = box.left + box.width * 0.62;
  const startY = box.top + box.height * 0.36;
  const midX = box.left + box.width * 0.66;
  const midY = box.top + box.height * 0.4;
  const endX = box.left + box.width * 0.7;
  const endY = box.top + box.height * 0.44;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(midX, midY, { steps: 5 });
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getSymmetryGuideOpacity?.() ?? 0) >= 0.85, {
    timeout: 1500,
  });
  const midStrokeOpacity = await page.evaluate(
    () => window.__STUDIO_DEBUG__?.getSymmetryGuideOpacity?.() ?? -1
  );
  const guidePng = await page.screenshot({ type: 'png' });
  await page.mouse.move(endX, endY, { steps: 5 });
  await page.mouse.up();
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getSymmetryGuideOpacity?.() ?? 1) === 0, {
    timeout: 2000,
  });
  const settledOpacity = await page.evaluate(
    () => window.__STUDIO_DEBUG__?.getSymmetryGuideOpacity?.() ?? -1
  );
  const mandalaPng = await page.screenshot({ type: 'png' });

  // Verify violet ink (#7B4BB7 -> B > G + 25) painted BOTH the touched top-right area AND its left-side reflection across cx
  const probe = await page.evaluate(() => {
    const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
    const ctx = c?.getContext('2d');
    const dbg = window.__STUDIO_DEBUG__;
    if (!c || !ctx || !dbg) return null;
    const img = ctx.getImageData(0, 0, c.width, c.height).data;
    const cw = c.width;
    const ch = c.height;
    let rightInk = false;
    let leftMirrorInk = false;
    for (let y = Math.round(ch * 0.32); y <= Math.round(ch * 0.48); y += 2) {
      for (let x = Math.round(cw * 0.6); x <= Math.round(cw * 0.72); x += 2) {
        const i = (y * cw + x) * 4;
        if (img[i + 2] > img[i + 1] + 25) rightInk = true;
      }
      for (let x = Math.round(cw * 0.28); x <= Math.round(cw * 0.4); x += 2) {
        const i = (y * cw + x) * 4;
        if (img[i + 2] > img[i + 1] + 25) leftMirrorInk = true;
      }
    }
    return {
      rightInk,
      leftMirrorInk,
      symMode: dbg.getSymmetryMode(),
      afterDrawHash: dbg.getCanvasPixelHash(),
    };
  });

  await page.locator('#btn-undo').click();
  await waitForLayoutSettle(page);
  const afterUndoInfo = await page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    let remainingVioletPixels = 0;
    const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
    const ctx = c?.getContext('2d');
    if (c && ctx) {
      const cur = ctx.getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < cur.length; i += 4) {
        if (cur[i + 2] > cur[i + 1] + 25) remainingVioletPixels++;
      }
    }
    return {
      undoDepth: dbg?.getUndoDepth() ?? -1,
      redoDepth: dbg?.getRedoDepth() ?? -1,
      sym: dbg?.getSymmetryMode(),
      remainingVioletPixels,
    };
  });

  await selectTool(page, 'eraser');
  await page.mouse.move(box.left + box.width * 0.42, box.top + box.height * 0.42);
  await page.mouse.down();
  await page.mouse.move(box.left + box.width * 0.52, box.top + box.height * 0.46, { steps: 4 });
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getSymmetryGuideOpacity?.() ?? 0) >= 0.85, {
    timeout: 1500,
  });
  const eraserOpacity = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSymmetryGuideOpacity?.() ?? -1);
  await page.mouse.up();
  await page.locator('#btn-undo').click();
  await waitForLayoutSettle(page);
  const undoPng = await page.screenshot({ type: 'png' });

  const mirrorModOnAfterClose = await page.evaluate(() => {
    const dock = document.getElementById('btn-dock-mirror');
    const tab = document.getElementById('btn-tablet-mirror');
    const vis = dock && getComputedStyle(dock).display !== 'none' ? dock : tab;
    return Boolean(vis?.classList.contains('modifier-active') && vis?.dataset.symmetryActive === 'true');
  });

  // Toggle Mirror Off cleanly via visible Off button in #symmetry-popover
  await openBoxControl(page, '#btn-symmetry');
  await page.locator('#symmetry-popover-grid [data-symmetry-mode="none"]').click();
  await waitForLayoutSettle(page);
  const mirrorOffClean = await page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    const dock = document.getElementById('btn-dock-mirror');
    const tab = document.getElementById('btn-tablet-mirror');
    const vis = dock && getComputedStyle(dock).display !== 'none' ? dock : tab;
    return (
      dbg?.getSymmetryMode() === 'none' &&
      !vis?.classList.contains('modifier-active') &&
      vis?.dataset.symmetryActive === 'false'
    );
  });

  const finalBlankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

  const filmstrip = await saveActionFilmstrip(
    browser,
    [
      { label: 'Mid-Stroke Guides', png: guidePng },
      { label: 'Art (Guides Faded)', png: mandalaPng },
      { label: 'After Undo', png: undoPng },
    ],
    join(outDir, `filmstrip-symmetry-${preset.name}.jpg`)
  );

  const guidesFadeOk =
    idleOpacity === 0 &&
    midStrokeOpacity >= 0.85 &&
    settledOpacity === 0 &&
    eraserOpacity >= 0.85 &&
    mirrorModOnAfterClose &&
    mirrorOffClean;
  const undoClearedStroke =
    afterUndoInfo.undoDepth === 0 &&
    afterUndoInfo.redoDepth === 1 &&
    afterUndoInfo.remainingVioletPixels === 0 &&
    finalBlankHash === initialBlankHash;

  const passed =
    playSymGateOk &&
    playMirroredUndo >= 1 &&
    createSymExpanded &&
    guidesFadeOk &&
    Boolean(probe?.rightInk) &&
    Boolean(probe?.leftMirrorInk) &&
    probe?.symMode === 'radial_6' &&
    probe?.afterDrawHash !== beforeDrawHash &&
    undoClearedStroke;

  return {
    flow: 'symmetry-mandala-live',
    viewport: preset.name,
    passed,
    details: `playSym=${playSymGateOk}(u=${playMirroredUndo}), createSym=${createSymExpanded}, fade=${guidesFadeOk}(${idleOpacity}/${midStrokeOpacity.toFixed(2)}/${settledOpacity}/e=${eraserOpacity}), sym=${symBefore}->${probe?.symMode}, right=${probe?.rightInk}, left=${probe?.leftMirrorInk}, remViolet=${afterUndoInfo.remainingVioletPixels}, exactBlank=${finalBlankHash === initialBlankHash}, d=${afterUndoInfo.undoDepth}/${afterUndoInfo.redoDepth}`,
    filmstripPath: filmstrip.path,
    filmstripBytes: filmstrip.bytes,
  };
}
