import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BRUSH_SPECS,
  computeDabGeometry,
  computeRainbowHue,
  computeSmudgeTransferAlpha,
  getBrushDabMarginPx,
  getDabStepPx,
  getWetDabOpacity,
  MAX_STUDIO_BRUSH_SIZE_PX,
  MIN_STUDIO_BRUSH_SIZE_PX,
  SIZE_PEBBLE_PX,
  shouldUseWetTileComposite,
} from '../../src/core/brush-math';
import { MAX_BACKING_STORE_BYTES, WET_TILE_POOL_CAP, WET_TILE_SIZE } from '../../src/core/constants';
import { createPrng, deriveSeed, hexToRgba } from '../../src/core/prng';
import { buildRegionIdMap } from '../../src/core/region-mask';
import { quantizeCoord, quantizePoint, sampleSegmentDabs, sampleSplineDabs } from '../../src/core/spline';
import { renderBrushDab } from '../../src/render/brush-renderer';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { ColoringLayerController, type RegionClipMask } from '../../src/render/coloring-layer-controller';
import { executeStudioCommand, restoreCommandsWithCheckpoint } from '../../src/render/command-runner';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import {
  getMarkerGlazePasses,
  getWetCommitAlpha,
  getWetCompositeOp,
  stampStrokeDab,
} from '../../src/render/stroke-executor';
import {
  compositeWatercolorTiles,
  disposeWatercolorWorkScratches,
} from '../../src/render/watercolor-compositor';
import { computeClipTileIntersection, WetTilePool } from '../../src/render/wet-tile-pool';

