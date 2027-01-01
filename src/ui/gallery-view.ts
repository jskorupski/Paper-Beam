import {
  GALLERY_DELETE_HOLD_MS as CONST_GALLERY_DELETE_HOLD_MS,
  GALLERY_DELETE_UNDO_MS,
  isReplayVersionSupported,
} from '../core/constants';
import type { StoredArtworkMeta } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import type { StudioDatabase } from '../storage/studio-db';
import {
  bindRovingTablist,
  focusNoScroll,
  hasOtherOpenDialog,
  prepDialogReturn,
  syncRovingTablist,
} from './a11y-focus-helpers';
import {
  bindGalleryHoldToDeleteButton,
  computeSheetFilterCounts,
  createGalleryEmptyNode,
  createGalleryHoldProgressRing as createHoldProgressRing,
  createGalleryPlaceholderThumb as createPlaceholderThumb,
  createGallerySvgIcon as createSvgIcon,
  filterAndOrderSheets,
  formatSheetRecency,
  type GallerySheetFilter,
  getArtworkThumbSig,
  isNonStandaloneIos,
  renderGalleryUndoToastDom,
  syncTopBarSheetsCountBadge,
} from './gallery-sheet-helpers';

export {
  filterAndOrderSheets,
  formatSheetRecency,
  type GallerySheetFilter,
  isNonStandaloneIos,
  syncTopBarSheetsCountBadge,
};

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

interface PendingUndoEntry {
  artworkId: string;
  deletedIndex: number;
  expiresAt: number;
}

