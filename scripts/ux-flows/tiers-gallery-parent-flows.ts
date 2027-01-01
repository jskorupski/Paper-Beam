import { join } from 'node:path';
import {
  auditThemeContrast,
  type Browser,
  type Page,
  saveActionFilmstrip,
  type ViewportPreset,
} from '../lib/agent-harness';
import {
  dragStroke,
  type FlowResult,
  holdShortAndRelease,
  holdUntilVisible,
  openDeskMenuForControl,
  selectSwatch,
  selectTool,
  waitForLayoutSettle,
} from './types';

async function openBrushPopoverForTool(page: Page, toolId: string): Promise<void> {
  const railTool = page.locator(`#tool-rail .tool-btn[data-tool="${toolId}"]`).first();
  if (await railTool.isVisible()) {
    if ((await railTool.getAttribute('aria-pressed')) !== 'true') {
      await railTool.click();
    }
    if (!(await page.locator('#brush-popover').isVisible())) {
      const sizeBtn = page.locator('#btn-rail-brush-size');
      if (await sizeBtn.isVisible()) {
        await sizeBtn.click();
      } else {
        await railTool.click();
      }
    }
    await page.locator('#brush-popover').waitFor({ state: 'visible' });
    return;
  }
  await selectTool(page, toolId);
  const pop = page.locator('#brush-popover');
  if (!(await pop.isVisible())) {
    await page.locator('#btn-active-brush').click();
    await pop.waitFor({ state: 'visible' });
  }
}