describe('Brush Math, Deterministic PRNG & Centripetal Catmull-Rom Spline', () => {
  it('REPLAY-DET-01: produces deterministic seeded PRNG sequences and 0.25px quantized coordinates', () => {
    const a = createPrng(1337);
    const b = createPrng(1337);
    const seqA = Array.from({ length: 12 }, () => a.nextU32());
    const seqB = Array.from({ length: 12 }, () => b.nextU32());
    expect(seqA).toEqual(seqB);
    expect(deriveSeed(1337, 1)).not.toBe(deriveSeed(1337, 2));

    expect(quantizeCoord(100.13)).toBe(100.25);
    expect(quantizeCoord(100.12)).toBe(100);
    const pt = quantizePoint(12.37, 45.64, 0.77, 0.5, 1.23, 18.4);
    expect(pt.x).toBe(12.25);
    expect(pt.y).toBe(45.75);
  });

  it('samples uniform arc-length dabs along a Catmull-Rom spline with zero overshoots', () => {
    const pts = [
      quantizePoint(100, 100, 0.5, 0, 0, 0),
      quantizePoint(180, 140, 0.5, 0, 0, 16),
      quantizePoint(260, 110, 0.5, 0, 0, 32),
      quantizePoint(340, 200, 0.5, 0, 0, 48),
    ];
    const step = getDabStepPx('crayon', SIZE_PEBBLE_PX.m);
    const dabs = sampleSplineDabs(pts, step);
    expect(dabs.length).toBeGreaterThan(15);
    for (const d of dabs) {
      expect(d.x).toBeGreaterThanOrEqual(95);
      expect(d.x).toBeLessThanOrEqual(345);
      expect(d.y).toBeGreaterThanOrEqual(95);
      expect(d.y).toBeLessThanOrEqual(205);
    }
  });

  it('computes stylus tilt broadside stretch, finger velocity swell, and multi-finger rainbow hue offsets', () => {
    const upright = computeDabGeometry('crayon', 24, 1, 0.6, 0.1, 0, 0.5);
    const tilted = computeDabGeometry('crayon', 24, 1, 0.6, 0.8, Math.PI / 4, 0.5);
    expect(tilted.radiusX).toBeGreaterThan(upright.radiusX * 1.8);
    expect(tilted.toothThreshold).toBeGreaterThan(upright.toothThreshold);

    const h0 = computeRainbowHue(0, 0, 10);
    const h1 = computeRainbowHue(1, 0, 10);
    const h2 = computeRainbowHue(2, 0, 10);
    expect(Math.abs(h1 - h0)).toBe(72);
    expect(Math.abs(h2 - h1)).toBe(72);
    expect(hexToRgba('#EE3233')).toEqual([238, 50, 51, 255]);
  });

  it('produces bit-identical dab arrays between incremental segment sampling and full spline replay', () => {
    const pts = [
      quantizePoint(100, 100, 0.5, 0, 0, 0),
      quantizePoint(145, 130, 0.5, 0, 0, 14),
      quantizePoint(210, 118, 0.5, 0, 0, 29),
      quantizePoint(280, 195, 0.5, 0, 0, 46),
      quantizePoint(330, 230, 0.5, 0, 0, 62),
    ];
    const step = getDabStepPx('crayon', SIZE_PEBBLE_PX.m);
    const full = sampleSplineDabs(pts, step);

    const inc = [
      { x: pts[0].x, y: pts[0].y, p: pts[0].p, t: pts[0].t, a: pts[0].a, arcDist: 0, velocityPxPerMs: 0 },
    ];
    let carry = 0;
    let arc = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const seg = sampleSegmentDabs(
        pts[Math.max(0, i - 1)],
        pts[i],
        pts[i + 1],
        pts[Math.min(pts.length - 1, i + 2)],
        step,
        carry,
        arc
      );
      inc.push(...seg.dabs);
      carry = seg.nextCarry;
      arc = seg.nextArcDist;
    }
    expect(inc).toEqual(full);
  });

  it('uses multiply compositing for colored wet brushes and source-over for white / destination-out for eraser', () => {
    expect(getWetCompositeOp('marker', '#EE3233')).toBe('multiply');
    expect(getWetCompositeOp('watercolor', '#00AEEF')).toBe('multiply');
    expect(getWetCompositeOp('marker', '#FFFFFF')).toBe('source-over');
    expect(getWetCompositeOp('watercolor', '#FDFCF8')).toBe('source-over');
    expect(getWetCompositeOp('eraser')).toBe('destination-out');
  });

  it('acquires synchronized 2D display context (desynchronized: false) in canvas-stack.ts', () => {
    const canvasStackSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/render/canvas-stack.ts'), 'utf8');
    expect(canvasStackSrc).toContain("getContext('2d', { alpha: false, desynchronized: false })");
    expect(canvasStackSrc).not.toContain('desynchronized: true');
    expect(canvasStackSrc).not.toContain('!isWebKit');
  });

  it('uses hybrid non-commutative marker glaze passes for colors and source-over for near-white', () => {
    expect(getMarkerGlazePasses('#EE3233', 1)).toEqual([
      { op: 'multiply', alpha: 0.22 },
      { op: 'source-over', alpha: 0.72 },
    ]);
    expect(getMarkerGlazePasses('#EE3233', 0.5)).toEqual([
      { op: 'multiply', alpha: 0.11 },
      { op: 'source-over', alpha: 0.36 },
    ]);
    expect(getMarkerGlazePasses('#FFFFFF', 1)).toEqual([
      { op: 'source-over', alpha: BRUSH_SPECS.marker.defaultAlpha },
    ]);

    // Verify multiply+source-over stacking is non-commutative and later bright pigment shows on top of charcoal
    const applyGlaze = (
      dst: [number, number, number],
      src: [number, number, number],
      passes: ReadonlyArray<{ op: string; alpha: number }>
    ): [number, number, number] => {
      let out: [number, number, number] = [...dst];
      for (const p of passes) {
        out = [0, 1, 2].map((i) => {
          const blended = p.op === 'multiply' ? (out[i] * src[i]) / 255 : src[i];
          return Math.round(out[i] * (1 - p.alpha) + blended * p.alpha);
        }) as [number, number, number];
      }
      return out;
    };
    const passes = getMarkerGlazePasses('#FF0000', 1);
    const redThenCyan = applyGlaze(applyGlaze([252, 249, 242], [238, 50, 51], passes), [0, 174, 239], passes);
    const cyanThenRed = applyGlaze(applyGlaze([252, 249, 242], [0, 174, 239], passes), [238, 50, 51], passes);
    expect(redThenCyan[2]).toBeGreaterThan(cyanThenRed[2] + 60);
    expect(cyanThenRed[0]).toBeGreaterThan(redThenCyan[0] + 60);

    const yellowOverCharcoal = applyGlaze([43, 36, 29], [252, 209, 22], passes);
    expect(yellowOverCharcoal[0]).toBeGreaterThan(180);
    expect(yellowOverCharcoal[1]).toBeGreaterThan(145);
  });

  it('computes single-application wet commit alpha and eraser/rainbow opacity parity', () => {
    expect(getWetCommitAlpha('marker', 0.5)).toBeCloseTo(BRUSH_SPECS.marker.defaultAlpha * 0.5, 5);
    expect(getWetCommitAlpha('watercolor', 0.4)).toBeCloseTo(BRUSH_SPECS.watercolor.defaultAlpha * 0.4, 5);
    expect(getWetCommitAlpha('pattern_brush', 0.3)).toBeCloseTo(
      BRUSH_SPECS.pattern_brush.defaultAlpha * 0.3,
      5
    );
    expect(getWetCommitAlpha('eraser', 1)).toBe(1);
    expect(getWetCommitAlpha('eraser', 0.3)).toBeCloseTo(BRUSH_SPECS.eraser.defaultAlpha * 0.3, 5);
    expect(getWetCommitAlpha('smudge', 0.3)).toBe(1);
    for (const tool of ['crayon', 'chalk', 'spray', 'fineliner', 'rainbow_glitter'] as const) {
      expect(getWetCommitAlpha(tool, 0.3)).toBeCloseTo(0.3, 5);
      expect(shouldUseWetTileComposite(tool, 0.3, false)).toBe(true);
      expect(shouldUseWetTileComposite(tool, 1, false)).toBe(false);
      expect(getWetDabOpacity(tool, 0.3)).toBe(1);
    }
    expect(shouldUseWetTileComposite('smudge', 0.3, false)).toBe(false);
    expect(getWetDabOpacity('smudge', 0.3)).toBe(0.3);
    expect(computeSmudgeTransferAlpha(0.15)).toBeCloseTo(0.1, 4);
    expect(computeSmudgeTransferAlpha(0.5)).toBeGreaterThan(computeSmudgeTransferAlpha(0.25));
    expect(computeSmudgeTransferAlpha(1)).toBeCloseTo(0.72, 4);

    const recordedOps: string[] = [];
    const recordedFillStyles: string[] = [];
    const fakeCtxObj = {
      canvas: { width: 128, height: 128 },
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      fillStyle: '#000000',
      save: () => undefined,
      restore: () => undefined,
      beginPath: () => undefined,
      arc: () => undefined,
      moveTo: () => undefined,
      lineTo: () => undefined,
      closePath: () => undefined,
      createRadialGradient: () => ({ addColorStop: () => undefined }),
      fill: () => {
        recordedOps.push(fakeCtxObj.globalCompositeOperation);
        recordedFillStyles.push(String(fakeCtxObj.fillStyle));
      },
    };
    const fakeCtx = fakeCtxObj as unknown as CanvasRenderingContext2D;

    const dab = { x: 40, y: 40, p: 0.5, t: 0, a: 0, arcDist: 10, velocityPxPerMs: 0.2 };
    renderBrushDab(fakeCtx, dab, {
      tool: 'eraser',
      color: '#000000',
      sizePx: 26,
      opacity: 1,
      slotIndex: 0,
      strokeSeed: 1,
      dabIndex: 0,
      eraseAsMask: true,
    });
    renderBrushDab(fakeCtx, dab, {
      tool: 'eraser',
      color: '#000000',
      sizePx: 26,
      opacity: 1,
      slotIndex: 0,
      strokeSeed: 1,
      dabIndex: 0,
      eraseAsMask: false,
    });
    expect(recordedOps).toEqual(['source-over', 'destination-out']);

    recordedFillStyles.length = 0;
    renderBrushDab(fakeCtx, dab, {
      tool: 'rainbow_glitter',
      subMode: 'rainbow',
      color: '#EE3233',
      sizePx: 26,
      opacity: 0.25,
      slotIndex: 0,
      strokeSeed: 1,
      dabIndex: 0,
    });
    expect(recordedFillStyles[0]).toContain('0.235');
    expect(recordedFillStyles.some((s) => s.includes('0.12'))).toBe(true);
  });

  it('computes tight-bounds clip mask intersections, pins active regions, and trims WetTilePool overflow', () => {
    const mask: RegionClipMask = {
      canvas: {} as HTMLCanvasElement,
      offsetX: 100,
      offsetY: 140,
      width: 120,
      height: 80,
    };
    expect(computeClipTileIntersection(0, 0, mask)).toBeNull();
    expect(computeClipTileIntersection(0, 1, mask)).toEqual({
      sx: 0,
      sy: 0,
      dx: 100,
      dy: 12,
      w: 28,
      h: 80,
    });
    expect(computeClipTileIntersection(1, 1, mask)).toEqual({
      sx: 28,
      sy: 0,
      dx: 0,
      dy: 12,
      w: 92,
      h: 80,
    });

    const prevDoc = globalThis.document;
    const fakeCanvas = () => {
      const c = {
        width: 0,
        height: 0,
        getContext: () => ({
          clearRect: () => undefined,
          save: () => undefined,
          restore: () => undefined,
          drawImage: () => undefined,
          createImageData: (w: number, h: number) => ({
            data: new Uint8ClampedArray(w * h * 4),
            width: w,
            height: h,
          }),
          getImageData: (_x: number, _y: number, w: number, h: number) => ({
            data: new Uint8ClampedArray(w * h * 4),
            width: w,
            height: h,
          }),
          putImageData: () => undefined,
        }),
      };
      return c;
    };
    globalThis.document = { createElement: () => fakeCanvas() } as unknown as Document;
    try {
      const pool = new WetTilePool(
        () => MAX_BACKING_STORE_BYTES - (WET_TILE_POOL_CAP + 4) * WET_TILE_SIZE * WET_TILE_SIZE * 4
      );
      pool.beginStroke(1);
      // Touch 194 tiles (> cap 192, within 196 budget)
      pool.touchBounds(1, 0, 0, 1600, 1200, 1600, 1200);
      pool.touchBounds(1, 0, 0, 2000, 1600, 2048, 2048);
      expect(pool.getAllocatedTileCount()).toBeGreaterThan(WET_TILE_POOL_CAP);
      pool.rollbackStroke(1);
      expect(pool.getAllocatedTileCount()).toBeLessThanOrEqual(WET_TILE_POOL_CAP);

      // Multi-region tight bounds + pinning
      const w = 120;
      const h = 40;
      const rgba = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (const x of [0, 20, 40, 60, 80, 100, 119]) {
          const p = (y * w + x) * 4;
          rgba[p + 3] = 255;
        }
      }
      const map = buildRegionIdMap(rgba, w, h);
      const ctrl = new ColoringLayerController();
      const reg = new CanvasSurfaceRegistry();
      ctrl.setCustomColoringLayer('test-page', fakeCanvas() as unknown as HTMLCanvasElement, map, reg);
      const pinned = new Set<number>();
      for (let i = 0; i < 5; i++) {
        const rid = map.regions[i].id;
        const m = ctrl.getOrBuildRegionClipMask(rid, reg, pinned);
        expect(m).not.toBeNull();
        expect(m?.width).toBeLessThan(w);
        pinned.add(rid);
      }
      const m6 = ctrl.getOrBuildRegionClipMask(map.regions[5].id, reg, pinned);
      expect(m6).not.toBeNull();
      for (const rid of pinned) {
        expect(ctrl.getOrBuildRegionClipMask(rid, reg, pinned)?.canvas.width).toBeGreaterThan(0);
      }
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('tracks independent prevCopies per symmetry arm for smudge and restores coloring/paper/stickers cleanly', () => {
    const sampledPositions: Array<{ sx: number; sy: number }> = [];
    const layerCanvasToken = { width: 400, height: 400 };
    const mockLayerCtx = {
      canvas: layerCanvasToken,
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      save: () => undefined,
      restore: () => undefined,
      drawImage: () => undefined,
      clearRect: () => undefined,
    } as unknown as CanvasRenderingContext2D;

    const prevCopies = new Map<number, { x: number; y: number }>();
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: () => ({
        width: 96,
        height: 96,
        getContext: () => ({
          save: () => undefined,
          restore: () => undefined,
          setTransform: () => undefined,
          clearRect: () => undefined,
          translate: () => undefined,
          rotate: () => undefined,
          beginPath: () => undefined,
          ellipse: () => undefined,
          arc: () => undefined,
          fill: () => undefined,
          clip: () => undefined,
          drawImage: (source: unknown, sx: number, sy: number) => {
            if (source === layerCanvasToken) sampledPositions.push({ sx, sy });
          },
          createRadialGradient: () => ({ addColorStop: () => undefined }),
          fillRect: () => undefined,
        }),
      }),
    } as unknown as Document;
    try {
      const pool = new WetTilePool();
      stampStrokeDab({
        layerCtx: mockLayerCtx,
        wetPool: pool,
        poolStrokeId: 1,
        tool: 'smudge',
        subMode: 'rainbow',
        color: '#EE3233',
        sizePx: 20,
        opacity: 0.8,
        slotIndex: 0,
        seed: 7,
        dabIndex: 0,
        dab: { x: 100, y: 100, p: 0.5, t: 0, a: 0, arcDist: 0, velocityPxPerMs: 0 },
        prevCopies,
        isWet: false,
        hasClipMask: false,
        logicalWidth: 400,
        logicalHeight: 400,
        symmetry: 'mirror_x',
        symmetryCenter: { x: 200, y: 200 },
      });
      stampStrokeDab({
        layerCtx: mockLayerCtx,
        wetPool: pool,
        poolStrokeId: 1,
        tool: 'smudge',
        subMode: 'rainbow',
        color: '#EE3233',
        sizePx: 20,
        opacity: 0.8,
        slotIndex: 0,
        seed: 7,
        dabIndex: 1,
        dab: { x: 120, y: 100, p: 0.5, t: 0, a: 0, arcDist: 20, velocityPxPerMs: 0.2 },
        prevCopies,
        isWet: false,
        hasClipMask: false,
        logicalWidth: 400,
        logicalHeight: 400,
        symmetry: 'mirror_x',
        symmetryCenter: { x: 200, y: 200 },
      });
      // Arm 0 sampled from prev x=100; Arm 1 sampled from mirrored prev x=300 (zero getImageData)!
      expect(sampledPositions.length).toBeGreaterThanOrEqual(4);
      expect(sampledPositions[2].sx).toBeLessThan(120);
      expect(sampledPositions[3].sx).toBeGreaterThan(260);
    } finally {
      globalThis.document = prevDoc;
    }

    let paper: string = 'warm_ivory';
    const stickers = new StickerLayerManager();
    const coloring = new ColoringLayerController();
    const reg = new CanvasSurfaceRegistry();
    const host = {
      registry: reg,
      wetPool: new WetTilePool(),
      coloring,
      stickers,
      customPatternTiles: new Map<string, HTMLCanvasElement>(),
      getLogicalSize: () => ({ width: 400, height: 400 }),
      getLayerCtx: () => mockLayerCtx,
      getAllLayerCtxs: () => [mockLayerCtx],
      getInitialPaper: () => 'warm_ivory' as const,
      setActivePaper: (p: string) => {
        paper = p;
      },
      clearSelectedSticker: () => undefined,
    };

    const cmds = [
      { kind: 'set_paper' as const, id: 1, paperId: 'kraft_tan' as const },
      {
        kind: 'place_sticker' as const,
        id: 2,
        instance: {
          instanceId: 's1',
          assetId: 'star',
          cx: 100,
          cy: 100,
          scale: 1,
          rotationRad: 0,
          finish: 'matte' as const,
        },
      },
      { kind: 'clear_layer' as const, id: 3, layerIndex: 0 },
    ];
    restoreCommandsWithCheckpoint(host, cmds, 3, null);
    expect(paper).toBe('kraft_tan');
    expect(stickers.getInstances()).toHaveLength(0);

    // Undo clear_layer -> cursor 2 restores sticker
    restoreCommandsWithCheckpoint(host, cmds, 2, null);
    expect(stickers.getInstances()).toHaveLength(1);

    // Undo set_paper -> cursor 0 resets paper to initialPaper ('warm_ivory')
    restoreCommandsWithCheckpoint(host, cmds, 0, null);
    expect(paper).toBe('warm_ivory');
    expect(stickers.getInstances()).toHaveLength(0);

    executeStudioCommand(host, { kind: 'set_coloring', id: 4, pageId: null });
    expect(coloring.getActivePageId()).toBeNull();
  });

  it('executes and restores SetLayerStyleCommand opacity and blend mode', () => {
    const styleCalls: Array<{ idx: number; style: { opacity?: number; blendMode?: string } }> = [];
    let resets = 0;
    const reg = new CanvasSurfaceRegistry();
    const mockCtx = {
      canvas: { width: 64, height: 64 },
      clearRect: () => undefined,
      save: () => undefined,
      restore: () => undefined,
    } as unknown as CanvasRenderingContext2D;
    const host = {
      registry: reg,
      wetPool: new WetTilePool(),
      coloring: new ColoringLayerController(),
      stickers: new StickerLayerManager(),
      customPatternTiles: new Map<string, HTMLCanvasElement>(),
      getLogicalSize: () => ({ width: 64, height: 64 }),
      getLayerCtx: () => mockCtx,
      getAllLayerCtxs: () => [mockCtx],
      setActivePaper: () => undefined,
      setLayerStyle: (idx: number, style: { opacity?: number; blendMode?: string }) => {
        styleCalls.push({ idx, style });
      },
      resetLayerStyles: () => {
        resets += 1;
      },
      clearSelectedSticker: () => undefined,
    };
    const cmds = [
      {
        kind: 'set_layer_style' as const,
        id: 1,
        layerIndex: 1,
        opacity: 0.7,
        blendMode: 'multiply' as const,
      },
    ];
    restoreCommandsWithCheckpoint(host, cmds, 1, null);
    expect(resets).toBe(1);
    expect(styleCalls).toHaveLength(1);
    expect(styleCalls[0]).toEqual({
      idx: 1,
      style: { opacity: 0.7, blendMode: 'multiply', visible: undefined },
    });
  });

  it('composites watercolor tiles with granulated wash + neighbor rim pass and zero getImageData calls', () => {
    const ops: Array<{ op: string; alpha: number; dx: number; dy: number }> = [];
    const targetCtx = {
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      save: () => undefined,
      restore: () => undefined,
      drawImage: (_src: unknown, dx: number, dy: number) => {
        ops.push({
          op: String(targetCtx.globalCompositeOperation),
          alpha: targetCtx.globalAlpha,
          dx,
          dy,
        });
      },
    } as unknown as CanvasRenderingContext2D;

    const neighborQueries: Array<[number, number]> = [];
    const tileCanvas = { width: 128, height: 128 } as unknown as HTMLCanvasElement;
    const neighborCanvas = { width: 128, height: 128 } as unknown as HTMLCanvasElement;
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: () => ({
        width: 132,
        height: 132,
        getContext: () => ({
          save: () => undefined,
          restore: () => undefined,
          setTransform: () => undefined,
          translate: () => undefined,
          clearRect: () => undefined,
          fillRect: () => undefined,
          drawImage: () => undefined,
          createPattern: () => ({}),
          createImageData: (w: number, h: number) => ({
            data: new Uint8ClampedArray(w * h * 4),
            width: w,
            height: h,
          }),
          putImageData: () => undefined,
        }),
      }),
    } as unknown as Document;

    try {
      compositeWatercolorTiles({
        tiles: [
          {
            tx: 1,
            ty: 2,
            tile: { canvas: tileCanvas, ctx: {} as CanvasRenderingContext2D },
            version: 1,
          },
        ],
        getNeighborCanvas: (tx, ty) => {
          neighborQueries.push([tx, ty]);
          return tx === 2 && ty === 2 ? neighborCanvas : null;
        },
        targetCtx,
        compositeOp: 'multiply',
        opacity: 1,
      });
      // Non-commutative hybrid glaze wash (multiply 0.18 + source-over 0.30) + source-over rim (0.42)
      expect(ops).toHaveLength(3);
      expect(ops[0]).toEqual({ op: 'multiply', alpha: 0.18, dx: 128, dy: 256 });
      expect(ops[1]).toEqual({ op: 'source-over', alpha: 0.3, dx: 128, dy: 256 });
      expect(ops[2]).toEqual({ op: 'source-over', alpha: 0.42, dx: 128, dy: 256 });
      // Queries the 4 cardinal surrounding neighbors around (1,2)
      expect(neighborQueries).toHaveLength(4);

      ops.length = 0;
      compositeWatercolorTiles({
        tiles: [
          { tx: 0, ty: 0, tile: { canvas: tileCanvas, ctx: {} as CanvasRenderingContext2D }, version: 1 },
        ],
        getNeighborCanvas: () => null,
        targetCtx,
        compositeOp: 'source-over',
        opacity: 1,
      });
      expect(ops).toEqual([
        { op: 'source-over', alpha: 0.42, dx: 0, dy: 0 },
        { op: 'source-over', alpha: 0.42, dx: 0, dy: 0 },
      ]);

      ops.length = 0;
      compositeWatercolorTiles({
        tiles: [
          { tx: 0, ty: 0, tile: { canvas: tileCanvas, ctx: {} as CanvasRenderingContext2D }, version: 1 },
        ],
        getNeighborCanvas: () => null,
        targetCtx,
        compositeOp: 'multiply',
        opacity: 1,
        softEdge: true,
      });
      // Soft edge keeps 2 wash passes (multiply 0.18 + source-over 0.36) and skips hard capillary rim pass
      expect(ops).toEqual([
        { op: 'multiply', alpha: 0.18, dx: 0, dy: 0 },
        { op: 'source-over', alpha: 0.36, dx: 0, dy: 0 },
      ]);
    } finally {
      disposeWatercolorWorkScratches();
      globalThis.document = prevDoc;
    }
  });

  it('provides adequate tile checkout margins for tilted chalk, crayon, and spray dabs', () => {
    // Full stylus tilt (tiltMag=1, pressure=1): chalk dust reaches 0.5*1.28*2.6*1.4*1.45*sizePx ≈ 3.38*sizePx
    expect(getBrushDabMarginPx('chalk', 40)).toBeGreaterThanOrEqual(Math.ceil(40 * 3.38) + 4);
    expect(getBrushDabMarginPx('chalk', 96)).toBeGreaterThanOrEqual(Math.ceil(96 * 3.38) + 4);
    expect(getBrushDabMarginPx('crayon', 40)).toBeGreaterThanOrEqual(Math.ceil(40 * 1.9) + 10);
    expect(getBrushDabMarginPx('spray', 96)).toBeGreaterThanOrEqual(Math.ceil(96 * 1.5) + 10);
  });

  it('preserves rich-core spray brush density and tight dab spacing', () => {
    expect(BRUSH_SPECS.spray.defaultAlpha).toBeGreaterThanOrEqual(0.8);
    expect(BRUSH_SPECS.spray.spacingFactor).toBeLessThanOrEqual(0.4);
  });

  it('supports fine 3px Studio and 9px S-pebble geometry without degenerate steps or radii', () => {
    expect(MIN_STUDIO_BRUSH_SIZE_PX).toBe(3);
    expect(MAX_STUDIO_BRUSH_SIZE_PX).toBe(96);
    expect(SIZE_PEBBLE_PX.s).toBe(9);
    for (const tool of ['fineliner', 'marker', 'crayon', 'eraser'] as const) {
      const geom = computeDabGeometry(tool, MIN_STUDIO_BRUSH_SIZE_PX, 1, 0.5, 0, 0, 0.2);
      const step = getDabStepPx(tool, MIN_STUDIO_BRUSH_SIZE_PX);
      expect(Number.isFinite(geom.radiusX)).toBe(true);
      expect(geom.radiusX).toBeGreaterThanOrEqual(1.0);
      expect(Number.isFinite(step)).toBe(true);
      expect(step).toBeGreaterThanOrEqual(1.25);
    }
  });
});
