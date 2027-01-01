import { GALLERY_DELETE_HOLD_MS, isReplayVersionSupported } from '../core/constants';
import type { StoredArtworkMeta } from '../core/types';
import { bindTactileButtonTap } from '../input/tactile-tap';
import type { StudioDatabase } from '../storage/studio-db';
import { focusNoScroll, hasOtherOpenDialog, prepDialogReturn, syncRovingTablist } from './a11y-focus-helpers';
import { byId, mkEl } from './dom-svg-helpers';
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
  syncTopBarSheetsCountBadge,
} from './gallery-sheet-helpers';
import {
  buildGalleryShellUi,
  GalleryUndoToastController,
  renderGalleryA2hsNudge,
} from './gallery-shell-and-toast';

export { GALLERY_DELETE_HOLD_MS, syncTopBarSheetsCountBadge };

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

/**
 * Saved Artwork Gallery (`#gallery-dialog` / `#gallery-dialog-card`).
 * Visual masonry grid with diff-cached Object URL lifecycle hygiene, Duplicate, Movie Replay launch,
 * 1500ms Hold-to-Delete radial ring + queued 5000ms `#studio-undo-toast` restore, and iOS A2HS nudge.
 */
export class GalleryView {
  #shell: HTMLElement;
  #callbacks: GalleryViewCallbacks;
  #dialog: HTMLDialogElement | null = null;
  #card: HTMLElement | null = null;
  #gridEl: HTMLElement | null = null;
  #nudgeSlotEl: HTMLElement | null = null;
  #totalCountEl: HTMLElement | null = null;
  #filterButtons: Map<GallerySheetFilter, HTMLButtonElement> | null = null;
  #activeFilter: GallerySheetFilter = 'all';
  #allArtworks: StoredArtworkMeta[] = [];

  #thumbUrlCache = new Map<string, { sig: string; url: string }>();
  #pendingCardIds = new Set<string>();
  #renderSeq = 0;
  #nudgeDismissed = false;
  #renderedCount = 0;

  #activeHoldCancel: (() => void) | null = null;
  #undoToast: GalleryUndoToastController | null = null;

  constructor(shell: HTMLElement, callbacks: GalleryViewCallbacks);
  constructor(callbacks: GalleryViewCallbacks);
  constructor(shellOrCallbacks: HTMLElement | GalleryViewCallbacks, maybeCallbacks?: GalleryViewCallbacks) {
    if (shellOrCallbacks instanceof HTMLElement) {
      this.#shell = shellOrCallbacks;
      if (!maybeCallbacks) {
        throw new Error('GalleryView callbacks are required');
      }
      this.#callbacks = maybeCallbacks;
    } else {
      this.#shell = byId('app-shell') ?? document.body;
      this.#callbacks = shellOrCallbacks;
    }
  }

