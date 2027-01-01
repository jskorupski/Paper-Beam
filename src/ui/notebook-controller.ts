import { OUTLINE_EXTRACT_COOLDOWN_MS } from '../core/constants';
import type {
  StickerAsset,
  StoredArtworkMeta,
  StoredArtworkReplay,
  StoredTileRecord,
  StudioMode,
  StudioPreferences,
} from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import { savePreferences } from '../storage/prefs-store';
import type { StudioDatabase } from '../storage/studio-db';
import type { ArtworkSessionManager } from './artwork-session';
import {
  clearDeletedArtworkPrefsOp,
  clearStaleActivePrefs,
  preSyncPhoneFolioHeaderForMeasurement,
  rememberActiveNotebookPointerOp,
  resolveScreenMatchedSheetDims,
  runRestoreFromReplayFallbackOp,
} from './notebook-helpers';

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
  private colorPageByDraftId = new Map<string, string>();
  private draftDrawArtworkId: string | null = null;
  private draftColorArtworkId: string | null = null;
  private lastDeletedActiveId: string | null = null;
  private switchEpoch = 0;
  private loadingSheetCount = 0;
  private activeSheetLoaded = true;
  private outlineInFlight = false;
  private lastOutlineAt = 0;

  constructor(private host: NotebookHost) {}

  private rememberDraftColorPage(artworkId: string, pageId: string): void {
    this.colorPageByDraftId.delete(artworkId);
    this.colorPageByDraftId.set(artworkId, pageId);
    while (this.colorPageByDraftId.size > 4) {
      const oldest = this.colorPageByDraftId.keys().next().value;
      if (oldest === undefined) break;
      this.colorPageByDraftId.delete(oldest);
    }
  }

  isLoadingSheet = (): boolean => this.loadingSheetCount > 0;

  syncPointersFromPrefs(): void {
    const prefs = this.host.getPrefs();
    this.draftDrawArtworkId = prefs.activeDrawArtworkId ?? null;
    this.draftColorArtworkId = prefs.activeColorArtworkId ?? null;
  }

  private allocateArtworkId(prefix = 'art'): string {
    return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  }

  private rememberActivePointer(): void {
    rememberActiveNotebookPointerOp({
      prefs: this.host.getPrefs(),
      id: this.host.getActiveArtworkId(),
      mode: this.host.getMode(),
      stack: this.host.stack,
      storedCommandCount: this.host.getStoredCommandCount(),
      setDraftColorArtworkId: (id) => (this.draftColorArtworkId = id),
      setDraftDrawArtworkId: (id) => (this.draftDrawArtworkId = id),
    });
  }

  markActiveNotebookPersisted(): void {
    this.host.stack.flushProceduralColoringCache();
    this.rememberActivePointer();
  }

  private async stashActiveForSwitch(epoch: number): Promise<void> {
    if (!this.activeSheetLoaded || this.loadingSheetCount > 1) {
      this.host.session.cancelPendingSnapshot();
      return;
    }
    await this.host.session.flushPendingPersistence();
    if (epoch !== this.switchEpoch || !this.activeSheetLoaded) return;
    this.host.stack.revertPendingRotationOrigin?.(true);
    const activeId = this.host.getActiveArtworkId();
    const cmdCount = this.host.session.hasArtworkState(activeId)
      ? this.host.session.getArtworkCommandCursor(activeId)
      : this.host.getStoredCommandCount();
    const hasMarks = hasUserSheetMarks(this.host.stack) || cmdCount > 0;
    if (!hasMarks) {
      this.host.session.cancelPendingSnapshot();
      return;
    }
    this.rememberActivePointer();
    await this.host.session.stashActiveToWarmCache(
      activeId,
      this.host.getPrefs(),
      cmdCount,
      () => epoch !== this.switchEpoch
    );
  }

  async flushIfDirty(): Promise<void> {
    const preId = this.host.getActiveArtworkId();
    const preCmdCount = this.host.session.hasArtworkState(preId)
      ? this.host.session.getArtworkCommandCursor(preId)
      : this.host.getStoredCommandCount();
    if (this.activeSheetLoaded && (hasUserSheetMarks(this.host.stack) || preCmdCount > 0)) {
      this.rememberActivePointer();
    }
    await this.host.session.flushPendingPersistence();
    if (!this.activeSheetLoaded) return;
    const activeId = this.host.getActiveArtworkId();
    const cmdCount = this.host.session.hasArtworkState(activeId)
      ? this.host.session.getArtworkCommandCursor(activeId)
      : this.host.getStoredCommandCount();
    const hasMarks = hasUserSheetMarks(this.host.stack) || cmdCount > 0;
    if (!hasMarks) {
      this.host.session.cancelPendingSnapshot();
      return;
    }
    this.rememberActivePointer();
    await this.host.session.flushSnapshotNow(activeId, this.host.getPrefs());
  }

  async restoreLatestOnBoot(force = false): Promise<void> {
    this.loadingSheetCount += 1;
    let loaded = false;
    try {
      loaded = await this.runRestoreLatestOnBoot(force);
    } finally {
      this.loadingSheetCount = Math.max(0, this.loadingSheetCount - 1);
    }
    if (loaded && this.loadingSheetCount === 0) this.host.onSheetLoaded?.();
  }

  private restoreFromReplayFallback(
    id: string,
    replay: StoredArtworkReplay,
    meta: StoredArtworkMeta | null,
    tier: StudioPreferences['tier'],
    prefs: StudioPreferences,
    epoch: number
  ): Promise<boolean> {
    return runRestoreFromReplayFallbackOp({
      id,
      replay,
      meta,
      tier,
      prefs,
      isCancelled: () => epoch !== this.switchEpoch,
      setActiveSheetLoaded: (loaded) => (this.activeSheetLoaded = loaded),
      setActiveArtworkId: (artId) => this.host.setActiveArtworkId(artId),
      setStoredCommandCount: (n) => this.host.setStoredCommandCount(n),
      stack: this.host.stack,
      session: this.host.session,
    });
  }

  private async restoreBlankOrColoringMeta(
    id: string,
    meta: StoredArtworkMeta | null,
    tier: StudioPreferences['tier'],
    epoch: number
  ): Promise<boolean> {
    const fallbackColoring = meta?.coloringSheetId ?? null;
    if (fallbackColoring) {
      await this.host.session.hydrateAssetsForIds(fallbackColoring, meta?.referencedAssetIds);
      if (epoch !== this.switchEpoch) return false;
    }
    this.activeSheetLoaded = false;
    this.host.setActiveArtworkId(id);
    this.host.setStoredCommandCount(0);
    this.host.session.setArtworkState(id, 0, 0, 0, meta ? (meta.replayVersion ?? 1) : undefined);
    const fallbackDims =
      meta && meta.width > 0 && meta.height > 0
        ? { width: meta.width, height: meta.height }
        : resolveScreenMatchedSheetDims();
    this.host.stack.resizeArtboard(fallbackDims.width, fallbackDims.height, tier, false);
    if (meta?.paperId) this.host.stack.setPaper(meta.paperId, false);
    this.host.stack.resetBlankArtboard(tier);
    if (fallbackColoring) {
      await this.host.stack.setInitialColoringPage(fallbackColoring, tier, meta?.coloringLayout);
      if (epoch !== this.switchEpoch) return false;
    }
    if (tier === 'studio' && meta?.lineArtVisible === false) this.host.stack.setLineArtVisible(false);
    this.activeSheetLoaded = true;
    return true;
  }

  private async tryRestoreFromTiles(
    meta: StoredArtworkMeta,
    tiles: readonly StoredTileRecord[],
    tier: StudioPreferences['tier'],
    cmdCount: number,
    isCancelled: () => boolean
  ): Promise<boolean> {
    await this.host.session.hydrateAssetsForIds(
      meta.coloringSheetId,
      meta.referencedAssetIds,
      meta.initialColoringSheetId
    );
    if (isCancelled()) return false;
    this.activeSheetLoaded = false;
    this.host.setActiveArtworkId(meta.id);
    this.host.setStoredCommandCount(cmdCount);
    this.host.session.setArtworkState(
      meta.id,
      meta.revision ?? 0,
      cmdCount,
      meta.thumbnailRevision ?? 0,
      meta.replayVersion ?? 1
    );
    try {
      const ok = await this.host.stack.restoreFromTileBundle(meta, tiles, tier, isCancelled);
      if (ok && !isCancelled()) this.activeSheetLoaded = true;
      return ok;
    } catch {
      return false;
    }
  }

  private async runRestoreLatestOnBoot(force = false): Promise<boolean> {
    const epoch = ++this.switchEpoch;
    const isCancelled = () => epoch !== this.switchEpoch;
    const prefs = this.host.getPrefs();
    const tier = prefs.tier;
    let candidateId = prefs.lastActiveArtworkId ?? (await this.host.db.getLatestArtworkId());
    if (isCancelled()) return false;
    if (!candidateId) {
      if (!force) return false;
      if (!(await this.restoreBlankOrColoringMeta(this.allocateArtworkId('art'), null, tier, epoch))) {
        return false;
      }
    } else {
      let bundle = await this.host.db.getArtworkFastBundle(candidateId);
      if (isCancelled()) return false;
      if (!bundle && candidateId === prefs.lastActiveArtworkId) {
        const latestId = await this.host.db.getLatestArtworkId();
        if (isCancelled()) return false;
        if (!latestId) {
          clearStaleActivePrefs(prefs);
          if (
            !force ||
            !(await this.restoreBlankOrColoringMeta(this.allocateArtworkId('art'), null, tier, epoch))
          ) {
            return false;
          }
          candidateId = this.host.getActiveArtworkId();
        } else {
          candidateId = latestId;
          bundle = await this.host.db.getArtworkFastBundle(latestId);
          if (isCancelled()) return false;
        }
      }

      if (bundle) {
        if (!force && (this.host.stack.getActiveStrokeCount() > 0 || hasUserSheetMarks(this.host.stack))) {
          return false;
        }
        const useTiles = (bundle.meta.revision ?? 0) > 0 || (bundle.meta.commandCursor ?? 0) === 0;
        let restoredViaTiles = false;
        if (
          useTiles &&
          ((bundle.meta.revision ?? 0) > 0 ||
            bundle.tiles.length > 0 ||
            (bundle.meta.stickers?.length ?? 0) > 0)
        ) {
          restoredViaTiles = await this.tryRestoreFromTiles(
            bundle.meta,
            bundle.tiles,
            tier,
            bundle.meta.commandCursor ?? 0,
            isCancelled
          );
          if (isCancelled()) return false;
        }
        if (restoredViaTiles) {
          // Restored cleanly from tile bundle
        } else if ((bundle.meta.commandCursor ?? 0) > 0) {
          const replay = await this.host.db.getReplay(bundle.meta.id);
          if (isCancelled()) return false;
          if (replay && replay.commands.length > 0) {
            const ok = await this.restoreFromReplayFallback(
              bundle.meta.id,
              replay,
              bundle.meta,
              tier,
              prefs,
              epoch
            );
            if (!ok) return false;
          } else if (force) {
            if (!(await this.restoreBlankOrColoringMeta(bundle.meta.id, bundle.meta, tier, epoch))) {
              return false;
            }
          } else {
            return false;
          }
        } else if (
          force ||
          (bundle.meta.coloringSheetId &&
            (bundle.meta.revision ?? 0) === 0 &&
            (bundle.meta.commandCursor ?? 0) === 0)
        ) {
          if (!(await this.restoreBlankOrColoringMeta(bundle.meta.id, bundle.meta, tier, epoch))) {
            return false;
          }
        } else return false;
      } else if (candidateId !== this.host.getActiveArtworkId() || !force) {
        const [replay, meta] = await Promise.all([
          this.host.db.getReplay(candidateId),
          this.host.db.getArtworkMeta(candidateId),
        ]);
        if (isCancelled()) return false;
        if (!force && (this.host.stack.getActiveStrokeCount() > 0 || hasUserSheetMarks(this.host.stack))) {
          return false;
        }
        if (replay && replay.commands.length > 0) {
          const ok = await this.restoreFromReplayFallback(candidateId, replay, meta, tier, prefs, epoch);
          if (!ok) return false;
        } else if (force) {
          if (!(await this.restoreBlankOrColoringMeta(candidateId, meta, tier, epoch))) return false;
        } else {
          return false;
        }
      }
    }

    prefs.activePaper = this.host.stack.getActivePaper();
    const mode = this.host.stack.getActiveColoringPageId() ? 'color' : 'draw';
    this.host.setMode(mode);
    this.host.shell.dataset.mode = mode;
    this.markActiveNotebookPersisted();
    this.syncPointersFromPrefs();
    this.host.applySmartInitialCamera();
    this.host.syncAllUi();
    return true;
  }

  async openArtworkById(
    id: string,
    opts?: { keepStickerDrawer?: boolean; epoch?: number; skipStash?: boolean }
  ): Promise<void> {
    this.loadingSheetCount += 1;
    let loaded = false;
    try {
      loaded = await this.runOpenArtworkById(id, opts);
    } finally {
      this.loadingSheetCount = Math.max(0, this.loadingSheetCount - 1);
    }
    if (loaded && this.loadingSheetCount === 0) this.host.onSheetLoaded?.();
  }

  private async runOpenArtworkById(
    id: string,
    opts?: { keepStickerDrawer?: boolean; epoch?: number; skipStash?: boolean }
  ): Promise<boolean> {
    const epoch = opts?.epoch ?? ++this.switchEpoch;
    if (!opts?.keepStickerDrawer) this.host.closeStickerDrawer();
    if (!opts?.skipStash) {
      await this.stashActiveForSwitch(epoch);
      if (epoch !== this.switchEpoch) return false;
    }
    this.host.session.cancelPendingSnapshot();
    const prefs = this.host.getPrefs();
    const tier = prefs.tier;

    const isCancelled = () => epoch !== this.switchEpoch;
    let restored = false;

    // 1. Instant warm-RAM cache hit (< 15 ms, 0 IDB reads)
    const warm = this.host.session.warmCache.get(id);
    if (warm) {
      restored = await this.tryRestoreFromTiles(
        { ...warm.meta, revision: warm.revision },
        warm.tiles,
        tier,
        warm.storedCommandCount,
        isCancelled
      );
      if (isCancelled()) return false;
      if (!restored) this.host.session.warmCache.invalidate(id);
    }

    if (!restored) {
      // 2. O(1) IDB tile bundle load
      let bundle: Awaited<ReturnType<StudioDatabase['getArtworkFastBundle']>> = null;
      try {
        bundle = await this.host.db.getArtworkFastBundle(id);
      } catch {
        bundle = null;
      }
      if (isCancelled()) return false;
      const useTiles =
        bundle !== null && ((bundle.meta.revision ?? 0) > 0 || (bundle.meta.commandCursor ?? 0) === 0);
      if (bundle && useTiles) {
        restored = await this.tryRestoreFromTiles(
          bundle.meta,
          bundle.tiles,
          tier,
          bundle.meta.commandCursor ?? 0,
          isCancelled
        );
        if (isCancelled()) return false;
      }
      if (!restored) {
        // 3. Fallback for JSON-backup imported artworks or corrupt tile decode recovery
        const [replay, meta] = await Promise.all([
          this.host.db.getReplay(id).catch(() => null),
          this.host.db.getArtworkMeta(id).catch(() => null),
        ]);
        if (isCancelled()) return false;
        if (replay) {
          const ok = await this.restoreFromReplayFallback(id, replay, meta, tier, prefs, epoch);
          if (!ok) return false;
        } else if (!(await this.restoreBlankOrColoringMeta(id, meta, tier, epoch))) {
          return false;
        }
      }
    }
    if (epoch !== this.switchEpoch) return false;
    this.activeSheetLoaded = true;

    prefs.activePaper = this.host.stack.getActivePaper();
    const isColor = this.host.stack.getActiveColoringPageId() !== null;
    this.host.setMode(isColor ? 'color' : 'draw');
    this.host.shell.dataset.mode = this.host.getMode();
    this.host.prepareToolForFreshSheet();
    this.host.applySmartInitialCamera();
    this.rememberActivePointer();
    this.host.syncAllUi();
    return true;
  }

  private measureCleanSheetDims(
    isColor: boolean,
    keepCurrentDims = false
  ): { width: number; height: number } {
    this.host.closePopovers();
    this.host.applySmartInitialCamera();
    preSyncPhoneFolioHeaderForMeasurement(isColor, this.host.getPrefs().tier);
    return keepCurrentDims ? this.host.stack.getDimensions() : resolveScreenMatchedSheetDims();
  }

  private prepareFreshSheetState(
    newId: string,
    dims: { width: number; height: number },
    isColor: boolean,
    pageId?: string
  ): void {
    const tier = this.host.getPrefs().tier;
    this.host.session.cancelPendingSnapshot();
    this.host.prepareToolForFreshSheet();
    if (isColor) {
      this.draftColorArtworkId = newId;
      if (pageId) this.rememberDraftColorPage(newId, pageId);
    } else {
      this.draftDrawArtworkId = newId;
    }
    this.host.setActiveArtworkId(newId);
    this.host.setStoredCommandCount(0);
    this.host.session.setArtworkState(newId, 0, 0, 0);
    preSyncPhoneFolioHeaderForMeasurement(isColor, tier);
    this.host.stack.resizeArtboard(dims.width, dims.height, tier, false);
    this.host.stack.resetBlankArtboard(tier);
  }

  private finishColorSheetSetup(): void {
    this.host.applySmartInitialCamera();
    this.host.setMode('color');
    this.host.shell.dataset.mode = 'color';
    const prefs = this.host.getPrefs();
    prefs.stayInsideLines = true;
    this.host.stack.setStayInsideLines(true);
    savePreferences(prefs);
    this.host.syncAllUi();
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
    const epoch = opts?.epoch ?? ++this.switchEpoch;
    this.loadingSheetCount += 1;
    try {
      if (!opts?.keepStickerDrawer) this.host.closeStickerDrawer();
      await this.stashActiveForSwitch(epoch);
      if (epoch !== this.switchEpoch) return;

      if (!forceFresh) {
        try {
          const existing = await this.host.db.findArtworkByColoringSheetId(pageId);
          if (epoch !== this.switchEpoch) return;
          if (existing) {
            if (existing.id !== this.host.getActiveArtworkId()) {
              await this.runOpenArtworkById(existing.id, {
                keepStickerDrawer: true,
                epoch,
                skipStash: true,
              });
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
      const dims = this.measureCleanSheetDims(true, pageId.startsWith('custom-coloring-'));
      this.activeSheetLoaded = false;
      this.prepareFreshSheetState(newId, dims, true, pageId);
      await this.host.stack.setInitialColoringPage(pageId, this.host.getPrefs().tier);
      if (epoch !== this.switchEpoch) return;
      this.activeSheetLoaded = true;
      this.finishColorSheetSetup();
    } finally {
      this.loadingSheetCount = Math.max(0, this.loadingSheetCount - 1);
    }
  }

  async rerollProceduralColoringPage(pageId: string): Promise<void> {
    if (hasUserSheetMarks(this.host.stack) || this.host.getStoredCommandCount() > 0) {
      await this.selectColoringPage(pageId, true);
      return;
    }
    this.loadingSheetCount += 1;
    try {
      const epoch = ++this.switchEpoch;
      this.host.closeStickerDrawer();
      this.host.prepareToolForFreshSheet();
      const activeId = this.host.getActiveArtworkId();
      this.host.session.cancelPendingSnapshot();
      this.host.session.warmCache.invalidate(activeId);
      const dims = this.measureCleanSheetDims(true);
      this.rememberDraftColorPage(activeId, pageId);
      this.draftColorArtworkId = activeId;
      this.host.stack.resizeArtboard(dims.width, dims.height, this.host.getPrefs().tier, false);
      this.host.stack.resetBlankArtboard(this.host.getPrefs().tier);
      await this.host.stack.setInitialColoringPage(pageId, this.host.getPrefs().tier);
      if (epoch !== this.switchEpoch) return;
      this.finishColorSheetSetup();
    } finally {
      this.loadingSheetCount = Math.max(0, this.loadingSheetCount - 1);
    }
  }

  async reloadEmptyColoringForDimensions(width: number, height: number): Promise<void> {
    const activePageId = this.host.stack.getActiveColoringPageId();
    if (
      !activePageId ||
      activePageId.startsWith('custom-coloring-') ||
      hasUserSheetMarks(this.host.stack) ||
      this.host.getStoredCommandCount() > 0
    ) {
      return;
    }
    this.loadingSheetCount += 1;
    try {
      const tier = this.host.getPrefs().tier;
      const epoch = ++this.switchEpoch;
      this.host.session.cancelPendingSnapshot();
      this.host.session.warmCache.invalidate(this.host.getActiveArtworkId());
      this.host.stack.resizeArtboard(width, height, tier, false);
      this.host.stack.resetBlankArtboard(tier);
      await this.host.stack.setInitialColoringPage(activePageId, tier);
      if (epoch !== this.switchEpoch) return;
      this.host.applySmartInitialCamera();
      this.host.syncAllUi();
    } finally {
      this.loadingSheetCount = Math.max(0, this.loadingSheetCount - 1);
    }
  }

  async openBlankDrawSheet(
    playFeedback = true,
    opts?: { keepStickerDrawer?: boolean; epoch?: number; skipStash?: boolean }
  ): Promise<void> {
    if (
      !opts?.skipStash &&
      this.host.getMode() === 'draw' &&
      !this.host.stack.getActiveColoringPageId() &&
      !hasUserSheetMarks(this.host.stack) &&
      this.host.getStoredCommandCount() === 0
    ) {
      if (!opts?.keepStickerDrawer) this.host.closeStickerDrawer();
      this.host.prepareToolForFreshSheet();
      const target = this.measureCleanSheetDims(false);
      const cur = this.host.stack.getDimensions();
      if (cur.width !== target.width || cur.height !== target.height) {
        this.host.stack.resizeArtboard(target.width, target.height, this.host.getPrefs().tier, false);
        this.host.applySmartInitialCamera();
      }
      this.host.syncAllUi();
      if (playFeedback) this.host.playClearFeedback();
      return;
    }
    const epoch = opts?.epoch ?? ++this.switchEpoch;
    this.loadingSheetCount += 1;
    try {
      if (!opts?.keepStickerDrawer) this.host.closeStickerDrawer();
      if (!opts?.skipStash) {
        await this.stashActiveForSwitch(epoch);
        if (epoch !== this.switchEpoch) return;
      }
      this.prepareFreshSheetState(this.allocateArtworkId('art'), this.measureCleanSheetDims(false), false);
      this.activeSheetLoaded = true;
      this.host.applySmartInitialCamera();
      this.host.setMode('draw');
      this.host.shell.dataset.mode = 'draw';
      this.host.syncAllUi();
      if (playFeedback) this.host.playClearFeedback();
    } finally {
      this.loadingSheetCount = Math.max(0, this.loadingSheetCount - 1);
    }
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
    const now = Date.now();
    if (this.outlineInFlight || now - this.lastOutlineAt < OUTLINE_EXTRACT_COOLDOWN_MS) {
      return -1;
    }
    const curPage = this.host.stack.getActiveColoringPageId();
    if (curPage?.startsWith('custom-coloring-') && !hasUserSheetMarks(this.host.stack)) {
      return 0;
    }
    const extracted = this.host.stack.extractDrawingColoringLines();
    if (extracted.regionCount <= 0 || extracted.rgbaBytes.byteLength === 0) {
      return 0;
    }
    const epoch = ++this.switchEpoch;
    this.host.closeStickerDrawer();
    this.outlineInFlight = true;
    this.loadingSheetCount += 1;
    try {
      await this.stashActiveForSwitch(epoch);
      if (epoch !== this.switchEpoch) return -1;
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
      this.host.session.trackAssetSave(this.host.db.saveStickerAsset(asset));

      this.activeSheetLoaded = false;
      this.prepareFreshSheetState(
        this.allocateArtworkId('art'),
        { width: extracted.width, height: extracted.height },
        true,
        asset.id
      );
      await this.host.stack.setInitialColoringPage(asset.id, this.host.getPrefs().tier);
      if (epoch !== this.switchEpoch) return extracted.regionCount;
      this.activeSheetLoaded = true;
      this.finishColorSheetSetup();
      return extracted.regionCount;
    } finally {
      this.outlineInFlight = false;
      this.lastOutlineAt = Date.now();
      this.loadingSheetCount = Math.max(0, this.loadingSheetCount - 1);
    }
  }

  handleArtworkDeleted(id: string): void {
    this.host.session.cancelPendingSnapshot();
    this.host.session.deleteArtworkState(id);
    clearDeletedArtworkPrefsOp(this.host.getPrefs(), id);
    if (this.draftDrawArtworkId === id) this.draftDrawArtworkId = null;
    if (this.draftColorArtworkId === id) this.draftColorArtworkId = null;
    if (this.host.getActiveArtworkId() === id) {
      this.lastDeletedActiveId = id;
      void this.openBlankDrawSheet(false, { skipStash: true });
    }
    void this.host.session.enforceStorageQuotaGuard();
  }

  async handleArtworkRestored(id: string): Promise<void> {
    const prefs = this.host.getPrefs();
    const wasDeletedActive = this.lastDeletedActiveId === id;
    if (wasDeletedActive) this.lastDeletedActiveId = null;
    if (!prefs.lastActiveArtworkId) {
      prefs.lastActiveArtworkId = id;
      savePreferences(prefs);
    }
    if (
      wasDeletedActive &&
      !this.host.stack.getActiveColoringPageId() &&
      !hasUserSheetMarks(this.host.stack) &&
      this.host.getStoredCommandCount() === 0
    ) {
      await this.openArtworkById(id, { skipStash: true, keepStickerDrawer: true });
    }
  }
}
