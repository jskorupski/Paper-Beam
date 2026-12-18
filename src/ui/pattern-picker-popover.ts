import { getStarterPatternById, STARTER_PATTERNS } from '../content/starter-patterns';
import type { PatternAsset, StarterPatternDef } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import {
  createPatternFromRgbaBytes,
  renderStarterPatternTile,
  renderTiledPatternPreview,
} from '../render/pattern-renderer';
import { svgNode } from './desk-tool-grid';

export const DEFAULT_PATTERN_SWATCH_ID = 'pat-polka';

const SWATCH_CANVAS_PX = 48;
const POT_CANVAS_PX = 32;
const GRID_THUMB_PX = 64;

export interface PatternPickerCallbacks {
  getActivePatternId: () => string | null;
  getCustomPatterns: () => readonly PatternAsset[];
  ensureCustomPatternsHydrated: () => Promise<void>;
  onSelectPattern: (patternId: string, customAsset?: PatternAsset) => void;
  onOpenPatternMaker: () => void;
  onClosePopover: () => void;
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

function drawPreviewIntoCanvas(target: HTMLCanvasElement, resolved: ResolvedPatternPreview): void {
  const ctx = target.getContext('2d');
  if (!ctx || typeof ctx.clearRect !== 'function' || typeof ctx.drawImage !== 'function') return;
  const size = Math.max(16, target.width || SWATCH_CANVAS_PX);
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

/**
 * Persistent Create+ Pattern Swatch (`#btn-pattern-swatch`) inside `#color-tray-popover`
 * and Quick Pattern Picker Popover (`#pattern-picker-popover`) (`Wave 6`).
 */
export class PatternPickerPopover {
  private shell: HTMLElement;
  private callbacks: PatternPickerCallbacks;
  private swatchSlotEl: HTMLElement | null = null;
  private swatchBtnEl: HTMLButtonElement | null = null;
  private swatchCanvasEl: HTMLCanvasElement | null = null;
  private swatchNameEl: HTMLElement | null = null;
  private potCanvasEl: HTMLCanvasElement | null = null;
  private popoverEl: HTMLElement | null = null;
  private gridEl: HTMLElement | null = null;

  private lastUsedPatternId = DEFAULT_PATTERN_SWATCH_ID;
  private renderedSwatchKey = '';
  private renderedPotKey = '';

  constructor(shell: HTMLElement, callbacks: PatternPickerCallbacks) {
    this.shell = shell;
    this.callbacks = callbacks;
    this.ensureDom();
    this.syncSwatch(this.callbacks.getActivePatternId());
  }

  getLastUsedPatternId(): string {
    return this.lastUsedPatternId;
  }

  private ensureDom(): void {
    const colorTray = document.getElementById('color-tray-popover');
    const rack = document.getElementById('crayon-rack');
    if (colorTray && rack) {
      let slot = document.getElementById('pattern-swatch-slot');
      if (!slot) {
        slot = document.createElement('div');
        slot.id = 'pattern-swatch-slot';
        slot.className = 'pattern-swatch-slot create-only-tool';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'btn-pattern-swatch';
        btn.className = 'clay-btn pattern-swatch-btn';
        btn.dataset.touchRole = 'primary';
        btn.dataset.patternArmed = 'false';
        btn.setAttribute('aria-label', 'Pattern: Polka Dots');
        btn.setAttribute('aria-pressed', 'false');
        btn.setAttribute('aria-expanded', 'false');

        const cv = document.createElement('canvas');
        cv.id = 'pattern-swatch-canvas';
        cv.className = 'pattern-swatch-canvas';
        cv.width = SWATCH_CANVAS_PX;
        cv.height = SWATCH_CANVAS_PX;
        cv.setAttribute('aria-hidden', 'true');

        const meta = document.createElement('span');
        meta.className = 'pattern-swatch-meta';
        const kicker = document.createElement('span');
        kicker.className = 'pattern-swatch-kicker';
        kicker.textContent = 'Pattern ·';
        const nameEl = document.createElement('span');
        nameEl.id = 'pattern-swatch-name';
        nameEl.className = 'pattern-swatch-name';
        nameEl.textContent = 'Polka Dots';
        meta.append(kicker, nameEl);

        const caret = document.createElement('span');
        caret.className = 'pattern-swatch-caret';
        caret.setAttribute('aria-hidden', 'true');
        caret.textContent = '\u25be';

        btn.append(cv, meta, caret);
        slot.appendChild(btn);
        rack.insertAdjacentElement('afterend', slot);
      }
      this.swatchSlotEl = slot;
      const btn = document.getElementById('btn-pattern-swatch');
      this.swatchBtnEl = btn instanceof HTMLButtonElement ? btn : null;
      const cv = document.getElementById('pattern-swatch-canvas');
      this.swatchCanvasEl = cv instanceof HTMLCanvasElement ? cv : null;
      this.swatchNameEl = document.getElementById('pattern-swatch-name');
    }

    const potCore = document.querySelector<HTMLElement>('#btn-color-pot .paint-pot-core');
    if (potCore) {
      let potCv = document.getElementById('color-pot-pattern-canvas');
      if (!potCv) {
        const cv = document.createElement('canvas');
        cv.id = 'color-pot-pattern-canvas';
        cv.className = 'color-pot-pattern-canvas';
        cv.width = POT_CANVAS_PX;
        cv.height = POT_CANVAS_PX;
        cv.setAttribute('aria-hidden', 'true');
        potCore.appendChild(cv);
        potCv = cv;
      }
      this.potCanvasEl = potCv instanceof HTMLCanvasElement ? potCv : null;
    }

    let pop = document.getElementById('pattern-picker-popover');
    if (!pop) {
      pop = document.createElement('section');
      pop.id = 'pattern-picker-popover';
      pop.className = 'desk-popover pattern-picker-popover';
      pop.setAttribute('aria-label', 'Patterns');
      pop.hidden = true;

      const head = document.createElement('div');
      head.className = 'tray-head';
      const title = document.createElement('span');
      title.className = 'tray-title';
      title.textContent = 'Patterns';

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.id = 'btn-close-pattern-picker';
      closeBtn.className = 'clay-btn done-pill-btn';
      closeBtn.dataset.touchRole = 'primary';
      closeBtn.setAttribute('aria-label', 'Close Pattern Picker');
      const closeSvg = svgNode('svg', { class: 'btn-svg', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
      closeSvg.appendChild(svgNode('use', { href: '#icon-check' }));
      closeBtn.appendChild(closeSvg);
      bindTactileButtonTap(closeBtn, this.shell, () => this.callbacks.onClosePopover());
      head.append(title, closeBtn);

      const grid = document.createElement('div');
      grid.id = 'pattern-picker-grid';
      grid.className = 'pattern-picker-grid explicit-scroll';
      grid.dataset.allowScroll = 'y';
      grid.setAttribute('aria-label', 'Available Patterns');

      const footer = document.createElement('div');
      footer.className = 'pattern-picker-footer';
      const makeBtn = document.createElement('button');
      makeBtn.type = 'button';
      makeBtn.id = 'btn-pattern-picker-make';
      makeBtn.className = 'clay-btn pattern-picker-make-btn';
      makeBtn.dataset.touchRole = 'primary';
      makeBtn.setAttribute('aria-label', 'Make New Pattern');
      const makeSvg = svgNode('svg', { class: 'btn-svg', viewBox: '0 0 48 48', 'aria-hidden': 'true' });
      makeSvg.appendChild(svgNode('use', { href: '#icon-mode-pattern' }));
      const makeLbl = document.createElement('span');
      makeLbl.className = 'cta-label';
      makeLbl.textContent = '+ Make Pattern';
      makeBtn.append(makeSvg, makeLbl);
      bindTactileButtonTap(makeBtn, this.shell, () => this.callbacks.onOpenPatternMaker());
      footer.appendChild(makeBtn);

      pop.append(head, grid, footer);
      const workspace = document.getElementById('desk-workspace') ?? this.shell;
      workspace.appendChild(pop);
    }

    this.popoverEl = pop;
    this.gridEl = document.getElementById('pattern-picker-grid');
  }

  private resolvePatternPreview(patternId: string): ResolvedPatternPreview {
    return resolvePatternPreviewSpec(patternId, this.callbacks.getCustomPatterns());
  }

  syncSwatch(activePatternId: string | null): void {
    if (activePatternId !== null) {
      this.lastUsedPatternId = activePatternId;
    }
    const armed = activePatternId !== null;
    const previewId = activePatternId ?? this.lastUsedPatternId;
    const resolved = this.resolvePatternPreview(previewId);
    const cacheKey = `${resolved.id}|${resolved.custom?.createdAt ?? 0}`;

    if (this.swatchBtnEl) {
      this.swatchBtnEl.dataset.patternArmed = armed ? 'true' : 'false';
      this.swatchBtnEl.classList.toggle('active', armed);
      this.swatchBtnEl.setAttribute('aria-pressed', armed ? 'true' : 'false');
      this.swatchBtnEl.setAttribute(
        'aria-label',
        armed ? `Pattern: ${resolved.label} (Active)` : `Pattern: ${resolved.label}`
      );
    }
    if (this.swatchSlotEl) {
      this.swatchSlotEl.dataset.patternArmed = armed ? 'true' : 'false';
    }
    if (this.swatchNameEl && this.swatchNameEl.textContent !== resolved.label) {
      this.swatchNameEl.textContent = resolved.label;
    }
    if (this.swatchCanvasEl && cacheKey !== this.renderedSwatchKey) {
      this.renderedSwatchKey = cacheKey;
      drawPreviewIntoCanvas(this.swatchCanvasEl, resolved);
    }

    const potBtn = document.getElementById('btn-color-pot');
    if (potBtn) {
      if (armed) potBtn.dataset.patternArmed = 'true';
      else delete potBtn.dataset.patternArmed;
    }
    if (armed && this.potCanvasEl && cacheKey !== this.renderedPotKey) {
      this.renderedPotKey = cacheKey;
      drawPreviewIntoCanvas(this.potCanvasEl, resolved);
    }

    if (this.popoverEl && !this.popoverEl.hidden && this.gridEl) {
      for (const card of this.gridEl.querySelectorAll<HTMLButtonElement>('.pattern-picker-card')) {
        const isCardActive = card.dataset.patternId === activePatternId;
        card.classList.toggle('active', isCardActive);
        card.setAttribute('aria-pressed', isCardActive ? 'true' : 'false');
      }
    }
  }

  releaseGridCanvases(): void {
    if (!this.gridEl) return;
    for (const c of Array.from(this.gridEl.querySelectorAll('canvas'))) {
      c.width = 0;
      c.height = 0;
    }
    this.gridEl.innerHTML = '';
  }

  renderGrid(activePatternId: string | null): void {
    if (!this.gridEl) return;
    this.releaseGridCanvases();

    const customPatterns = this.callbacks.getCustomPatterns();
    customPatterns.forEach((asset, idx) => {
      const card = document.createElement('button');
      card.type = 'button';
      const isActive = asset.id === activePatternId;
      card.className = isActive
        ? 'clay-btn pattern-picker-card pattern-picker-custom active'
        : 'clay-btn pattern-picker-card pattern-picker-custom';
      card.dataset.touchRole = 'primary';
      card.dataset.patternId = asset.id;
      card.dataset.patternCustom = 'true';
      card.setAttribute('aria-label', `Custom Pattern ${idx + 1}`);
      card.setAttribute('aria-pressed', isActive ? 'true' : 'false');

      const cv = document.createElement('canvas');
      cv.className = 'pattern-picker-thumb';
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
      const isActive = def.id === activePatternId;
      card.className = isActive ? 'clay-btn pattern-picker-card active' : 'clay-btn pattern-picker-card';
      card.dataset.touchRole = 'primary';
      card.dataset.patternId = def.id;
      card.setAttribute('aria-label', def.label);
      card.setAttribute('aria-pressed', isActive ? 'true' : 'false');

      const cv = document.createElement('canvas');
      cv.className = 'pattern-picker-thumb';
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

  refreshIfOpen(): void {
    if (this.popoverEl && !this.popoverEl.hidden) {
      this.renderGrid(this.callbacks.getActivePatternId());
    }
  }
}
