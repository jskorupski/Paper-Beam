#!/usr/bin/env tsx
/**
 * Real macOS Safari / WebKit Verification Script (`scripts/safari-audit.ts`)
 * Drives `/System/Cryptexes/App/usr/bin/safaridriver` over W3C WebDriver HTTP
 * against local Vite preview on port 4183 (requires `safaridriver --enable`).
 *
 * Flags:
 *   --out-dir <path>                   Save `safari-27-compact-portrait.png`
 *   --no-activate                      Skip `open -a Safari` macOS foreground activation
 *   --allow-background-mouse-fallback  Opt-in (OFF by default): allow pass ONLY when macOS
 *                                      background focus blocks W3C `/actions` (`!hasFocusAfter &&
 *                                      pointerdownCount === 0`) AND synthetic WebKit mouse check passes.
 */

import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { startPreviewServer } from './lib/agent-harness';
import {
  activateSafariWindow,
  type MouseActionStatus,
  type MouseStrokeTelemetry,
  performWarmupClick,
  runRealMouseStrokeAttempt,
  waitForDriver,
  wd,
} from './lib/safari-webdriver';

const DEFAULT_SAFARI_APP_PORT = 4183;
const DEFAULT_WEBDRIVER_PORT = 4444;
const SAFARI_DRIVER_BIN = '/System/Cryptexes/App/usr/bin/safaridriver';

