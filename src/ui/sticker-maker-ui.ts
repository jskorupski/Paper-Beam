import { STUDIO_THEMES } from '../content/coloring';
import { getStickersByTheme } from '../content/starter-stickers';
import { getSwatchesForTier } from '../core/color-palettes';
import { STICKER_WORK_SIZE } from '../core/constants';
import {
  applyDieCutBorderToRgba,
  DIE_CUT_BORDER_PX,
  extractTrimmedStickerBounds,
  fitStickerDimensions,
  STICKER_MAX_DIM,
} from '../core/die-cut';
import { compressAssetRgbaBuffer, decodeAssetRgbaToBytes } from '../core/rle-codec';
import { type StylusPointerEventLike, StylusTelemetryTracker } from '../core/stylus-telemetry';
import type { CuratedStickerDef, StickerAsset, StickerFinish, StudioTier, ThemeId } from '../core/types';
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
  bindRovingTablist,
  captureFocusWithin,
  findStickerDrawerTrigger,
  focusFirstInContainer,
  focusNoScroll,
  hasOtherOpenDialog,
  syncRovingTablist,
} from './a11y-focus-helpers';
import { syncDeskPopoverTriggers } from './desk-toolbar';
import { byId, mkEl, setAttrs } from './dom-svg-helpers';
import { showInfoToast } from './studio-toast';

export const STICKER_DRAW_BUFFER_PX = STICKER_WORK_SIZE;
export const STICKER_STROKE_WIDTH_PX = Math.round(14 * (STICKER_WORK_SIZE / 320));
const STICKER_ERASER_WIDTH_MUL = 1.35;
const STICKER_TRAY_THUMB_MAX_PX = 128;

/** Resolves pressure-modulated Sticker Maker stroke width (`0.55 + 0.90 * p`, exact at `p = 0.5`). */
export function resolveStickerStrokeWidthPx(pressure: number, isErase = false): number {
  const base =
    !Number.isFinite(pressure) || pressure <= 0 || pressure === 0.5
      ? STICKER_STROKE_WIDTH_PX
      : STICKER_STROKE_WIDTH_PX * (0.55 + 0.9 * Math.max(0.001, Math.min(1, pressure)));
  return isErase ? base * STICKER_ERASER_WIDTH_MUL : base;
}

function mkSvg(tag: string, attrs: Record<string, string>): SVGElement {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  setAttrs(el, attrs);
  return el;
}

function zeroCanvas(c: HTMLCanvasElement): void {
  c.width = 0;
  c.height = 0;
}

function toCoalescedStickerSample(cev: PointerEvent, parent: PointerEvent): StylusPointerEventLike {
  if (cev === parent || (cev.pointerId === parent.pointerId && Boolean(cev.pointerType))) return cev;
  return {
    pointerId: parent.pointerId,
    pointerType: cev.pointerType || parent.pointerType,
    button: cev.button,
    buttons: cev.buttons,
    pressure: cev.pressure,
  };
}

const THEME_ICONS: Record<ThemeId, string> = {
  animals: '#icon-theme-animals',
  fantasy: '#icon-theme-fantasy',
  nature: '#icon-theme-nature',
  space: '#icon-theme-space',
  dinos_ocean: '#icon-theme-dinos',
  everyday: '#icon-theme-everyday',
};

export interface StickerStudioCallbacks {
  onSelectCuratedSticker: (sticker: CuratedStickerDef, finish: StickerFinish) => void;
  onCreateCustomSticker: (asset: StickerAsset) => void;
  onSelectCustomSticker?: (asset: StickerAsset, finish: StickerFinish) => void;
  getCustomStickers?: () => readonly StickerAsset[];
  onTapFeedback: () => void;
  onPlaceFeedback?: () => void;
}

/**
 * Live Half-Sheet Stickers Drawer & Custom Die-Cut Sticker Maker (`#sticker-studio-drawer`).
 * Keeps the vertical art paper live & visible above the drawer so kids see stickers land
 * directly on their drawing, with `Pack` / `Make Own` sub-tabs and `CANVAS-MEM-01` teardown.
 */
