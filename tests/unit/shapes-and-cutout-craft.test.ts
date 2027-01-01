import { afterEach, describe, expect, it } from 'vitest';
import { getStampsForTheme, SCENE_STAMPS } from '../../src/content/scene-stamps';
import { FOLD_MIN_AREA_RATIO, MAX_FOLD_CUT_OPS } from '../../src/core/constants';
import {
  FOLD_WEDGE_SIZE,
  normalizeScissorSnip,
  pruneDetachedCutoutScraps,
  resolveFoldTapPoint,
} from '../../src/core/fold-math';
import { computeShapeTrailStep, TRAIL_RAINBOW_COLORS } from '../../src/core/shape-trail-math';
import {
  getShapeSymmetryBoundsList,
  renderShapeCommand,
  STUDIO_SHAPES,
  traceShapePath,
} from '../../src/core/shapes';
import type { FoldCutOp, ShapeCommand, StudioPreferences, ThemeId } from '../../src/core/types';
import { buildCutoutStickerAsset } from '../../src/render/cutout-craft';
import { buildUnfoldedCutoutCanvas, renderFoldedWedgePreview } from '../../src/render/fold-renderer';
import {
  stackBeginShapeTrail,
  stackCancelShapeTrail,
  stackStampShapeTrailItem,
} from '../../src/render/stack-craft-undo';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import { syncDeskPopoverTriggers, syncToolButtonsUi } from '../../src/ui/desk-toolbar';
import { FoldStudioModal } from '../../src/ui/fold-studio-ui';
import { PatternPickerPopover } from '../../src/ui/pattern-picker-popover';
import { ShapeInteractionController } from '../../src/ui/shape-interaction';
import { renderShapesPopover } from '../../src/ui/shapes-popover';
import {
  createMinimalStackHarness,
  createPixelMockCanvas,
  createStub2dContext,
  installMockDomEnv,
  MockButtonElement,
  MockCanvasElement,
  MockDialogElement,
  MockDomElement,
  makePointerEvent,
  noop,
} from './canvas-test-helpers';

const BASE_SHAPE: ShapeCommand = {
  kind: 'shape',
  id: 1,
  layerIndex: 0,
  shapeKind: 'circle',
  cx: 100,
  cy: 100,
  rx: 40,
  ry: 40,
  rotationRad: 0,
  color: '#EE3233',
  styleMode: 'fill',
  strokeWidth: 4,
};

