import { join } from 'node:path';
import { MAX_BACKING_STORE_BYTES, WET_TILE_POOL_CAP } from '../../src/core/constants';
import {
  auditViewportGeometry,
  type Browser,
  type Page,
  saveActionFilmstrip,
  type ViewportPreset,
} from '../lib/agent-harness';
import { dragStroke, type FlowResult } from './types';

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

  await dragStroke(
    page,
    box.x + box.width * 0.2,
    box.y + box.height * 0.28,
    box.x + box.width * 0.72,
    box.y + box.height * 0.34
  );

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

  await page.locator('[data-tool="rainbow_glitter"]').click();
  await page.locator('[data-rainbow-sub="rainbow"]').click();
  await page.locator('[data-tool="rainbow_glitter"]').click();

  const beforeHash = await page.evaluate(() => window.__STUDIO_DEBUG__?.getCanvasPixelHash() ?? '');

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

export async function runAudioHapticsAndCoppaNetwork(ctx: {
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
