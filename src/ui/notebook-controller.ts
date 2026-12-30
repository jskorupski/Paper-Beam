import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT, OUTLINE_EXTRACT_COOLDOWN_MS } from '../core/constants';
import type {
  StickerAsset,
  StoredArtworkMeta,
  StoredArtworkReplay,
  StudioMode,
  StudioPreferences,
} from '../core/types';
import { computeScreenMatchedArtboard } from '../core/viewport-canvas-math';
import type { CanvasStack } from '../render/canvas-stack';
import { savePreferences } from '../storage/prefs-store';
import type { StudioDatabase } from '../storage/studio-db';
import type { ArtworkSessionManager } from './artwork-session';
import { isCompactTabletViewport, isPhoneViewport } from './desk-toolbar';

export function hasUserSheetMarks(stack: CanvasStack): boolean {
  return stack.hasVisualMarks();
}

export function resolveScreenMatchedSheetDims(): { width: number; height: number } {
  const grid =
    typeof document !== 'undefined' ? document.querySelector<HTMLElement>('.paper-viewport-grid') : null;
  if (grid && typeof getComputedStyle === 'function') {
    const gr = grid.getBoundingClientRect();
    const cs = getComputedStyle(grid);
    const padX = (Number.parseFloat(cs.paddingLeft) || 0) + (Number.parseFloat(cs.paddingRight) || 0);
    const padY = (Number.parseFloat(cs.paddingTop) || 0) + (Number.parseFloat(cs.paddingBottom) || 0);
    const w = gr.width - padX;
    const h = gr.height - padY;
    if (w > 40 && h > 40) return computeScreenMatchedArtboard(w, h);
  }
  const mat = typeof document !== 'undefined' ? document.querySelector<HTMLElement>('.paper-mat') : null;
  const r = mat?.getBoundingClientRect();
  if (r && r.width > 40 && r.height > 40) {
    return computeScreenMatchedArtboard(r.width, r.height);
  }
  return typeof window !== 'undefined' && window.innerHeight > window.innerWidth
    ? { ...ARTBOARD_PORTRAIT }
    : { ...ARTBOARD_LANDSCAPE };
}