describe('Shapes Geometry, 24 Scene Stamps, Spiral Trails & Path2D Eviction', () => {
  const prevPath2D = (globalThis as { Path2D?: unknown }).Path2D;
  afterEach(() => {
    if (prevPath2D === undefined) delete (globalThis as { Path2D?: unknown }).Path2D;
    else (globalThis as { Path2D?: unknown }).Path2D = prevPath2D;
  });

  it('traces all 13 shapes, anisotropic moon/cloud, single-contour speech_bubble, and small rainbow_arc bands', () => {
    const log: Array<{ op: string; args: number[] }> = [];
    const rec =
      (op: string) =>
      (...args: number[]) =>
        log.push({ op, args });
    const ctx = createStub2dContext({
      beginPath: rec('beginPath'),
      closePath: rec('closePath'),
      moveTo: rec('moveTo'),
      lineTo: rec('lineTo'),
      quadraticCurveTo: rec('quad'),
      bezierCurveTo: rec('bezier'),
      arc: rec('arc'),
      ellipse: rec('ellipse'),
      roundRect: rec('roundRect'),
    });

    expect(STUDIO_SHAPES).toHaveLength(13);
    for (const kind of STUDIO_SHAPES) {
      log.length = 0;
      traceShapePath(ctx, kind, 80, 50);
      expect(log[0]?.op).toBe('beginPath');
      expect(log.length).toBeGreaterThan(1);
    }
    for (const kind of ['cloud', 'moon'] as const) {
      log.length = 0;
      traceShapePath(ctx, kind, 120, 50);
      const ellipses = log.filter((e) => e.op === 'ellipse');
      expect(ellipses.length).toBeGreaterThanOrEqual(2);
      for (const e of ellipses) expect(e.args[2]).toBeGreaterThan(e.args[3] * 2);
    }
    log.length = 0;
    traceShapePath(ctx, 'speech_bubble', 100, 60);
    expect([
      log.filter((e) => e.op === 'roundRect').length,
      log.filter((e) => e.op === 'moveTo').length,
      log.filter((e) => e.op === 'quad').length,
    ]).toEqual([0, 1, 4]);
    expect(log.some((e) => e.op === 'lineTo' && Math.abs(e.args[0] + 52) < 0.1 && e.args[1] === 60)).toBe(
      true
    );

    const lineWidths: number[] = [];
    const arcRadii: number[] = [];
    const rbCtx = createStub2dContext({
      arc: (_x: number, _y: number, r: number) => arcRadii.push(r),
      stroke: () => lineWidths.push(rbCtx.lineWidth),
    });
    renderShapeCommand(rbCtx, { ...BASE_SHAPE, shapeKind: 'rainbow_arc', rx: 22, ry: 22 });
    expect(arcRadii).toHaveLength(6);
    expect(lineWidths[0]).toBeCloseTo((22 * 0.68) / 6, 3);
    expect(new Set(arcRadii.map((r) => Math.round(r * 10))).size).toBe(6);
    expect(Math.min(...arcRadii)).toBeGreaterThanOrEqual(2);
  });

  it('validates 24 closed Fill-safe SCENE_STAMPS, Path2D 48-slot FIFO eviction, Spiral twist, and Rainbow/Stamp trail profiles', () => {
    expect(SCENE_STAMPS).toHaveLength(24);
    const themes: readonly ThemeId[] = ['animals', 'fantasy', 'nature', 'space', 'dinos_ocean', 'everyday'];
    for (const theme of themes) expect(getStampsForTheme(theme)).toHaveLength(4);
    for (const id of [
      'stamp-wand',
      'stamp-sun',
      'stamp-tulip',
      'stamp-leaf',
      'stamp-butterfly',
      'stamp-gem',
    ]) {
      expect(SCENE_STAMPS.some((s) => s.id === id)).toBe(true);
    }
    for (const st of SCENE_STAMPS) {
      const subpaths = st.pathData
        .split(/(?=[Mm])/)
        .map((s) => s.trim())
        .filter(Boolean);
      expect(subpaths.length, st.id).toBeGreaterThanOrEqual(1);
      for (const sp of subpaths) expect(/[Zz]\s*$/.test(sp), `${st.id} open: ${sp}`).toBe(true);
    }

    let pathAllocs = 0;
    (globalThis as { Path2D?: unknown }).Path2D = class SpyPath2D {
      constructor(readonly d: string) {
        pathAllocs += 1;
      }
    };
    const stubCtx = createStub2dContext();
    const renderStamp = (d: string) => renderShapeCommand(stubCtx, { ...BASE_SHAPE, stampPath: d });
    const paths = Array.from({ length: 49 }, (_, i) => `M0 0 L${i + 1} 10 L0 10 Z`);
    for (let i = 0; i < 48; i++) renderStamp(paths[i]);
    const after48 = pathAllocs;
    renderStamp(paths[0]);
    expect(pathAllocs).toBe(after48);
    renderStamp(paths[48]);
    renderStamp(paths[1]);
    expect(pathAllocs).toBe(after48 + 1);
    renderStamp(paths[0]);
    expect(pathAllocs).toBe(after48 + 2);

    const sym = {
      cx: 500,
      cy: 300,
      rx: 20,
      ry: 20,
      strokeWidth: 4,
      symmetry: 'spiral' as const,
      centerX: 400,
      centerY: 300,
    };
    const b0 = getShapeSymmetryBoundsList({ ...sym, arcDist: 0 });
    const b180 = getShapeSymmetryBoundsList({ ...sym, arcDist: 180 });
    expect(b0).toHaveLength(6);
    expect(b180[0].minX).not.toBe(b0[0].minX);
    const translates: Array<[number, number]> = [];
    renderShapeCommand(
      createStub2dContext({ translate: (x: number, y: number) => translates.push([x, y]) }),
      {
        ...BASE_SHAPE,
        id: 2,
        cx: 500,
        cy: 300,
        rx: 20,
        ry: 20,
        symmetry: 'spiral',
        symmetryCenter: { x: 400, y: 300 },
        symmetryArcDist: 180,
      }
    );
    expect(translates[0][1]).not.toBeCloseTo(300, 0);

    const rainbowCols = Array.from(
      { length: 7 },
      (_, stepIndex) =>
        computeShapeTrailStep({
          kind: 'star',
          hasStampPath: false,
          baseR: 30,
          baseColor: '#23272F',
          isRainbowSwirl: true,
          stepIndex,
          moveAngle: 0,
          seed: 77,
        }).color
    );
    expect(new Set(rainbowCols).size).toBe(TRAIL_RAINBOW_COLORS.length);
    const stampStep = computeShapeTrailStep({
      kind: 'circle',
      hasStampPath: true,
      baseR: 32,
      baseColor: '#00AEEF',
      isRainbowSwirl: false,
      stepIndex: 4,
      moveAngle: 1.4,
      seed: 12,
    });
    expect([stampStep.spacingMul, stampStep.rx === stampStep.ry]).toEqual([1.2, true]);
    expect(Math.abs(stampStep.rotationRad)).toBeLessThanOrEqual(0.26);
  });
});

