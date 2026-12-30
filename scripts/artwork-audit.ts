/**
 * PaperBeam Automated & Visual Artwork Audit (`ARTWORK-AUDIT-01`, port 4182).
 * Audits all 36 SVG Coloring Pages, 24 Scene Stamps, UI SVG symbols, Fold-Cut modes
 * (plus Stickers & Patterns once M4 adds them) inside real headless Chromium, verifying:
 * - Zero edge clipping, sufficient closed fillable regions, healthy ink coverage
 * - Painter-order white occlusion keying (`lum >= 238 -> alpha = 0`)
 * - Produces <= 1.4 MB labeled JPEG contact sheets for visual inspection via `read_file`.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { SCENE_STAMPS } from '../src/content/scene-stamps';
import { STARTER_PATTERNS } from '../src/content/starter-patterns';
import { CURATED_STICKERS } from '../src/content/starter-stickers';
import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT, MAX_PAINT_LAYERS_BY_TIER } from '../src/core/constants';
import { FOLD_MODES_BY_TIER } from '../src/core/fold-math';
import type { FoldCutOp, FoldMode } from '../src/core/types';
import {
  launchAgentBrowser,
  MAX_PREVIEW_BYTES,
  startPreviewServer,
  VIEWPORT_PRESETS,
} from './lib/agent-harness';
import {
  type AdaptiveAuditSpec,
  buildColoringAuditBatches,
  type ColoringBatchItem,
} from './lib/artwork-audit-batches';

export interface ColoringAuditEntry {
  id: string;
  theme: string;
  title: string;
  inkFraction: number;
  edgeClipFraction: number;
  fillableRegions: number;
  passed: boolean;
  reason: string;
  thumbDataUrl: string;
}

export interface TileSheetEntry {
  label: string;
  sublabel?: string;
  dataUrl: string;
  badgeOk: boolean;
}

function parseOutDir(argv: readonly string[]): string {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out-dir' && argv[i + 1]) {
      return resolve(argv[i + 1]);
    }
  }
  return resolve(process.cwd(), 'test-results', 'artwork-audit');
}

async function evaluateColoringBatch(
  page: import('playwright').Page,
  pages: readonly ColoringBatchItem[],
  opts: {
    canvasW: number;
    canvasH: number;
    thumbW: number;
    thumbH: number;
    viewBoxW: number;
    viewBoxH: number;
    adaptive?: boolean;
  }
): Promise<ColoringAuditEntry[]> {
  return page.evaluate(
    async ({ items, canvasW, canvasH, thumbW, thumbH, viewBoxW, viewBoxH, adaptive }) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvasW;
      canvas.height = canvasH;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Failed acquiring canvas 2d');

      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = thumbW;
      thumbCanvas.height = thumbH;
      const tctx = thumbCanvas.getContext('2d');
      if (!tctx) throw new Error('Failed acquiring thumb canvas 2d');

      const results: ColoringAuditEntry[] = [];
      const labels = new Int32Array(canvasW * canvasH);
      const stack = new Int32Array(canvasW * canvasH);

      for (const p of items) {
        const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewBoxW} ${viewBoxH}" width="${canvasW}" height="${canvasH}">${p.svgBody}</svg>`;
        const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
        await new Promise<void>((res, rej) => {
          const img = new Image();
          img.onload = () => {
            ctx.clearRect(0, 0, canvasW, canvasH);
            ctx.drawImage(img, 0, 0, canvasW, canvasH);
            res();
          };
          img.onerror = () => rej(new Error(`SVG load fail: ${p.id}`));
          img.src = dataUrl;
        });

        const imgData = ctx.getImageData(0, 0, canvasW, canvasH);
        const d = imgData.data;
        // Run identical keyOutWhiteOcclusionFills logic
        for (let i = 0; i < d.length; i += 4) {
          const a = d[i + 3];
          if (a === 0) continue;
          const lum = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
          if (lum >= 238) {
            d[i] = 0;
            d[i + 1] = 0;
            d[i + 2] = 0;
            d[i + 3] = 0;
          } else if (lum > 56) {
            const cov = Math.max(0, Math.min(1, (242 - lum) / (242 - 37)));
            d[i] = 43;
            d[i + 1] = 36;
            d[i + 2] = 29;
            d[i + 3] = Math.round(a * cov);
          }
        }
        ctx.putImageData(imgData, 0, 0);

        let inkPixels = 0;
        let edgeClipPixels = 0;
        const margin = 12;
        for (let y = 0; y < canvasH; y++) {
          for (let x = 0; x < canvasW; x++) {
            const idx = y * canvasW + x;
            if (d[idx * 4 + 3] >= 96) {
              inkPixels++;
              if (x < margin || x >= canvasW - margin || y < margin || y >= canvasH - margin) {
                edgeClipPixels++;
              }
            }
          }
        }

        labels.fill(0);
        let regionCount = 0;
        const total = canvasW * canvasH;
        for (let i = 0; i < total; i++) {
          if (labels[i] !== 0 || d[i * 4 + 3] >= 96) continue;
          let sp = 0;
          let area = 0;
          labels[i] = 1;
          stack[sp++] = i;
          while (sp > 0) {
            const cur = stack[--sp];
            area++;
            const cx = cur % canvasW;
            const cy = (cur / canvasW) | 0;
            if (cx > 0 && labels[cur - 1] === 0 && d[(cur - 1) * 4 + 3] < 96) {
              labels[cur - 1] = 1;
              stack[sp++] = cur - 1;
            }
            if (cx + 1 < canvasW && labels[cur + 1] === 0 && d[(cur + 1) * 4 + 3] < 96) {
              labels[cur + 1] = 1;
              stack[sp++] = cur + 1;
            }
            if (cy > 0 && labels[cur - canvasW] === 0 && d[(cur - canvasW) * 4 + 3] < 96) {
              labels[cur - canvasW] = 1;
              stack[sp++] = cur - canvasW;
            }
            if (cy + 1 < canvasH && labels[cur + canvasW] === 0 && d[(cur + canvasW) * 4 + 3] < 96) {
              labels[cur + canvasW] = 1;
              stack[sp++] = cur + canvasW;
            }
          }
          if (area >= 48) regionCount++;
        }

        tctx.fillStyle = '#FCF9F2';
        tctx.fillRect(0, 0, thumbCanvas.width, thumbCanvas.height);
        tctx.drawImage(canvas, 0, 0, thumbCanvas.width, thumbCanvas.height);

        const inkFraction = inkPixels / total;
        const edgeClipFraction = edgeClipPixels / Math.max(1, inkPixels);
        const reasons: string[] = [];
        if (inkFraction < 0.006 || inkFraction > 0.25) reasons.push(`ink=${inkFraction.toFixed(3)}`);
        if (!adaptive && edgeClipFraction > 0.005)
          reasons.push(`clip=${(edgeClipFraction * 100).toFixed(1)}%`);
        if (regionCount < 4) reasons.push(`regions=${regionCount}`);
        if (adaptive) {
          // Verify sky (top row interior) and ground (bottom row interior) do not flood-leak across the horizon
          const isInk = (x: number, y: number) => d[(y * canvasW + x) * 4 + 3] >= 96;
          const findSeed = (ys: number[], xs: number[]): number => {
            for (const y of ys) {
              for (const x of xs) {
                if (!isInk(x, y)) return y * canvasW + x;
              }
            }
            return -1;
          };
          const topY = Math.max(6, Math.round(canvasH * 0.04));
          const botY = Math.min(canvasH - 7, Math.round(canvasH * 0.96));
          const sampleXs = [
            Math.round(canvasW * 0.06),
            Math.round(canvasW * 0.94),
            Math.round(canvasW * 0.14),
            Math.round(canvasW * 0.86),
          ];
          const topSeed = findSeed([topY, topY + 6], sampleXs);
          const botSeed = findSeed([botY, botY - 6], sampleXs);
          if (topSeed >= 0 && botSeed >= 0) {
            labels.fill(0);
            let sp = 0;
            labels[topSeed] = 2;
            stack[sp++] = topSeed;
            while (sp > 0) {
              const cur = stack[--sp];
              if (cur === botSeed) break;
              const cx = cur % canvasW;
              const cy = (cur / canvasW) | 0;
              if (cx > 0 && labels[cur - 1] === 0 && d[(cur - 1) * 4 + 3] < 96) {
                labels[cur - 1] = 2;
                stack[sp++] = cur - 1;
              }
              if (cx + 1 < canvasW && labels[cur + 1] === 0 && d[(cur + 1) * 4 + 3] < 96) {
                labels[cur + 1] = 2;
                stack[sp++] = cur + 1;
              }
              if (cy > 0 && labels[cur - canvasW] === 0 && d[(cur - canvasW) * 4 + 3] < 96) {
                labels[cur - canvasW] = 2;
                stack[sp++] = cur - canvasW;
              }
              if (cy + 1 < canvasH && labels[cur + canvasW] === 0 && d[(cur + canvasW) * 4 + 3] < 96) {
                labels[cur + canvasW] = 2;
                stack[sp++] = cur + canvasW;
              }
            }
            if (labels[botSeed] === 2) reasons.push('sky-ground-leak');
          }
        }

        results.push({
          id: p.id,
          theme: p.theme,
          title: p.title,
          inkFraction,
          edgeClipFraction,
          fillableRegions: regionCount,
          passed: reasons.length === 0,
          reason: reasons.length === 0 ? `${regionCount} reg` : reasons.join(', '),
          thumbDataUrl: thumbCanvas.toDataURL('image/png'),
        });
      }
      return results;
    },
    { items: pages, ...opts }
  );
}

async function saveGridContactSheet(
  page: import('playwright').Page,
  entries: readonly TileSheetEntry[],
  cols: number,
  outPath: string,
  title: string,
  aspectRatio = '4/3'
): Promise<{ path: string; bytes: number }> {
  const cards = entries
    .map((e) => {
      const border = e.badgeOk ? '#D6C5AE' : '#D9452B';
      return `<figure style="margin:0;background:#FFFDF9;border:2px solid ${border};border-radius:10px;padding:6px;display:flex;flex-direction:column;gap:4px;">
        <img src="${e.dataUrl}" style="width:100%;aspect-ratio:${aspectRatio};object-fit:contain;background:#FCF9F2;border-radius:6px;"/>
        <figcaption style="font:700 11px/1.2 system-ui,sans-serif;color:#2D241C;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${e.label}${e.sublabel ? ` (${e.sublabel})` : ''}</figcaption>
      </figure>`;
    })
    .join('');

  await page.setViewportSize({ width: 1440, height: 960 });
  await page.setContent(`<!doctype html><html><body style="margin:0;padding:12px;background:#F2EAE0;font-family:system-ui,sans-serif;">
    <h1 style="margin:0 0 10px 0;font:800 16px system-ui,sans-serif;color:#2D241C;">${title}</h1>
    <div style="display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:8px;">${cards}</div>
  </body></html>`);

  let quality = 86;
  let buf = await page.screenshot({ type: 'jpeg', quality, fullPage: true });
  while (buf.byteLength > MAX_PREVIEW_BYTES && quality > 45) {
    quality -= 10;
    buf = await page.screenshot({ type: 'jpeg', quality, fullPage: true });
  }
  writeFileSync(outPath, buf);
  return { path: outPath, bytes: buf.byteLength };
}

async function main(): Promise<void> {
  const outDir = parseOutDir(process.argv.slice(2));
  mkdirSync(outDir, { recursive: true });

  const server = await startPreviewServer({ port: 4182 });
  const browser = await launchAgentBrowser();
  const sheets: { name: string; path: string; bytes: number }[] = [];

  try {
    const context = await browser.newContext({
      viewport: { width: VIEWPORT_PRESETS.desktop.width, height: VIEWPORT_PRESETS.desktop.height },
      deviceScaleFactor: 1,
    });
    await context.addInitScript('globalThis.__name = function(target) { return target; };');
    const page = await context.newPage();
    const externalRequests: string[] = [];
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(server.baseUrl) || url.startsWith('data:') || url.startsWith('blob:')) {
        return route.continue();
      }
      externalRequests.push(url);
      return route.abort('blockedbyclient');
    });

    await page.goto(server.baseUrl, { waitUntil: 'networkidle' });
    await page.waitForFunction(
      () =>
        Boolean(window.__STUDIO_DEBUG__) && document.getElementById('app-shell')?.dataset.restored === 'true'
    );

    const batches = buildColoringAuditBatches();

    // 1a. Audit all 36 Curated Coloring Pages in landscape (800x600) & portrait (600x800)
    const coloringResults = await evaluateColoringBatch(page, batches.curatedLandscape, {
      canvasW: 800,
      canvasH: 600,
      thumbW: 360,
      thumbH: 270,
      viewBoxW: ARTBOARD_LANDSCAPE.width,
      viewBoxH: ARTBOARD_LANDSCAPE.height,
    });
    const coloringPortraitResults = await evaluateColoringBatch(page, batches.curatedPortrait, {
      canvasW: 600,
      canvasH: 800,
      thumbW: 270,
      thumbH: 360,
      viewBoxW: ARTBOARD_PORTRAIT.width,
      viewBoxH: ARTBOARD_PORTRAIT.height,
    });

    // 1b. Audit all 40 Procedural Surprise Subjects across landscape (800x600) & portrait (600x800)
    const proceduralResults = await evaluateColoringBatch(page, batches.proceduralLandscape, {
      canvasW: 800,
      canvasH: 600,
      thumbW: 360,
      thumbH: 270,
      viewBoxW: ARTBOARD_LANDSCAPE.width,
      viewBoxH: ARTBOARD_LANDSCAPE.height,
    });
    const proceduralPortraitResults = await evaluateColoringBatch(page, batches.proceduralPortrait, {
      canvasW: 600,
      canvasH: 800,
      thumbW: 270,
      thumbH: 360,
      viewBoxW: ARTBOARD_PORTRAIT.width,
      viewBoxH: ARTBOARD_PORTRAIT.height,
    });

    // 1c. Audit adaptive full-bleed coloring compositions (tall phone, wide, ultrawide)
    const adaptiveBatches: Array<{ spec: AdaptiveAuditSpec; results: ColoringAuditEntry[] }> = [];
    for (const spec of batches.adaptiveSpecs) {
      const results = await evaluateColoringBatch(page, spec.items, {
        canvasW: spec.canvasW,
        canvasH: spec.canvasH,
        thumbW: spec.thumbW,
        thumbH: spec.thumbH,
        viewBoxW: spec.width,
        viewBoxH: spec.height,
        adaptive: true,
      });
      adaptiveBatches.push({ spec, results });
    }

    // 2. Audit all 24 Scene Stamps + UI SVG symbols + all 6 Fold-Cut Modes
    const stampIconResults = await page.evaluate(
      (stamps) => {
        const stampEntries: TileSheetEntry[] = [];
        const c = document.createElement('canvas');
        c.width = 160;
        c.height = 120;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Missing canvas ctx');

        for (const s of stamps) {
          ctx.fillStyle = '#FCF9F2';
          ctx.fillRect(0, 0, 160, 120);
          ctx.save();
          ctx.translate(32, 12);
          ctx.scale(0.96, 0.96);
          const path = new Path2D(s.pathData);
          ctx.fillStyle = '#E86A33';
          ctx.strokeStyle = '#2B241D';
          ctx.lineWidth = 4;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.fill(path);
          ctx.stroke(path);
          ctx.restore();

          const data = ctx.getImageData(0, 0, 160, 120).data;
          let darkOrOrange = 0;
          for (let i = 0; i < data.length; i += 4) {
            if (data[i] < 245 || data[i + 1] < 240) darkOrOrange++;
          }
          stampEntries.push({
            label: s.label,
            sublabel: s.theme,
            dataUrl: c.toDataURL('image/png'),
            badgeOk: darkOrOrange > 120,
          });
        }

        // Check every SVG symbol from index.html
        const symbolIds = Array.from(document.querySelectorAll('.sr-svg-sprite symbol')).map((el) => el.id);
        const iconIssues: string[] = [];
        const iconEntries: TileSheetEntry[] = [];
        for (const id of symbolIds) {
          const sym = document.getElementById(id);
          if (!sym || sym.innerHTML.trim().length < 8) {
            iconIssues.push(`Empty symbol #${id}`);
          }
          const viewBox = sym?.getAttribute('viewBox') ?? '0 0 24 24';
          const fill = sym?.getAttribute('fill') ?? 'none';
          const rawStroke = sym?.getAttribute('stroke');
          const strokeAttr = rawStroke
            ? `stroke="${rawStroke === 'currentColor' ? '#2D231B' : rawStroke}"`
            : '';
          const sw = sym?.getAttribute('stroke-width');
          const swAttr = sw ? `stroke-width="${sw}"` : '';
          const cap = sym?.getAttribute('stroke-linecap');
          const capAttr = cap ? `stroke-linecap="${cap}"` : '';
          const join = sym?.getAttribute('stroke-linejoin');
          const joinAttr = join ? `stroke-linejoin="${join}"` : '';
          const wrapped = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="96" height="96" color="#2D231B" fill="${fill}" ${strokeAttr} ${swAttr} ${capAttr} ${joinAttr}>${sym?.innerHTML ?? ''}</svg>`;
          iconEntries.push({
            label: id.replace(/^icon-/, ''),
            dataUrl: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(wrapped)}`,
            badgeOk: Boolean(sym && sym.innerHTML.trim().length >= 8),
          });
        }

        return { stampEntries, iconEntries, iconIssues };
      },
      SCENE_STAMPS.map((s) => ({ id: s.id, theme: s.theme, label: s.label, pathData: s.pathData }))
    );

    // 3. Render all 6 Fold-Cut Modes via real Studio app `stampFoldCutout`
    const foldEntries: TileSheetEntry[] = [];
    const sampleCuts: FoldCutOp[] = [
      { kind: 'punch', punch: 'heart', x: 430, y: 240, radius: 34 },
      { kind: 'punch', punch: 'star', x: 480, y: 310, radius: 30 },
    ];
    for (const mode of FOLD_MODES_BY_TIER.studio) {
      await page.evaluate(
        ({ m, cuts }: { m: FoldMode; cuts: FoldCutOp[] }) => {
          const dbg = window.__STUDIO_DEBUG__;
          dbg?.setTier('studio');
          dbg?.clearCanvasConfirmed();
          dbg?.stampFoldCutout(m, '#00AEEF', cuts);
        },
        { m: mode, cuts: sampleCuts }
      );
      const thumbUrl = await page.evaluate(() => {
        const src = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
        if (!src) return '';
        const t = document.createElement('canvas');
        t.width = 240;
        t.height = 180;
        const ctx = t.getContext('2d');
        ctx?.drawImage(src, 0, 0, t.width, t.height);
        return t.toDataURL('image/png');
      });
      foldEntries.push({
        label: mode,
        sublabel: `L=${MAX_PAINT_LAYERS_BY_TIER.studio}`,
        dataUrl: thumbUrl,
        badgeOk: thumbUrl.length > 200,
      });
    }

    // 4. Audit all 72 Curated Stickers (non-empty + zero edge clip)
    const stickerEntries = await page.evaluate((stickers) => {
      const entries: TileSheetEntry[] = [];
      const c = document.createElement('canvas');
      c.width = 128;
      c.height = 128;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Missing sticker canvas ctx');

      for (const s of stickers) {
        ctx.fillStyle = '#EADECD';
        ctx.fillRect(0, 0, 128, 128);
        ctx.save();
        ctx.translate(16, 16);
        ctx.scale(0.96, 0.96);
        const path = new Path2D(s.pathData);
        // Die-cut vinyl outer border halo
        ctx.strokeStyle = '#FFFDF9';
        ctx.lineWidth = 14;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke(path);
        ctx.fillStyle = s.fillHex;
        ctx.fill(path);
        ctx.strokeStyle = '#2B241D';
        ctx.lineWidth = 3.5;
        ctx.stroke(path);
        ctx.restore();

        const data = ctx.getImageData(0, 0, 128, 128).data;
        let inkPx = 0;
        let edgeClip = 0;
        for (let y = 0; y < 128; y++) {
          for (let x = 0; x < 128; x++) {
            const idx = (y * 128 + x) * 4;
            const isMat =
              Math.abs(data[idx] - 234) < 3 &&
              Math.abs(data[idx + 1] - 222) < 3 &&
              Math.abs(data[idx + 2] - 205) < 3;
            if (!isMat) {
              inkPx++;
              if (x < 3 || x >= 125 || y < 3 || y >= 125) edgeClip++;
            }
          }
        }
        entries.push({
          label: s.label,
          sublabel: s.theme,
          dataUrl: c.toDataURL('image/png'),
          badgeOk: inkPx > 140 && edgeClip / Math.max(1, inkPx) <= 0.01,
        });
      }
      return entries;
    }, CURATED_STICKERS);

    // 5. Audit all 12 Starter Patterns via real production `fillWithPattern` (2x2 seamless 512x512 crop)
    const patternEntries: TileSheetEntry[] = [];
    await page.evaluate(() => {
      window.__STUDIO_DEBUG__?.setTier('studio');
    });
    for (const pat of STARTER_PATTERNS) {
      const patResult = await page.evaluate(async (p) => {
        const dbg = window.__STUDIO_DEBUG__;
        dbg?.clearCanvasConfirmed();
        dbg?.fillWithPattern(p.id, 400, 300);
        // Wait for transient fill ripple animation to settle so the pattern sheet shows pure tile pixels
        await new Promise((r) => setTimeout(r, 320));
        const src = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
        if (!src) return { url: '', ok: false };
        const crop = document.createElement('canvas');
        crop.width = 256;
        crop.height = 256;
        const cctx = crop.getContext('2d', { willReadFrequently: true });
        if (!cctx) return { url: '', ok: false };
        // Crop 512x512 top-left corner downsampled to 256x256 -> displays full 2x2 repeating grid & seam!
        cctx.drawImage(src, 0, 0, 512, 512, 0, 0, 256, 256);
        const d = cctx.getImageData(0, 0, 256, 256).data;
        let minCh = 255;
        let maxCh = 0;
        for (let i = 0; i < d.length; i += 16) {
          minCh = Math.min(minCh, d[i], d[i + 1], d[i + 2]);
          maxCh = Math.max(maxCh, d[i], d[i + 1], d[i + 2]);
        }
        return { url: crop.toDataURL('image/png'), ok: maxCh - minCh > 15 };
      }, pat);
      patternEntries.push({
        label: pat.label,
        sublabel: pat.tiling,
        dataUrl: patResult.url,
        badgeOk: patResult.ok,
      });
    }

    // Save labeled <= 1.4 MB contact sheets on an offscreen sheet compositor page
    const sheetPage = await browser.newPage();
    try {
      const group1 = coloringResults.slice(0, 18).map((r) => ({
        label: r.title,
        sublabel: r.reason,
        dataUrl: r.thumbDataUrl,
        badgeOk: r.passed,
      }));
      const group2 = coloringResults.slice(18, 36).map((r) => ({
        label: r.title,
        sublabel: r.reason,
        dataUrl: r.thumbDataUrl,
        badgeOk: r.passed,
      }));

      const s1 = await saveGridContactSheet(
        sheetPage,
        group1,
        6,
        join(outDir, 'artwork-coloring-1.jpg'),
        'PaperBeam Artwork Audit — Coloring Pages (Animals, Fantasy, Nature)'
      );
      const s2 = await saveGridContactSheet(
        sheetPage,
        group2,
        6,
        join(outDir, 'artwork-coloring-2.jpg'),
        'PaperBeam Artwork Audit — Coloring Pages (Space, Dinos & Ocean, Everyday)'
      );
      const s3 = await saveGridContactSheet(
        sheetPage,
        [...stampIconResults.stampEntries, ...foldEntries],
        6,
        join(outDir, 'artwork-stamps-and-folds.jpg'),
        'PaperBeam Artwork Audit — 24 Scene Stamps & 6 Fold-Cut Modes'
      );
      const s4 = await saveGridContactSheet(
        sheetPage,
        stampIconResults.iconEntries,
        8,
        join(outDir, 'artwork-ui-icons.jpg'),
        'PaperBeam Artwork Audit — Self-Hosted UI Icon Sprite'
      );
      const s5 = await saveGridContactSheet(
        sheetPage,
        stickerEntries,
        9,
        join(outDir, 'artwork-stickers.jpg'),
        'PaperBeam Artwork Audit — 72 Curated Vinyl Stickers (6 Themes)'
      );
      const s6 = await saveGridContactSheet(
        sheetPage,
        patternEntries,
        4,
        join(outDir, 'artwork-patterns.jpg'),
        'PaperBeam Artwork Audit — 12 Starter Patterns (2x2 Seamless Repeats)'
      );
      const s7 = await saveGridContactSheet(
        sheetPage,
        proceduralResults.map((r) => ({
          label: r.title,
          sublabel: r.reason,
          dataUrl: r.thumbDataUrl,
          badgeOk: r.passed,
        })),
        6,
        join(outDir, 'artwork-procedural.jpg'),
        'PaperBeam Artwork Audit — 40 Procedural Magic Surprise Subjects (4 Themes × 3 Tiers)'
      );
      const s8 = await saveGridContactSheet(
        sheetPage,
        coloringPortraitResults.slice(0, 18).map((r) => ({
          label: r.title,
          sublabel: r.reason,
          dataUrl: r.thumbDataUrl,
          badgeOk: r.passed,
        })),
        6,
        join(outDir, 'artwork-coloring-portrait-1.jpg'),
        'PaperBeam Artwork Audit — Portrait Coloring Pages (1200×1600 · Animals, Fantasy, Nature)',
        '3/4'
      );
      const s9 = await saveGridContactSheet(
        sheetPage,
        coloringPortraitResults.slice(18, 36).map((r) => ({
          label: r.title,
          sublabel: r.reason,
          dataUrl: r.thumbDataUrl,
          badgeOk: r.passed,
        })),
        6,
        join(outDir, 'artwork-coloring-portrait-2.jpg'),
        'PaperBeam Artwork Audit — Portrait Coloring Pages (1200×1600 · Space, Dinos & Ocean, Everyday)',
        '3/4'
      );
      const s10 = await saveGridContactSheet(
        sheetPage,
        proceduralPortraitResults.map((r) => ({
          label: r.title,
          sublabel: r.reason,
          dataUrl: r.thumbDataUrl,
          badgeOk: r.passed,
        })),
        8,
        join(outDir, 'artwork-procedural-portrait.jpg'),
        'PaperBeam Artwork Audit — 40 Portrait Procedural Magic Surprise Subjects (1200×1600)',
        '3/4'
      );
      sheets.push(
        { name: basename(s1.path), ...s1 },
        { name: basename(s2.path), ...s2 },
        { name: basename(s3.path), ...s3 },
        { name: basename(s4.path), ...s4 },
        { name: basename(s5.path), ...s5 },
        { name: basename(s6.path), ...s6 },
        { name: basename(s7.path), ...s7 },
        { name: basename(s8.path), ...s8 },
        { name: basename(s9.path), ...s9 },
        { name: basename(s10.path), ...s10 }
      );
      for (const { spec, results } of adaptiveBatches) {
        const sa = await saveGridContactSheet(
          sheetPage,
          results.map((r) => ({
            label: r.title,
            sublabel: r.reason,
            dataUrl: r.thumbDataUrl,
            badgeOk: r.passed,
          })),
          spec.cols,
          join(outDir, `artwork-${spec.id}.jpg`),
          `PaperBeam Artwork Audit — ${spec.label}`,
          spec.aspectRatio
        );
        sheets.push({ name: basename(sa.path), ...sa });
      }
    } finally {
      await sheetPage.close();
    }

    const failedColoring = coloringResults.filter((r) => !r.passed);
    const failedColoringPortrait = coloringPortraitResults.filter((r) => !r.passed);
    const failedProcedural = proceduralResults.filter((r) => !r.passed);
    const failedProceduralPortrait = proceduralPortraitResults.filter((r) => !r.passed);
    const failedAdaptive = adaptiveBatches.flatMap(({ spec, results }) =>
      results.filter((r) => !r.passed).map((c) => ({ spec: spec.id, id: c.id, reason: c.reason }))
    );
    const failedStamps = stampIconResults.stampEntries.filter((s) => !s.badgeOk);
    const failedStickers = stickerEntries.filter((s) => !s.badgeOk);
    const failedPatterns = patternEntries.filter((p) => !p.badgeOk);
    const passed =
      externalRequests.length === 0 &&
      failedColoring.length === 0 &&
      failedColoringPortrait.length === 0 &&
      failedProcedural.length === 0 &&
      failedProceduralPortrait.length === 0 &&
      failedAdaptive.length === 0 &&
      failedStamps.length === 0 &&
      failedStickers.length === 0 &&
      failedPatterns.length === 0 &&
      stampIconResults.iconIssues.length === 0 &&
      foldEntries.every((f) => f.badgeOk);

    const summaryReport = {
      generatedAt: new Date().toISOString(),
      passed,
      coloringCount: coloringResults.length,
      failedColoring: failedColoring.map((c) => ({ id: c.id, reason: c.reason })),
      coloringPortraitCount: coloringPortraitResults.length,
      failedColoringPortrait: failedColoringPortrait.map((c) => ({ id: c.id, reason: c.reason })),
      proceduralCount: proceduralResults.length,
      failedProcedural: failedProcedural.map((c) => ({ id: c.id, reason: c.reason })),
      proceduralPortraitCount: proceduralPortraitResults.length,
      failedProceduralPortrait: failedProceduralPortrait.map((c) => ({ id: c.id, reason: c.reason })),
      adaptiveCount: adaptiveBatches.reduce((sum, b) => sum + b.results.length, 0),
      failedAdaptive,
      stampCount: stampIconResults.stampEntries.length,
      failedStamps: failedStamps.map((s) => s.label),
      stickerCount: stickerEntries.length,
      failedStickers: failedStickers.map((s) => s.label),
      patternCount: patternEntries.length,
      failedPatterns: failedPatterns.map((p) => p.label),
      iconCount: stampIconResults.iconEntries.length,
      iconIssues: stampIconResults.iconIssues,
      foldCount: foldEntries.length,
      sheets,
    };
    writeFileSync(
      join(outDir, 'artwork-audit-report.json'),
      `${JSON.stringify(summaryReport, null, 2)}\n`,
      'utf8'
    );

    process.stdout.write(
      `[artwork-audit] coloring=${coloringResults.length - failedColoring.length}/${coloringResults.length}, coloringPortrait=${coloringPortraitResults.length - failedColoringPortrait.length}/${coloringPortraitResults.length}, procedural=${proceduralResults.length - failedProcedural.length}/${proceduralResults.length}, proceduralPortrait=${proceduralPortraitResults.length - failedProceduralPortrait.length}/${proceduralPortraitResults.length}, adaptive=${summaryReport.adaptiveCount - failedAdaptive.length}/${summaryReport.adaptiveCount}, stamps=${stampIconResults.stampEntries.length - failedStamps.length}/${stampIconResults.stampEntries.length}, stickers=${stickerEntries.length - failedStickers.length}/${stickerEntries.length}, patterns=${patternEntries.length - failedPatterns.length}/${patternEntries.length}, icons=${stampIconResults.iconEntries.length}, folds=${foldEntries.length}, passed=${passed}\n`
    );
    if (!passed) {
      throw new Error(
        `Artwork audit failed: ${JSON.stringify({
          failedColoring: summaryReport.failedColoring,
          failedColoringPortrait: summaryReport.failedColoringPortrait,
          failedProcedural: summaryReport.failedProcedural,
          failedProceduralPortrait: summaryReport.failedProceduralPortrait,
          failedAdaptive: summaryReport.failedAdaptive,
        })}`
      );
    }
  } finally {
    await browser.close();
    server.stop();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
