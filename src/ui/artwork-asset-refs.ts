import { isReplayVersionSupported } from '../core/constants';
import { trimReplayAfterFullClear } from '../core/replay-trim';
import type { PatternAsset, StickerAsset, StudioCommand } from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import type { ReplayArtworkMeta } from '../render/replay-player';
import type { StudioDatabase } from '../storage/studio-db';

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
  const [replay, artMeta] = await Promise.all([db.getReplay(artworkId), db.getArtworkMeta(artworkId)]);
  if (!replay) return null;
  if (artMeta && !isReplayVersionSupported(artMeta.replayVersion)) return null;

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
  const payload = await loadReplayPayloadOp({ artworkId, db, stack, customPatternsById });
  const live = liveCommands ?? [];
  let cmds: StudioCommand[] | null = null;
  if (!restoredFromTiles && live.length > 0) {
    cmds = [...live];
  } else if (restoredFromTiles && live.length > 0) {
    if (!payload) {
      cmds = [...live];
    } else {
      const expected = sessionState?.commandCursor ?? (sessionState?.baseRestoredCursor ?? 0) + live.length;
      if (payload.replay.commands.length < expected) {
        const prefixLen = Math.max(0, expected - live.length);
        cmds = [...payload.replay.commands.slice(0, prefixLen), ...live];
      }
    }
  }
  if (!cmds) return payload;

  const dims = stack.getDimensions();
  const initialSnap = stack.getInitialSnapshot();
  const coloringId = stack.getActiveColoringPageId() ?? undefined;
  const trimmed = trimReplayAfterFullClear(cmds, {
    width: dims.width,
    height: dims.height,
    paperId: stack.getActivePaper(),
    coloringSheetId: coloringId,
    coloringLayout: stack.getColoringPlacementLayout() ?? undefined,
    initialWidth: payload?.meta.initialWidth ?? initialSnap.width,
    initialHeight: payload?.meta.initialHeight ?? initialSnap.height,
    initialPaperId: payload?.meta.initialPaperId ?? initialSnap.paperId,
    initialColoringSheetId:
      payload?.meta.initialColoringSheetId !== undefined
        ? payload.meta.initialColoringSheetId
        : initialSnap.coloringSheetId,
    initialColoringLayout: payload?.meta.initialColoringLayout ?? initialSnap.coloringLayout,
    layerCount: stack.getLayerCount(),
  });
  if (trimmed.commands.length === 0) return null;

  const { stickerIds, patternIds } = collectCustomAssetIds({
    commands: trimmed.commands,
    coloringSheetId: trimmed.meta.coloringSheetId,
    initialColoringSheetId: trimmed.meta.initialColoringSheetId,
    referencedAssetIds: params.referencedAssetIds,
  });
  const assets = await resolveReplayAssets({ db, stack, customPatternsById, stickerIds, patternIds });
  return {
    replay: { artworkId, seed: payload?.replay.seed ?? 1337, commands: trimmed.commands },
    meta: {
      ...trimmed.meta,
      ...assets,
    },
  };
}
