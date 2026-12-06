/**
 * Fast Multi-Viewport UI & Child-Ergonomics Geometry Probe (`AGENT-PROBE-01`, port 4180).
 * Usage:
 *   ./node_modules/.bin/tsx scripts/ui-probe.ts --viewports matrix --out-dir test-results/probe
 */

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { StudioTier } from '../src/core/types';
import {
  auditViewportGeometry,
  DEFAULT_PROBE_PORT,
  parseViewportSpec,
  type ViewportAuditReport,
  type ViewportPreset,
  withHarnessSession,
} from './lib/agent-harness';

interface ProbeOptions {
  viewports: ViewportPreset[];
  tier: StudioTier;
  highContrast: boolean;
  reducedMotion: boolean;
  useLan: boolean;
  port: number;
  outDir: string;
  strictAudit: boolean;
}

function parseArgs(argv: readonly string[]): ProbeOptions {
  let viewportsRaw = 'quick';
  let tier: StudioTier = 'play';
  let highContrast = false;
  let reducedMotion = false;
  let useLan = false;
  let port = DEFAULT_PROBE_PORT;
  let outDir = resolve(process.cwd(), 'test-results', 'probe');
  let strictAudit = true;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
      case '--viewports':
        if (!next) throw new Error('Missing value after --viewports');
        viewportsRaw = next;
        i++;
        break;
      case '--tier':
        if (next !== 'play' && next !== 'create' && next !== 'studio') {
          throw new Error(`Invalid --tier "${next}"`);
        }
        tier = next;
        i++;
        break;
      case '--high-contrast':
        highContrast = true;
        break;
      case '--reduced-motion':
        reducedMotion = true;
        break;
      case '--lan':
        useLan = true;
        break;
      case '--port':
        port = Number(next);
        i++;
        break;
      case '--out-dir':
        if (!next) throw new Error('Missing value after --out-dir');
        outDir = resolve(next);
        i++;
        break;
      case '--no-strict-audit':
        strictAudit = false;
        break;
      default:
        throw new Error(`Unknown flag "${arg}"`);
    }
  }

  return {
    viewports: parseViewportSpec(viewportsRaw),
    tier,
    highContrast,
    reducedMotion,
    useLan,
    port,
    outDir,
    strictAudit,
  };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const reports: ViewportAuditReport[] = [];
  const screenshots: string[] = [];

  await withHarnessSession({ outDir: opts.outDir, useLan: opts.useLan, port: opts.port }, async (session) => {
    for (const preset of opts.viewports) {
      const { context, page } = await session.openViewportPage(preset);
      try {
        await page.evaluate(
          ({ tier, hc, rm }) => {
            const dbg = window.__STUDIO_DEBUG__;
            if (!dbg) return;
            dbg.setTier(tier);
            dbg.setHighContrast(hc);
            dbg.setReducedMotion(rm);
          },
          { tier: opts.tier, hc: opts.highContrast, rm: opts.reducedMotion }
        );
        await page.waitForTimeout(80);

        const report = await auditViewportGeometry(page, preset.name);
        reports.push(report);

        const shotPath = await session.saveScreenshot(
          page,
          `probe-${opts.tier}${opts.highContrast ? '-hc' : ''}-${preset.name}.jpg`
        );
        screenshots.push(shotPath);
        process.stdout.write(
          `[probe] ${preset.name}: passed=${report.passed} canvas=${Math.round(report.canvasAreaRatio * 100)}% overflow=${report.docOverflowPx}px\n`
        );
      } finally {
        await context.close();
      }
    }

    const summary = {
      tier: opts.tier,
      highContrast: opts.highContrast,
      runtimeErrors: session.runtimeErrors,
      externalRequests: session.externalRequests,
      reports,
      screenshots,
    };
    writeFileSync(join(opts.outDir, 'probe-audit.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

    const failed = reports.filter((r) => !r.passed);
    if (
      opts.strictAudit &&
      (failed.length > 0 || session.runtimeErrors.length > 0 || session.externalRequests.length > 0)
    ) {
      throw new Error(
        `ui-probe failed (${failed.length} geometry failures, ${session.runtimeErrors.length} errors, ${session.externalRequests.length} external requests): ${JSON.stringify(failed)}`
      );
    }
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
