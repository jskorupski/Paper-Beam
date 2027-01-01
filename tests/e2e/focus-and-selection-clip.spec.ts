import { waitForLayoutSettle, waitForStudioReady } from './helpers/studio-e2e-helpers';
import { expect, type Page, test } from './helpers/studio-fixture';

interface ClipIssue {
  context: string;
  id: string;
  kind: 'focus' | 'active';
  reason: string;
}

async function enableFocusVisibleModality(page: Page): Promise<void> {
  await page.keyboard.press('Tab');
}

async function auditScopeButtons(
  page: Page,
  contextLabel: string,
  containerSelector: string | null,
  focusTargets?: string[]
): Promise<ClipIssue[]> {
  return page.evaluate(
    ({ ctx, sel, targets }) => {
      const issues: ClipIssue[] = [];
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const root = sel ? document.querySelector(sel) : document;
      if (!root) return issues;

      const guard = document.getElementById('ios-top-edge-guard');
      const guardRect =
        guard && getComputedStyle(guard).display !== 'none' ? guard.getBoundingClientRect() : null;

      const parseSolidShadowExpand = (raw: string) => {
        const exp = { top: 0, right: 0, bottom: 0, left: 0 };
        if (!raw || raw === 'none') return exp;
        // Split top-level comma-separated shadows outside parentheses
        const layers: string[] = [];
        let depth = 0;
        let start = 0;
        for (let i = 0; i < raw.length; i++) {
          if (raw[i] === '(') depth++;
          else if (raw[i] === ')') depth--;
          else if (raw[i] === ',' && depth === 0) {
            layers.push(raw.slice(start, i));
            start = i + 1;
          }
        }
        layers.push(raw.slice(start));
        for (const layer of layers) {
          if (layer.includes('inset')) continue;
          const nums = layer
            .replace(/rgba?\([^)]*\)|hsla?\([^)]*\)|color-mix\([^)]*\)/g, '')
            .match(/-?\d+(?:\.\d+)?px/g);
          if (!nums || nums.length < 2) continue;
          const ox = Number.parseFloat(nums[0] ?? '0');
          const oy = Number.parseFloat(nums[1] ?? '0');
          const blur = Number.parseFloat(nums[2] ?? '0');
          const spread = Number.parseFloat(nums[3] ?? '0');
          if (blur > 1) continue; // Ignore soft ambient drop shadows
          exp.left = Math.max(exp.left, Math.max(0, spread - ox));
          exp.right = Math.max(exp.right, Math.max(0, spread + ox));
          exp.top = Math.max(exp.top, Math.max(0, spread - oy));
          exp.bottom = Math.max(exp.bottom, Math.max(0, spread + oy));
        }
        return exp;
      };

      const isVisible = (el: HTMLElement): boolean => {
        if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number.parseFloat(cs.opacity) === 0) {
          return false;
        }
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };

      const labelFor = (el: HTMLElement): string =>
        el.id || el.getAttribute('aria-label') || el.className.toString().slice(0, 32) || el.tagName;

      const checkBoxAgainstBounds = (
        el: HTMLElement,
        box: { top: number; right: number; bottom: number; left: number },
        kind: 'focus' | 'active'
      ) => {
        const tol = 0.75;
        const id = labelFor(el);
        // Check visible inside viewport first; skip off-screen scrolled items inside scrollable lists
        const r = el.getBoundingClientRect();
        const isInDialog = Boolean(el.closest('dialog[open]'));
        if (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) return;

        // Check ancestors with overflow clipping
        let anc: HTMLElement | null = el.parentElement;
        while (anc && anc !== document.documentElement) {
          const acs = getComputedStyle(anc);
          const clipX = ['hidden', 'clip', 'auto', 'scroll'].includes(acs.overflowX);
          const clipY = ['hidden', 'clip', 'auto', 'scroll'].includes(acs.overflowY);
          if (clipX || clipY) {
            const ar = anc.getBoundingClientRect();
            const cLeft = ar.left + anc.clientLeft;
            const cTop = ar.top + anc.clientTop;
            const cRight = cLeft + anc.clientWidth;
            const cBottom = cTop + anc.clientHeight;
            // Skip elements clipped purely along the active scroll axis of a scrollable container
            const scrollsX =
              ['auto', 'scroll'].includes(acs.overflowX) && anc.scrollWidth > anc.clientWidth + 1;
            const scrollsY =
              ['auto', 'scroll'].includes(acs.overflowY) && anc.scrollHeight > anc.clientHeight + 1;
            if (
              (scrollsY && (box.top < cTop - tol || box.bottom > cBottom + tol) && r.top > cTop - 1) ||
              (scrollsX && (box.left < cLeft - tol || box.right > cRight + tol) && r.left > cLeft + 1)
            ) {
              if (r.top < cBottom - 1 && r.bottom > cTop + 1 && r.left < cRight - 1 && r.right > cLeft + 1) {
                return;
              }
            }
            if (
              r.bottom <= cTop + 1 ||
              r.top >= cBottom - 1 ||
              r.right <= cLeft + 1 ||
              r.left >= cRight - 1
            ) {
              return;
            }
            const ancName = labelFor(anc);
            if (clipX && !scrollsX && box.left < cLeft - tol) {
              issues.push({
                context: ctx,
                id,
                kind,
                reason: `left clipped by ${ancName} (${(cLeft - box.left).toFixed(1)}px)`,
              });
            }
            if (clipX && !scrollsX && box.right > cRight + tol) {
              issues.push({
                context: ctx,
                id,
                kind,
                reason: `right clipped by ${ancName} (${(box.right - cRight).toFixed(1)}px)`,
              });
            }
            if (clipY && !scrollsY && box.top < cTop - tol) {
              issues.push({
                context: ctx,
                id,
                kind,
                reason: `top clipped by ${ancName} (${(cTop - box.top).toFixed(1)}px)`,
              });
            }
            if (clipY && !scrollsY && box.bottom > cBottom + tol) {
              issues.push({
                context: ctx,
                id,
                kind,
                reason: `bottom clipped by ${ancName} (${(box.bottom - cBottom).toFixed(1)}px)`,
              });
            }
            // Even when scrolling horizontally, check left edge at scrollLeft === 0
            if (scrollsX && anc.scrollLeft === 0 && r.left <= cLeft + 8 && box.left < cLeft - tol) {
              issues.push({
                context: ctx,
                id,
                kind,
                reason: `left clipped at scrollLeft=0 by ${ancName} (${(cLeft - box.left).toFixed(1)}px)`,
              });
            }
            // Even when scrolling vertically, check top edge at scrollTop === 0
            if (scrollsY && anc.scrollTop === 0 && r.top <= cTop + 8 && box.top < cTop - tol) {
              issues.push({
                context: ctx,
                id,
                kind,
                reason: `top clipped at scrollTop=0 by ${ancName} (${(cTop - box.top).toFixed(1)}px)`,
              });
            }
          }
          anc = anc.parentElement;
        }

        if (box.left < -tol) {
          issues.push({ context: ctx, id, kind, reason: `left past viewport (${box.left.toFixed(1)}px)` });
        }
        if (box.top < -tol) {
          issues.push({ context: ctx, id, kind, reason: `top past viewport (${box.top.toFixed(1)}px)` });
        }
        if (box.right > vw + tol) {
          issues.push({
            context: ctx,
            id,
            kind,
            reason: `right past viewport (${(box.right - vw).toFixed(1)}px)`,
          });
        }
        if (box.bottom > vh + tol) {
          issues.push({
            context: ctx,
            id,
            kind,
            reason: `bottom past viewport (${(box.bottom - vh).toFixed(1)}px)`,
          });
        }
        if (guardRect && !isInDialog && box.top < guardRect.bottom - tol && box.bottom > guardRect.top) {
          issues.push({
            context: ctx,
            id,
            kind,
            reason: `covered by #ios-top-edge-guard (${(guardRect.bottom - box.top).toFixed(1)}px)`,
          });
        }
      };

      const buttons = targets
        ? targets
            .map((t) => document.querySelector<HTMLElement>(t))
            .filter((el): el is HTMLElement => Boolean(el) && isVisible(el as HTMLElement))
        : Array.from(root.querySelectorAll<HTMLElement>('button')).filter(isVisible);

      for (const el of buttons) {
        if (el.hasAttribute('disabled')) continue;
        const r = el.getBoundingClientRect();

        if (el.classList.contains('active')) {
          const cs = getComputedStyle(el);
          const exp = parseSolidShadowExpand(cs.boxShadow);
          checkBoxAgainstBounds(
            el,
            {
              top: r.top - exp.top,
              right: r.right + exp.right,
              bottom: r.bottom + exp.bottom,
              left: r.left - exp.left,
            },
            'active'
          );
        }

        el.focus({ preventScroll: true });
        if (!el.matches(':focus-visible')) continue;
        const fcs = getComputedStyle(el);
        const outlineW = fcs.outlineStyle !== 'none' ? Number.parseFloat(fcs.outlineWidth) || 0 : 0;
        const outlineOff = Number.parseFloat(fcs.outlineOffset) || 0;
        const outExp = Math.max(0, outlineW + outlineOff);
        const shadowExp = parseSolidShadowExpand(fcs.boxShadow);
        checkBoxAgainstBounds(
          el,
          {
            top: r.top - Math.max(outExp, shadowExp.top),
            right: r.right + Math.max(outExp, shadowExp.right),
            bottom: r.bottom + Math.max(outExp, shadowExp.bottom),
            left: r.left - Math.max(outExp, shadowExp.left),
          },
          'focus'
        );
      }

      return issues;
    },
    { ctx: contextLabel, sel: containerSelector, targets: focusTargets ?? null }
  );
}

