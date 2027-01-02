import {
  applySimulatedSafeArea,
  auditThemeContrast,
  auditViewportGeometry,
  VIEWPORT_PRESETS,
} from '../../scripts/lib/agent-harness';
import {
  dragStroke,
  requireBox,
  requireSheetRect,
  selectSwatch,
  selectToolIfInactive,
  waitForLayoutSettle,
  waitForRestoredAfterReload,
  waitForStoredCommands,
  waitForStudioReady,
} from './helpers/studio-e2e-helpers';
import { expect, type Page, test } from './helpers/studio-fixture';

async function bootWithFonts(page: Page): Promise<void> {
  await waitForStudioReady(page);
  await page.evaluate(() => document.fonts.ready);
}

async function waitForViewportSettle(page: Page, width: number, height: number): Promise<void> {
  await page.waitForFunction(
    ([w, h]) => window.innerWidth === w && window.innerHeight === h,
    [width, height]
  );
  await waitForLayoutSettle(page);
}

async function waitForFillSettled(page: Page, prevCmds: number): Promise<void> {
  await waitForStoredCommands(page, prevCmds + 1);
  await page.waitForFunction(() => {
    const dbg = window.__STUDIO_DEBUG__;
    if (!dbg) return false;
    const { width, height } = dbg.getDimensions();
    const px = dbg.readCanvasPixel(Math.round(width * 0.5), Math.round(height * 0.5));
    return px[0] < 220 || px[1] < 220 || px[2] < 220;
  });
  await waitForLayoutSettle(page);
}

