/**
 * Modals, Live Sticker Drawer, A11y (State 10), Dark Mode / WCAG contrast (State 11),
 * and Aspect-Resize checks for `scripts/ui-probe.ts` (`ARCH-ERGONOMICS-01`).
 */

import { auditThemeContrast, type Page } from './agent-harness';
import { auditLeftHandedLayersClearance } from './panel-radius-audit';
import { auditAspectResizeAndUrlBar } from './ui-probe-aspect-checks';
import { drawQuickStroke, type ProbeStateContext, waitForProbeLayoutSettle } from './ui-probe-states';

export async function auditStickerLiveDrawerLayout(page: Page): Promise<string | null> {
  return page.evaluate(() => {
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
      window.innerWidth <= 1440 &&
      window.innerWidth > window.innerHeight &&
      window.innerHeight >= 451 &&
      window.innerHeight <= 1050;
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
}

async function createBlankSheetDeterministically(page: Page): Promise<void> {
  const prevId = await page.evaluate(() => window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '');
  await page.locator('#btn-quick-new-sheet').click();
  await page.locator('[data-sheet-choice="blank"]').waitFor({ state: 'visible' });
  await page.locator('[data-sheet-choice="blank"]').click();
  await page.waitForFunction(
    (prev) =>
      document.getElementById('app-shell')?.dataset.mode === 'draw' &&
      !document.querySelector('#coloring-picker-dialog[open]') &&
      (window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? '') !== prev,
    prevId
  );
  await waitForProbeLayoutSettle(page);
}

export async function runModalAndThemeStates(ctx: ProbeStateContext): Promise<void> {
  const { page, preset, isPhone, extraFailures, record } = ctx;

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
  const stickerDrawerIssue = await auditStickerLiveDrawerLayout(page);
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
        await createBlankSheetDeterministically(page);
        await drawQuickStroke(page);
        await createBlankSheetDeterministically(page);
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
  await page.waitForFunction(
    () =>
      !document.body.classList.contains('high-contrast') &&
      !document.body.classList.contains('reduced-motion') &&
      !document.body.classList.contains('left-handed')
  );
  await waitForProbeLayoutSettle(page);

  // 11. Dark Mode (system dark + canvas invariance + Box + Parent Settings + Dark HC + WCAG)
  const hashBeforeDark = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => {
    const dbg = window.__STUDIO_DEBUG__;
    if (!dbg) return;
    dbg.setThemePreference('system');
    dbg.setTier('play');
    dbg.closeModals();
  });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await waitForProbeLayoutSettle(page);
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
  await page.waitForFunction(
    () =>
      document.documentElement.dataset.theme === 'light' && !document.body.classList.contains('high-contrast')
  );
  extraFailures.push(...(await auditAspectResizeAndUrlBar(page, preset, { restoreViewport: false })));
}
