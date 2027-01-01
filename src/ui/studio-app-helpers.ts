import { getStarterPatternById } from '../content/starter-patterns';
import type { BrushToolId, StudioPreferences } from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import type { ReplayPlayer } from '../render/replay-player';
import { savePreferences } from '../storage/prefs-store';
import {
  findActiveDeskPopoverTrigger,
  findStickerDrawerTrigger,
  focusFirstInContainer,
  focusNoScroll,
  hasOtherOpenDialog,
  rememberDialogReturnFocus,
  resolveVisibleReturnTrigger,
} from './a11y-focus-helpers';
import type { ArtworkSessionManager } from './artwork-session';
import {
  CORE_TABLET_TOOLS,
  closeDeskPopovers,
  isCompactTabletViewport,
  isPhoneViewport,
  isPortraitPhoneViewport,
  syncDeskPopoverTriggers,
} from './desk-toolbar';
import { byId } from './dom-svg-helpers';
import { DEFAULT_PATTERN_SWATCH_ID, type PatternPickerPopover } from './pattern-picker-popover';
import { showInfoToast } from './studio-toast';
import { resolveFreshSheetTool } from './studio-viewport-sync';

/** Classifies the active viewport into one of the four responsive layout classes. */
export function resolveViewportClass(): 'phone-portrait' | 'phone-landscape' | 'compact' | 'tablet' {
  if (isPhoneViewport()) return isPortraitPhoneViewport() ? 'phone-portrait' : 'phone-landscape';
  return isCompactTabletViewport() ? 'compact' : 'tablet';
}

/** Opens a desk popover, closing sibling panels and moving keyboard focus into it. */
export function openDeskPopoverOp(
  id: string,
  h: { closeDesktopMix: () => boolean; closeStickerDrawer: () => void; onShown: (id: string) => void }
): void {
  if (id !== 'color-tray-popover') h.closeDesktopMix();
  h.closeStickerDrawer();
  closeDeskPopovers(id);
  const el = byId(id);
  const wasHidden = el?.hidden ?? true;
  if (el) el.hidden = false;
  h.onShown(id);
  syncDeskPopoverTriggers();
  if (el && wasHidden) focusFirstInContainer(el);
}

/** Toggles a desk popover and moves keyboard focus into it when transitioning open. */
export function toggleDeskPopoverOp(
  id: string,
  h: { closePopovers: () => boolean; onShown: (id: string) => void }
): void {
  const el = byId(id);
  if (!el) return;
  const wasHidden = el.hidden;
  h.closePopovers();
  const keepTray = (id === 'color-tray-popover' || id === 'desk-menu-popover') && !isPhoneViewport();
  el.hidden = keepTray ? false : !wasHidden;
  if (!el.hidden) h.onShown(id);
  syncDeskPopoverTriggers();
  if (!el.hidden && wasHidden && !keepTray) focusFirstInContainer(el);
}

/** Handles global Escape dismissal with focus restoration only when an overlay actually closed. */
export function handleStudioEscapeOp(
  stickerStudio: { isOpen: () => boolean; close: () => void },
  closePopovers: () => boolean
): void {
  if (stickerStudio.isOpen()) {
    stickerStudio.close();
    focusNoScroll(findStickerDrawerTrigger());
    return;
  }
  const trigger = findActiveDeskPopoverTrigger();
  if (closePopovers() && trigger) focusNoScroll(trigger);
}

/** Syncs cross-tab `localStorage` preferences without echoing writes back to storage. */
export function applyCrossTabPreferencesOp(opts: {
  prefs: StudioPreferences;
  synced: StudioPreferences;
  applyBodyPrefs: () => void;
  syncTierFromStorage: (tier: StudioPreferences['tier']) => void;
  syncTierUi: () => void;
  closeTierDialogIfLocked: () => void;
  syncParentGate: () => void;
  syncMuteUi: () => void;
  onChromeChanged: () => void;
}): void {
  const { prefs, synced } = opts;
  const chromeChanged =
    prefs.themePreference !== synced.themePreference ||
    prefs.highContrast !== synced.highContrast ||
    prefs.leftHanded !== synced.leftHanded;
  const tierChanged = prefs.tier !== synced.tier;
  prefs.themePreference = synced.themePreference;
  prefs.highContrast = synced.highContrast;
  prefs.reducedMotion = synced.reducedMotion;
  prefs.colorShapeHelpers = synced.colorShapeHelpers;
  prefs.leftHanded = synced.leftHanded;
  prefs.sfxEnabled = synced.sfxEnabled;
  prefs.hapticsEnabled = synced.hapticsEnabled;
  prefs.tierLocked = synced.tierLocked;
  if (prefs.tierLocked) opts.closeTierDialogIfLocked();
  if (tierChanged) {
    opts.syncTierFromStorage(synced.tier);
  } else {
    opts.applyBodyPrefs();
    opts.syncTierUi();
    opts.syncMuteUi();
    opts.syncParentGate();
    if (chromeChanged) opts.onChromeChanged();
  }
}

