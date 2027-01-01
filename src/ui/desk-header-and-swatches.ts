import { getColoringPageById } from '../content/coloring';
import { SWATCH_PALETTE } from '../core/color-palettes';
import type { BrushToolId, RainbowSubMode, StudioPreferences, SwatchDef, SymmetryMode } from '../core/types';
import { bindTactileButtonTap } from '../input/tactile-tap';
import {
  captureFocusWithin,
  isCompactTabletViewport,
  isLightSwatchHex,
  isPhoneViewport,
} from './a11y-focus-helpers';
import { PAPER_SHORT_NAMES, SYMMETRY_SHORT_NAMES, scheduleContainerScrollCue } from './desk-tool-grid';
import {
  setAttrIfChanged,
  setElementHidden,
  setTextIfChanged,
  toggleClassIfChanged,
} from './dom-svg-helpers';

export type PaletteTabId = 'brights' | 'softs' | 'mix';

export interface FolioHeaderState {
  prefs: StudioPreferences;
  coloringPageId: string | null;
  symmetryMode: SymmetryMode;
  layerIndex: number;
  layerCount: number;
  hasVisibleUpperLayer?: boolean;
  zoom: number;
  coverRatio?: number;
  canReplay?: boolean;
  canClear?: boolean;
  lineArtVisible?: boolean;
  isPortraitSheet?: boolean;
  hasSelectedSticker?: boolean;
}

