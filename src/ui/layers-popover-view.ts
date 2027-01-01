import { PAPER_STOCKS } from '../core/color-palettes';
import type { LayerBlendMode, PaperId, StudioPreferences } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import { resolveEffectiveLayerCountForTier } from '../render/command-runner';
import { captureFocusWithin, findActiveDeskPopoverTrigger, focusNoScroll } from './a11y-focus-helpers';
import { setElementHidden, svgNode } from './desk-toolbar';

export interface LayersPopoverViewCallbacks {
  getPrefs(): StudioPreferences;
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
  onLayersChanged?: () => void;
  onTapFeedback(): void;
  onRerender(): void;
}

function createSvgUse(iconId: string, className = 'btn-svg'): SVGSVGElement {
  const sym = document.querySelector(iconId);
  const viewBox = sym?.getAttribute('viewBox') ?? '0 0 24 24';
  const svg = svgNode('svg', { viewBox, 'aria-hidden': 'true', class: className });
  svg.appendChild(svgNode('use', { href: iconId }));
  return svg;
}

function createLayerMiniThumb(
  layerCanvas: HTMLCanvasElement | undefined,
  paperId: PaperId
): HTMLCanvasElement {
  const thumb = document.createElement('canvas');
  thumb.className = 'layer-thumb-canvas';
  thumb.width = 56;
  thumb.height = 42;
  thumb.setAttribute('aria-hidden', 'true');
  const tctx = thumb.getContext('2d');
  if (tctx) {
    tctx.fillStyle = PAPER_STOCKS[paperId]?.baseHex ?? '#FCF9F2';
    tctx.fillRect(0, 0, thumb.width, thumb.height);
    if (layerCanvas && layerCanvas.width > 0 && layerCanvas.height > 0) {
      const scale = Math.min(thumb.width / layerCanvas.width, thumb.height / layerCanvas.height);
      const dw = Math.max(1, Math.round(layerCanvas.width * scale));
      const dh = Math.max(1, Math.round(layerCanvas.height * scale));
      const dx = Math.round((thumb.width - dw) * 0.5);
      const dy = Math.round((thumb.height - dh) * 0.5);
      tctx.drawImage(layerCanvas, dx, dy, dw, dh);
    }
  }
  return thumb;
}

/**
 * Renders the Layers Popover (`#layers-popover`) with live 56x42 mini layer thumbnails,
 * visibility eye toggles, reorder chevrons, Ink Lines toggle (Studio Coloring),
 * Create+ opacity presets (`100% / 70% / 40%`), and Studio blend styles (`Normal / Tint / Glow`).
 */
