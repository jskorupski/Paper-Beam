/**
 * PaperBeam Visual Harness & Golden Contact Sheet Generator (`scripts/visual-harness.ts`, port 4179).
 * Captures all 23 deterministic golden scenarios across mobile, tablet, and desktop viewports
 * via `withHarnessSession`, outputting labeled <= 1.4 MB JPEG contact sheets
 * (`visual-goldens-1..3.jpg`), PNG frames (`frames/*.png`), and `visual-harness-report.json`.
 */

import { Buffer } from 'node:buffer';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import {
  MAX_PREVIEW_BYTES,
  saveTileContactSheet,
  type TileSheetEntry,
  VIEWPORT_PRESETS,
  type ViewportPreset,
  withHarnessSession,
} from './lib/agent-harness';
import { GOLDEN_SCENARIOS } from './lib/visual-harness-scenarios';

export const DEFAULT_VISUAL_HARNESS_PORT = 4179;
const DETERMINISTIC_SEED = 1337;

interface VisualGoldenResult {
  id: string;
  project: string;
  viewport: string;
  pngPath: string;
  bytes: number;
  passed: boolean;
}

function parseCli(argv: readonly string[]): { outDir: string; port: number } {
  let outDir = resolve(process.cwd(), 'test-results', 'visual-harness');
  let port = DEFAULT_VISUAL_HARNESS_PORT;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--out-dir' && next) {
      outDir = resolve(next);
      i++;
    } else if (arg === '--port' && next) {
      port = Number(next);
      if (!Number.isFinite(port) || port <= 0) {
        throw new Error(`Invalid --port value: "${next}"`);
      }
      i++;
    } else {
      throw new Error(`Unknown or incomplete CLI flag: "${arg}"`);
    }
  }
  return { outDir, port };
}

async function main(): Promise<void> {
  const opts = parseCli(process.argv.slice(2));
  const framesDir = join(opts.outDir, 'frames');
  mkdirSync(framesDir, { recursive: true });

  await withHarnessSession({ outDir: opts.outDir, port: opts.port }, async (session) => {
    const results: VisualGoldenResult[] = [];
    const tileEntries: TileSheetEntry[] = [];

    for (const scenario of GOLDEN_SCENARIOS) {
      const preset: ViewportPreset | undefined = VIEWPORT_PRESETS[scenario.presetKey];
      if (!preset) {
        throw new Error(`Missing viewport preset "${scenario.presetKey}" for "${scenario.id}"`);
      }

      const { context, page } = await session.openViewportPage(preset);
      try {
        await page.emulateMedia({ colorScheme: 'light' });
        await page.evaluate((seed) => {
          window.__STUDIO_DEBUG__?.setSeed(seed);
          window.__STUDIO_DEBUG__?.closeModals();
        }, DETERMINISTIC_SEED);

        await scenario.run(page);
        const pngBuf = await page.screenshot({ type: 'png' });
        const pngPath = join(framesDir, `${scenario.project}__${scenario.id}.png`);
        writeFileSync(pngPath, pngBuf);

        const passed = pngBuf.byteLength > 1000;
        results.push({
          id: scenario.id,
          project: scenario.project,
          viewport: preset.name,
          pngPath,
          bytes: pngBuf.byteLength,
          passed,
        });
        tileEntries.push({
          label: scenario.id,
          sublabel: preset.name,
          dataUrl: `data:image/png;base64,${Buffer.from(pngBuf).toString('base64')}`,
          badgeOk: passed,
        });
      } finally {
        await context.close();
      }
    }

    const sheets: Array<{ name: string; path: string; bytes: number }> = [];
    await session.withSheetPage(async (sheetPage) => {
      const pageSize = 10;
      for (let i = 0; i < tileEntries.length; i += pageSize) {
        const idx = Math.floor(i / pageSize) + 1;
        const slice = tileEntries.slice(i, i + pageSize);
        const s = await saveTileContactSheet(sheetPage, slice, {
          cols: 3,
          outPath: join(opts.outDir, `visual-goldens-${idx}.jpg`),
          title: `PaperBeam Visual Goldens ${i + 1}–${i + slice.length} of ${tileEntries.length}`,
          imgHeightPx: 260,
          imgBackground: '#F2EAE0',
        });
        sheets.push({ name: basename(s.path), ...s });
      }
    });

    const totalSheetBytes = sheets.reduce((acc, s) => acc + s.bytes, 0);
    const expectedCount = GOLDEN_SCENARIOS.length;
    const passed =
      results.length === expectedCount &&
      results.every((r) => r.passed) &&
      sheets.every((s) => s.bytes <= MAX_PREVIEW_BYTES) &&
      session.runtimeErrors.length === 0 &&
      session.externalRequests.length === 0;

    const report = {
      generatedAt: new Date().toISOString(),
      port: opts.port,
      passed,
      totalGoldens: expectedCount,
      capturedGoldens: results.length,
      runtimeErrors: session.runtimeErrors,
      externalRequests: session.externalRequests,
      sheets,
      goldens: results,
    };
    writeFileSync(
      join(opts.outDir, 'visual-harness-report.json'),
      `${JSON.stringify(report, null, 2)}\n`,
      'utf8'
    );

    process.stdout.write(
      `[visual-harness] goldens=${results.length}/${expectedCount}, bytes=${totalSheetBytes}\n`
    );
    if (!passed) {
      throw new Error(`Visual harness failed: ${JSON.stringify(report)}`);
    }
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
