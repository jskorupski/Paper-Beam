/**
 * Fast Multi-Viewport UI & Child-Ergonomics Geometry Probe (`AGENT-PROBE-01`, port 4180).
 * Usage:
 *   ./node_modules/.bin/tsx scripts/ui-probe.ts --viewports matrix --all-states --out-dir test-results/probe
 */

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { StudioTier } from '../src/core/types';
import {
  auditThemeContrast,
  auditViewportGeometry,
  captureTopBarRects,
  compareTopBarRects,
  DEFAULT_PROBE_PORT,
  type Page,
  parseViewportSpec,
  saveGridContactSheet,
  type ViewportAuditReport,
  type ViewportPreset,
  withHarnessSession,
} from './lib/agent-harness';
import {
  auditCompactLandscapeBrushPin,
  auditCompactPortraitPaperPin,
  auditLeftHandedLayersClearance,
} from './lib/panel-radius-audit';
import { auditAspectResizeAndUrlBar } from './lib/ui-probe-aspect-checks';

interface ProbeOptions {
  viewports: ViewportPreset[];
  tier: StudioTier;
  colorScheme: 'system' | 'light' | 'dark';
  highContrast: boolean;
  reducedMotion: boolean;
  allStates: boolean;
  useLan: boolean;
  port: number;
  outDir: string;
  strictAudit: boolean;
}

function parseArgs(argv: readonly string[]): ProbeOptions {
  let viewportsRaw = 'quick';
  let tier: StudioTier = 'play';
  let colorScheme: 'system' | 'light' | 'dark' = 'system';
  let highContrast = false;
  let reducedMotion = false;
  let allStates = false;
  let useLan = false;
  let port = DEFAULT_PROBE_PORT;
  let outDir = resolve(process.cwd(), 'test-results', 'probe');
  let strictAudit = true;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
      case '--viewports':
        if (!next) throw new Error('Missing value after --viewports');
        viewportsRaw = next;
        i++;
        break;
      case '--tier':
        if (next !== 'play' && next !== 'create' && next !== 'studio') {
          throw new Error(`Invalid --tier "${next}"`);
        }
        tier = next;
        i++;
        break;
      case '--high-contrast':
        highContrast = true;
        break;
      case '--color-scheme':
        if (next !== 'system' && next !== 'light' && next !== 'dark') {
          throw new Error(`Invalid --color-scheme "${next}"`);
        }
        colorScheme = next;
        i++;
        break;
      case '--reduced-motion':
        reducedMotion = true;
        break;
      case '--all-states':
        allStates = true;
        break;
      case '--lan':
        useLan = true;
        break;
      case '--port':
        port = Number(next);
        i++;
        break;
      case '--out-dir':
        if (!next) throw new Error('Missing value after --out-dir');
        outDir = resolve(next);
        i++;
        break;
      case '--no-strict-audit':
        strictAudit = false;
        break;
      default:
        throw new Error(`Unknown flag "${arg}"`);
    }
  }

  return {
    viewports: parseViewportSpec(viewportsRaw),
    tier,
    colorScheme,
    highContrast,
    reducedMotion,
    allStates,
    useLan,
    port,
    outDir,
    strictAudit,
  };
}

async function drawQuickStroke(page: Page): Promise<void> {
  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas boundingBox');
  await page.mouse.move(box.x + box.width * 0.28, box.y + box.height * 0.35);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.68, box.y + box.height * 0.55, { steps: 6 });
  await page.mouse.up();
}

async function holdButton(page: Page, selector: string, ms: number): Promise<void> {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`Missing boundingBox for ${selector}`);
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

