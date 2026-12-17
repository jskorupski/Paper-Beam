import type { Page } from '@playwright/test';

/**
 * Audits panel/popover/modal overflow, uniform menu button heights, Parent Settings theme button
 * flex fill, themed `[data-allow-scroll="y"]` scrollbars (`PANEL-OVERFLOW-01`, `SCROLL-THEME-01`),
 * and concentric container/child corner radii (`CORNER-RADIUS-01`).
 */
export async function auditPanelsScrollAndRadii(page: Page, isPhone: boolean): Promise<string[]> {
  return page.evaluate((phoneMode) => {
    const violations: string[] = [];

    const isVisible = (el: Element | null): el is HTMLElement => {
      if (!(el instanceof HTMLElement)) return false;
      if (el.closest('[hidden]')) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    const tagOf = (el: Element): string =>
      el.id ? `#${el.id}` : el.getAttribute('aria-label') || el.tagName.toLowerCase();

    for (const panel of document.querySelectorAll<HTMLElement>(
      '#top-calm-bar, #folio-header, #tool-rail, .desk-popover, #sticker-studio-drawer, dialog[open] .dialog-card, .picker-header, .sticker-drawer-head, .gallery-card-actions, .parent-gate-header'
    )) {
      if (
        ((panel.id === 'color-tray-popover' || panel.id === 'desk-menu-popover') && !phoneMode) ||
        !isVisible(panel)
      ) {
        continue;
      }
      const pcs = getComputedStyle(panel);
      const allowPanelScrollY =
        panel.hasAttribute('data-allow-scroll') || pcs.overflowY === 'auto' || pcs.overflowY === 'scroll';
      if (panel.scrollWidth > panel.clientWidth + 2) {
        violations.push(`panel-hscroll:${tagOf(panel)}(${panel.scrollWidth}>${panel.clientWidth})`);
      }
      if (!allowPanelScrollY && panel.scrollHeight > panel.clientHeight + 2) {
        violations.push(`panel-vscroll:${tagOf(panel)}(${panel.scrollHeight}>${panel.clientHeight})`);
      }
      if (
        panel.id === 'desk-menu-popover' ||
        panel.id === 'brush-popover' ||
        panel.id === 'sticker-studio-drawer'
      ) {
        if (panel.scrollHeight > panel.clientHeight + 2) {
          violations.push(`panel-vscroll:${tagOf(panel)}(${panel.scrollHeight}>${panel.clientHeight})`);
        }
      }
      if (panel.id === 'desk-menu-popover') {
        const itemHeights = Array.from(panel.querySelectorAll<HTMLElement>(':scope > .clay-btn'))
          .filter((el) => isVisible(el))
          .map((el) => Math.round(el.getBoundingClientRect().height));
        if (itemHeights.length > 1 && Math.max(...itemHeights) - Math.min(...itemHeights) > 2) {
          violations.push(`uneven-menu-buttons:#desk-menu-popover(${itemHeights.join(',')})`);
        }
      }
      for (const btn of panel.querySelectorAll<HTMLElement>(
        'button, .clay-btn, .cta-label, .gallery-new-label, .gallery-card, .coloring-card-btn, .tier-card, .symmetry-option-btn, .paper-chip, .palette-tab, .finish-chip, .layer-row, .gallery-filter-btn'
      )) {
        if (!isVisible(btn)) continue;
        const isInlineTextSpan =
          btn.classList.contains('cta-label') || btn.classList.contains('gallery-new-label');
        const bcs = getComputedStyle(btn);
        const btnScrollY = bcs.overflowY === 'auto' || bcs.overflowY === 'scroll';
        if (btn.scrollWidth > btn.clientWidth + 2) {
          violations.push(`btn-text-clip:${tagOf(btn)}(${btn.scrollWidth}>${btn.clientWidth})`);
        }
        if (isInlineTextSpan) continue;
        if (!btnScrollY && btn.scrollHeight > btn.clientHeight + 2) {
          violations.push(`btn-vclip:${tagOf(btn)}(${btn.scrollHeight}>${btn.clientHeight})`);
        }
        if (
          bcs.overflow === 'hidden' ||
          bcs.overflow === 'clip' ||
          bcs.overflowY === 'hidden' ||
          bcs.overflowY === 'clip' ||
          btn.tagName === 'BUTTON' ||
          btn.classList.contains('clay-btn')
        ) {
          const er = btn.getBoundingClientRect();
          for (const child of btn.querySelectorAll<HTMLElement>(
            'svg, .cta-label, .gallery-new-label, span, img'
          )) {
            if (!isVisible(child)) continue;
            if (
              child.classList.contains('hold-border-ring') ||
              child.classList.contains('tier-hold-hint') ||
              child.classList.contains('shape-pill-indicator') ||
              child.closest('.sr-only') ||
              getComputedStyle(child).position === 'absolute'
            ) {
              continue;
            }
            const cr = child.getBoundingClientRect();
            if (
              cr.top < er.top - 1.5 ||
              cr.bottom > er.bottom + 1.5 ||
              cr.left < er.left - 1.5 ||
              cr.right > er.right + 1.5
            ) {
              violations.push(`child-clip:${tagOf(btn)}>${tagOf(child)}`);
            }
          }
          const walker = document.createTreeWalker(btn, NodeFilter.SHOW_TEXT);
          let txtNode = walker.nextNode();
          while (txtNode) {
            const raw = (txtNode.textContent ?? '').trim();
            if (
              raw &&
              txtNode.parentElement &&
              isVisible(txtNode.parentElement) &&
              !txtNode.parentElement.closest('.sr-only')
            ) {
              const range = document.createRange();
              range.selectNodeContents(txtNode);
              const tr = range.getBoundingClientRect();
              if (
                tr.width > 0 &&
                tr.height > 0 &&
                (tr.top < er.top - 1.5 ||
                  tr.bottom > er.bottom + 1.5 ||
                  tr.left < er.left - 1.5 ||
                  tr.right > er.right + 1.5)
              ) {
                violations.push(`text-clip:${tagOf(btn)}("${raw.slice(0, 16)}")`);
              }
            }
            txtNode = walker.nextNode();
          }
        }
      }
      for (const group of panel.querySelectorAll<HTMLElement>('.parent-theme-group')) {
        if (!isVisible(group)) continue;
        const colFloor = group.getBoundingClientRect().width / 3 - 28;
        for (const themeBtn of group.querySelectorAll<HTMLElement>('.parent-theme-btn')) {
          if (!isVisible(themeBtn)) continue;
          if (themeBtn.getBoundingClientRect().width < colFloor) {
            violations.push(`crushed-theme-btn:${tagOf(themeBtn)}`);
          }
        }
      }
    }

    for (const scroller of document.querySelectorAll<HTMLElement>('[data-allow-scroll="y"]')) {
      if (!isVisible(scroller)) continue;
      if (scroller.scrollWidth > scroller.clientWidth + 2) {
        violations.push(
          `scroller-hscroll:${tagOf(scroller)}(${scroller.scrollWidth}>${scroller.clientWidth})`
        );
      }
      if (scroller.scrollHeight > scroller.clientHeight + 8) {
        const minVisibleH =
          window.innerHeight <= 450
            ? Math.min(132, Math.round(window.innerHeight * 0.32))
            : window.innerWidth < 700
              ? Math.min(180, Math.round(window.innerHeight * 0.27))
              : Math.min(200, Math.round(window.innerHeight * 0.28));
        if (scroller.clientHeight < minVisibleH) {
          violations.push(
            `cramped-scroller:${tagOf(scroller)}(${Math.round(scroller.clientHeight)}<${minVisibleH})`
          );
        }
      }
      const cs = getComputedStyle(scroller);
      const hasThumbToken = cs.getPropertyValue('--scrollbar-thumb').trim().length > 0;
      if (!hasThumbToken || cs.scrollbarColor === 'auto') {
        violations.push(`unthemed-scrollbar:${tagOf(scroller)}`);
      }
    }

    // CORNER-RADIUS-01: enforce concentric corner fit inside visible rounded-rect containers
    const maxCornerRadius = (el: HTMLElement): number => {
      const cs = getComputedStyle(el);
      return Math.max(
        Number.parseFloat(cs.borderTopLeftRadius) || 0,
        Number.parseFloat(cs.borderTopRightRadius) || 0,
        Number.parseFloat(cs.borderBottomLeftRadius) || 0,
        Number.parseFloat(cs.borderBottomRightRadius) || 0
      );
    };

    const containerSelector =
      '.desk-popover, #sticker-studio-drawer, dialog[open] .dialog-card, .parent-theme-card, .layer-row, .gallery-card, .mode-switch-pill, .history-rocker, .fold-canvas-mat, .folio-card, .palette-tabs';
    const containers = Array.from(document.querySelectorAll<HTMLElement>(containerSelector)).filter((el) => {
      if (!isVisible(el)) return false;
      if (el.id === 'desk-menu-popover' && !phoneMode) return false;
      const cs = getComputedStyle(el);
      if (cs.backgroundColor === 'rgba(0, 0, 0, 0)' && cs.backgroundImage === 'none') return false;
      const pr = el.getBoundingClientRect();
      const outerR = maxCornerRadius(el);
      return outerR >= 4 && outerR < Math.min(pr.width, pr.height) * 0.48;
    });

    for (const parent of containers) {
      const pr = parent.getBoundingClientRect();
      const outerR = maxCornerRadius(parent);
      const parentTag = tagOf(parent);
      const children = parent.querySelectorAll<HTMLElement>(
        'button, .clay-btn, canvas, .pan-rail, .gallery-thumb-btn, .parent-theme-card, .parent-toggle-row, .parent-action-btn, .parent-storage-card, .parent-tip-card, .gallery-card, .layer-row, .tier-card, .coloring-card-btn, .fold-canvas-mat, .palette-tabs'
      );
      for (const child of children) {
        if (!isVisible(child) || child === parent) continue;
        // Skip descendants owned by a closer audited container inside this parent
        const closestContainer = child.parentElement?.closest<HTMLElement>(containerSelector);
        if (closestContainer && closestContainer !== parent && parent.contains(closestContainer)) {
          continue;
        }
        const cr = child.getBoundingClientRect();
        const childR = maxCornerRadius(child);
        if (childR <= 0 || childR >= Math.min(cr.width, cr.height) * 0.45) continue;
        const childTag = tagOf(child);
        if (childR > outerR + 0.5) {
          violations.push(
            `radius-exceeds-parent:${childTag}(${Math.round(childR)}>${Math.round(outerR)} in ${parentTag})`
          );
          continue;
        }
        const dx = Math.min(cr.left - pr.left, pr.right - cr.right);
        const dy = Math.min(cr.top - pr.top, pr.bottom - cr.bottom);
        const pad = Math.max(0, Math.min(dx, dy));
        if (dx >= 0 && dy >= 0 && dx <= 24 && dy <= 24 && pad >= 2) {
          const maxConcentric = outerR - Math.min(pad, 6) + 2;
          if (childR > maxConcentric) {
            violations.push(
              `radius-nonconcentric:${childTag}(${Math.round(childR)}>${Math.round(outerR)}-${Math.round(pad)} in ${parentTag})`
            );
          }
        }
      }
    }

    // Enforce concentric match between .folio-card, .paper-viewport-grid, and #studio-canvas
    const folioCard = document.querySelector<HTMLElement>('.folio-card');
    const studioCanvas = document.getElementById('studio-canvas');
    const viewportGrid = document.querySelector<HTMLElement>('.paper-viewport-grid');
    if (isVisible(folioCard) && isVisible(studioCanvas) && isVisible(viewportGrid)) {
      const cardR = maxCornerRadius(folioCard);
      const canvasR = maxCornerRadius(studioCanvas);
      const inset =
        (Number.parseFloat(getComputedStyle(folioCard).borderLeftWidth) || 0) +
        (Number.parseFloat(getComputedStyle(viewportGrid).paddingLeft) || 0);
      const targetR = Math.max(6, cardR - inset);
      if (canvasR > targetR + 2 || canvasR < Math.max(6, targetR - 3)) {
        violations.push(
          `canvas-radius-mismatch:#studio-canvas(${Math.round(canvasR)} vs target~${Math.round(targetR)} in .folio-card)`
        );
      }
    }

    return violations;
  }, isPhone);
}

/** Verifies compact landscape `#brush-popover` opens top-left beside the `Crayon ▾` trigger. */
export async function auditCompactLandscapeBrushPin(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const pop = document.getElementById('brush-popover');
    const ws = document.getElementById('desk-workspace');
    if (!pop || pop.hidden || !ws) return 'missing visible #brush-popover or #desk-workspace';
    const r = pop.getBoundingClientRect();
    const wr = ws.getBoundingClientRect();
    if (r.top - wr.top > 24 || r.left - wr.left > 96) {
      return `compact landscape #brush-popover expected near top-left trigger, got left=${Math.round(r.left - wr.left)} top=${Math.round(r.top - wr.top)}`;
    }
    return null;
  });
}

