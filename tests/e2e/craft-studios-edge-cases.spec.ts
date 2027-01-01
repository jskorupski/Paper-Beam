import { expect, test } from '@playwright/test';
import { FOLD_WEDGE_SIZE, wedgeToCanvasPoint } from '../../src/core/fold-math';
import {
  dragStroke,
  openBoxControl,
  openCreativeMode,
  waitForLayoutSettle,
  waitForStudioReady,
} from './helpers/studio-e2e-helpers';

test.describe('Craft Studios Edge Cases (Shapes, Stickers & Fold Cutouts)', () => {
  test('Shapes: Trail pointercancel rollback, Spiral Trail twist, sticker deselect & pattern restore, Studio->Play downgrade', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await waitForLayoutSettle(page);

    // 1. Arm Shapes Trail -> dispatch pointerdown/pointermove/pointercancel -> mid-trail pixels roll back cleanly
    await openBoxControl(page, '#btn-shapes');
    await page.locator('#shapes-popover [data-shape-mode="trail"]').click();
    await page.locator('#shapes-popover [data-shape-stamp="star"]').click();
    await expect(page.locator('#shape-active-pill')).toBeVisible();

    const beforeCancel = await page.evaluate(() => ({
      hash: window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '',
      undo: window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0,
    }));
    const cancelProbe = await page.evaluate(() => {
      const canvas = document.getElementById('studio-canvas');
      const rect = window.__STUDIO_DEBUG__?.getSheetClientRect?.();
      if (!canvas || !rect) return null;
      const sx = rect.left + rect.width * 0.3;
      const sy = rect.top + rect.height * 0.5;
      const fire = (type: string, x: number, y: number, buttons: number) =>
        canvas.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: 1,
            pointerType: 'mouse',
            isPrimary: true,
            button: 0,
            buttons,
            clientX: x,
            clientY: y,
          })
        );
      fire('pointerdown', sx, sy, 1);
      for (let i = 1; i <= 4; i++) fire('pointermove', sx + i * 40, sy + i * 10, 1);
      const midHash = window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '';
      fire('pointercancel', sx + 160, sy + 40, 0);
      return {
        midHash,
        afterHash: window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '',
        afterUndo: window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0,
      };
    });
    expect(cancelProbe).not.toBeNull();
    expect(cancelProbe?.midHash).not.toBe(beforeCancel.hash);
    expect(cancelProbe?.afterHash).toBe(beforeCancel.hash);
    expect(cancelProbe?.afterUndo).toBe(beforeCancel.undo);

    // 2. Spiral Trail twist paints mirrored spiral stamps and undoes cleanly
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setSymmetryMode('spiral'));
    await waitForLayoutSettle(page);
    const beforeSpiralHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    const sheetRect = await page.evaluate(() => window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null);
    expect(sheetRect).not.toBeNull();
    if (!sheetRect) return;
    await dragStroke(
      page,
      sheetRect.left + sheetRect.width * 0.58,
      sheetRect.top + sheetRect.height * 0.44,
      sheetRect.left + sheetRect.width * 0.78,
      sheetRect.top + sheetRect.height * 0.48,
      8
    );
    await waitForLayoutSettle(page);
    const spiralHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(spiralHash).not.toBe(beforeSpiralHash);
    await page.locator('#btn-undo').click();
    await waitForLayoutSettle(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setSymmetryMode('none'));
    await waitForLayoutSettle(page);
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(
      beforeCancel.hash
    );
    await page.locator('#btn-shape-pill-disarm').click();
    await expect(page.locator('#shape-active-pill')).toBeHidden();

    // 3. Arming Shapes clears selected sticker & disarm restores Fill .pattern-active without leaking into #brush-picker-grid
    await openCreativeMode(page, '#btn-mode-stickers');
    await page.locator('#sticker-gallery-grid .sticker-card-btn').first().click();
    await page.locator('#btn-close-sticker-studio').click();
    await expect(page.locator('#btn-sticker-delete')).toBeVisible();

    const railBucket = page.locator('#tool-rail .tool-btn[data-tool="bucket"]');
    await railBucket.click();
    if (!(await page.locator('#brush-pattern-picker').isVisible())) await railBucket.click();
    await page.locator('#brush-pattern-grid [data-pattern-id="pat-stars"]').click();
    await page.locator('#btn-close-brush-popover').click();
    await expect(railBucket).toHaveClass(/pattern-active/);

    await openBoxControl(page, '#btn-shapes');
    await page.locator('#shapes-popover [data-shape-stamp="polygon"]').click();
    await expect(page.locator('#btn-sticker-delete')).toBeHidden();
    await expect(railBucket).not.toHaveClass(/pattern-active/);
    await expect(page.locator('#brush-picker-grid .tool-btn[data-tool="bucket"]')).not.toHaveClass(
      /pattern-active/
    );
    await expect(page.locator('#brush-picker-grid .tool-btn[data-tool="bucket"]')).not.toHaveAttribute(
      'data-pattern-armed',
      'true'
    );

    await page.locator('#btn-shape-pill-disarm').click();
    await expect(page.locator('#shape-active-pill')).toBeHidden();
    await expect(railBucket).toHaveClass(/pattern-active/);
    await expect(railBucket).toHaveAttribute('data-pattern-armed', 'true');

    // 4. Studio -> Play downgrade while armed with Studio-only polygon disarms cleanly
    await openBoxControl(page, '#btn-shapes');
    await page.locator('#shapes-popover [data-shape-stamp="polygon"]').click();
    await expect(page.locator('#shape-active-pill')).toBeVisible();
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('play'));
    await waitForLayoutSettle(page);
    await expect(page.locator('#shape-active-pill')).toBeHidden();
  });

  test('Stickers: 40-cap toast, 0.35x rotated handles on tablet & phone, Maker fold/toast/teardown', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await waitForLayoutSettle(page);

    // 1. Rotated & 0.35x scaled sticker handles remain usable on both tablet (1024x768) and phone (390x844)
    for (const vp of [
      { width: 1024, height: 768 },
      { width: 390, height: 844 },
    ] as const) {
      await page.setViewportSize(vp);
      await waitForLayoutSettle(page);
      await page.locator('#btn-quick-new-sheet').click();
      await page.locator('[data-sheet-choice="blank"]').click();
      await waitForLayoutSettle(page);

      await openCreativeMode(page, '#btn-mode-stickers');
      await page.locator('#sticker-gallery-grid .sticker-card-btn').first().click();
      await page.locator('#btn-close-sticker-studio').click();
      await expect(page.locator('#btn-sticker-delete')).toBeVisible();

      const geom = await page.evaluate(() => {
        const dbg = window.__STUDIO_DEBUG__;
        const rect = dbg?.getSheetClientRect?.();
        const dims = dbg?.getDimensions();
        if (!rect || !dims) return null;
        return {
          rect,
          dims,
          scaleX: rect.width / dims.width,
          scaleY: rect.height / dims.height,
          hash: dbg?.getCanvasPixelHash() ?? '',
        };
      });
      expect(geom).not.toBeNull();
      if (!geom) return;
      const toClient = (lx: number, ly: number) => ({
        x: geom.rect.left + lx * geom.scaleX,
        y: geom.rect.top + ly * geom.scaleY,
      });
      const cx = geom.dims.width * 0.5;
      const cy = geom.dims.height * 0.5;

      // Shrink from 1.0x down to ~0.35x via bottom-right corner handle
      const br1 = toClient(cx + 112, cy + 112);
      const brSmall = toClient(cx + 112 * 0.35, cy + 112 * 0.35);
      await dragStroke(page, br1.x, br1.y, brSmall.x, brSmall.y, 8);
      await waitForLayoutSettle(page);
      const scaledHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
      expect(scaledHash).not.toBe(geom.hash);

      // Rotate the 0.35x sticker via its CSS-invariant top stem handle
      const cssScale = 0.35 * Math.max(0.15, geom.scaleX);
      const drawR = Math.max(7, Math.min(18, 7 / Math.max(0.25, cssScale)));
      const stemOffset = Math.max(26, drawR * 2.8);
      const rotStart = toClient(cx, cy - (112 + stemOffset) * 0.35);
      await dragStroke(page, rotStart.x, rotStart.y, rotStart.x + 56, rotStart.y + 32, 8);
      await waitForLayoutSettle(page);
      const rotatedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
      expect(rotatedHash).not.toBe(scaledHash);
      await expect(page.locator('#btn-sticker-delete')).toBeVisible();
    }

    // 2. Sticker Maker: Clear & Stick! visible without scrolling past fold, <24px refusal toast, close() zeroes canvas
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForLayoutSettle(page);
    await openCreativeMode(page, '#btn-mode-stickers');
    await page.locator('#btn-sticker-tab-own').click();
    await expect(page.locator('#sticker-draw-canvas')).toBeVisible();

    const foldMetrics = await page.evaluate(() => {
      const drawer = document.getElementById('sticker-studio-drawer')?.getBoundingClientRect();
      const clearR = document.getElementById('btn-sticker-clear')?.getBoundingClientRect();
      const commitR = document.getElementById('btn-sticker-commit')?.getBoundingClientRect();
      const ownPane = document.getElementById('sticker-own-pane');
      return {
        scrollTop: ownPane?.scrollTop ?? -1,
        clearInView: Boolean(
          drawer &&
            clearR &&
            clearR.width > 0 &&
            clearR.bottom <= drawer.bottom + 2 &&
            clearR.bottom <= window.innerHeight + 2
        ),
        commitInView: Boolean(
          drawer &&
            commitR &&
            commitR.width > 0 &&
            commitR.bottom <= drawer.bottom + 2 &&
            commitR.bottom <= window.innerHeight + 2
        ),
      };
    });
    expect(foldMetrics).toEqual({ scrollTop: 0, clearInView: true, commitInView: true });

    const drawBox = await page.locator('#sticker-draw-canvas').boundingBox();
    expect(drawBox).not.toBeNull();
    if (!drawBox) return;
    await page.mouse.click(drawBox.x + drawBox.width * 0.5, drawBox.y + drawBox.height * 0.5);
    await page.evaluate(() => {
      const cv = document.getElementById('sticker-draw-canvas') as HTMLCanvasElement | null;
      const ctx = cv?.getContext('2d');
      if (!cv || !ctx) return;
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.fillStyle = '#EE3233';
      ctx.fillRect(100, 100, 3, 3); // 9 opaque pixels (< 24px threshold)
    });
    await page.locator('#btn-sticker-commit').click();
    await expect(page.locator('#studio-info-toast')).toBeVisible();
    await expect(page.locator('#studio-info-toast')).toContainText('Draw a little bigger');

    await page.locator('#btn-close-sticker-studio').click();
    const zeroedAfterClose = await page.evaluate(() => {
      const cv = document.getElementById('sticker-draw-canvas') as HTMLCanvasElement | null;
      return cv ? { w: cv.width, h: cv.height } : null;
    });
    expect(zeroedAfterClose).toEqual({ w: 0, h: 0 });

    // 3. 40-sticker sheet cap shows friendly toast on 41st tap without exceeding 40
    await page.locator('#btn-quick-new-sheet').click();
    await page.locator('[data-sheet-choice="blank"]').click();
    await waitForLayoutSettle(page);
    await page.evaluate(() => {
      for (let i = 0; i < 40; i++) window.__STUDIO_DEBUG__?.placeStickerAsset('stk-cat');
    });
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount() ?? 0)).toBe(40);
    await openCreativeMode(page, '#btn-mode-stickers');
    await page.locator('#sticker-gallery-grid .sticker-card-btn').first().click();
    await expect(page.locator('#studio-info-toast')).toBeVisible();
    await expect(page.locator('#studio-info-toast')).toContainText('Sticker sheet is full');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount() ?? 0)).toBe(40);
    await page.locator('#btn-close-sticker-studio').click();
  });

  test('Fold Cutouts: spam-click single cutout (Normal & Reduced Motion), over-cut Undo, fold_6 outer rim, 40-cap open, phone PiP 0px overlap', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForStudioReady(page);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('create'));
    await waitForLayoutSettle(page);

    const clickWedgePoint = async (wx: number, wy: number, mode: 'fold_4' | 'fold_6' | 'fold_8') => {
      const box = await page.locator('#fold-preview-canvas').boundingBox();
      if (!box) throw new Error('Missing #fold-preview-canvas');
      const cp = wedgeToCanvasPoint(wx, wy, 420, mode);
      await page.mouse.click(box.x + (cp.x / 420) * box.width, box.y + (cp.y / 420) * box.height);
    };

    // 1. Rapid spam-click #btn-fold-commit spawns strictly 1 L3 cutout in Normal & Reduced Motion
    for (const reduced of [false, true] as const) {
      await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
      await page.evaluate((r) => window.__STUDIO_DEBUG__?.setReducedMotion(r), reduced);
      await openCreativeMode(page, '#btn-mode-fold');
      await expect(page.locator('#fold-studio-dialog[open]')).toBeVisible();
      await clickWedgePoint(540, 210, 'fold_4');
      await expect(page.locator('#btn-fold-commit')).toBeEnabled();
      await page.evaluate(() => {
        const btn = document.getElementById('btn-fold-commit');
        btn?.click();
        btn?.click();
        btn?.click();
      });
      await expect(page.locator('#fold-studio-dialog')).not.toHaveAttribute('open');
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount() ?? 0)).toBe(1);
      await page.locator('#btn-undo').click();
      await waitForLayoutSettle(page);
      expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount() ?? 0)).toBe(0);
    }
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setReducedMotion(false));

    // 2. Undo after <12% over-cut re-enables #btn-fold-commit
    await openCreativeMode(page, '#btn-mode-fold');
    await page.locator('[data-fold-mode="fold_8"]').click();
    const cx = FOLD_WEDGE_SIZE * 0.5;
    const cy = FOLD_WEDGE_SIZE * 0.5;
    const overcutPts: Array<[number, number]> = [
      [cx + 60, cy - 270],
      [cx + 155, cy - 250],
      [cx + 55, cy - 175],
      [cx + 115, cy - 165],
      [cx + 35, cy - 95],
      [cx + 80, cy - 110],
      [cx + 195, cy - 210],
      [cx + 22, cy - 310],
      [cx + 110, cy - 295],
      [cx + 18, cy - 45],
    ];
    for (const [wx, wy] of overcutPts) {
      await clickWedgePoint(wx, wy, 'fold_8');
      if (await page.locator('#btn-fold-commit').isDisabled()) break;
    }
    await expect(page.locator('#btn-fold-commit')).toBeDisabled();
    await expect(page.locator('#fold-status-hint')).toContainText('Undo');
    await page.locator('#btn-fold-undo').click();
    await expect(page.locator('#btn-fold-commit')).toBeEnabled();

    // 3. fold_6 outer-edge punch cuts cleanly through the outer circular rim (alpha === 0 at rim notch)
    await page.locator('[data-fold-mode="fold_6"]').click();
    const outerR = cx - Math.round(FOLD_WEDGE_SIZE * 0.0625); // 336
    const midAng = Math.PI / 6;
    await clickWedgePoint(cx + outerR * Math.sin(midAng), cy - outerR * Math.cos(midAng), 'fold_6');
    await waitForLayoutSettle(page);
    const rimProbe = await page.evaluate(() => {
      const cv = document.getElementById('fold-live-unfolded-canvas') as HTMLCanvasElement | null;
      const ctx = cv?.getContext('2d');
      if (!cv || !ctx || cv.width <= 0) return null;
      const w = cv.width;
      const mid = w * 0.5;
      const r = (336 / 768) * w;
      const notchX = Math.round(mid + r * Math.sin(Math.PI / 6));
      const notchY = Math.round(mid - r * Math.cos(Math.PI / 6));
      const solidX = Math.round(mid);
      const solidY = Math.round(mid - r * 0.92);
      return {
        notchAlpha: ctx.getImageData(notchX, notchY, 1, 1).data[3],
        solidAlpha: ctx.getImageData(solidX, solidY, 1, 1).data[3],
      };
    });
    expect(rimProbe?.notchAlpha).toBe(0);
    expect(rimProbe?.solidAlpha ?? 0).toBeGreaterThan(200);
    await page.locator('#btn-close-fold-studio').click();

    // 4. 40-sticker cap keeps Fold Studio open with full-sheet status hint
    await page.evaluate(() => {
      for (let i = 0; i < 40; i++) window.__STUDIO_DEBUG__?.placeStickerAsset('stk-cat');
    });
    await openCreativeMode(page, '#btn-mode-fold');
    await clickWedgePoint(540, 210, 'fold_4');
    await page.locator('#btn-fold-commit').click();
    await expect(page.locator('#fold-studio-dialog[open]')).toBeVisible();
    await expect(page.locator('#fold-status-hint')).toContainText('Sticker sheet is full');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getStickerCount() ?? 0)).toBe(40);
    await page.locator('#btn-close-fold-studio').click();

    // 5. Phone 390x844 PiP (#fold-live-col) has 0px overlap with #fold-preview-canvas
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForLayoutSettle(page);
    await openCreativeMode(page, '#btn-mode-fold');
    await expect(page.locator('#fold-studio-dialog[open]')).toBeVisible();
    const pipOverlap = await page.evaluate(() => {
      const a = document.getElementById('fold-live-col')?.getBoundingClientRect();
      const b = document.getElementById('fold-preview-canvas')?.getBoundingClientRect();
      if (!a || !b || a.width <= 0 || b.width <= 0) return -1;
      return (
        Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
        Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
      );
    });
    expect(pipOverlap).toBe(0);
    await page.locator('#btn-close-fold-studio').click();
  });
});
