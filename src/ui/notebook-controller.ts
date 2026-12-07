import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT } from '../core/constants';
import type { StickerAsset, StudioMode, StudioPreferences } from '../core/types';
import { computeScreenMatchedArtboard } from '../core/viewport-canvas-math';
import type { CanvasStack } from '../render/canvas-stack';
import { savePreferences } from '../storage/prefs-store';
import type { StudioDatabase } from '../storage/studio-db';
import type { ArtworkSessionManager } from './artwork-session';
import { isPortraitPhoneViewport } from './desk-toolbar';

export function hasUserSheetMarks(stack: CanvasStack): boolean {
  return stack.history.getActiveCommands().some((c) => c.kind !== 'set_paper' && c.kind !== 'set_coloring');
}

export function resolveScreenMatchedSheetDims(): { width: number; height: number } {
  const mat = typeof document !== 'undefined' ? document.querySelector<HTMLElement>('.paper-mat') : null;
  const r = mat?.getBoundingClientRect();
  if (r && r.width > 40 && r.height > 40) {
    return computeScreenMatchedArtboard(r.width, r.height);
  }
  return isPortraitPhoneViewport() ? { ...ARTBOARD_PORTRAIT } : { ...ARTBOARD_LANDSCAPE };
}

export interface NotebookHost {
  db: StudioDatabase;
  stack: CanvasStack;
  session: ArtworkSessionManager;
  shell: HTMLElement;
  getPrefs: () => StudioPreferences;
  getMode: () => StudioMode;
  setMode: (mode: StudioMode) => void;
  getActiveArtworkId: () => string;
  setActiveArtworkId: (id: string) => void;
  getStoredCommandCount: () => number;
  setStoredCommandCount: (n: number) => void;
  closeStickerDrawer: () => void;
  closePopovers: () => void;
  applySmartInitialCamera: () => void;
  syncAllUi: () => void;
  playClearFeedback: () => void;
  openColoringPicker: () => void;
}

/**
 * Coordinates Option D ("Two Open Notebooks on the Desk"):
 * maintains separate Draw (`activeDrawArtworkId`, screen-matched) and Color (`activeColorArtworkId`,
 * locked coloring template) sheets without losing strokes, cropping, or polluting Gallery with empty saves.
 */
export class NotebookController {
  private colorPageByDraftId = new Map<string, string>();
  private draftDrawArtworkId: string | null = null;
  private draftColorArtworkId: string | null = null;
  private switchEpoch = 0;

  constructor(private host: NotebookHost) {}

  syncPointersFromPrefs(): void {
    const prefs = this.host.getPrefs();
    this.draftDrawArtworkId = prefs.activeDrawArtworkId ?? null;
    this.draftColorArtworkId = prefs.activeColorArtworkId ?? null;
  }

  private allocateArtworkId(prefix = 'art'): string {
    return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  }

  private rememberActivePointer(): void {
    const prefs = this.host.getPrefs();
    const id = this.host.getActiveArtworkId();
    const hasMarks = hasUserSheetMarks(this.host.stack) || this.host.getStoredCommandCount() > 0;
    let changed = false;
    if (this.host.getMode() === 'color' || this.host.stack.getActiveColoringPageId()) {
      this.draftColorArtworkId = id;
      if (hasMarks && prefs.activeColorArtworkId !== id) {
        prefs.activeColorArtworkId = id;
        changed = true;
      }
    } else {
      this.draftDrawArtworkId = id;
      if (hasMarks && prefs.activeDrawArtworkId !== id) {
        prefs.activeDrawArtworkId = id;
        changed = true;
      }
    }
    if (changed) savePreferences(prefs);
  }

  markActiveNotebookPersisted(): void {
    this.rememberActivePointer();
  }

  async getStartedColoringThumbnails(): Promise<Map<string, ArrayBuffer>> {
    const map = new Map<string, ArrayBuffer>();
    try {
      const arts = await this.host.db.listArtworks();
      for (const art of arts) {
        if (
          art.coloringSheetId &&
          !art.deletedAt &&
          art.thumbnailBytes.byteLength > 0 &&
          !map.has(art.coloringSheetId)
        ) {
          map.set(art.coloringSheetId, art.thumbnailBytes);
        }
      }
    } catch {
      // IndexedDB unavailable in restricted environments
    }
    return map;
  }

  async flushIfDirty(): Promise<void> {
    const hasMarks = hasUserSheetMarks(this.host.stack) || this.host.getStoredCommandCount() > 0;
    if (!hasMarks) {
      this.host.session.cancelPendingSnapshot();
      return;
    }
    this.rememberActivePointer();
    await this.host.session.flushSnapshotNow(this.host.getActiveArtworkId(), this.host.getPrefs());
  }