async function assertPhoneZoomToggle(page: Page, isPhone: boolean): Promise<void> {
  const zoomBtn = page.locator('#btn-phone-zoom');
  if (isPhone) {
    await expect(zoomBtn).not.toBeVisible();
    await page.locator('#btn-desk-menu').click();
    await page.locator('#btn-desk-zoom').click();
    await expect(page.locator('#desk-menu-popover')).toBeHidden();
    await expect(zoomBtn).toBeVisible();
    await expect(zoomBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(zoomBtn).toHaveClass(/active/);
    await zoomBtn.click();
    await expect(zoomBtn).not.toBeVisible();
  } else {
    await expect(zoomBtn).not.toBeVisible();
  }
}

function assertCleanGeometry(report: Awaited<ReturnType<typeof auditViewportGeometry>>, label: string): void {
  expect(report.docOverflowPx, `${label} docOverflowPx`).toBe(0);
  expect(report.smallHitboxes, `${label} smallHitboxes`).toEqual([]);
  expect(report.bezelViolations, `${label} bezelViolations`).toEqual([]);
  expect(report.outOfBoundsControls, `${label} outOfBoundsControls`).toEqual([]);
  expect(report.canvasOcclusions, `${label} canvasOcclusions`).toEqual([]);
  expect(report.railClips, `${label} railClips`).toEqual([]);
  expect(report.gapViolations, `${label} gapViolations`).toEqual([]);
  expect(report.reachabilityViolations, `${label} reachabilityViolations`).toEqual([]);
}

test.describe('Responsive Cross-Platform Geometry & Ergonomics', () => {
  test('zero overflow, zero rail clip, zero canvas occlusion, touch ergonomics, bezel guard, and phone 2x magnifier', async ({
    page,
  }) => {
    await bootWithFonts(page);

    const report = await auditViewportGeometry(page, 'project-default', {
      state: 'play-default',
      stateKind: 'clean',
      checkReachability: true,
    });
    assertCleanGeometry(report, 'project-default');
    expect(report.canvasAreaRatio).toBeGreaterThanOrEqual(report.canvasAreaFloor);

    const isPhone = report.width <= 699 || (report.appHeight <= 450 && report.width > report.appHeight);
    await assertPhoneZoomToggle(page, isPhone);
  });

  test('covers S24 Ultra, iPhone 13 Pro, iPad mini portrait/landscape, and iPad Pro without rail-scroll skips', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Runs matrix sweep once on desktop-chrome');
    await bootWithFonts(page);

    const keys = [
      's24-ultra-portrait',
      's24-ultra-chrome',
      'iphone-13-pro',
      'iphone-13-pro-safari',
      's24-ultra-landscape',
      'ipad-mini-portrait',
      'ipad-mini-landscape',
      'ipad-pro-portrait',
      'ipad-pro-landscape',
    ] as const;

    for (const key of keys) {
      const preset = VIEWPORT_PRESETS[key];
      await page.setViewportSize({ width: preset.width, height: preset.height });
      await applySimulatedSafeArea(page, preset.safeArea);
      await waitForViewportSettle(page, preset.width, preset.height);

      const report = await auditViewportGeometry(page, preset.name, {
        state: 'play-default',
        stateKind: 'clean',
        checkReachability: true,
      });
      assertCleanGeometry(report, preset.name);
    }
  });

  test('supports system dark mode, persists Parent Settings override across reload, and preserves canvas true colors', async ({
    page,
  }) => {
    await bootWithFonts(page);

    const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(blankHash);

    const autoDarkContrast = await auditThemeContrast(page, 'dark');
    expect(autoDarkContrast.violations).toEqual([]);
    expect(autoDarkContrast.passed).toBe(true);

    // Override to light while OS remains dark -> survives reload without auto-clearing
    await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
    await page.locator('#parent-gate-dialog[open]').waitFor({ state: 'visible' });
    await page.locator('.parent-theme-btn[data-theme-pref="light"]').click();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getThemePreference())).toBe('light');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getResolvedTheme())).toBe('light');

    // Switch explicitly to dark while OS is light and check contrast
    await page.emulateMedia({ colorScheme: 'light' });
    await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
    await page.locator('#parent-gate-dialog[open]').waitFor({ state: 'visible' });
    await page.locator('.parent-theme-btn[data-theme-pref="dark"]').click();
    await page.locator('#btn-close-parent-gate').click();
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getResolvedTheme())).toBe('dark');
    const overrideDarkContrast = await auditThemeContrast(page, 'dark');
    expect(overrideDarkContrast.violations).toEqual([]);
    expect(overrideDarkContrast.passed).toBe(true);
  });

  test('PANEL-OVERFLOW-01 & SCROLL-THEME-01: verifies Desk Menu, Craft, Stickers, Gallery & Parent Settings flex cleanly with themed scrollbars', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Runs panel/drawer matrix once on desktop-chrome');
    await bootWithFonts(page);

    for (const key of [
      'iphone-se',
      's24-ultra-chrome',
      'iphone-13-pro-safari',
      'ipad-mini-portrait',
      'ipad-mini-landscape',
      'ipad-landscape',
    ] as const) {
      const preset = VIEWPORT_PRESETS[key];
      const isPhone = preset.width <= 699 || (preset.height <= 450 && preset.width > preset.height);
      await page.setViewportSize({ width: preset.width, height: preset.height });
      await applySimulatedSafeArea(page, preset.safeArea);
      await waitForViewportSettle(page, preset.width, preset.height);

      const checkPanel = async (
        tag: string,
        state: string,
        stateKind: 'popover' | 'modal',
        extra?: 'oob' | 'gaps'
      ) => {
        const rep = await auditViewportGeometry(page, `${preset.name}-${tag}`, { state, stateKind });
        expect(rep.railClips, `${preset.name} ${state} clips`).toEqual([]);
        if (extra === 'oob') expect(rep.outOfBoundsControls, `${preset.name} ${state} oob`).toEqual([]);
        if (extra === 'gaps') expect(rep.gapViolations, `${preset.name} ${state} gaps`).toEqual([]);
      };

      if (isPhone) {
        await page.locator('#btn-desk-menu').click();
        await checkPanel('desk', 'desk-menu', 'popover', 'oob');
        await page.locator('#btn-close-desk-menu').click();
      }

      await page.locator('#btn-paper-sheet').click();
      await checkPanel('paper', 'paper-popover', 'popover');
      await page.locator('#btn-close-paper-popover').click();

      if (await page.locator('#btn-dock-addons').isVisible()) {
        await page.locator('#btn-dock-addons').click();
        await checkPanel('addons', 'addons-popover', 'popover');
        await page.locator('#btn-mode-stickers').click();
      } else if (await page.locator('#btn-compact-stickers').isVisible()) {
        await page.locator('#btn-compact-stickers').click();
      } else {
        await page.locator('#btn-tablet-stickers').click();
      }
      await checkPanel('stickers', 'stickers-drawer', 'popover', 'gaps');
      await page.locator('#btn-close-sticker-studio').click();

      await page.evaluate(() => window.__STUDIO_DEBUG__?.openGallery());
      await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
      await checkPanel('gallery', 'gallery', 'modal', 'oob');
      await page.locator('#btn-close-gallery').click();

      await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
      await page.locator('#parent-gate-dialog[open]').waitFor({ state: 'visible' });
      await checkPanel('parent', 'parent-gate', 'modal', 'oob');
      await page.locator('#btn-close-parent-gate').click();
    }
  });

  test('verifies wide-rail size dot, HC Gallery filter contrast, compact Coloring+Zoom Clear clickability, 1024x768 popover dish clearance, and gap viewports (800x800, 640x480, 900x800)', async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'desktop-chrome',
      'Runs Wave 3 layout/a11y regressions once on desktop-chrome'
    );
    await bootWithFonts(page);

    // 1. Wide-rail #rail-size-dot renders non-transparent background when #brush-popover is closed across themes/tiers,
    //    and #tool-rail carries no stray inset tier stripe in Create/Studio
    await page.setViewportSize({ width: 1280, height: 800 });
    for (const [tier, theme, hc] of [
      ['play', 'light', false],
      ['create', 'dark', false],
      ['studio', 'light', true],
      ['studio', 'dark', true],
    ] as const) {
      await page.evaluate(
        ({ t, th, high }) => {
          window.__STUDIO_DEBUG__?.setTier(t);
          window.__STUDIO_DEBUG__?.setThemePreference(th);
          window.__STUDIO_DEBUG__?.setHighContrast(high);
        },
        { t: tier, th: theme, high: hc }
      );
      await page.waitForFunction(
        ({ t, th, high }) =>
          document.getElementById('app-shell')?.dataset.tier === t &&
          document.documentElement.dataset.theme === th &&
          document.body.classList.contains('high-contrast') === high,
        { t: tier, th: theme, high: hc }
      );
      await waitForLayoutSettle(page);
      const railInfo = await page.evaluate(() => {
        const dot = document.getElementById('rail-size-dot');
        const rail = document.getElementById('tool-rail');
        return {
          dotBg: dot ? getComputedStyle(dot).backgroundColor : 'transparent',
          railShadow: rail ? getComputedStyle(rail).boxShadow : '',
        };
      });
      expect(railInfo.dotBg, `${tier}/${theme}/hc=${hc} dot bg`).not.toBe('rgba(0, 0, 0, 0)');
      expect(railInfo.dotBg, `${tier}/${theme}/hc=${hc} dot bg`).not.toBe('transparent');
      expect(railInfo.railShadow, `${tier} tool-rail no inset stripe`).not.toContain('inset');
    }
    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.setTier('play');
      window.__STUDIO_DEBUG__?.setThemePreference('light');
      window.__STUDIO_DEBUG__?.setHighContrast(false);
    });

    // 2. Light+HC and Dark+HC populated Gallery passes real WCAG >= 4.5:1 contrast across badges, chips & filters
    const hcBox = await requireBox(page);
    await dragStroke(
      page,
      hcBox.x + hcBox.width * 0.3,
      hcBox.y + hcBox.height * 0.4,
      hcBox.x + hcBox.width * 0.65,
      hcBox.y + hcBox.height * 0.55,
      4
    );
    await waitForStoredCommands(page, 1);

    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(async (t) => {
        window.__STUDIO_DEBUG__?.setThemePreference(t);
        window.__STUDIO_DEBUG__?.setHighContrast(true);
        await window.__STUDIO_DEBUG__?.openGallery();
      }, theme);
      await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
      await expect(page.locator('#gallery-dialog .gallery-card')).toHaveCount(1);
      await waitForLayoutSettle(page);
      const hcContrast = await auditThemeContrast(page, theme);
      expect(hcContrast.violations, `${theme}+HC gallery WCAG contrast`).toEqual([]);
      expect(hcContrast.passed, `${theme}+HC gallery passed`).toBe(true);
      const filterRatio = await page.evaluate(() => {
        const active = document.querySelector<HTMLElement>('.gallery-filter-btn.active');
        if (!active) return 0;
        const parse = (raw: string) => {
          const m = raw.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
          return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
        };
        const lum = (rgb: number[]) => {
          const ch = rgb.map((v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
        };
        const cs = getComputedStyle(active);
        const fg = parse(cs.color);
        const bg = parse(cs.backgroundColor);
        if (!fg || !bg) return 0;
        const l1 = lum(fg);
        const l2 = lum(bg);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      });
      expect(filterRatio, `${theme}+HC active filter contrast >= 4.5`).toBeGreaterThanOrEqual(4.5);
      await page.locator('#btn-close-gallery').click();
    }
    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.setThemePreference('light');
      window.__STUDIO_DEBUG__?.setHighContrast(false);
    });

    // 3. 1024x768 Studio: closed #layers-popover stays display:none and #brush-popover clears 2-row #color-tray-popover
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await page.waitForFunction(
      () => window.innerWidth === 1024 && document.getElementById('app-shell')?.dataset.tier === 'studio'
    );
    await waitForLayoutSettle(page);
    await expect(page.locator('#layers-popover')).toBeHidden();
    await page.locator('#btn-rail-brush-size').click();
    await page.locator('#brush-popover').waitFor({ state: 'visible' });
    const trayOverlap = await page.evaluate(() => {
      const pop = document.getElementById('brush-popover')?.getBoundingClientRect();
      const tray = document.getElementById('color-tray-popover')?.getBoundingClientRect();
      if (!pop || !tray) return 999;
      return Math.round(pop.bottom - tray.top);
    });
    expect(trayOverlap).toBeLessThanOrEqual(0);
    await page.locator('#btn-close-brush-popover').click();

    // 4. Compact 1133x630 & 744x1010 Studio + Coloring + Zoom 2x + Install visible: #btn-clear-trigger has 0 overlap & clicks cleanly
    await page.evaluate(async () => {
      await window.__STUDIO_DEBUG__?.loadColoringPage('animals-puppy');
      window.__STUDIO_DEBUG__?.setTier('studio');
      document.getElementById('btn-desk-zoom')?.click();
      const installBtn = document.getElementById('btn-desk-install');
      if (installBtn) installBtn.hidden = false;
    });
    const cbox = await requireBox(page);
    await dragStroke(
      page,
      cbox.x + cbox.width * 0.4,
      cbox.y + cbox.height * 0.4,
      cbox.x + cbox.width * 0.6,
      cbox.y + cbox.height * 0.55,
      4
    );
    for (const [w, h] of [
      [1133, 630],
      [744, 1010],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await waitForViewportSettle(page, w, h);
      const clearOverlap = await page.evaluate(() => {
        const clear = document.getElementById('btn-clear-trigger')?.getBoundingClientRect();
        const right = document.querySelector<HTMLElement>('.top-group-right')?.getBoundingClientRect();
        const bar = document.getElementById('top-calm-bar');
        if (!clear || !right || !bar) return { overlap: 999, overflow: 999 };
        return {
          overlap: Math.round(clear.right - right.left),
          overflow: Math.max(0, bar.scrollWidth - bar.clientWidth),
        };
      });
      expect(clearOverlap.overlap, `${w}x${h} Clear vs right group`).toBeLessThanOrEqual(0);
      expect(clearOverlap.overflow, `${w}x${h} top bar overflow`).toBeLessThanOrEqual(2);
      await page.locator('#btn-clear-trigger').click();
      await page.locator('#confirm-clear-dialog[open]').waitFor({ state: 'visible' });
      await page.locator('#btn-confirm-clear-no').click();
    }

    // 5. Square 800x800 keeps No Spill, Fit All, and Layers visible in #compact-top-context
    await page.setViewportSize({ width: 800, height: 800 });
    await waitForViewportSettle(page, 800, 800);
    await expect(page.locator('#compact-top-context #btn-stay-inside')).toBeVisible();
    await expect(page.locator('#compact-top-context #btn-phone-zoom')).toBeVisible();
    await expect(page.locator('#compact-top-context #btn-layers')).toBeVisible();

    // 6. Narrow landscape 900x800 Studio Coloring uses Unified Slim Dock with Pattern, Outline, and Lines reachable
    await page.setViewportSize({ width: 900, height: 800 });
    await waitForViewportSettle(page, 900, 800);
    await page.locator('#btn-active-brush').click();
    await expect(page.locator('#brush-picker-grid .tool-btn[data-tool="pattern_brush"]')).toBeVisible();
    await page.locator('#btn-close-brush-popover').click();
    await page.locator('#btn-paper-sheet').click();
    await expect(page.locator('#btn-paper-outline')).toBeVisible();
    await expect(page.locator('#btn-paper-ink-lines')).toBeVisible();
    await page.locator('#btn-close-paper-popover').click();

    // 7. Gap 640x480 phone landscape opens #sticker-studio-drawer without collapsing #studio-canvas height
    await page.setViewportSize({ width: 640, height: 480 });
    await waitForViewportSettle(page, 640, 480);
    await page.locator('#btn-dock-addons').click();
    await page.locator('#btn-mode-stickers').click();
    await page.locator('#sticker-studio-drawer').waitFor({ state: 'visible' });
    const canvasH640 = await page.evaluate(
      () => document.getElementById('studio-canvas')?.getBoundingClientRect().height ?? 0
    );
    expect(canvasH640).toBeGreaterThan(200);
    await page.locator('#btn-close-sticker-studio').click();

    // 8. Left-Handed phone landscape (844x390) anchors #symmetry-popover & #color-tray-popover beside right rail
    await page.setViewportSize({ width: 844, height: 390 });
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setLeftHanded(true));
    await page.waitForFunction(
      () =>
        window.innerWidth === 844 &&
        window.innerHeight === 390 &&
        document.body.classList.contains('left-handed')
    );
    await waitForLayoutSettle(page);
    await page.locator('#btn-dock-mirror').click();
    await page.locator('#symmetry-popover').waitFor({ state: 'visible' });
    const symGap = await page.evaluate(() => {
      const pop = document.getElementById('symmetry-popover')?.getBoundingClientRect();
      const rail = document.getElementById('tool-rail')?.getBoundingClientRect();
      if (!pop || !rail) return { gap: 999, overlap: 999 };
      return { gap: Math.round(rail.left - pop.right), overlap: Math.round(pop.right - rail.left) };
    });
    expect(symGap.overlap, 'LH 844x390 symmetry clears right rail').toBeLessThanOrEqual(0);
    expect(symGap.gap, 'LH 844x390 symmetry anchored near right rail').toBeLessThanOrEqual(24);
    await page.locator('#btn-close-symmetry-popover').click();

    await page.locator('#btn-color-pot').click();
    await page.locator('#color-tray-popover').waitFor({ state: 'visible' });
    const colorGap = await page.evaluate(() => {
      const pop = document.getElementById('color-tray-popover')?.getBoundingClientRect();
      const rail = document.getElementById('tool-rail')?.getBoundingClientRect();
      if (!pop || !rail) return 999;
      return Math.round(pop.right - rail.left);
    });
    expect(colorGap, 'LH 844x390 color tray clears right rail').toBeLessThanOrEqual(0);
    await page.locator('#btn-close-color-tray').click();
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setLeftHanded(false));
  });

  test('BUG-B1/B3/A6: inset dark mid-stroke edges have zero white border buildup, non-inset fills leak zero cream slivers, and phone #btn-layers shows active layer', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Runs S24 Ultra pixel & phone-bar assertions once');

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 412, height: 915 });
    await waitForStudioReady(page);
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await waitForLayoutSettle(page);

    // 1. Bug A6: Phone #btn-layers keeps visible .cta-label (L1/2 <-> L2/2) + dynamic aria-label + under-layer cue
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await waitForLayoutSettle(page);
    const layersBtn = page.locator('#btn-layers');
    const layersLabel = page.locator('#layers-label');
    await expect(layersBtn).toBeVisible();
    await expect(layersLabel).toBeVisible();
    await expect(layersLabel).toHaveText('L1/2');
    await expect(layersBtn).toHaveAttribute('aria-label', 'Paint Layers (Layer 1 of 2)');
    await expect(layersBtn).toHaveAttribute('data-active-layer', '1');

    await page.evaluate(() => window.__STUDIO_DEBUG__?.setActiveLayer(1));
    await expect(layersLabel).toHaveText('L2/2');
    await expect(layersBtn).toHaveAttribute('aria-label', 'Paint Layers (Layer 2 of 2)');
    await expect(layersBtn).toHaveAttribute('data-active-layer', '2');

    await selectToolIfInactive(page, 'bucket');
    await selectSwatch(page, 'mint');
    const canvasBox915 = await requireBox(page);
    const cmdsBeforeMint = (await page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount())) ?? 0;
    await page.mouse.click(
      canvasBox915.x + canvasBox915.width * 0.5,
      canvasBox915.y + canvasBox915.height * 0.5
    );
    await waitForFillSettled(page, cmdsBeforeMint);

    await page.evaluate(() => window.__STUDIO_DEBUG__?.setActiveLayer(0));
    await expect(layersLabel).toHaveText('L1/2');
    await expect(layersBtn).toHaveAttribute('data-layer-under', 'true');
    const phoneReport = await auditViewportGeometry(page, 's24-ultra-create-layers', {
      state: 'create-layers-phone',
      stateKind: 'clean',
    });
    expect(phoneReport.docOverflowPx).toBe(0);
    expect(phoneReport.gapViolations).toEqual([]);
    expect(phoneReport.smallHitboxes).toEqual([]);

    // 2. Bug B1: Mid-stroke partial dirty-rect vs post-pointerup full-repaint across all 4 inset edges
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('play'));
    await page.evaluate(() => window.__STUDIO_DEBUG__?.clearCanvasConfirmed());
    await selectToolIfInactive(page, 'bucket');
    await selectSwatch(page, 'cobalt');
    const cmdsBeforeCobalt =
      (await page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount())) ?? 0;
    await page.mouse.click(
      canvasBox915.x + canvasBox915.width * 0.5,
      canvasBox915.y + canvasBox915.height * 0.5
    );
    await waitForFillSettled(page, cmdsBeforeCobalt);

    await selectToolIfInactive(page, 'crayon');
    await selectSwatch(page, 'cobalt');
    const sheetRect = await requireSheetRect(page);

    const edgePaths: Array<{ name: string; pts: Array<[number, number]> }> = [
      {
        name: 'top',
        pts: Array.from({ length: 10 }, (_, k) => [
          sheetRect.left + sheetRect.width * (0.15 + 0.07 * k),
          sheetRect.top + 8,
        ]),
      },
      {
        name: 'bottom',
        pts: Array.from({ length: 10 }, (_, k) => [
          sheetRect.left + sheetRect.width * (0.15 + 0.07 * k),
          sheetRect.top + sheetRect.height - 8,
        ]),
      },
      {
        name: 'left',
        pts: Array.from({ length: 10 }, (_, k) => [
          sheetRect.left + 8,
          sheetRect.top + sheetRect.height * (0.15 + 0.07 * k),
        ]),
      },
      {
        name: 'right',
        pts: Array.from({ length: 10 }, (_, k) => [
          sheetRect.left + sheetRect.width - 8,
          sheetRect.top + sheetRect.height * (0.15 + 0.07 * k),
        ]),
      },
    ];

    for (const edge of edgePaths) {
      await page.mouse.move(edge.pts[0][0], edge.pts[0][1]);
      await page.mouse.down();
      for (let i = 1; i < edge.pts.length; i++) {
        await page.mouse.move(edge.pts[i][0], edge.pts[i][1], { steps: 2 });
      }
      await waitForLayoutSettle(page);

      const midSample = await page.evaluate(() => {
        const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
        if (!c) return null;
        const r = c.getBoundingClientRect();
        const sr = window.__STUDIO_DEBUG__?.getSheetClientRect?.();
        if (!sr || r.width <= 0 || r.height <= 0) return null;
        const sx = c.width / r.width;
        const sy = c.height / r.height;
        const x0 = Math.max(0, Math.floor((sr.left - r.left) * sx) - 4);
        const y0 = Math.max(0, Math.floor((sr.top - r.top) * sy) - 4);
        const x1 = Math.min(c.width, Math.ceil((sr.left + sr.width - r.left) * sx) + 4);
        const y1 = Math.min(c.height, Math.ceil((sr.top + sr.height - r.top) * sy) + 4);
        const tmp = document.createElement('canvas');
        tmp.width = c.width;
        tmp.height = c.height;
        const tctx = tmp.getContext('2d', { willReadFrequently: true });
        if (!tctx) return null;
        tctx.drawImage(c, 0, 0);
        const readRow = (y: number) =>
          Array.from(tctx.getImageData(x0, Math.max(0, Math.min(c.height - 1, y)), x1 - x0, 1).data);
        const readCol = (x: number) =>
          Array.from(tctx.getImageData(Math.max(0, Math.min(c.width - 1, x)), y0, 1, y1 - y0).data);
        return {
          w: c.width,
          h: c.height,
          x0,
          y0,
          x1,
          y1,
          top: readRow(y0 + 4),
          bottom: readRow(y1 - 5),
          left: readCol(x0 + 4),
          right: readCol(x1 - 5),
        };
      });

      await page.mouse.up();
      await waitForLayoutSettle(page);

      const postDiff = await page.evaluate((mid) => {
        if (!mid) return { maxDelta: 999, brightWhitePx: 999 };
        const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
        if (!c) return { maxDelta: 999, brightWhitePx: 999 };
        const tmp = document.createElement('canvas');
        tmp.width = c.width;
        tmp.height = c.height;
        const tctx = tmp.getContext('2d', { willReadFrequently: true });
        if (!tctx) return { maxDelta: 999, brightWhitePx: 999 };
        tctx.drawImage(c, 0, 0);
        const strips: Array<[number[], Uint8ClampedArray]> = [
          [
            mid.top,
            tctx.getImageData(mid.x0, Math.max(0, Math.min(c.height - 1, mid.y0 + 4)), mid.x1 - mid.x0, 1)
              .data,
          ],
          [
            mid.bottom,
            tctx.getImageData(mid.x0, Math.max(0, Math.min(c.height - 1, mid.y1 - 5)), mid.x1 - mid.x0, 1)
              .data,
          ],
          [
            mid.left,
            tctx.getImageData(Math.max(0, Math.min(c.width - 1, mid.x0 + 4)), mid.y0, 1, mid.y1 - mid.y0)
              .data,
          ],
          [
            mid.right,
            tctx.getImageData(Math.max(0, Math.min(c.width - 1, mid.x1 - 5)), mid.y0, 1, mid.y1 - mid.y0)
              .data,
          ],
        ];
        let maxDelta = 0;
        let brightWhitePx = 0;
        for (const [before, after] of strips) {
          for (let i = 0; i < before.length; i += 4) {
            for (let ch = 0; ch < 3; ch++) {
              maxDelta = Math.max(maxDelta, Math.abs((before[i + ch] ?? 0) - (after[i + ch] ?? 0)));
            }
            if ((before[i] ?? 0) > 220 && (before[i + 1] ?? 0) > 220 && (before[i + 2] ?? 0) > 210) {
              brightWhitePx += 1;
            }
          }
        }
        return { maxDelta, brightWhitePx };
      }, midSample);

      expect(postDiff.brightWhitePx, `B1 ${edge.name} mid-stroke bright white px`).toBe(0);
      expect(postDiff.maxDelta, `B1 ${edge.name} mid-stroke vs pointerup maxDelta`).toBeLessThanOrEqual(8);
    }

    // 3. Bug B3: Non-inset dark cobalt fills on 412x860 & 412x783 have 0 unpainted cream-white edge slivers
    for (const vp of [
      { width: 412, height: 860 },
      { width: 412, height: 783 },
    ]) {
      await page.setViewportSize(vp);
      await waitForLayoutSettle(page);
      await page.evaluate(() => window.__STUDIO_DEBUG__?.clearCanvasConfirmed());
      await selectToolIfInactive(page, 'bucket');
      await selectSwatch(page, 'cobalt');
      const box = await requireBox(page);
      const cmdsBeforeSliverFill =
        (await page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount())) ?? 0;
      await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
      await waitForFillSettled(page, cmdsBeforeSliverFill);

      const sliverInfo = await page.evaluate(() => {
        const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
        if (!c) return { inset: 'unknown', whiteEdgePx: 999 };
        const tmp = document.createElement('canvas');
        tmp.width = c.width;
        tmp.height = c.height;
        const tctx = tmp.getContext('2d', { willReadFrequently: true });
        if (!tctx) return { inset: c.dataset.sheetInset ?? '', whiteEdgePx: 999 };
        tctx.drawImage(c, 0, 0);
        const checkStrip = (d: Uint8ClampedArray) => {
          let count = 0;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i] > 220 && d[i + 1] > 215 && d[i + 2] > 200) count += 1;
          }
          return count;
        };
        const whiteEdgePx =
          checkStrip(tctx.getImageData(0, 0, Math.min(4, c.width), c.height).data) +
          checkStrip(tctx.getImageData(Math.max(0, c.width - 4), 0, Math.min(4, c.width), c.height).data) +
          checkStrip(tctx.getImageData(0, 0, c.width, Math.min(4, c.height)).data) +
          checkStrip(tctx.getImageData(0, Math.max(0, c.height - 4), c.width, Math.min(4, c.height)).data);
        return { inset: c.dataset.sheetInset ?? '', whiteEdgePx };
      });

      expect(sliverInfo.inset, `${vp.width}x${vp.height} non-inset`).toBe('false');
      expect(sliverInfo.whiteEdgePx, `${vp.width}x${vp.height} cream white edge slivers`).toBe(0);
    }
  });

  test('iOS standalone WebApp preserves 0px bottom cutoff across iPad 9th Gen, iPad mini, iPhone, and Windowed Mode', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'ipad-landscape', 'Runs once on ipad-landscape');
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
    await bootWithFonts(page);

    for (const vp of [
      { width: 810, height: 1050, label: 'ipad-9th-portrait' },
      { width: 1080, height: 780, label: 'ipad-9th-landscape' },
      { width: 744, height: 1109, label: 'ipad-mini-portrait' },
      { width: 390, height: 785, label: 'iphone-13-pro-standalone' },
      { width: 720, height: 640, label: 'ipados-windowed-mode' },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await waitForViewportSettle(page, vp.width, vp.height);
      const m = await page.evaluate(() => {
        const visBottom = (el: Element | null) => {
          if (!el) return -1;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') return -1;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 ? r.bottom : -1;
        };
        const swatches = Array.from(document.querySelectorAll('.swatch-btn'))
          .map(visBottom)
          .filter((b) => b >= 0);
        const guard = document.getElementById('ios-top-edge-guard');
        return {
          scrollH: document.documentElement.scrollHeight,
          scrollY: window.scrollY,
          iosFlag: document.documentElement.dataset.iosStandalone ?? '',
          appH: getComputedStyle(document.documentElement).getPropertyValue('--app-height').trim(),
          shellB: visBottom(document.getElementById('app-shell')),
          topBarT: document.getElementById('top-calm-bar')?.getBoundingClientRect().top ?? 0,
          guardDisp: guard ? getComputedStyle(guard).display : 'none',
          guardB: guard?.getBoundingClientRect().bottom ?? 0,
          railB: visBottom(document.getElementById('tool-rail')),
          trayB: visBottom(document.getElementById('color-tray-popover')),
          swatchB: swatches.length > 0 ? Math.max(...swatches) : -1,
        };
      });
      expect(m.iosFlag, `${vp.label} flag`).toBe('true');
      expect(m.appH, `${vp.label} --app-height`).toBe(`${vp.height}px`);
      expect(m.scrollY, `${vp.label} scrollY`).toBe(0);
      expect(m.scrollH, `${vp.label} scrollH`).toBeLessThanOrEqual(vp.height + 1);
      expect(m.shellB, `${vp.label} shell bottom`).toBeLessThanOrEqual(vp.height + 0.5);
      expect(m.guardDisp, `${vp.label} top guard`).toBe('block');
      expect(m.guardB, `${vp.label} guard clears top`).toBeLessThanOrEqual(m.topBarT - 5);
      expect(m.topBarT, `${vp.label} top bar top`).toBeGreaterThanOrEqual(0);
      expect(m.railB, `${vp.label} tool rail bottom`).toBeLessThanOrEqual(vp.height + 0.5);
      if (m.trayB >= 0) expect(m.trayB, `${vp.label} color tray bottom`).toBeLessThanOrEqual(vp.height + 0.5);
      if (m.swatchB >= 0) expect(m.swatchB, `${vp.label} swatch bottom`).toBeLessThanOrEqual(vp.height + 0.5);

      await page.evaluate(() => window.__STUDIO_DEBUG__?.openGallery());
      await page.locator('#gallery-dialog[open]').waitFor({ state: 'visible' });
      const g = await page.evaluate(() => {
        const cr = document.querySelector('#gallery-dialog .gallery-dialog-card')?.getBoundingClientRect();
        const br = document.getElementById('btn-close-gallery')?.getBoundingClientRect();
        return { ct: cr?.top ?? -1, cb: cr?.bottom ?? 9999, bt: br?.top ?? -1, bb: br?.bottom ?? 9999 };
      });
      expect(g.ct, `${vp.label} gallery top`).toBeGreaterThanOrEqual(0);
      expect(g.cb, `${vp.label} gallery bottom`).toBeLessThanOrEqual(vp.height + 0.5);
      expect(g.bt, `${vp.label} gallery close top`).toBeGreaterThanOrEqual(0);
      expect(g.bb, `${vp.label} gallery close bottom`).toBeLessThanOrEqual(vp.height + 0.5);
      await page.locator('#btn-close-gallery').click();
    }
  });
});