function preSyncPhoneFolioHeaderForMeasurement(showHud: boolean, tier?: StudioPreferences['tier']): void {
  if (typeof document === 'undefined') return;
  const header = document.getElementById('folio-header');
  if (!header) return;
  if (isPhoneViewport()) {
    header.dataset.hasPhoneHud = showHud ? 'true' : 'false';
  }
  if (isCompactTabletViewport()) {
    header.dataset.hasCompactHud = showHud || (tier !== undefined && tier !== 'play') ? 'true' : 'false';
  }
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
    const prefs = this.host.getPrefs();
    const id = this.host.getActiveArtworkId();
    const src = this.host.stack.getPersistSnapshotSource?.();
    const dims = src ? { width: src.width, height: src.height } : this.host.stack.getDimensions();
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
    this.host.stack.flushProceduralColoringCache();
    this.rememberActivePointer();
  }

  private async stashActiveForSwitch(): Promise<void> {
    await this.host.session.flushPendingPersistence();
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
    await this.host.session.stashActiveToWarmCache(activeId, this.host.getPrefs(), cmdCount);
  }

  async flushIfDirty(): Promise<void> {
    await this.host.session.flushPendingPersistence();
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
    try {
      await this.runRestoreLatestOnBoot(force);
    } finally {
      this.loadingSheetCount = Math.max(0, this.loadingSheetCount - 1);
    }
  }

  private async restoreFromReplayFallback(
    id: string,
    replay: StoredArtworkReplay,
    meta: StoredArtworkMeta | null,
    tier: StudioPreferences['tier'],
    prefs: StudioPreferences,
    epoch: number
  ): Promise<boolean> {
    const hasSetColoring = replay.commands.some((c) => c.kind === 'set_coloring');
    const initColoringId =
      meta?.initialColoringSheetId !== undefined
        ? meta.initialColoringSheetId
        : !hasSetColoring
          ? (meta?.coloringSheetId ?? null)
          : null;
    const initColoringLayout =
      meta?.initialColoringLayout ?? (!hasSetColoring ? meta?.coloringLayout : undefined);
    await this.host.session.hydrateAssetsForCommands(
      replay.commands,
      meta?.coloringSheetId,
      meta?.referencedAssetIds,
      meta?.initialColoringSheetId
    );
    if (epoch !== this.switchEpoch) return false;
    this.host.setActiveArtworkId(id);
    const initW = meta?.initialWidth ?? meta?.width;
    const initH = meta?.initialHeight ?? meta?.height;
    if (initW && initH) this.host.stack.resizeArtboard(initW, initH, tier, false);
    const initPaper = meta?.initialPaperId ?? meta?.paperId;
    if (initPaper) this.host.stack.setPaper(initPaper, false);
    this.host.setStoredCommandCount(replay.commands.length);
    this.host.session.setArtworkState(
      id,
      meta?.revision ?? 0,
      replay.commands.length,
      meta?.thumbnailRevision ?? 0,
      meta?.replayVersion ?? 1
    );
    const applied = await this.host.stack.replayFromCommands(
      replay.commands,
      tier,
      initColoringId,
      initColoringLayout,
      () => epoch !== this.switchEpoch
    );
    if (!applied || epoch !== this.switchEpoch) return false;
    if (meta?.lineArtVisible === false) this.host.stack.setLineArtVisible(false);
    this.host.stack.applyRestoredActiveLayer(tier);
    void this.host.session.materializeTilesForArtwork(id, prefs, replay.commands.length);
    return true;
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
    if (meta?.lineArtVisible === false) this.host.stack.setLineArtVisible(false);
    return true;
  }

  private async runRestoreLatestOnBoot(force = false): Promise<void> {
    const epoch = ++this.switchEpoch;
    const isCancelled = () => epoch !== this.switchEpoch;
    const prefs = this.host.getPrefs();
    const tier = prefs.tier;
    let candidateId = prefs.lastActiveArtworkId ?? (await this.host.db.getLatestArtworkId());
    if (isCancelled()) return;
    if (!candidateId) {
      if (!force) return;
      if (!(await this.restoreBlankOrColoringMeta(this.allocateArtworkId('art'), null, tier, epoch))) return;
    } else {
      let bundle = await this.host.db.getArtworkFastBundle(candidateId);
      if (isCancelled()) return;
      if (!bundle && candidateId === prefs.lastActiveArtworkId) {
        const latestId = await this.host.db.getLatestArtworkId();
        if (isCancelled()) return;
        if (!latestId) {
          if (!force) return;
          if (!(await this.restoreBlankOrColoringMeta(this.allocateArtworkId('art'), null, tier, epoch))) {
            return;
          }
          candidateId = this.host.getActiveArtworkId();
        } else {
          candidateId = latestId;
          bundle = await this.host.db.getArtworkFastBundle(latestId);
          if (isCancelled()) return;
        }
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
            bundle.meta.referencedAssetIds,
            bundle.meta.initialColoringSheetId
          );
          if (isCancelled()) return;
          this.host.setActiveArtworkId(bundle.meta.id);
          const cmdCount = bundle.meta.commandCursor ?? 0;
          this.host.setStoredCommandCount(cmdCount);
          this.host.session.setArtworkState(
            bundle.meta.id,
            bundle.meta.revision ?? 0,
            cmdCount,
            bundle.meta.thumbnailRevision ?? 0,
            bundle.meta.replayVersion ?? 1
          );
          const applied = await this.host.stack.restoreFromTileBundle(
            bundle.meta,
            bundle.tiles,
            tier,
            isCancelled
          );
          if (!applied || isCancelled()) return;
        } else if ((bundle.meta.commandCursor ?? 0) > 0) {
          const replay = await this.host.db.getReplay(bundle.meta.id);
          if (isCancelled()) return;
          if (replay && replay.commands.length > 0) {
            const ok = await this.restoreFromReplayFallback(
              bundle.meta.id,
              replay,
              bundle.meta,
              tier,
              prefs,
              epoch
            );
            if (!ok) return;
          } else if (force) {
            if (!(await this.restoreBlankOrColoringMeta(bundle.meta.id, bundle.meta, tier, epoch))) return;
          } else {
            return;
          }
        } else if (force) {
          if (!(await this.restoreBlankOrColoringMeta(bundle.meta.id, bundle.meta, tier, epoch))) return;
        } else {
          return;
        }
      } else if (candidateId !== this.host.getActiveArtworkId() || !force) {
        const [replay, meta] = await Promise.all([
          this.host.db.getReplay(candidateId),
          this.host.db.getArtworkMeta(candidateId),
        ]);
        if (isCancelled()) return;
        if (!force && (this.host.stack.getActiveStrokeCount() > 0 || hasUserSheetMarks(this.host.stack))) {
          return;
        }
        if (replay && replay.commands.length > 0) {
          const ok = await this.restoreFromReplayFallback(candidateId, replay, meta, tier, prefs, epoch);
          if (!ok) return;
        } else if (force) {
          if (!(await this.restoreBlankOrColoringMeta(candidateId, meta, tier, epoch))) return;
        } else {
          return;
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
  }

  async openArtworkById(
    id: string,
    opts?: { keepStickerDrawer?: boolean; epoch?: number; skipStash?: boolean }
  ): Promise<void> {
    this.loadingSheetCount += 1;
    try {
      await this.runOpenArtworkById(id, opts);
    } finally {
      this.loadingSheetCount = Math.max(0, this.loadingSheetCount - 1);
    }
  }

  private async runOpenArtworkById(
    id: string,
    opts?: { keepStickerDrawer?: boolean; epoch?: number; skipStash?: boolean }
  ): Promise<void> {
    const epoch = opts?.epoch ?? ++this.switchEpoch;
    if (!opts?.keepStickerDrawer) this.host.closeStickerDrawer();
    if (!opts?.skipStash) {
      await this.stashActiveForSwitch();
      if (epoch !== this.switchEpoch) return;
    }
    this.host.session.cancelPendingSnapshot();
    const prefs = this.host.getPrefs();
    const tier = prefs.tier;

    // 1. Instant warm-RAM cache hit (< 15 ms, 0 IDB reads)
    const warm = this.host.session.warmCache.get(id);
    if (warm) {
      await this.host.session.hydrateAssetsForIds(
        warm.meta.coloringSheetId,
        warm.meta.referencedAssetIds,
        warm.meta.initialColoringSheetId
      );
      if (epoch !== this.switchEpoch) return;
      this.host.setActiveArtworkId(id);
      this.host.setStoredCommandCount(warm.storedCommandCount);
      this.host.session.setArtworkState(
        id,
        warm.revision,
        warm.storedCommandCount,
        warm.meta.thumbnailRevision ?? 0,
        warm.meta.replayVersion ?? 1
      );
      const applied = await this.host.stack.restoreFromTileBundle(
        warm.meta,
        warm.tiles,
        tier,
        () => epoch !== this.switchEpoch
      );
      if (!applied || epoch !== this.switchEpoch) return;
    } else {
      // 2. O(1) IDB tile bundle load
      const bundle = await this.host.db.getArtworkFastBundle(id);
      if (epoch !== this.switchEpoch) return;

      const useTiles =
        bundle !== null && ((bundle.meta.revision ?? 0) > 0 || (bundle.meta.commandCursor ?? 0) === 0);
      if (bundle && useTiles) {
        await this.host.session.hydrateAssetsForIds(
          bundle.meta.coloringSheetId,
          bundle.meta.referencedAssetIds,
          bundle.meta.initialColoringSheetId
        );
        if (epoch !== this.switchEpoch) return;
        this.host.setActiveArtworkId(id);
        const cmdCount = bundle.meta.commandCursor ?? 0;
        this.host.setStoredCommandCount(cmdCount);
        this.host.session.setArtworkState(
          id,
          bundle.meta.revision ?? 0,
          cmdCount,
          bundle.meta.thumbnailRevision ?? 0,
          bundle.meta.replayVersion ?? 1
        );
        const applied = await this.host.stack.restoreFromTileBundle(
          bundle.meta,
          bundle.tiles,
          tier,
          () => epoch !== this.switchEpoch
        );
        if (!applied || epoch !== this.switchEpoch) return;
      } else {
        // 3. Fallback for JSON-backup imported artworks before first tile materialization
        const [replay, meta] = await Promise.all([
          this.host.db.getReplay(id),
          this.host.db.getArtworkMeta(id),
        ]);
        if (epoch !== this.switchEpoch) return;
        if (replay) {
          const ok = await this.restoreFromReplayFallback(id, replay, meta, tier, prefs, epoch);
          if (!ok) return;
        } else if (!(await this.restoreBlankOrColoringMeta(id, meta, tier, epoch))) {
          return;
        }
      }
    }
    if (epoch !== this.switchEpoch) return;

    prefs.activePaper = this.host.stack.getActivePaper();
    const isColor = this.host.stack.getActiveColoringPageId() !== null;
    this.host.setMode(isColor ? 'color' : 'draw');
    this.host.shell.dataset.mode = this.host.getMode();
    this.host.prepareToolForFreshSheet();
    this.host.applySmartInitialCamera();
    this.rememberActivePointer();
    this.host.syncAllUi();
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
      await this.stashActiveForSwitch();
      if (epoch !== this.switchEpoch) return;

      if (!forceFresh) {
        try {
          const existing = await this.host.db.findArtworkByColoringSheetId(pageId);
          if (epoch !== this.switchEpoch) return;
          if (existing) {
            if (existing.id !== this.host.getActiveArtworkId()) {
              await this.runOpenArtworkById(existing.id, { keepStickerDrawer: true, epoch });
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
      this.prepareFreshSheetState(newId, dims, true, pageId);
      await this.host.stack.setInitialColoringPage(pageId, this.host.getPrefs().tier);
      if (epoch !== this.switchEpoch) return;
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
        await this.stashActiveForSwitch();
        if (epoch !== this.switchEpoch) return;
      }
      this.prepareFreshSheetState(this.allocateArtworkId('art'), this.measureCleanSheetDims(false), false);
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
      await this.stashActiveForSwitch();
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

      this.prepareFreshSheetState(
        this.allocateArtworkId('art'),
        { width: extracted.width, height: extracted.height },
        true,
        asset.id
      );
      await this.host.stack.setInitialColoringPage(asset.id, this.host.getPrefs().tier);
      if (epoch !== this.switchEpoch) return extracted.regionCount;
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
      prefs.lastActiveWidth = undefined;
      prefs.lastActiveHeight = undefined;
      prefs.lastActiveColoringSheetId = undefined;
      changed = true;
    }
    if (this.draftDrawArtworkId === id) this.draftDrawArtworkId = null;
    if (this.draftColorArtworkId === id) this.draftColorArtworkId = null;
    if (changed) savePreferences(prefs);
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
