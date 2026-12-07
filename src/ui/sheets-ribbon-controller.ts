import { PAPER_STOCKS } from '../core/color-palettes';
import type { StoredArtworkMeta } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import type { StudioDatabase } from '../storage/studio-db';
import { isPhoneViewport, syncDeskPopoverTriggers } from './desk-toolbar';

export interface SheetsRibbonCallbacks {
  db: StudioDatabase;
  getActiveArtworkId: () => string;
  flushIfDirty: () => Promise<void>;
  onOpenArtwork: (id: string) => Promise<void>;
  onNewSheet: () => Promise<void>;
  onOpenGallery: () => Promise<void>;
  onTapFeedback: () => void;
  closePopovers: () => void;
}

/**
 * Selects up to `maxItems` non-deleted artworks ordered newest-first, keeping the active saved
 * sheet first ("Now") and the most recent other sheet second ("Last") for 1-tap switching.
 */
export function selectRibbonArtworks(
  artworks: readonly StoredArtworkMeta[],
  activeArtworkId: string,
  maxItems: number
): StoredArtworkMeta[] {
  if (maxItems <= 0) return [];
  const sorted = artworks.filter((a) => !a.deletedAt).sort((a, b) => b.updatedAt - a.updatedAt);
  const activeIdx = sorted.findIndex((a) => a.id === activeArtworkId);
  if (activeIdx <= 0) {
    return sorted.slice(0, maxItems);
  }
  const active = sorted[activeIdx];
  const rest = sorted.filter((_, i) => i !== activeIdx);
  return [active, ...rest.slice(0, Math.max(0, maxItems - 1))];
}

function makeSvgIcon(href: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'btn-svg sheets-ribbon-icon');
  const sym = typeof document !== 'undefined' ? document.querySelector(href) : null;
  const viewBox = sym?.getAttribute('viewBox') ?? '0 0 48 48';
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', href);
  svg.appendChild(use);
  return svg;
}

function makePlaceholderThumb(art: StoredArtworkMeta): SVGSVGElement {
  const paper = PAPER_STOCKS[art.paperId];
  const bgHex = paper ? paper.baseHex : '#FCF9F2';
  const strokeHex = art.paperId === 'starry_midnight' ? '#8CA6DB' : '#CFC3B0';

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 120 90');
  svg.setAttribute('class', 'sheets-ribbon-thumb');
  svg.setAttribute('aria-hidden', 'true');

  const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  rect.setAttribute('x', '2');
  rect.setAttribute('y', '2');
  rect.setAttribute('width', '116');
  rect.setAttribute('height', '86');
  rect.setAttribute('rx', '10');
  rect.setAttribute('fill', bgHex);
  rect.setAttribute('stroke', strokeHex);
  rect.setAttribute('stroke-width', '3');
  svg.appendChild(rect);

  const arc = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  arc.setAttribute('d', 'M24 62 C38 40, 58 68, 78 44 C88 34, 94 40, 100 50');
  arc.setAttribute('fill', 'none');
  arc.setAttribute('stroke', '#E86A33');
  arc.setAttribute('stroke-width', '6');
  arc.setAttribute('stroke-linecap', 'round');
  svg.appendChild(arc);

  return svg;
}

/**
 * Manages the drop-down Peek Sketchbook Ribbon (`#sheets-ribbon-popover`) with `+ New`,
 * live recent sheet thumbnails (ordered "Now" + "Last"), and full Gallery trigger (`#btn-gallery`).
 */
export class SheetsRibbonController {
  private popoverEl: HTMLElement | null;
  private stripEl: HTMLElement | null;
  private objectUrls: string[] = [];
  private refreshSeq = 0;

  constructor(
    private shell: HTMLElement,
    private callbacks: SheetsRibbonCallbacks
  ) {
    this.popoverEl = document.getElementById('sheets-ribbon-popover');
    this.stripEl = document.getElementById('sheets-ribbon-strip');
  }

  isOpen(): boolean {
    return Boolean(this.popoverEl && !this.popoverEl.hidden);
  }

  revokeUrls(): void {
    for (const url of this.objectUrls) {
      URL.revokeObjectURL(url);
    }
    this.objectUrls = [];
  }

  close(): void {
    this.refreshSeq += 1;
    this.revokeUrls();
    if (this.popoverEl && !this.popoverEl.hidden) {
      this.popoverEl.hidden = true;
      syncDeskPopoverTriggers();
    }
  }

