import { isProceduralTheme } from '../content/procedural-coloring';
import { OPACITY_HIDDEN_TOOLS, resolveEffectiveToolOpacity } from '../core/brush-math';
import type { StudioMode, StudioPreferences } from '../core/types';
import { savePreferences } from '../storage/prefs-store';
import { installStudioDebugApi } from './studio-debug-api';
import type { StudioModalsBundle, StudioModalsContext } from './studio-modals';

/** Applies restored preferences, tier UI sync, and reloads/resets active canvas after backup import. */
export async function applyRestoredBackupState(
  ctx: StudioModalsContext,
  modals: StudioModalsBundle,
  restored: StudioPreferences,
  artworksCount: number,
  syncPaletteTabsUi?: () => void
): Promise<void> {
  ctx.setPrefs(restored);
  modals.patternPicker.resetLastUsedPatternId();
  ctx.stack.setStayInsideLines(restored.stayInsideLines);
  ctx.stack.setPaper(restored.activePaper, false);
  ctx.setTier(restored.tier);
  syncPaletteTabsUi?.();
  ctx.syncMuteUi();
  modals.tierController.sync(ctx.getPaletteTab());
  if (artworksCount > 0) {
    await ctx.restoreLatestArtwork(true);
  } else if (ctx.openBlankDrawSheet) {
    await ctx.openBlankDrawSheet();
  }
}

export function closeAllStudioDialogs(modals: StudioModalsBundle, closePopovers: () => void): void {
  closePopovers();
  modals.coloringPicker.close();
  modals.foldStudio.close();
  modals.stickerStudio.close();
  modals.patternStudio.close();
  modals.tierController.close();
  modals.galleryView.close();
  modals.replayPlayer.close();
  modals.parentGate.close();
  const dlg = document.getElementById('confirm-clear-dialog');
  if (dlg instanceof HTMLDialogElement && dlg.open) dlg.close();
  const installDlg = document.getElementById('install-help-dialog');
  if (installDlg instanceof HTMLDialogElement && installDlg.open) installDlg.close();
}

