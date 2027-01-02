import { expect, type Locator, type Page } from '@playwright/test';

export async function waitForStudioReady(page: Page): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#app-shell[data-restored="true"]');
  await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
}

export async function waitForRestoredAfterReload(page: Page): Promise<void> {
  await page.waitForSelector('#app-shell[data-restored="true"]');
  await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
}

export async function waitForLayoutSettle(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  );
}

export async function requireBox(
  page: Page,
  selector = '#studio-canvas'
): Promise<{ x: number; y: number; width: number; height: number }> {
  const loc = page.locator(selector).first();
  await loc.waitFor({ state: 'visible' });
  const box = await loc.boundingBox();
  if (!box) throw new Error(`Missing boundingBox for ${selector}`);
  return box;
}

export async function requireSheetRect(
  page: Page
): Promise<{ left: number; top: number; width: number; height: number }> {
  const rect = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
  if (!rect) throw new Error('Missing getSheetClientRect()');
  return rect;
}

export async function waitForAspectSynced(page: Page, orientation?: 'portrait' | 'landscape'): Promise<void> {
  await page.waitForFunction((orient) => {
    const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
    const dbg = window.__STUDIO_DEBUG__;
    if (!c || !dbg || c.clientWidth <= 20 || c.clientHeight <= 20 || c.width <= 20 || c.height <= 20) {
      return false;
    }
    const domAr = c.clientWidth / c.clientHeight;
    const backAr = c.width / c.height;
    const drift = Math.abs(backAr - domAr) / Math.max(domAr, backAr);
    if (drift >= 0.02) return false;
    const dims = dbg.getDimensions();
    if (orient === 'landscape') return dims.width > dims.height && c.clientWidth > c.clientHeight;
    if (orient === 'portrait') return dims.height > dims.width && c.clientHeight > c.clientWidth;
    return true;
  }, orientation);
  await waitForLayoutSettle(page);
}

export async function waitForRipplesSettled(page: Page): Promise<void> {
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getActiveRippleCount?.() ?? 0) === 0);
  await waitForLayoutSettle(page);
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

export async function holdUntilVisible(
  page: Page,
  trigger: string | Locator,
  target: string | Locator,
  timeoutMs = 4000
): Promise<void> {
  const triggerLoc = typeof trigger === 'string' ? page.locator(trigger).first() : trigger.first();
  const targetLoc = typeof target === 'string' ? page.locator(target).first() : target.first();
  await triggerLoc.scrollIntoViewIfNeeded();
  const box = await triggerLoc.boundingBox();
  if (!box) throw new Error('Missing boundingBox for hold trigger');
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down();
  try {
    await expect(targetLoc).toBeVisible({ timeout: timeoutMs });
  } finally {
    await page.mouse.up();
  }
}

