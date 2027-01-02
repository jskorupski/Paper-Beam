import {
  MAX_STICKERS_PER_SHEET,
  MAX_TRAY_CUSTOM_PATTERNS,
  MAX_TRAY_CUSTOM_STICKERS,
} from '../core/constants';
import type { BrushToolId } from '../core/types';
import { buildCutoutStickerAsset } from '../render/cutout-craft';
import { ReplayPlayer } from '../render/replay-player';
import { savePreferences, savePreferencesDebounced } from '../storage/prefs-store';
import {
  findActiveDeskPopoverTrigger,
  hasOtherOpenDialog,
  rememberDialogReturnFocus,
  resolveVisibleReturnTrigger,
} from './a11y-focus-helpers';
import { ColoringPickerModal } from './coloring-picker';
import { syncRailBrushSizeButton } from './desk-tool-grid';
import { closeDeskPopovers, isPhoneViewport } from './desk-toolbar';
import { byId } from './dom-svg-helpers';
import { FoldStudioModal } from './fold-studio-ui';
import { GalleryView, syncTopBarSheetsCountBadge } from './gallery-view';
import { ParentGateModal } from './parent-gate-modal';
import { PatternStudioModal } from './pattern-maker-ui';
import { PatternPickerPopover } from './pattern-picker-popover';
import { StickerStudioModal } from './sticker-maker-ui';
import {
  applyRestoredBackupState,
  bindAppDebugApi,
  closeAllStudioDialogs,
  type StudioModalsBundle,
  type StudioModalsContext,
} from './studio-modals-debug';
import { showInfoToast } from './studio-toast';
import { SurpriseRollerBar } from './surprise-roller-bar';
import { SymmetryPopover } from './symmetry-popover';
import { TierController } from './tier-controller';

export type { StudioModalsBundle, StudioModalsContext };

/** Preserves `pattern_brush` on Pattern Studio commit; defaults all other tools to `bucket` (Fill). */
export function resolveToolAfterPatternCommit(activeTool: BrushToolId): BrushToolId {
  return activeTool === 'pattern_brush' ? 'pattern_brush' : 'bucket';
}

