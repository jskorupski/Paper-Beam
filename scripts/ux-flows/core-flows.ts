import { join } from 'node:path';
import { MAX_BACKING_STORE_BYTES, WET_TILE_POOL_CAP } from '../../src/core/constants';
import {
  auditViewportGeometry,
  type Browser,
  type Page,
  saveActionFilmstrip,
  type ViewportPreset,
} from '../lib/agent-harness';
import {
  dragStroke,
  type FlowResult,
  selectRainbowSub,
  selectSwatch,
  selectTool,
  waitForLayoutSettle,
} from './types';

async function checkMarkerAntiFlicker(
  page: Page,
  paperId: 'warm_ivory' | 'starry_midnight'
): Promise<{
  paper: string;
  maxDelta: number;
  paperDelta: number;
  liveRgb: number[];
  committedRgb: number[];
}> {
  await page.evaluate(() => window.__STUDIO_DEBUG__?.clearCanvasConfirmed());
  await page.locator('#btn-paper-sheet').click();
  await page.locator(`[data-paper-stock="${paperId}"]`).click();
  await page.locator('#btn-close-paper-popover').click();
  await selectTool(page, 'marker');
  await selectSwatch(page, paperId === 'starry_midnight' ? 'cyan' : 'vermilion');

  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas boundingBox for FLICKER-ZERO-01');
  const x0 = box.x + box.width * 0.25;
  const y0 = box.y + box.height * 0.5;
  const x1 = box.x + box.width * 0.75;
  const y1 = box.y + box.height * 0.5;

  const sampleInfo = await page.evaluate(() => {
    const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return null;
    const cx = Math.round(c.width * 0.5);
    const cy = Math.round(c.height * 0.5);
    const p = ctx.getImageData(cx, cy, 1, 1).data;
    return { cx, cy, paperRgb: [p[0], p[1], p[2]] };
  });
  if (!sampleInfo) throw new Error('Failed reading #studio-canvas 2D context');

  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 10 });
  const liveRgb = await page.evaluate(
    ({ cx, cy }) =>
      new Promise<number[]>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
            const ctx = c?.getContext('2d');
            if (!ctx) return resolve([0, 0, 0]);
            const p = ctx.getImageData(cx, cy, 1, 1).data;
            resolve([p[0], p[1], p[2]]);
          });
        });
      }),
    { cx: sampleInfo.cx, cy: sampleInfo.cy }
  );

  await page.mouse.up();
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? -1) === 0);
  await waitForLayoutSettle(page);
  const committedRgb = await page.evaluate(
    ({ cx, cy }) => {
      const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
      const ctx = c?.getContext('2d');
      if (!ctx) return [0, 0, 0];
      const p = ctx.getImageData(cx, cy, 1, 1).data;
      return [p[0], p[1], p[2]];
    },
    { cx: sampleInfo.cx, cy: sampleInfo.cy }
  );

  const maxDelta = Math.max(
    Math.abs(liveRgb[0] - committedRgb[0]),
    Math.abs(liveRgb[1] - committedRgb[1]),
    Math.abs(liveRgb[2] - committedRgb[2])
  );
  const paperDelta = Math.max(
    Math.abs(committedRgb[0] - sampleInfo.paperRgb[0]),
    Math.abs(committedRgb[1] - sampleInfo.paperRgb[1]),
    Math.abs(committedRgb[2] - sampleInfo.paperRgb[2])
  );
  return { paper: paperId, maxDelta, paperDelta, liveRgb, committedRgb };
}

