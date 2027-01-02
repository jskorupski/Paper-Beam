import { getColoringPageById } from '../../src/content/coloring';
import { MAX_BACKING_STORE_BYTES } from '../../src/core/constants';
import {
  dragStroke,
  requireBox,
  selectSwatch,
  selectToolIfInactive,
  waitForLayoutSettle,
  waitForRipplesSettled,
  waitForStudioReady,
} from './helpers/studio-e2e-helpers';
import { expect, type Page, test } from './helpers/studio-fixture';

type Snap = { width: number; height: number; data: Uint8ClampedArray };
type SnapHost = Window & { __PB_MATRIX_SNAPS__?: Record<string, Snap> };
type Rect = { left: number; top: number; width: number; height: number };

const dbgHash = (p: Page) => p.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
const dbgUndo = (p: Page) => p.evaluate(() => window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0);
const dbgBytes = (p: Page) => p.evaluate(() => window.__STUDIO_DEBUG__?.getBackingStoreBytes() ?? 0);
const dbgStrokes = (p: Page) => p.evaluate(() => window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? -1);
const dbgZoom = (p: Page) => p.evaluate(() => window.__STUDIO_DEBUG__?.getZoom?.() ?? 1);
const clearSnaps = (p: Page) =>
  p.evaluate(() => {
    delete (window as SnapHost).__PB_MATRIX_SNAPS__;
  });
const toClient = (s: Rect, w: number, h: number, x: number, y: number) => ({
  x: s.left + (x / w) * s.width,
  y: s.top + (y / h) * s.height,
});
const readPixels = (p: Page, flat: readonly number[]) =>
  p.evaluate(
    (cs) =>
      Array.from({ length: cs.length / 2 }, (_, i) => {
        return window.__STUDIO_DEBUG__?.readCanvasPixel(cs[i * 2], cs[i * 2 + 1]) ?? [0, 0, 0, 0];
      }),
    flat
  );

async function bootStudio(page: Page, pageId?: string): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await waitForStudioReady(page);
  await page.evaluate(async (pid) => {
    window.__STUDIO_DEBUG__?.setTier('studio');
    if (pid) await window.__STUDIO_DEBUG__?.loadColoringPage(pid);
  }, pageId ?? null);
  await expect(page.locator('#app-shell')).toHaveAttribute('data-tier', 'studio');
  await waitForLayoutSettle(page);
}

async function getSheetAndDims(page: Page) {
  const res = await page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    const sheet = dbg?.getSheetClientRect?.() ?? null;
    return dbg && sheet ? { dims: dbg.getDimensions(), sheet } : null;
  });
  expect(res).not.toBeNull();
  if (!res) throw new Error('Missing sheet metrics');
  return res;
}

async function captureSnap(page: Page, key: string): Promise<void> {
  const ok = await page.evaluate((k) => {
    const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
    if (!c || c.width <= 0 || c.height <= 0) return false;
    const tmp = document.createElement('canvas');
    [tmp.width, tmp.height] = [c.width, c.height];
    try {
      const ctx = tmp.getContext('2d', { willReadFrequently: true });
      if (!ctx) return false;
      ctx.drawImage(c, 0, 0);
      const host = window as SnapHost;
      const snaps = host.__PB_MATRIX_SNAPS__ ?? {};
      snaps[k] = { width: c.width, height: c.height, data: ctx.getImageData(0, 0, c.width, c.height).data };
      host.__PB_MATRIX_SNAPS__ = snaps;
      return true;
    } finally {
      [tmp.width, tmp.height] = [0, 0];
    }
  }, key);
  expect(ok, `capture "${key}"`).toBe(true);
}

async function diffSnaps(page: Page, aKey: string, bKey: string) {
  const res = await page.evaluate(
    ([ak, bk]) => {
      const s = (window as SnapHost).__PB_MATRIX_SNAPS__;
      const [a, b] = [s?.[ak], s?.[bk]];
      if (!a || !b || a.width !== b.width || a.height !== b.height) return null;
      let [maxDiff, changed] = [0, 0];
      const [ad, bd] = [a.data, b.data];
      for (let i = 0; i < ad.length; i += 4) {
        const d = Math.max(
          Math.abs(ad[i] - bd[i]),
          Math.abs(ad[i + 1] - bd[i + 1]),
          Math.abs(ad[i + 2] - bd[i + 2])
        );
        if (d > maxDiff) maxDiff = d;
        if (d > 4) changed += 1;
      }
      return { maxDiff, changed };
    },
    [aKey, bKey] as const
  );
  expect(res, `diff "${aKey}" vs "${bKey}"`).not.toBeNull();
  return res ?? { maxDiff: 999, changed: 0 };
}

