import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import {
  dragStroke,
  requireBox,
  selectSwatch,
  waitForExactStoredCommands,
  waitForRestoredAfterReload,
  waitForStoredCommands,
  waitForStudioReady,
} from './helpers/studio-e2e-helpers';
import { expect, test } from './helpers/studio-fixture';

test.describe('Offline Service Worker & Backup Roundtrip', () => {
  test.describe('offline reload lifecycle', () => {
    test.use({ allowOffline: true });

    test('registers /sw.js, persists stroke offline across reload, and roundtrips JSON backup', async ({
      context,
      page,
    }) => {
      await waitForStudioReady(page);
      const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

      // Wait deterministically for active SW registration, then warmup reload if controller isn't attached yet
      await expect
        .poll(
          () =>
            page.evaluate(async () => {
              if (!('serviceWorker' in navigator)) return false;
              const reg = await navigator.serviceWorker.getRegistration();
              return Boolean(reg?.active);
            }),
          { timeout: 10_000 }
        )
        .toBe(true);

      let hasController = await page.evaluate(() => Boolean(navigator.serviceWorker?.controller));
      if (!hasController) {
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForRestoredAfterReload(page);
        hasController = await page.evaluate(() => Boolean(navigator.serviceWorker?.controller));
      }
      expect(hasController).toBe(true);

      const canvasBox = await requireBox(page);
      await selectSwatch(page, 'vermilion');
      await dragStroke(
        page,
        canvasBox.x + canvasBox.width * 0.25,
        canvasBox.y + canvasBox.height * 0.4,
        canvasBox.x + canvasBox.width * 0.72,
        canvasBox.y + canvasBox.height * 0.55,
        10
      );
      await waitForStoredCommands(page, 1);

      const hashAfterStroke = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
      expect(hashAfterStroke).not.toBe(blankHash);

      await context.setOffline(true);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitForRestoredAfterReload(page);

      const offlineCommandCount = await page.evaluate(
        async () => (await window.__STUDIO_DEBUG__?.getStoredCommandCount()) ?? 0
      );
      const offlineHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
      expect(offlineCommandCount).toBeGreaterThanOrEqual(1);
      expect(offlineHash).toBe(hashAfterStroke);

      await context.setOffline(false);

      // Full JSON backup export -> clear -> import restore
      const backupJson = await page.evaluate(
        async () => (await window.__STUDIO_DEBUG__?.exportBackupJson()) ?? ''
      );
      expect(backupJson.length).toBeGreaterThan(20);

      await page.evaluate(() => {
        window.__STUDIO_DEBUG__?.clearCanvasConfirmed();
      });
      const clearedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
      expect(clearedHash).toBe(blankHash);

      const restoreResult = await page.evaluate(async (json) => {
        return (await window.__STUDIO_DEBUG__?.importBackupJson(json)) ?? { ok: false, artworks: 0 };
      }, backupJson);
      expect(restoreResult.ok).toBe(true);
      expect(restoreResult.artworks).toBeGreaterThanOrEqual(1);

      const restoredHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
      const restoredCommands = await page.evaluate(
        async () => (await window.__STUDIO_DEBUG__?.getStoredCommandCount()) ?? 0
      );
      expect(restoredHash).toBe(hashAfterStroke);
      expect(restoredCommands).toBeGreaterThanOrEqual(1);
    });
  });

  test('serves SEO, manifest, social share, and icon assets cleanly and drives zero-clutter install prompt lifecycle', async ({
    page,
  }) => {
    for (const assetPath of [
      '/manifest.webmanifest',
      '/sitemap.xml',
      '/robots.txt',
      '/og-image.png',
      '/apple-touch-icon.png',
      '/icon-maskable-512.png',
      '/favicon.ico',
    ]) {
      const resp = await page.request.get(assetPath);
      expect(resp.status(), `Asset ${assetPath} should return 200`).toBe(200);
    }

    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForStudioReady(page);

    // Desktop non-installed browser without native install prompt keeps install button hidden
    await expect(page.locator('#btn-desk-install')).toBeHidden();

    // Dispatch synthetic beforeinstallprompt -> #btn-desk-install & Parent Settings button appear
    await page.evaluate(() => {
      const ev = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
        prompt: () => Promise<void>;
        userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
        __promptCount?: number;
      };
      (window as unknown as { __installPromptCount?: number }).__installPromptCount = 0;
      ev.prompt = async () => {
        (window as unknown as { __installPromptCount?: number }).__installPromptCount =
          ((window as unknown as { __installPromptCount?: number }).__installPromptCount ?? 0) + 1;
      };
      ev.userChoice = Promise.resolve({ outcome: 'accepted', platform: 'web' });
      window.dispatchEvent(ev);
    });

    await expect(page.locator('#btn-desk-install')).toBeVisible();
    await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
    await page.locator('#parent-gate-dialog[open]').waitFor({ state: 'visible' });
    await expect(page.locator('#btn-parent-install-app')).toBeVisible();
    const updateBtn = page.locator('#btn-parent-pwa-update');
    await expect(updateBtn).toBeVisible();
    await updateBtn.click();
    const statusBanner = page.locator('.parent-status-banner');
    await expect(statusBanner).toBeVisible();
    await expect(statusBanner).not.toHaveText(/Checking/i);
    await expect(statusBanner).toHaveText(
      /PaperBeam is up to date\.|New version ready|Downloading|Offline|unavailable/i
    );
    await page.locator('#btn-close-parent-gate').click();

    await page.locator('#btn-desk-install').click();
    const promptCount = await page.evaluate(
      () => (window as unknown as { __installPromptCount?: number }).__installPromptCount ?? 0
    );
    expect(promptCount).toBe(1);

    // After appinstalled, both buttons hide and Parent Settings reflects installed state
    await page.evaluate(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    await expect(page.locator('#btn-desk-install')).toBeHidden();
    await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
    await page.locator('#parent-gate-dialog[open]').waitFor({ state: 'visible' });
    await expect(page.locator('#btn-parent-install-app')).toBeHidden();
    await expect(page.locator('#parent-install-card')).toContainText('Offline App Installed');
  });

  test('Undo -> Shape -> Undo -> Reload never resurrects undone shape', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForStudioReady(page);
    const canvasBox = await requireBox(page);

    // Draw two strokes to ensure active IDB persistence and busy persistTail
    await dragStroke(
      page,
      canvasBox.x + canvasBox.width * 0.2,
      canvasBox.y + canvasBox.height * 0.3,
      canvasBox.x + canvasBox.width * 0.5,
      canvasBox.y + canvasBox.height * 0.3,
      6
    );
    await dragStroke(
      page,
      canvasBox.x + canvasBox.width * 0.2,
      canvasBox.y + canvasBox.height * 0.55,
      canvasBox.x + canvasBox.width * 0.5,
      canvasBox.y + canvasBox.height * 0.55,
      6
    );

    // Immediately execute synchronous Undo -> placeShape('star') -> Undo while persistTail is busy
    const liveHash = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return '';
      dbg.triggerUndo();
      dbg.placeShape('star', 800, 600, 180, 180);
      dbg.triggerUndo();
      return dbg.getCanvasPixelHash();
    });

    await waitForExactStoredCommands(page, 1);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);

    const reloadedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    const reloadedCmds = await page.evaluate(
      async () => (await window.__STUDIO_DEBUG__?.getStoredCommandCount()) ?? -1
    );
    expect(reloadedHash).toBe(liveHash);
    expect(reloadedCmds).toBe(1);
  });

  test('Draw -> Clear -> Draw -> Reload -> Draw -> Replay has exact non-duplicated command count', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForStudioReady(page);
    const canvasBox = await requireBox(page);

    const drag = (x0: number, y0: number, x1: number, y1: number) =>
      dragStroke(
        page,
        canvasBox.x + canvasBox.width * x0,
        canvasBox.y + canvasBox.height * y0,
        canvasBox.x + canvasBox.width * x1,
        canvasBox.y + canvasBox.height * y1,
        6
      );

    // Draw S1 -> Clear All -> Draw S2 -> Reload -> Draw S3
    await drag(0.2, 0.25, 0.7, 0.25);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.clearCanvasConfirmed());
    await drag(0.2, 0.55, 0.7, 0.55);
    await waitForExactStoredCommands(page, 3);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForRestoredAfterReload(page);

    await drag(0.2, 0.75, 0.7, 0.75);
    await waitForExactStoredCommands(page, 4);

    // Open Movie Replay: post-Clear trimmed timeline must have exact 2 steps ([S2, S3]), NOT 3
    await page.evaluate(() => window.__STUDIO_DEBUG__?.playMovieReplay(4));
    await expect(page.locator('#replay-dialog[open]')).toBeVisible();
    const maxSteps = await page.evaluate(() => {
      const slider = document.getElementById('replay-scrubber') as HTMLInputElement | null;
      return slider ? Number(slider.max) : -1;
    });
    expect(maxSteps).toBe(2);
    await page.locator('#btn-close-replay').click();
  });

  test('Export Backup on untouched blank sheet does not create a phantom gallery artwork', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForStudioReady(page);

    const beforeCount = await page.evaluate(
      async () => (await window.__STUDIO_DEBUG__?.getGalleryCount()) ?? -1
    );
    expect(beforeCount).toBe(0);

    const backupJson = await page.evaluate(
      async () => (await window.__STUDIO_DEBUG__?.exportBackupJson()) ?? ''
    );
    const parsed = JSON.parse(backupJson) as { artworks: unknown[] };
    expect(parsed.artworks).toHaveLength(0);

    const afterCount = await page.evaluate(
      async () => (await window.__STUDIO_DEBUG__?.getGalleryCount()) ?? -1
    );
    expect(afterCount).toBe(0);
  });

  test('Parent Settings backup UI downloads, rejects malformed/tampered/oversized files, and restores valid backup', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForStudioReady(page);

    const box = await requireBox(page);
    await dragStroke(
      page,
      box.x + box.width * 0.25,
      box.y + box.height * 0.35,
      box.x + box.width * 0.7,
      box.y + box.height * 0.65,
      8
    );
    await waitForStoredCommands(page, 1);
    const drawnHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

    // Open Parent Settings and download backup via real UI button
    await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
    await expect(page.locator('#parent-gate-dialog[open]')).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#btn-parent-backup-download').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/paperbeam-backup.*\.json$/);
    const dlPath = await download.path();
    expect(dlPath).toBeTruthy();
    const validBackupBuf = dlPath ? readFileSync(dlPath) : Buffer.alloc(0);
    expect(validBackupBuf.byteLength).toBeGreaterThan(50);
    const statusBanner = page.locator('.parent-status-banner');
    await expect(statusBanner).toHaveText('Backup downloaded.');

    const fileInput = page.locator('#input-parent-backup-restore');

    // 1. Malformed JSON feedback
    await fileInput.setInputFiles({
      name: 'malformed.paperbeam-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{not-json'),
    });
    await expect(statusBanner).toHaveText('Backup file is not valid JSON.');
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).toBe(drawnHash);

    // 2. Tampered checksum feedback
    const tampered = JSON.parse(validBackupBuf.toString('utf8')) as { crc32: string };
    tampered.crc32 = tampered.crc32 === '00000000' ? 'ffffffff' : '00000000';
    await fileInput.setInputFiles({
      name: 'tampered.paperbeam-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(tampered)),
    });
    await expect(statusBanner).toContainText(/checksum/i);

    // 3. Oversized (> 25 MB) file feedback (fast guard before file.text())
    await fileInput.setInputFiles({
      name: 'oversized.paperbeam-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.alloc(25 * 1024 * 1024 + 32, 0x20),
    });
    await expect(statusBanner).toHaveText('Backup file exceeds the 25 MB size limit.');

    // 4. Clear canvas, then restore via UI file input
    await page.locator('#btn-close-parent-gate').click();
    await page.evaluate(() => window.__STUDIO_DEBUG__?.clearCanvasConfirmed());
    expect(await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '')).not.toBe(
      drawnHash
    );

    await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
    await expect(page.locator('#parent-gate-dialog[open]')).toBeVisible();
    await fileInput.setInputFiles({
      name: 'valid.paperbeam-backup.json',
      mimeType: 'application/json',
      buffer: validBackupBuf,
    });
    await expect(statusBanner).toHaveText(/Restored 1 artworks/);
    await page.locator('#btn-close-parent-gate').click();
    await expect
      .poll(() => page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? ''))
      .toBe(drawnHash);
  });

  test('boots cleanly with blocked IndexedDB (private mode) and runs RAM-backed Movie Replay with 0 pageerrors', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'indexedDB', {
        configurable: true,
        value: {
          open: () => {
            throw new DOMException('IndexedDB disabled in private browsing', 'SecurityError');
          },
        },
      });
    });

    await page.setViewportSize({ width: 1024, height: 768 });
    await waitForStudioReady(page);

    const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    const box = await requireBox(page);

    await dragStroke(
      page,
      box.x + box.width * 0.25,
      box.y + box.height * 0.4,
      box.x + box.width * 0.75,
      box.y + box.height * 0.4,
      6
    );
    await dragStroke(
      page,
      box.x + box.width * 0.25,
      box.y + box.height * 0.65,
      box.x + box.width * 0.75,
      box.y + box.height * 0.65,
      6
    );

    const drawnHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(drawnHash).not.toBe(blankHash);

    // Open Movie Replay strictly from RAM commands (IDB is blocked)
    const topReplay = page.locator('#btn-top-replay');
    await expect(topReplay).toBeEnabled();
    await topReplay.click();
    await expect(page.locator('#replay-dialog[open]')).toBeVisible();
    await page.locator('[data-replay-speed="4"]').click();
    await page.waitForFunction(() => {
      const s = document.getElementById('replay-scrubber') as HTMLInputElement | null;
      return Boolean(s && Number(s.max) >= 2 && s.value === s.max);
    });
    const replayInk = await page.evaluate(() => {
      const rc = document.getElementById('replay-canvas') as HTMLCanvasElement | null;
      const ctx = rc?.getContext('2d');
      if (!rc || !ctx || rc.width === 0) return 0;
      const d = ctx.getImageData(0, 0, rc.width, rc.height).data;
      let hits = 0;
      for (let i = 0; i < d.length; i += 4 * 17) {
        if (d[i] < 220 || d[i + 1] < 215 || d[i + 2] < 200) hits += 1;
      }
      return hits;
    });
    expect(replayInk).toBeGreaterThan(20);
    await page.locator('#btn-close-replay').click();
  });
});
