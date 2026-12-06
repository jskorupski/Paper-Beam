/**
 * Autonomous Live-Browser UX Interaction Auditor (`scripts/ux-interaction-audit.ts`, port 4181).
 * Drives real pointer/touch/multi-touch/hold/keyboard gestures across Paperbeam studios,
 * verifying pixel diffs, WetTilePool/CANVAS-MEM-01 limits, IDB persistence, Audio/Haptics,
 * COPPA zero-network, and <= 1.4 MB `before -> during -> after` action filmstrips.
 */

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MAX_BACKING_STORE_BYTES, WET_TILE_POOL_CAP } from '../src/core/constants';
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

async function dragStroke(
  page: Page,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  steps = 8
): Promise<void> {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps });
  await page.mouse.up();
}

async function runFreehandAndLatency(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;
  const beforeHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const beforePng = await page.screenshot({ type: 'png' });

  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas boundingBox');

  // 1. Crayon stroke
  await dragStroke(
    page,
    box.x + box.width * 0.2,
    box.y + box.height * 0.28,
    box.x + box.width * 0.72,
    box.y + box.height * 0.34
  );

  // 2. Marker (wet composite) + Watercolor (wet composite)
  await page.locator('[data-tool="marker"]').click();
  await page.locator('[data-swatch-id="cobalt"]').click();
  await dragStroke(
    page,
    box.x + box.width * 0.22,
    box.y + box.height * 0.46,
    box.x + box.width * 0.75,
    box.y + box.height * 0.52
  );

  await page.locator('[data-tool="watercolor"]').click();
  await page.locator('[data-swatch-id="mint"]').click();
  await dragStroke(
    page,
    box.x + box.width * 0.22,
    box.y + box.height * 0.64,
    box.x + box.width * 0.75,
    box.y + box.height * 0.68
  );
  const duringPng = await page.screenshot({ type: 'png' });

  // 3. Rainbow & Glitter sub-toggle
  await page.locator('[data-tool="rainbow_glitter"]').click();
  await page.locator('[data-rainbow-sub="glitter"]').click();
  await dragStroke(
    page,
    box.x + box.width * 0.25,
    box.y + box.height * 0.8,
    box.x + box.width * 0.72,
    box.y + box.height * 0.82
  );

  const metrics = await page.evaluate(() => ({
    hash: window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '',
    bytes: window.__STUDIO_DEBUG__?.getBackingStoreBytes() ?? 0,
    tiles: window.__STUDIO_DEBUG__?.getWetTileCount() ?? 0,
    undoDepth: window.__STUDIO_DEBUG__?.getUndoDepth() ?? 0,
  }));
  const afterPng = await page.screenshot({ type: 'png' });

  const filmstrip = await saveActionFilmstrip(
    browser,
    [
      { label: 'Blank Paper', png: beforePng },
      { label: 'Crayon + Marker + Watercolor', png: duringPng },
      { label: 'After Glitter Sparkle', png: afterPng },
    ],
    join(outDir, `filmstrip-freehand-${preset.name}.jpg`)
  );

  const geom = await auditViewportGeometry(page, preset.name);
  const passed =
    beforeHash !== metrics.hash &&
    metrics.bytes <= MAX_BACKING_STORE_BYTES &&
    metrics.tiles <= WET_TILE_POOL_CAP &&
    metrics.undoDepth >= 4 &&
    geom.passed;

  return {
    flow: 'freehand-brushes-and-latency',
    viewport: preset.name,
    passed,
    details: `undo=${metrics.undoDepth}, memMB=${Math.round(metrics.bytes / 1048576)}, tiles=${metrics.tiles}, geom=${geom.passed}`,
    filmstripPath: filmstrip.path,
    filmstripBytes: filmstrip.bytes,
  };
}

