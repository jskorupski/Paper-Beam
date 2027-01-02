import type { CDPSession, Page } from '@playwright/test';
import { waitForLayoutSettle } from './studio-e2e-helpers';

export interface PenOpts {
  selector?: string;
  pointerId?: number;
  pointerType?: 'pen' | 'touch' | 'mouse';
  button?: number;
  buttons?: number;
  pressure?: number;
  tiltX?: number;
  tiltY?: number;
  altitudeAngle?: number;
  azimuthAngle?: number;
  twist?: number;
  steps?: number;
}

export interface BoxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type PenEventType = 'pointerenter' | 'pointermove' | 'pointerdown' | 'pointerup' | 'pointercancel';

export async function sendPenEvents(
  page: Page,
  selector: string,
  events: ReadonlyArray<PenOpts & { type: PenEventType; x: number; y: number }>,
  stepFrames = false
): Promise<void> {
  await page.evaluate(
    async ({ sel, list, useRaf }) => {
      const target = document.querySelector(sel);
      if (!target) throw new Error(`Missing target ${sel}`);
      const raf = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
      for (let i = 0; i < list.length; i++) {
        if (useRaf && i > 0) await raf();
        const o = list[i];
        const init: PointerEventInit & { altitudeAngle?: number; azimuthAngle?: number } = {
          bubbles: true,
          cancelable: true,
          pointerId: o.pointerId ?? 21,
          pointerType: o.pointerType ?? 'pen',
          isPrimary: true,
          button: o.button ?? 0,
          buttons: o.buttons ?? 0,
          pressure: o.pressure ?? 0,
          clientX: o.x,
          clientY: o.y,
          width: 1,
          height: 1,
          tiltX: o.tiltX ?? 0,
          tiltY: o.tiltY ?? 0,
          twist: o.twist ?? 0,
        };
        if (o.altitudeAngle !== undefined) init.altitudeAngle = o.altitudeAngle;
        if (o.azimuthAngle !== undefined) init.azimuthAngle = o.azimuthAngle;
        const ev = new PointerEvent(o.type, init);
        const ext = ev as PointerEvent & { altitudeAngle?: number; azimuthAngle?: number };
        if (o.altitudeAngle !== undefined && Math.abs((ext.altitudeAngle ?? -99) - o.altitudeAngle) > 1e-3) {
          Object.defineProperty(ev, 'altitudeAngle', { value: o.altitudeAngle, configurable: true });
        }
        if (o.azimuthAngle !== undefined && Math.abs((ext.azimuthAngle ?? -99) - o.azimuthAngle) > 1e-3) {
          Object.defineProperty(ev, 'azimuthAngle', { value: o.azimuthAngle, configurable: true });
        }
        if (o.pressure !== undefined && Math.abs(ev.pressure - o.pressure) > 1e-4) {
          Object.defineProperty(ev, 'pressure', { value: o.pressure, configurable: true });
        }
        target.dispatchEvent(ev);
      }
    },
    { sel: selector, list: events, useRaf: stepFrames }
  );
}

export async function hoverPen(page: Page, x: number, y: number, o: PenOpts = {}): Promise<void> {
  await sendPenEvents(page, o.selector ?? '#studio-canvas', [
    { type: 'pointermove', x, y, buttons: 0, pressure: 0, ...o },
  ]);
  await waitForLayoutSettle(page);
}

export async function strokePen(
  page: Page,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  o: PenOpts = {}
): Promise<void> {
  const steps = o.steps ?? 8;
  const downBtn = o.button ?? 0;
  const downBtns = o.buttons ?? 1;
  const press = o.pressure ?? 0.5;
  const seq: Array<PenOpts & { type: PenEventType; x: number; y: number }> = [
    { ...o, type: 'pointerdown', x: x0, y: y0, button: downBtn, buttons: downBtns, pressure: press },
  ];
  for (let i = 1; i <= steps; i++) {
    const u = i / steps;
    seq.push({
      ...o,
      type: 'pointermove',
      x: x0 + (x1 - x0) * u,
      y: y0 + (y1 - y0) * u,
      button: -1,
      buttons: downBtns,
      pressure: press,
    });
  }
  seq.push({ ...o, type: 'pointerup', x: x1, y: y1, button: downBtn, buttons: 0, pressure: 0 });
  await sendPenEvents(page, o.selector ?? '#studio-canvas', seq, true);
  await waitForLayoutSettle(page);
}

