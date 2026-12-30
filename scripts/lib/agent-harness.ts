/**
 * Reusable browser, preview-server, cross-platform viewport matrix, child-ergonomics geometry
 * auditor, and <= 1.4 MB JPEG filmstrip builder for PaperBeam (`AGENT-HARNESS-01`, `SELF-AUDIT-01`).
 */

import { type SpawnedChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from '@playwright/test';
import { auditThemeContrast, type ThemeContrastReport } from './contrast-audit';
import { auditPanelsScrollAndRadii } from './panel-radius-audit';
import {
  CHROME_LAUNCH_ARGS,
  captureTopBarRects,
  compareTopBarRects,
  DEFAULT_LAN_URL,
  DEFAULT_PROBE_PORT,
  DEFAULT_UX_AUDIT_PORT,
  MATRIX_VIEWPORT_KEYS,
  MAX_PREVIEW_BYTES,
  parseViewportSpec,
  QUICK_VIEWPORT_KEYS,
  type SafeAreaInsets,
  saveActionFilmstrip,
  saveGridContactSheet,
  type TopBarRects,
  VIEWPORT_PRESETS,
  type ViewportPreset,
} from './viewport-matrix';

export {
  auditThemeContrast,
  type Browser,
  type BrowserContext,
  CHROME_LAUNCH_ARGS,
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
  type ThemeContrastReport,
  type TopBarRects,
  VIEWPORT_PRESETS,
  type ViewportPreset,
};

export interface DistFreshnessStatus {
  exists: boolean;
  distMtimeMs: number;
  staleFiles: string[];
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

export async function applySimulatedSafeArea(page: Page, inset: SafeAreaInsets): Promise<void> {
  await page.evaluate((sa) => {
    const root = document.documentElement;
    root.style.setProperty('--safe-top', `${sa.top}px`);
    root.style.setProperty('--safe-right', `${sa.right}px`);
    root.style.setProperty('--safe-bottom', `${sa.bottom}px`);
    root.style.setProperty('--safe-left', `${sa.left}px`);
  }, inset);
}

export interface ViewportAuditOptions {
  state?: string;
  stateKind?: 'clean' | 'popover' | 'modal';
  checkReachability?: boolean;
}

export interface ViewportAuditReport {
  viewport: string;
  state?: string;
  width: number;
  height: number;
  appHeight: number;
  docOverflowPx: number;
  canvasAreaRatio: number;
  canvasAreaFloor: number;
  sheetFillRatio: number;
  backingArDrift: number;
  smallHitboxes: string[];
  bezelViolations: string[];
  outOfBoundsControls: string[];
  canvasOcclusions: string[];
  railClips: string[];
  gapViolations: string[];
  reachabilityViolations: string[];
  modalViolations: string[];
  passed: boolean;
}

/**
 * Audits all 8 responsive geometry & child-ergonomics invariants (`DOC-OVERFLOW-01`,
 * `CANVAS-OCCLUSION-01`, `RAIL-CLIP-01`, `TOUCH-ERGONOMICS-01`, `BEZEL-GUARD-01`,
 * `CANVAS-AREA-01`, `REACHABILITY-01`, `MODAL-CONTAINMENT-01`).
 */
export async function auditViewportGeometry(
  page: Page,
  viewportLabel = 'custom',
  options?: ViewportAuditOptions
): Promise<ViewportAuditReport> {
  const report = await page.evaluate(
    ({ label, opts }) => {
      const width = window.innerWidth;
      const height = window.innerHeight;
      const rootCs = getComputedStyle(document.documentElement);
      const appHeightRaw = rootCs.getPropertyValue('--app-height').trim();
      const appHeight = appHeightRaw.endsWith('px') ? Number.parseFloat(appHeightRaw) : height;
      const safeTop = Number.parseFloat(rootCs.getPropertyValue('--safe-top')) || 0;
      const safeLeft = Number.parseFloat(rootCs.getPropertyValue('--safe-left')) || 0;
      const safeRight = Number.parseFloat(rootCs.getPropertyValue('--safe-right')) || 0;

      const stateKind = opts?.stateKind ?? (document.querySelector('dialog[open]') ? 'modal' : 'clean');
      const isPhone = width <= 699 || (appHeight <= 450 && width > appHeight);
      const isPhoneLandscape = isPhone && width > appHeight;
      const isCompactTablet =
        !isPhone &&
        ((appHeight >= width && width >= 700 && width <= 920) ||
          (width > appHeight && width >= 700 && width <= 1180 && appHeight <= 760));
      const isTabletOrDesktop = Math.min(width, appHeight) >= 700 && !isCompactTablet;
      const minHitbox = isTabletOrDesktop ? 56 : isCompactTablet ? 46 : 44;
      const minGap = isTabletOrDesktop ? 12 : isCompactTablet ? 5 : 6;
      const compactEdge = isCompactTablet ? 10 : width <= 320 ? 8 : 10;
      const reqLeft = Math.max(isTabletOrDesktop ? 20 : compactEdge, safeLeft) - 1;
      const reqRight = Math.max(isTabletOrDesktop ? 20 : compactEdge, safeRight) - 1;

      const smallHitboxes: string[] = [];
      const bezelViolations: string[] = [];
      const outOfBoundsControls: string[] = [];
      const canvasOcclusions: string[] = [];
      const railClips: string[] = [];
      const gapViolations: string[] = [];
      const reachabilityViolations: string[] = [];
      const modalViolations: string[] = [];

      const docOverflowPx = Math.max(0, Math.round(document.documentElement.scrollWidth - width));
      if (
        document.documentElement.scrollHeight > Math.ceil(appHeight) + 1 ||
        Math.round(window.scrollY) > 0
      ) {
        outOfBoundsControls.push('doc-vertical-scroll');
      }

      const isVisible = (el: Element | null): el is HTMLElement => {
        if (!(el instanceof HTMLElement)) return false;
        if (el.closest('[hidden]')) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const tagOf = (el: Element): string =>
        el.id ? `#${el.id}` : el.getAttribute('aria-label') || el.tagName.toLowerCase();
      const intersect = (a: DOMRect, b: DOMRect): number =>
        Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
        Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

      const canvasEl = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
      const canvasRect = canvasEl ? canvasEl.getBoundingClientRect() : null;
      const stageRect = document.getElementById('canvas-stage')?.getBoundingClientRect() ?? null;
      const canvasAreaRatio = canvasRect
        ? Number(((canvasRect.width * canvasRect.height) / (width * appHeight)).toFixed(3))
        : 0;
      const stageAreaRatio = stageRect
        ? Number(((stageRect.width * stageRect.height) / (width * appHeight)).toFixed(3))
        : 0;
      const isPortraitCanvas = Boolean((canvasEl && canvasEl.height > canvasEl.width) || appHeight > width);
      const canvasAreaFloor =
        stateKind === 'clean'
          ? isPhoneLandscape
            ? 0.42
            : isPhone
              ? isPortraitCanvas
                ? width <= 320
                  ? 0.56
                  : 0.62
                : width <= 320
                  ? 0.48
                  : 0.52
              : isCompactTablet
                ? appHeight > width
                  ? 0.62
                  : 0.56
                : width < appHeight
                  ? 0.5
                  : 0.44
          : 0;
      let sheetFillRatio = 1;
      let backingArDrift = 0;
      if (stateKind === 'clean' && canvasRect && canvasRect.width > 40 && canvasRect.height > 40) {
        const dbg = window.__STUDIO_DEBUG__;
        const sheet = dbg?.getSheetClientRect?.();
        if (sheet && sheet.width > 20 && sheet.height > 20) {
          sheetFillRatio = Number(
            Math.max(sheet.width / canvasRect.width, sheet.height / canvasRect.height).toFixed(3)
          );
          if (dbg && (dbg.getZoom?.() ?? 1) <= 1.01 && sheetFillRatio < 0.94) {
            outOfBoundsControls.push(`SHEET-FILL-01(${sheetFillRatio.toFixed(3)}<0.94)`);
          }
        }
        if (canvasEl && canvasEl.width > 0 && canvasEl.height > 0) {
          const cssAr = canvasRect.width / canvasRect.height;
          const backAr = canvasEl.width / canvasEl.height;
          backingArDrift = Number((Math.max(cssAr / backAr, backAr / cssAr) - 1).toFixed(4));
          if (backingArDrift > 0.025) {
            outOfBoundsControls.push(`BACKING-AR-01(${backingArDrift.toFixed(4)}>0.025)`);
          }
        }
      }
      const stageAreaFloor =
        stateKind === 'clean'
          ? isTabletOrDesktop || isCompactTablet
            ? 0.4
            : isPhoneLandscape
              ? 0.36
              : 0.34
          : 0;
      if (stateKind === 'clean' && canvasAreaRatio < canvasAreaFloor) {
        outOfBoundsControls.push(`canvas-area(${canvasAreaRatio}<${canvasAreaFloor})`);
      }
      if (stateKind === 'clean' && stageAreaRatio < stageAreaFloor) {
        outOfBoundsControls.push(`stage-area(${stageAreaRatio}<${stageAreaFloor})`);
      }
      if (isPhone && !isPhoneLandscape && stateKind === 'clean' && stageRect) {
        const headerGap = Math.round(stageRect.top - safeTop);
        const hasPhoneHud = document.getElementById('folio-header')?.dataset.hasPhoneHud === 'true';
        if (!hasPhoneHud && headerGap > 72) {
          outOfBoundsControls.push(`mobile-chrome-budget(${headerGap}>72)`);
        }
        if (hasPhoneHud && canvasRect) {
          const canvasTopGap = Math.round(canvasRect.top - safeTop);
          if (canvasTopGap > 116) {
            outOfBoundsControls.push(`mobile-chrome-hud-budget(${canvasTopGap}>116)`);
          }
        }
      }

      const outside = (r: DOMRect, l: number, t: number, rLim: number, bLim: number, pad = 1): boolean =>
        r.left < l - pad || r.right > rLim + pad || r.top < t - pad || r.bottom > bLim + pad;

      // CANVAS-OCCLUSION-01
      const topBarEl = document.getElementById('top-calm-bar');
      const topBarRect = topBarEl?.getBoundingClientRect() ?? null;
      if (stateKind === 'clean' && canvasRect) {
        const chromeSelectors = [
          '#top-calm-bar',
          '#top-calm-bar [data-touch-role="primary"]',
          '#sheets-nav-pill',
          '#sheets-nav-pill [data-touch-role="primary"]',
          '#folio-header',
          '#folio-header [data-touch-role="primary"]',
          '#tool-rail',
          '#tool-rail [data-touch-role="primary"]',
          '#pan-rail-h',
          '#pan-rail-v',
          '#btn-redo',
          '#btn-stay-inside',
          '#btn-phone-zoom',
          '#btn-layers',
          ...(isPhone
            ? []
            : ['#color-tray-popover', '#crayon-rack', '#crayon-rack [data-touch-role="primary"]']),
        ];
        for (const el of document.querySelectorAll(chromeSelectors.join(', '))) {
          if (!isVisible(el) || el.closest('.paper-mat')) continue;
          const r = el.getBoundingClientRect();
          if (intersect(r, canvasRect) > 0.5) canvasOcclusions.push(`occludes-canvas:${tagOf(el)}`);
          if (stageRect && !el.closest('#canvas-stage')) {
            const area = intersect(r, stageRect);
            if (area > (el.closest('#studio-tabs') ? r.width * 3 : 0.5))
              canvasOcclusions.push(`occludes-stage:${tagOf(el)}`);
          }
        }
      } else if (stateKind === 'popover') {
        for (const pop of document.querySelectorAll<HTMLElement>('.desk-popover, #sticker-studio-drawer')) {
          if (
            ((pop.id === 'color-tray-popover' || pop.id === 'desk-menu-popover') && !isPhone) ||
            !isVisible(pop)
          ) {
            continue;
          }
          const pr = pop.getBoundingClientRect();
          if (topBarRect && intersect(pr, topBarRect) > 0.5)
            canvasOcclusions.push(`popover-occludes-topbar:#${pop.id}`);
          if (outside(pr, 0, 0, width, appHeight)) outOfBoundsControls.push(`popover-oob:#${pop.id}`);
          if (pop.scrollWidth > pop.clientWidth + 2)
            railClips.push(`popover-hscroll:#${pop.id}(${pop.scrollWidth}>${pop.clientWidth})`);
          if (!pop.dataset.allowScroll && pop.scrollHeight > pop.clientHeight + 2)
            railClips.push(`popover-unintended-vscroll:#${pop.id}(${pop.scrollHeight}>${pop.clientHeight})`);
          for (const child of pop.querySelectorAll('[data-touch-role="primary"], .popover-row > *')) {
            if (!isVisible(child)) continue;
            const scrollerParent = child.closest<HTMLElement>('[data-allow-scroll="y"]');
            const cr = child.getBoundingClientRect();
            const boundRect = scrollerParent ? scrollerParent.getBoundingClientRect() : pr;
            if (cr.left < boundRect.left - 1 || cr.right > boundRect.right + 1)
              railClips.push(`popover-child-clip:#${pop.id}>${tagOf(child)}`);
          }
        }
      }

      // RAIL-CLIP-01
      for (const railId of ['tool-rail', 'sheets-nav-pill', 'crayon-rack']) {
        const rail = document.getElementById(railId);
        if (!isVisible(rail)) continue;
        if (rail.scrollWidth > rail.clientWidth + 1)
          railClips.push(`hscroll:#${railId}(${rail.scrollWidth}>${rail.clientWidth})`);
        const vTol = railId === 'sheets-nav-pill' ? 3 : 1;
        if (rail.scrollHeight > rail.clientHeight + vTol)
          railClips.push(`vscroll:#${railId}(${rail.scrollHeight}>${rail.clientHeight})`);
        const rr = rail.getBoundingClientRect();
        for (const child of rail.children) {
          if (!isVisible(child)) continue;
          const cr = child.getBoundingClientRect();
          const liftTol = child.classList.contains('active') ? 5 : railId === 'sheets-nav-pill' ? 3 : 1;
          if (
            cr.left < rr.left - 1 ||
            cr.right > rr.right + 1 ||
            cr.top < rr.top - liftTol ||
            cr.bottom > rr.bottom + liftTol
          )
            railClips.push(`rail-clip:#${railId}>${tagOf(child)}`);
        }
      }

      // TOUCH-ERGONOMICS-01 & BEZEL-GUARD-01
      const openDialog = document.querySelector<HTMLDialogElement>('dialog[open]');
      const dialogCardRect = openDialog?.querySelector('.dialog-card')?.getBoundingClientRect() ?? null;
      const visibleControls: Array<{ el: HTMLElement; r: DOMRect; tag: string }> = [];

      for (const ctrl of document.querySelectorAll<HTMLElement>('[data-touch-role="primary"]')) {
        if (!isVisible(ctrl)) continue;
        const r = ctrl.getBoundingClientRect();
        const tag = tagOf(ctrl);
        visibleControls.push({ el: ctrl, r, tag });
        if (r.width < minHitbox - 0.5 || r.height < minHitbox - 0.5)
          smallHitboxes.push(`${tag}(${Math.round(r.width)}x${Math.round(r.height)}<${minHitbox})`);
        const scrollContainer = ctrl.closest<HTMLElement>('[data-allow-scroll="y"]');
        if (scrollContainer) {
          const sr = scrollContainer.getBoundingClientRect();
          if (r.left < sr.left - 1 || r.right > sr.right + 1) outOfBoundsControls.push(`clipped:${tag}`);
        } else {
          const inModalScroll = Boolean(
            openDialog &&
              ctrl.closest(
                '.coloring-pages-grid, .sticker-gallery-grid, .sticker-studio-body, .gallery-grid, .parent-gate-body, .tier-dialog-card, .fold-studio-body, .pattern-studio-body'
              )
          );
          if (inModalScroll && dialogCardRect) {
            if (r.left < dialogCardRect.left - 1 || r.right > dialogCardRect.right + 1)
              outOfBoundsControls.push(`clipped:${tag}`);
          } else if (outside(r, 0, 0, width, appHeight)) outOfBoundsControls.push(`clipped:${tag}`);
        }
        if (!openDialog && !ctrl.closest('dialog') && (r.left < reqLeft || width - r.right < reqRight)) {
          bezelViolations.push(`edge:${tag}(l=${Math.round(r.left)},r=${Math.round(width - r.right)})`);
        }
      }

      const byParent = new Map<HTMLElement, Array<{ el: HTMLElement; r: DOMRect; tag: string }>>();
      for (const item of visibleControls) {
        const parent = item.el.parentElement;
        if (!parent) continue;
        const list = byParent.get(parent) ?? [];
        list.push(item);
        byParent.set(parent, list);
      }
      for (const siblings of byParent.values()) {
        for (let i = 0; i < siblings.length; i++) {
          for (let j = i + 1; j < siblings.length; j++) {
            const [a, b] = [siblings[i], siblings[j]];
            if (intersect(a.r, b.r) > 0.5) {
              gapViolations.push(`overlap:${a.tag}+${b.tag}`);
              continue;
            }
            const shareRow = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 4;
            const shareCol = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 4;
            if (!shareRow && !shareCol) continue;
            const gap = Math.max(
              b.r.left - a.r.right,
              a.r.left - b.r.right,
              b.r.top - a.r.bottom,
              a.r.top - b.r.bottom
            );
            if (gap < minGap - 0.5) gapViolations.push(`gap:${a.tag}+${b.tag}(${gap.toFixed(1)}<${minGap})`);
          }
        }
      }
      if (stateKind === 'clean') {
        const nonModal = visibleControls.filter((c) => !c.el.closest('dialog'));
        for (let i = 0; i < nonModal.length; i++) {
          for (let j = i + 1; j < nonModal.length; j++) {
            if (intersect(nonModal[i].r, nonModal[j].r) > 0.5) {
              gapViolations.push(`overlap:${nonModal[i].tag}+${nonModal[j].tag}`);
            }
          }
        }
      }

      // REACHABILITY-01 & MODAL-CONTAINMENT-01
      if (opts?.checkReachability) {
        const modeIds = isPhone
          ? [
              'btn-sheets-ribbon',
              'btn-quick-new-sheet',
              'btn-clear-trigger',
              'btn-color-pot',
              'btn-active-brush',
              'btn-dock-mirror',
              'btn-dock-addons',
              'btn-paper-sheet',
              'btn-desk-menu',
            ]
          : isCompactTablet
            ? [
                'btn-sheets-ribbon',
                'btn-quick-new-sheet',
                'btn-clear-trigger',
                'btn-active-brush',
                'btn-dock-mirror',
                'btn-compact-stickers',
                'btn-compact-shapes',
                'btn-compact-cutout',
                'btn-paper-sheet',
                'btn-tier',
              ]
            : [
                'btn-sheets-ribbon',
                'btn-quick-new-sheet',
                'btn-clear-trigger',
                'btn-tablet-stickers',
                'btn-tablet-shapes',
                'btn-tablet-cutout',
                'btn-tablet-mirror',
                'btn-paper-sheet',
                'btn-tier',
              ];
        for (const id of modeIds) {
          if (!isVisible(document.getElementById(id))) reachabilityViolations.push(`missing-mode:#${id}`);
        }
        if (
          isVisible(document.getElementById('crayon-rack')) ||
          isVisible(document.getElementById('tier-color-controls'))
        ) {
          const whiteVisible = Array.from(document.querySelectorAll('[data-swatch-id="white"]')).some((el) =>
            isVisible(el)
          );
          if (!whiteVisible) {
            reachabilityViolations.push('missing-paper-white');
          }
        }
      }
      if ((isTabletOrDesktop || isCompactTablet) && stateKind === 'popover') {
        for (const pop of document.querySelectorAll<HTMLElement>('.desk-popover')) {
          if (!isVisible(pop) || pop.id === 'color-tray-popover' || pop.id === 'desk-menu-popover') {
            continue;
          }
          const pr = pop.getBoundingClientRect();
          const padR = Number.parseFloat(getComputedStyle(pop).paddingRight) || 0;
          let maxContentRight = pr.left;
          for (const el of pop.querySelectorAll<HTMLElement>('button, input, canvas, .tray-title')) {
            if (!isVisible(el) || el.classList.contains('done-pill-btn')) continue;
            maxContentRight = Math.max(maxContentRight, el.getBoundingClientRect().right);
          }
          const trailingDeadSpace = Math.round(pr.right - padR - maxContentRight);
          if (maxContentRight > pr.left && trailingDeadSpace > 100) {
            modalViolations.push(`popover-dead-space:${tagOf(pop)}(${trailingDeadSpace}px)`);
          }
        }
      }
      if (isTabletOrDesktop || isCompactTablet) {
        for (const pill of document.querySelectorAll<HTMLElement>('.folio-pill')) {
          if (!isVisible(pill)) continue;
          const br = Number.parseFloat(getComputedStyle(pill).borderTopLeftRadius) || 0;
          if (br > 16) {
            modalViolations.push(`folio-pill-radius:${tagOf(pill)}(${Math.round(br)}>16)`);
          }
        }
      }
      if (openDialog) {
        if (!dialogCardRect) {
          modalViolations.push(`missing-dialog-card:#${openDialog.id}`);
        } else {
          if (outside(dialogCardRect, 8, 8, width - 8, appHeight - 8, 1))
            modalViolations.push(`modal-oob:#${openDialog.id}`);
          const closeBtn = openDialog.querySelector(
            '[id^="btn-close-"], [aria-label*="Close"], #btn-confirm-clear-no'
          );
          if (!isVisible(closeBtn)) modalViolations.push(`modal-close-hidden:#${openDialog.id}`);
          else {
            const cr = closeBtn.getBoundingClientRect();
            if (cr.width < minHitbox - 0.5 || cr.height < minHitbox - 0.5)
              modalViolations.push(`modal-close-small:#${openDialog.id}`);
          }
          for (const cv of openDialog.querySelectorAll<HTMLCanvasElement>(
            '#fold-preview-canvas, #sticker-draw-canvas, #pattern-draw-canvas, .replay-canvas'
          )) {
            if (!isVisible(cv)) continue;
            const cr = cv.getBoundingClientRect();
            if (cr.width < 120 || cr.height < 120)
              modalViolations.push(`modal-canvas-small:#${cv.id || cv.className}`);
          }
          for (const btn of openDialog.querySelectorAll(
            '.picker-header button, .fold-bottom-actions button, .confirm-actions button'
          )) {
            if (!isVisible(btn)) continue;
            if (
              outside(
                btn.getBoundingClientRect(),
                dialogCardRect.left,
                dialogCardRect.top,
                dialogCardRect.right,
                dialogCardRect.bottom
              )
            ) {
              modalViolations.push(`modal-btn-clip:#${openDialog.id}>${tagOf(btn)}`);
            }
          }
        }
      }

      // Modal containment checks complete; panel/scroll/radius checks run below via auditPanelsScrollAndRadii.
      const passed =
        docOverflowPx <= 0 &&
        [
          smallHitboxes,
          bezelViolations,
          outOfBoundsControls,
          canvasOcclusions,
          railClips,
          gapViolations,
          reachabilityViolations,
          modalViolations,
        ].every((arr) => arr.length === 0);

      return {
        viewport: label,
        state: opts?.state,
        width,
        height,
        appHeight: Math.round(appHeight),
        docOverflowPx,
        canvasAreaRatio,
        canvasAreaFloor,
        sheetFillRatio,
        backingArDrift,
        smallHitboxes,
        bezelViolations,
        outOfBoundsControls,
        canvasOcclusions,
        railClips,
        gapViolations,
        reachabilityViolations,
        modalViolations,
        passed,
      };
    },
    { label: viewportLabel, opts: options }
  );
  const isPhone = report.width <= 699 || (report.appHeight <= 450 && report.width > report.appHeight);
  const panelViolations = await auditPanelsScrollAndRadii(page, isPhone);
  if (panelViolations.length > 0) {
    report.railClips.push(...panelViolations);
    report.passed =
      report.docOverflowPx <= 0 &&
      [
        report.smallHitboxes,
        report.bezelViolations,
        report.outOfBoundsControls,
        report.canvasOcclusions,
        report.railClips,
        report.gapViolations,
        report.reachabilityViolations,
        report.modalViolations,
      ].every((arr) => arr.length === 0);
  }
  return report;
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
