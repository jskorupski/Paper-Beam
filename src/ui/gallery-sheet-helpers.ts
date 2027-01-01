import { PAPER_STOCKS } from '../core/color-palettes';
import type { StoredArtworkMeta } from '../core/types';
import { attachHoldInterruptListeners, bindTimedHoldPointer, isHoldTargetValid } from '../input/hold-ring';
import type { StudioDatabase } from '../storage/studio-db';
import { detectInstallPlatform, getPwaInstallController } from './pwa-install-controller';

export type GallerySheetFilter = 'all' | 'drawings' | 'coloring';

export interface GallerySheetCounts {
  all: number;
  drawings: number;
  coloring: number;
}

/**
 * Counts active (non-deleted) sheets overall and split into free-draw vs coloring sheets.
 */
export function computeSheetFilterCounts(artworks: readonly StoredArtworkMeta[]): GallerySheetCounts {
  let all = 0;
  let drawings = 0;
  let coloring = 0;
  for (const art of artworks) {
    if (art.deletedAt) continue;
    all++;
    if (art.coloringSheetId) coloring++;
    else drawings++;
  }
  return { all, drawings, coloring };
}

/**
 * Filters non-deleted artworks by tab (`all` | `drawings` | `coloring`), orders newest-first,
 * and pins `activeArtworkId` to slot 0 ("Now") when present in the filtered set.
 */
export function filterAndOrderSheets(
  artworks: readonly StoredArtworkMeta[],
  activeArtworkId: string,
  filter: GallerySheetFilter = 'all'
): StoredArtworkMeta[] {
  const sorted = artworks
    .filter((art) => {
      if (art.deletedAt) return false;
      if (filter === 'drawings') return !art.coloringSheetId;
      if (filter === 'coloring') return Boolean(art.coloringSheetId);
      return true;
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);

  if (!activeArtworkId) return sorted;
  const activeIdx = sorted.findIndex((a) => a.id === activeArtworkId);
  if (activeIdx <= 0) return sorted;
  return [sorted[activeIdx], ...sorted.slice(0, activeIdx), ...sorted.slice(activeIdx + 1)];
}

/**
 * Formats an artwork save timestamp into a calm child-readable recency label (`Just now`,
 * `Today`, `Yesterday`, or `Dec 12`).
 */
export function formatSheetRecency(updatedAt: number, nowMs = Date.now()): string {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return 'Saved';
  const diffMs = Math.max(0, nowMs - updatedAt);
  if (diffMs < 2 * 60_000) return 'Just now';

  const now = new Date(nowMs);
  const dt = new Date(updatedAt);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDay = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfDay) / 86_400_000);
  if (dayDiff === 0) return 'Today';
  if (dayDiff === 1) return 'Yesterday';

  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[dt.getMonth()] ?? 'Saved'} ${dt.getDate()}`;
}

/**
 * Updates the top-bar My Art count badge (`#sheets-count-badge`) and button ARIA label.
 */
export function syncTopBarSheetsCountBadge(count: number): void {
  if (typeof document === 'undefined') return;
  const badge = document.getElementById('sheets-count-badge');
  const btn = document.getElementById('btn-sheets-ribbon');
  const safeCount = Math.max(0, Math.floor(count));
  if (badge) {
    badge.hidden = false;
    badge.dataset.empty = safeCount <= 0 ? 'true' : 'false';
    badge.textContent = safeCount > 99 ? '99+' : String(safeCount);
  }
  if (btn) {
    btn.setAttribute(
      'aria-label',
      safeCount > 0 ? `My Art (${safeCount} saved ${safeCount === 1 ? 'sheet' : 'sheets'})` : 'My Art'
    );
  }
}

/** Queries active artwork count from IDB (skipping thumbnails) and refreshes `#sheets-count-badge`. */
export function refreshTopBarSheetsCount(db: StudioDatabase): void {
  void db
    .countActiveArtworks()
    .then((count) => syncTopBarSheetsCountBadge(count))
    .catch(() => undefined);
}

export function createGallerySvgIcon(href: string, className = 'btn-svg'): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', className);
  const sym = typeof document !== 'undefined' ? document.querySelector(href) : null;
  const viewBox = sym?.getAttribute('viewBox') ?? (href === '#icon-new-sheet' ? '0 0 48 48' : '0 0 24 24');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', href);
  svg.appendChild(use);
  return svg;
}

