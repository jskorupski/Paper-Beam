import { getStarterPatternById, STARTER_PATTERNS } from '../content/starter-patterns';
import type {
  BrushToolId,
  PatternAsset,
  StarterPatternDef,
  StudioPreferences,
  StudioTier,
} from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import {
  createPatternFromRgbaBytes,
  renderStarterPatternTile,
  renderTiledPatternPreview,
} from '../render/pattern-renderer';
import { setElementHidden } from './desk-toolbar';

export const DEFAULT_PATTERN_SWATCH_ID = 'pat-polka';

const BADGE_CANVAS_PX = 24;
const GRID_THUMB_PX = 64;

export interface PatternPickerCallbacks {
  getActivePatternId: () => string | null;
  getCustomPatterns: () => readonly PatternAsset[];
  ensureCustomPatternsHydrated: () => Promise<void>;
  onSelectPattern: (patternId: string, customAsset?: PatternAsset) => void;
  onSelectSolidColor: () => void;
}

export interface ResolvedPatternPreview {
  id: string;
  label: string;
  starter?: StarterPatternDef;
  custom?: PatternAsset;
}

/** Resolves a starter or custom pattern preview spec, falling back cleanly to `pat-polka`. */
export function resolvePatternPreviewSpec(
  patternId: string,
  customPatterns: readonly PatternAsset[]
): ResolvedPatternPreview {
  const starter = getStarterPatternById(patternId);
  if (starter) {
    return { id: starter.id, label: starter.label, starter };
  }
  const custom = customPatterns.find((p) => p.id === patternId);
  if (custom) {
    return { id: custom.id, label: 'My Pattern', custom };
  }
  const fallback = getStarterPatternById(DEFAULT_PATTERN_SWATCH_ID) ?? STARTER_PATTERNS[0];
  return { id: fallback.id, label: fallback.label, starter: fallback };
}

/** Returns true only when `#brush-pattern-picker` should appear inside `#brush-popover`. */
export function resolveBrushPatternPickerVisibility(tier: StudioTier, activeTool: BrushToolId): boolean {
  return tier !== 'play' && (activeTool === 'pattern_brush' || activeTool === 'bucket');
}

/** Resolves which pattern ID a tool button's live circular `.tool-pattern-badge` should display. */
export function resolveToolPatternBadgeId(opts: {
  tier: StudioTier;
  target: 'pattern_brush' | 'bucket' | 'active_brush';
  activeTool: BrushToolId;
  activePatternId: string | null;
  lastUsedPatternId: string;
}): string | null {
  if (opts.tier === 'play') return null;
  if (opts.target === 'pattern_brush') {
    return opts.activePatternId ?? opts.lastUsedPatternId;
  }
  if (opts.target === 'bucket') {
    return opts.activePatternId;
  }
  if (opts.activeTool === 'pattern_brush') {
    return opts.activePatternId ?? opts.lastUsedPatternId;
  }
  if (opts.activeTool === 'bucket' && opts.activePatternId !== null) {
    return opts.activePatternId;
  }
  return null;
}

function drawPreviewIntoCanvas(target: HTMLCanvasElement, resolved: ResolvedPatternPreview): void {
  const ctx = target.getContext('2d');
  if (!ctx || typeof ctx.clearRect !== 'function' || typeof ctx.drawImage !== 'function') return;
  const size = Math.max(16, target.width || BADGE_CANVAS_PX);
  if (target.width !== size) target.width = size;
  if (target.height !== size) target.height = size;
  ctx.clearRect(0, 0, size, size);

  if (resolved.custom) {
    const tile = createPatternFromRgbaBytes(resolved.custom);
    renderTiledPatternPreview(target, tile, resolved.custom.tiling);
    tile.width = 0;
    tile.height = 0;
    return;
  }

  const starter = resolved.starter ?? getStarterPatternById(DEFAULT_PATTERN_SWATCH_ID);
  if (!starter) return;
  const tile = renderStarterPatternTile(starter, size);
  ctx.drawImage(tile, 0, 0, size, size);
  tile.width = 0;
  tile.height = 0;
}

