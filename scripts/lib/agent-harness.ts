/**
 * Reusable browser, preview-server, session lifecycle, bounded concurrency helpers,
 * and barrel re-exports for PaperBeam verification harnesses (`AGENT-HARNESS-01`, `SELF-AUDIT-01`).
 */

import { type SpawnedChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from '@playwright/test';
import {
  captureSheetFrame,
  MAX_PREVIEW_BYTES,
  saveActionFilmstrip,
  saveGridContactSheet,
  saveTileContactSheet,
  type TileContactSheetOptions,
  type TileSheetEntry,
} from './contact-sheet';
import { auditThemeContrast, type ThemeContrastReport } from './contrast-audit';
import {
  auditViewportGeometry,
  type ViewportAuditOptions,
  type ViewportAuditReport,
} from './viewport-geometry-audit';
import {
  CHROME_LAUNCH_ARGS,
  captureTopBarRects,
  compareTopBarRects,
  DEFAULT_LAN_URL,
  DEFAULT_PROBE_PORT,
  DEFAULT_UX_AUDIT_PORT,
  MATRIX_VIEWPORT_KEYS,
  parseViewportSpec,
  QUICK_VIEWPORT_KEYS,
  type SafeAreaInsets,
  type TopBarRects,
  VIEWPORT_PRESETS,
  type ViewportPreset,
} from './viewport-matrix';

export {
  auditThemeContrast,
  auditViewportGeometry,
  type Browser,
  type BrowserContext,
  CHROME_LAUNCH_ARGS,
  captureSheetFrame,
  captureTopBarRects,
  chromium,
  compareTopBarRects,
  DEFAULT_LAN_URL,
  DEFAULT_PROBE_PORT,
  DEFAULT_UX_AUDIT_PORT,
  MATRIX_VIEWPORT_KEYS,
  MAX_PREVIEW_BYTES,
  type Page,
  parseViewportSpec,
  QUICK_VIEWPORT_KEYS,
  type SafeAreaInsets,
  saveActionFilmstrip,
  saveGridContactSheet,
  saveTileContactSheet,
  type ThemeContrastReport,
  type TileContactSheetOptions,
  type TileSheetEntry,
  type TopBarRects,
  VIEWPORT_PRESETS,
  type ViewportAuditOptions,
  type ViewportAuditReport,
  type ViewportPreset,
};

export interface DistFreshnessStatus {
  exists: boolean;
  distMtimeMs: number;
  staleFiles: string[];
}

export function parseConcurrencyFlag(raw: string | undefined, defaultValue = 1): number {
  if (raw === undefined) return defaultValue;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`Invalid --concurrency "${raw}". Expected an integer between 1 and 4.`);
  }
  return Math.min(4, Math.max(1, parsed));
}

export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const limit = Math.max(1, Math.min(4, Math.floor(concurrency), items.length || 1));
  const results = new Array<R>(items.length);
  let cursor = 0;

  const runWorker = async (): Promise<void> => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

export function checkDistFreshness(repoRoot = process.cwd()): DistFreshnessStatus {
  const distIndex = resolve(repoRoot, 'dist', 'index.html');
  if (!existsSync(distIndex)) return { exists: false, distMtimeMs: 0, staleFiles: [] };
  const distMtimeMs = statSync(distIndex).mtimeMs;
  const staleFiles: string[] = [];
  const scanPath = (targetPath: string): void => {
    if (!existsSync(targetPath)) return;
    const st = statSync(targetPath);
    if (st.isFile()) {
      if (st.mtimeMs > distMtimeMs + 500) staleFiles.push(relative(repoRoot, targetPath));
      return;
    }
    if (st.isDirectory()) {
      for (const entry of readdirSync(targetPath, { withFileTypes: true }))
        scanPath(join(targetPath, entry.name));
    }
  };
  for (const p of ['index.html', 'src', 'public']) scanPath(resolve(repoRoot, p));
  return { exists: true, distMtimeMs, staleFiles };
}

