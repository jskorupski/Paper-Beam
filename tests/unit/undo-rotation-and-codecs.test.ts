import { describe, expect, it } from 'vitest';
import { CommandHistory } from '../../src/core/command-log';
import { UNDO_DEPTH_BY_TIER, UNDO_MAX_BYTES } from '../../src/core/constants';
import { encodeBlankRle } from '../../src/core/rle-codec';
import { CanvasStack } from '../../src/render/canvas-stack';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { ColoringLayerController } from '../../src/render/coloring-layer-controller';
import type { RotationOriginSnapshot, RotationSyncHost } from '../../src/render/rotation-expansion';
import { DirtyRectTracker } from '../../src/render/stack-dirty-rect';
import { runStackHistoryDirOp, runStackHistoryWithRotationOp } from '../../src/render/stack-rotation-ops';
import { performTileUndoOrRedoOnStack } from '../../src/render/stack-tile-ops';
import {
  type StackMutationCtx,
  stackClearActiveWithUndo,
  stackClearAllWithUndo,
} from '../../src/render/stack-undo-wrappers';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import {
  captureCompressedUndoTiles,
  disposeTileUndoScratch,
  restoreCompressedUndoTiles,
  TileUndoManager,
  type UndoSceneSnapshot,
} from '../../src/render/tile-undo';
import { WetTilePool } from '../../src/render/wet-tile-pool';

function makeScene(overrides?: Partial<UndoSceneSnapshot>): UndoSceneSnapshot {
  return {
    paperId: 'warm_ivory',
    coloringPageId: null,
    lineArtVisible: true,
    activeLayerIndex: 0,
    layers: [{ visible: true, opacity: 1, blendMode: 'normal' }],
    stickers: [],
    ...overrides,
  };
}

function makeOriginSnapshot(
  regionBytes = 0,
  regionCount = 0,
  width = 16,
  height = 16,
  withRawBytes = false
): RotationOriginSnapshot {
  return {
    width,
    height,
    layersRle: [withRawBytes ? new Uint8Array(64) : encodeBlankRle(width * height)],
    layerHasPixels: [true],
    lineArtAlphaRle: withRawBytes ? new Uint8Array(32) : null,
    regionMap:
      regionBytes > 0
        ? {
            width: 16,
            height: 16,
            ids: new Uint8Array(regionBytes),
            regions: Array.from({ length: regionCount }, (_, i) => ({
              id: i + 1,
              minX: 0,
              minY: 0,
              maxX: 4,
              maxY: 4,
              area: 16,
            })),
          }
        : null,
    coloringPageId: null,
    coloringLayout: null,
    stickers: [],
  };
}

