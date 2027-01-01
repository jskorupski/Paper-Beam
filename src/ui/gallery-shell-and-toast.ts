import { GALLERY_DELETE_UNDO_MS } from '../core/constants';
import { bindTactileButtonTap } from '../input/tactile-tap';
import { bindRovingTablist, focusNoScroll } from './a11y-focus-helpers';
import { byId, mkEl, setAttrs } from './dom-svg-helpers';
import {
  createGallerySvgIcon as createSvgIcon,
  type GallerySheetFilter,
  isNonStandaloneIos,
  renderGalleryUndoToastDom,
} from './gallery-sheet-helpers';

const A2HS_MIN_ARTWORKS = 3;

export interface GalleryShellElements {
  totalCountEl: HTMLElement;
  filterButtons: Map<GallerySheetFilter, HTMLButtonElement>;
  nudgeSlotEl: HTMLElement;
  gridEl: HTMLElement;
}

export function buildGalleryShellUi(params: {
  card: HTMLElement;
  shell: HTMLElement;
  initialFilter: GallerySheetFilter;
  onSelectFilter: (next: GallerySheetFilter | undefined) => void;
  onNewSheet: () => void;
  onClose: () => void;
}): GalleryShellElements {
  const { card, shell } = params;
  card.innerHTML = '';

  const header = mkEl('div', 'picker-header gallery-header');

  const titleGroup = mkEl('div', 'gallery-title-group');
  titleGroup.appendChild(createSvgIcon('#icon-sketchbook', 'btn-svg gallery-title-icon'));
  const titleEl = mkEl('h2', 'picker-title gallery-title', 'My Art');
  titleGroup.appendChild(titleEl);
  const totalCountEl = mkEl('span');
  totalCountEl.id = 'gallery-total-count';
  totalCountEl.className = 'gallery-total-pill';
  totalCountEl.textContent = '0';
  titleGroup.appendChild(totalCountEl);
  header.appendChild(titleGroup);

  const filterBar = mkEl('div', 'gallery-filter-bar', undefined, {
    role: 'tablist',
    'aria-label': 'Filter Sheets',
  });
  const filterButtons = new Map<GallerySheetFilter, HTMLButtonElement>();
  const filterDefs: ReadonlyArray<readonly [GallerySheetFilter, string]> = [
    ['all', 'All'],
    ['drawings', 'Drawings'],
    ['coloring', 'Coloring'],
  ];
  for (const [filterKey, label] of filterDefs) {
    const fBtn = mkEl('button');
    fBtn.type = 'button';
    fBtn.className =
      filterKey === params.initialFilter
        ? 'clay-btn gallery-filter-btn active'
        : 'clay-btn gallery-filter-btn';
    fBtn.dataset.galleryFilter = filterKey;
    fBtn.dataset.touchRole = 'primary';
    setAttrs(fBtn, {
      role: 'tab',
      'aria-selected': filterKey === params.initialFilter ? 'true' : 'false',
      'aria-controls': 'gallery-artworks-panel',
    });
    fBtn.textContent = label;
    bindTactileButtonTap(fBtn, shell, () => params.onSelectFilter(filterKey));
    filterButtons.set(filterKey, fBtn);
    filterBar.appendChild(fBtn);
  }
  bindRovingTablist(filterBar, (tabBtn) =>
    params.onSelectFilter(tabBtn.dataset.galleryFilter as GallerySheetFilter | undefined)
  );
  header.appendChild(filterBar);

  const headerActions = mkEl('div', 'gallery-header-actions');

  const newSheetBtn = mkEl('button');
  newSheetBtn.type = 'button';
  newSheetBtn.id = 'btn-gallery-new-sheet';
  newSheetBtn.className = 'clay-btn sheets-new-btn gallery-new-btn';
  newSheetBtn.dataset.touchRole = 'primary';
  newSheetBtn.setAttribute('aria-label', 'New Sheet');
  newSheetBtn.appendChild(createSvgIcon('#icon-plus-new'));
  const newLabel = mkEl('span', 'gallery-new-label', 'New');
  newSheetBtn.appendChild(newLabel);
  bindTactileButtonTap(newSheetBtn, shell, params.onNewSheet);
  headerActions.appendChild(newSheetBtn);

  const closeBtn = mkEl('button');
  closeBtn.type = 'button';
  closeBtn.id = 'btn-close-gallery';
  closeBtn.className = 'clay-btn modal-close-btn';
  closeBtn.dataset.touchRole = 'primary';
  closeBtn.setAttribute('aria-label', 'Close Gallery');
  closeBtn.appendChild(createSvgIcon('#icon-close'));
  bindTactileButtonTap(closeBtn, shell, params.onClose);
  headerActions.appendChild(closeBtn);
  header.appendChild(headerActions);
  card.appendChild(header);

  const nudgeSlotEl = mkEl('div', 'gallery-nudge-slot');
  nudgeSlotEl.hidden = true;
  card.appendChild(nudgeSlotEl);

  const gridEl = mkEl('div');
  gridEl.id = 'gallery-artworks-panel';
  gridEl.className = 'gallery-grid explicit-scroll';
  gridEl.dataset.allowScroll = 'y';
  setAttrs(gridEl, { role: 'tabpanel', 'aria-label': 'Saved Artworks' });
  card.appendChild(gridEl);

  return { totalCountEl, filterButtons, nudgeSlotEl, gridEl };
}

