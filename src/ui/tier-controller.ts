import { MAX_PAINT_LAYERS_BY_TIER, TIER_SWITCH_HOLD_MS } from '../core/constants';
import type { StudioPreferences, StudioTier } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';

export const TIER_HOLD_MS = TIER_SWITCH_HOLD_MS;

export interface TierControllerCallbacks {
  getPrefs(): StudioPreferences;
  onSwitchTier(tier: StudioTier): void;
  onSelectBrushSizePx(px: number): void;
  onSelectOpacity(alpha: number): void;
  onSelectColorHex(hex: string): void;
  onSaveCustomSwatch(hex: string): void;
  getLayersInfo(): { count: number; activeIndex: number; visibility: boolean[] };
  onSelectLayer(index: number): void;
  onToggleLayerVisibility(index: number): void;
  onReorderLayer(from: number, to: number): void;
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

function hexToHsv(hex: string): { h: number; s: number; v: number } {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? `${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`
      : clean.padEnd(6, '0');
  const r = (Number.parseInt(full.slice(0, 2), 16) || 0) / 255;
  const g = (Number.parseInt(full.slice(2, 4), 16) || 0) / 255;
  const b = (Number.parseInt(full.slice(4, 6), 16) || 0) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  const s = max === 0 ? 0 : d / max;
  return { h: Math.round(h), s, v: max };
}

function hsvToHex(h: number, s: number, v: number): string {
  const hue = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = v - c;
  let rp = 0;
  let gp = 0;
  let bp = 0;
  if (hue < 60) [rp, gp, bp] = [c, x, 0];
  else if (hue < 120) [rp, gp, bp] = [x, c, 0];
  else if (hue < 180) [rp, gp, bp] = [0, c, x];
  else if (hue < 240) [rp, gp, bp] = [0, x, c];
  else if (hue < 300) [rp, gp, bp] = [x, 0, c];
  else [rp, gp, bp] = [c, 0, x];

  const byte = (n: number) =>
    Math.max(0, Math.min(255, Math.round((n + m) * 255)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${byte(rp)}${byte(gp)}${byte(bp)}`;
}

function svgNode<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

function createSvgUse(iconId: string, className = 'btn-svg'): SVGSVGElement {
  const svg = svgNode('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: className });
  svg.appendChild(svgNode('use', { href: iconId }));
  return svg;
}

function createStrokeIcon(
  paths: ReadonlyArray<[string, Record<string, string>]>,
  strokeWidth = '2'
): SVGSVGElement {
  const svg = svgNode('svg', {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': strokeWidth,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
    class: 'btn-svg',
  });
  for (const [tag, attrs] of paths) {
    svg.appendChild(svgNode(tag as keyof SVGElementTagNameMap, attrs));
  }
  return svg;
}

function createEyeSvg(visible: boolean): SVGSVGElement {
  const shapes: Array<[string, Record<string, string>]> = [
    ['path', { d: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z' }],
    ['circle', { cx: '12', cy: '12', r: '2.8', ...(visible ? { fill: 'currentColor' } : {}) }],
  ];
  if (!visible) shapes.push(['path', { d: 'm4 4 16 16' }]);
  return createStrokeIcon(shapes, '2');
}

function createArrowSvg(dir: 'up' | 'down'): SVGSVGElement {
  return createStrokeIcon([['path', { d: dir === 'up' ? 'm6 14 6-6 6 6' : 'm6 10 6 6 6-6' }]], '2.4');
}

function makeRange(
  min: string,
  max: string,
  step: string,
  value: string,
  className: string,
  ariaLabel: string
): HTMLInputElement {
  const input = document.createElement('input');
  input.type = 'range';
  input.min = min;
  input.max = max;
  input.step = step;
  input.value = value;
  input.className = className;
  input.setAttribute('aria-label', ariaLabel);
  return input;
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
    ageText: '5–6',
    ariaLabel: 'Play Studio Level (Ages 5 to 6)',
    icons: ['#icon-tool-crayon', '#icon-tool-bucket', '#icon-tool-sparkle'],
  },
  {
    tier: 'create',
    pips: 2,
    ageText: '6–7',
    ariaLabel: 'Create Studio Level (Ages 6 to 7)',
    icons: ['#icon-tool-chalk', '#icon-symmetry', '#icon-mode-pattern'],
  },
  {
    tier: 'studio',
    pips: 3,
    ageText: '8–9',
    ariaLabel: 'Studio Level (Ages 8 to 9)',
    icons: ['#icon-tool-fineliner', '#icon-tool-smudge', '#icon-layers'],
  },
];

const SB_SAMPLES: ReadonlyArray<{ s: number; v: number }> = [
  { s: 0.35, v: 0.98 },
  { s: 0.72, v: 0.96 },
  { s: 1.0, v: 0.94 },
  { s: 0.45, v: 0.76 },
  { s: 0.85, v: 0.72 },
  { s: 1.0, v: 0.56 },
  { s: 0.5, v: 0.42 },
  { s: 0.9, v: 0.35 },
];

/**
 * Manages the 0.8s Hold-to-Open Studio Tier Switcher (`#btn-tier`, `#tier-dialog`),
 * tier-scaled brush controls (`#tier-brush-controls`), and Create/Studio Paint Layers (`#layers-popover`).
 */
export class TierController {
  private shell: HTMLElement;
  private callbacks: TierControllerCallbacks;
  private tierBtn: HTMLButtonElement | null;
  private dialog: HTMLDialogElement | null;
  private dialogCard: HTMLElement | null;
  private brushControlsEl: HTMLElement | null;
  private layersBtn: HTMLButtonElement | null;
  private layersPopoverEl: HTMLElement | null;

  private holdRafId = 0;
  private holdPointerId: number | null = null;
  private holdStartedAt = 0;
  private lockBumpTimer = 0;
  private activeHue: number;

  constructor(shell: HTMLElement, callbacks: TierControllerCallbacks) {
    this.shell = shell;
    this.callbacks = callbacks;

    const btnTier = document.getElementById('btn-tier');
    const dlg = document.getElementById('tier-dialog');
    const card = document.getElementById('tier-dialog-card');
    const brushControls = document.getElementById('tier-brush-controls');
    const btnLayers = document.getElementById('btn-layers');
    const layersPop = document.getElementById('layers-popover');

    this.tierBtn = btnTier instanceof HTMLButtonElement ? btnTier : null;
    this.dialog = dlg instanceof HTMLDialogElement ? dlg : null;
    this.dialogCard = card;
    this.brushControlsEl = brushControls;
    this.layersBtn = btnLayers instanceof HTMLButtonElement ? btnLayers : null;
    this.layersPopoverEl = layersPop;

    this.activeHue = hexToHsv(this.callbacks.getPrefs().activeColor).h;
    this.bindHoldTrigger();
    this.bindLayersButton();
    this.sync();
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
        this.callbacks.onLockedTierBump();
        return;
      }

      this.cancelHold();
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
          this.open();
          this.callbacks.onTapFeedback();
          return;
        }
        this.holdRafId = requestAnimationFrame(step);
      };
      this.holdRafId = requestAnimationFrame(step);
    });

