/**
 * Reusable browser, preview-server, cross-platform viewport matrix, child-ergonomics geometry
 * auditor, and <= 1.4 MB JPEG filmstrip builder for Paperbeam (`AGENT-HARNESS-01`, `SELF-AUDIT-01`).
 */

import { Buffer } from 'node:buffer';
import { type SpawnedChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from '@playwright/test';

export { type Browser, type BrowserContext, chromium, type Page };

export const DEFAULT_PROBE_PORT = 4180;
export const DEFAULT_UX_AUDIT_PORT = 4181;
export const DEFAULT_LAN_URL = 'https://127.0.0.1:8443';
export const MAX_PREVIEW_BYTES = 1_400_000;

export const CHROME_LAUNCH_ARGS = [
  '--use-angle=metal',
  '--enable-gpu-rasterization',
  '--ignore-gpu-blocklist',
] as const;

export interface SafeAreaInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface ViewportPreset {
  name: string;
  width: number;
  height: number;
  isMobile: boolean;
  hasTouch: boolean;
  deviceScaleFactor: number;
  safeArea: SafeAreaInsets;
}

/**
 * Canonical 10-preset `VIEWPORT-MATRIX-01` across iOS & Android phones and tablets + desktop.
 */
export const VIEWPORT_PRESETS: Record<string, ViewportPreset> = {
  'iphone-se': {
    name: 'iphone-se-320x568',
    width: 320,
    height: 568,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
  },
  'android-phone': {
    name: 'android-phone-360x800',
    width: 360,
    height: 800,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
    safeArea: { top: 24, right: 0, bottom: 24, left: 0 },
  },
  'iphone-pro': {
    name: 'iphone-pro-393x852',
    width: 393,
    height: 852,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
    safeArea: { top: 47, right: 0, bottom: 21, left: 0 },
  },
  'android-phone-landscape': {
    name: 'android-phone-landscape-800x360',
    width: 800,
    height: 360,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    safeArea: { top: 0, right: 24, bottom: 16, left: 24 },
  },
  'iphone-landscape': {
    name: 'iphone-landscape-844x390',
    width: 844,
    height: 390,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    safeArea: { top: 0, right: 47, bottom: 21, left: 47 },
  },
  'ipad-portrait': {
    name: 'ipad-portrait-768x1024',
    width: 768,
    height: 1024,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    safeArea: { top: 24, right: 0, bottom: 20, left: 0 },
  },
  'ipad-landscape': {
    name: 'ipad-landscape-1024x768',
    width: 1024,
    height: 768,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    safeArea: { top: 24, right: 0, bottom: 20, left: 0 },
  },
  'ipad-air': {
    name: 'ipad-air-1180x820',
    width: 1180,
    height: 820,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    safeArea: { top: 24, right: 0, bottom: 20, left: 0 },
  },
  'android-tablet': {
    name: 'android-tablet-1280x800',
    width: 1280,
    height: 800,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    safeArea: { top: 24, right: 0, bottom: 24, left: 0 },
  },
  desktop: {
    name: 'desktop-1280x800',
    width: 1280,
    height: 800,
    isMobile: false,
    hasTouch: false,
    deviceScaleFactor: 2,
    safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
  },
};

export const MATRIX_VIEWPORT_KEYS = [
  'iphone-se',
  'android-phone',
  'iphone-pro',
  'android-phone-landscape',
  'iphone-landscape',
  'ipad-portrait',
  'ipad-landscape',
  'ipad-air',
  'android-tablet',
  'desktop',
] as const;

export const QUICK_VIEWPORT_KEYS = [
  'ipad-landscape',
  'android-tablet',
  'iphone-pro',
  'android-phone',
  'desktop',
] as const;

export function parseViewportSpec(spec: string): ViewportPreset[] {
  const trimmed = spec.trim().toLowerCase();
  if (!trimmed || trimmed === 'quick') {
    return QUICK_VIEWPORT_KEYS.map((k) => VIEWPORT_PRESETS[k]);
  }
  if (trimmed === 'matrix' || trimmed === 'all') {
    return MATRIX_VIEWPORT_KEYS.map((k) => VIEWPORT_PRESETS[k]);
  }

  const tokens = trimmed
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) {
    throw new Error(`Invalid empty --viewports specification: "${spec}"`);
  }

  return tokens.map((token) => {
    if (VIEWPORT_PRESETS[token]) {
      return VIEWPORT_PRESETS[token];
    }
    const dimMatch = token.match(/^(\d{2,4})x(\d{2,4})$/);
    if (dimMatch) {
      const width = Number(dimMatch[1]);
      const height = Number(dimMatch[2]);
      const isCoarse = width < 1024 || height <= 500;
      return {
        name: `custom-${width}x${height}`,
        width,
        height,
        isMobile: isCoarse,
        hasTouch: isCoarse,
        deviceScaleFactor: 2,
        safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
      };
    }
    throw new Error(
      `Unknown viewport "${token}". Use "quick", "matrix", preset key (${Object.keys(VIEWPORT_PRESETS).join(', ')}), or WxH.`
    );
  });
}

