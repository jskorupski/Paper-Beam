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
import type { BrushEdgeMode, StudioPreferences } from '../core/types';
import { bindTactileButtonTap } from '../input/tactile-tap';
import { flushPendingPreferences } from '../storage/prefs-store';
import { captureFocusWithin } from './a11y-focus-helpers';
import { makeRangeInput } from './desk-tool-grid';
import { createSvgUse, setElementHidden } from './dom-svg-helpers';

/** Renders tier-specific brush size, opacity, and edge controls inside `#tier-brush-controls`. */
export function renderTierBrushControlsView(
  container: HTMLElement | null,
  shell: HTMLElement,
  prefs: StudioPreferences,
  hooks: {
    onSelectBrushSizePx: (px: number) => void;
    onSelectOpacity: (alpha: number) => void;
    onSelectBrushEdge?: (edge: BrushEdgeMode) => void;
    onTapFeedback: () => void;
    onRerender: () => void;
  }
): void {
  if (!container) return;
  const restoreFocus = captureFocusWithin(container);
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
      bindTactileButtonTap(xlBtn, shell, () => {
        hooks.onSelectBrushSizePx(SIZE_PEBBLE_PX.xl);
        hooks.onTapFeedback();
        hooks.onRerender();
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
        const iconSvg = createSvgUse(chip.icon, 'btn-svg', '0 0 24 24');
        const lbl = document.createElement('span');
        lbl.className = 'cta-label';
        lbl.textContent = chip.label;
        opBtn.append(iconSvg, lbl);
        bindTactileButtonTap(opBtn, shell, () => {
          hooks.onSelectOpacity(chip.alpha);
          hooks.onTapFeedback();
          hooks.onRerender();
        });
        row.appendChild(opBtn);
      }
    }

    container.appendChild(row);
    restoreFocus();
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
      hooks.onSelectBrushSizePx(px);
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
      hooks.onSelectOpacity(alpha);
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
      bindTactileButtonTap(btn, shell, () => {
        hooks.onSelectBrushEdge?.(opt.id);
        hooks.onTapFeedback();
        hooks.onRerender();
      });
      edgeGroup.appendChild(btn);
    }
    edgeRow.append(edgeLabel, edgeGroup);
    slidersCol.append(edgeRow);
  }

  container.appendChild(slidersCol);
  restoreFocus();
}
