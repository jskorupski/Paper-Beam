import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import {
  BRUSH_SPECS,
  computeDabGeometry,
  EDGE_SOFTNESS_TOOLS,
  getBrushDabMarginPx,
  getWetTileDabMarginPx,
  OPACITY_HIDDEN_TOOLS,
} from '../../src/core/brush-math';
import {
  canvasToWedgePoint,
  computeFoldWedgeViewTransform,
  expandSymmetryPoint,
  expandSymmetryPointInto,
  FOLD_WEDGE_SIZE,
  getFoldCreaseEdges,
  getFoldModesForTier,
  getFoldWedgePolygon,
  getSymmetryGuideLines,
  getSymmetryModesForTier,
  normalizeScissorSnip,
  pruneDetachedCutoutScraps,
  resolveFoldTapPoint,
  type SymmetryCopy,
  wedgeToCanvasPoint,
} from '../../src/core/fold-math';
import { getShapeSymmetryBoundsList, renderShapeCommand } from '../../src/core/shapes';
import type { SymmetryMode } from '../../src/core/types';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { ColoringLayerController } from '../../src/render/coloring-layer-controller';
import { compositeDisplayFrame } from '../../src/render/display-compositor';
import { encodeFoldPaperStyle, parseFoldPaperStyle } from '../../src/render/fold-renderer';
import { ReplayStrokeAnimator } from '../../src/render/replay-stroke-animator';
import { promoteConcurrentDryPeersOp } from '../../src/render/stack-command-ops';
import {
  DirtyRectTracker,
  expandDirtyBounds,
  trackStrokeBeginDirty,
  trackStrokeExtendDirty,
} from '../../src/render/stack-dirty-rect';
import {
  type ActiveStrokeUndoSession,
  allocateDryStrokeUndoSession,
  snapshotDryStrokeUndoArea,
} from '../../src/render/stack-tile-ops';
import {
  markCommandLayerHasPixels,
  stackBeginStrokeWithUndo,
  stackCancelStrokeWithUndo,
  stackEndStrokeWithUndo,
  stackExtendStrokeWithUndo,
  stackRunTileUndoOrRedoWithCtx,
} from '../../src/render/stack-undo-wrappers';
import {
  type ActiveStrokeState,
  buildStrokeCommandFromActive,
  createActiveStrokeState,
  replayStrokeCommand,
} from '../../src/render/stroke-executor';
import {
  hasActiveSymmetricStroke,
  SYMMETRY_GUIDE_FADE_IN_MS,
  SYMMETRY_GUIDE_FADE_OUT_MS,
  SYMMETRY_GUIDE_HOLD_MS,
  SymmetryGuideFadeController,
} from '../../src/render/symmetry-guide-fade';
import { packTileKey, WetTilePool } from '../../src/render/wet-tile-pool';
import {
  createMinimalStackHarness,
  createPixelMockCanvas,
  makeEmptyScene,
  makeMinimalCompositeInput,
  makeSixWedgeMap,
  noop,
} from './canvas-test-helpers';