/** Opens Movie Replay with post-await stroke/dialog guards and friendly empty-replay feedback. */
export async function openStudioReplayOp(opts: {
  artworkId: string | null;
  activeArtworkId: string;
  speed: 1 | 2 | 4;
  shell: HTMLElement;
  stack: CanvasStack;
  session: ArtworkSessionManager;
  replayPlayer: ReplayPlayer;
  flushIfDirty: () => Promise<void>;
  closePopovers?: () => void;
  closeStickerDrawer?: () => void;
}): Promise<void> {
  const returnTrigger = resolveVisibleReturnTrigger(null, ['btn-top-replay', 'btn-desk-menu']);
  await opts.flushIfDirty().catch(() => undefined);
  if (opts.shell.dataset.strokeActive === 'true' || hasOtherOpenDialog()) return;
  opts.stack.releaseTransientCaches();
  const payload = opts.artworkId
    ? await opts.session.loadReplayPayload(opts.artworkId).catch(() => null)
    : await opts.session
        .buildReplayForOpen(
          opts.activeArtworkId,
          opts.stack.history.getActiveCommands(),
          opts.stack.isRestoredFromTileBundle()
        )
        .catch(() => null);
  if (opts.shell.dataset.strokeActive === 'true' || hasOtherOpenDialog()) return;
  if (!payload) {
    showInfoToast(opts.shell, 'Draw something first to watch a movie!');
    return;
  }
  opts.closePopovers?.();
  opts.closeStickerDrawer?.();
  rememberDialogReturnFocus('replay-dialog', returnTrigger);
  opts.stack.hibernateL1ForReplay?.();
  try {
    await opts.replayPlayer.open(payload.replay, payload.meta, { speed: opts.speed, autoPlay: true });
  } catch {
    opts.stack.wakeL1FromReplay?.();
    showInfoToast(opts.shell, 'Could not open Movie Replay.');
  }
}

const COMPACT_DOCK_NON_BRUSH_TOOLS = new Set<BrushToolId>(['bucket', 'eraser']);

/**
 * Resolves the brush tool that `#btn-active-brush` should immediately activate on tap
 * so kids switch out of Eraser, Fill, or core rail tools with zero confirmation clicks.
 */
export function getDefaultActiveBrushForPicker(
  activeTool: BrushToolId,
  _previousDrawingTool: BrushToolId,
  opts?: {
    phone?: boolean;
    compactTablet?: boolean;
    compactBrush?: BrushToolId;
    extraBrush?: BrushToolId;
  }
): BrushToolId {
  const phone = opts?.phone ?? (typeof window !== 'undefined' ? isPhoneViewport() : false);
  const compactTablet =
    opts?.compactTablet ?? (typeof window !== 'undefined' ? isCompactTabletViewport() : false);
  if (compactTablet) {
    return COMPACT_DOCK_NON_BRUSH_TOOLS.has(activeTool) ? (opts?.compactBrush ?? 'crayon') : activeTool;
  }
  if (phone) return activeTool;
  return CORE_TABLET_TOOLS.has(activeTool) ? (opts?.extraBrush ?? 'chalk') : activeTool;
}

/** Switches to the rainbow swirl mode and clears any active pattern brush/fill. */
export function activateRainbowSwirlOp(
  stack: CanvasStack,
  prefs: StudioPreferences,
  syncToolUi: () => void
): void {
  if (stack.getActivePatternId() !== null) {
    stack.setActivePattern(null);
  }
  prefs.activeTool = 'rainbow_glitter';
  prefs.rainbowSubMode = 'rainbow';
  savePreferences(prefs);
  syncToolUi();
}

/** Returns true when changing tools should clear `stack.activePatternId` back to solid mode. */
export function shouldClearActivePatternOnToolChange(prevTool: BrushToolId, nextTool: BrushToolId): boolean {
  return nextTool !== 'pattern_brush' && !(prevTool === 'bucket' && nextTool === 'bucket');
}

/** Disarms Shapes, clears stale Pattern Fill, and reverts non-marking tools on sheet switches. */
export function prepareFreshSheetToolStateOp(opts: {
  prefs: StudioPreferences;
  stack: CanvasStack;
  previousDrawingTool: BrushToolId;
  disarmShapes: () => void;
  syncToolUi: () => void;
  renderSwatches: () => void;
}): void {
  opts.disarmShapes();
  const next = resolveFreshSheetTool(opts.prefs.tier, opts.prefs.activeTool, opts.previousDrawingTool);
  const toolChanged = next !== opts.prefs.activeTool;
  const clearedPattern = next !== 'pattern_brush' && opts.stack.getActivePatternId() !== null;
  if (clearedPattern) {
    opts.stack.setActivePattern(null);
  }
  if (toolChanged) {
    opts.prefs.activeTool = next;
    savePreferences(opts.prefs);
  }
  if (toolChanged || clearedPattern) {
    opts.syncToolUi();
    opts.renderSwatches();
  }
}

export function ensurePatternBrushArmedOp(
  prefs: StudioPreferences,
  stack: CanvasStack,
  patternPicker: PatternPickerPopover,
  session: ArtworkSessionManager
): void {
  if (prefs.tier === 'play' || prefs.activeTool !== 'pattern_brush' || stack.getActivePatternId() !== null) {
    return;
  }
  const fallbackId = patternPicker.getLastUsedPatternId();
  const customAsset = session.getVisibleCustomPatterns().find((p) => p.id === fallbackId);
  if (!customAsset && !getStarterPatternById(fallbackId)) {
    patternPicker.resetLastUsedPatternId?.(DEFAULT_PATTERN_SWATCH_ID);
    stack.setActivePattern(DEFAULT_PATTERN_SWATCH_ID, undefined);
    return;
  }
  stack.setActivePattern(fallbackId, customAsset);
}
