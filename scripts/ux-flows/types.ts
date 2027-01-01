import {
  type Browser,
  captureSheetFrame,
  type Page,
  saveActionFilmstrip,
  type ViewportPreset,
} from '../lib/agent-harness';

export { captureSheetFrame };

export interface FlowResult {
  flow: string;
  viewport: string;
  passed: boolean;
  details: string;
  filmstripPath: string;
  filmstripBytes: number;
}

export interface FlowContext {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
  saveFilmstrip?: (
    frames: ReadonlyArray<{ label: string; png: Uint8Array }>,
    outPath: string
  ) => Promise<{ path: string; bytes: number }>;
}

export type FlowRunner = (ctx: FlowContext) => Promise<FlowResult>;

export async function saveFlowFilmstrip(
  ctx: FlowContext,
  frames: ReadonlyArray<{ label: string; png: Uint8Array }>,
  outPath: string
): Promise<{ path: string; bytes: number }> {
  return ctx.saveFilmstrip
    ? ctx.saveFilmstrip(frames, outPath)
    : saveActionFilmstrip(ctx.browser, frames, outPath);
}

export async function waitForLayoutSettle(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  );
}

export async function dragStroke(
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

export async function selectSwatch(page: Page, swatchId: string): Promise<void> {
  const swatch = page.locator(`[data-swatch-id="${swatchId}"]`).first();
  if (!(await swatch.isVisible())) {
    const pot = page.locator('#btn-color-pot');
    if (await pot.isVisible()) {
      await pot.click();
    }
  }
  await swatch.waitFor({ state: 'visible' });
  await swatch.click();
}

export async function selectTool(page: Page, toolId: string): Promise<void> {
  const railBtn = page.locator(`#tool-rail .tool-btn[data-tool="${toolId}"]`).first();
  if ((await railBtn.isVisible()) && (await railBtn.getAttribute('aria-pressed')) === 'true') return;
  if (await railBtn.isVisible()) {
    await railBtn.click();
    return;
  }
  const brushGridBtn = page.locator(`#brush-picker-grid .tool-btn[data-tool="${toolId}"]`).first();
  if (!(await brushGridBtn.isVisible())) {
    await page.locator('#btn-active-brush').click();
  }
  await brushGridBtn.waitFor({ state: 'visible' });
  await brushGridBtn.click();
  if (await page.locator('#brush-popover').isVisible()) {
    await page.locator('#btn-close-brush-popover').click();
  }
}

export async function selectRainbowSub(page: Page, sub: 'rainbow' | 'glitter'): Promise<void> {
  await selectTool(page, 'rainbow_glitter');
  const subBtn = page.locator(`[data-rainbow-sub="${sub}"]`);
  if (!(await subBtn.isVisible())) {
    const activeBrush = page.locator('#btn-active-brush');
    const railRainbow = page.locator('#tool-rail .tool-btn[data-tool="rainbow_glitter"]').first();
    if (await activeBrush.isVisible()) {
      await activeBrush.click();
    } else if (await railRainbow.isVisible()) {
      await railRainbow.click();
    }
  }
  await subBtn.waitFor({ state: 'visible' });
  await subBtn.click();
  if (await page.locator('#btn-close-brush-popover').isVisible()) {
    await page.locator('#btn-close-brush-popover').click();
  }
}

export async function openBoxControl(page: Page, selector: string): Promise<void> {
  if (selector === '#btn-symmetry') {
    const mirrorBtn = (await page.locator('#btn-dock-mirror').isVisible())
      ? page.locator('#btn-dock-mirror')
      : page.locator('#btn-tablet-mirror');
    await mirrorBtn.waitFor({ state: 'visible' });
    await mirrorBtn.click();
    return;
  }
  if (selector === '#btn-shapes') {
    for (const id of ['#btn-compact-shapes', '#btn-tablet-shapes']) {
      if (await page.locator(id).isVisible()) {
        await page.locator(id).click();
        return;
      }
    }
  }
  if (selector === '#btn-drawing-to-coloring') {
    if (await page.locator('#btn-tablet-outline').isVisible()) {
      await page.locator('#btn-tablet-outline').click();
      return;
    }
    if (await page.locator('#btn-compact-stickers').isVisible()) {
      await page.locator('#btn-paper-sheet').click();
      await page.locator('#btn-paper-outline').waitFor({ state: 'visible' });
      await page.locator('#btn-paper-outline').click();
      return;
    }
  }
  const target = page.locator(selector).first();
  if (!(await target.isVisible())) {
    await page.locator('#btn-dock-addons').click();
  }
  await target.waitFor({ state: 'visible' });
  await target.click();
}

export async function openDeskMenuForControl(page: Page, targetSelector: string): Promise<string> {
  const direct = page.locator(targetSelector).first();
  if (await direct.isVisible()) return targetSelector;
  if (targetSelector === '#btn-gallery') {
    const sheetsBtn = page.locator('#btn-sheets-ribbon').first();
    if (await sheetsBtn.isVisible()) return '#btn-sheets-ribbon';
    if (await page.locator('#btn-desk-gallery').isVisible()) return '#btn-desk-gallery';
  }
  if (await page.locator('#btn-desk-menu').isVisible()) {
    await page.locator('#btn-desk-menu').click();
  }
  if (targetSelector === '#btn-gallery') {
    const deskGallery = page.locator('#btn-desk-gallery').first();
    if (await deskGallery.isVisible()) return '#btn-desk-gallery';
  }
  await direct.waitFor({ state: 'visible' });
  return targetSelector;
}

export async function openModeTab(page: Page, tabBtnSelector: string, dialogSelector: string): Promise<void> {
  if (tabBtnSelector === '#btn-mode-stickers') {
    for (const id of ['#btn-compact-stickers', '#btn-tablet-stickers']) {
      if (await page.locator(id).isVisible()) {
        await page.locator(id).click();
        await page.locator(dialogSelector).waitFor({ state: 'visible' });
        return;
      }
    }
  }
  if (tabBtnSelector === '#btn-mode-fold') {
    for (const id of ['#btn-compact-cutout', '#btn-tablet-cutout']) {
      if (await page.locator(id).isVisible()) {
        await page.locator(id).click();
        await page.locator(dialogSelector).waitFor({ state: 'visible' });
        return;
      }
    }
  }
  if (tabBtnSelector === '#btn-mode-pattern') {
    if (await page.locator('#btn-active-brush').isVisible()) {
      await page.locator('#btn-active-brush').click();
      const patTool = page.locator('#brush-picker-grid .tool-btn[data-tool="pattern_brush"]');
      if (await patTool.isVisible()) await patTool.click();
    } else {
      const railPat = page.locator('#tool-rail .tool-btn[data-tool="pattern_brush"]');
      await railPat.click();
      if (!(await page.locator('#btn-brush-pattern-maker').isVisible())) {
        await railPat.click();
      }
    }
    await page.locator('#btn-brush-pattern-maker').waitFor({ state: 'visible' });
    await page.locator('#btn-brush-pattern-maker').click();
    await page.locator(dialogSelector).waitFor({ state: 'visible' });
    return;
  }
  const btn = page.locator(tabBtnSelector).first();
  if (!(await btn.isVisible())) {
    await page.locator('#btn-dock-addons').click();
  }
  await btn.waitFor({ state: 'visible' });
  await btn.click();
  await page.locator(dialogSelector).waitFor({ state: 'visible' });
}

export async function holdUntilVisible(
  page: Page,
  triggerSelector: string,
  targetSelector: string,
  timeoutMs = 4000
): Promise<void> {
  const trigger = page.locator(triggerSelector).first();
  await trigger.scrollIntoViewIfNeeded();
  const box = await trigger.boundingBox();
  if (!box) throw new Error(`Missing boundingBox for holdUntilVisible(${triggerSelector})`);
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down();
  try {
    await page.locator(targetSelector).first().waitFor({ state: 'visible', timeout: timeoutMs });
  } finally {
    await page.mouse.up();
  }
}

export async function holdShortAndRelease(page: Page, triggerSelector: string): Promise<void> {
  const loc = page.locator(triggerSelector).first();
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  if (!box) throw new Error(`Missing boundingBox for holdShortAndRelease(${triggerSelector})`);
  const handle = await loc.elementHandle();
  if (!handle) throw new Error(`Missing elementHandle for holdShortAndRelease(${triggerSelector})`);
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down();
  try {
    await page.waitForFunction(
      (el) => {
        if (!el.classList.contains('is-holding')) return false;
        const deg = Number.parseFloat(el.style.getPropertyValue('--hold-deg') || '0');
        return deg >= 15;
      },
      handle,
      { timeout: 2000 }
    );
  } finally {
    await page.mouse.up();
    await handle.dispose();
  }
}

export async function openTierSwitcherUi(page: Page): Promise<void> {
  const target = await openDeskMenuForControl(page, '#btn-tier');
  await holdUntilVisible(page, target, '#tier-dialog[open]');
}
