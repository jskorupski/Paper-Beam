import { MAX_PAINT_LAYERS_BY_TIER, TIER_SWITCH_HOLD_MS } from '../core/constants';
import type { StudioPreferences, StudioTier } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import {
  hexToHsv,
  isPhoneViewport,
  makeRangeInput,
  type PaletteTabId,
  setElementHidden,
  svgNode,
  syncDeskPopoverTriggers,
} from './desk-toolbar';
import { renderStudioColorMixer } from './studio-modals';

export const TIER_HOLD_MS = TIER_SWITCH_HOLD_MS;

export interface TierControllerCallbacks {
  getPrefs(): StudioPreferences;
  getPaletteTab?: () => PaletteTabId;
  onSwitchTier(tier: StudioTier): void;
  onSelectBrushSizePx(px: number): void;
  onSelectOpacity(alpha: number): void;
  onSelectColorHex(hex: string): void;
  onSaveCustomSwatch(hex: string): void;
  getLayersInfo(): {
    count: number;
    activeIndex: number;
    visibility: boolean[];
    hasColoringLineArt?: boolean;
    lineArtVisible?: boolean;
  };
  onSelectLayer(index: number): void;
  onToggleLayerVisibility(index: number): void;
  onToggleLineArtVisibility?: () => void;
  onReorderLayer(from: number, to: number): void;
  closePopovers(): void;
  onLayersChanged?: () => void;
  onTapFeedback(): void;
  onLockedTierBump(): void;
}

/**
 * Computes a safe, non-destructive active layer index when switching Studio Tiers.
 * In Play tier, returns the topmost visible layer within bounds so existing artwork stays visible.
 */