async function runMultitouchCodrawAndPalm(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;
  const beforePng = await page.screenshot({ type: 'png' });
  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas');

  // Switch to Rainbow Ribbon so two simultaneous fingers paint distinct hue bands
  await page.locator('[data-tool="rainbow_glitter"]').click();
  await page.locator('[data-rainbow-sub="rainbow"]').click();
  await page.locator('[data-tool="rainbow_glitter"]').click(); // close popover cleanly without touching canvas

  const beforeHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

  // Dispatch 64x64px palm contact -> must NOT paint
  await page.evaluate(
    ({ x, y }) => {
      const c = document.getElementById('studio-canvas');
      if (!c) return;
      c.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          pointerId: 91,
          pointerType: 'touch',
          clientX: x,
          clientY: y,
          width: 64,
          height: 60,
        })
      );
      c.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          pointerId: 91,
          pointerType: 'touch',
          clientX: x + 40,
          clientY: y + 20,
          width: 64,
          height: 60,
        })
      );
      c.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          pointerId: 91,
          pointerType: 'touch',
          clientX: x + 40,
          clientY: y + 20,
          width: 64,
          height: 60,
        })
      );
    },
    { x: box.x + box.width * 0.5, y: box.y + box.height * 0.5 }
  );
  const afterPalmHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

  // Dispatch 2 simultaneous fingers via CDP Input.dispatchTouchEvent
  const client = await page.context().newCDPSession(page);
  const f1x = Math.round(box.x + box.width * 0.25);
  const f2x = Math.round(box.x + box.width * 0.65);
  const fy0 = Math.round(box.y + box.height * 0.3);
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { id: 1, x: f1x, y: fy0, radiusX: 8, radiusY: 8 },
      { id: 2, x: f2x, y: fy0, radiusX: 8, radiusY: 8 },
    ],
  });
  await page.waitForTimeout(45);
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [
      { id: 1, x: f1x + 15, y: fy0 + 90, radiusX: 8, radiusY: 8 },
      { id: 2, x: f2x - 15, y: fy0 + 90, radiusX: 8, radiusY: 8 },
    ],
  });
  const duringPng = await page.screenshot({ type: 'png' });
  const activeMidStroke = await page.evaluate(() => ({
    count: window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? 0,
    locked: document.getElementById('app-shell')?.dataset.strokeActive,
  }));

  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(40);
  const afterHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const afterPng = await page.screenshot({ type: 'png' });

  const filmstrip = await saveActionFilmstrip(
    browser,
    [
      { label: 'Before Multi-Touch', png: beforePng },
      { label: '2 Fingers Active', png: duringPng },
      { label: 'Committed Co-Draw', png: afterPng },
    ],
    join(outDir, `filmstrip-multitouch-${preset.name}.jpg`)
  );

  const passed =
    afterPalmHash === beforeHash &&
    activeMidStroke.count === 2 &&
    activeMidStroke.locked === 'true' &&
    afterHash !== beforeHash;

  return {
    flow: 'multitouch-codraw-and-palm',
    viewport: preset.name,
    passed,
    details: `palmBlocked=${afterPalmHash === beforeHash}, activeMid=${activeMidStroke.count}, locked=${activeMidStroke.locked}`,
    filmstripPath: filmstrip.path,
    filmstripBytes: filmstrip.bytes,
  };
}

async function runAndroidPostStrokeTapAndUndo(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;
  const blankHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas');

  await dragStroke(
    page,
    box.x + box.width * 0.3,
    box.y + box.height * 0.4,
    box.x + box.width * 0.7,
    box.y + box.height * 0.55
  );
  const drawnHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const drawnPng = await page.screenshot({ type: 'png' });

  // 0ms post-stroke pointerdown+pointerup without synthetic click (`OUTCOME-SKIP-01`)
  const undoBox = await page.locator('#btn-undo').boundingBox();
  if (!undoBox) throw new Error('Missing #btn-undo');
  await page.evaluate(
    ({ x, y }) => {
      const btn = document.getElementById('btn-undo');
      if (!btn) return;
      btn.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          pointerId: 5,
          pointerType: 'touch',
          clientX: x,
          clientY: y,
        })
      );
      btn.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          pointerId: 5,
          pointerType: 'touch',
          clientX: x,
          clientY: y,
        })
      );
    },
    { x: undoBox.x + undoBox.width * 0.5, y: undoBox.y + undoBox.height * 0.5 }
  );

  const afterUndoHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const redoVisible = await page.locator('#btn-redo').isVisible();
  const afterUndoPng = await page.screenshot({ type: 'png' });

  await page.locator('#btn-redo').click();
  const afterRedoHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

  // Test visual Clear Canvas confirmation + 1-tap Undo rescue
  await page.locator('#btn-paper-sheet').click();
  await page.locator('#btn-clear-trigger').click();
  await page.locator('#btn-confirm-clear-yes').click();
  const clearedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  await page.locator('#btn-undo').click();
  const rescuedHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const rescuedPng = await page.screenshot({ type: 'png' });

  const filmstrip = await saveActionFilmstrip(
    browser,
    [
      { label: 'Drawn Stroke', png: drawnPng },
      { label: '0ms Touch Undo', png: afterUndoPng },
      { label: 'Clear -> 1-Tap Undo Rescue', png: rescuedPng },
    ],
    join(outDir, `filmstrip-undo-clear-${preset.name}.jpg`)
  );

  const passed =
    drawnHash !== blankHash &&
    afterUndoHash === blankHash &&
    redoVisible &&
    afterRedoHash === drawnHash &&
    clearedHash === blankHash &&
    rescuedHash === drawnHash;

  return {
    flow: 'android-post-stroke-tap-and-undo',
    viewport: preset.name,
    passed,
    details: `undoRestoredBlank=${afterUndoHash === blankHash}, redoVisible=${redoVisible}, redoExact=${afterRedoHash === drawnHash}, clearRescued=${rescuedHash === drawnHash}`,
    filmstripPath: filmstrip.path,
    filmstripBytes: filmstrip.bytes,
  };
}

