/**
 * Core & Tier UI-probe state sequence (States 1–8h) for `scripts/ui-probe.ts`.
 * Extracted for script cohesion (`ARCH-ERGONOMICS-01`) with deterministic rAF settle waits.
 */

import {
  auditViewportGeometry,
  captureSheetFrame,
  captureTopBarRects,
  compareTopBarRects,
  type Page,
  type ViewportAuditReport,
  type ViewportPreset,
} from './agent-harness';
import { auditCompactLandscapeBrushPin, auditCompactPortraitPaperPin } from './panel-radius-audit';

export interface ProbeRecordOptions {
  stateKind: 'clean' | 'popover' | 'modal';
  checkReachability?: boolean;
  capture?: boolean;
}

export interface ProbeStateContext {
  page: Page;
  preset: ViewportPreset;
  isPhone: boolean;
  reports: ViewportAuditReport[];
  frames: Array<{ label: string; png: Uint8Array; ok: boolean }>;
  extraFailures: string[];
  record: (state: string, opts: ProbeRecordOptions) => Promise<ViewportAuditReport>;
}

export async function waitForProbeLayoutSettle(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  );
}

export async function drawQuickStroke(page: Page): Promise<void> {
  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas boundingBox');
  await page.mouse.move(box.x + box.width * 0.28, box.y + box.height * 0.35);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.68, box.y + box.height * 0.55, { steps: 6 });
  await page.mouse.up();
}

/** Intentionally tests real 800ms timed hold-gate threshold — keep `waitForTimeout(ms)` intact. */
export async function holdButton(page: Page, selector: string, ms: number): Promise<void> {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`Missing boundingBox for ${selector}`);
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

export function createProbeStateContext(page: Page, preset: ViewportPreset): ProbeStateContext {
  const reports: ViewportAuditReport[] = [];
  const frames: Array<{ label: string; png: Uint8Array; ok: boolean }> = [];
  const extraFailures: string[] = [];
  const isPhone = preset.width <= 699 || (preset.height <= 450 && preset.width > preset.height);

  const record = async (state: string, opts: ProbeRecordOptions): Promise<ViewportAuditReport> => {
    await waitForProbeLayoutSettle(page);
    const rep = await auditViewportGeometry(page, preset.name, {
      state,
      stateKind: opts.stateKind,
      checkReachability: opts.checkReachability,
    });
    reports.push(rep);
    if (opts.capture !== false) {
      frames.push({ label: state, png: await captureSheetFrame(page), ok: rep.passed });
    }
    return rep;
  };

  return { page, preset, isPhone, reports, frames, extraFailures, record };
}

export async function runCoreAndTierStates(ctx: ProbeStateContext): Promise<void> {
  const { page, preset, isPhone, extraFailures, record } = ctx;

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
    preset.width <= 1440 &&
    preset.width > preset.height &&
    preset.height >= 451 &&
    preset.height <= 1050;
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
}
