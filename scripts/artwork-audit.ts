/**
 * PaperBeam Automated & Visual Artwork Audit (`ARTWORK-AUDIT-01`, port 4182).
 * Audits all 36 curated + 40 procedural SVG coloring pages (landscape, portrait, and adaptive
 * full-bleed aspect ratios), 24 Scene Stamps, UI SVG symbols, 6 Fold-Cut modes, 72 Curated
 * Stickers, and 12 Starter Patterns inside real headless Chromium, verifying:
 * - Zero edge clipping, sufficient closed fillable regions, healthy ink coverage, sky/ground separation
 * - Painter-order white occlusion keying (`lum >= 238 -> alpha = 0`)
 * - Produces <= 1.4 MB labeled JPEG contact sheets for visual inspection.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT } from '../src/core/constants';
import {
  launchAgentBrowser,
  saveTileContactSheet,
  startPreviewServer,
  type TileSheetEntry,
  VIEWPORT_PRESETS,
} from './lib/agent-harness';
import { type AdaptiveAuditSpec, buildColoringAuditBatches } from './lib/artwork-audit-batches';
import {
  type ColoringAuditEntry,
  evaluateColoringBatch,
  evaluateCuratedStickers,
  evaluateFoldCutModes,
  evaluateStampsAndUiIcons,
  evaluateStarterPatterns,
} from './lib/artwork-audit-evaluators';

export type { ColoringAuditEntry, TileSheetEntry };

function parseOutDir(argv: readonly string[]): string {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out-dir' && argv[i + 1]) {
      return resolve(argv[i + 1]);
    }
  }
  return resolve(process.cwd(), 'test-results', 'artwork-audit');
}

function toTileEntries(results: readonly ColoringAuditEntry[]): TileSheetEntry[] {
  return results.map((r) => ({
    label: r.title,
    sublabel: r.reason,
    dataUrl: r.thumbDataUrl,
    badgeOk: r.passed,
  }));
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
      serviceWorkers: 'block',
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

    await page.goto(server.baseUrl, { waitUntil: 'domcontentloaded' });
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

    // 2–5. Audit Stamps, UI Icons, Fold-Cut Modes, Curated Stickers & Starter Patterns
    const stampIconResults = await evaluateStampsAndUiIcons(page);
    const foldEntries = await evaluateFoldCutModes(page);
    const stickerEntries = await evaluateCuratedStickers(page);
    const patternEntries = await evaluateStarterPatterns(page);

    const sheetSpecs: Array<{
      entries: readonly TileSheetEntry[];
      cols: number;
      file: string;
      title: string;
      aspectRatio?: string;
    }> = [
      {
        entries: toTileEntries(coloringResults.slice(0, 18)),
        cols: 6,
        file: 'artwork-coloring-1.jpg',
        title: 'PaperBeam Artwork Audit — Coloring Pages (Animals, Fantasy, Nature)',
      },
      {
        entries: toTileEntries(coloringResults.slice(18, 36)),
        cols: 6,
        file: 'artwork-coloring-2.jpg',
        title: 'PaperBeam Artwork Audit — Coloring Pages (Space, Dinos & Ocean, Everyday)',
      },
      {
        entries: [...stampIconResults.stampEntries, ...foldEntries],
        cols: 6,
        file: 'artwork-stamps-and-folds.jpg',
        title: 'PaperBeam Artwork Audit — 24 Scene Stamps & 6 Fold-Cut Modes',
      },
      {
        entries: stampIconResults.iconEntries,
        cols: 8,
        file: 'artwork-ui-icons.jpg',
        title: 'PaperBeam Artwork Audit — Self-Hosted UI Icon Sprite',
      },
      {
        entries: stickerEntries,
        cols: 9,
        file: 'artwork-stickers.jpg',
        title: 'PaperBeam Artwork Audit — 72 Curated Vinyl Stickers (6 Themes)',
      },
      {
        entries: patternEntries,
        cols: 4,
        file: 'artwork-patterns.jpg',
        title: 'PaperBeam Artwork Audit — 12 Starter Patterns (2x2 Seamless Repeats)',
      },
      {
        entries: toTileEntries(proceduralResults),
        cols: 6,
        file: 'artwork-procedural.jpg',
        title: 'PaperBeam Artwork Audit — 40 Procedural Magic Surprise Subjects (4 Themes × 3 Tiers)',
      },
      {
        entries: toTileEntries(coloringPortraitResults.slice(0, 18)),
        cols: 6,
        file: 'artwork-coloring-portrait-1.jpg',
        title: 'PaperBeam Artwork Audit — Portrait Coloring Pages (1200×1600 · Animals, Fantasy, Nature)',
        aspectRatio: '3/4',
      },
      {
        entries: toTileEntries(coloringPortraitResults.slice(18, 36)),
        cols: 6,
        file: 'artwork-coloring-portrait-2.jpg',
        title:
          'PaperBeam Artwork Audit — Portrait Coloring Pages (1200×1600 · Space, Dinos & Ocean, Everyday)',
        aspectRatio: '3/4',
      },
      {
        entries: toTileEntries(proceduralPortraitResults),
        cols: 8,
        file: 'artwork-procedural-portrait.jpg',
        title: 'PaperBeam Artwork Audit — 40 Portrait Procedural Magic Surprise Subjects (1200×1600)',
        aspectRatio: '3/4',
      },
      ...adaptiveBatches.map(({ spec, results }) => ({
        entries: toTileEntries(results),
        cols: spec.cols,
        file: `artwork-${spec.id}.jpg`,
        title: `PaperBeam Artwork Audit — ${spec.label}`,
        aspectRatio: spec.aspectRatio,
      })),
    ];

    const sheetPage = await browser.newPage({
      viewport: { width: 1440, height: 960 },
      deviceScaleFactor: 1,
    });
    try {
      for (const spec of sheetSpecs) {
        const res = await saveTileContactSheet(sheetPage, spec.entries, {
          cols: spec.cols,
          outPath: join(outDir, spec.file),
          title: spec.title,
          aspectRatio: spec.aspectRatio,
        });
        sheets.push({ name: basename(res.path), ...res });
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
