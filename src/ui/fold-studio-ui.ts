import { FOLD_MIN_AREA_RATIO } from '../core/constants';
import { FOLD_WEDGE_SIZE, getFoldModesForTier, normalizeScissorSnip, type Point2D } from '../core/fold-math';
import type { FoldCutOp, FoldMode, FoldPunchKind, StudioTier } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import { buildUnfoldedCutoutCanvas, renderFoldedWedgePreview } from '../render/fold-renderer';

const FOLD_PAPER_SWATCHES: ReadonlyArray<{
  id: string;
  hex: string;
  label: string;
  shapeHint: string;
}> = [
  { id: 'white', hex: '#FCF9F2', label: 'Paper White', shapeHint: 'diamond' },
  { id: 'vermilion', hex: '#EE3233', label: 'Fire Vermilion', shapeHint: 'circle' },
  { id: 'sunshine', hex: '#FCD116', label: 'Sunshine Yellow', shapeHint: 'star' },
  { id: 'cyan', hex: '#00AEEF', label: 'Sky Cyan', shapeHint: 'diamond' },
  { id: 'violet', hex: '#7B4BB7', label: 'Grape Violet', shapeHint: 'triangle' },
  { id: 'mint', hex: '#00A86B', label: 'Mint Leaf Green', shapeHint: 'square' },
];

const FOLD_MODE_META: Record<FoldMode, { label: string; short: string; icon: string }> = {
  fold_2: { label: 'Half Fold (2-way)', short: 'Half (2)', icon: '#icon-fold-2' },
  fold_4: { label: 'Quarter Fold (4-way)', short: '4-Fold', icon: '#icon-fold-4' },
  fold_6: { label: 'Snowflake Fold (6-way)', short: '6-Fold', icon: '#icon-fold-6' },
  fold_8: { label: 'Mandala Fold (8-way)', short: '8-Fold', icon: '#icon-fold-8' },
  accordion_4: { label: '4-Panel Paper Chain', short: '4-Chain', icon: '#icon-fold-acc4' },
  accordion_6: { label: '6-Panel Paper Chain', short: '6-Chain', icon: '#icon-fold-acc6' },
};

const PUNCH_META: Record<FoldPunchKind, { label: string; short: string; icon: string }> = {
  circle: { label: 'Circle Punch', short: 'Dot', icon: '#icon-shape-circle' },
  star: { label: 'Star Punch', short: 'Star', icon: '#icon-shape-star' },
  heart: { label: 'Heart Punch', short: 'Heart', icon: '#icon-shape-heart' },
  diamond: { label: 'Diamond Punch', short: 'Gem', icon: '#icon-punch-diamond' },
  crescent: { label: 'Moon Crescent Punch', short: 'Moon', icon: '#icon-punch-crescent' },
  scallop: { label: 'Flower Scallop Punch', short: 'Flower', icon: '#icon-theme-nature' },
};

/**
 * Interactive Guided Paper Cutout Studio (`#fold-studio-dialog`).
 * Numbered steps, live unfolded snowflake preview, tactile fold modes, 1-tap punches,
 * safety scissors, unfold toggle, and movable L3 cutout handoff to the canvas.
 */
export class FoldStudioModal {
  private dialog: HTMLDialogElement;
  private previewCanvas: HTMLCanvasElement;
  private liveUnfoldedCanvas: HTMLCanvasElement | null;
  private modeTabsEl: HTMLElement;
  private punchRowEl: HTMLElement;
  private paperRowEl: HTMLElement;
  private shell: HTMLElement;
  private scissorsBtn: HTMLButtonElement;
  private unfoldBtn: HTMLButtonElement;
  private undoBtn: HTMLButtonElement;
  private commitBtn: HTMLButtonElement;

  private activeTier: StudioTier = 'play';
  private foldMode: FoldMode = 'fold_6';
  private activePunch: FoldPunchKind = 'heart';
  private useScissors = false;
  private isUnfolded = false;
  private lastKeptRatio = 1;
  private paperColor = '#00AEEF';
  private ops: FoldCutOp[] = [];
  private activeSnip: Point2D[] = [];
  private activePointerId: number | null = null;
  private touchScissorReticlePt: Point2D | null = null;
  private cachedLiveCanvas: HTMLCanvasElement | null = null;
  private cachedLiveKey = '';

  private onCommit: (foldMode: FoldMode, paperColor: string, ops: readonly FoldCutOp[]) => void;
  private onTapFeedback: () => void;
  private onCutFeedback: () => void;