export async function strokeFrac(
  page: Page,
  box: BoxRect,
  x0f: number,
  y0f: number,
  x1f: number,
  y1f: number,
  o: PenOpts = {}
): Promise<void> {
  await strokePen(
    page,
    box.x + box.width * x0f,
    box.y + box.height * y0f,
    box.x + box.width * x1f,
    box.y + box.height * y1f,
    o
  );
}

export async function dispatchCdpPinch(
  client: CDPSession,
  page: Page,
  cx: number,
  cy: number,
  r0: number,
  r1: number
): Promise<void> {
  const pt = (id: number, x: number, y: number) => ({
    id,
    x: Math.round(x),
    y: Math.round(y),
    radiusX: 8,
    radiusY: 8,
  });
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt(1, cx - r0, cy)] });
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [pt(1, cx - r0, cy), pt(2, cx + r0, cy)],
  });
  for (let i = 1; i <= 5; i++) {
    const r = r0 + ((r1 - r0) * i) / 5;
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [pt(1, cx - r, cy), pt(2, cx + r, cy)],
    });
    await waitForLayoutSettle(page);
  }
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await waitForLayoutSettle(page);
}

export async function getActiveToolbarTool(page: Page): Promise<string | null> {
  return page.evaluate(
    () =>
      document.querySelector('#tool-rail .tool-btn[aria-pressed="true"]')?.getAttribute('data-tool') ??
      document
        .querySelector('#brush-picker-grid .tool-btn[aria-pressed="true"]')
        ?.getAttribute('data-tool') ??
      null
  );
}

export async function hashCanvasById(page: Page, id: string): Promise<string> {
  return page.evaluate((elId) => {
    const cv = document.getElementById(elId) as HTMLCanvasElement | null;
    const ctx = cv?.getContext('2d');
    if (!cv || !ctx || cv.width === 0) return '';
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
    let h = 2166136261;
    for (let i = 0; i < d.length; i += 17) {
      h ^= d[i];
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }, id);
}

export async function countCanvasInkBands(page: Page, id: string, mode: 'alpha' | 'red') {
  return page.evaluate(
    ({ elId, m }) => {
      const cv = document.getElementById(elId) as HTMLCanvasElement | null;
      const ctx = cv?.getContext('2d');
      if (!cv || !ctx) return { light: 0, heavy: 0 };
      const scan = (y0f: number, y1f: number) => {
        const y0 = Math.floor(cv.height * y0f);
        const d = ctx.getImageData(0, y0, cv.width, Math.max(1, Math.floor(cv.height * y1f) - y0)).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) {
          if (m === 'alpha' ? d[i + 3] > 40 : d[i + 1] < 210 && d[i + 2] < 200) n += 1;
        }
        return n;
      };
      return { light: scan(0.1, 0.44), heavy: scan(0.56, 0.9) };
    },
    { elId: id, m: mode }
  );
}

export async function readHoverCursor(page: Page) {
  return page.evaluate(() => {
    const mat = document.querySelector('.paper-mat');
    const layer = document.querySelector('.paper-mat > .stylus-hover-layer') as HTMLElement | null;
    const cursor = document.getElementById('stylus-hover-cursor') as HTMLElement | null;
    if (!mat || !layer || !cursor) return { mounted: false } as const;
    const mr = mat.getBoundingClientRect();
    const lr = layer.getBoundingClientRect();
    return {
      mounted: true,
      parentIsLayer: cursor.parentElement === layer,
      hidden: cursor.hidden,
      display: getComputedStyle(cursor).display,
      layerOverflow: getComputedStyle(layer).overflow,
      layerInsideMat:
        lr.left >= mr.left - 1 &&
        lr.top >= mr.top - 1 &&
        lr.right <= mr.right + 1 &&
        lr.bottom <= mr.bottom + 1,
      widthCss: Number.parseFloat(cursor.style.getPropertyValue('--hover-w') || '0'),
      rotRad: Number.parseFloat(cursor.style.getPropertyValue('--hover-rot') || '0'),
      mode: cursor.dataset.hoverMode ?? '',
      shape: cursor.dataset.hoverShape ?? '',
      style: cursor.dataset.hoverStyle ?? '',
    } as const;
  });
}
