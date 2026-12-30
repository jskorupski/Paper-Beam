/**
 * Canonical 20-preset viewport matrix (`VIEWPORT-MATRIX-01`), parser, and `<= 1.4 MB`
 * JPEG contact-sheet / filmstrip renderers for PaperBeam (`AGENT-HARNESS-01`).
 */

import { Buffer } from 'node:buffer';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Browser, Page } from '@playwright/test';

export type TopBarRects = Record<string, { left: number; top: number; width: number; height: number }>;

export async function captureTopBarRects(page: Page): Promise<TopBarRects> {
  return page.evaluate(() => {
    const ids = [
      'btn-sheets-ribbon',
      'btn-quick-new-sheet',
      'btn-top-replay',
      'btn-tier',
      'btn-undo',
      'btn-redo',
      'btn-mute',
      'btn-parent-gate',
      'btn-desk-menu',
      'btn-clear-trigger',
    ];
    const out: Record<string, { left: number; top: number; width: number; height: number }> = {};
    for (const id of ids) {
      const el = document.getElementById(id);
      if (!el) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0)
        out[id] = { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    return out;
  });
}

export function compareTopBarRects(before: TopBarRects, after: TopBarRects, tolerancePx = 1): string[] {
  const shifts: string[] = [];
  for (const [id, b] of Object.entries(before)) {
    const a = after[id];
    if (!a) {
      shifts.push(`missing:#${id}`);
      continue;
    }
    const dx = Math.abs(a.left - b.left);
    const dy = Math.abs(a.top - b.top);
    if (dx > tolerancePx || dy > tolerancePx)
      shifts.push(`shift:#${id}(dx=${dx.toFixed(1)},dy=${dy.toFixed(1)})`);
  }
  return shifts;
}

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

const vp = (
  key: string,
  width: number,
  height: number,
  dpr: number,
  [top, right, bottom, left]: readonly [number, number, number, number],
  mobile = true
): ViewportPreset => ({
  name: `${key}-${width}x${height}`,
  width,
  height,
  isMobile: mobile,
  hasTouch: mobile,
  deviceScaleFactor: dpr,
  safeArea: { top, right, bottom, left },
});

/**
 * Canonical 20-preset `VIEWPORT-MATRIX-01` across iOS & Android phones and tablets + desktop,
 * plus legacy aliases (`iphone-pro`, `ipad-portrait`, `ipad-air`, `android-phone-landscape`).
 */
export const VIEWPORT_PRESETS: Record<string, ViewportPreset> = {
  'iphone-se': vp('iphone-se', 320, 568, 2, [0, 0, 0, 0]),
  'android-phone': vp('android-phone', 360, 800, 3, [24, 0, 24, 0]),
  'iphone-13-pro': vp('iphone-13-pro', 390, 844, 3, [47, 0, 34, 0]),
  'iphone-13-pro-safari': vp('iphone-13-pro-safari', 390, 715, 3, [0, 0, 0, 0]),
  's24-ultra-portrait': vp('s24-ultra-portrait', 412, 915, 3, [28, 0, 24, 0]),
  's24-ultra-chrome': vp('s24-ultra-chrome', 412, 783, 3, [0, 0, 0, 0]),
  'iphone-landscape': vp('iphone-landscape', 844, 390, 2, [0, 47, 21, 47]),
  's24-ultra-landscape': vp('s24-ultra-landscape', 915, 412, 3, [0, 28, 24, 28]),
  'ipad-mini-portrait': vp('ipad-mini-portrait', 744, 1133, 2, [24, 0, 20, 0]),
  'ipad-mini-landscape': vp('ipad-mini-landscape', 1133, 744, 2, [24, 0, 20, 0]),
  'ipad-landscape': vp('ipad-landscape', 1024, 768, 2, [24, 0, 20, 0]),
  'ipad-pro-portrait': vp('ipad-pro-portrait', 1024, 1366, 2, [24, 0, 20, 0]),
  'ipad-pro-landscape': vp('ipad-pro-landscape', 1366, 1024, 2, [24, 0, 20, 0]),
  'android-tablet': vp('android-tablet', 1280, 800, 2, [24, 0, 24, 0]),
  desktop: vp('desktop', 1280, 800, 2, [0, 0, 0, 0], false),
  'iphone-pro': vp('iphone-pro', 393, 852, 3, [47, 0, 21, 0]),
  'android-phone-landscape': vp('android-phone-landscape', 800, 360, 2, [0, 24, 16, 24]),
  'ipad-portrait': vp('ipad-portrait', 768, 1024, 2, [24, 0, 20, 0]),
  'ipad-air': vp('ipad-air', 1180, 820, 2, [24, 0, 20, 0]),
  'desktop-fhd': vp('desktop-fhd', 1920, 1080, 1, [0, 0, 0, 0], false),
  'desktop-ultrawide': vp('desktop-ultrawide', 2560, 1080, 1, [0, 0, 0, 0], false),
  'square-split': vp('square-split', 800, 800, 2, [0, 0, 0, 0], false),
  'ipad-split-half': vp('ipad-split-half', 507, 768, 2, [0, 0, 0, 0]),
  'narrow-tall': vp('narrow-tall', 375, 1024, 2, [0, 0, 0, 0]),
};

export const MATRIX_VIEWPORT_KEYS = [
  'iphone-se',
  'android-phone',
  'iphone-13-pro',
  'iphone-13-pro-safari',
  's24-ultra-portrait',
  's24-ultra-chrome',
  'iphone-landscape',
  's24-ultra-landscape',
  'ipad-mini-portrait',
  'ipad-mini-landscape',
  'ipad-landscape',
  'ipad-pro-portrait',
  'ipad-pro-landscape',
  'android-tablet',
  'desktop',
  'desktop-fhd',
  'desktop-ultrawide',
  'square-split',
  'ipad-split-half',
  'narrow-tall',
] as const;

export const QUICK_VIEWPORT_KEYS = [
  'ipad-mini-portrait',
  'ipad-landscape',
  'iphone-13-pro',
  'iphone-landscape',
  'iphone-se',
  'desktop',
] as const;

export function parseViewportSpec(spec: string): ViewportPreset[] {
  const trimmed = spec.trim().toLowerCase();
  if (!trimmed || trimmed === 'quick') return QUICK_VIEWPORT_KEYS.map((k) => VIEWPORT_PRESETS[k]);
  if (trimmed === 'matrix' || trimmed === 'all') return MATRIX_VIEWPORT_KEYS.map((k) => VIEWPORT_PRESETS[k]);
  const tokens = trimmed
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) throw new Error(`Invalid empty --viewports specification: "${spec}"`);
  return tokens.map((token) => {
    if (VIEWPORT_PRESETS[token]) return VIEWPORT_PRESETS[token];
    const dimMatch = token.match(/^(\d{2,4})x(\d{2,4})$/);
    if (dimMatch) {
      const [width, height] = [Number(dimMatch[1]), Number(dimMatch[2])];
      return vp('custom', width, height, 2, [0, 0, 0, 0], width < 1024 || height <= 500);
    }
    throw new Error(`Unknown viewport "${token}". Use "quick", "matrix", preset key, or WxH.`);
  });
}

