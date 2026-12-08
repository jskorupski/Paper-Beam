import { ALL_COLORING_PAGES, getColoringPagesByTheme, STUDIO_THEMES } from '../content/coloring';
import { ARTBOARD_LANDSCAPE } from '../core/constants';
import type { ColoringPageDef } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';

export interface ColoringPickerOptions {
  getActivePageId?: () => string | null;
}

function buildFlatTemplateOrder(): ColoringPageDef[] {
  const buckets = STUDIO_THEMES.map((t) => [...getColoringPagesByTheme(t.id)]);
  const maxLen = Math.max(0, ...buckets.map((b) => b.length));
  const out: ColoringPageDef[] = [];
  for (let i = 0; i < maxLen; i++) {
    for (const bucket of buckets) {
      const page = bucket[i];
      if (page) out.push(page);
    }
  }
  return out;
}

const FLAT_COLORING_TEMPLATES: readonly ColoringPageDef[] = buildFlatTemplateOrder();

function makeSymbolIcon(href: string, className: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 48 48');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', href);
  svg.appendChild(use);
  return svg;
}

/**
 * Unified New Sheet Chooser (`#coloring-picker-dialog`): uniform grid with Blank Paper,
 * Surprise (`?`), and all 36 Coloring Templates in one quick-scroll tray.
 */
export class ColoringPickerModal {
  private dialog: HTMLDialogElement;
  private gridContainer: HTMLElement;
  private shell: HTMLElement;
  private onSelectPage: (page: ColoringPageDef | null) => void;
  private onTapFeedback: () => void;
  private options: ColoringPickerOptions;

  constructor(
    shell: HTMLElement,
    onSelectPage: (page: ColoringPageDef | null) => void,
    onTapFeedback: () => void,
    options: ColoringPickerOptions = {}
  ) {
    const dlg = document.getElementById('coloring-picker-dialog');
    const grid = document.getElementById('coloring-pages-grid');
    if (!(dlg instanceof HTMLDialogElement) || !grid) {
      throw new Error('Missing New Sheet dialog elements');
    }
    this.dialog = dlg;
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
  }

  open(): void {
    this.renderGrid();
    this.gridContainer.scrollTop = 0;
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
  }

  close(): void {
    this.gridContainer.innerHTML = '';
    if (this.dialog.open) {
      this.dialog.close();
    }
  }

  private renderChoiceCard(params: {
    choice: 'blank' | 'random';
    label: string;
    ariaLabel: string;
    iconHref: string;
    extraClass: string;
    onPick: () => void;
  }): HTMLButtonElement {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `coloring-card-btn sheet-choice-card ${params.extraClass}`;
    card.dataset.touchRole = 'primary';
    card.dataset.sheetChoice = params.choice;
    card.setAttribute('aria-label', params.ariaLabel);
    card.appendChild(makeSymbolIcon(params.iconHref, 'sheet-choice-icon'));

    const lbl = document.createElement('span');
    lbl.className = 'sheet-choice-label';
    lbl.textContent = params.label;
    card.appendChild(lbl);

    bindTactileButtonTap(card, this.shell, () => {
      this.onTapFeedback();
      this.close();
      params.onPick();
    });
    return card;
  }

  private renderGrid(): void {
    this.gridContainer.innerHTML = '';
    const activePageId = this.options.getActivePageId?.() ?? null;

    this.gridContainer.appendChild(
      this.renderChoiceCard({
        choice: 'blank',
        label: 'Blank',
        ariaLabel: 'New Blank Paper Sheet',
        iconHref: '#icon-new-sheet',
        extraClass: 'sheet-choice-blank',
        onPick: () => this.onSelectPage(null),
      })
    );

    this.gridContainer.appendChild(
      this.renderChoiceCard({
        choice: 'random',
        label: 'Surprise',
        ariaLabel: 'Surprise Random Coloring Sheet',
        iconHref: '#icon-surprise-question',
        extraClass: 'sheet-choice-random',
        onPick: () => {
          const pool = ALL_COLORING_PAGES.filter((p) => p.id !== activePageId);
          const source = pool.length > 0 ? pool : ALL_COLORING_PAGES;
          const picked = source[Math.floor(Math.random() * source.length)] ?? ALL_COLORING_PAGES[0];
          if (picked) this.onSelectPage(picked);
        },
      })
    );

    for (const page of FLAT_COLORING_TEMPLATES) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = page.id === activePageId ? 'coloring-card-btn active' : 'coloring-card-btn';
      card.dataset.touchRole = 'primary';
      card.dataset.pageId = page.id;
      card.setAttribute('aria-label', `Coloring sheet: ${page.title}`);

      const thumbSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      thumbSvg.setAttribute('viewBox', `0 0 ${ARTBOARD_LANDSCAPE.width} ${ARTBOARD_LANDSCAPE.height}`);
      thumbSvg.setAttribute('class', 'coloring-thumb-svg');
      thumbSvg.setAttribute('aria-hidden', 'true');
      thumbSvg.innerHTML = page.svgBody;
      card.appendChild(thumbSvg);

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