export function getSafeDowngradedLayerIndex(
  layerCount: number,
  visibility: readonly boolean[],
  targetTier: StudioTier
): number {
  if (layerCount <= 0) return 0;
  const maxAllowed =
    targetTier === 'play' ? layerCount : Math.min(layerCount, MAX_PAINT_LAYERS_BY_TIER[targetTier]);
  for (let i = maxAllowed - 1; i >= 0; i--) {
    if (visibility[i]) return i;
  }
  return 0;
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
    icons: ['#icon-tool-crayon', '#icon-tool-bucket', '#icon-tool-sparkle'],
  },
  {
    tier: 'create',
    pips: 2,
    ageText: '6\u20137',
    ariaLabel: 'Create Studio Level (Ages 6 to 7)',
    icons: ['#icon-tool-chalk', '#icon-symmetry', '#icon-mode-pattern'],
  },
  {
    tier: 'studio',
    pips: 3,
    ageText: '8\u20139',
    ariaLabel: 'Studio Level (Ages 8 to 9)',
    icons: ['#icon-tool-fineliner', '#icon-tool-smudge', '#icon-layers'],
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
      this.tierBtn.style.setProperty('--tier-hold-deg', '0deg');
    }
  }

  private bindHoldTrigger(): void {
    const btn = this.tierBtn;
    if (!btn) return;

    let ring = btn.querySelector('.tier-hold-ring');
    if (!ring) {
      ring = document.createElement('span');
      ring.className = 'tier-hold-ring';
      ring.setAttribute('aria-hidden', 'true');
      btn.appendChild(ring);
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
      btn.classList.add('is-holding');

      const step = () => {
        if (this.holdPointerId !== e.pointerId) return;
        const elapsed = performance.now() - this.holdStartedAt;
        const progress = Math.min(1, elapsed / TIER_HOLD_MS);
        btn.style.setProperty('--tier-hold-deg', `${Math.round(progress * 360)}deg`);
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
      this.callbacks.closePopovers();
      if (wasHidden) {
        this.renderLayersPopover();
        setElementHidden(this.layersPopoverEl, false);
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
    setElementHidden(container, false);

    if (prefs.tier === 'create') {
      const row = document.createElement('div');
      row.className = 'popover-row tier-create-row';

      const xlBtn = document.createElement('button');
      xlBtn.type = 'button';
      const isXl = prefs.brushSizePx >= 68;
      xlBtn.className = isXl ? 'clay-btn size-pebble active' : 'clay-btn size-pebble';
      xlBtn.dataset.sizePreset = 'xl';
      xlBtn.dataset.touchRole = 'primary';
      xlBtn.setAttribute('aria-label', 'Extra large brush size');
      xlBtn.setAttribute('aria-pressed', isXl ? 'true' : 'false');
      const xlDot = document.createElement('span');
      xlDot.className = 'pebble-dot pebble-xl';
      xlBtn.appendChild(xlDot);
      bindTactileButtonTap(xlBtn, this.shell, () => {
        this.callbacks.onSelectBrushSizePx(72);
        this.callbacks.onTapFeedback();
        this.renderBrushControls();
      });
      row.appendChild(xlBtn);

      const tabletHitbox = !isPhoneViewport();
      if (prefs.activeTool !== 'eraser') {
        for (const chip of [
          { alpha: 0.55, label: 'Soft Opacity', cls: 'opacity-dot opacity-soft' },
          { alpha: 1.0, label: 'Bold Opacity', cls: 'opacity-dot opacity-bold' },
        ]) {
          const opBtn = document.createElement('button');
          opBtn.type = 'button';
          const active = Math.abs(prefs.brushOpacity - chip.alpha) < 0.2;
          opBtn.className = active ? 'clay-btn opacity-chip active' : 'clay-btn opacity-chip';
          opBtn.dataset.opacityChip = String(chip.alpha);
          opBtn.dataset.touchRole = 'primary';
          opBtn.setAttribute('aria-label', chip.label);
          opBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
          if (tabletHitbox) {
            opBtn.style.setProperty('width', '56px');
            opBtn.style.setProperty('height', '56px');
            opBtn.style.setProperty('min-width', '56px');
            opBtn.style.setProperty('min-height', '56px');
          }
          const dot = document.createElement('span');
          dot.className = chip.cls;
          opBtn.appendChild(dot);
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

    const slidersCol = document.createElement('div');
    slidersCol.className = 'studio-sliders-col';

    const sizeRow = document.createElement('div');
    sizeRow.className = 'studio-slider-row';
    const sizeDot = document.createElement('span');
    sizeDot.className = 'studio-slider-dot';
    sizeDot.style.setProperty(
      '--slider-dot-px',
      `${Math.max(8, Math.min(28, Math.round(prefs.brushSizePx * 0.3)))}px`
    );
    const sizeInput = makeRangeInput(
      '6',
      '96',
      '1',
      String(Math.round(prefs.brushSizePx)),
      'studio-range',
      'Brush Size'
    );
    sizeInput.addEventListener('input', () => {
      const px = Number(sizeInput.value);
      sizeDot.style.setProperty('--slider-dot-px', `${Math.max(8, Math.min(28, Math.round(px * 0.3)))}px`);
      this.callbacks.onSelectBrushSizePx(px);
    });
    sizeRow.append(sizeDot, sizeInput);
    slidersCol.append(sizeRow);

    if (prefs.activeTool !== 'eraser') {
      const opRow = document.createElement('div');
      opRow.className = 'studio-slider-row';
      const opDot = document.createElement('span');
      opDot.className = 'studio-slider-dot studio-opacity-preview';
      opDot.style.setProperty('--slider-dot-alpha', prefs.brushOpacity.toFixed(2));
      const opInput = makeRangeInput(
        '0.15',
        '1',
        '0.05',
        prefs.brushOpacity.toFixed(2),
        'studio-range',
        'Brush Opacity'
      );
      opInput.addEventListener('input', () => {
        const alpha = Number(opInput.value);
        opDot.style.setProperty('--slider-dot-alpha', alpha.toFixed(2));
        this.callbacks.onSelectOpacity(alpha);
      });
      opRow.append(opDot, opInput);
      slidersCol.append(opRow);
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
      onSelectColorHex: (hex) => this.callbacks.onSelectColorHex(hex),
      onSaveCustomSwatch: (hex) => this.callbacks.onSaveCustomSwatch(hex),
      closePopovers: () => this.callbacks.closePopovers(),
      onTapFeedback: () => this.callbacks.onTapFeedback(),
      onRerender: () => this.renderColorControls(this.callbacks.getPrefs(), 'mix'),
    });
  }

  renderLayersPopover(): void {
    const pop = this.layersPopoverEl;
    if (!pop) return;
    const prefs = this.callbacks.getPrefs();
    if (prefs.tier === 'play') {
      pop.innerHTML = '';
      setElementHidden(pop, true);
      return;
    }

    const info = this.callbacks.getLayersInfo();
    const rowCount = prefs.tier === 'create' ? 2 : 3;
    pop.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'tray-head';
    const title = document.createElement('span');
    title.className = 'tray-title';
    title.textContent = 'Layers';
    const doneBtn = document.createElement('button');
    doneBtn.type = 'button';
    doneBtn.id = 'btn-close-layers-popover';
    doneBtn.className = 'clay-btn done-pill-btn';
    doneBtn.dataset.touchRole = 'primary';
    doneBtn.setAttribute('aria-label', 'Close Layers');
    doneBtn.appendChild(createSvgUse('#icon-check'));
    bindTactileButtonTap(doneBtn, this.shell, () => {
      this.callbacks.closePopovers();
      this.callbacks.onTapFeedback();
    });
    head.append(title, doneBtn);
    pop.appendChild(head);

    const list = document.createElement('div');
    list.className = 'layers-list';

    if (prefs.tier === 'studio' && info.hasColoringLineArt) {
      const inkVisible = info.lineArtVisible !== false;
      const inkRow = document.createElement('div');
      inkRow.className = 'layer-row layer-row-ink';
      const inkPill = document.createElement('span');
      inkPill.className = 'layer-ink-pill';
      inkPill.textContent = 'Ink Lines';
      const inkEye = document.createElement('button');
      inkEye.type = 'button';
      inkEye.id = 'btn-toggle-lineart';
      inkEye.className = inkVisible ? 'clay-btn layer-eye-btn active' : 'clay-btn layer-eye-btn dim';
      inkEye.dataset.touchRole = 'primary';
      inkEye.setAttribute('aria-label', 'Toggle Coloring Lines Visibility');
      inkEye.setAttribute('aria-pressed', inkVisible ? 'true' : 'false');
      inkEye.appendChild(createSvgUse(inkVisible ? '#icon-eye-open' : '#icon-eye-off'));
      bindTactileButtonTap(inkEye, this.shell, () => {
        this.callbacks.onToggleLineArtVisibility?.();
        this.callbacks.onLayersChanged?.();
        this.callbacks.onTapFeedback();
        this.renderLayersPopover();
      });
      inkRow.append(inkPill, inkEye);
      list.appendChild(inkRow);
    }

    for (let i = rowCount - 1; i >= 0; i--) {
      const isSelected = i === info.activeIndex;
      const isVisible = info.visibility[i] ?? true;

      const row = document.createElement('div');
      row.className = isSelected ? 'layer-row active' : 'layer-row';
      row.dataset.layerIndex = String(i);

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = isSelected ? 'clay-btn layer-select-btn active' : 'clay-btn layer-select-btn';
      selectBtn.dataset.touchRole = 'primary';
      selectBtn.setAttribute('aria-label', `Layer ${i + 1}`);
      selectBtn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      selectBtn.appendChild(createSvgUse('#icon-layers'));

      const badge = document.createElement('span');
      badge.className = 'layer-num-badge';
      badge.textContent = String(i + 1);
      selectBtn.appendChild(badge);

      bindTactileButtonTap(selectBtn, this.shell, () => {
        this.callbacks.onSelectLayer(i);
        this.callbacks.onLayersChanged?.();
        this.callbacks.onTapFeedback();
        this.renderLayersPopover();
      });

      const eyeBtn = document.createElement('button');
      eyeBtn.type = 'button';
      eyeBtn.className = isVisible ? 'clay-btn layer-eye-btn active' : 'clay-btn layer-eye-btn dim';
      eyeBtn.dataset.touchRole = 'primary';
      eyeBtn.setAttribute('aria-label', `Toggle Layer ${i + 1} Visibility`);
      eyeBtn.setAttribute('aria-pressed', isVisible ? 'true' : 'false');
      eyeBtn.appendChild(createSvgUse(isVisible ? '#icon-eye-open' : '#icon-eye-off'));
      bindTactileButtonTap(eyeBtn, this.shell, () => {
        this.callbacks.onToggleLayerVisibility(i);
        this.callbacks.onLayersChanged?.();
        this.callbacks.onTapFeedback();
        this.renderLayersPopover();
      });

      row.append(selectBtn, eyeBtn);
      for (const move of [
        { dir: 'up' as const, to: i + 1, blocked: i + 1 >= rowCount, label: 'Up' },
        { dir: 'down' as const, to: i - 1, blocked: i <= 0, label: 'Down' },
      ]) {
        const moveBtn = document.createElement('button');
        moveBtn.type = 'button';
        moveBtn.className = move.blocked ? 'clay-btn layer-move-btn is-disabled' : 'clay-btn layer-move-btn';
        moveBtn.dataset.touchRole = 'primary';
        moveBtn.disabled = move.blocked;
        moveBtn.setAttribute('aria-label', `Move Layer ${i + 1} ${move.label}`);
        moveBtn.appendChild(createSvgUse(move.dir === 'up' ? '#icon-chevron-up' : '#icon-chevron-down'));
        bindTactileButtonTap(moveBtn, this.shell, () => {
          if (move.blocked) return;
          this.callbacks.onReorderLayer(i, move.to);
          this.callbacks.onLayersChanged?.();
          this.callbacks.onTapFeedback();
          this.renderLayersPopover();
        });
        row.appendChild(moveBtn);
      }
      list.appendChild(row);
    }

    pop.appendChild(list);
  }
}
