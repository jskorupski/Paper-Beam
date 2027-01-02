import {
  DEFAULT_SPIRAL_MODE,
  getSymmetryModesForTier,
  isSpiralSymmetryMode,
  SPIRAL_SUB_MODES,
  type SpiralSymmetryMode,
} from '../core/fold-math';
import type { StudioTier, SymmetryMode } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import { captureFocusWithin } from './a11y-focus-helpers';
import { byId, mkEl, setAttrs } from './dom-svg-helpers';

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
  spiral: { label: 'Clockwise Spiral Symmetry', shortLabel: 'Spin ↻', icon: '#icon-sym-spiral-cw' },
  spiral_vortex: {
    label: 'Nautilus Vortex Spiral Symmetry',
    shortLabel: 'Vortex',
    icon: '#icon-sym-spiral-vortex',
  },
  spiral_ccw: {
    label: 'Counter-Clockwise Spiral Symmetry',
    shortLabel: 'Spin ↺',
    icon: '#icon-sym-spiral-ccw',
  },
  spiral_double: {
    label: 'Double Counter-Spin Spiral Symmetry',
    shortLabel: 'Double',
    icon: '#icon-sym-spiral-double',
  },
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
  spiral: '∞↻',
  spiral_vortex: '∞',
  spiral_ccw: '∞↺',
  spiral_double: '∞⇄',
};

/** Syncs Mirror modifier highlight, icon, aria state, and active mode badge across triggers. */
export function syncSymmetryModifierButtons(mode: SymmetryMode): void {
  const isOn = mode !== 'none';
  const badgeText = SYMMETRY_BADGE_LABELS[mode];
  const iconHref = isOn ? SYMMETRY_META[mode].icon : '#icon-symmetry';
  const aria = isOn ? `Mirror Symmetry On (${SYMMETRY_META[mode].label})` : 'Mirror Symmetry Off';

  for (const id of ['btn-dock-mirror', 'btn-tablet-mirror']) {
    const btn = byId(id);
    if (!btn) continue;
    btn.dataset.symmetryActive = isOn ? 'true' : 'false';
    btn.classList.toggle('modifier-active', isOn);
    btn.classList.remove('active');
    setAttrs(btn, { 'aria-pressed': isOn ? 'true' : 'false', 'aria-label': aria });
    const useEl = btn.querySelector('use');
    if (useEl && useEl.getAttribute('href') !== iconHref) {
      useEl.setAttribute('href', iconHref);
    }
    let badge = btn.querySelector<HTMLElement>('.modifier-badge');
    if (!badge) {
      badge = mkEl('span');
      badge.className = 'modifier-badge';
      badge.setAttribute('aria-hidden', 'true');
      btn.appendChild(badge);
    }
    badge.textContent = badgeText;
    badge.hidden = !isOn;
  }
}

export type SymmetrySelectOptions = { keepOpen?: boolean };

/**
 * Renders tier-appropriate Live Symmetry buttons inside `#symmetry-popover`, plus the
 * contextual `#spiral-sub-toggle` style bar when a Studio spiral mode is active.
 */
export class SymmetryPopover {
  #container: HTMLElement;
  #popoverEl: HTMLElement | null;
  #shell: HTMLElement;
  #onSelect: (mode: SymmetryMode, opts?: SymmetrySelectOptions) => void;
  #renderedTier: StudioTier | null = null;
  #renderedMode: SymmetryMode | null = null;
  #lastSpiralMode: SpiralSymmetryMode = DEFAULT_SPIRAL_MODE;

  constructor(
    shell: HTMLElement,
    containerId: string,
    onSelect: (mode: SymmetryMode, opts?: SymmetrySelectOptions) => void
  ) {
    const el = byId(containerId);
    if (!el) throw new Error(`Missing symmetry popover container #${containerId}`);
    this.#container = el;
    this.#popoverEl =
      (typeof el.closest === 'function' ? el.closest<HTMLElement>('.desk-popover') : null) ??
      byId('symmetry-popover');
    this.#shell = shell;
    this.#onSelect = onSelect;
  }

  #isHidden(): boolean {
    const pop = this.#popoverEl ?? byId('symmetry-popover');
    if (pop) return Boolean(pop.hidden);
    return Boolean(this.#container.hidden);
  }