function installPixelCanvasDoc() {
  const prevDoc = globalThis.document;
  const makeCanvas = (initW = 1, initH = 1) => {
    let cw = initW;
    let ch = initH;
    let buf = new Uint8ClampedArray(Math.max(1, cw * ch * 4));
    const ctx = {
      canvas: null as unknown as HTMLCanvasElement,
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      save: () => undefined,
      restore: () => undefined,
      setTransform: () => undefined,
      translate: () => undefined,
      scale: () => undefined,
      beginPath: () => undefined,
      rect: () => undefined,
      clip: () => undefined,
      stroke: () => undefined,
      strokeRect: () => undefined,
      createPattern: () => null,
      clearRect: (x: number, y: number, w: number, h: number) => {
        for (let py = Math.max(0, y); py < Math.min(ch, y + h); py++) {
          for (let px = Math.max(0, x); px < Math.min(cw, x + w); px++) {
            const o = (py * cw + px) * 4;
            buf[o] = buf[o + 1] = buf[o + 2] = buf[o + 3] = 0;
          }
        }
      },
      fillRect: () => undefined,
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      putImageData: (
        img: { width: number; height: number; data: Uint8ClampedArray },
        dx: number,
        dy: number
      ) => {
        for (let py = 0; py < img.height; py++) {
          const ty = dy + py;
          if (ty < 0 || ty >= ch) continue;
          for (let px = 0; px < img.width; px++) {
            const tx = dx + px;
            if (tx < 0 || tx >= cw) continue;
            const si = (py * img.width + px) * 4;
            const di = (ty * cw + tx) * 4;
            buf.set(img.data.subarray(si, si + 4), di);
          }
        }
      },
      getImageData: (sx: number, sy: number, sw: number, sh: number) => {
        const out = new Uint8ClampedArray(sw * sh * 4);
        for (let py = 0; py < sh; py++) {
          const y = sy + py;
          if (y < 0 || y >= ch) continue;
          for (let px = 0; px < sw; px++) {
            const x = sx + px;
            if (x < 0 || x >= cw) continue;
            const si = (y * cw + x) * 4;
            const di = (py * sw + px) * 4;
            out.set(buf.subarray(si, si + 4), di);
          }
        }
        return { width: sw, height: sh, data: out };
      },
      drawImage: (
        src: { _buf?: Uint8ClampedArray; width: number; height: number },
        sx = 0,
        sy = 0,
        sw?: number,
        sh?: number,
        dx?: number,
        dy?: number,
        dw?: number,
        dh?: number
      ) => {
        if (!src?._buf) return;
        const srcW = sw ?? src.width;
        const srcH = sh ?? src.height;
        const dstX = dx ?? sx;
        const dstY = dy ?? sy;
        const dstW = dw ?? srcW;
        const dstH = dh ?? srcH;
        const readX = dx === undefined ? 0 : sx;
        const readY = dy === undefined ? 0 : sy;
        for (let py = 0; py < dstH; py++) {
          const ty = dstY + py;
          const ry = readY + py;
          if (ty < 0 || ty >= ch || ry < 0 || ry >= src.height) continue;
          for (let px = 0; px < dstW; px++) {
            const tx = dstX + px;
            const rx = readX + px;
            if (tx < 0 || tx >= cw || rx < 0 || rx >= src.width) continue;
            const si = (ry * src.width + rx) * 4;
            const di = (ty * cw + tx) * 4;
            buf.set(src._buf.subarray(si, si + 4), di);
          }
        }
      },
    };
    const canvas = {
      get _buf() {
        return buf;
      },
      get width() {
        return cw;
      },
      set width(v: number) {
        cw = v;
        buf = new Uint8ClampedArray(Math.max(1, cw * ch * 4));
      },
      get height() {
        return ch;
      },
      set height(v: number) {
        ch = v;
        buf = new Uint8ClampedArray(Math.max(1, cw * ch * 4));
      },
      getContext: () => ctx,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: cw, height: ch }),
      dataset: {} as Record<string, string>,
      style: { setProperty: () => undefined },
    };
    ctx.canvas = canvas as unknown as HTMLCanvasElement;
    return {
      canvas: canvas as unknown as HTMLCanvasElement & { _buf: Uint8ClampedArray },
      ctx: ctx as unknown as CanvasRenderingContext2D,
    };
  };

  globalThis.document = {
    createElement: () => makeCanvas().canvas,
    documentElement: { dataset: {} },
  } as unknown as Document;

  return {
    makeCanvas,
    restore: () => {
      disposeTileUndoScratch();
      globalThis.document = prevDoc;
    },
  };
}

