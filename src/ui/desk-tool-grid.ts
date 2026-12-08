import type { BrushToolId } from '../core/types';
import { svgNode } from './desk-toolbar';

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

const QUICK_STRIP_SPECS: ReadonlyArray<{
  id: string;
  icon: string;
  label: string;
  labelId?: string;
  aria: string;
  hasPressed?: boolean;
}> = [
  {
    id: 'btn-quick-layers',
    icon: '#icon-layers',
    label: 'L1/2',
    labelId: 'quick-layers-label',
    aria: 'Paint Layers',
    hasPressed: true,
  },
  {
    id: 'btn-quick-mirror',
    icon: '#icon-symmetry',
    label: 'Mirror',
    aria: 'Mirror Symmetry',
    hasPressed: true,
  },
  {
    id: 'btn-quick-shapes',
    icon: '#icon-shapes',
    label: 'Shapes',
    aria: 'Shapes and Stamps',
    hasPressed: true,
  },
  { id: 'btn-quick-pattern', icon: '#icon-mode-pattern', label: 'Pattern', aria: 'Pattern Maker' },
  {
    id: 'btn-quick-opacity',
    icon: '#icon-tool-brush',
    label: 'Bold',
    labelId: 'quick-opacity-label',
    aria: 'Brush Strength and Size',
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
  const mobileStickersBtn = document.getElementById('btn-mode-stickers');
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
      else if (mobileStickersBtn) toolRail.insertBefore(btn, mobileStickersBtn);
      else toolRail.appendChild(btn);
    }
  }

  const quickStrip = document.getElementById('studio-quick-strip');
  if (quickStrip && quickStrip.childElementCount === 0) {
    for (const q of QUICK_STRIP_SPECS) {
      quickStrip.appendChild(
        makeIconUseBtn({
          id: q.id,
          className: 'clay-btn quick-strip-btn',
          icon: q.icon,
          label: q.label,
          labelId: q.labelId,
          aria: q.aria,
          pressed: q.hasPressed ? false : undefined,
        })
      );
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