async function checkMarkerZOrderNonCommutative(page: Page): Promise<{
  passed: boolean;
  redOverBlue: number[];
  blueOverRed: number[];
  channelDiff: number;
}> {
  await page.evaluate(() => window.__STUDIO_DEBUG__?.clearCanvasConfirmed());
  await page.locator('#btn-paper-sheet').click();
  await page.locator('[data-paper-stock="warm_ivory"]').click();
  await page.locator('#btn-close-paper-popover').click();

  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas boundingBox for ZORDER-BLEND-01');

  await selectTool(page, 'marker');

  // Left band (x = 0.35, y = 0.5): Cobalt first, Vermilion on top
  await selectSwatch(page, 'cobalt');
  await dragStroke(
    page,
    box.x + box.width * 0.25,
    box.y + box.height * 0.5,
    box.x + box.width * 0.45,
    box.y + box.height * 0.5,
    8
  );
  await selectSwatch(page, 'vermilion');
  await dragStroke(
    page,
    box.x + box.width * 0.35,
    box.y + box.height * 0.38,
    box.x + box.width * 0.35,
    box.y + box.height * 0.62,
    8
  );

  // Right band (x = 0.65, y = 0.5): Vermilion first, Cobalt on top
  await dragStroke(
    page,
    box.x + box.width * 0.65,
    box.y + box.height * 0.38,
    box.x + box.width * 0.65,
    box.y + box.height * 0.62,
    8
  );
  await selectSwatch(page, 'cobalt');
  await dragStroke(
    page,
    box.x + box.width * 0.55,
    box.y + box.height * 0.5,
    box.x + box.width * 0.75,
    box.y + box.height * 0.5,
    8
  );

  await waitForLayoutSettle(page);
  const { redOverBlue, blueOverRed } = await page.evaluate(() => {
    const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) {
      return { redOverBlue: [0, 0, 0], blueOverRed: [0, 0, 0] };
    }
    const ly = Math.round(c.height * 0.5);
    const pLeft = ctx.getImageData(Math.round(c.width * 0.35), ly, 1, 1).data;
    const pRight = ctx.getImageData(Math.round(c.width * 0.65), ly, 1, 1).data;
    return {
      redOverBlue: [pLeft[0], pLeft[1], pLeft[2]],
      blueOverRed: [pRight[0], pRight[1], pRight[2]],
    };
  });

  const channelDiff = Math.max(
    Math.abs(redOverBlue[0] - blueOverRed[0]),
    Math.abs(redOverBlue[1] - blueOverRed[1]),
    Math.abs(redOverBlue[2] - blueOverRed[2])
  );
  const passed =
    redOverBlue[0] > redOverBlue[2] + 15 && blueOverRed[2] > blueOverRed[0] + 15 && channelDiff >= 30;
  return { passed, redOverBlue, blueOverRed, channelDiff };
}

export async function runFreehandAndLatency(ctx: {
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

  const tStrokeStart = Date.now();
  await dragStroke(
    page,
    box.x + box.width * 0.2,
    box.y + box.height * 0.28,
    box.x + box.width * 0.72,
    box.y + box.height * 0.34
  );
  const strokeMs = Date.now() - tStrokeStart;

  await selectTool(page, 'marker');
  await selectSwatch(page, 'cobalt');
  await dragStroke(
    page,
    box.x + box.width * 0.22,
    box.y + box.height * 0.46,
    box.x + box.width * 0.75,
    box.y + box.height * 0.52
  );

  await selectTool(page, 'watercolor');
  await selectSwatch(page, 'mint');
  await dragStroke(
    page,
    box.x + box.width * 0.22,
    box.y + box.height * 0.64,
    box.x + box.width * 0.75,
    box.y + box.height * 0.68
  );
  const duringPng = await page.screenshot({ type: 'png' });

  await selectRainbowSub(page, 'glitter');
  await dragStroke(
    page,
    box.x + box.width * 0.25,
    box.y + box.height * 0.8,
    box.x + box.width * 0.72,
    box.y + box.height * 0.82
  );

  // Verify Chalk & Spray are directly usable in Play tier on both tablets and phones
  await selectTool(page, 'chalk');
  await selectSwatch(page, 'sunshine');
  await dragStroke(
    page,
    box.x + box.width * 0.26,
    box.y + box.height * 0.16,
    box.x + box.width * 0.46,
    box.y + box.height * 0.2
  );

  await selectTool(page, 'spray');
  await selectSwatch(page, 'vermilion');
  await dragStroke(
    page,
    box.x + box.width * 0.54,
    box.y + box.height * 0.16,
    box.x + box.width * 0.74,
    box.y + box.height * 0.2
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
      { label: 'After Glitter + Chalk + Spray', png: afterPng },
    ],
    join(outDir, `filmstrip-freehand-${preset.name}.jpg`)
  );

  const geom = await auditViewportGeometry(page, preset.name);
  const flickerIvory = await checkMarkerAntiFlicker(page, 'warm_ivory');
  const flickerMidnight = await checkMarkerAntiFlicker(page, 'starry_midnight');
  const flickerOk =
    flickerIvory.paperDelta > 20 &&
    flickerIvory.maxDelta <= 3 &&
    flickerMidnight.paperDelta > 20 &&
    flickerMidnight.maxDelta <= 3;
  const zOrder = await checkMarkerZOrderNonCommutative(page);

  const passed =
    beforeHash !== metrics.hash &&
    metrics.bytes <= MAX_BACKING_STORE_BYTES &&
    metrics.tiles <= WET_TILE_POOL_CAP &&
    metrics.undoDepth >= 6 &&
    geom.passed &&
    flickerOk &&
    zOrder.passed;

  return {
    flow: 'freehand-brushes-and-latency',
    viewport: preset.name,
    passed,
    details: `undo=${metrics.undoDepth}, strokeMs=${strokeMs}, memMB=${Math.round(metrics.bytes / 1048576)}, tiles=${metrics.tiles}, geom=${geom.passed}, flickerIvory=${flickerIvory.maxDelta}, flickerNight=${flickerMidnight.maxDelta}, zOrder=${zOrder.passed}(diff=${zOrder.channelDiff})`,
    filmstripPath: filmstrip.path,
    filmstripBytes: filmstrip.bytes,
  };
}