test.describe('Button focus & active-selection clipping across viewports', () => {
  test('zero focus or active-ring clipping on iOS standalone, phones, short landscape, and desktop (Normal + HC)', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'ipad-landscape', 'Runs cross-viewport focus audit once');
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { configurable: true, get: () => true });
      const orig = window.matchMedia?.bind(window);
      if (orig) {
        window.matchMedia = (q: string) =>
          q === '(display-mode: standalone)'
            ? ({
                matches: true,
                media: q,
                onchange: null,
                addListener: () => undefined,
                removeListener: () => undefined,
                addEventListener: () => undefined,
                removeEventListener: () => undefined,
                dispatchEvent: () => false,
              } as MediaQueryList)
            : orig(q);
      }
    });

    await waitForStudioReady(page);
    await page.evaluate(() => {
      document.fonts.ready;
      window.__STUDIO_DEBUG__?.setTier('studio');
    });
    await waitForLayoutSettle(page);
    await enableFocusVisibleModality(page);

    const viewports = [
      { width: 810, height: 1050, label: 'ipad-9th-portrait' },
      { width: 1080, height: 780, label: 'ipad-9th-landscape' },
      { width: 744, height: 1109, label: 'ipad-mini-portrait' },
      { width: 390, height: 785, label: 'iphone-13-pro' },
      { width: 320, height: 568, label: 'iphone-se' },
      { width: 844, height: 390, label: 'iphone-landscape' },
      { width: 900, height: 520, label: 'short-rail-landscape' },
      { width: 1280, height: 800, label: 'desktop' },
    ];

    const allIssues: ClipIssue[] = [];
    for (const hc of [false, true]) {
      await page.evaluate((high) => window.__STUDIO_DEBUG__?.setHighContrast(high), hc);
      const hcTag = hc ? 'HC' : 'normal';
      for (const vp of viewports) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.waitForFunction(
          ([w, h]) => window.innerWidth === w && window.innerHeight === h,
          [vp.width, vp.height]
        );
        await waitForLayoutSettle(page);
        await enableFocusVisibleModality(page);

        const base = `${vp.label}/${hcTag}`;
        allIssues.push(...(await auditScopeButtons(page, `${base}:desk`, null)));

        // Open Brush Popover
        const brushTrigger = (await page.locator('#btn-rail-brush-size').isVisible())
          ? '#btn-rail-brush-size'
          : '#btn-active-brush';
        await page.locator(brushTrigger).click();
        await page.locator('#brush-popover').waitFor({ state: 'visible' });
        await enableFocusVisibleModality(page);
        allIssues.push(...(await auditScopeButtons(page, `${base}:brush`, '#brush-popover')));
        await page.locator('#btn-close-brush-popover').click();

        // Open Paper Popover
        await page.locator('#btn-paper-sheet').click();
        await page.locator('#paper-popover').waitFor({ state: 'visible' });
        await enableFocusVisibleModality(page);
        allIssues.push(...(await auditScopeButtons(page, `${base}:paper`, '#paper-popover')));
        await page.locator('#btn-close-paper-popover').click();

        // Open Shapes Popover (desktop/tablet or phone addons menu)
        if (await page.locator('#btn-tablet-shapes').isVisible()) {
          await page.locator('#btn-tablet-shapes').click();
        } else if (await page.locator('#btn-compact-shapes').isVisible()) {
          await page.locator('#btn-compact-shapes').click();
        } else {
          await page.locator('#btn-dock-addons').click();
          await page.locator('#btn-shapes').click();
        }
        await page.locator('#shapes-popover').waitFor({ state: 'visible' });
        await enableFocusVisibleModality(page);
        allIssues.push(...(await auditScopeButtons(page, `${base}:shapes`, '#shapes-popover')));
        await page.locator('#btn-close-shapes-popover').click();

        // Open Sticker Studio (both packs and own maker tabs)
        if (await page.locator('#btn-tablet-stickers').isVisible()) {
          await page.locator('#btn-tablet-stickers').click();
        } else if (await page.locator('#btn-compact-stickers').isVisible()) {
          await page.locator('#btn-compact-stickers').click();
        } else if (await page.locator('#btn-mode-stickers').isVisible()) {
          await page.locator('#btn-mode-stickers').click();
        } else {
          await page.locator('#btn-dock-addons').click();
          await page.locator('#btn-mode-stickers').click();
        }
        await page.locator('#sticker-studio-drawer').waitFor({ state: 'visible' });
        await enableFocusVisibleModality(page);
        allIssues.push(...(await auditScopeButtons(page, `${base}:stickers`, '#sticker-studio-drawer')));
        const ownTab = page.locator('#btn-sticker-tab-own');
        if (await ownTab.isVisible()) {
          await ownTab.click();
          await waitForLayoutSettle(page);
          await enableFocusVisibleModality(page);
          allIssues.push(
            ...(await auditScopeButtons(page, `${base}:stickers-own`, '#sticker-studio-drawer'))
          );
          await page.locator('#btn-sticker-tab-pack').click();
        }
        await page.locator('#btn-close-sticker-studio').click();

        // Open New Sheet Chooser & Gallery on representative viewports (iPad 9th + SE + desktop)
        if (vp.label === 'ipad-9th-portrait' || vp.label === 'iphone-se' || vp.label === 'desktop') {
          await page.locator('#btn-quick-new-sheet').click();
          await page.locator('#coloring-picker-dialog[open]').waitFor({ state: 'visible' });
          await enableFocusVisibleModality(page);
          allIssues.push(...(await auditScopeButtons(page, `${base}:new-sheet`, '#coloring-picker-dialog')));
          await page.locator('#btn-close-coloring-picker').click();

          await page.evaluate(() => window.__STUDIO_DEBUG__?.openGallery());
          await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
          await enableFocusVisibleModality(page);
          allIssues.push(...(await auditScopeButtons(page, `${base}:gallery`, '#gallery-dialog')));
          await page.locator('#btn-close-gallery').click();
        }
      }
    }

    expect(allIssues, `Clipped focus/active rings found:\n${JSON.stringify(allIssues, null, 2)}`).toEqual([]);
  });
});
