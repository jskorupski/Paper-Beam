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
