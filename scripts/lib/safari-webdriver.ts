/**
 * W3C WebDriver HTTP client, macOS Safari foreground activation, and instrumented real-mouse
 * stroke helpers for `scripts/safari-audit.ts`.
 */

import { execFileSync, type SpawnedChildProcess } from 'node:child_process';

export interface MouseStrokeTelemetry {
  beforeUndoDepth: number;
  undoDepth: number;
  beforeHash: string;
  hash: string;
  pointerdownCount: number;
  pointermoveCount: number;
  pointerupCount: number;
  blurCount: number;
  hasFocusBefore: boolean;
  hasFocusAfter: boolean;
  retriedWarmup: boolean;
}

export type MouseActionStatus = 'passed' | 'failed-app-or-webkit' | 'blocked-no-macos-focus';

export async function waitForDriver(driverUrl: string, proc: SpawnedChildProcess): Promise<void> {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`safaridriver exited early with code ${proc.exitCode}`);
    }
    try {
      const res = await fetch(`${driverUrl}/status`);
      if (res.ok) return;
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for safaridriver on ${driverUrl}`);
}

export async function wd<T>(driverUrl: string, path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(`${driverUrl}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const rawText = await res.text();
  let json: { value?: T & { error?: string; message?: string } } | null = null;
  if (rawText.trim().length > 0) {
    try {
      json = JSON.parse(rawText) as { value?: T & { error?: string; message?: string } };
    } catch {
      throw new Error(
        `WebDriver ${method} ${path} returned non-JSON (HTTP ${res.status}): ${rawText.slice(0, 200)}`
      );
    }
  }
  if (!res.ok || json?.value?.error) {
    throw new Error(
      `WebDriver ${method} ${path} failed: ${json?.value?.error ?? res.status} — ${json?.value?.message ?? rawText.slice(0, 200)}`
    );
  }
  return (json?.value ?? null) as T;
}

export async function activateSafariWindow(
  driverUrl: string,
  sessionId: string,
  allowActivate: boolean
): Promise<{ hasFocus: boolean; visibilityState: string }> {
  try {
    const handle = await wd<string>(driverUrl, `/session/${sessionId}/window`, 'GET');
    if (handle) {
      await wd(driverUrl, `/session/${sessionId}/window`, 'POST', { handle });
    }
  } catch {
    // Continue even if handle switch is a no-op
  }

  if (process.platform === 'darwin' && allowActivate) {
    try {
      execFileSync('/usr/bin/open', ['-a', 'Safari'], { stdio: 'ignore', timeout: 2000 });
    } catch {
      // Non-fatal: LaunchServices activation can be unavailable in headless sessions
    }
  }

  await wd(driverUrl, `/session/${sessionId}/execute/sync`, 'POST', {
    script: 'try { window.focus(); } catch {} return true;',
    args: [],
  }).catch(() => undefined);

  const deadline = Date.now() + 1000;
  let state = { hasFocus: false, visibilityState: 'unknown' };
  while (Date.now() < deadline) {
    state = await wd<{ hasFocus: boolean; visibilityState: string }>(
      driverUrl,
      `/session/${sessionId}/execute/sync`,
      'POST',
      {
        script: 'return { hasFocus: document.hasFocus(), visibilityState: document.visibilityState };',
        args: [],
      }
    );
    if (state.hasFocus && state.visibilityState === 'visible') return state;
    await new Promise((r) => setTimeout(r, 60));
  }
  return state;
}