describe('TileUndoManager Boundaries, Rotation Undo/Redo, Stack Safety & Binary Codecs', () => {
  it('enforces 40-depth cap for create/studio, >24 MB single-entry retention, exact totalBytes, regionMap accounting, and orphan remapTransition stripping', () => {
    const mgr = new TileUndoManager();
    const s0 = makeScene({ paperId: 'warm_ivory' });
    const s1 = makeScene({ paperId: 'cold_press' });

    // Create & Studio both enforce depth 40
    expect(UNDO_DEPTH_BY_TIER.create).toBe(40);
    expect(UNDO_DEPTH_BY_TIER.studio).toBe(40);
    for (let i = 0; i < 45; i++) {
      mgr.push(
        { commandCursorDelta: 1, beforeScene: s0, afterScene: s1, beforeTiles: [], afterTiles: [] },
        'create'
      );
    }
    expect(mgr.getUndoDepth()).toBe(40);
    expect(mgr.getTotalBytes()).toBe(40 * 256);

    // Single entry exceeding 24 MB is retained when it is the sole entry, then evicted once a second arrives
    mgr.clear();
    const overCapTile = new Uint8Array(UNDO_MAX_BYTES + 1024);
    mgr.push(
      {
        commandCursorDelta: 1,
        beforeScene: s0,
        afterScene: s1,
        beforeTiles: [{ layer: 0, tx: 0, ty: 0, w: 128, h: 128, rleBytes: overCapTile, isEmpty: false }],
        afterTiles: [],
      },
      'studio'
    );
    expect(mgr.getUndoDepth()).toBe(1);
    expect(mgr.getTotalBytes()).toBe(256 + overCapTile.byteLength + 48);
    expect(mgr.getTotalBytes()).toBeGreaterThan(UNDO_MAX_BYTES);

    mgr.push(
      { commandCursorDelta: 1, beforeScene: s0, afterScene: s1, beforeTiles: [], afterTiles: [] },
      'studio'
    );
    expect(mgr.getUndoDepth()).toBe(1);
    expect(mgr.getTotalBytes()).toBe(256);

    // Exact getTotalBytes() across undo -> branch discard -> popTopSetPaper
    mgr.clear();
    const tA = new Uint8Array(100);
    const tB = new Uint8Array(300);
    mgr.push(
      {
        commandCursorDelta: 1,
        beforeScene: s0,
        afterScene: s1,
        beforeTiles: [{ layer: 0, tx: 0, ty: 0, w: 128, h: 128, rleBytes: tA, isEmpty: false }],
        afterTiles: [],
      },
      'studio'
    );
    mgr.push(
      {
        commandCursorDelta: 1,
        beforeScene: s1,
        afterScene: s0,
        beforeTiles: [{ layer: 0, tx: 0, ty: 0, w: 128, h: 128, rleBytes: tB, isEmpty: false }],
        afterTiles: [],
      },
      'studio'
    );
    const bytesA = 256 + 100 + 48;
    const bytesB = 256 + 300 + 48;
    expect(mgr.getTotalBytes()).toBe(bytesA + bytesB);

    mgr.undo([], 1600, 1200);
    // Branch with a set_paper entry -> discards entry B cleanly and tracks exact bytes
    mgr.push(
      {
        commandCursorDelta: 1,
        beforeScene: s0,
        afterScene: s1,
        beforeTiles: [],
        afterTiles: [],
        isSetPaper: true,
      },
      'studio'
    );
    expect(mgr.getTotalBytes()).toBe(bytesA + 256);
    expect(mgr.popTopSetPaper()).toBe(true);
    expect(mgr.getTotalBytes()).toBe(bytesA);

    // beforeOrigin.regionMap byte accounting + stripping orphaned leading remapTransition on eviction
    mgr.clear();
    mgr.push(
      { commandCursorDelta: 1, beforeScene: s0, afterScene: s1, beforeTiles: [], afterTiles: [] },
      'play'
    );
    const originWithRegion = makeOriginSnapshot(4096, 10, 1200, 1600, true);
    mgr.push(
      {
        commandCursorDelta: 1,
        beforeScene: s1,
        afterScene: s1,
        beforeTiles: [],
        afterTiles: [],
        remapTransition: {
          beforeOrigin: originWithRegion,
          afterLayout: {
            width: 1600,
            height: 1200,
            sx: 0,
            sy: 0,
            sw: 1200,
            sh: 1600,
            dx: 200,
            dy: 0,
            drawW: 1200,
            drawH: 1200,
            scale: 0.75,
          },
        },
      },
      'play'
    );
    // Entry 0 (256) + remapTransition (256 + (64+16) + (32+16) + (4096 + 10*32))
    const expectedRemapBytes = 256 + 80 + 48 + 4096 + 320;
    expect(mgr.getTotalBytes()).toBe(256 + expectedRemapBytes);
    expect(mgr.getUndoDepth()).toBe(1);

    // Push 25 user entries (Play cap = 25): Entry 0 evicts, leaving remapTransition at index 0 -> stripped automatically!
    for (let i = 0; i < UNDO_DEPTH_BY_TIER.play; i++) {
      mgr.push(
        { commandCursorDelta: 1, beforeScene: s0, afterScene: s1, beforeTiles: [], afterTiles: [] },
        'play'
      );
    }
    expect(mgr.getUndoDepth()).toBe(UNDO_DEPTH_BY_TIER.play);
    expect(mgr.getTotalBytes()).toBe(UNDO_DEPTH_BY_TIER.play * 256);
  });

  it('captures and restores batched multi-tile chunks (>64 tiles) and sub-128x128 edge tiles losslessly', () => {
    const env = installPixelCanvasDoc();
    try {
      // 1150x1050 has 9x9 = 81 tiles (>64-tile single atlas chunk) with 126x26 edge tiles on right/bottom!
      const W = 1150;
      const H = 1050;
      const layer = env.makeCanvas(W, H);
      // Paint a pixel inside the very last sub-128x128 edge tile (tx=8, ty=8 -> ox=1024, oy=1024)
      const pxIdx = (1030 * W + 1140) * 4;
      layer.canvas._buf.set([12, 180, 240, 255], pxIdx);
      // Paint a pixel in chunk 1 (tx=0, ty=0)
      layer.canvas._buf.set([220, 40, 50, 255], (5 * W + 5) * 4);

      const coords = [];
      for (let ty = 0; ty < 9; ty++) {
        for (let tx = 0; tx < 9; tx++) coords.push({ layer: 0, tx, ty });
      }
      const captured = captureCompressedUndoTiles([layer.canvas], coords, W, H, [true]);
      expect(captured).toHaveLength(81);
      const edgeTile = captured.find((t) => t.tx === 8 && t.ty === 8);
      expect(edgeTile?.w).toBe(126);
      expect(edgeTile?.h).toBe(26);
      expect(edgeTile?.isEmpty).toBe(false);

      // Clear layer and restore from captured compressed tiles
      layer.ctx.clearRect(0, 0, W, H);
      expect(layer.canvas._buf[pxIdx + 3]).toBe(0);
      const dirty = restoreCompressedUndoTiles(captured, [layer.ctx], W, H);
      expect(dirty).toHaveLength(81);
      expect(Array.from(layer.canvas._buf.subarray(pxIdx, pxIdx + 4))).toEqual([12, 180, 240, 255]);
      expect(Array.from(layer.canvas._buf.subarray((5 * W + 5) * 4, (5 * W + 5) * 4 + 4))).toEqual([
        220, 40, 50, 255,
      ]);
    } finally {
      env.restore();
    }
  });

  it('steps stepRedoRemapTransition & runStackHistoryWithRotationOp (with syncRotatedArtboardOp on Redo and reclampZoom)', () => {
    const env = installPixelCanvasDoc();
    try {
      const tileUndo = new TileUndoManager();
      const history = new CommandHistory();
      const s0 = makeScene({ paperId: 'warm_ivory' });
      const s1 = makeScene({ paperId: 'cold_press' });
      const s2 = makeScene({ paperId: 'kraft_tan' });
      const afterLayout = {
        width: 1600,
        height: 1000,
        sx: 0,
        sy: 0,
        sw: 1200,
        sh: 1600,
        dx: 200,
        dy: 0,
        drawW: 750,
        drawH: 1000,
        scale: 0.625,
      };
      // Pre-rotation stroke -> remapTransition -> post-rotation stroke
      tileUndo.push(
        { commandCursorDelta: 1, beforeScene: s0, afterScene: s1, beforeTiles: [], afterTiles: [] },
        'studio'
      );
      tileUndo.push(
        {
          commandCursorDelta: 1,
          beforeScene: s1,
          afterScene: s1,
          beforeTiles: [],
          afterTiles: [],
          remapTransition: { beforeOrigin: makeOriginSnapshot(), afterLayout },
        },
        'studio'
      );
      tileUndo.push(
        { commandCursorDelta: 1, beforeScene: s1, afterScene: s2, beforeTiles: [], afterTiles: [] },
        'studio'
      );

      let logicalW = 1600;
      let logicalH = 1000;
      let rotOrigin: RotationOriginSnapshot | null = null;
      const resizeCalls: Array<{ w: number; h: number; hasRemap: boolean }> = [];
      let reclampCount = 0;

      const rotHost: RotationSyncHost = {
        state: {
          get logicalWidth() {
            return logicalW;
          },
          set logicalWidth(v: number) {
            logicalW = v;
          },
          get logicalHeight() {
            return logicalH;
          },
          set logicalHeight(v: number) {
            logicalH = v;
          },
          zoom: 1,
          activeStrokes: new Map(),
          layers: [env.makeCanvas(16, 16).canvas],
          layerCtxs: [env.makeCanvas(16, 16).ctx],
          layerHasPixels: [true],
          coloring: new ColoringLayerController(),
          stickers: new StickerLayerManager(),
          registry: new CanvasSurfaceRegistry(),
        } as never,
        getRotationOrigin: () => rotOrigin,
        setRotationOrigin: (snap) => {
          rotOrigin = snap;
        },
        resizeArtboardWithRemap: (w, h, _t, _k, remap) => {
          logicalW = w;
          logicalH = h;
          resizeCalls.push({ w, h, hasRemap: Boolean(remap) });
        },
        setZoomOne: () => undefined,
        markReplaceAllTilesDelta: () => undefined,
      };

      const deltas: Array<{ replaceAllTiles: boolean; commandCursorDelta: number }> = [];
      const mockCtx = {
        tileUndo,
        layers: [],
        layerCtxs: [],
        layerVisible: [true],
        layerOpacity: [1],
        layerBlendMode: ['normal'],
        layerHasPixels: [true],
        ripples: [],
        setSelectedStickerId: () => undefined,
        stickers: new StickerLayerManager(),
        coloring: new ColoringLayerController(),
        registry: new CanvasSurfaceRegistry(),
        getCurrentTier: () => 'studio' as const,
        getLogicalSize: () => ({ width: logicalW, height: logicalH }),
        setActivePaper: () => undefined,
        setLineArtVisible: () => undefined,
        setActiveLayerIndex: () => undefined,
        shiftHistoryCursor: () => undefined,
        setDelta: (d: { replaceAllTiles: boolean; commandCursorDelta: number }) => deltas.push(d),
        renderFull: () => undefined,
      } as unknown as StackMutationCtx;

      // 1) Undo post-rotation stroke (cursor 3 -> 2; now remapTransition is at top)
      expect(
        runStackHistoryWithRotationOp({
          dir: 'undo',
          rotHost,
          vpW: 844,
          vpH: 390,
          tier: 'studio',
          getCtx: () => mockCtx,
          getRunnerHost: () => ({}) as never,
          history,
          allowHistoryFallback: false,
          executeCommand: () => undefined,
        })
      ).toBe(true);

      // 2) Undo across remapTransition + pre-rotation stroke (cursor 2 -> 0)
      let undoRemapCalled = 0;
      let redoRemapCalled = 0;
      expect(
        runStackHistoryWithRotationOp({
          dir: 'undo',
          rotHost,
          vpW: 390,
          vpH: 844,
          tier: 'studio',
          getCtx: () => mockCtx,
          getRunnerHost: () => ({}) as never,
          history,
          allowHistoryFallback: false,
          executeCommand: () => undefined,
          onStepRemapUndo: () => {
            undoRemapCalled += 1;
            logicalW = 1200;
            logicalH = 1600;
          },
        })
      ).toBe(true);
      expect(undoRemapCalled).toBe(1);
      expect(deltas.at(-1)).toMatchObject({ replaceAllTiles: true, commandCursorDelta: -2 });

      // 3) Redo pre-rotation stroke (cursor 0 -> 1; remapTransition is next in redo stack)
      expect(
        runStackHistoryWithRotationOp({
          dir: 'redo',
          rotHost,
          vpW: 390,
          vpH: 844,
          tier: 'studio',
          getCtx: () => mockCtx,
          getRunnerHost: () => ({}) as never,
          history,
          allowHistoryFallback: false,
          executeCommand: () => undefined,
        })
      ).toBe(true);

      // 4) Redo across remapTransition while in portrait viewport (390x844) -> calls onStepRemapRedo AND syncRotatedArtboardOp!
      resizeCalls.length = 0;
      rotOrigin = null;
      expect(
        runStackHistoryWithRotationOp({
          dir: 'redo',
          rotHost,
          vpW: 390,
          vpH: 844,
          tier: 'studio',
          getCtx: () => mockCtx,
          getRunnerHost: () => ({}) as never,
          history,
          allowHistoryFallback: false,
          executeCommand: () => undefined,
          onStepRemapRedo: (lay) => {
            redoRemapCalled += 1;
            logicalW = lay.width;
            logicalH = lay.height;
          },
        })
      ).toBe(true);
      expect(redoRemapCalled).toBe(1);
      expect(deltas.at(-1)).toMatchObject({ replaceAllTiles: true, commandCursorDelta: 2 });
      // syncRotatedArtboardOp adapted landscape 1600x1000 artboard to portrait 390x844 viewport
      expect(resizeCalls.some((c) => c.hasRemap && c.h > c.w)).toBe(true);

      // 5) Direct stepRedoRemapTransition & runStackHistoryDirOp reclampZoom when zoom > 1.001
      const directUndo = new TileUndoManager();
      directUndo.push(
        { commandCursorDelta: 1, beforeScene: s0, afterScene: s1, beforeTiles: [], afterTiles: [] },
        'studio'
      );
      directUndo.push(
        {
          commandCursorDelta: 1,
          beforeScene: s1,
          afterScene: s1,
          beforeTiles: [],
          afterTiles: [],
          remapTransition: { beforeOrigin: makeOriginSnapshot(), afterLayout },
        },
        'studio'
      );
      expect(directUndo.stepUndoRemapTransition()?.remapTransition?.afterLayout.width).toBe(1600);
      expect(directUndo.stepRedoRemapTransition()?.remapTransition?.afterLayout.width).toBe(1600);

      // runStackHistoryDirOp triggers reclampZoom when zoom > 1.001 and logical dims changed
      const zoomState = {
        logicalWidth: 1600,
        logicalHeight: 1000,
        currentTier: 'studio' as const,
        zoom: 2,
        activeStrokes: new Map(),
        layers: [env.makeCanvas(16, 16).canvas],
        layerCtxs: [env.makeCanvas(16, 16).ctx],
        layerHasPixels: [true],
        coloring: new ColoringLayerController(),
        stickers: new StickerLayerManager(),
        registry: new CanvasSurfaceRegistry(),
      };
      rotOrigin = null;
      runStackHistoryDirOp({
        dir: 'undo',
        state: zoomState as never,
        rotHost: { ...rotHost, state: zoomState as never },
        stageSize: { width: 390, height: 844 },
        displayWidth: 390,
        displayHeight: 844,
        getCtx: () => ({ ...mockCtx, tileUndo: directUndo }) as unknown as StackMutationCtx,
        getRunnerHost: () => ({}) as never,
        history,
        allowHistoryFallback: false,
        executeCommand: () => undefined,
        resizeArtboard: (w, h) => {
          zoomState.logicalWidth = w;
          zoomState.logicalHeight = h;
        },
        reclampZoom: () => {
          reclampCount += 1;
        },
      });
      expect(reclampCount).toBe(1);
    } finally {
      env.restore();
    }
  });

  it('clears tileUndo on resizeArtboard(!remap), cancels active strokes on Clear, and clamps lineArtVisible=true on cross-tier downgrade Undo', () => {
    const env = installPixelCanvasDoc();
    try {
      const displayCanvas = env.makeCanvas(64, 64).canvas;
      const stack = new CanvasStack(displayCanvas, { width: 64, height: 64 });
      stack.tileUndo.push(
        {
          commandCursorDelta: 1,
          beforeScene: makeScene(),
          afterScene: makeScene({ paperId: 'cold_press' }),
          beforeTiles: [],
          afterTiles: [],
        },
        'studio'
      );
      expect(stack.tileUndo.getUndoDepth()).toBe(1);
      // resizeArtboard without remap and different dimensions MUST clear tileUndo
      stack.resizeArtboard(96, 64, 'studio', false);
      expect(stack.tileUndo.getUndoDepth()).toBe(0);

      // Clear cancels active strokes and disposes WetTilePool before clearing
      const activeStrokes = new Map([[7, { pointerId: 7, clipMask: null } as never]]);
      const activeStrokeUndo = new Map([[7, {} as never]]);
      const wetPool = new WetTilePool();
      wetPool.touchBoundsInto(7, 0, 0, 10, 10, 64, 64, []);
      expect(wetPool.getAllocatedTileCount()).toBe(1);
      const history = new CommandHistory();
      const layer = env.makeCanvas(64, 64);
      const clearCtx = {
        getOpsHost: () =>
          ({
            registry: new CanvasSurfaceRegistry(),
            wetPool,
            history,
            coloring: new ColoringLayerController(),
            stickers: new StickerLayerManager(),
            customPatternTiles: new Map(),
            layers: [layer.canvas],
            layerCtxs: [layer.ctx],
            activeStrokes,
            ripples: [],
            activeLayerIndex: 0,
            activePatternId: null,
            baseSeed: 1,
            logicalWidth: 64,
            logicalHeight: 64,
            symmetryMode: 'none',
            currentTier: 'play',
            layerVisible: [true],
            layerHasPixels: [true],
            executeCommand: () => undefined,
          }) as never,
        captureSceneSnapshot: () => makeScene(),
        tileUndo: new TileUndoManager(),
        activeStrokeUndo,
        dirtyTracker: new DirtyRectTracker(),
        coloring: new ColoringLayerController(),
        stickers: new StickerLayerManager(),
        registry: new CanvasSurfaceRegistry(),
        layers: [layer.canvas],
        layerCtxs: [layer.ctx],
        layerVisible: [true],
        layerOpacity: [1],
        layerBlendMode: ['normal'],
        layerHasPixels: [true],
        activeStrokes,
        wetPool,
        ripples: [],
        getActiveLayerIndex: () => 0,
        setActiveLayerIndex: () => undefined,
        getHistory: () => history,
        setActivePaper: () => undefined,
        setInitialPaper: () => undefined,
        setInitialColoringPageId: () => undefined,
        setLineArtVisible: () => undefined,
        resizeArtboard: () => undefined,
        ensureLayerCount: () => undefined,
        syncTier: () => undefined,
        shiftHistoryCursor: () => undefined,
        resetHistory: () => undefined,
        getCurrentTier: () => 'play' as const,
        getSymmetryMode: () => 'none' as const,
        getLogicalSize: () => ({ width: 64, height: 64 }),
        setSelectedStickerId: () => undefined,
        setDelta: () => undefined,
        finishPixelMutation: () => undefined,
        markDirty: () => undefined,
        renderFull: () => undefined,
      } as unknown as StackMutationCtx;

      stackClearAllWithUndo(clearCtx, 'play');
      expect(activeStrokes.size).toBe(0);
      expect(activeStrokeUndo.size).toBe(0);
      expect(wetPool.getAllocatedTileCount()).toBe(0);

      activeStrokes.set(9, { pointerId: 9, clipMask: null } as never);
      wetPool.touchBoundsInto(9, 0, 0, 10, 10, 64, 64, []);
      stackClearActiveWithUndo(clearCtx, 'studio');
      expect(activeStrokes.size).toBe(0);
      expect(wetPool.getAllocatedTileCount()).toBe(0);

      // Cross-tier downgrade Undo clamps lineArtVisible to true for play/create, keeps false for studio
      for (const [tier, expectedVisible] of [
        ['play', true],
        ['create', true],
        ['studio', false],
      ] as const) {
        const tu = new TileUndoManager();
        tu.push(
          {
            commandCursorDelta: 1,
            beforeScene: makeScene({ lineArtVisible: false }),
            afterScene: makeScene({ lineArtVisible: true }),
            beforeTiles: [],
            afterTiles: [],
          },
          'studio'
        );
        let observedLineArt: boolean | null = null;
        performTileUndoOrRedoOnStack({
          dir: 'undo',
          tier,
          tileUndo: tu,
          layers: [layer.canvas],
          layerCtxs: [layer.ctx],
          layerVisible: [true],
          layerOpacity: [1],
          layerBlendMode: ['normal'],
          layerHasPixels: [true],
          stickers: new StickerLayerManager(),
          coloring: new ColoringLayerController(),
          registry: new CanvasSurfaceRegistry(),
          logicalWidth: 64,
          logicalHeight: 64,
          setActivePaper: () => undefined,
          setLineArtVisible: (v) => {
            observedLineArt = v;
          },
          setActiveLayerIndex: () => undefined,
          shiftHistoryCursor: () => undefined,
        });
        expect(observedLineArt).toBe(expectedVisible);
      }
    } finally {
      env.restore();
    }
  });
});
