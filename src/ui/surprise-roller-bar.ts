import {
  createSurpriseColoringPage,
  isProceduralColoringId,
  PROCEDURAL_THEMES,
  type ProceduralTheme,
  parseProceduralRecipe,
  tierToComplexity,
} from '../content/procedural-coloring';
import type { StudioMode, StudioTier } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import { svgNode } from './desk-toolbar';
import { byId, mkEl } from './dom-svg-helpers';

export interface SurpriseRollerBarOptions {
  getTier: () => StudioTier;
  getActivePageId: () => string | null;
  onRerollPage: (pageId: string) => Promise<void>;
  onTapFeedback: () => void;
}

const THEME_LABELS = new Map<ProceduralTheme, string>(PROCEDURAL_THEMES.map((t) => [t.id, t.label]));

/**
 * Floating zero-shift corner re-roll button inside `.paper-mat` for procedural Magic pages.
 * Appears only before the child starts drawing and vanishes immediately on stroke/commit.
 */
export class SurpriseRollerBar {
  #rerollBtn: HTMLButtonElement;
  #selectedTheme: ProceduralTheme | null = null;
  #anyThemeExplicit = false;
  #lastSyncedPageId: string | null = null;
  #lastRolledPageId: string | null = null;
  #rolling = false;

  #shell: HTMLElement;
  #opts: SurpriseRollerBarOptions;

  constructor(shell: HTMLElement, opts: SurpriseRollerBarOptions) {
    this.#shell = shell;
    this.#opts = opts;
    byId('surprise-roller-bar')?.remove();
    byId('btn-surprise-reroll')?.remove();

    const rerollBtn = mkEl('button');
    rerollBtn.type = 'button';
    rerollBtn.id = 'btn-surprise-reroll';
    rerollBtn.className = 'clay-btn surprise-floating-reroll';
    rerollBtn.dataset.touchRole = 'primary';
    rerollBtn.setAttribute('aria-label', 'Roll New Magic Drawing');
    rerollBtn.hidden = true;

    const icon = svgNode('svg', { viewBox: '0 0 24 24', class: 'btn-svg', 'aria-hidden': 'true' });
    icon.appendChild(svgNode('use', { href: '#icon-refresh' }));
    rerollBtn.appendChild(icon);

    const lbl = mkEl('span', 'cta-label', 'New');
    rerollBtn.appendChild(lbl);

    bindTactileButtonTap(rerollBtn, this.#shell, () => {
      void this.roll(this.#selectedTheme ?? undefined);
    });

    const paperMat = document.querySelector<HTMLElement>('.paper-mat');
    if (paperMat) {
      paperMat.appendChild(rerollBtn);
    }
    this.#rerollBtn = rerollBtn;
  }

  setTheme(theme: ProceduralTheme | null): void {
    this.#selectedTheme = theme;
    this.#anyThemeExplicit = theme === null;
  }

  async roll(theme?: ProceduralTheme): Promise<string> {
    if (this.#rolling) return this.#opts.getActivePageId() ?? '';
    if (theme !== undefined) {
      this.#selectedTheme = theme;
      this.#anyThemeExplicit = false;
    }
    this.#rolling = true;
    this.#rerollBtn.disabled = true;
    this.#rerollBtn.classList.add('is-disabled');
    this.#rerollBtn.setAttribute('aria-busy', 'true');
    const page = createSurpriseColoringPage({
      theme: theme ?? this.#selectedTheme ?? undefined,
      complexity: tierToComplexity(this.#opts.getTier()),
      excludeId: this.#opts.getActivePageId(),
    });
    this.#lastRolledPageId = page.id;
    try {
      this.#opts.onTapFeedback();
      await this.#opts.onRerollPage(page.id);
      return page.id;
    } finally {
      this.#rolling = false;
      this.#rerollBtn.disabled = false;
      this.#rerollBtn.classList.remove('is-disabled');
      this.#rerollBtn.setAttribute('aria-busy', 'false');
    }
  }

  sync(state: { mode: StudioMode; activeColoringPageId: string | null; hasMarks: boolean }): void {
    if (state.activeColoringPageId !== this.#lastSyncedPageId) {
      this.#lastSyncedPageId = state.activeColoringPageId;
      const id = state.activeColoringPageId;
      if (id && isProceduralColoringId(id)) {
        if (id !== this.#lastRolledPageId) {
          const parsed = parseProceduralRecipe(id);
          if (parsed) this.#selectedTheme = this.#anyThemeExplicit ? null : parsed.theme;
          this.#anyThemeExplicit = false;
        }
      } else {
        this.#selectedTheme = null;
        this.#anyThemeExplicit = false;
      }
    }
    const visible =
      state.mode === 'color' && isProceduralColoringId(state.activeColoringPageId) && !state.hasMarks;
    if (this.#rerollBtn.hidden !== !visible) {
      this.#rerollBtn.hidden = !visible;
    }
    const themeLabel = this.#selectedTheme ? THEME_LABELS.get(this.#selectedTheme) : undefined;
    const nextAria = themeLabel ? `Roll New ${themeLabel} Magic Drawing` : 'Roll New Magic Drawing';
    if (this.#rerollBtn.getAttribute('aria-label') !== nextAria) {
      this.#rerollBtn.setAttribute('aria-label', nextAria);
    }
  }
}