  async open(): Promise<void> {
    if (!this.popoverEl || !this.stripEl) return;
    const seq = ++this.refreshSeq;
    await this.callbacks.flushIfDirty();
    if (seq !== this.refreshSeq) return;

    let artworks: StoredArtworkMeta[] = [];
    try {
      artworks = await this.callbacks.db.listArtworks();
    } catch {
      artworks = [];
    }
    if (seq !== this.refreshSeq) return;

    this.renderStrip(artworks);
    this.popoverEl.hidden = false;
    syncDeskPopoverTriggers();
  }

  private renderStrip(artworks: readonly StoredArtworkMeta[]): void {
    if (!this.stripEl) return;
    this.revokeUrls();
    this.stripEl.innerHTML = '';

    const activeId = this.callbacks.getActiveArtworkId();
    const maxRecent = isPhoneViewport() ? 2 : 3;
    const picked = selectRibbonArtworks(artworks, activeId, maxRecent);
    const totalCount = artworks.filter((a) => !a.deletedAt).length;

    const newBtn = document.createElement('button');
    newBtn.type = 'button';
    newBtn.id = 'btn-ribbon-new-sheet';
    newBtn.className = 'clay-btn sheets-ribbon-card sheets-ribbon-new-btn';
    newBtn.dataset.touchRole = 'primary';
    newBtn.setAttribute('aria-label', 'New Fresh Sheet');
    newBtn.setAttribute('role', 'listitem');
    newBtn.appendChild(makeSvgIcon('#icon-new-sheet'));
    const newLbl = document.createElement('span');
    newLbl.className = 'sheets-ribbon-label';
    newLbl.textContent = 'New';
    newBtn.appendChild(newLbl);
    bindTactileButtonTap(newBtn, this.shell, () => {
      this.callbacks.onTapFeedback();
      this.callbacks.closePopovers();
      void this.callbacks.onNewSheet();
    });
    this.stripEl.appendChild(newBtn);

    let seenNonActive = 0;
    for (const art of picked) {
      const isCurrent = art.id === activeId;
      if (!isCurrent) seenNonActive += 1;
      const badgeText = isCurrent ? 'Now' : seenNonActive === 1 ? 'Last' : `#${seenNonActive}`;

      const cardBtn = document.createElement('button');
      cardBtn.type = 'button';
      cardBtn.className = isCurrent
        ? 'clay-btn sheets-ribbon-card is-current'
        : 'clay-btn sheets-ribbon-card';
      cardBtn.dataset.artworkId = art.id;
      cardBtn.dataset.touchRole = 'primary';
      cardBtn.setAttribute('role', 'listitem');
      cardBtn.setAttribute('aria-label', isCurrent ? 'Current Sheet' : `Open ${badgeText} Sheet`);
      if (isCurrent) cardBtn.setAttribute('aria-current', 'page');

      if (art.thumbnailBytes.byteLength > 0) {
        const url = URL.createObjectURL(new Blob([art.thumbnailBytes], { type: 'image/jpeg' }));
        this.objectUrls.push(url);
        const img = document.createElement('img');
        img.className = 'sheets-ribbon-thumb';
        img.src = url;
        img.alt = '';
        cardBtn.appendChild(img);
      } else {
        cardBtn.appendChild(makePlaceholderThumb(art));
      }

      const lbl = document.createElement('span');
      lbl.className = 'sheets-ribbon-label';
      lbl.textContent = badgeText;
      cardBtn.appendChild(lbl);

      bindTactileButtonTap(cardBtn, this.shell, () => {
        this.callbacks.onTapFeedback();
        this.callbacks.closePopovers();
        if (!isCurrent) {
          void this.callbacks.onOpenArtwork(art.id);
        }
      });
      this.stripEl.appendChild(cardBtn);
    }

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.id = 'btn-gallery';
    allBtn.className = 'clay-btn sheets-ribbon-card sheets-ribbon-all-btn';
    allBtn.dataset.touchRole = 'primary';
    allBtn.setAttribute('aria-label', 'Open Gallery');
    allBtn.setAttribute('role', 'listitem');
    allBtn.appendChild(makeSvgIcon('#icon-gallery'));
    const allLbl = document.createElement('span');
    allLbl.className = 'sheets-ribbon-label';
    allLbl.textContent = totalCount > 0 ? `All (${totalCount})` : 'Gallery';
    allBtn.appendChild(allLbl);
    bindTactileButtonTap(allBtn, this.shell, () => {
      this.callbacks.onTapFeedback();
      this.callbacks.closePopovers();
      void this.callbacks.onOpenGallery();
    });
    this.stripEl.appendChild(allBtn);
  }
}