export async function saveGridContactSheet(
  browser: Browser,
  entries: ReadonlyArray<{ label: string; png: Uint8Array; ok?: boolean }>,
  cols: number,
  outPath: string,
  title: string
): Promise<{ path: string; bytes: number }> {
  mkdirSync(resolve(outPath, '..'), { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
  try {
    const cards = entries
      .map((e) => {
        const b64 = Buffer.from(e.png).toString('base64');
        const border = e.ok === false ? '#D9452B' : '#DECBB3';
        return `<figure style="margin:0;background:#fffdf9;border:2px solid ${border};border-radius:10px;padding:6px;display:flex;flex-direction:column;gap:4px;">
          <figcaption style="font:700 12px system-ui,sans-serif;color:#2d241c;text-align:center;">${e.label}</figcaption>
          <img src="data:image/png;base64,${b64}" style="width:100%;height:210px;object-fit:contain;border-radius:6px;background:#f2eae0;"/>
        </figure>`;
      })
      .join('');
    await page.setContent(
      `<!doctype html><html><body style="margin:0;padding:12px;background:#f2eae0;font-family:system-ui,sans-serif;">
        <h1 style="margin:0 0 8px 0;font:800 15px system-ui,sans-serif;color:#2d241c;">${title}</h1>
        <div style="display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:8px;">${cards}</div>
      </body></html>`
    );
    let quality = 84;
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

export async function saveActionFilmstrip(
  browser: Browser,
  frames: ReadonlyArray<{ label: string; png: Uint8Array }>,
  outPath: string
): Promise<{ path: string; bytes: number }> {
  return saveGridContactSheet(browser, frames, frames.length, outPath, 'Action Filmstrip');
}
