import type {
  StoredArtworkMeta,
  StoredArtworkReplay,
  StoredTileRecord,
  StudioMode,
  StudioPreferences,
} from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import type { StudioDatabase } from '../storage/studio-db';
import type { ArtworkSessionManager } from './artwork-session';
import {
  clearStaleActivePrefs,
  resolveScreenMatchedSheetDims,
  runRestoreFromReplayFallbackOp,
} from './notebook-helpers';

export interface NotebookRestoreHost {
  db: StudioDatabase;
  stack: CanvasStack;
  session: ArtworkSessionManager;
  shell: HTMLElement;
  getPrefs: () => StudioPreferences;
  getMode: () => StudioMode;
  setMode: (mode: StudioMode) => void;
  getActiveArtworkId: () => string;
  setActiveArtworkId: (id: string) => void;
  setStoredCommandCount: (n: number) => void;
  setActiveSheetLoaded: (loaded: boolean) => void;
  nextSwitchEpoch: () => number;
  getSwitchEpoch: () => number;
  allocateArtworkId: (prefix?: string) => string;
  closeStickerDrawer: () => void;
  stashActiveForSwitch: (epoch: number) => Promise<void>;
  prepareToolForFreshSheet: () => void;
  applySmartInitialCamera: () => void;
  rememberActivePointer: () => void;
  markActiveNotebookPersisted: () => void;
  syncPointersFromPrefs: () => void;
  syncAllUi: () => void;
}

function restoreFromReplayFallbackOp(
  h: NotebookRestoreHost,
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
    isCancelled: () => epoch !== h.getSwitchEpoch(),
    setActiveSheetLoaded: h.setActiveSheetLoaded,
    setActiveArtworkId: h.setActiveArtworkId,
    setStoredCommandCount: h.setStoredCommandCount,
    stack: h.stack,
    session: h.session,
  });
}

async function restoreBlankOrColoringMetaOp(
  h: NotebookRestoreHost,
  id: string,
  meta: StoredArtworkMeta | null,
  tier: StudioPreferences['tier'],
  epoch: number
): Promise<boolean> {
  const fallbackColoring = meta?.coloringSheetId ?? null;
  if (fallbackColoring) {
    await h.session.hydrateAssetsForIds(fallbackColoring, meta?.referencedAssetIds);
    if (epoch !== h.getSwitchEpoch()) return false;
  }
  h.setActiveSheetLoaded(false);
  h.setActiveArtworkId(id);
  h.setStoredCommandCount(0);
  h.session.setArtworkState(id, 0, 0, 0, meta ? (meta.replayVersion ?? 1) : undefined);
  const fallbackDims =
    meta && meta.width > 0 && meta.height > 0
      ? { width: meta.width, height: meta.height }
      : resolveScreenMatchedSheetDims();
  h.stack.resizeArtboard(fallbackDims.width, fallbackDims.height, tier, false);
  if (meta?.paperId) h.stack.setPaper(meta.paperId, false);
  h.stack.resetBlankArtboard(tier);
  if (fallbackColoring) {
    await h.stack.setInitialColoringPage(fallbackColoring, tier, meta?.coloringLayout);
    if (epoch !== h.getSwitchEpoch()) return false;
  }
  if (tier === 'studio' && meta?.lineArtVisible === false) h.stack.setLineArtVisible(false);
  h.setActiveSheetLoaded(true);
  return true;
}

async function tryRestoreFromTilesOp(
  h: NotebookRestoreHost,
  meta: StoredArtworkMeta,
  tiles: readonly StoredTileRecord[],
  tier: StudioPreferences['tier'],
  cmdCount: number,
  isCancelled: () => boolean
): Promise<boolean> {
  await h.session.hydrateAssetsForIds(
    meta.coloringSheetId,
    meta.referencedAssetIds,
    meta.initialColoringSheetId
  );
  if (isCancelled()) return false;
  h.setActiveSheetLoaded(false);
  h.setActiveArtworkId(meta.id);
  h.setStoredCommandCount(cmdCount);
  h.session.setArtworkState(
    meta.id,
    meta.revision ?? 0,
    cmdCount,
    meta.thumbnailRevision ?? 0,
    meta.replayVersion ?? 1
  );
  try {
    const ok = await h.stack.restoreFromTileBundle(meta, tiles, tier, isCancelled);
    if (ok && !isCancelled()) h.setActiveSheetLoaded(true);
    return ok;
  } catch {
    return false;
  }
}

