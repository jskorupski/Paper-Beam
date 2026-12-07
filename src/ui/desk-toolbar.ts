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
import { getPwaInstallController } from './pwa-install-controller';

export type PaletteTabId = 'brights' | 'softs' | 'mix';

export interface DeskToolbarActions {
  onSelectColor: (hex: string) => void;
  onSelectRainbowSwirl: () => void;
  onSelectPaletteTab: (tab: PaletteTabId) => void;
  onToggleColorTray: () => void;
  onToggleActiveBrushPopover: () => void;
  onToggleDeskMenu: () => void;
  onToggleLayersPopover: () => void;
  onSelectTool: (toolId: BrushToolId, wasActive: boolean) => void;
  onOpenDrawMode: () => void;
  onSwitchToColorMode: () => void;
  onOpenColoringBookPicker: () => void;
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
  onToggleSheetsRibbon: () => void;
  onDeleteSelectedSticker?: () => void;
  onQuickOpacityTap?: () => void;
  onOpenCurrentReplay?: () => void;
  onToggleLineArt?: () => void;
  onInstallApp?: () => void;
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
  if (el.hidden !== hidden) el.hidden = hidden;
  const targetDisplay = hidden ? 'none' : '';
  if (el.style.display !== targetDisplay) {
    if (hidden) el.style.setProperty('display', 'none');
    else el.style.removeProperty('display');
  }
}

function setTextIfChanged(el: Element | null, text: string): void {
  if (el && el.textContent !== text) {
    el.textContent = text;
  }
}

function setAttrIfChanged(el: Element | null, name: string, val: string): void {
  if (el && el.getAttribute(name) !== val) {
    el.setAttribute(name, val);
  }
}

function toggleClassIfChanged(el: Element | null, cls: string, active: boolean): void {
  if (el && el.classList.contains(cls) !== active) {
    el.classList.toggle(cls, active);
  }
}

export function syncActiveColorVar(shell: HTMLElement, hex: string): void {
  const target = document.getElementById('btn-color-pot') ?? shell;
  if (target.style.getPropertyValue('--active-color') !== hex) {
    target.style.setProperty('--active-color', hex);
  }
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
    ['btn-quick-shapes', 'shapes-popover'],
    ['btn-symmetry', 'symmetry-popover'],
    ['btn-tablet-mirror', 'symmetry-popover'],
    ['btn-quick-mirror', 'symmetry-popover'],
    ['btn-paper-sheet', 'paper-popover'],
    ['btn-layers', 'layers-popover'],
    ['btn-desk-layers', 'layers-popover'],
    ['btn-quick-layers', 'layers-popover'],
    ['btn-active-brush', 'brush-popover'],
    ['btn-desk-menu', 'desk-menu-popover'],
    ['btn-sheets-ribbon', 'sheets-ribbon-popover'],
  ];
  const phone = isPhoneViewport();
  for (const [btnId, popId] of map) {
    const pop = document.getElementById(popId);
    const btn = document.getElementById(btnId);
    if (btn && pop) {
      const isOpen = !pop.hidden;
      setAttrIfChanged(btn, 'aria-pressed', isOpen ? 'true' : 'false');
      if (btnId === 'btn-sheets-ribbon') {
        setAttrIfChanged(btn, 'aria-expanded', isOpen ? 'true' : 'false');
      }
      if (btnId === 'btn-active-brush') {
        const isEraser = btn.dataset.eraserActive === 'true';
        const isExtra = btn.dataset.extraBrushActive === 'true';
        toggleClassIfChanged(btn, 'active', phone ? !isEraser || isOpen : isExtra || isOpen);
      } else {
        toggleClassIfChanged(btn, 'active', isOpen);
      }
    }
  }
  const potBtn = document.getElementById('btn-color-pot');
  const colorTray = document.getElementById('color-tray-popover');
  if (potBtn && colorTray) {
    const openOnPhone = phone && !colorTray.hidden;
    toggleClassIfChanged(potBtn, 'active', openOnPhone);
    setAttrIfChanged(potBtn, 'aria-pressed', openOnPhone ? 'true' : 'false');
  }
}