export function createGalleryPlaceholderThumb(art: StoredArtworkMeta): SVGSVGElement {
  const paper = PAPER_STOCKS[art.paperId];
  const bgHex = paper ? paper.baseHex : '#FCF9F2';
  const strokeHex = art.paperId === 'starry_midnight' ? '#8CA6DB' : '#CFC3B0';

  const w = Math.max(1, art.width > 0 ? art.width : 1600);
  const h = Math.max(1, art.height > 0 ? art.height : 1200);
  const scale = Math.min(160 / w, 160 / h);
  const vw = Math.max(48, Math.round(w * scale));
  const vh = Math.max(48, Math.round(h * scale));
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
  svg.setAttribute('class', 'gallery-thumb-placeholder');
  svg.setAttribute('aria-hidden', 'true');

  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('x', '4');
  bg.setAttribute('y', '4');
  bg.setAttribute('width', String(Math.max(8, vw - 8)));
  bg.setAttribute('height', String(Math.max(8, vh - 8)));
  bg.setAttribute('rx', '14');
  bg.setAttribute('fill', bgHex);
  bg.setAttribute('stroke', strokeHex);
  bg.setAttribute('stroke-width', '3');
  svg.appendChild(bg);

  const curve = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  curve.setAttribute(
    'd',
    `M${(vw * 0.21).toFixed(1)} ${(vh * 0.67).toFixed(1)} C${(vw * 0.33).toFixed(1)} ${(vh * 0.45).toFixed(1)}, ${(vw * 0.45).toFixed(1)} ${(vh * 0.75).toFixed(1)}, ${(vw * 0.6).toFixed(1)} ${(vh * 0.52).toFixed(1)} C${(vw * 0.68).toFixed(1)} ${(vh * 0.4).toFixed(1)}, ${(vw * 0.75).toFixed(1)} ${(vh * 0.47).toFixed(1)}, ${(vw * 0.8).toFixed(1)} ${(vh * 0.58).toFixed(1)}`
  );
  curve.setAttribute('fill', 'none');
  curve.setAttribute('stroke', '#E86A33');
  curve.setAttribute('stroke-width', '6');
  curve.setAttribute('stroke-linecap', 'round');
  svg.appendChild(curve);

  const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  dot.setAttribute('cx', '52');
  dot.setAttribute('cy', '40');
  dot.setAttribute('r', '10');
  dot.setAttribute('fill', '#FCD116');
  svg.appendChild(dot);

  return svg;
}

export function createGalleryHoldProgressRing(): HTMLSpanElement {
  const ring = document.createElement('span');
  ring.className = 'hold-border-ring gallery-delete-ring';
  ring.setAttribute('aria-hidden', 'true');
  return ring;
}

/** Computes a lightweight signature for diff-caching gallery thumbnail ObjectURLs. */
export function getArtworkThumbSig(art: StoredArtworkMeta): string {
  const buf = art.thumbnailBytes;
  const len = buf?.byteLength ?? 0;
  if (len === 0) return '';
  const u8 = new Uint8Array(buf);
  return `${len}:${art.thumbnailRevision ?? 0}:${art.updatedAt}:${u8[0]}:${u8[len >> 1]}:${u8[len - 1]}`;
}

export function isNonStandaloneIos(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const ctrl = getPwaInstallController();
  if (ctrl) {
    const p = ctrl.getPlatform();
    return p === 'ios-safari' || p === 'ios-other';
  }
  const navStandalone =
    'standalone' in navigator
      ? Boolean((navigator as Navigator & { standalone?: boolean }).standalone)
      : false;
  const detected = detectInstallPlatform(
    {
      userAgent: navigator.userAgent,
      maxTouchPoints: navigator.maxTouchPoints ?? 0,
      standalone: navStandalone,
      referrer: typeof document !== 'undefined' ? document.referrer : '',
      matchDisplayMode: (mode) =>
        typeof window.matchMedia === 'function' && window.matchMedia(`(display-mode: ${mode})`).matches,
    },
    false
  );
  return detected === 'ios-safari' || detected === 'ios-other';
}

export function createGalleryEmptyNode(
  kind: 'empty' | 'filter',
  activeFilter: GallerySheetFilter,
  onAction: () => void,
  bindTap: (btn: HTMLButtonElement, fn: () => void) => void
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = kind === 'empty' ? 'gallery-empty-state' : 'gallery-empty-state gallery-empty-filter';
  if (kind === 'empty') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'clay-btn sheets-new-btn gallery-empty-new-btn';
    btn.dataset.touchRole = 'primary';
    btn.setAttribute('aria-label', 'Start a New Drawing');
    btn.appendChild(createGallerySvgIcon('#icon-plus-new'));
    bindTap(btn, onAction);
    wrap.appendChild(btn);
    return wrap;
  }
  const msg = document.createElement('p');
  msg.className = 'gallery-empty-msg';
  msg.textContent = activeFilter === 'coloring' ? 'No coloring sheets yet.' : 'No freehand drawings yet.';
  const showAllBtn = document.createElement('button');
  showAllBtn.type = 'button';
  showAllBtn.className = 'clay-btn gallery-filter-btn';
  showAllBtn.dataset.touchRole = 'primary';
  showAllBtn.textContent = 'Show All Sheets';
  bindTap(showAllBtn, onAction);
  wrap.append(msg, showAllBtn);
  return wrap;
}