export interface DistFreshnessStatus {
  exists: boolean;
  distMtimeMs: number;
  staleFiles: string[];
}

export function checkDistFreshness(repoRoot = process.cwd()): DistFreshnessStatus {
  const distIndex = resolve(repoRoot, 'dist', 'index.html');
  if (!existsSync(distIndex)) {
    return { exists: false, distMtimeMs: 0, staleFiles: [] };
  }
  const distMtimeMs = statSync(distIndex).mtimeMs;
  const staleFiles: string[] = [];
  const scanPath = (targetPath: string): void => {
    if (!existsSync(targetPath)) return;
    const st = statSync(targetPath);
    if (st.isFile()) {
      if (st.mtimeMs > distMtimeMs + 500) {
        staleFiles.push(relative(repoRoot, targetPath));
      }
      return;
    }
    if (st.isDirectory()) {
      for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
        scanPath(join(targetPath, entry.name));
      }
    }
  };
  scanPath(resolve(repoRoot, 'index.html'));
  scanPath(resolve(repoRoot, 'src'));
  scanPath(resolve(repoRoot, 'public'));
  return { exists: true, distMtimeMs, staleFiles };
}

async function waitForHttpReady(url: string, proc: SpawnedChildProcess, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (proc.exitCode !== null) {
      throw new Error(`Vite preview exited prematurely with code ${proc.exitCode} for ${url}.`);
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch (err) {
      const causeCode = String(
        (err as { cause?: { code?: string }; code?: string })?.cause?.code ||
          (err as { code?: string })?.code ||
          err
      );
      if (causeCode.includes('EPERM') || causeCode.includes('EACCES')) {
        throw new Error(
          `Loopback socket blocked by sandbox (${causeCode}). Re-run with BypassSandbox: true.`
        );
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting ${timeoutMs}ms for Vite preview server at ${url}`);
}

export async function startPreviewServer(options?: {
  port?: number;
  repoRoot?: string;
  allowStaleDist?: boolean;
}): Promise<{ baseUrl: string; stop: () => void }> {
  const repoRoot = options?.repoRoot ?? process.cwd();
  const port = options?.port ?? DEFAULT_PROBE_PORT;
  const freshness = checkDistFreshness(repoRoot);

  if (!freshness.exists) {
    throw new Error('Missing dist/index.html. Run "npm run verify:fast" or "npm run build" first.');
  }
  if (freshness.staleFiles.length > 0 && !options?.allowStaleDist) {
    process.stderr.write(
      `[WARN] dist/ older than source edits (${freshness.staleFiles.slice(0, 4).join(', ')}). Rebuild dist/.\n`
    );
  }

  const baseUrl = `http://127.0.0.1:${port}`;
  const proc = spawn(
    './node_modules/.bin/vite',
    ['preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: repoRoot, stdio: 'ignore', detached: false }
  );

  const stop = (): void => {
    if (proc.exitCode === null && !proc.killed) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // Ignore already-terminated child
      }
    }
  };
  process.on('exit', stop);
  process.on('SIGINT', () => {
    stop();
    process.exit(130);
  });
  process.on('SIGTERM', () => {
    stop();
    process.exit(143);
  });

  try {
    await waitForHttpReady(baseUrl, proc);
    return { baseUrl, stop };
  } catch (err) {
    stop();
    throw err;
  }
}

export async function launchAgentBrowser(options?: {
  headless?: boolean;
  ignoreCertificateErrors?: boolean;
}): Promise<Browser> {
  const args: string[] = [...CHROME_LAUNCH_ARGS];
  if (options?.ignoreCertificateErrors) {
    args.push('--ignore-certificate-errors');
  }
  return chromium.launch({
    channel: 'chrome',
    headless: options?.headless ?? true,
    args,
  });
}

export async function createViewportContext(
  browser: Browser,
  preset: ViewportPreset
): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport: { width: preset.width, height: preset.height },
    deviceScaleFactor: preset.deviceScaleFactor,
    isMobile: preset.isMobile,
    hasTouch: preset.hasTouch,
    ignoreHTTPSErrors: true,
  });
  await context.addInitScript('globalThis.__name = function(target) { return target; };');
  return context;
}

/**
 * Injects simulated device safe-area insets into `--safe-*` CSS variables so tablet/phone
 * cutouts, notches, and home bars are audited directly in headless Chromium.
 */
