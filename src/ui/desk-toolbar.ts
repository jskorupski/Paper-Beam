import { getColoringPageById } from '../content/coloring';
import { SCENE_STAMPS } from '../content/scene-stamps';
import { SIZE_PEBBLE_PX } from '../core/brush-math';
import { PAPER_STOCKS, SWATCH_PALETTE } from '../core/color-palettes';
import type {
  BrushSizePreset,
  BrushToolId,
  PaperId,
  RainbowSubMode,
  ShapeKind,
  StudioPreferences,
  StudioTier,
  SwatchDef,
  SymmetryMode,
} from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';

export type PaletteTabId = 'brights' | 'softs' | 'mix';

export interface DeskToolbarActions {
  onSelectColor: (hex: string) => void;
  onSelectRainbowSwirl: () => void;
  onSelectPaletteTab: (tab: PaletteTabId) => void;
  onToggleColorTray: () => void;
  onToggleActiveBrushPopover: () => void;
  onToggleDeskMenu: () => void;
  onToggleLayersPopover: () => void;
  onSelectOrientation: (orientation: 'portrait' | 'landscape') => void;
  onSelectTool: (toolId: BrushToolId, wasActive: boolean) => void;
  onOpenDrawMode: () => void;
  onOpenColoringPicker: () => void;
  onOpenFoldStudio: () => void;
  onOpenStickerStudio: () => void;
  onOpenPatternStudio: () => void;
  onToggleSymmetryPopover: () => void;
  onToggleStayInside: () => void;
  onToggleShapesPopover: () => void;
  onStampShape: (kind: ShapeKind, stampPath?: string) => void;
  onSelectSizePreset: (preset: BrushSizePreset) => void;
  onSelectRainbowSub: (sub: RainbowSubMode) => void;
  onUndo: () => void;
  onRedo: () => void;
  onToggleMute: () => void;
  onTogglePaperPopover: () => void;
  onSelectPaperStock: (paperId: PaperId) => void;
  onNewSheet: () => void;
  onConvertDrawingToColoring: () => void;
  onConfirmClear: () => void;
  onTogglePhoneZoom: () => void;
  onOpenGallery: () => void;
  onDeleteSelectedSticker?: () => void;
  onClosePopovers: () => void;
  onTapFeedback: () => void;
}