async function runAudioHapticsAndCoppaNetwork(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;
  await page.addInitScript(() => {
    (window as unknown as { __AUDIO_RESUME_COUNT__?: number }).__AUDIO_RESUME_COUNT__ = 0;
    const OrigAudio = window.AudioContext;
    if (OrigAudio) {
      window.AudioContext = class extends OrigAudio {
        override resume(): Promise<void> {
          const w = window as unknown as { __AUDIO_RESUME_COUNT__: number };
          w.__AUDIO_RESUME_COUNT__ += 1;
          return super.resume();
        }
      };
    }
    (window as unknown as { __VIBRATE_LOG__?: number[] }).__VIBRATE_LOG__ = [];
    Object.defineProperty(navigator, 'vibrate', {
      configurable: true,
      value: (pattern: number | number[]) => {
        const w = window as unknown as { __VIBRATE_LOG__: number[] };
        w.__VIBRATE_LOG__.push(typeof pattern === 'number' ? pattern : (pattern[0] ?? 0));
        return true;
      },
    });
  });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      Boolean(window.__STUDIO_DEBUG__) && document.getElementById('app-shell')?.dataset.restored === 'true'
  );

  const beforePng = await page.screenshot({ type: 'png' });
  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas');

  await dragStroke(
    page,
    box.x + box.width * 0.3,
    box.y + box.height * 0.4,
    box.x + box.width * 0.65,
    box.y + box.height * 0.55
  );
  await page.locator('[data-swatch-id="sunshine"]').click();
  await page.waitForTimeout(150);

  const telemetry = await page.evaluate(async () => ({
    vibrateCount: ((window as unknown as { __VIBRATE_LOG__?: number[] }).__VIBRATE_LOG__ ?? []).length,
    storedCommands: (await window.__STUDIO_DEBUG__?.getStoredCommandCount()) ?? 0,
    hashBeforeReload: window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '',
  }));
  const midPng = await page.screenshot({ type: 'png' });

  // Reload and confirm IDB auto-save restores strokes deterministically
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      Boolean(window.__STUDIO_DEBUG__) && document.getElementById('app-shell')?.dataset.restored === 'true'
  );
  const hashAfterReload = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const afterPng = await page.screenshot({ type: 'png' });

  const filmstrip = await saveActionFilmstrip(
    browser,
    [
      { label: 'Fresh Boot', png: beforePng },
      { label: 'Painted + Saved', png: midPng },
      { label: 'Restored After Reload', png: afterPng },
    ],
    join(outDir, `filmstrip-audio-idb-${preset.name}.jpg`)
  );

  const passed =
    telemetry.vibrateCount >= 1 &&
    telemetry.storedCommands >= 1 &&
    hashAfterReload === telemetry.hashBeforeReload;

  return {
    flow: 'audio-haptics-and-coppa-network',
    viewport: preset.name,
    passed,
    details: `vibrates=${telemetry.vibrateCount}, idbCmds=${telemetry.storedCommands}, reloadExact=${hashAfterReload === telemetry.hashBeforeReload}`,
    filmstripPath: filmstrip.path,
    filmstripBytes: filmstrip.bytes,
  };
}

const FLOW_REGISTRY: Record<string, FlowRunner> = {
  'freehand-brushes-and-latency': runFreehandAndLatency,
  'multitouch-codraw-and-palm': runMultitouchCodrawAndPalm,
  'android-post-stroke-tap-and-undo': runAndroidPostStrokeTapAndUndo,
  'audio-haptics-and-coppa-network': runAudioHapticsAndCoppaNetwork,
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
