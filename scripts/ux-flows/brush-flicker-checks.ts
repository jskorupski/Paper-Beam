/**
 * Marker anti-flicker (`FLICKER-ZERO-01`) and non-commutative z-order glaze (`ZORDER-BLEND-01`)
 * checks extracted from `scripts/ux-flows/core-flows.ts` (`ARCH-ERGONOMICS-01`).
 */

import type { Page } from '../lib/agent-harness';
import { dragStroke, selectSwatch, selectTool, waitForLayoutSettle } from './types';

export async function checkMarkerAntiFlicker(
  page: Page,
  paperId: 'warm_ivory' | 'starry_midnight'
): Promise<{
  paper: string;
  maxDelta: number;
  paperDelta: number;
  liveRgb: number[];
  committedRgb: number[];
}> {
  await page.evaluate(() => window.__STUDIO_DEBUG__?.clearCanvasConfirmed());
  await page.locator('#btn-paper-sheet').click();
  await page.locator(`[data-paper-stock="${paperId}"]`).click();
  await page.locator('#btn-close-paper-popover').click();
  await selectTool(page, 'marker');
  await selectSwatch(page, paperId === 'starry_midnight' ? 'cyan' : 'vermilion');

  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas boundingBox for FLICKER-ZERO-01');
  const x0 = box.x + box.width * 0.25;
  const y0 = box.y + box.height * 0.5;
  const x1 = box.x + box.width * 0.75;
  const y1 = box.y + box.height * 0.5;

  const sampleInfo = await page.evaluate(() => {
    const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return null;
    const cx = Math.round(c.width * 0.5);
    const cy = Math.round(c.height * 0.5);
    const p = ctx.getImageData(cx, cy, 1, 1).data;
    return { cx, cy, paperRgb: [p[0], p[1], p[2]] };
  });
  if (!sampleInfo) throw new Error('Failed reading #studio-canvas 2D context');

  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 10 });
  const liveRgb = await page.evaluate(
    ({ cx, cy }) =>
      new Promise<number[]>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
            const ctx = c?.getContext('2d');
            if (!ctx) return resolve([0, 0, 0]);
            const p = ctx.getImageData(cx, cy, 1, 1).data;
            resolve([p[0], p[1], p[2]]);
          });
        });
      }),
    { cx: sampleInfo.cx, cy: sampleInfo.cy }
  );

  await page.mouse.up();
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? -1) === 0);
  await waitForLayoutSettle(page);
  const committedRgb = await page.evaluate(
    ({ cx, cy }) => {
      const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
      const ctx = c?.getContext('2d');
      if (!ctx) return [0, 0, 0];
      const p = ctx.getImageData(cx, cy, 1, 1).data;
      return [p[0], p[1], p[2]];
    },
    { cx: sampleInfo.cx, cy: sampleInfo.cy }
  );

  const maxDelta = Math.max(
    Math.abs(liveRgb[0] - committedRgb[0]),
    Math.abs(liveRgb[1] - committedRgb[1]),
    Math.abs(liveRgb[2] - committedRgb[2])
  );
  const paperDelta = Math.max(
    Math.abs(committedRgb[0] - sampleInfo.paperRgb[0]),
    Math.abs(committedRgb[1] - sampleInfo.paperRgb[1]),
    Math.abs(committedRgb[2] - sampleInfo.paperRgb[2])
  );
  return { paper: paperId, maxDelta, paperDelta, liveRgb, committedRgb };
}

export async function checkMarkerZOrderNonCommutative(page: Page): Promise<{
  passed: boolean;
  redOverBlue: number[];
  blueOverRed: number[];
  channelDiff: number;
}> {
  await page.evaluate(() => window.__STUDIO_DEBUG__?.clearCanvasConfirmed());
  await page.locator('#btn-paper-sheet').click();
  await page.locator('[data-paper-stock="warm_ivory"]').click();
  await page.locator('#btn-close-paper-popover').click();

  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas boundingBox for ZORDER-BLEND-01');

  await selectTool(page, 'marker');

  // Left band (x = 0.35, y = 0.5): Cobalt first, Vermilion on top
  await selectSwatch(page, 'cobalt');
  await dragStroke(
    page,
    box.x + box.width * 0.25,
    box.y + box.height * 0.5,
    box.x + box.width * 0.45,
    box.y + box.height * 0.5,
    8
  );
  await selectSwatch(page, 'vermilion');
  await dragStroke(
    page,
    box.x + box.width * 0.35,
    box.y + box.height * 0.38,
    box.x + box.width * 0.35,
    box.y + box.height * 0.62,
    8
  );

  // Right band (x = 0.65, y = 0.5): Vermilion first, Cobalt on top
  await dragStroke(
    page,
    box.x + box.width * 0.65,
    box.y + box.height * 0.38,
    box.x + box.width * 0.65,
    box.y + box.height * 0.62,
    8
  );
  await selectSwatch(page, 'cobalt');
  await dragStroke(
    page,
    box.x + box.width * 0.55,
    box.y + box.height * 0.5,
    box.x + box.width * 0.75,
    box.y + box.height * 0.5,
    8
  );

  await waitForLayoutSettle(page);
  const { redOverBlue, blueOverRed } = await page.evaluate(() => {
    const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) {
      return { redOverBlue: [0, 0, 0], blueOverRed: [0, 0, 0] };
    }
    const ly = Math.round(c.height * 0.5);
    const pLeft = ctx.getImageData(Math.round(c.width * 0.35), ly, 1, 1).data;
    const pRight = ctx.getImageData(Math.round(c.width * 0.65), ly, 1, 1).data;
    return {
      redOverBlue: [pLeft[0], pLeft[1], pLeft[2]],
      blueOverRed: [pRight[0], pRight[1], pRight[2]],
    };
  });

  const channelDiff = Math.max(
    Math.abs(redOverBlue[0] - blueOverRed[0]),
    Math.abs(redOverBlue[1] - blueOverRed[1]),
    Math.abs(redOverBlue[2] - blueOverRed[2])
  );
  const passed =
    redOverBlue[0] > redOverBlue[2] + 15 && blueOverRed[2] > blueOverRed[0] + 15 && channelDiff >= 30;
  return { passed, redOverBlue, blueOverRed, channelDiff };
}
