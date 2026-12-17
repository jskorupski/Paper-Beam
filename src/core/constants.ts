/**
 * Single Source-of-Truth Constants (`src/core/constants.ts`)
 * Every module across core, render, input, storage, UI, and tests imports these locked limits.
 */

export const APP_ID = 'paperbeam-creative-studio';
export const APP_NAME = 'PaperBeam';
export const PREFS_STORAGE_KEY = 'paperbeam.prefs.v1';
export const IDB_NAME = 'DrawingStudioDB';
export const IDB_VERSION = 3;

/** Canonical device-independent artboard resolutions */
export const ARTBOARD_LANDSCAPE = { width: 1600, height: 1200 } as const;
export const ARTBOARD_PORTRAIT = { width: 1200, height: 1600 } as const;
export const ARTBOARD_SQUARE = { width: 1200, height: 1200 } as const;

/** Sub-studio canonical dimensions */
export const PATTERN_TILE_SIZE = 256;
export const PATTERN_MAX_RADIUS = 102; // 0.4 * 256
export const FOLD_WEDGE_SIZE = 768;
export const FOLD_MIN_AREA_RATIO = 0.12;
export const STICKER_WORK_SIZE = 512;
export const STICKER_MAX_OUTPUT_SIZE = 384;
export const STICKER_BORDER_PX = 14;
export const STICKER_CLOSE_PX = 14;
export const STICKER_MARGIN_PX = 64;
export const STICKER_MAX_UPSCALE = 2.0;
export const STICKER_MIN_OPAQUE_PIXELS = 24;

/** Layer & Canvas Memory caps (`CANVAS-MEM-01`) */
export const MAX_PAINT_LAYERS_BY_TIER = {
  play: 1,
  create: 2,
  studio: 3,
} as const;
export const MAX_BACKING_STORE_BYTES = 96 * 1024 * 1024; // 96 MB incl. 2x display double-buffering
export const WET_TILE_SIZE = 128;
export const WET_TILE_POOL_CAP = 192; // 192 * 128*128*4 = 12.58 MB

/** Undo / Redo & Replay checkpoints */
export const UNDO_DEPTH_BY_TIER = {
  play: 25,
  create: 40,
  studio: 40,
} as const;
export const UNDO_MAX_BYTES = 24 * 1024 * 1024;
export const UNDO_CHECKPOINT_STRIDE = 10;
export const MAX_CHECKPOINTS = 6;
export const REPLAY_MAX_OPS = 4000;
export const REPLAY_BAKE_COUNT = 2000;
export const CURRENT_REPLAY_VERSION = 2;

export function isReplayVersionSupported(version?: number): boolean {
  return typeof version === 'number' && version >= CURRENT_REPLAY_VERSION;
}

/** Smart Coloring parameters */
export const COLORING_BARRIER_ALPHA = 96;
export const COLORING_SPIRAL_SNAP_PX = 8;
export const COLORING_WALL_DILATE_PX = 2;
export const COLORING_CACHE_MAX_ENTRIES = 24;
export const FREEHAND_GAP_CLOSE_ALPHA = 48;

/** Cross-Platform Child Ergonomics & Pointer Thresholds (`CHILD-ERGONOMICS-01`, `BEZEL-GUARD-01`) */
export const HITBOX_MIN_TABLET_PX = 56;
export const HITBOX_MIN_PHONE_PX = 44;
export const HITBOX_GAP_TABLET_PX = 12;
export const HITBOX_GAP_PHONE_PX = 6;
export const BEZEL_GUARD_PX = 20;
export const BEZEL_GUARD_PHONE_PX = 10;
export const BEZEL_GUARD_SE_PX = 8;
export const SAFARI_EDGE_GUARD_PX = 28;

export const PALM_MAJOR_AXIS_PX = 108;
export const PALM_AREA_PX2 = 9000;
export const PEN_PALM_COOLDOWN_MS = 400;
export const CANDIDATE_BUFFER_MS = 32;
export const CANDIDATE_MOVE_THRESHOLD_PX = 6;
export const MAX_SIMULTANEOUS_STROKES = 5;

/** Hold-Gate Timings */
export const TIER_SWITCH_HOLD_MS = 800;
export const GALLERY_DELETE_HOLD_MS = 1500;
export const GALLERY_DELETE_UNDO_MS = 5000;
export const PARENT_GATE_HOLD_MS = 2000;

/** Audio Guardrails (`AUDIO-HAPTICS-01`) */
export const AUDIO_LIMITER_DBFS = -6;
export const AUDIO_FOLEY_CHANNELS = 2;
export const AUDIO_CHIME_POLYPHONY = 6;
export const BUTTON_TAP_AUDIO_COOLDOWN_MS = 45;

/** Kid-Spam & Interactive Resource Caps */
export const MAX_STICKERS_PER_SHEET = 40;
export const MAX_TRAY_CUSTOM_STICKERS = 32;
export const MAX_TRAY_CUSTOM_PATTERNS = 24;
export const MAX_FOLD_CUT_OPS = 24;
export const MAX_ACTIVE_RIPPLES = 4;
export const BUCKET_FILL_COOLDOWN_MS = 120;
export const OUTLINE_EXTRACT_COOLDOWN_MS = 600;
