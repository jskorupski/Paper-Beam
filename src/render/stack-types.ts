import type { CommandHistory } from '../core/command-log';
import type {
  LayerBlendMode,
  PaperId,
  PatternAsset,
  RemapArtboardCommand,
  ShapeCommand,
  StudioCommand,
  StudioTier,
  SymmetryMode,
} from '../core/types';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import type { StickerLayerManager } from './sticker-layer';
import type { ActiveStrokeState } from './stroke-dab-stepper';
import type { WetTilePool } from './wet-tile-pool';

export interface RippleEffect {
  x: number;
  y: number;
  color: string;
  startedAt: number;
  durationMs: number;
}

export interface LogicalDirtyBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface DisplayViewportSize {
  width: number;
  height: number;
}

export interface CachedCanvasRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface StackInternalState {
  displayCanvas: HTMLCanvasElement;
  displayCtx: CanvasRenderingContext2D;
  registry: CanvasSurfaceRegistry;
  wetPool: WetTilePool;
  history: CommandHistory;
  coloring: ColoringLayerController;
  stickers: StickerLayerManager;
  customPatternTiles: Map<string, HTMLCanvasElement>;
  customPatternAssets?: Map<string, PatternAsset>;
  layers: HTMLCanvasElement[];
  layerCtxs: CanvasRenderingContext2D[];
  layerVisible: boolean[];
  layerOpacity: number[];
  layerBlendMode: LayerBlendMode[];
  layerHasPixels: boolean[];
  activeLayerIndex: number;
  initialPaper: PaperId;
  activePaper: PaperId;
  initialColoringPageId: string | null;
  lineArtVisible: boolean;
  logicalWidth: number;
  logicalHeight: number;
  initialWidth?: number;
  initialHeight?: number;
  resetToInitialSize?: (w: number, h: number) => void;
  displayViewport: DisplayViewportSize;
  activeStrokes: Map<number, ActiveStrokeState>;
  previewClipTileCtx: CanvasRenderingContext2D | null;
  previewClipTileCanvas: HTMLCanvasElement | null;
  getPreviewScratch: () => { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null;
  ripples: RippleEffect[];
  baseSeed: number;
  zoom: number;
  panX: number;
  panY: number;
  symmetryMode: SymmetryMode;
  symmetryGuideOpacity?: number;
  currentTier: StudioTier;
  selectedStickerId: string | null;
  activePatternId: string | null;
  cachedCanvasRect: CachedCanvasRect | null;
  transientShapePreview?: ShapeCommand | null;
  setActivePaper: (p: PaperId) => void;
  clearSelectedSticker: () => void;
  executeCommand: (cmd: StudioCommand) => void;
  remapArtboard?: (cmd: RemapArtboardCommand) => void;
}
