import { afterEach, describe, expect, it, vi } from 'vitest';
import { PEN_PALM_COOLDOWN_MS } from '../../src/core/constants';
import {
  PATTERN_TILE_SIZE,
  type PatternTileStroke,
  resolvePatternStrokeSizePx,
} from '../../src/core/pattern-math';
import type { FoldCutOp, StudioPreferences } from '../../src/core/types';
import type { CanvasStack } from '../../src/render/canvas-stack';
import { renderCustomPatternTile } from '../../src/render/pattern-renderer';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import { FoldStudioModal } from '../../src/ui/fold-studio-ui';
import { PatternStudioModal } from '../../src/ui/pattern-maker-ui';
import {
  resolveStickerStrokeWidthPx,
  STICKER_STROKE_WIDTH_PX,
  StickerStudioModal,
} from '../../src/ui/sticker-maker-ui';
import { createStudioToolbarActions, type StudioAppActionHost } from '../../src/ui/studio-app-bindings';
import {
  createStudioModalsContext,
  createStudioPanRailAndCameraSync,
  createStudioPointerController,
  type StudioWiringHost,
} from '../../src/ui/studio-app-wiring';
import { createStudioModals, type StudioModalsContext } from '../../src/ui/studio-modals';
import { buildPointerControllerParams } from '../../src/ui/studio-pref-resolvers';
import { wireStudioViewportLifecycle } from '../../src/ui/studio-viewport-sync';
import {
  createStub2dContext,
  installMockDomEnv,
  MockButtonElement,
  MockCanvasElement,
  MockDialogElement,
  MockDomElement,
  noop,
} from './canvas-test-helpers';
import { createUiDomEnv, RichButton, RichCanvas, RichDialog, RichEl } from './dom-test-helpers';

type Obj = Record<string, unknown>;
type PType = 'pen' | 'touch' | 'mouse';

function mkPtr(type: string, props: Obj = {}): PointerEvent {
  const { timeStamp, ...rest } = props;
  const ev = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    pointerId: 1,
    pointerType: 'pen',
    button: 0,
    buttons: 1,
    clientX: 100,
    clientY: 100,
    width: 12,
    height: 12,
    pressure: 0.5,
    ...rest,
  });
  if (timeStamp !== undefined) Object.defineProperty(ev, 'timeStamp', { value: timeStamp });
  return ev as unknown as PointerEvent;
}

const fire = (t: EventTarget, type: string, id: number, p: PType, x = 100, y = 100, ex: Obj = {}) =>
  t.dispatchEvent(mkPtr(type, { pointerId: id, pointerType: p, clientX: x, clientY: y, ...ex }));

const fireCoalesced = (t: EventTarget, id: number, x: number, y: number, samples: Obj[], ex: Obj = {}) => {
  const ev = mkPtr('pointermove', {
    pointerId: id,
    pointerType: 'pen',
    buttons: 1,
    clientX: x,
    clientY: y,
    ...ex,
  });
  Object.defineProperty(ev, 'getCoalescedEvents', { value: () => samples });
  t.dispatchEvent(ev);
};

function addByIds(map: Map<string, MockDomElement>, ids: string, make: () => MockDomElement) {
  for (const id of ids.split(' ')) map.set(id, make());
}

function createTrackingCanvas(size = 512) {
  const canvas = Object.assign(new MockCanvasElement(), { width: size, height: size });
  const rect = { left: 0, top: 0, width: size, height: size, right: size, bottom: size };
  canvas.getBoundingClientRect = () => rect;
  const draws: Array<{ op: string; gco: string; fillStyle: string; lineWidth: number; r?: number }> = [];
  const stats = { clears: 0, drawImages: 0 };
  const s = { gco: 'source-over', strokeStyle: '', fillStyle: '', lineWidth: 1, r: 0 };
  const ctx = createStub2dContext({
    canvas,
    restore: () => (s.gco = 'source-over'),
    clearRect: () => (stats.clears += 1),
    drawImage: () => (stats.drawImages += 1),
    arc: (_x: number, _y: number, r: number) => (s.r = r),
    fill: () =>
      draws.push({ op: 'fill', gco: s.gco, fillStyle: s.fillStyle, lineWidth: s.lineWidth, r: s.r }),
    stroke: () => draws.push({ op: 'stroke', gco: s.gco, fillStyle: s.strokeStyle, lineWidth: s.lineWidth }),
  });
  for (const [k, p] of [
    ['globalCompositeOperation', 'gco'],
    ['strokeStyle', 'strokeStyle'],
    ['fillStyle', 'fillStyle'],
    ['lineWidth', 'lineWidth'],
  ] as const) {
    Object.defineProperty(ctx, k, { configurable: true, get: () => s[p], set: (v: never) => (s[p] = v) });
  }
  canvas.getContext = () => ctx as never;
  return {
    canvas,
    draws,
    getClearCount: () => stats.clears,
    getDrawImageCount: () => stats.drawImages,
    resetStats: () => {
      draws.length = 0;
      stats.clears = 0;
      stats.drawImages = 0;
    },
  };
}

