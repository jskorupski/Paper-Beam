import { getSymmetryModesForTier } from '../core/fold-math';
import type { StudioTier, SymmetryMode } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import { captureFocusWithin } from './a11y-focus-helpers';

const SYMMETRY_META: Record<SymmetryMode, { label: string; shortLabel: string; icon: string }> = {
  none: { label: 'Symmetry Off (Normal)', shortLabel: 'Off', icon: '#icon-sym-none' },
  mirror_x: { label: 'Mirror Left and Right', shortLabel: 'Side', icon: '#icon-sym-mirror-x' },
  mirror_y: { label: 'Mirror Top and Bottom', shortLabel: 'Flip', icon: '#icon-sym-mirror-y' },
  quad: { label: '4-Way Mirror', shortLabel: '4-Way', icon: '#icon-sym-quad' },
  radial_6: { label: '6-Way Snowflake Symmetry', shortLabel: '6-Star', icon: '#icon-sym-radial6' },
  radial_8: { label: '8-Way Mandala Symmetry', shortLabel: '8-Star', icon: '#icon-sym-radial8' },
  radial_12: { label: '12-Way Kaleidoscope Symmetry', shortLabel: '12-Gem', icon: '#icon-sym-radial12' },
  pinwheel_6: { label: '6-Blade Spin Symmetry', shortLabel: '6 Spin', icon: '#icon-sym-pinwheel6' },
  pinwheel_8: { label: '8-Blade Spin Symmetry', shortLabel: '8 Spin', icon: '#icon-sym-pinwheel8' },
  spiral: { label: 'Galaxy Spiral Symmetry', shortLabel: 'Spiral', icon: '#icon-sym-spiral' },
};

export const SYMMETRY_BADGE_LABELS: Record<SymmetryMode, string> = {
  none: '',
  mirror_x: '2×',
  mirror_y: '2×',
  quad: '4×',
  radial_6: '6×',
  radial_8: '8×',
  radial_12: '12×',
  pinwheel_6: '6↻',
  pinwheel_8: '8↻',
  spiral: '∞',
};

/** Syncs Mirror modifier highlight, icon, aria state, and active mode badge across triggers. */
export function syncSymmetryModifierButtons(mode: SymmetryMode): void {
  const isOn = mode !== 'none';
  const badgeText = SYMMETRY_BADGE_LABELS[mode];
  const iconHref = isOn ? SYMMETRY_META[mode].icon : '#icon-symmetry';
  const aria = isOn ? `Mirror Symmetry On (${SYMMETRY_META[mode].label})` : 'Mirror Symmetry Off';

  for (const id of ['btn-dock-mirror', 'btn-tablet-mirror']) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    btn.dataset.symmetryActive = isOn ? 'true' : 'false';
    btn.classList.toggle('modifier-active', isOn);
    btn.classList.remove('active');
    btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    btn.setAttribute('aria-label', aria);
    const useEl = btn.querySelector('use');
    if (useEl && useEl.getAttribute('href') !== iconHref) {
      useEl.setAttribute('href', iconHref);
    }
    let badge = btn.querySelector<HTMLElement>('.modifier-badge');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'modifier-badge';
      badge.setAttribute('aria-hidden', 'true');
      btn.appendChild(badge);
    }
    badge.textContent = badgeText;
    badge.hidden = !isOn;
  }
}

/**
 * Renders tier-appropriate Live Symmetry buttons inside `#symmetry-popover`.
 */
export class SymmetryPopover {
  private container: HTMLElement;
  private popoverEl: HTMLElement | null;
  private shell: HTMLElement;
  private onSelect: (mode: SymmetryMode) => void;
  private renderedTier: StudioTier | null = null;
  private renderedMode: SymmetryMode | null = null;

  constructor(shell: HTMLElement, containerId: string, onSelect: (mode: SymmetryMode) => void) {
    const el = document.getElementById(containerId);
    if (!el) throw new Error(`Missing symmetry popover container #${containerId}`);
    this.container = el;
    this.popoverEl =
      (typeof el.closest === 'function' ? el.closest<HTMLElement>('.desk-popover') : null) ??
      document.getElementById('symmetry-popover');
    this.shell = shell;
    this.onSelect = onSelect;
  }

  private isHidden(): boolean {
    const pop = this.popoverEl ?? document.getElementById('symmetry-popover');
    if (pop) return Boolean(pop.hidden);
    return Boolean(this.container.hidden);
  }

  render(tier: StudioTier, activeMode: SymmetryMode, force = false): void {
    if (!force && this.isHidden()) return;
    const hasButtons = (this.container.childElementCount ?? this.container.children?.length ?? 0) > 0;
    if (!force && this.renderedTier === tier && this.renderedMode === activeMode && hasButtons) {
      return;
    }
    if (
      !force &&
      this.renderedTier === tier &&
      hasButtons &&
      typeof this.container.querySelectorAll === 'function'
    ) {
      const buttons = this.container.querySelectorAll<HTMLButtonElement>('[data-symmetry-mode]');
      if (buttons.length > 0) {
        this.renderedMode = activeMode;
        for (const btn of buttons) {
          const active = btn.dataset.symmetryMode === activeMode;
          btn.classList.toggle('active', active);
          btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        }
        return;
      }
    }
    this.renderedTier = tier;
    this.renderedMode = activeMode;
    const restoreFocus = captureFocusWithin(this.container);
    this.container.innerHTML = '';
    for (const mode of getSymmetryModesForTier(tier)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = mode === activeMode;
      const cls =
        mode === 'none'
          ? active
            ? 'clay-btn sym-mode-btn sym-off-btn active'
            : 'clay-btn sym-mode-btn sym-off-btn'
          : active
            ? 'clay-btn sym-mode-btn active'
            : 'clay-btn sym-mode-btn';
      btn.className = cls;
      btn.dataset.touchRole = 'primary';
      btn.dataset.symmetryMode = mode;
      btn.setAttribute('aria-label', SYMMETRY_META[mode].label);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');

      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'btn-svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', SYMMETRY_META[mode].icon);
      svg.appendChild(use);
      const lbl = document.createElement('span');
      lbl.className = 'cta-label';
      lbl.textContent = SYMMETRY_META[mode].shortLabel;
      btn.append(svg, lbl);

      bindTactileButtonTap(btn, this.shell, () => {
        // Clicking an already-active symmetry mode turns symmetry off for quick toggling
        this.onSelect(mode !== 'none' && this.renderedMode === mode ? 'none' : mode);
      });
      this.container.appendChild(btn);
    }
    restoreFocus();
  }
}