function ensureToolPatternBadge(btn: HTMLElement): HTMLCanvasElement {
  const existing = btn.querySelector<HTMLCanvasElement>(':scope > .tool-pattern-badge');
  if (existing) return existing;
  const cv = document.createElement('canvas');
  cv.className = 'tool-pattern-badge';
  cv.width = BADGE_CANVAS_PX;
  cv.height = BADGE_CANVAS_PX;
  cv.setAttribute('aria-hidden', 'true');
  btn.appendChild(cv);
  return cv;
}

/**
 * Tool-owned inline pattern picker (`#brush-pattern-picker`) inside `#brush-popover`
 * and live circular `.tool-pattern-badge` previews on `Pattern`, armed `Fill`, and `#btn-active-brush`.
 */
export class PatternPickerPopover {
  private shell: HTMLElement;
  private callbacks: PatternPickerCallbacks;
  private pickerEl: HTMLElement | null = null;
  private titleEl: HTMLElement | null = null;
  private gridEl: HTMLElement | null = null;

  private lastUsedPatternId = DEFAULT_PATTERN_SWATCH_ID;
  private badgeCacheKeys = new WeakMap<HTMLCanvasElement, string>();
  private lastGridSignature = '';
  private lastSolidColor = '';

  constructor(shell: HTMLElement, callbacks: PatternPickerCallbacks) {
    this.shell = shell;
    this.callbacks = callbacks;
    this.ensureDom();
  }

  getLastUsedPatternId(): string {
    return this.lastUsedPatternId;
  }

  private ensureDom(): void {
    const brushPopover = document.getElementById('brush-popover');
    const scrollBody = brushPopover?.querySelector<HTMLElement>('.brush-scroll-body');
    if (scrollBody) {
      let picker = document.getElementById('brush-pattern-picker');
      if (!picker) {
        picker = document.createElement('section');
        picker.id = 'brush-pattern-picker';
        picker.className = 'brush-pattern-picker';
        picker.setAttribute('aria-label', 'Tool Patterns');
        picker.hidden = true;

        const head = document.createElement('div');
        head.className = 'brush-pattern-head';
        const title = document.createElement('span');
        title.id = 'brush-pattern-title';
        title.className = 'brush-pattern-title';
        title.textContent = 'Pattern \u00b7 Polka Dots';
        head.appendChild(title);

        const grid = document.createElement('div');
        grid.id = 'brush-pattern-grid';
        grid.className = 'brush-pattern-grid';
        grid.setAttribute('aria-label', 'Available Patterns');

        picker.append(head, grid);
        const pebblesRow = document.getElementById('brush-size-pebbles-row');
        if (pebblesRow && pebblesRow.parentElement === scrollBody) {
          scrollBody.insertBefore(picker, pebblesRow);
        } else {
          scrollBody.appendChild(picker);
        }
      }
      this.pickerEl = picker;
      this.titleEl = document.getElementById('brush-pattern-title');
      this.gridEl = document.getElementById('brush-pattern-grid');
    }

    for (const btn of document.querySelectorAll<HTMLElement>(
      '.tool-btn[data-tool="pattern_brush"], .tool-btn[data-tool="bucket"], #btn-active-brush'
    )) {
      ensureToolPatternBadge(btn);
    }
  }

  private resolvePatternPreview(patternId: string): ResolvedPatternPreview {
    return resolvePatternPreviewSpec(patternId, this.callbacks.getCustomPatterns());
  }

  private syncButtonBadge(btn: HTMLElement, patternId: string | null): void {
    const cv = ensureToolPatternBadge(btn);
    if (!patternId) {
      if (btn.dataset.patternArmed !== undefined) delete btn.dataset.patternArmed;
      return;
    }
    if (btn.dataset.patternArmed !== 'true') btn.dataset.patternArmed = 'true';
    const resolved = this.resolvePatternPreview(patternId);
    const cacheKey = `${resolved.id}|${resolved.custom?.createdAt ?? 0}`;
    if (this.badgeCacheKeys.get(cv) !== cacheKey) {
      this.badgeCacheKeys.set(cv, cacheKey);
      drawPreviewIntoCanvas(cv, resolved);
    }
  }

