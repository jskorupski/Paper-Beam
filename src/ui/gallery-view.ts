import {
  GALLERY_DELETE_HOLD_MS as CONST_GALLERY_DELETE_HOLD_MS,
  GALLERY_DELETE_UNDO_MS,
  isReplayVersionSupported,
} from '../core/constants';
import type { StoredArtworkMeta } from '../core/types';
import { attachHoldInterruptListeners, bindTimedHoldPointer, isHoldTargetValid } from '../input/hold-ring';
import { bindTactileButtonTap } from '../input/pointer-controller';
import type { StudioDatabase } from '../storage/studio-db';
import {
  bindRovingTablist,
  hasOtherOpenDialog,
  prepDialogReturn,
  syncRovingTablist,
} from './a11y-focus-helpers';
import {
  computeSheetFilterCounts,
  createGalleryHoldProgressRing as createHoldProgressRing,
  createGalleryPlaceholderThumb as createPlaceholderThumb,
  createGallerySvgIcon as createSvgIcon,
  filterAndOrderSheets,
  formatSheetRecency,
  type GallerySheetFilter,
  syncTopBarSheetsCountBadge,
} from './gallery-sheet-helpers';
import { detectInstallPlatform, getPwaInstallController } from './pwa-install-controller';

export { filterAndOrderSheets, formatSheetRecency, type GallerySheetFilter, syncTopBarSheetsCountBadge };

export const GALLERY_DELETE_HOLD_MS = CONST_GALLERY_DELETE_HOLD_MS;
export const GALLERY_UNDO_TOAST_MS = GALLERY_DELETE_UNDO_MS;

const A2HS_MIN_ARTWORKS = 3;

export interface GalleryViewCallbacks {
  db: StudioDatabase;
  getActiveArtworkId?: () => string;
  onCountChanged?: (count: number) => void;
  onOpenArtwork(id: string): Promise<void>;
  onPlayReplay(id: string, speed?: 1 | 2 | 4): Promise<void>;
  onNewSheet(): Promise<void>;
  onTapFeedback(): void;
  onSoftDeleteArtwork?: (id: string) => Promise<boolean>;
  onRestoreArtwork?: (id: string) => Promise<boolean>;
  onDeletedArtwork(id: string): void;
  onRestoredArtwork(id: string): void | Promise<void>;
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

/**
 * Saved Artwork Gallery (`#gallery-dialog` / `#gallery-dialog-card`).
 * Visual masonry grid with Object URL lifecycle hygiene, Duplicate, Movie Replay launch,
 * 1500ms Hold-to-Delete radial ring + 5000ms `#studio-undo-toast` restore, and iOS A2HS nudge.
 */
export class GalleryView {
  private shell: HTMLElement;
  private callbacks: GalleryViewCallbacks;
  private dialog: HTMLDialogElement;
  private card: HTMLElement;
  private gridEl: HTMLElement;
  private nudgeSlotEl: HTMLElement;
  private totalCountEl!: HTMLElement;
  private filterButtons = new Map<GallerySheetFilter, HTMLButtonElement>();
  private activeFilter: GallerySheetFilter = 'all';
  private allArtworks: StoredArtworkMeta[] = [];

  private activeObjectUrls: string[] = [];
  private renderSeq = 0;
  private nudgeDismissed = false;
  private renderedCount = 0;

  private activeHoldCancel: (() => void) | null = null;
  private toastTimerId: number | null = null;
  private toastHomeParent: HTMLElement | null = null;

