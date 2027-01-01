import { FOLD_MIN_AREA_RATIO, MAX_FOLD_CUT_OPS } from '../core/constants';
import {
  canvasToWedgePoint,
  getFoldModesForTier,
  normalizeScissorSnip,
  type Point2D,
  resolveFoldTapPoint,
  wedgeToCanvasPoint,
} from '../core/fold-math';
import type { FoldCutOp, FoldMode, FoldPunchKind, StudioTier } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import {
  buildUnfoldedCutoutCanvas,
  encodeFoldPaperStyle,
  type FoldPaperFinish,
  renderFoldedWedgePreview,
} from '../render/fold-renderer';
import {
  bindRovingTablist,
  captureFocusWithin,
  hasOtherOpenDialog,
  prepDialogReturn,
  syncRovingTablist,
} from './a11y-focus-helpers';
import { isPhoneViewport } from './desk-toolbar';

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
  private liveColEl: HTMLElement | null;
  private wedgeBadgeEl: HTMLElement | null;
  private finishRowEl: HTMLElement | null;
  private punchSizeGroupEl: HTMLElement | null;
  private shell: HTMLElement;
  private punchModeBtn: HTMLButtonElement | null;
  private scissorsBtn: HTMLButtonElement;
  private statusHintEl: HTMLElement | null;
  private undoBtn: HTMLButtonElement;
  private commitBtn: HTMLButtonElement;

  private activeTier: StudioTier = 'play';
  private foldMode: FoldMode = 'fold_4';
  private activePunch: FoldPunchKind = 'heart';
  private punchSize: 'small' | 'large' = 'large';
  private paperFinish: FoldPaperFinish = 'solid';
  private useScissors = false;
  private lastKeptRatio = 1;
  private paperColor = '#00AEEF';
  private ops: FoldCutOp[] = [];
  private activeSnip: Point2D[] = [];
  private activePointerId: number | null = null;
  private touchScissorReticlePt: Point2D | null = null;
  private cachedPreviewRect: { left: number; top: number; width: number; height: number } | null = null;
  private previewRafId = 0;
  private cachedLiveCanvas: HTMLCanvasElement | null = null;
  private cachedLiveKey = '';
  private committing = false;

  private onCommit: (foldMode: FoldMode, paperColor: string, ops: readonly FoldCutOp[]) => boolean;
  private onTapFeedback: () => void;
  private onCutFeedback: () => void;

  constructor(
    shell: HTMLElement,
    callbacks: {
      onCommit: (foldMode: FoldMode, paperColor: string, ops: readonly FoldCutOp[]) => boolean;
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
    const liveCol = document.getElementById('fold-live-col');
    const wedgeBadge = document.getElementById('fold-wedge-badge');
    const modes = document.getElementById('fold-mode-tabs');
    const punches = document.getElementById('fold-punch-row');
    const papers = document.getElementById('fold-paper-row');
    const finishRow = document.getElementById('fold-finish-row');
    const punchSizeGroup = document.getElementById('fold-punch-size-group');
    const punchModeBtn = document.getElementById('btn-fold-punch-mode');
    const scissors = document.getElementById('btn-fold-scissors');
    const statusHint = document.getElementById('fold-status-hint');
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
      !(undo instanceof HTMLButtonElement) ||
      !(commit instanceof HTMLButtonElement) ||
      !(close instanceof HTMLButtonElement)
    ) {
      throw new Error('Missing fold studio dialog DOM elements');
    }

    this.dialog = dlg;
    this.previewCanvas = canvas;
    this.liveUnfoldedCanvas = liveCanvas instanceof HTMLCanvasElement ? liveCanvas : null;
    this.liveColEl = liveCol;
    this.wedgeBadgeEl = wedgeBadge;
    this.modeTabsEl = modes;
    this.punchRowEl = punches;
    this.paperRowEl = papers;
    this.finishRowEl = finishRow;
    this.punchSizeGroupEl = punchSizeGroup;
    this.punchModeBtn = punchModeBtn instanceof HTMLButtonElement ? punchModeBtn : null;
    this.scissorsBtn = scissors;
    this.statusHintEl = statusHint;
    this.undoBtn = undo;
    this.commitBtn = commit;

    const previewPanel = this.dialog.querySelector?.<HTMLElement>('.fold-previews-row') ?? null;
    if (previewPanel) {
      if (!previewPanel.id) previewPanel.id = 'fold-previews-panel';
      previewPanel.setAttribute('role', 'tabpanel');
    }
    bindRovingTablist(this.modeTabsEl, (tabBtn) => {
      const mode = tabBtn.dataset.foldMode as FoldMode | undefined;
      if (mode) this.selectFoldMode(mode);
    });

    if (this.liveColEl) {
      this.syncLiveColInteractivity();
      const toggleLiveExpand = () => {
        if (isPhoneViewport()) {
          const expanded = this.liveColEl?.classList.toggle('is-expanded') ?? false;
          this.liveColEl?.setAttribute('aria-expanded', expanded ? 'true' : 'false');
          this.cachedPreviewRect = null;
          this.onTapFeedback();
        }
      };
      this.liveColEl.addEventListener('click', toggleLiveExpand);
      this.liveColEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          if (!isPhoneViewport()) return;
          e.preventDefault();
          toggleLiveExpand();
        }
      });
    }

    bindTactileButtonTap(close, this.shell, () => {
      this.onTapFeedback();
      this.close();
    });

    if (this.punchModeBtn) {
      bindTactileButtonTap(this.punchModeBtn, this.shell, () => {
        this.useScissors = false;
        this.touchScissorReticlePt = null;
        this.onTapFeedback();
        this.syncControls();
        this.redrawPreview();
      });
    }

    if (this.punchSizeGroupEl) {
      for (const btn of this.punchSizeGroupEl.querySelectorAll<HTMLButtonElement>('[data-fold-size]')) {
        bindTactileButtonTap(btn, this.shell, () => {
          const sz = btn.dataset.foldSize === 'small' ? 'small' : 'large';
          this.punchSize = sz;
          this.useScissors = false;
          this.onTapFeedback();
          this.syncControls();
        });
      }
    }

    if (this.finishRowEl) {
      for (const btn of this.finishRowEl.querySelectorAll<HTMLButtonElement>('[data-fold-finish]')) {
        bindTactileButtonTap(btn, this.shell, () => {
          if (this.activeTier !== 'studio') return;
          const next = btn.dataset.foldFinish;
          this.paperFinish = next === 'glitter' || next === 'foil' ? next : 'solid';
          this.onTapFeedback();
          this.syncControls();
          this.redrawPreview();
        });
      }
    }

    bindTactileButtonTap(this.scissorsBtn, this.shell, () => {
      if (this.activeTier === 'play') return;
      this.useScissors = true;
      this.touchScissorReticlePt = null;
      this.onTapFeedback();
      this.syncControls();
      this.redrawPreview();
    });

    bindTactileButtonTap(this.undoBtn, this.shell, () => {
      if (this.ops.length > 0) {
        this.ops.pop();
        this.onTapFeedback();
        this.redrawPreview();
        this.syncControls();
      }
    });

    bindTactileButtonTap(commit, this.shell, () => {
      if (!this.dialog.open || this.committing) return;
      if (this.ops.length === 0 || this.lastKeptRatio < FOLD_MIN_AREA_RATIO) {
        this.onTapFeedback();
        return;
      }
      this.committing = true;
      try {
        const committedMode = this.foldMode;
        const committedColor = this.getEffectivePaperStyle();
        const committedOps = [...this.ops];
        const ok = this.onCommit(committedMode, committedColor, committedOps);
        if (ok === false) {
          if (this.statusHintEl) {
            this.statusHintEl.textContent = 'Sticker sheet is full! Remove one to add more.';
            this.statusHintEl.hidden = false;
          }
          return;
        }
        this.close();
      } finally {
        this.committing = false;
      }
    });

    this.bindCanvasPointers();
    window.addEventListener(
      'resize',
      () => {
        this.cachedPreviewRect = null;
        this.syncLiveColInteractivity();
      },
      { passive: true }
    );
    this.dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.onTapFeedback();
      this.close();
    });
    this.dialog.addEventListener('close', () => {
      if (this.previewCanvas.width > 0) this.close();
    });
  }

  private getEffectivePaperStyle(): string {
    return encodeFoldPaperStyle(this.paperColor, this.activeTier === 'studio' ? this.paperFinish : 'solid');
  }

  private getPunchRadius(): number {
    if (this.activeTier === 'play') return 58;
    return this.punchSize === 'small' ? 38 : 62;
  }

  private getVisiblePunches(): readonly FoldPunchKind[] {
    return this.activeTier === 'play'
      ? ['heart', 'star', 'scallop', 'crescent', 'circle']
      : (Object.keys(PUNCH_META) as FoldPunchKind[]);
  }

  private selectFoldMode(mode: FoldMode): void {
    if (this.foldMode !== mode) {
      this.foldMode = mode;
      this.ops = [];
      this.activeSnip = [];
    }
    this.onTapFeedback();
    this.renderModeTabs();
    this.redrawPreview();
    this.syncControls();
  }

  private syncLiveColInteractivity(): void {
    const col = this.liveColEl;
    if (!col) return;
    if (isPhoneViewport()) {
      col.setAttribute('role', 'button');
      col.setAttribute('tabindex', '0');
      col.setAttribute('aria-label', 'Expand Cutout Preview');
      col.setAttribute('aria-expanded', col.classList.contains('is-expanded') ? 'true' : 'false');
    } else {
      col.removeAttribute('role');
      col.removeAttribute('tabindex');
      col.removeAttribute('aria-label');
      col.classList.remove('is-expanded');
      col.setAttribute('aria-expanded', 'false');
    }
  }

  open(tier: StudioTier): void {
    if (this.dialog.open || hasOtherOpenDialog(this.dialog)) return;
    this.activeTier = tier;
    const allowed = getFoldModesForTier(tier);
    if (tier === 'play') {
      this.foldMode = 'fold_4';
      this.useScissors = false;
      this.paperFinish = 'solid';
    } else {
      if (!allowed.includes(this.foldMode)) {
        this.foldMode = allowed[0] ?? 'fold_4';
      }
      if (tier !== 'studio') this.paperFinish = 'solid';
    }
    this.liveColEl?.classList.remove('is-expanded');
    this.syncLiveColInteractivity();
    this.ops = [];
    this.activeSnip = [];
    this.committing = false;
    this.lastKeptRatio = 1;
    this.cachedPreviewRect = null;
    this.cancelScheduledPreview();
    this.previewCanvas.width = 420;
    this.previewCanvas.height = 420;
    if (this.liveUnfoldedCanvas) {
      this.liveUnfoldedCanvas.width = 260;
      this.liveUnfoldedCanvas.height = 260;
    }
    this.renderModeTabs();
    this.renderPunchButtons();
    this.renderPaperRow();
    this.redrawPreview();
    this.syncControls();
    if (!this.dialog.open) {
      prepDialogReturn(this.dialog, ['btn-tablet-cutout', 'btn-compact-cutout', 'btn-dock-addons']);
      this.dialog.showModal();
    }
  }

  close(): void {
    this.activePointerId = null;
    this.ops = [];
    this.activeSnip = [];
    this.committing = false;
    this.touchScissorReticlePt = null;
    this.cachedPreviewRect = null;
    this.cancelScheduledPreview();
    for (const el of [this.previewCanvas, this.liveUnfoldedCanvas, this.cachedLiveCanvas]) {
      if (el) {
        el.width = 0;
        el.height = 0;
      }
    }
    this.cachedLiveCanvas = null;
    this.cachedLiveKey = '';
    this.liveColEl?.classList.remove('is-expanded');
    this.liveColEl?.setAttribute('aria-expanded', 'false');
    if (this.dialog.open) {
      this.dialog.close();
    }
  }

  private renderModeTabs(): void {
    const restoreFocus = captureFocusWithin(this.modeTabsEl);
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
      btn.setAttribute('aria-controls', 'fold-previews-panel');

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

      bindTactileButtonTap(btn, this.shell, () => this.selectFoldMode(mode));
      this.modeTabsEl.appendChild(btn);
    }
    syncRovingTablist(this.modeTabsEl);
    restoreFocus();
  }

  private renderPunchButtons(): void {
    const restoreFocus = captureFocusWithin(this.punchRowEl);
    this.punchRowEl.innerHTML = '';
    const punches = this.getVisiblePunches();
    if (!punches.includes(this.activePunch)) {
      this.activePunch = punches[0];
    }
    for (const punch of punches) {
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
        this.onTapFeedback();
        this.syncControls();
        this.redrawPreview();
      });
      this.punchRowEl.appendChild(btn);
    }
    restoreFocus();
  }

  private renderPaperRow(): void {
    const restoreFocus = captureFocusWithin(this.paperRowEl);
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
    restoreFocus();
  }

  private syncControls(): void {
    if (this.activeTier === 'play' && this.useScissors) {
      this.useScissors = false;
    }
    if (this.wedgeBadgeEl) {
      this.wedgeBadgeEl.textContent =
        this.activeTier === 'play'
          ? 'Tap paper to punch!'
          : this.useScissors
            ? 'Drag corner to snip!'
            : 'Tap paper to punch!';
    }
    if (this.punchModeBtn) {
      this.punchModeBtn.classList.toggle('active', !this.useScissors);
      this.punchModeBtn.setAttribute('aria-pressed', !this.useScissors ? 'true' : 'false');
    }
    this.scissorsBtn.classList.toggle('active', this.useScissors);
    this.scissorsBtn.setAttribute('aria-pressed', this.useScissors ? 'true' : 'false');
    if (this.punchSizeGroupEl) {
      for (const btn of this.punchSizeGroupEl.querySelectorAll<HTMLButtonElement>('[data-fold-size]')) {
        const active = btn.dataset.foldSize === this.punchSize;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
    }
    if (this.finishRowEl) {
      const effFinish: FoldPaperFinish = this.activeTier === 'studio' ? this.paperFinish : 'solid';
      for (const btn of this.finishRowEl.querySelectorAll<HTMLButtonElement>('[data-fold-finish]')) {
        const active = btn.dataset.foldFinish === effFinish;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
    }
    this.undoBtn.disabled = this.ops.length === 0;
    this.undoBtn.classList.toggle('is-disabled', this.ops.length === 0);
    const canCommit = this.ops.length > 0 && this.lastKeptRatio >= FOLD_MIN_AREA_RATIO;
    this.commitBtn.disabled = !canCommit;
    this.commitBtn.classList.toggle('is-disabled', !canCommit);
    if (this.statusHintEl) {
      if (this.ops.length === 0) {
        this.statusHintEl.textContent =
          this.activeTier === 'play'
            ? 'Tap a heart or star onto the blue fold!'
            : 'Punch shapes or drag across to snip!';
        this.statusHintEl.hidden = false;
      } else if (this.lastKeptRatio < FOLD_MIN_AREA_RATIO) {
        this.statusHintEl.textContent = 'Too much cut away — tap Undo!';
        this.statusHintEl.hidden = false;
      } else if (this.ops.length >= MAX_FOLD_CUT_OPS) {
        this.statusHintEl.textContent = 'Lots of cuts! Ready to Unfold!';
        this.statusHintEl.hidden = false;
      } else {
        this.statusHintEl.textContent = '';
        this.statusHintEl.hidden = true;
      }
    }
    this.renderPunchButtons();
  }

  private cancelScheduledPreview(): void {
    if (this.previewRafId !== 0) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.previewRafId);
      }
      this.previewRafId = 0;
    }
  }

  private scheduleRedrawPreview(): void {
    if (typeof requestAnimationFrame !== 'function') {
      this.redrawPreview();
      return;
    }
    if (this.previewRafId !== 0) return;
    this.previewRafId = requestAnimationFrame(() => {
      this.previewRafId = 0;
      this.redrawPreview();
    });
  }

  private clientToWedge(clientX: number, clientY: number, isTouch: boolean): Point2D {
    let rect = this.cachedPreviewRect;
    if (!rect) {
      const measured = this.previewCanvas.getBoundingClientRect();
      rect = { left: measured.left, top: measured.top, width: measured.width, height: measured.height };
      if (rect.width > 0 && rect.height > 0) this.cachedPreviewRect = rect;
    }
    // Safety Scissors lift tip `36px` above finger on touch, tapering smoothly near bottom so bottom crease & apex stay reachable (`CHILD-ERGONOMICS-01`)
    const rawRelY = (clientY - rect.top) / Math.max(1, rect.height);
    const liftTaper = Math.max(0, Math.min(1, (0.96 - rawRelY) / 0.24));
    const adjustedY = isTouch && this.useScissors ? clientY - 36 * liftTaper : clientY;
    const nx = (clientX - rect.left) / Math.max(1, rect.width);
    const ny = (adjustedY - rect.top) / Math.max(1, rect.height);
    const w = Math.max(1, this.previewCanvas.width);
    return canvasToWedgePoint(nx * w, ny * w, w, this.foldMode);
  }

  private bindCanvasPointers(): void {
    this.previewCanvas.addEventListener('pointerdown', (e) => {
      this.cachedPreviewRect = null;
      const rawPt = this.clientToWedge(e.clientX, e.clientY, e.pointerType === 'touch');
      if (!this.useScissors) {
        if (this.ops.length >= MAX_FOLD_CUT_OPS) {
          this.onTapFeedback();
          this.syncControls();
          return;
        }
        const pt = resolveFoldTapPoint(rawPt, this.foldMode, 48);
        if (!pt) {
          this.onTapFeedback();
          return;
        }
        const punchR = this.getPunchRadius();
        const prevOp = this.ops[this.ops.length - 1];
        if (
          prevOp?.kind === 'punch' &&
          prevOp.punch === this.activePunch &&
          prevOp.radius === punchR &&
          Math.hypot(pt.x - prevOp.x, pt.y - prevOp.y) < 6
        ) {
          return;
        }
        this.ops.push({
          kind: 'punch',
          punch: this.activePunch,
          x: pt.x,
          y: pt.y,
          radius: punchR,
        });
        this.onCutFeedback();
        this.redrawPreview();
        this.syncControls();
        return;
      }
      if (this.ops.length >= MAX_FOLD_CUT_OPS) {
        this.onTapFeedback();
        this.syncControls();
        return;
      }
      if (this.activePointerId !== null) return;
      this.activePointerId = e.pointerId;
      try {
        this.previewCanvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic test pointers
      }
      this.activeSnip = [rawPt];
      this.touchScissorReticlePt = e.pointerType === 'touch' ? rawPt : null;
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
        this.scheduleRedrawPreview();
      } else if (isTouch) {
        this.scheduleRedrawPreview();
      }
    });

    const finishSnip = (e: PointerEvent) => {
      if (this.activePointerId !== e.pointerId) return;
      this.activePointerId = null;
      this.cachedPreviewRect = null;
      this.touchScissorReticlePt = null;
      const normalized =
        this.ops.length >= MAX_FOLD_CUT_OPS ? null : normalizeScissorSnip(this.activeSnip, this.foldMode);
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

    const cancelSnip = (e: PointerEvent) => {
      if (this.activePointerId !== e.pointerId) return;
      this.activePointerId = null;
      this.cachedPreviewRect = null;
      this.activeSnip = [];
      this.touchScissorReticlePt = null;
      this.redrawPreview();
    };

    this.previewCanvas.addEventListener('pointerup', finishSnip);
    this.previewCanvas.addEventListener('pointercancel', cancelSnip);
    this.previewCanvas.addEventListener('lostpointercapture', cancelSnip);
  }

  private redrawPreview(): void {
    this.cancelScheduledPreview();
    if (this.previewCanvas.width <= 0) return;
    const ctx = this.previewCanvas.getContext('2d');
    if (!ctx) return;

    const effStyle = this.getEffectivePaperStyle();
    const cacheKey = `${this.foldMode}|${effStyle}|${this.ops.length}`;
    if (!this.cachedLiveCanvas || this.cachedLiveKey !== cacheKey) {
      if (this.cachedLiveCanvas) {
        this.cachedLiveCanvas.width = 0;
        this.cachedLiveCanvas.height = 0;
      }
      const liveBuilt = buildUnfoldedCutoutCanvas(this.foldMode, effStyle, this.ops, 260);
      this.lastKeptRatio = liveBuilt.keptPixels / Math.max(1, 260 * 260 * 0.45);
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

    let previewSnipPolygon: readonly Point2D[] | null = null;
    if (this.useScissors && this.activeSnip.length >= 2) {
      const candidate = normalizeScissorSnip(this.activeSnip, this.foldMode);
      if (candidate?.kind === 'snip' && !candidate.safetySlit && candidate.points.length >= 3) {
        previewSnipPolygon = candidate.points;
      }
    }

    renderFoldedWedgePreview(
      ctx,
      this.previewCanvas.width,
      this.foldMode,
      effStyle,
      this.ops,
      this.activeSnip,
      {
        showEdgeHints: !this.useScissors && this.ops.length === 0,
        previewSnipPolygon,
      }
    );

    if (this.useScissors && this.touchScissorReticlePt) {
      const mapped = wedgeToCanvasPoint(
        this.touchScissorReticlePt.x,
        this.touchScissorReticlePt.y,
        this.previewCanvas.width,
        this.foldMode
      );
      ctx.save();
      ctx.strokeStyle = '#D95D39';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(mapped.x, mapped.y, 10, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#D95D39';
      ctx.beginPath();
      ctx.arc(mapped.x, mapped.y, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}