export async function holdShortAndRelease(page: Page, trigger: string | Locator): Promise<void> {
  const loc = typeof trigger === 'string' ? page.locator(trigger).first() : trigger.first();
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  if (!box) throw new Error('Missing boundingBox for short hold trigger');
  const handle = await loc.elementHandle();
  if (!handle) throw new Error('Missing elementHandle for short hold trigger');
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

export async function selectToolIfInactive(page: Page, toolId: string): Promise<void> {
  const railBtn = page.locator(`#tool-rail .tool-btn[data-tool="${toolId}"]`).first();
  if ((await railBtn.isVisible()) && (await railBtn.getAttribute('aria-pressed')) === 'true') return;
  if (await railBtn.isVisible()) {
    await railBtn.click();
    return;
  }
  const brushBtn = page.locator(`#brush-picker-grid .tool-btn[data-tool="${toolId}"]`).first();
  if (!(await brushBtn.isVisible())) {
    await page.locator('#btn-active-brush').click();
  }
  await brushBtn.waitFor({ state: 'visible' });
  await brushBtn.click();
  if (await page.locator('#brush-popover').isVisible()) {
    await page.locator('#btn-close-brush-popover').click();
  }
}

export async function selectSwatch(page: Page, swatchId: string): Promise<void> {
  const swatch = page.locator(`[data-swatch-id="${swatchId}"]`).first();
  if (!(await swatch.isVisible())) {
    const pot = page.locator('#btn-color-pot');
    if (await pot.isVisible()) await pot.click();
  }
  await swatch.waitFor({ state: 'visible' });
  await swatch.click();
}

export async function clickFirstVisible(page: Page, selectors: readonly string[]): Promise<boolean> {
  for (const sel of selectors) {
    if (await page.locator(sel).isVisible()) {
      await page.locator(sel).click();
      return true;
    }
  }
  return false;
}

export async function openBoxControl(page: Page, selector: string): Promise<void> {
  if (
    selector === '#btn-symmetry' &&
    (await clickFirstVisible(page, ['#btn-dock-mirror', '#btn-tablet-mirror']))
  ) {
    return;
  }
  if (
    selector === '#btn-shapes' &&
    (await clickFirstVisible(page, ['#btn-compact-shapes', '#btn-tablet-shapes']))
  ) {
    return;
  }
  if (selector === '#btn-drawing-to-coloring') {
    if (await clickFirstVisible(page, ['#btn-tablet-outline'])) return;
    if (await page.locator('#btn-compact-stickers').isVisible()) {
      await page.locator('#btn-paper-sheet').click();
      await page.locator('#btn-paper-outline').click();
      return;
    }
  }
  const target = page.locator(selector).first();
  if (!(await target.isVisible())) await page.locator('#btn-dock-addons').click();
  await target.waitFor({ state: 'visible' });
  await target.click();
}

export async function openDeskMenuTrigger(page: Page, selector: string): Promise<string> {
  if (await page.locator(selector).first().isVisible()) return selector;
  if (selector === '#btn-gallery') {
    const sheetsBtn = page.locator('#btn-sheets-ribbon').first();
    if (await sheetsBtn.isVisible()) return '#btn-sheets-ribbon';
    if (await page.locator('#btn-desk-gallery').isVisible()) return '#btn-desk-gallery';
  }
  if (await page.locator('#btn-desk-menu').isVisible()) {
    await page.locator('#btn-desk-menu').click();
  }
  if (selector === '#btn-gallery' && (await page.locator('#btn-desk-gallery').isVisible())) {
    return '#btn-desk-gallery';
  }
  await page.locator(selector).first().waitFor({ state: 'visible' });
  return selector;
}

export async function openCreativeMode(page: Page, tabSelector: string): Promise<void> {
  if (
    tabSelector === '#btn-mode-stickers' &&
    (await clickFirstVisible(page, ['#btn-compact-stickers', '#btn-tablet-stickers']))
  ) {
    return;
  }
  if (
    tabSelector === '#btn-mode-fold' &&
    (await clickFirstVisible(page, ['#btn-compact-cutout', '#btn-tablet-cutout']))
  ) {
    return;
  }
  if (tabSelector === '#btn-mode-pattern') {
    const activeBrush = page.locator('#btn-active-brush');
    if (await activeBrush.isVisible()) {
      await activeBrush.click();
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
    return;
  }
  const btn = page.locator(tabSelector).first();
  if (!(await btn.isVisible())) await page.locator('#btn-dock-addons').click();
  await btn.waitFor({ state: 'visible' });
  await btn.click();
}

export async function openPatternMakerFromToolbar(page: Page): Promise<void> {
  const patBtn = page.locator('#tool-rail .tool-btn[data-tool="pattern_brush"]');
  const railBucket = page.locator('#tool-rail .tool-btn[data-tool="bucket"]');
  if (await patBtn.isVisible()) {
    const isPatternActive = (await patBtn.getAttribute('aria-pressed')) === 'true';
    const targetBtn = isPatternActive ? patBtn : railBucket;
    await targetBtn.click();
    if (!(await page.locator('#btn-brush-pattern-maker').isVisible())) {
      await targetBtn.click();
    }
  } else if (await railBucket.isVisible()) {
    await railBucket.click();
    if (!(await page.locator('#btn-brush-pattern-maker').isVisible())) {
      await railBucket.click();
    }
  } else {
    const activeBrush = page.locator('#btn-active-brush');
    await activeBrush.click();
    if (!(await page.locator('#btn-brush-pattern-maker').isVisible())) {
      await page.locator('#brush-picker-grid .tool-btn[data-tool="bucket"]').click();
      if (!(await page.locator('#btn-brush-pattern-maker').isVisible())) {
        await activeBrush.click();
      }
    }
  }
  await page.locator('#btn-brush-pattern-maker').waitFor({ state: 'visible' });
  await page.locator('#btn-brush-pattern-maker').click();
}

export async function drawOnCanvasFrac(
  page: Page,
  x0f: number,
  y0f: number,
  x1f: number,
  y1f: number
): Promise<void> {
  const box = await requireBox(page);
  await dragStroke(
    page,
    box.x + box.width * x0f,
    box.y + box.height * y0f,
    box.x + box.width * x1f,
    box.y + box.height * y1f,
    6
  );
}

export async function countNonPaperPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    if (!dbg) return 0;
    const { width, height } = dbg.getDimensions();
    let hits = 0;
    for (let y = 0.2; y <= 0.8; y += 0.025) {
      for (let x = 0.2; x <= 0.8; x += 0.025) {
        const px = dbg.readCanvasPixel(Math.round(width * x), Math.round(height * y));
        if (px[0] < 235 || px[1] < 235 || px[2] < 225) hits += 1;
      }
    }
    return hits;
  });
}

export async function waitForStoredCommands(page: Page, minCount: number): Promise<void> {
  await expect
    .poll(async () => (await page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount())) ?? 0)
    .toBeGreaterThanOrEqual(minCount);
}

export async function waitForExactStoredCommands(page: Page, count: number): Promise<void> {
  await expect
    .poll(async () => (await page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount())) ?? -1)
    .toBe(count);
}

export async function openReplayModal(page: Page): Promise<void> {
  const topReplay = page.locator('#btn-top-replay');
  if (await topReplay.isVisible()) {
    await topReplay.click();
  } else {
    await expect(page.locator('#btn-desk-menu')).toBeVisible();
    await page.locator('#btn-desk-menu').click();
    await expect(page.locator('#btn-desk-replay')).toBeVisible();
    await page.locator('#btn-desk-replay').click();
  }
  await expect(page.locator('#replay-dialog[open]')).toBeVisible();
}

export async function waitForReplayComplete(page: Page, minOps = 1): Promise<void> {
  await page.waitForFunction(
    (min) => {
      const sc = document.getElementById('replay-scrubber') as HTMLInputElement | null;
      return Boolean(sc && Number(sc.max) >= min && Number(sc.value) >= Number(sc.max));
    },
    minOps,
    { timeout: 10_000 }
  );
}