export function createStudioModals(ctx: StudioModalsContext): StudioModalsBundle {
  const tap = () => {
    ctx.sound.playButtonTap();
    ctx.haptics.trigger('tap');
  };
  const bucketPop = () => {
    ctx.sound.playBucketPop();
    ctx.haptics.trigger('bucket');
  };
  let stickerStudioRef: StickerStudioModal | null = null;
  const closeFloatingDrawers = () => {
    ctx.hideHoverPreview?.();
    stickerStudioRef?.close();
  };

  const replayPlayer = new ReplayPlayer(ctx.shell, {
    onTapFeedback: tap,
    onClose: () => ctx.stack.wakeL1FromReplay?.(),
    getExternalBackingBytes: () => ctx.stack.getTotalBackingStoreBytes(),
  });
  replayPlayer.setColoringCacheStore(ctx.db);

  const galleryView = new GalleryView(ctx.shell, {
    db: ctx.db,
    getActiveArtworkId: ctx.getActiveArtworkId,
    onCountChanged: syncTopBarSheetsCountBadge,
    onOpenArtwork: ctx.openArtworkById,
    onPlayReplay: ctx.launchReplayForArtwork,
    onNewSheet: async () => ctx.startFreshSheet(),
    onTapFeedback: tap,
    onSoftDeleteArtwork: (id) => ctx.session.softDeleteArtwork(id),
    onRestoreArtwork: (id) => ctx.session.restoreArtwork(id),
    onDeletedArtwork: (id) => {
      ctx.onArtworkDeleted?.(id);
      ctx.sound.playClearWhoosh();
      ctx.haptics.trigger('undo');
    },
    onRestoredArtwork: async (id) => {
      tap();
      await ctx.onArtworkRestored?.(id);
    },
  });

  const tierController = new TierController(ctx.shell, {
    getPrefs: ctx.getPrefs,
    getPaletteTab: ctx.getPaletteTab,
    hasActivePattern: () => ctx.stack.getActivePatternId() !== null,
    onSwitchTier: ctx.setTier,
    onSelectBrushSizePx: (px) => {
      const p = ctx.getPrefs();
      p.brushSizePx = px;
      savePreferencesDebounced(p);
      syncRailBrushSizeButton(p);
      if (p.tier === 'create') ctx.syncPopoverUi();
      ctx.refreshHoverPreview?.();
    },
    onSelectOpacity: (alpha) => {
      const p = ctx.getPrefs();
      p.brushOpacity = alpha;
      p.toolOpacities = { ...p.toolOpacities, [p.activeTool]: alpha };
      savePreferencesDebounced(p);
      ctx.refreshHoverPreview?.();
    },
    onSelectBrushEdge: (edge) => {
      const p = ctx.getPrefs();
      p.brushEdge = edge;
      p.toolEdges = { ...p.toolEdges, [p.activeTool]: edge };
      savePreferences(p);
      ctx.refreshHoverPreview?.();
    },
    onSelectColorHex: (hex, continuous) => ctx.selectActiveColor(hex, continuous),
    onSaveCustomSwatch: (hex) => {
      const p = ctx.getPrefs();
      p.savedSwatches = [hex, ...p.savedSwatches.filter((c) => c !== hex)].slice(0, 6);
      savePreferences(p);
      tierController.sync();
    },
    getLayersInfo: () => ({
      count: ctx.stack.getLayerCount(),
      activeIndex: ctx.stack.getActiveLayerIndex(),
      visibility: [...ctx.stack.getLayerVisibility()],
      hasPixels: [...ctx.stack.getLayerHasPixels()],
      opacities: ctx.stack.getLayerOpacities(),
      blendModes: ctx.stack.getLayerBlendModes(),
      canvases: ctx.stack.getLayerCanvases(),
      paperId: ctx.stack.getActivePaper(),
      hasColoringLineArt: ctx.stack.getActiveColoringPageId() !== null,
      lineArtVisible: ctx.stack.isLineArtVisible(),
    }),
    onSelectLayer: (idx) => {
      ctx.stack.setActiveLayer(idx);
      void ctx.persistSceneMetaOnly?.();
    },
    onToggleLayerVisibility: (idx) => {
      const cmd = ctx.stack.setLayerStyle(idx, { visible: !ctx.stack.getLayerVisibility()[idx] }, true);
      if (cmd) void ctx.persistCommand(cmd);
      ctx.syncUndoRedoUi();
    },
    onSetLayerStyle: (idx, style) => {
      const cmd = ctx.stack.setLayerStyle(idx, style, true);
      if (cmd) void ctx.persistCommand(cmd);
      ctx.syncUndoRedoUi();
    },
    onToggleLineArtVisibility: () => {
      ctx.stack.setLineArtVisible(!ctx.stack.isLineArtVisible());
      void ctx.persistSceneMetaOnly?.();
    },
    onReorderLayer: (from, to) => {
      const cmd = ctx.stack.reorderLayer(from, to);
      if (cmd) {
        void ctx.persistCommand(cmd);
        ctx.syncUndoRedoUi();
      }
    },
    closePopovers: ctx.closePopovers,
    closeFloatingDrawers,
    onLayersChanged: ctx.syncFolioHeader,
    onTapFeedback: tap,
    onLockedTierBump: () => {
      ctx.sound.playUndoCue(false);
      ctx.haptics.trigger('undo');
    },
  });

  const parentGate = new ParentGateModal(ctx.shell, {
    db: ctx.db,
    getPrefs: ctx.getPrefs,
    getActivePaper: () => ctx.stack.getActivePaper(),
    getActiveCanvas: () => ctx.stack.renderCleanForExport(),
    onAfterExport: () => ctx.stack.renderImmediate(true),
    onUpdatePrefs: (patch) => {
      const prev = ctx.getPrefs();
      const next = { ...prev, ...patch };
      ctx.setPrefs(next);
      savePreferences(next);
      ctx.applyBodyPrefs();
      tierController.sync();
      ctx.syncMuteUi();
      if (
        prev.highContrast !== next.highContrast ||
        prev.leftHanded !== next.leftHanded ||
        prev.themePreference !== next.themePreference
      ) {
        ctx.onChromePrefsChanged?.();
      }
    },
    onExportBackup: async () => {
      await ctx.flushIfDirty();
      return ctx.session.exportBackupJson(ctx.getPrefs());
    },
    onImportBackup: (json) =>
      ctx.session.importBackupJson(json, async (restored, artworksCount) => {
        await applyRestoredBackupState(ctx, bundle, restored, artworksCount);
      }),
    onBeforeOpen: () => {
      ctx.hideHoverPreview?.();
      ctx.closePopovers();
      closeFloatingDrawers();
    },
    onBeforeRefreshStorage: () => ctx.flushIfDirty(),
    onTapFeedback: tap,
  });

  const surpriseRoller = new SurpriseRollerBar(ctx.shell, {
    getTier: () => ctx.getPrefs().tier,
    getActivePageId: () => ctx.stack.getActiveColoringPageId(),
    onRerollPage: async (pageId) => {
      if (ctx.rerollProceduralPage) {
        await ctx.rerollProceduralPage(pageId);
      } else {
        await ctx.handleSelectColoringPage(pageId);
      }
    },
    onTapFeedback: tap,
  });

  const coloringPicker = new ColoringPickerModal(
    ctx.shell,
    (page) => {
      void ctx.handleSelectColoringPage(page ? page.id : null);
    },
    tap,
    {
      getActivePageId: () => ctx.stack.getActiveColoringPageId(),
      getTier: () => ctx.getPrefs().tier,
      onPickSurpriseTheme: (theme) => surpriseRoller.setTheme(theme),
    }
  );

  const placeStickerWithCap = (assetId: string, finish: 'matte' | 'sparkle' | 'holo', scale?: number) => {
    const existingCount = ctx.stack.stickers.getInstances().length;
    if (existingCount >= MAX_STICKERS_PER_SHEET) {
      ctx.sound.playUndoCue(false);
      showInfoToast(ctx.shell, 'Sticker sheet is full! Remove one to add more.');
      return false;
    }
    let cx: number | undefined;
    let cy: number | undefined;
    const zoom = ctx.stack.getZoom();
    if (zoom > 1.01) {
      const dims = ctx.stack.getDimensions();
      const pan = ctx.stack.getPan();
      let px = dims.width * 0.5 - pan.x;
      let py = dims.height * 0.5 - pan.y;
      if (existingCount > 0) {
        const angle = ((existingCount - 1) % 8) * (Math.PI / 4);
        const radius = (22 + Math.floor((existingCount - 1) / 8) * 18) / Math.max(1, zoom);
        px += Math.cos(angle) * radius;
        py += Math.sin(angle) * radius;
      }
      const padX = Math.min(96, dims.width * 0.5);
      const padY = Math.min(96, dims.height * 0.5);
      cx = Math.round(Math.max(padX, Math.min(dims.width - padX, px)));
      cy = Math.round(Math.max(padY, Math.min(dims.height - padY, py)));
    }
    const cmd = ctx.stack.placeSticker(assetId, ctx.getPrefs().tier, cx, cy, finish, scale);
    bucketPop();
    ctx.syncUndoRedoUi();
    ctx.syncFolioHeader();
    void ctx.persistCommand(cmd);
    return true;
  };

  const foldStudio = new FoldStudioModal(ctx.shell, {
    onCommit: (foldMode, paperColor, ops) => {
      if (ctx.stack.stickers.getInstances().length >= MAX_STICKERS_PER_SHEET) {
        ctx.sound.playUndoCue(false);
        showInfoToast(ctx.shell, 'Sticker sheet is full! Remove one to add more.');
        return false;
      }
      const cutoutAsset = buildCutoutStickerAsset(foldMode, paperColor, ops);
      if (cutoutAsset) {
        ctx.stack.registerCustomSticker(cutoutAsset);
        ctx.session.trackAssetSave(ctx.db.saveStickerAsset(cutoutAsset));
        return placeStickerWithCap(cutoutAsset.id, 'matte', 1.75);
      }
      const cmd = ctx.stack.stampFoldCutout(foldMode, paperColor, ops, ctx.getPrefs().tier);
      bucketPop();
      ctx.syncUndoRedoUi();
      ctx.syncFolioHeader();
      void ctx.persistCommand(cmd);
      return true;
    },
    onTapFeedback: tap,
    onCutFeedback: bucketPop,
  });

  const symmetryPopover = new SymmetryPopover(ctx.shell, 'symmetry-popover-grid', (mode, opts) => {
    ctx.setSymmetryMode(mode);
    tap();
    if (!opts?.keepOpen) ctx.closePopovers();
  });

  const stickerStudio = new StickerStudioModal(ctx.shell, {
    onSelectCuratedSticker: (sticker, finish) => {
      placeStickerWithCap(sticker.id, finish);
    },
    onCreateCustomSticker: (asset) => {
      const visibleCustom = ctx.stack.stickers.getTrayCustomAssets();
      if (visibleCustom.length >= MAX_TRAY_CUSTOM_STICKERS) {
        const sorted = [...visibleCustom].sort((a, b) => a.createdAt - b.createdAt);
        const overflow = visibleCustom.length - MAX_TRAY_CUSTOM_STICKERS + 1;
        for (let i = 0; i < overflow; i++) {
          const old = sorted[i];
          if (!old) continue;
          ctx.stack.stickers.hideCustomAssetFromTray(old.id);
          ctx.session.trackAssetSave(ctx.db.saveStickerAsset({ ...old, trayVisible: false }));
        }
      }
      ctx.stack.registerCustomSticker(asset);
      ctx.session.trackAssetSave(ctx.db.saveStickerAsset(asset));
      placeStickerWithCap(asset.id, asset.finish);
    },
    onSelectCustomSticker: (asset) => {
      if (!ctx.stack.stickers.getCustomAsset(asset.id)) {
        ctx.stack.registerCustomSticker(asset);
      }
      placeStickerWithCap(asset.id, asset.finish);
    },
    getCustomStickers: () => ctx.stack.stickers.getTrayCustomAssets(),
    onTapFeedback: tap,
  });
  stickerStudioRef = stickerStudio;

  const patternStudio = new PatternStudioModal(ctx.shell, {
    onCommit: (result) => {
      const p = ctx.getPrefs();
      ctx.stack.setActivePattern(result.patternId, result.starterId ? undefined : result.asset);
      if (!result.starterId) {
        const alreadyVisible = ctx.session
          .getVisibleCustomPatterns()
          .some((pat) => pat.id === result.patternId);
        if (!alreadyVisible) {
          ctx.session.pruneOverflowCustomPatterns(MAX_TRAY_CUSTOM_PATTERNS - 1);
        }
        ctx.session.trackAssetSave(ctx.db.savePatternAsset(result.asset), result.asset);
      }
      p.activeTool = resolveToolAfterPatternCommit(p.activeTool);
      savePreferences(p);
      ctx.syncToolUi();
      ctx.renderSwatches();
      bucketPop();
    },
    onTapFeedback: tap,
    onDrawFeedback: () => {
      ctx.sound.playBrushFoley('marker', 0.45);
    },
  });

  let patternMakerOpening = false;
  const patternPicker = new PatternPickerPopover(ctx.shell, {
    getActivePatternId: () => ctx.stack.getActivePatternId(),
    getCustomPatterns: () => ctx.session.getVisibleCustomPatterns(),
    ensureCustomPatternsHydrated: () => ctx.session.ensureCustomAssetsHydrated(),
    onSelectPattern: (patternId, customAsset) => {
      const p = ctx.getPrefs();
      ctx.stack.setActivePattern(patternId, customAsset);
      p.activeTool = resolveToolAfterPatternCommit(p.activeTool);
      savePreferences(p);
      ctx.syncToolUi();
      ctx.renderSwatches();
      bucketPop();
    },
    onSelectSolidColor: () => {
      ctx.stack.setActivePattern(null);
      ctx.syncToolUi();
      ctx.renderSwatches();
      tap();
    },
    onOpenPatternMaker: () => {
      if (patternMakerOpening || hasOtherOpenDialog()) return;
      patternMakerOpening = true;
      const ret = resolveVisibleReturnTrigger(null, ['btn-active-brush', 'btn-rail-brush-size']);
      ctx.hideHoverPreview?.();
      ctx.closePopovers();
      closeFloatingDrawers();
      tap();
      void ctx.session
        .ensureCustomAssetsHydrated()
        .then(() => {
          if (ctx.shell.dataset.strokeActive === 'true' || hasOtherOpenDialog()) return;
          ctx.hideHoverPreview?.();
          ctx.closePopovers();
          closeFloatingDrawers();
          rememberDialogReturnFocus('pattern-studio-dialog', ret);
          patternStudio.open(ctx.getPrefs().tier);
        })
        .finally(() => {
          patternMakerOpening = false;
        });
    },
    onTapFeedback: tap,
  });

  const bundle: StudioModalsBundle = {
    coloringPicker,
    foldStudio,
    stickerStudio,
    patternStudio,
    patternPicker,
    symmetryPopover,
    tierController,
    galleryView,
    replayPlayer,
    parentGate,
    surpriseRoller,
  };
  return bundle;
}

