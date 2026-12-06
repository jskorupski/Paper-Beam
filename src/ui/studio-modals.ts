import type { HapticsController } from '../audio/haptics';
import type { SoundEngine } from '../audio/sound-engine';
import type { StudioCommand, StudioPreferences, StudioTier, SymmetryMode } from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import { ReplayPlayer } from '../render/replay-player';
import { savePreferences } from '../storage/prefs-store';
import type { StudioDatabase } from '../storage/studio-db';
import type { ArtworkSessionManager } from './artwork-session';
import { ColoringPickerModal } from './coloring-picker';
import { FoldStudioModal } from './fold-studio-ui';
import { GalleryView } from './gallery-view';
import { ParentGateModal } from './parent-gate-modal';
import { PatternStudioModal } from './pattern-maker-ui';
import { StickerStudioModal } from './sticker-maker-ui';
import { SymmetryPopover } from './symmetry-popover';
import { TierController } from './tier-controller';

export interface StudioModalsBundle {
  coloringPicker: ColoringPickerModal;
  foldStudio: FoldStudioModal;
  stickerStudio: StickerStudioModal;
  patternStudio: PatternStudioModal;
  symmetryPopover: SymmetryPopover;
  tierController: TierController;
  galleryView: GalleryView;
  replayPlayer: ReplayPlayer;
  parentGate: ParentGateModal;
}

export interface StudioModalsContext {
  shell: HTMLElement;
  canvas: HTMLCanvasElement;
  db: StudioDatabase;
  sound: SoundEngine;
  haptics: HapticsController;
  stack: CanvasStack;
  session: ArtworkSessionManager;
  getPrefs: () => StudioPreferences;
  setPrefs: (next: StudioPreferences) => void;
  setTier: (tier: StudioTier) => void;
  setSymmetryMode: (mode: SymmetryMode) => void;
  handleSelectColoringPage: (pageId: string | null) => Promise<void>;
  persistCommand: (cmd: StudioCommand) => Promise<void>;
  syncUndoRedoUi: () => void;
  syncToolUi: () => void;
  syncMuteUi: () => void;
  syncPopoverUi: () => void;
  renderSwatches: () => void;
  applyBodyPrefs: () => void;
  closePopovers: () => void;
  openArtworkById: (id: string) => Promise<void>;
  launchReplayForArtwork: (id: string, speed?: 1 | 2 | 4) => Promise<void>;
  startFreshSheet: () => void;
  restoreLatestArtwork: () => Promise<void>;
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

  const replayPlayer = new ReplayPlayer(ctx.shell, { onTapFeedback: tap });

  const galleryView = new GalleryView(ctx.shell, {
    db: ctx.db,
    onOpenArtwork: ctx.openArtworkById,
    onPlayReplay: ctx.launchReplayForArtwork,
    onNewSheet: async () => ctx.startFreshSheet(),
    onTapFeedback: tap,
    onDeletedArtwork: () => {
      ctx.sound.playClearWhoosh();
      ctx.haptics.trigger('undo');
    },
    onRestoredArtwork: tap,
  });