async function waitForGuideHidden(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getSymmetryGuideOpacity?.() ?? 1))
    .toBeLessThan(0.005);
  await waitForLayoutSettle(page);
}

async function getDrawBox(page: Page): Promise<Rect> {
  const box = await requireBox(page);
  const { sheet } = await getSheetAndDims(page);
  const [left, top] = [Math.max(box.x + 8, sheet.left + 8), Math.max(box.y + 8, sheet.top + 8)];
  const right = Math.min(box.x + box.width - 8, sheet.left + sheet.width - 8);
  const bottom = Math.min(box.y + box.height - 8, sheet.top + sheet.height - 8);
  return { left, top, width: Math.max(40, right - left), height: Math.max(40, bottom - top) };
}

async function setBrushOpts(page: Page, sizePx: number, edge?: 'sharp' | 'soft'): Promise<void> {
  await page.locator('#btn-rail-brush-size').click();
  const slider = page.locator('#tier-brush-controls input[aria-label="Brush Size"]');
  await expect(slider).toBeVisible();
  await slider.fill(String(sizePx));
  await slider.dispatchEvent('input');
  if (edge) {
    const chip = page.locator(`#studio-edge-row [data-brush-edge="${edge}"]`);
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
  }
  await page.locator('#btn-close-brush-popover').click();
}

async function clickInkLinesToggle(page: Page): Promise<void> {
  const tabInk = page.locator('#btn-tablet-ink-lines');
  if (await tabInk.isVisible()) {
    await tabInk.click();
    return;
  }
  await page.locator('#btn-paper-sheet').click();
  await page.locator('#btn-paper-ink-lines').waitFor({ state: 'visible' });
  await page.locator('#btn-paper-ink-lines').click();
  await page.locator('#btn-close-paper-popover').click();
}

async function clickOutlineToggle(page: Page): Promise<void> {
  const tabOut = page.locator('#btn-tablet-outline');
  if (await tabOut.isVisible()) {
    await tabOut.click();
    return;
  }
  await page.locator('#btn-paper-sheet').click();
  await page.locator('#btn-paper-outline').waitFor({ state: 'visible' });
  await page.locator('#btn-paper-outline').click();
}

async function selectSymmetry(page: Page, mode: string): Promise<void> {
  const mirrorBtn = (await page.locator('#btn-dock-mirror').isVisible())
    ? page.locator('#btn-dock-mirror')
    : page.locator('#btn-tablet-mirror');
  await mirrorBtn.click();
  if (mode === 'spiral' || mode.startsWith('spiral_')) {
    const spiralTile = page.locator('#symmetry-popover [data-symmetry-mode="spiral"]');
    await expect(spiralTile).toBeVisible();
    if ((await spiralTile.getAttribute('aria-pressed')) !== 'true') {
      await spiralTile.click();
    }
    const chip = page.locator(`#spiral-sub-toggle [data-spiral-mode="${mode}"]`);
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(page.locator('#symmetry-popover')).toBeHidden();
    return;
  }
  const btn = page.locator(`#symmetry-popover [data-symmetry-mode="${mode}"]`);
  await expect(btn).toBeVisible();
  if ((await btn.getAttribute('aria-pressed')) !== 'true') {
    await btn.click();
  } else {
    await page.locator('#btn-close-symmetry-popover').click();
  }
  await expect(page.locator('#symmetry-popover')).toBeHidden();
}

async function setLayerStyle(page: Page, idx: number, opacity: number, blend: 'multiply' | 'screen') {
  if (!(await page.locator('#layers-popover').isVisible())) await page.locator('#btn-layers').click();
  await page.locator(`#layers-popover .layer-row[data-layer-index="${idx}"] .layer-select-btn`).click();
  for (const sel of [`[data-layer-opacity="${opacity}"]`, `[data-layer-blend="${blend}"]`]) {
    const chip = page.locator(`#layers-popover ${sel}`);
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
  }
}

