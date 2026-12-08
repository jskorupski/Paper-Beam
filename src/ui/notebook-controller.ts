import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT } from '../core/constants';
import type { StickerAsset, StudioMode, StudioPreferences } from '../core/types';
import { computeScreenMatchedArtboard } from '../core/viewport-canvas-math';
import type { CanvasStack } from '../render/canvas-stack';
import { savePreferences } from '../storage/prefs-store';
import type { StudioDatabase } from '../storage/studio-db';
import type { ArtworkSessionManager } from './artwork-session';
import { isPortraitPhoneViewport } from './desk-toolbar';

export function hasUserSheetMarks(stack: CanvasStack): boolean {
  return stack.hasVisualMarks();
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
 * Coordinates the independent Draw and Color notebooks on the desk:
 * maintains separate Draw (`activeDrawArtworkId`) and Color (`activeColorArtworkId`) sheets
 * with O(1) warm-cache & `256x256` tile switching (zero blocking `toBlob` or command replays).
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
    const dims = this.host.stack.getDimensions();
    const coloringId = this.host.stack.getActiveColoringPageId();
    const hasMarks = hasUserSheetMarks(this.host.stack) || this.host.getStoredCommandCount() > 0;
    let changed = false;
    if (this.host.getMode() === 'color' || coloringId) {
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
    if (hasMarks) {
      if (prefs.lastActiveArtworkId !== id) {
        prefs.lastActiveArtworkId = id;
        changed = true;
      }
      if (prefs.lastActiveWidth !== dims.width || prefs.lastActiveHeight !== dims.height) {
        prefs.lastActiveWidth = dims.width;
        prefs.lastActiveHeight = dims.height;
        changed = true;
      }
      const nextSheet = coloringId ?? undefined;
      if (prefs.lastActiveColoringSheetId !== nextSheet) {
        prefs.lastActiveColoringSheetId = nextSheet;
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
      // IndexedDB unavailable in restricted contexts
    }
    return map;
  }

  private async stashActiveForSwitch(): Promise<void> {
    await this.host.session.flushPendingPersistence();
    const activeId = this.host.getActiveArtworkId();
    const cmdCount = Math.max(
      this.host.getStoredCommandCount(),
      this.host.session.getArtworkCommandCursor(activeId)
    );
    const hasMarks = hasUserSheetMarks(this.host.stack) || cmdCount > 0;
    if (!hasMarks) {
      this.host.session.cancelPendingSnapshot();
      return;
    }
    this.rememberActivePointer();
    await this.host.session.stashActiveToWarmCache(activeId, this.host.getPrefs(), cmdCount);
  }

  async flushIfDirty(): Promise<void> {
    await this.host.session.flushPendingPersistence();
    const activeId = this.host.getActiveArtworkId();
    const cmdCount = Math.max(
      this.host.getStoredCommandCount(),
      this.host.session.getArtworkCommandCursor(activeId)
    );
    const hasMarks = hasUserSheetMarks(this.host.stack) || cmdCount > 0;
    if (!hasMarks) {
      this.host.session.cancelPendingSnapshot();
      return;
    }
    this.rememberActivePointer();
    await this.host.session.flushSnapshotNow(activeId, this.host.getPrefs());
  }

  async restoreLatestOnBoot(force = false): Promise<void> {
    const prefs = this.host.getPrefs();
    const tier = prefs.tier;
    let candidateId = prefs.lastActiveArtworkId ?? (await this.host.db.getLatestArtworkId());
    if (!candidateId) return;

    let bundle = await this.host.db.getArtworkFastBundle(candidateId);
    if (!bundle && candidateId === prefs.lastActiveArtworkId) {
      const latestId = await this.host.db.getLatestArtworkId();
      if (!latestId) return;
      candidateId = latestId;
      bundle = await this.host.db.getArtworkFastBundle(latestId);
    }

    if (bundle) {
      if (!force && (this.host.stack.getActiveStrokeCount() > 0 || hasUserSheetMarks(this.host.stack))) {
        return;
      }
      const useTiles = (bundle.meta.revision ?? 0) > 0 || (bundle.meta.commandCursor ?? 0) === 0;
      if (
        useTiles &&
        ((bundle.meta.revision ?? 0) > 0 ||
          bundle.tiles.length > 0 ||
          (bundle.meta.stickers?.length ?? 0) > 0)
      ) {
        await this.host.session.hydrateAssetsForIds(
          bundle.meta.coloringSheetId,
          bundle.meta.referencedAssetIds
        );
        this.host.setActiveArtworkId(bundle.meta.id);
        const cmdCount = bundle.meta.commandCursor ?? 0;
        this.host.setStoredCommandCount(cmdCount);
        this.host.session.setArtworkState(
          bundle.meta.id,
          bundle.meta.revision ?? 0,
          cmdCount,
          bundle.meta.thumbnailRevision ?? 0
        );
        await this.host.stack.restoreFromTileBundle(bundle.meta, bundle.tiles, tier);
      } else if ((bundle.meta.commandCursor ?? 0) > 0) {
        const replay = await this.host.db.getReplay(bundle.meta.id);
        if (!replay || replay.commands.length === 0) return;
        await this.host.session.hydrateAssetsForCommands(
          replay.commands,
          bundle.meta.coloringSheetId,
          bundle.meta.referencedAssetIds
        );
        this.host.setActiveArtworkId(bundle.meta.id);
        const hasSetColoring = replay.commands.some((c) => c.kind === 'set_coloring');
        const initialColoringId = !hasSetColoring ? (bundle.meta.coloringSheetId ?? null) : null;
        if (bundle.meta.width && bundle.meta.height) {
          this.host.stack.resizeArtboard(bundle.meta.width, bundle.meta.height, tier, false);
        }
        if (bundle.meta.paperId) this.host.stack.setPaper(bundle.meta.paperId, false);
        this.host.setStoredCommandCount(replay.commands.length);
        this.host.session.setArtworkState(
          bundle.meta.id,
          0,
          replay.commands.length,
          bundle.meta.thumbnailRevision ?? 0
        );
        await this.host.stack.replayFromCommands(replay.commands, tier, initialColoringId);
        void this.host.session.materializeTilesForArtwork(bundle.meta.id, prefs, replay.commands.length);
      } else {
        return;
      }
    } else {
      const [replay, meta] = await Promise.all([
        this.host.db.getReplay(candidateId),
        this.host.db.getArtworkMeta(candidateId),
      ]);
      if (!replay || replay.commands.length === 0) return;
      if (!force && (this.host.stack.getActiveStrokeCount() > 0 || hasUserSheetMarks(this.host.stack))) {
        return;
      }
      await this.host.session.hydrateAssetsForCommands(
        replay.commands,
        meta?.coloringSheetId,
        meta?.referencedAssetIds
      );
      this.host.setActiveArtworkId(candidateId);
      const hasSetColoring = replay.commands.some((c) => c.kind === 'set_coloring');
      const initialColoringId = !hasSetColoring ? (meta?.coloringSheetId ?? null) : null;
      if (meta?.width && meta?.height) {
        this.host.stack.resizeArtboard(meta.width, meta.height, tier, false);
      }
      if (meta?.paperId) this.host.stack.setPaper(meta.paperId, false);
      this.host.setStoredCommandCount(replay.commands.length);
      this.host.session.setArtworkState(candidateId, 0, replay.commands.length, meta?.thumbnailRevision ?? 0);
      await this.host.stack.replayFromCommands(replay.commands, tier, initialColoringId);
      void this.host.session.materializeTilesForArtwork(candidateId, prefs, replay.commands.length);
    }

    const mode = this.host.stack.getActiveColoringPageId() ? 'color' : 'draw';
    this.host.setMode(mode);
    this.host.shell.dataset.mode = mode;
    this.markActiveNotebookPersisted();
    this.syncPointersFromPrefs();
    this.host.applySmartInitialCamera();
    this.host.syncAllUi();
  }

  async openArtworkById(id: string, opts?: { keepStickerDrawer?: boolean; epoch?: number }): Promise<void> {
    const epoch = opts?.epoch ?? ++this.switchEpoch;
    if (!opts?.keepStickerDrawer) {
      this.host.closeStickerDrawer();
    }
    this.host.session.cancelPendingSnapshot();
    const tier = this.host.getPrefs().tier;

    // 1. Instant warm-RAM cache hit (< 15 ms, 0 IDB reads)
    const warm = this.host.session.warmCache.get(id);
    if (warm) {
      await this.host.session.hydrateAssetsForIds(warm.meta.coloringSheetId, warm.meta.referencedAssetIds);
      if (epoch !== this.switchEpoch) return;
      this.host.setActiveArtworkId(id);
      this.host.setStoredCommandCount(warm.storedCommandCount);
      this.host.session.setArtworkState(
        id,
        warm.revision,
        warm.storedCommandCount,
        warm.meta.thumbnailRevision ?? 0
      );
      await this.host.stack.restoreFromTileBundle(warm.meta, warm.tiles, tier);
    } else {
      // 2. O(1) IDB tile bundle load
      const bundle = await this.host.db.getArtworkFastBundle(id);
      if (epoch !== this.switchEpoch) return;
      this.host.setActiveArtworkId(id);

      const useTiles =
        bundle !== null && ((bundle.meta.revision ?? 0) > 0 || (bundle.meta.commandCursor ?? 0) === 0);
      if (bundle && useTiles) {
        await this.host.session.hydrateAssetsForIds(
          bundle.meta.coloringSheetId,
          bundle.meta.referencedAssetIds
        );
        if (epoch !== this.switchEpoch) return;
        const cmdCount = bundle.meta.commandCursor ?? 0;
        this.host.setStoredCommandCount(cmdCount);
        this.host.session.setArtworkState(
          id,
          bundle.meta.revision ?? 0,
          cmdCount,
          bundle.meta.thumbnailRevision ?? 0
        );
        await this.host.stack.restoreFromTileBundle(bundle.meta, bundle.tiles, tier);
      } else {
        // 3. Fallback for JSON-backup imported artworks before first tile materialization
        const [replay, meta] = await Promise.all([
          this.host.db.getReplay(id),
          this.host.db.getArtworkMeta(id),
        ]);
        if (epoch !== this.switchEpoch) return;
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
            this.host.stack.resizeArtboard(meta.width, meta.height, tier, false);
          }
          if (meta?.paperId) this.host.stack.setPaper(meta.paperId, false);
          this.host.setStoredCommandCount(replay.commands.length);
          this.host.session.setArtworkState(
            id,
            meta?.revision ?? 0,
            replay.commands.length,
            meta?.thumbnailRevision ?? 0
          );
          await this.host.stack.replayFromCommands(replay.commands, tier, initialColoringId);
          void this.host.session.materializeTilesForArtwork(id, this.host.getPrefs(), replay.commands.length);
        } else {
          if (initialColoringId) {
            await this.host.session.hydrateAssetsForIds(initialColoringId, meta?.referencedAssetIds);
            if (epoch !== this.switchEpoch) return;
          }
          this.host.setStoredCommandCount(0);
          this.host.session.setArtworkState(id, 0, 0, 0);
          const fallbackDims = initialColoringId ? ARTBOARD_LANDSCAPE : resolveScreenMatchedSheetDims();
          this.host.stack.resizeArtboard(fallbackDims.width, fallbackDims.height, tier, false);
          this.host.stack.resetBlankArtboard(tier);
          if (initialColoringId) {
            await this.host.stack.setInitialColoringPage(initialColoringId, tier);
          }
        }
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
    await this.stashActiveForSwitch();
    if (epoch !== this.switchEpoch) return;

    const candidateId = this.draftDrawArtworkId ?? this.host.getPrefs().activeDrawArtworkId;
    if (candidateId && candidateId !== this.host.getActiveArtworkId()) {
      if (this.host.session.warmCache.get(candidateId)) {
        await this.openArtworkById(candidateId, { keepStickerDrawer: true, epoch });
        return;
      }
      const bundle = await this.host.db.getArtworkFastBundle(candidateId);
      if (epoch !== this.switchEpoch) return;
      if (bundle) {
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
      if (
        this.host.session.warmCache.get(candidateId) ||
        (await this.host.db.getArtworkFastBundle(candidateId))
      ) {
        if (epoch !== this.switchEpoch) return;
        await this.stashActiveForSwitch();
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
    await this.stashActiveForSwitch();
    if (epoch !== this.switchEpoch) return;

    if (!forceFresh) {
      try {
        const existing = await this.host.db.findArtworkByColoringSheetId(pageId);
        if (epoch !== this.switchEpoch) return;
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
    this.host.session.setArtworkState(newId, 0, 0, 0);
    const dims = pageId.startsWith('custom-coloring-') ? this.host.stack.getDimensions() : ARTBOARD_LANDSCAPE;
    this.host.stack.resizeArtboard(dims.width, dims.height, this.host.getPrefs().tier, false);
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
    await this.stashActiveForSwitch();
    if (epoch !== this.switchEpoch) return;
    const newId = this.allocateArtworkId('art');
    this.draftDrawArtworkId = newId;
    this.host.setActiveArtworkId(newId);
    this.host.setStoredCommandCount(0);
    this.host.session.setArtworkState(newId, 0, 0, 0);
    const dims = resolveScreenMatchedSheetDims();
    this.host.stack.resizeArtboard(dims.width, dims.height, this.host.getPrefs().tier, false);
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
    await this.stashActiveForSwitch();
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

    const newId = this.allocateArtworkId('art');
    this.draftColorArtworkId = newId;
    this.colorPageByDraftId.set(newId, asset.id);
    this.host.setActiveArtworkId(newId);
    this.host.setStoredCommandCount(0);
    this.host.session.setArtworkState(newId, 0, 0, 0);
    this.host.stack.resizeArtboard(extracted.width, extracted.height, this.host.getPrefs().tier, false);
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
    this.host.session.warmCache.invalidate(id);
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
    if (prefs.lastActiveArtworkId === id) {
      prefs.lastActiveArtworkId = undefined;
      changed = true;
    }
    if (this.draftDrawArtworkId === id) this.draftDrawArtworkId = null;
    if (this.draftColorArtworkId === id) this.draftColorArtworkId = null;
    if (changed) savePreferences(prefs);
    void this.host.session.enforceStorageQuotaGuard();
  }
}
