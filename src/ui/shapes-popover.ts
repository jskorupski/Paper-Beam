import { SCENE_STAMPS } from '../content/scene-stamps';
import { getShapesForTier } from '../core/shapes';
import type { ShapeKind, ShapeStyleMode, StudioTier } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import { captureFocusWithin } from './a11y-focus-helpers';
import {
  type ArmedShapeSpec,
  getAllowedShapeModesForTier,
  type ShapeDragMode,
  type ShapeSizePreset,
  shouldShowShapeSizePresets,
} from './shape-interaction';

export const SHAPE_META: Record<ShapeKind, { icon: string; label: string }> = {
  circle: { icon: '#icon-shape-circle', label: 'Circle' },
  rounded_square: { icon: '#icon-shape-square', label: 'Square' },
  triangle: { icon: '#icon-shape-triangle', label: 'Triangle' },
  heart: { icon: '#icon-shape-heart', label: 'Heart' },
  star: { icon: '#icon-shape-star', label: 'Star' },
  cloud: { icon: '#icon-shape-cloud', label: 'Cloud' },
  moon: { icon: '#icon-shape-moon', label: 'Moon' },
  flower: { icon: '#icon-shape-flower', label: 'Flower' },
  rainbow_arc: { icon: '#icon-shape-rainbow', label: 'Rainbow' },
  diamond: { icon: '#icon-shape-diamond', label: 'Diamond' },
  arrow: { icon: '#icon-shape-arrow', label: 'Arrow' },
  speech_bubble: { icon: '#icon-shape-speech', label: 'Speech Bubble' },
  polygon: { icon: '#icon-shape-polygon', label: 'Hexagon' },
};