export function closeDeskPopovers(exceptId?: string): void {
  const phone = isPhoneViewport();
  let changed = false;
  for (const pop of document.querySelectorAll<HTMLElement>('.desk-popover')) {
    if (exceptId && pop.id === exceptId) continue;
    const keepVisible = (pop.id === 'color-tray-popover' || pop.id === 'desk-menu-popover') && !phone;
    const nextHidden = !keepVisible;
    if (pop.hidden !== nextHidden) {
      pop.hidden = nextHidden;
      changed = true;
    }
    if (pop.style.display) {
      pop.style.removeProperty('display');
      changed = true;
    }
  }
  if (changed) {
    syncDeskPopoverTriggers();
  }
}

export function syncUndoRedoButtons(canUndo: boolean, canRedo: boolean): void {
  const pairs: ReadonlyArray<readonly [string, boolean]> = [
    ['btn-undo', canUndo],
    ['btn-redo', canRedo],
  ];
  for (const [id, enabled] of pairs) {
    const btn = document.getElementById(id);
    if (!(btn instanceof HTMLButtonElement)) continue;
    if (btn.hidden) btn.hidden = false;
    if (btn.disabled !== !enabled) btn.disabled = !enabled;
    toggleClassIfChanged(btn, 'is-disabled', !enabled);
    setAttrIfChanged(btn, 'aria-disabled', enabled ? 'false' : 'true');
  }
}

