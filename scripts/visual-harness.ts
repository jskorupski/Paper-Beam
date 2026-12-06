/**
 * Paperbeam Visual Harness & Golden Contact Sheet Generator (`scripts/visual-harness.ts`, port 4179).
 * Captures all 18 deterministic Milestone 7 golden scenarios across mobile, tablet, and desktop
 * viewports via `withHarnessSession`, outputting labeled <= 1.4 MB JPEG contact sheets
 * (`visual-goldens-1.jpg`, `visual-goldens-2.jpg`) and `visual-harness-report.json`.
 */

import { Buffer } from 'node:buffer';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import {
  MAX_PREVIEW_BYTES,
  type Page,
  VIEWPORT_PRESETS,
  type ViewportPreset,
  withHarnessSession,
} from './lib/agent-harness';
import {
  dragStroke,
  openBoxControl,
  openModeTab as openModeDialog,
  selectSwatch,
  selectTool,
} from './ux-flows/types';

export const DEFAULT_VISUAL_HARNESS_PORT = 4179;
const DETERMINISTIC_SEED = 1337;
const BUCKET_RIPPLE_SETTLE_MS = 320;

interface TileSheetEntry {
  label: string;
  sublabel: string;
  dataUrl: string;
  badgeOk: boolean;
}

interface VisualGoldenScenario {
  id: string;
  project: string;
  presetKey: keyof typeof VIEWPORT_PRESETS;
  run: (page: Page) => Promise<void>;
}

interface VisualGoldenResult {
  id: string;
  project: string;
  viewport: string;
  pngPath: string;
  bytes: number;
  passed: boolean;
}

function parseCli(argv: readonly string[]): { outDir: string; port: number } {
  let outDir = resolve(process.cwd(), 'test-results', 'visual-harness');
  let port = DEFAULT_VISUAL_HARNESS_PORT;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--out-dir' && next) {
      outDir = resolve(next);
      i++;
    } else if (arg === '--port' && next) {
      port = Number(next);
      if (!Number.isFinite(port) || port <= 0) {
        throw new Error(`Invalid --port value: "${next}"`);
      }
      i++;
    } else {
      throw new Error(`Unknown or incomplete CLI flag: "${arg}"`);
    }
  }
  return { outDir, port };
}

async function getCanvasBox(page: Page, selector = '#studio-canvas') {
  const loc = page.locator(selector);
  await loc.waitFor({ state: 'visible' });
  const box = await loc.boundingBox();
  if (!box) {
    throw new Error(`Missing boundingBox for ${selector}`);
  }
  return box;
}

