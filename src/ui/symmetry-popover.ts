import { getSymmetryModesForTier } from '../core/fold-math';
import type { StudioTier, SymmetryMode } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';

const SYMMETRY_META: Record<SymmetryMode, { label: string; icon: string; badge?: string }> = {
  none: { label: 'Symmetry Off (Normal)', icon: '#icon-sym-none' },
  mirror_x: { label: 'Mirror Left and Right', icon: '#icon-sym-mirror-x' },
  mirror_y: { label: 'Mirror Top and Bottom', icon: '#icon-sym-mirror-y' },
  quad: { label: '4-Way Mirror', icon: '#icon-sym-quad' },
  radial_6: { label: '6-Way Snowflake Symmetry', icon: '#icon-sym-radial6' },
  radial_8: { label: '8-Way Mandala Symmetry', icon: '#icon-sym-radial8' },
  radial_12: { label: '12-Way Kaleidoscope Symmetry', icon: '#icon-sym-radial12' },
  pinwheel_6: { label: '6× Spin', icon: '#icon-sym-pinwheel', badge: '6' },
  pinwheel_8: { label: '8× Spin', icon: '#icon-sym-pinwheel', badge: '8' },
  spiral: { label: 'Galaxy Spiral Symmetry', icon: '#icon-sym-spiral' },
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
  private shell: HTMLElement;
  private onSelect: (mode: SymmetryMode) => void;

  constructor(shell: HTMLElement, containerId: string, onSelect: (mode: SymmetryMode) => void) {
    const el = document.getElementById(containerId);
    if (!el) throw new Error(`Missing symmetry popover container #${containerId}`);
    this.container = el;
    this.shell = shell;
    this.onSelect = onSelect;
  }

  render(tier: StudioTier, activeMode: SymmetryMode): void {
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
      btn.appendChild(svg);

      if (mode === 'none') {
        const lbl = document.createElement('span');
        lbl.className = 'cta-label';
        lbl.textContent = 'Off';
        btn.appendChild(lbl);
      } else {
        const badgeText = SYMMETRY_META[mode].badge;
        if (badgeText) {
          const badge = document.createElement('span');
          badge.className = 'layer-num-badge sym-mode-badge';
          badge.setAttribute('aria-hidden', 'true');
          badge.textContent = badgeText;
          btn.appendChild(badge);
        }
      }

      bindTactileButtonTap(btn, this.shell, () => {
        // Clicking an already-active symmetry mode turns symmetry off for quick toggling
        this.onSelect(mode !== 'none' && active ? 'none' : mode);
      });
      this.container.appendChild(btn);
    }
  }
}
