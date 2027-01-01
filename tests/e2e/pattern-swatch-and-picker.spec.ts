import { expect, test } from '@playwright/test';
import {
  dragStroke,
  selectSwatch,
  selectToolIfInactive,
  waitForLayoutSettle,
  waitForStudioReady,
} from './helpers/studio-e2e-helpers';

test.describe('Tool-Owned Fixed-Height Paged Inline Patterns & Pure Pattern Maker', () => {
  test('keeps Color Tray pure, removes legacy triggers, and gates fixed 2-row paged picker by tier & tool', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await waitForStudioReady(page);

    // Pure Color Bar & single pattern creation path (no #btn-pattern-swatch or #btn-tablet-pattern)
    await expect(page.locator('#pattern-swatch-slot')).toHaveCount(0);
    await expect(page.locator('#btn-pattern-swatch')).toHaveCount(0);
    await expect(page.locator('#pattern-picker-popover')).toHaveCount(0);
    await expect(page.locator('#btn-tablet-pattern')).toHaveCount(0);

    // Play tier: Fill has no inline pattern picker or badge
    await expect(page.locator('#app-shell')).toHaveAttribute('data-tier', 'play');
    await selectToolIfInactive(page, 'bucket');
    await page.locator('#tool-rail .tool-btn[data-tool="bucket"]').click();
    await expect(page.locator('#brush-popover')).toBeHidden();
    await expect(page.locator('#tool-rail .tool-btn[data-tool="bucket"]')).not.toHaveAttribute(
      'data-pattern-armed',
      'true'
    );

    // Create/Studio tier: Color Tray stays pure across Brights, Softs, and Mix
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await waitForLayoutSettle(page);
    await page.locator('[data-palette-tab="softs"]').click();
    await expect(page.locator('#btn-pattern-swatch')).toHaveCount(0);

    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await waitForLayoutSettle(page);
    await page.locator('[data-palette-tab="mix"]').click();
    await expect(page.locator('#tier-color-controls')).toBeVisible();
    await expect(page.locator('#btn-pattern-swatch')).toHaveCount(0);
    await page.locator('[data-palette-tab="brights"]').click();

    // Crayon: #brush-popover hides #brush-pattern-picker
    await selectToolIfInactive(page, 'crayon');
    await page.locator('#btn-rail-brush-size').click();
    await expect(page.locator('#brush-popover')).toBeVisible();
    await expect(page.locator('#brush-pattern-picker')).toBeHidden();
    await page.locator('#btn-close-brush-popover').click();

    // Pattern Brush rail button always shows live badge in Create/Studio
    const patRailBtn = page.locator('#tool-rail .tool-btn[data-tool="pattern_brush"]');
    await expect(patRailBtn).toHaveAttribute('data-pattern-armed', 'true');
    await expect(patRailBtn.locator('> .tool-pattern-badge')).toBeVisible();

    // 1st click selects pattern_brush cleanly; 2nd click opens fixed 2-row paged #brush-popover (8 cards/page)
    await patRailBtn.click();
    await expect(patRailBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#brush-popover')).toBeHidden();

    await patRailBtn.click();
    await expect(page.locator('#brush-popover')).toBeVisible();
    await expect(page.locator('#brush-pattern-picker')).toBeVisible();
    await expect(page.locator('#brush-pattern-title')).toHaveText('Pattern · Polka Dots');
    await expect(page.locator('#brush-pattern-grid [data-pattern-id="solid"]')).toHaveCount(0);
    await expect(page.locator('#brush-pattern-grid #btn-brush-pattern-maker')).toBeVisible();
    await expect(page.locator('#brush-pattern-grid .brush-pattern-card')).toHaveCount(8);
    await expect(page.locator('#brush-pattern-pager')).toBeVisible();
    await expect(page.locator('#brush-pattern-page-indicator')).toHaveText('1 / 2');

    // Measure grid & popover height on Page 1, flip to Page 2 (partial 5 cards), verify zero height jump
    const page1Rect = await page.evaluate(() => ({
      popH: Math.round(document.getElementById('brush-popover')?.getBoundingClientRect().height ?? 0),
      gridH: Math.round(document.getElementById('brush-pattern-grid')?.getBoundingClientRect().height ?? 0),
    }));
    await page.locator('#btn-pattern-page-next').click();
    await expect(page.locator('#brush-pattern-page-indicator')).toHaveText('2 / 2');
    await expect(page.locator('#brush-pattern-grid .brush-pattern-card')).toHaveCount(5);

    const page2Rect = await page.evaluate(() => ({
      popH: Math.round(document.getElementById('brush-popover')?.getBoundingClientRect().height ?? 0),
      gridH: Math.round(document.getElementById('brush-pattern-grid')?.getBoundingClientRect().height ?? 0),
    }));
    expect(Math.abs(page2Rect.gridH - page1Rect.gridH)).toBeLessThanOrEqual(2);
    expect(Math.abs(page2Rect.popH - page1Rect.popH)).toBeLessThanOrEqual(2);

    // Pick Page 2 pattern -> close -> reopen -> defaults directly to Page 2!
    await page.locator('#brush-pattern-grid [data-pattern-id="pat-confetti"]').click();
    await expect(page.locator('#brush-pattern-title')).toHaveText('Pattern · Party Confetti');
    await page.locator('#btn-close-brush-popover').click();
    await patRailBtn.click();
    await expect(page.locator('#brush-pattern-page-indicator')).toHaveText('2 / 2');
    await expect(page.locator('#brush-pattern-grid [data-pattern-id="pat-confetti"]')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  test('pure Pattern Maker (background tint, undo, disabled blank commit) scales cleanly across pages & reload', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await waitForLayoutSettle(page);

    // Start from Marker -> Pattern Brush -> '+' opens pure Pattern Maker (no #pattern-starter-row)
    await selectToolIfInactive(page, 'marker');
    const patRailBtn = page.locator('#tool-rail .tool-btn[data-tool="pattern_brush"]');
    await patRailBtn.click();
    await patRailBtn.click();
    await expect(page.locator('#brush-popover')).toBeVisible();
    await expect(page.locator('#brush-pattern-page-indicator')).toHaveText('1 / 2');
    await expect(page.locator('#btn-pattern-page-prev')).toBeDisabled();
    await expect(page.locator('#btn-pattern-page-next')).toBeEnabled();
    await expect(page.locator('#btn-brush-pattern-maker')).toBeVisible();
    await page.locator('#btn-brush-pattern-maker').click();
    await page.locator('#pattern-studio-dialog[open]').waitFor({ state: 'visible' });

    await expect(page.locator('#pattern-starter-row')).toHaveCount(0);
    await expect(page.locator('#pattern-bg-row')).toBeVisible();
    await expect(page.locator('#btn-pattern-commit')).toBeDisabled();
    await expect(page.locator('#btn-pattern-undo')).toBeDisabled();

    // Draw stroke -> Undo returns to blank disabled state; pick Sky tint + draw -> commit enabled!
    const drawBox = await page.locator('#pattern-draw-canvas').boundingBox();
    expect(drawBox).not.toBeNull();
    if (!drawBox) return;
    await dragStroke(
      page,
      drawBox.x + 24,
      drawBox.y + 24,
      drawBox.x + drawBox.width - 24,
      drawBox.y + drawBox.height - 24,
      6
    );
    await expect(page.locator('#btn-pattern-undo')).toBeEnabled();
    await expect(page.locator('#btn-pattern-commit')).toBeEnabled();
    await page.locator('#btn-pattern-undo').click();
    await expect(page.locator('#btn-pattern-undo')).toBeDisabled();
    await expect(page.locator('#btn-pattern-commit')).toBeDisabled();

    await page.locator('[data-pattern-bg="sky"]').click();
    await dragStroke(
      page,
      drawBox.x + 30,
      drawBox.y + 30,
      drawBox.x + drawBox.width - 30,
      drawBox.y + drawBox.height - 30,
      6
    );
    await page.locator('#btn-pattern-commit').click();
    await expect(page.locator('#pattern-studio-dialog')).not.toHaveAttribute('open');
    await expect(patRailBtn).toHaveAttribute('aria-pressed', 'true');

    // Reopen picker: custom pattern sits right after '+' on Page 1; height stays locked
    await patRailBtn.click();
    await expect(page.locator('#brush-pattern-page-indicator')).toHaveText('1 / 2');
    const customCard = page.locator('#brush-pattern-grid [data-pattern-custom="true"]').first();
    await expect(customCard).toHaveAttribute('aria-pressed', 'true');

    // Add 2 more custom patterns to verify multi-page scaling (>16 total items) without dialog growth
    const heightBeforeCustomSpam = await page.evaluate(
      () => document.getElementById('brush-popover')?.getBoundingClientRect().height ?? 0
    );
    for (const tint of ['mint', 'blush'] as const) {
      if (!(await page.locator('#btn-brush-pattern-maker').isVisible())) {
        await patRailBtn.click();
      }
      await page.locator('#btn-brush-pattern-maker').click();
      await page.locator('#pattern-studio-dialog[open]').waitFor({ state: 'visible' });
      await page.locator(`[data-pattern-bg="${tint}"]`).click();
      await page.locator('#btn-pattern-commit').click();
      await expect(page.locator('#pattern-studio-dialog')).not.toHaveAttribute('open');
    }
    await patRailBtn.click();
    await expect(page.locator('#brush-pattern-page-indicator')).toHaveText('1 / 2');
    const heightAfterCustomSpam = await page.evaluate(
      () => document.getElementById('brush-popover')?.getBoundingClientRect().height ?? 0
    );
    expect(Math.abs(heightAfterCustomSpam - heightBeforeCustomSpam)).toBeLessThanOrEqual(2);
    await page.locator('#btn-close-brush-popover').click();

    // Selecting a solid color swatch clears activePatternId and returns to previousDrawingTool (Marker)
    await selectSwatch(page, 'vermilion');
    await expect(page.locator('#tool-rail .tool-btn[data-tool="marker"]')).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // Fill (bucket): Solid + '+' + custom patterns paged; Solid chip disarms badge; Solid swatch keeps Fill active
    const fillRailBtn = page.locator('#tool-rail .tool-btn[data-tool="bucket"]');
    await fillRailBtn.click();
    await fillRailBtn.click();
    await expect(page.locator('#brush-pattern-title')).toHaveText('Fill · Solid Color');
    await expect(page.locator('#brush-pattern-grid [data-pattern-id="solid"]')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await page.locator('#brush-pattern-grid [data-pattern-custom="true"]').first().click();
    await expect(fillRailBtn).toHaveAttribute('data-pattern-armed', 'true');
    await expect(fillRailBtn).toHaveClass(/pattern-active/);
    await page.locator('#brush-pattern-grid [data-pattern-id="solid"]').click();
    await expect(fillRailBtn).not.toHaveAttribute('data-pattern-armed', 'true');
    await page.locator('#btn-close-brush-popover').click();

    // Custom patterns survive page reload
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await waitForLayoutSettle(page);
    await page.locator('#tool-rail .tool-btn[data-tool="pattern_brush"]').click();
    await page.locator('#tool-rail .tool-btn[data-tool="pattern_brush"]').click();
    await expect(page.locator('#brush-pattern-grid [data-pattern-custom="true"]')).toHaveCount(3);
    await page.locator('#btn-close-brush-popover').click();
  });

  test('shows live badge on #btn-active-brush and enforces fixed-height 0px overflow across 7 viewports & left-handed', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'ipad-landscape', 'Runs viewport matrix once on ipad-landscape');

    await waitForStudioReady(page);
    const viewports = [
      { name: '320x568', width: 320, height: 568, phone: true, compact: false, cols: 4 },
      { name: '412x915', width: 412, height: 915, phone: true, compact: false, cols: 4 },
      { name: '844x390', width: 844, height: 390, phone: true, compact: false, cols: 6 },
      { name: '744x1133', width: 744, height: 1133, phone: false, compact: true, cols: 4 },
      { name: '1133x744', width: 1133, height: 744, phone: false, compact: true, cols: 4 },
      { name: '1024x768', width: 1024, height: 768, phone: false, compact: false, cols: 4 },
      { name: '1280x800', width: 1280, height: 800, phone: false, compact: false, cols: 4 },
    ] as const;

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
      await waitForLayoutSettle(page);

      for (const leftHanded of [false, true]) {
        await page.evaluate((lh) => {
          document.body.classList.toggle('left-handed', lh);
        }, leftHanded);
        await waitForLayoutSettle(page);

        if (vp.phone || vp.compact) {
          await page.locator('#btn-active-brush').click();
          await expect(page.locator('#brush-popover')).toBeVisible();
          await page.locator('#brush-picker-grid .tool-btn[data-tool="pattern_brush"]').click();
          await expect(page.locator('#btn-active-brush')).toHaveAttribute('data-pattern-armed', 'true');
          await expect(page.locator('#btn-active-brush > .tool-pattern-badge')).toBeVisible();
        } else {
          const patBtn = page.locator('#tool-rail .tool-btn[data-tool="pattern_brush"]');
          await patBtn.click();
          await patBtn.click();
        }

        await expect(page.locator('#brush-popover')).toBeVisible();
        await expect(page.locator('#brush-pattern-picker')).toBeVisible();
        await expect(page.locator('#brush-pattern-grid .brush-pattern-card')).toHaveCount(vp.cols * 2);
        await expect(page.locator('#brush-pattern-pager')).toBeVisible();

        const check = await page.evaluate(() => {
          const pop = document.getElementById('brush-popover');
          const grid = document.getElementById('brush-pattern-grid');
          const rail = document.getElementById('tool-rail');
          const closeBtn = document.getElementById('btn-close-brush-popover');
          const pr = pop?.getBoundingClientRect();
          const rr = rail?.getBoundingClientRect();
          const cr = closeBtn?.getBoundingClientRect();
          const openPopovers = Array.from(document.querySelectorAll<HTMLElement>('.desk-popover')).filter(
            (p) => !p.hidden && p.id !== 'color-tray-popover' && p.id !== 'desk-menu-popover'
          ).length;
          const railOverlap =
            pr && rr && rr.width > 0 && rr.height > 0
              ? Math.max(0, Math.min(pr.right, rr.right) - Math.max(pr.left, rr.left)) *
                Math.max(0, Math.min(pr.bottom, rr.bottom) - Math.max(pr.top, rr.top))
              : 0;
          const cards = Array.from(document.querySelectorAll<HTMLElement>('.brush-pattern-card'));
          const cardOverlap = cards.some((a, i) => {
            const ar = a.getBoundingClientRect();
            return cards.slice(i + 1).some((b) => {
              const br = b.getBoundingClientRect();
              return (
                Math.min(ar.right, br.right) - Math.max(ar.left, br.left) > 1 &&
                Math.min(ar.bottom, br.bottom) - Math.max(ar.top, br.top) > 1
              );
            });
          });
          return {
            openPopovers,
            docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            popOverflow: pop ? pop.scrollWidth - pop.clientWidth : 999,
            popVScroll: pop ? pop.scrollHeight - pop.clientHeight : 999,
            gridOverflow: grid ? grid.scrollWidth - grid.clientWidth : 999,
            railOverlap: Math.round(railOverlap),
            cardOverlap,
            closeClipped: cr && pr ? cr.bottom > pr.bottom + 1 || cr.right > pr.right + 1 : true,
            oob: pr
              ? pr.left < -1 ||
                pr.right > window.innerWidth + 1 ||
                pr.top < -1 ||
                pr.bottom > window.innerHeight + 1
              : true,
          };
        });

        expect(check.openPopovers, `${vp.name} lh=${leftHanded} openPopovers`).toBeLessThanOrEqual(1);
        expect(check.docOverflow, `${vp.name} lh=${leftHanded} docOverflow`).toBeLessThanOrEqual(0);
        expect(check.popOverflow, `${vp.name} lh=${leftHanded} popOverflow`).toBeLessThanOrEqual(2);
        expect(check.popVScroll, `${vp.name} lh=${leftHanded} popVScroll`).toBeLessThanOrEqual(2);
        expect(check.gridOverflow, `${vp.name} lh=${leftHanded} gridOverflow`).toBeLessThanOrEqual(2);
        expect(check.railOverlap, `${vp.name} lh=${leftHanded} railOverlap`).toBe(0);
        expect(check.cardOverlap, `${vp.name} lh=${leftHanded} cardOverlap`).toBe(false);
        expect(check.closeClipped, `${vp.name} lh=${leftHanded} closeClipped`).toBe(false);
        expect(check.oob, `${vp.name} lh=${leftHanded} pop oob`).toBe(false);

        await page.locator('#btn-close-brush-popover').click();
        await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('play'));
        if (vp.phone) {
          await expect(page.locator('#btn-active-brush')).not.toHaveAttribute('data-pattern-armed', 'true');
        }
        await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
      }
    }
  });

  test('prevents sticky Fill highlight across tool switches, Shapes, color swatch sync, and fresh sheets', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 412, height: 915 });
    await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await waitForLayoutSettle(page);

    // 1. Selecting Pattern Brush on phone then switching to Crayon:
    // Fill must NOT show .pattern-active or data-pattern-armed, and only 1 grid tool is active
    await selectToolIfInactive(page, 'pattern_brush');
    await page.locator('#btn-active-brush').click();
    await expect(page.locator('#brush-pattern-picker')).toBeVisible();
    await page.locator('#brush-picker-grid .tool-btn[data-tool="crayon"]').click();
    await expect(page.locator('#btn-active-brush')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#btn-active-brush').click();

    const gridBucket = page.locator('#brush-picker-grid .tool-btn[data-tool="bucket"]');
    await expect(gridBucket).not.toHaveClass(/pattern-active/);
    await expect(gridBucket).not.toHaveClass(/active/);
    await expect(gridBucket).not.toHaveAttribute('data-pattern-armed', 'true');
    await expect(page.locator('#brush-picker-grid .tool-btn.active')).toHaveCount(1);

    // 2. Arming Fill with a pattern clears solid color swatch .active, and switching to Crayon drops Fill pattern state
    await gridBucket.click();
    await page.locator('#btn-active-brush').click();
    await page.locator('#brush-pattern-grid [data-pattern-id="pat-stars"]').click();
    await expect(gridBucket).toHaveClass(/pattern-active/);
    await expect(gridBucket).toHaveAttribute('data-pattern-armed', 'true');
    await page.locator('#btn-close-brush-popover').click();

    await selectSwatch(page, 'vermilion');
    await page.locator('#btn-color-pot').click();
    await expect(page.locator('#crayon-rack [data-swatch-id="vermilion"]')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await page.locator('#btn-close-color-tray').click();
    await page.locator('#btn-active-brush').click();
    await expect(gridBucket).toHaveClass(/active/);
    await expect(gridBucket).not.toHaveClass(/pattern-active/);
    await page.locator('#brush-pattern-grid [data-pattern-id="pat-stars"]').click();
    await page.locator('#brush-picker-grid .tool-btn[data-tool="crayon"]').click();
    await expect(page.locator('#brush-popover')).toBeHidden();
    await page.locator('#btn-active-brush').click();
    await expect(gridBucket).not.toHaveClass(/pattern-active/);
    await expect(gridBucket).not.toHaveAttribute('data-pattern-armed', 'true');

    // Re-entering Fill after switching away starts clean in Solid Color
    await gridBucket.click();
    await page.locator('#btn-active-brush').click();
    await expect(page.locator('#brush-pattern-title')).toHaveText('Fill · Solid Color');
    await page.locator('#brush-pattern-grid [data-pattern-id="pat-polka"]').click();
    await page.locator('#btn-close-brush-popover').click();

    // 3. + New Blank sheet clears Pattern Fill and starts cleanly
    await page.locator('#btn-quick-new-sheet').click();
    await page.locator('[data-sheet-choice="blank"]').click();
    await page.locator('#btn-active-brush').click();
    await expect(gridBucket).not.toHaveClass(/pattern-active/);
    await page.locator('#btn-close-brush-popover').click();

    // 4. Desktop wide-rail: arming Fill pattern then arming Shapes drops Fill .pattern-active cleanly
    await page.setViewportSize({ width: 1280, height: 800 });
    await waitForLayoutSettle(page);
    const railBucket = page.locator('#tool-rail .tool-btn[data-tool="bucket"]');
    await railBucket.click();
    if (!(await page.locator('#brush-pattern-picker').isVisible())) {
      await railBucket.click();
    }
    await page.locator('#brush-pattern-grid [data-pattern-id="pat-stars"]').click();
    await expect(railBucket).toHaveClass(/pattern-active/);
    await expect(page.locator('#crayon-rack .swatch-btn.active')).toHaveCount(0);
    await page.locator('#btn-tablet-shapes').click();
    await page.locator('#shapes-popover [data-shape-stamp="star"]').first().click();
    await expect(railBucket).not.toHaveClass(/pattern-active/);
    await expect(railBucket).not.toHaveClass(/active/);
  });

  test('3-page pagination bounds, Page 3 reopen & Page 1 new-pattern jump, phone 8<->12 rotation, brick/half_drop Pattern Brush undo, and Maker canvas zeroing', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await waitForLayoutSettle(page);

    const patRailBtn = page.locator('#tool-rail .tool-btn[data-tool="pattern_brush"]');
    await patRailBtn.click();

    // Helper: create a custom pattern with a chosen tiling & tint, verifying close() zeroes both Maker canvases
    const createCustomPattern = async (
      tiling: 'grid' | 'brick' | 'half_drop' | 'kaleidoscope',
      tint: 'cream' | 'sky' | 'mint' | 'blush' | 'sun' | 'night',
      strokeOffset = 0
    ) => {
      if (!(await page.locator('#btn-brush-pattern-maker').isVisible())) {
        await patRailBtn.click();
        if (!(await page.locator('#brush-popover').isVisible())) await patRailBtn.click();
      }
      await page.locator('#btn-brush-pattern-maker').click();
      await page.locator('#pattern-studio-dialog[open]').waitFor({ state: 'visible' });
      await page.locator(`[data-pattern-tiling="${tiling}"]`).click();
      await page.locator(`[data-pattern-bg="${tint}"]`).click();
      const box = await page.locator('#pattern-draw-canvas').boundingBox();
      if (!box) throw new Error('Missing #pattern-draw-canvas');
      await dragStroke(
        page,
        box.x + 20 + strokeOffset,
        box.y + 20,
        box.x + box.width - 20,
        box.y + box.height - 20 - strokeOffset,
        6
      );
      await page.locator('#btn-pattern-commit').click();
      await expect(page.locator('#pattern-studio-dialog')).not.toHaveAttribute('open');
      const zeroed = await page.evaluate(() => {
        const d = document.getElementById('pattern-draw-canvas') as HTMLCanvasElement | null;
        const t = document.getElementById('pattern-tiled-preview') as HTMLCanvasElement | null;
        return Boolean(d && t && d.width === 0 && d.height === 0 && t.width === 0 && t.height === 0);
      });
      expect(zeroed).toBe(true);
    };

    // 1. Paint with custom brick & half_drop Pattern Brush strokes and verify exact Undo parity
    const sheetRect = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
    expect(sheetRect).not.toBeNull();
    if (!sheetRect) return;
    const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

    for (const [tiling, tint, offset] of [
      ['brick', 'sky', 0],
      ['half_drop', 'mint', 12],
    ] as const) {
      await createCustomPattern(tiling, tint, offset);
      await dragStroke(
        page,
        sheetRect.left + sheetRect.width * 0.28,
        sheetRect.top + sheetRect.height * 0.4,
        sheetRect.left + sheetRect.width * 0.72,
        sheetRect.top + sheetRect.height * 0.56,
        10
      );
      await waitForLayoutSettle(page);
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).not.toBe(
        blankHash
      );
      await page.locator('#btn-undo').click();
      await waitForLayoutSettle(page);
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(blankHash);
    }

    // 2. Add 3 more custom patterns (5 custom + 12 starters + '+' = 18 items -> 3 pages: 1/3..3/3)
    for (const [tint, offset] of [
      ['blush', 24],
      ['sun', 36],
      ['night', 48],
    ] as const) {
      await createCustomPattern('grid', tint, offset);
    }
    await patRailBtn.click();
    await expect(page.locator('#brush-popover')).toBeVisible();
    await expect(page.locator('#brush-pattern-page-indicator')).toHaveText('1 / 3');
    await expect(page.locator('#btn-pattern-page-prev')).toBeDisabled();
    await expect(page.locator('#btn-pattern-page-next')).toBeEnabled();

    await page.locator('#btn-pattern-page-next').click();
    await expect(page.locator('#brush-pattern-page-indicator')).toHaveText('2 / 3');
    await page.locator('#btn-pattern-page-next').click();
    await expect(page.locator('#brush-pattern-page-indicator')).toHaveText('3 / 3');
    await expect(page.locator('#btn-pattern-page-next')).toBeDisabled();
    await expect(page.locator('#btn-pattern-page-prev')).toBeEnabled();

    // 3. Pick Page 3 pattern -> close -> reopen auto-jumps to 3 / 3
    const p3Card = page.locator('#brush-pattern-grid [data-pattern-id]').first();
    const p3Id = (await p3Card.getAttribute('data-pattern-id')) ?? '';
    await p3Card.click();
    await page.locator('#btn-close-brush-popover').click();
    await patRailBtn.click();
    await expect(page.locator('#brush-pattern-page-indicator')).toHaveText('3 / 3');
    await expect(page.locator(`#brush-pattern-grid [data-pattern-id="${p3Id}"]`)).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // 4. Create new pattern (6th custom) -> picker auto-jumps back to 1 / 3 with newest custom selected
    await page.locator('#btn-pattern-page-prev').click();
    await page.locator('#btn-pattern-page-prev').click();
    await createCustomPattern('kaleidoscope', 'cream', 60);
    await patRailBtn.click();
    await expect(page.locator('#brush-pattern-page-indicator')).toHaveText('1 / 3');
    await expect(page.locator('#brush-pattern-grid [data-pattern-custom="true"]').first()).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await page.locator('#btn-close-brush-popover').click();

    // 5. Phone rotation 390x844 <-> 844x390 refreshes 8 <-> 12 pageSize cards
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForLayoutSettle(page);
    await page.locator('#btn-active-brush').click();
    await expect(page.locator('#brush-pattern-grid .brush-pattern-card')).toHaveCount(8);
    await expect(page.locator('#brush-pattern-page-indicator')).toHaveText('1 / 3');

    await page.setViewportSize({ width: 844, height: 390 });
    await waitForLayoutSettle(page);
    await expect(page.locator('#brush-pattern-grid .brush-pattern-card')).toHaveCount(12);
    await expect(page.locator('#brush-pattern-page-indicator')).toHaveText('1 / 2');

    await page.setViewportSize({ width: 390, height: 844 });
    await waitForLayoutSettle(page);
    await expect(page.locator('#brush-pattern-grid .brush-pattern-card')).toHaveCount(8);
    await page.locator('#btn-close-brush-popover').click();
  });
});
