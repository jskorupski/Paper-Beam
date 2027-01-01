import type {
  FoldCutOp,
  FoldMode,
  ResolvedTheme,
  ShapeKind,
  StickerFinish,
  StudioMode,
  StudioTier,
  SymmetryMode,
  ThemePreference,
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
  getThemePreference: () => ThemePreference;
  setThemePreference: (pref: ThemePreference) => void;
  getResolvedTheme: () => ResolvedTheme;
  setOrientation: (orientation: 'portrait' | 'landscape') => void;
  getActiveArtworkId: () => string;
  stack: CanvasStack;
  getStoredCommandCount: () => Promise<number>;
  persistUndoRedo?: () => Promise<void>;
  persistCommand?: (cmd: import('../core/types').StudioCommand) => Promise<void>;
  getTierForClear?: () => StudioTier;
  syncUndoRedoUi: () => void;
  syncFolioHeader?: () => void;
  handleSelectColoringPage: (pageId: string | null) => Promise<void>;
  getActiveColoringPageId?: () => string | null;
  rollSurprisePage?: (theme?: string) => Promise<string>;
  setStayInsideLines: (enabled: boolean) => void;
  placeShape: (kind: ShapeKind, cx: number, cy: number, rx: number, ry: number) => void;
  setSymmetryMode: (mode: SymmetryMode) => void;
  stampFoldCutout: (foldMode: FoldMode, paperColor: string, cuts: FoldCutOp[]) => void;
  placeStickerAsset: (assetId: string, cx?: number, cy?: number, finish?: StickerFinish) => void;
  setActivePatternId: (patternId: string | null) => void;
  fillWithPattern: (patternId: string, x: number, y: number) => void;
  openParentGate: () => void;
  closeAllModals: () => void;
  getActiveColor: () => string;
  getBrushOpacity: () => number;
  setBrushOpacity: (opacity: number) => void;
  convertDrawingToColoringPage: () => Promise<number>;
  getGalleryCount: () => Promise<number>;
  openGallery: () => Promise<void>;
  openTierSwitcher: () => void;
  playMovieReplay: (speed?: 1 | 2 | 4) => Promise<void>;
  exportBackupJson: () => Promise<string>;
  importBackupJson: (json: string) => Promise<{ ok: boolean; artworks: number }>;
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
    getThemePreference: adapter.getThemePreference,
    setThemePreference: adapter.setThemePreference,
    getResolvedTheme: adapter.getResolvedTheme,
    getDimensions: () => adapter.stack.getDimensions(),
    getSheetClientRect: () => adapter.stack.getSheetClientRect(),
    getZoom: () => adapter.stack.getZoom(),
    getActiveArtworkId: adapter.getActiveArtworkId,
    setOrientation: adapter.setOrientation,
    setSeed: (seed) => adapter.stack.setSeed(seed),
    getCanvasPixelHash: () => adapter.stack.getPixelHash(),
    readCanvasPixel: (x, y) => adapter.stack.readPixel(x, y),
    getUndoDepth: () => adapter.stack.getUndoDepth(),
    getRedoDepth: () => adapter.stack.getRedoDepth(),
    getBackingStoreBytes: () => adapter.stack.getTotalBackingStoreBytes(),
    getWetTileCount: () => adapter.stack.wetPool.getAllocatedTileCount(),
    getActiveStrokeCount: () => adapter.stack.getActiveStrokeCount(),
    getActiveRippleCount: () => adapter.stack.getActiveRippleCount(),
    getStoredCommandCount: adapter.getStoredCommandCount,
    triggerUndo: () => {
      if (adapter.stack.undo()) {
        void adapter.persistUndoRedo?.();
        adapter.syncUndoRedoUi();
        adapter.syncFolioHeader?.();
      }
    },
    triggerRedo: () => {
      if (adapter.stack.redo()) {
        void adapter.persistUndoRedo?.();
        adapter.syncUndoRedoUi();
        adapter.syncFolioHeader?.();
      }
    },
    clearCanvasConfirmed: () => {
      const tier = adapter.getTierForClear?.() ?? adapter.getTier();
      if (tier === 'play') {
        const cmds = adapter.stack.clearAllLayersAndStickers(tier);
        if (cmds[0]) void adapter.persistCommand?.(cmds[0]);
      } else {
        const cmd = adapter.stack.clearActiveLayer(tier);
        void adapter.persistCommand?.(cmd);
      }
      adapter.syncUndoRedoUi();
      adapter.syncFolioHeader?.();
    },
    loadColoringPage: adapter.handleSelectColoringPage,
    getActiveColoringPageId: () => adapter.stack.getActiveColoringPageId(),
    rollSurprisePage: adapter.rollSurprisePage,
    setStayInsideLines: adapter.setStayInsideLines,
    getColoringRegionAt: (x, y) => adapter.stack.getColoringRegionAt(x, y),
    placeShape: adapter.placeShape,
    getSymmetryMode: () => adapter.stack.getSymmetryMode(),
    getSymmetryGuideOpacity: () => adapter.stack.getSymmetryGuideOpacity(),
    setSymmetryMode: adapter.setSymmetryMode,
    stampFoldCutout: adapter.stampFoldCutout,
    getStickerCount: () => adapter.stack.stickers.getInstances().length,
    placeStickerAsset: adapter.placeStickerAsset,
    getActivePatternId: () => adapter.stack.getActivePatternId(),
    setActivePatternId: adapter.setActivePatternId,
    fillWithPattern: adapter.fillWithPattern,
    openParentGate: adapter.openParentGate,
    closeModals: adapter.closeAllModals,
    getActiveLayerIndex: () => adapter.stack.getActiveLayerIndex(),
    getLayerCount: () => adapter.stack.getLayerCount(),
    setActiveLayer: (i) => {
      adapter.stack.setActiveLayer(i);
      adapter.syncFolioHeader?.();
    },
    toggleLayerVisibility: (i) => {
      const cmd = adapter.stack.toggleLayerVisibility(i);
      if (cmd) {
        void adapter.persistCommand?.(cmd);
        adapter.syncUndoRedoUi();
      }
      adapter.syncFolioHeader?.();
    },
    reorderLayer: (from, to) => {
      const cmd = adapter.stack.reorderLayer(from, to);
      if (cmd) {
        void adapter.persistCommand?.(cmd);
        adapter.syncUndoRedoUi();
      }
      adapter.syncFolioHeader?.();
    },
    convertDrawingToColoringPage: adapter.convertDrawingToColoringPage,
    getActiveColor: adapter.getActiveColor,
    getBrushOpacity: adapter.getBrushOpacity,
    setBrushOpacity: adapter.setBrushOpacity,
    getGalleryCount: adapter.getGalleryCount,
    openGallery: adapter.openGallery,
    openTierSwitcher: adapter.openTierSwitcher,
    playMovieReplay: adapter.playMovieReplay,
    exportBackupJson: adapter.exportBackupJson,
    importBackupJson: adapter.importBackupJson,
  };
}
