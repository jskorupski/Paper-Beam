import { resolveEffectiveToolEdge, resolveEffectiveToolOpacity } from '../core/brush-math';
import { TIER_SWITCH_HOLD_MS } from '../core/constants';
import type { BrushEdgeMode, LayerBlendMode, PaperId, StudioPreferences, StudioTier } from '../core/types';
import { bindTimedHoldPointer } from '../input/hold-ring';
import { bindTactileButtonTap } from '../input/tactile-tap';
import { resolveActiveLayerForTier, resolveEffectiveLayerCountForTier } from '../render/command-runner';
import {
  captureFocusWithin,
  focusFirstInContainer,
  hasOtherOpenDialog,
  rememberDialogReturnFocus,
  resolveVisibleReturnTrigger,
} from './a11y-focus-helpers';
import { hexToHsv, type PaletteTabId, syncDeskPopoverTriggers } from './desk-toolbar';
import { createSvgUse, setElementHidden } from './dom-svg-helpers';
import { renderLayersPopoverView } from './layers-popover-view';
import { renderStudioColorMixer } from './studio-color-mixer';
import { renderTierBrushControlsView } from './tier-brush-controls-view';

export const TIER_HOLD_MS = TIER_SWITCH_HOLD_MS;

export interface TierControllerCallbacks {
  getPrefs(): StudioPreferences;
  getPaletteTab?: () => PaletteTabId;
  hasActivePattern?: () => boolean;
  onSwitchTier(tier: StudioTier): void;
  onSelectBrushSizePx(px: number): void;
  onSelectOpacity(alpha: number): void;
  onSelectBrushEdge?(edge: BrushEdgeMode): void;
  onSelectColorHex(hex: string, continuous?: boolean): void;
  onSaveCustomSwatch(hex: string): void;
  getLayersInfo(): {
    count: number;
    activeIndex: number;
    visibility: boolean[];
    hasPixels?: readonly boolean[];
    opacities?: readonly number[];
    blendModes?: readonly LayerBlendMode[];
    canvases?: readonly HTMLCanvasElement[];
    paperId?: PaperId;
    hasColoringLineArt?: boolean;
    lineArtVisible?: boolean;
  };
  onSelectLayer(index: number): void;
  onToggleLayerVisibility(index: number): void;
  onSetLayerStyle?: (index: number, style: { opacity?: number; blendMode?: LayerBlendMode }) => void;
  onToggleLineArtVisibility?: () => void;
  onReorderLayer(from: number, to: number): void;
  closePopovers(): void;
  closeFloatingDrawers?: () => void;
  onLayersChanged?: () => void;
  onTapFeedback(): void;
  onLockedTierBump(): void;
}

/**
 * Computes a safe, non-destructive active layer index when switching Studio Tiers.
 * Matches `resolveActiveLayerForTier` across Play, Create, and Studio tiers.
 */
export function getSafeDowngradedLayerIndex(
  layerCount: number,
  visibility: readonly boolean[],
  targetTier: StudioTier,
  layerHasPixels?: readonly boolean[]
): number {
  if (layerCount <= 0) return 0;
  const maxAllowed =
    targetTier === 'play'
      ? layerCount
      : resolveEffectiveLayerCountForTier(targetTier, layerCount, layerHasPixels);
  return resolveActiveLayerForTier(targetTier, layerCount, [...visibility], maxAllowed - 1, layerHasPixels);
}

const TIER_CARD_SPECS: ReadonlyArray<{
  tier: StudioTier;
  pips: number;
  ageText: string;
  ariaLabel: string;
  icons: readonly string[];
}> = [
  {
    tier: 'play',
    pips: 1,
    ageText: '5\u20136',
    ariaLabel: 'Play Studio Level (Ages 5 to 6)',
    icons: ['#icon-tool-crayon', '#icon-tool-spray', '#icon-symmetry'],
  },
  {
    tier: 'create',
    pips: 2,
    ageText: '6\u20137',
    ariaLabel: 'Create Studio Level (Ages 6 to 7)',
    icons: ['#icon-tool-pattern-brush', '#icon-mode-pattern', '#icon-layers'],
  },
  {
    tier: 'studio',
    pips: 3,
    ageText: '8\u20139',
    ariaLabel: 'Studio Level (Ages 8 to 9)',
    icons: ['#icon-tool-fineliner', '#icon-tool-smudge', '#icon-drawing-to-coloring'],
  },
];