export async function runRestoreLatestOnBootOp(h: NotebookRestoreHost, force = false): Promise<boolean> {
  const epoch = h.nextSwitchEpoch();
  const isCancelled = () => epoch !== h.getSwitchEpoch();
  const prefs = h.getPrefs();
  const tier = prefs.tier;
  let candidateId = prefs.lastActiveArtworkId ?? (await h.db.getLatestArtworkId());
  if (isCancelled()) return false;
  if (!candidateId) {
    if (!force) return false;
    if (!(await restoreBlankOrColoringMetaOp(h, h.allocateArtworkId('art'), null, tier, epoch))) {
      return false;
    }
  } else {
    let bundle = await h.db.getArtworkFastBundle(candidateId);
    if (isCancelled()) return false;
    if (!bundle && candidateId === prefs.lastActiveArtworkId) {
      const latestId = await h.db.getLatestArtworkId();
      if (isCancelled()) return false;
      if (!latestId) {
        clearStaleActivePrefs(prefs);
        if (
          !force ||
          !(await restoreBlankOrColoringMetaOp(h, h.allocateArtworkId('art'), null, tier, epoch))
        ) {
          return false;
        }
        candidateId = h.getActiveArtworkId();
      } else {
        candidateId = latestId;
        bundle = await h.db.getArtworkFastBundle(latestId);
        if (isCancelled()) return false;
      }
    }

    if (bundle) {
      if (!force && (h.stack.getActiveStrokeCount() > 0 || h.stack.hasVisualMarks())) {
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
        restoredViaTiles = await tryRestoreFromTilesOp(
          h,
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
        const replay = await h.db.getReplay(bundle.meta.id);
        if (isCancelled()) return false;
        if (replay && replay.commands.length > 0) {
          const ok = await restoreFromReplayFallbackOp(
            h,
            bundle.meta.id,
            replay,
            bundle.meta,
            tier,
            prefs,
            epoch
          );
          if (!ok) return false;
        } else if (force) {
          if (!(await restoreBlankOrColoringMetaOp(h, bundle.meta.id, bundle.meta, tier, epoch))) {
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
        if (!(await restoreBlankOrColoringMetaOp(h, bundle.meta.id, bundle.meta, tier, epoch))) {
          return false;
        }
      } else return false;
    } else if (candidateId !== h.getActiveArtworkId() || !force) {
      const [replay, meta] = await Promise.all([
        h.db.getReplay(candidateId),
        h.db.getArtworkMeta(candidateId),
      ]);
      if (isCancelled()) return false;
      if (!force && (h.stack.getActiveStrokeCount() > 0 || h.stack.hasVisualMarks())) {
        return false;
      }
      if (replay && replay.commands.length > 0) {
        const ok = await restoreFromReplayFallbackOp(h, candidateId, replay, meta, tier, prefs, epoch);
        if (!ok) return false;
      } else if (force) {
        if (!(await restoreBlankOrColoringMetaOp(h, candidateId, meta, tier, epoch))) return false;
      } else {
        return false;
      }
    }
  }

  prefs.activePaper = h.stack.getActivePaper();
  const mode = h.stack.getActiveColoringPageId() ? 'color' : 'draw';
  h.setMode(mode);
  h.shell.dataset.mode = mode;
  h.markActiveNotebookPersisted();
  h.syncPointersFromPrefs();
  h.applySmartInitialCamera();
  h.syncAllUi();
  return true;
}

export async function runOpenArtworkByIdOp(
  h: NotebookRestoreHost,
  id: string,
  opts?: { keepStickerDrawer?: boolean; epoch?: number; skipStash?: boolean }
): Promise<boolean> {
  const epoch = opts?.epoch ?? h.nextSwitchEpoch();
  if (!opts?.keepStickerDrawer) h.closeStickerDrawer();
  if (!opts?.skipStash) {
    await h.stashActiveForSwitch(epoch);
    if (epoch !== h.getSwitchEpoch()) return false;
  }
  h.session.cancelPendingSnapshot();
  const prefs = h.getPrefs();
  const tier = prefs.tier;

  const isCancelled = () => epoch !== h.getSwitchEpoch();
  let restored = false;

  const warm = h.session.warmCache.get(id);
  if (warm) {
    restored = await tryRestoreFromTilesOp(
      h,
      { ...warm.meta, revision: warm.revision },
      warm.tiles,
      tier,
      warm.storedCommandCount,
      isCancelled
    );
    if (isCancelled()) return false;
    if (!restored) h.session.warmCache.invalidate(id);
  }

  if (!restored) {
    let bundle: Awaited<ReturnType<StudioDatabase['getArtworkFastBundle']>> = null;
    try {
      bundle = await h.db.getArtworkFastBundle(id);
    } catch {
      bundle = null;
    }
    if (isCancelled()) return false;
    const useTiles =
      bundle !== null && ((bundle.meta.revision ?? 0) > 0 || (bundle.meta.commandCursor ?? 0) === 0);
    if (bundle && useTiles) {
      restored = await tryRestoreFromTilesOp(
        h,
        bundle.meta,
        bundle.tiles,
        tier,
        bundle.meta.commandCursor ?? 0,
        isCancelled
      );
      if (isCancelled()) return false;
    }
    if (!restored) {
      const [replay, meta] = await Promise.all([
        h.db.getReplay(id).catch(() => null),
        h.db.getArtworkMeta(id).catch(() => null),
      ]);
      if (isCancelled()) return false;
      if (replay) {
        const ok = await restoreFromReplayFallbackOp(h, id, replay, meta, tier, prefs, epoch);
        if (!ok) return false;
      } else if (!(await restoreBlankOrColoringMetaOp(h, id, meta, tier, epoch))) {
        return false;
      }
    }
  }
  if (epoch !== h.getSwitchEpoch()) return false;
  h.setActiveSheetLoaded(true);

  prefs.activePaper = h.stack.getActivePaper();
  const isColor = h.stack.getActiveColoringPageId() !== null;
  h.setMode(isColor ? 'color' : 'draw');
  h.shell.dataset.mode = h.getMode();
  h.prepareToolForFreshSheet();
  h.applySmartInitialCamera();
  h.rememberActivePointer();
  h.syncAllUi();
  return true;
}
