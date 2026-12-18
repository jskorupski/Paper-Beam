import {
  EDGE_SOFTNESS_TOOLS,
  MAX_STUDIO_BRUSH_SIZE_PX,
  MIN_STUDIO_BRUSH_SIZE_PX,
  OPACITY_HIDDEN_TOOLS,
  resolveEffectiveToolEdge,
  resolveEffectiveToolOpacity,
  SIZE_HIDDEN_TOOLS,
  SIZE_PEBBLE_PX,
} from '../core/brush-math';
import { TIER_SWITCH_HOLD_MS } from '../core/constants';
import type { BrushEdgeMode, LayerBlendMode, PaperId, StudioPreferences, StudioTier } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import { resolveActiveLayerForTier, resolveEffectiveLayerCountForTier } from '../render/command-runner';
import { flushPendingPreferences } from '../storage/prefs-store';
import {
  hexToHsv,
  makeRangeInput,
  type PaletteTabId,
  setElementHidden,
  svgNode,
  syncDeskPopoverTriggers,
} from './desk-toolbar';
import { renderLayersPopoverView } from './layers-popover-view';
import { renderStudioColorMixer } from './studio-modals';

export const TIER_HOLD_MS = TIER_SWITCH_HOLD_MS;

export interface TierControllerCallbacks {
  getPrefs(): StudioPreferences;
  getPaletteTab?: () => PaletteTabId;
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

function createSvgUse(iconId: string, className = 'btn-svg'): SVGSVGElement {
  const sym = document.querySelector(iconId);
  const viewBox = sym?.getAttribute('viewBox') ?? '0 0 24 24';
  const svg = svgNode('svg', { viewBox, 'aria-hidden': 'true', class: className });
  svg.appendChild(svgNode('use', { href: iconId }));
  return svg;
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

  private holdRafId = 0;
  private holdPointerId: number | null = null;
  private holdStartedAt = 0;
  private lockBumpTimer = 0;
  private holdHintTimer = 0;
  private activeHue: number;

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
    if (!this.tierLiveEl) return;
    this.tierLiveEl.textContent = '';
    this.tierLiveEl.textContent = msg;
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

  private cancelHold(): void {
    if (this.holdRafId) {
      cancelAnimationFrame(this.holdRafId);
      this.holdRafId = 0;
    }
    this.holdPointerId = null;
    if (this.tierBtn) {
      this.tierBtn.classList.remove('is-holding');
      this.tierBtn.style.setProperty('--hold-deg', '0deg');
    }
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

    btn.addEventListener('pointerdown', (e) => {
      if (this.shell.dataset.strokeActive === 'true') return;
      if (e.button > 0 && e.pointerType === 'mouse') return;

      const prefs = this.callbacks.getPrefs();
      if (prefs.tierLocked) {
        this.pulseLockedBump();
        this.showHoldHint('Locked', true);
        this.announceCue('Studio level locked in Parent Area');
        this.callbacks.onLockedTierBump();
        return;
      }

      this.cancelHold();
      this.hideHoldHint();
      this.holdPointerId = e.pointerId;
      this.holdStartedAt = performance.now();
      btn.style.setProperty('--hold-deg', '8deg');
      btn.classList.add('is-holding');

      const step = () => {
        if (this.holdPointerId !== e.pointerId) return;
        const elapsed = performance.now() - this.holdStartedAt;
        const progress = Math.min(1, elapsed / TIER_HOLD_MS);
        btn.style.setProperty('--hold-deg', `${Math.round(progress * 360)}deg`);
        if (progress >= 1) {
          this.cancelHold();
          this.hideHoldHint();
          this.open();
          this.callbacks.onTapFeedback();
          return;
        }
        this.holdRafId = requestAnimationFrame(step);
      };
      this.holdRafId = requestAnimationFrame(step);
    });

    const stopHold = (e: PointerEvent) => {
      if (this.holdPointerId !== e.pointerId) return;
      const elapsed = performance.now() - this.holdStartedAt;
      this.cancelHold();
      if (e.type === 'pointerup' && elapsed < TIER_HOLD_MS) {
        this.pulseLockedBump();
        this.showHoldHint('Hold!', false);
        this.announceCue('Hold to switch Studio level');
        this.callbacks.onTapFeedback();
      }
    };
    btn.addEventListener('pointerup', stopHold);
    btn.addEventListener('pointercancel', stopHold);
    btn.addEventListener('pointerleave', () => {
      if (this.holdPointerId !== null) this.cancelHold();
    });

    btn.addEventListener('keydown', (e) => {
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
      }
      syncDeskPopoverTriggers();
      this.callbacks.onTapFeedback();
    });
  }

