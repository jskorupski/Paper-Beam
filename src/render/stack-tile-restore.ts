import type {
  LayerBlendMode,
  PaperId,
  StoredArtworkMeta,
  StoredTileRecord,
  StudioCommand,
  StudioTier,
  TileCoord,
} from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import { formatColoringPlacementKey } from './coloring-rasterizer';
import { resolveActiveLayerForTier, resolveRestoredActiveLayer } from './command-runner';
import { applyLayerStyleToArrays, reorderLayerOp, resetLayerStylesOp } from './layer-ops';
import type { StickerLayerManager } from './sticker-layer';
import {
  getTouchedPersistTileCoords,
  restorePersistTilesToLayers,
  undoTilesToPersistCoords,
} from './tile-store';
import {
  type CompressedUndoTile,
  captureCompressedUndoTile,
  captureCompressedUndoTiles,
  type TileUndoManager,
  type UndoSceneSnapshot,
} from './tile-undo';

export interface StackTileMutationDelta {
  dirtyPersistTiles: TileCoord[];
  replaceAllTiles: boolean;
  commandCursorDelta: number;
  prependCommands?: StudioCommand[];
}

function applyRestoredSceneToStack(params: {
  scene: UndoSceneSnapshot;
  swapLayers?: { from: number; to: number };
  layers: HTMLCanvasElement[];
  layerCtxs: CanvasRenderingContext2D[];
  layerVisible: boolean[];
  layerOpacity: number[];
  layerBlendMode: LayerBlendMode[];
  layerHasPixels: boolean[];
  stickers: StickerLayerManager;
  coloring: ColoringLayerController;
  coloringChanged: boolean;
  dirtyUndoTiles: readonly TileCoord[];
  registry: CanvasSurfaceRegistry;
  logicalWidth: number;
  logicalHeight: number;
  setActivePaper: (p: PaperId) => void;
  setLineArtVisible: (v: boolean) => void;
  setActiveLayerIndex: (idx: number) => void;
}): { dirtyPersistTiles: TileCoord[] } {
  const { scene, swapLayers } = params;
  if (swapLayers) {
    reorderLayerOp(
      params.layers,
      params.layerCtxs,
      params.layerVisible,
      params.scene.activeLayerIndex,
      swapLayers.from,
      swapLayers.to,
      params.layers.length,
      params.layerOpacity,
      params.layerBlendMode,
      params.registry
    );
    const tmp = params.layerHasPixels[swapLayers.from] ?? false;
    params.layerHasPixels[swapLayers.from] = params.layerHasPixels[swapLayers.to] ?? false;
    params.layerHasPixels[swapLayers.to] = tmp;
  }

  params.setActivePaper(scene.paperId);
  params.setLineArtVisible(scene.lineArtVisible);
  params.setActiveLayerIndex(
    Math.max(0, Math.min(Math.max(0, params.layers.length - 1), scene.activeLayerIndex))
  );
  resetLayerStylesOp(params.layerVisible, params.layerOpacity, params.layerBlendMode);
  for (let i = 0; i < scene.layers.length; i++) {
    applyLayerStyleToArrays(
      params.layerVisible,
      params.layerOpacity,
      params.layerBlendMode,
      i,
      scene.layers[i]
    );
  }
  params.stickers.setInstances(scene.stickers);

  if (scene.layerHasPixels) {
    for (let i = 0; i < params.layers.length; i++) {
      params.layerHasPixels[i] = scene.layerHasPixels[i] ?? false;
    }
  } else {
    for (let i = 0; i < params.layers.length; i++) {
      if (params.dirtyUndoTiles.some((t) => t.layer === i)) {
        let nonEmpty = false;
        for (const c of params.dirtyUndoTiles) {
          if (c.layer !== i) continue;
          const t = captureCompressedUndoTile(
            params.layers[i],
            c.layer,
            c.tx,
            c.ty,
            params.logicalWidth,
            params.logicalHeight
          );
          if (t && !t.isEmpty) {
            nonEmpty = true;
            break;
          }
        }
        if (nonEmpty) params.layerHasPixels[i] = true;
      }
    }
  }

  const dirtyPersistTiles = swapLayers
    ? getTouchedPersistTileCoords(
        {
          minX: 0,
          minY: 0,
          maxX: Math.max(0, params.logicalWidth - 1),
          maxY: Math.max(0, params.logicalHeight - 1),
        },
        params.logicalWidth,
        params.logicalHeight,
        [swapLayers.from, swapLayers.to]
      )
    : undoTilesToPersistCoords(params.dirtyUndoTiles, params.logicalWidth, params.logicalHeight);

  return { dirtyPersistTiles };
}

