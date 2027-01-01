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
import { byId, mkEl, setAttrs } from './dom-svg-helpers';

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

let cachedFlatColoringTemplates: readonly ColoringPageDef[] | null = null;
function getFlatColoringTemplates(): readonly ColoringPageDef[] {
  if (!cachedFlatColoringTemplates) {
    cachedFlatColoringTemplates = buildFlatTemplateOrder();
  }
  return cachedFlatColoringTemplates;
}

function makeSymbolIcon(href: string, className: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  setAttrs(svg, { viewBox: '0 0 48 48', class: className, 'aria-hidden': 'true' });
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
  #dialog: HTMLDialogElement;
  #gridContainer: HTMLElement;
  #shell: HTMLElement;
  #onSelectPage: (page: ColoringPageDef | null) => void;
  #onTapFeedback: () => void;
  #options: ColoringPickerOptions;
  #selectionLocked = false;
  #gridBuilt = false;
  #pageCardById = new Map<string, HTMLButtonElement>();

  constructor(
    shell: HTMLElement,
    onSelectPage: (page: ColoringPageDef | null) => void,
    onTapFeedback: () => void,
    options: ColoringPickerOptions = {}
  ) {
    const dlg = byId('coloring-picker-dialog');
    const grid = byId('coloring-pages-grid');
    if (!(dlg instanceof HTMLDialogElement) || !grid) {
      throw new Error('Missing New Sheet dialog elements');
    }
    this.#dialog = dlg;
    this.#gridContainer = grid;
    this.#options = options;
    this.#shell = shell;
    this.#onSelectPage = onSelectPage;
    this.#onTapFeedback = onTapFeedback;

    const closeBtn = byId('btn-close-coloring-picker');
    if (closeBtn instanceof HTMLButtonElement) {
      bindTactileButtonTap(closeBtn, this.#shell, () => {
        this.#onTapFeedback();
        this.close();
      });
    }
    this.#dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.#onTapFeedback();
      this.close();
    });
  }

  open(): void {
    if (this.#dialog.open || hasOtherOpenDialog(this.#dialog)) return;
    this.#selectionLocked = false;
    if (!this.#gridBuilt || this.#gridContainer.childElementCount === 0) {
      this.#renderGrid();
      this.#gridBuilt = true;
    } else {
      this.#syncActivePageCard();
    }
    this.#gridContainer.scrollTop = 0;
    if (!this.#dialog.open) {
      prepDialogReturn(this.#dialog, ['btn-quick-new-sheet', 'btn-sheets-ribbon']);
      this.#dialog.showModal();
    }
  }

  close(): void {
    if (this.#dialog.open) {
      this.#dialog.close();
    }
  }

  #syncActivePageCard(): void {
    const activePageId = this.#options.getActivePageId?.() ?? null;
    for (const [pageId, card] of this.#pageCardById) {
      const isActive = pageId === activePageId;
      card.classList.toggle('active', isActive);
      if (isActive) card.setAttribute('aria-current', 'true');
      else card.removeAttribute('aria-current');
    }
  }

  #renderChoiceCard(params: {
    choice: string;
    label: string;
    ariaLabel: string;
    iconHref: string;
    extraClass: string;
    magicTheme?: ProceduralTheme | null;
    onPick: () => void;
  }): HTMLButtonElement {
    const card = mkEl('button');
    card.type = 'button';
    card.className = `coloring-card-btn sheet-choice-card ${params.extraClass}`;
    card.dataset.touchRole = 'primary';
    card.dataset.sheetChoice = params.choice;
    if (params.magicTheme) {
      card.dataset.surpriseTheme = params.magicTheme;
    }
    card.setAttribute('aria-label', params.ariaLabel);
    if (params.magicTheme !== undefined) {
      const badge = mkEl('span', 'sheet-magic-badge', undefined, { 'aria-hidden': 'true' });
      badge.appendChild(makeSymbolIcon('#icon-tool-sparkle', 'sheet-magic-badge-svg'));
      card.appendChild(badge);
    }
    card.appendChild(makeSymbolIcon(params.iconHref, 'sheet-choice-icon'));

    const lbl = mkEl('span', 'sheet-choice-label', params.label);
    card.appendChild(lbl);

    bindTactileButtonTap(card, this.#shell, () => {
      if (this.#selectionLocked) return;
      this.#selectionLocked = true;
      this.#onTapFeedback();
      this.close();
      params.onPick();
    });
    return card;
  }

  #renderGrid(): void {
    this.#gridContainer.innerHTML = '';
    this.#pageCardById.clear();
    const activePageId = this.#options.getActivePageId?.() ?? null;

    const shelf = mkEl('div', 'sheet-create-shelf');

    shelf.appendChild(
      this.#renderChoiceCard({
        choice: 'blank',
        label: 'Blank',
        ariaLabel: 'New Blank Paper Sheet',
        iconHref: '#icon-new-sheet',
        extraClass: 'sheet-choice-blank',
        onPick: () => this.#onSelectPage(null),
      })
    );

    const magicGroup = mkEl('section', 'sheet-magic-group', undefined, {
      'aria-label': 'Magic Generated Sheets',
    });

    const magicHead = mkEl('div', 'sheet-magic-header', undefined, { 'aria-hidden': 'true' });
    magicHead.appendChild(makeSymbolIcon('#icon-tool-sparkle', 'sheet-magic-head-svg'));
    const magicTitle = mkEl('span', undefined, 'Magic');
    magicHead.appendChild(magicTitle);
    magicGroup.appendChild(magicHead);

    const magicGrid = mkEl('div', 'sheet-magic-grid');

    magicGrid.appendChild(
      this.#renderChoiceCard({
        choice: 'random',
        label: 'Surprise',
        ariaLabel: 'Surprise Magic Coloring Sheet (Any Theme)',
        iconHref: '#icon-surprise-question',
        extraClass: 'sheet-choice-random sheet-choice-magic',
        magicTheme: null,
        onPick: () => {
          this.#options.onPickSurpriseTheme?.(null);
          const tier = this.#options.getTier?.() ?? 'play';
          const picked = createSurpriseColoringPage({
            complexity: tierToComplexity(tier),
            excludeId: this.#options.getActivePageId?.() ?? null,
          });
          this.#onSelectPage(picked);
        },
      })
    );

    for (const themeMeta of PROCEDURAL_THEMES) {
      magicGrid.appendChild(
        this.#renderChoiceCard({
          choice: `magic-${themeMeta.id}`,
          label: themeMeta.label,
          ariaLabel: `Magic ${themeMeta.label} Generated Coloring Sheet`,
          iconHref: themeMeta.iconHref,
          extraClass: 'sheet-choice-random sheet-choice-magic',
          magicTheme: themeMeta.id,
          onPick: () => {
            this.#options.onPickSurpriseTheme?.(themeMeta.id);
            const tier = this.#options.getTier?.() ?? 'play';
            const picked = createSurpriseColoringPage({
              theme: themeMeta.id,
              complexity: tierToComplexity(tier),
              excludeId: this.#options.getActivePageId?.() ?? null,
            });
            this.#onSelectPage(picked);
          },
        })
      );
    }

    magicGroup.appendChild(magicGrid);
    shelf.appendChild(magicGroup);
    this.#gridContainer.appendChild(shelf);

    const presetsDivider = mkEl('div', 'sheet-presets-divider');
    const presetsLabel = mkEl('span', undefined, 'Coloring Pages');
    presetsDivider.appendChild(presetsLabel);
    this.#gridContainer.appendChild(presetsDivider);

    for (const page of getFlatColoringTemplates()) {
      const card = mkEl('button');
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
      setAttrs(thumbSvg, {
        viewBox: `0 0 ${vb.width} ${vb.height}`,
        class: 'coloring-thumb-svg',
        'aria-hidden': 'true',
      });
      thumbSvg.innerHTML = usePortrait && page.portraitSvgBody ? page.portraitSvgBody : page.svgBody;
      card.appendChild(thumbSvg);

      const dots = mkEl('span', 'complexity-dots', undefined, { 'aria-hidden': 'true' });
      for (let d = 0; d < page.complexity; d++) {
        const dot = mkEl('span', 'complexity-dot');
        dots.appendChild(dot);
      }
      card.appendChild(dots);

      bindTactileButtonTap(card, this.#shell, () => {
        if (this.#selectionLocked) return;
        this.#selectionLocked = true;
        this.#onTapFeedback();
        this.close();
        this.#onSelectPage(page);
      });
      this.#pageCardById.set(page.id, card);
      this.#gridContainer.appendChild(card);
    }
  }
}