  open(): void {
    const prefs = this.callbacks.getPrefs();
    if (prefs.tierLocked) {
      this.pulseLockedBump();
      this.callbacks.onLockedTierBump();
      return;
    }
    this.callbacks.closeFloatingDrawers?.();
    this.callbacks.closePopovers();
    this.renderDialogCards(prefs.tier);
    if (this.dialog && !this.dialog.open) {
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

    const mobileBtn = document.getElementById('btn-mobile-tier');
    if (mobileBtn) {
      mobileBtn.setAttribute(
        'aria-label',
        `Choose Studio Level: ${tierName}${prefs.tierLocked ? ' (Locked)' : ''}`
      );
      mobileBtn.dataset.locked = prefs.tierLocked ? 'true' : 'false';
      mobileBtn.classList.toggle('is-locked', prefs.tierLocked);
      mobileBtn.querySelectorAll('.tier-pip').forEach((pip, idx) => {
        pip.classList.toggle('active', idx < activeCount);
      });
    }

    const deskMenuBtn = document.getElementById('btn-desk-menu');
    if (deskMenuBtn) {
      deskMenuBtn.setAttribute(
        'aria-label',
        `Studio Desk Menu (${tierName}${prefs.tierLocked ? ', Locked' : ''})`
      );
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
        this.callbacks.onSwitchTier(spec.tier);
        this.callbacks.onTapFeedback();
        this.close();
      });
      grid.appendChild(btn);
    }