export function renderGalleryA2hsNudge(params: {
  nudgeSlotEl: HTMLElement;
  shell: HTMLElement;
  nudgeDismissed: boolean;
  artworkCount: number;
  onDismiss: () => void;
}): void {
  const { nudgeSlotEl, shell } = params;
  nudgeSlotEl.innerHTML = '';
  const showNudge =
    !params.nudgeDismissed && params.artworkCount >= A2HS_MIN_ARTWORKS && isNonStandaloneIos();
  nudgeSlotEl.hidden = !showNudge;
  if (!showNudge) return;

  const banner = mkEl('aside', 'gallery-nudge-banner', undefined, { role: 'note' });

  const text = mkEl(
    'p',
    'gallery-nudge-text',
    'Safari tip: Tap Share \u2192 Add to Home Screen so your child\u2019s drawings stay safe offline.'
  );
  banner.appendChild(text);

  const dismissBtn = mkEl('button');
  dismissBtn.type = 'button';
  dismissBtn.className = 'clay-btn gallery-nudge-close';
  dismissBtn.dataset.touchRole = 'primary';
  dismissBtn.setAttribute('aria-label', 'Dismiss Safari Tip');
  dismissBtn.appendChild(createSvgIcon('#icon-close'));
  bindTactileButtonTap(dismissBtn, shell, params.onDismiss);
  banner.appendChild(dismissBtn);

  nudgeSlotEl.appendChild(banner);
}

interface PendingUndoEntry {
  artworkId: string;
  deletedIndex: number;
  expiresAt: number;
}

/** Manages the queued 5s `#studio-undo-toast` lifecycle and top-layer dialog reparenting. */
export class GalleryUndoToastController {
  #undoStack: PendingUndoEntry[] = [];
  #lastDeletedIndex = 0;
  #toastTimerId: number | null = null;
  #toastHomeParent: HTMLElement | null = null;

