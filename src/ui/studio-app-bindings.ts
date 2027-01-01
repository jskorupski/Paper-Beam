import type { HapticsController } from '../audio/haptics';
import type { SoundEngine } from '../audio/sound-engine';
import { getStarterPatternById } from '../content/starter-patterns';
import { SIZE_HIDDEN_TOOLS, SIZE_PEBBLE_PX } from '../core/brush-math';
import type { BrushToolId, StudioCommand, StudioMode, StudioPreferences } from '../core/types';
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
import type { ColoringPickerModal } from './coloring-picker';
import type { DeskToolbarActions, PaletteTabId } from './desk-toolbar';
import {
  closeDeskPopovers,
  getPickerRememberedBrushes,
  isCompactTabletViewport,
  isPhoneViewport,
  isPortraitPhoneViewport,
  syncDeskPopoverTriggers,
} from './desk-toolbar';
import type { FoldStudioModal } from './fold-studio-ui';
import type { GalleryView } from './gallery-view';
import type { PatternStudioModal } from './pattern-maker-ui';
import { DEFAULT_PATTERN_SWATCH_ID, type PatternPickerPopover } from './pattern-picker-popover';
import { getPwaInstallController } from './pwa-install-controller';
import type { StickerInteractionController } from './sticker-interaction';
import type { StickerStudioModal } from './sticker-maker-ui';
import { resolveFreshSheetTool, resolveToolForTier } from './studio-viewport-sync';
import type { SymmetryPopover } from './symmetry-popover';
import type { TierController } from './tier-controller';

export interface StudioAppActionHost {
  shell: HTMLElement;
  sound: SoundEngine;
  haptics: HapticsController;
  stack: CanvasStack;
  session: ArtworkSessionManager;
  coloringPicker: ColoringPickerModal;
  foldStudio: FoldStudioModal;
  stickerStudio: StickerStudioModal;
  patternStudio: PatternStudioModal;
  patternPicker: PatternPickerPopover;
  symmetryPopover: SymmetryPopover;
  tierController: TierController;
  galleryView: GalleryView;
  stickerInteraction: StickerInteractionController;
  getPrefs: () => StudioPreferences;
  getLastFillPan: () => { x: number; y: number };
  setLastFillPan: (pan: { x: number; y: number }) => void;
  onFitAllReset?: () => void;
  getCoverFillZoom?: () => number;
  getActiveArtworkId: () => string;
  getPreviousDrawingTool: () => BrushToolId;
  setPreviousDrawingTool: (tool: BrushToolId) => void;
  setMode: (mode: StudioMode) => void;
  setPaletteTab: (tab: PaletteTabId) => void;
  selectActiveColor: (hex: string) => void;
  syncPaletteTabsUi: () => void;
  renderSwatches: () => void;
  syncToolUi: () => void;
  syncColoringUi: () => void;
  syncUndoRedoUi: () => void;
  syncMuteUi: () => void;
  syncPopoverUi: () => void;
  openPopover: (id: string) => void;
  togglePopover: (id: string) => void;
  closePopovers: () => boolean;
  handleSelectColoringPage: (pageId: string | null) => Promise<void>;
  disarmShapes: () => void;
  armDefaultShape: () => boolean;
  ensureDefaultSymmetry: () => void;
  startFreshSheet: () => Promise<void>;
  convertDrawingToColoring: () => Promise<number>;
  openCurrentReplay: () => Promise<void>;
  flushIfDirty: () => Promise<void>;
  persistCommand: (cmd: StudioCommand | readonly StudioCommand[]) => Promise<void>;
  persistUndoRedo: () => Promise<void>;
  persistSceneMetaOnly: () => Promise<void>;
  hasSheetContent: () => boolean;
  clearAutoFillPending?: () => void;
}

let infoToastTimerId = 0;
let infoToastRafId = 0;

/** Pre-mounts the polite `#studio-info-toast` live region so AT observes the very first message. */
export function ensureInfoToast(shell: HTMLElement): HTMLElement {
  let toast = document.getElementById('studio-info-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'studio-info-toast';
    toast.className = 'studio-info-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.hidden = true;
    shell.appendChild(toast);
  }
  return toast;
}

