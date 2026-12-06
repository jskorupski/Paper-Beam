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
  getBackingStoreBytes: () => number;
  openParentGate: () => void;
  closeModals: () => void;
}

declare global {
  interface Window {
    __STUDIO_DEBUG__?: StudioDebugApi;
  }
}
