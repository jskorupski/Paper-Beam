import type { RegionBounds } from './region-mask';

export type StudioTier = 'play' | 'create' | 'studio';

export type LayerBlendMode = 'normal' | 'multiply' | 'screen';

export type ThemePreference = 'system' | 'light' | 'dark';

export type ResolvedTheme = 'light' | 'dark';

export type StudioMode = 'draw' | 'color' | 'fold' | 'stickers' | 'pattern' | 'gallery';

export type ThemeId = 'animals' | 'fantasy' | 'nature' | 'space' | 'dinos_ocean' | 'everyday';

export type PaperId = 'warm_ivory' | 'cold_press' | 'kraft_tan' | 'starry_midnight';

export type BrushToolId =
  | 'crayon'
  | 'marker'
  | 'watercolor'
  | 'rainbow_glitter'
  | 'bucket'
  | 'eraser'
  | 'chalk'
  | 'spray'
  | 'eyedropper'
  | 'pattern_brush'
  | 'fineliner'
  | 'smudge';

export type RainbowSubMode = 'rainbow' | 'glitter';
export type BrushSizePreset = 's' | 'm' | 'l' | 'xl';
export type BrushEdgeMode = 'sharp' | 'soft';

export type SymmetryMode =
  | 'none'
  | 'mirror_x'
  | 'mirror_y'
  | 'quad'
  | 'radial_6'
  | 'radial_8'
  | 'radial_12'
  | 'pinwheel_6'
  | 'pinwheel_8'
  | 'spiral'
  | 'spiral_vortex'
  | 'spiral_ccw'
  | 'spiral_double';

export type ColoringComplexity = 1 | 2 | 3;

export interface ColoringPageDef {
  id: string;
  theme: ThemeId;
  title: string;
  complexity: ColoringComplexity;
  /** Compact SVG inner paths rendered inside canonical `viewBox="0 0 1600 1200"` */
  svgBody: string;
  /** Optional portrait SVG inner paths rendered inside canonical `viewBox="0 0 1200 1600"` */
  portraitSvgBody?: string;
  /** Optional adaptive full-bleed SVG composer for arbitrary viewport artboard dimensions. */
  composeAdaptiveSvg?: (targetWidth: number, targetHeight: number) => string;
}

export type ShapeKind =
  | 'circle'
  | 'rounded_square'
  | 'triangle'
  | 'heart'
  | 'star'
  | 'cloud'
  | 'rainbow_arc'
  | 'speech_bubble'
  | 'diamond'
  | 'moon'
  | 'flower'
  | 'arrow'
  | 'polygon';

export type ShapeStyleMode = 'fill' | 'outline' | 'both';

export interface SceneStampDef {
  id: string;
  theme: ThemeId;
  label: string;
  pathData: string;
}

export interface QuantizedPoint {
  x: number;
  y: number;
  p: number;
  t: number;
  a: number;
  dt: number;
}

export interface StrokeCommand {
  kind: 'stroke';
  id: number;
  layerIndex: number;
  tool: BrushToolId;
  subMode?: RainbowSubMode;
  color: string;
  patternId?: string;
  size: number;
  opacity: number;
  brushEdge?: BrushEdgeMode;
  symmetry: SymmetryMode;
  symmetryCenter?: { x: number; y: number };
  lockedRegionId?: number;
  lockedRegionIds?: number[];
  slotIndex: number;
  seed: number;
  eraseAllLayers?: boolean;
  points: QuantizedPoint[];
}

export interface FillCommand {
  kind: 'fill';
  id: number;
  layerIndex: number;
  x: number;
  y: number;
  color: string;
  patternId?: string;
  glitter?: boolean;
  stayInsideLines?: boolean;
  seed: number;
}

export interface ShapeCommand {
  kind: 'shape';
  id: number;
  layerIndex: number;
  shapeKind: ShapeKind;
  stampPath?: string;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  rotationRad: number;
  color: string;
  opacity?: number;
  symmetry?: SymmetryMode;
  symmetryCenter?: { x: number; y: number };
  symmetryArcDist?: number;
  trailId?: number;
  styleMode: ShapeStyleMode;
  strokeWidth: number;
}

