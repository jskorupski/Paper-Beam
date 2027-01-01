/**
 * Unified Zero-Human Self-Audit Orchestrator (`scripts/self-audit.ts`, `SELF-AUDIT-01`).
 * Runs geometry probes, autonomous UX interaction audits, and (in milestone/full modes)
 * visual goldens + E2E suites, outputting `self-audit-report.json` and `self-audit-summary.md`.
 */

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseConcurrencyFlag } from './lib/agent-harness';

type AuditMode = 'quick' | 'milestone' | 'full';

interface StepOutcome {
  name: string;
  passed: boolean;
  durationMs: number;
}

function formatDuration(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

function parseCli(argv: readonly string[]): {
  mode: AuditMode;
  skipBuild: boolean;
  flow: string;
  concurrency: number;
  outDir: string;
} {
  let mode: AuditMode = 'quick';
  let skipBuild = false;
  let flow = 'all';
  let concurrency = 1;
  let outDir = resolve(process.cwd(), 'test-results', 'self-audit');

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--mode' && (next === 'quick' || next === 'milestone' || next === 'full')) {
      mode = next;
      i++;
    } else if (arg === '--skip-build') {
      skipBuild = true;
    } else if (arg === '--flow' && next) {
      flow = next;
      i++;
    } else if (arg === '--concurrency') {
      concurrency = parseConcurrencyFlag(next, 1);
      i++;
    } else if (arg === '--out-dir' && next) {
      outDir = resolve(next);
      i++;
    } else {
      throw new Error(`Unknown/invalid argument "${arg}"`);
    }
  }
  return { mode, skipBuild, flow, concurrency, outDir };
}

function runCommand(cmd: string, args: readonly string[]): Promise<{ code: number; durationMs: number }> {
  const start = Date.now();
  return new Promise((resolvePromise) => {
    const proc = spawn(cmd, [...args], { cwd: process.cwd(), stdio: 'inherit' });
    proc.on('close', (code) => {
      resolvePromise({ code: code ?? 1, durationMs: Date.now() - start });
    });
  });
}