async function main(): Promise<void> {
  if (!existsSync(SAFARI_DRIVER_BIN)) {
    throw new Error(`Missing macOS safaridriver at ${SAFARI_DRIVER_BIN}`);
  }
  const args = process.argv.slice(2);
  let outDir = '';
  let allowActivate = true;
  let allowBackgroundMouseFallback = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out-dir' && args[i + 1]) {
      outDir = resolve(args[++i]);
    } else if (args[i] === '--no-activate') {
      allowActivate = false;
    } else if (args[i] === '--allow-background-mouse-fallback') {
      allowBackgroundMouseFallback = true;
    } else {
      throw new Error(`Unknown safari-audit flag "${args[i]}"`);
    }
  }

  const server = await startPreviewServer({ port: DEFAULT_SAFARI_APP_PORT });
  const driverUrl = `http://127.0.0.1:${DEFAULT_WEBDRIVER_PORT}`;
  const driverProc = spawn(SAFARI_DRIVER_BIN, ['-p', String(DEFAULT_WEBDRIVER_PORT)], {
    stdio: 'ignore',
    detached: false,
  });
  let sessionId = '';
  let overallPassed = false;

  try {
    await waitForDriver(driverUrl, driverProc);
    const session = await wd<{ sessionId?: string; capabilities?: Record<string, unknown> }>(
      driverUrl,
      '/session',
      'POST',
      { capabilities: { alwaysMatch: { browserName: 'safari' } } }
    );
    sessionId = session.sessionId ?? '';
    if (!sessionId) throw new Error('Safari WebDriver did not return sessionId');

    await wd(driverUrl, `/session/${sessionId}/window/rect`, 'POST', {
      x: 20,
      y: 48,
      width: 1133,
      height: 760,
    });
    await wd(driverUrl, `/session/${sessionId}/url`, 'POST', { url: `${server.baseUrl}/` });

    // Wait for Studio boot & restoration
    for (let i = 0; i < 40; i++) {
      const ok = await wd<boolean>(driverUrl, `/session/${sessionId}/execute/sync`, 'POST', {
        script:
          "return document.getElementById('app-shell')?.dataset.restored === 'true' && Boolean(window.__STUDIO_DEBUG__);",
        args: [],
      });
      if (ok) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    await wd(driverUrl, `/session/${sessionId}/execute/async`, 'POST', {
      script:
        'const done = arguments[0]; requestAnimationFrame(() => requestAnimationFrame(() => done(true)));',
      args: [],
    });

    const bootState = await wd<Record<string, unknown>>(
      driverUrl,
      `/session/${sessionId}/execute/sync`,
      'POST',
      {
        script: `
        return {
          ua: navigator.userAgent,
          restored: document.getElementById('app-shell')?.dataset.restored ?? '',
          hasDebug: Boolean(window.__STUDIO_DEBUG__),
          width: window.innerWidth,
          height: window.innerHeight,
        };
      `,
        args: [],
      }
    );

    // 1. Activate Safari window + run instrumented real W3C WebDriver mouse stroke
    const focusAfterActivate = await activateSafariWindow(driverUrl, sessionId, allowActivate);
    const box = await wd<{ left: number; top: number; width: number; height: number }>(
      driverUrl,
      `/session/${sessionId}/execute/sync`,
      'POST',
      {
        script: `
          const r = document.getElementById('studio-canvas').getBoundingClientRect();
          return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
        `,
        args: [],
      }
    );

    let attempt = await runRealMouseStrokeAttempt(driverUrl, sessionId, box);
    let retriedWarmup = false;
    if (attempt.undoDepth === attempt.beforeUndoDepth && attempt.pointerdownCount === 0) {
      retriedWarmup = true;
      await activateSafariWindow(driverUrl, sessionId, allowActivate);
      await performWarmupClick(driverUrl, sessionId, box);
      attempt = await runRealMouseStrokeAttempt(driverUrl, sessionId, box);
    }
    const mouseTelemetry: MouseStrokeTelemetry = { ...attempt, retriedWarmup };
    const mouseChanged =
      mouseTelemetry.undoDepth > mouseTelemetry.beforeUndoDepth &&
      mouseTelemetry.hash !== mouseTelemetry.beforeHash;

    const brushAndTouchCheck = await wd<{
      syntheticMouseOk: boolean;
      brushResults: Record<string, boolean>;
      palmRejected: boolean;
      lostCaptureTouchSafe: boolean;
      undoChanged: boolean;
      redoChanged: boolean;
      coloringChanged: boolean;
    }>(driverUrl, `/session/${sessionId}/execute/async`, 'POST', {
      script: `
        const done = arguments[0];
        (async () => {
          const dbg = window.__STUDIO_DEBUG__;
          const cv = document.getElementById('studio-canvas');
          const r = cv.getBoundingClientRect();
          const hash = () => dbg.getCanvasPixelHash();
          if (dbg.getUndoDepth() > 0) {
            dbg.triggerUndo();
            await new Promise((res) => setTimeout(res, 80));
          }

          const selectToolViaUi = async (tool) => {
            const direct = document.querySelector('#tool-rail .tool-btn[data-tool="' + tool + '"]');
            if (direct && getComputedStyle(direct).display !== 'none') {
              direct.click();
              await new Promise((res) => setTimeout(res, 40));
              return;
            }
            const brushBtn = document.getElementById('btn-active-brush');
            if (brushBtn && getComputedStyle(brushBtn).display !== 'none') {
              brushBtn.click();
              await new Promise((res) => setTimeout(res, 40));
            }
            const popBtn = document.querySelector('#brush-picker-grid .tool-btn[data-tool="' + tool + '"]');
            if (popBtn) popBtn.click();
            const closeBtn = document.getElementById('btn-close-brush-popover');
            if (closeBtn) closeBtn.click();
            await new Promise((res) => setTimeout(res, 40));
          };

          // Synthetic WebKit mouse stroke + lostpointercapture verification
          await selectToolViaUi('crayon');
          const beforeSynMouse = hash();
          const depthBeforeSynMouse = dbg.getUndoDepth();
          const mx0 = r.left + r.width * 0.25;
          const my0 = r.top + r.height * 0.35;
          const mx1 = r.left + r.width * 0.55;
          const my1 = r.top + r.height * 0.45;
          cv.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse',
            clientX: mx0, clientY: my0, buttons: 1, button: 0, isPrimary: true,
          }));
          await new Promise((res) => setTimeout(res, 35));
          cv.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse',
            clientX: mx1, clientY: my1, buttons: 1, isPrimary: true,
          }));
          cv.dispatchEvent(new PointerEvent('lostpointercapture', {
            bubbles: false, pointerId: 1, pointerType: 'mouse',
            clientX: 0, clientY: 0, buttons: 0,
          }));
          await new Promise((res) => setTimeout(res, 80));
          const syntheticMouseOk = hash() !== beforeSynMouse && dbg.getUndoDepth() > depthBeforeSynMouse;
          if (dbg.getUndoDepth() > depthBeforeSynMouse) {
            dbg.triggerUndo();
            await new Promise((res) => setTimeout(res, 60));
          }

          const dispatchTouch = async (startX, startY, endX, endY, width, height, dropCaptureZero = false) => {
            const x0 = r.left + startX;
            const y0 = r.top + startY;
            const x1 = r.left + endX;
            const y1 = r.top + endY;
            const mk = (type, x, y, extra = {}) => new PointerEvent(type, {
              bubbles: true, cancelable: true, pointerId: 21, pointerType: 'touch',
              clientX: x, clientY: y, width, height, pressure: 0.5, isPrimary: true, ...extra,
            });
            cv.dispatchEvent(mk('pointerdown', x0, y0));
            await new Promise((res) => setTimeout(res, 45));
            cv.dispatchEvent(mk('pointermove', (x0 + x1) * 0.5, (y0 + y1) * 0.5));
            if (dropCaptureZero) {
              cv.dispatchEvent(new PointerEvent('lostpointercapture', {
                bubbles: false, pointerId: 21, pointerType: 'touch', clientX: 0, clientY: 0, buttons: 0,
              }));
            }
            await new Promise((res) => setTimeout(res, 30));
            cv.dispatchEvent(mk('pointermove', x1, y1));
            window.dispatchEvent(mk('pointerup', x1, y1));
            await new Promise((res) => setTimeout(res, 90));
          };

          const brushResults = {};
          const tools = ['crayon', 'marker', 'watercolor', 'rainbow_glitter', 'chalk', 'spray'];
          let row = 0;
          for (const tool of tools) {
            await selectToolViaUi(tool);
            const before = hash();
            await dispatchTouch(70 + row * 40, 70, 170 + row * 40, 110, 56, 56);
            brushResults[tool] = hash() !== before;
            row += 1;
          }

          await selectToolViaUi('crayon');
          const beforeLost = hash();
          await dispatchTouch(90, 180, 260, 220, 68, 68, true);
          const lostCaptureTouchSafe = hash() !== beforeLost;

          const beforePalm = hash();
          await dispatchTouch(140, 240, 220, 240, 116, 104, false);
          const palmRejected = hash() === beforePalm;

          await selectToolViaUi('eraser');
          const beforeErase = hash();
          await dispatchTouch(90, 180, 260, 220, 54, 54, false);
          brushResults.eraser = hash() !== beforeErase;

          const hUndo0 = hash();
          dbg.triggerUndo();
          await new Promise((res) => setTimeout(res, 70));
          const undoChanged = hash() !== hUndo0;
          const hRedo0 = hash();
          dbg.triggerRedo();
          await new Promise((res) => setTimeout(res, 70));
          const redoChanged = hash() !== hRedo0;

          await dbg.loadColoringPage('animals-puppy');
          await new Promise((res) => setTimeout(res, 120));
          await selectToolViaUi('bucket');
          const beforeFill = hash();
          await dispatchTouch(r.width * 0.5, r.height * 0.5, r.width * 0.5, r.height * 0.5, 52, 52, false);
          const coloringChanged = hash() !== beforeFill;

          done({ syntheticMouseOk, brushResults, palmRejected, lostCaptureTouchSafe, undoChanged, redoChanged, coloringChanged });
        })().catch((err) => done({ error: String(err) }));
      `,
      args: [],
    });

    // Live resize check before reload, then reload persistence & compact portrait layout check
    await wd(driverUrl, `/session/${sessionId}/window/rect`, 'POST', {
      x: 20,
      y: 48,
      width: 744,
      height: 1080,
    });
    const resizeDeadline = Date.now() + 1200;
    while (Date.now() < resizeDeadline) {
      const settled = await wd<boolean>(driverUrl, `/session/${sessionId}/execute/sync`, 'POST', {
        script: `
          if (window.innerWidth !== 744) return false;
          const cv = document.getElementById('studio-canvas');
          const sh = window.__STUDIO_DEBUG__?.getSheetClientRect?.();
          if (!cv || !sh) return false;
          const cr = cv.getBoundingClientRect();
          const fill = Math.max(sh.width / Math.max(1, cr.width), sh.height / Math.max(1, cr.height));
          const cssAr = cr.width / Math.max(1, cr.height);
          const backAr = cv.width / Math.max(1, cv.height);
          const drift = Math.max(cssAr / backAr, backAr / cssAr) - 1;
          return fill >= 0.94 && drift <= 0.025;
        `,
        args: [],
      });
      if (settled) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    await wd(driverUrl, `/session/${sessionId}/execute/async`, 'POST', {
      script:
        'const done = arguments[0]; requestAnimationFrame(() => requestAnimationFrame(() => done(true)));',
      args: [],
    });

    const liveResizeMetrics = await wd<Record<string, number>>(
      driverUrl,
      `/session/${sessionId}/execute/sync`,
      'POST',
      {
        script: `
          const dbg = window.__STUDIO_DEBUG__;
          const cv = document.getElementById('studio-canvas').getBoundingClientRect();
          const el = document.getElementById('studio-canvas');
          const sh = dbg.getSheetClientRect?.() || cv;
          const cssAr = cv.width / Math.max(1, cv.height);
          const backAr = el.width / Math.max(1, el.height);
          return {
            sheetFillRatio: Number(Math.max(sh.width / Math.max(1, cv.width), sh.height / Math.max(1, cv.height)).toFixed(3)),
            backingArDrift: Number((Math.max(cssAr / backAr, backAr / cssAr) - 1).toFixed(4)),
            canvasAreaRatio: Number(((cv.width * cv.height) / (window.innerWidth * window.innerHeight)).toFixed(3)),
          };
        `,
        args: [],
      }
    );
    await wd(driverUrl, `/session/${sessionId}/refresh`, 'POST', {});
    for (let i = 0; i < 40; i++) {
      const ok = await wd<boolean>(driverUrl, `/session/${sessionId}/execute/sync`, 'POST', {
        script: "return document.getElementById('app-shell')?.dataset.restored === 'true';",
        args: [],
      });
      if (ok) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    const layoutAfterReload = await wd<Record<string, unknown>>(
      driverUrl,
      `/session/${sessionId}/execute/sync`,
      'POST',
      {
        script: `
          const dbg = window.__STUDIO_DEBUG__;
          const cv = document.getElementById('studio-canvas').getBoundingClientRect();
          const el = document.getElementById('studio-canvas');
          const sh = dbg.getSheetClientRect?.() || cv;
          const cssAr = cv.width / Math.max(1, cv.height);
          const backAr = el.width / Math.max(1, el.height);
          const stickVisible = getComputedStyle(document.getElementById('btn-compact-stickers')).display !== 'none';
          return {
            restoredWithUndoOrColoring: dbg.getActiveColoringPageId() === 'animals-puppy',
            innerW: window.innerWidth,
            innerH: window.innerHeight,
            canvasAreaRatio: Number(((cv.width * cv.height) / (window.innerWidth * window.innerHeight)).toFixed(3)),
            sheetFillRatio: Number(Math.max(sh.width / Math.max(1, cv.width), sh.height / Math.max(1, cv.height)).toFixed(3)),
            backingArDrift: Number((Math.max(cssAr / backAr, backAr / cssAr) - 1).toFixed(4)),
            compactStickersVisible: stickVisible,
          };
        `,
        args: [],
      }
    );

    if (outDir) {
      mkdirSync(outDir, { recursive: true });
      const b64Shot = await wd<string>(driverUrl, `/session/${sessionId}/screenshot`, 'GET');
      writeFileSync(resolve(outDir, 'safari-27-compact-portrait.png'), Buffer.from(b64Shot, 'base64'));
    }

    const mouseActionStatus: MouseActionStatus = mouseChanged
      ? 'passed'
      : mouseTelemetry.hasFocusAfter || mouseTelemetry.pointerdownCount > 0
        ? 'failed-app-or-webkit'
        : 'blocked-no-macos-focus';

    if (mouseActionStatus === 'blocked-no-macos-focus') {
      process.stderr.write(
        '[safari-audit] W3C /actions mouse stroke was dropped by macOS AppKit because Safari stayed unfocused ' +
          `(hasFocusAfter=${mouseTelemetry.hasFocusAfter}, pointerdownCount=${mouseTelemetry.pointerdownCount}). ` +
          'Run in an unlocked foreground macOS GUI session or opt in explicitly with --allow-background-mouse-fallback.\n'
      );
    }

    const mouseVerdictOk =
      mouseActionStatus === 'passed' ||
      (mouseActionStatus === 'blocked-no-macos-focus' &&
        allowBackgroundMouseFallback &&
        !mouseTelemetry.hasFocusAfter &&
        mouseTelemetry.pointerdownCount === 0 &&
        brushAndTouchCheck.syntheticMouseOk);

    const allBrushesOk = Object.values(brushAndTouchCheck.brushResults).every(Boolean);
    const liveOk =
      (liveResizeMetrics.sheetFillRatio ?? 0) >= 0.94 &&
      (liveResizeMetrics.backingArDrift ?? 1) <= 0.025 &&
      (liveResizeMetrics.canvasAreaRatio ?? 0) >= 0.52;
    const reloadGeomOk =
      Number(layoutAfterReload.sheetFillRatio ?? 0) >= 0.94 &&
      Number(layoutAfterReload.backingArDrift ?? 1) <= 0.025 &&
      Number(layoutAfterReload.canvasAreaRatio ?? 0) >= 0.52;
    overallPassed =
      mouseVerdictOk &&
      brushAndTouchCheck.syntheticMouseOk &&
      allBrushesOk &&
      brushAndTouchCheck.palmRejected &&
      brushAndTouchCheck.lostCaptureTouchSafe &&
      brushAndTouchCheck.undoChanged &&
      brushAndTouchCheck.redoChanged &&
      brushAndTouchCheck.coloringChanged &&
      Boolean(layoutAfterReload.restoredWithUndoOrColoring) &&
      Boolean(layoutAfterReload.compactStickersVisible) &&
      liveOk &&
      reloadGeomOk;

    console.log(
      JSON.stringify(
        {
          passed: overallPassed,
          mouseActionStatus,
          mouseChanged,
          allowBackgroundMouseFallback,
          focusAfterActivate,
          mouseTelemetry,
          bootState,
          brushAndTouchCheck,
          liveResizeMetrics,
          layoutAfterReload,
        },
        null,
        2
      )
    );
  } finally {
    if (sessionId) {
      await fetch(`${driverUrl}/session/${sessionId}`, { method: 'DELETE' }).catch(() => {});
    }
    if (driverProc.exitCode === null && !driverProc.killed) {
      driverProc.kill('SIGKILL');
    }
    server.stop();
  }
  if (!overallPassed) process.exit(1);
}

void main();
