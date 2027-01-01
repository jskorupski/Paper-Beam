/**
 * Autonomous Live-Browser UX Interaction Auditor (`scripts/ux-interaction-audit.ts`, port 4181).
 * Drives real pointer/touch/multi-touch/hold/keyboard gestures across PaperBeam studios,
 * verifying pixel diffs, WetTilePool/CANVAS-MEM-01 limits, IDB persistence, Audio/Haptics,
 * COPPA zero-network, and <= 1.4 MB `before -> during -> after` action filmstrips.
 */

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  DEFAULT_UX_AUDIT_PORT,
  parseConcurrencyFlag,
  parseViewportSpec,
  runWithConcurrency,
  type ViewportPreset,
  withHarnessSession,
} from './lib/agent-harness';
import {
  runShapesAndSceneStamps,
  runSmartColoringStayInsideAndBucket,
} from './ux-flows/coloring-and-shapes-flows';
import {
  runAndroidPostStrokeTapAndUndo,
  runAudioHapticsAndCoppaNetwork,
  runFreehandAndLatency,
  runMultitouchCodrawAndPalm,
} from './ux-flows/core-flows';
import { runFoldcutSnipUnfoldAndHandoff, runSymmetryMandalaLive } from './ux-flows/fold-and-symmetry-flows';
import {
  runEraserCrossRegionAndPlayLayers,
  runStickerLivePlacementAndHandoff,
} from './ux-flows/interaction-philosophy-flows';
import {
  runIaModePurityAndSinglePopover,
  runTwoNotebooksAndCameraViewport,
} from './ux-flows/notebooks-and-ia-flows';
import { runPatternMakerWrapAndFill, runStickerMakerRoundtrip } from './ux-flows/sticker-and-pattern-flows';
import {
  runGalleryMovieReplayAndSafeDelete,
  runParentGateA11yAndBackup,
  runTiersLayersAndDrawingToColoring,
} from './ux-flows/tiers-gallery-parent-flows';
import type { FlowRunner } from './ux-flows/types';

export type { FlowResult, FlowRunner } from './ux-flows/types';

const FLOW_REGISTRY: Record<string, FlowRunner> = {
  'freehand-brushes-and-latency': runFreehandAndLatency,
  'multitouch-codraw-and-palm': runMultitouchCodrawAndPalm,
  'android-post-stroke-tap-and-undo': runAndroidPostStrokeTapAndUndo,
  'audio-haptics-and-coppa-network': runAudioHapticsAndCoppaNetwork,
  'smart-coloring-stay-inside-and-bucket': runSmartColoringStayInsideAndBucket,
  'shapes-and-scene-stamps': runShapesAndSceneStamps,
  'foldcut-snip-unfold-and-handoff': runFoldcutSnipUnfoldAndHandoff,
  'symmetry-mandala-live': runSymmetryMandalaLive,
  'sticker-maker-roundtrip': runStickerMakerRoundtrip,
  'pattern-maker-wrap-and-fill': runPatternMakerWrapAndFill,
  'tiers-layers-and-drawing-to-coloring': runTiersLayersAndDrawingToColoring,
  'gallery-movie-replay-and-safe-delete': runGalleryMovieReplayAndSafeDelete,
  'parent-gate-a11y-and-backup': runParentGateA11yAndBackup,
  'eraser-cross-region-and-play-layers': runEraserCrossRegionAndPlayLayers,
  'two-notebooks-and-camera-viewport': runTwoNotebooksAndCameraViewport,
  'sticker-live-placement-and-handoff': runStickerLivePlacementAndHandoff,
  'ia-mode-purity-and-single-popover': runIaModePurityAndSinglePopover,
};

function parseCli(argv: readonly string[]): {
  flows: string[];
  viewports: ViewportPreset[];
  outDir: string;
  port: number;
  concurrency: number;
} {
  let flowArg = 'all';
  let viewportsArg = 'quick';
  let outDir = resolve(process.cwd(), 'test-results', 'ux-audit');
  let port = DEFAULT_UX_AUDIT_PORT;
  let concurrency = 1;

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
    } else if (arg === '--concurrency') {
      concurrency = parseConcurrencyFlag(next, 1);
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
  return { flows, viewports: parseViewportSpec(viewportsArg), outDir, port, concurrency };
}

async function main(): Promise<void> {
  const opts = parseCli(process.argv.slice(2));

  await withHarnessSession({ outDir: opts.outDir, port: opts.port }, async (session) => {
    const tasks = opts.viewports.flatMap((preset) => opts.flows.map((flowName) => ({ preset, flowName })));
    const results = await runWithConcurrency(tasks, opts.concurrency, async ({ preset, flowName }) => {
      const { context, page } = await session.openViewportPage(preset);
      try {
        const res = await FLOW_REGISTRY[flowName]({
          browser: session.browser,
          page,
          preset,
          outDir: opts.outDir,
          saveFilmstrip: session.saveFilmstrip,
        });
        process.stdout.write(
          `[ux-audit] ${res.flow} @ ${res.viewport}: passed=${res.passed} (${res.details})\n`
        );
        return res;
      } finally {
        await context.close();
      }
    });

    const report = {
      passed:
        results.every((r) => r.passed) &&
        session.runtimeErrors.length === 0 &&
        session.externalRequests.length === 0,
      concurrency: opts.concurrency,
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