export async function runTiersLayersAndDrawingToColoring(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;

  const tierTarget = await openDeskMenuForControl(page, '#btn-tier');
  // 1. Short tap on #btn-tier must NOT open tier dialog (0.8s hold safety)
  await holdShortAndRelease(page, tierTarget);
  const openedEarly = await page.locator('#tier-dialog[open]').isVisible();

  // 2. Full >= 800ms hold opens Tier Switcher modal; verify Create Light/Bold & Studio sliders/Edge before drawing
  await holdUntilVisible(page, tierTarget, '#tier-dialog[open]');
  await page.locator('[data-tier-option="create"]').click();
  await page.locator('#app-shell[data-tier="create"]').waitFor({ state: 'attached' });
  await waitForLayoutSettle(page);
  await openBrushPopoverForTool(page, 'crayon');
  const createLightBoldVisible =
    (await page.locator('[data-size-preset="s"]').isVisible()) &&
    (await page.locator('[data-size-preset="xl"]').isVisible()) &&
    (await page.locator('[data-opacity-chip="0.55"]').isVisible()) &&
    (await page.locator('[data-opacity-chip="1"]').isVisible());
  await page.locator('#btn-close-brush-popover').click();
  await openBrushPopoverForTool(page, 'eraser');
  const createEraserHidesOpacity =
    !(await page.locator('[data-opacity-chip="0.55"]').isVisible()) &&
    !(await page.locator('[data-opacity-chip="1"]').isVisible());
  await page.locator('#btn-close-brush-popover').click();

  await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
  await page.locator('#app-shell[data-tier="studio"]').waitFor({ state: 'attached' });
  await waitForLayoutSettle(page);
  const tierStudio = await page.evaluate(() => window.__STUDIO_DEBUG__?.getTier());
  const layerCountStudio = await page.evaluate(() => window.__STUDIO_DEBUG__?.getLayerCount() ?? 0);

  await openBrushPopoverForTool(page, 'marker');
  const brushSizeSlider = page.locator('input[aria-label="Brush Size"]');
  const studioBrushOk =
    !(await page.locator('.brush-size-pebbles-row').isVisible()) &&
    (await brushSizeSlider.isVisible()) &&
    (await brushSizeSlider.getAttribute('min')) === '3' &&
    (await page.locator('input[aria-label="Brush Opacity"]').isVisible()) &&
    (await page.locator('#studio-edge-row [data-brush-edge="soft"]').isVisible());
  await page.locator('#studio-edge-row [data-brush-edge="soft"]').click();
  const softPressed =
    (await page.locator('#studio-edge-row [data-brush-edge="soft"]').getAttribute('aria-pressed')) === 'true';
  await page.locator('#btn-close-brush-popover').click();
  await openBrushPopoverForTool(page, 'eraser');
  const studioEraserOk =
    !(await page.locator('input[aria-label="Brush Opacity"]').isVisible()) &&
    (await page.locator('#studio-edge-row').isVisible()) &&
    (await page.locator('#studio-edge-row [data-brush-edge="sharp"]').getAttribute('aria-pressed')) ===
      'true';
  await page.locator('#btn-close-brush-popover').click();
  await openBrushPopoverForTool(page, 'fineliner');
  const finelinerEdgeHidden = !(await page.locator('#studio-edge-row').isVisible());
  await page.locator('#btn-close-brush-popover').click();
  await openBrushPopoverForTool(page, 'smudge');
  const smudgeStrengthVisible = await page.locator('input[aria-label="Blend Strength"]').isVisible();
  await page.locator('#btn-close-brush-popover').click();
  await selectTool(page, 'bucket');
  const bucketHidesBrushControls =
    !(await page.locator('#tier-brush-controls').isVisible()) &&
    !(await page.locator('#brush-size-pebbles-row').isVisible());
  // Reset marker sharp cleanly for deterministic subsequent drawing steps
  await openBrushPopoverForTool(page, 'marker');
  await page.locator('#studio-edge-row [data-brush-edge="sharp"]').click();
  await page.locator('#btn-close-brush-popover').click();
  const tierPopoverControlsOk =
    createLightBoldVisible &&
    createEraserHidesOpacity &&
    studioBrushOk &&
    softPressed &&
    studioEraserOk &&
    finelinerEdgeHidden &&
    smudgeStrengthVisible &&
    bucketHidesBrushControls;

  // 3. Draw closed shape/lines in Studio tier with fineliner on Layer 0 and chalk on Layer 1
  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas boundingBox');
  const cx = box.x + box.width * 0.5;
  const cy = box.y + box.height * 0.5;
  const rx = box.width * 0.22;
  const ry = box.height * 0.22;

  await selectTool(page, 'fineliner');
  await selectSwatch(page, 'ink');
  await dragStroke(page, cx - rx, cy - ry, cx + rx, cy - ry, 8);
  await dragStroke(page, cx + rx, cy - ry, cx + rx, cy + ry, 8);
  await dragStroke(page, cx + rx, cy + ry, cx - rx, cy + ry, 8);
  await dragStroke(page, cx - rx, cy + ry, cx - rx, cy - ry, 8);

  await page.evaluate(() => {
    window.__STUDIO_DEBUG__?.setActiveLayer(1);
    window.__STUDIO_DEBUG__?.reorderLayer(1, 2);
    window.__STUDIO_DEBUG__?.toggleLayerVisibility(2);
    window.__STUDIO_DEBUG__?.toggleLayerVisibility(2);
  });
  await selectTool(page, 'chalk');
  await selectSwatch(page, 'tangerine');
  await dragStroke(page, cx - rx * 0.4, cy, cx + rx * 0.4, cy, 8);
  await waitForLayoutSettle(page);
  const studioLayersPng = await page.screenshot({ type: 'png' });

  // 4. Turn My Drawing into a Coloring Page + verify clean fork into new artwork ID & fillable regions
  const drawArtworkId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '');
  const regionCount = await page.evaluate(() => window.__STUDIO_DEBUG__?.convertDrawingToColoringPage() ?? 0);
  const forkedArtworkId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '');
  const forkClean = Boolean(drawArtworkId && forkedArtworkId && forkedArtworkId !== drawArtworkId);
  await waitForLayoutSettle(page);
  const hashBeforeDowngrade = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const stayInsidePng = await page.screenshot({ type: 'png' });

  // 5. Downgrade non-destructively back to Play tier (preserves >= 2 layers and pixel-identical artwork)
  await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('play'));
  await page.locator('#app-shell[data-tier="play"]').waitFor({ state: 'attached' });
  await waitForLayoutSettle(page);
  const tierAfterDowngrade = await page.evaluate(() => window.__STUDIO_DEBUG__?.getTier());
  const layerCountAfterDowngrade = await page.evaluate(() => window.__STUDIO_DEBUG__?.getLayerCount() ?? 0);
  const hashAfterDowngrade = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const downgradePng = await page.screenshot({ type: 'png' });

  const film = await saveActionFilmstrip(
    browser,
    [
      { label: 'Studio 3 Layers', png: studioLayersPng },
      { label: 'Drawing -> Coloring', png: stayInsidePng },
      { label: 'Non-Destructive Play', png: downgradePng },
    ],
    join(outDir, `filmstrip-tiers-${preset.name}.jpg`)
  );

  const downgradePreserved =
    tierAfterDowngrade === 'play' &&
    layerCountAfterDowngrade >= 2 &&
    hashAfterDowngrade === hashBeforeDowngrade;
  const passed =
    !openedEarly &&
    tierPopoverControlsOk &&
    tierStudio === 'studio' &&
    layerCountStudio === 3 &&
    regionCount >= 2 &&
    forkClean &&
    downgradePreserved;

  return {
    flow: 'tiers-layers-and-drawing-to-coloring',
    viewport: preset.name,
    passed,
    details: `early=${openedEarly}, brushPopOk=${tierPopoverControlsOk}(${createLightBoldVisible}/${createEraserHidesOpacity}/${studioBrushOk}/${softPressed}/${studioEraserOk}), layers=${layerCountStudio}->${layerCountAfterDowngrade}, regions=${regionCount}, forkClean=${forkClean}, downgrade=${tierAfterDowngrade}(hashSame=${hashAfterDowngrade === hashBeforeDowngrade})`,
    filmstripPath: film.path,
    filmstripBytes: film.bytes,
  };
}

