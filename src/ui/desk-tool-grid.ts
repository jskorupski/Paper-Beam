import { SIZE_HIDDEN_TOOLS } from '../core/brush-math';
import type { BrushToolId, PaperId, StudioPreferences, SymmetryMode } from '../core/types';

export const TOOL_BUTTON_META: Record<BrushToolId, { icon: string; label: string }> = {
  crayon: { icon: '#icon-tool-crayon', label: 'Crayon' },
  marker: { icon: '#icon-tool-marker', label: 'Marker' },
  watercolor: { icon: '#icon-tool-brush', label: 'Paint' },
  rainbow_glitter: { icon: '#icon-tool-sparkle', label: 'Magic' },
  bucket: { icon: '#icon-tool-bucket', label: 'Fill' },
  eraser: { icon: '#icon-tool-eraser', label: 'Eraser' },
  chalk: { icon: '#icon-tool-chalk', label: 'Chalk' },
  spray: { icon: '#icon-tool-spray', label: 'Spray' },
  eyedropper: { icon: '#icon-tool-eyedropper', label: 'Picker' },
  pattern_brush: { icon: '#icon-tool-pattern-brush', label: 'Pattern' },
  fineliner: { icon: '#icon-tool-fineliner', label: 'Ink' },
  smudge: { icon: '#icon-tool-smudge', label: 'Blend' },
};

export const PAPER_SHORT_NAMES: Record<PaperId, string> = {
  warm_ivory: 'Warm Ivory',
  cold_press: 'Cotton',
  kraft_tan: 'Kraft',
  starry_midnight: 'Midnight',
};

export const SYMMETRY_SHORT_NAMES: Record<SymmetryMode, string> = {
  none: '',
  mirror_x: 'Mirror X',
  mirror_y: 'Mirror Y',
  quad: '4-Way Mirror',
  radial_6: '6-Way',
  radial_8: '8-Way Mandala',
  radial_12: '12-Way Mandala',
  pinwheel_6: '6-Pinwheel',
  pinwheel_8: '8-Pinwheel',
  spiral: 'Spiral',
};

export interface RailBrushSizeState {
  disabled: boolean;
  dotPx: number;
  label: string;
  ariaLabel: string;
}

/** Formats wide-rail `Size` indicator state (dot diameter, short label, and accessibility label). */
export function formatRailBrushSizeState(prefs: StudioPreferences): RailBrushSizeState {
  if (SIZE_HIDDEN_TOOLS.has(prefs.activeTool)) {
    return {
      disabled: true,
      dotPx: 7,
      label: 'Size',
      ariaLabel: 'Brush Size (not used by current tool)',
    };
  }
  const px = Math.round(prefs.brushSizePx);
  const dotPx = Math.max(5, Math.min(20, Math.round(4 + prefs.brushSizePx * 0.18)));
  if (prefs.tier === 'studio') {
    return {
      disabled: false,
      dotPx,
      label: `Size ${px}`,
      ariaLabel: `Brush Size: ${px}px`,
    };
  }
  const code = px <= 17 ? 'S' : px <= 37 ? 'M' : px < 60 ? 'L' : 'XL';
  return {
    disabled: false,
    dotPx,
    label: `Size ${code}`,
    ariaLabel: `Brush Size: ${code}`,
  };
}

/** Syncs the wide-viewport `#btn-rail-brush-size` live dot, label, and disabled state. */
export function syncRailBrushSizeButton(prefs: StudioPreferences): void {
  const el = document.getElementById('btn-rail-brush-size');
  if (!el) return;
  const btn = el as HTMLButtonElement;
  const state = formatRailBrushSizeState(prefs);
  if (btn.disabled !== state.disabled) btn.disabled = state.disabled;
  btn.classList.toggle('is-disabled', state.disabled);
  btn.setAttribute('aria-disabled', state.disabled ? 'true' : 'false');
  btn.setAttribute('aria-label', state.ariaLabel);
  const dot = document.getElementById('rail-size-dot');
  if (dot) {
    const pxVal = `${state.dotPx}px`;
    if (dot.style.getPropertyValue('--rail-size-dot-px') !== pxVal) {
      dot.style.setProperty('--rail-size-dot-px', pxVal);
    }
  }
  const lbl = document.getElementById('rail-size-label');
  if (lbl && lbl.textContent !== state.label) lbl.textContent = state.label;
}

