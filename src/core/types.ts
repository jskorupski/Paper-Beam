export type StudioTier = 'play' | 'create' | 'studio';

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
  | 'spiral';

export interface QuantizedPoint {
  /** Quantized to 0.25px logical fixed-point */
  x: number;
  y: number;
  /** Pressure 0..1 */
  p: number;
  /** Tilt magnitude 0..1 */
  t: number;
  /** Tilt azimuth in radians */
  a: number;
  /** Elapsed simulation ms from stroke start */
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
  symmetry: SymmetryMode;
  symmetryCenter?: { x: number; y: number };
  lockedRegionId?: number;
  slotIndex: number;
  seed: number;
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
  seed: number;
}

export interface ClearLayerCommand {
  kind: 'clear_layer';
  id: number;
  layerIndex: number;
}

export interface SetPaperCommand {
  kind: 'set_paper';
  id: number;
  paperId: PaperId;
}

export type StudioCommand = StrokeCommand | FillCommand | ClearLayerCommand | SetPaperCommand;

export interface RleLayerCheckpoint {
  commandCursor: number;
  layerIndex: number;
  width: number;
  height: number;
  rleBytes: Uint8Array;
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
  leftHanded: boolean;
  sfxEnabled: boolean;
  hapticsEnabled: boolean;
  highContrast: boolean;
  reducedMotion: boolean;
  colorShapeHelpers: boolean;
  activePaper: PaperId;
  activeTool: BrushToolId;
  rainbowSubMode: RainbowSubMode;
  activeColor: string;
  brushSizePx: number;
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
  deletedAt?: number;
  referencedAssetIds: string[];
  thumbnailBytes: ArrayBuffer;
  compositeBytes: ArrayBuffer;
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
  setSeed: (seed: number) => void;
  getCanvasPixelHash: () => string;
  readCanvasPixel: (x: number, y: number) => [number, number, number, number];
  getUndoDepth: () => number;
  getRedoDepth: () => number;
  getBackingStoreBytes: () => number;
  getWetTileCount: () => number;
  getActiveStrokeCount: () => number;
  getStoredCommandCount: () => Promise<number>;
  triggerUndo: () => void;
  triggerRedo: () => void;
  clearCanvasConfirmed: () => void;
  openParentGate: () => void;
  closeModals: () => void;
}

declare global {
  interface Window {
    __STUDIO_DEBUG__?: StudioDebugApi;
  }
}