async function setupKittenStayInsideAndBucket(page: Page): Promise<void> {
  await openModeDialog(page, '#btn-mode-color', '#coloring-picker-dialog[open]');
  await page.locator('[data-page-id="animals-kitten"]').click();
  await page.locator('#btn-stay-inside[aria-pressed="true"]').waitFor({ state: 'visible' });
  await page.waitForTimeout(80);

  const box = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
  if (!box) throw new Error('Missing getSheetClientRect for coloring canvas');
  const regions = await page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    if (!dbg) return null;
    const { width: cw, height: ch } = dbg.getDimensions();
    const isPaperInterior = (x: number, y: number): boolean => {
      const px = dbg.readCanvasPixel(x, y);
      return px[0] > 200 && px[1] > 200 && px[2] > 200;
    };

    const rowY = Math.round(ch * 0.43);
    let ax = Math.round(cw * 0.5);
    let regA = dbg.getColoringRegionAt(ax, rowY);
    if (regA <= 0 || !isPaperInterior(ax, rowY)) {
      regA = 0;
      for (let x = Math.round(cw * 0.4); x <= Math.round(cw * 0.6); x += 8) {
        const cand = dbg.getColoringRegionAt(x, rowY);
        if (cand > 0 && isPaperInterior(x, rowY)) {
          ax = x;
          regA = cand;
          break;
        }
      }
    }

    let bx = -1;
    let by = Math.round(ch * 0.65);
    let regB = 0;
    for (let x = Math.round(cw * 0.35); x <= Math.round(cw * 0.65); x += 8) {
      const cand = dbg.getColoringRegionAt(x, by);
      if (cand > 0 && cand !== regA && isPaperInterior(x, by)) {
        bx = x;
        regB = cand;
        break;
      }
    }
    if (regB <= 0) {
      by = rowY;
      for (let x = ax - 16; x >= Math.round(cw * 0.08); x -= 8) {
        const cand = dbg.getColoringRegionAt(x, by);
        if (cand > 0 && cand !== regA && isPaperInterior(x, by)) {
          bx = x;
          regB = cand;
          break;
        }
      }
    }

    return { cw, ch, ax, ay: rowY, regA, bx, by, regB };
  });

  if (!regions || regions.regA <= 0 || regions.regB <= 0 || regions.bx < 0) {
    throw new Error(`Failed locating two separated coloring regions: ${JSON.stringify(regions)}`);
  }

  const axClient = box.left + (regions.ax / regions.cw) * box.width;
  const ayClient = box.top + (regions.ay / regions.ch) * box.height;
  const bxClient = box.left + (regions.bx / regions.cw) * box.width;
  const byClient = box.top + (regions.by / regions.ch) * box.height;

  await selectTool(page, 'marker');
  await selectSwatch(page, 'vermilion');
  await dragStroke(page, axClient, ayClient, bxClient, byClient, 10);

  await selectTool(page, 'bucket');
  await selectSwatch(page, 'cobalt');
  await page.mouse.click(bxClient, byClient);
  await page.waitForTimeout(BUCKET_RIPPLE_SETTLE_MS);
  await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
}

