import { isReplayVersionSupported, REPLAY_MAX_OPS } from '../core/constants';
import { decodeColoringInkAlpha } from '../core/region-mask';
import { trimReplayAfterFullClear } from '../core/replay-trim';
import { decompressRgba32Into } from '../core/rle-codec';
import type {
  BackupRestoreResult,
  ColoringPlacementLayout,
  PaperId,
  PatternAsset,
  StickerAsset,
  StoredArtworkMeta,
  StudioCommand,
  StudioPreferences,
} from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import { captureCleanSnapshotBuffersOp } from '../render/layer-ops';
import type { ReplayArtworkMeta } from '../render/replay-player';
import { StickerLayerManager } from '../render/sticker-layer';
import { WetTilePool } from '../render/wet-tile-pool';
import { parseAndValidateStudioBackup, serializeStudioBackup } from '../storage/backup-codec';
import { savePreferences } from '../storage/prefs-store';
import type { StudioDatabase } from '../storage/studio-db';
import { mkEl } from './dom-svg-helpers';

/** Marks oldest custom patterns `trayVisible = false` so live tray remains bounded at `<= maxKeep`. */
/** Resolves persisted initial snapshot overrides when legacy clear resets replay to v2. */
export function buildLegacyClearResetOverrideOp(
  isReset: boolean,
  metaFields: {
    width: number;
    height: number;
    paperId: PaperId;
    coloringSheetId?: string;
    coloringLayout?: ColoringPlacementLayout;
  }
) {
  return isReset
    ? {
        initialWidth: metaFields.width,
        initialHeight: metaFields.height,
        initialPaperId: metaFields.paperId,
        initialColoringSheetId: metaFields.coloringSheetId ?? null,
        initialColoringLayout: metaFields.coloringLayout,
      }
    : {};
}

export function pruneOverflowPatternsOp(
  db: StudioDatabase,
  customPatternsById: Map<string, PatternAsset>,
  maxKeep: number,
  trackAssetSave: (p: Promise<unknown>) => void
): void {
  const visible = [...customPatternsById.values()].filter((p) => p.trayVisible);
  if (visible.length <= maxKeep) return;
  visible.sort((a, b) => a.createdAt - b.createdAt);
  const overflowCount = visible.length - maxKeep;
  for (let i = 0; i < overflowCount; i++) {
    const old = visible[i];
    if (!old) continue;
    const hiddenCopy: PatternAsset = { ...old, trayVisible: false };
    customPatternsById.set(old.id, hiddenCopy);
    trackAssetSave(db.savePatternAsset(hiddenCopy));
  }
}

/** Returns true for custom-made pattern asset IDs (`pat-custom-*` or legacy `custom-pat-*`). */
export function isCustomPatternRef(id: string): boolean {
  return id.startsWith('pat-custom-') || id.startsWith('custom-pat-');
}

/**
 * Returns true when `id` references a persisted user/cutout/outline asset rather than
 * a built-in curated sticker (`stk-*`) or starter pattern (`pat-*`).
 */
export function isCustomAssetRef(id: string): boolean {
  if (!id) return false;
  if (isCustomPatternRef(id)) return true;
  if (id.startsWith('stk-custom-') || id.startsWith('cutout-') || id.startsWith('custom-coloring-')) {
    return true;
  }
  if (id.startsWith('stk-') || id.startsWith('pat-')) return false;
  return true;
}

/**
 * Collects unique custom sticker/coloring/cutout IDs (`stickerIds`) and custom pattern IDs
 * (`patternIds`) referenced by sheet metadata and `StudioCommand[]`.
 */
export function collectCustomAssetIds(params: {
  commands?: readonly StudioCommand[];
  coloringSheetId?: string | null;
  initialColoringSheetId?: string | null;
  referencedAssetIds?: readonly string[];
}): { stickerIds: Set<string>; patternIds: Set<string> } {
  const stickerIds = new Set<string>();
  const patternIds = new Set<string>();
  const addRef = (id: string | null | undefined) => {
    if (!id || !isCustomAssetRef(id)) return;
    if (isCustomPatternRef(id)) patternIds.add(id);
    else stickerIds.add(id);
  };

  if (params.coloringSheetId?.startsWith('custom-coloring-')) stickerIds.add(params.coloringSheetId);
  if (params.initialColoringSheetId?.startsWith('custom-coloring-')) {
    stickerIds.add(params.initialColoringSheetId);
  }
  for (const id of params.referencedAssetIds ?? []) addRef(id);
  for (const cmd of params.commands ?? []) {
    if (cmd.kind === 'place_sticker') addRef(cmd.instance.assetId);
    else if (cmd.kind === 'set_coloring' && cmd.pageId?.startsWith('custom-coloring-')) {
      stickerIds.add(cmd.pageId);
    } else if (cmd.kind === 'pattern_fill') {
      addRef(cmd.patternId);
    } else if (cmd.kind === 'stroke' && cmd.patternId) {
      addRef(cmd.patternId);
    }
  }
  return { stickerIds, patternIds };
}