  constructor(
    shell: HTMLElement,
    callbacks: {
      onCommit: (foldMode: FoldMode, paperColor: string, ops: readonly FoldCutOp[]) => void;
      onTapFeedback: () => void;
      onCutFeedback: () => void;
    }
  ) {
    this.shell = shell;
    this.onCommit = callbacks.onCommit;
    this.onTapFeedback = callbacks.onTapFeedback;
    this.onCutFeedback = callbacks.onCutFeedback;

    const dlg = document.getElementById('fold-studio-dialog');
    const canvas = document.getElementById('fold-preview-canvas');
    const liveCanvas = document.getElementById('fold-live-unfolded-canvas');
    const modes = document.getElementById('fold-mode-tabs');
    const punches = document.getElementById('fold-punch-row');
    const papers = document.getElementById('fold-paper-row');
    const scissors = document.getElementById('btn-fold-scissors');
    const unfold = document.getElementById('btn-fold-unfold');
    const undo = document.getElementById('btn-fold-undo');
    const commit = document.getElementById('btn-fold-commit');
    const close = document.getElementById('btn-close-fold-studio');

    if (
      !(dlg instanceof HTMLDialogElement) ||
      !(canvas instanceof HTMLCanvasElement) ||
      !modes ||
      !punches ||
      !papers ||
      !(scissors instanceof HTMLButtonElement) ||
      !(unfold instanceof HTMLButtonElement) ||
      !(undo instanceof HTMLButtonElement) ||
      !(commit instanceof HTMLButtonElement) ||
      !(close instanceof HTMLButtonElement)
    ) {
      throw new Error('Missing fold studio dialog DOM elements');
    }

    this.dialog = dlg;
    this.previewCanvas = canvas;
    this.liveUnfoldedCanvas = liveCanvas instanceof HTMLCanvasElement ? liveCanvas : null;
    this.modeTabsEl = modes;
    this.punchRowEl = punches;
    this.paperRowEl = papers;
    this.scissorsBtn = scissors;
    this.unfoldBtn = unfold;
    this.undoBtn = undo;
    this.commitBtn = commit;

    bindTactileButtonTap(close, this.shell, () => {
      this.onTapFeedback();
      this.close();
    });

    bindTactileButtonTap(this.scissorsBtn, this.shell, () => {
      this.useScissors = !this.useScissors;
      this.isUnfolded = false;
      this.touchScissorReticlePt = null;
      this.onTapFeedback();
      this.syncControls();
      this.redrawPreview();
    });

    bindTactileButtonTap(this.unfoldBtn, this.shell, () => {
      this.isUnfolded = !this.isUnfolded;
      this.touchScissorReticlePt = null;
      this.onTapFeedback();
      this.syncControls();
      this.redrawPreview();
    });

    bindTactileButtonTap(this.undoBtn, this.shell, () => {
      if (this.ops.length > 0) {
        this.ops.pop();
        this.onTapFeedback();
        this.syncControls();
        this.redrawPreview();
      }
    });

    bindTactileButtonTap(commit, this.shell, () => {
      if (this.ops.length === 0 || this.lastKeptRatio < FOLD_MIN_AREA_RATIO) {
        this.onTapFeedback();
        return;
      }
      const committedMode = this.foldMode;
      const committedColor = this.paperColor;
      const committedOps = [...this.ops];
      this.onCutFeedback();
      this.close();
      this.onCommit(committedMode, committedColor, committedOps);
    });

    this.bindCanvasPointers();
    this.dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.onTapFeedback();
      this.close();
    });
    this.dialog.addEventListener('close', () => {
      if (this.previewCanvas.width > 0) this.close();
    });
  }

  open(tier: StudioTier): void {
    this.activeTier = tier;
    const allowed = getFoldModesForTier(tier);
    if (!allowed.includes(this.foldMode)) {
      this.foldMode = allowed[0] ?? 'fold_6';
    }
    this.isUnfolded = false;
    this.ops = [];
    this.activeSnip = [];
    this.lastKeptRatio = 1;
    this.previewCanvas.width = 420;
    this.previewCanvas.height = 420;
    if (this.liveUnfoldedCanvas) {
      this.liveUnfoldedCanvas.width = 220;
      this.liveUnfoldedCanvas.height = 220;
    }
    this.renderModeTabs();
    this.renderPunchButtons();
    this.renderPaperRow();
    this.redrawPreview();
    this.syncControls();
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
  }

  close(): void {
    this.activePointerId = null;
    this.activeSnip = [];
    this.touchScissorReticlePt = null;
    // Release preview backing stores on close (`CANVAS-MEM-01`)
    this.previewCanvas.width = 0;
    this.previewCanvas.height = 0;
    if (this.liveUnfoldedCanvas) {
      this.liveUnfoldedCanvas.width = 0;
      this.liveUnfoldedCanvas.height = 0;
    }
    if (this.cachedLiveCanvas) {
      this.cachedLiveCanvas.width = 0;
      this.cachedLiveCanvas.height = 0;
      this.cachedLiveCanvas = null;
    }
    this.cachedLiveKey = '';
    if (this.dialog.open) {
      this.dialog.close();
    }
  }

  private renderModeTabs(): void {
    this.modeTabsEl.innerHTML = '';
    for (const mode of getFoldModesForTier(this.activeTier)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = mode === this.foldMode;
      btn.className = active ? 'clay-btn fold-mode-btn active' : 'clay-btn fold-mode-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.foldMode = mode;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-label', FOLD_MODE_META[mode].label);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');

      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'btn-svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', FOLD_MODE_META[mode].icon);
      svg.appendChild(use);
      btn.appendChild(svg);

      const lbl = document.createElement('span');
      lbl.className = 'cta-label';
      lbl.textContent = FOLD_MODE_META[mode].short;
      btn.appendChild(lbl);

      bindTactileButtonTap(btn, this.shell, () => {
        if (this.foldMode !== mode) {
          this.foldMode = mode;
          this.ops = [];
          this.activeSnip = [];
          this.isUnfolded = false;
        }
        this.onTapFeedback();
        this.renderModeTabs();
        this.redrawPreview();
        this.syncControls();
      });
      this.modeTabsEl.appendChild(btn);
    }
  }

  private renderPunchButtons(): void {
    this.punchRowEl.innerHTML = '';
    for (const punch of Object.keys(PUNCH_META) as FoldPunchKind[]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = !this.useScissors && punch === this.activePunch;
      btn.className = active ? 'clay-btn fold-punch-btn active' : 'clay-btn fold-punch-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.foldPunch = punch;
      btn.setAttribute('aria-label', PUNCH_META[punch].label);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');

      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'btn-svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', PUNCH_META[punch].icon);
      svg.appendChild(use);
      btn.appendChild(svg);

      const lbl = document.createElement('span');
      lbl.className = 'cta-label';
      lbl.textContent = PUNCH_META[punch].short;
      btn.appendChild(lbl);

      bindTactileButtonTap(btn, this.shell, () => {
        this.useScissors = false;
        this.activePunch = punch;
        this.isUnfolded = false;
        this.onTapFeedback();
        this.syncControls();
        this.redrawPreview();
      });
      this.punchRowEl.appendChild(btn);
    }
  }

  private renderPaperRow(): void {
    this.paperRowEl.innerHTML = '';
    for (const sw of FOLD_PAPER_SWATCHES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = sw.hex === this.paperColor;
      btn.className = active ? 'swatch-btn fold-paper-btn active' : 'swatch-btn fold-paper-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.foldColor = sw.hex;
      btn.dataset.swatchId = sw.id;
      btn.dataset.shapeHint = sw.shapeHint;
      btn.setAttribute('aria-label', `Fold paper color ${sw.label}`);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.style.setProperty('background', sw.hex);

      bindTactileButtonTap(btn, this.shell, () => {
        this.paperColor = sw.hex;
        this.onTapFeedback();
        this.renderPaperRow();
        this.redrawPreview();
      });
      this.paperRowEl.appendChild(btn);
    }
  }

  private syncControls(): void {
    this.scissorsBtn.classList.toggle('active', this.useScissors);
    this.scissorsBtn.setAttribute('aria-pressed', this.useScissors ? 'true' : 'false');
    this.unfoldBtn.classList.toggle('active', this.isUnfolded);
    this.unfoldBtn.setAttribute('aria-pressed', this.isUnfolded ? 'true' : 'false');
    this.undoBtn.disabled = this.ops.length === 0;
    this.undoBtn.classList.toggle('is-disabled', this.ops.length === 0);
    const canCommit = this.ops.length > 0 && this.lastKeptRatio >= FOLD_MIN_AREA_RATIO;
    this.commitBtn.disabled = !canCommit;
    this.commitBtn.classList.toggle('is-disabled', !canCommit);
    this.previewCanvas.dataset.unfolded = this.isUnfolded ? 'true' : 'false';
    this.renderPunchButtons();
  }

  private clientToWedge(clientX: number, clientY: number, isTouch: boolean): Point2D {
    const rect = this.previewCanvas.getBoundingClientRect();
    // Safety Scissors lift tip `36px` above finger on touch (`CHILD-ERGONOMICS-01`)
    const adjustedY = isTouch && this.useScissors ? clientY - 36 : clientY;
    const nx = (clientX - rect.left) / Math.max(1, rect.width);
    const ny = (adjustedY - rect.top) / Math.max(1, rect.height);
    return {
      x: Math.max(0, Math.min(FOLD_WEDGE_SIZE, Math.round(nx * FOLD_WEDGE_SIZE))),
      y: Math.max(0, Math.min(FOLD_WEDGE_SIZE, Math.round(ny * FOLD_WEDGE_SIZE))),
    };
  }

  private bindCanvasPointers(): void {
    this.previewCanvas.addEventListener('pointerdown', (e) => {
      if (this.isUnfolded) {
        this.isUnfolded = false;
        this.syncControls();
        this.redrawPreview();
        return;
      }
      const pt = this.clientToWedge(e.clientX, e.clientY, e.pointerType === 'touch');
      if (!this.useScissors) {
        this.ops.push({ kind: 'punch', punch: this.activePunch, x: pt.x, y: pt.y, radius: 34 });
        this.onCutFeedback();
        this.redrawPreview();
        this.syncControls();
        return;
      }
      this.activePointerId = e.pointerId;
      try {
        this.previewCanvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic test pointers
      }
      this.activeSnip = [pt];
      this.touchScissorReticlePt = e.pointerType === 'touch' ? pt : null;
      this.redrawPreview();
    });

    this.previewCanvas.addEventListener('pointermove', (e) => {
      if (this.activePointerId !== e.pointerId || !this.useScissors) return;
      const isTouch = e.pointerType === 'touch';
      const pt = this.clientToWedge(e.clientX, e.clientY, isTouch);
      this.touchScissorReticlePt = isTouch ? pt : null;
      const last = this.activeSnip[this.activeSnip.length - 1];
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 8) {
        this.activeSnip.push(pt);
        this.redrawPreview();
      } else if (isTouch) {
        this.redrawPreview();
      }
    });

    const finishSnip = (e: PointerEvent) => {
      if (this.activePointerId !== e.pointerId) return;
      this.activePointerId = null;
      this.touchScissorReticlePt = null;
      const normalized = normalizeScissorSnip(this.activeSnip, this.foldMode);
      this.activeSnip = [];
      if (normalized) {
        this.ops.push(normalized);
        this.onCutFeedback();
        this.redrawPreview();
        this.syncControls();
        return;
      }
      this.redrawPreview();
    };

    this.previewCanvas.addEventListener('pointerup', finishSnip);
    this.previewCanvas.addEventListener('pointercancel', () => {
      this.activePointerId = null;
      this.activeSnip = [];
      this.touchScissorReticlePt = null;
      this.redrawPreview();
    });
  }

  private redrawPreview(): void {
    if (this.previewCanvas.width <= 0) return;
    const ctx = this.previewCanvas.getContext('2d');
    if (!ctx) return;

    const cacheKey = `${this.foldMode}|${this.paperColor}|${this.ops.length}`;
    if (!this.cachedLiveCanvas || this.cachedLiveKey !== cacheKey) {
      if (this.cachedLiveCanvas) {
        this.cachedLiveCanvas.width = 0;
        this.cachedLiveCanvas.height = 0;
      }
      const liveBuilt = buildUnfoldedCutoutCanvas(this.foldMode, this.paperColor, this.ops, 220);
      this.lastKeptRatio = liveBuilt.keptPixels / Math.max(1, 220 * 220 * 0.45);
      this.cachedLiveCanvas = liveBuilt.canvas;
      this.cachedLiveKey = cacheKey;
    }
    if (this.liveUnfoldedCanvas && this.liveUnfoldedCanvas.width > 0 && this.cachedLiveCanvas) {
      const lctx = this.liveUnfoldedCanvas.getContext('2d');
      if (lctx) {
        lctx.clearRect(0, 0, this.liveUnfoldedCanvas.width, this.liveUnfoldedCanvas.height);
        lctx.drawImage(
          this.cachedLiveCanvas,
          0,
          0,
          this.liveUnfoldedCanvas.width,
          this.liveUnfoldedCanvas.height
        );
      }
    }

    if (this.isUnfolded) {
      const built = buildUnfoldedCutoutCanvas(this.foldMode, this.paperColor, this.ops, 420);
      ctx.clearRect(0, 0, this.previewCanvas.width, this.previewCanvas.height);
      ctx.drawImage(built.canvas, 0, 0);
      built.canvas.width = 0;
      built.canvas.height = 0;
      return;
    }

    renderFoldedWedgePreview(
      ctx,
      this.previewCanvas.width,
      this.foldMode,
      this.paperColor,
      this.ops,
      this.activeSnip
    );

    if (this.useScissors && this.touchScissorReticlePt) {
      const scale = this.previewCanvas.width / FOLD_WEDGE_SIZE;
      const rx = this.touchScissorReticlePt.x * scale;
      const ry = this.touchScissorReticlePt.y * scale;
      ctx.save();
      ctx.strokeStyle = '#D95D39';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(rx, ry, 10, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#D95D39';
      ctx.beginPath();
      ctx.arc(rx, ry, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}