describe('Shape Trail Cancel Rollback, Sticker Deselect, Disarm Pattern Restore & Popover Counts', () => {
  it('rolls back aborted shape trails cleanly (L1 restore, history unwind, dry backup release) and handles Studio->Play armed downgrade', () => {
    const prevDoc = globalThis.document;
    globalThis.document = { createElement: () => createPixelMockCanvas(128, 128) } as unknown as Document;
    try {
      const layer = createPixelMockCanvas(128, 128);
      const { state, ctx } = createMinimalStackHarness(128, layer, 'none');
      state.layerHasPixels[0] = true;
      layer.buf.set([10, 20, 30, 255], (10 * 128 + 10) * 4);
      const beforeBuf = new Uint8ClampedArray(layer.buf);

      const session = stackBeginShapeTrail(ctx);
      expect([
        session.useDeferredBackup,
        session.dryBackupCanvas !== null,
        state.registry.getSurfaceCount(),
      ]).toEqual([true, true, 1]);
      state.executeCommand = () => {
        layer.buf.set([238, 50, 51, 255], (64 * 128 + 64) * 4);
      };
      stackStampShapeTrailItem(ctx, session, [
        'circle',
        64,
        64,
        20,
        20,
        '#EE3233',
        'fill',
        4,
        'studio',
        undefined,
        0,
        1,
        'none',
        0,
      ]);
      expect(state.history.getCursor()).toBe(1);
      stackCancelShapeTrail(ctx, session);
      expect([
        state.history.getCursor(),
        state.history.getAllCommands().length,
        session.dryBackupCanvas,
        state.registry.getSurfaceCount(),
      ]).toEqual([0, 0, null, 0]);
      expect(layer.buf).toEqual(beforeBuf);

      state.layerHasPixels[0] = false;
      layer.buf.fill(0);
      const blankSession = stackBeginShapeTrail(ctx);
      stackStampShapeTrailItem(ctx, blankSession, ['star', 32, 32, 16, 16, '#FCD116', 'fill', 4, 'play']);
      expect(state.layerHasPixels[0]).toBe(true);
      stackCancelShapeTrail(ctx, blankSession);
      expect(state.layerHasPixels[0]).toBe(false);
    } finally {
      globalThis.document = prevDoc;
    }

    const env = installMockDomEnv({ width: 1280, height: 800 });
    try {
      let selectedSticker: string | null = 'stk-inst-1';
      const arcDists: number[] = [];
      let cancelledTrails = 0;
      let syncUiCalls = 0;
      const prefs: StudioPreferences = { ...createDefaultPreferences(), tier: 'studio' };
      const fakeStack = {
        getZoom: () => 1,
        getDimensions: () => ({ width: 1200, height: 900 }),
        getActiveLayerIndex: () => 0,
        getSymmetryMode: () => 'spiral' as const,
        getSelectedStickerId: () => selectedSticker,
        selectSticker: (id: string | null) => {
          selectedSticker = id;
        },
        setTransientShapePreview: noop,
        beginShapeTrail: noop,
        stampShapeTrailItem: (...args: unknown[]) => arcDists.push(Number(args[13] ?? 0)),
        endShapeTrail: () => [],
        cancelShapeTrail: () => {
          cancelledTrails += 1;
        },
      };
      const ctrl = new ShapeInteractionController(
        fakeStack as never,
        { playButtonTap: noop, playBucketPop: noop } as never,
        { trigger: noop } as never,
        () => prefs,
        async () => undefined,
        () => {
          syncUiCalls += 1;
        }
      );
      ctrl.armShape({ kind: 'polygon', label: 'Hexagon' });
      expect([selectedSticker, syncUiCalls]).toEqual([null, 1]);
      ctrl.setDragMode('trail');
      ctrl.onPointerDown({ x: 300, y: 300 });
      ctrl.onPointerMove({ x: 480, y: 300 });
      expect(arcDists.length).toBeGreaterThanOrEqual(2);
      expect(arcDists[arcDists.length - 1]).toBeGreaterThan(arcDists[0]);

      prefs.tier = 'play';
      ctrl.syncTier('play');
      expect([ctrl.isArmed(), ctrl.getDragMode(), cancelledTrails]).toEqual([false, 'trail', 1]);
      expect([ctrl.ensureArmedDefault(), ctrl.getArmedShape()?.kind]).toEqual([true, 'circle']);
    } finally {
      env.restore();
    }
  });

  it('restores .pattern-active on disarmShapes without leaking into #brush-picker-grid/#btn-active-brush and renders 0/6/12 stamps per tier', () => {
    const shell = new MockDomElement('div');
    const railBucket = new MockButtonElement();
    railBucket.classList.add('tool-btn');
    railBucket.dataset.tool = 'bucket';
    const gridBucket = new MockButtonElement();
    gridBucket.classList.add('tool-btn');
    gridBucket.dataset.tool = 'bucket';
    const activeBrush = new MockButtonElement();
    const shapesBtn = new MockButtonElement();
    shapesBtn.dataset.shapeArmed = 'false';
    const shapesPopGrid = new MockDomElement('div');
    const byId = new Map<string, MockDomElement>([
      ['btn-shapes', shapesBtn],
      ['shapes-popover', Object.assign(new MockDomElement('div'), { hidden: true })],
      ['shapes-popover-grid', shapesPopGrid],
      ['brush-popover', Object.assign(new MockDomElement('div'), { hidden: true })],
      ['btn-active-brush', activeBrush],
    ]);
    const env = installMockDomEnv({
      width: 390,
      height: 844,
      byId,
      querySelector: (sel) =>
        sel === '#brush-picker-grid .tool-btn.active' && gridBucket.classList.contains('active')
          ? gridBucket
          : null,
      querySelectorAll: (sel) =>
        sel === '.tool-btn' || sel === '.tool-btn[data-tool="bucket"]'
          ? [railBucket, gridBucket]
          : sel === '#tool-rail .tool-btn[data-tool]'
            ? [railBucket]
            : sel === '#brush-picker-grid .tool-btn[data-tool="bucket"]'
              ? [gridBucket]
              : [],
    });
    try {
      const picker = new PatternPickerPopover(shell as unknown as HTMLElement, {
        getActivePatternId: () => 'pat-stars',
        getCustomPatterns: () => [],
        ensureCustomPatternsHydrated: async () => undefined,
        onSelectPattern: noop,
        onSelectSolidColor: noop,
        onOpenPatternMaker: noop,
      });
      const prefs = { ...createDefaultPreferences(), tier: 'studio' as const, activeTool: 'bucket' as const };

      syncToolButtonsUi('bucket', true);
      picker.sync(prefs, 'pat-stars');
      expect([gridBucket.classList.contains('pattern-active'), activeBrush.dataset.patternArmed]).toEqual([
        true,
        'true',
      ]);

      shapesBtn.dataset.shapeArmed = 'true';
      syncDeskPopoverTriggers();
      picker.sync(prefs, 'pat-stars');
      expect([
        railBucket.classList.contains('pattern-active'),
        gridBucket.classList.contains('pattern-active'),
        gridBucket.dataset.patternArmed,
        activeBrush.dataset.patternArmed,
      ]).toEqual([false, false, undefined, undefined]);

      shapesBtn.dataset.shapeArmed = 'false';
      syncToolButtonsUi('bucket', true);
      picker.sync(prefs, 'pat-stars');
      expect([
        railBucket.classList.contains('pattern-active'),
        gridBucket.classList.contains('pattern-active'),
        activeBrush.dataset.patternArmed,
      ]).toEqual([true, true, 'true']);

      for (const [tier, expShapes, expStamps, expSizes] of [
        ['play', 9, 0, 3],
        ['create', 12, 6, 0],
        ['studio', 13, 12, 0],
      ] as const) {
        renderShapesPopover({
          shell: shell as unknown as HTMLElement,
          tier,
          styleMode: 'fill',
          dragMode: tier === 'play' ? 'trail' : 'grow',
          sizePreset: 'm',
          armed: null,
          onChangeStyle: noop,
          onChangeDragMode: noop,
          onChangeSizePreset: noop,
          onSelectShape: noop,
        });
        expect([
          shapesPopGrid.querySelectorAll('[data-shape-stamp]').length,
          shapesPopGrid.querySelectorAll('[data-scene-stamp-id]').length,
          shapesPopGrid.querySelectorAll('[data-shape-size]').length,
        ]).toEqual([expShapes, expStamps, expSizes]);
      }
    } finally {
      env.restore();
    }
  });
});