async function resolveReplayAssets(params: {
  db: StudioDatabase;
  stack: CanvasStack;
  customPatternsById: ReadonlyMap<string, PatternAsset>;
  stickerIds: ReadonlySet<string>;
  patternIds: ReadonlySet<string>;
}): Promise<{ customStickers: StickerAsset[]; customPatterns: PatternAsset[] }> {
  const { db, stack, customPatternsById, stickerIds, patternIds } = params;
  const [customStickers, customPatterns] = await Promise.all([
    Promise.all(
      [...stickerIds].map(
        async (id) =>
          stack.stickers.getCustomAsset(id) ??
          stack.coloring.getCustomAsset(id) ??
          (await db.getStickerAsset(id).catch(() => null))
      )
    ),
    Promise.all(
      [...patternIds].map(
        async (id) => customPatternsById.get(id) ?? (await db.getPatternAsset(id).catch(() => null))
      )
    ),
  ]);
  return {
    customStickers: customStickers.filter((s): s is StickerAsset => s !== null),
    customPatterns: customPatterns.filter((p): p is PatternAsset => p !== null),
  };
}

/** Loads persisted replay commands + referenced custom sticker/pattern assets from IDB. */
export async function loadReplayPayloadOp(params: {
  artworkId: string;
  db: StudioDatabase;
  stack: CanvasStack;
  customPatternsById: ReadonlyMap<string, PatternAsset>;
}): Promise<{
  replay: NonNullable<Awaited<ReturnType<StudioDatabase['getReplay']>>>;
  meta: ReplayArtworkMeta;
} | null> {
  const { artworkId, db, stack, customPatternsById } = params;
  const [replay, artMeta] = await Promise.all([
    db.getReplay(artworkId).catch(() => null),
    db.getArtworkMeta(artworkId).catch(() => null),
  ]);
  if (!replay) return null;
  if (artMeta && !isReplayVersionSupported(artMeta.replayVersion)) return null;
  if ((artMeta?.commandCursor ?? 0) > REPLAY_MAX_OPS || replay.commands.length > REPLAY_MAX_OPS) return null;

  const trimmed = trimReplayAfterFullClear(replay.commands, {
    width: artMeta?.width,
    height: artMeta?.height,
    paperId: artMeta?.paperId,
    coloringSheetId: artMeta?.coloringSheetId,
    coloringLayout: artMeta?.coloringLayout,
    initialWidth: artMeta?.initialWidth,
    initialHeight: artMeta?.initialHeight,
    initialPaperId: artMeta?.initialPaperId,
    initialColoringSheetId: artMeta?.initialColoringSheetId,
    initialColoringLayout: artMeta?.initialColoringLayout,
    layerCount: artMeta?.layerCount,
  });
  if (trimmed.commands.length === 0) return null;

  const { stickerIds, patternIds } = collectCustomAssetIds({
    commands: trimmed.commands,
    coloringSheetId: trimmed.meta.coloringSheetId,
    initialColoringSheetId: trimmed.meta.initialColoringSheetId,
    referencedAssetIds: artMeta?.referencedAssetIds,
  });
  const assets = await resolveReplayAssets({ db, stack, customPatternsById, stickerIds, patternIds });
  return {
    replay: { artworkId: replay.artworkId, seed: replay.seed, commands: trimmed.commands },
    meta: {
      width: trimmed.meta.width,
      height: trimmed.meta.height,
      paperId: trimmed.meta.paperId,
      coloringSheetId: trimmed.meta.coloringSheetId,
      coloringLayout: trimmed.meta.coloringLayout,
      initialWidth: trimmed.meta.initialWidth,
      initialHeight: trimmed.meta.initialHeight,
      initialPaperId: trimmed.meta.initialPaperId,
      initialColoringSheetId: trimmed.meta.initialColoringSheetId,
      initialColoringLayout: trimmed.meta.initialColoringLayout,
      layerCount: trimmed.meta.layerCount,
      ...assets,
    },
  };
}