/** Updates the contextual folio header (coloring pills, zoom/fill controls, layer badge, sticker delete). */
export function syncFolioHeaderUi(state: FolioHeaderState): void {
  const { prefs, coloringPageId, symmetryMode, layerIndex, layerCount, zoom } = state;
  const hasColoring = coloringPageId !== null;
  const isPhone = isPhoneViewport();
  const canReplay = Boolean(state.canReplay);

  const linesHidden = hasColoring && state.lineArtVisible === false;
  const stayEffectiveOn = prefs.stayInsideLines && !linesHidden;
  const stayBtn = document.getElementById('btn-stay-inside');
  if (stayBtn) {
    setElementHidden(stayBtn, !hasColoring);
    if (stayBtn instanceof HTMLButtonElement && stayBtn.disabled !== linesHidden) {
      stayBtn.disabled = linesHidden;
    }
    toggleClassIfChanged(stayBtn, 'is-disabled', linesHidden);
    setAttrIfChanged(stayBtn, 'aria-disabled', linesHidden ? 'true' : 'false');
    toggleClassIfChanged(stayBtn, 'active', stayEffectiveOn);
    setAttrIfChanged(stayBtn, 'aria-pressed', stayEffectiveOn ? 'true' : 'false');
    setAttrIfChanged(
      stayBtn,
      'aria-label',
      linesHidden ? 'No Spill paused while ink lines are hidden' : 'No Spill (Keep Brushes in Lines)'
    );
    setAttrIfChanged(
      stayBtn.querySelector('use'),
      'href',
      stayEffectiveOn ? '#icon-stay-inside' : '#icon-stay-inside-off'
    );
  }
  setTextIfChanged(
    document.getElementById('stay-inside-label'),
    linesHidden ? 'No Spill: Paused' : prefs.stayInsideLines ? 'No Spill: ON' : 'No Spill: OFF'
  );

  for (const inkLinesBtn of [
    document.getElementById('btn-tablet-ink-lines'),
    document.getElementById('btn-paper-ink-lines'),
  ]) {
    if (!inkLinesBtn) continue;
    setElementHidden(inkLinesBtn, !(prefs.tier === 'studio' && hasColoring));
    const lineVis = state.lineArtVisible ?? true;
    toggleClassIfChanged(inkLinesBtn, 'active', lineVis);
    setAttrIfChanged(inkLinesBtn, 'aria-pressed', lineVis ? 'true' : 'false');
    setAttrIfChanged(inkLinesBtn.querySelector('use'), 'href', lineVis ? '#icon-eye-open' : '#icon-eye-off');
  }
  toggleClassIfChanged(
    document.getElementById('btn-paper-sheet'),
    'has-page-tools',
    prefs.tier === 'studio' && isCompactTabletViewport() && hasColoring
  );

  const zoomed = zoom > 1.01;
  const zoomIconHref = zoomed ? '#icon-zoom-out' : '#icon-zoom';
  const zoomAria = zoomed ? 'Fit Whole Sheet on Screen' : 'Zoom In 2\u00d7';
  const zoomLabel = zoomed ? 'Fit All' : '2\u00d7 Zoom';
  for (const [id, hideUnzoomed] of [
    ['btn-phone-zoom', true],
    ['btn-desk-zoom', false],
  ] as const) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    if (hideUnzoomed) setElementHidden(btn, !zoomed);
    toggleClassIfChanged(btn, 'active', zoomed);
    setAttrIfChanged(btn, 'aria-pressed', zoomed ? 'true' : 'false');
    setAttrIfChanged(btn, 'aria-label', zoomAria);
    setAttrIfChanged(btn.querySelector('use'), 'href', zoomIconHref);
  }
  setTextIfChanged(document.getElementById('zoom-label'), zoomLabel);
  setTextIfChanged(document.getElementById('desk-zoom-label'), zoomLabel);

  const effectiveLayerCount = Math.max(1, layerCount);
  const layerBadgeText = `L${layerIndex + 1}/${effectiveLayerCount}`;
  const layerAria = `Paint Layers (Layer ${layerIndex + 1} of ${effectiveLayerCount})`;
  const nextActiveLayer = String(layerIndex + 1);
  setTextIfChanged(document.getElementById('layers-label'), layerBadgeText);
  const deskLayersBtn = document.getElementById('btn-desk-layers');
  setTextIfChanged(deskLayersBtn?.querySelector('.cta-label') ?? null, layerBadgeText);
  for (const lBtn of [document.getElementById('btn-layers'), deskLayersBtn]) {
    if (!lBtn) continue;
    setAttrIfChanged(lBtn, 'aria-label', layerAria);
    if (lBtn.dataset.activeLayer !== nextActiveLayer) lBtn.dataset.activeLayer = nextActiveLayer;
    if (state.hasVisibleUpperLayer) {
      if (lBtn.dataset.layerUnder !== 'true') lBtn.dataset.layerUnder = 'true';
    } else if (lBtn.dataset.layerUnder !== undefined) {
      delete lBtn.dataset.layerUnder;
    }
  }

  for (const rId of ['btn-top-replay', 'btn-desk-replay']) {
    const btn = document.getElementById(rId);
    if (!(btn instanceof HTMLButtonElement)) continue;
    if (btn.disabled !== !canReplay) btn.disabled = !canReplay;
    toggleClassIfChanged(btn, 'is-disabled', !canReplay);
    setAttrIfChanged(btn, 'aria-disabled', canReplay ? 'false' : 'true');
  }
  const clearBtn = document.getElementById('btn-clear-trigger');
  if (clearBtn instanceof HTMLButtonElement) {
    const canClear = state.canClear ?? true;
    if (clearBtn.disabled !== !canClear) clearBtn.disabled = !canClear;
    toggleClassIfChanged(clearBtn, 'is-disabled', !canClear);
    setAttrIfChanged(clearBtn, 'aria-disabled', canClear ? 'false' : 'true');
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
    const nextHud = isPhone ? (hasColoring || zoomed ? 'true' : 'false') : 'true';
    if (folioHeader.dataset.hasPhoneHud !== nextHud) folioHeader.dataset.hasPhoneHud = nextHud;
    const needsCompactHud = hasColoring || zoomed || prefs.tier !== 'play';
    const nextCompactHud = isCompactTabletViewport() ? (needsCompactHud ? 'true' : 'false') : 'true';
    if (folioHeader.dataset.hasCompactHud !== nextCompactHud) {
      folioHeader.dataset.hasCompactHud = nextCompactHud;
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

/** Returns true when a solid swatch in `#crayon-rack` should display its active ring. */
export function shouldHighlightSolidSwatch(
  activeTool: BrushToolId,
  rainbowSubMode: RainbowSubMode,
  hasActivePattern: boolean
): boolean {
  if (activeTool === 'rainbow_glitter' && rainbowSubMode === 'rainbow') return false;
  if (activeTool === 'pattern_brush') return false;
  if (activeTool === 'bucket' && hasActivePattern) return false;
  return true;
}

interface SwatchRackMemoState {
  tab: PaletteTabId;
  recentKey: string;
  onSelectColor: (hex: string) => void;
  onSelectRainbowSwirl: () => void;
}

const swatchRackMemo = new WeakMap<HTMLElement, SwatchRackMemoState>();

/** Renders the desktop/mobile swatch strip for Brights (with Rainbow Swirl) or Softs + recent colors. */
export function renderDeskSwatches(
  rack: HTMLElement,
  shell: HTMLElement,
  prefs: StudioPreferences,
  opts: {
    paletteTab: PaletteTabId;
    recentColors: readonly string[];
    hasActivePattern?: boolean;
    onSelectColor: (hex: string) => void;
    onSelectRainbowSwirl: () => void;
  }
): void {
  const whiteSwatch = SWATCH_PALETTE.find((s) => s.id === 'white');
  const effectiveTab: PaletteTabId =
    opts.paletteTab === 'mix' && prefs.tier !== 'studio' ? 'brights' : opts.paletteTab;

  const allowSolidActive = shouldHighlightSolidSwatch(
    prefs.activeTool,
    prefs.rainbowSubMode,
    Boolean(opts.hasActivePattern)
  );
  const targetHex = prefs.activeColor.toUpperCase();
  const isRainbow = prefs.activeTool === 'rainbow_glitter' && prefs.rainbowSubMode === 'rainbow';

  let softList: SwatchDef[] | null = null;
  let recentExtra: string[] = [];
  let recentKey = '';
  if (effectiveTab === 'softs') {
    softList = SWATCH_PALETTE.filter((s) => s.tab === 'pastel' || s.tab === 'nature');
    const softHexSet = new Set(softList.map((s) => s.hex.toUpperCase()));
    if (whiteSwatch) softHexSet.add(whiteSwatch.hex.toUpperCase());
    recentExtra = opts.recentColors.filter((hex) => !softHexSet.has(hex.toUpperCase())).slice(0, 3);
    recentKey = recentExtra.map((hex) => hex.toUpperCase()).join(',');
  }

  const prevMemo = swatchRackMemo.get(rack);
  const hasButtons = (rack.childElementCount ?? rack.children?.length ?? 0) > 0;
  if (
    prevMemo &&
    prevMemo.tab === effectiveTab &&
    prevMemo.recentKey === recentKey &&
    hasButtons &&
    typeof rack.querySelectorAll === 'function'
  ) {
    prevMemo.onSelectColor = opts.onSelectColor;
    prevMemo.onSelectRainbowSwirl = opts.onSelectRainbowSwirl;
    for (const btn of rack.querySelectorAll<HTMLButtonElement>('.swatch-btn')) {
      const active =
        btn.dataset.swatchId === 'rainbow-swirl'
          ? isRainbow
          : allowSolidActive && btn.dataset.swatchHex === targetHex;
      toggleClassIfChanged(btn, 'active', active);
      setAttrIfChanged(btn, 'aria-pressed', active ? 'true' : 'false');
    }
    return;
  }

  const memo: SwatchRackMemoState = {
    tab: effectiveTab,
    recentKey,
    onSelectColor: opts.onSelectColor,
    onSelectRainbowSwirl: opts.onSelectRainbowSwirl,
  };
  swatchRackMemo.set(rack, memo);

  const restoreFocus = captureFocusWithin(rack);
  rack.innerHTML = '';

  if (effectiveTab === 'softs' && softList) {
    for (const sw of softList) {
      const isActive = allowSolidActive && sw.hex.toUpperCase() === targetHex;
      appendSwatchButton(rack, shell, sw, isActive, () => {
        memo.onSelectColor(sw.hex);
      });
    }
    if (whiteSwatch) {
      const isWhiteActive = allowSolidActive && whiteSwatch.hex.toUpperCase() === targetHex;
      appendSwatchButton(rack, shell, whiteSwatch, isWhiteActive, () => {
        memo.onSelectColor(whiteSwatch.hex);
      });
    }
    const recentShapes: readonly SwatchDef['shapeHint'][] = ['circle', 'triangle', 'square'];
    recentExtra.forEach((hex, idx) => {
      const isActive = allowSolidActive && hex.toUpperCase() === targetHex;
      const recSw: SwatchDef = {
        id: `recent-${idx}`,
        hex,
        label: `Recent Color ${hex}`,
        shapeHint: recentShapes[idx % recentShapes.length],
        tab: 'pastel',
      };
      const recBtn = appendSwatchButton(rack, shell, recSw, isActive, () => {
        memo.onSelectColor(hex);
      });
      recBtn.dataset.swatchTone = isLightSwatchHex(hex) ? 'light' : 'dark';
    });
  } else {
    const coreSwatches = SWATCH_PALETTE.filter((s) => s.tab === 'play');
    for (const sw of coreSwatches) {
      const isActive = allowSolidActive && sw.hex.toUpperCase() === targetHex;
      appendSwatchButton(rack, shell, sw, isActive, () => {
        memo.onSelectColor(sw.hex);
      });
    }
    const rainbowBtn = document.createElement('button');
    rainbowBtn.type = 'button';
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
      memo.onSelectRainbowSwirl();
    });
    rack.appendChild(rainbowBtn);
  }

  scheduleContainerScrollCue(rack);
  restoreFocus();
}