    card.appendChild(grid);
  }

  renderBrushControls(prefs = this.callbacks.getPrefs()): void {
    const container = this.brushControlsEl;
    if (!container) return;
    container.innerHTML = '';

    if (prefs.tier === 'play') {
      setElementHidden(container, true);
      return;
    }

    const hideSize = SIZE_HIDDEN_TOOLS.has(prefs.activeTool);
    const hideOpacity = OPACITY_HIDDEN_TOOLS.has(prefs.activeTool);
    const hasEdge = EDGE_SOFTNESS_TOOLS.has(prefs.activeTool);
    const effectiveOpacity = resolveEffectiveToolOpacity(prefs);
    const effectiveEdge = resolveEffectiveToolEdge(prefs);

    if (prefs.tier === 'create') {
      if (hideSize && hideOpacity) {
        setElementHidden(container, true);
        return;
      }
      setElementHidden(container, false);
      const row = document.createElement('div');
      row.className = 'popover-row tier-create-row';

      if (!hideSize) {
        const xlBtn = document.createElement('button');
        xlBtn.type = 'button';
        const isXl = prefs.brushSizePx >= 60;
        xlBtn.className = isXl ? 'clay-btn size-pebble active' : 'clay-btn size-pebble';
        xlBtn.dataset.sizePreset = 'xl';
        xlBtn.dataset.touchRole = 'primary';
        xlBtn.setAttribute('aria-label', 'Extra large brush size');
        xlBtn.setAttribute('aria-pressed', isXl ? 'true' : 'false');
        const xlDot = document.createElement('span');
        xlDot.className = 'pebble-dot pebble-xl';
        const xlLabel = document.createElement('span');
        xlLabel.className = 'cta-label';
        xlLabel.textContent = 'XL';
        xlBtn.append(xlDot, xlLabel);
        bindTactileButtonTap(xlBtn, this.shell, () => {
          this.callbacks.onSelectBrushSizePx(SIZE_PEBBLE_PX.xl);
          this.callbacks.onTapFeedback();
          this.renderBrushControls();
        });
        row.appendChild(xlBtn);
      }

      if (!hideOpacity) {
        for (const chip of [
          { alpha: 0.55, label: 'Light', aria: 'Light Opacity', icon: '#icon-opacity-soft' },
          { alpha: 1.0, label: 'Bold', aria: 'Bold Opacity', icon: '#icon-opacity-bold' },
        ]) {
          const opBtn = document.createElement('button');
          opBtn.type = 'button';
          const active = chip.alpha < 0.78 ? effectiveOpacity < 0.78 : effectiveOpacity >= 0.78;
          opBtn.className = active ? 'clay-btn opacity-chip active' : 'clay-btn opacity-chip';
          opBtn.dataset.opacityChip = String(chip.alpha);
          opBtn.dataset.touchRole = 'primary';
          opBtn.setAttribute('aria-label', chip.aria);
          opBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
          const iconSvg = svgNode('svg', { class: 'btn-svg', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
          iconSvg.appendChild(svgNode('use', { href: chip.icon }));
          const lbl = document.createElement('span');
          lbl.className = 'cta-label';
          lbl.textContent = chip.label;
          opBtn.append(iconSvg, lbl);
          bindTactileButtonTap(opBtn, this.shell, () => {
            this.callbacks.onSelectOpacity(chip.alpha);
            this.callbacks.onTapFeedback();
            this.renderBrushControls();
          });
          row.appendChild(opBtn);
        }
      }

      container.appendChild(row);
      return;
    }

    if (hideSize && hideOpacity && !hasEdge) {
      setElementHidden(container, true);
      return;
    }
    setElementHidden(container, false);

    const slidersCol = document.createElement('div');
    slidersCol.className = 'studio-sliders-col';

    if (!hideSize) {
      const sizeHead = document.createElement('div');
      sizeHead.className = 'studio-slider-header';
      const sizeTitle = document.createElement('span');
      sizeTitle.textContent = 'Size';
      const sizeVal = document.createElement('span');
      sizeVal.className = 'studio-slider-value';
      sizeVal.textContent = `${Math.round(prefs.brushSizePx)}px`;
      sizeHead.append(sizeTitle, sizeVal);
      slidersCol.append(sizeHead);

      const sizeRow = document.createElement('div');
      sizeRow.className = 'studio-slider-row';
      const sizeDot = document.createElement('span');
      sizeDot.className = 'studio-slider-dot';
      sizeDot.style.setProperty(
        '--slider-dot-px',
        `${Math.max(4, Math.min(28, Math.round(3 + prefs.brushSizePx * 0.26)))}px`
      );
      const sizeInput = makeRangeInput(
        String(MIN_STUDIO_BRUSH_SIZE_PX),
        String(MAX_STUDIO_BRUSH_SIZE_PX),
        '1',
        String(Math.round(prefs.brushSizePx)),
        'studio-range',
        'Brush Size'
      );
      sizeInput.addEventListener('input', () => {
        const px = Number(sizeInput.value);
        sizeVal.textContent = `${Math.round(px)}px`;
        sizeDot.style.setProperty(
          '--slider-dot-px',
          `${Math.max(4, Math.min(28, Math.round(3 + px * 0.26)))}px`
        );
        this.callbacks.onSelectBrushSizePx(px);
      });
      sizeInput.addEventListener('change', () => flushPendingPreferences());
      sizeRow.append(sizeDot, sizeInput);
      slidersCol.append(sizeRow);
    }

    if (!hideOpacity) {
      const isBlend = prefs.activeTool === 'smudge';
      const opHead = document.createElement('div');
      opHead.className = 'studio-slider-header';
      const opTitle = document.createElement('span');
      opTitle.textContent = isBlend ? 'Strength' : 'Opacity';
      const opVal = document.createElement('span');
      opVal.className = 'studio-slider-value';
      opVal.textContent = `${Math.round(effectiveOpacity * 100)}%`;
      opHead.append(opTitle, opVal);
      slidersCol.append(opHead);

      const opRow = document.createElement('div');
      opRow.className = 'studio-slider-row';
      const opDot = document.createElement('span');
      opDot.className = 'studio-slider-dot studio-opacity-preview';
      opDot.style.setProperty('--slider-dot-alpha', effectiveOpacity.toFixed(2));
      const opInput = makeRangeInput(
        '0.15',
        '1',
        '0.05',
        effectiveOpacity.toFixed(2),
        'studio-range',
        isBlend ? 'Blend Strength' : 'Brush Opacity'
      );
      opInput.addEventListener('input', () => {
        const alpha = Number(opInput.value);
        opVal.textContent = `${Math.round(alpha * 100)}%`;
        opDot.style.setProperty('--slider-dot-alpha', alpha.toFixed(2));
        this.callbacks.onSelectOpacity(alpha);
      });
      opInput.addEventListener('change', () => flushPendingPreferences());
      opRow.append(opDot, opInput);
      slidersCol.append(opRow);
    }

    if (hasEdge) {
      const edgeRow = document.createElement('div');
      edgeRow.id = 'studio-edge-row';
      edgeRow.className = 'studio-edge-row';
      const edgeLabel = document.createElement('span');
      edgeLabel.className = 'studio-edge-label';
      edgeLabel.textContent = 'Edge';
      const edgeGroup = document.createElement('div');
      edgeGroup.className = 'studio-edge-group';
      edgeGroup.setAttribute('role', 'group');
      edgeGroup.setAttribute('aria-label', 'Brush Edge Profile');
      for (const opt of [
        { id: 'sharp' as const, label: 'Sharp', aria: 'Sharp Crisp Edge' },
        { id: 'soft' as const, label: 'Soft', aria: 'Soft Feathered Edge' },
      ]) {
        const active = effectiveEdge === opt.id;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = active ? 'clay-btn edge-chip active' : 'clay-btn edge-chip';
        btn.dataset.brushEdge = opt.id;
        btn.dataset.touchRole = 'primary';
        btn.setAttribute('aria-label', opt.aria);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        const lbl = document.createElement('span');
        lbl.className = 'cta-label';
        lbl.textContent = opt.label;
        btn.appendChild(lbl);
        bindTactileButtonTap(btn, this.shell, () => {
          this.callbacks.onSelectBrushEdge?.(opt.id);
          this.callbacks.onTapFeedback();
          this.renderBrushControls();
        });
        edgeGroup.appendChild(btn);
      }
      edgeRow.append(edgeLabel, edgeGroup);
      slidersCol.append(edgeRow);
    }

    container.appendChild(slidersCol);
  }

  renderColorControls(prefs = this.callbacks.getPrefs(), paletteTab: PaletteTabId = 'brights'): void {
    const container = this.colorControlsEl;
    if (!container) return;
    container.innerHTML = '';

    if (prefs.tier !== 'studio' || paletteTab !== 'mix') {
      setElementHidden(container, true);
      return;
    }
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
    });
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
