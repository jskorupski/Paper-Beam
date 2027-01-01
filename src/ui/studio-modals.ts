import type { HapticsController } from '../audio/haptics';
import type { SoundEngine } from '../audio/sound-engine';
import {
  MAX_STICKERS_PER_SHEET,
  MAX_TRAY_CUSTOM_PATTERNS,
  MAX_TRAY_CUSTOM_STICKERS,
} from '../core/constants';
import type { BrushToolId, StudioCommand, StudioPreferences, StudioTier, SymmetryMode } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import type { CanvasStack } from '../render/canvas-stack';
import { buildCutoutStickerAsset } from '../render/cutout-craft';
import { ReplayPlayer } from '../render/replay-player';
import { flushPendingPreferences, savePreferences, savePreferencesDebounced } from '../storage/prefs-store';
import type { StudioDatabase } from '../storage/studio-db';
import type { ArtworkSessionManager } from './artwork-session';
import { ColoringPickerModal } from './coloring-picker';
import { syncRailBrushSizeButton } from './desk-tool-grid';
import {
  closeDeskPopovers,
  hexToHsv,
  isCompactTabletViewport,
  isPhoneViewport,
  makeRangeInput,
  type PaletteTabId,
  svgNode,
} from './desk-toolbar';
import { FoldStudioModal } from './fold-studio-ui';
import { GalleryView, syncTopBarSheetsCountBadge } from './gallery-view';
import { ParentGateModal } from './parent-gate-modal';
import { PatternStudioModal } from './pattern-maker-ui';
import { PatternPickerPopover } from './pattern-picker-popover';
import { StickerStudioModal } from './sticker-maker-ui';
import { showInfoToast } from './studio-app-bindings';
import { applyRestoredBackupState, bindAppDebugApi, closeAllStudioDialogs } from './studio-modals-debug';
import { SurpriseRollerBar } from './surprise-roller-bar';
import { SymmetryPopover } from './symmetry-popover';
import { TierController } from './tier-controller';