export { bindAppDebugApi, closeAllStudioDialogs, findActiveDeskPopoverTrigger };

export function isDesktopMixPanelVisible(): boolean {
  if (isPhoneViewport()) return false;
  const mixEl = byId('tier-color-controls');
  return Boolean(mixEl && !mixEl.hidden);
}

export function dismissOpenDeskPopoverIfAny(closeDesktopMix?: () => void): boolean {
  for (const id of [
    'brush-popover',
    'addons-popover',
    'paper-popover',
    'shapes-popover',
    'symmetry-popover',
    'layers-popover',
  ]) {
    const el = byId(id);
    if (el && !el.hidden) {
      closeDeskPopovers();
      closeDesktopMix?.();
      return true;
    }
  }
  if (isPhoneViewport()) {
    for (const id of ['desk-menu-popover', 'color-tray-popover']) {
      const el = byId(id);
      if (el && !el.hidden) {
        closeDeskPopovers();
        return true;
      }
    }
  } else if (isDesktopMixPanelVisible()) {
    if (closeDesktopMix) closeDesktopMix();
    else {
      const mixEl = byId('tier-color-controls');
      if (mixEl) mixEl.hidden = true;
    }
    return true;
  }
  return false;
}

export {
  createStickerInteractionController,
  type StickerInteractionController,
} from './sticker-interaction';