/** Builds a merged Movie Replay payload from IDB + live stack commands when opening the active sheet. */
export async function buildReplayForOpenOp(params: {
  artworkId: string;
  liveCommands?: readonly StudioCommand[];
  restoredFromTiles: boolean;
  db: StudioDatabase;
  stack: CanvasStack;
  customPatternsById: ReadonlyMap<string, PatternAsset>;
  sessionState?: { commandCursor: number; baseRestoredCursor: number; replayVersion?: number };
  referencedAssetIds: readonly string[];
}): Promise<{
  replay: NonNullable<Awaited<ReturnType<StudioDatabase['getReplay']>>>;
  meta: ReplayArtworkMeta;
} | null> {
  const { artworkId, liveCommands, restoredFromTiles, db, stack, customPatternsById, sessionState } = params;
  if (sessionState && !isReplayVersionSupported(sessionState.replayVersion)) return null;
  const [rawReplay, artMeta] = await Promise.all([
    db.getReplay(artworkId).catch(() => null),
    db.getArtworkMeta(artworkId).catch(() => null),
  ]);
  if (artMeta && !isReplayVersionSupported(artMeta.replayVersion)) return null;
  const live = liveCommands ?? [];
  let cmds: StudioCommand[] | null = null;
  let useLiveMeta = false;
  if (!restoredFromTiles && live.length > 0) {
    cmds = live.length > REPLAY_MAX_OPS ? live.slice(0, REPLAY_MAX_OPS) : [...live];
    useLiveMeta = true;
  } else if (restoredFromTiles && live.length > 0) {
    if (!rawReplay) {
      cmds = live.length > REPLAY_MAX_OPS ? live.slice(0, REPLAY_MAX_OPS) : [...live];
      useLiveMeta = true;
    } else {
      const expected = sessionState?.commandCursor ?? (sessionState?.baseRestoredCursor ?? 0) + live.length;
      const expectedStored = Math.min(expected, REPLAY_MAX_OPS);
      if (rawReplay.commands.length < expectedStored) {
        const prefixLen = Math.max(0, Math.min(rawReplay.commands.length, expected - live.length));
        const merged = [...rawReplay.commands.slice(0, prefixLen), ...live];
        cmds = merged.length > REPLAY_MAX_OPS ? merged.slice(0, REPLAY_MAX_OPS) : merged;
        useLiveMeta = true;
      } else {
        cmds = rawReplay.commands;
      }
    }
  } else if (rawReplay) {
    cmds = rawReplay.commands;
  }
  if (!cmds || cmds.length === 0) return null;
  if (cmds.length > REPLAY_MAX_OPS) cmds = cmds.slice(0, REPLAY_MAX_OPS);

  const originSrc = params.stack.getPersistSnapshotSource?.() ?? null;
  const dims = originSrc ? { width: originSrc.width, height: originSrc.height } : stack.getDimensions();
  const initialSnap = stack.getInitialSnapshot();
  const coloringId = stack.getActiveColoringPageId() ?? undefined;
  const coloringLayout = originSrc
    ? originSrc.coloringLayout
    : (stack.getColoringPlacementLayout() ?? undefined);
  const trimmed = trimReplayAfterFullClear(
    cmds,
    useLiveMeta
      ? {
          width: dims.width,
          height: dims.height,
          paperId: stack.getActivePaper(),
          coloringSheetId: coloringId,
          coloringLayout,
          initialWidth: artMeta?.initialWidth ?? initialSnap.width,
          initialHeight: artMeta?.initialHeight ?? initialSnap.height,
          initialPaperId: artMeta?.initialPaperId ?? initialSnap.paperId,
          initialColoringSheetId:
            artMeta?.initialColoringSheetId !== undefined
              ? artMeta.initialColoringSheetId
              : initialSnap.coloringSheetId,
          initialColoringLayout: artMeta?.initialColoringLayout ?? initialSnap.coloringLayout,
          layerCount: stack.getLayerCount(),
        }
      : {
          width: artMeta?.width,
          height: artMeta?.height,
          paperId: artMeta?.paperId,
          coloringSheetId: artMeta?.coloringSheetId,
          coloringLayout: artMeta?.coloringLayout,
          initialWidth: artMeta?.initialWidth,
          initialHeight: artMeta?.initialHeight,
          initialPaperId: artMeta?.initialPaperId,
          initialColoringSheetId: artMeta?.initialColoringSheetId,
          initialColoringLayout: artMeta?.initialColoringLayout,
          layerCount: artMeta?.layerCount,
        }
  );
  if (trimmed.commands.length === 0) return null;

  const { stickerIds, patternIds } = collectCustomAssetIds({
    commands: trimmed.commands,
    coloringSheetId: trimmed.meta.coloringSheetId,
    initialColoringSheetId: trimmed.meta.initialColoringSheetId,
    referencedAssetIds: useLiveMeta ? params.referencedAssetIds : artMeta?.referencedAssetIds,
  });
  const assets = await resolveReplayAssets({ db, stack, customPatternsById, stickerIds, patternIds });
  return {
    replay: { artworkId, seed: rawReplay?.seed ?? 1337, commands: trimmed.commands },
    meta: {
      ...trimmed.meta,
      ...assets,
    },
  };
}