describe('Symmetry Transforms & Studio Tier Isolation', () => {
  it('enforces exact tier progression for Fold-Cut and Symmetry modes', () => {
    expect(getFoldModesForTier('play')).toEqual(['fold_2', 'fold_4', 'fold_6']);
    expect(getFoldModesForTier('create')).toContain('fold_8');
    expect(getFoldModesForTier('create')).toContain('accordion_4');
    expect(getFoldModesForTier('studio')).toContain('accordion_6');

    expect(getSymmetryModesForTier('play')).toEqual(['none', 'mirror_x', 'quad', 'radial_6']);
    expect(getSymmetryModesForTier('create')).toEqual([
      'none',
      'mirror_x',
      'mirror_y',
      'quad',
      'radial_6',
      'radial_8',
    ]);
    expect(getSymmetryModesForTier('studio')).toHaveLength(10);
    expect(getSymmetryModesForTier('studio')).toContain('pinwheel_8');
    expect(getSymmetryModesForTier('studio')).toContain('spiral');
  });

  it('expands symmetry points with exact dihedral/rotational counts and zero NaNs', () => {
    const expectedCounts: Record<SymmetryMode, number> = {
      none: 1,
      mirror_x: 2,
      mirror_y: 2,
      quad: 4,
      radial_6: 6,
      radial_8: 8,
      radial_12: 12,
      pinwheel_6: 6,
      pinwheel_8: 8,
      spiral: 6,
      spiral_vortex: 6,
      spiral_ccw: 6,
      spiral_double: 6,
    };

    const cx = 800;
    const cy = 600;
    for (const [mode, count] of Object.entries(expectedCounts) as [SymmetryMode, number][]) {
      const copies = expandSymmetryPoint(960, 440, cx, cy, mode, 120);
      expect(copies).toHaveLength(count);
      const radius0 = Math.hypot(copies[0].x - cx, copies[0].y - cy);
      for (const c of copies) {
        expect(Number.isFinite(c.x)).toBe(true);
        expect(Number.isFinite(c.y)).toBe(true);
        if (mode !== 'spiral_vortex') {
          expect(Math.hypot(c.x - cx, c.y - cy)).toBeCloseTo(radius0, 5);
        }
      }
    }

    // Mirror X reflects across cx; Pinwheel 6 rotates purely without mirror-x
    const mx = expandSymmetryPoint(920, 500, cx, cy, 'mirror_x');
    expect(mx[1].x).toBe(680);
    expect(mx[1].y).toBe(500);

    const p6 = expandSymmetryPoint(900, 600, cx, cy, 'pinwheel_6');
    expect(p6[3].x).toBeCloseTo(700, 4);
    expect(p6[3].y).toBeCloseTo(600, 4);

    expect(getSymmetryGuideLines(cx, cy, 1600, 1200, 'none')).toHaveLength(0);
    expect(getSymmetryGuideLines(cx, cy, 1600, 1200, 'quad')).toHaveLength(2);
    expect(getSymmetryGuideLines(cx, cy, 1600, 1200, 'radial_12')).toHaveLength(6);
  });
});