  #ensureMounted(): {
    dialog: HTMLDialogElement;
    card: HTMLElement;
    gridEl: HTMLElement;
    nudgeSlotEl: HTMLElement;
    totalCountEl: HTMLElement;
    filterButtons: Map<GallerySheetFilter, HTMLButtonElement>;
    undoToast: GalleryUndoToastController;
  } {
    if (
      this.#dialog &&
      this.#card &&
      this.#gridEl &&
      this.#nudgeSlotEl &&
      this.#totalCountEl &&
      this.#filterButtons &&
      this.#undoToast
    ) {
      return {
        dialog: this.#dialog,
        card: this.#card,
        gridEl: this.#gridEl,
        nudgeSlotEl: this.#nudgeSlotEl,
        totalCountEl: this.#totalCountEl,
        filterButtons: this.#filterButtons,
        undoToast: this.#undoToast,
      };
    }
    const dlg = byId('gallery-dialog');
    const card = byId('gallery-dialog-card');
    if (!(dlg instanceof HTMLDialogElement) || !card) {
      throw new Error('Missing gallery dialog DOM elements');
    }
    this.#dialog = dlg;
    this.#card = card;

    const ui = buildGalleryShellUi({
      card: this.#card,
      shell: this.#shell,
      initialFilter: this.#activeFilter,
      onSelectFilter: (next) => {
        if (!next || next === this.#activeFilter) return;
        this.#callbacks.onTapFeedback();
        this.#renderSeq += 1;
        this.#activeFilter = next;
        this.#syncFilterButtonsUi();
        this.#renderArtworks(this.#allArtworks, false);
      },
      onNewSheet: () => {
        this.#callbacks.onTapFeedback();
        this.close();
        void this.#callbacks.onNewSheet();
      },
      onClose: () => {
        this.#callbacks.onTapFeedback();
        this.close();
      },
    });
    this.#totalCountEl = ui.totalCountEl;
    this.#filterButtons = ui.filterButtons;
    this.#nudgeSlotEl = ui.nudgeSlotEl;
    this.#gridEl = ui.gridEl;
    this.#undoToast = new GalleryUndoToastController(this.#dialog, this.#shell, {
      restoreArtwork: (id) =>
        this.#callbacks.onRestoreArtwork
          ? this.#callbacks.onRestoreArtwork(id)
          : this.#callbacks.db.restoreArtwork(id),
      onRestoredArtwork: (id) => this.#callbacks.onRestoredArtwork(id),
      refreshGallery: () => this.refresh(),
      findCardThumbBtn: (id) =>
        this.#findCardById(id)?.querySelector<HTMLButtonElement>('.gallery-thumb-btn') ?? null,
      focusCardFallback: (idx) => this.#focusCardFallback(idx),
    });

    this.#dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.#callbacks.onTapFeedback();
      this.close();
    });
    this.#dialog.addEventListener('close', () => {
      if (this.#dialog?.open) return;
      this.#cleanupAfterClose();
    });
    return {
      dialog: this.#dialog,
      card: this.#card,
      gridEl: this.#gridEl,
      nudgeSlotEl: this.#nudgeSlotEl,
      totalCountEl: this.#totalCountEl,
      filterButtons: this.#filterButtons,
      undoToast: this.#undoToast,
    };
  }

  #syncFilterButtonsUi(): void {
    if (!this.#totalCountEl || !this.#filterButtons || !this.#card) return;
    const counts = computeSheetFilterCounts(this.#allArtworks);
    this.#totalCountEl.textContent = String(counts.all);
    const labels: Record<GallerySheetFilter, string> = {
      all: counts.all > 0 ? `All (${counts.all})` : 'All',
      drawings: counts.drawings > 0 ? `Draw (${counts.drawings})` : 'Drawings',
      coloring: counts.coloring > 0 ? `Color (${counts.coloring})` : 'Coloring',
    };
    for (const [key, btn] of this.#filterButtons) {
      const active = key === this.#activeFilter;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.textContent = labels[key];
    }
    syncRovingTablist(this.#card.querySelector('.gallery-filter-bar'));
  }

  async open(): Promise<void> {
    const ui = this.#ensureMounted();
    if (hasOtherOpenDialog(ui.dialog)) return;
    this.#activeFilter = 'all';
    this.#syncFilterButtonsUi();
    if (!ui.dialog.open) {
      prepDialogReturn(ui.dialog, ['btn-sheets-ribbon', 'btn-desk-menu']);
      ui.dialog.showModal();
    }
    ui.undoToast.reparentVisibleToastToDialog();
    await this.refresh();
  }

  close(): void {
    this.#cleanupAfterClose();
    if (this.#dialog?.open) {
      this.#dialog.close();
    }
  }

  #cleanupAfterClose(): void {
    this.#renderSeq += 1;
    this.#cancelActiveHold();
    this.#undoToast?.restoreToastHomeParent();
    this.#revokeObjectUrls();
    this.#allArtworks = [];
    if (this.#gridEl) this.#gridEl.innerHTML = '';
    this.#renderedCount = 0;
  }

  isOpen(): boolean {
    return Boolean(this.#dialog?.open);
  }

  getRenderedCardCount(): number {
    return this.#renderedCount;
  }

  getActiveObjectUrlCount(): number {
    return this.#thumbUrlCache.size;
  }

  async refresh(): Promise<void> {
    this.#ensureMounted();
    const seq = ++this.#renderSeq;
    this.#cancelActiveHold();
    const hadCards = this.#renderedCount > 0;

    let artworks: StoredArtworkMeta[] = [];
    try {
      artworks = await this.#callbacks.db.listArtworks(false);
    } catch {
      artworks = [];
    }
    if (seq !== this.#renderSeq) return;

    this.#allArtworks = artworks;
    syncTopBarSheetsCountBadge(artworks.length);
    this.#callbacks.onCountChanged?.(artworks.length);
    this.#syncFilterButtonsUi();
    this.#renderA2hsNudge(artworks.length);
    this.#renderArtworks(artworks, hadCards);
  }

  #renderA2hsNudge(artworkCount: number): void {
    const slot = this.#nudgeSlotEl;
    if (!slot) return;
    renderGalleryA2hsNudge({
      nudgeSlotEl: slot,
      shell: this.#shell,
      nudgeDismissed: this.#nudgeDismissed,
      artworkCount,
      onDismiss: () => {
        this.#callbacks.onTapFeedback();
        this.#nudgeDismissed = true;
        slot.hidden = true;
        slot.innerHTML = '';
      },
    });
  }

  #renderArtworks(artworks: readonly StoredArtworkMeta[], preserveScroll = false): void {
    const gridEl = this.#gridEl;
    if (!gridEl) return;
    const prevScrollTop = preserveScroll ? gridEl.scrollTop : 0;
    gridEl.innerHTML = '';
    const activeId = this.#callbacks.getActiveArtworkId?.() ?? '';
    const filtered = filterAndOrderSheets(artworks, activeId, this.#activeFilter);
    this.#renderedCount = filtered.length;
    const usedIds = new Set<string>();
    const bindTap = (btn: HTMLButtonElement, fn: () => void) => bindTactileButtonTap(btn, this.#shell, fn);

    if (artworks.length === 0) {
      this.#pruneUnusedObjectUrls(usedIds);
      gridEl.appendChild(
        createGalleryEmptyNode(
          'empty',
          this.#activeFilter,
          () => {
            this.#callbacks.onTapFeedback();
            this.close();
            void this.#callbacks.onNewSheet();
          },
          bindTap
        )
      );
      return;
    }

    if (filtered.length === 0) {
      this.#pruneUnusedObjectUrls(usedIds);
      gridEl.appendChild(
        createGalleryEmptyNode(
          'filter',
          this.#activeFilter,
          () => {
            this.#callbacks.onTapFeedback();
            this.#renderSeq += 1;
            this.#activeFilter = 'all';
            this.#syncFilterButtonsUi();
            this.#renderArtworks(this.#allArtworks, false);
          },
          bindTap
        )
      );
      return;
    }

    for (const art of filtered) {
      gridEl.appendChild(this.#createArtworkCard(art, art.id === activeId, usedIds));
    }
    this.#pruneUnusedObjectUrls(usedIds);
    gridEl.scrollTop = prevScrollTop;
  }

  #getOrCreateThumbUrl(art: StoredArtworkMeta): string | null {
    const sig = getArtworkThumbSig(art);
    if (!sig) return null;
    const cached = this.#thumbUrlCache.get(art.id);
    if (cached && cached.sig === sig) return cached.url;
    if (cached) URL.revokeObjectURL(cached.url);
    const url = URL.createObjectURL(new Blob([art.thumbnailBytes], { type: 'image/jpeg' }));
    this.#thumbUrlCache.set(art.id, { sig, url });
    return url;
  }

  #pruneUnusedObjectUrls(usedIds: ReadonlySet<string>): void {
    for (const [id, entry] of this.#thumbUrlCache) {
      if (!usedIds.has(id)) {
        URL.revokeObjectURL(entry.url);
        this.#thumbUrlCache.delete(id);
      }
    }
  }

  #createArtworkCard(art: StoredArtworkMeta, isCurrent: boolean, usedIds: Set<string>): HTMLElement {
    const cardEl = mkEl('article', isCurrent ? 'gallery-card is-current' : 'gallery-card');
    cardEl.dataset.artworkId = art.id;
    if (isCurrent) cardEl.setAttribute('aria-current', 'page');

    const thumbBtn = mkEl('button');
    thumbBtn.type = 'button';
    thumbBtn.className = 'gallery-thumb-btn';
    thumbBtn.dataset.touchRole = 'primary';
    thumbBtn.setAttribute('aria-label', isCurrent ? 'Current Sheet' : 'Open Saved Artwork');

    const thumbUrl = this.#getOrCreateThumbUrl(art);
    if (thumbUrl) {
      usedIds.add(art.id);
      const img = mkEl('img', 'gallery-thumb-img');
      img.src = thumbUrl;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      thumbBtn.appendChild(img);
    } else {
      thumbBtn.appendChild(createPlaceholderThumb(art));
    }

    if (isCurrent) {
      const nowBadge = mkEl('span', 'gallery-now-badge', 'Now');
      thumbBtn.appendChild(nowBadge);
    }

    const dateChip = mkEl('span', 'gallery-date-chip', formatSheetRecency(art.updatedAt));
    thumbBtn.appendChild(dateChip);

    bindTactileButtonTap(thumbBtn, this.#shell, () => {
      if (this.#pendingCardIds.has(art.id)) return;
      this.#callbacks.onTapFeedback();
      this.close();
      if (!isCurrent) {
        void this.#callbacks.onOpenArtwork(art.id);
      }
    });
    cardEl.appendChild(thumbBtn);

    const actions = mkEl('div', 'gallery-card-actions');

    if (
      isReplayVersionSupported(art.replayVersion) &&
      art.hasReplayableMarks !== false &&
      (art.commandCursor === undefined || art.commandCursor > 0)
    ) {
      const playBtn = mkEl('button');
      playBtn.type = 'button';
      playBtn.className = 'clay-btn gallery-action-btn gallery-play-btn';
      playBtn.dataset.action = 'replay';
      playBtn.dataset.touchRole = 'primary';
      playBtn.setAttribute('aria-label', 'Play Drawing Movie');
      playBtn.appendChild(createSvgIcon('#icon-play'));
      bindTactileButtonTap(playBtn, this.#shell, () => {
        if (this.#pendingCardIds.has(art.id)) return;
        this.#callbacks.onTapFeedback();
        this.close();
        void this.#callbacks.onPlayReplay(art.id);
      });
      actions.appendChild(playBtn);
    }

    const dupBtn = mkEl('button');
    dupBtn.type = 'button';
    dupBtn.className = 'clay-btn gallery-action-btn gallery-dup-btn';
    dupBtn.dataset.action = 'duplicate';
    dupBtn.dataset.touchRole = 'primary';
    dupBtn.setAttribute('aria-label', 'Duplicate Artwork');
    dupBtn.appendChild(createSvgIcon('#icon-duplicate'));
    bindTactileButtonTap(dupBtn, this.#shell, () => {
      if (this.#pendingCardIds.has(art.id)) return;
      this.#callbacks.onTapFeedback();
      void this.#handleDuplicate(art.id);
    });
    actions.appendChild(dupBtn);

    const delBtn = mkEl('button');
    delBtn.type = 'button';
    delBtn.className = 'clay-btn danger-chip gallery-action-btn gallery-delete-btn';
    delBtn.dataset.action = 'delete';
    delBtn.dataset.touchRole = 'primary';
    delBtn.setAttribute('aria-label', 'Hold to Delete Artwork');
    delBtn.style.setProperty('position', 'relative');
    delBtn.appendChild(createSvgIcon('#icon-trash'));
    delBtn.appendChild(createHoldProgressRing());
    this.#bindHoldToDelete(delBtn, art.id);
    actions.appendChild(delBtn);

    cardEl.appendChild(actions);
    if (this.#pendingCardIds.has(art.id)) {
      this.#applyCardDisabledState(cardEl, true);
    }
    return cardEl;
  }

  #bindHoldToDelete(button: HTMLButtonElement, artworkId: string): void {
    bindGalleryHoldToDeleteButton({
      button,
      shell: this.#shell,
      durationMs: GALLERY_DELETE_HOLD_MS,
      getActiveCancel: () => this.#activeHoldCancel,
      setActiveCancel: (cancel) => {
        this.#activeHoldCancel = cancel;
      },
      cancelActiveHold: () => this.#cancelActiveHold(),
      onComplete: () => {
        void this.#handleConfirmedDelete(artworkId);
      },
    });
  }

  #cancelActiveHold(): void {
    if (this.#activeHoldCancel) {
      this.#activeHoldCancel();
      this.#activeHoldCancel = null;
    }
  }

  #findCardById(artworkId: string): HTMLElement | null {
    const cards = this.#gridEl?.querySelectorAll?.<HTMLElement>('.gallery-card');
    if (!cards) return null;
    for (const card of cards) {
      if (card.dataset.artworkId === artworkId) return card;
    }
    return null;
  }

  #applyCardDisabledState(card: HTMLElement | null, disabled: boolean): void {
    const btns = card?.querySelectorAll?.<HTMLButtonElement>('button');
    if (!btns) return;
    for (const btn of btns) {
      btn.disabled = disabled;
      btn.classList.toggle('is-disabled', disabled);
      btn.setAttribute('aria-disabled', disabled ? 'true' : 'false');
    }
  }

  #setCardPending(artworkId: string, pending: boolean): void {
    if (pending) this.#pendingCardIds.add(artworkId);
    else this.#pendingCardIds.delete(artworkId);
    this.#applyCardDisabledState(this.#findCardById(artworkId), pending);
  }

  #focusCardFallback(index: number): void {
    if (!this.#dialog?.open || !this.#gridEl) return;
    const remaining = Array.from(this.#gridEl.querySelectorAll?.<HTMLElement>('.gallery-card') ?? []);
    const nextCard = remaining[Math.min(Math.max(0, index), Math.max(0, remaining.length - 1))];
    const fallbackTarget =
      nextCard?.querySelector<HTMLButtonElement>('button') ?? byId('btn-gallery-new-sheet');
    if (!focusNoScroll(fallbackTarget)) fallbackTarget?.focus?.();
  }

  async #handleDuplicate(artworkId: string): Promise<void> {
    if (this.#pendingCardIds.has(artworkId)) return;
    this.#setCardPending(artworkId, true);
    let newId: string | null = null;
    try {
      newId = await this.#callbacks.db.duplicateArtwork(artworkId);
    } catch {
      return;
    } finally {
      this.#setCardPending(artworkId, false);
    }
    if (!newId) return;
    if (this.#dialog?.open) {
      await this.refresh();
      return;
    }
    try {
      const count =
        typeof this.#callbacks.db.countActiveArtworks === 'function'
          ? await this.#callbacks.db.countActiveArtworks()
          : (await this.#callbacks.db.listArtworks(false)).length;
      syncTopBarSheetsCountBadge(count);
      this.#callbacks.onCountChanged?.(count);
    } catch {
      // Non-fatal
    }
  }

  async #handleConfirmedDelete(artworkId: string): Promise<void> {
    if (this.#pendingCardIds.has(artworkId)) return;
    const cardsBefore = Array.from(this.#gridEl?.querySelectorAll?.<HTMLElement>('.gallery-card') ?? []);
    const deletedIndex = cardsBefore.findIndex((c) => c.dataset.artworkId === artworkId);
    this.#setCardPending(artworkId, true);
    let deleted = false;
    try {
      deleted = this.#callbacks.onSoftDeleteArtwork
        ? await this.#callbacks.onSoftDeleteArtwork(artworkId)
        : await this.#callbacks.db.softDeleteArtwork(artworkId);
    } catch {
      return;
    } finally {
      this.#setCardPending(artworkId, false);
    }
    if (!deleted) return;
    this.#callbacks.onDeletedArtwork(artworkId);
    if (this.#dialog?.open) {
      await this.refresh();
    }
    this.#undoToast?.pushUndoEntry(artworkId, Math.max(0, deletedIndex));
    const undoBtn = byId('btn-undo-delete');
    if (undoBtn instanceof HTMLButtonElement) {
      if (!focusNoScroll(undoBtn)) undoBtn.focus?.();
    } else {
      this.#focusCardFallback(deletedIndex);
    }
  }

  #revokeObjectUrls(): void {
    for (const entry of this.#thumbUrlCache.values()) {
      URL.revokeObjectURL(entry.url);
    }
    this.#thumbUrlCache.clear();
  }
}
