import { OUTLINE_EXTRACT_COOLDOWN_MS } from '../core/constants';
import type { StickerAsset, StudioMode, StudioPreferences } from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import { savePreferences } from '../storage/prefs-store';
import type { StudioDatabase } from '../storage/studio-db';
import type { ArtworkSessionManager } from './artwork-session';
import {
  clearDeletedArtworkPrefsOp,
  preSyncPhoneFolioHeaderForMeasurement,
  rememberActiveNotebookPointerOp,
  resolveScreenMatchedSheetDims,
} from './notebook-helpers';
import {
  type NotebookRestoreHost,
  runOpenArtworkByIdOp,
  runRestoreLatestOnBootOp,
} from './notebook-restore-ops';

export { resolveScreenMatchedSheetDims };

export function hasUserSheetMarks(stack: CanvasStack): boolean {
  return stack.hasVisualMarks();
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
  prepareToolForFreshSheet: () => void;
  applySmartInitialCamera: () => void;
  syncAllUi: () => void;
  playClearFeedback: () => void;
  onSheetLoaded?: () => void;
}

/**
 * Coordinates the independent Draw and Color notebooks on the desk:
 * maintains separate Draw (`activeDrawArtworkId`) and Color (`activeColorArtworkId`) sheets
 * with O(1) warm-cache & `256x256` tile switching (zero blocking `toBlob` or command replays).
 */
export class NotebookController {
  #colorPageByDraftId = new Map<string, string>();
  #draftDrawArtworkId: string | null = null;
  #draftColorArtworkId: string | null = null;
  #lastDeletedActiveId: string | null = null;
  #switchEpoch = 0;
  #loadingSheetCount = 0;
  #activeSheetLoaded = true;
  #outlineInFlight = false;
  #lastOutlineAt = 0;

  #host: NotebookHost;

  constructor(host: NotebookHost) {
    this.#host = host;
  }

