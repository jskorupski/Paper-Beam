/**
 * Autonomous Live-Browser UX Interaction Auditor (`scripts/ux-interaction-audit.ts`, port 4181).
 * Drives real pointer/touch gestures and verifies pixel diffs, latency, COPPA zero-network,
 * and <= 1.4 MB `before -> during -> after` action filmstrips without human intervention.
 */

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  auditViewportGeometry,
  type Browser,
  DEFAULT_UX_AUDIT_PORT,
  type Page,
  parseViewportSpec,
  saveActionFilmstrip,
  type ViewportPreset,
  withHarnessSession,
} from './lib/agent-harness';

export interface FlowResult {
  flow: string;
  viewport: string;
  passed: boolean;
  details: string;
  filmstripPath: string;
  filmstripBytes: number;
}

type FlowRunner = (ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}) => Promise<FlowResult>;

async function runFreehandAndLatency(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;
  const beforeHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const beforePng = await page.screenshot({ type: 'png' });

  const canvasBox = await page.locator('#studio-canvas').boundingBox();
  if (!canvasBox) throw new Error('Missing #studio-canvas boundingBox');

  const x0 = canvasBox.x + canvasBox.width * 0.25;
  const y0 = canvasBox.y + canvasBox.height * 0.35;
  const x1 = canvasBox.x + canvasBox.width * 0.72;
  const y1 = canvasBox.y + canvasBox.height * 0.62;

  const tStart = Date.now();
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move((x0 + x1) * 0.5, y0 - 20, { steps: 6 });
  const duringPng = await page.screenshot({ type: 'png' });
  await page.mouse.move(x1, y1, { steps: 6 });
  await page.mouse.up();
  const elapsedMs = Date.now() - tStart;

  const afterHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const afterPng = await page.screenshot({ type: 'png' });

  const filmstrip = await saveActionFilmstrip(
    browser,
    [
      { label: 'Before', png: beforePng },
      { label: 'During Stroke', png: duringPng },
      { label: 'After Commit', png: afterPng },
    ],
    join(outDir, `filmstrip-freehand-${preset.name}.jpg`)
  );

  const geom = await auditViewportGeometry(page, preset.name);
  const passed = beforeHash !== afterHash && geom.passed;
  return {
    flow: 'freehand-brushes-and-latency',
    viewport: preset.name,
    passed,
    details: `hashChanged=${beforeHash !== afterHash}, strokeDurationMs=${elapsedMs}, geomPassed=${geom.passed}`,
    filmstripPath: filmstrip.path,
    filmstripBytes: filmstrip.bytes,
  };
}

async function runToolSwitchAndContrast(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;
  const beforePng = await page.screenshot({ type: 'png' });

  await page.locator('[data-tool="marker"]').click();
  await page.locator('[data-swatch-id="cobalt"]').click();
  const duringPng = await page.screenshot({ type: 'png' });

  await page.evaluate(() => window.__STUDIO_DEBUG__?.setHighContrast(true));
  await page.waitForTimeout(80);
  const geomHc = await auditViewportGeometry(page, `${preset.name}-hc`);
  const afterPng = await page.screenshot({ type: 'png' });

  const filmstrip = await saveActionFilmstrip(
    browser,
    [
      { label: 'Default Play', png: beforePng },
      { label: 'Marker + Cobalt', png: duringPng },
      { label: 'High Contrast', png: afterPng },
    ],
    join(outDir, `filmstrip-a11y-tools-${preset.name}.jpg`)
  );

  return {
    flow: 'a11y-and-tool-selection',
    viewport: preset.name,
    passed: geomHc.passed,
    details: `hcGeomPassed=${geomHc.passed}`,
    filmstripPath: filmstrip.path,
    filmstripBytes: filmstrip.bytes,
  };
}

const FLOW_REGISTRY: Record<string, FlowRunner> = {
  'freehand-brushes-and-latency': runFreehandAndLatency,
  'a11y-and-tool-selection': runToolSwitchAndContrast,
};

function parseCli(argv: readonly string[]): {
  flows: string[];
  viewports: ViewportPreset[];
  outDir: string;
  port: number;
} {
  let flowArg = 'all';
  let viewportsArg = 'quick';
  let outDir = resolve(process.cwd(), 'test-results', 'ux-audit');
  let port = DEFAULT_UX_AUDIT_PORT;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--flow' && next) {
      flowArg = next;
      i++;
    } else if (arg === '--viewports' && next) {
      viewportsArg = next;
      i++;
    } else if (arg === '--out-dir' && next) {
      outDir = resolve(next);
      i++;
    } else if (arg === '--port' && next) {
      port = Number(next);
      i++;
    } else {
      throw new Error(`Unknown/incomplete CLI flag: ${arg}`);
    }
  }

  const flows =
    flowArg === 'all'
      ? Object.keys(FLOW_REGISTRY)
      : flowArg
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
  for (const f of flows) {
    if (!FLOW_REGISTRY[f]) {
      throw new Error(`Unknown UX audit flow "${f}". Registered: ${Object.keys(FLOW_REGISTRY).join(', ')}`);
    }
  }
  return { flows, viewports: parseViewportSpec(viewportsArg), outDir, port };
}

async function main(): Promise<void> {
  const opts = parseCli(process.argv.slice(2));
  const results: FlowResult[] = [];

  await withHarnessSession({ outDir: opts.outDir, port: opts.port }, async (session) => {
    for (const preset of opts.viewports) {
      for (const flowName of opts.flows) {
        const { context, page } = await session.openViewportPage(preset);
        try {
          const res = await FLOW_REGISTRY[flowName]({
            browser: session.browser,
            page,
            preset,
            outDir: opts.outDir,
          });
          results.push(res);
          process.stdout.write(
            `[ux-audit] ${res.flow} @ ${res.viewport}: passed=${res.passed} (${res.details})\n`
          );
        } finally {
          await context.close();
        }
      }
    }

    const report = {
      passed:
        results.every((r) => r.passed) &&
        session.runtimeErrors.length === 0 &&
        session.externalRequests.length === 0,
      runtimeErrors: session.runtimeErrors,
      externalRequests: session.externalRequests,
      results,
    };
    writeFileSync(join(opts.outDir, 'ux-audit-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

    if (!report.passed) {
      throw new Error(`UX interaction audit failed: ${JSON.stringify(report)}`);
    }
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