  constructor(shell: HTMLElement, callbacks: GalleryViewCallbacks);
  constructor(callbacks: GalleryViewCallbacks);
  constructor(shellOrCallbacks: HTMLElement | GalleryViewCallbacks, maybeCallbacks?: GalleryViewCallbacks) {
    if (shellOrCallbacks instanceof HTMLElement) {
      this.shell = shellOrCallbacks;
      if (!maybeCallbacks) {
        throw new Error('GalleryView callbacks are required');
      }
      this.callbacks = maybeCallbacks;
    } else {
      this.shell = document.getElementById('app-shell') ?? document.body;
      this.callbacks = shellOrCallbacks;
    }

    const dlg = document.getElementById('gallery-dialog');
    const card = document.getElementById('gallery-dialog-card');
    if (!(dlg instanceof HTMLDialogElement) || !card) {
      throw new Error('Missing gallery dialog DOM elements');
    }
    this.dialog = dlg;
    this.card = card;

    const ui = this.buildShellUi();
    this.nudgeSlotEl = ui.nudgeSlotEl;
    this.gridEl = ui.gridEl;

    this.dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.callbacks.onTapFeedback();
      this.close();
    });
  }

  private buildShellUi(): { nudgeSlotEl: HTMLElement; gridEl: HTMLElement } {
    this.card.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'picker-header gallery-header';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'gallery-title-group';
    titleGroup.appendChild(createSvgIcon('#icon-sketchbook', 'btn-svg gallery-title-icon'));
    const titleEl = document.createElement('h2');
    titleEl.className = 'picker-title gallery-title';
    titleEl.textContent = 'My Art';
    titleGroup.appendChild(titleEl);
    this.totalCountEl = document.createElement('span');
    this.totalCountEl.id = 'gallery-total-count';
    this.totalCountEl.className = 'gallery-total-pill';
    this.totalCountEl.textContent = '0';
    titleGroup.appendChild(this.totalCountEl);
    header.appendChild(titleGroup);

    const filterBar = document.createElement('div');
    filterBar.className = 'gallery-filter-bar';
    filterBar.setAttribute('role', 'tablist');
    filterBar.setAttribute('aria-label', 'Filter Sheets');
    const filterDefs: ReadonlyArray<readonly [GallerySheetFilter, string]> = [
      ['all', 'All'],
      ['drawings', 'Drawings'],
      ['coloring', 'Coloring'],
    ];
    const applyFilter = (next: GallerySheetFilter | undefined) => {
      if (!next || next === this.activeFilter) return;
      this.callbacks.onTapFeedback();
      this.activeFilter = next;
      this.syncFilterButtonsUi();
      this.revokeObjectUrls();
      this.renderArtworks(this.allArtworks);
    };
    for (const [filterKey, label] of filterDefs) {
      const fBtn = document.createElement('button');
      fBtn.type = 'button';
      fBtn.className =
        filterKey === this.activeFilter
          ? 'clay-btn gallery-filter-btn active'
          : 'clay-btn gallery-filter-btn';
      fBtn.dataset.galleryFilter = filterKey;
      fBtn.dataset.touchRole = 'primary';
      fBtn.setAttribute('role', 'tab');
      fBtn.setAttribute('aria-selected', filterKey === this.activeFilter ? 'true' : 'false');
      fBtn.setAttribute('aria-controls', 'gallery-artworks-panel');
      fBtn.textContent = label;
      bindTactileButtonTap(fBtn, this.shell, () => applyFilter(filterKey));
      this.filterButtons.set(filterKey, fBtn);
      filterBar.appendChild(fBtn);
    }
    bindRovingTablist(filterBar, (tabBtn) =>
      applyFilter(tabBtn.dataset.galleryFilter as GallerySheetFilter | undefined)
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
    bindTactileButtonTap(newSheetBtn, this.shell, () => {
      this.callbacks.onTapFeedback();
      this.close();
      void this.callbacks.onNewSheet();
    });
    headerActions.appendChild(newSheetBtn);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.id = 'btn-close-gallery';
    closeBtn.className = 'clay-btn modal-close-btn';
    closeBtn.dataset.touchRole = 'primary';
    closeBtn.setAttribute('aria-label', 'Close Gallery');
    closeBtn.appendChild(createSvgIcon('#icon-close'));
    bindTactileButtonTap(closeBtn, this.shell, () => {
      this.callbacks.onTapFeedback();
      this.close();
    });
    headerActions.appendChild(closeBtn);
    header.appendChild(headerActions);
    this.card.appendChild(header);

    const nudgeSlotEl = document.createElement('div');
    nudgeSlotEl.className = 'gallery-nudge-slot';
    nudgeSlotEl.hidden = true;
    this.card.appendChild(nudgeSlotEl);

    const gridEl = document.createElement('div');
    gridEl.id = 'gallery-artworks-panel';
    gridEl.className = 'gallery-grid explicit-scroll';
    gridEl.dataset.allowScroll = 'y';
    gridEl.setAttribute('role', 'tabpanel');
    gridEl.setAttribute('aria-label', 'Saved Artworks');
    this.card.appendChild(gridEl);

    return { nudgeSlotEl, gridEl };
  }

  private syncFilterButtonsUi(): void {
    const counts = computeSheetFilterCounts(this.allArtworks);
    this.totalCountEl.textContent = String(counts.all);
    const labels: Record<GallerySheetFilter, string> = {
      all: counts.all > 0 ? `All (${counts.all})` : 'All',
      drawings: counts.drawings > 0 ? `Draw (${counts.drawings})` : 'Drawings',
      coloring: counts.coloring > 0 ? `Color (${counts.coloring})` : 'Coloring',
    };
    for (const [key, btn] of this.filterButtons) {
      const active = key === this.activeFilter;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.textContent = labels[key];
    }
    syncRovingTablist(this.card.querySelector('.gallery-filter-bar'));
  }

  async open(): Promise<void> {
    if (hasOtherOpenDialog(this.dialog)) return;
    this.activeFilter = 'all';
    this.syncFilterButtonsUi();
    if (!this.dialog.open) {
      prepDialogReturn(this.dialog, ['btn-sheets-ribbon', 'btn-desk-menu']);
      this.dialog.showModal();
    }
    await this.refresh();
  }

  close(): void {
    this.renderSeq += 1;
    this.cancelActiveHold();
    this.restoreToastHomeParent();
    this.revokeObjectUrls();
    this.allArtworks = [];
    this.gridEl.innerHTML = '';
    this.renderedCount = 0;
    if (this.dialog.open) {
      this.dialog.close();
    }
  }

  isOpen(): boolean {
    return this.dialog.open;
  }

  getRenderedCardCount(): number {
    return this.renderedCount;
  }

  getActiveObjectUrlCount(): number {
    return this.activeObjectUrls.length;
  }

  async refresh(): Promise<void> {
    const seq = ++this.renderSeq;
    this.cancelActiveHold();
    this.revokeObjectUrls();

    let artworks: StoredArtworkMeta[] = [];
    try {
      artworks = await this.callbacks.db.listArtworks(false);
    } catch {
      artworks = [];
    }
    if (seq !== this.renderSeq) return;

    this.allArtworks = artworks;
    syncTopBarSheetsCountBadge(artworks.length);
    this.callbacks.onCountChanged?.(artworks.length);
    this.syncFilterButtonsUi();
    this.renderA2hsNudge(artworks.length);
    this.renderArtworks(artworks);
  }

  private renderA2hsNudge(artworkCount: number): void {
    this.nudgeSlotEl.innerHTML = '';
    const showNudge = !this.nudgeDismissed && artworkCount >= A2HS_MIN_ARTWORKS && isNonStandaloneIos();
    this.nudgeSlotEl.hidden = !showNudge;
    if (!showNudge) return;

    const banner = document.createElement('aside');
    banner.className = 'gallery-nudge-banner';
    banner.setAttribute('role', 'note');

    const text = document.createElement('p');
    text.className = 'gallery-nudge-text';
    text.textContent =
      'Safari tip: Tap Share → Add to Home Screen so your child’s drawings stay safe offline.';
    banner.appendChild(text);

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'clay-btn gallery-nudge-close';
    dismissBtn.dataset.touchRole = 'primary';
    dismissBtn.setAttribute('aria-label', 'Dismiss Safari Tip');
    dismissBtn.appendChild(createSvgIcon('#icon-close'));
    bindTactileButtonTap(dismissBtn, this.shell, () => {
      this.callbacks.onTapFeedback();
      this.nudgeDismissed = true;
      this.nudgeSlotEl.hidden = true;
      this.nudgeSlotEl.innerHTML = '';
    });
    banner.appendChild(dismissBtn);

    this.nudgeSlotEl.appendChild(banner);
  }

  private renderArtworks(artworks: readonly StoredArtworkMeta[]): void {
    this.gridEl.innerHTML = '';
    const activeId = this.callbacks.getActiveArtworkId?.() ?? '';
    const filtered = filterAndOrderSheets(artworks, activeId, this.activeFilter);
    this.renderedCount = filtered.length;

    if (artworks.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'gallery-empty-state';
      const emptyBtn = document.createElement('button');
      emptyBtn.type = 'button';
      emptyBtn.className = 'clay-btn sheets-new-btn gallery-empty-new-btn';
      emptyBtn.dataset.touchRole = 'primary';
      emptyBtn.setAttribute('aria-label', 'Start a New Drawing');
      emptyBtn.appendChild(createSvgIcon('#icon-plus-new'));
      bindTactileButtonTap(emptyBtn, this.shell, () => {
        this.callbacks.onTapFeedback();
        this.close();
        void this.callbacks.onNewSheet();
      });
      empty.appendChild(emptyBtn);
      this.gridEl.appendChild(empty);
      return;
    }

    if (filtered.length === 0) {
      const emptyFilter = document.createElement('div');
      emptyFilter.className = 'gallery-empty-state gallery-empty-filter';
      const msg = document.createElement('p');
      msg.className = 'gallery-empty-msg';
      msg.textContent =
        this.activeFilter === 'coloring' ? 'No coloring sheets yet.' : 'No freehand drawings yet.';
      emptyFilter.appendChild(msg);
      const showAllBtn = document.createElement('button');
      showAllBtn.type = 'button';
      showAllBtn.className = 'clay-btn gallery-filter-btn';
      showAllBtn.dataset.touchRole = 'primary';
      showAllBtn.textContent = 'Show All Sheets';
      bindTactileButtonTap(showAllBtn, this.shell, () => {
        this.callbacks.onTapFeedback();
        this.activeFilter = 'all';
        this.syncFilterButtonsUi();
        this.revokeObjectUrls();
        this.renderArtworks(this.allArtworks);
      });
      emptyFilter.appendChild(showAllBtn);
      this.gridEl.appendChild(emptyFilter);
      return;
    }

    for (const art of filtered) {
      this.gridEl.appendChild(this.createArtworkCard(art, art.id === activeId));
    }
  }

  private createArtworkCard(art: StoredArtworkMeta, isCurrent: boolean): HTMLElement {
    const cardEl = document.createElement('article');
    cardEl.className = isCurrent ? 'gallery-card is-current' : 'gallery-card';
    cardEl.dataset.artworkId = art.id;
    if (isCurrent) cardEl.setAttribute('aria-current', 'page');

    const thumbBtn = document.createElement('button');
    thumbBtn.type = 'button';
    thumbBtn.className = 'gallery-thumb-btn';
    thumbBtn.dataset.touchRole = 'primary';
    thumbBtn.setAttribute('aria-label', isCurrent ? 'Current Sheet' : 'Open Saved Artwork');

    if (art.thumbnailBytes && art.thumbnailBytes.byteLength > 0) {
      const url = URL.createObjectURL(new Blob([art.thumbnailBytes], { type: 'image/jpeg' }));
      this.activeObjectUrls.push(url);
      const img = document.createElement('img');
      img.className = 'gallery-thumb-img';
      img.src = url;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      thumbBtn.appendChild(img);
    } else {
      thumbBtn.appendChild(createPlaceholderThumb(art));
    }

    if (isCurrent) {
      const nowBadge = document.createElement('span');
      nowBadge.className = 'gallery-now-badge';
      nowBadge.textContent = 'Now';
      thumbBtn.appendChild(nowBadge);
    }

    const dateChip = document.createElement('span');
    dateChip.className = 'gallery-date-chip';
    dateChip.textContent = formatSheetRecency(art.updatedAt);
    thumbBtn.appendChild(dateChip);

    bindTactileButtonTap(thumbBtn, this.shell, () => {
      this.callbacks.onTapFeedback();
      this.close();
      if (!isCurrent) {
        void this.callbacks.onOpenArtwork(art.id);
      }
    });
    cardEl.appendChild(thumbBtn);

    const actions = document.createElement('div');
    actions.className = 'gallery-card-actions';

    if (
      isReplayVersionSupported(art.replayVersion) &&
      art.hasReplayableMarks !== false &&
      (art.commandCursor === undefined || art.commandCursor > 0)
    ) {
      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'clay-btn gallery-action-btn gallery-play-btn';
      playBtn.dataset.action = 'replay';
      playBtn.dataset.touchRole = 'primary';
      playBtn.setAttribute('aria-label', 'Play Drawing Movie');
      playBtn.appendChild(createSvgIcon('#icon-play'));
      bindTactileButtonTap(playBtn, this.shell, () => {
        this.callbacks.onTapFeedback();
        this.close();
        void this.callbacks.onPlayReplay(art.id);
      });
      actions.appendChild(playBtn);
    }

    const dupBtn = document.createElement('button');
    dupBtn.type = 'button';
    dupBtn.className = 'clay-btn gallery-action-btn gallery-dup-btn';
    dupBtn.dataset.action = 'duplicate';
    dupBtn.dataset.touchRole = 'primary';
    dupBtn.setAttribute('aria-label', 'Duplicate Artwork');
    dupBtn.appendChild(createSvgIcon('#icon-duplicate'));
    bindTactileButtonTap(dupBtn, this.shell, () => {
      this.callbacks.onTapFeedback();
      void this.handleDuplicate(art.id);
    });
    actions.appendChild(dupBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'clay-btn danger-chip gallery-action-btn gallery-delete-btn';
    delBtn.dataset.action = 'delete';
    delBtn.dataset.touchRole = 'primary';
    delBtn.setAttribute('aria-label', 'Hold to Delete Artwork');
    delBtn.style.setProperty('position', 'relative');
    delBtn.appendChild(createSvgIcon('#icon-trash'));
    delBtn.appendChild(createHoldProgressRing());
    this.bindHoldToDelete(delBtn, art.id);
    actions.appendChild(delBtn);

    cardEl.appendChild(actions);
    return cardEl;
  }

  private bindHoldToDelete(button: HTMLButtonElement, artworkId: string): void {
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
      if (this.activeHoldCancel === cancelKbdHold) {
        this.activeHoldCancel = null;
      }
    };

    const cancelPointerHold = bindTimedHoldPointer({
      button,
      shell: this.shell,
      durationMs: GALLERY_DELETE_HOLD_MS,
      onStart: (cancel) => {
        if (this.activeHoldCancel && this.activeHoldCancel !== cancel) {
          this.activeHoldCancel();
        }
        this.activeHoldCancel = cancel;
      },
      onCancel: () => {
        if (this.activeHoldCancel === cancelPointerHold) {
          this.activeHoldCancel = null;
        }
      },
      onComplete: () => {
        void this.handleConfirmedDelete(artworkId);
      },
    });

    const stepKbdHold = (): void => {
      if (!kbdActive) return;
      if (!isHoldTargetValid(button, this.shell)) {
        cancelKbdHold();
        return;
      }
      const progress = Math.min(1, Math.max(0, (performance.now() - kbdStartedAt) / GALLERY_DELETE_HOLD_MS));
      button.style.setProperty('--hold-deg', `${Math.round(progress * 360)}deg`);
      if (progress >= 1) {
        cancelKbdHold();
        void this.handleConfirmedDelete(artworkId);
        return;
      }
      kbdRafId = requestAnimationFrame(stepKbdHold);
    };

    button.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      if (e.repeat || !isHoldTargetValid(button, this.shell) || kbdActive) return;
      this.cancelActiveHold();
      kbdActive = true;
      kbdStartedAt = performance.now();
      this.activeHoldCancel = cancelKbdHold;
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
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (kbdActive) cancelKbdHold();
    });
    button.addEventListener('blur', () => {
      if (kbdActive) cancelKbdHold();
    });
  }

  private cancelActiveHold(): void {
    if (this.activeHoldCancel) {
      this.activeHoldCancel();
      this.activeHoldCancel = null;
    }
  }

  private async handleDuplicate(artworkId: string): Promise<void> {
    let newId: string | null = null;
    try {
      newId = await this.callbacks.db.duplicateArtwork(artworkId);
    } catch {
      return;
    }
    if (!newId) return;
    if (this.dialog.open) {
      await this.refresh();
      return;
    }
    try {
      const count =
        typeof this.callbacks.db.countActiveArtworks === 'function'
          ? await this.callbacks.db.countActiveArtworks()
          : (await this.callbacks.db.listArtworks(false)).length;
      syncTopBarSheetsCountBadge(count);
      this.callbacks.onCountChanged?.(count);
    } catch {
      // Non-fatal
    }
  }

  private async handleConfirmedDelete(artworkId: string): Promise<void> {
    const cardsBefore = Array.from(this.gridEl.querySelectorAll<HTMLElement>('.gallery-card'));
    const deletedIndex = cardsBefore.findIndex((c) => c.dataset.artworkId === artworkId);
    let deleted = false;
    try {
      deleted = this.callbacks.onSoftDeleteArtwork
        ? await this.callbacks.onSoftDeleteArtwork(artworkId)
        : await this.callbacks.db.softDeleteArtwork(artworkId);
    } catch {
      return;
    }
    if (!deleted) return;
    this.callbacks.onTapFeedback();
    this.callbacks.onDeletedArtwork(artworkId);
    if (this.dialog.open) {
      await this.refresh();
    }
    this.showUndoToast(artworkId);
    const undoBtn = document.getElementById('btn-undo-delete');
    if (undoBtn instanceof HTMLButtonElement) {
      undoBtn.focus();
    } else if (this.dialog.open) {
      const remaining = Array.from(this.gridEl.querySelectorAll<HTMLElement>('.gallery-card'));
      const nextCard = remaining[Math.min(Math.max(0, deletedIndex), Math.max(0, remaining.length - 1))];
      const fallbackTarget =
        nextCard?.querySelector<HTMLButtonElement>('button') ??
        document.getElementById('btn-gallery-new-sheet');
      fallbackTarget?.focus();
    }
  }

  private showUndoToast(artworkId: string): void {
    const toast = document.getElementById('studio-undo-toast');
    if (!toast) return;

    this.clearToastTimer();
    if (!this.toastHomeParent && toast.parentElement) {
      this.toastHomeParent = toast.parentElement;
    }
    if (this.dialog.open && toast.parentElement !== this.dialog) {
      this.dialog.appendChild(toast);
    }

    toast.innerHTML = '';

    const label = document.createElement('span');
    label.className = 'undo-toast-label';
    label.textContent = 'Deleted';
    toast.appendChild(label);

    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.id = 'btn-undo-delete';
    undoBtn.className = 'clay-btn undo-toast-btn';
    undoBtn.dataset.touchRole = 'primary';
    undoBtn.setAttribute('aria-label', 'Undo Delete');
    undoBtn.appendChild(createSvgIcon('#icon-undo'));
    const undoText = document.createElement('span');
    undoText.className = 'undo-toast-btn-text';
    undoText.textContent = 'Undo';
    undoBtn.appendChild(undoText);

    bindTactileButtonTap(undoBtn, this.shell, () => {
      void this.handleUndoDelete(artworkId);
    });
    toast.appendChild(undoBtn);
    toast.hidden = false;

    this.toastTimerId = window.setTimeout(() => {
      this.hideUndoToast();
    }, GALLERY_UNDO_TOAST_MS);
  }

  private async handleUndoDelete(artworkId: string): Promise<void> {
    this.hideUndoToast();
    let restored = false;
    try {
      restored = this.callbacks.onRestoreArtwork
        ? await this.callbacks.onRestoreArtwork(artworkId)
        : await this.callbacks.db.restoreArtwork(artworkId);
    } catch {
      return;
    }
    if (!restored) return;
    this.callbacks.onTapFeedback();
    await this.callbacks.onRestoredArtwork(artworkId);
    if (this.dialog.open) {
      await this.refresh();
      const restoredBtn =
        this.gridEl.querySelector<HTMLButtonElement>(
          `.gallery-card[data-artwork-id="${artworkId}"] .gallery-thumb-btn`
        ) ?? document.getElementById('btn-gallery-new-sheet');
      restoredBtn?.focus();
    }
  }

  private hideUndoToast(): void {
    this.clearToastTimer();
    const toast = document.getElementById('studio-undo-toast');
    if (toast) {
      toast.hidden = true;
      toast.innerHTML = '';
    }
    this.restoreToastHomeParent();
  }

  private clearToastTimer(): void {
    if (this.toastTimerId !== null) {
      window.clearTimeout(this.toastTimerId);
      this.toastTimerId = null;
    }
  }

  private restoreToastHomeParent(): void {
    const toast = document.getElementById('studio-undo-toast');
    if (toast && this.toastHomeParent && toast.parentElement !== this.toastHomeParent) {
      this.toastHomeParent.appendChild(toast);
    }
  }

  private revokeObjectUrls(): void {
    for (const url of this.activeObjectUrls) {
      URL.revokeObjectURL(url);
    }
    this.activeObjectUrls = [];
  }
}