/** Runs retention + 80% quota pruning (incl. `coloring_cache` eviction) while shielding live refs. */
export async function enforceStorageQuotaGuardOp(params: {
  db: StudioDatabase;
  referencedAssets: string[];
  initialColoringSheetId?: string;
  forceQuotaCleanup?: boolean;
}): Promise<void> {
  try {
    const protectedIds = new Set<string>(params.referencedAssets);
    if (params.initialColoringSheetId?.startsWith('custom-coloring-')) {
      protectedIds.add(params.initialColoringSheetId);
    }
    if (params.forceQuotaCleanup) {
      await params.db.clearColoringCache?.().catch(() => undefined);
      await params.db.purgeExpiredDeletedArtworks(60_000, protectedIds);
      return;
    }
    await params.db.purgeExpiredDeletedArtworks(7 * 24 * 3600 * 1000, protectedIds);
    const est = await params.db.getStorageEstimate();
    if (est.ratio > 0.8) {
      await params.db.clearColoringCache?.().catch(() => undefined);
      await params.db.purgeExpiredDeletedArtworks(60_000, protectedIds);
    }
  } catch {
    // Non-fatal fallback
  }
}

/** Serializes the full IDB + preference state into an offline `.paperbeam-backup.json` payload. */
export async function exportStudioBackupOp(params: {
  db: StudioDatabase;
  prefs: StudioPreferences;
  activeArtworkId?: string;
  flushActive: (artworkId: string, prefs: StudioPreferences) => Promise<void>;
  flushPending: () => Promise<void>;
}): Promise<string> {
  await params.flushPending();
  if (params.activeArtworkId) {
    await params.flushActive(params.activeArtworkId, params.prefs);
  }
  await params.flushPending();
  const records = await params.db.exportAllRecords();
  return serializeStudioBackup({
    preferences: params.prefs,
    artworks: records.artworks,
    replays: records.replays,
    stickers: records.stickers,
    patterns: records.patterns,
  });
}

/** Atomically restores a validated studio backup archive, preserving live RAM state on IDB error. */
export async function importStudioBackupOp(params: {
  jsonText: string;
  db: StudioDatabase;
  resetSessionState: () => void;
  flushPending: () => Promise<void>;
  hydrateCustomAssets: () => Promise<void>;
  onApplyPreferences: (prefs: StudioPreferences, artworksCount: number) => void | Promise<void>;
}): Promise<BackupRestoreResult> {
  const parsed = parseAndValidateStudioBackup(params.jsonText);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error, artworks: 0, stickers: 0, patterns: 0 };
  }
  await params.flushPending().catch(() => undefined);
  const restoredPrefs: StudioPreferences = {
    ...parsed.preferences,
    lastActiveWidth: undefined,
    lastActiveHeight: undefined,
  };
  try {
    await params.db.replaceAllRecordsAtomic({
      artworks: parsed.artworks,
      replays: parsed.replays,
      stickers: parsed.stickers,
      patterns: parsed.patterns,
      preferences: restoredPrefs,
    });
  } catch {
    return {
      ok: false,
      error: 'Could not save restored backup to device storage.',
      artworks: 0,
      stickers: 0,
      patterns: 0,
    };
  }
  params.resetSessionState();
  savePreferences(restoredPrefs);
  await params.hydrateCustomAssets();
  await params.onApplyPreferences(restoredPrefs, parsed.artworks.length);
  return {
    ok: true,
    artworks: parsed.artworks.length,
    stickers: parsed.stickers.length,
    patterns: parsed.patterns.length,
  };
}

