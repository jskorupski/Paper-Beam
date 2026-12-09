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
    await expect(statusBanner).not.toBeEmpty();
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
});
