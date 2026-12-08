import {
  createSurpriseColoringPage,
  isProceduralColoringId,
  PROCEDURAL_THEMES,
  type ProceduralTheme,
  tierToComplexity,
} from '../content/procedural-coloring';
import type { StudioMode, StudioTier } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import { svgNode } from './desk-toolbar';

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
  private rerollBtn: HTMLButtonElement;
  private selectedTheme: ProceduralTheme | null = null;
  private rolling = false;

  constructor(
    private shell: HTMLElement,
    private opts: SurpriseRollerBarOptions
  ) {
    document.getElementById('surprise-roller-bar')?.remove();
    document.getElementById('btn-surprise-reroll')?.remove();

    const rerollBtn = document.createElement('button');
    rerollBtn.type = 'button';
    rerollBtn.id = 'btn-surprise-reroll';
    rerollBtn.className = 'clay-btn surprise-floating-reroll';
    rerollBtn.dataset.touchRole = 'primary';
    rerollBtn.setAttribute('aria-label', 'Roll New Magic Drawing');
    rerollBtn.hidden = true;

    const icon = svgNode('svg', { viewBox: '0 0 24 24', class: 'btn-svg', 'aria-hidden': 'true' });
    icon.appendChild(svgNode('use', { href: '#icon-refresh' }));
    rerollBtn.appendChild(icon);

    const lbl = document.createElement('span');
    lbl.className = 'cta-label';
    lbl.textContent = 'New';
    rerollBtn.appendChild(lbl);

    bindTactileButtonTap(rerollBtn, this.shell, () => {
      void this.roll(this.selectedTheme ?? undefined);
    });

    const paperMat = document.querySelector<HTMLElement>('.paper-mat');
    if (paperMat) {
      paperMat.appendChild(rerollBtn);
    }
    this.rerollBtn = rerollBtn;
  }

  setTheme(theme: ProceduralTheme | null): void {
    this.selectedTheme = theme;
  }

  async roll(theme?: ProceduralTheme): Promise<string> {
    if (theme !== undefined) {
      this.selectedTheme = theme;
    }
    const page = createSurpriseColoringPage({
      theme: theme ?? this.selectedTheme ?? undefined,
      complexity: tierToComplexity(this.opts.getTier()),
      excludeId: this.opts.getActivePageId(),
    });
    if (this.rolling) return page.id;
    this.rolling = true;
    try {
      this.opts.onTapFeedback();
      await this.opts.onRerollPage(page.id);
      return page.id;
    } finally {
      this.rolling = false;
    }
  }

  sync(state: { mode: StudioMode; activeColoringPageId: string | null; hasMarks: boolean }): void {
    const visible =
      state.mode === 'color' && isProceduralColoringId(state.activeColoringPageId) && !state.hasMarks;
    if (this.rerollBtn.hidden !== !visible) {
      this.rerollBtn.hidden = !visible;
    }
    const themeLabel = this.selectedTheme ? THEME_LABELS.get(this.selectedTheme) : undefined;
    const nextAria = themeLabel ? `Roll New ${themeLabel} Magic Drawing` : 'Roll New Magic Drawing';
    if (this.rerollBtn.getAttribute('aria-label') !== nextAria) {
      this.rerollBtn.setAttribute('aria-label', nextAria);
    }
  }
}