  readonly #dialog: HTMLDialogElement;
  readonly #shell: HTMLElement;
  readonly #hooks: {
    restoreArtwork: (artworkId: string) => Promise<boolean>;
    onRestoredArtwork: (artworkId: string) => void | Promise<void>;
    refreshGallery: () => Promise<void>;
    findCardThumbBtn: (artworkId: string) => HTMLButtonElement | null;
    focusCardFallback: (index: number) => void;
  };

  constructor(
    dialog: HTMLDialogElement,
    shell: HTMLElement,
    hooks: {
      restoreArtwork: (artworkId: string) => Promise<boolean>;
      onRestoredArtwork: (artworkId: string) => void | Promise<void>;
      refreshGallery: () => Promise<void>;
      findCardThumbBtn: (artworkId: string) => HTMLButtonElement | null;
      focusCardFallback: (index: number) => void;
    }
  ) {
    this.#dialog = dialog;
    this.#shell = shell;
    this.#hooks = hooks;
  }

  reparentVisibleToastToDialog(): void {
    const toast = byId('studio-undo-toast');
    if (!toast || toast.hidden || !this.#dialog.open) return;
    if (!this.#toastHomeParent && toast.parentElement) {
      this.#toastHomeParent = toast.parentElement;
    }
    if (toast.parentElement !== this.#dialog) {
      this.#dialog.appendChild(toast);
    }
  }

  restoreToastHomeParent(): void {
    const toast = byId('studio-undo-toast');
    if (toast && this.#toastHomeParent && toast.parentElement !== this.#toastHomeParent) {
      this.#toastHomeParent.appendChild(toast);
    }
  }

  pushUndoEntry(artworkId: string, deletedIndex: number): void {
    const now = Date.now();
    this.#undoStack = this.#undoStack.filter((e) => e.artworkId !== artworkId && e.expiresAt > now);
    this.#undoStack.push({ artworkId, deletedIndex, expiresAt: now + GALLERY_DELETE_UNDO_MS });
    this.#lastDeletedIndex = deletedIndex;
    this.#renderTopUndoToast();
  }

  #renderTopUndoToast(minWindowMs = 0, cutoffMs = Date.now()): void {
    this.#undoStack = this.#undoStack.filter((e) => e.expiresAt > cutoffMs);
    const top = this.#undoStack[this.#undoStack.length - 1];
    if (!top) {
      this.#hideUndoToast();
      return;
    }
    const toast = byId('studio-undo-toast');
    if (!toast) return;

    this.#clearToastTimer();
    if (!this.#toastHomeParent && toast.parentElement) {
      this.#toastHomeParent = toast.parentElement;
    }
    if (this.#dialog.open && toast.parentElement !== this.#dialog) {
      this.#dialog.appendChild(toast);
    }

    renderGalleryUndoToastDom(
      toast,
      this.#undoStack.length,
      () => {
        void this.#handleUndoDelete(top.artworkId);
      },
      (btn, fn) => bindTactileButtonTap(btn, this.#shell, fn)
    );

    const now = Date.now();
    const remainingMs = Math.max(minWindowMs, top.expiresAt - now);
    top.expiresAt = now + remainingMs;
    this.#toastTimerId = window.setTimeout(() => {
      this.#toastTimerId = null;
      this.#renderTopUndoToast(0, Date.now() + 25);
    }, remainingMs);
  }

  async #handleUndoDelete(artworkId: string): Promise<void> {
    this.#undoStack = this.#undoStack.filter((e) => e.artworkId !== artworkId);
    let restored = false;
    try {
      restored = await this.#hooks.restoreArtwork(artworkId);
    } catch {
      this.#renderTopUndoToast();
      return;
    }
    if (!restored) {
      this.#renderTopUndoToast();
      return;
    }
    await this.#hooks.onRestoredArtwork(artworkId);
    if (this.#dialog.open) {
      await this.#hooks.refreshGallery();
    }
    const hasMore = this.#undoStack.some((e) => e.expiresAt > Date.now());
    if (hasMore) {
      this.#renderTopUndoToast(2500);
      const nextUndo = byId('btn-undo-delete');
      if (nextUndo instanceof HTMLButtonElement) {
        if (!focusNoScroll(nextUndo)) nextUndo.focus?.();
      }
    } else {
      this.#hideUndoToast(false);
      if (this.#dialog.open) {
        const restoredBtn = this.#hooks.findCardThumbBtn(artworkId) ?? byId('btn-gallery-new-sheet');
        if (!focusNoScroll(restoredBtn)) restoredBtn?.focus?.();
      }
    }
  }

  #hideUndoToast(restoreFocus = true): void {
    this.#clearToastTimer();
    this.#undoStack = [];
    const toast = byId('studio-undo-toast');
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const hadFocus = Boolean(
      restoreFocus &&
        toast &&
        active &&
        typeof toast.contains === 'function' &&
        toast.contains(active as Node)
    );
    if (toast) {
      toast.hidden = true;
      toast.innerHTML = '';
    }
    this.restoreToastHomeParent();
    if (hadFocus && this.#dialog.open) {
      this.#hooks.focusCardFallback(this.#lastDeletedIndex);
    }
  }

  #clearToastTimer(): void {
    if (this.#toastTimerId !== null) {
      window.clearTimeout(this.#toastTimerId);
      this.#toastTimerId = null;
    }
  }
}