async function waitForHttpReady(url: string, proc: SpawnedChildProcess, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (proc.exitCode !== null)
      throw new Error(`Vite preview exited prematurely (${proc.exitCode}) for ${url}.`);
    try {
      if ((await fetch(url)).ok) return;
    } catch (err) {
      const code = String(
        (err as { cause?: { code?: string }; code?: string })?.cause?.code ||
          (err as { code?: string })?.code ||
          err
      );
      if (code.includes('EPERM') || code.includes('EACCES')) {
        throw new Error(
          `Loopback socket blocked by restricted sandbox (${code}). Re-run outside the network sandbox.`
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
  if (!freshness.exists)
    throw new Error('Missing dist/index.html. Run "npm run verify:fast" or "npm run build" first.');
  if (freshness.staleFiles.length > 0 && !options?.allowStaleDist) {
    process.stderr.write(
      `[WARN] dist/ older than source edits (${freshness.staleFiles.slice(0, 4).join(', ')}). Rebuild dist/.\n`
    );
  }
  const baseUrl = `http://127.0.0.1:${port}`;
  const proc = spawn(
    './node_modules/.bin/vite',
    ['preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    {
      cwd: repoRoot,
      stdio: 'ignore',
      detached: false,
    }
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
  const args = options?.ignoreCertificateErrors
    ? [...CHROME_LAUNCH_ARGS, '--ignore-certificate-errors']
    : [...CHROME_LAUNCH_ARGS];
  return chromium.launch({ channel: 'chrome', headless: options?.headless ?? true, args });
}

export async function createViewportContext(
  browser: Browser,
  preset: ViewportPreset,
  options?: { allowServiceWorkers?: boolean }
): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport: { width: preset.width, height: preset.height },
    deviceScaleFactor: preset.deviceScaleFactor,
    isMobile: preset.isMobile,
    hasTouch: preset.hasTouch,
    ignoreHTTPSErrors: true,
    serviceWorkers: options?.allowServiceWorkers ? 'allow' : 'block',
  });
  await context.addInitScript('globalThis.__name = function(target) { return target; };');
  return context;
}

export async function applySimulatedSafeArea(page: Page, inset: SafeAreaInsets): Promise<void> {
  await page.evaluate((sa) => {
    const root = document.documentElement;
    root.style.setProperty('--safe-top', `${sa.top}px`);
    root.style.setProperty('--safe-right', `${sa.right}px`);
    root.style.setProperty('--safe-bottom', `${sa.bottom}px`);
    root.style.setProperty('--safe-left', `${sa.left}px`);
  }, inset);
}

export interface HarnessSessionContext {
  browser: Browser;
  baseUrl: string;
  outDir: string;
  runtimeErrors: string[];
  externalRequests: string[];
  openViewportPage: (preset: ViewportPreset) => Promise<{ context: BrowserContext; page: Page }>;
  saveScreenshot: (page: Page, filename: string) => Promise<string>;
  withSheetPage: <R>(fn: (sheetPage: Page) => Promise<R>) => Promise<R>;
  saveGridSheet: (
    entries: ReadonlyArray<{ label: string; png: Uint8Array; ok?: boolean }>,
    cols: number,
    outPath: string,
    title: string
  ) => Promise<{ path: string; bytes: number }>;
  saveFilmstrip: (
    frames: ReadonlyArray<{ label: string; png: Uint8Array }>,
    outPath: string
  ) => Promise<{ path: string; bytes: number }>;
}

export async function withHarnessSession<T>(
  options: {
    outDir?: string;
    useLan?: boolean;
    lanUrl?: string;
    port?: number;
    allowStaleDist?: boolean;
    allowServiceWorkers?: boolean;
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
  const sheetState: { page: Page | null } = { page: null };
  let sheetMutex: Promise<unknown> = Promise.resolve();

  const withSheetPage = <R>(task: (page: Page) => Promise<R>): Promise<R> => {
    const next = sheetMutex.then(async () => {
      if (!sheetState.page || sheetState.page.isClosed()) {
        sheetState.page = await browser.newPage({
          viewport: { width: 1440, height: 960 },
          deviceScaleFactor: 1,
        });
      }
      return task(sheetState.page);
    });
    sheetMutex = next.catch(() => undefined);
    return next;
  };

  try {
    const openViewportPage = async (
      preset: ViewportPreset
    ): Promise<{ context: BrowserContext; page: Page }> => {
      const context = await createViewportContext(browser, preset, {
        allowServiceWorkers: options.allowServiceWorkers,
      });
      const page = await context.newPage();
      const allowedOrigin = new URL(baseUrl).origin;
      page.on('pageerror', (err) => runtimeErrors.push(`[${preset.name}] PAGEERROR: ${err.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error') runtimeErrors.push(`[${preset.name}] CONSOLE_ERROR: ${msg.text()}`);
      });
      page.on('request', (req) => {
        const u = req.url();
        if ((u.startsWith('http://') || u.startsWith('https://')) && new URL(u).origin !== allowedOrigin) {
          externalRequests.push(`[${preset.name}] EXTERNAL_REQ: ${u}`);
        }
      });
      await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () =>
          Boolean(window.__STUDIO_DEBUG__) &&
          document.getElementById('app-shell')?.dataset.restored === 'true'
      );
      await applySimulatedSafeArea(page, preset.safeArea);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      });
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
    const saveGridSheet: HarnessSessionContext['saveGridSheet'] = (entries, cols, outPath, title) =>
      withSheetPage((sp) => saveGridContactSheet(sp, entries, cols, outPath, title));
    const saveFilmstrip: HarnessSessionContext['saveFilmstrip'] = (frames, outPath) =>
      withSheetPage((sp) => saveActionFilmstrip(sp, frames, outPath));

    return await fn({
      browser,
      baseUrl,
      outDir,
      runtimeErrors,
      externalRequests,
      openViewportPage,
      saveScreenshot,
      withSheetPage,
      saveGridSheet,
      saveFilmstrip,
    });
  } finally {
    await sheetState.page?.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
    server?.stop();
  }
}