/**
 * Restores full CanvasStack paint layers, layer styles, coloring sheet (via compiled cache),
 * paper, and stickers from an `O(1)` IDB/warm-cache tile bundle (`0` command replay at boot/switch).
 */
export async function restoreStackFromTileBundleOp(params: {
  meta: StoredArtworkMeta;
  tiles: readonly StoredTileRecord[];
  tier: StudioTier;
  layers: HTMLCanvasElement[];
  layerCtxs: CanvasRenderingContext2D[];
  layerVisible: boolean[];
  layerOpacity: number[];
  layerBlendMode: LayerBlendMode[];
  layerHasPixels: boolean[];
  stickers: StickerLayerManager;
  coloring: ColoringLayerController;
  registry: CanvasSurfaceRegistry;
  resizeArtboard: (
    w: number,
    h: number,
    t: StudioTier,
    preservePixels: boolean,
    preserveInitialDims?: boolean
  ) => void;
  ensureLayerCount: (count: number) => void;
  setActivePaper: (p: PaperId) => void;
  setInitialPaper: (p: PaperId) => void;
  setInitialColoringPageId: (p: string | null) => void;
  setLineArtVisible: (v: boolean) => void;
  setActiveLayerIndex: (idx: number) => void;
  isCancelled?: () => boolean;
}): Promise<boolean> {
  if (params.isCancelled?.()) return false;
  const { meta, tiles, tier } = params;
  const w = meta.width || 1600;
  const h = meta.height || 1200;
  params.resizeArtboard(w, h, tier, false, true);

  let maxTileLayer = 0;
  for (const t of tiles) {
    if (t.layer + 1 > maxTileLayer) maxTileLayer = t.layer + 1;
  }
  const neededLayers = Math.min(3, Math.max(meta.layerCount ?? 1, meta.layers?.length ?? 0, maxTileLayer));
  if (neededLayers > params.layers.length) {
    params.ensureLayerCount(neededLayers);
  }

  params.setInitialPaper(meta.initialPaperId ?? meta.paperId);
  params.setActivePaper(meta.paperId);
  params.setInitialColoringPageId(
    meta.initialColoringSheetId !== undefined ? meta.initialColoringSheetId : (meta.coloringSheetId ?? null)
  );
  params.setLineArtVisible(meta.lineArtVisible ?? true);

  resetLayerStylesOp(params.layerVisible, params.layerOpacity, params.layerBlendMode);
  if (meta.layers) {
    for (let i = 0; i < meta.layers.length; i++) {
      applyLayerStyleToArrays(
        params.layerVisible,
        params.layerOpacity,
        params.layerBlendMode,
        i,
        meta.layers[i]
      );
    }
  }
  params.stickers.setInstances(meta.stickers ?? []);

  if (meta.coloringSheetId) {
    await params.coloring.loadPage(meta.coloringSheetId, params.registry, w, h, meta.coloringLayout);
    if (params.isCancelled?.()) return false;
  } else {
    params.coloring.clear(params.registry);
  }

  const restoredHasPixels = await restorePersistTilesToLayers(
    tiles,
    params.layerCtxs,
    w,
    h,
    params.isCancelled
  );
  if (params.isCancelled?.()) return false;
  for (let i = 0; i < params.layerHasPixels.length; i++) {
    params.layerHasPixels[i] = restoredHasPixels[i] ?? false;
  }
  params.setActiveLayerIndex(
    resolveRestoredActiveLayer(tier, params.layers.length, params.layerVisible, params.layerHasPixels)
  );
  return true;
}