const DRAW_MODE_META: Record<ShapeDragMode, { label: string; icon: string; aria: string }> = {
  trail: { label: 'Trail', icon: '#icon-shape-mode-trail', aria: 'Magic Shape Trail' },
  stamp: { label: 'Stamp', icon: '#icon-shape-mode-drag', aria: 'Aim and Stamp Shape' },
  grow: { label: 'Grow', icon: '#icon-shape-mode-drag', aria: 'Drag from Center to Size Shape' },
  box: { label: 'Box', icon: '#icon-shape-square', aria: 'Stretch Freeform Shape Box' },
};

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string>
): SVGElementTagNameMap[K] {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

function makeToggleBtn(
  shell: HTMLElement,
  label: string,
  iconHref: string,
  active: boolean,
  dataset: Record<string, string>,
  onTap: () => void
): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = active ? 'clay-btn shapes-mode-btn active' : 'clay-btn shapes-mode-btn';
  btn.dataset.touchRole = 'primary';
  for (const [k, v] of Object.entries(dataset)) btn.dataset[k] = v;
  btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  btn.setAttribute('aria-label', label);
  const svg = svgEl('svg', { class: 'btn-svg', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  svg.appendChild(svgEl('use', { href: iconHref }));
  const span = document.createElement('span');
  span.className = 'cta-label';
  span.textContent = label;
  btn.append(svg, span);
  bindTactileButtonTap(btn, shell, onTap);
  return btn;
}

const SHAPE_SIZE_PRESETS: readonly { id: ShapeSizePreset; label: string; dotClass: string }[] = [
  { id: 's', label: 'Small shape size', dotClass: 'pebble-s' },
  { id: 'm', label: 'Medium shape size', dotClass: 'pebble-m' },
  { id: 'l', label: 'Large shape size', dotClass: 'pebble-l' },
];

/**
 * Renders the Shapes & Stamps popover with Fill/Outline, tier Drag/Trail modes, Play size pebbles,
 * and all tier-unlocked geometric shapes & vector scene stamps.
 */
export function renderShapesPopover(params: {
  shell: HTMLElement;
  tier: StudioTier;
  styleMode: ShapeStyleMode;
  dragMode: ShapeDragMode;
  sizePreset: ShapeSizePreset;
  armed: ArmedShapeSpec | null;
  onChangeStyle: (style: ShapeStyleMode) => void;
  onChangeDragMode: (mode: ShapeDragMode) => void;
  onChangeSizePreset: (size: ShapeSizePreset) => void;
  onSelectShape: (spec: ArmedShapeSpec) => void;
}): void {
  const grid = document.getElementById('shapes-popover-grid');
  if (!grid) return;
  const restoreFocus = captureFocusWithin(grid);
  grid.innerHTML = '';

  const controlsBar = document.createElement('div');
  controlsBar.className = 'shapes-controls-bar';

  const styleGroup = document.createElement('div');
  styleGroup.className = 'shapes-toggle-group';
  styleGroup.setAttribute('role', 'group');
  styleGroup.setAttribute('aria-label', 'Shape Style');
  styleGroup.appendChild(
    makeToggleBtn(
      params.shell,
      'Fill',
      '#icon-shape-mode-fill',
      params.styleMode === 'fill',
      { shapeStyle: 'fill' },
      () => params.onChangeStyle('fill')
    )
  );
  styleGroup.appendChild(
    makeToggleBtn(
      params.shell,
      'Outline',
      '#icon-shape-mode-outline',
      params.styleMode === 'outline',
      { shapeStyle: 'outline' },
      () => params.onChangeStyle('outline')
    )
  );
  controlsBar.appendChild(styleGroup);

  const modeGroup = document.createElement('div');
  modeGroup.className = 'shapes-toggle-group';
  modeGroup.setAttribute('role', 'group');
  modeGroup.setAttribute('aria-label', 'Shape Draw Mode');
  for (const modeId of getAllowedShapeModesForTier(params.tier)) {
    const meta = DRAW_MODE_META[modeId];
    modeGroup.appendChild(
      makeToggleBtn(
        params.shell,
        meta.label,
        meta.icon,
        params.dragMode === modeId,
        { shapeMode: modeId },
        () => params.onChangeDragMode(modeId)
      )
    );
  }
  controlsBar.appendChild(modeGroup);

  if (shouldShowShapeSizePresets(params.tier)) {
    const sizeGroup = document.createElement('div');
    sizeGroup.className = 'shapes-toggle-group';
    sizeGroup.setAttribute('role', 'group');
    sizeGroup.setAttribute('aria-label', 'Shape Size');
    for (const preset of SHAPE_SIZE_PRESETS) {
      const isSelected = params.sizePreset === preset.id;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = isSelected
        ? 'clay-btn shapes-mode-btn shapes-size-btn active'
        : 'clay-btn shapes-mode-btn shapes-size-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.shapeSize = preset.id;
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      btn.setAttribute('aria-label', preset.label);
      const dot = document.createElement('span');
      dot.className = `pebble-dot ${preset.dotClass}`;
      dot.setAttribute('aria-hidden', 'true');
      btn.appendChild(dot);
      bindTactileButtonTap(btn, params.shell, () => params.onChangeSizePreset(preset.id));
      sizeGroup.appendChild(btn);
    }
    controlsBar.appendChild(sizeGroup);
  }

  grid.appendChild(controlsBar);

  const itemsRow = document.createElement('div');
  itemsRow.className = 'shapes-items-row';

  for (const kind of getShapesForTier(params.tier)) {
    const meta = SHAPE_META[kind];
    const isArmed = params.armed?.kind === kind && !params.armed.stampPath;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = isArmed ? 'clay-btn active' : 'clay-btn';
    btn.dataset.shapeStamp = kind;
    btn.dataset.touchRole = 'primary';
    btn.setAttribute('aria-label', `${meta.label} Shape Tool`);
    btn.setAttribute('aria-pressed', isArmed ? 'true' : 'false');
    const svg = svgEl('svg', { class: 'btn-svg', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    svg.appendChild(svgEl('use', { href: meta.icon }));
    btn.appendChild(svg);
    bindTactileButtonTap(btn, params.shell, () => params.onSelectShape({ kind, label: meta.label }));
    itemsRow.appendChild(btn);
  }

  const stampLimit = params.tier === 'play' ? 0 : params.tier === 'studio' ? 12 : 6;
  for (const st of SCENE_STAMPS.slice(0, stampLimit)) {
    const isArmed = params.armed?.stampPath === st.pathData;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = isArmed ? 'clay-btn active' : 'clay-btn';
    btn.dataset.sceneStampId = st.id;
    btn.dataset.touchRole = 'primary';
    btn.setAttribute('aria-label', `${st.label} Stamp Tool`);
    btn.setAttribute('aria-pressed', isArmed ? 'true' : 'false');
    const svg = svgEl('svg', { class: 'btn-svg', viewBox: '0 0 100 100', 'aria-hidden': 'true' });
    svg.appendChild(svgEl('path', { d: st.pathData, fill: 'currentColor' }));
    btn.appendChild(svg);
    bindTactileButtonTap(btn, params.shell, () =>
      params.onSelectShape({ kind: 'circle', stampPath: st.pathData, label: st.label })
    );
    itemsRow.appendChild(btn);
  }

  grid.appendChild(itemsRow);
  restoreFocus();
}