const PARITY_BRUSHES = [
  ['fineliner', 14, 'cobalt', 0.2, 1, null, false],
  ['crayon', 26, 'vermilion', 0.3, 1, null, false],
  ['chalk', 28, 'mint', 0.4, 1, null, false],
  ['watercolor', 32, 'cobalt', 0.5, 0.85, 'sharp', false],
  ['watercolor', 32, 'violet', 0.6, 0.85, 'soft', false],
  ['smudge', 34, null, 0.72, 0.85, null, true],
  ['eraser', 34, null, 0.82, null, null, true],
] as const;

async function verifyParityMatrix(page: Page, ctxLabel: string): Promise<void> {
  const a = await getDrawBox(page);
  await selectToolIfInactive(page, 'crayon');
  await page.evaluate(() => window.__STUDIO_DEBUG__?.setBrushOpacity(1));
  await setBrushOpts(page, 38);
  const [by0, by1] = [a.top + a.height * 0.68, a.top + a.height * 0.88];
  for (const [sw, xf] of [
    ['cobalt', 0.36],
    ['vermilion', 0.46],
  ] as const) {
    await selectSwatch(page, sw);
    await dragStroke(page, a.left + a.width * xf, by0, a.left + a.width * xf, by1, 8);
  }
  await waitForLayoutSettle(page);

  for (const [tool, sizePx, swatch, yf, opacity, edge, needsBase] of PARITY_BRUSHES) {
    await selectToolIfInactive(page, tool);
    if (swatch) await selectSwatch(page, swatch);
    if (opacity !== null) await page.evaluate((op) => window.__STUDIO_DEBUG__?.setBrushOpacity(op), opacity);
    await setBrushOpts(page, sizePx, edge ?? undefined);
    await waitForLayoutSettle(page);
    const [x0, x1, y] = [
      a.left + a.width * (needsBase ? 0.32 : 0.25),
      a.left + a.width * (needsBase ? 0.64 : 0.72),
      a.top + a.height * yf,
    ];
    const tag = `${ctxLabel} ${tool}${edge ? `-${edge}` : ''}`;

    await captureSnap(page, 'before');
    await page.mouse.move(x0, y);
    await page.mouse.down();
    await page.mouse.move(x1, y, { steps: 8 });
    await expect.poll(() => dbgStrokes(page)).toBe(1);
    await waitForLayoutSettle(page);
    await captureSnap(page, 'live');
    await page.mouse.up();
    await expect.poll(() => dbgStrokes(page)).toBe(0);
    await waitForLayoutSettle(page);
    await captureSnap(page, 'after');

    expect((await diffSnaps(page, 'before', 'after')).changed, `${tag} mutated`).toBeGreaterThan(20);
    expect((await diffSnaps(page, 'live', 'after')).maxDiff, `${tag} maxDiff`).toBeLessThanOrEqual(3);
  }
  await clearSnaps(page);
}

async function runSymmetryUndoCheck(
  page: Page,
  opts: { tool: string; swatch: string; sizePx: number; sym: string; opacity?: number; stress?: boolean }
): Promise<void> {
  await bootStudio(page);
  await selectToolIfInactive(page, opts.tool);
  await selectSwatch(page, opts.swatch);
  if (opts.opacity !== undefined) {
    await page.evaluate((op) => window.__STUDIO_DEBUG__?.setBrushOpacity(op), opts.opacity);
  }
  await setBrushOpts(page, opts.sizePx);
  await expect(page.locator('#rail-size-label')).toHaveText(`Size ${opts.sizePx}`);
  await selectSymmetry(page, opts.sym);
  expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getSymmetryMode())).toBe(opts.sym);
  await waitForGuideHidden(page);

  const beforeHash = await dbgHash(page);
  await captureSnap(page, 'sym-before');
  const a = await getDrawBox(page);
  await page.mouse.move(a.left + a.width * 0.42, a.top + a.height * 0.44);
  await page.mouse.down();
  await page.mouse.move(a.left + a.width * 0.22, a.top + a.height * 0.24, { steps: 9 });
  await page.mouse.move(a.left + a.width * 0.18, a.top + a.height * 0.7, { steps: 9 });
  await expect.poll(() => dbgStrokes(page)).toBe(1);
  await waitForLayoutSettle(page);
  if (opts.stress) {
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getWetTileCount() ?? 0)).toBeGreaterThan(0);
    expect(await dbgBytes(page)).toBeLessThanOrEqual(MAX_BACKING_STORE_BYTES);
  }

  await page.mouse.up();
  await expect.poll(() => dbgStrokes(page)).toBe(0);
  await waitForLayoutSettle(page);
  expect(await dbgUndo(page)).toBeGreaterThanOrEqual(1);
  expect(await dbgHash(page)).not.toBe(beforeHash);
  if (opts.stress) expect(await dbgBytes(page)).toBeLessThanOrEqual(MAX_BACKING_STORE_BYTES);

  await page.locator('#btn-undo').click();
  await waitForGuideHidden(page);
  await captureSnap(page, 'sym-after');
  expect(await dbgHash(page)).toBe(beforeHash);
  expect((await diffSnaps(page, 'sym-before', 'sym-after')).maxDiff).toBe(0);
  if (opts.stress) expect(await dbgBytes(page)).toBeLessThanOrEqual(MAX_BACKING_STORE_BYTES);
  await clearSnaps(page);
}