export async function runRealMouseStrokeAttempt(
  driverUrl: string,
  sessionId: string,
  box: { left: number; top: number; width: number; height: number }
): Promise<Omit<MouseStrokeTelemetry, 'retriedWarmup'>> {
  const before = await wd<{ undoDepth: number; hash: string; hasFocus: boolean }>(
    driverUrl,
    `/session/${sessionId}/execute/sync`,
    'POST',
    {
      script: `
        const dbg = window.__STUDIO_DEBUG__;
        const cv = document.getElementById('studio-canvas');
        const stats = {
          pointerdownCount: 0,
          pointermoveCount: 0,
          pointerupCount: 0,
          blurCount: 0,
          hasFocusBefore: document.hasFocus(),
        };
        const onDown = () => { stats.pointerdownCount += 1; };
        const onMove = () => { stats.pointermoveCount += 1; };
        const onUp = () => { stats.pointerupCount += 1; };
        const onBlur = () => { stats.blurCount += 1; };
        cv.addEventListener('pointerdown', onDown, true);
        cv.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('blur', onBlur, true);
        window.__SAFARI_MOUSE_PROBE__ = {
          stats,
          cleanup: () => {
            cv.removeEventListener('pointerdown', onDown, true);
            cv.removeEventListener('pointermove', onMove, true);
            window.removeEventListener('pointerup', onUp, true);
            window.removeEventListener('blur', onBlur, true);
          },
        };
        return {
          undoDepth: dbg.getUndoDepth(),
          hash: dbg.getCanvasPixelHash(),
          hasFocus: stats.hasFocusBefore,
        };
      `,
      args: [],
    }
  );

  const x0 = Math.round(box.left + box.width * 0.25);
  const y0 = Math.round(box.top + box.height * 0.35);
  const x1 = Math.round(box.left + box.width * 0.55);
  const y1 = Math.round(box.top + box.height * 0.45);
  const x2 = Math.round(box.left + box.width * 0.4);
  const y2 = Math.round(box.top + box.height * 0.65);

  await wd(driverUrl, `/session/${sessionId}/actions`, 'POST', {
    actions: [
      {
        type: 'pointer',
        id: 'mouse',
        parameters: { pointerType: 'mouse' },
        actions: [
          { type: 'pointerMove', origin: 'viewport', duration: 0, x: x0, y: y0 },
          { type: 'pointerDown', button: 0 },
          { type: 'pointerMove', origin: 'viewport', duration: 120, x: x1, y: y1 },
          { type: 'pointerMove', origin: 'viewport', duration: 120, x: x2, y: y2 },
          { type: 'pointerUp', button: 0 },
        ],
      },
    ],
  });
  await wd(driverUrl, `/session/${sessionId}/actions`, 'DELETE').catch(() => undefined);

  const pollDeadline = Date.now() + 600;
  while (Date.now() < pollDeadline) {
    const curDepth = await wd<number>(driverUrl, `/session/${sessionId}/execute/sync`, 'POST', {
      script: 'return window.__STUDIO_DEBUG__?.getUndoDepth?.() ?? 0;',
      args: [],
    });
    if (curDepth > before.undoDepth) break;
    await new Promise((r) => setTimeout(r, 40));
  }

  const after = await wd<{
    undoDepth: number;
    hash: string;
    pointerdownCount: number;
    pointermoveCount: number;
    pointerupCount: number;
    blurCount: number;
    hasFocusBefore: boolean;
    hasFocusAfter: boolean;
  }>(driverUrl, `/session/${sessionId}/execute/sync`, 'POST', {
    script: `
      const dbg = window.__STUDIO_DEBUG__;
      const probe = window.__SAFARI_MOUSE_PROBE__;
      if (probe) {
        probe.cleanup();
        delete window.__SAFARI_MOUSE_PROBE__;
      }
      const s = probe?.stats ?? {
        pointerdownCount: 0,
        pointermoveCount: 0,
        pointerupCount: 0,
        blurCount: 0,
        hasFocusBefore: false,
      };
      return {
        undoDepth: dbg.getUndoDepth(),
        hash: dbg.getCanvasPixelHash(),
        pointerdownCount: s.pointerdownCount,
        pointermoveCount: s.pointermoveCount,
        pointerupCount: s.pointerupCount,
        blurCount: s.blurCount,
        hasFocusBefore: s.hasFocusBefore,
        hasFocusAfter: document.hasFocus(),
      };
    `,
    args: [],
  });

  return {
    beforeUndoDepth: before.undoDepth,
    beforeHash: before.hash,
    ...after,
  };
}

export async function performWarmupClick(
  driverUrl: string,
  sessionId: string,
  box: { left: number; top: number; width: number; height: number }
): Promise<void> {
  const safePt = await wd<{ x: number; y: number }>(driverUrl, `/session/${sessionId}/execute/sync`, 'POST', {
    script: `
        const bar = document.getElementById('top-calm-bar');
        if (bar) {
          const r = bar.getBoundingClientRect();
          for (let fx = 0.5; fx <= 0.85; fx += 0.05) {
            const x = Math.round(r.left + r.width * fx);
            const y = Math.round(r.top + r.height * 0.5);
            const el = document.elementFromPoint(x, y);
            if (el && !el.closest('button, input, a, [role="button"]')) {
              return { x, y };
            }
          }
        }
        return { x: Math.round(${box.left} + 6), y: Math.round(${box.top} + 6) };
      `,
    args: [],
  });
  await wd(driverUrl, `/session/${sessionId}/actions`, 'POST', {
    actions: [
      {
        type: 'pointer',
        id: 'mouse',
        parameters: { pointerType: 'mouse' },
        actions: [
          { type: 'pointerMove', origin: 'viewport', duration: 0, x: safePt.x, y: safePt.y },
          { type: 'pointerDown', button: 0 },
          { type: 'pointerUp', button: 0 },
        ],
      },
    ],
  }).catch(() => undefined);
  await wd(driverUrl, `/session/${sessionId}/actions`, 'DELETE').catch(() => undefined);
}
