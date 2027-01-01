/**
 * Live WCAG 2.1 text contrast & theme resolution auditor (`DARK-MODE-CONTRAST-01`) for PaperBeam.
 */

import type { Page } from '@playwright/test';

export interface ThemeContrastReport {
  passed: boolean;
  resolvedTheme: string;
  colorScheme: string;
  checkedCount: number;
  violations: string[];
}

/**
 * Verifies computed text contrast (`>= 4.5:1` normal, `>= 3.0:1` large bold) across visible
 * non-disabled controls, labels, headings, and status text in the active light or dark theme.
 */
export async function auditThemeContrast(
  page: Page,
  expectedTheme?: 'light' | 'dark'
): Promise<ThemeContrastReport> {
  return page.evaluate((exp) => {
    const root = document.documentElement;
    const resolvedTheme = root.dataset.theme ?? 'unknown';
    const colorScheme = getComputedStyle(root).colorScheme;
    const violations: string[] = [];

    if (exp && resolvedTheme !== exp) {
      violations.push(`resolved-theme(${resolvedTheme}!=${exp})`);
    }
    if (exp && !colorScheme.includes(exp)) {
      violations.push(`color-scheme(${colorScheme}!~=${exp})`);
    }

    type Rgba = [number, number, number, number];
    const parseColor = (raw: string): Rgba | null => {
      const m = raw.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i);
      if (!m) return null;
      return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1];
    };
    const composite = (fg: Rgba, bg: Rgba): Rgba => {
      const a = fg[3];
      return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1];
    };
    const luminance = ([r, g, b]: Rgba): number => {
      const ch = [r, g, b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const contrast = (a: Rgba, b: Rgba): number => {
      const l1 = luminance(a);
      const l2 = luminance(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const extractFirstBg = (el: HTMLElement): Rgba | null => {
      const cs = getComputedStyle(el);
      const solid = parseColor(cs.backgroundColor);
      if (solid && solid[3] > 0.05) return solid;
      if (cs.backgroundImage && cs.backgroundImage !== 'none') {
        const gm = cs.backgroundImage.match(/rgba?\([^)]+\)/i);
        if (gm) return parseColor(gm[0]);
      }
      return null;
    };
    const resolveBg = (el: HTMLElement): Rgba => {
      const chain: Rgba[] = [];
      let cur: HTMLElement | null = el;
      while (cur) {
        const layer = extractFirstBg(cur);
        if (layer) chain.push(layer);
        cur = cur.parentElement;
      }
      let base: Rgba = resolvedTheme === 'dark' ? [63, 56, 50, 1] : [244, 236, 224, 1];
      for (let i = chain.length - 1; i >= 0; i--) {
        base = composite(chain[i], base);
      }
      return base;
    };

    const selectors = [
      'button:not(.swatch-btn):not(.studio-saved-swatch):not(.studio-sb-cell):not(.gallery-thumb-btn)',
      '.cta-label',
      '.sheets-count-badge',
      '.gallery-total-pill',
      '.gallery-filter-btn',
      '.gallery-new-label',
      '.gallery-now-badge',
      '.gallery-date-chip',
      '.folio-status-label',
      '.tray-title',
      '.picker-title',
      '.parent-gate-title',
      '.parent-gate-subtitle',
      '.parent-toggle-label',
      '.parent-toggle-hint',
      '.parent-storage-label',
      '.parent-tip-title',
      '.parent-tip-body',
      '.tier-age-badge',
      '.tier-hold-hint',
      '.gallery-nudge-banner',
      '.undo-toast',
    ];
    let checkedCount = 0;
    const seen = new Set<HTMLElement>();
    for (const el of document.querySelectorAll<HTMLElement>(selectors.join(', '))) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (el.closest('[hidden]')) continue;
      if (el.classList.contains('is-disabled') || el.hasAttribute('disabled')) continue;
      if (el.getAttribute('aria-disabled') === 'true') continue;
      if (el.closest('.paper-chip[data-paper-stock]')) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number.parseFloat(cs.opacity) < 0.7) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const text = (el.textContent ?? '').trim();
      if (!text) continue;
      if (el.tagName === 'BUTTON' && el.querySelector('.cta-label')) continue;

      const fg = parseColor(cs.color);
      if (!fg) continue;
      const bg = resolveBg(el);
      const effectiveFg = composite(fg, bg);
      const ratio = contrast(effectiveFg, bg);
      const fontSize = Number.parseFloat(cs.fontSize) || 14;
      const fontWeight = Number.parseInt(cs.fontWeight, 10) || 400;
      const minRatio = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700) ? 3.0 : 4.5;
      checkedCount++;
      if (ratio < minRatio) {
        const tag = el.id ? `#${el.id}` : el.getAttribute('aria-label') || text.slice(0, 20);
        violations.push(`${tag}(${ratio.toFixed(2)}<${minRatio})`);
      }
    }

    return {
      passed: violations.length === 0 && checkedCount > 0,
      resolvedTheme,
      colorScheme,
      checkedCount,
      violations,
    };
  }, expectedTheme);
}
