import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT } from '../core/constants';
import type { StoredArtworkMeta, StoredArtworkReplay, StudioMode, StudioPreferences } from '../core/types';
import { computeScreenMatchedArtboard } from '../core/viewport-canvas-math';
import type { CanvasStack } from '../render/canvas-stack';
import { savePreferences } from '../storage/prefs-store';
import { isCompactTabletViewport, isPhoneViewport } from './desk-toolbar';
import { byId } from './dom-svg-helpers';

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

export function preSyncPhoneFolioHeaderForMeasurement(
  showHud: boolean,
  tier?: StudioPreferences['tier']
): void {
  if (typeof document === 'undefined') return;
  const header = byId('folio-header');
  if (!header) return;
  if (isPhoneViewport()) {
    header.dataset.hasPhoneHud = showHud ? 'true' : 'false';
  }
  if (isCompactTabletViewport()) {
    header.dataset.hasCompactHud = showHud || (tier !== undefined && tier !== 'play') ? 'true' : 'false';
  }
}

export function clearStaleActivePrefs(prefs: StudioPreferences): void {
  if (
    prefs.lastActiveArtworkId === undefined &&
    prefs.lastActiveWidth === undefined &&
    prefs.lastActiveHeight === undefined &&
    prefs.lastActiveColoringSheetId === undefined
  ) {
    return;
  }
  prefs.lastActiveArtworkId = undefined;
  prefs.lastActiveWidth = undefined;
  prefs.lastActiveHeight = undefined;
  prefs.lastActiveColoringSheetId = undefined;
  savePreferences(prefs);
}

/** Syncs active Draw/Color sheet pointers into preferences when the sheet has user marks. */
export function rememberActiveNotebookPointerOp(opts: {
  prefs: StudioPreferences;
  id: string;
  mode: StudioMode;
  stack: CanvasStack;
  storedCommandCount: number;
  setDraftColorArtworkId: (id: string) => void;
  setDraftDrawArtworkId: (id: string) => void;
}): void {
  const { prefs, id, mode, stack, storedCommandCount } = opts;
  const src = stack.getPersistSnapshotSource?.();
  const dims = src ? { width: src.width, height: src.height } : stack.getDimensions();
  const coloringId = stack.getActiveColoringPageId();
  const hasMarks = stack.hasVisualMarks() || storedCommandCount > 0;
  let changed = false;
  if (mode === 'color' || coloringId) {
    opts.setDraftColorArtworkId(id);
    if (hasMarks && prefs.activeColorArtworkId !== id) {
      prefs.activeColorArtworkId = id;
      changed = true;
    }
  } else {
    opts.setDraftDrawArtworkId(id);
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

/** Clears active/draft preference pointers matching a deleted artwork ID. */
export function clearDeletedArtworkPrefsOp(prefs: StudioPreferences, id: string): void {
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
  if (changed) savePreferences(prefs);
}

/** Resolves initial coloring sheet & layout for replay-fallback sheet reconstruction. */
function resolveReplayFallbackInitialColoring(
  replay: StoredArtworkReplay,
  meta: StoredArtworkMeta | null
): {
  initColoringId: string | null;
  initColoringLayout: StoredArtworkMeta['coloringLayout'];
} {
  const hasSetColoring = replay.commands.some((c) => c.kind === 'set_coloring');
  const initColoringId =
    meta?.initialColoringSheetId !== undefined
      ? meta.initialColoringSheetId
      : !hasSetColoring
        ? (meta?.coloringSheetId ?? null)
        : null;
  const initColoringLayout =
    meta?.initialColoringLayout ?? (!hasSetColoring ? meta?.coloringLayout : undefined);
  return { initColoringId, initColoringLayout };
}

/** Replays a fallback command log onto the canvas stack and schedules tile materialization. */
export async function runRestoreFromReplayFallbackOp(opts: {
  id: string;
  replay: StoredArtworkReplay;
  meta: StoredArtworkMeta | null;
  tier: StudioPreferences['tier'];
  prefs: StudioPreferences;
  isCancelled: () => boolean;
  setActiveSheetLoaded: (loaded: boolean) => void;
  setActiveArtworkId: (id: string) => void;
  setStoredCommandCount: (n: number) => void;
  stack: CanvasStack;
  session: {
    hydrateAssetsForCommands: (
      cmds: StoredArtworkReplay['commands'],
      coloringId?: string | null,
      refs?: readonly string[],
      initColoringId?: string | null
    ) => Promise<void>;
    setArtworkState: (id: string, rev: number, cursor: number, thumbRev: number, rv?: number) => void;
    materializeTilesForArtwork: (id: string, prefs: StudioPreferences, cmdCount: number) => Promise<void>;
  };
}): Promise<boolean> {
  const { id, replay, meta, tier, prefs, isCancelled, stack, session } = opts;
  const { initColoringId, initColoringLayout } = resolveReplayFallbackInitialColoring(replay, meta);
  await session.hydrateAssetsForCommands(
    replay.commands,
    meta?.coloringSheetId,
    meta?.referencedAssetIds,
    meta?.initialColoringSheetId
  );
  if (isCancelled()) return false;
  opts.setActiveSheetLoaded(false);
  opts.setActiveArtworkId(id);
  const initW = meta?.initialWidth ?? meta?.width;
  const initH = meta?.initialHeight ?? meta?.height;
  if (initW && initH) stack.resizeArtboard(initW, initH, tier, false);
  const initPaper = meta?.initialPaperId ?? meta?.paperId;
  if (initPaper) stack.setPaper(initPaper, false);
  opts.setStoredCommandCount(replay.commands.length);
  session.setArtworkState(
    id,
    meta?.revision ?? 0,
    replay.commands.length,
    meta?.thumbnailRevision ?? 0,
    meta?.replayVersion ?? 1
  );
  const applied = await stack.replayFromCommands(
    replay.commands,
    tier,
    initColoringId,
    initColoringLayout,
    isCancelled
  );
  if (!applied || isCancelled()) return false;
  if (meta?.lineArtVisible === false) stack.setLineArtVisible(false);
  stack.applyRestoredActiveLayer(tier);
  opts.setActiveSheetLoaded(true);
  void session.materializeTilesForArtwork(id, prefs, replay.commands.length);
  return true;
}
