import { getSwatchesForTier } from '../core/color-palettes';
import {
  getPatternTilingsForTier,
  PATTERN_TILE_SIZE,
  type PatternTilePoint,
  type PatternTileStroke,
  resolvePatternStrokeSizePx,
} from '../core/pattern-math';
import { deriveSeed } from '../core/prng';
import { compressAssetRgbaBuffer } from '../core/rle-codec';
import { type StylusPointerEventLike, StylusTelemetryTracker } from '../core/stylus-telemetry';
import type { PatternAsset, PatternTilingMode, StudioTier } from '../core/types';
import {
  attachCraftCanvasDefense,
  attachCraftWindowPointerRelease,
  CraftPalmTracker,
  didPointerDownSeeButtons,
  isCraftStuckHoverMove,
  isSafariZeroLostCapture,
  shouldIgnoreCraftPointerDown,
} from '../input/craft-canvas-guard';
import { bindTactileButtonTap } from '../input/pointer-controller';
import {
  renderCustomPatternTile,
  renderTiledPatternPreview,
  stampPatternTileDab,
} from '../render/pattern-renderer';
import {
  captureFocusWithin,
  hasOtherOpenDialog,
  isLightSwatchHex,
  prepDialogReturn,
} from './a11y-focus-helpers';
import { byId, mkEl, setAttrs } from './dom-svg-helpers';
import { ensurePatternStudioDialogShell } from './studio-dialog-shells';

const TILING_META: Record<PatternTilingMode, { label: string; short: string; icon: string }> = {
  grid: { label: 'Grid Pattern Tiling', short: 'Grid', icon: '#icon-sym-quad' },
  brick: { label: 'Brick Row Tiling', short: 'Brick', icon: '#icon-fold-acc4' },
  half_drop: { label: 'Half-Drop Column Tiling', short: 'Drop', icon: '#icon-fold-acc6' },
  kaleidoscope: { label: 'Kaleidoscope Mirror Tiling', short: 'Mirror', icon: '#icon-sym-radial8' },
};

const PATTERN_BG_SWATCHES: ReadonlyArray<{ id: string; hex: string; label: string; shapeHint: string }> = [
  { id: 'cream', hex: '#FCF9F2', label: 'Warm Cream Background', shapeHint: 'diamond' },
  { id: 'sky', hex: '#DDF3FF', label: 'Sky Blue Background', shapeHint: 'circle' },
  { id: 'mint', hex: '#DCF7E8', label: 'Mint Leaf Background', shapeHint: 'square' },
  { id: 'blush', hex: '#FFE4EC', label: 'Blush Pink Background', shapeHint: 'triangle' },
  { id: 'sun', hex: '#FFF2C2', label: 'Sunbeam Background', shapeHint: 'star' },
  { id: 'night', hex: '#1E2542', label: 'Night Sky Background', shapeHint: 'hex' },
];

const DEFAULT_PATTERN_BG = '#FCF9F2';
const DEFAULT_BRUSH_SIZE_PX = 22;

function toCoalescedPatternSample(cev: PointerEvent, parent: PointerEvent): StylusPointerEventLike {
  if (cev === parent || (cev.pointerId === parent.pointerId && Boolean(cev.pointerType))) return cev;
  return {
    pointerId: parent.pointerId,
    pointerType: cev.pointerType || parent.pointerType,
    button: cev.button,
    buttons: cev.buttons,
    pressure: cev.pressure,
  };
}

export interface PatternCommitResult {
  patternId: string;
  starterId: null;
  tiling: PatternTilingMode;
  asset: PatternAsset;
}

export interface PatternStudioCallbacks {
  onCommit: (result: PatternCommitResult) => void;
  onTapFeedback: () => void;
  onDrawFeedback?: () => void;
}

/**
 * Interactive Seamless Pattern Maker & Tiling Studio (`#pattern-studio-dialog`).
 * Provides a clean draw-from-scratch `256×256` wrap-around tile canvas, tile background tints,
 * stroke undo/clear, live `2×2` tiled preview, tier-gated tiling modes, and clean canvas teardown.
 */
export class PatternStudioModal {
  #dialog: HTMLDialogElement;
  #drawCanvas: HTMLCanvasElement;
  #previewCanvas: HTMLCanvasElement;
  #bgRowEl: HTMLElement | null;
  #colorRowEl: HTMLElement;
  #tilingRowEl: HTMLElement | null;
  #undoBtn: HTMLButtonElement | null;
  #clearBtn: HTMLButtonElement;
  #commitBtn: HTMLButtonElement;
  #tilingButtons: HTMLButtonElement[] = [];
  #shell: HTMLElement;