const TIER_NAMES: Record<StudioTier, string> = {
  play: 'Play',
  create: 'Create',
  studio: 'Studio',
};

const TIER_ICON_IDS: Record<StudioTier, string> = {
  play: '#icon-tier-play',
  create: '#icon-tier-create',
  studio: '#icon-tier-studio',
};

/**
 * Manages the 0.8s Hold-to-Open Studio Tier Switcher (`#btn-tier`, `#tier-dialog`),
 * tier-scaled brush controls (`#tier-brush-controls`), Studio color mixer (`#tier-color-controls`),
 * and Create/Studio Paint Layers (`#layers-popover`).
 */
export class TierController {
  private shell: HTMLElement;
  private callbacks: TierControllerCallbacks;
  private tierBtn: HTMLButtonElement | null;
  private dialog: HTMLDialogElement | null;
  private dialogCard: HTMLElement | null;
  private brushControlsEl: HTMLElement | null;
  private colorControlsEl: HTMLElement | null;
  private layersBtn: HTMLButtonElement | null;
  private layersPopoverEl: HTMLElement | null;
  private tierLiveEl: HTMLElement | null = null;
  private holdHintEl: HTMLElement | null = null;

  private cancelPointerHold: (() => void) | null = null;
  private lockBumpTimer = 0;
  private holdHintTimer = 0;
  private announceRaf = 0;
  private activeHue: number;
  private lastBrushControlsKey = '';

  constructor(shell: HTMLElement, callbacks: TierControllerCallbacks) {
    this.shell = shell;
    this.callbacks = callbacks;

    const btnTier = document.getElementById('btn-tier');
    const dlg = document.getElementById('tier-dialog');
    const card = document.getElementById('tier-dialog-card');
    const brushControls = document.getElementById('tier-brush-controls');
    const colorControls = document.getElementById('tier-color-controls');
    const btnLayers = document.getElementById('btn-layers');
    const layersPop = document.getElementById('layers-popover');

    this.tierBtn = btnTier instanceof HTMLButtonElement ? btnTier : null;
    this.dialog = dlg instanceof HTMLDialogElement ? dlg : null;
    this.dialogCard = card;
    this.brushControlsEl = brushControls;
    this.colorControlsEl = colorControls;
    this.layersBtn = btnLayers instanceof HTMLButtonElement ? btnLayers : null;
    this.layersPopoverEl = layersPop;
    this.holdHintEl = document.getElementById('tier-hold-hint');

    this.activeHue = hexToHsv(this.callbacks.getPrefs().activeColor).h;
    this.ensureLiveRegion();
    this.bindHoldTrigger();
    this.bindLayersButton();
    this.sync();
  }

  private ensureLiveRegion(): void {
    const existing = document.getElementById('tier-hold-live');
    if (existing) {
      this.tierLiveEl = existing;
      return;
    }
    const span = document.createElement('span');
    span.id = 'tier-hold-live';
    span.className = 'sr-svg-sprite';
    span.setAttribute('aria-live', 'polite');
    this.shell.appendChild(span);
    this.tierLiveEl = span;
  }