export interface SetColoringCommand {
  kind: 'set_coloring';
  id: number;
  pageId: string | null;
}

export interface ClearLayerCommand {
  kind: 'clear_layer';
  id: number;
  layerIndex: number;
  allLayers?: boolean;
  clearStickers?: boolean;
}

export type FoldMode = 'fold_2' | 'fold_4' | 'fold_6' | 'fold_8' | 'accordion_4' | 'accordion_6';

export type FoldPunchKind = 'circle' | 'star' | 'heart' | 'diamond' | 'crescent' | 'scallop';

export type FoldCutOp =
  | {
      kind: 'punch';
      punch: FoldPunchKind;
      x: number;
      y: number;
      radius: number;
    }
  | {
      kind: 'snip';
      points: { x: number; y: number }[];
      safetySlit?: boolean;
    };

export interface StampCutoutCommand {
  kind: 'stamp_cutout';
  id: number;
  layerIndex: number;
  foldMode: FoldMode;
  paperColor: string;
  cx: number;
  cy: number;
  sizePx: number;
  cuts: FoldCutOp[];
}

export type StickerFinish = 'matte' | 'sparkle' | 'holo';

export interface CuratedStickerDef {
  id: string;
  theme: ThemeId;
  label: string;
  fillHex: string;
  accentHex?: string;
  pathData: string;
}

export interface StickerAsset {
  id: string;
  createdAt: number;
  trayVisible: boolean;
  width: number;
  height: number;
  finish: StickerFinish;
  rgbaBytes: ArrayBuffer;
}

export interface StickerInstance {
  instanceId: string;
  assetId: string;
  cx: number;
  cy: number;
  scale: number;
  rotationRad: number;
  finish: StickerFinish;
}

export interface PlaceStickerCommand {
  kind: 'place_sticker';
  id: number;
  instance: StickerInstance;
}

export interface TransformStickerCommand {
  kind: 'transform_sticker';
  id: number;
  instanceId: string;
  cx: number;
  cy: number;
  scale: number;
  rotationRad: number;
}

export interface RemoveStickerCommand {
  kind: 'remove_sticker';
  id: number;
  instanceId: string;
}

export type PatternTilingMode = 'grid' | 'brick' | 'half_drop' | 'kaleidoscope';

export type StarterPatternMotif =
  | 'polka'
  | 'stars'
  | 'hearts'
  | 'stripes'
  | 'waves'
  | 'checkers'
  | 'diamonds'
  | 'confetti'
  | 'florals'
  | 'fish'
  | 'planets'
  | 'leaves';

export interface StarterPatternDef {
  id: string;
  label: string;
  tiling: PatternTilingMode;
  bgHex: string;
  accentHex: string;
  motif: StarterPatternMotif;
}

export interface PatternAsset {
  id: string;
  createdAt: number;
  trayVisible: boolean;
  width: number;
  height: number;
  tiling: PatternTilingMode;
  rgbaBytes: ArrayBuffer;
}

export interface PatternFillCommand {
  kind: 'pattern_fill';
  id: number;
  layerIndex: number;
  patternId: string;
  x: number;
  y: number;
  stayInsideLines?: boolean;
}

export interface SetPaperCommand {
  kind: 'set_paper';
  id: number;
  paperId: PaperId;
}

export interface SetLayerStyleCommand {
  kind: 'set_layer_style';
  id: number;
  layerIndex: number;
  opacity?: number;
  blendMode?: LayerBlendMode;
  visible?: boolean;
}

export interface ReorderLayerCommand {
  kind: 'reorder_layer';
  id: number;
  fromIndex: number;
  toIndex: number;
}

export interface RemapArtboardCommand {
  kind: 'remap_artboard';
  id: number;
  width: number;
  height: number;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dx: number;
  dy: number;
  drawW: number;
  drawH: number;
  scale: number;
}