/**
 * Saved Artwork Gallery (`#gallery-dialog` / `#gallery-dialog-card`).
 * Visual masonry grid with diff-cached Object URL lifecycle hygiene, Duplicate, Movie Replay launch,
 * 1500ms Hold-to-Delete radial ring + queued 5000ms `#studio-undo-toast` restore, and iOS A2HS nudge.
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

  private thumbUrlCache = new Map<string, { sig: string; url: string }>();
  private pendingCardIds = new Set<string>();
  private undoStack: PendingUndoEntry[] = [];
  private lastDeletedIndex = 0;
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
    this.dialog.addEventListener('close', () => {
      this.cleanupAfterClose();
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
      this.renderSeq += 1;
      this.activeFilter = next;
      this.syncFilterButtonsUi();
      this.renderArtworks(this.allArtworks, false);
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
    this.reparentVisibleToastToDialog();
    await this.refresh();
  }

  close(): void {
    this.cleanupAfterClose();
    if (this.dialog.open) {
      this.dialog.close();
    }
  }

  private cleanupAfterClose(): void {
    this.renderSeq += 1;
    this.cancelActiveHold();
    this.restoreToastHomeParent();
    this.revokeObjectUrls();
    this.allArtworks = [];
    this.gridEl.innerHTML = '';
    this.renderedCount = 0;
  }

  isOpen(): boolean {
    return this.dialog.open;
  }

  getRenderedCardCount(): number {
    return this.renderedCount;
  }

  getActiveObjectUrlCount(): number {
    return this.thumbUrlCache.size;
  }

  async refresh(): Promise<void> {
    const seq = ++this.renderSeq;
    this.cancelActiveHold();
    const hadCards = this.renderedCount > 0;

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
    this.renderArtworks(artworks, hadCards);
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

  private renderArtworks(artworks: readonly StoredArtworkMeta[], preserveScroll = false): void {
    const prevScrollTop = preserveScroll ? this.gridEl.scrollTop : 0;
    this.gridEl.innerHTML = '';
    const activeId = this.callbacks.getActiveArtworkId?.() ?? '';
    const filtered = filterAndOrderSheets(artworks, activeId, this.activeFilter);
    this.renderedCount = filtered.length;
    const usedIds = new Set<string>();
    const bindTap = (btn: HTMLButtonElement, fn: () => void) => bindTactileButtonTap(btn, this.shell, fn);

    if (artworks.length === 0) {
      this.pruneUnusedObjectUrls(usedIds);
      this.gridEl.appendChild(
        createGalleryEmptyNode(
          'empty',
          this.activeFilter,
          () => {
            this.callbacks.onTapFeedback();
            this.close();
            void this.callbacks.onNewSheet();
          },
          bindTap
        )
      );
      return;
    }

    if (filtered.length === 0) {
      this.pruneUnusedObjectUrls(usedIds);
      this.gridEl.appendChild(
        createGalleryEmptyNode(
          'filter',
          this.activeFilter,
          () => {
            this.callbacks.onTapFeedback();
            this.renderSeq += 1;
            this.activeFilter = 'all';
            this.syncFilterButtonsUi();
            this.renderArtworks(this.allArtworks, false);
          },
          bindTap
        )
      );
      return;
    }

    for (const art of filtered) {
      this.gridEl.appendChild(this.createArtworkCard(art, art.id === activeId, usedIds));
    }
    this.pruneUnusedObjectUrls(usedIds);
    this.gridEl.scrollTop = prevScrollTop;
  }

  private getOrCreateThumbUrl(art: StoredArtworkMeta): string | null {
    const sig = getArtworkThumbSig(art);
    if (!sig) return null;
    const cached = this.thumbUrlCache.get(art.id);
    if (cached && cached.sig === sig) return cached.url;
    if (cached) URL.revokeObjectURL(cached.url);
    const url = URL.createObjectURL(new Blob([art.thumbnailBytes], { type: 'image/jpeg' }));
    this.thumbUrlCache.set(art.id, { sig, url });
    return url;
  }

  private pruneUnusedObjectUrls(usedIds: ReadonlySet<string>): void {
    for (const [id, entry] of this.thumbUrlCache) {
      if (!usedIds.has(id)) {
        URL.revokeObjectURL(entry.url);
        this.thumbUrlCache.delete(id);
      }
    }
  }

  private createArtworkCard(art: StoredArtworkMeta, isCurrent: boolean, usedIds: Set<string>): HTMLElement {
    const cardEl = document.createElement('article');
    cardEl.className = isCurrent ? 'gallery-card is-current' : 'gallery-card';
    cardEl.dataset.artworkId = art.id;
    if (isCurrent) cardEl.setAttribute('aria-current', 'page');

    const thumbBtn = document.createElement('button');
    thumbBtn.type = 'button';
    thumbBtn.className = 'gallery-thumb-btn';
    thumbBtn.dataset.touchRole = 'primary';
    thumbBtn.setAttribute('aria-label', isCurrent ? 'Current Sheet' : 'Open Saved Artwork');

    const thumbUrl = this.getOrCreateThumbUrl(art);
    if (thumbUrl) {
      usedIds.add(art.id);
      const img = document.createElement('img');
      img.className = 'gallery-thumb-img';
      img.src = thumbUrl;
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
      if (this.pendingCardIds.has(art.id)) return;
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
        if (this.pendingCardIds.has(art.id)) return;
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
      if (this.pendingCardIds.has(art.id)) return;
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
    if (this.pendingCardIds.has(art.id)) {
      this.applyCardDisabledState(cardEl, true);
    }
    return cardEl;
  }

  private bindHoldToDelete(button: HTMLButtonElement, artworkId: string): void {
    bindGalleryHoldToDeleteButton({
      button,
      shell: this.shell,
      durationMs: GALLERY_DELETE_HOLD_MS,
      getActiveCancel: () => this.activeHoldCancel,
      setActiveCancel: (cancel) => {
        this.activeHoldCancel = cancel;
      },
      cancelActiveHold: () => this.cancelActiveHold(),
      onComplete: () => {
        void this.handleConfirmedDelete(artworkId);
      },
    });
  }

  private cancelActiveHold(): void {
    if (this.activeHoldCancel) {
      this.activeHoldCancel();
      this.activeHoldCancel = null;
    }
  }

  private findCardById(artworkId: string): HTMLElement | null {
    const cards = this.gridEl.querySelectorAll?.<HTMLElement>('.gallery-card');
    if (!cards) return null;
    for (const card of cards) {
      if (card.dataset.artworkId === artworkId) return card;
    }
    return null;
  }

  private applyCardDisabledState(card: HTMLElement | null, disabled: boolean): void {
    const btns = card?.querySelectorAll?.<HTMLButtonElement>('button');
    if (!btns) return;
    for (const btn of btns) {
      btn.disabled = disabled;
      btn.classList.toggle('is-disabled', disabled);
      btn.setAttribute('aria-disabled', disabled ? 'true' : 'false');
    }
  }

  private setCardPending(artworkId: string, pending: boolean): void {
    if (pending) this.pendingCardIds.add(artworkId);
    else this.pendingCardIds.delete(artworkId);
    this.applyCardDisabledState(this.findCardById(artworkId), pending);
  }

  private focusCardFallback(index: number): void {
    if (!this.dialog.open) return;
    const remaining = Array.from(this.gridEl.querySelectorAll?.<HTMLElement>('.gallery-card') ?? []);
    const nextCard = remaining[Math.min(Math.max(0, index), Math.max(0, remaining.length - 1))];
    const fallbackTarget =
      nextCard?.querySelector<HTMLButtonElement>('button') ??
      document.getElementById('btn-gallery-new-sheet');
    if (!focusNoScroll(fallbackTarget)) fallbackTarget?.focus?.();
  }

  private async handleDuplicate(artworkId: string): Promise<void> {
    if (this.pendingCardIds.has(artworkId)) return;
    this.setCardPending(artworkId, true);
    let newId: string | null = null;
    try {
      newId = await this.callbacks.db.duplicateArtwork(artworkId);
    } catch {
      return;
    } finally {
      this.setCardPending(artworkId, false);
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
    if (this.pendingCardIds.has(artworkId)) return;
    const cardsBefore = Array.from(this.gridEl.querySelectorAll?.<HTMLElement>('.gallery-card') ?? []);
    const deletedIndex = cardsBefore.findIndex((c) => c.dataset.artworkId === artworkId);
    this.setCardPending(artworkId, true);
    let deleted = false;
    try {
      deleted = this.callbacks.onSoftDeleteArtwork
        ? await this.callbacks.onSoftDeleteArtwork(artworkId)
        : await this.callbacks.db.softDeleteArtwork(artworkId);
    } catch {
      return;
    } finally {
      this.setCardPending(artworkId, false);
    }
    if (!deleted) return;
    this.callbacks.onDeletedArtwork(artworkId);
    if (this.dialog.open) {
      await this.refresh();
    }
    this.pushUndoEntry(artworkId, Math.max(0, deletedIndex));
    const undoBtn = document.getElementById('btn-undo-delete');
    if (undoBtn instanceof HTMLButtonElement) {
      if (!focusNoScroll(undoBtn)) undoBtn.focus?.();
    } else {
      this.focusCardFallback(deletedIndex);
    }
  }

  private reparentVisibleToastToDialog(): void {
    const toast = document.getElementById('studio-undo-toast');
    if (!toast || toast.hidden || !this.dialog.open) return;
    if (!this.toastHomeParent && toast.parentElement) {
      this.toastHomeParent = toast.parentElement;
    }
    if (toast.parentElement !== this.dialog) {
      this.dialog.appendChild(toast);
    }
  }

  private pushUndoEntry(artworkId: string, deletedIndex: number): void {
    const now = Date.now();
    this.undoStack = this.undoStack.filter((e) => e.artworkId !== artworkId && e.expiresAt > now);
    this.undoStack.push({ artworkId, deletedIndex, expiresAt: now + GALLERY_UNDO_TOAST_MS });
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
      restored = this.callbacks.onRestoreArtwork
        ? await this.callbacks.onRestoreArtwork(artworkId)
        : await this.callbacks.db.restoreArtwork(artworkId);
    } catch {
      this.renderTopUndoToast();
      return;
    }
    if (!restored) {
      this.renderTopUndoToast();
      return;
    }
    await this.callbacks.onRestoredArtwork(artworkId);
    if (this.dialog.open) {
      await this.refresh();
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
          this.findCardById(artworkId)?.querySelector<HTMLButtonElement>('.gallery-thumb-btn') ??
          document.getElementById('btn-gallery-new-sheet');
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
      this.focusCardFallback(this.lastDeletedIndex);
    }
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
    for (const entry of this.thumbUrlCache.values()) {
      URL.revokeObjectURL(entry.url);
    }
    this.thumbUrlCache.clear();
  }
}