/** Persists a thumbnail-only update for committed artworks (`revision > 0`) or full initial snapshot otherwise. */
export async function saveThumbnailOrSnapshotOp(params: {
  db: StudioDatabase;
  artworkId: string;
  snaps: { thumbnailBytes: ArrayBuffer; compositeBytes: ArrayBuffer };
  getState: () => { revision: number; thumbnailRevision: number };
  paperId: PaperId;
  dims: { width: number; height: number };
  layerCount: number;
  coloringSheetId: string | undefined;
  coloringLayout: ColoringPlacementLayout | undefined;
  referencedAssetIds: string[];
}): Promise<void> {
  const cur = params.getState();
  if (cur.revision > 0) {
    if (cur.revision === cur.thumbnailRevision) return;
    await params.db.saveArtworkThumbnail(params.artworkId, params.snaps.thumbnailBytes, cur.revision);
    cur.thumbnailRevision = cur.revision;
  } else {
    await params.db.saveArtworkSnapshot(
      params.artworkId,
      params.snaps.thumbnailBytes,
      params.snaps.compositeBytes,
      params.paperId,
      {
        width: params.dims.width,
        height: params.dims.height,
        layerCount: params.layerCount,
        coloringSheetId: params.coloringSheetId,
        coloringLayout: params.coloringLayout,
        referencedAssetIds: params.referencedAssetIds,
      }
    );
    cur.thumbnailRevision = 0;
  }
}

/** Hydrates missing custom sticker, outline, and pattern assets referenced by an artwork into RAM. */
export async function hydrateAssetsForIdsOp(params: {
  db: StudioDatabase;
  stack: CanvasStack;
  customPatternsById: Map<string, PatternAsset>;
  registerStickerOrColoring: (asset: StickerAsset) => void;
  coloringSheetId?: string | null;
  referencedAssetIds?: readonly string[];
  initialColoringSheetId?: string | null;
}): Promise<void> {
  const { stickerIds, patternIds } = collectCustomAssetIds({
    coloringSheetId: params.coloringSheetId,
    initialColoringSheetId: params.initialColoringSheetId,
    referencedAssetIds: params.referencedAssetIds,
  });
  const missingStickers = [...stickerIds].filter(
    (id) => !params.stack.stickers.getCustomAsset(id) && !params.stack.coloring.getCustomAsset(id)
  );
  const missingPatterns = [...patternIds].filter(
    (id) => !params.stack.customPatternAssets?.has(id) && !params.stack.customPatternTiles.has(id)
  );
  if (missingStickers.length === 0 && missingPatterns.length === 0) return;

  await Promise.all([
    ...missingStickers.map(async (id) => {
      try {
        const asset = await params.db.getStickerAsset(id);
        if (asset) params.registerStickerOrColoring(asset);
      } catch {
        // Non-fatal
      }
    }),
    ...missingPatterns.map(async (id) => {
      try {
        const pat = await params.db.getPatternAsset(id);
        if (pat) {
          params.customPatternsById.set(pat.id, pat);
          params.stack.registerCustomPattern?.(pat);
        }
      } catch {
        // Non-fatal
      }
    }),
  ]);
}