  #createSymSvg(href: string): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    setAttrs(svg, { class: 'btn-svg', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', href);
    svg.appendChild(use);
    return svg;
  }

  #syncSpiralSubBar(tier: StudioTier, activeMode: SymmetryMode): void {
    const subBar = byId('spiral-sub-toggle');
    if (!subBar) return;
    const show = tier === 'studio' && isSpiralSymmetryMode(activeMode);
    subBar.hidden = !show;
    if (!show) return;

    const hasSubButtons = (subBar.childElementCount ?? subBar.children?.length ?? 0) > 0;
    if (!hasSubButtons) {
      for (const subMode of SPIRAL_SUB_MODES) {
        const chip = mkEl('button');
        chip.type = 'button';
        chip.className = 'clay-btn sym-sub-btn';
        chip.dataset.touchRole = 'primary';
        chip.dataset.spiralMode = subMode;
        setAttrs(chip, {
          'aria-label': SYMMETRY_META[subMode].label,
          'aria-pressed': subMode === activeMode ? 'true' : 'false',
        });
        chip.append(
          this.#createSymSvg(SYMMETRY_META[subMode].icon),
          mkEl('span', 'cta-label', SYMMETRY_META[subMode].shortLabel)
        );
        bindTactileButtonTap(chip, this.#shell, () => {
          this.#lastSpiralMode = subMode;
          this.#onSelect(subMode, { keepOpen: false });
        });
        subBar.appendChild(chip);
      }
    }

    if (typeof subBar.querySelectorAll === 'function') {
      for (const chip of subBar.querySelectorAll<HTMLButtonElement>('[data-spiral-mode]')) {
        const active = chip.dataset.spiralMode === activeMode;
        chip.classList.toggle('active', active);
        chip.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
    }
  }

  render(tier: StudioTier, activeMode: SymmetryMode, force = false): void {
    if (isSpiralSymmetryMode(activeMode)) {
      this.#lastSpiralMode = activeMode;
    }
    if (!force && this.#isHidden()) return;
    const hasButtons = (this.#container.childElementCount ?? this.#container.children?.length ?? 0) > 0;
    if (!force && this.#renderedTier === tier && this.#renderedMode === activeMode && hasButtons) {
      this.#syncSpiralSubBar(tier, activeMode);
      return;
    }
    const spiralTileIcon = SYMMETRY_META[this.#lastSpiralMode].icon;
    if (
      !force &&
      this.#renderedTier === tier &&
      hasButtons &&
      typeof this.#container.querySelectorAll === 'function'
    ) {
      const buttons = this.#container.querySelectorAll<HTMLButtonElement>('[data-symmetry-mode]');
      if (buttons.length > 0) {
        this.#renderedMode = activeMode;
        for (const btn of buttons) {
          const modeAttr = btn.dataset.symmetryMode;
          const active = modeAttr === 'spiral' ? isSpiralSymmetryMode(activeMode) : modeAttr === activeMode;
          btn.classList.toggle('active', active);
          btn.setAttribute('aria-pressed', active ? 'true' : 'false');
          if (modeAttr === 'spiral') {
            const useEl = btn.querySelector('use');
            if (useEl && useEl.getAttribute('href') !== spiralTileIcon) {
              useEl.setAttribute('href', spiralTileIcon);
            }
          }
        }
        this.#syncSpiralSubBar(tier, activeMode);
        return;
      }
    }
    this.#renderedTier = tier;
    this.#renderedMode = activeMode;
    const restoreFocus = captureFocusWithin(this.#container);
    this.#container.innerHTML = '';
    for (const mode of getSymmetryModesForTier(tier)) {
      const btn = mkEl('button');
      btn.type = 'button';
      const isSpiralTile = mode === 'spiral';
      const active = isSpiralTile ? isSpiralSymmetryMode(activeMode) : mode === activeMode;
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
      const label = isSpiralTile ? 'Spiral Symmetry Styles' : SYMMETRY_META[mode].label;
      const shortLabel = isSpiralTile ? 'Spiral' : SYMMETRY_META[mode].shortLabel;
      const iconHref = isSpiralTile ? spiralTileIcon : SYMMETRY_META[mode].icon;
      setAttrs(btn, { 'aria-label': label, 'aria-pressed': active ? 'true' : 'false' });

      btn.append(this.#createSymSvg(iconHref), mkEl('span', 'cta-label', shortLabel));

      bindTactileButtonTap(btn, this.#shell, () => {
        if (isSpiralTile) {
          if (this.#renderedMode && isSpiralSymmetryMode(this.#renderedMode)) {
            this.#onSelect('none', { keepOpen: false });
          } else {
            this.#onSelect(this.#lastSpiralMode, { keepOpen: true });
          }
          return;
        }
        // Clicking an already-active symmetry mode turns symmetry off for quick toggling
        this.#onSelect(mode !== 'none' && this.#renderedMode === mode ? 'none' : mode, { keepOpen: false });
      });
      this.#container.appendChild(btn);
    }
    this.#syncSpiralSubBar(tier, activeMode);
    restoreFocus();
  }
}
