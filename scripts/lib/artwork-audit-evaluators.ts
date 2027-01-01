/**
 * Headless Chromium artwork evaluators for `scripts/artwork-audit.ts` (`ARTWORK-AUDIT-01`):
 * curated & procedural coloring batches, scene stamps, UI icon sprite, fold-cut modes,
 * curated vinyl stickers, and starter seamless patterns.
 */

import { SCENE_STAMPS } from '../../src/content/scene-stamps';
import { STARTER_PATTERNS } from '../../src/content/starter-patterns';
import { CURATED_STICKERS } from '../../src/content/starter-stickers';
import { MAX_PAINT_LAYERS_BY_TIER } from '../../src/core/constants';
import { FOLD_MODES_BY_TIER } from '../../src/core/fold-math';
import type { FoldCutOp, FoldMode } from '../../src/core/types';
import type { Page } from './agent-harness';
import type { ColoringBatchItem } from './artwork-audit-batches';
import type { TileSheetEntry } from './contact-sheet';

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

export async function evaluateColoringBatch(
  page: Page,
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

export async function evaluateStampsAndUiIcons(page: Page): Promise<{
  stampEntries: TileSheetEntry[];
  iconEntries: TileSheetEntry[];
  iconIssues: string[];
}> {
  return page.evaluate(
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
}

export async function evaluateFoldCutModes(page: Page): Promise<TileSheetEntry[]> {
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
  return foldEntries;
}

export async function evaluateCuratedStickers(page: Page): Promise<TileSheetEntry[]> {
  return page.evaluate((stickers) => {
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
}

export async function evaluateStarterPatterns(page: Page): Promise<TileSheetEntry[]> {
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
  return patternEntries;
}
