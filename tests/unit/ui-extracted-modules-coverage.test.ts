import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIZE_PEBBLE_PX } from '../../src/core/brush-math';
import { PinchGestureController } from '../../src/input/pinch-gesture-controller';
import * as PtrHelp from '../../src/input/pointer-helpers';
import * as PtrOps from '../../src/input/pointer-lifecycle-ops';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import { renderLayersPopoverView } from '../../src/ui/layers-popover-view';
import { DEFAULT_PATTERN_SWATCH_ID } from '../../src/ui/pattern-picker-popover';
import { IDLE_RESUME_THRESHOLD_MS, IDLE_RESUME_WINDOW_MS } from '../../src/ui/pwa-update-lifecycle';
import { createStickerInteractionController } from '../../src/ui/sticker-interaction';
import * as AppHelp from '../../src/ui/studio-app-helpers';
import { renderStudioColorMixer } from '../../src/ui/studio-color-mixer';
import { hydrateStudioDialogShells } from '../../src/ui/studio-dialog-shells';
import * as Prefs from '../../src/ui/studio-pref-resolvers';
import * as VpSync from '../../src/ui/studio-viewport-sync';
import { renderTierBrushControlsView } from '../../src/ui/tier-brush-controls-view';
import { noop } from './canvas-test-helpers';
import * as Dom from './dom-test-helpers';

const cleanups: Array<() => void> = [];
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b);
const n = (fn: { mock: { calls: unknown[] } }) => fn.mock.calls.length;
const q = (el: Dom.RichEl, s: string) => el.querySelector(s);
const qAll = (el: Dom.RichEl, s: string) => el.querySelectorAll(s);
const click = (el: Dom.RichEl | null | undefined) => el?.dispatchEvent(new Event('click'));
const clickAll = (el: Dom.RichEl, csv: string) => csv.split('|').map((s) => click(q(el, s)));
const mkPrefs = (p: Record<string, unknown> = {}) => Object.assign(createDefaultPreferences(), p);
const rect = (width: number, height: number, left = 0, top = 0) => ({ left, top, width, height });
type MockFn = ReturnType<typeof vi.fn<(...a: unknown[]) => unknown>>;
const fnMap = (csv: string) =>
  Object.fromEntries(csv.split(',').map((k) => [k, vi.fn()])) as Record<string, MockFn>;
const pEv = (t: string, p = {}) => Object.assign(new Event(t), { pointerId: 1, clientX: 40 }, p) as never;
const withNoop = (o: Record<string, unknown>, s?: Record<string, unknown>) =>
  new Proxy(o, {
    get: (t, k: string) => {
      if (k === 'then') return undefined;
      if (k in t) return t[k];
      if (s && k.startsWith('get')) return () => s[k.slice(3)] ?? null;
      if (s && k.startsWith('set')) return (v: unknown) => void Object.assign(s, { [k.slice(3)]: v });
      return noop;
    },
  }) as never;
const mkShell = (w = 1024, h = 768) => {
  const env = Dom.createUiDomEnv(w, h);
  cleanups.push(() => {
    env.flushRaf(4);
    env.restore();
  });
  const shell = env.addEl(new Dom.RichEl(), 'app-shell');
  const div = (id: string, p = shell, hidden = false) =>
    Object.assign(env.addEl(new Dom.RichEl(), id, p), { hidden });
  const btn = (id: string, p = shell) => env.addEl(new Dom.RichButton(), id, p);
  return { env, shell, div, btn };
};
const setGlobal = (k: string, value: unknown) => {
  const prev = Object.getOwnPropertyDescriptor(globalThis, k);
  Object.defineProperty(globalThis, k, { configurable: true, writable: true, value });
  cleanups.push(() =>
    prev ? Object.defineProperty(globalThis, k, prev) : delete (globalThis as Record<string, unknown>)[k]
  );
};

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
  while (cleanups.length > 0) cleanups.pop()?.();
});

