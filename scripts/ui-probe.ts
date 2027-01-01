/**
 * Fast Multi-Viewport UI & Child-Ergonomics Geometry Probe (`AGENT-PROBE-01`, port 4180).
 * Usage:
 *   ./node_modules/.bin/tsx scripts/ui-probe.ts --viewports matrix --all-states --out-dir test-results/probe
 */

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { StudioTier } from '../src/core/types';
import {
  auditViewportGeometry,
  DEFAULT_PROBE_PORT,
  type Page,
  parseConcurrencyFlag,
  parseViewportSpec,
  runWithConcurrency,
  type ViewportAuditReport,
  type ViewportPreset,
  withHarnessSession,
} from './lib/agent-harness';
import { runModalAndThemeStates } from './lib/ui-probe-modals-and-themes';
import {
  createProbeStateContext,
  runCoreAndTierStates,
  waitForProbeLayoutSettle,
} from './lib/ui-probe-states';

interface ProbeOptions {
  viewports: ViewportPreset[];
  tier: StudioTier;
  colorScheme: 'system' | 'light' | 'dark';
  highContrast: boolean;
  reducedMotion: boolean;
  allStates: boolean;
  useLan: boolean;
  port: number;
  concurrency: number;
  outDir: string;
  strictAudit: boolean;
}

function parseArgs(argv: readonly string[]): ProbeOptions {
  let viewportsRaw = 'quick';
  let tier: StudioTier = 'play';
  let colorScheme: 'system' | 'light' | 'dark' = 'system';
  let highContrast = false;
  let reducedMotion = false;
  let allStates = false;
  let useLan = false;
  let port = DEFAULT_PROBE_PORT;
  let concurrency = 1;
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
      case '--color-scheme':
        if (next !== 'system' && next !== 'light' && next !== 'dark') {
          throw new Error(`Invalid --color-scheme "${next}"`);
        }
        colorScheme = next;
        i++;
        break;
      case '--reduced-motion':
        reducedMotion = true;
        break;
      case '--all-states':
        allStates = true;
        break;
      case '--lan':
        useLan = true;
        break;
      case '--port':
        port = Number(next);
        i++;
        break;
      case '--concurrency':
        concurrency = parseConcurrencyFlag(next, 1);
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
    colorScheme,
    highContrast,
    reducedMotion,
    allStates,
    useLan,
    port,
    concurrency,
    outDir,
    strictAudit,
  };
}

async function runAllStatesForViewport(
  page: Page,
  preset: ViewportPreset
): Promise<{
  reports: ViewportAuditReport[];
  frames: Array<{ label: string; png: Uint8Array; ok: boolean }>;
  extraFailures: string[];
}> {
  const ctx = createProbeStateContext(page, preset);
  await runCoreAndTierStates(ctx);
  await runModalAndThemeStates(ctx);
  return { reports: ctx.reports, frames: ctx.frames, extraFailures: ctx.extraFailures };
}

interface ViewportRunOutput {
  reports: ViewportAuditReport[];
  screenshots: string[];
  extraFailures: string[];
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));

  await withHarnessSession({ outDir: opts.outDir, useLan: opts.useLan, port: opts.port }, async (session) => {
    const perViewport = await runWithConcurrency<ViewportPreset, ViewportRunOutput>(
      opts.viewports,
      opts.concurrency,
      async (preset) => {
        const { context, page } = await session.openViewportPage(preset);
        try {
          if (opts.allStates) {
            const res = await runAllStatesForViewport(page, preset);
            const half = Math.ceil(res.frames.length / 2);
            const s1 = await session.saveGridSheet(
              res.frames.slice(0, half),
              4,
              join(opts.outDir, `probe-states-${preset.name}-1.jpg`),
              `${preset.name} — States 1–8`
            );
            const s2 = await session.saveGridSheet(
              res.frames.slice(half),
              4,
              join(opts.outDir, `probe-states-${preset.name}-2.jpg`),
              `${preset.name} — States 8–11 & Modals`
            );
            const vpFailed = res.reports.filter((r) => !r.passed).length;
            process.stdout.write(
              `[probe] ${preset.name} (11 states): checks=${res.reports.length} failed=${vpFailed} extra=${res.extraFailures.length}\n`
            );
            return {
              reports: res.reports,
              screenshots: [s1.path, s2.path],
              extraFailures: res.extraFailures,
            };
          }

          if (opts.colorScheme !== 'system') {
            await page.emulateMedia({ colorScheme: opts.colorScheme });
          }
          await page.evaluate(
            ({ tier, hc, rm, cs }) => {
              const dbg = window.__STUDIO_DEBUG__;
              if (!dbg) return;
              dbg.setThemePreference(cs);
              dbg.setTier(tier);
              dbg.setHighContrast(hc);
              dbg.setReducedMotion(rm);
            },
            { tier: opts.tier, hc: opts.highContrast, rm: opts.reducedMotion, cs: opts.colorScheme }
          );
          await page.waitForFunction(
            (expectedTier) => document.getElementById('app-shell')?.dataset.tier === expectedTier,
            opts.tier
          );
          await waitForProbeLayoutSettle(page);
          const report = await auditViewportGeometry(page, preset.name, {
            state: `${opts.tier}${opts.highContrast ? '-hc' : ''}`,
            stateKind: 'clean',
            checkReachability: true,
          });
          const shotPath = await session.saveScreenshot(
            page,
            `probe-${opts.tier}${opts.highContrast ? '-hc' : ''}-${preset.name}.jpg`
          );
          process.stdout.write(
            `[probe] ${preset.name}: passed=${report.passed} canvas=${Math.round(report.canvasAreaRatio * 100)}% overflow=${report.docOverflowPx}px\n`
          );
          return {
            reports: [report],
            screenshots: [shotPath],
            extraFailures: [],
          };
        } finally {
          await context.close();
        }
      }
    );

    const reports = perViewport.flatMap((v) => v.reports);
    const screenshots = perViewport.flatMap((v) => v.screenshots);
    const extraFailures = perViewport.flatMap((v) => v.extraFailures);

    const summary = {
      tier: opts.tier,
      allStates: opts.allStates,
      highContrast: opts.highContrast,
      concurrency: opts.concurrency,
      runtimeErrors: session.runtimeErrors,
      externalRequests: session.externalRequests,
      extraFailures,
      reports,
      screenshots,
    };
    writeFileSync(join(opts.outDir, 'probe-audit.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

    const failed = reports.filter((r) => !r.passed);
    if (
      opts.strictAudit &&
      (failed.length ||
        extraFailures.length ||
        session.runtimeErrors.length ||
        session.externalRequests.length)
    ) {
      throw new Error(
        `ui-probe failed (${failed.length} geometry failures, ${extraFailures.length} extra failures, ${session.runtimeErrors.length} errors): ${JSON.stringify({ extraFailures, failed: failed.slice(0, 6) })}`
      );
    }
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
