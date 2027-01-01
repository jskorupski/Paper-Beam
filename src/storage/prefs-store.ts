import {
  BRUSH_SPECS,
  EDGE_SOFTNESS_TOOLS,
  MAX_STUDIO_BRUSH_SIZE_PX,
  MIN_STUDIO_BRUSH_SIZE_PX,
  OPACITY_HIDDEN_TOOLS,
  SIZE_PEBBLE_PX,
} from '../core/brush-math';
import { PREFS_STORAGE_KEY } from '../core/constants';
import type { BrushEdgeMode, BrushToolId, StudioPreferences, StudioTier } from '../core/types';
import {
  EXPANDED_ARTBOARD_MAX_PIXELS,
  MAX_ARTBOARD_DIM,
  MIN_ARTBOARD_DIM,
} from '../core/viewport-canvas-math';

/** Returns baseline child-safe preferences, inheriting OS `prefers-reduced-motion`. */
export function createDefaultPreferences(): StudioPreferences {
  const prefersReduced =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  return {
    schemaVersion: 1,
    tier: 'play',
    tierLocked: false,
    themePreference: 'system',
    leftHanded: false,
    sfxEnabled: true,
    hapticsEnabled: true,
    highContrast: false,
    reducedMotion: prefersReduced,
    colorShapeHelpers: false,
    stayInsideLines: true,
    activePaper: 'warm_ivory',
    activeTool: 'crayon',
    rainbowSubMode: 'rainbow',
    activeColor: '#EE3233',
    brushSizePx: 26,
    brushOpacity: 1,
    brushEdge: 'sharp',
    toolOpacities: {},
    toolEdges: {},
    savedSwatches: ['#EE3233', '#FF7A1A', '#FCD116', '#00A86B', '#00AEEF', '#7B4BB7'],
  };
}

/** Downgrades Studio/Create-only brushes cleanly to `'crayon'` for the given tier. */
export function resolveToolForTier(tier: StudioTier, tool: BrushToolId): BrushToolId {
  if (
    tier === 'play' &&
    (tool === 'eyedropper' || tool === 'pattern_brush' || tool === 'fineliner' || tool === 'smudge')
  ) {
    return 'crayon';
  }
  if (tier === 'create' && (tool === 'fineliner' || tool === 'smudge')) return 'crayon';
  return tool;
}

function clampPersistedSizeForTier(tier: StudioTier, sizePx: number): number {
  return tier === 'play'
    ? Math.min(sizePx, SIZE_PEBBLE_PX.l)
    : tier === 'create'
      ? Math.min(sizePx, SIZE_PEBBLE_PX.xl)
      : sizePx;
}

