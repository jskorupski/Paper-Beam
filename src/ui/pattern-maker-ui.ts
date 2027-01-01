import { getSwatchesForTier } from '../core/color-palettes';
import { getPatternTilingsForTier, PATTERN_TILE_SIZE, type PatternTileStroke } from '../core/pattern-math';
import { deriveSeed } from '../core/prng';
import { compressAssetRgbaBuffer } from '../core/rle-codec';
import type { PatternAsset, PatternTilingMode, StudioTier } from '../core/types';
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
  private dialog: HTMLDialogElement;
  private drawCanvas: HTMLCanvasElement;
  private previewCanvas: HTMLCanvasElement;
  private bgRowEl: HTMLElement | null;
  private colorRowEl: HTMLElement;
  private tilingRowEl: HTMLElement | null;
  private undoBtn: HTMLButtonElement | null;
  private clearBtn: HTMLButtonElement;
  private commitBtn: HTMLButtonElement;
  private tilingButtons: HTMLButtonElement[] = [];
  private shell: HTMLElement;

  private activeTier: StudioTier = 'create';
  private tiling: PatternTilingMode = 'grid';
  private activeColor = '#EE3233';
  private bgHex = DEFAULT_PATTERN_BG;
  private brushSizePx = DEFAULT_BRUSH_SIZE_PX;
  private strokes: PatternTileStroke[] = [];
  private activeStroke: PatternTileStroke | null = null;
  private activeDabCount = 0;
  private activePointerId: number | null = null;
  private cachedDrawRect: { left: number; top: number; width: number; height: number } | null = null;
  private strokeSeq = 0;
  private commitSeq = 0;
  private lastCustomSig: string | null = null;
  private lastCustomAsset: PatternAsset | null = null;

  private onCommit: (result: PatternCommitResult) => void;
  private onTapFeedback: () => void;
  private onDrawFeedback: (() => void) | undefined;

  constructor(shell: HTMLElement, callbacks: PatternStudioCallbacks) {
    this.shell = shell;
    this.onCommit = callbacks.onCommit;
    this.onTapFeedback = callbacks.onTapFeedback;
    this.onDrawFeedback = callbacks.onDrawFeedback;

    ensurePatternStudioDialogShell();
    const dlg = document.getElementById('pattern-studio-dialog');
    const drawCanvas = document.getElementById('pattern-draw-canvas');
    const previewCanvas = document.getElementById('pattern-tiled-preview');
    const colorRow = document.getElementById('pattern-color-row');
    const closeBtn = document.getElementById('btn-close-pattern-studio');
    const undoBtn = document.getElementById('btn-pattern-undo');
    const clearBtn = document.getElementById('btn-pattern-clear');
    const commitBtn = document.getElementById('btn-pattern-commit');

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

    this.dialog = dlg;
    this.drawCanvas = drawCanvas;
    this.previewCanvas = previewCanvas;
    this.bgRowEl = document.getElementById('pattern-bg-row');
    this.colorRowEl = colorRow;
    this.tilingRowEl = document.getElementById('pattern-tiling-row');
    this.undoBtn = undoBtn instanceof HTMLButtonElement ? undoBtn : null;
    this.clearBtn = clearBtn;
    this.commitBtn = commitBtn;

    const staticTilingBtns = Array.from(dlg.querySelectorAll<HTMLButtonElement>('[data-pattern-tiling]'));
    if (staticTilingBtns.length > 0) {
      this.tilingButtons = staticTilingBtns;
      for (const btn of this.tilingButtons) {
        const mode = btn.dataset.patternTiling as PatternTilingMode | undefined;
        if (!mode) continue;
        bindTactileButtonTap(btn, this.shell, () => this.selectTilingMode(mode));
      }
    }

    bindTactileButtonTap(closeBtn, this.shell, () => {
      this.onTapFeedback();
      this.close();
    });

    if (this.undoBtn) {
      bindTactileButtonTap(this.undoBtn, this.shell, () => {
        this.undoLastStroke();
      });
    }

    bindTactileButtonTap(clearBtn, this.shell, () => {
      if (this.strokes.length === 0 && this.bgHex === DEFAULT_PATTERN_BG) return;
      this.activePointerId = null;
      this.strokes = [];
      this.activeStroke = null;
      this.bgHex = DEFAULT_PATTERN_BG;
      this.onTapFeedback();
      this.renderBgRow();
      this.redrawBoth();
      this.syncActionButtons();
    });

    bindTactileButtonTap(commitBtn, this.shell, () => {
      this.commitCurrentPattern();
    });

    this.bindDrawCanvasPointers();
    window.addEventListener(
      'resize',
      () => {
        this.cachedDrawRect = null;
      },
      { passive: true }
    );
    this.dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.onTapFeedback();
      this.close();
    });
    this.dialog.addEventListener('close', () => {
      if (this.drawCanvas.width > 0) this.close();
    });
  }

  open(tier: StudioTier): void {
    if (this.dialog.open || hasOtherOpenDialog(this.dialog)) return;
    this.activeTier = tier;
    const allowed = getPatternTilingsForTier(tier);
    if (allowed.length > 0 && !allowed.includes(this.tiling)) {
      this.tiling = allowed[0];
    }

    this.strokes = [];
    this.activeStroke = null;
    this.bgHex = DEFAULT_PATTERN_BG;
    this.lastCustomSig = null;
    this.lastCustomAsset = null;

    this.drawCanvas.width = PATTERN_TILE_SIZE;
    this.drawCanvas.height = PATTERN_TILE_SIZE;
    this.previewCanvas.width = PATTERN_TILE_SIZE * 2;
    this.previewCanvas.height = PATTERN_TILE_SIZE * 2;
    this.cachedDrawRect = null;

    this.renderBgRow();
    this.renderColorRow();
    this.syncTilingButtons();
    this.redrawBoth();
    this.syncActionButtons();

    if (!this.dialog.open) {
      prepDialogReturn(this.dialog, ['btn-dock-addons', 'btn-active-brush', 'btn-rail-brush-size']);
      this.dialog.showModal();
    }
  }

  close(): void {
    this.activePointerId = null;
    this.strokes = [];
    this.activeStroke = null;
    this.cachedDrawRect = null;
    this.drawCanvas.width = 0;
    this.drawCanvas.height = 0;
    this.previewCanvas.width = 0;
    this.previewCanvas.height = 0;
    if (this.dialog.open) {
      this.dialog.close();
    }
  }

  private syncActionButtons(): void {
    const hasStrokes = this.strokes.length > 0;
    const hasTileContent = hasStrokes || this.bgHex !== DEFAULT_PATTERN_BG;
    if (this.undoBtn) {
      this.undoBtn.disabled = !hasStrokes;
      this.undoBtn.classList.toggle('is-disabled', !hasStrokes);
      this.undoBtn.setAttribute('aria-disabled', hasStrokes ? 'false' : 'true');
    }
    this.clearBtn.disabled = !hasTileContent;
    this.clearBtn.classList.toggle('is-disabled', !hasTileContent);
    this.clearBtn.setAttribute('aria-disabled', hasTileContent ? 'false' : 'true');

    this.commitBtn.disabled = !hasTileContent;
    this.commitBtn.classList.toggle('is-disabled', !hasTileContent);
    this.commitBtn.setAttribute('aria-disabled', hasTileContent ? 'false' : 'true');
  }

  private undoLastStroke(): void {
    if (this.strokes.length === 0) return;
    this.strokes.pop();
    this.onTapFeedback();
    this.redrawBoth();
    this.syncActionButtons();
  }

  private selectTilingMode(mode: PatternTilingMode): void {
    const allowed = getPatternTilingsForTier(this.activeTier);
    if (!allowed.includes(mode)) return;
    this.tiling = mode;
    this.onTapFeedback();
    this.syncTilingButtons();
    this.redrawBoth();
  }

  private renderBgRow(): void {
    const container = this.bgRowEl;
    if (!container) return;
    const restoreFocus = captureFocusWithin(container);
    container.innerHTML = '';

    const label = document.createElement('span');
    label.className = 'pattern-bg-label';
    label.textContent = 'Tile';
    container.appendChild(label);

    for (const bg of PATTERN_BG_SWATCHES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = bg.hex.toUpperCase() === this.bgHex.toUpperCase();
      btn.className = active ? 'swatch-btn pattern-bg-btn active' : 'swatch-btn pattern-bg-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.patternBg = bg.id;
      btn.dataset.shapeHint = bg.shapeHint;
      btn.dataset.swatchTone = isLightSwatchHex(bg.hex) ? 'light' : 'dark';
      btn.setAttribute('aria-label', bg.label);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.style.setProperty('background', bg.hex);

      bindTactileButtonTap(btn, this.shell, () => {
        this.bgHex = bg.hex;
        this.onTapFeedback();
        this.renderBgRow();
        this.redrawBoth();
        this.syncActionButtons();
      });
      container.appendChild(btn);
    }
    restoreFocus();
  }

  private renderColorRow(): void {
    const restoreFocus = captureFocusWithin(this.colorRowEl);
    this.colorRowEl.innerHTML = '';
    const swatches = getSwatchesForTier(this.activeTier);
    if (!swatches.some((s) => s.hex === this.activeColor)) {
      this.activeColor = swatches[0]?.hex ?? '#EE3233';
    }

    for (const swatch of swatches) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = swatch.hex === this.activeColor;
      btn.className = active ? 'swatch-btn pattern-color-btn active' : 'swatch-btn pattern-color-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.swatchId = swatch.id;
      btn.dataset.shapeHint = swatch.shapeHint;
      btn.dataset.patternColor = swatch.hex;
      btn.setAttribute('aria-label', swatch.label);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.style.setProperty('background', swatch.hex);

      bindTactileButtonTap(btn, this.shell, () => {
        this.activeColor = swatch.hex;
        this.onTapFeedback();
        this.renderColorRow();
      });
      this.colorRowEl.appendChild(btn);
    }
    restoreFocus();
  }

  private syncTilingButtons(): void {
    const allowed = getPatternTilingsForTier(this.activeTier);
    if (this.tilingRowEl && this.tilingButtons.length < allowed.length) {
      this.tilingButtons = [];
      this.tilingRowEl.innerHTML = '';
      for (const mode of allowed) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'clay-btn pattern-tiling-btn';
        btn.dataset.touchRole = 'primary';
        btn.dataset.patternTiling = mode;
        btn.setAttribute('aria-label', TILING_META[mode].label);

        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'btn-svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', TILING_META[mode].icon);
        svg.appendChild(use);
        const span = document.createElement('span');
        span.className = 'cta-label';
        span.textContent = TILING_META[mode].short;
        btn.append(svg, span);

        bindTactileButtonTap(btn, this.shell, () => this.selectTilingMode(mode));
        this.tilingRowEl.appendChild(btn);
        this.tilingButtons.push(btn);
      }
    }

    for (const btn of this.tilingButtons) {
      const mode = btn.dataset.patternTiling as PatternTilingMode | undefined;
      if (!mode) continue;
      const isAllowed = allowed.includes(mode);
      const isActive = mode === this.tiling;
      btn.hidden = !isAllowed;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }
  }

  private clientToTile(clientX: number, clientY: number): { x: number; y: number } {
    let rect = this.cachedDrawRect;
    if (!rect) {
      const measured = this.drawCanvas.getBoundingClientRect();
      rect = { left: measured.left, top: measured.top, width: measured.width, height: measured.height };
      if (rect.width > 0 && rect.height > 0) this.cachedDrawRect = rect;
    }
    const nx = (clientX - rect.left) / Math.max(1, rect.width);
    const ny = (clientY - rect.top) / Math.max(1, rect.height);
    return {
      x: Math.max(0, Math.min(PATTERN_TILE_SIZE, Math.round(nx * PATTERN_TILE_SIZE * 4) / 4)),
      y: Math.max(0, Math.min(PATTERN_TILE_SIZE, Math.round(ny * PATTERN_TILE_SIZE * 4) / 4)),
    };
  }

  private bindDrawCanvasPointers(): void {
    const endStroke = (e: PointerEvent, commit: boolean) => {
      if (this.activePointerId !== e.pointerId) return;
      this.activePointerId = null;
      this.cachedDrawRect = null;
      if (commit && this.activeStroke) {
        this.strokes.push(this.activeStroke);
      }
      this.activeStroke = null;
      this.redrawBoth();
      this.syncActionButtons();
    };

    this.drawCanvas.addEventListener('pointerdown', (e) => {
      if (this.drawCanvas.width <= 0 || this.activePointerId !== null) return;
      if (e.button > 0) return;
      try {
        this.drawCanvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic test pointers
      }
      this.cachedDrawRect = null;
      const pt = this.clientToTile(e.clientX, e.clientY);
      const seed = deriveSeed(9001, ++this.strokeSeq);
      this.activePointerId = e.pointerId;
      this.activeDabCount = 0;
      this.activeStroke = {
        points: [pt],
        color: this.activeColor,
        sizePx: this.brushSizePx,
        seed,
      };
      this.stampLiveDab(pt.x, pt.y);
      this.updateLiveTiledPreview();
      this.onDrawFeedback?.();
    });

    this.drawCanvas.addEventListener('pointermove', (e) => {
      if (this.activePointerId !== e.pointerId || !this.activeStroke) return;
      if (e.pointerType === 'mouse' && e.buttons === 0) {
        endStroke(e, true);
        return;
      }
      const pt = this.clientToTile(e.clientX, e.clientY);
      const prev = this.activeStroke.points[this.activeStroke.points.length - 1];
      const dist = prev ? Math.hypot(pt.x - prev.x, pt.y - prev.y) : 0;
      if (dist < 2) return;

      const step = Math.max(2, this.brushSizePx * 0.28);
      const count = Math.max(1, Math.ceil(dist / step));
      if (prev) {
        for (let k = 1; k <= count; k++) {
          const t = k / count;
          this.stampLiveDab(prev.x + (pt.x - prev.x) * t, prev.y + (pt.y - prev.y) * t);
        }
      }
      this.activeStroke.points.push(pt);
      this.updateLiveTiledPreview();
    });

    window.addEventListener('pointerup', (e) => endStroke(e, true));
    window.addEventListener('pointercancel', (e) => endStroke(e, false));
    this.drawCanvas.addEventListener('lostpointercapture', (e) => endStroke(e, true));
  }

  private stampLiveDab(x: number, y: number): void {
    const stroke = this.activeStroke;
    if (!stroke) return;
    const ctx = this.drawCanvas.getContext('2d');
    if (!ctx) return;
    this.activeDabCount += 1;
    stampPatternTileDab(
      ctx,
      x,
      y,
      stroke.color,
      stroke.sizePx,
      deriveSeed(stroke.seed, this.activeDabCount),
      this.tiling,
      PATTERN_TILE_SIZE
    );
  }

  private updateLiveTiledPreview(): void {
    renderTiledPatternPreview(this.previewCanvas, this.drawCanvas, this.tiling);
  }

  private redrawBoth(): void {
    if (this.drawCanvas.width <= 0 || this.previewCanvas.width <= 0) return;
    const drawCtx = this.drawCanvas.getContext('2d');
    if (!drawCtx) return;

    const built = renderCustomPatternTile(this.tiling, this.bgHex, this.strokes, PATTERN_TILE_SIZE);
    drawCtx.clearRect(0, 0, PATTERN_TILE_SIZE, PATTERN_TILE_SIZE);
    drawCtx.drawImage(built, 0, 0);
    built.width = 0;
    built.height = 0;

    this.updateLiveTiledPreview();
  }

  private commitCurrentPattern(): void {
    if (!this.dialog.open) return;
    if (this.activeStroke) {
      this.strokes.push(this.activeStroke);
      this.activeStroke = null;
      this.activePointerId = null;
    }
    if (this.strokes.length === 0 && this.bgHex === DEFAULT_PATTERN_BG) return;

    const effectiveTiling = this.tiling;
    const tile = renderCustomPatternTile(effectiveTiling, this.bgHex, this.strokes, PATTERN_TILE_SIZE);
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

    const customSig = `${effectiveTiling}|${this.bgHex}|${JSON.stringify(this.strokes)}`;
    if (customSig === this.lastCustomSig && this.lastCustomAsset) {
      const cached = this.lastCustomAsset;
      this.onTapFeedback();
      this.close();
      this.onCommit({ patternId: cached.id, starterId: null, tiling: cached.tiling, asset: cached });
      return;
    }

    const patternId = `pat-custom-${Date.now()}-${++this.commitSeq}`;
    const asset: PatternAsset = {
      id: patternId,
      createdAt: Date.now(),
      trayVisible: true,
      width: PATTERN_TILE_SIZE,
      height: PATTERN_TILE_SIZE,
      tiling: effectiveTiling,
      rgbaBytes,
    };
    this.lastCustomSig = customSig;
    this.lastCustomAsset = asset;

    this.onTapFeedback();
    this.close();
    this.onCommit({
      patternId,
      starterId: null,
      tiling: effectiveTiling,
      asset,
    });
  }
}