export interface StudioModalsBundle {
  coloringPicker: ColoringPickerModal;
  foldStudio: FoldStudioModal;
  stickerStudio: StickerStudioModal;
  patternStudio: PatternStudioModal;
  patternPicker: PatternPickerPopover;
  symmetryPopover: SymmetryPopover;
  tierController: TierController;
  galleryView: GalleryView;
  replayPlayer: ReplayPlayer;
  parentGate: ParentGateModal;
  surpriseRoller: SurpriseRollerBar;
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
  getPaletteTab: () => PaletteTabId;
  selectActiveColor: (hex: string, continuous?: boolean) => void;
  setTier: (tier: StudioTier) => void;
  setSymmetryMode: (mode: SymmetryMode) => void;
  handleSelectColoringPage: (pageId: string | null) => Promise<void>;
  persistCommand: (cmd: StudioCommand | readonly StudioCommand[]) => Promise<void>;
  persistUndoRedo: () => Promise<void>;
  syncUndoRedoUi: () => void;
  syncToolUi: () => void;
  syncMuteUi: () => void;
  syncPopoverUi: () => void;
  syncFolioHeader: () => void;
  renderSwatches: () => void;
  applyBodyPrefs: () => void;
  closePopovers: () => void;
  openArtworkById: (id: string) => Promise<void>;
  getActiveArtworkId: () => string;
  flushIfDirty: () => Promise<void>;
  openGalleryModal: () => Promise<void>;
  launchReplayForArtwork: (id: string, speed?: 1 | 2 | 4) => Promise<void>;
  startFreshSheet: () => void;
  restoreLatestArtwork: (force?: boolean) => Promise<void>;
  setOrientation: (orientation: 'portrait' | 'landscape') => void;
  onArtworkDeleted?: (id: string) => void;
  onArtworkRestored?: (id: string) => void | Promise<void>;
  onChromePrefsChanged?: () => void;
  persistSceneMetaOnly?: () => Promise<void>;
  openBlankDrawSheet?: () => Promise<void>;
  convertDrawingToColoringPage?: () => Promise<number>;
  rerollProceduralPage?: (pageId: string) => Promise<void>;
}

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
  const closeFloatingDrawers = () => stickerStudioRef?.close();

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
    onSwitchTier: ctx.setTier,
    onSelectBrushSizePx: (px) => {
      const p = ctx.getPrefs();
      p.brushSizePx = px;
      savePreferencesDebounced(p);
      syncRailBrushSizeButton(p);
      if (p.tier === 'create') ctx.syncPopoverUi();
    },
    onSelectOpacity: (alpha) => {
      const p = ctx.getPrefs();
      p.brushOpacity = alpha;
      p.toolOpacities = { ...p.toolOpacities, [p.activeTool]: alpha };
      savePreferencesDebounced(p);
    },
    onSelectBrushEdge: (edge) => {
      const p = ctx.getPrefs();
      p.brushEdge = edge;
      p.toolEdges = { ...p.toolEdges, [p.activeTool]: edge };
      savePreferences(p);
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
      ctx.closePopovers();
      closeFloatingDrawers();
    },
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

  const symmetryPopover = new SymmetryPopover(ctx.shell, 'symmetry-popover-grid', (mode) => {
    ctx.setSymmetryMode(mode);
    tap();
    ctx.closePopovers();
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
      ctx.closePopovers();
      closeFloatingDrawers();
      tap();
      void ctx.session.ensureCustomAssetsHydrated().then(() => {
        if (ctx.shell.dataset.strokeActive === 'true' || document.querySelector('dialog[open]')) return;
        patternStudio.open(ctx.getPrefs().tier);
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

export { bindAppDebugApi, closeAllStudioDialogs };

export function isDesktopMixPanelVisible(): boolean {
  if (isPhoneViewport()) return false;
  const mixEl = document.getElementById('tier-color-controls');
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
    const el = document.getElementById(id);
    if (el && !el.hidden) {
      closeDeskPopovers();
      closeDesktopMix?.();
      return true;
    }
  }
  if (isPhoneViewport()) {
    for (const id of ['desk-menu-popover', 'color-tray-popover']) {
      const el = document.getElementById(id);
      if (el && !el.hidden) {
        closeDeskPopovers();
        return true;
      }
    }
  } else if (isDesktopMixPanelVisible()) {
    if (closeDesktopMix) closeDesktopMix();
    else {
      const mixEl = document.getElementById('tier-color-controls');
      if (mixEl) mixEl.hidden = true;
    }
    return true;
  }
  return false;
}

export function findActiveDeskPopoverTrigger(): HTMLElement | null {
  const phone = isPhoneViewport();
  const compactTablet = isCompactTabletViewport();
  const candidates: ReadonlyArray<readonly [string, () => HTMLElement | null]> = [
    ['addons-popover', () => document.getElementById('btn-dock-addons')],
    ['paper-popover', () => document.getElementById('btn-paper-sheet')],
    ['desk-menu-popover', () => document.getElementById('btn-desk-menu')],
    [
      'shapes-popover',
      () =>
        phone
          ? document.getElementById('btn-dock-addons')
          : compactTablet
            ? document.getElementById('btn-compact-shapes')
            : document.getElementById('btn-tablet-shapes'),
    ],
    [
      'symmetry-popover',
      () =>
        phone || compactTablet
          ? document.getElementById('btn-dock-mirror')
          : document.getElementById('btn-tablet-mirror'),
    ],
    [
      'layers-popover',
      () => {
        const btn = document.getElementById('btn-layers');
        if (btn && btn.offsetParent !== null) return btn;
        return phone ? document.getElementById('btn-desk-menu') : btn;
      },
    ],
    [
      'brush-popover',
      () =>
        (phone || compactTablet
          ? document.getElementById('btn-active-brush')
          : (document.getElementById('btn-rail-brush-size') ??
            document.querySelector<HTMLElement>('.tool-btn.active'))) ??
        document.getElementById('btn-active-brush'),
    ],
  ];
  for (const [popId, getBtn] of candidates) {
    const pop = document.getElementById(popId);
    if (pop && !pop.hidden) {
      const trigger = getBtn();
      return trigger && trigger.offsetParent !== null ? trigger : document.getElementById('btn-paper-sheet');
    }
  }
  if (isPhoneViewport()) {
    const tray = document.getElementById('color-tray-popover');
    if (tray && !tray.hidden) return document.getElementById('btn-color-pot');
  }
  return null;
}

export {
  createStickerInteractionController,
  type StickerInteractionController,
} from './sticker-interaction';

function hsvToHex(h: number, s: number, v: number): string {
  const hue = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = v - c;
  let rp = 0;
  let gp = 0;
  let bp = 0;
  if (hue < 60) [rp, gp, bp] = [c, x, 0];
  else if (hue < 120) [rp, gp, bp] = [x, c, 0];
  else if (hue < 180) [rp, gp, bp] = [0, c, x];
  else if (hue < 240) [rp, gp, bp] = [0, x, c];
  else if (hue < 300) [rp, gp, bp] = [x, 0, c];
  else [rp, gp, bp] = [c, 0, x];
  const byte = (n: number) =>
    Math.max(0, Math.min(255, Math.round((n + m) * 255)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${byte(rp)}${byte(gp)}${byte(bp)}`;
}

function setCssProps(el: HTMLElement, props: Record<string, string>): void {
  for (const [k, v] of Object.entries(props)) el.style.setProperty(k, v);
}

const SB_SAMPLES: ReadonlyArray<{ s: number; v: number }> = [
  { s: 0.35, v: 0.98 },
  { s: 0.72, v: 0.96 },
  { s: 1.0, v: 0.94 },
  { s: 0.45, v: 0.76 },
  { s: 0.85, v: 0.72 },
  { s: 1.0, v: 0.56 },
  { s: 0.5, v: 0.42 },
  { s: 0.9, v: 0.35 },
];

export function renderStudioColorMixer(
  container: HTMLElement,
  shell: HTMLElement,
  prefs: StudioPreferences,
  activeHue: number,
  hooks: {
    setActiveHue: (hue: number) => void;
    onSelectColorHex: (hex: string, continuous?: boolean) => void;
    onSaveCustomSwatch: (hex: string) => void;
    closePopovers: () => void;
    onTapFeedback: () => void;
    onRerender: () => void;
  }
): void {
  const colorMixer = document.createElement('div');
  colorMixer.className = 'studio-color-mixer';
  const hueRow = document.createElement('div');
  hueRow.className = 'studio-hue-row';

  const wheelPreview = svgNode('svg', {
    viewBox: '0 0 36 36',
    'aria-hidden': 'true',
    class: 'studio-hue-wheel-svg',
  });
  for (let i = 0; i < 12; i++) {
    const a0 = ((i * 360) / 12 - 90) * (Math.PI / 180);
    const a1 = (((i + 1) * 360) / 12 - 90) * (Math.PI / 180);
    const d = [
      `M ${(18 + Math.cos(a0) * 16).toFixed(1)} ${(18 + Math.sin(a0) * 16).toFixed(1)}`,
      `A 16 16 0 0 1 ${(18 + Math.cos(a1) * 16).toFixed(1)} ${(18 + Math.sin(a1) * 16).toFixed(1)}`,
      `L ${(18 + Math.cos(a1) * 9).toFixed(1)} ${(18 + Math.sin(a1) * 9).toFixed(1)}`,
      `A 9 9 0 0 0 ${(18 + Math.cos(a0) * 9).toFixed(1)} ${(18 + Math.sin(a0) * 9).toFixed(1)}`,
      'Z',
    ].join(' ');
    wheelPreview.appendChild(svgNode('path', { d, fill: hsvToHex((i * 360) / 12, 0.92, 0.96) }));
  }
  const centerDot = svgNode('circle', { cx: '18', cy: '18', r: '6', fill: prefs.activeColor });
  wheelPreview.appendChild(centerDot);

  const hueInput = makeRangeInput(
    '0',
    '360',
    '1',
    String(activeHue),
    'studio-range studio-hue-range',
    'Color Hue'
  );
  const savedRow = document.createElement('div');
  savedRow.className = 'studio-saved-swatches';
  const syncSavedRowSelection = (hex: string) => {
    const upper = hex.toUpperCase();
    for (const btn of savedRow.querySelectorAll<HTMLButtonElement>(
      '.studio-saved-swatch[data-saved-swatch]'
    )) {
      const active = btn.dataset.savedSwatch?.toUpperCase() === upper;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    const white = savedRow.querySelector<HTMLButtonElement>('[data-swatch-id="white"]');
    if (white) {
      const isWhite = upper === '#FFFFFF';
      white.classList.toggle('active', isWhite);
      white.setAttribute('aria-pressed', isWhite ? 'true' : 'false');
    }
  };

  const sbGrid = document.createElement('div');
  sbGrid.className = 'studio-sb-grid';
  const sbCells: HTMLButtonElement[] = [];
  for (const sample of SB_SAMPLES) {
    const hex = hsvToHex(activeHue, sample.s, sample.v);
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'studio-sb-cell';
    cell.dataset.touchRole = 'primary';
    cell.dataset.hex = hex;
    cell.setAttribute('aria-label', `Select Shade ${hex}`);
    cell.style.setProperty('background-color', hex);
    bindTactileButtonTap(cell, shell, () => {
      const picked = cell.dataset.hex ?? hex;
      centerDot.setAttribute('fill', picked);
      syncSavedRowSelection(picked);
      hooks.onSelectColorHex(picked);
      hooks.onTapFeedback();
    });
    sbGrid.appendChild(cell);
    sbCells.push(cell);
  }

  const updateSbCellsInPlace = (hue: number) => {
    for (let i = 0; i < SB_SAMPLES.length; i++) {
      const hex = hsvToHex(hue, SB_SAMPLES[i].s, SB_SAMPLES[i].v);
      const cell = sbCells[i];
      if (!cell) continue;
      cell.dataset.hex = hex;
      cell.setAttribute('aria-label', `Select Shade ${hex}`);
      cell.style.setProperty('background-color', hex);
    }
  };

  hueInput.addEventListener('input', () => {
    const nextHue = Number(hueInput.value);
    hooks.setActiveHue(nextHue);
    const nextHex = hsvToHex(nextHue, 0.88, 0.94);
    centerDot.setAttribute('fill', nextHex);
    updateSbCellsInPlace(nextHue);
    syncSavedRowSelection(nextHex);
    hooks.onSelectColorHex(nextHex, true);
  });
  hueInput.addEventListener('change', () => {
    const nextHue = Number(hueInput.value);
    const nextHex = hsvToHex(nextHue, 0.88, 0.94);
    syncSavedRowSelection(nextHex);
    hooks.onSelectColorHex(nextHex, false);
    flushPendingPreferences();
  });

  hueRow.append(wheelPreview, hueInput);
  if (!isPhoneViewport()) {
    container.style.setProperty('order', '4');
    setCssProps(colorMixer, {
      display: 'grid',
      'grid-template-columns': 'minmax(200px, 1fr) auto',
      'align-items': 'center',
      gap: '8px 12px',
    });
  }
  colorMixer.append(hueRow, sbGrid);
  if (!isPhoneViewport()) setCssProps(savedRow, { 'grid-column': '1 / -1', 'justify-content': 'center' });
  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'clay-btn studio-save-swatch-btn';
  saveBtn.dataset.touchRole = 'primary';
  saveBtn.setAttribute('aria-label', 'Save Current Color Swatch');
  const plusSvg = svgNode('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: 'btn-svg' });
  plusSvg.appendChild(svgNode('use', { href: '#icon-plus' }));
  saveBtn.appendChild(plusSvg);
  bindTactileButtonTap(saveBtn, shell, () => {
    hooks.onSaveCustomSwatch(prefs.activeColor);
    hooks.onTapFeedback();
    hooks.onRerender();
  });
  savedRow.appendChild(saveBtn);

  const swatches = prefs.savedSwatches.slice(0, 6);
  for (let i = 0; i < 6; i++) {
    const savedHex = swatches[i];
    const swBtn = document.createElement('button');
    swBtn.type = 'button';
    swBtn.dataset.touchRole = 'primary';
    if (!savedHex) {
      swBtn.className = 'studio-saved-swatch is-empty';
      swBtn.disabled = true;
      swBtn.setAttribute('aria-disabled', 'true');
      swBtn.setAttribute('aria-label', `Empty Swatch Slot ${i + 1}`);
      setCssProps(swBtn, {
        background: 'transparent',
        'border-style': 'dashed',
        opacity: '0.5',
        cursor: 'default',
      });
      savedRow.appendChild(swBtn);
      continue;
    }
    const isActive = savedHex.toUpperCase() === prefs.activeColor.toUpperCase();
    swBtn.className = isActive ? 'studio-saved-swatch active' : 'studio-saved-swatch';
    swBtn.dataset.savedSwatch = savedHex;
    swBtn.setAttribute('aria-label', `Saved Color Swatch ${i + 1}`);
    swBtn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    swBtn.style.setProperty('background-color', savedHex);
    bindTactileButtonTap(swBtn, shell, () => {
      hooks.setActiveHue(hexToHsv(savedHex).h);
      hooks.onSelectColorHex(savedHex);
      hooks.onTapFeedback();
      if (isPhoneViewport()) hooks.closePopovers();
      else hooks.onRerender();
    });
    savedRow.appendChild(swBtn);
  }

  const whiteBtn = document.createElement('button');
  whiteBtn.type = 'button';
  const isWhiteActive = prefs.activeColor.toUpperCase() === '#FFFFFF';
  whiteBtn.className = isWhiteActive ? 'swatch-btn active' : 'swatch-btn';
  whiteBtn.dataset.touchRole = 'primary';
  whiteBtn.dataset.swatchId = 'white';
  whiteBtn.dataset.shapeHint = 'diamond';
  whiteBtn.setAttribute('aria-label', 'Paper White');
  whiteBtn.setAttribute('aria-pressed', isWhiteActive ? 'true' : 'false');
  whiteBtn.style.setProperty('background-color', '#FFFFFF');
  bindTactileButtonTap(whiteBtn, shell, () => {
    hooks.onSelectColorHex('#FFFFFF');
    hooks.onTapFeedback();
    if (isPhoneViewport()) hooks.closePopovers();
    else hooks.onRerender();
  });
  savedRow.appendChild(whiteBtn);
  colorMixer.appendChild(savedRow);
  container.appendChild(colorMixer);
}
