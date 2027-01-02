import { auditThemeContrast, auditViewportGeometry } from '../../scripts/lib/agent-harness';
import {
  holdUntilVisible,
  openDeskMenuTrigger,
  selectSwatch,
  selectToolIfInactive,
  waitForLayoutSettle,
  waitForRestoredAfterReload,
  waitForStudioReady,
} from './helpers/studio-e2e-helpers';
import { expect, type Page, test } from './helpers/studio-fixture';

async function waitForViewport(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.waitForFunction(
    ([w, h]) => window.innerWidth === w && window.innerHeight === h,
    [width, height]
  );
  await waitForLayoutSettle(page);
}

test.describe('Bash 5: Keyboard/ARIA, Dark-HC Matrix, Tier Lock, 45-Sheet Gallery & Cross-State Sync', () => {
  test('(a) keyboard/ARIA Escape & Close focus-return (desktop + phone) and modal/popover mutual exclusion', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'ipad-landscape', 'Runs desktop + phone walkthrough once');
    await waitForStudioReady(page);
    await waitForViewport(page, 1024, 768);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.setTier('studio'));
    await waitForLayoutSettle(page);

    // 1. Desktop Escape with NO floating popover open must NOT hijack focus to #btn-paper-sheet
    await page.locator('#btn-sheets-ribbon').focus();
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('btn-sheets-ribbon');

    // 2. Popovers: Enter opens & moves focus inside; aria-expanded syncs; Escape & Close (✓) return focus
    const mirrorSel = (await page.locator('#btn-dock-mirror').isVisible())
      ? '#btn-dock-mirror'
      : '#btn-tablet-mirror';
    const shapesSel = (await page.locator('#btn-compact-shapes').isVisible())
      ? '#btn-compact-shapes'
      : '#btn-tablet-shapes';
    const stickersSel = (await page.locator('#btn-compact-stickers').isVisible())
      ? '#btn-compact-stickers'
      : '#btn-tablet-stickers';
    const desktopPopovers: ReadonlyArray<readonly [string, string, string]> = [
      ['#btn-rail-brush-size', '#brush-popover', '#btn-close-brush-popover'],
      [mirrorSel, '#symmetry-popover', '#btn-close-symmetry-popover'],
      [shapesSel, '#shapes-popover', '#btn-close-shapes-popover'],
      ['#btn-layers', '#layers-popover', '#btn-close-layers-popover'],
      ['#btn-paper-sheet', '#paper-popover', '#btn-close-paper-popover'],
    ];
    for (const [triggerSel, popSel, closeSel] of desktopPopovers) {
      const triggerId = triggerSel.slice(1);
      const trigger = page.locator(triggerSel);
      const pop = page.locator(popSel);

      await trigger.focus();
      await page.keyboard.press('Enter');
      await expect(pop).toBeVisible();
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      const focusedInside = await page.evaluate(
        (sel) => Boolean(document.querySelector(sel)?.contains(document.activeElement)),
        popSel
      );
      expect(focusedInside, `${popSel} receives focus on open`).toBe(true);

      await page.keyboard.press('Escape');
      await expect(pop).toBeHidden();
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      expect(await page.evaluate(() => document.activeElement?.id ?? ''), `${popSel} Escape return`).toBe(
        triggerId
      );

      // Re-open via keyboard and dismiss via Done (✓) close button -> focus returns to trigger
      await page.keyboard.press('Enter');
      await expect(pop).toBeVisible();
      await page.locator(closeSel).focus();
      await page.keyboard.press('Enter');
      await expect(pop).toBeHidden();
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      expect(await page.evaluate(() => document.activeElement?.id ?? ''), `${popSel} Close return`).toBe(
        triggerId
      );
    }

    // 3. Desktop Studio Mix & Live Stickers Drawer Escape focus restoration
    await page.locator('#btn-palette-mix').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#tier-color-controls')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#tier-color-controls')).toBeHidden();
    const expectedPaletteId = (await page.locator('#btn-palette-brights').isVisible())
      ? 'btn-palette-brights'
      : 'btn-palette-cycle';
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe(expectedPaletteId);

    await page.locator(stickersSel).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#sticker-studio-drawer')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#sticker-studio-drawer')).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe(stickersSel.slice(1));

    // 4. Popover-to-popover and popover-to-modal mutual exclusion
    await page.locator('#btn-paper-sheet').click();
    await expect(page.locator('#paper-popover')).toBeVisible();
    await page.locator(mirrorSel).click();
    await expect(page.locator('#paper-popover')).toBeHidden();
    await expect(page.locator('#symmetry-popover')).toBeVisible();
    await page.locator('#btn-quick-new-sheet').click();
    await expect(page.locator('#symmetry-popover')).toBeHidden();
    await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#coloring-picker-dialog[open]')).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('btn-quick-new-sheet');

    // 5. Phone (390x844): Escape & Close (✓) focus return + nested desk-menu -> Gallery dialog return
    await waitForViewport(page, 390, 844);
    for (const [triggerSel, popSel, closeSel] of [
      ['#btn-desk-menu', '#desk-menu-popover', '#btn-close-desk-menu'],
      ['#btn-color-pot', '#color-tray-popover', '#btn-close-color-tray'],
      ['#btn-dock-addons', '#addons-popover', '#btn-close-addons-popover'],
    ] as const) {
      const triggerId = triggerSel.slice(1);
      await page.locator(triggerSel).focus();
      await page.keyboard.press('Enter');
      await expect(page.locator(popSel)).toBeVisible();
      await expect(page.locator(triggerSel)).toHaveAttribute('aria-expanded', 'true');
      await page.keyboard.press('Escape');
      await expect(page.locator(popSel)).toBeHidden();
      expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe(triggerId);

      await page.keyboard.press('Enter');
      await expect(page.locator(popSel)).toBeVisible();
      await page.locator(closeSel).click();
      await expect(page.locator(popSel)).toBeHidden();
      expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe(triggerId);
    }

    await page.locator('#btn-desk-menu').click();
    await expect(page.locator('#desk-menu-popover')).toBeVisible();
    await page.locator('#btn-desk-layers').click();
    await expect(page.locator('#desk-menu-popover')).toBeHidden();
    await expect(page.locator('#layers-popover')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#layers-popover')).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('btn-desk-menu');

    await page.locator('#btn-sheets-ribbon').click();
    await expect(page.locator('#gallery-dialog[open]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#gallery-dialog[open]')).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.id ?? '')).toBe('btn-sheets-ribbon');
  });

  test('(b) Dark-HC x Left-Handed x Reduced-Motion x Color-Shape across 3 Tiers and 3 viewports incl. Coloring Picker & #icon-surprise-question', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'ipad-landscape', 'Runs 3x3 Dark-HC matrix once');
    await waitForStudioReady(page);

    await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      dbg?.setThemePreference('dark');
      dbg?.setHighContrast(true);
      dbg?.setLeftHanded(true);
      dbg?.setReducedMotion(true);
      dbg?.setColorShapeHelpers(true);
    });
    await page.waitForFunction(
      () =>
        document.documentElement.dataset.theme === 'dark' &&
        document.documentElement.dataset.contrast === 'high' &&
        document.body.classList.contains('high-contrast') &&
        document.body.classList.contains('left-handed') &&
        document.body.classList.contains('reduced-motion') &&
        document.body.classList.contains('color-shape-helpers')
    );

    const viewports = [
      { label: 'tablet', w: 1024, h: 768 },
      { label: 'phone-portrait', w: 390, h: 844 },
      { label: 'phone-landscape', w: 844, h: 390 },
    ] as const;

    for (const vp of viewports) {
      await waitForViewport(page, vp.w, vp.h);
      for (const tier of ['play', 'create', 'studio'] as const) {
        await page.evaluate((t) => window.__STUDIO_DEBUG__?.setTier(t), tier);
        await page.waitForFunction((t) => document.getElementById('app-shell')?.dataset.tier === t, tier);
        await waitForLayoutSettle(page);

        const geo = await auditViewportGeometry(page, `dark-hc-lh-rm-${vp.label}-${tier}`, {
          state: `dark-hc-${tier}`,
          stateKind: 'clean',
        });
        expect(geo.docOverflowPx, `${vp.label}/${tier} overflow`).toBe(0);
        expect(geo.outOfBoundsControls, `${vp.label}/${tier} oob`).toEqual([]);
        expect(geo.railClips, `${vp.label}/${tier} railClips`).toEqual([]);
        expect(geo.smallHitboxes, `${vp.label}/${tier} hitboxes`).toEqual([]);

        const contrast = await auditThemeContrast(page, 'dark');
        expect(contrast.violations, `${vp.label}/${tier} dark-hc contrast`).toEqual([]);
        expect(contrast.passed, `${vp.label}/${tier} dark-hc passed`).toBe(true);
      }
    }

    // Verify Left-Handed mirroring, Reduced-Motion, Color-Shape ::after, and Dark-HC Coloring Picker + #icon-surprise-question
    await waitForViewport(page, 1024, 768);
    const a11yChecks = await page.evaluate(() => {
      const rail = document.getElementById('tool-rail')?.getBoundingClientRect();
      const stage = document.getElementById('canvas-stage')?.getBoundingClientRect();
      const btn = document.getElementById('btn-sheets-ribbon');
      const sw = document.querySelector<HTMLElement>('.swatch-btn[data-swatch-id="vermilion"]');
      return {
        railRightOfStage: Boolean(rail && stage && rail.left >= stage.right - 2),
        animDuration: btn ? getComputedStyle(btn).animationDuration : '',
        transDuration: btn ? getComputedStyle(btn).transitionDuration : '',
        shapeAfterContent: sw ? getComputedStyle(sw, '::after').content : 'none',
      };
    });
    expect(a11yChecks.railRightOfStage).toBe(true);
    expect(a11yChecks.animDuration).toBe('0s');
    expect(a11yChecks.transDuration).toBe('0s');
    expect(a11yChecks.shapeAfterContent).toMatch(/^"[^"]+"$/);

    await page.locator('#btn-quick-new-sheet').click();
    await expect(page.locator('#coloring-picker-dialog[open]')).toBeVisible();
    await waitForLayoutSettle(page);
    const pickerContrast = await auditThemeContrast(page, 'dark');
    expect(pickerContrast.violations, 'Dark-HC #coloring-picker-dialog contrast').toEqual([]);
    expect(pickerContrast.passed).toBe(true);

    const surpriseCheck = await page.evaluate(() => {
      const card = document.querySelector<HTMLElement>(
        '#coloring-picker-dialog [data-sheet-choice="random"]'
      );
      const useHref = card?.querySelector('.sheet-choice-icon use')?.getAttribute('href') ?? '';
      const plumInk = card ? getComputedStyle(card).getPropertyValue('--surprise-plum-ink').trim() : '';
      const symbolStroke =
        document.querySelector('#icon-surprise-question path')?.getAttribute('stroke') ?? '';
      return { useHref, plumInk, symbolStroke };
    });
    expect(surpriseCheck.useHref).toBe('#icon-surprise-question');
    expect(surpriseCheck.symbolStroke).toContain('--surprise-plum-ink');
    expect(surpriseCheck.plumInk.toLowerCase()).toBe('#ffe082');
    await page.locator('#btn-close-coloring-picker').click();
  });

  test('(c) Tier Lock enforces pointer hold, keyboard Enter/Space, and persists across reload', async ({
    page,
  }) => {
    await waitForStudioReady(page);
    await waitForLayoutSettle(page);

    // Enable Tier Lock inside Parent Settings
    await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
    await expect(page.locator('#parent-gate-dialog[open]')).toBeVisible();
    const lockSwitch = page.locator('.parent-switch-input[data-pref-key="tierLocked"]');
    await lockSwitch.check();
    await expect(lockSwitch).toBeChecked();
    await page.locator('#btn-close-parent-gate').click();

    const tierTrigger = await openDeskMenuTrigger(page, '#btn-tier');
    await expect(page.locator(tierTrigger)).toHaveAttribute('data-locked', 'true');
    await expect(page.locator(tierTrigger)).toHaveClass(/is-locked/);

    // Pointer hold blocked -> hint shows "Locked" synchronously on pointerdown & dialog stays closed
    await holdUntilVisible(page, tierTrigger, '#tier-hold-hint');
    await expect(page.locator('#tier-dialog[open]')).toBeHidden();
    await expect(page.locator('#tier-hold-hint')).toHaveText('Locked');
    await expect(page.locator('#tier-hold-hint')).toHaveAttribute('data-locked', 'true');

    // Keyboard Enter & Space blocked
    await page.locator(tierTrigger).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await expect(page.locator('#tier-dialog[open]')).toBeHidden();

    // Reload -> Tier Lock persists and still blocks tier dialog
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);
    await waitForLayoutSettle(page);

    const tierAfterReload = await openDeskMenuTrigger(page, '#btn-tier');
    await expect(page.locator(tierAfterReload)).toHaveAttribute('data-locked', 'true');
    await expect(page.locator(tierAfterReload)).toHaveClass(/is-locked/);
    await page.locator(tierAfterReload).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#tier-dialog[open]')).toBeHidden();

    // Unlock in Parent Settings -> Enter on #btn-tier opens #tier-dialog
    await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
    await expect(page.locator('#parent-gate-dialog[open]')).toBeVisible();
    const lockSwitchAfter = page.locator('.parent-switch-input[data-pref-key="tierLocked"]');
    await expect(lockSwitchAfter).toBeChecked();
    await lockSwitchAfter.uncheck();
    await page.locator('#btn-close-parent-gate').click();

    const tierUnlocked = await openDeskMenuTrigger(page, '#btn-tier');
    await expect(page.locator(tierUnlocked)).toHaveAttribute('data-locked', 'false');
    await page.locator(tierUnlocked).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#tier-dialog[open]')).toBeVisible();
    await page.keyboard.press('Escape');
  });

  test('(d) 45-sheet seeded Gallery scale: filters, Now pin, filtered hold-delete + 5s Undo reparenting, 0 ObjectURL leaks, 0px overflow', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'ipad-landscape', 'Runs 45-sheet IDB scale test once');
    await waitForStudioReady(page);
    await waitForViewport(page, 1024, 768);

    // Track ObjectURL creation/revocation and seed 45 artworks (25 Draw + 20 Color) with active sheet backdated 3 days
    const activeId = await page.evaluate(async () => {
      const tracker = { created: 0, revoked: 0, live: new Set<string>() };
      const origCreate = URL.createObjectURL.bind(URL);
      const origRevoke = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = (obj: Blob | MediaSource) => {
        const u = origCreate(obj);
        tracker.created += 1;
        tracker.live.add(u);
        return u;
      };
      URL.revokeObjectURL = (u: string) => {
        tracker.revoked += 1;
        tracker.live.delete(u);
        origRevoke(u);
      };
      (window as unknown as { __PB_URL_TRACKER__?: typeof tracker }).__PB_URL_TRACKER__ = tracker;

      const c = document.createElement('canvas');
      c.width = 48;
      c.height = 36;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#E86A33';
        ctx.fillRect(0, 0, 48, 36);
      }
      const thumbBlob = await new Promise<Blob | null>((r) => c.toBlob((b) => r(b), 'image/jpeg', 0.6));
      const thumbBytes = thumbBlob ? await thumbBlob.arrayBuffer() : new ArrayBuffer(0);
      const curId = window.__STUDIO_DEBUG__?.getActiveArtworkId?.() ?? 'art-active';

      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('DrawingStudioDB', 3);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const now = Date.now();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['artworks', 'artwork_thumbnails'], 'readwrite');
        const artStore = tx.objectStore('artworks');
        const thumbStore = tx.objectStore('artwork_thumbnails');
        const putSheet = (id: string, updatedAt: number, coloring: boolean) => {
          artStore.put({
            id,
            createdAt: updatedAt,
            updatedAt,
            width: 1600,
            height: 1200,
            layerCount: 1,
            paperId: 'warm_ivory',
            coloringSheetId: coloring ? 'animals-puppy' : undefined,
            referencedAssetIds: [],
            thumbnailBytes: new ArrayBuffer(0),
            thumbnailRevision: 1,
            compositeBytes: new ArrayBuffer(0),
          });
          thumbStore.put({ artworkId: id, thumbnailBytes: thumbBytes.slice(0) });
        };
        putSheet(curId, now - 3 * 86_400_000, false); // Oldest drawing -> proves slot-0 "Now" pinning
        for (let i = 1; i < 45; i++) {
          putSheet(`art-seed-${i}`, now - i * 1000, i >= 25);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return curId;
    });

    await page.locator('#btn-sheets-ribbon').click();
    await expect(page.locator('#gallery-dialog[open]')).toBeVisible();
    const cards = page.locator('.gallery-card[data-artwork-id]');
    await expect(cards).toHaveCount(45);
    await expect(page.locator('#sheets-count-badge')).toHaveText('45');
    await expect(page.locator('[data-gallery-filter="all"]')).toHaveText('All (45)');
    await expect(page.locator('[data-gallery-filter="drawings"]')).toHaveText('Draw (25)');
    await expect(page.locator('[data-gallery-filter="coloring"]')).toHaveText('Color (20)');

    // Active backdated drawing is pinned at slot 0 ("Now") on All & Draw, absent on Color
    await expect(cards.nth(0)).toHaveAttribute('data-artwork-id', activeId);
    await expect(cards.nth(0).locator('.gallery-now-badge')).toHaveText('Now');
    const overflowAll = await page.evaluate(() => {
      const grid = document.querySelector<HTMLElement>('.gallery-grid');
      return {
        docOverflow: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
        gridOverflow: grid ? Math.max(0, grid.scrollWidth - grid.clientWidth) : 999,
      };
    });
    expect(overflowAll.docOverflow).toBe(0);
    expect(overflowAll.gridOverflow).toBeLessThanOrEqual(1);

    await page.locator('[data-gallery-filter="drawings"]').click();
    await expect(cards).toHaveCount(25);
    await expect(cards.nth(0)).toHaveAttribute('data-artwork-id', activeId);

    await page.locator('[data-gallery-filter="coloring"]').click();
    await expect(cards).toHaveCount(20);
    await expect(page.locator('.gallery-now-badge')).toHaveCount(0);

    // Filtered hold-delete (1.5s) -> stays on Color (19), toast reparented inside #gallery-dialog
    const firstColorDel = cards.first().locator('.gallery-delete-btn');
    await holdUntilVisible(page, firstColorDel, page.locator('#gallery-dialog #studio-undo-toast'));
    await expect(cards).toHaveCount(19);
    await expect(page.locator('[data-gallery-filter="coloring"]')).toHaveText('Color (19)');

    // Close & reopen Gallery within 5s -> toast exits then reparents back inside #gallery-dialog
    await page.locator('#btn-close-gallery').click();
    await expect(page.locator('#gallery-dialog[open]')).toBeHidden();
    await expect(page.locator('#studio-undo-toast')).toBeVisible();
    await page.locator('#btn-sheets-ribbon').click();
    await expect(page.locator('#gallery-dialog[open]')).toBeVisible();
    await expect(page.locator('#gallery-dialog #studio-undo-toast')).toBeVisible();

    // Undo restores all 45 sheets cleanly
    await page.locator('#btn-undo-delete').click();
    await expect(cards).toHaveCount(45);
    await expect(page.locator('#sheets-count-badge')).toHaveText('45');

    // Close gallery -> 0 live ObjectURLs (zero blob leaks)
    await page.locator('#btn-close-gallery').click();
    await expect(page.locator('#gallery-dialog[open]')).toBeHidden();
    const urlStats = await page.evaluate(() => {
      const t = (
        window as unknown as {
          __PB_URL_TRACKER__?: { created: number; revoked: number; live: Set<string> };
        }
      ).__PB_URL_TRACKER__;
      return t ? { created: t.created, revoked: t.revoked, liveCount: t.live.size } : null;
    });
    expect(urlStats?.created ?? 0).toBeGreaterThanOrEqual(45);
    expect(urlStats?.liveCount).toBe(0);
    expect(urlStats?.revoked).toBe(urlStats?.created);
  });

  test('(e) cross-state highlight/badge spam and #btn-mute sync with Parent Settings Sound Effects', async ({
    page,
  }) => {
    await waitForStudioReady(page);
    await waitForLayoutSettle(page);

    // 1. #btn-mute <-> Parent Settings Sound Effects switch sync
    const muteSel = await openDeskMenuTrigger(page, '#btn-mute');
    const muteBtn = page.locator(muteSel);
    await expect(muteBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(muteBtn).not.toHaveClass(/muted/);
    await expect(muteBtn.locator('use')).toHaveAttribute('href', '#icon-sound-on');

    await muteBtn.click();
    await expect(muteBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(muteBtn).toHaveClass(/muted/);
    await expect(muteBtn.locator('use')).toHaveAttribute('href', '#icon-sound-off');

    await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
    await expect(page.locator('#parent-gate-dialog[open]')).toBeVisible();
    const sfxSwitch = page.locator('.parent-switch-input[data-pref-key="sfxEnabled"]');
    await expect(sfxSwitch).not.toBeChecked();
    await sfxSwitch.check();
    await expect(sfxSwitch).toBeChecked();
    await page.locator('#btn-close-parent-gate').click();

    const muteSelAfter = await openDeskMenuTrigger(page, '#btn-mute');
    const muteAfter = page.locator(muteSelAfter);
    await expect(muteAfter).toHaveAttribute('aria-pressed', 'true');
    await expect(muteAfter).not.toHaveClass(/muted/);
    await expect(muteAfter.locator('use')).toHaveAttribute('href', '#icon-sound-on');
    if (await page.locator('#btn-close-desk-menu').isVisible()) {
      await page.locator('#btn-close-desk-menu').click();
    }

    // 2. Rapid cross-state tool, pattern, symmetry, shapes, Lines/No-Spill, and tier spam
    await page.evaluate(async () => {
      const dbg = window.__STUDIO_DEBUG__;
      dbg?.setTier('studio');
      await dbg?.loadColoringPage('animals-puppy');
      dbg?.setSymmetryMode('radial_12');
      dbg?.setActivePatternId('pat-polka');
    });
    await selectToolIfInactive(page, 'bucket');
    await waitForLayoutSettle(page);

    // Hide ink lines in Studio (tablet rail or phone #btn-desk-layers -> #layers-popover) -> #btn-stay-inside becomes paused/disabled
    const toggleInkLines = async () => {
      if (await page.locator('#btn-tablet-ink-lines').isVisible()) {
        await page.locator('#btn-tablet-ink-lines').click();
        return;
      }
      if (await page.locator('#btn-paper-sheet').isVisible()) {
        await page.locator('#btn-paper-sheet').click();
        const paperInk = page.locator('#btn-paper-ink-lines');
        if (await paperInk.isVisible()) {
          await paperInk.click();
          await page.locator('#btn-close-paper-popover').click();
          return;
        }
        await page.locator('#btn-close-paper-popover').click();
      }
      const layersSel = await openDeskMenuTrigger(page, '#btn-desk-layers');
      await page.locator(layersSel).click();
      const inkBtn = page.locator('#layers-popover [aria-label="Toggle Coloring Lines Visibility"]');
      await expect(inkBtn).toBeVisible();
      await inkBtn.click();
      const closeLayers = page.locator('#btn-close-layers-popover');
      if (await closeLayers.isVisible()) {
        await closeLayers.click();
      }
    };
    await toggleInkLines();
    await expect(page.locator('#btn-stay-inside')).toBeDisabled();
    await expect(page.locator('#btn-stay-inside')).toHaveAttribute('aria-pressed', 'false');
    await toggleInkLines();
    await expect(page.locator('#btn-stay-inside')).toBeEnabled();
    await expect(page.locator('#btn-stay-inside')).toHaveAttribute('aria-pressed', 'true');

    // Switch through Magic (Rainbow Swirl), Crayon, Eraser, and downgrade Studio -> Create -> Play
    await selectToolIfInactive(page, 'rainbow_glitter');
    await selectSwatch(page, 'vermilion');
    await selectToolIfInactive(page, 'eraser');
    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.setTier('create');
      window.__STUDIO_DEBUG__?.setTier('play');
    });
    await waitForLayoutSettle(page);

    // After downgrade to Play: unsupported radial_12 reset to 'none', activePatternId cleared, no disabled-yet-active triggers
    const postSpam = await page.evaluate(() => {
      const disabledActive = Array.from(
        document.querySelectorAll<HTMLButtonElement>('button:disabled')
      ).filter((b) => b.classList.contains('active') || b.getAttribute('aria-pressed') === 'true');
      return {
        tier: window.__STUDIO_DEBUG__?.getTier(),
        sym: window.__STUDIO_DEBUG__?.getSymmetryMode(),
        pat: window.__STUDIO_DEBUG__?.getActivePatternId(),
        disabledActiveIds: disabledActive.map((b) => b.id || b.className),
      };
    });
    expect(postSpam.tier).toBe('play');
    expect(postSpam.sym).toBe('none');
    expect(postSpam.pat).toBeNull();
    expect(postSpam.disabledActiveIds).toEqual([]);
  });
});