describe('Extracted UI & Input Modules Coverage', () => {
  it('studio-color-mixer: hsvToHex across all 6 hue sectors and interactive mixer DOM/events', () => {
    const { env, shell, div } = mkShell();
    const box = div('tier-color-controls');
    const prefs = mkPrefs({ tier: 'studio', activeColor: '#EE3233', savedSwatches: ['#EE3233', '#00AEEF'] });
    const h = fnMap(
      'setActiveHue,onSelectColorHex,onSaveCustomSwatch,closePopovers,onTapFeedback,onRerender'
    );
    renderStudioColorMixer(box as never, shell as never, prefs, 0, h as never);
    const w =
      '#F51414,#F58414,#F5F514,#84F514,#14F514,#14F584,#14F5F5,#1484F5,#1414F5,#8414F5,#F514F5,#F51484';
    eq(
      qAll(box, 'path')
        .map((p) => p.getAttribute('fill'))
        .join(','),
      w
    );
    eq(box.style.getPropertyValue('order'), '4');
    const hue = q(box, '.studio-hue-range') as unknown as HTMLInputElement & Dom.RichEl;
    for (const v of ['-30', '60', '180', '270', '330']) {
      hue.value = v;
      hue.dispatchEvent(new Event('input'));
    }
    hue.value = '120';
    hue.dispatchEvent(new Event('change'));
    eq(
      h.setActiveHue.mock.calls.map((c) => c[0]),
      [-30, 60, 180, 270, 330]
    );
    eq(h.onSelectColorHex.mock.calls.at(-1), ['#1DF01D', false]);
    eq(q(box, 'circle')?.getAttribute('fill'), '#F01D86');
    const sb = qAll(box, '.studio-sb-cell')[2];
    click(sb);
    clickAll(box, '.studio-save-swatch-btn|.studio-saved-swatch[data-saved-slot="1"]');
    click(q(box, '[data-swatch-id="white"]'));
    eq([sb?.getAttribute('aria-pressed'), qAll(box, '.studio-saved-swatch.is-empty').length], ['true', 4]);
    eq([h.onSaveCustomSwatch.mock.calls[0]?.[0], n(h.onRerender), n(h.onTapFeedback)], ['#EE3233', 2, 4]);
    env.setViewport(390, 844);
    prefs.activeTool = 'bucket';
    const b2 = div('phone-mixer');
    const h2 = { ...h, hasActivePattern: true } as never;
    renderStudioColorMixer(b2 as never, shell as never, prefs, 200, h2);
    eq([b2.style.getPropertyValue('order'), q(b2, '.studio-saved-swatch.active')], ['', null]);
    clickAll(b2, '.studio-saved-swatch[data-saved-slot="0"]|[data-swatch-id="white"]');
    eq(n(h.closePopovers), 2);
  });

  it('layers-popover-view: Play thumb zeroing, Studio Ink Lines, style/opacity/blend/reorder & Create tier', () => {
    const { shell, div, btn } = mkShell();
    const [trigger, pop] = [btn('btn-layers'), div('layers-popover')];
    const prefs = mkPrefs({ tier: 'studio' });
    const cv = Object.assign(new Dom.RichCanvas(), { width: 160, height: 120 });
    const m = fnMap(
      'onSelectLayer,onToggleLayerVisibility,onSetLayerStyle,onToggleLineArtVisibility,onReorderLayer'
    );
    const info = { count: 3, activeIndex: 1, visibility: [true, true, false], canvases: [cv, cv, cv] };
    Object.assign(info, { hasColoringLineArt: true });
    const closePopovers = () => void Object.assign(pop, { hidden: true });
    const cbs = withNoop({ ...m, getPrefs: () => prefs, getLayersInfo: () => info, closePopovers });
    const draw = () => renderLayersPopoverView(pop as never, shell as never, cbs);
    renderLayersPopoverView(null, shell as never, cbs);
    pop.hidden = true;
    draw();
    eq(pop.childElementCount, 0);
    pop.hidden = false;
    draw();
    eq(q(pop, '[data-layer-move="2-up"]')?.disabled && q(pop, '[data-layer-move="0-down"]')?.disabled, true);
    clickAll(pop, '#btn-toggle-lineart|[data-layer-move="2-up"]|[data-layer-move="1-up"]');
    clickAll(pop, '[data-layer-move="1-down"]|[data-layer-opacity="0.4"]|[data-layer-blend="screen"]');
    click(q(pop, '.layer-row[data-layer-index="0"] .layer-select-btn'));
    click(q(pop, '.layer-row[data-layer-index="2"] .layer-eye-btn'));
    eq(n(m.onToggleLineArtVisibility), 1);
    eq([m.onSelectLayer.mock.calls[0]?.[0], m.onToggleLayerVisibility.mock.calls[0]?.[0]], [0, 2]);
    eq(JSON.stringify(m.onReorderLayer.mock.calls), '[[1,2],[1,0]]');
    eq(JSON.stringify(m.onSetLayerStyle.mock.calls), '[[1,{"opacity":0.4}],[1,{"blendMode":"screen"}]]');
    click(q(pop, '#btn-close-layers-popover'));
    eq([pop.hidden, Dom.getActiveFocusEl() === trigger], [true, true]);
    prefs.tier = 'create';
    pop.hidden = false;
    draw();
    const thumbs = qAll(pop, '.layer-thumb-canvas') as unknown as Dom.RichCanvas[];
    eq([q(pop, '#btn-toggle-lineart'), q(pop, '[data-layer-blend]'), thumbs[0]?.width], [null, null, 56]);
    prefs.tier = 'play';
    draw();
    eq([thumbs.every((c) => !c.width && !c.height), pop.childElementCount, pop.hidden], [true, 0, true]);
  });

  it('studio-viewport-sync: measureViewportGridMetrics, syncPaperMatAndEmptyArtboard & syncStudioViewportLayout guards', () => {
    const { env, shell, div } = mkShell();
    setGlobal('getComputedStyle', () => new Proxy({}, { get: () => '10px' }));
    const grid = div('viewport-grid');
    const mat = div('paper-mat', grid);
    let gBox = rect(820, 620);
    const mBox = rect(800, 600);
    grid.getBoundingClientRect = () => gBox as DOMRect;
    mat.getBoundingClientRect = () => mBox as DOMRect;
    const st = { w: 1200, h: 1600, z: 1, mk: false, ex: true, so: false, ld: false };
    let cid: string | null = null;
    const [onColoring, onExpanded, syncVp] = [vi.fn(), vi.fn(), vi.fn(() => true)];
    const resize = vi.fn((w: number, h: number) => void Object.assign(st, { w, h }));
    const freehand = vi.fn(() => st.ex);
    const stack = withNoop({
      getDimensions: () => ({ width: st.w, height: st.h }),
      getZoom: () => st.z,
      syncDisplayViewportSize: syncVp,
      resizeArtboard: resize,
      syncSameOrientationFreehandForViewport: freehand,
      getActiveColoringPageId: () => cid,
      hasVisualMarks: () => st.mk,
    });
    const m = VpSync.measureViewportGridMetrics(grid as never, stack);
    gBox = rect(30, 30);
    eq([m.innerWidth, m.innerHeight, m.coverRatio > 1.5], [800, 600, true]);
    eq(VpSync.measureViewportGridMetrics(grid as never, stack).coverRatio, 1);
    gBox = rect(820, 620);
    const prefs = mkPrefs({ lastActiveArtworkId: 'art-1' });
    const handle = VpSync.wireStudioViewportLifecycle(
      withNoop({
        shell,
        paperMat: mat,
        viewportGrid: grid,
        rack: div('r'),
        stack,
        getPrefs: () => prefs,
        getPrevMetrics: () => ({ innerWidth: 0, innerHeight: 0, coverRatio: 1 }),
        isStickerDrawerOpen: () => st.so,
        isSheetLoading: () => st.ld,
        onEmptyColoringOrientationChange: onColoring,
        onExpandedArtboard: onExpanded,
        syncPanRail: () => true,
      })
    );
    const dlg = env.addEl(new Dom.RichDialog(), 'm', shell);
    const blk = (p: Record<string, unknown>, open = false) => {
      Object.assign(dlg, { open });
      Object.assign(st, { so: false, z: 1, ld: false, ...p });
      handle.syncDisplay(false);
    };
    handle.syncDisplay(false);
    shell.dataset.restored = 'true';
    blk({}, true);
    blk({ so: true });
    blk({ z: 1.5 });
    blk({ ld: true });
    st.ld = false;
    eq(n(resize), 0);
    const before = n(syncVp);
    handle.syncDisplay(false);
    cid = 'animals-puppy';
    Object.assign(st, { w: 1200, h: 1600 });
    handle.syncDisplay(true);
    cid = 'custom-coloring-42';
    handle.syncDisplay(false, true);
    cid = null;
    Object.assign(st, { mk: true, ex: false });
    handle.syncDisplay(true);
    eq([n(resize), n(syncVp) >= before + 2, n(onColoring), n(freehand), n(onExpanded)], [1, true, 1, 2, 1]);
    handle.dispose();
  });

  it('studio-pref-resolvers: applySelectedColorToPrefs, syncPaletteTabsDom & preApplyColdBootLayoutPrefs', () => {
    const { env, shell, div, btn } = mkShell();
    const tray = div('color-tray-popover', shell, true);
    const menu = div('desk-menu-popover', shell, true);
    const [tabs, rack] = [div('palette-tabs'), div('swatch-rack')];
    for (const id of ['brights', 'softs', 'mix']) {
      const b = tabs.appendChild(new Dom.RichButton());
      b.setAttribute('role', 'tab');
      b.dataset.paletteTab = id;
    }
    const cycleBtn = btn('btn-palette-cycle');
    const dots = cycleBtn.appendChild(Object.assign(new Dom.RichEl('span'), { className: 'palette-dots' }));
    const lbl = env.addEl(new Dom.RichEl('span'), 'palette-cycle-label', cycleBtn);
    const prefs = mkPrefs({ tier: 'studio', themePreference: 'dark', highContrast: true, leftHanded: true });
    Prefs.preApplyColdBootLayoutPrefs(shell as never, prefs);
    eq([shell.dataset.tier, env.root.dataset.theme], ['studio', 'dark']);
    eq(env.root.style.getPropertyValue('--app-height'), '768px');
    eq([env.body.classList.contains('left-handed'), tray.hidden, menu.hidden], [true, false, false]);
    env.setViewport(390, 844);
    tray.hidden = true;
    Prefs.preApplyColdBootLayoutPrefs(shell as never, prefs);
    eq(tray.hidden, true);
    const tab = (t: 'play' | 'studio', id: 'brights' | 'softs' | 'mix') => [
      Prefs.syncPaletteTabsDom(t, id, rack as never),
      rack.hidden,
      lbl.textContent,
      cycleBtn.getAttribute('aria-pressed'),
      dots.classList.contains('palette-dots-soft'),
    ];
    eq(tab('play', 'mix'), ['brights', false, 'Brights', 'true', false]);
    eq(tab('studio', 'mix'), ['mix', true, 'Brights', 'false', false]);
    eq(tab('studio', 'softs'), ['softs', false, 'Softs', 'true', true]);
    const pSt = { pat: 'pat-polka' as string | null };
    const st = {
      getActivePatternId: () => pSt.pat,
      setActivePattern: (id: string | null) => void Object.assign(pSt, { pat: id }),
    };
    const ap = Prefs.applySelectedColorToPrefs;
    Object.assign(prefs, { tier: 'create', activeTool: 'pattern_brush' });
    const c1 = ap(prefs, st as never, '#00AEEF', 'fineliner', ['#111111'], true);
    eq([pSt.pat, prefs.activeTool, c1.uiChanged, c1.recentColors], [null, 'crayon', true, ['#111111']]);
    eq(ap(prefs, st as never, '#222222', 'crayon', ['#111111'], true).uiChanged, false);
    Object.assign(prefs, { activeTool: 'rainbow_glitter', rainbowSubMode: 'rainbow' });
    const rec = ['#111111', '#AABBCC', '#222222', '#333333', '#444444', '#555555', '#666666'];
    const r = ap(prefs, st as never, '#aabbcc', 'marker', rec, false);
    eq([prefs.activeTool, r.uiChanged], ['marker', true]);
    eq(r.recentColors, ['#aabbcc', '#111111', '#222222', '#333333', '#444444', '#555555']);
  });

  it('studio-app-helpers: popover focus/Escape, openStudioReplayOp guards + L1 wake catch, fresh sheet & pattern arming', async () => {
    vi.useFakeTimers();
    const { env, shell, div, btn } = mkShell(1280, 900);
    const [pTrg, sTrg] = [btn('btn-paper-sheet'), btn('btn-tablet-stickers')];
    const [pPop, tray] = [div('paper-popover', shell, true), div('color-tray-popover', shell, true)];
    const pIn = btn('btn-paper-inside', pPop);
    const f = fnMap('closeMix,closeDrawer,disarm,syncUi,rel,hib,wake');
    f.closeMix.mockReturnValue(true);
    const openOpts = withNoop({ closeDesktopMix: f.closeMix });
    AppHelp.openDeskPopoverOp('paper-popover', openOpts);
    eq([pPop.hidden, Dom.getActiveFocusEl() === pIn], [false, true]);
    AppHelp.openDeskPopoverOp('color-tray-popover', openOpts);
    AppHelp.handleStudioEscapeOp({ isOpen: () => true, close: f.closeDrawer }, () => false);
    eq([n(f.closeMix), n(f.closeDrawer), Dom.getActiveFocusEl() === sTrg], [1, 1, true]);
    pPop.hidden = false;
    const closePop = () => Boolean(Object.assign(pPop, { hidden: true }));
    AppHelp.handleStudioEscapeOp({ isOpen: () => false, close: noop }, closePop);
    eq(Dom.getActiveFocusEl(), pTrg);
    const tog = () =>
      AppHelp.toggleDeskPopoverOp('color-tray-popover', withNoop({ closePopovers: () => false }));
    tog();
    const deskOpen = !tray.hidden;
    env.setViewport(390, 844);
    tray.hidden = true;
    tog();
    const phOpen = !tray.hidden;
    tog();
    eq([deskOpen, phOpen, tray.hidden], [true, true, true]);
    const rs = { payload: null as { replay: unknown; meta: unknown } | null, fail: false, mid: false };
    const rStack = withNoop({
      releaseTransientCaches: f.rel,
      history: { getActiveCommands: () => [] },
      hibernateL1ForReplay: f.hib,
      wakeL1FromReplay: f.wake,
    });
    const rSess = {
      loadReplayPayload: vi.fn(async () => rs.payload),
      buildReplayForOpen: vi.fn(async () => {
        if (rs.mid) shell.dataset.strokeActive = 'true';
        return rs.payload;
      }),
    };
    const rPlayer = { open: vi.fn(() => (rs.fail ? Promise.reject(new Error('x')) : Promise.resolve())) };
    const rBase = {
      activeArtworkId: 'cur',
      speed: 2,
      shell,
      stack: rStack,
      session: rSess,
      replayPlayer: rPlayer,
      flushIfDirty: async () => undefined,
    };
    const run = (artworkId: string | null = null) =>
      AppHelp.openStudioReplayOp(withNoop({ ...rBase, artworkId }));
    const dlg = env.addEl(new Dom.RichDialog(), 'd', shell);
    shell.dataset.strokeActive = 'true';
    await run();
    shell.dataset.strokeActive = 'false';
    dlg.open = true;
    await run();
    dlg.open = false;
    eq(n(f.rel), 0);
    Object.assign(rs, { mid: true, payload: { replay: {}, meta: {} } });
    await run();
    eq([n(rSess.buildReplayForOpen), n(f.hib)], [1, 0]);
    Object.assign(rs, { mid: false, payload: null });
    shell.dataset.strokeActive = 'false';
    await run();
    env.flushRaf();
    const toast = () => q(shell, '#studio-info-toast')?.textContent;
    eq(toast(), 'Draw something first to watch a movie!');
    Object.assign(rs, { payload: { replay: {}, meta: {} }, fail: true });
    await run('art-7');
    eq([n(rSess.loadReplayPayload), n(f.hib), n(f.wake)], [1, 1, 1]);
    eq(toast(), 'Could not open Movie Replay.');
    const ps = { pat: 'pat-polka' as string | null, last: 'custom-1' };
    const setPat = vi.fn((id: string | null) => void Object.assign(ps, { pat: id }));
    const patStack = { getActivePatternId: () => ps.pat, setActivePattern: setPat };
    const prefs = mkPrefs({ tier: 'create', activeTool: 'eraser' });
    const fresh = withNoop({
      prefs,
      stack: patStack,
      previousDrawingTool: 'marker',
      disarmShapes: f.disarm,
      syncToolUi: f.syncUi,
    });
    AppHelp.prepareFreshSheetToolStateOp(fresh);
    AppHelp.prepareFreshSheetToolStateOp(fresh);
    eq([prefs.activeTool, ps.pat, n(f.disarm), n(f.syncUi)], ['marker', null, 2, 1]);
    const resetPat = vi.fn((id: string) => void Object.assign(ps, { last: id }));
    const picker = { getLastUsedPatternId: () => ps.last, resetLastUsedPatternId: resetPat };
    const custom = { id: 'custom-1' };
    const cs = { getVisibleCustomPatterns: () => [custom] } as never;
    const arm = () => AppHelp.ensurePatternBrushArmedOp(prefs, patStack as never, picker as never, cs);
    setPat.mockClear();
    Object.assign(prefs, { tier: 'play', activeTool: 'pattern_brush' });
    arm();
    eq(n(setPat), 0);
    prefs.tier = 'create';
    for (const [last, id, asset] of [
      ['custom-1', 'custom-1', custom],
      ['pat-stars', 'pat-stars', undefined],
      ['missing', DEFAULT_PATTERN_SWATCH_ID, undefined],
    ] as const) {
      Object.assign(ps, { pat: null, last });
      arm();
      expect(setPat).toHaveBeenLastCalledWith(id, asset);
    }
    expect(resetPat).toHaveBeenCalledWith(DEFAULT_PATTERN_SWATCH_ID);
  });

  it('tier-brush-controls-view, sticker-interaction & studio-dialog-shells: create tier, sticker ops & shell hydration', () => {
    const { env, shell, div } = mkShell();
    const box = div('tier-brush-controls');
    const prefs = mkPrefs({ tier: 'play' });
    const f = fnMap('onSize,onOp,persist,undo,whoosh,tap,hap');
    f.persist.mockResolvedValue(undefined);
    const bh = withNoop({ onSelectBrushSizePx: f.onSize, onSelectOpacity: f.onOp });
    const drawBrush = () => renderTierBrushControlsView(box as never, shell as never, prefs, bh);
    renderTierBrushControlsView(null, shell as never, prefs, bh);
    drawBrush();
    const playH = box.hidden;
    Object.assign(prefs, { tier: 'create', activeTool: 'eyedropper' });
    drawBrush();
    const eyeH = box.hidden;
    prefs.activeTool = 'crayon';
    drawBrush();
    clickAll(box, '[data-size-preset="xl"]|[data-opacity-chip="0.55"]');
    eq([playH, eyeH, box.hidden], [true, true, false]);
    eq([f.onSize.mock.calls[0]?.[0], f.onOp.mock.calls[0]?.[0]], [SIZE_PEBBLE_PX.xl, 0.55]);
    const inst = { instanceId: 'st-1', cx: 200, cy: 200, scale: 1, rotationRad: 0 };
    const ss = { selId: null as string | null };
    const stStack = withNoop({
      getDimensions: () => ({ width: 800, height: 600 }),
      getSelectedStickerId: () => ss.selId,
      selectSticker: (id: string | null) => void Object.assign(ss, { selId: id }),
      stickers: withNoop({ getInstanceById: (id: string) => (id === 'st-1' ? inst : undefined) }),
      transformSelectedSticker: (cx: number, cy: number, o: { recordCommand?: boolean }) => {
        Object.assign(inst, { cx, cy });
        return o.recordCommand ? { kind: 'transform_sticker', id: 1 } : null;
      },
      deleteSelectedSticker: () => (ss.selId ? { kind: 'delete_sticker', id: 2 } : null),
    });
    const ctrl = createStickerInteractionController(
      withNoop({
        stack: stStack,
        sound: { playButtonTap: f.tap, playClearWhoosh: f.whoosh },
        haptics: { trigger: f.hap },
        getPrefs: () => prefs,
        persistCommand: f.persist,
        syncUndoRedoUi: f.undo,
      })
    );
    const pt = { x: 200, y: 200 };
    eq(ctrl.commitCandidateSelect('x', { x: 0, y: 0 }, true), false);
    eq([ctrl.commitCandidateSelect('st-1', pt, false), ss.selId, n(f.tap)], [false, 'st-1', 1]);
    eq(ctrl.commitCandidateSelect('st-1', pt, true), true);
    ctrl.onDragEnd();
    eq(n(f.persist), 0);
    ctrl.commitCandidateSelect('st-1', pt, true);
    ctrl.onDragMove({ x: 999, y: -50 });
    ctrl.onDragEnd();
    ctrl.deleteSelected();
    ss.selId = null;
    ctrl.deleteSelected();
    eq([inst.cx, inst.cy, n(f.persist), n(f.undo)], [776, 24, 2, 2]);
    eq([n(f.whoosh), f.hap.mock.calls.at(-1)?.[0]], [1, 'undo']);
    const proto = Dom.RichEl.prototype;
    const [oApp, oSet] = [proto.append, proto.setAttribute];
    cleanups.push(() => {
      Object.assign(proto, { append: oApp, setAttribute: oSet });
      delete (proto as unknown as Record<string, unknown>).childNodes;
    });
    proto.setAttribute = function (k: string, v: string) {
      oSet.call(this, k, v);
      if (k === 'id') this.id = v;
    };
    proto.append = function (...xs: Array<Dom.RichEl | string>) {
      for (const x of xs) oApp.call(this, typeof x === 'string' ? new Dom.RichEl('#text') : x);
    };
    const getCn = function (this: Dom.RichEl) {
      return this.children;
    };
    Object.defineProperty(proto, 'childNodes', { configurable: true, get: getCn });
    hydrateStudioDialogShells();
    const ids = ['fold-studio-dialog', 'pattern-studio-dialog', 'install-help-dialog'];
    const dlgs = ids.map((id) => env.addEl(new Dom.RichDialog(), id, shell));
    hydrateStudioDialogShells();
    const r = env.root;
    const foldCv = q(r, '#fold-preview-canvas') as unknown as Dom.RichCanvas;
    eq([foldCv.width, foldCv.height, q(r, '#install-help-steps')?.childElementCount], [0, 0, 3]);
    eq([q(r, '#install-help-alt-browser')?.hidden, Boolean(q(r, '#btn-pattern-commit'))], [true, true]);
    hydrateStudioDialogShells();
    const cnts = dlgs.map((d) => d.childElementCount);
    eq(cnts, [1, 1, 1]);
    dlgs[0].innerHTML = '';
    dlgs[0].appendChild(new Dom.RichEl());
    hydrateStudioDialogShells();
    eq(q(dlgs[0], '#fold-preview-canvas'), null);
  });

  it('pointer-lifecycle-ops & pinch-gesture-controller: rejected shape promotion, multi-pointer up/cancel, refreshRect & <1.04 snap-back', () => {
    const { env, shell } = mkShell();
    const canvas = env.addEl(new Dom.RichCanvas(), 'studio-canvas', shell);
    Object.assign(canvas, { width: 800, height: 600 });
    let rBox = rect(400, 300, 10, 20);
    canvas.getBoundingClientRect = () => rBox as DOMRect;
    const zSt = { cur: 1 };
    const setZoom = vi.fn((z: number) => void Object.assign(zSt, { cur: z }));
    const stack = withNoop({
      getDimensions: () => ({ width: 800, height: 600 }),
      getZoom: () => zSt.cur,
      getDisplayCanvas: () => canvas,
      clientToLogical: (x: number, y: number) => ({ x, y }),
      runBatchedRender: (fn: () => void) => fn(),
      setZoom,
    });
    const c = canvas as never;
    const pinch = new PinchGestureController();
    pinch.refreshRect(c);
    pinch.begin(stack, c, 100, 210, 170, 4, true);
    pinch.refreshRect(null);
    rBox = rect(500, 375, 20, 40);
    Object.assign(canvas, { width: 1000, height: 750 });
    pinch.refreshRect(c);
    pinch.update(stack, 102, 220, 180);
    pinch.update(stack, 103, 225, 185);
    eq(env.getPendingRafCount(), 1);
    env.flushRaf();
    expect(zSt.cur).toBeCloseTo(1.03, 4);
    pinch.end(stack);
    eq([pinch.isActive(), zSt.cur], [false, 1]);
    expect(setZoom).toHaveBeenLastCalledWith(1, 0, 0);
    pinch.begin(stack, c, 100, 200, 150, 4, true);
    Object.assign(canvas, { width: 1200, height: 900 });
    pinch.update(stack, 125, 220, 160);
    env.flushRaf();
    pinch.end(stack);
    expect(zSt.cur).toBeCloseTo(1.25, 4);
    pinch.begin(stack, c, 100, 200, 150, 4, false);
    pinch.update(stack, 200, 210, 160);
    pinch.dispose();
    eq([pinch.isActive(), env.getPendingRafCount()], [false, 0]);
    const ps: Record<string, unknown> = { tool: 'crayon', acceptShape: false, PendingShapeCandidate: null };
    const m = fnMap('onShapeMove,pen,lock');
    const hUp = vi.fn((..._: unknown[]) => []);
    const hCan = vi.fn((_id: number, _o: { commitIfEstablished: boolean }) => []);
    const [downPos, lastPos] = [new Map([[1, { x: 10, y: 10 }]]), new Map([[1, { x: 15, y: 25 }]])];
    const host = withNoop(
      {
        machine: withNoop({ refreshPenActivity: m.pen, handleUp: hUp, handleCancel: hCan }),
        canvas,
        stack,
        callbacks: withNoop({
          getParams: () => ({ ...mkPrefs(), tool: ps.tool }),
          onShapePointerDown: () => Boolean(ps.acceptShape),
          onShapePointerMove: m.onShapeMove,
        }),
        downClientPos: downPos,
        lastClientPos: lastPos,
        suppressedTouchPointers: new Set([1]),
        extendBatcher: new PtrHelp.StrokeExtendBatcher(stack, noop),
        pinchCtrl: pinch,
        clearPendingShapeCandidate: () => {
          const p = ps.PendingShapeCandidate;
          ps.PendingShapeCandidate = null;
          return p;
        },
        ownsPointer: (id: number) => downPos.has(id) || ps.ActiveShapePointerId === id,
        syncToolbarLock: m.lock,
      },
      ps
    );
    const cand = (id: number) => ({
      pointerId: id,
      downEvent: pEv('pointerdown', { pointerId: id }),
      downClientX: 10,
      downClientY: 10,
      downMs: 100,
      timerId: 1,
      downSample: PtrHelp.buildPointerSampleInput(id, 'touch', 40, 50, 10, 10, 100, 1024, 768),
    });
    ps.PendingShapeCandidate = cand(1);
    eq(PtrOps.promotePendingShapeCandidateOp(host, 99), false);
    eq(PtrOps.promotePendingShapeCandidateOp(host, 1), false);
    eq([ps.ActiveShapePointerId ?? null, lastPos.has(1), n(m.lock)], [null, false, 1]);
    ps.acceptShape = true;
    ps.PendingShapeCandidate = cand(2);
    eq(PtrOps.promotePendingShapeCandidateOp(host, 2, { x: 80, y: 90 }), true);
    expect(m.onShapeMove).toHaveBeenCalledWith({ x: 80, y: 90 });
    downPos.set(10, { x: 1, y: 2 });
    lastPos.set(10, { x: 66, y: 77 });
    downPos.set(11, { x: 3, y: 4 });
    const badPt = { pointerId: 10, pointerType: 'pen', clientX: Number.NaN, clientY: Number.NaN };
    PtrOps.handlePointerEndOp(host, pEv('pointerup', badPt));
    eq([n(m.pen), downPos.has(11)], [1, true]);
    expect(hUp).toHaveBeenCalledWith(expect.objectContaining({ pointerId: 10, clientX: 66, clientY: 77 }));
    ps.tool = 'bucket';
    PtrOps.handlePointerCancelOp(host, 11);
    ps.tool = 'crayon';
    downPos.set(12, { x: 5, y: 6 });
    PtrOps.handlePointerCancelOp(host, 12);
    const cans = hCan.mock.calls.map(([id, o]) => [id, o.commitIfEstablished]);
    eq(cans, [
      [11, false],
      [12, true],
    ]);
  });

  it('pwa-update-lifecycle: openIdleResumeWindow, settleStroke, applyWithFlush, offline catch & safeReadLastReloadAt catch', async () => {
    const wait = Dom.flushMicrotasks;
    const bad = () => JSON.parse('!');
    const bootPwa = async (o: { s?: boolean; o?: boolean; r?: boolean; u?: boolean } = {}) => {
      vi.resetModules();
      const [win, doc, reload] = [new EventTarget(), new EventTarget(), vi.fn()];
      const shell = { dataset: { strokeActive: 'false' } };
      const update = vi.fn(() => (o.u ? Promise.reject(new Error('x')) : Promise.resolve()));
      const reg: Record<string, unknown> = withNoop({ waiting: null, installing: null, update });
      const qn = () => null;
      const getElementById = (id: string) => (id === 'app-shell' ? shell : null);
      const docObj = Object.assign(doc, { visibilityState: 'visible', getElementById, querySelector: qn });
      Object.assign(win, {
        location: { port: '', reload },
        sessionStorage: o.s ? { getItem: bad, setItem: bad } : { getItem: qn, setItem: noop },
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
        setInterval: () => 1,
      });
      const register = vi.fn(() => (o.r ? Promise.reject(new Error('x')) : Promise.resolve(reg)));
      const nav = { onLine: o.o ?? true, serviceWorker: withNoop({ controller: {}, register }) };
      const g = setGlobal;
      for (const [k, v] of [
        ['document', docObj],
        ['window', win],
        ['navigator', nav],
      ] as const)
        g(k, v);
      const ctrl = (await import('../../src/ui/pwa-update-lifecycle')).initPwaUpdateLifecycle();
      await wait();
      const vis = (v: string) => {
        docObj.visibilityState = v;
        doc.dispatchEvent(new Event('visibilitychange'));
      };
      const emit = (t: string) => win.dispatchEvent(new Event(t));
      return { ctrl, shell, reg, reload, nav, vis, emit };
    };
    const mkW = (state = 'installed') => {
      const et = Object.assign(new EventTarget(), { state, postMessage: vi.fn() });
      const go = async (next: string) => {
        et.state = next;
        et.dispatchEvent(new Event('statechange'));
        await wait();
      };
      return Object.assign(et, { go });
    };
    const idleHide = (p: Awaited<ReturnType<typeof bootPwa>>, prep?: () => void) => {
      p.emit('pointerdown');
      p.vis('hidden');
      vi.advanceTimersByTime(IDLE_RESUME_THRESHOLD_MS + 500);
      prep?.();
      p.vis('visible');
      return wait();
    };
    vi.useFakeTimers();
    const [p1, w1] = [await bootPwa({ s: true }), mkW('installing')];
    await idleHide(p1, () => void Object.assign(p1.reg, { installing: w1 }));
    await w1.go('installed');
    expect(w1.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    await w1.go('activated');
    eq(n(p1.reload), 1);
    const [p2, wReady] = [await bootPwa(), mkW('installed')];
    p2.reg.waiting = wReady;
    await p2.ctrl.checkForUpdate();
    await idleHide(p2);
    await wReady.go('activated');
    eq(n(p2.reload), 1);
    const [p3, w3] = [await bootPwa(), mkW('installing')];
    p3.ctrl.registerFlushHook(() => Promise.reject(new Error('flush err')));
    await idleHide(p3, () => void Object.assign(p3.reg, { installing: w3 }));
    vi.advanceTimersByTime(IDLE_RESUME_WINDOW_MS + 50);
    await w3.go('installed');
    eq([n(w3.postMessage), p3.ctrl.applyPendingUpdate()], [0, true]);
    await wait();
    p3.shell.dataset.strokeActive = 'true';
    vi.advanceTimersByTime(4000);
    eq(n(p3.reload), 0);
    p3.shell.dataset.strokeActive = 'false';
    p3.emit('pointerup');
    vi.advanceTimersByTime(1);
    await wait();
    eq(n(p3.reload), 1);
    const p4 = await bootPwa({ u: true });
    const o1 = await p4.ctrl.checkForUpdate();
    p4.nav.onLine = false;
    const [o2, p5] = [await p4.ctrl.checkForUpdate(), await bootPwa({ o: false, r: true })];
    eq([o1, o2, await p5.ctrl.checkForUpdate()], ['offline', 'offline', 'offline']);
  });
});