/** Verifies compact portrait `#paper-popover` opens on the right side near `#btn-paper-sheet`. */
export async function auditCompactPortraitPaperPin(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const pop = document.getElementById('paper-popover');
    const btn = document.getElementById('btn-paper-sheet');
    const ws = document.getElementById('desk-workspace');
    if (!pop || pop.hidden || !btn || !ws) return 'missing paper popover or trigger';
    const pr = pop.getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    const wr = ws.getBoundingClientRect();
    if (pr.right < br.left || pr.left < wr.left + wr.width * 0.35) {
      return `compact portrait #paper-popover not pinned near right #btn-paper-sheet (pop=${Math.round(pr.left)}..${Math.round(pr.right)}, btn=${Math.round(br.left)}..${Math.round(br.right)})`;
    }
    return null;
  });
}

/** Verifies Left-Handed `#layers-popover` has zero 2D overlap with `#tool-rail`. */
export async function auditLeftHandedLayersClearance(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const pop = document.getElementById('layers-popover');
    const rail = document.getElementById('tool-rail');
    if (!pop || pop.hidden || !rail) return null;
    const lr = pop.getBoundingClientRect();
    const rr = rail.getBoundingClientRect();
    if (
      rr.width > 0 &&
      rr.height > 0 &&
      lr.right > rr.left + 2 &&
      lr.left < rr.right - 2 &&
      lr.bottom > rr.top + 2 &&
      lr.top < rr.bottom - 2
    ) {
      return `left-handed #layers-popover (${Math.round(lr.left)}..${Math.round(lr.right)}, ${Math.round(lr.top)}..${Math.round(lr.bottom)}) overlaps #tool-rail (${Math.round(rr.left)}..${Math.round(rr.right)}, ${Math.round(rr.top)}..${Math.round(rr.bottom)})`;
    }
    return null;
  });
}