  async openArtworkById(id: string, opts?: { keepStickerDrawer?: boolean; epoch?: number }): Promise<void> {
    const epoch = opts?.epoch ?? ++this.switchEpoch;
    if (!opts?.keepStickerDrawer) {
      this.host.closeStickerDrawer();
    }
    this.host.session.cancelPendingSnapshot();
    const [replay, meta] = await Promise.all([this.host.db.getReplay(id), this.host.db.getArtworkMeta(id)]);
    if (epoch !== this.switchEpoch) return;
    this.host.setActiveArtworkId(id);
    const hasSetColoring = Boolean(replay?.commands.some((c) => c.kind === 'set_coloring'));
    const initialColoringId = !hasSetColoring ? (meta?.coloringSheetId ?? null) : null;

    if (replay) {
      await this.host.session.hydrateAssetsForCommands(
        replay.commands,
        meta?.coloringSheetId,
        meta?.referencedAssetIds
      );
      if (epoch !== this.switchEpoch) return;
      if (meta?.width && meta?.height) {
        this.host.stack.resizeArtboard(meta.width, meta.height, this.host.getPrefs().tier);
      }
      if (meta?.paperId) {
        this.host.stack.setPaper(meta.paperId, false);
      }
      this.host.setStoredCommandCount(replay.commands.length);
      await this.host.stack.replayFromCommands(replay.commands, this.host.getPrefs().tier, initialColoringId);
    } else {
      if (initialColoringId) {
        await this.host.session.hydrateAssetsForCommands([], initialColoringId, meta?.referencedAssetIds);
        if (epoch !== this.switchEpoch) return;
      }
      this.host.setStoredCommandCount(0);
      const fallbackDims = initialColoringId ? ARTBOARD_LANDSCAPE : resolveScreenMatchedSheetDims();
      this.host.stack.resizeArtboard(fallbackDims.width, fallbackDims.height, this.host.getPrefs().tier);
      this.host.stack.resetBlankArtboard(this.host.getPrefs().tier);
      if (initialColoringId) {
        await this.host.stack.setInitialColoringPage(initialColoringId, this.host.getPrefs().tier);
      }
    }
    if (epoch !== this.switchEpoch) return;

    const isColor = this.host.stack.getActiveColoringPageId() !== null;
    this.host.setMode(isColor ? 'color' : 'draw');
    this.host.shell.dataset.mode = this.host.getMode();
    this.host.applySmartInitialCamera();
    this.rememberActivePointer();
    this.host.syncAllUi();
  }

  async switchToDrawNotebook(): Promise<void> {
    const epoch = ++this.switchEpoch;
    this.host.closePopovers();
    this.host.closeStickerDrawer();
    if (this.host.getMode() === 'draw' && !this.host.stack.getActiveColoringPageId()) {
      return;
    }
    await this.flushIfDirty();
    if (epoch !== this.switchEpoch) return;

    const candidateId = this.draftDrawArtworkId ?? this.host.getPrefs().activeDrawArtworkId;
    if (candidateId && candidateId !== this.host.getActiveArtworkId()) {
      const meta = await this.host.db.getArtworkMeta(candidateId);
      if (epoch !== this.switchEpoch) return;
      if (meta && !meta.deletedAt) {
        await this.openArtworkById(candidateId, { keepStickerDrawer: true, epoch });
        return;
      }
    }
    await this.openBlankDrawSheet(false, { keepStickerDrawer: true, epoch });
  }

  async switchToColorNotebookOrPicker(): Promise<void> {
    const epoch = ++this.switchEpoch;
    this.host.closePopovers();
    this.host.closeStickerDrawer();
    if (this.host.getMode() === 'color' && this.host.stack.getActiveColoringPageId()) {
      this.host.openColoringPicker();
      return;
    }
    const candidateId = this.draftColorArtworkId ?? this.host.getPrefs().activeColorArtworkId;
    if (candidateId && candidateId !== this.host.getActiveArtworkId()) {
      const meta = await this.host.db.getArtworkMeta(candidateId);
      if (epoch !== this.switchEpoch) return;
      if (meta && !meta.deletedAt) {
        await this.flushIfDirty();
        if (epoch !== this.switchEpoch) return;
        await this.openArtworkById(candidateId, { keepStickerDrawer: true, epoch });
        return;
      }
      const pendingPageId = this.colorPageByDraftId.get(candidateId);
      if (pendingPageId) {
        await this.selectColoringPage(pendingPageId, true, { keepStickerDrawer: true, epoch });
        return;
      }
    }
    this.host.openColoringPicker();
  }