describe('Fold Cutouts: Circular Arc Clip, AA Fringe Prune, Proportional Slits & FoldStudioModal Guards', () => {
  it('handles fold_6/fold_8 circular outer-arc cuts, proportional scissor slits, AA fringe pruning, and cutout-craft teardown', () => {
    const cx = FOLD_WEDGE_SIZE * 0.5;
    const r = cx - Math.round(FOLD_WEDGE_SIZE * 0.0625); // 336
    const pt = (rad: number, ang: number) => ({
      x: Math.round(cx + rad * Math.sin(ang)),
      y: Math.round(cx - rad * Math.cos(ang)),
    });
    const inside6 = pt(r - 8, Math.PI / 6);
    expect(resolveFoldTapPoint(inside6, 'fold_6')).toEqual(inside6);
    const snapped6 = resolveFoldTapPoint(pt(r + 20, Math.PI / 6), 'fold_6');
    expect(snapped6).not.toBeNull();
    if (snapped6) expect(Math.hypot(snapped6.x - cx, snapped6.y - cx)).toBeCloseTo(r, 0);
    const arcSnip = normalizeScissorSnip([pt(r + 12, 0.2), pt(r - 50, 0.5), pt(r + 12, 0.8)], 'fold_6');
    expect(arcSnip?.kind === 'snip' && arcSnip.safetySlit).toBe(false);

    // 1-pass AA fringe cleanup: detached scrap + alpha=24..95 halos cleared, main 1px AA border preserved
    const w = 16;
    const rgba = new Uint8ClampedArray(w * w * 4);
    const setA = (x: number, y: number, a: number) => rgba.set([0, 174, 239, a], (y * w + x) * 4);
    for (let y = 2; y <= 6; y++) for (let x = 2; x <= 6; x++) setA(x, y, 255);
    setA(7, 4, 48);
    for (let y = 11; y <= 13; y++) for (let x = 11; x <= 13; x++) setA(x, y, 255);
    setA(10, 12, 64);
    setA(14, 12, 32);
    setA(0, 15, 40);
    const pruned = pruneDetachedCutoutScraps(rgba, w, w);
    expect([pruned.keptPixels, pruned.prunedScrapCount, rgba[(4 * w + 7) * 4 + 3]]).toEqual([25, 1, 48]);
    expect([
      rgba[(12 * w + 12) * 4 + 3],
      rgba[(12 * w + 10) * 4 + 3],
      rgba[(12 * w + 14) * 4 + 3],
      rgba[(15 * w + 0) * 4 + 3],
    ]).toEqual([0, 0, 0, 0]);

    const created: MockCanvasElement[] = [];
    const env = installMockDomEnv({ onCreateCanvas: (c) => created.push(c) });
    try {
      const slitOp: FoldCutOp = {
        kind: 'snip',
        points: [
          { x: 420, y: 180 },
          { x: 500, y: 240 },
        ],
        safetySlit: true,
      };
      const cornerOp: FoldCutOp = {
        kind: 'snip',
        points: [
          { x: 384, y: 60 },
          { x: 440, y: 140 },
          { x: 520, y: 90 },
        ],
        safetySlit: false,
      };
      const c260 = buildUnfoldedCutoutCanvas('fold_6', '#00AEEF', [slitOp, cornerOp], 260)
        .canvas as unknown as MockCanvasElement;
      const c768 = buildUnfoldedCutoutCanvas('fold_8', '#00AEEF', [slitOp, cornerOp], 768)
        .canvas as unknown as MockCanvasElement;
      expect(c260.arcCalls.some((a) => Math.abs(a[2] - 340 * (260 / 768)) < 0.05)).toBe(true);
      expect(c768.arcCalls.some((a) => Math.abs(a[2] - 340) < 0.05)).toBe(true);
      expect(c260.lastLineWidths[0]).toBeCloseTo(20 * (260 / 768), 3);
      expect(c260.lastLineWidths[6]).toBeCloseTo(24 * (260 / 768), 3);
      expect([c768.lastLineWidths[0], c768.lastLineWidths[8]]).toEqual([20, 24]);

      const pv = new MockCanvasElement();
      pv.width = 420;
      pv.height = 420;
      renderFoldedWedgePreview(pv.getContext(), 420, 'fold_6', '#00AEEF', [], []);
      expect(pv.arcCalls.length).toBeGreaterThanOrEqual(4);

      const beforeCutout = created.length;
      const cutout = buildCutoutStickerAsset('fold_6', '#00AEEF', [slitOp]);
      expect(cutout?.trayVisible).toBe(false);
      expect(created.slice(beforeCutout).every((c) => c.width === 0 && c.height === 0)).toBe(true);
    } finally {
      env.restore();
    }
  });

  it('enforces FoldStudioModal undo re-enable after <12% over-cut, double-commit/cap/MAX_OPS/multi-touch/lostpointercapture, touch bottom-crease reach, resize, and reduced motion', () => {
    const shell = new MockDomElement('div');
    const dialog = new MockDialogElement();
    const previewCanvas = new MockCanvasElement();
    const liveCol = new MockDomElement('div');
    const statusHint = new MockDomElement('p');
    const scissorsBtn = new MockButtonElement();
    const undoBtn = new MockButtonElement();
    const commitBtn = new MockButtonElement();
    const byId = new Map<string, MockDomElement>([
      ['fold-studio-dialog', dialog],
      ['fold-preview-canvas', previewCanvas],
      ['fold-live-unfolded-canvas', new MockCanvasElement()],
      ['fold-live-col', liveCol],
      ['fold-status-hint', statusHint],
      ['btn-fold-scissors', scissorsBtn],
      ['btn-fold-undo', undoBtn],
      ['btn-fold-commit', commitBtn],
      ['btn-close-fold-studio', new MockButtonElement()],
      ['fold-mode-tabs', new MockDomElement('div')],
      ['fold-punch-row', new MockDomElement('div')],
      ['fold-paper-row', new MockDomElement('div')],
    ]);

    let nextLiveAlpha = 255;
    const env = installMockDomEnv({
      width: 390,
      height: 844,
      byId,
      onCreateCanvas: (c) => {
        c.fillAlpha = nextLiveAlpha;
      },
    });
    try {
      let commitReturn = true;
      let commitCalls = 0;
      let reentrant = false;
      const modal = new FoldStudioModal(shell as unknown as HTMLElement, {
        onCommit: () => {
          commitCalls += 1;
          if (reentrant) {
            reentrant = false;
            commitBtn.dispatchEvent(new Event('click'));
          }
          return commitReturn;
        },
        onTapFeedback: noop,
        onCutFeedback: noop,
      });

      modal.open('create');
      expect([dialog.open, commitBtn.disabled, FOLD_MIN_AREA_RATIO]).toEqual([true, true, 0.12]);

      previewCanvas.dispatchEvent(
        makePointerEvent('pointerdown', { clientX: 130, clientY: 130, pointerType: 'mouse' })
      );
      expect(commitBtn.disabled).toBe(false);
      nextLiveAlpha = 0;
      previewCanvas.dispatchEvent(
        makePointerEvent('pointerdown', { clientX: 150, clientY: 140, pointerType: 'mouse' })
      );
      expect([commitBtn.disabled, statusHint.textContent.includes('Undo')]).toEqual([true, true]);
      nextLiveAlpha = 255;
      undoBtn.dispatchEvent(new Event('click'));
      expect(commitBtn.disabled).toBe(false);

      commitReturn = false;
      commitBtn.dispatchEvent(new Event('click'));
      expect([commitCalls, dialog.open, statusHint.textContent.includes('Sticker sheet is full')]).toEqual([
        1,
        true,
        true,
      ]);

      liveCol.dispatchEvent(new Event('click'));
      expect(liveCol.classList.contains('is-expanded')).toBe(true);
      env.setViewport(1024, 768);
      env.winTarget.dispatchEvent(new Event('resize'));
      expect([liveCol.classList.contains('is-expanded'), liveCol.getAttribute('aria-expanded')]).toEqual([
        false,
        'false',
      ]);

      scissorsBtn.dispatchEvent(new Event('click'));
      const priv = modal as unknown as {
        clientToWedge: (x: number, y: number, isTouch: boolean) => { x: number; y: number };
        activePointerId: number | null;
        ops: FoldCutOp[];
      };
      expect(priv.clientToWedge(130, 100, false).y - priv.clientToWedge(130, 100, true).y).toBeGreaterThan(
        25
      );
      expect(
        Math.abs(priv.clientToWedge(130, 255, false).y - priv.clientToWedge(130, 255, true).y)
      ).toBeLessThanOrEqual(2);

      previewCanvas.dispatchEvent(
        makePointerEvent('pointerdown', { pointerId: 1, clientX: 60, clientY: 80, pointerType: 'touch' })
      );
      previewCanvas.dispatchEvent(
        makePointerEvent('pointerdown', { pointerId: 2, clientX: 120, clientY: 80, pointerType: 'touch' })
      );
      expect(priv.activePointerId).toBe(1);
      previewCanvas.dispatchEvent(makePointerEvent('lostpointercapture', { pointerId: 1 }));
      expect(priv.activePointerId).toBeNull();

      while (priv.ops.length < MAX_FOLD_CUT_OPS) {
        priv.ops.push({ kind: 'punch', punch: 'heart', x: 450, y: 200, radius: 38 });
      }
      previewCanvas.dispatchEvent(
        makePointerEvent('pointerdown', { pointerId: 3, clientX: 60, clientY: 80, pointerType: 'mouse' })
      );
      expect(priv.activePointerId).toBeNull();

      env.body.classList.add('reduced-motion');
      commitReturn = true;
      reentrant = true;
      commitCalls = 0;
      commitBtn.dispatchEvent(new Event('click'));
      commitBtn.dispatchEvent(new Event('click'));
      expect([commitCalls, dialog.open, priv.ops.length]).toEqual([1, false, 0]);
    } finally {
      env.restore();
    }
  });
});
