/**
 * Unified `<= 1.4 MB` JPEG contact-sheet, tile-grid, and action-filmstrip compositor
 * for PaperBeam verification harnesses (`AGENT-HARNESS-01`, `ARTWORK-AUDIT-01`).
 */

import { Buffer } from 'node:buffer';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Browser, Page } from '@playwright/test';

export const MAX_PREVIEW_BYTES = 1_400_000;

export interface TileSheetEntry {
  label: string;
  sublabel?: string;
  dataUrl: string;
  badgeOk: boolean;
}

export interface TileContactSheetOptions {
  cols: number;
  outPath: string;
  title: string;
  aspectRatio?: string;
  imgHeightPx?: number;
  imgBackground?: string;
  initialQuality?: number;
}

function detectImageMime(bytes: Uint8Array): 'image/jpeg' | 'image/png' {
  return bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : 'image/png';
}

function isPlaywrightBrowser(target: Browser | Page): target is Browser {
  return 'newPage' in target && typeof target.newPage === 'function';
}

/**
 * Captures a compact JPEG frame (`quality: 82`) for contact sheets and filmstrips
 * (avoids full-DPR PNG zlib compression overhead on intermediate probe/UX captures).
 */
export async function captureSheetFrame(page: Page, quality = 82): Promise<Uint8Array> {
  return page.screenshot({ type: 'jpeg', quality });
}

async function renderSheetToJpeg(
  page: Page,
  html: string,
  outPath: string,
  initialQuality = 86
): Promise<{ path: string; bytes: number }> {
  mkdirSync(resolve(outPath, '..'), { recursive: true });
  const vp = page.viewportSize();
  if (vp?.width !== 1440 || vp.height !== 960) {
    await page.setViewportSize({ width: 1440, height: 960 });
  }
  await page.setContent(html);
  let quality = initialQuality;
  let buf = await page.screenshot({ type: 'jpeg', quality, fullPage: true });
  while (buf.byteLength > MAX_PREVIEW_BYTES && quality > 45) {
    quality -= 10;
    buf = await page.screenshot({ type: 'jpeg', quality, fullPage: true });
  }
  writeFileSync(outPath, buf);
  return { path: outPath, bytes: buf.byteLength };
}

/**
 * Renders pre-encoded `data:` tile thumbnails into a labeled `<= 1.4 MB` JPEG contact sheet
 * on a caller-supplied compositor `Page` (used by `artwork-audit.ts` & `visual-harness.ts`).
 */
export async function saveTileContactSheet(
  page: Page,
  entries: readonly TileSheetEntry[],
  opts: TileContactSheetOptions
): Promise<{ path: string; bytes: number }> {
  const imgBg = opts.imgBackground ?? '#FCF9F2';
  const imgSizing = opts.imgHeightPx
    ? `height:${opts.imgHeightPx}px`
    : `aspect-ratio:${opts.aspectRatio ?? '4/3'}`;
  const cards = entries
    .map((e) => {
      const border = e.badgeOk ? '#D6C5AE' : '#D9452B';
      const caption = e.sublabel ? `${e.label} (${e.sublabel})` : e.label;
      return `<figure style="margin:0;background:#FFFDF9;border:2px solid ${border};border-radius:10px;padding:6px;display:flex;flex-direction:column;gap:4px;">
        <img src="${e.dataUrl}" style="width:100%;${imgSizing};object-fit:contain;background:${imgBg};border-radius:6px;"/>
        <figcaption style="font:700 11px/1.2 system-ui,sans-serif;color:#2D241C;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${caption}</figcaption>
      </figure>`;
    })
    .join('');

  const html = `<!doctype html><html><body style="margin:0;padding:12px;background:#F2EAE0;font-family:system-ui,sans-serif;">
    <h1 style="margin:0 0 10px 0;font:800 16px system-ui,sans-serif;color:#2D241C;">${opts.title}</h1>
    <div style="display:grid;grid-template-columns:repeat(${opts.cols},minmax(0,1fr));gap:8px;">${cards}</div>
  </body></html>`;

  return renderSheetToJpeg(page, html, opts.outPath, opts.initialQuality ?? 86);
}

/**
 * Renders raw PNG or JPEG screenshot buffers (auto-detected via `0xFF 0xD8` JPEG magic bytes)
 * into a labeled `<= 1.4 MB` JPEG contact sheet. Accepts either a `Browser` (creates/closes a
 * temporary page) or a reusable compositor `Page`.
 */
export async function saveGridContactSheet(
  browserOrPage: Browser | Page,
  entries: ReadonlyArray<{ label: string; png: Uint8Array; ok?: boolean }>,
  cols: number,
  outPath: string,
  title: string
): Promise<{ path: string; bytes: number }> {
  const ownsPage = isPlaywrightBrowser(browserOrPage);
  const page = ownsPage
    ? await browserOrPage.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 })
    : browserOrPage;
  try {
    const cards = entries
      .map((e) => {
        const mime = detectImageMime(e.png);
        const b64 = Buffer.from(e.png).toString('base64');
        const border = e.ok === false ? '#D9452B' : '#DECBB3';
        return `<figure style="margin:0;background:#fffdf9;border:2px solid ${border};border-radius:10px;padding:6px;display:flex;flex-direction:column;gap:4px;">
          <figcaption style="font:700 12px system-ui,sans-serif;color:#2d241c;text-align:center;">${e.label}</figcaption>
          <img src="data:${mime};base64,${b64}" style="width:100%;height:210px;object-fit:contain;border-radius:6px;background:#f2eae0;"/>
        </figure>`;
      })
      .join('');

    const html = `<!doctype html><html><body style="margin:0;padding:12px;background:#f2eae0;font-family:system-ui,sans-serif;">
      <h1 style="margin:0 0 8px 0;font:800 15px system-ui,sans-serif;color:#2d241c;">${title}</h1>
      <div style="display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:8px;">${cards}</div>
    </body></html>`;

    return await renderSheetToJpeg(page, html, outPath, 84);
  } finally {
    if (ownsPage) await page.close();
  }
}

export async function saveActionFilmstrip(
  browserOrPage: Browser | Page,
  frames: ReadonlyArray<{ label: string; png: Uint8Array }>,
  outPath: string
): Promise<{ path: string; bytes: number }> {
  return saveGridContactSheet(browserOrPage, frames, frames.length, outPath, 'Action Filmstrip');
}
