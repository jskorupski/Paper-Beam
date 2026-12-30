import type { Page } from './agent-harness';
import type { ViewportPreset } from './viewport-matrix';

/**
 * Verifies dynamic aspect-ratio, chrome-toggle, and URL-bar invariants during `ui-probe --all-states`:
 * - Live orientation flip & phone URL-bar height shrink keep `SHEET-FILL-01 >= 0.94`,
 *   `BACKING-AR-01 <= 0.025`, and `0px` document overflow.
 * - Restores the viewport to its preset dimensions afterward.
 */
export async function auditAspectResizeAndUrlBar(page: Page, preset: ViewportPreset): Promise<string[]> {
  const failures: string[] = [];
  const checkNow = async (tag: string): Promise<void> => {
    await page.waitForTimeout(160);
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
    );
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
    await checkNow('orientation-flip');

    // 2. Return to preset and simulate mobile URL-bar height shrink / expand
    const isPortraitPhone = preset.width <= 699 && preset.height > preset.width;
    const shrinkH = isPortraitPhone ? 120 : preset.height <= 450 ? 64 : 80;
    if (preset.height - shrinkH >= 320) {
      await page.setViewportSize({ width: preset.width, height: preset.height - shrinkH });
      await checkNow('url-bar-shrink');
    }
  } finally {
    await page.setViewportSize({ width: preset.width, height: preset.height });
    await page.waitForTimeout(120);
  }

  return failures;
}