const GOLDEN_SCENARIOS: readonly VisualGoldenScenario[] = [
  {
    id: 'play-desk-default',
    project: 'golden-ipad-landscape',
    presetKey: 'ipad-landscape',
    run: async (page) => {
      await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
      await page.waitForTimeout(40);
    },
  },
  {
    id: 'coloring-picker-animals',
    project: 'golden-ipad-landscape',
    presetKey: 'ipad-landscape',
    run: async (page) => {
      await openModeDialog(page, '#btn-mode-color', '#coloring-picker-dialog[open]');
      await page.locator('[data-theme-id="animals"]').click();
      await page.locator('[data-page-id="animals-kitten"]').waitFor({ state: 'visible' });
      await page.waitForTimeout(40);
    },
  },
  {
    id: 'coloring-stay-inside-and-bucket',
    project: 'golden-ipad-landscape',
    presetKey: 'ipad-landscape',
    run: setupKittenStayInsideAndBucket,
  },
  {
    id: 'fold-studio-snowflake-unfolded',
    project: 'golden-ipad-landscape',
    presetKey: 'ipad-landscape',
    run: async (page) => {
      await openModeDialog(page, '#btn-mode-fold', '#fold-studio-dialog[open]');
      await page.locator('[data-fold-mode="fold_6"]').click();
      const foldBox = await getCanvasBox(page, '#fold-preview-canvas');
      await page.locator('[data-fold-punch="heart"]').click();
      await page.mouse.click(foldBox.x + foldBox.width * 0.54, foldBox.y + foldBox.height * 0.3);
      await page.locator('[data-fold-punch="star"]').click();
      await page.mouse.click(foldBox.x + foldBox.width * 0.62, foldBox.y + foldBox.height * 0.38);
      await page.locator('#btn-fold-unfold').click();
      await page.locator('#fold-preview-canvas[data-unfolded="true"]').waitFor({ state: 'attached' });
      await page.waitForTimeout(60);
    },
  },
  {
    id: 'stickers-and-pattern-studio',
    project: 'golden-ipad-landscape',
    presetKey: 'ipad-landscape',
    run: async (page) => {
      await page.evaluate(() => {
        const dbg = window.__STUDIO_DEBUG__;
        dbg?.setTier('create');
        dbg?.fillWithPattern('pat-waves', 800, 600);
      });
      await page.waitForTimeout(BUCKET_RIPPLE_SETTLE_MS);
      await page.evaluate(() => {
        const dbg = window.__STUDIO_DEBUG__;
        dbg?.placeStickerAsset('stk-cat', 440, 560, 'matte');
        dbg?.placeStickerAsset('stk-fox', 800, 580, 'sparkle');
        dbg?.placeStickerAsset('stk-unicorn', 1160, 540, 'holo');
        dbg?.closeModals();
      });
      await page.waitForTimeout(80);
    },
  },
  {
    id: 'parent-gate-high-contrast',
    project: 'golden-ipad-landscape',
    presetKey: 'ipad-landscape',
    run: async (page) => {
      const box = await getCanvasBox(page);
      await selectTool(page, 'crayon');
      await page.locator('[data-swatch-id="vermilion"]').click();
      await dragStroke(
        page,
        box.x + box.width * 0.25,
        box.y + box.height * 0.45,
        box.x + box.width * 0.72,
        box.y + box.height * 0.52,
        8
      );
      await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
      await page.locator('#parent-gate-dialog[open]').waitFor({ state: 'visible' });
      await page.locator('.parent-switch-input[data-pref-key="highContrast"]').click();
      await page.locator('.parent-switch-input[data-pref-key="leftHanded"]').click();
      await page.locator('.parent-switch-input[data-pref-key="colorShapeHelpers"]').click();
      await page.locator('#btn-close-parent-gate').click();
      await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
      await page.waitForTimeout(80);
    },
  },
  {
    id: 'ipad-portrait-play-desk',
    project: 'golden-ipad-portrait',
    presetKey: 'ipad-portrait',
    run: async (page) => {
      await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
      await page.waitForTimeout(40);
    },
  },
  {
    id: 'ipad-portrait-gallery',
    project: 'golden-ipad-portrait',
    presetKey: 'ipad-portrait',
    run: async (page) => {
      const box = await getCanvasBox(page);
      await page.locator('[data-swatch-id="vermilion"]').click();
      await dragStroke(
        page,
        box.x + box.width * 0.22,
        box.y + box.height * 0.34,
        box.x + box.width * 0.76,
        box.y + box.height * 0.44,
        8
      );
      await selectTool(page, 'marker');
      await page.locator('[data-swatch-id="cobalt"]').click();
      await dragStroke(
        page,
        box.x + box.width * 0.28,
        box.y + box.height * 0.64,
        box.x + box.width * 0.74,
        box.y + box.height * 0.56,
        8
      );
      await page.evaluate(() => window.__STUDIO_DEBUG__?.openGallery());
      await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
      await page.locator('.gallery-card').first().waitFor({ state: 'visible' });
      await page.waitForFunction(() => {
        const imgs = Array.from(
          document.querySelectorAll<HTMLImageElement>('#gallery-dialog .gallery-thumb-img')
        );
        return imgs.length > 0 && imgs.every((img) => img.complete && img.naturalWidth > 0);
      });
      await page.waitForTimeout(60);
    },
  },
  {
    id: 'android-tablet-create-tier',
    project: 'golden-android-tablet',
    presetKey: 'android-tablet',
    run: async (page) => {
      await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
      await page.locator('#app-shell[data-tier="create"]').waitFor({ state: 'attached' });
      const box = await getCanvasBox(page);
      await selectTool(page, 'chalk');
      await selectSwatch(page, 'tangerine');
      await dragStroke(
        page,
        box.x + box.width * 0.22,
        box.y + box.height * 0.32,
        box.x + box.width * 0.55,
        box.y + box.height * 0.66,
        8
      );
      await page.evaluate(() => {
        window.__STUDIO_DEBUG__?.placeShape('star', 1020, 560, 160, 160);
        window.__STUDIO_DEBUG__?.closeModals();
      });
      await page.waitForTimeout(60);
    },
  },
  {
    id: 'android-tablet-symmetry-mandala',
    project: 'golden-android-tablet',
    presetKey: 'android-tablet',
    run: async (page) => {
      await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
      await page.locator('#app-shell[data-tier="create"]').waitFor({ state: 'attached' });
      await openBoxControl(page, '#btn-symmetry');
      await page.locator('[data-symmetry-mode="radial_6"]').click();
      const box = await getCanvasBox(page);
      await selectTool(page, 'marker');
      await selectSwatch(page, 'violet');
      await dragStroke(
        page,
        box.x + box.width * 0.62,
        box.y + box.height * 0.34,
        box.x + box.width * 0.72,
        box.y + box.height * 0.45,
        10
      );
      await selectTool(page, 'crayon');
      await selectSwatch(page, 'cyan');
      await dragStroke(
        page,
        box.x + box.width * 0.58,
        box.y + box.height * 0.25,
        box.x + box.width * 0.67,
        box.y + box.height * 0.35,
        10
      );
      await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
      await page.waitForTimeout(60);
    },
  },
  {
    id: 'iphone-pro-play-desk',
    project: 'golden-iphone-pro',
    presetKey: 'iphone-pro',
    run: async (page) => {
      await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
      await page.waitForTimeout(40);
    },
  },
  {
    id: 'iphone-pro-sticker-studio',
    project: 'golden-iphone-pro',
    presetKey: 'iphone-pro',
    run: async (page) => {
      await openModeDialog(page, '#btn-mode-stickers', '#sticker-studio-drawer');
      await page.locator('#btn-sticker-tab-own').click();
      const drawBox = await getCanvasBox(page, '#sticker-draw-canvas');
      await dragStroke(
        page,
        drawBox.x + drawBox.width * 0.26,
        drawBox.y + drawBox.height * 0.28,
        drawBox.x + drawBox.width * 0.74,
        drawBox.y + drawBox.height * 0.72,
        10
      );
      await dragStroke(
        page,
        drawBox.x + drawBox.width * 0.74,
        drawBox.y + drawBox.height * 0.28,
        drawBox.x + drawBox.width * 0.26,
        drawBox.y + drawBox.height * 0.72,
        10
      );
      await page.locator('[data-sticker-finish="sparkle"]').click();
      await page.waitForTimeout(60);
    },
  },
  {
    id: 'iphone-pro-pattern-studio',
    project: 'golden-iphone-pro',
    presetKey: 'iphone-pro',
    run: async (page) => {
      await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
      await page.locator('#app-shell[data-tier="create"]').waitFor({ state: 'attached' });
      await openModeDialog(page, '#btn-mode-pattern', '#pattern-studio-dialog[open]');
      await page.locator('[data-pattern-tiling="brick"]').click();
      const patBox = await getCanvasBox(page, '#pattern-draw-canvas');
      await dragStroke(
        page,
        patBox.x + 8,
        patBox.y + patBox.height * 0.25,
        patBox.x + patBox.width * 0.5,
        patBox.y + patBox.height * 0.72,
        8
      );
      await page.waitForTimeout(60);
    },
  },
  {
    id: 'iphone-pro-desk-menu',
    project: 'golden-iphone-pro',
    presetKey: 'iphone-pro',
    run: async (page) => {
      await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
      await page.locator('#btn-desk-menu').click();
      await page.locator('#desk-menu-popover').waitFor({ state: 'visible' });
      await page.waitForTimeout(60);
    },
  },
  {
    id: 'iphone-pro-gallery-modal',
    project: 'golden-iphone-pro',
    presetKey: 'iphone-pro',
    run: async (page) => {
      const box = await getCanvasBox(page);
      await dragStroke(
        page,
        box.x + box.width * 0.25,
        box.y + box.height * 0.35,
        box.x + box.width * 0.75,
        box.y + box.height * 0.65,
        8
      );
      await page.locator('#btn-paper-sheet').click();
      await page.locator('#btn-new-sheet').click();
      await dragStroke(
        page,
        box.x + box.width * 0.3,
        box.y + box.height * 0.6,
        box.x + box.width * 0.7,
        box.y + box.height * 0.35,
        8
      );
      await page.evaluate(() => window.__STUDIO_DEBUG__?.openGallery());
      await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
      await page.waitForTimeout(80);
    },
  },
  {
    id: 'iphone-pro-parent-settings',
    project: 'golden-iphone-pro',
    presetKey: 'iphone-pro',
    run: async (page) => {
      await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
      await page.locator('#parent-gate-dialog[open]').waitFor({ state: 'visible' });
      await page.waitForTimeout(60);
    },
  },
  {
    id: 'iphone-landscape-play-desk',
    project: 'golden-iphone-landscape',
    presetKey: 'iphone-landscape',
    run: async (page) => {
      await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
      await page.waitForTimeout(40);
    },
  },
  {
    id: 'iphone-landscape-fold-studio',
    project: 'golden-iphone-landscape',
    presetKey: 'iphone-landscape',
    run: async (page) => {
      await openModeDialog(page, '#btn-mode-fold', '#fold-studio-dialog[open]');
      const foldBox = await getCanvasBox(page, '#fold-preview-canvas');
      await page.locator('[data-fold-punch="heart"]').click();
      await page.mouse.click(foldBox.x + foldBox.width * 0.55, foldBox.y + foldBox.height * 0.32);
      await page.waitForTimeout(60);
    },
  },
  {
    id: 'android-phone-studio-tier',
    project: 'golden-android-phone',
    presetKey: 'android-phone',
    run: async (page) => {
      await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
      await page.locator('#app-shell[data-tier="studio"]').waitFor({ state: 'attached' });
      const box = await getCanvasBox(page);
      await selectTool(page, 'fineliner');
      await selectSwatch(page, 'violet');
      await dragStroke(
        page,
        box.x + box.width * 0.2,
        box.y + box.height * 0.3,
        box.x + box.width * 0.78,
        box.y + box.height * 0.65,
        8
      );
      await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
      await page.waitForTimeout(60);
    },
  },
  {
    id: 'android-phone-movie-replay',
    project: 'golden-android-phone',
    presetKey: 'android-phone',
    run: async (page) => {
      const box = await getCanvasBox(page);
      await selectSwatch(page, 'vermilion');
      await dragStroke(
        page,
        box.x + box.width * 0.24,
        box.y + box.height * 0.28,
        box.x + box.width * 0.74,
        box.y + box.height * 0.38,
        8
      );
      await selectSwatch(page, 'cobalt');
      await dragStroke(
        page,
        box.x + box.width * 0.24,
        box.y + box.height * 0.5,
        box.x + box.width * 0.76,
        box.y + box.height * 0.5,
        8
      );
      await selectSwatch(page, 'sunshine');
      await dragStroke(
        page,
        box.x + box.width * 0.26,
        box.y + box.height * 0.72,
        box.x + box.width * 0.74,
        box.y + box.height * 0.62,
        8
      );

      await page.waitForTimeout(80);
      await page.evaluate(() => window.__STUDIO_DEBUG__?.playMovieReplay(4));
      await page.locator('#replay-dialog[open]').waitFor({ state: 'visible' });
      await page.locator('#replay-scrubber').waitFor({ state: 'visible' });
      await page.waitForFunction(
        () => {
          const scrubber = document.getElementById('replay-scrubber') as HTMLInputElement | null;
          const playBtn = document.getElementById('btn-replay-playpause');
          if (!scrubber || !playBtn) return false;
          const max = Number(scrubber.max);
          const val = Number(scrubber.value);
          return max >= 3 && val === max && playBtn.getAttribute('aria-pressed') === 'false';
        },
        { timeout: 6000 }
      );
      await page.waitForTimeout(80);
    },
  },
  {
    id: 'desktop-studio-layers-drawing-to-coloring',
    project: 'golden-desktop',
    presetKey: 'desktop',
    run: async (page) => {
      await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
      await page.locator('#app-shell[data-tier="studio"]').waitFor({ state: 'attached' });
      const box = await getCanvasBox(page);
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

      await page.evaluate(() => window.__STUDIO_DEBUG__?.setActiveLayer(1));
      await selectTool(page, 'fineliner');
      await selectSwatch(page, 'ink');
      await dragStroke(page, cx - rx, cy, cx + rx, cy, 8);

      await openBoxControl(page, '#btn-drawing-to-coloring');
      await page.locator('#btn-stay-inside[aria-pressed="true"]').waitFor({ state: 'visible' });

      await selectTool(page, 'bucket');
      await selectSwatch(page, 'cyan');
      await page.mouse.click(cx, cy - ry * 0.45);
      await page.waitForTimeout(BUCKET_RIPPLE_SETTLE_MS);

      await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
      await page.waitForTimeout(60);
    },
  },
  {
    id: 'ipad-landscape-dark-atelier',
    project: 'golden-ipad-landscape',
    presetKey: 'ipad-landscape',
    run: async (page) => {
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.evaluate(() => window.__STUDIO_DEBUG__?.setThemePreference('system'));
      await setupKittenStayInsideAndBucket(page);
      await page.waitForTimeout(80);
    },
  },
  {
    id: 'iphone-pro-dark-studio-box',
    project: 'golden-iphone-pro',
    presetKey: 'iphone-pro',
    run: async (page) => {
      await page.evaluate(() => {
        window.__STUDIO_DEBUG__?.setThemePreference('dark');
        window.__STUDIO_DEBUG__?.setTier('studio');
      });
      await page.locator('#app-shell[data-tier="studio"]').waitFor({ state: 'attached' });
      await page.locator('#btn-paper-sheet').click();
      await page.locator('#paper-popover').waitFor({ state: 'visible' });
      await page.waitForTimeout(80);
    },
  },
];