export async function applySimulatedSafeArea(page: Page, inset: SafeAreaInsets): Promise<void> {
  await page.evaluate((sa) => {
    const root = document.documentElement;
    root.style.setProperty('--safe-top', `${sa.top}px`);
    root.style.setProperty('--safe-right', `${sa.right}px`);
    root.style.setProperty('--safe-bottom', `${sa.bottom}px`);
    root.style.setProperty('--safe-left', `${sa.left}px`);
  }, inset);
}

export interface ViewportAuditReport {
  viewport: string;
  width: number;
  height: number;
  docOverflowPx: number;
  canvasAreaRatio: number;
  smallHitboxes: string[];
  bezelViolations: string[];
  outOfBoundsControls: string[];
  passed: boolean;
}

/**
 * Audits DOM overflow, child-ergonomic hitbox floors (`>= 56px` tablet / `>= 48px` phone),
 * `BEZEL-GUARD-01` left/right inset clearance, canvas dominance, and zero clipped controls.
 */
export async function auditViewportGeometry(
  page: Page,
  viewportLabel = 'custom'
): Promise<ViewportAuditReport> {
  return page.evaluate((label) => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const docOverflowPx = Math.max(0, Math.round(document.documentElement.scrollWidth - width));
    const isTabletOrDesktop = Math.min(width, height) >= 700;
    const minHitbox = isTabletOrDesktop ? 56 : 48;
    const minBezel = width <= 320 ? 15 : 19;

    const smallHitboxes: string[] = [];
    const bezelViolations: string[] = [];
    const outOfBoundsControls: string[] = [];

    if (document.documentElement.scrollHeight > height + 1 || Math.round(window.scrollY) > 0) {
      outOfBoundsControls.push('doc-vertical-scroll');
    }

    const canvasEl = document.getElementById('studio-canvas');
    let canvasAreaRatio = 0;
    if (canvasEl) {
      const cr = canvasEl.getBoundingClientRect();
      canvasAreaRatio = Number(((cr.width * cr.height) / (width * height)).toFixed(3));
    }

    const controls = document.querySelectorAll<HTMLElement>('[data-touch-role="primary"]');
    for (const ctrl of controls) {
      if (ctrl.closest('[hidden]')) continue;
      const cs = getComputedStyle(ctrl);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = ctrl.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;

      const tag = ctrl.id ? `#${ctrl.id}` : ctrl.getAttribute('aria-label') || ctrl.tagName.toLowerCase();
      if (r.width < minHitbox - 0.5 || r.height < minHitbox - 0.5) {
        smallHitboxes.push(`${tag}(${Math.round(r.width)}x${Math.round(r.height)}<${minHitbox})`);
      }

      // Skip overflow-scroll descendants on their scrollable axis
      let insideHScroll = false;
      let insideVScroll = false;
      let cur = ctrl.parentElement;
      while (cur) {
        const curStyle = getComputedStyle(cur);
        if (curStyle.overflowX === 'auto' || curStyle.overflowX === 'scroll') {
          insideHScroll = true;
        }
        if (curStyle.overflowY === 'auto' || curStyle.overflowY === 'scroll') {
          insideVScroll = true;
        }
        cur = cur.parentElement;
      }

      if (
        (!insideHScroll && (r.left < -1 || r.right > width + 1)) ||
        (!insideVScroll && (r.top < -1 || r.bottom > height + 1))
      ) {
        outOfBoundsControls.push(`clipped:${tag}`);
      }
      if (!insideHScroll && (r.left < minBezel || width - r.right < minBezel)) {
        bezelViolations.push(`edge:${tag}(l=${Math.round(r.left)},r=${Math.round(width - r.right)})`);
      }
    }

    const passed =
      docOverflowPx <= 0 &&
      smallHitboxes.length === 0 &&
      bezelViolations.length === 0 &&
      outOfBoundsControls.length === 0;

    return {
      viewport: label,
      width,
      height,
      docOverflowPx,
      canvasAreaRatio,
      smallHitboxes,
      bezelViolations,
      outOfBoundsControls,
      passed,
    };
  }, viewportLabel);
}

/**
 * Stitches `before -> during -> after` PNG buffers into a single <= 1.4 MB JPEG contact sheet
 * via an offscreen Playwright page so agents can `read_file` inspect every interactive transition.
 */