export function renderLayersPopoverView(
  pop: HTMLElement | null,
  shell: HTMLElement,
  callbacks: LayersPopoverViewCallbacks
): void {
  if (!pop) return;
  const prefs = callbacks.getPrefs();
  if (prefs.tier === 'play') {
    for (const c of pop.querySelectorAll<HTMLCanvasElement>('.layer-thumb-canvas')) {
      c.width = 0;
      c.height = 0;
    }
    pop.innerHTML = '';
    setElementHidden(pop, true);
    return;
  }
  if (pop.hidden) return;

  const info = callbacks.getLayersInfo();
  const effectiveCount = resolveEffectiveLayerCountForTier(
    prefs.tier,
    Math.max(1, info.count),
    info.hasPixels
  );
  const rowCount = Math.max(effectiveCount, Math.min(Math.max(1, info.count), info.activeIndex + 1));
  const paperId = info.paperId ?? prefs.activePaper;
  const restoreFocus = captureFocusWithin(pop);
  for (const c of pop.querySelectorAll<HTMLCanvasElement>('.layer-thumb-canvas')) {
    c.width = 0;
    c.height = 0;
  }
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
  bindTactileButtonTap(doneBtn, shell, () => {
    const trigger = findActiveDeskPopoverTrigger();
    callbacks.closePopovers();
    callbacks.onTapFeedback();
    if (trigger) focusNoScroll(trigger);
  });
  head.append(title, doneBtn);
  pop.appendChild(head);

  const scrollBody = document.createElement('div');
  scrollBody.className = 'layers-scroll-body explicit-scroll';
  scrollBody.dataset.allowScroll = 'y';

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
    bindTactileButtonTap(inkEye, shell, () => {
      callbacks.onToggleLineArtVisibility?.();
      callbacks.onLayersChanged?.();
      callbacks.onTapFeedback();
      callbacks.onRerender();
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
    selectBtn.appendChild(createLayerMiniThumb(info.canvases?.[i], paperId));

    const badge = document.createElement('span');
    badge.className = 'layer-num-badge';
    badge.textContent = String(i + 1);
    selectBtn.appendChild(badge);

    bindTactileButtonTap(selectBtn, shell, () => {
      callbacks.onSelectLayer(i);
      callbacks.onLayersChanged?.();
      callbacks.onTapFeedback();
      callbacks.onRerender();
    });

    const eyeBtn = document.createElement('button');
    eyeBtn.type = 'button';
    eyeBtn.className = isVisible ? 'clay-btn layer-eye-btn active' : 'clay-btn layer-eye-btn dim';
    eyeBtn.dataset.touchRole = 'primary';
    eyeBtn.setAttribute('aria-label', `Toggle Layer ${i + 1} Visibility`);
    eyeBtn.setAttribute('aria-pressed', isVisible ? 'true' : 'false');
    eyeBtn.appendChild(createSvgUse(isVisible ? '#icon-eye-open' : '#icon-eye-off'));
    bindTactileButtonTap(eyeBtn, shell, () => {
      callbacks.onToggleLayerVisibility(i);
      callbacks.onLayersChanged?.();
      callbacks.onTapFeedback();
      callbacks.onRerender();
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
      moveBtn.dataset.layerMove = `${i}-${move.dir}`;
      moveBtn.disabled = move.blocked;
      moveBtn.setAttribute('aria-label', `Move Layer ${i + 1} ${move.label}`);
      moveBtn.appendChild(createSvgUse(move.dir === 'up' ? '#icon-chevron-up' : '#icon-chevron-down'));
      bindTactileButtonTap(moveBtn, shell, () => {
        if (move.blocked) return;
        callbacks.onReorderLayer(i, move.to);
        callbacks.onLayersChanged?.();
        callbacks.onTapFeedback();
        callbacks.onRerender();
      });
      row.appendChild(moveBtn);
    }
    list.appendChild(row);
  }

  // Active layer opacity & Studio blend controls
  if (callbacks.onSetLayerStyle) {
    const activeIdx = Math.max(0, Math.min(rowCount - 1, info.activeIndex));
    const currentOp = info.opacities?.[activeIdx] ?? 1;
    const currentBlend = info.blendModes?.[activeIdx] ?? 'normal';

    const styleBar = document.createElement('div');
    styleBar.className = 'layer-style-strip';
    styleBar.setAttribute('role', 'group');
    styleBar.setAttribute('aria-label', `Layer ${activeIdx + 1} Style`);

    const opGroup = document.createElement('div');
    opGroup.className = 'layer-style-row';
    for (const preset of [
      { value: 1, label: '100%', icon: '#icon-layer-op-100' },
      { value: 0.7, label: '70%', icon: '#icon-layer-op-70' },
      { value: 0.4, label: '40%', icon: '#icon-layer-op-40' },
    ]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = Math.abs(currentOp - preset.value) < 0.08;
      btn.className = active ? 'clay-btn layer-style-chip active' : 'clay-btn layer-style-chip';
      btn.dataset.touchRole = 'primary';
      btn.dataset.layerOpacity = String(preset.value);
      btn.setAttribute('aria-label', `Layer Opacity ${preset.label}`);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      const iconSvg = svgNode('svg', {
        class: 'btn-svg layer-chip-svg',
        viewBox: '0 0 24 24',
        'aria-hidden': 'true',
      });
      iconSvg.appendChild(svgNode('use', { href: preset.icon }));
      const lbl = document.createElement('span');
      lbl.className = 'cta-label';
      lbl.textContent = preset.label;
      btn.append(iconSvg, lbl);
      bindTactileButtonTap(btn, shell, () => {
        callbacks.onSetLayerStyle?.(activeIdx, { opacity: preset.value });
        callbacks.onLayersChanged?.();
        callbacks.onTapFeedback();
        callbacks.onRerender();
      });
      opGroup.appendChild(btn);
    }
    styleBar.appendChild(opGroup);

    if (prefs.tier === 'studio') {
      const blendGroup = document.createElement('div');
      blendGroup.className = 'layer-style-row';
      for (const spec of [
        { mode: 'normal' as const, label: 'Normal', icon: '#icon-blend-normal', aria: 'Normal Layer Blend' },
        {
          mode: 'multiply' as const,
          label: 'Tint',
          icon: '#icon-blend-multiply',
          aria: 'Tint Multiply Blend',
        },
        { mode: 'screen' as const, label: 'Glow', icon: '#icon-blend-screen', aria: 'Glow Screen Blend' },
      ]) {
        const btn = document.createElement('button');
        btn.type = 'button';
        const active = currentBlend === spec.mode;
        btn.className = active ? 'clay-btn layer-style-chip active' : 'clay-btn layer-style-chip';
        btn.dataset.touchRole = 'primary';
        btn.dataset.layerBlend = spec.mode;
        btn.setAttribute('aria-label', spec.aria);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        const iconSvg = svgNode('svg', {
          class: 'btn-svg layer-chip-svg',
          viewBox: '0 0 24 24',
          'aria-hidden': 'true',
        });
        iconSvg.appendChild(svgNode('use', { href: spec.icon }));
        const lbl = document.createElement('span');
        lbl.className = 'cta-label';
        lbl.textContent = spec.label;
        btn.append(iconSvg, lbl);
        bindTactileButtonTap(btn, shell, () => {
          callbacks.onSetLayerStyle?.(activeIdx, { blendMode: spec.mode });
          callbacks.onLayersChanged?.();
          callbacks.onTapFeedback();
          callbacks.onRerender();
        });
        blendGroup.appendChild(btn);
      }
      styleBar.appendChild(blendGroup);
    }
    list.appendChild(styleBar);
  }

  scrollBody.appendChild(list);
  pop.appendChild(scrollBody);
  restoreFocus();
}