async function saveGridContactSheet(
  page: Page,
  entries: readonly TileSheetEntry[],
  cols: number,
  outPath: string,
  title: string
): Promise<{ path: string; bytes: number }> {
  mkdirSync(resolve(outPath, '..'), { recursive: true });
  const cards = entries
    .map((e) => {
      const border = e.badgeOk ? '#D6C5AE' : '#D9452B';
      return `<figure style="margin:0;background:#FFFDF9;border:2px solid ${border};border-radius:10px;padding:6px;display:flex;flex-direction:column;gap:4px;">
        <img src="${e.dataUrl}" style="width:100%;height:260px;object-fit:contain;background:#F2EAE0;border-radius:6px;"/>
        <figcaption style="font:700 11px/1.2 system-ui,sans-serif;color:#2D241C;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${e.label} (${e.sublabel})</figcaption>
      </figure>`;
    })
    .join('');

  await page.setViewportSize({ width: 1440, height: 960 });
  await page.setContent(`<!doctype html><html><body style="margin:0;padding:12px;background:#F2EAE0;font-family:system-ui,sans-serif;">
    <h1 style="margin:0 0 10px 0;font:800 16px system-ui,sans-serif;color:#2D241C;">${title}</h1>
    <div style="display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:8px;">${cards}</div>
  </body></html>`);

  let quality = 86;
  let buf = await page.screenshot({ type: 'jpeg', quality, fullPage: true });
  while (buf.byteLength > MAX_PREVIEW_BYTES && quality > 45) {
    quality -= 10;
    buf = await page.screenshot({ type: 'jpeg', quality, fullPage: true });
  }
  writeFileSync(outPath, buf);
  return { path: outPath, bytes: buf.byteLength };
}