async function runAllStatesForViewport(
  page: Page,
  preset: ViewportPreset
): Promise<{
  reports: ViewportAuditReport[];
  frames: Array<{ label: string; png: Uint8Array; ok: boolean }>;
  extraFailures: string[];
}> {
  const reports: ViewportAuditReport[] = [];
  const frames: Array<{ label: string; png: Uint8Array; ok: boolean }> = [];
  const extraFailures: string[] = [];
  const isPhone = preset.width <= 699 || (preset.height <= 450 && preset.width > preset.height);

  const record = async (
    state: string,
    opts: { stateKind: 'clean' | 'popover' | 'modal'; checkReachability?: boolean; capture?: boolean }
  ) => {
    await page.waitForTimeout(45);
    const rep = await auditViewportGeometry(page, preset.name, {
      state,
      stateKind: opts.stateKind,
      checkReachability: opts.checkReachability,
    });
    reports.push(rep);
    if (opts.capture !== false) {
      frames.push({ label: state, png: await page.screenshot({ type: 'png' }), ok: rep.passed });
    }
    return rep;
  };

  // 1. Play Default (pinned to light media for deterministic 1–10 baseline; State 11 verifies Dark Mode)
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(async () => {
    const dbg = window.__STUDIO_DEBUG__;
    if (!dbg) return;
    dbg.setThemePreference('system');
    dbg.setHighContrast(false);
    dbg.setReducedMotion(false);
    dbg.setLeftHanded(false);
    dbg.setColorShapeHelpers(false);
    dbg.setTier('play');
    await dbg.loadColoringPage(null);
    dbg.closeModals();
  });
  await record('1-play-default', { stateKind: 'clean', checkReachability: true });
  const topBar1 = await captureTopBarRects(page);

  // 2. Undo + Redo Active
  await drawQuickStroke(page);
  await page.locator('#btn-undo').click();
  await record('2-undo-redo-active', { stateKind: 'clean', checkReachability: true });
  const topBar2 = await captureTopBarRects(page);
  const shift2 = compareTopBarRects(topBar1, topBar2);
  if (shift2.length > 0)
    extraFailures.push(`[${preset.name}] TOPBAR-STABILITY-01 (s2): ${shift2.join(', ')}`);

  // 3. Coloring + Stay-Inside & 3b. Procedural Magic Surprise Roller Bar
  await page.evaluate(async () => {
    await window.__STUDIO_DEBUG__?.loadColoringPage('animals-puppy');
    window.__STUDIO_DEBUG__?.closeModals();
  });
  await record('3-coloring-stay-inside', { stateKind: 'clean', checkReachability: true });
  const topBar3 = await captureTopBarRects(page);
  const shift3 = compareTopBarRects(topBar1, topBar3);
  if (shift3.length > 0)
    extraFailures.push(`[${preset.name}] TOPBAR-STABILITY-01 (s3): ${shift3.join(', ')}`);

  await page.locator('#btn-quick-new-sheet').click();
  await page.locator('#coloring-picker-dialog[open]').waitFor({ state: 'visible' });
  await page.locator('#coloring-pages-grid [data-surprise-theme="fantasy"]').click();
  await page.locator('#btn-surprise-reroll').waitFor({ state: 'visible' });
  await record('3b-surprise-roller', { stateKind: 'clean', checkReachability: true });

  // 4. Color Tray / Rainbow Brush Popover Open
  await page.evaluate(async () => {
    await window.__STUDIO_DEBUG__?.loadColoringPage(null);
    window.__STUDIO_DEBUG__?.closeModals();
  });
  if (await page.locator('#btn-color-pot').isVisible()) {
    await page.locator('#btn-color-pot').click();
    await record('4a-color-tray', { stateKind: 'popover', checkReachability: true });
  }
  if (await page.locator('#btn-active-brush').isVisible()) {
    await page.locator('#btn-active-brush').click();
    await page.locator('#brush-picker-grid [data-tool="rainbow_glitter"]').click();
  } else {
    await page.locator('#tool-rail [data-tool="rainbow_glitter"]').click();
    if (await page.locator('#btn-rail-brush-size').isVisible()) {
      await page.locator('#btn-rail-brush-size').click();
    }
  }
  await record('4b-brush-popover', { stateKind: 'popover' });
  const compactLandscape =
    preset.width >= 700 &&
    preset.width <= 1180 &&
    preset.width > preset.height &&
    preset.height >= 451 &&
    preset.height <= 760;
  if (compactLandscape) {
    const brushPinIssue = await auditCompactLandscapeBrushPin(page);
    if (brushPinIssue) extraFailures.push(`[${preset.name}] POPOVER-ANCHOR-01: ${brushPinIssue}`);
  }
  await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());

  if (isPhone && (await page.locator('#btn-desk-menu').isVisible())) {
    await page.locator('#btn-desk-menu').click();
    await record('4c-desk-menu', { stateKind: 'popover', capture: true });
    await page.locator('#btn-close-desk-menu').click();
  }

  // 4d. Unified 1-Tap Sheets Browser Open (Seeded with multiple sheets + filter tabs)
  await page.evaluate(async () => {
    await window.__STUDIO_DEBUG__?.loadColoringPage('animals-puppy');
    window.__STUDIO_DEBUG__?.closeModals();
  });
  await drawQuickStroke(page);
  await page.locator('#btn-quick-new-sheet').click();
  await page.locator('[data-sheet-choice="blank"]').click();
  await page.waitForFunction(() => document.getElementById('app-shell')?.dataset.mode === 'draw');
  await drawQuickStroke(page);
  await page.locator('#btn-clear-trigger:not([disabled])').waitFor({ state: 'visible' });
  await page.locator('#btn-sheets-ribbon').click();
  await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
  await page.locator('.gallery-card').first().waitFor({ state: 'visible' });
  await record('4d-sheets-browser', { stateKind: 'modal', capture: true });
  await page.locator('[data-gallery-filter="coloring"]').click();
  await record('4d2-sheets-filter-coloring', { stateKind: 'modal', capture: false });
  await page.locator('[data-gallery-filter="all"]').click();
  await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());

  // 5. Paper Selector + Add-ons Menu + Top Bar Confirm Clear
  await page.locator('#btn-paper-sheet').click();
  await record('5a-paper-box', { stateKind: 'popover', capture: true });
  const compactPortrait = preset.width >= 700 && preset.width <= 920 && preset.height > preset.width;
  if (compactPortrait) {
    const paperPinIssue = await auditCompactPortraitPaperPin(page);
    if (paperPinIssue) extraFailures.push(`[${preset.name}] POPOVER-ANCHOR-01: ${paperPinIssue}`);
  }
  await page.locator('#btn-close-paper-popover').click();
  if (isPhone && (await page.locator('#btn-dock-addons').isVisible())) {
    await page.locator('#btn-dock-addons').click();
    await record('5a2-addons-menu', { stateKind: 'popover', capture: true });
    await page.locator('#btn-close-addons-popover').click();
  }
  await page.locator('#btn-clear-trigger').click();
  await page.locator('#confirm-clear-dialog[open]').waitFor({ state: 'visible' });
  await record('5b-confirm-clear', { stateKind: 'modal', capture: true });
  await page.locator('#btn-confirm-clear-no').click();

  // 6. Tier Switcher Open
  if (!(await page.locator('#btn-tier').isVisible()) && (await page.locator('#btn-desk-menu').isVisible())) {
    await page.locator('#btn-desk-menu').click();
  }
  await holdButton(page, '#btn-tier', 920);
  await page.locator('#tier-dialog[open]').waitFor({ state: 'visible' });
  await record('6-tier-switcher', { stateKind: 'modal' });
  await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());

  // 7. Create Tier + Softs Palette
  await page.evaluate(() => {
    window.__STUDIO_DEBUG__?.setTier('create');
    window.__STUDIO_DEBUG__?.closeModals();
  });
  await record('7-create-default', { stateKind: 'clean', checkReachability: true });
  if (isPhone && (await page.locator('#btn-color-pot').isVisible())) {
    await page.locator('#btn-color-pot').click();
  }
  const softsTab = page.locator('[data-palette-tab="softs"]');
  const cycleBtn = page.locator('#btn-palette-cycle');
  if (await softsTab.isVisible()) {
    await softsTab.click();
  } else if (await cycleBtn.isVisible()) {
    await cycleBtn.click();
  }
  await record('7b-create-softs', {
    stateKind: isPhone ? 'popover' : 'clean',
    checkReachability: true,
    capture: false,
  });
  const brightsTab = page.locator('[data-palette-tab="brights"]');
  if (await brightsTab.isVisible()) {
    await brightsTab.click();
  } else if (await cycleBtn.isVisible()) {
    await cycleBtn.click();
  }
  await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());

  // 8. Studio Tier + Mix + Layers / Symmetry / Shapes / Box
  await page.evaluate(() => {
    window.__STUDIO_DEBUG__?.setTier('studio');
    window.__STUDIO_DEBUG__?.closeModals();
  });
  await record('8a-studio-default', { stateKind: 'clean', checkReachability: true });
  if (isPhone && (await page.locator('#btn-color-pot').isVisible())) {
    await page.locator('#btn-color-pot').click();
  }
  const mixTab = page.locator('[data-palette-tab="mix"]');
  if (await mixTab.isVisible()) {
    await mixTab.click();
  }
  await record('8b-studio-mix', { stateKind: isPhone ? 'popover' : 'clean', checkReachability: true });
  if (await brightsTab.isVisible()) {
    await brightsTab.click();
  } else if (await cycleBtn.isVisible()) {
    await cycleBtn.click();
  }
  await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());

  await page.locator('#btn-paper-sheet').click();
  await record('8c-studio-box', { stateKind: 'popover' });
  await page.locator('#btn-close-paper-popover').click();
  if (await page.locator('#btn-layers').isVisible()) {
    await page.locator('#btn-layers').click();
  } else if (isPhone && (await page.locator('#btn-desk-menu').isVisible())) {
    await page.locator('#btn-desk-menu').click();
    await page.locator('#btn-desk-layers').click();
  } else {
    await page.locator('#btn-layers').click();
  }
  await record('8d-studio-layers', { stateKind: 'popover', capture: true });
  if (await page.locator('#btn-dock-mirror').isVisible()) {
    await page.locator('#btn-dock-mirror').click();
  } else {
    await page.locator('#btn-tablet-mirror').click();
  }
  await record('8e-studio-symmetry', { stateKind: 'popover', capture: true });
  if (await page.locator('#btn-compact-shapes').isVisible()) {
    await page.locator('#btn-compact-shapes').click();
  } else if (await page.locator('#btn-tablet-shapes').isVisible()) {
    await page.locator('#btn-tablet-shapes').click();
  } else {
    await page.locator('#btn-dock-addons').click();
    await page.locator('#btn-shapes').click();
  }
  await record('8f-studio-shapes', { stateKind: 'popover', capture: true });
  await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());

  if (await page.locator('#btn-active-brush').isVisible()) {
    await page.locator('#btn-active-brush').click();
    await record('8g-studio-brush-popover', { stateKind: 'popover', capture: true });
    await page.locator('#btn-close-brush-popover').click();
  } else if (await page.locator('#btn-rail-brush-size').isVisible()) {
    const paperBefore = await page.locator('#btn-paper-sheet').boundingBox();
    await page.locator('#btn-rail-brush-size').click();
    await record('8g-studio-brush-popover', { stateKind: 'popover', capture: true });
    const wideOk = await page.evaluate(() => {
      const sizeBtn = document.getElementById('btn-rail-brush-size');
      const grid = document.getElementById('brush-picker-grid');
      const pop = document.getElementById('brush-popover');
      const sb = sizeBtn?.getBoundingClientRect();
      return {
        open: Boolean(pop && !pop.hidden),
        gridHidden: !grid || getComputedStyle(grid).display === 'none',
        heightOk: Boolean(sb && sb.height >= 55.5),
      };
    });
    if (!wideOk.open || !wideOk.gridHidden || !wideOk.heightOk) {
      extraFailures.push(`[${preset.name}] RAIL-BRUSH-SIZE-01: ${JSON.stringify(wideOk)}`);
    }
    await page.locator('#btn-close-brush-popover').click();
    await page.locator('#tool-rail [data-tool="bucket"]').click();
    const fillDisabled = await page.locator('#btn-rail-brush-size').isDisabled();
    const paperAfter = await page.locator('#btn-paper-sheet').boundingBox();
    if (!fillDisabled || !paperBefore || !paperAfter || Math.abs(paperBefore.y - paperAfter.y) > 1) {
      extraFailures.push(`[${preset.name}] RAIL-BRUSH-SIZE-FILL-01: disabled=${fillDisabled}`);
    }
    await page.locator('#tool-rail [data-tool="crayon"]').click();
  }

  // 8h. Tool-Owned Inline Pattern Picker inside #brush-popover (Pattern Brush in Create/Studio)
  if (await page.locator('#btn-active-brush').isVisible()) {
    await page.locator('#btn-active-brush').click();
    await page.locator('#brush-picker-grid [data-tool="pattern_brush"]').click();
  } else {
    const patBtn = page.locator('#tool-rail [data-tool="pattern_brush"]').first();
    await patBtn.click();
    await patBtn.click();
  }
  await page.locator('#brush-pattern-picker').waitFor({ state: 'visible' });
  await record('8h-pattern-picker', { stateKind: 'popover', capture: true });
  await page.locator('#btn-close-brush-popover').click();
  if (await page.locator('#tool-rail [data-tool="crayon"]').isVisible()) {
    await page.locator('#tool-rail [data-tool="crayon"]').click();
  } else if (await page.locator('#btn-active-brush').isVisible()) {
    await page.locator('#btn-active-brush').click();
    await page.locator('#brush-picker-grid [data-tool="crayon"]').click();
    if (await page.locator('#btn-close-brush-popover').isVisible()) {
      await page.locator('#btn-close-brush-popover').click();
    }
  }

  // 9. Modals + Live Stickers Drawer
  await drawQuickStroke(page);
  await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
  if (await page.locator('#btn-compact-stickers').isVisible()) {
    await page.locator('#btn-compact-stickers').click();
  } else if (await page.locator('#btn-tablet-stickers').isVisible()) {
    await page.locator('#btn-tablet-stickers').click();
  } else {
    await page.locator('#btn-dock-addons').click();
    await page.locator('#btn-mode-stickers').click();
  }
  await page.locator('#sticker-studio-drawer').waitFor({ state: 'visible' });
  await record('9c-live-stickers', { stateKind: 'popover', capture: true });
  const stickerDrawerIssue = await page.evaluate(() => {
    const canvas = document.getElementById('studio-canvas');
    const drawer = document.getElementById('sticker-studio-drawer');
    const tabsHost = document.querySelector('#sticker-pack-pane .coloring-theme-tabs');
    const sheetRect = window.__STUDIO_DEBUG__?.getSheetClientRect?.();
    if (!canvas || !drawer) return 'missing #studio-canvas or #sticker-studio-drawer';
    const canvasRect = canvas.getBoundingClientRect();
    if (canvasRect.height < 120) {
      return `crushed live canvas height ${Math.round(canvasRect.height)}px < 120px`;
    }
    if (sheetRect) {
      const cx = sheetRect.left + sheetRect.width * 0.5;
      const cy = sheetRect.top + sheetRect.height * 0.5;
      const dr = drawer.getBoundingClientRect();
      if (cx >= dr.left && cx <= dr.right && cy >= dr.top && cy <= dr.bottom) {
        return `drawer (${Math.round(dr.left)}..${Math.round(dr.right)}, ${Math.round(dr.top)}..${Math.round(dr.bottom)}) covers sheet center (${Math.round(cx)}, ${Math.round(cy)})`;
      }
    }
    if (tabsHost) {
      const tops = Array.from(tabsHost.querySelectorAll<HTMLElement>('button, .palette-tab'))
        .map((btn) => btn.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0)
        .map((r) => r.top);
      if (tops.length > 1 && Math.max(...tops) - Math.min(...tops) > 6) {
        return `sticker category tabs wrapped onto multiple rows (top delta ${Math.round(Math.max(...tops) - Math.min(...tops))}px)`;
      }
    }
    const closeBtn = document.getElementById('btn-close-sticker-studio');
    if (closeBtn) {
      const dr = drawer.getBoundingClientRect();
      const cr = closeBtn.getBoundingClientRect();
      if (cr.width > 0 && cr.left < dr.left + dr.width * 0.5) {
        return `#btn-close-sticker-studio left=${Math.round(cr.left)} is not pinned to right half of drawer (${Math.round(dr.left)}..${Math.round(dr.right)})`;
      }
    }
    const isCompactLand =
      window.innerWidth >= 700 &&
      window.innerWidth <= 1180 &&
      window.innerWidth > window.innerHeight &&
      window.innerHeight >= 451 &&
      window.innerHeight <= 760;
    if (isCompactLand) {
      const tray = document.getElementById('color-tray-popover');
      if (tray) {
        const dr = drawer.getBoundingClientRect();
        const tr = tray.getBoundingClientRect();
        if (tr.height > 0 && dr.bottom > tr.top + 2) {
          return `compact landscape #sticker-studio-drawer bottom=${Math.round(dr.bottom)} overlaps #color-tray-popover top=${Math.round(tr.top)}`;
        }
      }
    }
    return null;
  });
  if (stickerDrawerIssue) {
    extraFailures.push(`[${preset.name}] STICKER-LIVE-DRAWER-01: ${stickerDrawerIssue}`);
  }
  await page.locator('#btn-sticker-tab-own').click();
  await page.locator('#sticker-draw-canvas').waitFor({ state: 'visible' });
  await record('9c2-live-stickers-own', { stateKind: 'popover', capture: true });
  await page.locator('#btn-close-sticker-studio').click();

  const modals: ReadonlyArray<[string, () => Promise<void>]> = [
    [
      '9a-modal-coloring',
      async () => {
        await page.locator('#btn-quick-new-sheet').click();
      },
    ],
    [
      '9b-modal-fold',
      async () => {
        if (await page.locator('#btn-compact-cutout').isVisible()) {
          await page.locator('#btn-compact-cutout').click();
        } else if (await page.locator('#btn-tablet-cutout').isVisible()) {
          await page.locator('#btn-tablet-cutout').click();
        } else {
          await page.locator('#btn-dock-addons').click();
          await page.locator('#btn-mode-fold').click();
        }
      },
    ],
    [
      '9d-modal-pattern',
      async () => {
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
      },
    ],
    [
      '9f-modal-replay',
      async () => {
        await page.evaluate(() => window.__STUDIO_DEBUG__?.playMovieReplay(4));
      },
    ],
    [
      '9e-modal-gallery',
      async () => {
        await page.locator('#btn-quick-new-sheet').click();
        await page.locator('[data-sheet-choice="blank"]').click();
        await page.waitForTimeout(140);
        await drawQuickStroke(page);
        await page.locator('#btn-quick-new-sheet').click();
        await page.locator('[data-sheet-choice="blank"]').click();
        await page.waitForTimeout(140);
        await drawQuickStroke(page);
        await page.evaluate(() => window.__STUDIO_DEBUG__?.openGallery());
      },
    ],
    [
      '9g-modal-parent',
      async () => {
        await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
      },
    ],
  ];
  for (const [label, openFn] of modals) {
    await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());
    await openFn();
    await page.locator('dialog[open]').waitFor({ state: 'visible' });
    await record(label, { stateKind: 'modal' });
    if (label === '9g-modal-parent') {
      await page.evaluate(() => {
        const body = document.querySelector('.parent-gate-body');
        if (body) body.scrollTop = body.scrollHeight;
      });
      await record('9g2-modal-parent-bottom', { stateKind: 'modal' });
    }
  }
  await page.evaluate(() => window.__STUDIO_DEBUG__?.closeModals());

  // 10. Left-Handed + High Contrast + Reduced Motion + Color-Shape Helpers
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    if (!dbg) return;
    dbg.setTier('play');
    dbg.setLeftHanded(true);
    dbg.setHighContrast(true);
    dbg.setReducedMotion(true);
    dbg.setColorShapeHelpers(true);
    dbg.closeModals();
  });
  const motionOk = await page.evaluate(() => {
    const btn = document.getElementById('btn-sheets-ribbon');
    if (!btn) return false;
    const cs = getComputedStyle(btn);
    return cs.transitionDuration === '0s' && cs.animationName === 'none';
  });
  if (!motionOk) extraFailures.push(`[${preset.name}] reduced-motion check failed`);
  await record('10a-a11y-play', { stateKind: 'clean', checkReachability: true });
  await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
  await record('10b-a11y-studio', { stateKind: 'clean', checkReachability: true, capture: true });
  if (!isPhone && (await page.locator('#btn-layers').isVisible())) {
    await page.locator('#btn-layers').click();
    const layersIssue = await auditLeftHandedLayersClearance(page);
    if (layersIssue) extraFailures.push(`[${preset.name}] POPOVER-ANCHOR-01: ${layersIssue}`);
    await page.locator('#btn-close-layers-popover').click();
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    if (!dbg) return;
    dbg.setHighContrast(false);
    dbg.setReducedMotion(false);
    dbg.setLeftHanded(false);
    dbg.setColorShapeHelpers(false);
    dbg.setTier('play');
    dbg.closeModals();
  });
  await page.waitForTimeout(60);

  // 11. Moonlit Atelier Dark Mode (system dark + canvas invariance + Box + Parent Settings + Dark HC + WCAG)
  const hashBeforeDark = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    if (!dbg) return;
    dbg.setThemePreference('system');
    dbg.setTier('play');
    dbg.closeModals();
  });
  await page.waitForTimeout(60);
  const hashInDark = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  if (hashBeforeDark !== hashInDark) {
    extraFailures.push(`[${preset.name}] DARK-MODE-CANVAS-01 hash changed under dark mode`);
  }
  const darkContrast1 = await auditThemeContrast(page, 'dark');
  if (!darkContrast1.passed) {
    extraFailures.push(
      `[${preset.name}] DARK-MODE-CONTRAST-01 (play): ${darkContrast1.violations.join(', ')}`
    );
  }
  await record('11a-dark-play', { stateKind: 'clean', checkReachability: true });

  await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
  await page.locator('#btn-paper-sheet').click();
  const darkContrastBox = await auditThemeContrast(page, 'dark');
  if (!darkContrastBox.passed) {
    extraFailures.push(
      `[${preset.name}] DARK-MODE-CONTRAST-01 (box): ${darkContrastBox.violations.join(', ')}`
    );
  }
  await record('11b-dark-studio-box', { stateKind: 'popover' });

  if (isPhone && (await page.locator('#btn-desk-menu').isVisible())) {
    await page.locator('#btn-desk-menu').click();
    await record('11e-dark-desk-menu', { stateKind: 'popover', capture: true });
    await page.locator('#btn-close-desk-menu').click();
  }

  await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
  await page.locator('#parent-gate-dialog[open]').waitFor({ state: 'visible' });
  const darkContrastParent = await auditThemeContrast(page, 'dark');
  if (!darkContrastParent.passed) {
    extraFailures.push(
      `[${preset.name}] DARK-MODE-CONTRAST-01 (parent): ${darkContrastParent.violations.join(', ')}`
    );
  }
  await record('11c-dark-parent', { stateKind: 'modal' });

  await page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    if (!dbg) return;
    dbg.closeModals();
    dbg.setHighContrast(true);
  });
  const darkContrastHc = await auditThemeContrast(page, 'dark');
  if (!darkContrastHc.passed) {
    extraFailures.push(
      `[${preset.name}] DARK-MODE-CONTRAST-01 (hc): ${darkContrastHc.violations.join(', ')}`
    );
  }
  await record('11d-dark-hc', { stateKind: 'clean', checkReachability: true });

  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    if (!dbg) return;
    dbg.setHighContrast(false);
    dbg.setThemePreference('system');
  });
  extraFailures.push(...(await auditAspectResizeAndUrlBar(page, preset)));
  return { reports, frames, extraFailures };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const reports: ViewportAuditReport[] = [];
  const screenshots: string[] = [];
  const extraFailures: string[] = [];

  await withHarnessSession({ outDir: opts.outDir, useLan: opts.useLan, port: opts.port }, async (session) => {
    for (const preset of opts.viewports) {
      const { context, page } = await session.openViewportPage(preset);
      try {
        if (opts.allStates) {
          const res = await runAllStatesForViewport(page, preset);
          reports.push(...res.reports);
          extraFailures.push(...res.extraFailures);
          const half = Math.ceil(res.frames.length / 2);
          const s1 = await saveGridContactSheet(
            session.browser,
            res.frames.slice(0, half),
            4,
            join(opts.outDir, `probe-states-${preset.name}-1.jpg`),
            `${preset.name} — States 1–8`
          );
          const s2 = await saveGridContactSheet(
            session.browser,
            res.frames.slice(half),
            4,
            join(opts.outDir, `probe-states-${preset.name}-2.jpg`),
            `${preset.name} — States 8–10 & Modals`
          );
          screenshots.push(s1.path, s2.path);
          const vpFailed = res.reports.filter((r) => !r.passed).length;
          process.stdout.write(
            `[probe] ${preset.name} (10 states): checks=${res.reports.length} failed=${vpFailed} extra=${res.extraFailures.length}\n`
          );
        } else {
          if (opts.colorScheme !== 'system') {
            await page.emulateMedia({ colorScheme: opts.colorScheme });
          }
          await page.evaluate(
            ({ tier, hc, rm, cs }) => {
              const dbg = window.__STUDIO_DEBUG__;
              if (!dbg) return;
              dbg.setThemePreference(cs);
              dbg.setTier(tier);
              dbg.setHighContrast(hc);
              dbg.setReducedMotion(rm);
            },
            { tier: opts.tier, hc: opts.highContrast, rm: opts.reducedMotion, cs: opts.colorScheme }
          );
          await page.waitForTimeout(80);
          const report = await auditViewportGeometry(page, preset.name, {
            state: `${opts.tier}${opts.highContrast ? '-hc' : ''}`,
            stateKind: 'clean',
            checkReachability: true,
          });
          reports.push(report);
          const shotPath = await session.saveScreenshot(
            page,
            `probe-${opts.tier}${opts.highContrast ? '-hc' : ''}-${preset.name}.jpg`
          );
          screenshots.push(shotPath);
          process.stdout.write(
            `[probe] ${preset.name}: passed=${report.passed} canvas=${Math.round(report.canvasAreaRatio * 100)}% overflow=${report.docOverflowPx}px\n`
          );
        }
      } finally {
        await context.close();
      }
    }

    const summary = {
      tier: opts.tier,
      allStates: opts.allStates,
      highContrast: opts.highContrast,
      runtimeErrors: session.runtimeErrors,
      externalRequests: session.externalRequests,
      extraFailures,
      reports,
      screenshots,
    };
    writeFileSync(join(opts.outDir, 'probe-audit.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

    const failed = reports.filter((r) => !r.passed);
    if (
      opts.strictAudit &&
      (failed.length ||
        extraFailures.length ||
        session.runtimeErrors.length ||
        session.externalRequests.length)
    ) {
      throw new Error(
        `ui-probe failed (${failed.length} geometry failures, ${extraFailures.length} extra failures, ${session.runtimeErrors.length} errors): ${JSON.stringify({ extraFailures, failed: failed.slice(0, 6) })}`
      );
    }
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
