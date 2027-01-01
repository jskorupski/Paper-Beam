import type { Page } from './agent-harness';
import type { ViewportPreset } from './viewport-matrix';

export interface AspectResizeAuditOptions {
  restoreViewport?: boolean;
}

async function waitForResizeMetricsSettle(
  page: Page,
  expectedWidth: number,
  expectedHeight: number
): Promise<void> {
  await page
    .waitForFunction(
      ({ w, h }) => {
        if (window.innerWidth !== w || window.innerHeight !== h) return false;
        const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
        const sheet = window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null;
        if (!c || !sheet || c.clientWidth <= 0 || c.clientHeight <= 0 || c.height <= 0) return false;
        const cr = c.getBoundingClientRect();
        const fill = Math.min(sheet.width / Math.max(1, cr.width), sheet.height / Math.max(1, cr.height));
        const domAr = c.clientWidth / c.clientHeight;
        const backAr = c.width / c.height;
        const drift = Math.abs(domAr - backAr) / Math.max(domAr, backAr);
        const overflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
        return overflow <= 1 && fill >= 0.94 && drift <= 0.025;
      },
      { w: expectedWidth, h: expectedHeight },
      { timeout: 400 }
    )
    .catch(() => undefined);
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  );
}

/**
 * Verifies dynamic aspect-ratio, chrome-toggle, and URL-bar invariants during `ui-probe --all-states`:
 * - Live orientation flip & phone URL-bar height shrink keep `SHEET-FILL-01 >= 0.94`,
 *   `BACKING-AR-01 <= 0.025`, and `0px` document overflow.
 * - Optionally restores the viewport to its preset dimensions afterward (pass `{ restoreViewport: false }`
 *   when closing the browser context immediately after this check).
 */
export async function auditAspectResizeAndUrlBar(
  page: Page,
  preset: ViewportPreset,
  options?: AspectResizeAuditOptions
): Promise<string[]> {
  const restoreViewport = options?.restoreViewport ?? true;
  const failures: string[] = [];
  const checkNow = async (tag: string, expectedW: number, expectedH: number): Promise<void> => {
    await waitForResizeMetricsSettle(page, expectedW, expectedH);
    const m = await page.evaluate(() => {
      const c = document.getElementById('studio-canvas') as HTMLCanvasElement | null;
      const sheet = window.__STUDIO_DEBUG__?.getSheetClientRect?.() ?? null;
      if (!c || !sheet || c.clientWidth <= 0 || c.clientHeight <= 0 || c.height <= 0) {
        return { ok: false, overflow: 999, fill: 0, drift: 1 };
      }
      const cr = c.getBoundingClientRect();
      const fill = Math.min(sheet.width / Math.max(1, cr.width), sheet.height / Math.max(1, cr.height));
      const domAr = c.clientWidth / c.clientHeight;
      const backAr = c.width / c.height;
      const drift = Math.abs(domAr - backAr) / Math.max(domAr, backAr);
      const overflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
      return { ok: true, overflow, fill, drift };
    });
    if (!m.ok || m.overflow > 1 || m.fill < 0.94 || m.drift > 0.025) {
      failures.push(
        `[${preset.name}] ASPECT-RESIZE-01 (${tag}): fill=${m.fill.toFixed(3)} drift=${m.drift.toFixed(3)} overflow=${m.overflow}px`
      );
    }
  };

  try {
    // 1. Live orientation flip
    await page.setViewportSize({ width: preset.height, height: preset.width });
    await checkNow('orientation-flip', preset.height, preset.width);

    // 2. Return to preset and simulate mobile URL-bar height shrink / expand
    const isPortraitPhone = preset.width <= 699 && preset.height > preset.width;
    const shrinkH = isPortraitPhone ? 120 : preset.height <= 450 ? 64 : 80;
    if (preset.height - shrinkH >= 320) {
      const targetH = preset.height - shrinkH;
      await page.setViewportSize({ width: preset.width, height: targetH });
      await checkNow('url-bar-shrink', preset.width, targetH);
    }
  } finally {
    if (restoreViewport) {
      await page.setViewportSize({ width: preset.width, height: preset.height });
      await waitForResizeMetricsSettle(page, preset.width, preset.height);
    }
  }

  return failures;
}