  sync(prefs: StudioPreferences, activePatternId: string | null): void {
    this.ensureDom();
    if (activePatternId !== null) {
      this.lastUsedPatternId = activePatternId;
    }

    const patBrushId = resolveToolPatternBadgeId({
      tier: prefs.tier,
      target: 'pattern_brush',
      activeTool: prefs.activeTool,
      activePatternId,
      lastUsedPatternId: this.lastUsedPatternId,
    });
    for (const btn of document.querySelectorAll<HTMLElement>('.tool-btn[data-tool="pattern_brush"]')) {
      this.syncButtonBadge(btn, patBrushId);
    }

    const bucketBadgeId = resolveToolPatternBadgeId({
      tier: prefs.tier,
      target: 'bucket',
      activeTool: prefs.activeTool,
      activePatternId,
      lastUsedPatternId: this.lastUsedPatternId,
    });
    for (const btn of document.querySelectorAll<HTMLElement>('.tool-btn[data-tool="bucket"]')) {
      this.syncButtonBadge(btn, bucketBadgeId);
    }

    const activeBrushBtn = document.getElementById('btn-active-brush');
    if (activeBrushBtn) {
      const activeBadgeId = resolveToolPatternBadgeId({
        tier: prefs.tier,
        target: 'active_brush',
        activeTool: prefs.activeTool,
        activePatternId,
        lastUsedPatternId: this.lastUsedPatternId,
      });
      this.syncButtonBadge(activeBrushBtn, activeBadgeId);
    }

    const showPicker = resolveBrushPatternPickerVisibility(prefs.tier, prefs.activeTool);
    if (!this.pickerEl) return;
    setElementHidden(this.pickerEl, !showPicker);
    if (!showPicker) {
      this.releaseGridCanvases();
      return;
    }

    const effectiveId =
      prefs.activeTool === 'pattern_brush' ? (activePatternId ?? this.lastUsedPatternId) : activePatternId;
    const titleText =
      prefs.activeTool === 'bucket'
        ? effectiveId
          ? `Fill \u00b7 ${this.resolvePatternPreview(effectiveId).label}`
          : 'Fill \u00b7 Solid Color'
        : `Pattern \u00b7 ${this.resolvePatternPreview(effectiveId ?? this.lastUsedPatternId).label}`;
    if (this.titleEl && this.titleEl.textContent !== titleText) {
      this.titleEl.textContent = titleText;
    }

    const customPatterns = this.callbacks.getCustomPatterns();
    const signature = `${prefs.activeTool}|${customPatterns.map((p) => `${p.id}:${p.createdAt}`).join(',')}`;
    if (signature !== this.lastGridSignature || (this.gridEl && this.gridEl.childElementCount === 0)) {
      this.renderGrid(prefs, activePatternId);
      return;
    }

    this.syncGridSelection(prefs, activePatternId);
  }

  onBrushPopoverOpen(prefs: StudioPreferences, activePatternId: string | null): void {
    this.sync(prefs, activePatternId);
    if (!resolveBrushPatternPickerVisibility(prefs.tier, prefs.activeTool)) return;
    void this.callbacks.ensureCustomPatternsHydrated().then(() => {
      const pop = document.getElementById('brush-popover');
      if (pop && !pop.hidden) {
        this.sync(prefs, this.callbacks.getActivePatternId());
      }
    });
  }

  private syncGridSelection(prefs: StudioPreferences, activePatternId: string | null): void {
    if (!this.gridEl) return;
    const selectedId =
      prefs.activeTool === 'pattern_brush' ? (activePatternId ?? this.lastUsedPatternId) : activePatternId;

    for (const card of this.gridEl.querySelectorAll<HTMLButtonElement>('.brush-pattern-card')) {
      const cardId = card.dataset.patternId;
      const isCardActive = cardId === 'solid' ? selectedId === null : cardId === selectedId;
      card.classList.toggle('active', isCardActive);
      card.setAttribute('aria-pressed', isCardActive ? 'true' : 'false');
    }

    if (prefs.activeColor !== this.lastSolidColor) {
      this.lastSolidColor = prefs.activeColor;
      const dot = this.gridEl.querySelector<HTMLElement>('.brush-pattern-solid-dot');
      if (dot) dot.style.setProperty('background-color', prefs.activeColor);
    }
  }