  const tierController = new TierController(ctx.shell, {
    getPrefs: ctx.getPrefs,
    onSwitchTier: ctx.setTier,
    onSelectBrushSizePx: (px) => {
      const p = ctx.getPrefs();
      p.brushSizePx = px;
      savePreferences(p);
      ctx.syncPopoverUi();
    },
    onSelectOpacity: (alpha) => {
      const p = ctx.getPrefs();
      p.brushOpacity = alpha;
      savePreferences(p);
      tierController.sync();
    },
    onSelectColorHex: (hex) => {
      const p = ctx.getPrefs();
      p.activeColor = hex;
      ctx.stack.setActivePattern(null);
      savePreferences(p);
      ctx.renderSwatches();
    },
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
    }),
    onSelectLayer: (idx) => ctx.stack.setActiveLayer(idx),
    onToggleLayerVisibility: (idx) => ctx.stack.toggleLayerVisibility(idx),
    onReorderLayer: (from, to) => ctx.stack.reorderLayer(from, to),
    onTapFeedback: tap,
    onLockedTierBump: () => {
      ctx.sound.playUndoCue(false);
      ctx.haptics.trigger('undo');
    },
  });

  const parentGate = new ParentGateModal(ctx.shell, {
    db: ctx.db,
    getPrefs: ctx.getPrefs,
    getActiveCanvas: () => ctx.canvas,
    onUpdatePrefs: (patch) => {
      const next = { ...ctx.getPrefs(), ...patch };
      ctx.setPrefs(next);
      savePreferences(next);
      ctx.applyBodyPrefs();
      tierController.sync();
      ctx.syncMuteUi();
    },
    onExportBackup: () => ctx.session.exportBackupJson(ctx.getPrefs()),
    onImportBackup: (json) =>
      ctx.session.importBackupJson(json, (restored) => {
        ctx.setPrefs(restored);
        ctx.stack.syncTier(restored.tier);
        ctx.applyBodyPrefs();
        ctx.renderSwatches();
        tierController.sync();
        ctx.syncMuteUi();
        void ctx.restoreLatestArtwork();
      }),
    onTapFeedback: tap,
  });

  const coloringPicker = new ColoringPickerModal(
    ctx.shell,
    (page) => {
      void ctx.handleSelectColoringPage(page ? page.id : null);
    },
    tap
  );

  const foldStudio = new FoldStudioModal(ctx.shell, {
    onCommit: (foldMode, paperColor, ops) => {
      const cmd = ctx.stack.stampFoldCutout(foldMode, paperColor, ops, ctx.getPrefs().tier);
      bucketPop();
      ctx.syncUndoRedoUi();
      void ctx.persistCommand(cmd);
    },
    onTapFeedback: tap,
    onCutFeedback: bucketPop,
  });

  const symmetryPopover = new SymmetryPopover(ctx.shell, 'symmetry-popover-grid', (mode) => {
    ctx.setSymmetryMode(mode);
    tap();
    ctx.closePopovers();
  });

  const stickerStudio = new StickerStudioModal(ctx.shell, {
    onSelectCuratedSticker: (sticker, finish) => {
      const cmd = ctx.stack.placeSticker(sticker.id, ctx.getPrefs().tier, undefined, undefined, finish);
      bucketPop();
      ctx.syncUndoRedoUi();
      void ctx.persistCommand(cmd);
    },
    onCreateCustomSticker: (asset) => {
      ctx.stack.registerCustomSticker(asset);
      void ctx.db.saveStickerAsset(asset).catch(() => undefined);
      const cmd = ctx.stack.placeSticker(asset.id, ctx.getPrefs().tier, undefined, undefined, asset.finish);
      bucketPop();
      ctx.syncUndoRedoUi();
      void ctx.persistCommand(cmd);
    },
    onSelectCustomSticker: (asset, finish) => {
      ctx.stack.registerCustomSticker(asset);
      const cmd = ctx.stack.placeSticker(asset.id, ctx.getPrefs().tier, undefined, undefined, finish);
      bucketPop();
      ctx.syncUndoRedoUi();
      void ctx.persistCommand(cmd);
    },
    getCustomStickers: () => ctx.stack.stickers.getTrayCustomAssets(),
    onTapFeedback: tap,
    onPlaceFeedback: bucketPop,
  });

  const patternStudio = new PatternStudioModal(ctx.shell, {
    onCommit: (result) => {
      const p = ctx.getPrefs();
      ctx.stack.setActivePattern(result.patternId, result.starterId ? undefined : result.asset);
      if (!result.starterId) {
        void ctx.db.savePatternAsset(result.asset).catch(() => undefined);
      }
      p.activeTool = 'bucket';
      savePreferences(p);
      ctx.syncToolUi();
      bucketPop();
    },
    onTapFeedback: tap,
    onDrawFeedback: () => {
      ctx.sound.playBrushFoley('marker', 0.45);
    },
  });

  return {
    coloringPicker,
    foldStudio,
    stickerStudio,
    patternStudio,
    symmetryPopover,
    tierController,
    galleryView,
    replayPlayer,
    parentGate,
  };
}