export function bindAppDebugApi(
  ctx: StudioModalsContext,
  modals: StudioModalsBundle,
  extra: {
    getMode: () => StudioMode;
    setMode: (mode: StudioMode) => void;
    getActiveArtworkId: () => string;
    getStoredCommandCount: () => number;
    syncPaletteTabsUi: () => void;
  }
): void {
  const setPref = (apply: (p: ReturnType<StudioModalsContext['getPrefs']>) => void, chrome = false) => {
    const p = ctx.getPrefs();
    apply(p);
    savePreferences(p);
    ctx.applyBodyPrefs();
    if (chrome) ctx.onChromePrefsChanged?.();
  };
  installStudioDebugApi({
    getTier: () => ctx.getPrefs().tier,
    setTier: ctx.setTier,
    getMode: extra.getMode,
    openMode: (mode) => {
      extra.setMode(mode);
      ctx.shell.dataset.mode = mode;
      if (mode === 'color') modals.coloringPicker.open();
      if (mode === 'fold') modals.foldStudio.open(ctx.getPrefs().tier);
      if (mode === 'stickers') modals.stickerStudio.open(ctx.getPrefs().tier);
      if (mode === 'pattern') modals.patternStudio.open(ctx.getPrefs().tier);
      if (mode === 'gallery') void modals.galleryView.open();
    },
    setHighContrast: (enabled) =>
      setPref((p) => {
        p.highContrast = enabled;
      }, true),
    setReducedMotion: (enabled) =>
      setPref((p) => {
        p.reducedMotion = enabled;
      }),
    setColorShapeHelpers: (enabled) =>
      setPref((p) => {
        p.colorShapeHelpers = enabled;
      }),
    setLeftHanded: (enabled) =>
      setPref((p) => {
        p.leftHanded = enabled;
      }, true),
    getThemePreference: () => ctx.getPrefs().themePreference,
    setThemePreference: (pref) =>
      setPref((p) => {
        p.themePreference = pref;
      }, true),
    getResolvedTheme: () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'),
    setOrientation: ctx.setOrientation,
    getActiveArtworkId: extra.getActiveArtworkId,
    stack: ctx.stack,
    getStoredCommandCount: async () => {
      const replay = await ctx.db.getReplay(extra.getActiveArtworkId());
      return replay ? replay.commands.length : extra.getStoredCommandCount();
    },
    persistUndoRedo: ctx.persistUndoRedo,
    persistCommand: ctx.persistCommand,
    getTierForClear: () => ctx.getPrefs().tier,
    syncUndoRedoUi: ctx.syncUndoRedoUi,
    syncFolioHeader: ctx.syncFolioHeader,
    handleSelectColoringPage: ctx.handleSelectColoringPage,
    rollSurprisePage: (theme) => modals.surpriseRoller.roll(isProceduralTheme(theme) ? theme : undefined),
    setStayInsideLines: (enabled) => {
      ctx.getPrefs().stayInsideLines = enabled;
      ctx.stack.setStayInsideLines(enabled);
      ctx.syncFolioHeader();
    },
    placeShape: (kind, cx, cy, rx, ry) => {
      const p = ctx.getPrefs();
      const cmd = ctx.stack.placeShape(kind, cx, cy, rx, ry, p.activeColor, 'fill', 6, p.tier);
      void ctx.persistCommand(cmd);
      ctx.syncUndoRedoUi();
    },
    setSymmetryMode: ctx.setSymmetryMode,
    stampFoldCutout: (foldMode, paperColor, cuts) => {
      const cmd = ctx.stack.stampFoldCutout(foldMode, paperColor, cuts, ctx.getPrefs().tier);
      void ctx.persistCommand(cmd);
      ctx.syncUndoRedoUi();
    },
    placeStickerAsset: (assetId, cx, cy, finish) => {
      const cmd = ctx.stack.placeSticker(assetId, ctx.getPrefs().tier, cx, cy, finish);
      void ctx.persistCommand(cmd);
      ctx.syncUndoRedoUi();
      ctx.syncFolioHeader();
    },
    setActivePatternId: (patternId) => {
      ctx.stack.setActivePattern(patternId);
      ctx.syncToolUi();
      ctx.renderSwatches();
    },
    fillWithPattern: (patternId, x, y) => {
      const p = ctx.getPrefs();
      const cmd = ctx.stack.applyBucketFill(x, y, p.activeColor, p.tier, false, patternId);
      if (cmd) void ctx.persistCommand(cmd);
      ctx.syncUndoRedoUi();
    },
    openParentGate: () => modals.parentGate.open(),
    getActiveColor: () => ctx.getPrefs().activeColor,
    getBrushOpacity: () => resolveEffectiveToolOpacity(ctx.getPrefs()),
    setBrushOpacity: (alpha) => {
      const p = ctx.getPrefs();
      const clamped = Math.max(0.1, Math.min(1, alpha));
      p.brushOpacity = clamped;
      if (!OPACITY_HIDDEN_TOOLS.has(p.activeTool)) {
        p.toolOpacities = { ...p.toolOpacities, [p.activeTool]: clamped };
      }
      savePreferences(p);
      modals.tierController.sync(ctx.getPaletteTab());
    },
    convertDrawingToColoringPage: async () => {
      if (ctx.convertDrawingToColoringPage) {
        return ctx.convertDrawingToColoringPage();
      }
      return 0;
    },
    getGalleryCount: async () => (await ctx.db.listArtworks()).length,
    openGallery: async () => {
      await ctx.flushIfDirty();
      await modals.galleryView.open();
    },
    openTierSwitcher: () => modals.tierController.open(),
    playMovieReplay: async (speed) => {
      await ctx.launchReplayForArtwork(extra.getActiveArtworkId(), speed);
    },
    exportBackupJson: async () => {
      await ctx.flushIfDirty();
      return ctx.session.exportBackupJson(ctx.getPrefs());
    },
    importBackupJson: async (json) => {
      const res = await ctx.session.importBackupJson(json, async (restored, artworksCount) => {
        await applyRestoredBackupState(ctx, modals, restored, artworksCount, extra.syncPaletteTabsUi);
      });
      return { ok: res.ok, artworks: res.artworks };
    },
    closeAllModals: () => closeAllStudioDialogs(modals, ctx.closePopovers),
  });
}