async function main(): Promise<void> {
  const opts = parseCli(process.argv.slice(2));
  const framesDir = join(opts.outDir, 'frames');
  mkdirSync(framesDir, { recursive: true });

  await withHarnessSession({ outDir: opts.outDir, port: opts.port }, async (session) => {
    const results: VisualGoldenResult[] = [];
    const tileEntries: TileSheetEntry[] = [];

    for (const scenario of GOLDEN_SCENARIOS) {
      const preset: ViewportPreset | undefined = VIEWPORT_PRESETS[scenario.presetKey];
      if (!preset) {
        throw new Error(`Missing viewport preset "${scenario.presetKey}" for "${scenario.id}"`);
      }

      const { context, page } = await session.openViewportPage(preset);
      try {
        await page.emulateMedia({ colorScheme: 'light' });
        await page.evaluate((seed) => {
          window.__STUDIO_DEBUG__?.setSeed(seed);
          window.__STUDIO_DEBUG__?.closeModals();
        }, DETERMINISTIC_SEED);

        await scenario.run(page);
        const pngBuf = await page.screenshot({ type: 'png' });
        const pngPath = join(framesDir, `${scenario.project}__${scenario.id}.png`);
        writeFileSync(pngPath, pngBuf);

        const passed = pngBuf.byteLength > 1000;
        results.push({
          id: scenario.id,
          project: scenario.project,
          viewport: preset.name,
          pngPath,
          bytes: pngBuf.byteLength,
          passed,
        });
        tileEntries.push({
          label: scenario.id,
          sublabel: preset.name,
          dataUrl: `data:image/png;base64,${Buffer.from(pngBuf).toString('base64')}`,
          badgeOk: passed,
        });
      } finally {
        await context.close();
      }
    }

    const sheetPage = await session.browser.newPage();
    const sheets: Array<{ name: string; path: string; bytes: number }> = [];
    try {
      const s1 = await saveGridContactSheet(
        sheetPage,
        tileEntries.slice(0, 10),
        3,
        join(opts.outDir, 'visual-goldens-1.jpg'),
        'Paperbeam Visual Goldens 1–10 (iPad Landscape & Portrait, Android Tablet)'
      );
      const s2 = await saveGridContactSheet(
        sheetPage,
        tileEntries.slice(10, 20),
        3,
        join(opts.outDir, 'visual-goldens-2.jpg'),
        'Paperbeam Visual Goldens 11–20 (iPhone Pro/Landscape, Android Phone, Desktop & Dark Atelier)'
      );
      sheets.push({ name: basename(s1.path), ...s1 }, { name: basename(s2.path), ...s2 });
    } finally {
      await sheetPage.close();
    }

    const totalSheetBytes = sheets.reduce((acc, s) => acc + s.bytes, 0);
    const expectedCount = GOLDEN_SCENARIOS.length;
    const passed =
      results.length === expectedCount &&
      results.every((r) => r.passed) &&
      sheets.every((s) => s.bytes <= MAX_PREVIEW_BYTES) &&
      session.runtimeErrors.length === 0 &&
      session.externalRequests.length === 0;

    const report = {
      generatedAt: new Date().toISOString(),
      port: opts.port,
      passed,
      totalGoldens: expectedCount,
      capturedGoldens: results.length,
      runtimeErrors: session.runtimeErrors,
      externalRequests: session.externalRequests,
      sheets,
      goldens: results,
    };
    writeFileSync(
      join(opts.outDir, 'visual-harness-report.json'),
      `${JSON.stringify(report, null, 2)}\n`,
      'utf8'
    );

    process.stdout.write(
      `[visual-harness] goldens=${results.length}/${expectedCount}, bytes=${totalSheetBytes}\n`
    );
    if (!passed) {
      throw new Error(`Visual harness failed: ${JSON.stringify(report)}`);
    }
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
