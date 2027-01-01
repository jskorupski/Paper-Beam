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
import type { CuratedStickerDef, StickerAsset, StickerFinish, StudioTier, ThemeId } from '../core/types';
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
import { showInfoToast } from './studio-app-bindings';

export const STICKER_DRAW_BUFFER_PX = STICKER_WORK_SIZE;
const STICKER_STROKE_WIDTH_PX = Math.round(14 * (STICKER_WORK_SIZE / 320));
const STICKER_TRAY_THUMB_MAX_PX = 128;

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
  private drawer: HTMLElement;
  private packPane: HTMLElement;
  private ownPane: HTMLElement;
  private packTabBtn: HTMLButtonElement;
  private ownTabBtn: HTMLButtonElement;
  private tabsEl: HTMLElement;
  private gridEl: HTMLElement;
  private drawCanvas: HTMLCanvasElement;
  private colorRowEl: HTMLElement;
  private clearBtn: HTMLButtonElement;
  private commitBtn: HTMLButtonElement;
  private finishBtns: HTMLButtonElement[] = [];
  private shell: HTMLElement;
  private callbacks: StickerStudioCallbacks;
  private onVisibilityChange?: (open: boolean) => void;

  private activeTier: StudioTier = 'play';
  private activeTheme: ThemeId = 'animals';
  private activeFinish: StickerFinish = 'matte';
  private activeColor = '#EE3233';
  private activePointerId: number | null = null;
  private lastPoint: { x: number; y: number } | null = null;
  private cachedDrawRect: { left: number; top: number; width: number; height: number } | null = null;
  private hasDrawnInk = false;
  private customCounter = 1;

  constructor(shell: HTMLElement, callbacks: StickerStudioCallbacks) {
    this.shell = shell;
    this.callbacks = callbacks;

    const drawer = document.getElementById('sticker-studio-drawer');
    const packPane = document.getElementById('sticker-pack-pane');
    const ownPane = document.getElementById('sticker-own-pane');
    const packTabBtn = document.getElementById('btn-sticker-tab-pack');
    const ownTabBtn = document.getElementById('btn-sticker-tab-own');
    const tabs = document.getElementById('sticker-theme-tabs');
    const grid = document.getElementById('sticker-gallery-grid');
    const canvas = document.getElementById('sticker-draw-canvas');
    const colors = document.getElementById('sticker-color-row');
    const clearBtn = document.getElementById('btn-sticker-clear');
    const commitBtn = document.getElementById('btn-sticker-commit');
    const closeBtn = document.getElementById('btn-close-sticker-studio');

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

    this.drawer = drawer;
    this.packPane = packPane;
    this.ownPane = ownPane;
    this.packTabBtn = packTabBtn;
    this.ownTabBtn = ownTabBtn;
    this.tabsEl = tabs;
    this.gridEl = grid;
    this.drawCanvas = canvas;
    this.colorRowEl = colors;
    this.clearBtn = clearBtn;
    this.commitBtn = commitBtn;

    bindTactileButtonTap(this.packTabBtn, this.shell, () => {
      this.callbacks.onTapFeedback();
      this.setSubTab('pack');
    });
    bindTactileButtonTap(this.ownTabBtn, this.shell, () => {
      this.callbacks.onTapFeedback();
      this.setSubTab('own');
    });
    this.packTabBtn.setAttribute('aria-controls', 'sticker-pack-pane');
    this.ownTabBtn.setAttribute('aria-controls', 'sticker-own-pane');
    this.packPane.setAttribute('role', 'tabpanel');
    this.ownPane.setAttribute('role', 'tabpanel');
    bindRovingTablist(document.getElementById('sticker-mode-switch'), (tabBtn) => {
      const sub = tabBtn.dataset.stickerSubtab === 'own' ? 'own' : 'pack';
      this.callbacks.onTapFeedback();
      this.setSubTab(sub);
    });

    const finishEls = drawer.querySelectorAll<HTMLButtonElement>('[data-sticker-finish]');
    for (const btn of finishEls) {
      this.finishBtns.push(btn);
      const finishAttr = btn.dataset.stickerFinish;
      if (finishAttr === 'matte' || finishAttr === 'sparkle' || finishAttr === 'holo') {
        bindTactileButtonTap(btn, this.shell, () => {
          this.activeFinish = finishAttr;
          this.callbacks.onTapFeedback();
          this.syncFinishButtons();
        });
      }
    }

    bindTactileButtonTap(closeBtn, this.shell, () => {
      this.callbacks.onTapFeedback();
      this.close();
      focusNoScroll(findStickerDrawerTrigger());
    });

    bindTactileButtonTap(this.clearBtn, this.shell, () => {
      this.clearDrawCanvas();
      this.callbacks.onTapFeedback();
    });

    bindTactileButtonTap(this.commitBtn, this.shell, () => {
      this.handleCommitCustomSticker();
    });

    this.bindCanvasPointers();
    window.addEventListener(
      'resize',
      () => {
        this.cachedDrawRect = null;
      },
      { passive: true }
    );
  }

  isOpen(): boolean {
    return !this.drawer.hidden;
  }

  setOnVisibilityChange(cb: (open: boolean) => void): void {
    this.onVisibilityChange = cb;
  }

  setTier(tier: StudioTier): void {
    this.activeTier = tier;
    if (tier === 'play') {
      this.setSubTab('pack');
    }
    if (this.isOpen()) {
      this.renderColorRow();
    }
  }

  setSubTab(tab: 'pack' | 'own'): void {
    const resolvedTab = this.activeTier === 'play' ? 'pack' : tab;
    const isPack = resolvedTab === 'pack';
    this.packPane.hidden = !isPack;
    this.ownPane.hidden = isPack;
    this.packTabBtn.classList.toggle('active', isPack);
    this.ownTabBtn.classList.toggle('active', !isPack);
    this.packTabBtn.setAttribute('aria-selected', isPack ? 'true' : 'false');
    this.ownTabBtn.setAttribute('aria-selected', isPack ? 'false' : 'true');
    syncRovingTablist(document.getElementById('sticker-mode-switch'));
    this.activePointerId = null;
    this.lastPoint = null;
    this.cachedDrawRect = null;
    if (!isPack && this.drawCanvas.width !== STICKER_DRAW_BUFFER_PX) {
      this.drawCanvas.width = STICKER_DRAW_BUFFER_PX;
      this.drawCanvas.height = STICKER_DRAW_BUFFER_PX;
      this.clearDrawCanvas();
    }
  }

  private syncTriggerButtons(open: boolean): void {
    const val = open ? 'true' : 'false';
    for (const id of ['btn-mode-stickers', 'btn-tablet-stickers', 'btn-compact-stickers']) {
      const btn = document.getElementById(id);
      if (!btn) continue;
      btn.classList.toggle('active', open);
      btn.setAttribute('aria-controls', 'sticker-studio-drawer');
      btn.setAttribute('aria-expanded', val);
      btn.setAttribute('aria-pressed', val);
    }
  }

  open(tier: StudioTier = 'play'): void {
    if (hasOtherOpenDialog()) return;
    this.activeTier = tier;
    this.hasDrawnInk = false;
    this.activePointerId = null;
    this.lastPoint = null;
    this.cachedDrawRect = null;
    this.drawCanvas.width = 0;
    this.drawCanvas.height = 0;

    this.renderThemeTabs();
    this.renderGalleryGrid();
    this.renderColorRow();
    this.syncFinishButtons();
    this.syncCommitState();
    this.setSubTab('pack');

    this.drawer.hidden = false;
    this.shell.dataset.stickerDrawerOpen = 'true';
    this.syncTriggerButtons(true);
    syncDeskPopoverTriggers();
    this.onVisibilityChange?.(true);
    focusFirstInContainer(this.drawer);
  }

  close(): void {
    const wasOpen = !this.drawer.hidden;
    this.teardownBuffers();
    this.drawer.hidden = true;
    this.shell.dataset.stickerDrawerOpen = 'false';
    this.syncTriggerButtons(false);
    syncDeskPopoverTriggers();
    if (wasOpen) this.onVisibilityChange?.(false);
  }

  private teardownBuffers(): void {
    this.activePointerId = null;
    this.lastPoint = null;
    this.cachedDrawRect = null;
    // Release custom draw pad backing store (`CANVAS-MEM-01`)
    this.drawCanvas.width = 0;
    this.drawCanvas.height = 0;
    this.teardownGridThumbCanvases();
  }

  private teardownGridThumbCanvases(): void {
    const thumbs = this.gridEl.querySelectorAll('canvas');
    for (const c of thumbs) {
      c.width = 0;
      c.height = 0;
    }
    this.gridEl.innerHTML = '';
  }

  private clearDrawCanvas(): void {
    this.activePointerId = null;
    this.lastPoint = null;
    if (this.drawCanvas.width <= 0) return;
    const ctx = this.drawCanvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, this.drawCanvas.width, this.drawCanvas.height);
    }
    this.hasDrawnInk = false;
    this.syncCommitState();
  }

  private syncCommitState(): void {
    this.commitBtn.disabled = !this.hasDrawnInk;
    this.commitBtn.classList.toggle('is-disabled', !this.hasDrawnInk);
    this.clearBtn.disabled = !this.hasDrawnInk;
    this.clearBtn.classList.toggle('is-disabled', !this.hasDrawnInk);
  }

  private syncFinishButtons(): void {
    for (const btn of this.finishBtns) {
      const active = btn.dataset.stickerFinish === this.activeFinish;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    this.drawCanvas.dataset.stickerFinish = this.activeFinish;
  }

  private renderThemeTabs(): void {
    const restoreFocus = captureFocusWithin(this.tabsEl);
    this.tabsEl.setAttribute('role', 'group');
    this.tabsEl.innerHTML = '';
    for (const theme of STUDIO_THEMES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = theme.id === this.activeTheme;
      btn.className = active ? 'clay-btn theme-tab-btn active' : 'clay-btn theme-tab-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.stickerTheme = theme.id;
      btn.setAttribute('aria-label', `${theme.label} Stickers`);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.style.setProperty('--tab-accent', theme.accentHex);

      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'btn-svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', THEME_ICONS[theme.id]);
      svg.appendChild(use);
      btn.appendChild(svg);

      bindTactileButtonTap(btn, this.shell, () => {
        this.activeTheme = theme.id;
        this.callbacks.onTapFeedback();
        this.renderThemeTabs();
        this.renderGalleryGrid();
      });
      this.tabsEl.appendChild(btn);
    }
    restoreFocus();
  }

  private renderGalleryGrid(): void {
    const restoreFocus = captureFocusWithin(this.gridEl);
    this.teardownGridThumbCanvases();

    // Show user-created custom stickers in the tray first
    const customAssets = (this.callbacks.getCustomStickers?.() ?? []).filter((a) => a.trayVisible);
    for (const asset of customAssets) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sticker-card-btn custom-sticker-card';
      btn.dataset.touchRole = 'primary';
      btn.dataset.customStickerId = asset.id;
      btn.setAttribute('aria-label', 'Place Custom Sticker');

      const scale = Math.min(1, STICKER_TRAY_THUMB_MAX_PX / Math.max(1, asset.width, asset.height));
      const thumbW = Math.max(1, Math.round(asset.width * scale));
      const thumbH = Math.max(1, Math.round(asset.height * scale));
      const thumb = document.createElement('canvas');
      thumb.className = 'sticker-thumb-canvas';
      thumb.width = thumbW;
      thumb.height = thumbH;
      thumb.setAttribute('aria-hidden', 'true');
      const tctx = thumb.getContext('2d');
      if (tctx) {
        try {
          if (thumbW === asset.width && thumbH === asset.height) {
            const img = tctx.createImageData(asset.width, asset.height);
            decodeAssetRgbaToBytes(asset.rgbaBytes, img.data, asset.width * asset.height);
            tctx.putImageData(img, 0, 0);
          } else {
            const tmp = document.createElement('canvas');
            tmp.width = asset.width;
            tmp.height = asset.height;
            try {
              const tmpCtx = tmp.getContext('2d');
              if (tmpCtx) {
                const img = tmpCtx.createImageData(asset.width, asset.height);
                decodeAssetRgbaToBytes(asset.rgbaBytes, img.data, asset.width * asset.height);
                tmpCtx.putImageData(img, 0, 0);
                tctx.drawImage(tmp, 0, 0, thumbW, thumbH);
              }
            } finally {
              tmp.width = 0;
              tmp.height = 0;
            }
          }
        } catch {
          thumb.width = 0;
          thumb.height = 0;
          continue;
        }
      }
      btn.appendChild(thumb);

      bindTactileButtonTap(btn, this.shell, () => {
        this.callbacks.onPlaceFeedback?.();
        if (this.callbacks.onSelectCustomSticker) {
          this.callbacks.onSelectCustomSticker(asset, asset.finish);
        } else {
          this.callbacks.onCreateCustomSticker(asset);
        }
      });
      this.gridEl.appendChild(btn);
    }

    const stickers = getStickersByTheme(this.activeTheme);
    for (const sticker of stickers) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sticker-card-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.stickerId = sticker.id;
      btn.setAttribute('aria-label', `Place ${sticker.label} Sticker`);

      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 100 100');
      svg.setAttribute('class', 'sticker-thumb-svg');
      svg.setAttribute('aria-hidden', 'true');

      const halo = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      halo.setAttribute('d', sticker.pathData);
      halo.setAttribute('fill', '#FFFDF9');
      halo.setAttribute('stroke', '#FFFDF9');
      halo.setAttribute('stroke-width', '13');
      halo.setAttribute('stroke-linejoin', 'round');
      halo.setAttribute('stroke-linecap', 'round');

      const art = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      art.setAttribute('d', sticker.pathData);
      art.setAttribute('fill', sticker.fillHex);
      art.setAttribute('stroke', '#2B241D');
      art.setAttribute('stroke-width', '3.5');
      art.setAttribute('stroke-linejoin', 'round');
      art.setAttribute('stroke-linecap', 'round');

      svg.appendChild(halo);
      svg.appendChild(art);
      btn.appendChild(svg);

      bindTactileButtonTap(btn, this.shell, () => {
        const chosenFinish = this.activeFinish;
        this.callbacks.onPlaceFeedback?.();
        this.callbacks.onSelectCuratedSticker(sticker, chosenFinish);
      });
      this.gridEl.appendChild(btn);
    }
    restoreFocus();
  }

  private renderColorRow(): void {
    const restoreFocus = captureFocusWithin(this.colorRowEl);
    this.colorRowEl.innerHTML = '';
    const swatches = getSwatchesForTier(this.activeTier);
    for (const swatch of swatches) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = swatch.hex.toLowerCase() === this.activeColor.toLowerCase();
      btn.className = active ? 'swatch-btn sticker-color-btn active' : 'swatch-btn sticker-color-btn';
      btn.dataset.touchRole = 'primary';
      btn.dataset.swatchId = swatch.id;
      btn.dataset.shapeHint = swatch.shapeHint;
      btn.dataset.stickerColor = swatch.hex;
      btn.setAttribute('aria-label', `${swatch.label} sticker ink`);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.style.setProperty('background', swatch.hex);

      bindTactileButtonTap(btn, this.shell, () => {
        this.activeColor = swatch.hex;
        this.callbacks.onTapFeedback();
        this.renderColorRow();
      });
      this.colorRowEl.appendChild(btn);
    }
    restoreFocus();
  }

  private clientToCanvas(clientX: number, clientY: number): { x: number; y: number } {
    let rect = this.cachedDrawRect;
    if (!rect) {
      const measured = this.drawCanvas.getBoundingClientRect();
      rect = { left: measured.left, top: measured.top, width: measured.width, height: measured.height };
      if (rect.width > 0 && rect.height > 0) this.cachedDrawRect = rect;
    }
    const nx = (clientX - rect.left) / Math.max(1, rect.width);
    const ny = (clientY - rect.top) / Math.max(1, rect.height);
    return {
      x: Math.max(0, Math.min(STICKER_DRAW_BUFFER_PX, nx * STICKER_DRAW_BUFFER_PX)),
      y: Math.max(0, Math.min(STICKER_DRAW_BUFFER_PX, ny * STICKER_DRAW_BUFFER_PX)),
    };
  }

  private drawSegment(from: { x: number; y: number }, to: { x: number; y: number }): void {
    if (this.drawCanvas.width <= 0) return;
    const ctx = this.drawCanvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.strokeStyle = this.activeColor;
    ctx.fillStyle = this.activeColor;
    ctx.lineWidth = STICKER_STROKE_WIDTH_PX;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (Math.hypot(to.x - from.x, to.y - from.y) < 0.5) {
      ctx.beginPath();
      ctx.arc(to.x, to.y, STICKER_STROKE_WIDTH_PX * 0.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  private bindCanvasPointers(): void {
    this.drawCanvas.addEventListener('pointerdown', (e) => {
      if (this.drawCanvas.width <= 0 || this.activePointerId !== null) return;
      if (e.button > 0 && e.pointerType === 'mouse') return;
      try {
        this.drawCanvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic test pointers
      }
      this.cachedDrawRect = null;
      const pt = this.clientToCanvas(e.clientX, e.clientY);
      this.activePointerId = e.pointerId;
      this.lastPoint = pt;
      this.drawSegment(pt, pt);
      if (!this.hasDrawnInk) {
        this.hasDrawnInk = true;
        this.syncCommitState();
      }
    });

    this.drawCanvas.addEventListener('pointermove', (e) => {
      if (this.activePointerId !== e.pointerId || !this.lastPoint) return;
      const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
      const list = events.length > 0 ? events : [e];
      for (const cev of list) {
        const pt = this.clientToCanvas(cev.clientX, cev.clientY);
        this.drawSegment(this.lastPoint, pt);
        this.lastPoint = pt;
      }
    });

    const endStroke = (e: PointerEvent) => {
      if (this.activePointerId !== e.pointerId) return;
      this.activePointerId = null;
      this.lastPoint = null;
      this.cachedDrawRect = null;
    };

    this.drawCanvas.addEventListener('pointerup', endStroke);
    this.drawCanvas.addEventListener('pointercancel', endStroke);
    this.drawCanvas.addEventListener('lostpointercapture', endStroke);
  }

  private handleCommitCustomSticker(): void {
    if (this.drawCanvas.width <= 0) return;
    const w = this.drawCanvas.width;
    const h = this.drawCanvas.height;
    const readCanvas = document.createElement('canvas');
    readCanvas.width = w;
    readCanvas.height = h;
    let raw: ImageData;
    try {
      const rctx = readCanvas.getContext('2d', { willReadFrequently: true });
      if (!rctx) return;
      rctx.drawImage(this.drawCanvas, 0, 0);
      raw = rctx.getImageData(0, 0, w, h);
    } finally {
      readCanvas.width = 0;
      readCanvas.height = 0;
    }
    const bounds = extractTrimmedStickerBounds(raw.data, w, h);
    if (!bounds) {
      this.callbacks.onTapFeedback();
      showInfoToast(this.shell, 'Draw a little bigger to make a sticker!');
      return;
    }

    const trimW = bounds.maxX - bounds.minX + 1;
    const trimH = bounds.maxY - bounds.minY + 1;
    const fitted = fitStickerDimensions(trimW, trimH, DIE_CUT_BORDER_PX, STICKER_MAX_DIM);

    const workCanvas = document.createElement('canvas');
    workCanvas.width = fitted.canvasWidth;
    workCanvas.height = fitted.canvasHeight;
    let trimmed: ImageData;
    try {
      const wctx = workCanvas.getContext('2d', { willReadFrequently: true });
      if (!wctx) return;
      wctx.drawImage(
        this.drawCanvas,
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
      workCanvas.width = 0;
      workCanvas.height = 0;
    }

    const finish = this.activeFinish;
    const seed = (Date.now() ^ (this.customCounter * 2654435761)) >>> 0;
    const dieCut = applyDieCutBorderToRgba(trimmed.data, fitted.canvasWidth, fitted.canvasHeight, {
      borderPx: DIE_CUT_BORDER_PX,
      finish,
      seed,
    });
    if (!dieCut) {
      this.callbacks.onTapFeedback();
      showInfoToast(this.shell, 'Draw a little bigger to make a sticker!');
      return;
    }

    const rgbaBytes = compressAssetRgbaBuffer(dieCut.rgba);

    const asset: StickerAsset = {
      id: `stk-custom-${Date.now()}-${this.customCounter++}`,
      createdAt: Date.now(),
      trayVisible: true,
      width: dieCut.width,
      height: dieCut.height,
      finish,
      rgbaBytes,
    };

    this.callbacks.onPlaceFeedback?.();
    this.callbacks.onCreateCustomSticker(asset);
    this.clearDrawCanvas();
    this.renderGalleryGrid();
    this.setSubTab('pack');
  }
}
