import type { Browser, Page, ViewportPreset } from '../lib/agent-harness';

export interface FlowResult {
  flow: string;
  viewport: string;
  passed: boolean;
  details: string;
  filmstripPath: string;
  filmstripBytes: number;
}

export type FlowRunner = (ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}) => Promise<FlowResult>;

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
  const btn = page.locator(`.tool-btn[data-tool="${toolId}"]`).first();
  if ((await btn.getAttribute('aria-pressed')) === 'true') return;
  if (!(await btn.isVisible())) {
    await page.locator('#btn-paper-sheet').click();
  }
  await btn.waitFor({ state: 'visible' });
  await btn.click();
  if (await page.locator('#paper-popover').isVisible()) {
    await page.locator('#btn-close-paper-popover').click();
  }
}

export async function openBoxControl(page: Page, selector: string): Promise<void> {
  const target = page.locator(selector).first();
  if (!(await target.isVisible())) {
    await page.locator('#btn-paper-sheet').click();
  }
  await target.waitFor({ state: 'visible' });
  await target.click();
}

export async function openModeTab(page: Page, tabBtnSelector: string, dialogSelector: string): Promise<void> {
  await page.locator(tabBtnSelector).click();
  await page.locator(dialogSelector).waitFor({ state: 'visible' });
}

export async function openTierSwitcherUi(
  page: Page,
  holdFn: (sel: string, ms: number) => Promise<void>
): Promise<void> {
  if (await page.locator('#btn-tier').isVisible()) {
    await holdFn('#btn-tier', 920);
  } else {
    await page.locator('#btn-paper-sheet').click();
    await page.locator('#btn-mobile-tier').click();
  }
  await page.locator('#tier-dialog[open]').waitFor({ state: 'visible' });
}