export class StickerStudioModal {
  #drawer: HTMLElement;
  #packPane: HTMLElement;
  #ownPane: HTMLElement;
  #packTabBtn: HTMLButtonElement;
  #ownTabBtn: HTMLButtonElement;
  #tabsEl: HTMLElement;
  #gridEl: HTMLElement;
  #drawCanvas: HTMLCanvasElement;
  #colorRowEl: HTMLElement;
  #clearBtn: HTMLButtonElement;
  #commitBtn: HTMLButtonElement;
  #finishBtns: HTMLButtonElement[] = [];
  #shell: HTMLElement;
  #callbacks: StickerStudioCallbacks;
  #onVisibilityChange?: (open: boolean) => void;

  #activeTier: StudioTier = 'play';
  #activeTheme: ThemeId = 'animals';
  #activeFinish: StickerFinish = 'matte';
  #activeColor = '#EE3233';
  private activePointerId: number | null = null;
  #activePointerType: 'touch' | 'pen' | 'mouse' | null = null;
  #activeIsErase = false;
  #downSawButtons = false;
  #lastPoint: { x: number; y: number } | null = null;
  #cachedDrawRect: { left: number; top: number; width: number; height: number } | null = null;
  #hasDrawnInk = false;
  #preTouchHasDrawnInk = false;
  #touchBackupCanvas: HTMLCanvasElement | null = null;
  #cleanupWindowRelease: (() => void) | null = null;
  #palmTracker = new CraftPalmTracker();
  #telemetry = new StylusTelemetryTracker();
  #canvasAbort = new AbortController();
  #customCounter = 1;