async function resolvePuppyEars(page: Page) {
  const dims = await page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    const sh = dbg?.getSheetClientRect?.();
    if (!dbg || !sh) return null;
    const { width: cw, height: ch } = dbg.getDimensions();
    return { cw, ch, sh };
  });
  expect(dims).not.toBeNull();
  if (!dims) throw new Error('Missing animals-puppy dimensions');
  const { cw, ch, sh } = dims;

  const puppy = getColoringPageById('animals-puppy');
  const svg = puppy?.composeAdaptiveSvg ? puppy.composeAdaptiveSvg(cw, ch) : '';
  const matches = [
    ...svg.matchAll(
      /transform="translate\(\s*([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s*\)\s*scale\(\s*([+-]?\d*\.?\d+)\s*\)"/g
    ),
  ];
  const last = matches[matches.length - 1];
  expect(last, `Missing animals-puppy transform for ${cw}x${ch}`).toBeDefined();
  const tx = Number(last?.[1] ?? 0);
  const ty = Number(last?.[2] ?? 0);
  const sc = Number(last?.[3] ?? 1);
  const cx = Math.round(cw * 0.5);
  const lx = Math.round(495 * sc + tx);
  const ly = Math.round(515 * sc + ty);
  const outL = Math.round(340 * sc + tx);
  const rx = 2 * cx - lx;
  const outR = 2 * cx - outL;

  const regs = await page.evaluate(
    ([x0, x1, x2, x3, y]) => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return [-1, -1, -1, -1];
      return [x0, x1, x2, x3].map((x) => dbg.getColoringRegionAt(x, y));
    },
    [lx, rx, outL, outR, ly] as const
  );
  const pt = (x: number) => ({ x: sh.left + (x / cw) * sh.width, y: sh.top + (ly / ch) * sh.height });
  const g = { lx, ly, rx, outL, outR, regs, earPt: pt(lx), outPt: pt(outL) };
  expect(Math.min(g.regs[0], g.regs[1])).toBeGreaterThan(0);
  expect(g.regs[0]).not.toBe(g.regs[1]);
  expect(g.regs[2]).not.toBe(g.regs[0]);
  expect(g.regs[3]).not.toBe(g.regs[1]);
  return g;
}

