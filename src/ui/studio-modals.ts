import type { HapticsController } from '../audio/haptics';
import type { SoundEngine } from '../audio/sound-engine';
import type { StudioCommand, StudioMode, StudioPreferences, StudioTier, SymmetryMode } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import type { CanvasStack } from '../render/canvas-stack';
import { ReplayPlayer } from '../render/replay-player';
import { savePreferences } from '../storage/prefs-store';
import type { StudioDatabase } from '../storage/studio-db';
import type { ArtworkSessionManager } from './artwork-session';
import { ColoringPickerModal } from './coloring-picker';
import {
  closeDeskPopovers,
  createStrokeIcon,
  hexToHsv,
  isPhoneViewport,
  makeRangeInput,
  type PaletteTabId,
  svgNode,
} from './desk-toolbar';
import { FoldStudioModal } from './fold-studio-ui';
import { GalleryView } from './gallery-view';
import { ParentGateModal } from './parent-gate-modal';
import { PatternStudioModal } from './pattern-maker-ui';
import { StickerStudioModal } from './sticker-maker-ui';
import { installStudioDebugApi } from './studio-debug-api';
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
  getPaletteTab: () => PaletteTabId;
  selectActiveColor: (hex: string) => void;
  setTier: (tier: StudioTier) => void;
  setSymmetryMode: (mode: SymmetryMode) => void;
  handleSelectColoringPage: (pageId: string | null) => Promise<void>;
  persistCommand: (cmd: StudioCommand) => Promise<void>;
  syncUndoRedoUi: () => void;
  syncToolUi: () => void;
  syncMuteUi: () => void;
  syncPopoverUi: () => void;
  syncFolioHeader: () => void;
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
    getPaletteTab: ctx.getPaletteTab,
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
    onSelectColorHex: (hex) => ctx.selectActiveColor(hex),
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
    closePopovers: ctx.closePopovers,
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
        ctx.syncFolioHeader();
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
      ctx.syncFolioHeader();
      void ctx.persistCommand(cmd);
    },
    onCreateCustomSticker: (asset) => {
      ctx.stack.registerCustomSticker(asset);
      void ctx.db.saveStickerAsset(asset).catch(() => undefined);
      const cmd = ctx.stack.placeSticker(asset.id, ctx.getPrefs().tier, undefined, undefined, asset.finish);
      bucketPop();
      ctx.syncUndoRedoUi();
      ctx.syncFolioHeader();
      void ctx.persistCommand(cmd);
    },
    onSelectCustomSticker: (asset, finish) => {
      ctx.stack.registerCustomSticker(asset);
      const cmd = ctx.stack.placeSticker(asset.id, ctx.getPrefs().tier, undefined, undefined, finish);
      bucketPop();
      ctx.syncUndoRedoUi();
      ctx.syncFolioHeader();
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
    setHighContrast: (enabled) => {
      ctx.getPrefs().highContrast = enabled;
      ctx.applyBodyPrefs();
    },
    setReducedMotion: (enabled) => {
      ctx.getPrefs().reducedMotion = enabled;
      ctx.applyBodyPrefs();
    },
    setColorShapeHelpers: (enabled) => {
      ctx.getPrefs().colorShapeHelpers = enabled;
      ctx.applyBodyPrefs();
    },
    setLeftHanded: (enabled) => {
      ctx.getPrefs().leftHanded = enabled;
      ctx.applyBodyPrefs();
    },
    getThemePreference: () => ctx.getPrefs().themePreference,
    setThemePreference: (pref) => {
      const p = ctx.getPrefs();
      p.themePreference = pref;
      savePreferences(p);
      ctx.applyBodyPrefs();
    },
    getResolvedTheme: () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'),
    stack: ctx.stack,
    getStoredCommandCount: async () => {
      const replay = await ctx.db.getReplay(extra.getActiveArtworkId());
      return replay ? replay.commands.length : extra.getStoredCommandCount();
    },
    syncUndoRedoUi: ctx.syncUndoRedoUi,
    syncFolioHeader: ctx.syncFolioHeader,
    handleSelectColoringPage: ctx.handleSelectColoringPage,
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
    setActivePatternId: (patternId) => ctx.stack.setActivePattern(patternId),
    fillWithPattern: (patternId, x, y) => {
      const p = ctx.getPrefs();
      const cmd = ctx.stack.applyBucketFill(x, y, p.activeColor, p.tier, false, patternId);
      if (cmd) void ctx.persistCommand(cmd);
      ctx.syncUndoRedoUi();
    },
    openParentGate: () => modals.parentGate.open(),
    getActiveColor: () => ctx.getPrefs().activeColor,
    getBrushOpacity: () => ctx.getPrefs().brushOpacity,
    setBrushOpacity: (alpha) => {
      const p = ctx.getPrefs();
      p.brushOpacity = Math.max(0.1, Math.min(1, alpha));
      savePreferences(p);
      modals.tierController.sync(ctx.getPaletteTab());
    },
    convertDrawingToColoringPage: async () => {
      const count = ctx.stack.convertDrawingToColoringPage();
      ctx.getPrefs().stayInsideLines = true;
      ctx.stack.setStayInsideLines(true);
      if (count > 0) {
        extra.setMode('color');
        ctx.shell.dataset.mode = 'color';
      }
      ctx.syncFolioHeader();
      return count;
    },
    getGalleryCount: async () => (await ctx.db.listArtworks()).length,
    openGallery: async () => {
      await ctx.session.flushSnapshotNow(extra.getActiveArtworkId(), ctx.getPrefs());
      await modals.galleryView.open();
    },
    openTierSwitcher: () => modals.tierController.open(),
    playMovieReplay: async (speed) => {
      await ctx.launchReplayForArtwork(extra.getActiveArtworkId(), speed);
    },
    exportBackupJson: () => ctx.session.exportBackupJson(ctx.getPrefs()),
    importBackupJson: async (json) => {
      const res = await ctx.session.importBackupJson(json, (restored) => {
        ctx.setPrefs(restored);
        ctx.stack.syncTier(restored.tier);
        ctx.applyBodyPrefs();
        extra.syncPaletteTabsUi();
        ctx.renderSwatches();
        ctx.syncFolioHeader();
        modals.tierController.sync(ctx.getPaletteTab());
      });
      await ctx.restoreLatestArtwork();
      return { ok: res.ok, artworks: res.artworks };
    },
    closeAllModals: () => closeAllStudioDialogs(modals, ctx.closePopovers),
  });
}