const TOOL_BUTTON_META: Record<BrushToolId, { icon: string; label: string }> = {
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

const CORE_TABLET_TOOLS = new Set<BrushToolId>([
  'crayon',
  'marker',
  'watercolor',
  'rainbow_glitter',
  'bucket',
  'eraser',
]);

const PAPER_SHORT_NAMES: Record<PaperId, string> = {
  warm_ivory: 'Warm Ivory',
  cold_press: 'Cotton',
  kraft_tan: 'Kraft',
  starry_midnight: 'Midnight',
};

const SYMMETRY_SHORT_NAMES: Record<SymmetryMode, string> = {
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

export function isPhoneViewport(): boolean {
  return window.innerWidth <= 699 || (window.innerHeight <= 450 && window.innerWidth > window.innerHeight);
}

export function isPortraitPhoneViewport(): boolean {
  return window.innerWidth <= 699 && window.innerHeight > window.innerWidth;
}

export function setElementHidden(el: HTMLElement | null, hidden: boolean): void {
  if (!el) return;
  el.hidden = hidden;
  if (hidden) el.style.setProperty('display', 'none');
  else el.style.removeProperty('display');
}

export function syncActiveColorVar(shell: HTMLElement, hex: string): void {
  shell.style.setProperty('--active-color', hex);
}

export function syncContainerScrollCue(el: HTMLElement | null): void {
  if (!el) return;
  const horizontal = el.scrollWidth > el.clientWidth + 4;
  const vertical = el.scrollHeight > el.clientHeight + 4;
  const hasMoreX = horizontal && el.scrollLeft + el.clientWidth < el.scrollWidth - 6;
  const hasMoreY = vertical && el.scrollTop + el.clientHeight < el.scrollHeight - 6;
  el.classList.toggle('can-scroll-end', hasMoreX || hasMoreY);
}

export function syncDeskPopoverTriggers(): void {
  const map: ReadonlyArray<readonly [string, string]> = [
    ['btn-shapes', 'shapes-popover'],
    ['btn-tablet-shapes', 'shapes-popover'],
    ['btn-symmetry', 'symmetry-popover'],
    ['btn-tablet-mirror', 'symmetry-popover'],
    ['btn-paper-sheet', 'paper-popover'],
    ['btn-layers', 'layers-popover'],
    ['btn-desk-layers', 'layers-popover'],
    ['btn-active-brush', 'brush-popover'],
    ['btn-desk-menu', 'desk-menu-popover'],
  ];
  for (const [btnId, popId] of map) {
    const pop = document.getElementById(popId);
    const btn = document.getElementById(btnId);
    if (btn && pop) {
      const isOpen = !pop.hidden;
      btn.setAttribute('aria-pressed', isOpen ? 'true' : 'false');
      if (btnId === 'btn-active-brush') {
        const isEraser = btn.dataset.eraserActive === 'true';
        const isExtra = btn.dataset.extraBrushActive === 'true';
        btn.classList.toggle('active', isPhoneViewport() ? !isEraser || isOpen : isExtra || isOpen);
      } else {
        btn.classList.toggle('active', isOpen);
      }
    }
  }
  const potBtn = document.getElementById('btn-color-pot');
  const colorTray = document.getElementById('color-tray-popover');
  if (potBtn && colorTray) {
    const openOnPhone = isPhoneViewport() && !colorTray.hidden;
    potBtn.classList.toggle('active', openOnPhone);
    potBtn.setAttribute('aria-pressed', openOnPhone ? 'true' : 'false');
  }
}

export function closeDeskPopovers(): void {
  const phone = isPhoneViewport();
  for (const pop of document.querySelectorAll<HTMLElement>('.desk-popover')) {
    if ((pop.id === 'color-tray-popover' || pop.id === 'desk-menu-popover') && !phone) {
      pop.hidden = false;
    } else {
      pop.hidden = true;
    }
    pop.style.removeProperty('display');
  }
  syncDeskPopoverTriggers();
}

export function syncUndoRedoButtons(canUndo: boolean, canRedo: boolean): void {
  const pairs: ReadonlyArray<readonly [string, boolean]> = [
    ['btn-undo', canUndo],
    ['btn-redo', canRedo],
  ];
  for (const [id, enabled] of pairs) {
    const btn = document.getElementById(id);
    if (!(btn instanceof HTMLButtonElement)) continue;
    btn.hidden = false;
    btn.disabled = !enabled;
    btn.classList.toggle('is-disabled', !enabled);
    btn.setAttribute('aria-disabled', enabled ? 'false' : 'true');
  }
}

export function syncToolButtonsUi(activeTool: BrushToolId, patternActive = false): void {
  for (const el of document.querySelectorAll<HTMLButtonElement>('.tool-btn')) {
    const active = el.dataset.tool === activeTool;
    el.classList.toggle('active', active);
    el.setAttribute('aria-pressed', active ? 'true' : 'false');
  }

  const activeBrushBtn = document.getElementById('btn-active-brush');
  if (activeBrushBtn) {
    const isExtra = !CORE_TABLET_TOOLS.has(activeTool);
    const displayTool: BrushToolId =
      !isPhoneViewport() && !isExtra ? 'chalk' : activeTool === 'eraser' ? 'crayon' : activeTool;
    const meta = TOOL_BUTTON_META[displayTool];
    activeBrushBtn.dataset.eraserActive = activeTool === 'eraser' ? 'true' : 'false';
    activeBrushBtn.dataset.extraBrushActive = isExtra ? 'true' : 'false';
    const iconUse = document.querySelector('#active-brush-icon > use');
    if (iconUse) {
      iconUse.setAttribute('href', meta.icon);
    }
    const labelEl = document.getElementById('active-brush-label');
    if (labelEl) {
      labelEl.textContent = isPhoneViewport() ? `${meta.label} ▾` : isExtra ? meta.label : 'Brushes';
    }
  }

  for (const bucketBtn of document.querySelectorAll<HTMLButtonElement>('.tool-btn[data-tool="bucket"]')) {
    bucketBtn.classList.toggle('pattern-active', patternActive);
    bucketBtn.dataset.patternActive = patternActive ? 'true' : 'false';
  }
  const potBtn = document.getElementById('btn-color-pot');
  if (potBtn) {
    potBtn.classList.toggle('pattern-active', patternActive);
    potBtn.dataset.patternActive = patternActive ? 'true' : 'false';
  }
  syncDeskPopoverTriggers();
}

export function syncPopoverUiState(prefs: StudioPreferences, symmetryActive: boolean): void {
  for (const el of document.querySelectorAll<HTMLButtonElement>('[data-size-preset]')) {
    const preset = el.dataset.sizePreset as BrushSizePreset | undefined;
    const active = preset ? SIZE_PEBBLE_PX[preset] === prefs.brushSizePx : false;
    el.classList.toggle('active', active);
    el.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  const subGroup = document.getElementById('rainbow-sub-toggle');
  if (subGroup) {
    setElementHidden(subGroup, prefs.activeTool !== 'rainbow_glitter');
  }
  for (const el of document.querySelectorAll<HTMLButtonElement>('[data-rainbow-sub]')) {
    const active = el.dataset.rainbowSub === prefs.rainbowSubMode;
    el.classList.toggle('active', active);
    el.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  for (const el of document.querySelectorAll<HTMLButtonElement>('[data-paper-stock]')) {
    const active = el.dataset.paperStock === prefs.activePaper;
    el.classList.toggle('active', active);
    el.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  for (const symBtn of [
    document.getElementById('btn-symmetry'),
    document.getElementById('btn-tablet-mirror'),
  ]) {
    if (symBtn) {
      symBtn.classList.toggle('active', symmetryActive);
      symBtn.setAttribute('aria-pressed', symmetryActive ? 'true' : 'false');
    }
  }
}

export function syncMuteButtonUi(sfxEnabled: boolean): void {
  const muteBtn = document.getElementById('btn-mute');
  if (!muteBtn) return;
  muteBtn.setAttribute('aria-pressed', sfxEnabled ? 'true' : 'false');
  muteBtn.classList.toggle('muted', !sfxEnabled);
  const useEl = muteBtn.querySelector('use');
  if (useEl) {
    useEl.setAttribute('href', sfxEnabled ? '#icon-sound-on' : '#icon-sound-off');
  }
}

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

export interface FolioHeaderState {
  prefs: StudioPreferences;
  coloringPageId: string | null;
  symmetryMode: SymmetryMode;
  layerIndex: number;
  layerCount: number;
  zoom: number;
  isPortraitSheet?: boolean;
  hasSelectedSticker?: boolean;
}

export function syncFolioHeaderUi(state: FolioHeaderState): void {
  const { prefs, coloringPageId, symmetryMode, layerIndex, layerCount, zoom } = state;
  const hasColoring = coloringPageId !== null;
  const isPhone = isPhoneViewport();

  const stayBtn = document.getElementById('btn-stay-inside');
  if (stayBtn) {
    setElementHidden(stayBtn, !hasColoring);
    stayBtn.classList.toggle('active', prefs.stayInsideLines);
    stayBtn.setAttribute('aria-pressed', prefs.stayInsideLines ? 'true' : 'false');
  }
  const stayLabel = document.getElementById('stay-inside-label');
  if (stayLabel) {
    stayLabel.textContent = prefs.stayInsideLines ? 'Inside: ON' : 'Inside: OFF';
  }

  const zoomed = zoom > 1.05;
  const zoomBtn = document.getElementById('btn-phone-zoom');
  if (zoomBtn) {
    setElementHidden(zoomBtn, !isPhone || (!hasColoring && !zoomed));
    zoomBtn.classList.toggle('active', zoomed);
    zoomBtn.setAttribute('aria-pressed', zoomed ? 'true' : 'false');
  }
  const zoomLabel = document.getElementById('zoom-label');
  if (zoomLabel) {
    zoomLabel.textContent = zoomed ? 'Fit All' : '2\u00d7 Zoom';
  }
  const deskZoomLabel = document.getElementById('desk-zoom-label');
  if (deskZoomLabel) {
    deskZoomLabel.textContent = zoomed ? `${Math.round(zoom * 10) / 10}\u00d7 Zoom` : '1\u00d7 Zoom';
  }

  const portraitBtn = document.getElementById('btn-orient-portrait');
  const wideBtn = document.getElementById('btn-orient-landscape');
  if (portraitBtn && wideBtn && state.isPortraitSheet !== undefined) {
    portraitBtn.classList.toggle('active', state.isPortraitSheet);
    portraitBtn.setAttribute('aria-pressed', state.isPortraitSheet ? 'true' : 'false');
    wideBtn.classList.toggle('active', !state.isPortraitSheet);
    wideBtn.setAttribute('aria-pressed', !state.isPortraitSheet ? 'true' : 'false');
  }

  const statusLabel = document.getElementById('folio-status-label');
  if (statusLabel) {
    const symName = SYMMETRY_SHORT_NAMES[symmetryMode];
    if (coloringPageId) {
      const title = getColoringPageById(coloringPageId)?.title ?? 'My Coloring Page';
      statusLabel.textContent = symName ? `${title} \u00b7 ${symName}` : title;
    } else if (prefs.tier === 'studio') {
      const layerText = `Layer ${layerIndex + 1} / ${Math.max(1, layerCount)}`;
      statusLabel.textContent = symName ? `${layerText} \u00b7 ${symName}` : layerText;
    } else if (prefs.tier === 'create' && symName) {
      statusLabel.textContent = `Layer ${layerIndex + 1} / ${Math.max(1, layerCount)} \u00b7 ${symName}`;
    } else {
      statusLabel.textContent = PAPER_SHORT_NAMES[prefs.activePaper];
    }
  }

  const stickerDelBtn = document.getElementById('btn-sticker-delete');
  if (stickerDelBtn) {
    setElementHidden(stickerDelBtn, !state.hasSelectedSticker);
  }

  const folioHeader = document.getElementById('folio-header');
  if (folioHeader && isPhone) {
    const anyHud = hasColoring || zoomed || Boolean(state.hasSelectedSticker);
    folioHeader.dataset.hasPhoneHud = anyHud ? 'true' : 'false';
  } else if (folioHeader) {
    folioHeader.dataset.hasPhoneHud = 'true';
  }

  for (const [id, active] of [
    ['btn-mode-color', hasColoring],
    ['btn-mode-draw', !hasColoring],
  ] as const) {
    const btn = document.getElementById(id);
    if (btn) {
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }
}

function appendSwatchButton(
  rack: HTMLElement,
  shell: HTMLElement,
  sw: SwatchDef,
  isActive: boolean,
  onClick: () => void
): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = isActive ? 'swatch-btn active' : 'swatch-btn';
  btn.dataset.touchRole = 'primary';
  btn.dataset.swatchId = sw.id;
  btn.dataset.shapeHint = sw.shapeHint;
  btn.setAttribute('aria-label', sw.label);
  btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  btn.style.setProperty('background-color', sw.hex);
  bindTactileButtonTap(btn, shell, onClick);
  rack.appendChild(btn);
  return btn;
}

export function renderDeskSwatches(
  rack: HTMLElement,
  shell: HTMLElement,
  prefs: StudioPreferences,
  opts: {
    paletteTab: PaletteTabId;
    recentColors: readonly string[];
    onSelectColor: (hex: string) => void;
    onSelectRainbowSwirl: () => void;
  }
): void {
  rack.innerHTML = '';
  const whiteSwatch = SWATCH_PALETTE.find((s) => s.id === 'white');
  const effectiveTab: PaletteTabId =
    prefs.tier === 'play'
      ? 'brights'
      : opts.paletteTab === 'mix' && prefs.tier !== 'studio'
        ? 'brights'
        : opts.paletteTab;

  const setActiveSwatchInRack = (activeBtn: HTMLButtonElement) => {
    for (const el of rack.querySelectorAll('.swatch-btn')) {
      const active = el === activeBtn;
      el.classList.toggle('active', active);
      el.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  };

  if (effectiveTab === 'softs') {
    const softList = SWATCH_PALETTE.filter((s) => s.tab === 'pastel' || s.tab === 'nature');
    const softHexSet = new Set(softList.map((s) => s.hex.toUpperCase()));
    if (whiteSwatch) softHexSet.add(whiteSwatch.hex.toUpperCase());

    for (const sw of softList) {
      const isActive =
        prefs.activeTool !== 'rainbow_glitter' && sw.hex.toUpperCase() === prefs.activeColor.toUpperCase();
      const btn = appendSwatchButton(rack, shell, sw, isActive, () => {
        opts.onSelectColor(sw.hex);
        setActiveSwatchInRack(btn);
      });
    }
    if (whiteSwatch) {
      const isWhiteActive =
        prefs.activeTool !== 'rainbow_glitter' &&
        whiteSwatch.hex.toUpperCase() === prefs.activeColor.toUpperCase();
      const whiteBtn = appendSwatchButton(rack, shell, whiteSwatch, isWhiteActive, () => {
        opts.onSelectColor(whiteSwatch.hex);
        setActiveSwatchInRack(whiteBtn);
      });
    }
    const recentExtra = opts.recentColors.filter((hex) => !softHexSet.has(hex.toUpperCase())).slice(0, 3);
    recentExtra.forEach((hex, idx) => {
      const isActive =
        prefs.activeTool !== 'rainbow_glitter' && hex.toUpperCase() === prefs.activeColor.toUpperCase();
      const recSw: SwatchDef = {
        id: `recent-${idx}`,
        hex,
        label: `Recent Color ${hex}`,
        shapeHint: 'circle',
        tab: 'pastel',
      };
      const btn = appendSwatchButton(rack, shell, recSw, isActive, () => {
        opts.onSelectColor(hex);
        setActiveSwatchInRack(btn);
      });
    });
  } else {
    const coreSwatches = SWATCH_PALETTE.filter((s) => s.tab === 'play');
    for (const sw of coreSwatches) {
      const isActive =
        prefs.activeTool !== 'rainbow_glitter' && sw.hex.toUpperCase() === prefs.activeColor.toUpperCase();
      const btn = appendSwatchButton(rack, shell, sw, isActive, () => {
        opts.onSelectColor(sw.hex);
        setActiveSwatchInRack(btn);
      });
    }
    // 12th slot: Rainbow Swirl trigger for rainbow_glitter tool
    const rainbowBtn = document.createElement('button');
    rainbowBtn.type = 'button';
    const isRainbow = prefs.activeTool === 'rainbow_glitter';
    rainbowBtn.className = isRainbow ? 'swatch-btn active' : 'swatch-btn';
    rainbowBtn.dataset.touchRole = 'primary';
    rainbowBtn.dataset.swatchId = 'rainbow-swirl';
    rainbowBtn.setAttribute('aria-label', 'Rainbow Magic Brush');
    rainbowBtn.setAttribute('aria-pressed', isRainbow ? 'true' : 'false');
    rainbowBtn.style.setProperty(
      'background',
      'conic-gradient(#ee3233, #ff7a1a, #fcd116, #00a86b, #00aeef, #7b4bb7, #ff69b4, #ee3233)'
    );
    bindTactileButtonTap(rainbowBtn, shell, () => {
      opts.onSelectRainbowSwirl();
      setActiveSwatchInRack(rainbowBtn);
    });
    rack.appendChild(rainbowBtn);
  }

  syncContainerScrollCue(rack);
}

export function renderShapesPopoverGrid(
  shell: HTMLElement,
  tier: StudioTier,
  onStampShape: (kind: ShapeKind, stampPath?: string) => void
): void {
  const grid = document.getElementById('shapes-popover-grid');
  if (!grid || tier === 'play') return;
  grid.innerHTML = '';

  const baseShapes: ReadonlyArray<{ kind: ShapeKind; icon: string; label: string }> = [
    { kind: 'circle', icon: '#icon-shape-circle', label: 'Circle' },
    { kind: 'star', icon: '#icon-shape-star', label: 'Star' },
    { kind: 'heart', icon: '#icon-shape-heart', label: 'Heart' },
    { kind: 'rainbow_arc', icon: '#icon-shape-rainbow', label: 'Rainbow' },
    { kind: 'cloud', icon: '#icon-shape-cloud', label: 'Cloud' },
  ];
  for (const s of baseShapes) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'clay-btn';
    btn.dataset.shapeStamp = s.kind;
    btn.dataset.touchRole = 'primary';
    btn.setAttribute('aria-label', `Stamp ${s.label}`);
    const svg = svgNode('svg', { class: 'btn-svg', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    svg.appendChild(svgNode('use', { href: s.icon }));
    btn.appendChild(svg);
    bindTactileButtonTap(btn, shell, () => onStampShape(s.kind));
    grid.appendChild(btn);
  }

  const stamps = tier === 'studio' ? SCENE_STAMPS.slice(0, 7) : SCENE_STAMPS.slice(0, 3);
  for (const st of stamps) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'clay-btn';
    btn.dataset.sceneStampId = st.id;
    btn.dataset.touchRole = 'primary';
    btn.setAttribute('aria-label', `Stamp ${st.label}`);
    const svg = svgNode('svg', { class: 'btn-svg', viewBox: '0 0 100 100', 'aria-hidden': 'true' });
    svg.appendChild(svgNode('path', { d: st.pathData, fill: 'currentColor' }));
    btn.appendChild(svg);
    bindTactileButtonTap(btn, shell, () => onStampShape('circle', st.pathData));
    grid.appendChild(btn);
  }
}

export function bindDeskToolbarEvents(
  shell: HTMLElement,
  getPrefs: () => StudioPreferences,
  actions: DeskToolbarActions,
  closePopovers: () => void
): void {
  for (const toolBtn of document.querySelectorAll<HTMLButtonElement>('.tool-btn')) {
    bindTactileButtonTap(toolBtn, shell, () => {
      const toolId = toolBtn.dataset.tool as BrushToolId | undefined;
      if (!toolId) return;
      actions.onSelectTool(toolId, getPrefs().activeTool === toolId);
    });
  }

  const bindById = (id: string, fn: () => void) => {
    const el = document.getElementById(id);
    if (el instanceof HTMLButtonElement) bindTactileButtonTap(el, shell, fn);
  };
  const idBindings: ReadonlyArray<readonly [string, () => void]> = [
    ['btn-mode-draw', actions.onOpenDrawMode],
    ['btn-mode-color', actions.onOpenColoringPicker],
    ['btn-mode-fold', actions.onOpenFoldStudio],
    ['btn-mode-stickers', actions.onOpenStickerStudio],
    ['btn-tablet-stickers', actions.onOpenStickerStudio],
    ['btn-tablet-cutout', actions.onOpenFoldStudio],
    ['btn-tablet-shapes', actions.onToggleShapesPopover],
    ['btn-tablet-mirror', actions.onToggleSymmetryPopover],
    ['btn-tablet-pattern', actions.onOpenPatternStudio],
    ['btn-mode-pattern', actions.onOpenPatternStudio],
    ['btn-color-pot', actions.onToggleColorTray],
    ['btn-active-brush', actions.onToggleActiveBrushPopover],
    ['btn-close-brush-popover', actions.onClosePopovers],
    ['btn-desk-menu', actions.onToggleDeskMenu],
    ['btn-close-desk-menu', actions.onClosePopovers],
    ['btn-desk-gallery', actions.onOpenGallery],
    ['btn-desk-zoom', actions.onTogglePhoneZoom],
    ['btn-desk-layers', actions.onToggleLayersPopover],
    ['btn-close-color-tray', actions.onClosePopovers],
    ['btn-close-paper-popover', actions.onClosePopovers],
    ['btn-dish-paper', actions.onTogglePaperPopover],
    ['btn-dish-new', actions.onNewSheet],
    ['btn-symmetry', actions.onToggleSymmetryPopover],
    ['btn-stay-inside', actions.onToggleStayInside],
    ['btn-shapes', actions.onToggleShapesPopover],
    ['btn-undo', actions.onUndo],
    ['btn-redo', actions.onRedo],
    ['btn-mute', actions.onToggleMute],
    ['btn-paper-sheet', actions.onTogglePaperPopover],
    ['btn-orient-portrait', () => actions.onSelectOrientation('portrait')],
    ['btn-orient-landscape', () => actions.onSelectOrientation('landscape')],
    ['btn-new-sheet', actions.onNewSheet],
    ['btn-drawing-to-coloring', actions.onConvertDrawingToColoring],
    ['btn-phone-zoom', actions.onTogglePhoneZoom],
    ['btn-gallery', actions.onOpenGallery],
    ['btn-sticker-delete', () => actions.onDeleteSelectedSticker?.()],
  ];
  for (const [id, fn] of idBindings) bindById(id, fn);

  const bindQuery = (selector: string, handler: (btn: HTMLButtonElement) => void) => {
    for (const el of document.querySelectorAll<HTMLButtonElement>(selector)) {
      bindTactileButtonTap(el, shell, () => handler(el));
    }
  };
  bindQuery('[data-palette-tab]', (b) => {
    const tab = b.dataset.paletteTab as PaletteTabId | undefined;
    if (tab) actions.onSelectPaletteTab(tab);
  });
  bindQuery('[data-shape-stamp]', (b) => {
    const kind = b.dataset.shapeStamp as ShapeKind | undefined;
    if (kind) actions.onStampShape(kind);
  });
  bindQuery('[data-size-preset]', (b) => {
    const preset = b.dataset.sizePreset as BrushSizePreset | undefined;
    if (preset && SIZE_PEBBLE_PX[preset]) actions.onSelectSizePreset(preset);
  });
  bindQuery('[data-rainbow-sub]', (b) => {
    const sub = b.dataset.rainbowSub as RainbowSubMode | undefined;
    if (sub) actions.onSelectRainbowSub(sub);
  });
  bindQuery('[data-paper-stock]', (b) => {
    const paperId = b.dataset.paperStock as PaperId | undefined;
    if (paperId && PAPER_STOCKS[paperId]) actions.onSelectPaperStock(paperId);
  });

  const clearTriggerBtn = document.getElementById('btn-clear-trigger');
  const clearDialog = document.getElementById('confirm-clear-dialog');
  if (clearTriggerBtn instanceof HTMLButtonElement && clearDialog instanceof HTMLDialogElement) {
    bindTactileButtonTap(clearTriggerBtn, shell, () => {
      closePopovers();
      clearDialog.showModal();
      actions.onTapFeedback();
    });
  }
  bindById('btn-confirm-clear-yes', () => {
    if (clearDialog instanceof HTMLDialogElement) clearDialog.close();
    actions.onConfirmClear();
  });
  bindById('btn-confirm-clear-no', () => {
    if (clearDialog instanceof HTMLDialogElement) clearDialog.close();
    actions.onTapFeedback();
  });
}