  #activeTier: StudioTier = 'create';
  #tiling: PatternTilingMode = 'grid';
  #activeColor = '#EE3233';
  #bgHex = DEFAULT_PATTERN_BG;
  #brushSizePx = DEFAULT_BRUSH_SIZE_PX;
  private strokes: PatternTileStroke[] = [];
  #activeStroke: PatternTileStroke | null = null;
  #activeDabCount = 0;
  private activePointerId: number | null = null;
  #activePointerType: 'touch' | 'pen' | 'mouse' | null = null;
  #downSawButtons = false;
  #cleanupWindowRelease: (() => void) | null = null;
  #palmTracker = new CraftPalmTracker();
  #telemetry = new StylusTelemetryTracker();
  #canvasAbort = new AbortController();
  #cachedDrawRect: { left: number; top: number; width: number; height: number } | null = null;
  #strokeSeq = 0;
  #commitSeq = 0;
  #lastCustomSig: string | null = null;
  #lastCustomAsset: PatternAsset | null = null;

  private onCommit: (result: PatternCommitResult) => void;
  #onTapFeedback: () => void;
  #onDrawFeedback: (() => void) | undefined;

  constructor(shell: HTMLElement, callbacks: PatternStudioCallbacks) {
    this.#shell = shell;
    this.onCommit = callbacks.onCommit;
    this.#onTapFeedback = callbacks.onTapFeedback;
    this.#onDrawFeedback = callbacks.onDrawFeedback;

    ensurePatternStudioDialogShell();
    const dlg = byId('pattern-studio-dialog');
    const drawCanvas = byId('pattern-draw-canvas');
    const previewCanvas = byId('pattern-tiled-preview');
    const colorRow = byId('pattern-color-row');
    const closeBtn = byId('btn-close-pattern-studio');
    const undoBtn = byId('btn-pattern-undo');
    const clearBtn = byId('btn-pattern-clear');
    const commitBtn = byId('btn-pattern-commit');

    if (
      !(dlg instanceof HTMLDialogElement) ||
      !(drawCanvas instanceof HTMLCanvasElement) ||
      !(previewCanvas instanceof HTMLCanvasElement) ||
      !colorRow ||
      !(closeBtn instanceof HTMLButtonElement) ||
      !(clearBtn instanceof HTMLButtonElement) ||
      !(commitBtn instanceof HTMLButtonElement)
    ) {
      throw new Error('Missing pattern studio dialog DOM elements');
    }

    this.#dialog = dlg;
    this.#drawCanvas = drawCanvas;
    this.#previewCanvas = previewCanvas;
    this.#bgRowEl = byId('pattern-bg-row');
    this.#colorRowEl = colorRow;
    this.#tilingRowEl = byId('pattern-tiling-row');
    this.#undoBtn = undoBtn instanceof HTMLButtonElement ? undoBtn : null;
    this.#clearBtn = clearBtn;
    this.#commitBtn = commitBtn;

    const staticTilingBtns = Array.from(dlg.querySelectorAll<HTMLButtonElement>('[data-pattern-tiling]'));
    if (staticTilingBtns.length > 0) {
      this.#tilingButtons = staticTilingBtns;
      for (const btn of this.#tilingButtons) {
        const mode = btn.dataset.patternTiling as PatternTilingMode | undefined;
        if (!mode) continue;
        bindTactileButtonTap(btn, this.#shell, () => this.#selectTilingMode(mode));
      }
    }

    bindTactileButtonTap(closeBtn, this.#shell, () => {
      this.#onTapFeedback();
      this.close();
    });

    if (this.#undoBtn) {
      bindTactileButtonTap(this.#undoBtn, this.#shell, () => {
        this.#undoLastStroke();
      });
    }

    bindTactileButtonTap(clearBtn, this.#shell, () => {
      if (this.strokes.length === 0 && this.#bgHex === DEFAULT_PATTERN_BG) return;
      this.#finishActiveStroke(false, false);
      this.strokes = [];
      this.#bgHex = DEFAULT_PATTERN_BG;
      this.#onTapFeedback();
      this.#renderBgRow();
      this.#redrawBoth();
      this.#syncActionButtons();
    });

