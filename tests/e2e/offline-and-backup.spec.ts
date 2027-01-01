import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test.describe('Offline Service Worker & Backup Roundtrip', () => {
  test('registers /sw.js, persists stroke offline across reload, and roundtrips JSON backup', async ({
    context,
    page,
  }) => {
    const externalRequests: string[] = [];
    page.on('request', (req) => {
      const urlStr = req.url();
      if (
        (urlStr.startsWith('http://') || urlStr.startsWith('https://')) &&
        !urlStr.startsWith('http://127.0.0.1')
      ) {
        externalRequests.push(urlStr);
      }
    });

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));

    const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

    // Wait for SW registration & ready, then do 1 warmup reload if controller isn't attached yet
    const swActive = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return false;
      try {
        const reg = await Promise.race([
          navigator.serviceWorker.ready,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
        ]);
        return Boolean(reg?.active);
      } catch {
        return false;
      }
    });

    let hasController = await page.evaluate(() => Boolean(navigator.serviceWorker?.controller));
    if (swActive && !hasController) {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#app-shell[data-restored="true"]');
      await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));
      hasController = await page.evaluate(() => Boolean(navigator.serviceWorker?.controller));
    }

    const canvasBox = await page.locator('#studio-canvas').boundingBox();
    expect(canvasBox).not.toBeNull();
    if (!canvasBox) return;

    const vermilion = page.locator('[data-swatch-id="vermilion"]');
    if (!(await vermilion.isVisible())) {
      const pot = page.locator('#btn-color-pot');
      if (await pot.isVisible()) await pot.click();
    }
    await vermilion.click();
    await page.mouse.move(canvasBox.x + canvasBox.width * 0.25, canvasBox.y + canvasBox.height * 0.4);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + canvasBox.width * 0.72, canvasBox.y + canvasBox.height * 0.55, {
      steps: 10,
    });
    await page.mouse.up();

    await expect
      .poll(async () => (await page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount())) ?? 0)
      .toBeGreaterThanOrEqual(1);

    const hashAfterStroke = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    expect(hashAfterStroke).not.toBe(blankHash);

    expect(swActive).toBe(true);
    expect(hasController).toBe(true);

    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));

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
    expect(externalRequests).toEqual([]);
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
    await page.goto('/');
    await page.waitForSelector('#app-shell[data-restored="true"]');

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
    await expect(statusBanner).toHaveText(
      /PaperBeam is up to date\.|New version ready|Downloading|Offline|unavailable|Checking/i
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
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));

    const canvasBox = await page.locator('#studio-canvas').boundingBox();
    expect(canvasBox).not.toBeNull();
    if (!canvasBox) return;

    // Draw two strokes to ensure active IDB persistence and busy persistTail
    await page.mouse.move(canvasBox.x + canvasBox.width * 0.2, canvasBox.y + canvasBox.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.3, {
      steps: 6,
    });
    await page.mouse.up();

    await page.mouse.move(canvasBox.x + canvasBox.width * 0.2, canvasBox.y + canvasBox.height * 0.55);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.55, {
      steps: 6,
    });
    await page.mouse.up();

    // Immediately execute synchronous Undo -> placeShape('star') -> Undo while persistTail is busy
    const liveHash = await page.evaluate(() => {
      const dbg = window.__STUDIO_DEBUG__;
      if (!dbg) return '';
      dbg.triggerUndo();
      dbg.placeShape('star', 800, 600, 180, 180);
      dbg.triggerUndo();
      return dbg.getCanvasPixelHash();
    });

    await expect
      .poll(async () => (await page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount())) ?? -1)
      .toBe(1);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));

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
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));

    const canvasBox = await page.locator('#studio-canvas').boundingBox();
    expect(canvasBox).not.toBeNull();
    if (!canvasBox) return;

    const drag = async (x0: number, y0: number, x1: number, y1: number) => {
      await page.mouse.move(canvasBox.x + canvasBox.width * x0, canvasBox.y + canvasBox.height * y0);
      await page.mouse.down();
      await page.mouse.move(canvasBox.x + canvasBox.width * x1, canvasBox.y + canvasBox.height * y1, {
        steps: 6,
      });
      await page.mouse.up();
    };

    // Draw S1 -> Clear All -> Draw S2 -> Reload -> Draw S3
    await drag(0.2, 0.25, 0.7, 0.25);
    await page.evaluate(() => window.__STUDIO_DEBUG__?.clearCanvasConfirmed());
    await drag(0.2, 0.55, 0.7, 0.55);
    await expect
      .poll(async () => (await page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount())) ?? 0)
      .toBe(3);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));

    await drag(0.2, 0.75, 0.7, 0.75);
    await expect
      .poll(async () => (await page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount())) ?? 0)
      .toBe(4);

    // Open Movie Replay: post-Clear trimmed timeline must have exact 2 steps ([S2, S3]), NOT 3
    await page.evaluate(() => window.__STUDIO_DEBUG__?.playMovieReplay(4));
    await expect(page.locator('#replay-dialog[open]')).toBeVisible();
    const maxSteps = await page.evaluate(() => {
      const slider = document.querySelector('#replay-dialog input[type="range"]') as HTMLInputElement | null;
      return slider ? Number(slider.max) : -1;
    });
    expect(maxSteps).toBe(2);
    await page.locator('#btn-close-replay').click();
  });

  test('Export Backup on untouched blank sheet does not create a phantom gallery artwork', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));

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
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));

    const box = await page.locator('#studio-canvas').boundingBox();
    expect(box).not.toBeNull();
    if (!box) return;
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.35);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.65, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(async () => (await page.evaluate(() => window.__STUDIO_DEBUG__?.getStoredCommandCount())) ?? 0)
      .toBeGreaterThanOrEqual(1);
    const drawnHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

    // Open Parent Settings and download backup via real UI button
    await page.evaluate(() => window.__STUDIO_DEBUG__?.openParentGate());
    await expect(page.locator('#parent-gate-dialog[open]')).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#btn-parent-backup-download').click();
    const download = await downloadPromise;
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
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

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
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#app-shell[data-restored="true"]');
    await page.waitForFunction(() => Boolean(window.__STUDIO_DEBUG__));

    const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
    const box = await page.locator('#studio-canvas').boundingBox();
    expect(box).not.toBeNull();
    if (!box) return;

    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.4);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.4, { steps: 6 });
    await page.mouse.up();
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.65);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.65, { steps: 6 });
    await page.mouse.up();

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
    expect(pageErrors).toEqual([]);
  });
});