export async function saveActionFilmstrip(
  browser: Browser,
  frames: ReadonlyArray<{ label: string; png: Uint8Array }>,
  outPath: string
): Promise<{ path: string; bytes: number }> {
  mkdirSync(resolve(outPath, '..'), { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 520 }, deviceScaleFactor: 1 });
  try {
    const cardsHtml = frames
      .map((f) => {
        const b64 = Buffer.from(f.png).toString('base64');
        return `<figure style="margin:0;flex:1;min-width:0;background:#fffdf9;border:2px solid #decbb3;border-radius:12px;padding:8px;display:flex;flex-direction:column;gap:6px;">
          <figcaption style="font:700 14px system-ui,sans-serif;color:#2d241c;text-align:center;">${f.label}</figcaption>
          <img src="data:image/png;base64,${b64}" style="width:100%;height:auto;max-height:430px;object-fit:contain;border-radius:8px;background:#f2eae0;"/>
        </figure>`;
      })
      .join('');

    await page.setContent(
      `<!doctype html><html><body style="margin:0;padding:12px;background:#f2eae0;display:flex;gap:12px;align-items:stretch;">${cardsHtml}</body></html>`
    );

    let quality = 86;
    let buf = await page.screenshot({ type: 'jpeg', quality, fullPage: true });
    while (buf.byteLength > MAX_PREVIEW_BYTES && quality > 45) {
      quality -= 10;
      buf = await page.screenshot({ type: 'jpeg', quality, fullPage: true });
    }
    writeFileSync(outPath, buf);
    return { path: outPath, bytes: buf.byteLength };
  } finally {
    await page.close();
  }
}

export interface HarnessSessionContext {
  browser: Browser;
  baseUrl: string;
  outDir: string;
  runtimeErrors: string[];
  externalRequests: string[];
  openViewportPage: (preset: ViewportPreset) => Promise<{ context: BrowserContext; page: Page }>;
  saveScreenshot: (page: Page, filename: string) => Promise<string>;
}

export async function withHarnessSession<T>(
  options: {
    outDir?: string;
    useLan?: boolean;
    lanUrl?: string;
    port?: number;
    allowStaleDist?: boolean;
  },
  fn: (session: HarnessSessionContext) => Promise<T>
): Promise<T> {
  const outDir = resolve(options.outDir ?? join(process.cwd(), 'test-results', 'probe'));
  mkdirSync(outDir, { recursive: true });

  const server = options.useLan
    ? null
    : await startPreviewServer({ port: options.port, allowStaleDist: options.allowStaleDist });
  const baseUrl = options.useLan ? (options.lanUrl ?? DEFAULT_LAN_URL) : (server?.baseUrl ?? '');
  const browser = await launchAgentBrowser({ ignoreCertificateErrors: Boolean(options.useLan) });
  const runtimeErrors: string[] = [];
  const externalRequests: string[] = [];

  try {
    const openViewportPage = async (
      preset: ViewportPreset
    ): Promise<{ context: BrowserContext; page: Page }> => {
      const context = await createViewportContext(browser, preset);
      const page = await context.newPage();
      const allowedOrigin = new URL(baseUrl).origin;

      page.on('pageerror', (err) => runtimeErrors.push(`[${preset.name}] PAGEERROR: ${err.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          runtimeErrors.push(`[${preset.name}] CONSOLE_ERROR: ${msg.text()}`);
        }
      });
      page.on('request', (req) => {
        const reqUrl = req.url();
        if (reqUrl.startsWith('http://') || reqUrl.startsWith('https://')) {
          const origin = new URL(reqUrl).origin;
          if (origin !== allowedOrigin) {
            externalRequests.push(`[${preset.name}] EXTERNAL_REQ: ${reqUrl}`);
          }
        }
      });

      await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () =>
          Boolean(window.__STUDIO_DEBUG__) &&
          document.getElementById('app-shell')?.dataset.restored === 'true'
      );
      await applySimulatedSafeArea(page, preset.safeArea);
      await page.evaluate(() => document.fonts.ready);
      return { context, page };
    };

    const saveScreenshot = async (page: Page, filename: string): Promise<string> => {
      const cleanName = filename.endsWith('.jpg') ? filename : `${filename.replace(/\.png$/, '')}.jpg`;
      const fullPath = resolve(outDir, cleanName);
      mkdirSync(resolve(fullPath, '..'), { recursive: true });
      let quality = 86;
      let buf = await page.screenshot({ type: 'jpeg', quality });
      while (buf.byteLength > MAX_PREVIEW_BYTES && quality > 45) {
        quality -= 10;
        buf = await page.screenshot({ type: 'jpeg', quality });
      }
      writeFileSync(fullPath, buf);
      return fullPath;
    };

    return await fn({
      browser,
      baseUrl,
      outDir,
      runtimeErrors,
      externalRequests,
      openViewportPage,
      saveScreenshot,
    });
  } finally {
    await browser.close().catch(() => undefined);
    server?.stop();
  }
}