export function showInfoToast(shell: HTMLElement, message: string): void {
  const existed = Boolean(document.getElementById('studio-info-toast'));
  const toast = ensureInfoToast(shell);
  if (infoToastRafId && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(infoToastRafId);
    infoToastRafId = 0;
  }
  toast.hidden = false;
  if (!existed && typeof requestAnimationFrame === 'function') {
    toast.textContent = '';
    infoToastRafId = requestAnimationFrame(() => {
      infoToastRafId = 0;
      toast.textContent = message;
    });
  } else {
    toast.textContent = message;
  }
  if (infoToastTimerId) window.clearTimeout(infoToastTimerId);
  infoToastTimerId = window.setTimeout(() => {
    toast.hidden = true;
  }, 3500);
}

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
  const el = document.getElementById(id);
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
  const el = document.getElementById(id);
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
const CORE_TABLET_TOOLS = new Set<BrushToolId>([
  'crayon',
  'marker',
  'watercolor',
  'rainbow_glitter',
  'bucket',
  'eraser',
]);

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

/**
 * Builds toolbar action handlers cleanly outside `StudioApp` (`ARCH-ERGONOMICS-01`).
 */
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

export function createStudioToolbarActions(h: StudioAppActionHost): DeskToolbarActions {
  let galleryOpening = false;
  let stickerOpening = false;
  let patternOpening = false;
  const tapFeedback = () => {
    h.sound.playButtonTap();
    h.haptics.trigger('tap');
  };
  const openAsyncDialog = (
    key: 'pattern' | 'gallery',
    dlgId: string,
    fallbacks: readonly string[],
    prepare: () => Promise<unknown>,
    onOpen: () => unknown,
    disarm = false
  ) => {
    const busy = key === 'pattern' ? patternOpening : galleryOpening;
    if (busy || hasOtherOpenDialog()) return;
    if (key === 'pattern') patternOpening = true;
    else galleryOpening = true;
    const ret = resolveVisibleReturnTrigger(null, fallbacks);
    h.closePopovers();
    if (disarm) h.disarmShapes();
    h.stickerStudio.close();
    tapFeedback();
    void prepare()
      .then(() => {
        if (h.shell.dataset.strokeActive === 'true' || hasOtherOpenDialog()) return;
        h.closePopovers();
        h.stickerStudio.close();
        rememberDialogReturnFocus(dlgId, ret);
        return onOpen();
      })
      .finally(() => {
        if (key === 'pattern') patternOpening = false;
        else galleryOpening = false;
      });
  };

  return {
    onSelectColor: (hex) => h.selectActiveColor(hex),
    onSelectRainbowSwirl: () => {
      activateRainbowSwirlOp(h.stack, h.getPrefs(), () => h.syncToolUi());
    },
    onSelectPaletteTab: (tab) => {
      if (tab === 'mix') {
        h.stickerStudio.close();
        closeDeskPopovers('color-tray-popover');
      }
      h.setPaletteTab(tab);
      h.syncPaletteTabsUi();
      h.renderSwatches();
      tapFeedback();
    },
    onCyclePaletteTab: () => {
      const isBrights = document.getElementById('btn-palette-brights')?.classList.contains('active') ?? true;
      h.setPaletteTab(isBrights ? 'softs' : 'brights');
      h.syncPaletteTabsUi();
      h.renderSwatches();
      tapFeedback();
    },
    onToggleColorTray: () => {
      h.stickerStudio.close();
      tapFeedback();
      h.togglePopover('color-tray-popover');
    },
    onToggleActiveBrushPopover: () => {
      h.stickerStudio.close();
      h.disarmShapes();
      tapFeedback();
      const prefs = h.getPrefs();
      const mem = getPickerRememberedBrushes();
      const picked = getDefaultActiveBrushForPicker(prefs.activeTool, h.getPreviousDrawingTool(), {
        compactBrush: mem.compact,
        extraBrush: mem.extra,
      });
      const resolvedTool = resolveToolForTier(prefs.tier, picked);
      if (prefs.activeTool !== resolvedTool) {
        const prevTool = prefs.activeTool;
        prefs.activeTool = resolvedTool;
        if (
          shouldClearActivePatternOnToolChange(prevTool, resolvedTool) &&
          h.stack.getActivePatternId() !== null
        ) {
          h.stack.setActivePattern(null);
        }
        savePreferences(prefs);
        h.syncToolUi();
        h.renderSwatches();
      }
      h.togglePopover('brush-popover');
    },
    onToggleRailBrushSize: () => {
      const prefs = h.getPrefs();
      if (SIZE_HIDDEN_TOOLS.has(prefs.activeTool)) return;
      h.stickerStudio.close();
      h.disarmShapes();
      tapFeedback();
      h.togglePopover('brush-popover');
    },
    onToggleDeskMenu: () => {
      h.stickerStudio.close();
      tapFeedback();
      h.togglePopover('desk-menu-popover');
    },
    onToggleLayersPopover: () => {
      h.stickerStudio.close();
      tapFeedback();
      h.tierController.renderLayersPopover();
      h.togglePopover('layers-popover');
    },
    onSelectTool: (toolId, alreadyActive) => {
      h.stickerStudio.close();
      h.disarmShapes();
      const prefs = h.getPrefs();
      const nonBrush = (t: BrushToolId) =>
        t === 'eyedropper' || t === 'eraser' || t === 'smudge' || t === 'bucket';
      if (nonBrush(toolId)) {
        if (
          !nonBrush(prefs.activeTool) &&
          prefs.activeTool !== 'rainbow_glitter' &&
          prefs.activeTool !== 'pattern_brush'
        ) {
          h.setPreviousDrawingTool(prefs.activeTool);
        }
      } else if (toolId !== 'rainbow_glitter' && toolId !== 'pattern_brush') {
        h.setPreviousDrawingTool(toolId);
      }
      const prevTool = prefs.activeTool;
      prefs.activeTool = toolId;
      if (shouldClearActivePatternOnToolChange(prevTool, toolId) && h.stack.getActivePatternId() !== null) {
        h.stack.setActivePattern(null);
      }
      ensurePatternBrushArmedOp(prefs, h.stack, h.patternPicker, h.session);
      savePreferences(prefs);
      h.syncToolUi();
      h.renderSwatches();
      tapFeedback();
      if (alreadyActive && (toolId !== 'bucket' || prefs.tier !== 'play') && toolId !== 'eyedropper') {
        h.togglePopover('brush-popover');
      } else if (
        (toolId === 'rainbow_glitter' || toolId === 'pattern_brush') &&
        (isPhoneViewport() || isCompactTabletViewport())
      ) {
        h.openPopover('brush-popover');
        const focusEl =
          toolId === 'rainbow_glitter'
            ? document.getElementById('rainbow-sub-toggle')
            : document.getElementById('brush-pattern-picker');
        focusEl?.scrollIntoView({ block: 'nearest' });
      } else {
        h.closePopovers();
      }
    },
    onOpenFoldStudio: () => {
      if (hasOtherOpenDialog()) return;
      const ret = resolveVisibleReturnTrigger(null, [
        'btn-tablet-cutout',
        'btn-compact-cutout',
        'btn-dock-addons',
      ]);
      h.closePopovers();
      h.disarmShapes();
      h.stickerStudio.close();
      tapFeedback();
      rememberDialogReturnFocus('fold-studio-dialog', ret);
      h.foldStudio.open(h.getPrefs().tier);
    },
    onOpenStickerStudio: () => {
      h.closePopovers();
      h.disarmShapes();
      tapFeedback();
      if (h.stickerStudio.isOpen()) {
        h.stickerStudio.close();
        focusNoScroll(findStickerDrawerTrigger());
        return;
      }
      if (stickerOpening || hasOtherOpenDialog()) return;
      stickerOpening = true;
      void h.session
        .ensureCustomAssetsHydrated()
        .then(() => {
          if (h.shell.dataset.strokeActive === 'true' || hasOtherOpenDialog()) return;
          h.closePopovers();
          h.stickerStudio.open(h.getPrefs().tier);
        })
        .finally(() => {
          stickerOpening = false;
        });
    },
    onOpenPatternStudio: () =>
      openAsyncDialog(
        'pattern',
        'pattern-studio-dialog',
        ['btn-dock-addons', 'btn-active-brush'],
        () => h.session.ensureCustomAssetsHydrated(),
        () => h.patternStudio.open(h.getPrefs().tier),
        true
      ),
    onToggleSymmetryPopover: () => {
      h.stickerStudio.close();
      tapFeedback();
      const wasOpen = !(document.getElementById('symmetry-popover')?.hidden ?? true);
      if (!wasOpen && h.stack.getSymmetryMode() === 'none') {
        h.ensureDefaultSymmetry();
      }
      h.symmetryPopover.render(h.getPrefs().tier, h.stack.getSymmetryMode());
      h.togglePopover('symmetry-popover');
    },
    onToggleStayInside: () => {
      if (!h.stack.isLineArtVisible()) return;
      const prefs = h.getPrefs();
      prefs.stayInsideLines = !prefs.stayInsideLines;
      savePreferences(prefs);
      h.stack.setStayInsideLines(prefs.stayInsideLines);
      h.syncColoringUi();
      tapFeedback();
    },
    onToggleShapesPopover: () => {
      h.stickerStudio.close();
      tapFeedback();
      const wasOpen = !(document.getElementById('shapes-popover')?.hidden ?? true);
      if (!wasOpen) {
        if (h.stack.getSelectedStickerId() !== null) {
          h.stack.selectSticker(null);
          h.syncColoringUi();
        }
        h.armDefaultShape();
      }
      h.togglePopover('shapes-popover');
    },
    onSelectSizePreset: (preset) => {
      const prefs = h.getPrefs();
      prefs.brushSizePx = SIZE_PEBBLE_PX[preset];
      savePreferences(prefs);
      h.tierController.renderBrushControls(prefs);
      h.syncPopoverUi();
      tapFeedback();
    },
    onSelectRainbowSub: (sub) => {
      const prefs = h.getPrefs();
      prefs.rainbowSubMode = sub;
      savePreferences(prefs);
      h.syncPopoverUi();
      h.renderSwatches();
      h.closePopovers();
      tapFeedback();
    },
    onUndo: () => {
      if (h.stack.undo()) {
        void h.persistUndoRedo();
        const p = h.getPrefs();
        const livePaper = h.stack.getActivePaper();
        if (p.activePaper !== livePaper) {
          p.activePaper = livePaper;
          savePreferences(p);
        }
        h.setMode(h.stack.getActiveColoringPageId() ? 'color' : 'draw');
        h.sound.playUndoCue(false);
        h.haptics.trigger('undo');
        h.syncUndoRedoUi();
        h.syncPopoverUi();
        h.syncColoringUi();
        if (!document.getElementById('layers-popover')?.hidden) {
          h.tierController.renderLayersPopover();
        }
      }
    },
    onRedo: () => {
      if (h.stack.redo()) {
        void h.persistUndoRedo();
        const p = h.getPrefs();
        const livePaper = h.stack.getActivePaper();
        if (p.activePaper !== livePaper) {
          p.activePaper = livePaper;
          savePreferences(p);
        }
        h.setMode(h.stack.getActiveColoringPageId() ? 'color' : 'draw');
        h.sound.playUndoCue(true);
        h.haptics.trigger('undo');
        h.syncUndoRedoUi();
        h.syncPopoverUi();
        h.syncColoringUi();
        if (!document.getElementById('layers-popover')?.hidden) {
          h.tierController.renderLayersPopover();
        }
      }
    },
    onToggleMute: () => {
      const prefs = h.getPrefs();
      prefs.sfxEnabled = !prefs.sfxEnabled;
      savePreferences(prefs);
      h.sound.setEnabled(prefs.sfxEnabled);
      if (prefs.sfxEnabled) h.sound.playButtonTap();
      h.haptics.trigger('tap');
      h.syncMuteUi();
    },
    onTogglePaperPopover: () => {
      h.stickerStudio.close();
      tapFeedback();
      h.togglePopover('paper-popover');
    },
    onToggleAddonsPopover: () => {
      h.stickerStudio.close();
      tapFeedback();
      h.togglePopover('addons-popover');
    },
    onSelectPaperStock: (paperId) => {
      const prefs = h.getPrefs();
      prefs.activePaper = paperId;
      savePreferences(prefs);
      const recordCmd = h.hasSheetContent();
      if (paperId !== h.stack.getActivePaper()) {
        const outcome = h.stack.setPaper(paperId, recordCmd);
        if (recordCmd) {
          if (outcome === 'popped') {
            void h.persistCommand([]);
          } else if (outcome === 'pushed' || outcome === 'coalesced') {
            const lastCmd = h.stack.history.getActiveCommands().at(-1);
            if (lastCmd?.kind === 'set_paper') void h.persistCommand(lastCmd);
          }
        }
      }
      h.syncPopoverUi();
      h.syncUndoRedoUi();
      h.syncColoringUi();
      tapFeedback();
    },
    onNewSheet: () => {
      h.closePopovers();
      h.stickerStudio.close();
      tapFeedback();
      void h.startFreshSheet();
    },
    onConvertDrawingToColoring: () => {
      h.stickerStudio.close();
      void h.convertDrawingToColoring().then((count) => {
        if (count < 0) return;
        h.closePopovers();
        h.syncColoringUi();
        h.syncUndoRedoUi();
        if (count > 0) {
          h.sound.playBucketPop();
          h.haptics.trigger('bucket');
          showInfoToast(h.shell, 'Outline page ready — original saved in Sheets');
        } else {
          h.sound.playUndoCue(false);
          showInfoToast(h.shell, 'Draw something first to make an Outline Page!');
        }
      });
    },
    onBeforeOpenClear: () => {
      h.stickerStudio.close();
    },
    onConfirmClear: () => {
      const prefs = h.getPrefs();
      if (prefs.tier === 'play') {
        const cmds = h.stack.clearAllLayersAndStickers(prefs.tier);
        if (cmds[0]) void h.persistCommand(cmds[0]);
      } else {
        const cmd = h.stack.clearActiveLayer(prefs.tier);
        void h.persistCommand(cmd);
      }
      h.syncUndoRedoUi();
      h.syncColoringUi();
      if (!document.getElementById('layers-popover')?.hidden) {
        h.tierController.renderLayersPopover();
      }
      h.sound.playClearWhoosh();
      h.haptics.trigger('clear');
    },
    onTogglePhoneZoom: () => {
      h.clearAutoFillPending?.();
      h.closePopovers();
      const zoomed = h.stack.getZoom() > 1.01;
      if (zoomed) {
        h.setLastFillPan(h.stack.getPan());
        h.stack.setZoom(1, 0, 0);
        h.onFitAllReset?.();
      } else {
        const savedPan = h.getLastFillPan();
        h.stack.setZoom(2, savedPan.x, savedPan.y);
      }
      h.syncColoringUi();
      tapFeedback();
    },
    onOpenGallery: () =>
      openAsyncDialog(
        'gallery',
        'gallery-dialog',
        ['btn-sheets-ribbon', 'btn-desk-menu'],
        () => h.flushIfDirty(),
        () => h.galleryView.open()
      ),
    onOpenCurrentReplay: () => {
      if (hasOtherOpenDialog()) return;
      h.closePopovers();
      h.stickerStudio.close();
      tapFeedback();
      void h.openCurrentReplay();
    },
    onToggleLineArt: () => {
      h.stack.setLineArtVisible(!h.stack.isLineArtVisible());
      void h.persistSceneMetaOnly();
      h.syncColoringUi();
      if (!document.getElementById('layers-popover')?.hidden) {
        h.tierController.renderLayersPopover();
      }
      tapFeedback();
    },
    onDeleteSelectedSticker: () => h.stickerInteraction.deleteSelected(),
    onInstallApp: () => {
      if (hasOtherOpenDialog()) return;
      const ret = resolveVisibleReturnTrigger(null, ['btn-desk-menu']);
      h.closePopovers();
      h.stickerStudio.close();
      tapFeedback();
      const install = getPwaInstallController();
      if (!install) return;
      if (install.canPromptNatively()) {
        void install.triggerNativeInstall();
      } else {
        install.openInstallHelpDialog(ret);
      }
    },
    onClosePopovers: () => {
      const trigger = findActiveDeskPopoverTrigger();
      const closed = h.closePopovers();
      tapFeedback();
      if (closed && trigger) focusNoScroll(trigger);
    },
    onTapFeedback: () => h.sound.playButtonTap(),
  };
}