  private announceCue(msg: string): void {
    const live = this.tierLiveEl;
    if (!live) return;
    if (this.announceRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.announceRaf);
      this.announceRaf = 0;
    }
    live.textContent = '';
    if (typeof requestAnimationFrame === 'function') {
      this.announceRaf = requestAnimationFrame(() => {
        this.announceRaf = 0;
        live.textContent = msg;
      });
    } else {
      live.textContent = msg;
    }
  }

  private showHoldHint(text: string, locked: boolean): void {
    const el = this.holdHintEl ?? document.getElementById('tier-hold-hint');
    if (!el) return;
    this.holdHintEl = el;
    el.textContent = text;
    el.dataset.locked = locked ? 'true' : 'false';
    setElementHidden(el, false);
    window.clearTimeout(this.holdHintTimer);
    this.holdHintTimer = window.setTimeout(() => {
      setElementHidden(el, true);
    }, 1400);
  }

  private hideHoldHint(): void {
    window.clearTimeout(this.holdHintTimer);
    const el = this.holdHintEl ?? document.getElementById('tier-hold-hint');
    if (el) setElementHidden(el, true);
  }

  private pulseLockedBump(): void {
    if (!this.tierBtn) return;
    this.tierBtn.classList.remove('tier-locked-bump');
    void this.tierBtn.offsetWidth;
    this.tierBtn.classList.add('tier-locked-bump');
    window.clearTimeout(this.lockBumpTimer);
    this.lockBumpTimer = window.setTimeout(() => {
      this.tierBtn?.classList.remove('tier-locked-bump');
    }, 360);
  }

  private bindHoldTrigger(): void {
    const btn = this.tierBtn;
    if (!btn) return;

    let ring = btn.querySelector('.tier-hold-ring');
    if (!ring) {
      ring = document.createElement('span');
      ring.className = 'hold-border-ring tier-hold-ring';
      ring.setAttribute('aria-hidden', 'true');
      btn.appendChild(ring);
    } else {
      ring.className = 'hold-border-ring tier-hold-ring';
    }

    this.cancelPointerHold = bindTimedHoldPointer({
      button: btn,
      shell: this.shell,
      durationMs: TIER_HOLD_MS,
      canStart: () => {
        if (!this.callbacks.getPrefs().tierLocked) return true;
        this.pulseLockedBump();
        this.showHoldHint('Locked', true);
        this.announceCue('Studio level locked in Parent Area');
        this.callbacks.onLockedTierBump();
        return false;
      },
      onStart: () => this.hideHoldHint(),
      onComplete: () => {
        this.hideHoldHint();
        this.open();
        this.callbacks.onTapFeedback();
      },
      onShortRelease: () => {
        this.pulseLockedBump();
        this.showHoldHint('Hold!', false);
        this.announceCue('Hold to switch Studio level');
        this.callbacks.onTapFeedback();
      },
    });

    btn.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      if (this.shell.dataset.strokeActive === 'true') return;
      if (this.callbacks.getPrefs().tierLocked) {
        this.pulseLockedBump();
        this.showHoldHint('Locked', true);
        this.announceCue('Studio level locked in Parent Area');
        this.callbacks.onLockedTierBump();
        return;
      }
      this.hideHoldHint();
      this.open();
      this.callbacks.onTapFeedback();
    });
  }

  private bindLayersButton(): void {
    if (!this.layersBtn || !this.layersPopoverEl) return;
    bindTactileButtonTap(this.layersBtn, this.shell, () => {
      if (!this.layersPopoverEl) return;
      const wasHidden = this.layersPopoverEl.hidden;
      this.callbacks.closeFloatingDrawers?.();
      this.callbacks.closePopovers();
      if (wasHidden) {
        setElementHidden(this.layersPopoverEl, false);
        this.renderLayersPopover();
        focusFirstInContainer(this.layersPopoverEl);
      }
      syncDeskPopoverTriggers();
      this.callbacks.onTapFeedback();
    });
  }

  private notifyLocked(): void {
    this.pulseLockedBump();
    this.showHoldHint('Locked', true);
    this.announceCue('Studio level locked in Parent Area');
    this.callbacks.onLockedTierBump();
  }

  open(): void {
    this.cancelPointerHold?.();
    if (this.dialog?.open || hasOtherOpenDialog(this.dialog)) return;
    const prefs = this.callbacks.getPrefs();
    if (prefs.tierLocked) {
      this.notifyLocked();
      return;
    }
    const returnTrigger = resolveVisibleReturnTrigger(this.tierBtn, ['btn-desk-menu']);
    this.callbacks.closeFloatingDrawers?.();
    this.callbacks.closePopovers();
    this.renderDialogCards(prefs.tier);
    if (this.dialog && !this.dialog.open) {
      rememberDialogReturnFocus(this.dialog, returnTrigger);
      this.dialog.showModal();
    }
  }

  close(): void {
    if (this.dialog?.open) {
      this.dialog.close();
    }
  }

  sync(paletteTab = this.callbacks.getPaletteTab?.() ?? 'brights'): void {
    const prefs = this.callbacks.getPrefs();
    this.activeHue = hexToHsv(prefs.activeColor).h;
    this.syncTierButton(prefs);
    this.renderBrushControls(prefs);
    this.renderColorControls(prefs, paletteTab);
    this.renderLayersPopover();
  }

  private syncTierButton(prefs: StudioPreferences): void {
    const activeCount = prefs.tier === 'play' ? 1 : prefs.tier === 'create' ? 2 : 3;
    const tierName = TIER_NAMES[prefs.tier];

    if (this.tierBtn) {
      this.tierBtn.setAttribute(
        'aria-label',
        `Studio Tier: ${tierName}${prefs.tierLocked ? ' (Locked)' : ''}`
      );
      this.tierBtn.dataset.locked = prefs.tierLocked ? 'true' : 'false';
      this.tierBtn.classList.toggle('is-locked', prefs.tierLocked);
      const labelEl = document.getElementById('tier-label');
      if (labelEl) labelEl.textContent = tierName;
      const iconUse = document.querySelector('#tier-btn-icon > use');
      if (iconUse) iconUse.setAttribute('href', TIER_ICON_IDS[prefs.tier]);
      this.tierBtn.querySelectorAll('.tier-pip').forEach((pip, idx) => {
        pip.classList.toggle('active', idx < activeCount);
      });
    }

    const deskMenuBtn = document.getElementById('btn-desk-menu');
    if (deskMenuBtn) {
      deskMenuBtn.setAttribute(
        'aria-label',
        `Studio Desk Menu (${tierName}${prefs.tierLocked ? ', Locked' : ''})`
      );
      deskMenuBtn.dataset.locked = prefs.tierLocked ? 'true' : 'false';
      deskMenuBtn.classList.toggle('is-locked', prefs.tierLocked);
      const deskIconUse = document.querySelector('#desk-menu-tier-icon > use');
      if (deskIconUse) deskIconUse.setAttribute('href', TIER_ICON_IDS[prefs.tier]);
      const deskLabelEl = document.getElementById('desk-menu-tier-label');
      if (deskLabelEl) deskLabelEl.textContent = tierName;
      deskMenuBtn.querySelectorAll('.tier-pip').forEach((pip, idx) => {
        pip.classList.toggle('active', idx < activeCount);
      });
    }
  }

  private renderDialogCards(activeTier: StudioTier): void {
    const card = this.dialogCard;
    if (!card) return;
    card.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'picker-header tier-picker-header';

    const badge = document.createElement('div');
    badge.className = 'tier-header-pips';
    badge.setAttribute('aria-hidden', 'true');
    const activeCount = activeTier === 'play' ? 1 : activeTier === 'create' ? 2 : 3;
    for (let i = 0; i < 3; i++) {
      const pip = document.createElement('span');
      pip.className = i < activeCount ? 'tier-pip active' : 'tier-pip';
      badge.appendChild(pip);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'clay-btn modal-close-btn';
    closeBtn.dataset.touchRole = 'primary';
    closeBtn.setAttribute('aria-label', 'Close Studio Level Picker');
    closeBtn.appendChild(createSvgUse('#icon-close'));
    bindTactileButtonTap(closeBtn, this.shell, () => {
      this.close();
      this.callbacks.onTapFeedback();
    });

    header.append(badge, closeBtn);
    card.appendChild(header);

    const grid = document.createElement('div');
    grid.className = 'tier-cards-grid';

    for (const spec of TIER_CARD_SPECS) {
      const isSelected = spec.tier === activeTier;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = isSelected ? 'tier-card active' : 'tier-card';
      btn.dataset.tierOption = spec.tier;
      btn.dataset.touchRole = 'primary';
      btn.setAttribute('aria-label', spec.ariaLabel);
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');

      const pipRow = document.createElement('div');
      pipRow.className = 'tier-card-pips';
      for (let i = 0; i < 3; i++) {
        const pip = document.createElement('span');
        pip.className = i < spec.pips ? 'tier-pip active' : 'tier-pip';
        pipRow.appendChild(pip);
      }

      const ageBadge = document.createElement('span');
      ageBadge.className = 'tier-age-badge';
      ageBadge.textContent = spec.ageText;

      const iconStrip = document.createElement('div');
      iconStrip.className = 'tier-card-icons';
      for (const iconId of spec.icons) {
        iconStrip.appendChild(createSvgUse(iconId, 'tier-card-svg'));
      }

      btn.append(pipRow, ageBadge, iconStrip);
      bindTactileButtonTap(btn, this.shell, () => {
        if (this.callbacks.getPrefs().tierLocked) {
          this.close();
          this.notifyLocked();
          return;
        }
        this.close();
        this.callbacks.onSwitchTier(spec.tier);
        this.callbacks.onTapFeedback();
      });
      grid.appendChild(btn);
    }

    card.appendChild(grid);
  }

  private isBrushPopoverHidden(): boolean {
    const pop =
      document.getElementById('brush-popover') ??
      (typeof this.brushControlsEl?.closest === 'function'
        ? this.brushControlsEl.closest<HTMLElement>('.desk-popover')
        : null);
    return Boolean(pop?.hidden);
  }

  renderBrushControls(prefs = this.callbacks.getPrefs(), force = false): void {
    const container = this.brushControlsEl;
    if (!container) return;
    if (!force && this.isBrushPopoverHidden()) return;
    const key = [
      prefs.tier,
      prefs.activeTool,
      Math.round(prefs.brushSizePx),
      Math.round(resolveEffectiveToolOpacity(prefs) * 100),
      resolveEffectiveToolEdge(prefs),
    ].join('|');
    const hasRendered =
      Boolean(container.hidden) || (container.childElementCount ?? container.children?.length ?? 0) > 0;
    if (!force && key === this.lastBrushControlsKey && hasRendered) return;
    this.lastBrushControlsKey = key;
    renderTierBrushControlsView(container, this.shell, prefs, {
      onSelectBrushSizePx: (px) => this.callbacks.onSelectBrushSizePx(px),
      onSelectOpacity: (alpha) => this.callbacks.onSelectOpacity(alpha),
      onSelectBrushEdge: this.callbacks.onSelectBrushEdge,
      onTapFeedback: () => this.callbacks.onTapFeedback(),
      onRerender: () => this.renderBrushControls(this.callbacks.getPrefs(), true),
    });
  }

  renderColorControls(prefs = this.callbacks.getPrefs(), paletteTab: PaletteTabId = 'brights'): void {
    const container = this.colorControlsEl;
    if (!container) return;
    if (prefs.tier !== 'studio' || paletteTab !== 'mix') {
      setElementHidden(container, true);
      if ((container.childElementCount ?? container.children?.length ?? 0) > 0) {
        container.innerHTML = '';
      }
      return;
    }
    const restoreFocus = captureFocusWithin(container);
    container.innerHTML = '';
    setElementHidden(container, false);

    renderStudioColorMixer(container, this.shell, prefs, this.activeHue, {
      setActiveHue: (hue) => {
        this.activeHue = hue;
      },
      onSelectColorHex: (hex, continuous) => this.callbacks.onSelectColorHex(hex, continuous),
      onSaveCustomSwatch: (hex) => this.callbacks.onSaveCustomSwatch(hex),
      closePopovers: () => this.callbacks.closePopovers(),
      onTapFeedback: () => this.callbacks.onTapFeedback(),
      onRerender: () => this.renderColorControls(this.callbacks.getPrefs(), 'mix'),
      hasActivePattern: this.callbacks.hasActivePattern?.() ?? false,
    });
    restoreFocus();
  }

  renderLayersPopover(): void {
    renderLayersPopoverView(this.layersPopoverEl, this.shell, {
      getPrefs: () => this.callbacks.getPrefs(),
      getLayersInfo: () => this.callbacks.getLayersInfo(),
      onSelectLayer: (idx) => this.callbacks.onSelectLayer(idx),
      onToggleLayerVisibility: (idx) => this.callbacks.onToggleLayerVisibility(idx),
      onSetLayerStyle: (idx, style) => this.callbacks.onSetLayerStyle?.(idx, style),
      onToggleLineArtVisibility: () => this.callbacks.onToggleLineArtVisibility?.(),
      onReorderLayer: (from, to) => this.callbacks.onReorderLayer(from, to),
      closePopovers: () => this.callbacks.closePopovers(),
      onLayersChanged: () => this.callbacks.onLayersChanged?.(),
      onTapFeedback: () => this.callbacks.onTapFeedback(),
      onRerender: () => this.renderLayersPopover(),
    });
  }
}