export async function runGalleryMovieReplayAndSafeDelete(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;
  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas boundingBox');

  await selectSwatch(page, 'vermilion');
  await dragStroke(
    page,
    box.x + box.width * 0.25,
    box.y + box.height * 0.3,
    box.x + box.width * 0.72,
    box.y + box.height * 0.4,
    8
  );
  await selectSwatch(page, 'cobalt');
  await dragStroke(
    page,
    box.x + box.width * 0.28,
    box.y + box.height * 0.65,
    box.x + box.width * 0.74,
    box.y + box.height * 0.55,
    8
  );

  // Create a 2nd sheet via 1-tap + New -> Blank Paper -> draw mark so 2 sheets exist
  const firstSheetId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '');
  await page.locator('#btn-quick-new-sheet').click();
  await page.locator('[data-sheet-choice="blank"]').waitFor({ state: 'visible' });
  await page.locator('[data-sheet-choice="blank"]').click();
  await page.waitForFunction(
    (prevId) => (window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '') !== prevId,
    firstSheetId
  );
  await waitForLayoutSettle(page);
  await dragStroke(
    page,
    box.x + box.width * 0.35,
    box.y + box.height * 0.35,
    box.x + box.width * 0.65,
    box.y + box.height * 0.72,
    8
  );

  // Open Unified 1-Tap Sheets Browser -> verify Now pinning, filter chips, count badge, & 1-tap switch
  await page.locator('#btn-sheets-ribbon').click();
  await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
  await page.locator('.gallery-card').first().waitFor({ state: 'visible' });
  const initialCards = await page.locator('.gallery-card').count();
  const hasNowBadge = await page.locator('.gallery-card.is-current .gallery-now-badge').isVisible();
  const badgeText = (await page.locator('#sheets-count-badge').textContent())?.trim() ?? '';
  await page.locator('[data-gallery-filter="drawings"]').click();
  const drawCards = await page.locator('.gallery-card').count();
  await page.locator('[data-gallery-filter="all"]').click();
  const galleryPng = await page.screenshot({ type: 'png' });

  // Switch back to previous sheet via 1-tap card click
  await page.locator('.gallery-card:not(.is-current) .gallery-thumb-btn').first().click();
  await page.locator('#gallery-dialog[open]').waitFor({ state: 'hidden' });

  // Reopen Gallery via 1-tap My Art trigger
  await page.locator('#btn-sheets-ribbon').click();
  await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
  await page.locator('.gallery-card').first().waitFor({ state: 'visible' });

  // Launch Movie Replay at 4x and wait deterministically for command #1+ to paint
  await page.locator('.gallery-play-btn').first().click();
  await page.locator('#replay-dialog[open]').waitFor({ state: 'visible' });
  await page.locator('[data-replay-speed="4"]').click();
  await page.waitForFunction(
    () => Number((document.getElementById('replay-scrubber') as HTMLInputElement | null)?.value ?? '0') >= 1,
    { timeout: 3000 }
  );
  await waitForLayoutSettle(page);
  const replayNonBlank = await page.evaluate(() => {
    const c = document.getElementById('replay-canvas') as HTMLCanvasElement | null;
    if (!c) return false;
    const ctx2d = c.getContext('2d');
    if (!ctx2d) return false;
    const d = ctx2d.getImageData(0, 0, c.width, c.height).data;
    let minCh = 255;
    let maxCh = 0;
    for (let i = 0; i < d.length; i += 64) {
      minCh = Math.min(minCh, d[i], d[i + 1], d[i + 2]);
      maxCh = Math.max(maxCh, d[i], d[i + 1], d[i + 2]);
    }
    return maxCh - minCh > 25;
  });
  const replayPng = await page.screenshot({ type: 'png' });
  await page.locator('#btn-close-replay').click();

  // Reopen My Art and test early release (<1.5s) then full 1.5s hold-to-delete + 5s Undo restore
  await page.locator('#btn-sheets-ribbon').click();
  await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
  await holdShortAndRelease(page, '.gallery-delete-btn');
  const cardsAfterEarlyRelease = await page.locator('.gallery-card').count();

  await holdUntilVisible(page, '.gallery-delete-btn', '#studio-undo-toast');
  const cardsAfterDelete = await page.locator('.gallery-card').count();

  await page.locator('#btn-undo-delete').click();
  await page.waitForFunction(
    (expected) => document.querySelectorAll('.gallery-card').length === expected,
    initialCards
  );
  await waitForLayoutSettle(page);
  const cardsAfterUndo = await page.locator('.gallery-card').count();
  const restoredPng = await page.screenshot({ type: 'png' });
  await page.locator('#btn-close-gallery').click();

  const film = await saveActionFilmstrip(
    browser,
    [
      { label: 'My Art Browser', png: galleryPng },
      { label: 'Movie Replay 4x', png: replayPng },
      { label: 'Hold Delete -> Undo', png: restoredPng },
    ],
    join(outDir, `filmstrip-gallery-${preset.name}.jpg`)
  );

  const passed =
    hasNowBadge &&
    drawCards >= 2 &&
    Number(badgeText) >= 2 &&
    initialCards >= 2 &&
    replayNonBlank &&
    cardsAfterEarlyRelease === initialCards &&
    cardsAfterDelete === initialCards - 1 &&
    cardsAfterUndo === initialCards;

  return {
    flow: 'gallery-movie-replay-and-safe-delete',
    viewport: preset.name,
    passed,
    details: `cards=${initialCards}, badge=${badgeText}, now=${hasNowBadge}, replay=${replayNonBlank}, early=${cardsAfterEarlyRelease}, del=${cardsAfterDelete}, undo=${cardsAfterUndo}`,
    filmstripPath: film.path,
    filmstripBytes: film.bytes,
  };
}