/** Captures current tile buffers and commits revision 1 to IDB when first materializing a sheet. */
export async function materializeTilesOp(params: {
  db: StudioDatabase;
  stack: CanvasStack;
  artworkId: string;
  commandCount: number;
  initialSnap: Pick<
    StoredArtworkMeta,
    'initialWidth' | 'initialHeight' | 'initialPaperId' | 'initialColoringSheetId' | 'initialColoringLayout'
  >;
  referencedAssetIds: string[];
  enqueuePersist: <T>(op: () => Promise<T>) => Promise<T>;
  isDeleted?: () => boolean;
  getState: () => { revision: number; thumbnailRevision: number; replayVersion: number } | undefined;
  setState: (rev: number, cursor: number, thumbRev: number, replayVersion: number) => void;
}): Promise<void> {
  const { db, stack, artworkId, commandCount, initialSnap } = params;
  const dims = stack.getDimensions();
  const layerCount = stack.getLayerCount();
  const paperId = stack.getActivePaper();
  const coloringSheetId = stack.getActiveColoringPageId() ?? undefined;
  const coloringLayout = stack.getColoringPlacementLayout?.() ?? undefined;
  const activeLayerIndex = stack.getActiveLayerIndex();
  const layers = stack.getLayerMetaSnapshots();
  const lineArtVisible = stack.isLineArtVisible();
  const stickers = stack.stickers.getInstances().map((s) => ({ ...s }));
  const tilesPromise = stack.captureAllPersistTiles(artworkId);

  return params.enqueuePersist(async () => {
    if (params.isDeleted?.()) return;
    const cur = params.getState();
    if (cur && cur.revision > 0) return;
    const tiles = await tilesPromise;
    if (params.isDeleted?.()) return;
    const latest = params.getState();
    if (latest && latest.revision > 0) return;
    const replayVersion = latest?.replayVersion ?? 1;
    await db.commitUndoDelta({
      artworkId,
      revision: 1,
      preserveUpdatedAt: true,
      commandCursor: commandCount,
      replayVersion,
      width: dims.width,
      height: dims.height,
      layerCount,
      paperId,
      coloringSheetId,
      coloringLayout,
      ...initialSnap,
      activeLayerIndex,
      layers,
      lineArtVisible,
      stickers,
      referencedAssetIds: params.referencedAssetIds,
      upserts: tiles,
      deletes: [],
      replaceAllTiles: true,
    });
    params.setState(1, commandCount, latest?.thumbnailRevision ?? 0, replayVersion);
  });
}

/** Captures a clean thumbnail directly from a pending rotation origin snapshot without altering live canvas. */
export async function captureSnapshotBuffersFromOriginOp(
  stack: CanvasStack,
  originSrc: NonNullable<ReturnType<NonNullable<CanvasStack['getPersistSnapshotSource']>>>
): Promise<{ thumbnailBytes: ArrayBuffer; compositeBytes: ArrayBuffer } | null> {
  const meta = originSrc.captureOriginSnapshotMeta?.();
  if (!meta) return null;
  const tempLayers: HTMLCanvasElement[] = [];
  let tempLineArt: HTMLCanvasElement | null = null;
  const tempWet = new WetTilePool();
  const tempStickers = new StickerLayerManager();
  try {
    for (const c of stack.stickers.getCustomAssets()) tempStickers.registerCustomAsset(c);
    tempStickers.setInstances(meta.stickers);
    for (let i = 0; i < meta.layersRle.length; i++) {
      const c = mkEl('canvas');
      c.width = meta.width;
      c.height = meta.height;
      tempLayers.push(c);
      const rle = meta.layersRle[i];
      if (rle) {
        const ctx = c.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          const img = ctx.createImageData(meta.width, meta.height);
          decompressRgba32Into(rle, new Uint32Array(img.data.buffer));
          ctx.putImageData(img, 0, 0);
        }
      }
    }
    if (meta.lineArtAlphaRle) {
      tempLineArt = mkEl('canvas');
      tempLineArt.width = meta.width;
      tempLineArt.height = meta.height;
      const lctx = tempLineArt.getContext('2d');
      if (lctx) {
        const img = lctx.createImageData(meta.width, meta.height);
        decodeColoringInkAlpha(meta.lineArtAlphaRle, img.data);
        lctx.putImageData(img, 0, 0);
      }
    }
    const out = await captureCleanSnapshotBuffersOp({
      logicalWidth: meta.width,
      logicalHeight: meta.height,
      activePaper: stack.getActivePaper(),
      layers: tempLayers,
      layerVisible: stack.getLayerVisibility(),
      layerOpacity: stack.getLayerOpacities(),
      layerBlendMode: stack.getLayerBlendModes(),
      layerHasPixels: meta.layerHasPixels,
      activeStrokes: new Map(),
      wetPool: tempWet,
      previewClipTileCtx: null,
      previewClipTileCanvas: null,
      lineArtCanvas: tempLineArt,
      showLineArt: stack.isLineArtVisible(),
      stickers: tempStickers,
      selectedStickerId: null,
      symmetryMode: 'none',
      ripples: [],
    });
    return out;
  } finally {
    tempStickers.dispose();
    tempWet.disposeAll();
    if (tempLineArt) {
      tempLineArt.width = 0;
      tempLineArt.height = 0;
    }
    for (const c of tempLayers) {
      c.width = 0;
      c.height = 0;
    }
  }
}