describe('Stage 2b: Studio App Hover Preview Wiring & Craft Studio Stylus Parity', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('wires Studio App ActiveBrushParams, P0-2 overlay blocking, reducedMotion, layout invalidation, and modal/tool hooks', async () => {
    const env = createUiDomEnv(1024, 768);
    try {
      const shell = env.addEl(new RichEl('div'), 'app-shell');
      shell.dataset.strokeActive = 'false';
      const stage = env.addEl(new RichEl('section'), 'canvas-stage', shell);
      const viewportGrid = Object.assign(new RichEl('div'), { className: 'paper-viewport-grid' });
      const paperMat = Object.assign(new RichEl('div'), { className: 'paper-mat' });
      const matRect = { left: 100, top: 60, width: 800, height: 600, right: 900, bottom: 660 };
      paperMat.getBoundingClientRect = () => matRect;
      viewportGrid.getBoundingClientRect = () => matRect;
      const canvas = env.addEl(new RichCanvas(), 'studio-canvas', paperMat);
      canvas.width = 800;
      canvas.height = 600;
      canvas.getBoundingClientRect = () => matRect;
      viewportGrid.appendChild(paperMat);
      stage.appendChild(viewportGrid);

      const dockedIds = ['color-tray-popover', 'desk-menu-popover'];
      const floatingIds =
        'brush-popover addons-popover paper-popover shapes-popover symmetry-popover layers-popover sticker-studio-drawer tier-color-controls'.split(
          ' '
        );
      const overlayEls = new Map<string, RichEl>();
      for (const id of [...dockedIds, ...floatingIds]) {
        const el = env.addEl(new RichEl('div'), id, shell);
        el.hidden = !dockedIds.includes(id);
        overlayEls.set(id, el);
      }
      const openDlg = env.addEl(new RichDialog(), 'gallery-dialog', shell);

      let prefs: StudioPreferences = {
        ...createDefaultPreferences(),
        tier: 'studio',
        activeTool: 'crayon',
        brushSizePx: 26,
        toolEdges: { eraser: 'soft', marker: 'sharp' },
        reducedMotion: false,
      };
      let paletteTab: 'brights' | 'softs' | 'mix' = 'brights';
      let stickerDrawerOpen = false;
      let zoom = 1;
      let onCameraChange: (() => void) | undefined;

      const fakeStack = new Proxy(
        {
          stickers: new StickerLayerManager(),
          getSelectedStickerId: () => null,
          clientToLogical: (cx: number, cy: number) => ({
            x: ((cx - matRect.left) / matRect.width) * 1600,
            y: ((cy - matRect.top) / matRect.height) * 1200,
          }),
          getDimensions: () => ({ width: 1600, height: 1200 }),
          getSheetClientRect: () => matRect,
          getDisplayCanvas: () => canvas,
          getZoom: () => zoom,
          getPan: () => ({ x: 0, y: 0 }),
          setZoom: (z: number) => {
            zoom = z;
            onCameraChange?.();
          },
          getActiveStrokeCount: () => 0,
          getActiveColoringPageId: () => null,
          getActiveLayerIndex: () => 0,
          getLayerCount: () => 3,
          getLayerVisibility: () => [true, true, true],
          getLayerHasPixels: () => [false, false, false],
          getLayerOpacities: () => [1, 1, 1],
          getLayerBlendModes: () => ['source-over', 'source-over', 'source-over'],
          getLayerCanvases: () => [],
          getActivePaper: () => 'warm_ivory' as const,
          getActivePatternId: () => null,
          getSymmetryMode: () => 'none' as const,
          isLineArtVisible: () => true,
          canUndo: () => false,
          canRedo: () => false,
          syncDisplayViewportSize: () => false,
          setPaper: () => 'pushed',
          history: { getCursor: () => 0, getActiveCommands: () => [] },
          set onCameraChange(fn: (() => void) | undefined) {
            onCameraChange = fn;
          },
          get onCameraChange() {
            return onCameraChange;
          },
        } as Record<string, unknown>,
        { get: (t, k: string) => (k in t ? t[k] : noop) }
      ) as unknown as CanvasStack;

      // 1. ActiveBrushParams populates reducedMotion & eraserBrushEdge per tier
      const sp = buildPointerControllerParams(prefs, fakeStack);
      expect([sp.tool, sp.brushEdge, sp.eraserBrushEdge, sp.reducedMotion]).toEqual([
        'crayon',
        'sharp',
        'soft',
        false,
      ]);
      const pp = buildPointerControllerParams({ ...prefs, tier: 'play', reducedMotion: true }, fakeStack);
      expect([pp.eraserBrushEdge, pp.reducedMotion]).toEqual(['sharp', true]);

      const hideSpy = vi.fn();
      const refreshSpy = vi.fn();
      const invalidateSpy = vi.fn();
      const noopAsync = async () => undefined;

      const wiringHost = new Proxy(
        {
          db: {},
          sound: { playButtonTap: noop, playBucketPop: noop, playBrushFoley: noop, unlockSync: noop },
          haptics: { trigger: noop },
          stack: fakeStack,
          session: { getVisibleCustomPatterns: () => [], ensureCustomAssetsHydrated: noopAsync },
          shell,
          canvas,
          stage,
          viewportGrid,
          paperMat,
          getPrefs: () => prefs,
          setPrefs: (next: StudioPreferences) => (prefs = next),
          getMode: () => 'draw',
          getPaletteTab: () => paletteTab,
          setPaletteTab: (t: 'brights' | 'softs' | 'mix') => (paletteTab = t),
          getPreviousDrawingTool: () => 'crayon',
          getLastFillPan: () => ({ x: 0, y: 0 }),
          getLastActiveSymmetry: () => 'mirror_x',
          getActiveArtworkId: () => 'art-1',
          getStoredCommandCount: () => 0,
          getModals: () => ({
            stickerStudio: { isOpen: () => stickerDrawerOpen, close: noop, open: noop },
            galleryView: { open: noopAsync },
            tierController: { sync: noop },
          }),
          getNotebooks: () => ({ flushIfDirty: noopAsync }),
          getPanRailCtrl: () => ({ setGestureActive: noop }),
          getStickerInteraction: () => ({}),
          getShapeInteraction: () => ({
            isArmed: () => false,
            getDragMode: () => 'grow',
            ensureArmedDefault: () => false,
          }),
          closePopovers: () => false,
          closeDesktopMixIfOpen: () => false,
          hideHoverPreview: hideSpy,
          refreshHoverPreview: refreshSpy,
          invalidateHoverLayout: invalidateSpy,
        } as Record<string, unknown>,
        { get: (t, k: string) => (k in t ? t[k] : noopAsync) }
      ) as unknown as StudioWiringHost;

      // 2. P0-2: Docked tablet/desktop trays NEVER hide hover; floating overlays, phone trays, Mix, drawer, dialogs & reducedMotion DO hide hover
      const ctrl = createStudioPointerController(wiringHost);
      const hover = () => {
        fire(canvas, 'pointermove', 10, 'pen', 400, 300, { buttons: 0, pressure: 0 });
        env.flushRaf(2);
      };
      const isHidden = () => paperMat.querySelector('#stylus-hover-cursor')?.hidden;

      hover();
      expect(isHidden()).toBe(false);

      const brushPop = overlayEls.get('brush-popover');
      if (brushPop) brushPop.hidden = false;
      hover();
      expect(isHidden()).toBe(true);
      if (brushPop) brushPop.hidden = true;

      paletteTab = 'mix';
      hover();
      expect(isHidden()).toBe(true);
      paletteTab = 'brights';

      stickerDrawerOpen = true;
      hover();
      expect(isHidden()).toBe(true);
      stickerDrawerOpen = false;

      openDlg.showModal();
      hover();
      expect(isHidden()).toBe(true);
      openDlg.close();

      env.setViewport(390, 844);
      hover();
      expect(isHidden()).toBe(true);
      env.setViewport(1024, 768);

      prefs.reducedMotion = true;
      hover();
      expect(isHidden()).toBe(true);
      prefs.reducedMotion = false;
      hover();
      expect(isHidden()).toBe(false);

      // 3. Camera/pan-rail, orientation, gallery & viewport lifecycle hooks
      const panCtrl = createStudioPanRailAndCameraSync(wiringHost);
      fakeStack.setZoom(2, 10, 10);
      expect(invalidateSpy).toHaveBeenCalled();
      const invBeforeOrient = invalidateSpy.mock.calls.length;
      const modalsCtx = createStudioModalsContext(wiringHost);
      modalsCtx.setOrientation('portrait');
      expect(invalidateSpy.mock.calls.length).toBeGreaterThan(invBeforeOrient);
      await modalsCtx.openGalleryModal();
      expect(hideSpy).toHaveBeenCalled();

      let stickerVisCb: ((open: boolean) => void) | undefined;
      let guardResizeCb: (() => void) | undefined;
      const vpLife = wireStudioViewportLifecycle({
        shell: shell as unknown as HTMLElement,
        paperMat: paperMat as unknown as HTMLElement,
        viewportGrid: viewportGrid as unknown as HTMLElement,
        rack: new RichEl('div') as unknown as HTMLElement,
        stack: fakeStack,
        getPrefs: () => prefs,
        getStoredCommandCount: () => 0,
        getPrevMetrics: () => ({ innerWidth: 800, innerHeight: 600, coverRatio: 1 }),
        setPrevMetrics: noop,
        isStickerDrawerOpen: () => stickerDrawerOpen,
        setStickerVisibilityCb: (cb) => (stickerVisCb = cb),
        isSheetLoading: () => false,
        onEmptyColoringOrientationChange: noop,
        onExpandedArtboard: noop,
        onViewportClassCheck: noop,
        syncPanRail: () => false,
        syncColoringUi: noop,
        onEscape: noop,
        onHideFlush: noop,
        onStickerDrawerOpen: hideSpy,
        onLayoutInvalidated: invalidateSpy,
        installGuard: (onResize) => {
          guardResizeCb = onResize;
          return { dispose: noop };
        },
      });
      const hBeforeDrawer = hideSpy.mock.calls.length;
      const invBeforeDrawer = invalidateSpy.mock.calls.length;
      stickerVisCb?.(true);
      stickerVisCb?.(false);
      const invBeforeResize = invalidateSpy.mock.calls.length;
      guardResizeCb?.();
      expect([
        hideSpy.mock.calls.length === hBeforeDrawer + 1,
        invalidateSpy.mock.calls.length > invBeforeDrawer,
        invalidateSpy.mock.calls.length > invBeforeResize,
      ]).toEqual([true, true, true]);

      // 4. Toolbar actions & modals hide/refresh hover preview
      const actions = createStudioToolbarActions(
        new Proxy(
          {
            shell,
            sound: { playButtonTap: noop, playBucketPop: noop, playClearWhoosh: noop },
            haptics: { trigger: noop },
            stack: fakeStack,
            session: { ensureCustomAssetsHydrated: noopAsync },
            foldStudio: { open: noop },
            stickerStudio: { isOpen: () => false, close: noop, open: noop },
            tierController: { renderBrushControls: noop, renderLayersPopover: noop },
            getPrefs: () => prefs,
            closePopovers: () => false,
            hasSheetContent: () => false,
            hideHoverPreview: hideSpy,
            refreshHoverPreview: refreshSpy,
          } as Obj,
          { get: (t, k: string) => (k in t ? t[k] : noopAsync) }
        ) as unknown as StudioAppActionHost
      );
      const h0 = hideSpy.mock.calls.length;
      actions.onOpenFoldStudio();
      actions.onOpenCurrentReplay?.();
      actions.onBeforeOpenClear?.();
      actions.onNewSheet();
      expect(hideSpy.mock.calls.length).toBe(h0 + 4);
      const r0 = refreshSpy.mock.calls.length;
      actions.onSelectSizePreset('l');
      actions.onSelectRainbowSub('glitter');
      actions.onSelectPaperStock('starry_midnight');
      expect(refreshSpy.mock.calls.length).toBe(r0 + 3);

      const dlgs =
        'coloring-picker-dialog fold-studio-dialog pattern-studio-dialog replay-dialog parent-gate-dialog';
      const cvs = 'fold-preview-canvas sticker-draw-canvas pattern-draw-canvas pattern-tiled-preview';
      const btns =
        'btn-close-coloring-picker btn-fold-scissors btn-fold-undo btn-fold-commit btn-close-fold-studio btn-sticker-tab-pack btn-sticker-tab-own btn-sticker-clear btn-sticker-commit btn-close-sticker-studio btn-close-pattern-studio btn-pattern-clear btn-pattern-commit btn-parent-gate';
      const divs =
        'coloring-pages-grid fold-mode-tabs fold-punch-row fold-paper-row symmetry-popover-grid sticker-pack-pane sticker-own-pane sticker-theme-tabs sticker-gallery-grid sticker-color-row pattern-color-row gallery-dialog-card replay-dialog-card parent-gate-card';
      for (const id of dlgs.split(' ')) env.addEl(new RichDialog(), id, shell);
      for (const id of cvs.split(' ')) env.addEl(new RichCanvas(), id, shell);
      for (const id of btns.split(' ')) env.addEl(new RichButton(), id, shell);
      for (const id of divs.split(' ')) env.addEl(new RichEl('div'), id, shell);

      const bundle = createStudioModals(modalsCtx as StudioModalsContext);
      const hBeforeGate = hideSpy.mock.calls.length;
      bundle.parentGate.open();
      expect(hideSpy.mock.calls.length).toBeGreaterThan(hBeforeGate);
      bundle.parentGate.close();

      vpLife.dispose();
      panCtrl.dispose();
      ctrl.dispose();
    } finally {
      env.restore();
    }
  });

  it('Sticker Maker: palm rejection, pen preemption with zero stray marks, pressure width (p=0.5 identity), hardware erase + P1-5 blank guard, stuck hover & Safari 27.2 lostpointercapture', () => {
    let nowMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    expect(resolveStickerStrokeWidthPx(0.5, false)).toBe(STICKER_STROKE_WIDTH_PX);
    expect(resolveStickerStrokeWidthPx(0.1, false)).toBeCloseTo(STICKER_STROKE_WIDTH_PX * 0.64, 6);
    expect(resolveStickerStrokeWidthPx(1.0, false)).toBeCloseTo(STICKER_STROKE_WIDTH_PX * 1.45, 6);
    expect(resolveStickerStrokeWidthPx(0.5, true)).toBeCloseTo(STICKER_STROKE_WIDTH_PX * 1.35, 6);

    const shell = new MockDomElement('div');
    const tracked = createTrackingCanvas(512);
    const drawCanvas = tracked.canvas;
    const clearBtn = new MockButtonElement();
    const commitBtn = new MockButtonElement();
    const byId = new Map<string, MockDomElement>([
      ['sticker-studio-drawer', Object.assign(new MockDomElement('section'), { hidden: true })],
      ['sticker-draw-canvas', drawCanvas],
      ['btn-sticker-clear', clearBtn],
      ['btn-sticker-commit', commitBtn],
    ]);
    addByIds(
      byId,
      'sticker-pack-pane sticker-own-pane sticker-theme-tabs sticker-gallery-grid sticker-color-row',
      () => new MockDomElement('div')
    );
    addByIds(
      byId,
      'btn-sticker-tab-pack btn-sticker-tab-own btn-close-sticker-studio',
      () => new MockButtonElement()
    );

    const createdCanvases: MockCanvasElement[] = [];
    const env = installMockDomEnv({ byId, onCreateCanvas: (c) => createdCanvases.push(c) });
    try {
      const modal = new StickerStudioModal(shell as unknown as HTMLElement, {
        onSelectCuratedSticker: noop,
        onCreateCustomSticker: noop,
        onTapFeedback: noop,
      });
      modal.open('studio');
      modal.setSubTab('own');
      const priv = modal as unknown as { activePointerId: number | null };

      // Defense: contextmenu, auxclick, stylus touchstart prevented
      const ctxEv = new Event('contextmenu', { cancelable: true });
      const auxEv = new Event('auxclick', { cancelable: true });
      const stylusTouch = Object.assign(new Event('touchstart', { cancelable: true }), {
        changedTouches: [{ touchType: 'stylus' }],
      });
      drawCanvas.dispatchEvent(ctxEv);
      drawCanvas.dispatchEvent(auxEv);
      drawCanvas.dispatchEvent(stylusTouch);
      expect([ctxEv.defaultPrevented, auxEv.defaultPrevented, stylusTouch.defaultPrevented]).toEqual([
        true,
        true,
        true,
      ]);

      // Reject mouse right-click, aux pen buttons, mid-air barrel hover, and palm geometry
      tracked.resetStats();
      fire(drawCanvas, 'pointerdown', 1, 'mouse', 100, 100, { button: 2, buttons: 2 });
      fire(drawCanvas, 'pointerdown', 2, 'pen', 100, 100, { button: 3, buttons: 8 });
      fire(drawCanvas, 'pointerdown', 3, 'pen', 100, 100, { button: 2, buttons: 2, pressure: 0 });
      fire(drawCanvas, 'pointerdown', 4, 'touch', 100, 100, { width: 112, height: 40 });
      expect([priv.activePointerId, tracked.draws.length, commitBtn.disabled]).toEqual([null, 0, true]);

      // P1-5 mandatory: Hardware erase on blank canvas MUST NOT set #hasDrawnInk = true
      fire(drawCanvas, 'pointerdown', 5, 'pen', 100, 100, { button: 5, buttons: 32, pressure: 0.6 });
      fire(drawCanvas, 'pointermove', 5, 'pen', 160, 160, { buttons: 32, pressure: 0.7 });
      fire(env.winTarget, 'pointerup', 5, 'pen', 160, 160, { buttons: 0, pressure: 0 });
      expect([commitBtn.disabled, clearBtn.disabled, tracked.draws.length]).toEqual([true, true, 0]);

      // 400ms palm cooldown blocks touch; unowned hover NEVER refreshes cooldown
      nowMs += 200;
      fire(drawCanvas, 'pointerdown', 6, 'touch', 80, 80, { width: 16, height: 16 });
      expect([priv.activePointerId, commitBtn.disabled]).toEqual([null, true]);
      nowMs += 150;
      fire(drawCanvas, 'pointermove', 99, 'pen', 100, 100, { buttons: 0, pressure: 0 });
      nowMs += PEN_PALM_COOLDOWN_MS - 300;
      fire(drawCanvas, 'pointerdown', 7, 'touch', 80, 80, { width: 16, height: 16 });
      expect([priv.activePointerId, commitBtn.disabled]).toEqual([7, false]);

      // Pen preempting resting touch clears stray palm mark cleanly, draws exact p=0.5 + coalesced pressure widths
      tracked.resetStats();
      fire(drawCanvas, 'pointerdown', 8, 'pen', 120, 120, { button: 0, buttons: 1, pressure: 0.5 });
      expect([tracked.getClearCount(), priv.activePointerId, tracked.draws[0]?.lineWidth]).toEqual([
        1,
        8,
        STICKER_STROKE_WIDTH_PX,
      ]);

      fireCoalesced(
        drawCanvas,
        8,
        200,
        200,
        [
          { pointerId: 8, pointerType: '', clientX: 150, clientY: 150, pressure: 0.2 },
          { pointerId: 8, pointerType: '', clientX: 175, clientY: 175, pressure: 0 },
          { clientX: 200, clientY: 200, pressure: 0.9 },
        ],
        { pressure: 0 }
      );
      expect(tracked.draws[1]?.lineWidth).toBeCloseTo(resolveStickerStrokeWidthPx(0.2, false), 5);
      expect(tracked.draws[2]?.lineWidth).toBeCloseTo(resolveStickerStrokeWidthPx(0.2, false), 5);
      expect(tracked.draws[3]?.lineWidth).toBeCloseTo(resolveStickerStrokeWidthPx(0.9, false), 5);

      // Safari 27.2 (0, 0) lostpointercapture ignored; window pointerup ends cleanly
      fire(drawCanvas, 'lostpointercapture', 8, 'pen', 0, 0);
      expect(priv.activePointerId).toBe(8);
      fire(env.winTarget, 'pointerup', 8, 'pen', 200, 200, { buttons: 0, pressure: 0 });
      expect(priv.activePointerId).toBeNull();

      // Hardware barrel erase on inked canvas uses destination-out at 1.35x width; stuck-hover ends stroke
      tracked.resetStats();
      fire(drawCanvas, 'pointerdown', 9, 'pen', 180, 180, { button: 2, buttons: 3, pressure: 0.5 });
      expect(tracked.draws[0]?.gco).toBe('destination-out');
      expect(tracked.draws[0]?.lineWidth).toBeCloseTo(STICKER_STROKE_WIDTH_PX * 1.35, 5);
      fire(drawCanvas, 'pointermove', 9, 'pen', 190, 190, { buttons: 0, pressure: 0 });
      expect(priv.activePointerId).toBeNull();

      // Touch on inked canvas snapshots backup canvas and pen preemption restores & zeroes backup cleanly
      nowMs += PEN_PALM_COOLDOWN_MS + 50;
      const beforeTouchBackup = createdCanvases.length;
      fire(drawCanvas, 'pointerdown', 10, 'touch', 90, 90);
      expect(createdCanvases.length).toBeGreaterThan(beforeTouchBackup);
      const drawImgsBefore = tracked.getDrawImageCount();
      fire(drawCanvas, 'pointerdown', 11, 'pen', 130, 130, { button: 0, buttons: 1 });
      expect(tracked.getDrawImageCount()).toBeGreaterThan(drawImgsBefore);
      expect(createdCanvases.slice(beforeTouchBackup).every((c) => c.width === 0 && c.height === 0)).toBe(
        true
      );
      fire(env.winTarget, 'pointerup', 11, 'pen', 130, 130, { buttons: 0, pressure: 0 });
    } finally {
      env.restore();
    }
  });

  it('Pattern Maker: palm rejection, pen preemption redraw, live-vs-tile interpolated pressure parity, P1-5 blank erase guard, undo & bg switch, and Safari 27.2 guards', () => {
    let nowMs = 2000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    const shell = new MockDomElement('div');
    const dialog = new MockDialogElement();
    const tracked = createTrackingCanvas(PATTERN_TILE_SIZE);
    const drawCanvas = tracked.canvas;
    const undoBtn = new MockButtonElement();
    const commitBtn = new MockButtonElement();
    const bgRow = new MockDomElement('div');
    const byId = new Map<string, MockDomElement>([
      ['pattern-studio-dialog', dialog],
      ['pattern-draw-canvas', drawCanvas],
      ['pattern-tiled-preview', new MockCanvasElement()],
      ['pattern-color-row', new MockDomElement('div')],
      ['pattern-bg-row', bgRow],
      ['pattern-tiling-row', new MockDomElement('div')],
      ['btn-close-pattern-studio', new MockButtonElement()],
      ['btn-pattern-undo', undoBtn],
      ['btn-pattern-clear', new MockButtonElement()],
      ['btn-pattern-commit', commitBtn],
    ]);

    const tileArcLog: Array<{ r: number; fillStyle: string }> = [];
    const env = installMockDomEnv({
      width: 1280,
      height: 800,
      byId,
      onCreateCanvas: (c) => {
        let curFill = '';
        const baseGet = c.getContext.bind(c);
        c.getContext = () => {
          const ctx = baseGet();
          Object.defineProperty(ctx, 'fillStyle', {
            configurable: true,
            get: () => curFill,
            set: (v: string) => {
              curFill = v;
            },
          });
          ctx.arc = (_x: number, _y: number, r: number) => tileArcLog.push({ r, fillStyle: curFill });
          return ctx;
        };
      },
    });
    try {
      const modal = new PatternStudioModal(shell as unknown as HTMLElement, {
        onCommit: noop,
        onTapFeedback: noop,
      });
      modal.open('studio');
      const priv = modal as unknown as { activePointerId: number | null; strokes: PatternTileStroke[] };

      // Reject mouse right-click, aux pen buttons, mid-air barrel hover, palm geometry, & P1-5 blank-tile erase
      fire(drawCanvas, 'pointerdown', 1, 'mouse', 40, 40, { button: 2, buttons: 2 });
      fire(drawCanvas, 'pointerdown', 2, 'pen', 40, 40, { button: 4, buttons: 16 });
      fire(drawCanvas, 'pointerdown', 3, 'pen', 40, 40, { button: 2, buttons: 2, pressure: 0 });
      fire(drawCanvas, 'pointerdown', 4, 'touch', 40, 40, { width: 120, height: 30 });
      fire(drawCanvas, 'pointerdown', 5, 'pen', 40, 40, { button: 5, buttons: 32, pressure: 0.6 });
      fire(drawCanvas, 'pointerdown', 6, 'pen', 40, 40, { button: 2, buttons: 3, pressure: 0.6 });
      expect([priv.activePointerId, priv.strokes.length, commitBtn.disabled]).toEqual([null, 0, true]);

      // Pen preemption of active touch aborts #activeStroke AND calls #redrawBoth() (0 stray pixels); hover never refreshes cooldown
      nowMs += 200;
      fire(drawCanvas, 'pointermove', 99, 'pen', 50, 50, { buttons: 0, pressure: 0 });
      nowMs += PEN_PALM_COOLDOWN_MS - 150;
      fire(drawCanvas, 'pointerdown', 7, 'touch', 40, 40);
      expect(priv.activePointerId).toBe(7);
      tracked.resetStats();
      fire(drawCanvas, 'pointerdown', 8, 'pen', 30, 60, { button: 0, buttons: 1, pressure: 0.2 });
      expect([tracked.getClearCount(), priv.activePointerId]).toEqual([1, 8]);

      // Coalesced pressure move: live #stampLiveDab radii match renderCustomPatternTile bit-for-bit!
      fireCoalesced(
        drawCanvas,
        8,
        140,
        60,
        [
          { pointerId: 8, pointerType: '', clientX: 85, clientY: 60, pressure: 0.55 },
          { clientX: 140, clientY: 60, pressure: 0.9 },
        ],
        { pressure: 0.9 }
      );
      const liveRadii = tracked.draws.filter((d) => d.op === 'fill').map((d) => d.r ?? 0);

      // Safari 27.2 (0, 0) lostpointercapture ignored; window pointerup commits cleanly
      fire(drawCanvas, 'lostpointercapture', 8, 'pen', 0, 0);
      expect(priv.activePointerId).toBe(8);
      fire(env.winTarget, 'pointerup', 8, 'pen', 140, 60, { buttons: 0, pressure: 0 });
      expect([priv.activePointerId, priv.strokes.length]).toEqual([null, 1]);
      expect(priv.strokes[0]?.points.map((pt) => pt.p)).toEqual([0.2, 0.55, 0.9]);

      tileArcLog.length = 0;
      const built = renderCustomPatternTile('grid', '#FCF9F2', priv.strokes, PATTERN_TILE_SIZE);
      built.width = 0;
      built.height = 0;
      expect(liveRadii).toEqual(tileArcLog.map((a) => a.r));
      expect(resolvePatternStrokeSizePx(22, 0.5)).toBe(22);

      // Hardware erase on non-blank tile stamps bgHex, handles stuck-hover commit, adapts on bg switch & undoes cleanly
      tracked.resetStats();
      fire(drawCanvas, 'pointerdown', 9, 'pen', 80, 60, { button: 2, buttons: 3, pressure: 0.5 });
      expect(tracked.draws.some((d) => d.fillStyle === '#FCF9F2')).toBe(true);
      fire(drawCanvas, 'pointermove', 9, 'pen', 90, 60, { buttons: 0, pressure: 0 });
      expect([priv.activePointerId, priv.strokes.length, priv.strokes[1]?.erase]).toEqual([null, 2, true]);

      tileArcLog.length = 0;
      bgRow.children.find((el) => el.dataset.patternBg === 'night')?.dispatchEvent(new Event('click'));
      expect(tileArcLog.some((a) => a.fillStyle === '#1E2542')).toBe(true);
      undoBtn.dispatchEvent(new Event('click'));
      expect(priv.strokes).toHaveLength(1);
    } finally {
      env.restore();
    }
  });

  it('Fold Cutout: palm rejection, coalesced scissor snips, button===2/barrel ignore, P1-5 eraser_tail single undo + immediate return, pen preemption & Safari 27.2 guards', () => {
    let nowMs = 3000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    const shell = new MockDomElement('div');
    const dialog = new MockDialogElement();
    const previewCanvas = new MockCanvasElement();
    previewCanvas.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 420,
      height: 420,
      right: 420,
      bottom: 420,
    });
    const scissorsBtn = new MockButtonElement();
    const byId = new Map<string, MockDomElement>([
      ['fold-studio-dialog', dialog],
      ['fold-preview-canvas', previewCanvas],
      ['fold-live-unfolded-canvas', new MockCanvasElement()],
      ['btn-fold-scissors', scissorsBtn],
    ]);
    addByIds(
      byId,
      'fold-live-col fold-status-hint fold-mode-tabs fold-punch-row fold-paper-row',
      () => new MockDomElement('div')
    );
    addByIds(byId, 'btn-fold-undo btn-fold-commit btn-close-fold-studio', () => new MockButtonElement());

    const env = installMockDomEnv({ width: 1024, height: 768, byId });
    try {
      const modal = new FoldStudioModal(shell as unknown as HTMLElement, {
        onCommit: () => true,
        onTapFeedback: noop,
        onCutFeedback: noop,
      });
      modal.open('studio');
      const priv = modal as unknown as { activePointerId: number | null; ops: FoldCutOp[] };

      const ctxEv = new Event('contextmenu', { cancelable: true });
      const auxEv = new Event('auxclick', { cancelable: true });
      previewCanvas.dispatchEvent(ctxEv);
      previewCanvas.dispatchEvent(auxEv);
      expect([ctxEv.defaultPrevented, auxEv.defaultPrevented]).toEqual([true, true]);

      // Punch mode: reject palm geometry, right-click, pen barrel contact/hover, & aux buttons
      fire(previewCanvas, 'pointerdown', 1, 'touch', 220, 200, { width: 115, height: 40 });
      fire(previewCanvas, 'pointerdown', 2, 'mouse', 220, 200, { button: 2, buttons: 2 });
      fire(previewCanvas, 'pointerdown', 3, 'pen', 220, 200, { button: 2, buttons: 3, pressure: 0.5 });
      fire(previewCanvas, 'pointerdown', 4, 'pen', 220, 200, { button: 2, buttons: 2, pressure: 0 });
      fire(previewCanvas, 'pointerdown', 5, 'pen', 220, 200, { button: 3, buttons: 8 });
      expect(priv.ops).toHaveLength(0);

      // Pen punch records cooldown blocking resting touch; unowned hover never refreshes cooldown
      fire(previewCanvas, 'pointerdown', 6, 'pen', 220, 200, { button: 0, buttons: 1 });
      expect(priv.ops).toHaveLength(1);
      nowMs += 150;
      fire(previewCanvas, 'pointerdown', 7, 'touch', 260, 220, { width: 16, height: 16 });
      expect(priv.ops).toHaveLength(1);
      nowMs += 150;
      fire(previewCanvas, 'pointermove', 99, 'pen', 220, 200, { buttons: 0, pressure: 0 });
      nowMs += PEN_PALM_COOLDOWN_MS - 250;
      fire(previewCanvas, 'pointerdown', 8, 'touch', 260, 220, { width: 16, height: 16 });
      expect(priv.ops).toHaveLength(2);
      scissorsBtn.dispatchEvent(new Event('click'));

      // Scissors mode: barrel ignored; P1-5 eraser_tail pops 1 op and returns immediately without starting a snip!
      fire(previewCanvas, 'pointerdown', 9, 'pen', 210, 210, { button: 2, buttons: 3, pressure: 0.5 });
      expect([priv.ops.length, priv.activePointerId]).toEqual([2, null]);
      fire(previewCanvas, 'pointerdown', 10, 'pen', 210, 210, { button: 5, buttons: 32, pressure: 0.5 });
      expect([priv.ops.length, priv.activePointerId]).toEqual([1, null]);

      // Pen preempts resting touch snip; coalesced move + Safari 27.2 lostpointercapture + window pointerup commits snip
      nowMs += PEN_PALM_COOLDOWN_MS + 50;
      fire(previewCanvas, 'pointerdown', 11, 'touch', 200, 160);
      expect(priv.activePointerId).toBe(11);
      fire(previewCanvas, 'pointerdown', 12, 'pen', 200, 120, { button: 0, buttons: 1 });
      expect(priv.activePointerId).toBe(12);

      fireCoalesced(previewCanvas, 12, 300, 220, [
        { clientX: 230, clientY: 150 },
        { clientX: 265, clientY: 185 },
        { clientX: 300, clientY: 220 },
      ]);
      fire(previewCanvas, 'lostpointercapture', 12, 'pen', 0, 0);
      expect(priv.activePointerId).toBe(12);
      fire(env.winTarget, 'pointerup', 12, 'pen', 300, 220, { buttons: 0, pressure: 0 });
      expect([priv.activePointerId, priv.ops.length, priv.ops[1]?.kind]).toEqual([null, 2, 'snip']);

      // Stuck-hover move finishes snip cleanly; eraser_tail via (buttons & 32) also triggers single undo
      fire(previewCanvas, 'pointerdown', 13, 'pen', 210, 140, { button: 0, buttons: 1 });
      fire(previewCanvas, 'pointermove', 13, 'pen', 220, 150, { buttons: 0, pressure: 0 });
      expect(priv.activePointerId).toBeNull();
      fire(previewCanvas, 'pointerdown', 14, 'pen', 210, 210, { button: 0, buttons: 32, pressure: 0.5 });
      expect([priv.ops.length, priv.activePointerId]).toEqual([1, null]);
    } finally {
      env.restore();
    }
  });
});