export function dismissOpenDeskPopoverIfAny(): boolean {
  for (const id of ['paper-popover', 'shapes-popover', 'symmetry-popover', 'layers-popover']) {
    const el = document.getElementById(id);
    if (el && !el.hidden) {
      closeDeskPopovers();
      return true;
    }
  }
  if (isPhoneViewport()) {
    const tray = document.getElementById('color-tray-popover');
    if (tray && !tray.hidden) {
      closeDeskPopovers();
      return true;
    }
  }
  return false;
}

export function findActiveDeskPopoverTrigger(): HTMLElement | null {
  const candidates: ReadonlyArray<readonly [string, () => HTMLElement | null]> = [
    ['paper-popover', () => document.getElementById('btn-paper-sheet')],
    [
      'shapes-popover',
      () => document.getElementById('btn-shapes') ?? document.getElementById('btn-paper-sheet'),
    ],
    [
      'symmetry-popover',
      () => document.getElementById('btn-symmetry') ?? document.getElementById('btn-paper-sheet'),
    ],
    ['layers-popover', () => document.getElementById('btn-layers')],
    ['brush-popover', () => document.querySelector<HTMLElement>('.tool-btn.active')],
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

export interface StickerInteractionController {
  getSelectedStickerId: () => string | null;
  onPointerDown: (pt: { x: number; y: number }) => boolean;
  onDragMove: (pt: { x: number; y: number }) => void;
  onDragEnd: () => void;
  deleteSelected: () => void;
}

export function createStickerInteractionController(ctx: {
  stack: CanvasStack;
  sound: SoundEngine;
  haptics: HapticsController;
  getPrefs: () => StudioPreferences;
  persistCommand: (cmd: StudioCommand) => Promise<void>;
  syncUndoRedoUi: () => void;
  syncColoringUi: () => void;
}): StickerInteractionController {
  let drag: {
    id: string;
    offsetX: number;
    offsetY: number;
    startCx: number;
    startCy: number;
    moved: boolean;
  } | null = null;

  return {
    getSelectedStickerId: () => ctx.stack.getSelectedStickerId(),
    onPointerDown: (pt) => {
      if (ctx.getPrefs().activeTool === 'eyedropper') return false;
      if (ctx.stack.stickers.getInstances().length === 0) return false;
      const hitId = ctx.stack.selectStickerAt(pt.x, pt.y);
      ctx.syncColoringUi();
      if (!hitId) return false;
      const inst = ctx.stack.stickers.getInstanceById(hitId);
      const startCx = inst?.cx ?? pt.x;
      const startCy = inst?.cy ?? pt.y;
      drag = {
        id: hitId,
        offsetX: startCx - pt.x,
        offsetY: startCy - pt.y,
        startCx,
        startCy,
        moved: false,
      };
      ctx.sound.playButtonTap();
      ctx.haptics.trigger('tap');
      return true;
    },
    onDragMove: (pt) => {
      if (!drag) return;
      const nextCx = Math.round(pt.x + drag.offsetX);
      const nextCy = Math.round(pt.y + drag.offsetY);
      if (Math.hypot(nextCx - drag.startCx, nextCy - drag.startCy) >= 1) {
        drag.moved = true;
      }
      ctx.stack.transformSelectedSticker(nextCx, nextCy, { recordCommand: false });
    },
    onDragEnd: () => {
      const current = drag;
      drag = null;
      if (!current?.moved) return;
      const inst = ctx.stack.stickers.getInstanceById(current.id);
      if (!inst) return;
      const cmd = ctx.stack.transformSelectedSticker(inst.cx, inst.cy, {
        tier: ctx.getPrefs().tier,
        recordCommand: true,
      });
      if (cmd) {
        ctx.syncUndoRedoUi();
        void ctx.persistCommand(cmd);
      }
    },
    deleteSelected: () => {
      const cmd = ctx.stack.deleteSelectedSticker(ctx.getPrefs().tier);
      if (cmd) {
        void ctx.persistCommand(cmd);
        ctx.syncUndoRedoUi();
        ctx.syncColoringUi();
        ctx.sound.playClearWhoosh();
        ctx.haptics.trigger('undo');
      }
    },
  };
}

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
    onSelectColorHex: (hex: string) => void;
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
  const sbGrid = document.createElement('div');
  sbGrid.className = 'studio-sb-grid';

  const renderSbCells = (hue: number) => {
    sbGrid.innerHTML = '';
    for (const sample of SB_SAMPLES) {
      const hex = hsvToHex(hue, sample.s, sample.v);
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'studio-sb-cell';
      cell.dataset.touchRole = 'primary';
      cell.setAttribute('aria-label', `Select Shade ${hex}`);
      cell.style.setProperty('background-color', hex);
      bindTactileButtonTap(cell, shell, () => {
        centerDot.setAttribute('fill', hex);
        hooks.onSelectColorHex(hex);
        hooks.onTapFeedback();
      });
      sbGrid.appendChild(cell);
    }
  };

  hueInput.addEventListener('input', () => {
    const nextHue = Number(hueInput.value);
    hooks.setActiveHue(nextHue);
    const nextHex = hsvToHex(nextHue, 0.88, 0.94);
    centerDot.setAttribute('fill', nextHex);
    renderSbCells(nextHue);
    hooks.onSelectColorHex(nextHex);
  });

  hueRow.append(wheelPreview, hueInput);
  renderSbCells(activeHue);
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

  const savedRow = document.createElement('div');
  savedRow.className = 'studio-saved-swatches';
  if (!isPhoneViewport()) setCssProps(savedRow, { 'grid-column': '1 / -1', 'justify-content': 'center' });
  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'clay-btn studio-save-swatch-btn';
  saveBtn.dataset.touchRole = 'primary';
  saveBtn.setAttribute('aria-label', 'Save Current Color Swatch');
  if (!isPhoneViewport())
    setCssProps(saveBtn, { width: '56px', height: '56px', 'min-width': '56px', 'min-height': '56px' });
  saveBtn.appendChild(createStrokeIcon([['path', { d: 'M12 5v14M5 12h14' }]], '2.5'));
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