describe('Folded-Paper Wedge Geometry, Safety Scissors & Scrap Pruning', () => {
  it('generates closed wedge polygons and differentiates edge-to-edge snips from interior safety slits', () => {
    for (const mode of getFoldModesForTier('studio')) {
      const poly = getFoldWedgePolygon(mode);
      expect(poly.length).toBeGreaterThanOrEqual(3);
      for (const pt of poly) {
        expect(pt.x).toBeGreaterThanOrEqual(0);
        expect(pt.x).toBeLessThanOrEqual(FOLD_WEDGE_SIZE);
      }
    }

    // Edge-to-edge snip on fold_2 (vertical spine at x=384 to right edge at x=720)
    const edgeCut = normalizeScissorSnip(
      [
        { x: 386, y: 200 },
        { x: 550, y: 240 },
        { x: 718, y: 210 },
      ],
      'fold_2'
    );
    expect(edgeCut?.kind).toBe('snip');
    expect(edgeCut && edgeCut.kind === 'snip' ? edgeCut.safetySlit : true).toBe(false);

    // Interior short snip stays a non-destructive safety slit
    const internalSlit = normalizeScissorSnip(
      [
        { x: 500, y: 300 },
        { x: 560, y: 340 },
      ],
      'fold_2'
    );
    expect(internalSlit?.kind).toBe('snip');
    expect(internalSlit && internalSlit.kind === 'snip' ? internalSlit.safetySlit : false).toBe(true);
  });

  it('prunes detached small floating scraps while keeping the main connected cutout intact', () => {
    const w = 64;
    const h = 64;
    const rgba = new Uint8ClampedArray(w * h * 4);
    const fillRect = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          rgba[i] = 0;
          rgba[i + 1] = 174;
          rgba[i + 2] = 239;
          rgba[i + 3] = 255;
        }
      }
    };

    // Main connected body (24x24 = 576px) + 2 small detached islands (3x3 = 9px each)
    fillRect(20, 20, 44, 44);
    fillRect(4, 4, 7, 7);
    fillRect(54, 52, 57, 55);

    const res = pruneDetachedCutoutScraps(rgba, w, h);
    expect(res.keptPixels).toBe(576);
    expect(res.prunedScrapCount).toBe(2);
    expect(res.prunedPixels).toBe(18);
    expect(rgba[(5 * w + 5) * 4 + 3]).toBe(0);
    expect(rgba[(30 * w + 30) * 4 + 3]).toBe(255);
  });

  it('captures per-arm dry CoW Undo tiles and multi-rect symmetry dirty bounds without full-canvas stalls', () => {
    const mockCtx = {
      save: noop,
      restore: noop,
      setTransform: noop,
      clearRect: noop,
      drawImage: noop,
      getImageData: () => ({ data: new Uint8ClampedArray(128 * 128 * 4), width: 128, height: 128 }),
    };
    const layer = { width: 1600, height: 1200, getContext: () => mockCtx } as unknown as HTMLCanvasElement;
    const sess: ActiveStrokeUndoSession = {
      beforeScene: makeEmptyScene(),
      beforeTilesByKey: new Map(),
      eraseAllLayers: false,
    };
    snapshotDryStrokeUndoArea({
      session: sess,
      pts: [
        { x: 200, y: 200, p: 0.7, t: 0, a: 0, dt: 0 },
        { x: 230, y: 220, p: 0.7, t: 16, a: 0, dt: 16 },
      ],
      tool: 'crayon',
      layerIndex: 0,
      sizePx: 24,
      symmetry: 'mirror_x',
      layers: [layer],
      layerHasPixels: [false],
      logicalWidth: 1600,
      logicalHeight: 1200,
    });
    expect(sess.beforeTilesByKey.size).toBeGreaterThanOrEqual(2);
    expect(sess.beforeTilesByKey.size).toBeLessThan(16);

    const p0 = { x: 200, y: 200, p: 0.7, t: 0, a: 0, dt: 0 };
    const p1 = { x: 225, y: 215, p: 0.7, t: 16, a: 0, dt: 16 };
    const beginDirty = trackStrokeBeginDirty({
      dirtyRects: [],
      prevTailRects: [],
      fullFrameDirty: false,
      stroke: undefined,
      activeStrokeCount: 1,
      symmetryMode: 'quad',
      rippleCount: 0,
      sizePx: 24,
      pt: p0,
      logicalWidth: 1600,
      logicalHeight: 1200,
    });
    expect(beginDirty.fullFrameDirty).toBe(false);
    expect(beginDirty.dirtyRects).toHaveLength(4);

    const extDirty = trackStrokeExtendDirty({
      dirtyRects: beginDirty.dirtyRects,
      prevTailRects: beginDirty.prevTailRects,
      fullFrameDirty: false,
      stroke: {
        pointerId: 1,
        slotIndex: 0,
        tool: 'marker',
        subMode: 'rainbow',
        color: '#EE3233',
        sizePx: 24,
        opacity: 1,
        layerIndex: 0,
        symmetry: 'quad',
        symmetryCenter: { x: 800, y: 600 },
        seed: 42,
        dabIndex: 1,
        carry: 0,
        arcDist: 0,
        committedSegIdx: 0,
        points: [p0, p1],
        isWet: true,
        clipMask: null,
        lockedRegionId: 0,
      },
      prevLast: p0,
      newPoints: [p1],
      activeStrokeCount: 1,
      symmetryMode: 'quad',
      rippleCount: 0,
      logicalWidth: 1600,
      logicalHeight: 1200,
    });
    expect(extDirty.fullFrameDirty).toBe(false);
    expect(extDirty.dirtyRects).toHaveLength(4);
  });

  it('zooms and centers folded wedges, snaps near-edge taps, and round-trips paper finishes', () => {
    const view4 = computeFoldWedgeViewTransform('fold_4', 440);
    expect(view4.scale).toBeGreaterThan((440 / FOLD_WEDGE_SIZE) * 1.4);
    const canvasPt = wedgeToCanvasPoint(256, 128, 440, 'fold_4');
    const roundTrip = canvasToWedgePoint(canvasPt.x, canvasPt.y, 440, 'fold_4');
    expect(Math.abs(roundTrip.x - 256)).toBeLessThanOrEqual(1);
    expect(Math.abs(roundTrip.y - 128)).toBeLessThanOrEqual(1);

    expect(getFoldCreaseEdges('fold_2')).toHaveLength(1);
    expect(getFoldCreaseEdges('fold_4')).toHaveLength(2);
    expect(getFoldCreaseEdges('fold_8')).toHaveLength(2);

    expect(resolveFoldTapPoint({ x: 460, y: 140 }, 'fold_4')).toEqual({ x: 460, y: 140 });
    const snapped = resolveFoldTapPoint({ x: 350, y: 140 }, 'fold_4', 48);
    expect(snapped).toEqual({ x: 384, y: 140 });
    expect(resolveFoldTapPoint({ x: 40, y: 40 }, 'fold_4', 48)).toBeNull();

    const glitter = encodeFoldPaperStyle('#FF3B30', 'glitter');
    expect(parseFoldPaperStyle(glitter)).toEqual({ finish: 'glitter', hex: '#FF3B30' });
    const foil = encodeFoldPaperStyle(glitter, 'foil');
    expect(parseFoldPaperStyle(foil)).toEqual({ finish: 'foil', hex: '#FF3B30' });
    expect(parseFoldPaperStyle('#00AEEF')).toEqual({ finish: 'solid', hex: '#00AEEF' });

    const packedA = packTileKey(12, 7);
    const packedB = packTileKey(12, 8);
    expect(packedA).not.toBe(packedB);
  });

  it('matches expandSymmetryPointInto with expandSymmetryPoint, tightens marker tile margins, and defers dry undo readbacks', () => {
    const cx = 800;
    const cy = 600;
    const scratch: SymmetryCopy[] = [];
    for (const mode of getSymmetryModesForTier('studio')) {
      const expected = expandSymmetryPoint(960, 440, cx, cy, mode, 120);
      const count = expandSymmetryPointInto(960, 440, cx, cy, mode, 120, scratch);
      expect(count).toBe(expected.length);
      expect(scratch.slice(0, count)).toEqual(expected);
    }

    const markerMargin = getWetTileDabMarginPx('marker', 48);
    expect(markerMargin).toBeLessThan(getBrushDabMarginPx('marker', 48));
    const maxGeom = computeDabGeometry('marker', 48, 1, 1, 0, 0, 0);
    const halfDiag = Math.hypot(maxGeom.radiusX * 1.05, Math.max(2.4, maxGeom.radiusX * 0.72) * 0.5);
    expect(markerMargin).toBeGreaterThan(halfDiag);

    const mockLayer = { width: 1200, height: 1200, getContext: () => null } as unknown as HTMLCanvasElement;
    const registry = new CanvasSurfaceRegistry();
    const deferredSess = allocateDryStrokeUndoSession({
      beforeScene: makeEmptyScene(),
      eraseAllLayers: false,
      layerHasPixels: [false],
      layers: [mockLayer],
      targetLayers: [0],
      width: 1200,
      height: 1200,
      allowDeferredBackup: true,
      registry,
    });
    snapshotDryStrokeUndoArea({
      session: deferredSess,
      pts: [
        { x: 200, y: 200, p: 0.7, t: 0, a: 0, dt: 0 },
        { x: 350, y: 260, p: 0.7, t: 16, a: 0, dt: 16 },
      ],
      tool: 'crayon',
      layerIndex: 0,
      sizePx: 32,
      symmetry: 'radial_12',
      layers: [mockLayer],
      layerHasPixels: [true],
      logicalWidth: 1200,
      logicalHeight: 1200,
    });
    // Mid-drag records touched coords with zero synchronous beforeTiles getImageData stalls
    expect(deferredSess.beforeTilesByKey.size).toBe(0);
    expect(deferredSess.dryTouchedCoordsByKey?.size).toBeGreaterThanOrEqual(12);

    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document: unknown }).document = {
      createElement: () => ({ width: 0, height: 0, getContext: () => ({}) }),
    };
    try {
      const pool = new WetTilePool();
      const touchedOut = pool.touchBounds(1, 100, 100, 260, 260, 1600, 1200);
      expect(touchedOut.length).toBe(9);
      expect(pool.getStrokeTile(1, 1, 1)).toBeDefined();
    } finally {
      if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document: unknown }).document = prevDoc;
    }
  });

  it('fades symmetry guidelines smoothly on active symmetric strokes and hides when idle or erasing', () => {
    expect(hasActiveSymmetricStroke(new Map(), 'radial_6')).toBe(false);
    expect(hasActiveSymmetricStroke(new Map([[1, { symmetry: 'none' }]]), 'radial_6')).toBe(false);
    expect(hasActiveSymmetricStroke(new Map([[1, { symmetry: 'radial_6' }]]), 'none')).toBe(false);
    expect(hasActiveSymmetricStroke(new Map([[1, { symmetry: 'radial_6' }]]), 'radial_6')).toBe(true);

    const ctrl = new SymmetryGuideFadeController();
    let t = 1000;

    // Idle with radial_6 selected -> stays hidden (0)
    const idleStep = ctrl.step('radial_6', false, t, false);
    expect(idleStep).toEqual({ opacity: 0, animating: false, changed: false });

    // Start symmetric stroke -> smooth ease-out fade-in across SYMMETRY_GUIDE_FADE_IN_MS
    const beginStep = ctrl.step('radial_6', true, t, false);
    expect(beginStep.opacity).toBeGreaterThan(0);
    expect(beginStep.animating).toBe(true);
    t += 48;
    const midIn = ctrl.step('radial_6', true, t, false);
    expect(midIn.opacity).toBeGreaterThan(beginStep.opacity);
    expect(midIn.animating).toBe(true);
    t += SYMMETRY_GUIDE_FADE_IN_MS;
    const fullIn = ctrl.step('radial_6', true, t, false);
    expect(fullIn.opacity).toBe(1);
    expect(fullIn.animating).toBe(false);

    // Lift pen -> holds steady during SYMMETRY_GUIDE_HOLD_MS before fading out
    const startHold = ctrl.step('radial_6', false, t, false);
    expect(startHold.opacity).toBe(1);
    expect(startHold.animating).toBe(true);
    t += SYMMETRY_GUIDE_HOLD_MS - 20;
    expect(ctrl.step('radial_6', false, t, false).opacity).toBe(1);

    // Past hold window -> fades out cleanly to 0 across SYMMETRY_GUIDE_FADE_OUT_MS
    t += 20 + SYMMETRY_GUIDE_FADE_OUT_MS * 0.5;
    const midOut = ctrl.step('radial_6', false, t, false);
    expect(midOut.opacity).toBeGreaterThan(0);
    expect(midOut.opacity).toBeLessThan(1);
    expect(midOut.animating).toBe(true);
    for (let i = 0; i < 8; i++) {
      t += 64;
      ctrl.step('radial_6', false, t, false);
    }
    const doneOut = ctrl.step('radial_6', false, t, false);
    expect(doneOut.opacity).toBe(0);
    expect(doneOut.animating).toBe(false);

    // Reduced-motion snaps instantly without animation frames, and mode='none' resets immediately
    expect(ctrl.step('mirror_x', true, t, true)).toEqual({ opacity: 1, animating: false, changed: true });
    expect(ctrl.step('mirror_x', false, t + 16, true)).toEqual({
      opacity: 0,
      animating: false,
      changed: true,
    });
    ctrl.step('mirror_x', true, t + 32, false);
    expect(ctrl.step('none', true, t + 48, false)).toEqual({ opacity: 0, animating: false, changed: true });
  });

  it('applies active symmetry to Eraser and Shapes, expands shape undo bounds, and gates edge/opacity tools', () => {
    const eraserStroke = createActiveStrokeState({
      pointerId: 7,
      slotIndex: 0,
      layerIndex: 0,
      tool: 'eraser',
      subMode: 'rainbow',
      color: '#EE3233',
      sizePx: 24,
      opacity: 1,
      brushEdge: 'soft',
      seed: 123,
      symmetry: 'quad',
      logicalWidth: 1600,
      logicalHeight: 1200,
      pt: { x: 240, y: 200, p: 0.7, t: 0, a: 0, dt: 0 },
      eraseAllLayers: true,
      activeStrokes: new Map(),
      coloring: { getLockedStrokeRegion: () => ({ lockedRegionId: 0, clipMask: null }) } as never,
      registry: {} as never,
      wetPool: new WetTilePool(),
    });
    expect(eraserStroke.symmetry).toBe('quad');
    expect(eraserStroke.brushEdge).toBe('soft');

    const shapeBoxes = getShapeSymmetryBoundsList({
      cx: 240,
      cy: 220,
      rx: 32,
      ry: 32,
      strokeWidth: 4,
      symmetry: 'mirror_x',
      centerX: 800,
      centerY: 600,
    });
    expect(shapeBoxes).toHaveLength(2);
    expect((shapeBoxes[1].minX + shapeBoxes[1].maxX) * 0.5).toBeCloseTo(1360, 0);

    const translates: Array<[number, number]> = [];
    const mockShapeCtx = {
      canvas: { width: 1600, height: 1200 },
      save: noop,
      restore: noop,
      translate: (x: number, y: number) => translates.push([x, y]),
      rotate: noop,
      scale: noop,
      beginPath: noop,
      ellipse: noop,
      fill: noop,
      stroke: noop,
    } as unknown as CanvasRenderingContext2D;
    renderShapeCommand(mockShapeCtx, {
      kind: 'shape',
      id: 1,
      layerIndex: 0,
      shapeKind: 'circle',
      cx: 300,
      cy: 250,
      rx: 28,
      ry: 28,
      rotationRad: 0,
      color: '#EE3233',
      symmetry: 'mirror_x',
      symmetryCenter: { x: 800, y: 600 },
      styleMode: 'fill',
      strokeWidth: 4,
    });
    expect(translates).toEqual([
      [300, 250],
      [1300, 250],
    ]);
    expect([...EDGE_SOFTNESS_TOOLS]).toEqual(['marker', 'watercolor', 'spray', 'eraser']);
    expect([...OPACITY_HIDDEN_TOOLS]).toEqual(['bucket', 'eyedropper', 'eraser']);
    expect(BRUSH_SPECS.eraser.isWetComposite).toBe(true);
  });

  it('tracks live spiral symmetry dirty rects using pre-advance prevArcDist without clipping arms', () => {
    const tracker = new DirtyRectTracker();
    const p0 = { x: 1100, y: 600, p: 0.5, t: 0, a: 0, dt: 0 };
    const p1 = { x: 1100, y: 780, p: 0.5, t: 0, a: 0, dt: 16 };
    const p2 = { x: 1100, y: 960, p: 0.5, t: 0, a: 0, dt: 32 };
    const stroke = {
      pointerId: 1,
      slotIndex: 0,
      layerIndex: 0,
      tool: 'crayon' as const,
      subMode: 'rainbow' as const,
      color: '#EE3233',
      sizePx: 20,
      opacity: 1,
      seed: 1,
      symmetry: 'spiral' as const,
      symmetryCenter: { x: 800, y: 600 },
      points: [p0, p1, p2],
      committedSegIdx: 1,
      carry: 0,
      arcDist: 180, // already advanced to p1 after stackExtendStrokeOp
      dabIndex: 10,
      isWet: false,
      lockedRegionId: 0,
      clipMask: null,
    };
    tracker.fullFrameDirty = false;
    tracker.onStrokeExtend(stroke, p1, [p2], 1, 'spiral', 0, 1600, 1200, 0, 0);
    const rects = tracker.consumeCompositeRects(true, 1, 'spiral', 0);
    expect(rects).not.toBeNull();
    const midCopies = expandSymmetryPoint(1100, 690, 800, 600, 'spiral', 90);
    for (const cp of midCopies) {
      const covered = (rects ?? []).some(
        (r) => cp.x >= r.minX && cp.x <= r.maxX && cp.y >= r.minY && cp.y <= r.maxY
      );
      expect(covered).toBe(true);
    }
  });

  it('restores dry Spiral multi-segment cancel/undo/redo pixel-exact and keeps blank-layer Eraser layerHasPixels=false', () => {
    const prevDoc = globalThis.document;
    globalThis.document = { createElement: () => createPixelMockCanvas() } as unknown as Document;
    try {
      const size = 256;
      const layer = createPixelMockCanvas(size, size);
      for (let i = 0; i < size * size; i++) layer.buf.set([i & 255, (i >> 3) & 255, 90, 255], i * 4);
      const baseline = layer.buf.slice();
      const { ctx, wetPool, layerHasPixels } = createMinimalStackHarness(size, layer, 'spiral');
      const pts = [
        { x: 210, y: 128, p: 0.7, t: 0, a: 0, dt: 0 },
        { x: 200, y: 185, p: 0.7, t: 16, a: 0, dt: 16 },
        { x: 155, y: 220, p: 0.7, t: 32, a: 0, dt: 16 },
        { x: 96, y: 220, p: 0.7, t: 48, a: 0, dt: 16 },
      ];
      const bufferCompare = (Buffer as unknown as { compare: (a: Uint8Array, b: Uint8Array) => number })
        .compare;
      const cmpRgba = (a: Uint8ClampedArray, b: Uint8ClampedArray): number =>
        bufferCompare(
          new Uint8Array(a.buffer, a.byteOffset, a.byteLength),
          new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
        );
      stackBeginStrokeWithUndo(ctx, 1, 0, 'fineliner', 'rainbow', '#EE3233', 12, 1, pts[0]);
      stackExtendStrokeWithUndo(ctx, 1, [pts[1]]);
      stackExtendStrokeWithUndo(ctx, 1, [pts[2], pts[3]]);
      stackCancelStrokeWithUndo(ctx, 1);
      expect(cmpRgba(layer.buf, baseline)).toBe(0);

      stackBeginStrokeWithUndo(ctx, 2, 0, 'fineliner', 'rainbow', '#EE3233', 12, 1, pts[0]);
      stackExtendStrokeWithUndo(ctx, 2, [pts[1]]);
      stackExtendStrokeWithUndo(ctx, 2, [pts[2], pts[3]]);
      expect(stackEndStrokeWithUndo(ctx, 2, 'studio')).not.toBeNull();
      expect(cmpRgba(layer.buf, baseline)).not.toBe(0);
      const painted = layer.buf.slice();
      expect(stackRunTileUndoOrRedoWithCtx(ctx, 'undo')).toBe(true);
      expect(cmpRgba(layer.buf, baseline)).toBe(0);
      expect(stackRunTileUndoOrRedoWithCtx(ctx, 'redo')).toBe(true);
      expect(cmpRgba(layer.buf, painted)).toBe(0);

      layerHasPixels[0] = false;
      stackBeginStrokeWithUndo(ctx, 3, 0, 'eraser', 'rainbow', '#000', 24, 1, pts[0]);
      stackExtendStrokeWithUndo(ctx, 3, [pts[1]]);
      const eraseCmd = stackEndStrokeWithUndo(ctx, 3, 'studio');
      expect(eraseCmd).not.toBeNull();
      expect(layerHasPixels[0]).toBe(false);
      if (eraseCmd) {
        const flags = [false];
        markCommandLayerHasPixels(flags, eraseCmd);
        expect(flags[0]).toBe(false);
      }
      wetPool.disposeAll();
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('builds No Spill x Symmetry union masks (mirror_x, radial_6) with Replay parity, promotes peers, and filters inverted dirty rects', () => {
    const prevDoc = globalThis.document;
    globalThis.document = { createElement: () => createPixelMockCanvas() } as unknown as Document;
    try {
      const dim = 120;
      const map = makeSixWedgeMap(dim);
      expect(map.regions.length).toBe(6);

      const reg = new CanvasSurfaceRegistry();
      const coloring = new ColoringLayerController();
      coloring.setCustomColoringLayer('radial-wedges', {} as HTMLCanvasElement, map, reg);
      const wetPool = new WetTilePool();
      const activeStrokes = new Map<number, ActiveStrokeState>();
      const pt = { x: 86, y: 40, p: 0.7, t: 0, a: 0, dt: 0 };
      const baseStroke = {
        slotIndex: 0,
        layerIndex: 0,
        tool: 'crayon' as const,
        subMode: 'rainbow' as const,
        color: '#EE3233',
        sizePx: 16,
        opacity: 1,
        seed: 1,
        logicalWidth: dim,
        logicalHeight: dim,
        pt,
        activeStrokes,
        coloring,
        registry: reg,
        wetPool,
      };
      const mirrorStroke = createActiveStrokeState({ ...baseStroke, pointerId: 1, symmetry: 'mirror_x' });
      expect(mirrorStroke.lockedRegionIds).toHaveLength(2);
      expect(mirrorStroke.clipMask?.surfaceId).toBe('l2-sym-mask');

      const radialStroke = createActiveStrokeState({
        ...baseStroke,
        pointerId: 2,
        slotIndex: 1,
        seed: 2,
        symmetry: 'radial_6',
      });
      expect(radialStroke.lockedRegionIds).toHaveLength(6);
      expect(radialStroke.clipMask?.surfaceId).toBe('l2-sym-mask-2');

      const cmd = buildStrokeCommandFromActive(99, radialStroke);
      expect(cmd.lockedRegionIds).toHaveLength(6);
      coloring.releaseUnionClipMask(mirrorStroke.clipMask?.surfaceId, reg);
      coloring.releaseUnionClipMask(radialStroke.clipMask?.surfaceId, reg);
      activeStrokes.clear();
      expect(reg.getSurfaceCount()).toBe(0);

      const fakeCtx = createPixelMockCanvas(dim, dim).getContext();
      replayStrokeCommand({
        cmd,
        targetCtx: fakeCtx,
        wetPool,
        registry: reg,
        coloring,
        logicalWidth: dim,
        logicalHeight: dim,
      });
      expect(reg.getSurfaceCount()).toBe(0);

      const anim = new ReplayStrokeAnimator();
      const animDeps = {
        registry: reg,
        wetPool,
        coloring,
        customPatternTiles: new Map(),
        activeStrokes,
        layerCtxs: [fakeCtx],
        logicalWidth: dim,
        logicalHeight: dim,
      };
      anim.begin(cmd, animDeps, 1, 1);
      expect(reg.getSurfaceCount()).toBe(1);
      anim.advance(1000);
      expect(reg.getSurfaceCount()).toBe(0);

      const dryPeer: ActiveStrokeState = {
        ...mirrorStroke,
        pointerId: 5,
        isWet: false,
        symmetry: 'none',
        clipMask: null,
        lockedRegionId: 0,
        points: [pt, { x: 96, y: 48, p: 0.7, t: 16, a: 0, dt: 16 }],
      };
      activeStrokes.set(5, dryPeer);
      const dryUndo = allocateDryStrokeUndoSession({
        beforeScene: makeEmptyScene(),
        eraseAllLayers: false,
        layerHasPixels: [false],
        layers: [document.createElement('canvas')],
        targetLayers: [0],
        width: dim,
        height: dim,
        allowDeferredBackup: true,
        registry: reg,
      });
      const undoMap = new Map<number, ActiveStrokeUndoSession>([[5, dryUndo]]);
      const hasPix = [true];
      const promoteBase = {
        activeStrokes,
        activeStrokeUndo: undoMap,
        layerCtxs: [fakeCtx],
        layerHasPixels: hasPix,
        registry: reg,
        wetPool,
        width: dim,
        height: dim,
      };
      expect(promoteConcurrentDryPeersOp({ ...promoteBase, layerIndex: 1 })).toBe(false);
      expect(promoteConcurrentDryPeersOp({ ...promoteBase, layerIndex: 0 })).toBe(true);
      expect([dryPeer.isWet, hasPix[0]]).toEqual([true, false]);
      expect(wetPool.getStrokeTiles(5).length).toBeGreaterThan(0);

      const fade = new SymmetryGuideFadeController();
      fade.step('radial_6', true, 100, false);
      expect(fade.step('radial_6', true, 5100, false).opacity).toBeLessThan(1);
      fade.step('radial_6', true, 5164, false);
      fade.step('radial_6', false, 5200, false);
      const midOut = fade.step('radial_6', false, 5420, false);
      expect(fade.step('radial_6', true, 5436, false).opacity).toBeGreaterThanOrEqual(midOut.opacity);
      fade.reset();
      expect(fade.getOpacity()).toBe(0);

      expect(expandDirtyBounds(null, 200, 100, 100, 200, 800, 600)).toBeNull();
      const tracker = new DirtyRectTracker();
      tracker.fullFrameDirty = false;
      tracker.addDirtyBoxes([{ minX: 200, minY: 100, maxX: 100, maxY: 200 }], 800, 600);
      expect(tracker.dirtyRects).toHaveLength(0);
      let compositeFills = 0;
      const dispCtx = {
        save: noop,
        restore: noop,
        fillRect: () => (compositeFills += 1),
        createPattern: () => ({}),
      } as unknown as CanvasRenderingContext2D;
      const invInput = makeMinimalCompositeInput(dispCtx, dim, wetPool, {
        dirtyLogicalRects: [{ minX: 90, minY: 20, maxX: 30, maxY: 80 }],
        allowPartialClip: true,
      });
      expect(compositeDisplayFrame(invInput).hasActiveRipples).toBe(false);
      expect(compositeFills).toBe(0);
      wetPool.disposeAll();
    } finally {
      globalThis.document = prevDoc;
    }
  });
});