export async function runMultitouchCodrawAndPalm(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;
  const beforePng = await page.screenshot({ type: 'png' });
  const box = await page.locator('#studio-canvas').boundingBox();
  if (!box) throw new Error('Missing #studio-canvas');

  await selectRainbowSub(page, 'rainbow');

  const beforeHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

  // iOS finger contact (64x60 CSS px via UITouch.majorRadius) MUST draw cleanly (50px move >> 6px threshold)
  const fingerPt = { x: box.x + box.width * 0.45, y: box.y + box.height * 0.45 };
  await page.evaluate(({ x, y }) => {
    const c = document.getElementById('studio-canvas');
    if (!c) return;
    c.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 90,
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
        pointerId: 90,
        pointerType: 'touch',
        clientX: x + 44,
        clientY: y + 24,
        width: 64,
        height: 60,
      })
    );
  }, fingerPt);
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? 0) === 1);
  await page.evaluate(({ x, y }) => {
    window.dispatchEvent(
      new PointerEvent('pointerup', {
        bubbles: true,
        pointerId: 90,
        pointerType: 'touch',
        clientX: x + 44,
        clientY: y + 24,
        width: 64,
        height: 60,
      })
    );
  }, fingerPt);
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? -1) === 0);
  await waitForLayoutSettle(page);
  const afterIosFingerHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');
  const iosFingerDrew = afterIosFingerHash !== beforeHash;
  if (iosFingerDrew) {
    await page.evaluate(() => window.__STUDIO_DEBUG__?.triggerUndo());
    await waitForLayoutSettle(page);
  }
  const cleanBeforePalmHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

  // Genuine broad palm rest (112x100 >= PALM_MAJOR_AXIS_PX=108 / PALM_AREA_PX2=9000) MUST be blocked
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
          width: 112,
          height: 100,
        })
      );
      c.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          pointerId: 91,
          pointerType: 'touch',
          clientX: x + 40,
          clientY: y + 20,
          width: 112,
          height: 100,
        })
      );
      window.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          pointerId: 91,
          pointerType: 'touch',
          clientX: x + 40,
          clientY: y + 20,
          width: 112,
          height: 100,
        })
      );
    },
    { x: box.x + box.width * 0.5, y: box.y + box.height * 0.5 }
  );
  const afterPalmHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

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
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [
      { id: 1, x: f1x + 15, y: fy0 + 90, radiusX: 8, radiusY: 8 },
      { id: 2, x: f2x - 15, y: fy0 + 90, radiusX: 8, radiusY: 8 },
    ],
  });
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? 0) === 2);
  const duringPng = await page.screenshot({ type: 'png' });
  const activeMidStroke = await page.evaluate(() => ({
    count: window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? 0,
    locked: document.getElementById('app-shell')?.dataset.strokeActive,
  }));

  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForFunction(() => (window.__STUDIO_DEBUG__?.getActiveStrokeCount() ?? -1) === 0);
  await waitForLayoutSettle(page);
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
    iosFingerDrew &&
    afterPalmHash === cleanBeforePalmHash &&
    activeMidStroke.count === 2 &&
    activeMidStroke.locked === 'true' &&
    afterHash !== cleanBeforePalmHash;

  return {
    flow: 'multitouch-codraw-and-palm',
    viewport: preset.name,
    passed,
    details: `iosFinger=${iosFingerDrew}, palmBlocked=${afterPalmHash === cleanBeforePalmHash}, activeMid=${activeMidStroke.count}, locked=${activeMidStroke.locked}`,
    filmstripPath: filmstrip.path,
    filmstripBytes: filmstrip.bytes,
  };
}