export type StudioCommand =
  | StrokeCommand
  | FillCommand
  | ShapeCommand
  | StampCutoutCommand
  | PlaceStickerCommand
  | TransformStickerCommand
  | RemoveStickerCommand
  | PatternFillCommand
  | SetColoringCommand
  | ClearLayerCommand
  | SetPaperCommand
  | SetLayerStyleCommand
  | ReorderLayerCommand
  | RemapArtboardCommand;

export interface RleLayerCheckpoint {
  commandCursor: number;
  layerIndex: number;
  width: number;
  height: number;
  rleBytes: Uint8Array;
  extraLayers?: Array<{ layerIndex: number; rleBytes: Uint8Array }>;
}

export interface SwatchDef {
  id: string;
  hex: string;
  label: string;
  shapeHint: 'circle' | 'triangle' | 'square' | 'diamond' | 'star' | 'hex';
  tab: 'play' | 'pastel' | 'nature';
}

export interface StudioPreferences {
  schemaVersion: 1;
  tier: StudioTier;
  tierLocked: boolean;
  themePreference: ThemePreference;
  leftHanded: boolean;
  sfxEnabled: boolean;
  hapticsEnabled: boolean;
  highContrast: boolean;
  reducedMotion: boolean;
  colorShapeHelpers: boolean;
  stayInsideLines: boolean;
  activePaper: PaperId;
  activeTool: BrushToolId;
  rainbowSubMode: RainbowSubMode;
  activeColor: string;
  brushSizePx: number;
  brushOpacity: number;
  brushEdge: BrushEdgeMode;
  toolOpacities?: Partial<Record<BrushToolId, number>>;
  toolEdges?: Partial<Record<BrushToolId, BrushEdgeMode>>;
  savedSwatches: string[];
  activeDrawArtworkId?: string;
  activeColorArtworkId?: string;
  lastActiveArtworkId?: string;
  lastActiveWidth?: number;
  lastActiveHeight?: number;
  lastActiveColoringSheetId?: string;
}

export interface BackupSerializedArtwork
  extends Omit<StoredArtworkMeta, 'thumbnailBytes' | 'compositeBytes'> {
  thumbnailB64: string;
  compositeB64: string;
}

export interface BackupSerializedSticker extends Omit<StickerAsset, 'rgbaBytes'> {
  rgbaB64: string;
}

export interface BackupSerializedPattern extends Omit<PatternAsset, 'rgbaBytes'> {
  rgbaB64: string;
}

export interface BackupPayloadV1 {
  schemaVersion: 1;
  exportedAt: number;
  crc32: string;
  preferences: StudioPreferences;
  artworks: BackupSerializedArtwork[];
  replays: StoredArtworkReplay[];
  stickers: BackupSerializedSticker[];
  patterns: BackupSerializedPattern[];
}

export interface BackupRestoreResult {
  ok: boolean;
  error?: string;
  artworks: number;
  stickers: number;
  patterns: number;
}

export interface LayerMetaSnapshot {
  visible: boolean;
  opacity: number;
  blendMode: LayerBlendMode;
}

export interface TileCoord {
  layer: number;
  tx: number;
  ty: number;
}

export interface StoredTileRecord {
  artworkId: string;
  layer: number;
  tx: number;
  ty: number;
  w: number;
  h: number;
  codec: 1 | 2;
  bytes: ArrayBuffer;
}

export interface CompiledColoringCacheRow {
  pageKey: string;
  width: number;
  height: number;
  alphaRleBytes: ArrayBuffer;
  regionIsU16: boolean;
  regionIdsRleBytes: ArrayBuffer;
  regions: RegionBounds[];
  placement?: ColoringPlacementLayout;
  lastUsedAt?: number;
}

export interface ColoringPlacementLayout {
  orientation: 'portrait' | 'landscape';
  dx: number;
  dy: number;
  drawW: number;
  drawH: number;
  framing?: 'adaptive' | 'legacy';
  sourceWidth?: number;
  sourceHeight?: number;
}