  async selectColoringPage(
    pageId: string | null,
    forceFresh = false,
    opts?: { keepStickerDrawer?: boolean; epoch?: number }
  ): Promise<void> {
    if (pageId === null) {
      await this.switchToDrawNotebook();
      return;
    }
    const epoch = opts?.epoch ?? ++this.switchEpoch;
    if (!opts?.keepStickerDrawer) {
      this.host.closeStickerDrawer();
    }
    await this.flushIfDirty();
    if (epoch !== this.switchEpoch) return;

    if (!forceFresh) {
      try {
        const saved = await this.host.db.listArtworks();
        if (epoch !== this.switchEpoch) return;
        const existing = saved.find((a) => a.coloringSheetId === pageId && !a.deletedAt);
        if (existing) {
          if (existing.id !== this.host.getActiveArtworkId()) {
            await this.openArtworkById(existing.id, { keepStickerDrawer: true, epoch });
          } else {
            this.host.setMode('color');
            this.host.shell.dataset.mode = 'color';
            this.host.syncAllUi();
          }
          return;
        }
      } catch {
        // Proceed with fresh coloring sheet if IDB unavailable
      }
    }

    const newId = this.allocateArtworkId('art');
    this.draftColorArtworkId = newId;
    this.colorPageByDraftId.set(newId, pageId);
    this.host.setActiveArtworkId(newId);
    this.host.setStoredCommandCount(0);
    const dims = pageId.startsWith('custom-coloring-') ? this.host.stack.getDimensions() : ARTBOARD_LANDSCAPE;
    this.host.stack.resizeArtboard(dims.width, dims.height, this.host.getPrefs().tier);
    this.host.stack.resetBlankArtboard(this.host.getPrefs().tier);
    await this.host.stack.setInitialColoringPage(pageId, this.host.getPrefs().tier);
    if (epoch !== this.switchEpoch) return;
    this.host.applySmartInitialCamera();
    this.host.setMode('color');
    this.host.shell.dataset.mode = 'color';
    const prefs = this.host.getPrefs();
    prefs.stayInsideLines = true;
    this.host.stack.setStayInsideLines(true);
    savePreferences(prefs);
    this.host.syncAllUi();
  }

  async openBlankDrawSheet(
    playFeedback = true,
    opts?: { keepStickerDrawer?: boolean; epoch?: number }
  ): Promise<void> {
    const epoch = opts?.epoch ?? ++this.switchEpoch;
    if (!opts?.keepStickerDrawer) {
      this.host.closeStickerDrawer();
    }
    await this.flushIfDirty();
    if (epoch !== this.switchEpoch) return;
    const newId = this.allocateArtworkId('art');
    this.draftDrawArtworkId = newId;
    this.host.setActiveArtworkId(newId);
    this.host.setStoredCommandCount(0);
    const dims = resolveScreenMatchedSheetDims();
    this.host.stack.resizeArtboard(dims.width, dims.height, this.host.getPrefs().tier);
    this.host.stack.resetBlankArtboard(this.host.getPrefs().tier);
    this.host.stack.setZoom(1, 0, 0);
    this.host.setMode('draw');
    this.host.shell.dataset.mode = 'draw';
    this.host.closePopovers();
    this.host.syncAllUi();
    if (playFeedback) this.host.playClearFeedback();
  }

  async startFreshSheet(): Promise<void> {
    const activePageId = this.host.stack.getActiveColoringPageId();
    if (this.host.getMode() === 'color' && activePageId && !activePageId.startsWith('custom-coloring-')) {
      this.host.closePopovers();
      await this.selectColoringPage(activePageId, true);
      this.host.playClearFeedback();
      return;
    }
    await this.openBlankDrawSheet(true);
  }

  async convertDrawingToColoringSheet(): Promise<number> {
    const extracted = this.host.stack.extractDrawingColoringLines();
    if (extracted.regionCount <= 0 || extracted.rgbaBytes.byteLength === 0) {
      return 0;
    }
    await this.flushIfDirty();
    const asset: StickerAsset = {
      id: `custom-coloring-${Date.now()}`,
      createdAt: Date.now(),
      width: extracted.width,
      height: extracted.height,
      finish: 'matte',
      trayVisible: false,
      rgbaBytes: extracted.rgbaBytes,
    };
    this.host.stack.registerCustomColoringAsset(asset);
    void this.host.db.saveStickerAsset(asset).catch(() => undefined);

    const newId = this.allocateArtworkId('art');
    this.draftColorArtworkId = newId;
    this.colorPageByDraftId.set(newId, asset.id);
    this.host.setActiveArtworkId(newId);
    this.host.setStoredCommandCount(0);
    this.host.stack.resizeArtboard(extracted.width, extracted.height, this.host.getPrefs().tier);
    this.host.stack.resetBlankArtboard(this.host.getPrefs().tier);
    await this.host.stack.setInitialColoringPage(asset.id, this.host.getPrefs().tier);
    this.host.applySmartInitialCamera();
    this.host.setMode('color');
    this.host.shell.dataset.mode = 'color';
    const prefs = this.host.getPrefs();
    prefs.stayInsideLines = true;
    this.host.stack.setStayInsideLines(true);
    savePreferences(prefs);
    this.host.syncAllUi();
    return extracted.regionCount;
  }

  handleArtworkDeleted(id: string): void {
    const prefs = this.host.getPrefs();
    let changed = false;
    if (prefs.activeDrawArtworkId === id) {
      prefs.activeDrawArtworkId = undefined;
      changed = true;
    }
    if (prefs.activeColorArtworkId === id) {
      prefs.activeColorArtworkId = undefined;
      changed = true;
    }
    if (this.draftDrawArtworkId === id) this.draftDrawArtworkId = null;
    if (this.draftColorArtworkId === id) this.draftColorArtworkId = null;
    if (changed) savePreferences(prefs);
    void this.host.session.enforceStorageQuotaGuard();
  }
}
