import { getStarterPatternById, STARTER_PATTERNS } from '../content/starter-patterns';
import { getSwatchesForTier } from '../core/color-palettes';
import { getPatternTilingsForTier, PATTERN_TILE_SIZE, type PatternTileStroke } from '../core/pattern-math';
import { deriveSeed } from '../core/prng';
import { compressAssetRgbaBuffer } from '../core/rle-codec';
import type { PatternAsset, PatternTilingMode, StudioTier } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import {
  renderCustomPatternTile,
  renderStarterPatternTile,
  renderTiledPatternPreview,
  stampPatternTileDab,
} from '../render/pattern-renderer';

const TILING_META: Record<PatternTilingMode, { label: string; short: string; icon: string }> = {
  grid: { label: 'Grid Pattern Tiling', short: 'Grid', icon: '#icon-sym-quad' },
  brick: { label: 'Brick Row Tiling', short: 'Brick', icon: '#icon-fold-acc4' },
  half_drop: { label: 'Half-Drop Column Tiling', short: 'Drop', icon: '#icon-fold-acc6' },
  kaleidoscope: { label: 'Kaleidoscope Mirror Tiling', short: 'Mirror', icon: '#icon-sym-radial8' },
};

const STARTER_SWATCH_PX = 52;
const DEFAULT_PATTERN_BG = '#FCF9F2';
const DEFAULT_BRUSH_SIZE_PX = 22;

export interface PatternCommitResult {
  patternId: string;
  starterId: string | null;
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
 * Supports 12 starter pattern swatches, seam-wrapped live custom drawing (`256×256`),
 * live `2×2` tiled preview, tier-gated tiling modes, and clean canvas teardown on close.
 */
export class PatternStudioModal {
  private dialog: HTMLDialogElement;
  private starterRowEl: HTMLElement;
  private drawCanvas: HTMLCanvasElement;
  private previewCanvas: HTMLCanvasElement;
  private colorRowEl: HTMLElement;
  private tilingRowEl: HTMLElement | null;
  private tilingButtons: HTMLButtonElement[] = [];
  private starterButtons: HTMLButtonElement[] = [];
  private shell: HTMLElement;

  private activeTier: StudioTier = 'create';
  private tiling: PatternTilingMode = 'grid';
  private activeColor = '#EE3233';
  private bgHex = DEFAULT_PATTERN_BG;
  private brushSizePx = DEFAULT_BRUSH_SIZE_PX;
  private selectedStarterId: string | null = null;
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

    const dlg = document.getElementById('pattern-studio-dialog');
    const starterRow = document.getElementById('pattern-starter-row');
    const drawCanvas = document.getElementById('pattern-draw-canvas');
    const previewCanvas = document.getElementById('pattern-tiled-preview');
    const colorRow = document.getElementById('pattern-color-row');
    const closeBtn = document.getElementById('btn-close-pattern-studio');
    const clearBtn = document.getElementById('btn-pattern-clear');
    const commitBtn = document.getElementById('btn-pattern-commit');