  constructor(shell: HTMLElement, callbacks: StickerStudioCallbacks) {
    this.#shell = shell;
    this.#callbacks = callbacks;

    const drawer = byId('sticker-studio-drawer');
    const packPane = byId('sticker-pack-pane');
    const ownPane = byId('sticker-own-pane');
    const packTabBtn = byId('btn-sticker-tab-pack');
    const ownTabBtn = byId('btn-sticker-tab-own');
    const tabs = byId('sticker-theme-tabs');
    const grid = byId('sticker-gallery-grid');
    const canvas = byId('sticker-draw-canvas');
    const colors = byId('sticker-color-row');
    const clearBtn = byId('btn-sticker-clear');
    const commitBtn = byId('btn-sticker-commit');
    const closeBtn = byId('btn-close-sticker-studio');

    if (
      !drawer ||
      !packPane ||
      !ownPane ||
      !(packTabBtn instanceof HTMLButtonElement) ||
      !(ownTabBtn instanceof HTMLButtonElement) ||
      !tabs ||
      !grid ||
      !(canvas instanceof HTMLCanvasElement) ||
      !colors ||
      !(clearBtn instanceof HTMLButtonElement) ||
      !(commitBtn instanceof HTMLButtonElement) ||
      !(closeBtn instanceof HTMLButtonElement)
    ) {
      throw new Error('Missing sticker studio drawer DOM elements');
    }

    this.#drawer = drawer;
    this.#packPane = packPane;
    this.#ownPane = ownPane;
    this.#packTabBtn = packTabBtn;
    this.#ownTabBtn = ownTabBtn;
    this.#tabsEl = tabs;
    this.#gridEl = grid;
    this.#drawCanvas = canvas;
    this.#colorRowEl = colors;
    this.#clearBtn = clearBtn;
    this.#commitBtn = commitBtn;

    for (const [btn, tab] of [
      [this.#packTabBtn, 'pack'],
      [this.#ownTabBtn, 'own'],
    ] as const) {
      bindTactileButtonTap(btn, this.#shell, () => {
        this.#callbacks.onTapFeedback();
        this.setSubTab(tab);
      });
    }
    this.#packTabBtn.setAttribute('aria-controls', 'sticker-pack-pane');
    this.#ownTabBtn.setAttribute('aria-controls', 'sticker-own-pane');
    this.#packPane.setAttribute('role', 'tabpanel');
    this.#ownPane.setAttribute('role', 'tabpanel');
    bindRovingTablist(byId('sticker-mode-switch'), (tabBtn) => {
      this.#callbacks.onTapFeedback();
      this.setSubTab(tabBtn.dataset.stickerSubtab === 'own' ? 'own' : 'pack');
    });

    for (const btn of drawer.querySelectorAll<HTMLButtonElement>('[data-sticker-finish]')) {
      this.#finishBtns.push(btn);
      const finishAttr = btn.dataset.stickerFinish;
      if (finishAttr === 'matte' || finishAttr === 'sparkle' || finishAttr === 'holo') {
        bindTactileButtonTap(btn, this.#shell, () => {
          this.#activeFinish = finishAttr;
          this.#callbacks.onTapFeedback();
          this.#syncFinishButtons();
        });
      }
    }

    bindTactileButtonTap(closeBtn, this.#shell, () => {
      this.#callbacks.onTapFeedback();
      this.close();
      focusNoScroll(findStickerDrawerTrigger());
    });
    bindTactileButtonTap(this.#clearBtn, this.#shell, () => {
      this.#clearDrawCanvas();
      this.#callbacks.onTapFeedback();
    });
    bindTactileButtonTap(this.#commitBtn, this.#shell, () => this.#handleCommitCustomSticker());
    this.#bindCanvasPointers();
    window.addEventListener('resize', () => (this.#cachedDrawRect = null), { passive: true });
  }

  isOpen(): boolean {
    return !this.#drawer.hidden;
  }

  setOnVisibilityChange(cb: (open: boolean) => void): void {
    this.#onVisibilityChange = cb;
  }

  setTier(tier: StudioTier): void {
    this.#activeTier = tier;
    if (tier === 'play') this.setSubTab('pack');
    if (this.isOpen()) this.#renderColorRow();
  }

  setSubTab(tab: 'pack' | 'own'): void {
    const resolvedTab = this.#activeTier === 'play' ? 'pack' : tab;
    const isPack = resolvedTab === 'pack';
    this.#packPane.hidden = !isPack;
    this.#ownPane.hidden = isPack;
    this.#packTabBtn.classList.toggle('active', isPack);
    this.#ownTabBtn.classList.toggle('active', !isPack);
    this.#packTabBtn.setAttribute('aria-selected', isPack ? 'true' : 'false');
    this.#ownTabBtn.setAttribute('aria-selected', isPack ? 'false' : 'true');
    syncRovingTablist(byId('sticker-mode-switch'));
    this.#endActiveStroke(false);
    if (!isPack && this.#drawCanvas.width !== STICKER_DRAW_BUFFER_PX) {
      this.#drawCanvas.width = STICKER_DRAW_BUFFER_PX;
      this.#drawCanvas.height = STICKER_DRAW_BUFFER_PX;
      this.#clearDrawCanvas();
    }
  }

  #syncTriggerButtons(open: boolean): void {
    const val = open ? 'true' : 'false';
    for (const id of ['btn-mode-stickers', 'btn-tablet-stickers', 'btn-compact-stickers']) {
      const btn = byId(id);
      if (!btn) continue;
      btn.classList.toggle('active', open);
      setAttrs(btn, { 'aria-controls': 'sticker-studio-drawer', 'aria-expanded': val, 'aria-pressed': val });
    }
  }

  open(tier: StudioTier = 'play'): void {
    if (hasOtherOpenDialog()) return;
    this.#activeTier = tier;
    this.#endActiveStroke(false);
    this.#palmTracker.reset();
    this.#telemetry.reset();
    this.#hasDrawnInk = false;
    zeroCanvas(this.#drawCanvas);

    this.#renderThemeTabs();
    this.#renderGalleryGrid();
    this.#renderColorRow();
    this.#syncFinishButtons();
    this.#syncCommitState();
    this.setSubTab('pack');

    this.#drawer.hidden = false;
    this.#shell.dataset.stickerDrawerOpen = 'true';
    this.#syncTriggerButtons(true);
    syncDeskPopoverTriggers();
    this.#onVisibilityChange?.(true);
    focusFirstInContainer(this.#drawer);
  }

  close(): void {
    const wasOpen = !this.#drawer.hidden;
    this.#teardownBuffers();
    this.#drawer.hidden = true;
    this.#shell.dataset.stickerDrawerOpen = 'false';
    this.#syncTriggerButtons(false);
    syncDeskPopoverTriggers();
    if (wasOpen) this.#onVisibilityChange?.(false);
  }

  #teardownBuffers(): void {
    this.#endActiveStroke(false);
    this.#palmTracker.reset();
    this.#telemetry.reset();
    zeroCanvas(this.#drawCanvas);
    this.#teardownGridThumbCanvases();
  }

  #teardownGridThumbCanvases(): void {
    for (const c of this.#gridEl.querySelectorAll('canvas')) zeroCanvas(c);
    this.#gridEl.innerHTML = '';
  }

  #clearDrawCanvas(): void {
    this.#endActiveStroke(false);
    if (this.#drawCanvas.width <= 0) return;
    this.#drawCanvas.getContext('2d')?.clearRect(0, 0, this.#drawCanvas.width, this.#drawCanvas.height);
    this.#hasDrawnInk = false;
    this.#syncCommitState();
  }

  #syncCommitState(): void {
    this.#commitBtn.disabled = !this.#hasDrawnInk;
    this.#commitBtn.classList.toggle('is-disabled', !this.#hasDrawnInk);
    this.#clearBtn.disabled = !this.#hasDrawnInk;
    this.#clearBtn.classList.toggle('is-disabled', !this.#hasDrawnInk);
  }

  #syncFinishButtons(): void {
    for (const btn of this.#finishBtns) {
      const active = btn.dataset.stickerFinish === this.#activeFinish;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    this.#drawCanvas.dataset.stickerFinish = this.#activeFinish;
  }

  #renderThemeTabs(): void {
    const restoreFocus = captureFocusWithin(this.#tabsEl);
    this.#tabsEl.setAttribute('role', 'group');
    this.#tabsEl.innerHTML = '';
    for (const theme of STUDIO_THEMES) {
      const btn = mkEl('button');
      btn.type = 'button';
      const active = theme.id === this.#activeTheme;
      btn.className = active ? 'clay-btn theme-tab-btn active' : 'clay-btn theme-tab-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.stickerTheme = theme.id;
      setAttrs(btn, { 'aria-label': `${theme.label} Stickers`, 'aria-pressed': active ? 'true' : 'false' });
      btn.style.setProperty('--tab-accent', theme.accentHex);

      const svg = mkSvg('svg', { class: 'btn-svg', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
      svg.appendChild(mkSvg('use', { href: THEME_ICONS[theme.id] }));
      btn.appendChild(svg);

      bindTactileButtonTap(btn, this.#shell, () => {
        this.#activeTheme = theme.id;
        this.#callbacks.onTapFeedback();
        this.#renderThemeTabs();
        this.#renderGalleryGrid();
      });
      this.#tabsEl.appendChild(btn);
    }
    restoreFocus();
  }

  #renderGalleryGrid(): void {
    const restoreFocus = captureFocusWithin(this.#gridEl);
    this.#teardownGridThumbCanvases();

    // Show user-created custom stickers in the tray first
    const customAssets = (this.#callbacks.getCustomStickers?.() ?? []).filter((a) => a.trayVisible);
    for (const asset of customAssets) {
      const btn = mkEl('button');
      btn.type = 'button';
      btn.className = 'sticker-card-btn custom-sticker-card';
      btn.dataset.touchRole = 'primary';
      btn.dataset.customStickerId = asset.id;
      btn.setAttribute('aria-label', 'Place Custom Sticker');

      const scale = Math.min(1, STICKER_TRAY_THUMB_MAX_PX / Math.max(1, asset.width, asset.height));
      const thumbW = Math.max(1, Math.round(asset.width * scale));
      const thumbH = Math.max(1, Math.round(asset.height * scale));
      const thumb = mkEl('canvas', 'sticker-thumb-canvas');
      thumb.width = thumbW;
      thumb.height = thumbH;
      thumb.setAttribute('aria-hidden', 'true');
      const tctx = thumb.getContext('2d');
      if (tctx) {
        try {
          const sameSize = thumbW === asset.width && thumbH === asset.height;
          const src = sameSize ? thumb : mkEl('canvas');
          if (!sameSize) {
            src.width = asset.width;
            src.height = asset.height;
          }
          try {
            const sctx = sameSize ? tctx : src.getContext('2d');
            if (sctx) {
              const img = sctx.createImageData(asset.width, asset.height);
              decodeAssetRgbaToBytes(asset.rgbaBytes, img.data, asset.width * asset.height);
              sctx.putImageData(img, 0, 0);
              if (!sameSize) tctx.drawImage(src, 0, 0, thumbW, thumbH);
            }
          } finally {
            if (!sameSize) zeroCanvas(src);
          }
        } catch {
          zeroCanvas(thumb);
          continue;
        }
      }
      btn.appendChild(thumb);

      bindTactileButtonTap(btn, this.#shell, () => {
        this.#callbacks.onPlaceFeedback?.();
        if (this.#callbacks.onSelectCustomSticker) this.#callbacks.onSelectCustomSticker(asset, asset.finish);
        else this.#callbacks.onCreateCustomSticker(asset);
      });
      this.#gridEl.appendChild(btn);
    }

    for (const sticker of getStickersByTheme(this.#activeTheme)) {
      const btn = mkEl('button');
      btn.type = 'button';
      btn.className = 'sticker-card-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.stickerId = sticker.id;
      btn.setAttribute('aria-label', `Place ${sticker.label} Sticker`);

      const svg = mkSvg('svg', { viewBox: '0 0 100 100', class: 'sticker-thumb-svg', 'aria-hidden': 'true' });
      const common = { d: sticker.pathData, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' };
      svg.append(
        mkSvg('path', { ...common, fill: '#FFFDF9', stroke: '#FFFDF9', 'stroke-width': '13' }),
        mkSvg('path', { ...common, fill: sticker.fillHex, stroke: '#2B241D', 'stroke-width': '3.5' })
      );
      btn.appendChild(svg);

      bindTactileButtonTap(btn, this.#shell, () => {
        const chosenFinish = this.#activeFinish;
        this.#callbacks.onPlaceFeedback?.();
        this.#callbacks.onSelectCuratedSticker(sticker, chosenFinish);
      });
      this.#gridEl.appendChild(btn);
    }
    restoreFocus();
  }

  #renderColorRow(): void {
    const restoreFocus = captureFocusWithin(this.#colorRowEl);
    this.#colorRowEl.innerHTML = '';
    const swatches = getSwatchesForTier(this.#activeTier);
    for (const swatch of swatches) {
      const btn = mkEl('button');
      btn.type = 'button';
      const active = swatch.hex.toLowerCase() === this.#activeColor.toLowerCase();
      btn.className = active ? 'swatch-btn sticker-color-btn active' : 'swatch-btn sticker-color-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.swatchId = swatch.id;
      btn.dataset.shapeHint = swatch.shapeHint;
      btn.dataset.stickerColor = swatch.hex;
      setAttrs(btn, {
        'aria-label': `${swatch.label} sticker ink`,
        'aria-pressed': active ? 'true' : 'false',
      });
      btn.style.setProperty('background', swatch.hex);

      bindTactileButtonTap(btn, this.#shell, () => {
        this.#activeColor = swatch.hex;
        this.#callbacks.onTapFeedback();
        this.#renderColorRow();
      });
      this.#colorRowEl.appendChild(btn);
    }
    restoreFocus();
  }

  #clientToCanvas(clientX: number, clientY: number): { x: number; y: number } {
    let rect = this.#cachedDrawRect;
    if (!rect) {
      const measured = this.#drawCanvas.getBoundingClientRect();
      rect = { left: measured.left, top: measured.top, width: measured.width, height: measured.height };
      if (rect.width > 0 && rect.height > 0) this.#cachedDrawRect = rect;
    }
    const nx = (clientX - rect.left) / Math.max(1, rect.width);
    const ny = (clientY - rect.top) / Math.max(1, rect.height);
    return {
      x: Math.max(0, Math.min(STICKER_DRAW_BUFFER_PX, nx * STICKER_DRAW_BUFFER_PX)),
      y: Math.max(0, Math.min(STICKER_DRAW_BUFFER_PX, ny * STICKER_DRAW_BUFFER_PX)),
    };
  }

  #releaseTouchBackup(): void {
    if (!this.#touchBackupCanvas) return;
    zeroCanvas(this.#touchBackupCanvas);
    this.#touchBackupCanvas = null;
  }

  #captureTouchBackup(): void {
    this.#releaseTouchBackup();
    this.#preTouchHasDrawnInk = this.#hasDrawnInk;
    if (!this.#hasDrawnInk || this.#drawCanvas.width <= 0 || this.#drawCanvas.height <= 0) return;
    const backup = mkEl('canvas');
    backup.width = this.#drawCanvas.width;
    backup.height = this.#drawCanvas.height;
    const bctx = backup.getContext('2d');
    if (!bctx) {
      zeroCanvas(backup);
      return;
    }
    bctx.drawImage(this.#drawCanvas, 0, 0);
    this.#touchBackupCanvas = backup;
  }

  #restoreTouchBackup(): void {
    const ctx = this.#drawCanvas.width > 0 ? this.#drawCanvas.getContext('2d') : null;
    if (ctx) {
      ctx.clearRect(0, 0, this.#drawCanvas.width, this.#drawCanvas.height);
      if (this.#touchBackupCanvas) ctx.drawImage(this.#touchBackupCanvas, 0, 0);
    }
    this.#releaseTouchBackup();
    this.#hasDrawnInk = this.#preTouchHasDrawnInk;
    this.#syncCommitState();
  }

  #endActiveStroke(revertTouch = false): void {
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
    this.#activeIsErase = false;
    this.#downSawButtons = false;
    this.#lastPoint = null;
    this.#cachedDrawRect = null;
    if (revertTouch && pType === 'touch') this.#restoreTouchBackup();
    else this.#releaseTouchBackup();
  }

  #drawSegment(
    from: { x: number; y: number },
    to: { x: number; y: number },
    widthPx: number,
    isErase: boolean
  ): void {
    const ctx = this.#drawCanvas.width > 0 ? this.#drawCanvas.getContext('2d') : null;
    if (!ctx) return;
    ctx.save();
    if (isErase) ctx.globalCompositeOperation = 'destination-out';
    const ink = isErase ? '#000000' : this.#activeColor;
    ctx.strokeStyle = ink;
    ctx.fillStyle = ink;
    ctx.lineWidth = widthPx;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    if (Math.hypot(to.x - from.x, to.y - from.y) < 0.5) {
      ctx.arc(to.x, to.y, widthPx * 0.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  #bindCanvasPointers(): void {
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
            this.#endActiveStroke(true);
          } else {
            return;
          }
        }
        const norm = this.#telemetry.normalize(e, { isPointerDown: true });
        const isErase =
          norm.pointerType === 'pen' && (norm.buttonMode === 'eraser_tail' || norm.buttonMode === 'barrel');
        if (norm.pointerType === 'pen') {
          this.#palmTracker.recordPenContactStart(e.pointerId, nowMs);
        } else if (norm.pointerType === 'touch') {
          this.#captureTouchBackup();
        }
        try {
          this.#drawCanvas.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic test pointers
        }
        this.#cachedDrawRect = null;
        const pt = this.#clientToCanvas(e.clientX, e.clientY);
        this.activePointerId = e.pointerId;
        this.#activePointerType = norm.pointerType;
        this.#activeIsErase = isErase;
        this.#downSawButtons = didPointerDownSeeButtons(e);
        this.#lastPoint = pt;
        this.#cleanupWindowRelease = attachCraftWindowPointerRelease(
          e.pointerId,
          () => this.#endActiveStroke(false),
          (ev) => this.#endActiveStroke(ev?.type === 'pointercancel')
        );
        if (!isErase || this.#hasDrawnInk) {
          this.#drawSegment(pt, pt, resolveStickerStrokeWidthPx(norm.pressure, isErase), isErase);
        }
        if (!isErase && !this.#hasDrawnInk) {
          this.#hasDrawnInk = true;
          this.#syncCommitState();
        }
      },
      { signal }
    );

    this.#drawCanvas.addEventListener(
      'pointermove',
      (e) => {
        if (this.activePointerId !== e.pointerId || !this.#lastPoint) return;
        if (
          isCraftStuckHoverMove(e, this.#downSawButtons) ||
          (e.pointerType === 'mouse' && e.buttons === 0)
        ) {
          this.#endActiveStroke(false);
          return;
        }
        if (this.#activePointerType === 'pen') {
          this.#palmTracker.refreshPenContact(e.pointerId, performance.now());
        }
        const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
        const list = events.length > 0 ? events : [e];
        for (const cev of list) {
          const cx = Number.isFinite(cev.clientX) ? cev.clientX : e.clientX;
          const cy = Number.isFinite(cev.clientY) ? cev.clientY : e.clientY;
          const norm = this.#telemetry.normalize(toCoalescedStickerSample(cev, e), {
            isHover: false,
            fallbackEvent: e,
          });
          const pt = this.#clientToCanvas(cx, cy);
          if (!this.#activeIsErase || this.#hasDrawnInk) {
            this.#drawSegment(
              this.#lastPoint,
              pt,
              resolveStickerStrokeWidthPx(norm.pressure, this.#activeIsErase),
              this.#activeIsErase
            );
          }
          this.#lastPoint = pt;
        }
      },
      { signal }
    );

    this.#drawCanvas.addEventListener(
      'pointerup',
      (e) => {
        if (this.activePointerId === e.pointerId) this.#endActiveStroke(false);
      },
      { signal }
    );
    this.#drawCanvas.addEventListener(
      'pointercancel',
      (e) => {
        if (this.activePointerId === e.pointerId) this.#endActiveStroke(true);
      },
      { signal }
    );
    this.#drawCanvas.addEventListener(
      'lostpointercapture',
      (e) => {
        if (this.activePointerId !== e.pointerId || isSafariZeroLostCapture(e)) return;
        this.#endActiveStroke(false);
      },
      { signal }
    );
  }

  #handleCommitCustomSticker(): void {
    this.#endActiveStroke(false);
    if (this.#drawCanvas.width <= 0) return;
    const w = this.#drawCanvas.width;
    const h = this.#drawCanvas.height;
    const readCanvas = mkEl('canvas');
    readCanvas.width = w;
    readCanvas.height = h;
    let raw: ImageData;
    try {
      const rctx = readCanvas.getContext('2d', { willReadFrequently: true });
      if (!rctx) return;
      rctx.drawImage(this.#drawCanvas, 0, 0);
      raw = rctx.getImageData(0, 0, w, h);
    } finally {
      zeroCanvas(readCanvas);
    }
    const bounds = extractTrimmedStickerBounds(raw.data, w, h);
    if (!bounds) {
      this.#callbacks.onTapFeedback();
      showInfoToast(this.#shell, 'Draw a little bigger to make a sticker!');
      return;
    }

    const trimW = bounds.maxX - bounds.minX + 1;
    const trimH = bounds.maxY - bounds.minY + 1;
    const fitted = fitStickerDimensions(trimW, trimH, DIE_CUT_BORDER_PX, STICKER_MAX_DIM);
    const workCanvas = mkEl('canvas');
    workCanvas.width = fitted.canvasWidth;
    workCanvas.height = fitted.canvasHeight;
    let trimmed: ImageData;
    try {
      const wctx = workCanvas.getContext('2d', { willReadFrequently: true });
      if (!wctx) return;
      wctx.drawImage(
        this.#drawCanvas,
        bounds.minX,
        bounds.minY,
        trimW,
        trimH,
        fitted.pad,
        fitted.pad,
        fitted.drawWidth,
        fitted.drawHeight
      );
      trimmed = wctx.getImageData(0, 0, fitted.canvasWidth, fitted.canvasHeight);
    } finally {
      zeroCanvas(workCanvas);
    }

    const finish = this.#activeFinish;
    const seed = (Date.now() ^ (this.#customCounter * 2654435761)) >>> 0;
    const dieCut = applyDieCutBorderToRgba(trimmed.data, fitted.canvasWidth, fitted.canvasHeight, {
      borderPx: DIE_CUT_BORDER_PX,
      finish,
      seed,
    });
    if (!dieCut) {
      this.#callbacks.onTapFeedback();
      showInfoToast(this.#shell, 'Draw a little bigger to make a sticker!');
      return;
    }

    const rgbaBytes = compressAssetRgbaBuffer(dieCut.rgba);

    const asset: StickerAsset = {
      id: `stk-custom-${Date.now()}-${this.#customCounter++}`,
      createdAt: Date.now(),
      trayVisible: true,
      width: dieCut.width,
      height: dieCut.height,
      finish,
      rgbaBytes,
    };

    this.#callbacks.onPlaceFeedback?.();
    this.#callbacks.onCreateCustomSticker(asset);
    this.#clearDrawCanvas();
    this.#renderGalleryGrid();
    this.setSubTab('pack');
  }
}