    const stopHold = (e: PointerEvent) => {
      if (this.holdPointerId === e.pointerId) {
        this.cancelHold();
      }
    };
    btn.addEventListener('pointerup', stopHold);
    btn.addEventListener('pointercancel', stopHold);
    btn.addEventListener('pointerleave', stopHold);

    btn.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      if (this.shell.dataset.strokeActive === 'true') return;
      if (this.callbacks.getPrefs().tierLocked) {
        this.pulseLockedBump();
        this.callbacks.onLockedTierBump();
        return;
      }
      this.open();
      this.callbacks.onTapFeedback();
    });
  }

  private bindLayersButton(): void {
    if (!this.layersBtn || !this.layersPopoverEl) return;
    bindTactileButtonTap(this.layersBtn, this.shell, () => {
      if (!this.layersPopoverEl) return;
      const wasHidden = this.layersPopoverEl.hidden;
      for (const pop of document.querySelectorAll<HTMLElement>('.desk-popover')) {
        pop.hidden = true;
      }
      if (wasHidden) {
        this.renderLayersPopover();
        this.layersPopoverEl.hidden = false;
      }
      this.layersBtn?.classList.toggle('active', wasHidden);
      this.layersBtn?.setAttribute('aria-pressed', wasHidden ? 'true' : 'false');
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

  sync(): void {
    const prefs = this.callbacks.getPrefs();
    this.syncTierButton(prefs);
    this.renderBrushControls(prefs);
    this.renderLayersPopover();
  }

  private syncTierButton(prefs: StudioPreferences): void {
    if (!this.tierBtn) return;
    const labelMap: Record<StudioTier, string> = {
      play: 'Studio Tier: Play',
      create: 'Studio Tier: Create',
      studio: 'Studio Tier: Studio',
    };
    const activeCount = prefs.tier === 'play' ? 1 : prefs.tier === 'create' ? 2 : 3;
    this.tierBtn.setAttribute('aria-label', labelMap[prefs.tier]);
    this.tierBtn.dataset.locked = prefs.tierLocked ? 'true' : 'false';

    const pips = this.tierBtn.querySelectorAll('.tier-pip');
    pips.forEach((pip, idx) => {
      pip.classList.toggle('active', idx < activeCount);
    });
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
    for (let i = 0; i < 3; i++) {
      const pip = document.createElement('span');
      pip.className =
        i < (activeTier === 'play' ? 1 : activeTier === 'create' ? 2 : 3) ? 'tier-pip active' : 'tier-pip';
      badge.appendChild(pip);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'clay-btn';
    closeBtn.dataset.touchRole = 'primary';
    closeBtn.setAttribute('aria-label', 'Close Studio Level Picker');
    closeBtn.appendChild(createSvgUse('#icon-close'));
    bindTactileButtonTap(closeBtn, this.shell, () => {
      this.close();
      this.callbacks.onTapFeedback();
    });

    header.appendChild(badge);
    header.appendChild(closeBtn);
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

      btn.appendChild(pipRow);
      btn.appendChild(ageBadge);
      btn.appendChild(iconStrip);

      bindTactileButtonTap(btn, this.shell, () => {
        this.callbacks.onSwitchTier(spec.tier);
        this.callbacks.onTapFeedback();
        this.sync();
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
      container.hidden = true;
      return;
    }
    container.hidden = false;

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

      container.appendChild(row);
      return;
    }

    // Studio tier: continuous Size + Opacity sliders + Hue/S-B mixer + 6 Saved Swatches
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
    const sizeInput = makeRange(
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

    const opRow = document.createElement('div');
    opRow.className = 'studio-slider-row';
    const opDot = document.createElement('span');
    opDot.className = 'studio-slider-dot studio-opacity-preview';
    opDot.style.setProperty('--slider-dot-alpha', prefs.brushOpacity.toFixed(2));
    const opInput = makeRange(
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

    slidersCol.append(sizeRow, opRow);
    container.appendChild(slidersCol);

    // Visual Hue Wheel + Hue Slider + S/B Grid
    const colorMixer = document.createElement('div');
    colorMixer.className = 'studio-color-mixer';

    const hueRow = document.createElement('div');
    hueRow.className = 'studio-hue-row';

    const wheelPreview = svgNode('svg', {
      viewBox: '0 0 36 36',
      'aria-hidden': 'true',
      class: 'studio-hue-wheel-svg',
    });
    const segments = 12;
    for (let i = 0; i < segments; i++) {
      const a0 = ((i * 360) / segments - 90) * (Math.PI / 180);
      const a1 = (((i + 1) * 360) / segments - 90) * (Math.PI / 180);
      const rOut = 16;
      const rIn = 9;
      const d = [
        `M ${(18 + Math.cos(a0) * rOut).toFixed(1)} ${(18 + Math.sin(a0) * rOut).toFixed(1)}`,
        `A ${rOut} ${rOut} 0 0 1 ${(18 + Math.cos(a1) * rOut).toFixed(1)} ${(18 + Math.sin(a1) * rOut).toFixed(1)}`,
        `L ${(18 + Math.cos(a1) * rIn).toFixed(1)} ${(18 + Math.sin(a1) * rIn).toFixed(1)}`,
        `A ${rIn} ${rIn} 0 0 0 ${(18 + Math.cos(a0) * rIn).toFixed(1)} ${(18 + Math.sin(a0) * rIn).toFixed(1)}`,
        'Z',
      ].join(' ');
      wheelPreview.appendChild(svgNode('path', { d, fill: hsvToHex((i * 360) / segments, 0.92, 0.96) }));
    }
    const centerDot = svgNode('circle', { cx: '18', cy: '18', r: '6', fill: prefs.activeColor });
    wheelPreview.appendChild(centerDot);

    const hueInput = makeRange(
      '0',
      '360',
      '1',
      String(this.activeHue),
      'studio-range studio-hue-range',
      'Color Hue'
    );

    const sbGrid = document.createElement('div');
    sbGrid.className = 'studio-sb-grid';

    const renderSbCells = (hue: number) => {
      sbGrid.innerHTML = '';
      for (const sample of SB_SAMPLES) {
        const hex = hsvToHex(hue, sample.s, sample.v);
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'studio-sb-cell';
        cell.setAttribute('aria-label', `Select Shade ${hex}`);
        cell.style.setProperty('background-color', hex);
        bindTactileButtonTap(cell, this.shell, () => {
          centerDot.setAttribute('fill', hex);
          this.callbacks.onSelectColorHex(hex);
          this.callbacks.onTapFeedback();
        });
        sbGrid.appendChild(cell);
      }
    };

    hueInput.addEventListener('input', () => {
      this.activeHue = Number(hueInput.value);
      const nextHex = hsvToHex(this.activeHue, 0.88, 0.94);
      centerDot.setAttribute('fill', nextHex);
      renderSbCells(this.activeHue);
      this.callbacks.onSelectColorHex(nextHex);
    });

    hueRow.append(wheelPreview, hueInput);
    renderSbCells(this.activeHue);
    colorMixer.append(hueRow, sbGrid);

    const savedRow = document.createElement('div');
    savedRow.className = 'studio-saved-swatches';
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'clay-btn studio-save-swatch-btn';
    saveBtn.dataset.touchRole = 'primary';
    saveBtn.setAttribute('aria-label', 'Save Current Color Swatch');
    saveBtn.appendChild(createStrokeIcon([['path', { d: 'M12 5v14M5 12h14' }]], '2.5'));
    bindTactileButtonTap(saveBtn, this.shell, () => {
      const currentColor = this.callbacks.getPrefs().activeColor;
      this.callbacks.onSaveCustomSwatch(currentColor);
      this.callbacks.onTapFeedback();
      this.renderBrushControls();
    });
    savedRow.appendChild(saveBtn);

    const swatches = prefs.savedSwatches.slice(0, 6);
    for (let i = 0; i < 6; i++) {
      const hex = swatches[i] ?? '#FCF9F2';
      const swBtn = document.createElement('button');
      swBtn.type = 'button';
      const isActive = hex.toUpperCase() === prefs.activeColor.toUpperCase();
      swBtn.className = isActive ? 'studio-saved-swatch active' : 'studio-saved-swatch';
      swBtn.dataset.savedSwatch = hex;
      swBtn.setAttribute('aria-label', `Saved Color Swatch ${i + 1}`);
      swBtn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      swBtn.style.setProperty('background-color', hex);
      bindTactileButtonTap(swBtn, this.shell, () => {
        this.activeHue = hexToHsv(hex).h;
        this.callbacks.onSelectColorHex(hex);
        this.callbacks.onTapFeedback();
        this.renderBrushControls();
      });
      savedRow.appendChild(swBtn);
    }

    colorMixer.appendChild(savedRow);
    container.appendChild(colorMixer);
  }

  renderLayersPopover(): void {
    const pop = this.layersPopoverEl;
    if (!pop) return;
    const prefs = this.callbacks.getPrefs();
    if (prefs.tier === 'play') {
      pop.innerHTML = '';
      pop.hidden = true;
      return;
    }

    const info = this.callbacks.getLayersInfo();
    const rowCount = prefs.tier === 'create' ? 2 : 3;
    pop.innerHTML = '';

    const list = document.createElement('div');
    list.className = 'layers-list';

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
        this.callbacks.onTapFeedback();
        this.renderLayersPopover();
      });

      const eyeBtn = document.createElement('button');
      eyeBtn.type = 'button';
      eyeBtn.className = isVisible ? 'clay-btn layer-eye-btn active' : 'clay-btn layer-eye-btn';
      eyeBtn.dataset.touchRole = 'primary';
      eyeBtn.setAttribute('aria-label', `Toggle Layer ${i + 1} Visibility`);
      eyeBtn.setAttribute('aria-pressed', isVisible ? 'true' : 'false');
      eyeBtn.appendChild(createEyeSvg(isVisible));
      bindTactileButtonTap(eyeBtn, this.shell, () => {
        this.callbacks.onToggleLayerVisibility(i);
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
        moveBtn.disabled = move.blocked;
        moveBtn.setAttribute('aria-label', `Move Layer ${i + 1} ${move.label}`);
        moveBtn.appendChild(createArrowSvg(move.dir));
        bindTactileButtonTap(moveBtn, this.shell, () => {
          if (move.blocked) return;
          this.callbacks.onReorderLayer(i, move.to);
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