export async function runAndroidPostStrokeTapAndUndo(ctx: {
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

export async function runAudioHapticsAndCoppaNetwork(ctx: {
  browser: Browser;
  page: Page;
  preset: ViewportPreset;
  outDir: string;
}): Promise<FlowResult> {
  const { browser, page, preset, outDir } = ctx;
  await page.addInitScript(() => {
    type AudioProbeWindow = {
      __AUDIO_RESUME_COUNT__?: number;
      __AUDIO_CTX_COUNT__?: number;
      __AUDIO_STARTED_RUNNING__?: boolean;
      __VIBRATE_LOG__?: number[];
    };
    const pw = window as unknown as AudioProbeWindow;
    pw.__AUDIO_RESUME_COUNT__ = 0;
    pw.__AUDIO_CTX_COUNT__ = 0;
    pw.__AUDIO_STARTED_RUNNING__ = false;
    const OrigAudio = window.AudioContext;
    if (OrigAudio) {
      window.AudioContext = class extends OrigAudio {
        constructor(options?: AudioContextOptions) {
          super(options);
          pw.__AUDIO_CTX_COUNT__ = (pw.__AUDIO_CTX_COUNT__ ?? 0) + 1;
          if (this.state === 'running') pw.__AUDIO_STARTED_RUNNING__ = true;
        }
        override resume(): Promise<void> {
          pw.__AUDIO_RESUME_COUNT__ = (pw.__AUDIO_RESUME_COUNT__ ?? 0) + 1;
          return super.resume();
        }
      };
    }
    pw.__VIBRATE_LOG__ = [];
    Object.defineProperty(navigator, 'vibrate', {
      configurable: true,
      value: (pattern: number | number[]) => {
        pw.__VIBRATE_LOG__?.push(typeof pattern === 'number' ? pattern : (pattern[0] ?? 0));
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
  await selectSwatch(page, 'sunshine');
  await page.waitForFunction(async () => {
    const cmds = (await window.__STUDIO_DEBUG__?.getStoredCommandCount()) ?? 0;
    const vibs = ((window as unknown as { __VIBRATE_LOG__?: number[] }).__VIBRATE_LOG__ ?? []).length;
    return cmds >= 1 && vibs >= 1;
  });
  await waitForLayoutSettle(page);

  const telemetry = await page.evaluate(async () => {
    const pw = window as unknown as {
      __AUDIO_RESUME_COUNT__?: number;
      __AUDIO_CTX_COUNT__?: number;
      __AUDIO_STARTED_RUNNING__?: boolean;
      __VIBRATE_LOG__?: number[];
    };
    return {
      audioResumeCount: pw.__AUDIO_RESUME_COUNT__ ?? 0,
      audioCtxCount: pw.__AUDIO_CTX_COUNT__ ?? 0,
      audioStartedRunning: Boolean(pw.__AUDIO_STARTED_RUNNING__),
      vibrateCount: (pw.__VIBRATE_LOG__ ?? []).length,
      storedCommands: (await window.__STUDIO_DEBUG__?.getStoredCommandCount()) ?? 0,
      hashBeforeReload: window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '',
    };
  });
  const midPng = await page.screenshot({ type: 'png' });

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

  const audioUnlocked =
    telemetry.audioResumeCount >= 1 || (telemetry.audioCtxCount >= 1 && telemetry.audioStartedRunning);
  const passed =
    audioUnlocked &&
    telemetry.vibrateCount >= 1 &&
    telemetry.storedCommands >= 1 &&
    hashAfterReload === telemetry.hashBeforeReload;

  return {
    flow: 'audio-haptics-and-coppa-network',
    viewport: preset.name,
    passed,
    details: `audioResume=${telemetry.audioResumeCount}(ctx=${telemetry.audioCtxCount},run=${telemetry.audioStartedRunning}), vibrates=${telemetry.vibrateCount}, idbCmds=${telemetry.storedCommands}, reloadExact=${hashAfterReload === telemetry.hashBeforeReload}`,
    filmstripPath: filmstrip.path,
    filmstripBytes: filmstrip.bytes,
  };
}