  #rememberDraftColorPage(artworkId: string, pageId: string): void {
    this.#colorPageByDraftId.delete(artworkId);
    this.#colorPageByDraftId.set(artworkId, pageId);
    while (this.#colorPageByDraftId.size > 4) {
      const oldest = this.#colorPageByDraftId.keys().next().value;
      if (oldest === undefined) break;
      this.#colorPageByDraftId.delete(oldest);
    }
  }

  isLoadingSheet = (): boolean => this.#loadingSheetCount > 0;

  syncPointersFromPrefs(): void {
    const prefs = this.#host.getPrefs();
    this.#draftDrawArtworkId = prefs.activeDrawArtworkId ?? null;
    this.#draftColorArtworkId = prefs.activeColorArtworkId ?? null;
  }

  #allocateArtworkId(prefix = 'art'): string {
    return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  }

  #rememberActivePointer(): void {
    rememberActiveNotebookPointerOp({
      prefs: this.#host.getPrefs(),
      id: this.#host.getActiveArtworkId(),
      mode: this.#host.getMode(),
      stack: this.#host.stack,
      storedCommandCount: this.#host.getStoredCommandCount(),
      setDraftColorArtworkId: (id) => (this.#draftColorArtworkId = id),
      setDraftDrawArtworkId: (id) => (this.#draftDrawArtworkId = id),
    });
  }

  markActiveNotebookPersisted(): void {
    this.#host.stack.flushProceduralColoringCache();
    this.#rememberActivePointer();
  }

  async #stashActiveForSwitch(epoch: number): Promise<void> {
    if (!this.#activeSheetLoaded || this.#loadingSheetCount > 1) {
      this.#host.session.cancelPendingSnapshot();
      return;
    }
    await this.#host.session.flushPendingPersistence();
    if (epoch !== this.#switchEpoch || !this.#activeSheetLoaded) return;
    this.#host.stack.revertPendingRotationOrigin?.(true);
    const activeId = this.#host.getActiveArtworkId();
    const cmdCount = this.#host.session.hasArtworkState(activeId)
      ? this.#host.session.getArtworkCommandCursor(activeId)
      : this.#host.getStoredCommandCount();
    const hasMarks = hasUserSheetMarks(this.#host.stack) || cmdCount > 0;
    if (!hasMarks) {
      this.#host.session.cancelPendingSnapshot();
      return;
    }
    this.#rememberActivePointer();
    await this.#host.session.stashActiveToWarmCache(
      activeId,
      this.#host.getPrefs(),
      cmdCount,
      () => epoch !== this.#switchEpoch
    );
  }

  async flushIfDirty(): Promise<void> {
    const preId = this.#host.getActiveArtworkId();
    const preCmdCount = this.#host.session.hasArtworkState(preId)
      ? this.#host.session.getArtworkCommandCursor(preId)
      : this.#host.getStoredCommandCount();
    if (this.#activeSheetLoaded && (hasUserSheetMarks(this.#host.stack) || preCmdCount > 0)) {
      this.#rememberActivePointer();
    }
    await this.#host.session.flushPendingPersistence();
    if (!this.#activeSheetLoaded) return;
    const activeId = this.#host.getActiveArtworkId();
    const cmdCount = this.#host.session.hasArtworkState(activeId)
      ? this.#host.session.getArtworkCommandCursor(activeId)
      : this.#host.getStoredCommandCount();
    const hasMarks = hasUserSheetMarks(this.#host.stack) || cmdCount > 0;
    if (!hasMarks) {
      this.#host.session.cancelPendingSnapshot();
      return;
    }
    this.#rememberActivePointer();
    await this.#host.session.flushSnapshotNow(activeId, this.#host.getPrefs());
  }

  #buildRestoreHost(): NotebookRestoreHost {
    return {
      db: this.#host.db,
      stack: this.#host.stack,
      session: this.#host.session,
      shell: this.#host.shell,
      getPrefs: this.#host.getPrefs,
      getMode: this.#host.getMode,
      setMode: this.#host.setMode,
      getActiveArtworkId: this.#host.getActiveArtworkId,
      setActiveArtworkId: this.#host.setActiveArtworkId,
      setStoredCommandCount: this.#host.setStoredCommandCount,
      setActiveSheetLoaded: (loaded) => {
        this.#activeSheetLoaded = loaded;
      },
      nextSwitchEpoch: () => ++this.#switchEpoch,
      getSwitchEpoch: () => this.#switchEpoch,
      allocateArtworkId: (prefix) => this.#allocateArtworkId(prefix),
      closeStickerDrawer: this.#host.closeStickerDrawer,
      stashActiveForSwitch: (epoch) => this.#stashActiveForSwitch(epoch),
      prepareToolForFreshSheet: this.#host.prepareToolForFreshSheet,
      applySmartInitialCamera: this.#host.applySmartInitialCamera,
      rememberActivePointer: () => this.#rememberActivePointer(),
      markActiveNotebookPersisted: () => this.markActiveNotebookPersisted(),
      syncPointersFromPrefs: () => this.syncPointersFromPrefs(),
      syncAllUi: this.#host.syncAllUi,
    };
  }

  async restoreLatestOnBoot(force = false): Promise<void> {
    this.#loadingSheetCount += 1;
    let loaded = false;
    try {
      loaded = await runRestoreLatestOnBootOp(this.#buildRestoreHost(), force);
    } finally {
      this.#loadingSheetCount = Math.max(0, this.#loadingSheetCount - 1);
    }
    if (loaded && this.#loadingSheetCount === 0) this.#host.onSheetLoaded?.();
  }

  async openArtworkById(
    id: string,
    opts?: { keepStickerDrawer?: boolean; epoch?: number; skipStash?: boolean }
  ): Promise<void> {
    this.#loadingSheetCount += 1;
    let loaded = false;
    try {
      loaded = await runOpenArtworkByIdOp(this.#buildRestoreHost(), id, opts);
    } finally {
      this.#loadingSheetCount = Math.max(0, this.#loadingSheetCount - 1);
    }
    if (loaded && this.#loadingSheetCount === 0) this.#host.onSheetLoaded?.();
  }

  #measureCleanSheetDims(isColor: boolean, keepCurrentDims = false): { width: number; height: number } {
    this.#host.closePopovers();
    this.#host.applySmartInitialCamera();
    preSyncPhoneFolioHeaderForMeasurement(isColor, this.#host.getPrefs().tier);
    return keepCurrentDims ? this.#host.stack.getDimensions() : resolveScreenMatchedSheetDims();
  }

  #prepareFreshSheetState(
    newId: string,
    dims: { width: number; height: number },
    isColor: boolean,
    pageId?: string
  ): void {
    const tier = this.#host.getPrefs().tier;
    this.#host.session.cancelPendingSnapshot();
    this.#host.prepareToolForFreshSheet();
    if (isColor) {
      this.#draftColorArtworkId = newId;
      if (pageId) this.#rememberDraftColorPage(newId, pageId);
    } else {
      this.#draftDrawArtworkId = newId;
    }
    this.#host.setActiveArtworkId(newId);
    this.#host.setStoredCommandCount(0);
    this.#host.session.setArtworkState(newId, 0, 0, 0);
    preSyncPhoneFolioHeaderForMeasurement(isColor, tier);
    this.#host.stack.resizeArtboard(dims.width, dims.height, tier, false);
    this.#host.stack.resetBlankArtboard(tier);
  }

  #finishColorSheetSetup(): void {
    this.#host.applySmartInitialCamera();
    this.#host.setMode('color');
    this.#host.shell.dataset.mode = 'color';
    const prefs = this.#host.getPrefs();
    prefs.stayInsideLines = true;
    this.#host.stack.setStayInsideLines(true);
    savePreferences(prefs);
    this.#host.syncAllUi();
  }

  async selectColoringPage(
    pageId: string | null,
    forceFresh = true,
    opts?: { keepStickerDrawer?: boolean; epoch?: number }
  ): Promise<void> {
    if (pageId === null) {
      await this.openBlankDrawSheet(true, opts);
      return;
    }
    const epoch = opts?.epoch ?? ++this.#switchEpoch;
    this.#loadingSheetCount += 1;
    try {
      if (!opts?.keepStickerDrawer) this.#host.closeStickerDrawer();
      await this.#stashActiveForSwitch(epoch);
      if (epoch !== this.#switchEpoch) return;

      if (!forceFresh) {
        try {
          const existing = await this.#host.db.findArtworkByColoringSheetId(pageId);
          if (epoch !== this.#switchEpoch) return;
          if (existing) {
            if (existing.id !== this.#host.getActiveArtworkId()) {
              await runOpenArtworkByIdOp(this.#buildRestoreHost(), existing.id, {
                keepStickerDrawer: true,
                epoch,
                skipStash: true,
              });
            } else {
              this.#host.setMode('color');
              this.#host.shell.dataset.mode = 'color';
              this.#host.syncAllUi();
            }
            return;
          }
        } catch {
          // Proceed with fresh coloring sheet if IDB unavailable
        }
      }

      const newId = this.#allocateArtworkId('art');
      const dims = this.#measureCleanSheetDims(true, pageId.startsWith('custom-coloring-'));
      this.#activeSheetLoaded = false;
      this.#prepareFreshSheetState(newId, dims, true, pageId);
      await this.#host.stack.setInitialColoringPage(pageId, this.#host.getPrefs().tier);
      if (epoch !== this.#switchEpoch) return;
      this.#activeSheetLoaded = true;
      this.#finishColorSheetSetup();
    } finally {
      this.#loadingSheetCount = Math.max(0, this.#loadingSheetCount - 1);
    }
  }

  async rerollProceduralColoringPage(pageId: string): Promise<void> {
    if (hasUserSheetMarks(this.#host.stack) || this.#host.getStoredCommandCount() > 0) {
      await this.selectColoringPage(pageId, true);
      return;
    }
    this.#loadingSheetCount += 1;
    try {
      const epoch = ++this.#switchEpoch;
      this.#host.closeStickerDrawer();
      this.#host.prepareToolForFreshSheet();
      const activeId = this.#host.getActiveArtworkId();
      this.#host.session.cancelPendingSnapshot();
      this.#host.session.warmCache.invalidate(activeId);
      const dims = this.#measureCleanSheetDims(true);
      this.#rememberDraftColorPage(activeId, pageId);
      this.#draftColorArtworkId = activeId;
      this.#host.stack.resizeArtboard(dims.width, dims.height, this.#host.getPrefs().tier, false);
      this.#host.stack.resetBlankArtboard(this.#host.getPrefs().tier);
      await this.#host.stack.setInitialColoringPage(pageId, this.#host.getPrefs().tier);
      if (epoch !== this.#switchEpoch) return;
      this.#finishColorSheetSetup();
    } finally {
      this.#loadingSheetCount = Math.max(0, this.#loadingSheetCount - 1);
    }
  }

  async reloadEmptyColoringForDimensions(width: number, height: number): Promise<void> {
    const activePageId = this.#host.stack.getActiveColoringPageId();
    if (
      !activePageId ||
      activePageId.startsWith('custom-coloring-') ||
      hasUserSheetMarks(this.#host.stack) ||
      this.#host.getStoredCommandCount() > 0
    ) {
      return;
    }
    this.#loadingSheetCount += 1;
    try {
      const tier = this.#host.getPrefs().tier;
      const epoch = ++this.#switchEpoch;
      this.#host.session.cancelPendingSnapshot();
      this.#host.session.warmCache.invalidate(this.#host.getActiveArtworkId());
      this.#host.stack.resizeArtboard(width, height, tier, false);
      this.#host.stack.resetBlankArtboard(tier);
      await this.#host.stack.setInitialColoringPage(activePageId, tier);
      if (epoch !== this.#switchEpoch) return;
      this.#host.applySmartInitialCamera();
      this.#host.syncAllUi();
    } finally {
      this.#loadingSheetCount = Math.max(0, this.#loadingSheetCount - 1);
    }
  }

  async openBlankDrawSheet(
    playFeedback = true,
    opts?: { keepStickerDrawer?: boolean; epoch?: number; skipStash?: boolean }
  ): Promise<void> {
    if (
      !opts?.skipStash &&
      this.#host.getMode() === 'draw' &&
      !this.#host.stack.getActiveColoringPageId() &&
      !hasUserSheetMarks(this.#host.stack) &&
      this.#host.getStoredCommandCount() === 0
    ) {
      if (!opts?.keepStickerDrawer) this.#host.closeStickerDrawer();
      this.#host.prepareToolForFreshSheet();
      const target = this.#measureCleanSheetDims(false);
      const cur = this.#host.stack.getDimensions();
      if (cur.width !== target.width || cur.height !== target.height) {
        this.#host.stack.resizeArtboard(target.width, target.height, this.#host.getPrefs().tier, false);
        this.#host.applySmartInitialCamera();
      }
      this.#host.syncAllUi();
      if (playFeedback) this.#host.playClearFeedback();
      return;
    }
    const epoch = opts?.epoch ?? ++this.#switchEpoch;
    this.#loadingSheetCount += 1;
    try {
      if (!opts?.keepStickerDrawer) this.#host.closeStickerDrawer();
      if (!opts?.skipStash) {
        await this.#stashActiveForSwitch(epoch);
        if (epoch !== this.#switchEpoch) return;
      }
      this.#prepareFreshSheetState(this.#allocateArtworkId('art'), this.#measureCleanSheetDims(false), false);
      this.#activeSheetLoaded = true;
      this.#host.applySmartInitialCamera();
      this.#host.setMode('draw');
      this.#host.shell.dataset.mode = 'draw';
      this.#host.syncAllUi();
      if (playFeedback) this.#host.playClearFeedback();
    } finally {
      this.#loadingSheetCount = Math.max(0, this.#loadingSheetCount - 1);
    }
  }

  async startFreshSheet(): Promise<void> {
    const activePageId = this.#host.stack.getActiveColoringPageId();
    if (this.#host.getMode() === 'color' && activePageId && !activePageId.startsWith('custom-coloring-')) {
      this.#host.closePopovers();
      await this.selectColoringPage(activePageId, true);
      this.#host.playClearFeedback();
      return;
    }
    await this.openBlankDrawSheet(true);
  }

  async convertDrawingToColoringSheet(): Promise<number> {
    const now = Date.now();
    if (this.#outlineInFlight || now - this.#lastOutlineAt < OUTLINE_EXTRACT_COOLDOWN_MS) {
      return -1;
    }
    const curPage = this.#host.stack.getActiveColoringPageId();
    if (curPage?.startsWith('custom-coloring-') && !hasUserSheetMarks(this.#host.stack)) {
      return 0;
    }
    const extracted = this.#host.stack.extractDrawingColoringLines();
    if (extracted.regionCount <= 0 || extracted.rgbaBytes.byteLength === 0) {
      return 0;
    }
    const epoch = ++this.#switchEpoch;
    this.#host.closeStickerDrawer();
    this.#outlineInFlight = true;
    this.#loadingSheetCount += 1;
    try {
      await this.#stashActiveForSwitch(epoch);
      if (epoch !== this.#switchEpoch) return -1;
      const asset: StickerAsset = {
        id: `custom-coloring-${Date.now()}`,
        createdAt: Date.now(),
        width: extracted.width,
        height: extracted.height,
        finish: 'matte',
        trayVisible: false,
        rgbaBytes: extracted.rgbaBytes,
      };
      this.#host.stack.registerCustomColoringAsset(asset);
      this.#host.session.trackAssetSave(this.#host.db.saveStickerAsset(asset));

      this.#activeSheetLoaded = false;
      this.#prepareFreshSheetState(
        this.#allocateArtworkId('art'),
        { width: extracted.width, height: extracted.height },
        true,
        asset.id
      );
      await this.#host.stack.setInitialColoringPage(asset.id, this.#host.getPrefs().tier);
      if (epoch !== this.#switchEpoch) return extracted.regionCount;
      this.#activeSheetLoaded = true;
      this.#finishColorSheetSetup();
      return extracted.regionCount;
    } finally {
      this.#outlineInFlight = false;
      this.#lastOutlineAt = Date.now();
      this.#loadingSheetCount = Math.max(0, this.#loadingSheetCount - 1);
    }
  }

  handleArtworkDeleted(id: string): void {
    this.#host.session.cancelPendingSnapshot();
    this.#host.session.deleteArtworkState(id);
    clearDeletedArtworkPrefsOp(this.#host.getPrefs(), id);
    if (this.#draftDrawArtworkId === id) this.#draftDrawArtworkId = null;
    if (this.#draftColorArtworkId === id) this.#draftColorArtworkId = null;
    if (this.#host.getActiveArtworkId() === id) {
      this.#lastDeletedActiveId = id;
      void this.openBlankDrawSheet(false, { skipStash: true });
    }
    void this.#host.session.enforceStorageQuotaGuard();
  }

  async handleArtworkRestored(id: string): Promise<void> {
    const prefs = this.#host.getPrefs();
    const wasDeletedActive = this.#lastDeletedActiveId === id;
    if (wasDeletedActive) this.#lastDeletedActiveId = null;
    if (!prefs.lastActiveArtworkId) {
      prefs.lastActiveArtworkId = id;
      savePreferences(prefs);
    }
    if (
      wasDeletedActive &&
      !this.#host.stack.getActiveColoringPageId() &&
      !hasUserSheetMarks(this.#host.stack) &&
      this.#host.getStoredCommandCount() === 0
    ) {
      await this.openArtworkById(id, { skipStash: true, keepStickerDrawer: true });
    }
  }
}
