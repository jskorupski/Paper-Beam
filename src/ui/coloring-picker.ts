import { getColoringPagesByTheme, STUDIO_THEMES } from '../content/coloring';
import {
  createSurpriseColoringPage,
  PROCEDURAL_THEMES,
  type ProceduralTheme,
  tierToComplexity,
} from '../content/procedural-coloring';
import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT } from '../core/constants';
import type { ColoringPageDef, StudioTier } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import { hasOtherOpenDialog, prepDialogReturn } from './a11y-focus-helpers';

export interface ColoringPickerOptions {
  getActivePageId?: () => string | null;
  getTier?: () => StudioTier;
  onPickSurpriseTheme?: (theme: ProceduralTheme | null) => void;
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
  private selectionLocked = false;
  private gridBuilt = false;
  private pageCardById = new Map<string, HTMLButtonElement>();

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
    this.dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.onTapFeedback();
      this.close();
    });
  }

  open(): void {
    if (this.dialog.open || hasOtherOpenDialog(this.dialog)) return;
    this.selectionLocked = false;
    if (!this.gridBuilt || this.gridContainer.childElementCount === 0) {
      this.renderGrid();
      this.gridBuilt = true;
    } else {
      this.syncActivePageCard();
    }
    this.gridContainer.scrollTop = 0;
    if (!this.dialog.open) {
      prepDialogReturn(this.dialog, ['btn-quick-new-sheet', 'btn-sheets-ribbon']);
      this.dialog.showModal();
    }
  }

  close(): void {
    if (this.dialog.open) {
      this.dialog.close();
    }
  }

  private syncActivePageCard(): void {
    const activePageId = this.options.getActivePageId?.() ?? null;
    for (const [pageId, card] of this.pageCardById) {
      const isActive = pageId === activePageId;
      card.classList.toggle('active', isActive);
      if (isActive) card.setAttribute('aria-current', 'true');
      else card.removeAttribute('aria-current');
    }
  }

  private renderChoiceCard(params: {
    choice: string;
    label: string;
    ariaLabel: string;
    iconHref: string;
    extraClass: string;
    magicTheme?: ProceduralTheme | null;
    onPick: () => void;
  }): HTMLButtonElement {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `coloring-card-btn sheet-choice-card ${params.extraClass}`;
    card.dataset.touchRole = 'primary';
    card.dataset.sheetChoice = params.choice;
    if (params.magicTheme) {
      card.dataset.surpriseTheme = params.magicTheme;
    }
    card.setAttribute('aria-label', params.ariaLabel);
    if (params.magicTheme !== undefined) {
      const badge = document.createElement('span');
      badge.className = 'sheet-magic-badge';
      badge.setAttribute('aria-hidden', 'true');
      badge.appendChild(makeSymbolIcon('#icon-tool-sparkle', 'sheet-magic-badge-svg'));
      card.appendChild(badge);
    }
    card.appendChild(makeSymbolIcon(params.iconHref, 'sheet-choice-icon'));

    const lbl = document.createElement('span');
    lbl.className = 'sheet-choice-label';
    lbl.textContent = params.label;
    card.appendChild(lbl);

    bindTactileButtonTap(card, this.shell, () => {
      if (this.selectionLocked) return;
      this.selectionLocked = true;
      this.onTapFeedback();
      this.close();
      params.onPick();
    });
    return card;
  }

  private renderGrid(): void {
    this.gridContainer.innerHTML = '';
    this.pageCardById.clear();
    const activePageId = this.options.getActivePageId?.() ?? null;

    const shelf = document.createElement('div');
    shelf.className = 'sheet-create-shelf';

    shelf.appendChild(
      this.renderChoiceCard({
        choice: 'blank',
        label: 'Blank',
        ariaLabel: 'New Blank Paper Sheet',
        iconHref: '#icon-new-sheet',
        extraClass: 'sheet-choice-blank',
        onPick: () => this.onSelectPage(null),
      })
    );

    const magicGroup = document.createElement('section');
    magicGroup.className = 'sheet-magic-group';
    magicGroup.setAttribute('aria-label', 'Magic Generated Sheets');

    const magicHead = document.createElement('div');
    magicHead.className = 'sheet-magic-header';
    magicHead.setAttribute('aria-hidden', 'true');
    magicHead.appendChild(makeSymbolIcon('#icon-tool-sparkle', 'sheet-magic-head-svg'));
    const magicTitle = document.createElement('span');
    magicTitle.textContent = 'Magic';
    magicHead.appendChild(magicTitle);
    magicGroup.appendChild(magicHead);

    const magicGrid = document.createElement('div');
    magicGrid.className = 'sheet-magic-grid';

    magicGrid.appendChild(
      this.renderChoiceCard({
        choice: 'random',
        label: 'Surprise',
        ariaLabel: 'Surprise Magic Coloring Sheet (Any Theme)',
        iconHref: '#icon-surprise-question',
        extraClass: 'sheet-choice-random sheet-choice-magic',
        magicTheme: null,
        onPick: () => {
          this.options.onPickSurpriseTheme?.(null);
          const tier = this.options.getTier?.() ?? 'play';
          const picked = createSurpriseColoringPage({
            complexity: tierToComplexity(tier),
            excludeId: this.options.getActivePageId?.() ?? null,
          });
          this.onSelectPage(picked);
        },
      })
    );

    for (const themeMeta of PROCEDURAL_THEMES) {
      magicGrid.appendChild(
        this.renderChoiceCard({
          choice: `magic-${themeMeta.id}`,
          label: themeMeta.label,
          ariaLabel: `Magic ${themeMeta.label} Generated Coloring Sheet`,
          iconHref: themeMeta.iconHref,
          extraClass: 'sheet-choice-random sheet-choice-magic',
          magicTheme: themeMeta.id,
          onPick: () => {
            this.options.onPickSurpriseTheme?.(themeMeta.id);
            const tier = this.options.getTier?.() ?? 'play';
            const picked = createSurpriseColoringPage({
              theme: themeMeta.id,
              complexity: tierToComplexity(tier),
              excludeId: this.options.getActivePageId?.() ?? null,
            });
            this.onSelectPage(picked);
          },
        })
      );
    }

    magicGroup.appendChild(magicGrid);
    shelf.appendChild(magicGroup);
    this.gridContainer.appendChild(shelf);

    const presetsDivider = document.createElement('div');
    presetsDivider.className = 'sheet-presets-divider';
    const presetsLabel = document.createElement('span');
    presetsLabel.textContent = 'Coloring Pages';
    presetsDivider.appendChild(presetsLabel);
    this.gridContainer.appendChild(presetsDivider);

    for (const page of FLAT_COLORING_TEMPLATES) {
      const card = document.createElement('button');
      card.type = 'button';
      const isActive = page.id === activePageId;
      card.className = isActive ? 'coloring-card-btn active' : 'coloring-card-btn';
      card.dataset.touchRole = 'primary';
      card.dataset.pageId = page.id;
      card.setAttribute('aria-label', `Coloring sheet: ${page.title}`);
      if (isActive) card.setAttribute('aria-current', 'true');

      const isPortraitVp = typeof window !== 'undefined' && window.innerHeight > window.innerWidth;
      const usePortrait = isPortraitVp && Boolean(page.portraitSvgBody);
      const vb = usePortrait ? ARTBOARD_PORTRAIT : ARTBOARD_LANDSCAPE;
      const thumbSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      thumbSvg.setAttribute('viewBox', `0 0 ${vb.width} ${vb.height}`);
      thumbSvg.setAttribute('class', 'coloring-thumb-svg');
      thumbSvg.setAttribute('aria-hidden', 'true');
      thumbSvg.innerHTML = usePortrait && page.portraitSvgBody ? page.portraitSvgBody : page.svgBody;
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
        if (this.selectionLocked) return;
        this.selectionLocked = true;
        this.onTapFeedback();
        this.close();
        this.onSelectPage(page);
      });
      this.pageCardById.set(page.id, card);
      this.gridContainer.appendChild(card);
    }
  }
}