  releaseGridCanvases(): void {
    if (!this.gridEl) return;
    for (const c of Array.from(this.gridEl.querySelectorAll('canvas'))) {
      c.width = 0;
      c.height = 0;
    }
    this.gridEl.innerHTML = '';
    this.lastGridSignature = '';
  }

  private renderGrid(prefs: StudioPreferences, activePatternId: string | null): void {
    if (!this.gridEl) return;
    this.releaseGridCanvases();

    const customPatterns = this.callbacks.getCustomPatterns();
    this.lastGridSignature = `${prefs.activeTool}|${customPatterns.map((p) => `${p.id}:${p.createdAt}`).join(',')}`;
    this.lastSolidColor = prefs.activeColor;

    const selectedId =
      prefs.activeTool === 'pattern_brush' ? (activePatternId ?? this.lastUsedPatternId) : activePatternId;

    if (prefs.activeTool === 'bucket') {
      const isSolidActive = selectedId === null;
      const solidBtn = document.createElement('button');
      solidBtn.type = 'button';
      solidBtn.className = isSolidActive
        ? 'clay-btn brush-pattern-card brush-pattern-solid active'
        : 'clay-btn brush-pattern-card brush-pattern-solid';
      solidBtn.dataset.touchRole = 'primary';
      solidBtn.dataset.patternId = 'solid';
      solidBtn.setAttribute('aria-label', 'Solid Color Fill');
      solidBtn.setAttribute('aria-pressed', isSolidActive ? 'true' : 'false');

      const dot = document.createElement('span');
      dot.className = 'brush-pattern-solid-dot';
      dot.setAttribute('aria-hidden', 'true');
      dot.style.setProperty('background-color', prefs.activeColor);

      const lbl = document.createElement('span');
      lbl.className = 'cta-label';
      lbl.textContent = 'Solid';

      solidBtn.append(dot, lbl);
      bindTactileButtonTap(solidBtn, this.shell, () => {
        this.callbacks.onSelectSolidColor();
      });
      this.gridEl.appendChild(solidBtn);
    }

    customPatterns.forEach((asset, idx) => {
      const card = document.createElement('button');
      card.type = 'button';
      const isActive = asset.id === selectedId;
      card.className = isActive
        ? 'clay-btn brush-pattern-card brush-pattern-custom active'
        : 'clay-btn brush-pattern-card brush-pattern-custom';
      card.dataset.touchRole = 'primary';
      card.dataset.patternId = asset.id;
      card.dataset.patternCustom = 'true';
      card.setAttribute('aria-label', `Custom Pattern ${idx + 1}`);
      card.setAttribute('aria-pressed', isActive ? 'true' : 'false');

      const cv = document.createElement('canvas');
      cv.className = 'brush-pattern-thumb';
      cv.width = GRID_THUMB_PX;
      cv.height = GRID_THUMB_PX;
      cv.setAttribute('aria-hidden', 'true');
      drawPreviewIntoCanvas(cv, { id: asset.id, label: `Custom Pattern ${idx + 1}`, custom: asset });
      card.appendChild(cv);

      bindTactileButtonTap(card, this.shell, () => {
        this.callbacks.onSelectPattern(asset.id, asset);
      });
      this.gridEl?.appendChild(card);
    });

    for (const def of STARTER_PATTERNS) {
      const card = document.createElement('button');
      card.type = 'button';
      const isActive = def.id === selectedId;
      card.className = isActive ? 'clay-btn brush-pattern-card active' : 'clay-btn brush-pattern-card';
      card.dataset.touchRole = 'primary';
      card.dataset.patternId = def.id;
      card.setAttribute('aria-label', def.label);
      card.setAttribute('aria-pressed', isActive ? 'true' : 'false');

      const cv = document.createElement('canvas');
      cv.className = 'brush-pattern-thumb';
      cv.width = GRID_THUMB_PX;
      cv.height = GRID_THUMB_PX;
      cv.setAttribute('aria-hidden', 'true');
      drawPreviewIntoCanvas(cv, { id: def.id, label: def.label, starter: def });
      card.appendChild(cv);

      bindTactileButtonTap(card, this.shell, () => {
        this.callbacks.onSelectPattern(def.id);
      });
      this.gridEl.appendChild(card);
    }
  }
}