export function syncToolButtonsUi(activeTool: BrushToolId, patternActive = false): void {
  for (const el of document.querySelectorAll<HTMLButtonElement>('.tool-btn')) {
    const active = el.dataset.tool === activeTool;
    toggleClassIfChanged(el, 'active', active);
    setAttrIfChanged(el, 'aria-pressed', active ? 'true' : 'false');
  }

  const phone = isPhoneViewport();
  const activeBrushBtn = document.getElementById('btn-active-brush');
  if (activeBrushBtn) {
    const isExtra = !CORE_TABLET_TOOLS.has(activeTool);
    const displayTool: BrushToolId =
      !phone && !isExtra ? 'chalk' : activeTool === 'eraser' ? 'crayon' : activeTool;
    const meta = TOOL_BUTTON_META[displayTool];
    const nextEraser = activeTool === 'eraser' ? 'true' : 'false';
    const nextExtra = isExtra ? 'true' : 'false';
    if (activeBrushBtn.dataset.eraserActive !== nextEraser) activeBrushBtn.dataset.eraserActive = nextEraser;
    if (activeBrushBtn.dataset.extraBrushActive !== nextExtra)
      activeBrushBtn.dataset.extraBrushActive = nextExtra;
    setAttrIfChanged(document.querySelector('#active-brush-icon > use'), 'href', meta.icon);
    setTextIfChanged(
      document.getElementById('active-brush-label'),
      phone ? `${meta.label} ▾` : isExtra ? meta.label : 'Brushes'
    );
  }

  const nextPat = patternActive ? 'true' : 'false';
  for (const bucketBtn of document.querySelectorAll<HTMLButtonElement>('.tool-btn[data-tool="bucket"]')) {
    toggleClassIfChanged(bucketBtn, 'pattern-active', patternActive);
    if (bucketBtn.dataset.patternActive !== nextPat) bucketBtn.dataset.patternActive = nextPat;
  }
  const potBtn = document.getElementById('btn-color-pot');
  if (potBtn) {
    toggleClassIfChanged(potBtn, 'pattern-active', patternActive);
    if (potBtn.dataset.patternActive !== nextPat) potBtn.dataset.patternActive = nextPat;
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
  for (const btn of document.querySelectorAll<HTMLElement>('.tool-btn[data-tool="rainbow_glitter"]')) {
    const pips = btn.querySelectorAll<HTMLElement>('.pips-2-mini .pip');
    if (pips[0]) toggleClassIfChanged(pips[0], 'off', prefs.rainbowSubMode !== 'rainbow');
    if (pips[1]) toggleClassIfChanged(pips[1], 'off', prefs.rainbowSubMode !== 'glitter');
  }
  for (const el of document.querySelectorAll<HTMLButtonElement>('[data-paper-stock]')) {
    const active = el.dataset.paperStock === prefs.activePaper;
    el.classList.toggle('active', active);
    el.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  for (const symBtn of [
    document.getElementById('btn-symmetry'),
    document.getElementById('btn-tablet-mirror'),
    document.getElementById('btn-quick-mirror'),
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
  coverRatio?: number;
  canReplay?: boolean;
  lineArtVisible?: boolean;
  isPortraitSheet?: boolean;
  hasSelectedSticker?: boolean;
}

export function syncFolioHeaderUi(state: FolioHeaderState): void {
  const { prefs, coloringPageId, symmetryMode, layerIndex, layerCount, zoom } = state;
  const hasColoring = coloringPageId !== null;
  const isPhone = isPhoneViewport();
  const canCoverFill = (state.coverRatio ?? 1) > 1.18;
  const canReplay = Boolean(state.canReplay);

  const stayBtn = document.getElementById('btn-stay-inside');
  if (stayBtn) {
    setElementHidden(stayBtn, !hasColoring);
    toggleClassIfChanged(stayBtn, 'active', prefs.stayInsideLines);
    setAttrIfChanged(stayBtn, 'aria-pressed', prefs.stayInsideLines ? 'true' : 'false');
  }
  setTextIfChanged(
    document.getElementById('stay-inside-label'),
    prefs.stayInsideLines ? 'Inside: ON' : 'Inside: OFF'
  );

  const inkLinesBtn = document.getElementById('btn-tablet-ink-lines');
  if (inkLinesBtn) {
    const showInkBtn = prefs.tier === 'studio' && hasColoring;
    setElementHidden(inkLinesBtn, !showInkBtn);
    const lineVis = state.lineArtVisible ?? true;
    toggleClassIfChanged(inkLinesBtn, 'active', lineVis);
    setAttrIfChanged(inkLinesBtn, 'aria-pressed', lineVis ? 'true' : 'false');
    setAttrIfChanged(inkLinesBtn.querySelector('use'), 'href', lineVis ? '#icon-eye-open' : '#icon-eye-off');
  }

  setElementHidden(document.getElementById('btn-coloring-pages'), !hasColoring);

  const zoomed = zoom > 1.05;
  const zoomIconHref = zoomed ? '#icon-zoom-out' : '#icon-zoom';
  const zoomBtn = document.getElementById('btn-phone-zoom');
  if (zoomBtn) {
    setElementHidden(zoomBtn, !zoomed && !canCoverFill);
    toggleClassIfChanged(zoomBtn, 'active', zoomed);
    setAttrIfChanged(zoomBtn, 'aria-pressed', zoomed ? 'true' : 'false');
    setAttrIfChanged(zoomBtn.querySelector('use'), 'href', zoomIconHref);
  }
  const deskZoomBtn = document.getElementById('btn-desk-zoom');
  setAttrIfChanged(deskZoomBtn?.querySelector('use') ?? null, 'href', zoomIconHref);
  setTextIfChanged(
    document.getElementById('zoom-label'),
    zoomed ? 'Fit All' : canCoverFill ? 'Fill' : 'Zoom'
  );
  setTextIfChanged(
    document.getElementById('desk-zoom-label'),
    zoomed ? 'Fit All' : `${Math.round(zoom * 10) / 10}\u00d7 Fill`
  );

  const layerBadgeText = `L${layerIndex + 1}/${Math.max(1, layerCount)}`;
  setTextIfChanged(document.getElementById('layers-label'), layerBadgeText);
  setTextIfChanged(document.getElementById('quick-layers-label'), layerBadgeText);
  const quickOpBtn = document.getElementById('btn-quick-opacity');
  const quickOpLabel = document.getElementById('quick-opacity-label');
  if (quickOpBtn && quickOpLabel) {
    if (prefs.tier === 'studio') {
      setTextIfChanged(quickOpLabel, 'Size\u00b7%');
      toggleClassIfChanged(quickOpBtn, 'active', false);
    } else {
      const isSoft = prefs.brushOpacity <= 0.7;
      setTextIfChanged(quickOpLabel, isSoft ? 'Soft' : 'Bold');
      toggleClassIfChanged(quickOpBtn, 'active', isSoft);
      setAttrIfChanged(quickOpBtn, 'aria-pressed', isSoft ? 'true' : 'false');
    }
  }

  for (const rId of ['btn-top-replay', 'btn-desk-replay']) {
    const btn = document.getElementById(rId);
    if (!(btn instanceof HTMLButtonElement)) continue;
    if (btn.disabled !== !canReplay) btn.disabled = !canReplay;
    toggleClassIfChanged(btn, 'is-disabled', !canReplay);
    setAttrIfChanged(btn, 'aria-disabled', canReplay ? 'false' : 'true');
  }

  const statusLabel = document.getElementById('folio-status-label');
  if (statusLabel) {
    const symName = SYMMETRY_SHORT_NAMES[symmetryMode];
    let nextStatus = symName
      ? `${PAPER_SHORT_NAMES[prefs.activePaper]} \u00b7 ${symName}`
      : PAPER_SHORT_NAMES[prefs.activePaper];
    if (coloringPageId) {
      const title = getColoringPageById(coloringPageId)?.title ?? 'My Coloring Page';
      nextStatus = symName ? `${title} \u00b7 ${symName}` : title;
    } else if (prefs.tier === 'studio' || prefs.tier === 'create') {
      const layerText = `Layer ${layerIndex + 1} / ${Math.max(1, layerCount)}`;
      nextStatus = symName ? `${layerText} \u00b7 ${symName}` : layerText;
    }
    setTextIfChanged(statusLabel, nextStatus);
  }

  setElementHidden(document.getElementById('btn-sticker-delete'), !state.hasSelectedSticker);

  const folioHeader = document.getElementById('folio-header');
  if (folioHeader) {
    const nextHud = isPhone
      ? hasColoring || zoomed || canCoverFill || state.hasSelectedSticker
        ? 'true'
        : 'false'
      : 'true';
    if (folioHeader.dataset.hasPhoneHud !== nextHud) folioHeader.dataset.hasPhoneHud = nextHud;
  }

  for (const [id, active] of [
    ['btn-mode-color', hasColoring],
    ['btn-mode-draw', !hasColoring],
  ] as const) {
    const btn = document.getElementById(id);
    if (btn) {
      toggleClassIfChanged(btn, 'active', active);
      setAttrIfChanged(btn, 'aria-pressed', active ? 'true' : 'false');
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
  btn.dataset.swatchHex = sw.hex.toUpperCase();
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

  const allowSolidActive = prefs.activeTool !== 'rainbow_glitter' || prefs.rainbowSubMode === 'glitter';

  if (effectiveTab === 'softs') {
    const softList = SWATCH_PALETTE.filter((s) => s.tab === 'pastel' || s.tab === 'nature');
    const softHexSet = new Set(softList.map((s) => s.hex.toUpperCase()));
    if (whiteSwatch) softHexSet.add(whiteSwatch.hex.toUpperCase());

    for (const sw of softList) {
      const isActive = allowSolidActive && sw.hex.toUpperCase() === prefs.activeColor.toUpperCase();
      appendSwatchButton(rack, shell, sw, isActive, () => {
        opts.onSelectColor(sw.hex);
      });
    }
    if (whiteSwatch) {
      const isWhiteActive =
        allowSolidActive && whiteSwatch.hex.toUpperCase() === prefs.activeColor.toUpperCase();
      appendSwatchButton(rack, shell, whiteSwatch, isWhiteActive, () => {
        opts.onSelectColor(whiteSwatch.hex);
      });
    }
    const recentExtra = opts.recentColors.filter((hex) => !softHexSet.has(hex.toUpperCase())).slice(0, 3);
    recentExtra.forEach((hex, idx) => {
      const isActive = allowSolidActive && hex.toUpperCase() === prefs.activeColor.toUpperCase();
      const recSw: SwatchDef = {
        id: `recent-${idx}`,
        hex,
        label: `Recent Color ${hex}`,
        shapeHint: 'circle',
        tab: 'pastel',
      };
      appendSwatchButton(rack, shell, recSw, isActive, () => {
        opts.onSelectColor(hex);
      });
    });
  } else {
    const coreSwatches = SWATCH_PALETTE.filter((s) => s.tab === 'play');
    for (const sw of coreSwatches) {
      const isActive = allowSolidActive && sw.hex.toUpperCase() === prefs.activeColor.toUpperCase();
      appendSwatchButton(rack, shell, sw, isActive, () => {
        opts.onSelectColor(sw.hex);
      });
    }
    // 12th slot: Rainbow Swirl trigger for rainbow_glitter (Rainbow Ribbon)
    const rainbowBtn = document.createElement('button');
    rainbowBtn.type = 'button';
    const isRainbow = prefs.activeTool === 'rainbow_glitter' && prefs.rainbowSubMode === 'rainbow';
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
  if (!grid) return;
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

  const stamps =
    tier === 'play' ? [] : tier === 'studio' ? SCENE_STAMPS.slice(0, 7) : SCENE_STAMPS.slice(0, 3);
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
    ['btn-mode-color', actions.onSwitchToColorMode],
    ['btn-coloring-pages', actions.onOpenColoringBookPicker],
    ['btn-mode-fold', actions.onOpenFoldStudio],
    ['btn-mode-stickers', actions.onOpenStickerStudio],
    ['btn-tablet-stickers', actions.onOpenStickerStudio],
    ['btn-tablet-cutout', actions.onOpenFoldStudio],
    ['btn-tablet-shapes', actions.onToggleShapesPopover],
    ['btn-tablet-mirror', actions.onToggleSymmetryPopover],
    ['btn-tablet-pattern', actions.onOpenPatternStudio],
    ['btn-tablet-to-page', actions.onConvertDrawingToColoring],
    ['btn-tablet-ink-lines', () => actions.onToggleLineArt?.()],
    ['btn-quick-layers', actions.onToggleLayersPopover],
    ['btn-quick-mirror', actions.onToggleSymmetryPopover],
    ['btn-quick-shapes', actions.onToggleShapesPopover],
    ['btn-quick-pattern', actions.onOpenPatternStudio],
    ['btn-quick-opacity', () => actions.onQuickOpacityTap?.()],
    ['btn-top-replay', () => actions.onOpenCurrentReplay?.()],
    ['btn-desk-replay', () => actions.onOpenCurrentReplay?.()],
    ['btn-mode-pattern', actions.onOpenPatternStudio],
    ['btn-color-pot', actions.onToggleColorTray],
    ['btn-active-brush', actions.onToggleActiveBrushPopover],
    ['btn-close-brush-popover', actions.onClosePopovers],
    ['btn-desk-menu', actions.onToggleDeskMenu],
    ['btn-close-desk-menu', actions.onClosePopovers],
    ['btn-desk-install', () => actions.onInstallApp?.()],
    ['btn-close-install-help', () => getPwaInstallController()?.closeInstallHelpDialog()],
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
    ['btn-new-sheet', actions.onNewSheet],
    ['btn-quick-new-sheet', actions.onNewSheet],
    ['btn-sheets-ribbon', actions.onToggleSheetsRibbon],
    ['btn-drawing-to-coloring', actions.onConvertDrawingToColoring],
    ['btn-phone-zoom', actions.onTogglePhoneZoom],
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