test.describe('Brush Compositing, Live Parity & Coloring Matrix', () => {
  test('live preview matches commit (maxDiff <= 3) across brushes at 1x, 2x & Multiply/70%', async ({
    page,
  }) => {
    await bootStudio(page);
    await verifyParityMatrix(page, '1x-normal');

    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.clearCanvasConfirmed();
      document.getElementById('btn-desk-zoom')?.click();
    });
    await expect.poll(() => dbgZoom(page)).toBeGreaterThan(1.9);
    await expect(page.locator('#pan-rail-h')).toBeVisible();
    await waitForLayoutSettle(page);
    await verifyParityMatrix(page, '2x-normal');

    await page.locator('#btn-phone-zoom').click();
    await expect.poll(() => dbgZoom(page)).toBeLessThanOrEqual(1.01);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.clearCanvasConfirmed());
    const area = await getDrawBox(page);
    await selectToolIfInactive(page, 'bucket');
    await selectSwatch(page, 'sunshine');
    await page.mouse.click(area.left + area.width * 0.5, area.top + area.height * 0.5);
    await setLayerStyle(page, 1, 0.7, 'multiply');
    await expect(page.locator('#layers-label')).toHaveText('L2/3');
    await page.locator('#btn-close-layers-popover').click();
    await waitForLayoutSettle(page);
    await verifyParityMatrix(page, '1x-multiply-70');
  });

  test('Spiral dry multi-segment undo restores pixel-exact state after guide fade', async ({ page }) => {
    const opts = { tool: 'crayon', swatch: 'vermilion', sizePx: 28, sym: 'spiral', opacity: 1 };
    await runSymmetryUndoCheck(page, opts);
  });

  test('No Spill x mirror_x paints both puppy ears cleanly with zero outside bleed', async ({ page }) => {
    await bootStudio(page, 'animals-puppy');
    await expect(page.locator('#btn-stay-inside')).toHaveAttribute('aria-pressed', 'true');
    await selectSymmetry(page, 'mirror_x');
    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'vermilion');
    await setBrushOpts(page, 44);
    await waitForLayoutSettle(page);

    const g = await resolvePuppyEars(page);
    await dragStroke(page, g.earPt.x, g.earPt.y, g.outPt.x, g.outPt.y, 10);
    await waitForGuideHidden(page);

    const pts = [g.lx, g.ly, g.rx, g.ly, g.outL, g.ly, g.outR, g.ly];
    const [lEar, rEar, outL, outR] = await readPixels(page, pts);
    expect(lEar[0], 'Left ear painted').toBeGreaterThan(lEar[2] + 45);
    expect(rEar[0], 'Mirrored right ear painted').toBeGreaterThan(rEar[2] + 45);
    expect(Math.min(outL[0], outR[0])).toBeGreaterThan(225);
    expect(Math.min(outL[2], outR[2])).toBeGreaterThan(215);
  });

  test('hidden L2 lines (ink-lines OFF) frees No Spill and Magic Bucket', async ({ page }) => {
    await bootStudio(page, 'animals-puppy');
    await expect(page.locator('#btn-stay-inside')).toHaveAttribute('aria-pressed', 'true');
    await clickInkLinesToggle(page);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const btn =
            document.getElementById('btn-tablet-ink-lines') ?? document.getElementById('btn-paper-ink-lines');
          return btn?.getAttribute('aria-pressed');
        })
      )
      .toBe('false');
    await waitForLayoutSettle(page);

    const g = await resolvePuppyEars(page);
    await selectToolIfInactive(page, 'marker');
    await selectSwatch(page, 'cobalt');
    await setBrushOpts(page, 38);
    await dragStroke(page, g.earPt.x, g.earPt.y, g.outPt.x, g.outPt.y, 10);
    await waitForLayoutSettle(page);
    const [inEar, outEar] = await readPixels(page, [g.lx, g.ly, g.outL, g.ly]);
    expect(inEar[2]).toBeGreaterThan(inEar[0] + 40);
    expect(outEar[2], 'No Spill brush crosses hidden L2 line').toBeGreaterThan(outEar[0] + 40);

    await page.locator('#btn-undo').click();
    await waitForLayoutSettle(page);
    await selectToolIfInactive(page, 'bucket');
    await selectSwatch(page, 'vermilion');
    await page.mouse.click(g.earPt.x, g.earPt.y);
    await waitForLayoutSettle(page);
    const [fillL, fillR, fillOut] = await readPixels(page, [g.lx, g.ly, g.rx, g.ly, g.outL, g.ly]);
    expect(fillL[0]).toBeGreaterThan(fillL[2] + 50);
    expect(fillOut[0], 'Bucket crosses hidden wall').toBeGreaterThan(fillOut[2] + 50);
    expect(fillR[0], 'Bucket reaches opposite ear freely').toBeGreaterThan(fillR[2] + 50);
  });

  test('starry_midnight 50% white crayon box and 1px-gap white box contain Bucket fill', async ({ page }) => {
    await bootStudio(page);
    await page.locator('#btn-paper-sheet').click();
    await page.locator('[data-paper-stock="starry_midnight"]').click();
    await page.locator('#btn-close-paper-popover').click();
    await waitForLayoutSettle(page);

    const { dims, sheet } = await getSheetAndDims(page);
    await selectToolIfInactive(page, 'crayon');
    await selectSwatch(page, 'white');
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setBrushOpacity(0.5));
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getBrushOpacity())).toBeCloseTo(0.5, 2);
    await setBrushOpts(page, 26);

    const [lx0, lx1] = [Math.round(dims.width * 0.16), Math.round(dims.width * 0.36)];
    const [ly0, ly1] = [Math.round(dims.height * 0.3), Math.round(dims.height * 0.68)];
    const pt = (x: number, y: number) => toClient(sheet, dims.width, dims.height, x, y);
    const cPts = [pt(lx0, ly0), pt(lx1, ly0), pt(lx1, ly1), pt(lx0, ly1)];
    for (let i = 0; i < 4; i++) {
      await dragStroke(page, cPts[i].x, cPts[i].y, cPts[(i + 1) % 4].x, cPts[(i + 1) % 4].y, 10);
    }

    // White barrier with exact 1px vertical gap at x = bx along the top wall
    const [bx, by] = [Math.round(dims.width * 0.72), Math.round(dims.height * 0.5)];
    await page.evaluate(
      ([cx, cy]) => {
        const bars = [-50, -90, 50, 10, 51, -90, 50, 10, -90, 0, 10, 95, 91, 0, 10, 95, 0, 90, 101, 10];
        const dbg = window.__STUDIO_DEBUG__;
        for (let i = 0; i < bars.length; i += 4) {
          dbg?.placeShape('rounded_square', cx + bars[i], cy + bars[i + 1], bars[i + 2], bars[i + 3]);
        }
      },
      [bx, by] as const
    );
    await waitForLayoutSettle(page);

    await selectToolIfInactive(page, 'bucket');
    await selectSwatch(page, 'sunshine');
    const [lCx, lCy] = [Math.round((lx0 + lx1) / 2), Math.round((ly0 + ly1) / 2)];
    const [lPt, rPt] = [pt(lCx, lCy), pt(bx, by)];
    const d1 = await dbgUndo(page);
    await page.mouse.click(lPt.x, lPt.y);
    await expect.poll(() => dbgUndo(page)).toBeGreaterThan(d1);
    await waitForRipplesSettled(page);

    await selectSwatch(page, 'cyan');
    const d2 = await dbgUndo(page);
    await page.mouse.click(rPt.x, rPt.y);
    await expect.poll(() => dbgUndo(page)).toBeGreaterThan(d2);
    await waitForLayoutSettle(page);

    const [outX, gapY] = [Math.round(dims.width * 0.06), Math.max(16, by - 140)];
    const probes = [lCx, lCy, outX, lCy, outX + 16, lCy, bx, by, bx, gapY, bx + 16, gapY];
    const [lIn, lOutA, lOutB, rIn, gapA, gapB] = await readPixels(page, probes);
    expect(lIn[0]).toBeGreaterThan(200);
    expect(lIn[1]).toBeGreaterThan(165);
    expect(Math.max(Math.min(lOutA[0], lOutB[0]), Math.min(gapA[0], gapB[0]))).toBeLessThan(65);
    expect(Math.max(Math.min(lOutA[2], lOutB[2]), Math.min(gapA[2], gapB[2]))).toBeLessThan(100);
    expect(rIn[2]).toBeGreaterThan(180);
    expect(rIn[0]).toBeLessThan(60);
  });

  test('Studio Outline Page refuses blank, honors Multiply/Screen opacity & extracts L3 stickers', async ({
    page,
  }) => {
    await bootStudio(page);
    const blankId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '');
    await clickOutlineToggle(page);
    await expect(page.locator('#studio-info-toast')).toHaveText(
      'Draw something first to make an Outline Page!'
    );
    const blankState = await page.evaluate(() => ({
      pageId: window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? null,
      artId: window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '',
    }));
    expect(blankState).toEqual({ pageId: null, artId: blankId });
    await expect(page.locator('#app-shell')).toHaveAttribute('data-mode', 'draw');

    const { dims: d } = await getSheetAndDims(page);
    const [lx, mx, cy, sx] = [d.width * 0.24, d.width * 0.52, d.height * 0.5, d.width * 0.78].map(Math.round);
    await selectSwatch(page, 'cobalt');
    await page.evaluate(([x, y]) => window.__STUDIO_DEBUG__?.placeShape('rounded_square', x, y, 160, 160), [
      lx,
      cy,
    ] as const);
    await setLayerStyle(page, 0, 0.7, 'multiply');
    await setLayerStyle(page, 1, 0.7, 'screen');
    await page.locator('#btn-close-layers-popover').click();

    await selectSwatch(page, 'vermilion');
    await page.evaluate(
      ([a, b, y, s]) => {
        window.__STUDIO_DEBUG__?.placeShape('circle', a, y, 64, 64);
        window.__STUDIO_DEBUG__?.placeShape('circle', b, y, 56, 56);
        window.__STUDIO_DEBUG__?.placeStickerAsset('stk-cat', s, y);
      },
      [lx, mx, cy, sx] as const
    );
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount() ?? 0)).toBe(1);
    await waitForLayoutSettle(page);

    await clickOutlineToggle(page);
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveColoringPageId?.() ?? ''))
      .toMatch(/^custom-coloring-/);
    await expect(page.locator('#studio-info-toast')).toContainText('Outline page ready');
    await expect(page.locator('#btn-stay-inside')).toBeVisible();
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount() ?? -1)).toBe(0);
    await waitForLayoutSettle(page);

    await captureSnap(page, 'outline');
    const ex = await page.evaluate(
      ([a, b, s, y]) => {
        const dbg = window.__STUDIO_DEBUG__;
        const snap = (window as SnapHost).__PB_MATRIX_SNAPS__?.outline;
        const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
        const sh = dbg?.getSheetClientRect?.();
        if (!dbg || !snap || !c || !sh) return null;
        const [cr, dim] = [c.getBoundingClientRect(), dbg.getDimensions()];
        const clamp = (v: number, lim: number) => Math.max(0, Math.min(lim - 1, Math.round(v)));
        const mxP = (v: number) =>
          clamp(((sh.left - cr.left + (v / dim.width) * sh.width) / cr.width) * snap.width, snap.width);
        const myP = (v: number) =>
          clamp(((sh.top - cr.top + (v / dim.height) * sh.height) / cr.height) * snap.height, snap.height);
        const zones = [
          [a - 178, a - 142, y - 110, y + 110],
          [a - 80, a - 48, y - 45, y + 45],
          [b - 70, b + 70, y - 70, y + 70],
          [s - 125, s + 125, y - 125, y + 125],
        ];
        const counts = zones.map(([x0, x1, y0, y1]) => {
          let hits = 0;
          for (let py = myP(y0); py <= myP(y1); py++) {
            for (let px = mxP(x0); px <= mxP(x1); px++) {
              const p = (py * snap.width + px) * 4;
              if (snap.data[p] < 95 && snap.data[p + 1] < 90 && snap.data[p + 2] < 85) hits += 1;
            }
          }
          return hits;
        });
        return { counts, regs: [a, a - 115, 24].map((x, i) => dbg.getColoringRegionAt(x, i === 2 ? 24 : y)) };
      },
      [lx, mx, sx, cy] as const
    );
    await clearSnaps(page);
    if (!ex) throw new Error('Missing outline extraction probe');
    expect(ex.counts[0], 'L1 Multiply 70% outline').toBeGreaterThan(80);
    expect(ex.counts[1], 'L2 Screen 70% over cobalt outline').toBeGreaterThan(40);
    expect(ex.counts[2], 'L2 Screen 70% over Warm Ivory leaves zero ghost outline').toBe(0);
    expect(ex.counts[3], 'L3 sticker outline').toBeGreaterThan(120);
    expect(Math.min(ex.regs[0], ex.regs[1])).toBeGreaterThan(0);
    expect(ex.regs[0]).not.toBe(ex.regs[1]);
    expect(ex.regs[1]).not.toBe(ex.regs[2]);
  });

  test('WetTilePool 12-Way radial_12 + 96px stress stays <= 96 MB & undoes pixel-exact', async ({ page }) => {
    const opts = { tool: 'watercolor', swatch: 'cobalt', sizePx: 96, sym: 'radial_12', stress: true };
    await runSymmetryUndoCheck(page, opts);
  });
});
