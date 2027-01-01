import { GALLERY_DELETE_UNDO_MS } from '../core/constants';
import { bindTactileButtonTap } from '../input/tactile-tap';
import { bindRovingTablist, focusNoScroll } from './a11y-focus-helpers';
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

  const header = document.createElement('div');
  header.className = 'picker-header gallery-header';

  const titleGroup = document.createElement('div');
  titleGroup.className = 'gallery-title-group';
  titleGroup.appendChild(createSvgIcon('#icon-sketchbook', 'btn-svg gallery-title-icon'));
  const titleEl = document.createElement('h2');
  titleEl.className = 'picker-title gallery-title';
  titleEl.textContent = 'My Art';
  titleGroup.appendChild(titleEl);
  const totalCountEl = document.createElement('span');
  totalCountEl.id = 'gallery-total-count';
  totalCountEl.className = 'gallery-total-pill';
  totalCountEl.textContent = '0';
  titleGroup.appendChild(totalCountEl);
  header.appendChild(titleGroup);

  const filterBar = document.createElement('div');
  filterBar.className = 'gallery-filter-bar';
  filterBar.setAttribute('role', 'tablist');
  filterBar.setAttribute('aria-label', 'Filter Sheets');
  const filterButtons = new Map<GallerySheetFilter, HTMLButtonElement>();
  const filterDefs: ReadonlyArray<readonly [GallerySheetFilter, string]> = [
    ['all', 'All'],
    ['drawings', 'Drawings'],
    ['coloring', 'Coloring'],
  ];
  for (const [filterKey, label] of filterDefs) {
    const fBtn = document.createElement('button');
    fBtn.type = 'button';
    fBtn.className =
      filterKey === params.initialFilter
        ? 'clay-btn gallery-filter-btn active'
        : 'clay-btn gallery-filter-btn';
    fBtn.dataset.galleryFilter = filterKey;
    fBtn.dataset.touchRole = 'primary';
    fBtn.setAttribute('role', 'tab');
    fBtn.setAttribute('aria-selected', filterKey === params.initialFilter ? 'true' : 'false');
    fBtn.setAttribute('aria-controls', 'gallery-artworks-panel');
    fBtn.textContent = label;
    bindTactileButtonTap(fBtn, shell, () => params.onSelectFilter(filterKey));
    filterButtons.set(filterKey, fBtn);
    filterBar.appendChild(fBtn);
  }
  bindRovingTablist(filterBar, (tabBtn) =>
    params.onSelectFilter(tabBtn.dataset.galleryFilter as GallerySheetFilter | undefined)
  );
  header.appendChild(filterBar);

  const headerActions = document.createElement('div');
  headerActions.className = 'gallery-header-actions';

  const newSheetBtn = document.createElement('button');
  newSheetBtn.type = 'button';
  newSheetBtn.id = 'btn-gallery-new-sheet';
  newSheetBtn.className = 'clay-btn sheets-new-btn gallery-new-btn';
  newSheetBtn.dataset.touchRole = 'primary';
  newSheetBtn.setAttribute('aria-label', 'New Sheet');
  newSheetBtn.appendChild(createSvgIcon('#icon-plus-new'));
  const newLabel = document.createElement('span');
  newLabel.className = 'gallery-new-label';
  newLabel.textContent = 'New';
  newSheetBtn.appendChild(newLabel);
  bindTactileButtonTap(newSheetBtn, shell, params.onNewSheet);
  headerActions.appendChild(newSheetBtn);

  const closeBtn = document.createElement('button');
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

  const nudgeSlotEl = document.createElement('div');
  nudgeSlotEl.className = 'gallery-nudge-slot';
  nudgeSlotEl.hidden = true;
  card.appendChild(nudgeSlotEl);

  const gridEl = document.createElement('div');
  gridEl.id = 'gallery-artworks-panel';
  gridEl.className = 'gallery-grid explicit-scroll';
  gridEl.dataset.allowScroll = 'y';
  gridEl.setAttribute('role', 'tabpanel');
  gridEl.setAttribute('aria-label', 'Saved Artworks');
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

  const banner = document.createElement('aside');
  banner.className = 'gallery-nudge-banner';
  banner.setAttribute('role', 'note');

  const text = document.createElement('p');
  text.className = 'gallery-nudge-text';
  text.textContent =
    'Safari tip: Tap Share \u2192 Add to Home Screen so your child\u2019s drawings stay safe offline.';
  banner.appendChild(text);

  const dismissBtn = document.createElement('button');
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
  private undoStack: PendingUndoEntry[] = [];
  private lastDeletedIndex = 0;
  private toastTimerId: number | null = null;
  private toastHomeParent: HTMLElement | null = null;

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly shell: HTMLElement,
    private readonly hooks: {
      restoreArtwork: (artworkId: string) => Promise<boolean>;
      onRestoredArtwork: (artworkId: string) => void | Promise<void>;
      refreshGallery: () => Promise<void>;
      findCardThumbBtn: (artworkId: string) => HTMLButtonElement | null;
      focusCardFallback: (index: number) => void;
    }
  ) {}

  reparentVisibleToastToDialog(): void {
    const toast = document.getElementById('studio-undo-toast');
    if (!toast || toast.hidden || !this.dialog.open) return;
    if (!this.toastHomeParent && toast.parentElement) {
      this.toastHomeParent = toast.parentElement;
    }
    if (toast.parentElement !== this.dialog) {
      this.dialog.appendChild(toast);
    }
  }

  restoreToastHomeParent(): void {
    const toast = document.getElementById('studio-undo-toast');
    if (toast && this.toastHomeParent && toast.parentElement !== this.toastHomeParent) {
      this.toastHomeParent.appendChild(toast);
    }
  }

  pushUndoEntry(artworkId: string, deletedIndex: number): void {
    const now = Date.now();
    this.undoStack = this.undoStack.filter((e) => e.artworkId !== artworkId && e.expiresAt > now);
    this.undoStack.push({ artworkId, deletedIndex, expiresAt: now + GALLERY_DELETE_UNDO_MS });
    this.lastDeletedIndex = deletedIndex;
    this.renderTopUndoToast();
  }

  private renderTopUndoToast(minWindowMs = 0, cutoffMs = Date.now()): void {
    this.undoStack = this.undoStack.filter((e) => e.expiresAt > cutoffMs);
    const top = this.undoStack[this.undoStack.length - 1];
    if (!top) {
      this.hideUndoToast();
      return;
    }
    const toast = document.getElementById('studio-undo-toast');
    if (!toast) return;

    this.clearToastTimer();
    if (!this.toastHomeParent && toast.parentElement) {
      this.toastHomeParent = toast.parentElement;
    }
    if (this.dialog.open && toast.parentElement !== this.dialog) {
      this.dialog.appendChild(toast);
    }

    renderGalleryUndoToastDom(
      toast,
      this.undoStack.length,
      () => {
        void this.handleUndoDelete(top.artworkId);
      },
      (btn, fn) => bindTactileButtonTap(btn, this.shell, fn)
    );

    const now = Date.now();
    const remainingMs = Math.max(minWindowMs, top.expiresAt - now);
    top.expiresAt = now + remainingMs;
    this.toastTimerId = window.setTimeout(() => {
      this.toastTimerId = null;
      this.renderTopUndoToast(0, Date.now() + 25);
    }, remainingMs);
  }

  private async handleUndoDelete(artworkId: string): Promise<void> {
    this.undoStack = this.undoStack.filter((e) => e.artworkId !== artworkId);
    let restored = false;
    try {
      restored = await this.hooks.restoreArtwork(artworkId);
    } catch {
      this.renderTopUndoToast();
      return;
    }
    if (!restored) {
      this.renderTopUndoToast();
      return;
    }
    await this.hooks.onRestoredArtwork(artworkId);
    if (this.dialog.open) {
      await this.hooks.refreshGallery();
    }
    const hasMore = this.undoStack.some((e) => e.expiresAt > Date.now());
    if (hasMore) {
      this.renderTopUndoToast(2500);
      const nextUndo = document.getElementById('btn-undo-delete');
      if (nextUndo instanceof HTMLButtonElement) {
        if (!focusNoScroll(nextUndo)) nextUndo.focus?.();
      }
    } else {
      this.hideUndoToast(false);
      if (this.dialog.open) {
        const restoredBtn =
          this.hooks.findCardThumbBtn(artworkId) ?? document.getElementById('btn-gallery-new-sheet');
        if (!focusNoScroll(restoredBtn)) restoredBtn?.focus?.();
      }
    }
  }

  private hideUndoToast(restoreFocus = true): void {
    this.clearToastTimer();
    this.undoStack = [];
    const toast = document.getElementById('studio-undo-toast');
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
    if (hadFocus && this.dialog.open) {
      this.hooks.focusCardFallback(this.lastDeletedIndex);
    }
  }

  private clearToastTimer(): void {
    if (this.toastTimerId !== null) {
      window.clearTimeout(this.toastTimerId);
      this.toastTimerId = null;
    }
  }
}