export function performTileUndoOrRedoOnStack(params: {
  dir: 'undo' | 'redo';
  tier: StudioTier;
  tileUndo: TileUndoManager;
  layers: HTMLCanvasElement[];
  layerCtxs: CanvasRenderingContext2D[];
  layerVisible: boolean[];
  layerOpacity: number[];
  layerBlendMode: LayerBlendMode[];
  layerHasPixels: boolean[];
  stickers: StickerLayerManager;
  coloring: ColoringLayerController;
  registry: CanvasSurfaceRegistry;
  logicalWidth: number;
  logicalHeight: number;
  setActivePaper: (p: PaperId) => void;
  setLineArtVisible: (v: boolean) => void;
  setActiveLayerIndex: (idx: number) => void;
  shiftHistoryCursor: (delta: number) => void;
  onColoringAsyncLoaded?: () => void;
}): StackTileMutationDelta | null {
  const res =
    params.dir === 'undo'
      ? params.tileUndo.undo(params.layerCtxs, params.logicalWidth, params.logicalHeight)
      : params.tileUndo.redo(params.layerCtxs, params.logicalWidth, params.logicalHeight);
  if (!res) return null;

  const { dirtyPersistTiles } = applyRestoredSceneToStack({
    scene: res.scene,
    swapLayers: res.swapLayers,
    layers: params.layers,
    layerCtxs: params.layerCtxs,
    layerVisible: params.layerVisible,
    layerOpacity: params.layerOpacity,
    layerBlendMode: params.layerBlendMode,
    layerHasPixels: params.layerHasPixels,
    stickers: params.stickers,
    coloring: params.coloring,
    coloringChanged: res.coloringChanged,
    dirtyUndoTiles: res.dirtyUndoTiles,
    registry: params.registry,
    logicalWidth: params.logicalWidth,
    logicalHeight: params.logicalHeight,
    setActivePaper: params.setActivePaper,
    setLineArtVisible: (v) => params.setLineArtVisible(params.tier !== 'studio' ? true : v),
    setActiveLayerIndex: params.setActiveLayerIndex,
  });

  params.setActiveLayerIndex(
    resolveActiveLayerForTier(
      params.tier,
      params.layers.length,
      params.layerVisible,
      res.scene.activeLayerIndex,
      params.layerHasPixels
    )
  );

  if (res.coloringChanged) {
    const placement = res.scene.coloringPlacement ?? undefined;
    const placementKey = placement ? formatColoringPlacementKey(placement) : undefined;
    const hit = params.coloring.applyCachedPageSync(
      res.scene.coloringPageId,
      params.registry,
      params.logicalWidth,
      params.logicalHeight,
      placementKey
    );
    if (!hit && res.scene.coloringPageId) {
      const expectedPageId = res.scene.coloringPageId;
      void params.coloring
        .loadPage(expectedPageId, params.registry, params.logicalWidth, params.logicalHeight, placement)
        .then(() => {
          if (params.coloring.getActivePageId() === expectedPageId) {
            params.onColoringAsyncLoaded?.();
          }
        })
        .catch(() => undefined);
    }
  }
  params.shiftHistoryCursor(res.commandCursorDelta);
  return {
    dirtyPersistTiles,
    replaceAllTiles: false,
    commandCursorDelta: res.commandCursorDelta,
  };
}

export function commitUndoCoordsDeltaOp(params: {
  undoCoords: readonly TileCoord[];
  beforeTiles: CompressedUndoTile[];
  beforeScene: UndoSceneSnapshot;
  afterScene: UndoSceneSnapshot;
  layers: readonly HTMLCanvasElement[];
  logicalWidth: number;
  logicalHeight: number;
  layerHasPixels?: readonly boolean[];
  tier: StudioTier;
  tileUndo: TileUndoManager;
  commandCursorDelta: number;
  replaceAllTiles?: boolean;
}): StackTileMutationDelta {
  const afterTiles = captureCompressedUndoTiles(
    params.layers,
    params.undoCoords,
    params.logicalWidth,
    params.logicalHeight,
    params.layerHasPixels
  );
  params.tileUndo.push(
    {
      commandCursorDelta: params.commandCursorDelta,
      beforeScene: params.beforeScene,
      afterScene: params.afterScene,
      beforeTiles: params.beforeTiles,
      afterTiles,
    },
    params.tier
  );
  return {
    dirtyPersistTiles: params.replaceAllTiles
      ? []
      : undoTilesToPersistCoords(params.undoCoords, params.logicalWidth, params.logicalHeight),
    replaceAllTiles: Boolean(params.replaceAllTiles),
    commandCursorDelta: params.commandCursorDelta,
  };
}