export interface StoredArtworkMeta {
  id: string;
  createdAt: number;
  updatedAt: number;
  width: number;
  height: number;
  layerCount: number;
  paperId: PaperId;
  coloringSheetId?: string;
  coloringLayout?: ColoringPlacementLayout;
  initialWidth?: number;
  initialHeight?: number;
  initialPaperId?: PaperId;
  initialColoringSheetId?: string | null;
  initialColoringLayout?: ColoringPlacementLayout;
  deletedAt?: number;
  referencedAssetIds: string[];
  thumbnailBytes: ArrayBuffer;
  compositeBytes: ArrayBuffer;
  activeLayerIndex?: number;
  layers?: LayerMetaSnapshot[];
  lineArtVisible?: boolean;
  stickers?: StickerInstance[];
  commandCursor?: number;
  hasReplayableMarks?: boolean;
  replayVersion?: number;
  revision?: number;
  thumbnailRevision?: number;
}

export interface StoredArtworkReplay {
  artworkId: string;
  seed: number;
  commands: StudioCommand[];
}

export interface StudioDebugApi {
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
  getDimensions: () => { width: number; height: number };
  getSheetClientRect?: () => { left: number; top: number; width: number; height: number };
  getZoom?: () => number;
  getActiveArtworkId?: () => string;
  setOrientation: (orientation: 'portrait' | 'landscape') => void;
  setSeed: (seed: number) => void;
  getCanvasPixelHash: () => string;
  readCanvasPixel: (x: number, y: number) => [number, number, number, number];
  getUndoDepth: () => number;
  getRedoDepth: () => number;
  getBackingStoreBytes: () => number;
  getWetTileCount: () => number;
  getActiveStrokeCount: () => number;
  getActiveRippleCount: () => number;
  getStoredCommandCount: () => Promise<number>;
  triggerUndo: () => void;
  triggerRedo: () => void;
  clearCanvasConfirmed: () => void;
  loadColoringPage: (pageId: string | null) => Promise<void>;
  getActiveColoringPageId?: () => string | null;
  rollSurprisePage?: (theme?: string) => Promise<string>;
  setStayInsideLines: (enabled: boolean) => void;
  getColoringRegionAt: (x: number, y: number) => number;
  placeShape: (kind: ShapeKind, cx: number, cy: number, rx: number, ry: number) => void;
  getSymmetryMode: () => SymmetryMode;
  getSymmetryGuideOpacity?: () => number;
  setSymmetryMode: (mode: SymmetryMode) => void;
  stampFoldCutout: (foldMode: FoldMode, paperColor: string, cuts: FoldCutOp[]) => void;
  getStickerCount: () => number;
  placeStickerAsset: (assetId: string, cx?: number, cy?: number, finish?: StickerFinish) => void;
  getActivePatternId: () => string | null;
  setActivePatternId: (patternId: string | null) => void;
  fillWithPattern: (patternId: string, x: number, y: number) => void;
  openParentGate: () => void;
  closeModals: () => void;
  getActiveLayerIndex: () => number;
  getLayerCount: () => number;
  setActiveLayer: (index: number) => void;
  toggleLayerVisibility: (index: number) => void;
  reorderLayer: (fromIndex: number, toIndex: number) => void;
  convertDrawingToColoringPage: () => Promise<number>;
  getActiveColor: () => string;
  getBrushOpacity: () => number;
  setBrushOpacity: (opacity: number) => void;
  getGalleryCount: () => Promise<number>;
  openGallery: () => Promise<void>;
  openTierSwitcher: () => void;
  playMovieReplay: (speed?: 1 | 2 | 4) => Promise<void>;
  exportBackupJson: () => Promise<string>;
  importBackupJson: (json: string) => Promise<{ ok: boolean; artworks: number }>;
}

declare global {
  interface Window {
    __STUDIO_DEBUG__?: StudioDebugApi;
  }
}
