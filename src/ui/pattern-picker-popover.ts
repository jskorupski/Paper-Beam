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
import {
  createStrokeIcon,
  getPickerRememberedBrushes,
  isCompactTabletViewport,
  isPhoneViewport,
  setElementHidden,
} from './desk-toolbar';

export const DEFAULT_PATTERN_SWATCH_ID = 'pat-polka';
export const PATTERN_ADD_ITEM_ID = '__add__';
export const PATTERN_SOLID_ITEM_ID = 'solid';

const BADGE_CANVAS_PX = 24;
const GRID_THUMB_PX = 64;

export interface PatternPickerCallbacks {
  getActivePatternId: () => string | null;
  getCustomPatterns: () => readonly PatternAsset[];
  ensureCustomPatternsHydrated: () => Promise<void>;
  onSelectPattern: (patternId: string, customAsset?: PatternAsset) => void;
  onSelectSolidColor: () => void;
  onOpenPatternMaker: () => void;
  onTapFeedback?: () => void;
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

/** Returns fixed 2-row item capacity per page (`12` on phone landscape, `8` elsewhere). */
export function resolvePatternPickerPageSize(isPhoneLandscape: boolean): number {
  return isPhoneLandscape ? 12 : 8;
}

/** Builds ordered item IDs (`Solid` if Fill, `+ New`, custom newest-first, then starters). */
export function buildPatternPickerItemIds(
  activeTool: BrushToolId,
  customPatterns: readonly PatternAsset[]
): string[] {
  const ids: string[] = [];
  if (activeTool === 'bucket') ids.push(PATTERN_SOLID_ITEM_ID);
  ids.push(PATTERN_ADD_ITEM_ID);
  for (const p of customPatterns) ids.push(p.id);
  for (const s of STARTER_PATTERNS) ids.push(s.id);
  return ids;
}

/** Computes total page count and which zero-based page contains the active item ID. */
export function resolvePatternPickerPage(
  itemIds: readonly string[],
  activeId: string | null,
  pageSize: number
): { page: number; totalPages: number } {
  const safeSize = Math.max(1, pageSize);
  const totalPages = Math.max(1, Math.ceil(itemIds.length / safeSize));
  if (itemIds.length === 0) return { page: 0, totalPages: 1 };
  const targetId = activeId === null ? PATTERN_SOLID_ITEM_ID : activeId;
  const idx = itemIds.indexOf(targetId);
  if (idx < 0) return { page: 0, totalPages };
  return {
    page: Math.min(totalPages - 1, Math.floor(idx / safeSize)),
    totalPages,
  };
}

/** Resolves which pattern ID a tool button's live circular `.tool-pattern-badge` should display. */
export function resolveToolPatternBadgeId(opts: {
  tier: StudioTier;
  target: 'pattern_brush' | 'bucket' | 'active_brush';
  activeTool: BrushToolId;
  activePatternId: string | null;
  lastUsedPatternId: string;
  activeBrushDisplayTool?: BrushToolId;
}): string | null {
  if (opts.tier === 'play') return null;
  if (opts.target === 'pattern_brush') {
    return opts.activePatternId ?? opts.lastUsedPatternId;
  }
  if (opts.target === 'bucket') {
    return opts.activeTool === 'bucket' ? opts.activePatternId : null;
  }
  const displayTool = opts.activeBrushDisplayTool ?? opts.activeTool;
  if (displayTool === 'pattern_brush') {
    return opts.activePatternId ?? opts.lastUsedPatternId;
  }
  if (displayTool === 'bucket' && opts.activeTool === 'bucket' && opts.activePatternId !== null) {
    return opts.activePatternId;
  }
  return null;
}

function isCompactPhoneLandscape(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth > window.innerHeight && (window.innerWidth <= 699 || window.innerHeight <= 450);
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
 * Tool-owned fixed-height 2-row paged inline pattern picker (`#brush-pattern-picker`) inside
 * `#brush-popover` plus live circular `.tool-pattern-badge` previews on `Pattern`, armed `Fill`,
 * and `#btn-active-brush`.
 */
export class PatternPickerPopover {
  private shell: HTMLElement;
  private callbacks: PatternPickerCallbacks;
  private pickerEl: HTMLElement | null = null;
  private titleEl: HTMLElement | null = null;
  private gridEl: HTMLElement | null = null;
  private pagerEl: HTMLElement | null = null;
  private prevBtnEl: HTMLButtonElement | null = null;
  private nextBtnEl: HTMLButtonElement | null = null;
  private pageIndicatorEl: HTMLElement | null = null;

  private lastUsedPatternId = DEFAULT_PATTERN_SWATCH_ID;
  private currentPage = 0;
  private lastToolRendered: BrushToolId | null = null;
  private lastPageSize = 8;
  private lastCustomSig = '';
  private lastPrefs: StudioPreferences | null = null;
  private badgeCacheKeys = new WeakMap<HTMLCanvasElement, string>();
  private lastGridSignature = '';
  private lastSolidColor = '';
  private manualPagedSinceOpen = false;
  private openEpoch = 0;

  constructor(shell: HTMLElement, callbacks: PatternPickerCallbacks) {
    this.shell = shell;
    this.callbacks = callbacks;
    this.ensureDom();
  }

  getLastUsedPatternId(): string {
    return this.lastUsedPatternId;
  }

  resetLastUsedPatternId(patternId = DEFAULT_PATTERN_SWATCH_ID): void {
    this.lastUsedPatternId = patternId;
    this.currentPage = 0;
    this.lastGridSignature = '';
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

        const pager = document.createElement('div');
        pager.id = 'brush-pattern-pager';
        pager.className = 'brush-pattern-pager';
        pager.hidden = true;

        const prevBtn = document.createElement('button');
        prevBtn.type = 'button';
        prevBtn.id = 'btn-pattern-page-prev';
        prevBtn.className = 'clay-btn brush-pattern-page-btn';
        prevBtn.dataset.touchRole = 'primary';
        prevBtn.setAttribute('aria-label', 'Previous Patterns');
        prevBtn.appendChild(createStrokeIcon([['polyline', { points: '15 18 9 12 15 6' }]], '2.4'));
        bindTactileButtonTap(prevBtn, this.shell, () => this.stepPage(-1));

        const indicator = document.createElement('span');
        indicator.id = 'brush-pattern-page-indicator';
        indicator.className = 'brush-pattern-page-indicator';
        indicator.setAttribute('aria-live', 'polite');
        indicator.textContent = '1 / 2';

        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.id = 'btn-pattern-page-next';
        nextBtn.className = 'clay-btn brush-pattern-page-btn';
        nextBtn.dataset.touchRole = 'primary';
        nextBtn.setAttribute('aria-label', 'Next Patterns');
        nextBtn.appendChild(createStrokeIcon([['polyline', { points: '9 18 15 12 9 6' }]], '2.4'));
        bindTactileButtonTap(nextBtn, this.shell, () => this.stepPage(1));

        pager.append(prevBtn, indicator, nextBtn);
        picker.append(head, grid, pager);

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
      this.pagerEl = document.getElementById('brush-pattern-pager');
      const prevEl = document.getElementById('btn-pattern-page-prev');
      this.prevBtnEl = prevEl instanceof HTMLButtonElement ? prevEl : null;
      const nextEl = document.getElementById('btn-pattern-page-next');
      this.nextBtnEl = nextEl instanceof HTMLButtonElement ? nextEl : null;
      this.pageIndicatorEl = document.getElementById('brush-pattern-page-indicator');
    }

    for (const btn of document.querySelectorAll<HTMLElement>(
      '.tool-btn[data-tool="pattern_brush"], .tool-btn[data-tool="bucket"], #btn-active-brush'
    )) {
      ensureToolPatternBadge(btn);
    }
  }

  private stepPage(delta: -1 | 1): void {
    const prefs = this.lastPrefs;
    if (!prefs) return;
    const customPatterns = this.callbacks.getCustomPatterns();
    const pageSize = resolvePatternPickerPageSize(isCompactPhoneLandscape());
    const itemIds = buildPatternPickerItemIds(prefs.activeTool, customPatterns);
    const totalPages = Math.max(1, Math.ceil(itemIds.length / pageSize));
    const next = Math.max(0, Math.min(totalPages - 1, this.currentPage + delta));
    if (next === this.currentPage) return;
    this.currentPage = next;
    this.manualPagedSinceOpen = true;
    this.callbacks.onTapFeedback?.();
    this.renderGrid(prefs, this.callbacks.getActivePatternId(), customPatterns, pageSize);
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
    this.lastPrefs = prefs;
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

    const shapeArmed = document.getElementById('btn-shapes')?.dataset.shapeArmed === 'true';
    const bucketBadgeId = shapeArmed
      ? null
      : resolveToolPatternBadgeId({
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
      const displayTool: BrushToolId = isPhoneViewport()
        ? prefs.activeTool
        : isCompactTabletViewport() && (prefs.activeTool === 'bucket' || prefs.activeTool === 'eraser')
          ? getPickerRememberedBrushes().compact
          : prefs.activeTool;
      const activeBadgeId = shapeArmed
        ? null
        : resolveToolPatternBadgeId({
            tier: prefs.tier,
            target: 'active_brush',
            activeTool: prefs.activeTool,
            activePatternId,
            lastUsedPatternId: this.lastUsedPatternId,
            activeBrushDisplayTool: displayTool,
          });
      this.syncButtonBadge(activeBrushBtn, activeBadgeId);
    }

    const showPicker = resolveBrushPatternPickerVisibility(prefs.tier, prefs.activeTool);
    if (!this.pickerEl) return;
    setElementHidden(this.pickerEl, !showPicker);
    if (!showPicker) {
      this.lastToolRendered = prefs.activeTool;
      this.releaseGridCanvases();
      return;
    }

    const selectedId =
      prefs.activeTool === 'pattern_brush' ? (activePatternId ?? this.lastUsedPatternId) : activePatternId;
    const titleText =
      prefs.activeTool === 'bucket'
        ? selectedId
          ? `Fill \u00b7 ${this.resolvePatternPreview(selectedId).label}`
          : 'Fill \u00b7 Solid Color'
        : `Pattern \u00b7 ${this.resolvePatternPreview(selectedId ?? this.lastUsedPatternId).label}`;
    if (this.titleEl && this.titleEl.textContent !== titleText) {
      this.titleEl.textContent = titleText;
    }

    const customPatterns = this.callbacks.getCustomPatterns();
    const customSig = customPatterns.map((p) => `${p.id}:${p.createdAt}`).join(',');
    const pageSize = resolvePatternPickerPageSize(isCompactPhoneLandscape());
    const itemIds = buildPatternPickerItemIds(prefs.activeTool, customPatterns);

    if (
      this.lastToolRendered !== prefs.activeTool ||
      this.lastCustomSig !== customSig ||
      this.lastPageSize !== pageSize
    ) {
      this.currentPage = resolvePatternPickerPage(itemIds, selectedId, pageSize).page;
      this.lastToolRendered = prefs.activeTool;
      this.lastCustomSig = customSig;
      this.lastPageSize = pageSize;
    }

    const signature = `${prefs.activeTool}|${this.currentPage}|${pageSize}|${customSig}`;
    if (signature !== this.lastGridSignature || (this.gridEl && this.gridEl.childElementCount === 0)) {
      this.renderGrid(prefs, activePatternId, customPatterns, pageSize);
      return;
    }

    this.syncGridSelection(prefs, activePatternId);
  }

  onBrushPopoverOpen(prefs: StudioPreferences, activePatternId: string | null): void {
    this.manualPagedSinceOpen = false;
    const epoch = ++this.openEpoch;
    const initialCustom = this.callbacks.getCustomPatterns();
    const beforeSig = initialCustom.map((p) => `${p.id}:${p.createdAt}`).join(',');
    const selectedId =
      prefs.activeTool === 'pattern_brush' ? (activePatternId ?? this.lastUsedPatternId) : activePatternId;
    if (resolveBrushPatternPickerVisibility(prefs.tier, prefs.activeTool)) {
      const pageSize = resolvePatternPickerPageSize(isCompactPhoneLandscape());
      const itemIds = buildPatternPickerItemIds(prefs.activeTool, initialCustom);
      this.currentPage = resolvePatternPickerPage(itemIds, selectedId, pageSize).page;
      this.lastPageSize = pageSize;
      this.lastToolRendered = prefs.activeTool;
    }
    this.sync(prefs, activePatternId);
    if (!resolveBrushPatternPickerVisibility(prefs.tier, prefs.activeTool)) return;
    void this.callbacks.ensureCustomPatternsHydrated().then(() => {
      if (epoch !== this.openEpoch) return;
      const pop = document.getElementById('brush-popover');
      if (!pop || pop.hidden) return;
      const customPatterns = this.callbacks.getCustomPatterns();
      const afterSig = customPatterns.map((p) => `${p.id}:${p.createdAt}`).join(',');
      if (afterSig === beforeSig) return;
      const liveId = this.callbacks.getActivePatternId();
      const pageSize = resolvePatternPickerPageSize(isCompactPhoneLandscape());
      const itemIds = buildPatternPickerItemIds(prefs.activeTool, customPatterns);
      if (this.manualPagedSinceOpen) {
        const totalPages = Math.max(1, Math.ceil(itemIds.length / pageSize));
        this.currentPage = Math.max(0, Math.min(totalPages - 1, this.currentPage));
        this.lastCustomSig = afterSig;
      } else {
        const liveSelected =
          prefs.activeTool === 'pattern_brush' ? (liveId ?? this.lastUsedPatternId) : liveId;
        this.currentPage = resolvePatternPickerPage(itemIds, liveSelected, pageSize).page;
      }
      this.sync(prefs, liveId);
    });
  }

  private syncGridSelection(prefs: StudioPreferences, activePatternId: string | null): void {
    if (!this.gridEl) return;
    const selectedId =
      prefs.activeTool === 'pattern_brush' ? (activePatternId ?? this.lastUsedPatternId) : activePatternId;

    for (const card of this.gridEl.querySelectorAll<HTMLButtonElement>('.brush-pattern-card')) {
      const cardId = card.dataset.patternId;
      if (cardId === PATTERN_ADD_ITEM_ID) continue;
      const isCardActive = cardId === PATTERN_SOLID_ITEM_ID ? selectedId === null : cardId === selectedId;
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

  private syncPagerControls(totalPages: number): void {
    if (!this.pagerEl) return;
    setElementHidden(this.pagerEl, totalPages <= 1);
    if (totalPages <= 1) return;
    const pageNum = this.currentPage + 1;
    if (this.pageIndicatorEl) {
      const text = `${pageNum} / ${totalPages}`;
      if (this.pageIndicatorEl.textContent !== text) this.pageIndicatorEl.textContent = text;
    }
    if (this.prevBtnEl) {
      const atStart = this.currentPage <= 0;
      this.prevBtnEl.disabled = atStart;
      this.prevBtnEl.classList.toggle('is-disabled', atStart);
      this.prevBtnEl.setAttribute('aria-disabled', atStart ? 'true' : 'false');
    }
    if (this.nextBtnEl) {
      const atEnd = this.currentPage >= totalPages - 1;
      this.nextBtnEl.disabled = atEnd;
      this.nextBtnEl.classList.toggle('is-disabled', atEnd);
      this.nextBtnEl.setAttribute('aria-disabled', atEnd ? 'true' : 'false');
    }
  }

  private renderGrid(
    prefs: StudioPreferences,
    activePatternId: string | null,
    customPatterns: readonly PatternAsset[],
    pageSize: number
  ): void {
    if (!this.gridEl) return;
    this.releaseGridCanvases();

    const customById = new Map<string, { asset: PatternAsset; index: number }>();
    for (let index = 0; index < customPatterns.length; index++) {
      const asset = customPatterns[index];
      if (asset) customById.set(asset.id, { asset, index });
    }
    const itemIds = buildPatternPickerItemIds(prefs.activeTool, customPatterns);
    const totalPages = Math.max(1, Math.ceil(itemIds.length / pageSize));
    this.currentPage = Math.max(0, Math.min(totalPages - 1, this.currentPage));

    const customSig = customPatterns.map((p) => `${p.id}:${p.createdAt}`).join(',');
    this.lastGridSignature = `${prefs.activeTool}|${this.currentPage}|${pageSize}|${customSig}`;
    this.lastSolidColor = prefs.activeColor;

    const selectedId =
      prefs.activeTool === 'pattern_brush' ? (activePatternId ?? this.lastUsedPatternId) : activePatternId;

    const start = this.currentPage * pageSize;
    const pageItemIds = itemIds.slice(start, start + pageSize);

    for (const id of pageItemIds) {
      if (id === PATTERN_SOLID_ITEM_ID) {
        this.appendSolidCard(selectedId === null, prefs.activeColor);
        continue;
      }
      if (id === PATTERN_ADD_ITEM_ID) {
        this.appendAddCard();
        continue;
      }
      const customEntry = customById.get(id);
      if (customEntry) {
        this.appendPatternCard(
          customEntry.asset.id,
          `Custom Pattern ${customEntry.index + 1}`,
          customEntry.asset.id === selectedId,
          customEntry.asset
        );
        continue;
      }
      const starter = getStarterPatternById(id);
      if (starter) {
        this.appendPatternCard(starter.id, starter.label, starter.id === selectedId, undefined, starter);
      }
    }

    this.syncPagerControls(totalPages);
  }

  private appendSolidCard(isActive: boolean, activeHex: string): void {
    if (!this.gridEl) return;
    const solidBtn = document.createElement('button');
    solidBtn.type = 'button';
    solidBtn.className = isActive
      ? 'clay-btn brush-pattern-card brush-pattern-solid active'
      : 'clay-btn brush-pattern-card brush-pattern-solid';
    solidBtn.dataset.touchRole = 'primary';
    solidBtn.dataset.patternId = PATTERN_SOLID_ITEM_ID;
    solidBtn.setAttribute('aria-label', 'Solid Color Fill');
    solidBtn.setAttribute('aria-pressed', isActive ? 'true' : 'false');

    const dot = document.createElement('span');
    dot.className = 'brush-pattern-solid-dot';
    dot.setAttribute('aria-hidden', 'true');
    dot.style.setProperty('background-color', activeHex);

    const lbl = document.createElement('span');
    lbl.className = 'cta-label';
    lbl.textContent = 'Solid';

    solidBtn.append(dot, lbl);
    bindTactileButtonTap(solidBtn, this.shell, () => {
      this.callbacks.onSelectSolidColor();
    });
    this.gridEl.appendChild(solidBtn);
  }

  private appendAddCard(): void {
    if (!this.gridEl) return;
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.id = 'btn-brush-pattern-maker';
    addBtn.className = 'clay-btn brush-pattern-card brush-pattern-add';
    addBtn.dataset.touchRole = 'primary';
    addBtn.dataset.patternId = PATTERN_ADD_ITEM_ID;
    addBtn.setAttribute('aria-label', 'Make New Pattern');

    const plusIcon = createStrokeIcon(
      [
        ['line', { x1: '12', y1: '5', x2: '12', y2: '19' }],
        ['line', { x1: '5', y1: '12', x2: '19', y2: '12' }],
      ],
      '2.6'
    );
    const lbl = document.createElement('span');
    lbl.className = 'cta-label';
    lbl.textContent = 'New';

    addBtn.append(plusIcon, lbl);
    bindTactileButtonTap(addBtn, this.shell, () => {
      this.callbacks.onOpenPatternMaker();
    });
    this.gridEl.appendChild(addBtn);
  }

  private appendPatternCard(
    id: string,
    label: string,
    isActive: boolean,
    customAsset?: PatternAsset,
    starter?: StarterPatternDef
  ): void {
    if (!this.gridEl) return;
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `${customAsset ? 'clay-btn brush-pattern-card brush-pattern-custom' : 'clay-btn brush-pattern-card'}${isActive ? ' active' : ''}`;
    card.dataset.touchRole = 'primary';
    card.dataset.patternId = id;
    if (customAsset) card.dataset.patternCustom = 'true';
    card.setAttribute('aria-label', label);
    card.setAttribute('aria-pressed', isActive ? 'true' : 'false');

    const cv = document.createElement('canvas');
    cv.className = 'brush-pattern-thumb';
    cv.width = GRID_THUMB_PX;
    cv.height = GRID_THUMB_PX;
    cv.setAttribute('aria-hidden', 'true');
    drawPreviewIntoCanvas(cv, { id, label, custom: customAsset, starter });
    card.appendChild(cv);

    bindTactileButtonTap(card, this.shell, () => {
      this.callbacks.onSelectPattern(id, customAsset);
    });
    this.gridEl.appendChild(card);
  }
}
