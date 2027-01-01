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

export async function runTwoNotebooksAndCameraViewport(ctx: FlowContext): Promise<FlowResult> {
  const { page, preset, outDir } = ctx;

  // 1. Verify zero legacy orientation UI & full-stage screen-matched blank Draw canvas
  const noLegacyOrient = (await page.locator('#btn-orient-landscape, #btn-orient-portrait').count()) === 0;
  const drawCoverage = await page.evaluate(() => {
    const canvasRect = document.getElementById('studio-canvas')?.getBoundingClientRect();
    const sheetRect = window.__STUDIO_DEBUG__?.getSheetClientRect?.();
    if (!canvasRect || !sheetRect || canvasRect.width < 1 || canvasRect.height < 1) return 0;
    return Math.min(sheetRect.width / canvasRect.width, sheetRect.height / canvasRect.height);
  });

  const drawBox = await page.locator('#studio-canvas').boundingBox();
  if (!drawBox) throw new Error('Missing #studio-canvas boundingBox');
  await selectTool(page, 'marker');
  await selectSwatch(page, 'tangerine');
  await dragStroke(
    page,
    drawBox.x + drawBox.width * 0.3,
    drawBox.y + drawBox.height * 0.4,
    drawBox.x + drawBox.width * 0.7,
    drawBox.y + drawBox.height * 0.6,
    8
  );
  await page.waitForFunction(
    async () => ((await window.__STUDIO_DEBUG__?.getStoredCommandCount()) ?? 0) >= 1
  );
  await waitForLayoutSettle(page);
  const drawState = await page.evaluate(() => ({
    artId: window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '',
    hash: window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '',
    dims: window.__STUDIO_DEBUG__?.getDimensions() ?? { width: 0, height: 0 },
  }));
  const drawPng = await captureSheetFrame(page);

  // 2. Open Unified "+ New" Sheet Chooser (Blank + ? Surprise + 36 flat templates) -> choose animals-puppy
  await page.locator('#btn-quick-new-sheet').click();
  await page.locator('#coloring-picker-dialog[open]').waitFor({ state: 'visible' });
  const hasBlankAndRandom = await page.evaluate(
    () =>
      document.querySelectorAll('[data-sheet-choice="blank"]').length === 1 &&
      document.querySelectorAll('[data-sheet-choice="random"]').length === 1 &&
      document.querySelectorAll('#coloring-pages-grid .coloring-card-btn[data-page-id]').length === 36
  );
  await page.locator('[data-page-id="animals-puppy"]').click();
  await page.locator('#btn-stay-inside').waitFor({ state: 'visible' });

  const { colorDims, colorInitZoom } = await page.evaluate(() => ({
    colorDims: window.__STUDIO_DEBUG__?.getDimensions() ?? { width: 0, height: 0 },
    colorInitZoom: window.__STUDIO_DEBUG__?.getZoom?.() ?? 1,
  }));
  const expectPortraitColoring = preset.height > preset.width;
  const orientationMatched = expectPortraitColoring
    ? colorDims.height > colorDims.width && colorInitZoom <= 1.01
    : colorDims.width >= colorDims.height && colorInitZoom <= 1.01;

  let zoomToggleOk = true;
  let panRailOk = true;
  let panDiag = 'skipped';
  if (await page.locator('#btn-desk-menu').isVisible()) {
    panRailOk = false;
    await page.locator('#btn-desk-menu').click();
    await page.locator('#btn-desk-zoom').click();
    await page.locator('#desk-menu-popover').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getZoom?.() ?? 1) > 1.05);
    await waitForLayoutSettle(page);
    const zoomedAfterOpen = await page.evaluate(() => (window.__STUDIO_DEBUG__?.getZoom?.() ?? 1) > 1.05);
    const zoomBtnVisible = await page.locator('#btn-phone-zoom').isVisible();
    const fitLabel = await page.locator('#zoom-label').textContent();
    if (zoomedAfterOpen && (await page.locator('#pan-rail-h').isVisible())) {
      const railBox = await page.locator('#pan-rail-h').boundingBox();
      const beforeRect = await page.evaluate(
        () => window.__STUDIO_DEBUG__?.getSheetClientRect?.()?.left ?? 0
      );
      await page.evaluate(() => {
        const w = window as unknown as { __panVFlickerCount?: number; __panVObs?: MutationObserver };
        w.__panVFlickerCount = 0;
        const railV = document.getElementById('pan-rail-v');
        if (railV) {
          w.__panVObs = new MutationObserver(() => {
            w.__panVFlickerCount = (w.__panVFlickerCount ?? 0) + 1;
          });
          w.__panVObs.observe(railV, { attributes: true, attributeFilter: ['hidden'] });
        }
      });
      let midRect = beforeRect;
      if (railBox) {
        const startX = railBox.x + railBox.width * 0.15;
        const endX = railBox.x + railBox.width * 0.85;
        const y = railBox.y + railBox.height * 0.5;
        await page.mouse.move(startX, y);
        await page.mouse.down();
        for (let step = 1; step <= 10; step++) {
          await page.mouse.move(startX + ((endX - startX) * step) / 10, y);
        }
        midRect = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.()?.left ?? 0);
        for (let step = 1; step <= 10; step++) {
          await page.mouse.move(endX + ((startX - endX) * step) / 10, y);
        }
        await page.mouse.up();
      }
      await waitForLayoutSettle(page);
      const { vStillVisibleOrConsistent, vToggles, folioZeroOverlap, sheetFillOk, backingArOk } =
        await page.evaluate(() => {
          const w = window as unknown as { __panVFlickerCount?: number; __panVObs?: MutationObserver };
          w.__panVObs?.disconnect();
          const header = document.getElementById('folio-header');
          const canvas = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
          let overlap = false;
          let fillOk = true;
          let arOk = true;
          if (header && canvas && !header.hidden) {
            const hr = header.getBoundingClientRect();
            const cr = canvas.getBoundingClientRect();
            overlap =
              hr.width > 0 &&
              hr.height > 0 &&
              Math.min(hr.right, cr.right) - Math.max(hr.left, cr.left) > 1 &&
              Math.min(hr.bottom, cr.bottom) - Math.max(hr.top, cr.top) > 1;
          }
          const dbg = window.__STUDIO_DEBUG__;
          let vConsistent = true;
          if (canvas && dbg) {
            const cr = canvas.getBoundingClientRect();
            const sh = dbg.getSheetClientRect?.();
            const pv = document.getElementById('pan-rail-v');
            if (sh && cr.height > 0) {
              const needV = sh.height > cr.height + 2;
              vConsistent = !needV || (pv !== null && !pv.hidden);
              if ((dbg.getZoom?.() ?? 1) <= 1.01) {
                fillOk =
                  Math.max(sh.width / Math.max(1, cr.width), sh.height / Math.max(1, cr.height)) >= 0.94;
              }
            }
            if (canvas.width > 0 && canvas.height > 0) {
              const cssAr = cr.width / Math.max(1, cr.height);
              const backAr = canvas.width / canvas.height;
              arOk = Math.max(cssAr / backAr, backAr / cssAr) - 1 <= 0.025;
            }
          }
          return {
            vStillVisibleOrConsistent: vConsistent,
            vToggles: w.__panVFlickerCount ?? 0,
            folioZeroOverlap: !overlap,
            sheetFillOk: fillOk,
            backingArOk: arOk,
          };
        });
      panRailOk =
        midRect !== beforeRect &&
        vStillVisibleOrConsistent &&
        vToggles === 0 &&
        folioZeroOverlap &&
        sheetFillOk &&
        backingArOk;
      panDiag = `move=${midRect !== beforeRect}(${beforeRect.toFixed(1)}->${midRect.toFixed(1)}),vTog=${vToggles},vOk=${vStillVisibleOrConsistent},folio=${folioZeroOverlap},fill=${sheetFillOk},ar=${backingArOk}`;
    }
    await page.locator('#btn-phone-zoom').click();
    await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getZoom?.() ?? 9) <= 1.05);
    await page.locator('#btn-phone-zoom').waitFor({ state: 'hidden' });
    await waitForLayoutSettle(page);
    const unzoomedAfterFit = await page.evaluate(() => (window.__STUDIO_DEBUG__?.getZoom?.() ?? 1) <= 1.05);
    const hiddenAfterFit = await page.locator('#btn-phone-zoom').isHidden();
    zoomToggleOk =
      zoomedAfterOpen && zoomBtnVisible && fitLabel === 'Fit All' && unzoomedAfterFit && hiddenAfterFit;
  }
  const colorArtId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '');
  const colorPng = await captureSheetFrame(page);

  // 3. Switch back to Sheet 1 via Unified Sheets Browser -> lossless Sheet 1 restored! Then test Surprise (?)
  await page.locator('#btn-sheets-ribbon').click();
  await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
  await page.locator(`.gallery-card[data-artwork-id="${drawState.artId}"] .gallery-thumb-btn`).click();
  await page.waitForFunction(
    (expectedId) => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() === expectedId,
    drawState.artId
  );
  await waitForLayoutSettle(page);
  const drawAfterRoundtrip = await page.evaluate(() => ({
    artId: window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '',
    hash: window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '',
    dims: window.__STUDIO_DEBUG__?.getDimensions() ?? { width: 0, height: 0 },
  }));

  await page.locator('#btn-quick-new-sheet').click();
  await page.locator('#coloring-picker-dialog[open]').waitFor({ state: 'visible' });
  const puppyMarkedActive =
    (await page.locator('.coloring-card-btn.active[data-page-id="animals-puppy"]').count()) === 0;
  const hasMagicThemes =
    (await page.locator('#coloring-pages-grid .sheet-magic-group [data-surprise-theme]').count()) === 4;
  await page.locator('#coloring-pages-grid [data-surprise-theme="fantasy"]').click();
  await page.locator('#btn-stay-inside').waitFor({ state: 'visible' });
  await page.locator('#btn-surprise-reroll').waitFor({ state: 'visible' });
  const beforeRerollRect = await page.locator('#studio-canvas').boundingBox();
  const surpriseZoomInit = await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1);
  const surpriseFantasyId = await page.evaluate(
    () => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? ''
  );
  await page.locator('#btn-surprise-reroll').click();
  await page.waitForFunction(
    (prev) => (window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? '') !== prev,
    surpriseFantasyId
  );
  await waitForLayoutSettle(page);
  const surpriseZoomReroll = await page.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1);
  const surpriseRerollId = await page.evaluate(
    () => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? ''
  );
  const sBox = await page.locator('#studio-canvas').boundingBox();
  if (sBox) {
    await dragStroke(
      page,
      sBox.x + sBox.width * 0.44,
      sBox.y + sBox.height * 0.52,
      sBox.x + sBox.width * 0.56,
      sBox.y + sBox.height * 0.56,
      6
    );
  }
  await page.locator('#btn-surprise-reroll').waitFor({ state: 'hidden' });
  await waitForLayoutSettle(page);
  const afterStrokeRect = await page.locator('#studio-canvas').boundingBox();
  const rollerHiddenAfterPaint = !(await page.locator('#btn-surprise-reroll').isVisible());
  const zeroResizeOnRollerHide = Boolean(
    beforeRerollRect && afterStrokeRect && Math.abs(beforeRerollRect.height - afterStrokeRect.height) <= 1
  );
  const randomOpenedColoring =
    (await page.locator('#btn-stay-inside').isVisible()) &&
    hasMagicThemes &&
    surpriseZoomInit <= 1.01 &&
    surpriseZoomReroll <= 1.01 &&
    surpriseFantasyId.startsWith('proc:v1:fantasy:') &&
    surpriseRerollId.startsWith('proc:v1:fantasy:') &&
    surpriseRerollId !== surpriseFantasyId &&
    rollerHiddenAfterPaint &&
    zeroResizeOnRollerHide;

  // 4. Phone zero-quick-strip + Layer Thumbnails + Ink Lines eye toggle + 1-Tap Replay
  await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
  await page.locator('#app-shell[data-tier="studio"]').waitFor({ state: 'attached' });
  await waitForLayoutSettle(page);
  const quickStripMatchesViewport = await page.evaluate(
    () => document.getElementById('studio-quick-strip') === null
  );
  if (await page.locator('#btn-layers').isVisible()) {
    await page.locator('#btn-layers').click();
  } else if (await page.locator('#btn-desk-menu').isVisible()) {
    await page.locator('#btn-desk-menu').click();
    await page.locator('#btn-desk-layers').click();
  }
  await page.locator('#btn-toggle-lineart').waitFor({ state: 'visible' });
  const layerThumbCount = await page.locator('#layers-popover .layer-thumb-canvas').count();
  const layerStyleCount = await page.locator('#layers-popover .layer-style-chip').count();
  await page.locator('#btn-toggle-lineart').click();
  const inkHiddenPressed = await page.locator('#btn-toggle-lineart').getAttribute('aria-pressed');
  await page.locator('#btn-toggle-lineart').click();
  await page.evaluate(() => {
    window.__STUDIO_DEBUG__?.closeModals();
    window.__STUDIO_DEBUG__?.setTier('play');
  });

  // Return cleanly to Sheet 1 via Unified Sheets Browser and verify 1-tap front-and-center Replay opens when marks exist
  await page.locator('#btn-sheets-ribbon').click();
  await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
  await page.locator(`.gallery-card[data-artwork-id="${drawState.artId}"] .gallery-thumb-btn`).click();
  await page.waitForFunction(
    (expectedId) => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() === expectedId,
    drawState.artId
  );
  await waitForLayoutSettle(page);
  const backDrawPng = await captureSheetFrame(page);
  let directReplayOk = false;
  const verifyOpenReplayScrubber = async (): Promise<boolean> => {
    await page.locator('#replay-dialog[open]').waitFor({ state: 'visible' });
    await page.waitForFunction(
      () => Number((document.getElementById('replay-scrubber') as HTMLInputElement | null)?.max ?? '0') >= 1
    );
    const maxOps = await page.evaluate(() =>
      Number((document.getElementById('replay-scrubber') as HTMLInputElement | null)?.max ?? '0')
    );
    await page.locator('#btn-close-replay').click();
    return maxOps >= 1;
  };
  if (await page.locator('#btn-top-replay').isVisible()) {
    await page.locator('#btn-top-replay').click();
    directReplayOk = await verifyOpenReplayScrubber();
  } else if (await page.locator('#btn-desk-menu').isVisible()) {
    await page.locator('#btn-desk-menu').click();
    const deskReplay = page.locator('#btn-desk-replay');
    if (await deskReplay.isVisible()) {
      await deskReplay.click();
      directReplayOk = await verifyOpenReplayScrubber();
    }
  }

  const film = await saveFlowFilmstrip(
    ctx,
    [
      { label: `Draw (${drawState.dims.width}x${drawState.dims.height})`, png: drawPng },
      { label: `Color (${preset.name})`, png: colorPng },
      { label: 'Lossless Draw Return', png: backDrawPng },
    ],
    join(outDir, `filmstrip-notebooks-camera-${preset.name}.jpg`)
  );

  const passed =
    noLegacyOrient &&
    drawCoverage >= 0.98 &&
    hasBlankAndRandom &&
    orientationMatched &&
    zoomToggleOk &&
    panRailOk &&
    quickStripMatchesViewport &&
    layerThumbCount >= 3 &&
    layerStyleCount >= 6 &&
    directReplayOk &&
    colorArtId !== drawState.artId &&
    drawAfterRoundtrip.artId === drawState.artId &&
    drawAfterRoundtrip.hash === drawState.hash &&
    randomOpenedColoring &&
    puppyMarkedActive &&
    inkHiddenPressed === 'false';

  return {
    flow: 'two-notebooks-and-camera-viewport',
    viewport: preset.name,
    passed,
    details: `coverage=${drawCoverage.toFixed(2)}, chooser=${hasBlankAndRandom}, orient=${orientationMatched}(${colorDims.width}x${colorDims.height}@${colorInitZoom.toFixed(2)}), random=${randomOpenedColoring}, zoomOk=${zoomToggleOk}, panRail=${panRailOk}(${panDiag}), thumbs=${layerThumbCount}, directReplay=${directReplayOk}, drawLossless=${drawAfterRoundtrip.hash === drawState.hash}, inkToggle=${inkHiddenPressed}`,
    filmstripPath: film.path,
    filmstripBytes: film.bytes,
  };
}