async function main(): Promise<void> {
  const totalStart = Date.now();
  const opts = parseCli(process.argv.slice(2));
  mkdirSync(opts.outDir, { recursive: true });
  const probeDir = join(opts.outDir, 'probe');
  const uxDir = join(opts.outDir, 'ux');
  const steps: StepOutcome[] = [];

  const execStep = async (name: string, cmd: string, args: readonly string[]): Promise<void> => {
    process.stdout.write(`\n=== [self-audit] ${name} ===\n`);
    const res = await runCommand(cmd, args);
    const passed = res.code === 0;
    steps.push({ name, passed, durationMs: res.durationMs });
    process.stdout.write(
      `[self-audit] ${name}: ${passed ? 'PASS' : `FAIL (exit ${res.code})`} (${formatDuration(res.durationMs)})\n`
    );
    if (!passed) {
      throw new Error(`Step "${name}" exited with code ${res.code} after ${formatDuration(res.durationMs)}`);
    }
  };

  if (!opts.skipBuild) {
    await execStep('verify:fast', 'npm', ['run', 'verify:fast']);
  }

  const probeViewports = opts.mode === 'quick' ? 'quick' : 'matrix';
  await execStep(`ui-probe (${probeViewports} --all-states)`, './node_modules/.bin/tsx', [
    'scripts/ui-probe.ts',
    '--viewports',
    probeViewports,
    '--all-states',
    '--concurrency',
    String(opts.concurrency),
    '--out-dir',
    probeDir,
  ]);

  const uxViewports = opts.mode === 'full' ? 'matrix' : 'quick';
  await execStep(`ux-interaction-audit (${opts.flow} @ ${uxViewports})`, './node_modules/.bin/tsx', [
    'scripts/ux-interaction-audit.ts',
    '--flow',
    opts.flow,
    '--viewports',
    uxViewports,
    '--concurrency',
    String(opts.concurrency),
    '--out-dir',
    uxDir,
  ]);

  if (opts.mode === 'milestone' || opts.mode === 'full') {
    const artworkDir = join(opts.outDir, 'artwork');
    await execStep('artwork-audit (ARTWORK-AUDIT-01)', './node_modules/.bin/tsx', [
      'scripts/artwork-audit.ts',
      '--out-dir',
      artworkDir,
    ]);
  }

  if (opts.mode === 'full') {
    await execStep('visual-harness (VISUAL-GOLDEN-01 sheet)', './node_modules/.bin/tsx', [
      'scripts/visual-harness.ts',
      '--out-dir',
      join(opts.outDir, 'visual-harness'),
    ]);
    await execStep('playwright-visual (23 SwiftShader goldens)', './node_modules/.bin/playwright', [
      'test',
      '--config',
      'playwright.visual.config.ts',
    ]);
    await execStep('playwright-e2e (chromium cross-platform + offline)', './node_modules/.bin/playwright', [
      'test',
      '--project=ipad-mini-portrait',
      '--project=ipad-landscape',
      '--project=android-phone',
      '--project=android-tablet',
      '--project=iphone-13-pro',
      '--project=iphone-pro',
      '--project=desktop-chrome',
    ]);
  }

  const totalDurationMs = Date.now() - totalStart;
  const report = {
    mode: opts.mode,
    concurrency: opts.concurrency,
    generatedAt: new Date().toISOString(),
    totalDurationMs,
    steps,
    passed: steps.every((s) => s.passed),
  };
  writeFileSync(join(opts.outDir, 'self-audit-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  const uxAuditJson = JSON.parse(readFileSync(join(uxDir, 'ux-audit-report.json'), 'utf8')) as {
    results: Array<{ flow: string; viewport: string; filmstripPath: string; filmstripBytes: number }>;
  };
  const probeJson = JSON.parse(readFileSync(join(probeDir, 'probe-audit.json'), 'utf8')) as {
    screenshots: string[];
  };
  const artworkDir = join(opts.outDir, 'artwork');
  const artworkSheets: Array<{ name: string; path: string; bytes: number }> =
    opts.mode === 'milestone' || opts.mode === 'full'
      ? (
          JSON.parse(readFileSync(join(artworkDir, 'artwork-audit-report.json'), 'utf8')) as {
            sheets: Array<{ name: string; path: string; bytes: number }>;
          }
        ).sheets
      : [];

  const mdLines = [
    `# PaperBeam Self-Audit Summary (${opts.mode})`,
    '',
    `Generated: ${report.generatedAt} | Concurrency: \`${opts.concurrency}\` | Elapsed: **${formatDuration(totalDurationMs)}** | Status: **PASS**`,
    '',
    '## Step Timings',
    ...steps.map((s) => `- **${s.name}**: ${s.passed ? 'PASS' : 'FAIL'} (${formatDuration(s.durationMs)})`),
    `- **Total**: ${formatDuration(totalDurationMs)}`,
    '',
    '## Action Filmstrips (`<= 1.4 MB`)',
    ...uxAuditJson.results.map(
      (r) =>
        `- [${basename(r.filmstripPath)}](file://${r.filmstripPath}) — ${r.flow} @ ${r.viewport} (${Math.round(r.filmstripBytes / 1024)} KB)`
    ),
    '',
    ...(artworkSheets.length > 0
      ? [
          '## Artwork Audit Contact Sheets (`ARTWORK-AUDIT-01`, `<= 1.4 MB`)',
          ...artworkSheets.map((s) => `- [${s.name}](file://${s.path}) (${Math.round(s.bytes / 1024)} KB)`),
          '',
        ]
      : []),
    '## Viewport Probe Captures (`<= 1.4 MB`)',
    ...probeJson.screenshots.map((p) => `- [${basename(p)}](file://${p})`),
    '',
  ];
  writeFileSync(join(opts.outDir, 'self-audit-summary.md'), mdLines.join('\n'), 'utf8');
  process.stdout.write(
    `\n[self-audit] ALL GATES PASSED (${formatDuration(totalDurationMs)}) -> ${join(opts.outDir, 'self-audit-summary.md')}\n`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
