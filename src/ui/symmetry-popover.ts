import { getSymmetryModesForTier } from '../core/fold-math';
import type { StudioTier, SymmetryMode } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';

const SYMMETRY_META: Record<SymmetryMode, { label: string; icon: string; badge?: string }> = {
  none: { label: 'Symmetry Off', icon: '#icon-sym-none' },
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
      btn.className = active ? 'clay-btn sym-mode-btn active' : 'clay-btn sym-mode-btn';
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

      const badgeText = SYMMETRY_META[mode].badge;
      if (badgeText) {
        const badge = document.createElement('span');
        badge.className = 'layer-num-badge sym-mode-badge';
        badge.setAttribute('aria-hidden', 'true');
        badge.textContent = badgeText;
        btn.appendChild(badge);
      }

      bindTactileButtonTap(btn, this.shell, () => {
        this.onSelect(mode);
      });
      this.container.appendChild(btn);
    }
  }
}