/** Converts `#RRGGBB` or `#RGB` hex colors into HSV (`h` in `[0, 360]`, `s`/`v` in `[0, 1]`). */
export function hexToHsv(hex: string): { h: number; s: number; v: number } {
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

/** Creates a namespaced SVG element with initial attributes applied. */
export function svgNode<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

/** Builds an inline outline SVG icon button child from stroke path definitions. */
export function createStrokeIcon(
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

/** Builds an accessible range slider input element. */
export function makeRangeInput(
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

const POPOVER_BRUSH_SPECS: ReadonlyArray<{
  tool: BrushToolId;
  icon: string;
  label: string;
  aria: string;
  extraClass: string;
}> = [
  {
    tool: 'crayon',
    icon: '#icon-tool-crayon',
    label: 'Crayon',
    aria: 'Crayon',
    extraClass: 'phone-only-brush active',
  },
  {
    tool: 'marker',
    icon: '#icon-tool-marker',
    label: 'Marker',
    aria: 'Marker',
    extraClass: 'phone-only-brush',
  },
  {
    tool: 'watercolor',
    icon: '#icon-tool-brush',
    label: 'Paint',
    aria: 'Watercolor Brush',
    extraClass: 'phone-only-brush',
  },
  {
    tool: 'rainbow_glitter',
    icon: '#icon-tool-sparkle',
    label: 'Magic',
    aria: 'Rainbow and Glitter',
    extraClass: 'phone-only-brush',
  },
  {
    tool: 'chalk',
    icon: '#icon-tool-chalk',
    label: 'Chalk',
    aria: 'Dusty Chalk',
    extraClass: 'phone-only-brush',
  },
  {
    tool: 'spray',
    icon: '#icon-tool-spray',
    label: 'Spray',
    aria: 'Airbrush Spray',
    extraClass: 'phone-only-brush',
  },
  {
    tool: 'bucket',
    icon: '#icon-tool-bucket',
    label: 'Fill',
    aria: 'Magic Bucket Fill',
    extraClass: 'phone-only-brush',
  },
  {
    tool: 'eraser',
    icon: '#icon-tool-eraser',
    label: 'Eraser',
    aria: 'Soft Eraser',
    extraClass: 'phone-only-brush',
  },
  {
    tool: 'eyedropper',
    icon: '#icon-tool-eyedropper',
    label: 'Picker',
    aria: 'Color Eyedropper',
    extraClass: 'create-only-tool',
  },
  {
    tool: 'pattern_brush',
    icon: '#icon-tool-pattern-brush',
    label: 'Pattern',
    aria: 'Pattern Brush',
    extraClass: 'create-only-tool',
  },
  {
    tool: 'fineliner',
    icon: '#icon-tool-fineliner',
    label: 'Ink',
    aria: 'Fine Liner Ink',
    extraClass: 'studio-only-tool',
  },
  {
    tool: 'smudge',
    icon: '#icon-tool-smudge',
    label: 'Blend',
    aria: 'Smudge and Blend',
    extraClass: 'studio-only-tool',
  },
];

function makeIconUseBtn(opts: {
  id?: string;
  className: string;
  icon: string;
  label: string;
  labelId?: string;
  aria: string;
  pressed?: boolean;
  tool?: BrushToolId;
}): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  if (opts.id) btn.id = opts.id;
  btn.className = opts.className;
  btn.dataset.touchRole = 'primary';
  if (opts.tool) btn.dataset.tool = opts.tool;
  btn.setAttribute('aria-label', opts.aria);
  if (opts.pressed !== undefined) btn.setAttribute('aria-pressed', opts.pressed ? 'true' : 'false');
  const svg = svgNode('svg', { class: 'btn-svg', viewBox: '0 0 48 48', 'aria-hidden': 'true' });
  svg.appendChild(svgNode('use', { href: opts.icon }));
  const span = document.createElement('span');
  span.className = 'cta-label';
  if (opts.labelId) span.id = opts.labelId;
  span.textContent = opts.label;
  btn.append(svg, span);
  return btn;
}

/**
 * Hydrates dynamic tool buttons in `#brush-picker-grid`, `#tool-rail` (Create/Studio brushes),
 * and `#studio-quick-strip` before `bindDeskToolbarEvents()` runs (`ARCH-ERGONOMICS-01`).
 */
export function renderDynamicDeskControls(): void {
  const pickerGrid = document.getElementById('brush-picker-grid');
  if (pickerGrid && pickerGrid.childElementCount === 0) {
    for (const s of POPOVER_BRUSH_SPECS) {
      pickerGrid.appendChild(
        makeIconUseBtn({
          className: `clay-btn tool-btn ${s.extraClass}`,
          icon: s.icon,
          label: s.label,
          aria: s.aria,
          pressed: s.tool === 'crayon',
          tool: s.tool,
        })
      );
    }
  }

  const toolRail = document.getElementById('tool-rail');
  const bucketBtn = toolRail?.querySelector('[data-tool="bucket"]') ?? null;
  const paperAnchor =
    document.getElementById('btn-dock-mirror') ?? document.getElementById('btn-paper-sheet');
  if (toolRail && !toolRail.querySelector('[data-tool="chalk"]')) {
    for (const s of POPOVER_BRUSH_SPECS) {
      const isPlayExtra = s.tool === 'chalk' || s.tool === 'spray';
      if (s.extraClass.includes('phone-only-brush') && !isPlayExtra) continue;
      const railClass = isPlayExtra ? '' : ` ${s.extraClass}`;
      const btn = makeIconUseBtn({
        className: `clay-btn tool-btn tablet-rail-tool${railClass}`,
        icon: s.icon,
        label: s.label,
        aria: s.aria,
        pressed: false,
        tool: s.tool,
      });
      if (isPlayExtra && bucketBtn) toolRail.insertBefore(btn, bucketBtn);
      else if (paperAnchor) toolRail.insertBefore(btn, paperAnchor);
      else toolRail.appendChild(btn);
    }
  }

  const paperIcons: Record<string, { icon: string; label: string }> = {
    warm_ivory: { icon: '#icon-paper-ivory', label: 'Ivory' },
    cold_press: { icon: '#icon-paper-cotton', label: 'Cotton' },
    kraft_tan: { icon: '#icon-paper-kraft', label: 'Kraft' },
    starry_midnight: { icon: '#icon-paper-midnight', label: 'Midnight' },
  };
  for (const chip of document.querySelectorAll<HTMLButtonElement>('.paper-chip[data-paper-stock]')) {
    if (chip.querySelector('.paper-chip-svg')) continue;
    const stock = chip.dataset.paperStock;
    const spec = stock ? paperIcons[stock] : undefined;
    if (!spec) continue;
    chip.textContent = '';
    const svg = svgNode('svg', {
      class: 'btn-svg paper-chip-svg',
      viewBox: '0 0 24 24',
      'aria-hidden': 'true',
    });
    svg.appendChild(svgNode('use', { href: spec.icon }));
    const span = document.createElement('span');
    span.className = 'cta-label';
    span.textContent = spec.label;
    chip.append(svg, span);
  }
}

/** Updates `--active-color` on the mobile color pot or studio shell root. */
export function syncActiveColorVar(shell: HTMLElement, hex: string): void {
  const target = document.getElementById('btn-color-pot') ?? shell;
  if (target.style.getPropertyValue('--active-color') !== hex) {
    target.style.setProperty('--active-color', hex);
  }
}

const scrollCueRafByEl = new WeakMap<HTMLElement, number>();

/** Toggles `.can-scroll-end` fade hint when a scrollable toolbar tray has remaining items. */
export function syncContainerScrollCue(el: HTMLElement | null): void {
  if (!el) return;
  const horizontal = el.scrollWidth > el.clientWidth + 4;
  const vertical = el.scrollHeight > el.clientHeight + 4;
  const hasMoreX = horizontal && el.scrollLeft + el.clientWidth < el.scrollWidth - 6;
  const hasMoreY = vertical && el.scrollTop + el.clientHeight < el.scrollHeight - 6;
  const active = hasMoreX || hasMoreY;
  if (el.classList.contains('can-scroll-end') !== active) el.classList.toggle('can-scroll-end', active);
}

/** Coalesces rapid `scroll` events on toolbar trays to one `.can-scroll-end` check per animation frame. */
export function scheduleContainerScrollCue(el: HTMLElement | null): void {
  if (!el) return;
  if (typeof requestAnimationFrame !== 'function') {
    syncContainerScrollCue(el);
    return;
  }
  if (scrollCueRafByEl.has(el)) return;
  const rafId = requestAnimationFrame(() => {
    scrollCueRafByEl.delete(el);
    syncContainerScrollCue(el);
  });
  scrollCueRafByEl.set(el, rafId);
}

/** Updates disabled state and styling on docked Undo/Redo controls. */
export function syncUndoRedoButtons(canUndo: boolean, canRedo: boolean): void {
  for (const [id, enabled] of [
    ['btn-undo', canUndo],
    ['btn-redo', canRedo],
  ] as const) {
    const btn = document.getElementById(id);
    if (!(btn instanceof HTMLButtonElement)) continue;
    if (btn.hidden) btn.hidden = false;
    if (btn.disabled !== !enabled) btn.disabled = !enabled;
    if (btn.classList.contains('is-disabled') !== !enabled) btn.classList.toggle('is-disabled', !enabled);
    const val = enabled ? 'false' : 'true';
    if (btn.getAttribute('aria-disabled') !== val) btn.setAttribute('aria-disabled', val);
  }
}

export function syncMuteButtonUi(sfxEnabled: boolean): void {
  const muteBtn = document.getElementById('btn-mute');
  if (!muteBtn) return;
  muteBtn.setAttribute('aria-pressed', sfxEnabled ? 'true' : 'false');
  muteBtn.classList.toggle('muted', !sfxEnabled);
  const useEl = muteBtn.querySelector('use');
  if (useEl) useEl.setAttribute('href', sfxEnabled ? '#icon-sound-on' : '#icon-sound-off');
}
