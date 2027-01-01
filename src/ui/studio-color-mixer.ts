import type { StudioPreferences } from '../core/types';
import { bindTactileButtonTap } from '../input/tactile-tap';
import { flushPendingPreferences } from '../storage/prefs-store';
import { isPhoneViewport } from './a11y-focus-helpers';
import { shouldHighlightSolidSwatch } from './desk-header-and-swatches';
import { hexToHsv, makeRangeInput } from './desk-tool-grid';
import { createSvgEl, setCssProps } from './dom-svg-helpers';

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

export function renderStudioColorMixer(
  container: HTMLElement,
  shell: HTMLElement,
  prefs: StudioPreferences,
  activeHue: number,
  hooks: {
    setActiveHue: (hue: number) => void;
    onSelectColorHex: (hex: string, continuous?: boolean) => void;
    onSaveCustomSwatch: (hex: string) => void;
    closePopovers: () => void;
    onTapFeedback: () => void;
    onRerender: () => void;
    hasActivePattern?: boolean;
  }
): void {
  const allowSolidActive = shouldHighlightSolidSwatch(
    prefs.activeTool,
    prefs.rainbowSubMode,
    Boolean(hooks.hasActivePattern)
  );
  const colorMixer = document.createElement('div');
  colorMixer.className = 'studio-color-mixer';
  const hueRow = document.createElement('div');
  hueRow.className = 'studio-hue-row';

  const wheelPreview = createSvgEl('svg', {
    viewBox: '0 0 36 36',
    'aria-hidden': 'true',
    class: 'studio-hue-wheel-svg',
  });
  for (let i = 0; i < 12; i++) {
    const a0 = ((i * 360) / 12 - 90) * (Math.PI / 180);
    const a1 = (((i + 1) * 360) / 12 - 90) * (Math.PI / 180);
    const d = [
      `M ${(18 + Math.cos(a0) * 16).toFixed(1)} ${(18 + Math.sin(a0) * 16).toFixed(1)}`,
      `A 16 16 0 0 1 ${(18 + Math.cos(a1) * 16).toFixed(1)} ${(18 + Math.sin(a1) * 16).toFixed(1)}`,
      `L ${(18 + Math.cos(a1) * 9).toFixed(1)} ${(18 + Math.sin(a1) * 9).toFixed(1)}`,
      `A 9 9 0 0 0 ${(18 + Math.cos(a0) * 9).toFixed(1)} ${(18 + Math.sin(a0) * 9).toFixed(1)}`,
      'Z',
    ].join(' ');
    wheelPreview.appendChild(createSvgEl('path', { d, fill: hsvToHex((i * 360) / 12, 0.92, 0.96) }));
  }
  const centerDot = createSvgEl('circle', { cx: '18', cy: '18', r: '6', fill: prefs.activeColor });
  wheelPreview.appendChild(centerDot);

  const hueInput = makeRangeInput(
    '0',
    '360',
    '1',
    String(activeHue),
    'studio-range studio-hue-range',
    'Color Hue'
  );
  const savedRow = document.createElement('div');
  savedRow.className = 'studio-saved-swatches';
  const sbCells: HTMLButtonElement[] = [];
  const syncMixerSelection = (hex: string, allowSolid = true) => {
    const upper = hex.toUpperCase();
    for (const cell of sbCells) {
      const active = allowSolid && cell.dataset.hex?.toUpperCase() === upper;
      cell.classList.toggle('active', active);
      cell.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    for (const btn of savedRow.querySelectorAll<HTMLButtonElement>(
      '.studio-saved-swatch[data-saved-swatch]'
    )) {
      const active = allowSolid && btn.dataset.savedSwatch?.toUpperCase() === upper;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    const white = savedRow.querySelector<HTMLButtonElement>('[data-swatch-id="white"]');
    if (white) {
      const isWhite = allowSolid && upper === '#FFFFFF';
      white.classList.toggle('active', isWhite);
      white.setAttribute('aria-pressed', isWhite ? 'true' : 'false');
    }
  };

  const sbGrid = document.createElement('div');
  sbGrid.className = 'studio-sb-grid';
  for (let i = 0; i < SB_SAMPLES.length; i++) {
    const sample = SB_SAMPLES[i];
    const hex = hsvToHex(activeHue, sample.s, sample.v);
    const isCellActive = allowSolidActive && hex.toUpperCase() === prefs.activeColor.toUpperCase();
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = isCellActive ? 'studio-sb-cell active' : 'studio-sb-cell';
    cell.dataset.touchRole = 'primary';
    cell.dataset.sbIndex = String(i);
    cell.dataset.hex = hex;
    cell.setAttribute('aria-label', `Select Shade ${hex}`);
    cell.setAttribute('aria-pressed', isCellActive ? 'true' : 'false');
    cell.style.setProperty('background-color', hex);
    bindTactileButtonTap(cell, shell, () => {
      const picked = cell.dataset.hex ?? hex;
      centerDot.setAttribute('fill', picked);
      syncMixerSelection(picked, true);
      hooks.onSelectColorHex(picked);
      hooks.onTapFeedback();
    });
    sbGrid.appendChild(cell);
    sbCells.push(cell);
  }

  const updateSbCellsInPlace = (hue: number) => {
    for (let i = 0; i < SB_SAMPLES.length; i++) {
      const hex = hsvToHex(hue, SB_SAMPLES[i].s, SB_SAMPLES[i].v);
      const cell = sbCells[i];
      if (!cell) continue;
      cell.dataset.hex = hex;
      cell.setAttribute('aria-label', `Select Shade ${hex}`);
      cell.style.setProperty('background-color', hex);
    }
  };

  hueInput.addEventListener('input', () => {
    const nextHue = Number(hueInput.value);
    hooks.setActiveHue(nextHue);
    const nextHex = hsvToHex(nextHue, 0.88, 0.94);
    centerDot.setAttribute('fill', nextHex);
    updateSbCellsInPlace(nextHue);
    syncMixerSelection(nextHex, true);
    hooks.onSelectColorHex(nextHex, true);
  });
  hueInput.addEventListener('change', () => {
    const nextHue = Number(hueInput.value);
    const nextHex = hsvToHex(nextHue, 0.88, 0.94);
    syncMixerSelection(nextHex, true);
    hooks.onSelectColorHex(nextHex, false);
    flushPendingPreferences();
  });

  hueRow.append(wheelPreview, hueInput);
  if (!isPhoneViewport()) {
    container.style.setProperty('order', '4');
    setCssProps(colorMixer, {
      display: 'grid',
      'grid-template-columns': 'minmax(200px, 1fr) auto',
      'align-items': 'center',
      gap: '8px 12px',
    });
  }
  colorMixer.append(hueRow, sbGrid);
  if (!isPhoneViewport()) setCssProps(savedRow, { 'grid-column': '1 / -1', 'justify-content': 'center' });
  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'clay-btn studio-save-swatch-btn';
  saveBtn.dataset.touchRole = 'primary';
  saveBtn.setAttribute('aria-label', 'Save Current Color Swatch');
  const plusSvg = createSvgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: 'btn-svg' });
  plusSvg.appendChild(createSvgEl('use', { href: '#icon-plus' }));
  saveBtn.appendChild(plusSvg);
  bindTactileButtonTap(saveBtn, shell, () => {
    hooks.onSaveCustomSwatch(prefs.activeColor);
    hooks.onTapFeedback();
  });
  savedRow.appendChild(saveBtn);

  const swatches = prefs.savedSwatches.slice(0, 6);
  for (let i = 0; i < 6; i++) {
    const savedHex = swatches[i];
    const swBtn = document.createElement('button');
    swBtn.type = 'button';
    swBtn.dataset.touchRole = 'primary';
    if (!savedHex) {
      swBtn.className = 'studio-saved-swatch is-empty';
      swBtn.disabled = true;
      swBtn.setAttribute('aria-disabled', 'true');
      swBtn.setAttribute('aria-label', `Empty Swatch Slot ${i + 1}`);
      setCssProps(swBtn, {
        background: 'transparent',
        'border-style': 'dashed',
        opacity: '0.5',
        cursor: 'default',
      });
      savedRow.appendChild(swBtn);
      continue;
    }
    const isActive = allowSolidActive && savedHex.toUpperCase() === prefs.activeColor.toUpperCase();
    swBtn.className = isActive ? 'studio-saved-swatch active' : 'studio-saved-swatch';
    swBtn.dataset.savedSlot = String(i);
    swBtn.dataset.savedSwatch = savedHex;
    swBtn.setAttribute('aria-label', `Saved Color Swatch ${i + 1}`);
    swBtn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    swBtn.style.setProperty('background-color', savedHex);
    bindTactileButtonTap(swBtn, shell, () => {
      hooks.setActiveHue(hexToHsv(savedHex).h);
      hooks.onSelectColorHex(savedHex);
      hooks.onTapFeedback();
      if (isPhoneViewport()) hooks.closePopovers();
      else hooks.onRerender();
    });
    savedRow.appendChild(swBtn);
  }

  const whiteBtn = document.createElement('button');
  whiteBtn.type = 'button';
  const isWhiteActive = allowSolidActive && prefs.activeColor.toUpperCase() === '#FFFFFF';
  whiteBtn.className = isWhiteActive ? 'swatch-btn active' : 'swatch-btn';
  whiteBtn.dataset.touchRole = 'primary';
  whiteBtn.dataset.swatchId = 'white';
  whiteBtn.dataset.shapeHint = 'diamond';
  whiteBtn.setAttribute('aria-label', 'Paper White');
  whiteBtn.setAttribute('aria-pressed', isWhiteActive ? 'true' : 'false');
  whiteBtn.style.setProperty('background-color', '#FFFFFF');
  bindTactileButtonTap(whiteBtn, shell, () => {
    hooks.onSelectColorHex('#FFFFFF');
    hooks.onTapFeedback();
    if (isPhoneViewport()) hooks.closePopovers();
    else hooks.onRerender();
  });
  savedRow.appendChild(whiteBtn);
  colorMixer.appendChild(savedRow);
  container.appendChild(colorMixer);
}
