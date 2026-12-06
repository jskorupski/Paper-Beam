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

  constructor(
    shell: HTMLElement,
    onSelectPage: (page: ColoringPageDef | null) => void,
    onTapFeedback: () => void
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

  open(): void {
    this.renderThemeTabs();
    this.renderGrid();
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
  }

  close(): void {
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
    this.gridContainer.innerHTML = '';

    // First card: Blank Fresh Paper
    const blankBtn = document.createElement('button');
    blankBtn.type = 'button';
    blankBtn.className = 'coloring-card-btn blank-card';
    blankBtn.dataset.touchRole = 'primary';
    blankBtn.setAttribute('aria-label', 'Blank Paper Sheet');
    const blankSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    blankSvg.setAttribute('viewBox', '0 0 48 48');
    blankSvg.setAttribute('class', 'blank-card-svg');
    blankSvg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#icon-new-sheet');
    blankSvg.appendChild(use);
    blankBtn.appendChild(blankSvg);
    bindTactileButtonTap(blankBtn, this.shell, () => {
      this.onTapFeedback();
      this.close();
      this.onSelectPage(null);
    });
    this.gridContainer.appendChild(blankBtn);

    const pages = getColoringPagesByTheme(this.activeTheme);
    for (const page of pages) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'coloring-card-btn';
      card.dataset.touchRole = 'primary';
      card.dataset.pageId = page.id;
      card.setAttribute('aria-label', `Coloring page: ${page.title}`);

      const thumbSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      thumbSvg.setAttribute('viewBox', `0 0 ${ARTBOARD_LANDSCAPE.width} ${ARTBOARD_LANDSCAPE.height}`);
      thumbSvg.setAttribute('class', 'coloring-thumb-svg');
      thumbSvg.setAttribute('aria-hidden', 'true');
      thumbSvg.innerHTML = page.svgBody;
      card.appendChild(thumbSvg);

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