export async function runIaModePurityAndSinglePopover(ctx: FlowContext): Promise<FlowResult> {
  const { page, preset, outDir } = ctx;

  const isPhonePortrait = preset.width <= 699 && preset.height > preset.width;
  const iaCheck = await page.evaluate(() => {
    const modeBtns = document.querySelectorAll('#studio-mode-switch .mode-pill').length;
    const sheetsBtns = document.querySelectorAll('#sheets-nav-pill .sheets-pill-btn').length;
    const legacyTabs = document.getElementById('studio-tabs');
    const folioHeader = document.getElementById('folio-header');
    const stageRect = document.getElementById('canvas-stage')?.getBoundingClientRect();
    const safeTop =
      Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-top')) || 0;
    return {
      modeBtns,
      sheetsBtns,
      hasLegacyTabs: Boolean(legacyTabs),
      hasPhoneHud: folioHeader?.dataset.hasPhoneHud ?? '',
      canvasTopOffset: stageRect ? Math.round(stageRect.top - safeTop) : 999,
    };
  });
  const cleanPng = await captureSheetFrame(page);

  // Place a sticker, check single-popover exclusivity, and verify opening & dismissing + New preserves the sticker
  await openModeTab(page, '#btn-mode-stickers', '#sticker-studio-drawer');
  await page.locator('.sticker-card-btn').first().click();
  await page.locator('#btn-close-sticker-studio').click();

  if (await page.locator('#btn-color-pot').isVisible()) {
    await page.locator('#btn-color-pot').click();
  }
  await page.locator('#btn-paper-sheet').click();
  await page.locator('#paper-popover').waitFor({ state: 'visible' });
  await waitForLayoutSettle(page);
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
  const craftOpenPng = await captureSheetFrame(page);
  await page.locator('#btn-close-paper-popover').click();

  await page.locator('#btn-quick-new-sheet').click();
  await page.locator('#coloring-picker-dialog[open]').waitFor({ state: 'visible' });
  await page.locator('#btn-close-coloring-picker').click();
  await page.locator('#coloring-picker-dialog[open]').waitFor({ state: 'hidden' });
  await waitForLayoutSettle(page);
  const stickersAfterPickerDismiss = await page.evaluate(
    () => window.__STUDIO_DEBUG__?.getStickerCount() ?? 0
  );
  const afterModePng = await captureSheetFrame(page);

  const film = await saveFlowFilmstrip(
    ctx,
    [
      { label: `Unified Top (${iaCheck.canvasTopOffset}px)`, png: cleanPng },
      { label: 'Single Craft Popover', png: craftOpenPng },
      { label: 'Sticker Preserved', png: afterModePng },
    ],
    join(outDir, `filmstrip-ia-purity-${preset.name}.jpg`)
  );

  const phoneBudgetOk =
    !isPhonePortrait || (iaCheck.hasPhoneHud === 'false' && iaCheck.canvasTopOffset <= 72);
  const passed =
    iaCheck.modeBtns === 0 &&
    iaCheck.sheetsBtns === 2 &&
    !iaCheck.hasLegacyTabs &&
    phoneBudgetOk &&
    popoverCountWithCraft <= 1 &&
    stickersAfterPickerDismiss === 1;

  return {
    flow: 'ia-mode-purity-and-single-popover',
    viewport: preset.name,
    passed,
    details: `sheets=${iaCheck.sheetsBtns}, modeSwitch=${iaCheck.modeBtns}, topPx=${iaCheck.canvasTopOffset}, phoneBudget=${phoneBudgetOk}, openPopovers=${popoverCountWithCraft}, stickers=${stickersAfterPickerDismiss}`,
    filmstripPath: film.path,
    filmstripBytes: film.bytes,
  };
}
