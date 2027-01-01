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
import { createSvgUse, mkEl, setAttrs, setElementHidden } from './dom-svg-helpers';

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
    const row = mkEl('div', 'popover-row tier-create-row');

    if (!hideSize) {
      const xlBtn = mkEl('button');
      xlBtn.type = 'button';
      const isXl = prefs.brushSizePx >= 60;
      xlBtn.className = isXl ? 'clay-btn size-pebble active' : 'clay-btn size-pebble';
      xlBtn.dataset.sizePreset = 'xl';
      xlBtn.dataset.touchRole = 'primary';
      setAttrs(xlBtn, { 'aria-label': 'Extra large brush size', 'aria-pressed': isXl ? 'true' : 'false' });
      const xlDot = mkEl('span', 'pebble-dot pebble-xl');
      const xlLabel = mkEl('span', 'cta-label', 'XL');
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
        const opBtn = mkEl('button');
        opBtn.type = 'button';
        const active = chip.alpha < 0.78 ? effectiveOpacity < 0.78 : effectiveOpacity >= 0.78;
        opBtn.className = active ? 'clay-btn opacity-chip active' : 'clay-btn opacity-chip';
        opBtn.dataset.opacityChip = String(chip.alpha);
        opBtn.dataset.touchRole = 'primary';
        setAttrs(opBtn, { 'aria-label': chip.aria, 'aria-pressed': active ? 'true' : 'false' });
        const iconSvg = createSvgUse(chip.icon, 'btn-svg', '0 0 24 24');
        const lbl = mkEl('span', 'cta-label', chip.label);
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

  const slidersCol = mkEl('div', 'studio-sliders-col');

  if (!hideSize) {
    const sizeHead = mkEl('div', 'studio-slider-header');
    const sizeTitle = mkEl('span', undefined, 'Size');
    const sizeVal = mkEl('span', 'studio-slider-value', `${Math.round(prefs.brushSizePx)}px`);
    sizeHead.append(sizeTitle, sizeVal);
    slidersCol.append(sizeHead);

    const sizeRow = mkEl('div', 'studio-slider-row');
    const sizeDot = mkEl('span', 'studio-slider-dot');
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
    const opHead = mkEl('div', 'studio-slider-header');
    const opTitle = mkEl('span', undefined, isBlend ? 'Strength' : 'Opacity');
    const opVal = mkEl('span', 'studio-slider-value', `${Math.round(effectiveOpacity * 100)}%`);
    opHead.append(opTitle, opVal);
    slidersCol.append(opHead);

    const opRow = mkEl('div', 'studio-slider-row');
    const opDot = mkEl('span', 'studio-slider-dot studio-opacity-preview');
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
    const edgeRow = mkEl('div');
    edgeRow.id = 'studio-edge-row';
    edgeRow.className = 'studio-edge-row';
    const edgeLabel = mkEl('span', 'studio-edge-label', 'Edge');
    const edgeGroup = mkEl('div', 'studio-edge-group', undefined, {
      role: 'group',
      'aria-label': 'Brush Edge Profile',
    });
    for (const opt of [
      { id: 'sharp' as const, label: 'Sharp', aria: 'Sharp Crisp Edge' },
      { id: 'soft' as const, label: 'Soft', aria: 'Soft Feathered Edge' },
    ]) {
      const active = effectiveEdge === opt.id;
      const btn = mkEl('button');
      btn.type = 'button';
      btn.className = active ? 'clay-btn edge-chip active' : 'clay-btn edge-chip';
      btn.dataset.brushEdge = opt.id;
      btn.dataset.touchRole = 'primary';
      setAttrs(btn, { 'aria-label': opt.aria, 'aria-pressed': active ? 'true' : 'false' });
      const lbl = mkEl('span', 'cta-label', opt.label);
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