    if (
      !(dlg instanceof HTMLDialogElement) ||
      !starterRow ||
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
    this.starterRowEl = starterRow;
    this.drawCanvas = drawCanvas;
    this.previewCanvas = previewCanvas;
    this.colorRowEl = colorRow;
    this.tilingRowEl = document.getElementById('pattern-tiling-row');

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

    bindTactileButtonTap(clearBtn, this.shell, () => {
      this.selectedStarterId = null;
      this.strokes = [];
      this.activeStroke = null;
      this.bgHex = DEFAULT_PATTERN_BG;
      this.onTapFeedback();
      this.syncStarterSelection();
      this.redrawBoth();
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
    this.activeTier = tier;
    const allowed = getPatternTilingsForTier(tier);
    if (allowed.length > 0 && !allowed.includes(this.tiling)) {
      this.tiling = allowed[0];
    }

    this.drawCanvas.width = PATTERN_TILE_SIZE;
    this.drawCanvas.height = PATTERN_TILE_SIZE;
    this.previewCanvas.width = PATTERN_TILE_SIZE * 2;
    this.previewCanvas.height = PATTERN_TILE_SIZE * 2;
    this.cachedDrawRect = null;

    this.renderStarterRow();
    this.renderColorRow();
    this.syncTilingButtons();
    this.redrawBoth();

    if (!this.dialog.open) {
      this.dialog.showModal();
    }
  }

  close(): void {
    this.activePointerId = null;
    this.activeStroke = null;
    this.cachedDrawRect = null;
    this.releaseStarterSwatches();
    this.drawCanvas.width = 0;
    this.drawCanvas.height = 0;
    this.previewCanvas.width = 0;
    this.previewCanvas.height = 0;
    if (this.dialog.open) {
      this.dialog.close();
    }
  }

  private releaseStarterSwatches(): void {
    for (const c of Array.from(this.starterRowEl.querySelectorAll('canvas'))) {
      c.width = 0;
      c.height = 0;
    }
    this.starterButtons = [];
    this.starterRowEl.innerHTML = '';
  }

  private syncStarterSelection(): void {
    for (const btn of this.starterButtons) {
      const active = btn.dataset.starterPattern === this.selectedStarterId;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  private selectTilingMode(mode: PatternTilingMode): void {
    const allowed = getPatternTilingsForTier(this.activeTier);
    if (!allowed.includes(mode)) return;
    this.tiling = mode;
    this.selectedStarterId = null;
    this.onTapFeedback();
    this.syncStarterSelection();
    this.syncTilingButtons();
    this.redrawBoth();
  }

  private renderStarterRow(): void {
    this.releaseStarterSwatches();
    for (const def of STARTER_PATTERNS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = def.id === this.selectedStarterId;
      btn.className = active ? 'clay-btn pattern-starter-btn active' : 'clay-btn pattern-starter-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.starterPattern = def.id;
      btn.setAttribute('aria-label', def.label);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');

      const swatch = renderStarterPatternTile(def, STARTER_SWATCH_PX);
      swatch.className = 'pattern-starter-swatch';
      swatch.setAttribute('aria-hidden', 'true');
      btn.appendChild(swatch);

      bindTactileButtonTap(btn, this.shell, () => {
        this.selectedStarterId = def.id;
        this.strokes = [];
        this.activeStroke = null;
        this.onTapFeedback();
        this.syncStarterSelection();
        this.redrawBoth();
      });

      this.starterButtons.push(btn);
      this.starterRowEl.appendChild(btn);
    }
  }

  private renderColorRow(): void {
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
    };

    this.drawCanvas.addEventListener('pointerdown', (e) => {
      if (this.drawCanvas.width <= 0) return;
      if (e.button > 0) return;
      try {
        this.drawCanvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic test pointers
      }
      if (this.selectedStarterId !== null) {
        this.selectedStarterId = null;
        this.strokes = [];
        this.syncStarterSelection();
        this.redrawBoth();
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
    const effectiveTiling: PatternTilingMode = this.selectedStarterId ? 'grid' : this.tiling;
    renderTiledPatternPreview(this.previewCanvas, this.drawCanvas, effectiveTiling);
  }

  private redrawBoth(): void {
    if (this.drawCanvas.width <= 0 || this.previewCanvas.width <= 0) return;
    const drawCtx = this.drawCanvas.getContext('2d');
    if (!drawCtx) return;

    const starter = this.selectedStarterId ? getStarterPatternById(this.selectedStarterId) : undefined;
    const built = starter
      ? renderStarterPatternTile(starter, PATTERN_TILE_SIZE)
      : renderCustomPatternTile(this.tiling, this.bgHex, this.strokes, PATTERN_TILE_SIZE);

    drawCtx.clearRect(0, 0, PATTERN_TILE_SIZE, PATTERN_TILE_SIZE);
    drawCtx.drawImage(built, 0, 0);
    built.width = 0;
    built.height = 0;

    this.updateLiveTiledPreview();
  }

  private commitCurrentPattern(): void {
    if (this.activeStroke) {
      this.strokes.push(this.activeStroke);
      this.activeStroke = null;
      this.activePointerId = null;
    }
    const starter =
      this.selectedStarterId && this.strokes.length === 0
        ? getStarterPatternById(this.selectedStarterId)
        : undefined;
    const effectiveTiling: PatternTilingMode = starter ? 'grid' : this.tiling;
    const tile = starter
      ? renderStarterPatternTile(starter, PATTERN_TILE_SIZE)
      : renderCustomPatternTile(this.tiling, this.bgHex, this.strokes, PATTERN_TILE_SIZE);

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

    const customSig = starter ? null : `${effectiveTiling}|${this.bgHex}|${JSON.stringify(this.strokes)}`;
    if (customSig && customSig === this.lastCustomSig && this.lastCustomAsset) {
      const cached = this.lastCustomAsset;
      this.onTapFeedback();
      this.close();
      this.onCommit({ patternId: cached.id, starterId: null, tiling: cached.tiling, asset: cached });
      return;
    }

    const patternId = starter ? starter.id : `pat-custom-${Date.now()}-${++this.commitSeq}`;
    const asset: PatternAsset = {
      id: patternId,
      createdAt: Date.now(),
      trayVisible: true,
      width: PATTERN_TILE_SIZE,
      height: PATTERN_TILE_SIZE,
      tiling: effectiveTiling,
      rgbaBytes,
    };
    if (customSig) {
      this.lastCustomSig = customSig;
      this.lastCustomAsset = asset;
    }

    this.onTapFeedback();
    this.close();
    this.onCommit({
      patternId,
      starterId: starter ? starter.id : null,
      tiling: effectiveTiling,
      asset,
    });
  }
}