export async function runParentGateA11yAndBackup(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;
  const externalUrls: string[] = [];
  const onReq = (urlStr: string) => {
    if (
      !urlStr.startsWith('http://127.0.0.1') &&
      !urlStr.startsWith('data:') &&
      !urlStr.startsWith('blob:')
    ) {
      externalUrls.push(urlStr);
    }
  };
  page.on('request', (req) => onReq(req.url()));

  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas boundingBox');
  await dragStroke(
    page,
    box.x + box.width * 0.3,
    box.y + box.height * 0.45,
    box.x + box.width * 0.68,
    box.y + box.height * 0.45,
    6
  );

  // 1. Short hold must NOT open 2000ms Parent Gate
  const parentTrigger = await openDeskMenuForControl(page, '#btn-parent-gate');
  await holdShortAndRelease(page, parentTrigger);
  const openedEarly = await page.locator('#parent-gate-dialog[open]').isVisible();

  // 2. Full >= 2000ms hold opens Parent Gate
  await holdUntilVisible(page, parentTrigger, '#parent-gate-dialog[open]');

  // 3. Toggle High Contrast + Left-Handed + Color-Shape Helpers
  await page.locator('.parent-switch-input[data-pref-key="highContrast"]').click();
  await page.locator('.parent-switch-input[data-pref-key="leftHanded"]').click();
  await page.locator('.parent-switch-input[data-pref-key="colorShapeHelpers"]').click();
  await page.waitForFunction(
    () =>
      document.body.classList.contains('high-contrast') &&
      document.body.classList.contains('left-handed') &&
      document.body.classList.contains('color-shape-helpers')
  );
  await waitForLayoutSettle(page);
  const parentOpenPng = await page.screenshot({ type: 'png' });

  await page.locator('#btn-close-parent-gate').click();
  await page.locator('#parent-gate-dialog[open]').waitFor({ state: 'hidden' });
  await waitForLayoutSettle(page);
  const a11yDeskPng = await page.screenshot({ type: 'png' });

  const bodyFlags = await page.evaluate(() => ({
    hc: document.body.classList.contains('high-contrast'),
    lh: document.body.classList.contains('left-handed'),
    symbols: document.body.classList.contains('color-shape-helpers'),
  }));

  // 4. Dark Mode System Detection, Parent Override Persistence Across Reload & Contrast Audit
  await page.evaluate(() => {
    window.__STUDIO_DEBUG__?.setHighContrast(false);
    window.__STUDIO_DEBUG__?.setLeftHanded(false);
    window.__STUDIO_DEBUG__?.setColorShapeHelpers(false);
  });
  await page.waitForFunction(
    () =>
      !document.body.classList.contains('high-contrast') &&
      !document.body.classList.contains('left-handed') &&
      !document.body.classList.contains('color-shape-helpers')
  );
  await waitForLayoutSettle(page);
  const canvasHashBeforeDark = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await waitForLayoutSettle(page);
  const resolvedDarkAuto = await page.evaluate(() => window.__STUDIO_DEBUG__?.getResolvedTheme() ?? 'light');
  const canvasHashInDark = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const darkContrast = await auditThemeContrast(page, 'dark');

  await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
  await page.locator('#parent-gate-dialog[open]').waitFor({ state: 'visible' });
  await page.locator('.parent-theme-btn[data-theme-pref="light"]').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await waitForLayoutSettle(page);
  const resolvedLightOverride = await page.evaluate(
    () => window.__STUDIO_DEBUG__?.getResolvedTheme() ?? 'dark'
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      Boolean(window.__STUDIO_DEBUG__) && document.getElementById('app-shell')?.dataset.restored === 'true'
  );
  const overridePersisted = await page.evaluate(() => ({
    pref: window.__STUDIO_DEBUG__?.getThemePreference(),
    resolved: window.__STUDIO_DEBUG__?.getResolvedTheme(),
  }));

  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
  await page.locator('#parent-gate-dialog[open]').waitFor({ state: 'visible' });
  await page.locator('.parent-theme-btn[data-theme-pref="dark"]').click();
  await page.locator('#btn-close-parent-gate').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await waitForLayoutSettle(page);
  const darkDeskPng = await page.screenshot({ type: 'png' });
  const darkOverrideContrast = await auditThemeContrast(page, 'dark');

  // Restore system theme and verify JSON backup roundtrip
  const backupRes = await page.evaluate(async () => {
    const dbg = window.__STUDIO_DEBUG__;
    if (!dbg) return { ok: false, artworks: 0 };
    dbg.setThemePreference('system');
    const json = await dbg.exportBackupJson();
    dbg.clearCanvasConfirmed();
    return dbg.importBackupJson(json);
  });
  await waitForLayoutSettle(page);
  const backupPng = await page.screenshot({ type: 'png' });

  const film = await saveActionFilmstrip(
    browser,
    [
      { label: 'Parent Gate Open', png: parentOpenPng },
      { label: 'HC + LH + Shapes', png: a11yDeskPng },
      { label: 'Moonlit Dark Mode', png: darkDeskPng },
      { label: 'Backup Restored', png: backupPng },
    ],
    join(outDir, `filmstrip-parent-${preset.name}.jpg`)
  );

  const darkOk =
    resolvedDarkAuto === 'dark' &&
    canvasHashBeforeDark === canvasHashInDark &&
    darkContrast.passed &&
    resolvedLightOverride === 'light' &&
    overridePersisted.pref === 'light' &&
    overridePersisted.resolved === 'light' &&
    darkOverrideContrast.passed;

  const passed =
    !openedEarly &&
    bodyFlags.hc &&
    bodyFlags.lh &&
    bodyFlags.symbols &&
    darkOk &&
    backupRes.ok &&
    backupRes.artworks >= 1 &&
    externalUrls.length === 0;

  return {
    flow: 'parent-gate-a11y-and-backup',
    viewport: preset.name,
    passed,
    details: `early=${openedEarly}, flags=${JSON.stringify(bodyFlags)}, darkOk=${darkOk}, backup=${JSON.stringify(backupRes)}, net=${externalUrls.length}`,
    filmstripPath: film.path,
    filmstripBytes: film.bytes,
  };
}