    bindTactileButtonTap(commitBtn, this.#shell, () => {
      this.commitCurrentPattern();
    });

    this.#bindDrawCanvasPointers();
    window.addEventListener(
      'resize',
      () => {
        this.#cachedDrawRect = null;
      },
      { passive: true }
    );
    this.#dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.#onTapFeedback();
      this.close();
    });
    this.#dialog.addEventListener('close', () => {
      if (this.#dialog.open) return;
      if (this.#drawCanvas.width > 0) this.close();
    });
  }

  open(tier: StudioTier): void {
    if (this.#dialog.open || hasOtherOpenDialog(this.#dialog)) return;
    this.#activeTier = tier;
    const allowed = getPatternTilingsForTier(tier);
    if (allowed.length > 0 && !allowed.includes(this.#tiling)) {
      this.#tiling = allowed[0];
    }

    this.#finishActiveStroke(false, false);
    this.#palmTracker.reset();
    this.#telemetry.reset();
    this.strokes = [];
    this.#bgHex = DEFAULT_PATTERN_BG;
    this.#lastCustomSig = null;
    this.#lastCustomAsset = null;

    this.#drawCanvas.width = PATTERN_TILE_SIZE;
    this.#drawCanvas.height = PATTERN_TILE_SIZE;
    this.#previewCanvas.width = PATTERN_TILE_SIZE * 2;
    this.#previewCanvas.height = PATTERN_TILE_SIZE * 2;
    this.#cachedDrawRect = null;

    this.#renderBgRow();
    this.#renderColorRow();
    this.#syncTilingButtons();
    this.#redrawBoth();
    this.#syncActionButtons();

    if (!this.#dialog.open) {
      prepDialogReturn(this.#dialog, ['btn-dock-addons', 'btn-active-brush', 'btn-rail-brush-size']);
      this.#dialog.showModal();
    }
  }

  close(): void {
    this.#finishActiveStroke(false, false);
    this.#palmTracker.reset();
    this.#telemetry.reset();
    this.strokes = [];
    this.#drawCanvas.width = 0;
    this.#drawCanvas.height = 0;
    this.#previewCanvas.width = 0;
    this.#previewCanvas.height = 0;
    if (this.#dialog.open) {
      this.#dialog.close();
    }
  }

  #syncActionButtons(): void {
    const hasStrokes = this.strokes.length > 0;
    const hasTileContent = hasStrokes || this.#bgHex !== DEFAULT_PATTERN_BG;
    if (this.#undoBtn) {
      this.#undoBtn.disabled = !hasStrokes;
      this.#undoBtn.classList.toggle('is-disabled', !hasStrokes);
      this.#undoBtn.setAttribute('aria-disabled', hasStrokes ? 'false' : 'true');
    }
    this.#clearBtn.disabled = !hasTileContent;
    this.#clearBtn.classList.toggle('is-disabled', !hasTileContent);
    this.#clearBtn.setAttribute('aria-disabled', hasTileContent ? 'false' : 'true');

    this.#commitBtn.disabled = !hasTileContent;
    this.#commitBtn.classList.toggle('is-disabled', !hasTileContent);
    this.#commitBtn.setAttribute('aria-disabled', hasTileContent ? 'false' : 'true');
  }

  #undoLastStroke(): void {
    if (this.strokes.length === 0) return;
    this.strokes.pop();
    this.#onTapFeedback();
    this.#redrawBoth();
    this.#syncActionButtons();
  }

  #selectTilingMode(mode: PatternTilingMode): void {
    const allowed = getPatternTilingsForTier(this.#activeTier);
    if (!allowed.includes(mode)) return;
    this.#tiling = mode;
    this.#onTapFeedback();
    this.#syncTilingButtons();
    this.#redrawBoth();
  }

  #renderBgRow(): void {
    const container = this.#bgRowEl;
    if (!container) return;
    const restoreFocus = captureFocusWithin(container);
    container.innerHTML = '';

    const label = mkEl('span', 'pattern-bg-label', 'Tile');
    container.appendChild(label);

    for (const bg of PATTERN_BG_SWATCHES) {
      const btn = mkEl('button');
      btn.type = 'button';
      const active = bg.hex.toUpperCase() === this.#bgHex.toUpperCase();
      btn.className = active ? 'swatch-btn pattern-bg-btn active' : 'swatch-btn pattern-bg-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.patternBg = bg.id;
      btn.dataset.shapeHint = bg.shapeHint;
      btn.dataset.swatchTone = isLightSwatchHex(bg.hex) ? 'light' : 'dark';
      setAttrs(btn, { 'aria-label': bg.label, 'aria-pressed': active ? 'true' : 'false' });
      btn.style.setProperty('background', bg.hex);

      bindTactileButtonTap(btn, this.#shell, () => {
        this.#bgHex = bg.hex;
        this.#onTapFeedback();
        this.#renderBgRow();
        this.#redrawBoth();
        this.#syncActionButtons();
      });
      container.appendChild(btn);
    }
    restoreFocus();
  }

  #renderColorRow(): void {
    const restoreFocus = captureFocusWithin(this.#colorRowEl);
    this.#colorRowEl.innerHTML = '';
    const swatches = getSwatchesForTier(this.#activeTier);
    if (!swatches.some((s) => s.hex === this.#activeColor)) {
      this.#activeColor = swatches[0]?.hex ?? '#EE3233';
    }

    for (const swatch of swatches) {
      const btn = mkEl('button');
      btn.type = 'button';
      const active = swatch.hex === this.#activeColor;
      btn.className = active ? 'swatch-btn pattern-color-btn active' : 'swatch-btn pattern-color-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.swatchId = swatch.id;
      btn.dataset.shapeHint = swatch.shapeHint;
      btn.dataset.patternColor = swatch.hex;
      setAttrs(btn, { 'aria-label': swatch.label, 'aria-pressed': active ? 'true' : 'false' });
      btn.style.setProperty('background', swatch.hex);

      bindTactileButtonTap(btn, this.#shell, () => {
        this.#activeColor = swatch.hex;
        this.#onTapFeedback();
        this.#renderColorRow();
      });
      this.#colorRowEl.appendChild(btn);
    }
    restoreFocus();
  }

  #syncTilingButtons(): void {
    const allowed = getPatternTilingsForTier(this.#activeTier);
    if (this.#tilingRowEl && this.#tilingButtons.length < allowed.length) {
      this.#tilingButtons = [];
      this.#tilingRowEl.innerHTML = '';
      for (const mode of allowed) {
        const btn = mkEl('button');
        btn.type = 'button';
        btn.className = 'clay-btn pattern-tiling-btn';
        btn.dataset.touchRole = 'primary';
        btn.dataset.patternTiling = mode;
        btn.setAttribute('aria-label', TILING_META[mode].label);

        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        setAttrs(svg, { class: 'btn-svg', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', TILING_META[mode].icon);
        svg.appendChild(use);
        const span = mkEl('span', 'cta-label', TILING_META[mode].short);
        btn.append(svg, span);

        bindTactileButtonTap(btn, this.#shell, () => this.#selectTilingMode(mode));
        this.#tilingRowEl.appendChild(btn);
        this.#tilingButtons.push(btn);
      }
    }

    for (const btn of this.#tilingButtons) {
      const mode = btn.dataset.patternTiling as PatternTilingMode | undefined;
      if (!mode) continue;
      const isAllowed = allowed.includes(mode);
      const isActive = mode === this.#tiling;
      btn.hidden = !isAllowed;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }
  }

  #clientToTile(clientX: number, clientY: number): { x: number; y: number } {
    let rect = this.#cachedDrawRect;
    if (!rect) {
      const measured = this.#drawCanvas.getBoundingClientRect();
      rect = { left: measured.left, top: measured.top, width: measured.width, height: measured.height };
      if (rect.width > 0 && rect.height > 0) this.#cachedDrawRect = rect;
    }
    const nx = (clientX - rect.left) / Math.max(1, rect.width);
    const ny = (clientY - rect.top) / Math.max(1, rect.height);
    return {
      x: Math.max(0, Math.min(PATTERN_TILE_SIZE, Math.round(nx * PATTERN_TILE_SIZE * 4) / 4)),
      y: Math.max(0, Math.min(PATTERN_TILE_SIZE, Math.round(ny * PATTERN_TILE_SIZE * 4) / 4)),
    };
  }

  #finishActiveStroke(commit: boolean, redraw: boolean): void {
    const pid = this.activePointerId;
    const pType = this.#activePointerType;
    this.#cleanupWindowRelease?.();
    this.#cleanupWindowRelease = null;
    if (pid !== null) {
      if (pType === 'pen') this.#palmTracker.recordPenContactEnd(pid, performance.now());
      this.#telemetry.delete(pid);
    }
    this.activePointerId = null;
    this.#activePointerType = null;
    this.#downSawButtons = false;
    if (commit && this.#activeStroke) {
      this.strokes.push(this.#activeStroke);
    }
    this.#activeStroke = null;
    this.#cachedDrawRect = null;
    if (redraw) {
      this.#redrawBoth();
      this.#syncActionButtons();
    }
  }

  #bindDrawCanvasPointers(): void {
    const { signal } = this.#canvasAbort;
    attachCraftCanvasDefense(this.#drawCanvas, signal);

    this.#drawCanvas.addEventListener(
      'pointerdown',
      (e) => {
        if (this.#drawCanvas.width <= 0 || shouldIgnoreCraftPointerDown(e)) return;
        const nowMs = performance.now();
        if (this.#palmTracker.isTouchBlocked(e, nowMs)) return;
        if (this.activePointerId !== null) {
          if (this.#palmTracker.shouldPenPreemptTouch(e, this.activePointerId, this.#activePointerType)) {
            this.#finishActiveStroke(false, true);
          } else {
            return;
          }
        }
        const norm = this.#telemetry.normalize(e, { isPointerDown: true });
        const isErase =
          norm.pointerType === 'pen' && (norm.buttonMode === 'eraser_tail' || norm.buttonMode === 'barrel');
        if (isErase && this.strokes.length === 0) {
          this.#telemetry.delete(e.pointerId);
          this.#palmTracker.recordPenContactStart(e.pointerId, nowMs);
          this.#palmTracker.recordPenContactEnd(e.pointerId, nowMs);
          return;
        }
        if (norm.pointerType === 'pen') {
          this.#palmTracker.recordPenContactStart(e.pointerId, nowMs);
        }
        try {
          this.#drawCanvas.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic test pointers
        }
        this.#cachedDrawRect = null;
        const basePt = this.#clientToTile(e.clientX, e.clientY);
        const pt0: PatternTilePoint =
          norm.pointerType === 'pen' && norm.hasRealPressure ? { ...basePt, p: norm.pressure } : basePt;
        const seed = deriveSeed(9001, ++this.#strokeSeq);
        this.activePointerId = e.pointerId;
        this.#activePointerType = norm.pointerType;
        this.#downSawButtons = didPointerDownSeeButtons(e);
        this.#activeDabCount = 0;
        this.#activeStroke = {
          points: [pt0],
          color: this.#activeColor,
          sizePx: this.#brushSizePx,
          seed,
          ...(isErase ? { erase: true } : {}),
        };
        this.#cleanupWindowRelease = attachCraftWindowPointerRelease(
          e.pointerId,
          () => this.#finishActiveStroke(true, true),
          () => this.#finishActiveStroke(false, true)
        );
        this.#stampLiveDab(pt0.x, pt0.y, resolvePatternStrokeSizePx(this.#activeStroke.sizePx, pt0.p));
        this.#updateLiveTiledPreview();
        this.#onDrawFeedback?.();
      },
      { signal }
    );

    this.#drawCanvas.addEventListener(
      'pointermove',
      (e) => {
        if (this.activePointerId !== e.pointerId || !this.#activeStroke) return;
        if (
          isCraftStuckHoverMove(e, this.#downSawButtons) ||
          (e.pointerType === 'mouse' && e.buttons === 0)
        ) {
          this.#finishActiveStroke(true, true);
          return;
        }
        if (this.#activePointerType === 'pen') {
          this.#palmTracker.refreshPenContact(e.pointerId, performance.now());
        }
        const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
        const list = events.length > 0 ? events : [e];
        let drewAny = false;
        for (const cev of list) {
          const cx = Number.isFinite(cev.clientX) ? cev.clientX : e.clientX;
          const cy = Number.isFinite(cev.clientY) ? cev.clientY : e.clientY;
          const norm = this.#telemetry.normalize(toCoalescedPatternSample(cev, e), {
            isHover: false,
            fallbackEvent: e,
          });
          const basePt = this.#clientToTile(cx, cy);
          const pt: PatternTilePoint =
            norm.pointerType === 'pen' && norm.hasRealPressure ? { ...basePt, p: norm.pressure } : basePt;
          const prev = this.#activeStroke.points[this.#activeStroke.points.length - 1];
          const dist = prev ? Math.hypot(pt.x - prev.x, pt.y - prev.y) : 0;
          if (dist < 2) continue;

          const step = Math.max(2, this.#activeStroke.sizePx * 0.28);
          const count = Math.max(1, Math.ceil(dist / step));
          if (prev) {
            const hasPressure = prev.p !== undefined || pt.p !== undefined;
            const prevP = prev.p !== undefined && Number.isFinite(prev.p) && prev.p > 0 ? prev.p : 0.5;
            const currP = pt.p !== undefined && Number.isFinite(pt.p) && pt.p > 0 ? pt.p : 0.5;
            for (let k = 1; k <= count; k++) {
              const t = k / count;
              const segSizePx = hasPressure
                ? resolvePatternStrokeSizePx(this.#activeStroke.sizePx, prevP + (currP - prevP) * t)
                : this.#activeStroke.sizePx;
              this.#stampLiveDab(prev.x + (pt.x - prev.x) * t, prev.y + (pt.y - prev.y) * t, segSizePx);
            }
          }
          this.#activeStroke.points.push(pt);
          drewAny = true;
        }
        if (drewAny) this.#updateLiveTiledPreview();
      },
      { signal }
    );

    this.#drawCanvas.addEventListener(
      'pointerup',
      (e) => {
        if (this.activePointerId === e.pointerId) this.#finishActiveStroke(true, true);
      },
      { signal }
    );
    this.#drawCanvas.addEventListener(
      'pointercancel',
      (e) => {
        if (this.activePointerId === e.pointerId) this.#finishActiveStroke(false, true);
      },
      { signal }
    );
    this.#drawCanvas.addEventListener(
      'lostpointercapture',
      (e) => {
        if (this.activePointerId !== e.pointerId || isSafariZeroLostCapture(e)) return;
        this.#finishActiveStroke(true, true);
      },
      { signal }
    );
  }

  #stampLiveDab(x: number, y: number, sizePx: number): void {
    const stroke = this.#activeStroke;
    if (!stroke) return;
    const ctx = this.#drawCanvas.getContext('2d');
    if (!ctx) return;
    this.#activeDabCount += 1;
    stampPatternTileDab(
      ctx,
      x,
      y,
      stroke.erase ? this.#bgHex : stroke.color,
      sizePx,
      deriveSeed(stroke.seed, this.#activeDabCount),
      this.#tiling,
      PATTERN_TILE_SIZE
    );
  }

  #updateLiveTiledPreview(): void {
    renderTiledPatternPreview(this.#previewCanvas, this.#drawCanvas, this.#tiling);
  }

  #redrawBoth(): void {
    if (this.#drawCanvas.width <= 0 || this.#previewCanvas.width <= 0) return;
    const drawCtx = this.#drawCanvas.getContext('2d');
    if (!drawCtx) return;

    const built = renderCustomPatternTile(this.#tiling, this.#bgHex, this.strokes, PATTERN_TILE_SIZE);
    drawCtx.clearRect(0, 0, PATTERN_TILE_SIZE, PATTERN_TILE_SIZE);
    drawCtx.drawImage(built, 0, 0);
    built.width = 0;
    built.height = 0;

    this.#updateLiveTiledPreview();
  }

  private commitCurrentPattern(): void {
    if (!this.#dialog.open) return;
    if (this.#activeStroke) {
      this.#finishActiveStroke(true, false);
    }
    if (this.strokes.length === 0 && this.#bgHex === DEFAULT_PATTERN_BG) return;

    const effectiveTiling = this.#tiling;
    const tile = renderCustomPatternTile(effectiveTiling, this.#bgHex, this.strokes, PATTERN_TILE_SIZE);
    const tileCtx = tile.getContext('2d');
    if (!tileCtx) {
      tile.width = 0;
      tile.height = 0;
      return;
    }
    const img = tileCtx.getImageData(0, 0, PATTERN_TILE_SIZE, PATTERN_TILE_SIZE);
    const rgbaBytes = compressAssetRgbaBuffer(img.data);
    tile.width = 0;
    tile.height = 0;

    const customSig = `${effectiveTiling}|${this.#bgHex}|${JSON.stringify(this.strokes)}`;
    if (customSig === this.#lastCustomSig && this.#lastCustomAsset) {
      const cached = this.#lastCustomAsset;
      this.#onTapFeedback();
      this.close();
      this.onCommit({ patternId: cached.id, starterId: null, tiling: cached.tiling, asset: cached });
      return;
    }

    const patternId = `pat-custom-${Date.now()}-${++this.#commitSeq}`;
    const asset: PatternAsset = {
      id: patternId,
      createdAt: Date.now(),
      trayVisible: true,
      width: PATTERN_TILE_SIZE,
      height: PATTERN_TILE_SIZE,
      tiling: effectiveTiling,
      rgbaBytes,
    };
    this.#lastCustomSig = customSig;
    this.#lastCustomAsset = asset;

    this.#onTapFeedback();
    this.close();
    this.onCommit({
      patternId,
      starterId: null,
      tiling: effectiveTiling,
      asset,
    });
  }
}