/** Validates untrusted JSON/storage preferences field-by-field while preserving valid settings. */
export function sanitizePreferences(raw: unknown): StudioPreferences {
  const defaults = createDefaultPreferences();
  if (!raw || typeof raw !== 'object') return defaults;
  const obj = raw as Record<string, unknown>;
  const tier = obj.tier === 'create' || obj.tier === 'studio' ? obj.tier : 'play';
  const paper =
    obj.activePaper === 'cold_press' ||
    obj.activePaper === 'kraft_tan' ||
    obj.activePaper === 'starry_midnight'
      ? obj.activePaper
      : 'warm_ivory';
  const sub = obj.rainbowSubMode === 'glitter' ? 'glitter' : 'rainbow';
  const themePreference =
    obj.themePreference === 'light' || obj.themePreference === 'dark' ? obj.themePreference : 'system';

  const rawLastW = typeof obj.lastActiveWidth === 'number' ? Math.round(obj.lastActiveWidth) : 0;
  const rawLastH = typeof obj.lastActiveHeight === 'number' ? Math.round(obj.lastActiveHeight) : 0;
  const lastDimsValid =
    rawLastW >= MIN_ARTBOARD_DIM &&
    rawLastW <= MAX_ARTBOARD_DIM &&
    rawLastH >= MIN_ARTBOARD_DIM &&
    rawLastH <= MAX_ARTBOARD_DIM &&
    rawLastW * rawLastH <= EXPANDED_ARTBOARD_MAX_PIXELS &&
    rawLastW / rawLastH >= 0.34 &&
    rawLastW / rawLastH <= 3.3;

  const rawTool =
    typeof obj.activeTool === 'string' && Object.hasOwn(BRUSH_SPECS, obj.activeTool)
      ? (obj.activeTool as BrushToolId)
      : 'crayon';
  const activeTool = resolveToolForTier(tier, rawTool);
  const legacyOpacity =
    typeof obj.brushOpacity === 'number' && obj.brushOpacity >= 0.1 && obj.brushOpacity <= 1
      ? obj.brushOpacity
      : 1;
  const legacyEdge: BrushEdgeMode = obj.brushEdge === 'soft' ? 'soft' : 'sharp';

  const toolOpacities: Partial<Record<BrushToolId, number>> = {};
  if (obj.toolOpacities && typeof obj.toolOpacities === 'object') {
    for (const [k, v] of Object.entries(obj.toolOpacities as Record<string, unknown>)) {
      if (
        Object.hasOwn(BRUSH_SPECS, k) &&
        !OPACITY_HIDDEN_TOOLS.has(k as BrushToolId) &&
        typeof v === 'number' &&
        Number.isFinite(v) &&
        v >= 0.1 &&
        v <= 1
      ) {
        toolOpacities[k as BrushToolId] = v;
      }
    }
  } else if (legacyOpacity < 1 && !OPACITY_HIDDEN_TOOLS.has(activeTool)) {
    toolOpacities[activeTool] = legacyOpacity;
  }

  const toolEdges: Partial<Record<BrushToolId, BrushEdgeMode>> = {};
  if (obj.toolEdges && typeof obj.toolEdges === 'object') {
    for (const [k, v] of Object.entries(obj.toolEdges as Record<string, unknown>)) {
      if (EDGE_SOFTNESS_TOOLS.has(k as BrushToolId) && (v === 'soft' || v === 'sharp')) {
        toolEdges[k as BrushToolId] = v;
      }
    }
  } else if (legacyEdge === 'soft' && EDGE_SOFTNESS_TOOLS.has(activeTool)) {
    toolEdges[activeTool] = 'soft';
  }

  return {
    schemaVersion: 1,
    tier,
    tierLocked: Boolean(obj.tierLocked),
    themePreference,
    leftHanded: Boolean(obj.leftHanded),
    sfxEnabled: typeof obj.sfxEnabled === 'boolean' ? obj.sfxEnabled : defaults.sfxEnabled,
    hapticsEnabled: typeof obj.hapticsEnabled === 'boolean' ? obj.hapticsEnabled : defaults.hapticsEnabled,
    highContrast: Boolean(obj.highContrast),
    reducedMotion: typeof obj.reducedMotion === 'boolean' ? obj.reducedMotion : defaults.reducedMotion,
    colorShapeHelpers: Boolean(obj.colorShapeHelpers),
    stayInsideLines: typeof obj.stayInsideLines === 'boolean' ? obj.stayInsideLines : true,
    activePaper: paper,
    activeTool,
    rainbowSubMode: sub,
    activeColor:
      typeof obj.activeColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(obj.activeColor)
        ? obj.activeColor
        : '#EE3233',
    brushSizePx: clampPersistedSizeForTier(
      tier,
      typeof obj.brushSizePx === 'number' &&
        obj.brushSizePx >= MIN_STUDIO_BRUSH_SIZE_PX &&
        obj.brushSizePx <= MAX_STUDIO_BRUSH_SIZE_PX
        ? obj.brushSizePx
        : 26
    ),
    brushOpacity: legacyOpacity,
    brushEdge: legacyEdge,
    toolOpacities,
    toolEdges,
    savedSwatches: Array.isArray(obj.savedSwatches)
      ? obj.savedSwatches
          .filter((c): c is string => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c))
          .slice(0, 6)
      : defaults.savedSwatches,
    activeDrawArtworkId:
      typeof obj.activeDrawArtworkId === 'string' && obj.activeDrawArtworkId.length > 0
        ? obj.activeDrawArtworkId
        : undefined,
    activeColorArtworkId:
      typeof obj.activeColorArtworkId === 'string' && obj.activeColorArtworkId.length > 0
        ? obj.activeColorArtworkId
        : undefined,
    lastActiveArtworkId:
      typeof obj.lastActiveArtworkId === 'string' && obj.lastActiveArtworkId.length > 0
        ? obj.lastActiveArtworkId
        : undefined,
    lastActiveWidth: lastDimsValid ? rawLastW : undefined,
    lastActiveHeight: lastDimsValid ? rawLastH : undefined,
    lastActiveColoringSheetId:
      typeof obj.lastActiveColoringSheetId === 'string' && obj.lastActiveColoringSheetId.length > 0
        ? obj.lastActiveColoringSheetId
        : undefined,
  };
}

/** Loads persisted preferences from `localStorage` with safe fallback to defaults. */
export function loadPreferences(): StudioPreferences {
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return createDefaultPreferences();
    return sanitizePreferences(JSON.parse(raw));
  } catch {
    return createDefaultPreferences();
  }
}

/** Writes preferences immediately to `localStorage`, cancelling any queued debounced write. */
export function savePreferences(prefs: StudioPreferences): void {
  if (prefsDebounceTimer !== 0) {
    window.clearTimeout(prefsDebounceTimer);
    prefsDebounceTimer = 0;
  }
  pendingPrefs = null;
  try {
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore Private Browsing quota errors
  }
}

let pendingPrefs: StudioPreferences | null = null;
let prefsDebounceTimer = 0;
let prefsFlushListenerBound = false;

/** Flushes any queued debounced preference write synchronously (called on hide/unload). */
export function flushPendingPreferences(): void {
  if (prefsDebounceTimer !== 0) {
    window.clearTimeout(prefsDebounceTimer);
    prefsDebounceTimer = 0;
  }
  if (!pendingPrefs) return;
  const toSave = pendingPrefs;
  pendingPrefs = null;
  savePreferences(toSave);
}

/** Debounces slider/tool preference writes (`delayMs`) and registers background flush hooks. */
export function savePreferencesDebounced(prefs: StudioPreferences, delayMs = 250): void {
  if (typeof window === 'undefined') return;
  if (!prefsFlushListenerBound) {
    prefsFlushListenerBound = true;
    window.addEventListener('pagehide', flushPendingPreferences, { passive: true });
    if (typeof document !== 'undefined') {
      document.addEventListener(
        'visibilitychange',
        () => {
          if (document.visibilityState === 'hidden') flushPendingPreferences();
        },
        { passive: true }
      );
    }
  }
  pendingPrefs = prefs;
  if (prefsDebounceTimer !== 0) {
    window.clearTimeout(prefsDebounceTimer);
  }
  prefsDebounceTimer = window.setTimeout(() => {
    prefsDebounceTimer = 0;
    flushPendingPreferences();
  }, delayMs);
}
