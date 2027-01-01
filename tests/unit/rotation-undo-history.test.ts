import { describe, expect, it } from 'vitest';
import { CommandHistory } from '../../src/core/command-log';
import { encodeBlankRle } from '../../src/core/rle-codec';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { ColoringLayerController } from '../../src/render/coloring-layer-controller';
import type { RotationOriginSnapshot, RotationSyncHost } from '../../src/render/rotation-expansion';
import { runStackHistoryDirOp, runStackHistoryWithRotationOp } from '../../src/render/stack-rotation-ops';
import type { StackMutationCtx } from '../../src/render/stack-undo-wrappers';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import { disposeTileUndoScratch, TileUndoManager, type UndoSceneSnapshot } from '../../src/render/tile-undo';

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

function makeOriginSnapshot(width = 16, height = 16): RotationOriginSnapshot {
  return {
    width,
    height,
    layersRle: [encodeBlankRle(width * height)],
    layerHasPixels: [true],
    lineArtAlphaRle: null,
    regionMap: null,
    coloringPageId: null,
    coloringLayout: null,
    stickers: [],
  };
}

function installFastCanvasDoc() {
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
        if (x <= 0 && y <= 0 && x + w >= cw && y + h >= ch) {
          buf.fill(0);
          return;
        }
        const x0 = Math.max(0, x);
        const x1 = Math.min(cw, x + w);
        const y0 = Math.max(0, y);
        const y1 = Math.min(ch, y + h);
        for (let py = y0; py < y1; py++) buf.fill(0, (py * cw + x0) * 4, (py * cw + x1) * 4);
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
        const sx0 = Math.max(0, -dx);
        const dx0 = Math.max(0, dx);
        const copyW = Math.min(img.width - sx0, cw - dx0);
        if (copyW <= 0) return;
        for (let py = 0; py < img.height; py++) {
          const ty = dy + py;
          if (ty < 0 || ty >= ch) continue;
          const si = (py * img.width + sx0) * 4;
          buf.set(img.data.subarray(si, si + copyW * 4), (ty * cw + dx0) * 4);
        }
      },
      getImageData: (sx: number, sy: number, sw: number, sh: number) => {
        if (sx === 0 && sy === 0 && sw === cw && sh === ch) {
          return { width: sw, height: sh, data: buf.slice() };
        }
        const out = new Uint8ClampedArray(sw * sh * 4);
        const rx0 = Math.max(0, sx);
        const ox0 = rx0 - sx;
        const copyW = Math.min(sw - ox0, cw - rx0);
        if (copyW > 0) {
          for (let py = 0; py < sh; py++) {
            const y = sy + py;
            if (y < 0 || y >= ch) continue;
            const si = (y * cw + rx0) * 4;
            out.set(buf.subarray(si, si + copyW * 4), (py * sw + ox0) * 4);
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
        const copyW = Math.min(dstW, src.width - readX, cw - Math.max(0, dstX));
        if (copyW <= 0) return;
        for (let py = 0; py < dstH; py++) {
          const ty = dstY + py;
          const ry = readY + py;
          if (ty < 0 || ty >= ch || ry < 0 || ry >= src.height) continue;
          const si = (ry * src.width + readX) * 4;
          buf.set(src._buf.subarray(si, si + copyW * 4), (ty * cw + Math.max(0, dstX)) * 4);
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

describe('Rotation Undo/Redo History & Remap Transitions', () => {
  it('steps stepRedoRemapTransition & runStackHistoryWithRotationOp (with syncRotatedArtboardOp on Redo and reclampZoom)', () => {
    const env = installFastCanvasDoc();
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
});
