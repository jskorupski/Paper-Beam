import type {
  FoldCutOp,
  FoldMode,
  ShapeKind,
  StickerFinish,
  StudioMode,
  StudioTier,
  SymmetryMode,
} from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';

export interface DebugApiAdapter {
  getTier: () => StudioTier;
  setTier: (tier: StudioTier) => void;
  getMode: () => StudioMode;
  openMode: (mode: StudioMode) => void;
  setHighContrast: (enabled: boolean) => void;
  setReducedMotion: (enabled: boolean) => void;
  setColorShapeHelpers: (enabled: boolean) => void;
  setLeftHanded: (enabled: boolean) => void;
  stack: CanvasStack;
  getStoredCommandCount: () => Promise<number>;
  syncUndoRedoUi: () => void;
  handleSelectColoringPage: (pageId: string | null) => Promise<void>;
  setStayInsideLines: (enabled: boolean) => void;
  placeShape: (kind: ShapeKind, cx: number, cy: number, rx: number, ry: number) => void;
  setSymmetryMode: (mode: SymmetryMode) => void;
  stampFoldCutout: (foldMode: FoldMode, paperColor: string, cuts: FoldCutOp[]) => void;
  placeStickerAsset: (assetId: string, cx?: number, cy?: number, finish?: StickerFinish) => void;
  setActivePatternId: (patternId: string | null) => void;
  fillWithPattern: (patternId: string, x: number, y: number) => void;
  closeAllModals: () => void;
}

export function installStudioDebugApi(adapter: DebugApiAdapter): void {
  window.__STUDIO_DEBUG__ = {
    getTier: adapter.getTier,
    setTier: adapter.setTier,
    getMode: adapter.getMode,
    openMode: adapter.openMode,
    setHighContrast: adapter.setHighContrast,
    setReducedMotion: adapter.setReducedMotion,
    setColorShapeHelpers: adapter.setColorShapeHelpers,
    setLeftHanded: adapter.setLeftHanded,
    setSeed: (seed) => adapter.stack.setSeed(seed),
    getCanvasPixelHash: () => adapter.stack.getPixelHash(),
    readCanvasPixel: (x, y) => adapter.stack.readPixel(x, y),
    getUndoDepth: () => adapter.stack.history.getCursor(),
    getRedoDepth: () => adapter.stack.history.getRedoDepth(),
    getBackingStoreBytes: () => adapter.stack.getTotalBackingStoreBytes(),
    getWetTileCount: () => adapter.stack.wetPool.getAllocatedTileCount(),
    getActiveStrokeCount: () => adapter.stack.getActiveStrokeCount(),
    getStoredCommandCount: adapter.getStoredCommandCount,
    triggerUndo: () => {
      adapter.stack.undo();
      adapter.syncUndoRedoUi();
    },
    triggerRedo: () => {
      adapter.stack.redo();
      adapter.syncUndoRedoUi();
    },
    clearCanvasConfirmed: () => {
      adapter.stack.clearActiveLayer(adapter.getTier());
      adapter.syncUndoRedoUi();
    },
    loadColoringPage: adapter.handleSelectColoringPage,
    setStayInsideLines: adapter.setStayInsideLines,
    getColoringRegionAt: (x, y) => adapter.stack.getColoringRegionAt(x, y),
    placeShape: adapter.placeShape,
    getSymmetryMode: () => adapter.stack.getSymmetryMode(),
    setSymmetryMode: adapter.setSymmetryMode,
    stampFoldCutout: adapter.stampFoldCutout,
    getStickerCount: () => adapter.stack.stickers.getInstances().length,
    placeStickerAsset: adapter.placeStickerAsset,
    getActivePatternId: () => adapter.stack.getActivePatternId(),
    setActivePatternId: adapter.setActivePatternId,
    fillWithPattern: adapter.fillWithPattern,
    openParentGate: () => undefined,
    closeModals: adapter.closeAllModals,
  };
}