export function renderGalleryUndoToastDom(
  toast: HTMLElement,
  stackLength: number,
  onUndo: () => void,
  bindTap: (btn: HTMLButtonElement, fn: () => void) => void
): HTMLButtonElement {
  toast.innerHTML = '';
  const label = document.createElement('span');
  label.className = 'undo-toast-label';
  label.textContent = stackLength > 1 ? `Deleted (${stackLength})` : 'Deleted';
  toast.appendChild(label);

  const undoBtn = document.createElement('button');
  undoBtn.type = 'button';
  undoBtn.id = 'btn-undo-delete';
  undoBtn.className = 'clay-btn undo-toast-btn';
  undoBtn.dataset.touchRole = 'primary';
  undoBtn.setAttribute('aria-label', 'Undo Delete');
  undoBtn.appendChild(createGallerySvgIcon('#icon-undo'));
  const undoText = document.createElement('span');
  undoText.className = 'undo-toast-btn-text';
  undoText.textContent = 'Undo';
  undoBtn.appendChild(undoText);

  bindTap(undoBtn, () => {
    if (undoBtn.disabled) return;
    undoBtn.disabled = true;
    onUndo();
  });
  toast.appendChild(undoBtn);
  toast.hidden = false;
  return undoBtn;
}

export function bindGalleryHoldToDeleteButton(opts: {
  button: HTMLButtonElement;
  shell: HTMLElement;
  durationMs: number;
  getActiveCancel: () => (() => void) | null;
  setActiveCancel: (cancel: (() => void) | null) => void;
  cancelActiveHold: () => void;
  onComplete: () => void;
}): void {
  const { button, shell, durationMs, getActiveCancel, setActiveCancel, cancelActiveHold, onComplete } = opts;
  let kbdActive = false;
  let kbdStartedAt = 0;
  let kbdRafId: number | null = null;
  let detachKbdInterrupts: (() => void) | null = null;

  const cancelKbdHold = (): void => {
    if (kbdRafId !== null) {
      cancelAnimationFrame(kbdRafId);
      kbdRafId = null;
    }
    detachKbdInterrupts?.();
    detachKbdInterrupts = null;
    if (kbdActive) {
      kbdActive = false;
      button.classList.remove('is-holding');
      button.style.setProperty('--hold-deg', '0deg');
    }
    if (getActiveCancel() === cancelKbdHold) setActiveCancel(null);
  };

  const cancelPointerHold = bindTimedHoldPointer({
    button,
    shell,
    durationMs,
    onStart: (cancel) => {
      const prev = getActiveCancel();
      if (prev && prev !== cancel) prev();
      setActiveCancel(cancel);
    },
    onCancel: () => {
      if (getActiveCancel() === cancelPointerHold) setActiveCancel(null);
    },
    onComplete,
  });

  const stepKbdHold = (): void => {
    if (!kbdActive) return;
    if (!isHoldTargetValid(button, shell)) {
      cancelKbdHold();
      return;
    }
    const progress = Math.min(1, Math.max(0, (performance.now() - kbdStartedAt) / durationMs));
    button.style.setProperty('--hold-deg', `${Math.round(progress * 360)}deg`);
    if (progress >= 1) {
      cancelKbdHold();
      onComplete();
      return;
    }
    kbdRafId = requestAnimationFrame(stepKbdHold);
  };

  button.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    if (e.repeat || !isHoldTargetValid(button, shell) || kbdActive) return;
    cancelActiveHold();
    kbdActive = true;
    kbdStartedAt = performance.now();
    setActiveCancel(cancelKbdHold);
    detachKbdInterrupts = attachHoldInterruptListeners({
      button,
      getActivePointerId: () => null,
      isActive: () => kbdActive,
      onCancel: cancelKbdHold,
    });
    button.style.setProperty('--hold-deg', '8deg');
    button.classList.add('is-holding');
    kbdRafId = requestAnimationFrame(stepKbdHold);
  });
  button.addEventListener('keyup', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && kbdActive) cancelKbdHold();
  });
  button.addEventListener('blur', () => {
    if (kbdActive) cancelKbdHold();
  });
}
