import { getColoringPagesByTheme, STUDIO_THEMES } from '../content/coloring';
import { ARTBOARD_LANDSCAPE } from '../core/constants';
import type { ColoringPageDef, ThemeId } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';

const THEME_ICONS: Record<ThemeId, string> = {
  animals: '#icon-theme-animals',
  fantasy: '#icon-theme-fantasy',
  nature: '#icon-theme-nature',
  space: '#icon-theme-space',
  dinos_ocean: '#icon-theme-dinos',
  everyday: '#icon-theme-everyday',
};

export interface ColoringPickerOptions {
  getActivePageId?: () => string | null;
  getStartedThumbnails?: () => Promise<Map<string, ArrayBuffer>>;
}

/**
 * Zero-text visual 6-Theme Coloring Book Picker (`#coloring-picker-dialog`).
 */
export class ColoringPickerModal {
  private dialog: HTMLDialogElement;
  private tabsContainer: HTMLElement;
  private gridContainer: HTMLElement;
  private shell: HTMLElement;
  private activeTheme: ThemeId = 'animals';
  private onSelectPage: (page: ColoringPageDef | null) => void;
  private onTapFeedback: () => void;
  private options: ColoringPickerOptions;
  private startedThumbs = new Map<string, ArrayBuffer>();
  private objectUrls: string[] = [];

  constructor(
    shell: HTMLElement,
    onSelectPage: (page: ColoringPageDef | null) => void,
    onTapFeedback: () => void,
    options: ColoringPickerOptions = {}
  ) {
    const dlg = document.getElementById('coloring-picker-dialog');
    const tabs = document.getElementById('coloring-theme-tabs');
    const grid = document.getElementById('coloring-pages-grid');
    if (!(dlg instanceof HTMLDialogElement) || !tabs || !grid) {
      throw new Error('Missing coloring picker dialog elements');
    }
    this.dialog = dlg;
    this.tabsContainer = tabs;
    this.gridContainer = grid;
    this.options = options;
    this.shell = shell;
    this.onSelectPage = onSelectPage;
    this.onTapFeedback = onTapFeedback;

    const closeBtn = document.getElementById('btn-close-coloring-picker');
    if (closeBtn instanceof HTMLButtonElement) {
      bindTactileButtonTap(closeBtn, this.shell, () => {
        this.onTapFeedback();
        this.close();
      });
    }

    this.renderThemeTabs();
    this.renderGrid();
  }

  private revokeThumbUrls(): void {
    for (const url of this.objectUrls) {
      URL.revokeObjectURL(url);
    }
    this.objectUrls = [];
  }

  open(): void {
    this.renderThemeTabs();
    this.renderGrid();
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
    if (this.options.getStartedThumbnails) {
      void this.options.getStartedThumbnails().then((thumbs) => {
        this.startedThumbs = thumbs;
        if (this.dialog.open) {
          this.renderGrid();
        }
      });
    }
  }

  close(): void {
    this.revokeThumbUrls();
    if (this.dialog.open) {
      this.dialog.close();
    }
  }

  private renderThemeTabs(): void {
    this.tabsContainer.removeAttribute('role');
    this.tabsContainer.innerHTML = '';
    for (const theme of STUDIO_THEMES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = theme.id === this.activeTheme;
      btn.className = active ? 'clay-btn theme-tab-btn active' : 'clay-btn theme-tab-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.themeId = theme.id;
      btn.setAttribute('aria-label', theme.label);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.style.setProperty('--tab-accent', theme.accentHex);

      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'btn-svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', THEME_ICONS[theme.id]);
      svg.appendChild(use);
      btn.appendChild(svg);

      bindTactileButtonTap(btn, this.shell, () => {
        this.activeTheme = theme.id;
        this.onTapFeedback();
        this.renderThemeTabs();
        this.renderGrid();
      });
      this.tabsContainer.appendChild(btn);
    }
  }

  private renderGrid(): void {
    this.revokeThumbUrls();
    this.gridContainer.innerHTML = '';
    const activePageId = this.options.getActivePageId?.() ?? null;

    const pages = getColoringPagesByTheme(this.activeTheme);
    for (const page of pages) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = page.id === activePageId ? 'coloring-card-btn active' : 'coloring-card-btn';
      card.dataset.touchRole = 'primary';
      card.dataset.pageId = page.id;
      card.setAttribute('aria-label', `Coloring page: ${page.title}`);

      const startedBytes = this.startedThumbs.get(page.id);
      if (startedBytes) {
        const blobUrl = URL.createObjectURL(new Blob([startedBytes], { type: 'image/png' }));
        this.objectUrls.push(blobUrl);
        const img = document.createElement('img');
        img.className = 'coloring-thumb-img';
        img.src = blobUrl;
        img.alt = '';
        card.appendChild(img);
        const startedDot = document.createElement('span');
        startedDot.className = 'coloring-started-dot';
        startedDot.setAttribute('aria-hidden', 'true');
        card.appendChild(startedDot);
      } else {
        const thumbSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        thumbSvg.setAttribute('viewBox', `0 0 ${ARTBOARD_LANDSCAPE.width} ${ARTBOARD_LANDSCAPE.height}`);
        thumbSvg.setAttribute('class', 'coloring-thumb-svg');
        thumbSvg.setAttribute('aria-hidden', 'true');
        thumbSvg.innerHTML = page.svgBody;
        card.appendChild(thumbSvg);
      }

      // Complexity dots (1, 2, or 3 dots — zero reading required)
      const dots = document.createElement('span');
      dots.className = 'complexity-dots';
      dots.setAttribute('aria-hidden', 'true');
      for (let d = 0; d < page.complexity; d++) {
        const dot = document.createElement('span');
        dot.className = 'complexity-dot';
        dots.appendChild(dot);
      }
      card.appendChild(dots);

      bindTactileButtonTap(card, this.shell, () => {
        this.onTapFeedback();
        this.close();
        this.onSelectPage(page);
      });
      this.gridContainer.appendChild(card);
    }
  }
}
