import { describe, expect, it } from 'vitest';
import { CommandHistory } from '../../src/core/command-log';
import {
  ARTBOARD_LANDSCAPE,
  MAX_CHECKPOINTS,
  REPLAY_MAX_OPS,
  UNDO_CHECKPOINT_STRIDE,
} from '../../src/core/constants';
import { encodeColoringInkAlpha, encodeRegionIdsRle } from '../../src/core/region-mask';
import { compressRgba32, decompressRgba32 } from '../../src/core/rle-codec';
import type { StrokeCommand, StudioCommand } from '../../src/core/types';
import type { CanvasStack } from '../../src/render/canvas-stack';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { ColoringLayerController } from '../../src/render/coloring-layer-controller';
import { sanitizeColoringPlacement } from '../../src/render/coloring-rasterizer';
import { type CommandRunnerHost, executeStudioCommand } from '../../src/render/command-runner';
import { ReplayStrokeAnimator } from '../../src/render/replay-stroke-animator';
import {
  type RotationSyncHost,
  revertPendingRotationOriginOp,
  syncRotatedArtboardOp,
} from '../../src/render/rotation-expansion';
import type { ActiveStrokeState } from '../../src/render/stroke-executor';
import { WetTilePool } from '../../src/render/wet-tile-pool';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import type { StudioDatabase } from '../../src/storage/studio-db';
import { ArtworkSessionManager } from '../../src/ui/artwork-session';

function makeStroke(id: number): StrokeCommand {
  return {
    kind: 'stroke',
    id,
    layerIndex: 0,
    tool: 'crayon',
    color: '#EE3233',
    size: 26,
    opacity: 1,
    symmetry: 'none',
    slotIndex: 0,
    seed: 1000 + id,
    points: [
      { x: id * 10, y: 100, p: 0.5, t: 0, a: 0, dt: 0 },
      { x: id * 10 + 40, y: 140, p: 0.5, t: 0, a: 0, dt: 20 },
    ],
  };
}

describe('Synchronous RLE Codec, Bounded Undo Checkpoints & Replay History', () => {
  it('losslessly compresses and decompresses sparse and dense RGBA32 paint layers synchronously', () => {
    const width = 400;
    const height = 300;
    const pixels = new Uint32Array(width * height);
    pixels.fill(0xff3332ee, 1000, 3500);
    pixels.fill(0xff16d1fc, 50_000, 51_200);

    const compressed = compressRgba32(pixels);
    expect(compressed.byteLength).toBeLessThan(128);
    const decoded = decompressRgba32(compressed);
    expect(decoded).toEqual(pixels);
  });

  it('caps RLE checkpoints at MAX_CHECKPOINTS, prunes redo branch on new command, and supports clear_layer undo', () => {
    const history = new CommandHistory();
    const dummyRgba = new Uint32Array(64 * 64);

    for (let i = 1; i <= UNDO_CHECKPOINT_STRIDE * (MAX_CHECKPOINTS + 2); i++) {
      dummyRgba[i] = 0xff0000ff;
      history.pushCommand(makeStroke(i), 'studio', () => ({
        layerIndex: 0,
        width: 64,
        height: 64,
        rgba: dummyRgba,
      }));
    }

    expect(history.getCheckpointCount()).toBe(MAX_CHECKPOINTS);
    const undoStep = history.stepUndo();
    expect(undoStep).not.toBeNull();
    expect(undoStep?.checkpoint).not.toBeNull();
    expect(history.canRedo()).toBe(true);

    // Drawing after Undo prunes future redo branch so Movie Replay stays clean
    history.pushCommand(makeStroke(999), 'play');
    expect(history.canRedo()).toBe(false);
    expect(history.getActiveCommands().at(-1)?.id).toBe(999);

    // Clear Canvas pushes onto history so 1-tap Undo rescues the artwork
    const clearCmdId = history.allocateCommandId();
    history.pushCommand({ kind: 'clear_layer', id: clearCmdId, layerIndex: 0 }, 'play');
    const beforeClear = history.stepUndo();
    expect(beforeClear?.targetCursor).toBe(history.getCursor());
    expect(history.getActiveCommands().at(-1)?.kind).toBe('stroke');
  });

  it('animates individual replay strokes progressively via ReplayStrokeAnimator and cleans up on dispose', () => {
    const animator = new ReplayStrokeAnimator();
    const activeStrokes = new Map<number, ActiveStrokeState>();
    const reg = new CanvasSurfaceRegistry();
    const wetPool = new WetTilePool();
    const coloring = new ColoringLayerController();
    const customPatternTiles = new Map<string, HTMLCanvasElement>();
    const fillCalls: number[] = [];
    const mockCtx = {
      canvas: { width: 400, height: 300 },
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      fillStyle: '#000',
      save: () => undefined,
      restore: () => undefined,
      translate: () => undefined,
      rotate: () => undefined,
      scale: () => undefined,
      beginPath: () => undefined,
      arc: () => undefined,
      ellipse: () => undefined,
      moveTo: () => undefined,
      lineTo: () => undefined,
      drawImage: () => undefined,
      fill: () => {
        fillCalls.push(1);
      },
      createRadialGradient: () => ({ addColorStop: () => undefined }),
      createPattern: () => null,
    } as unknown as CanvasRenderingContext2D;

    const longStroke: StrokeCommand = {
      ...makeStroke(42),
      tool: 'marker',
      points: [
        { x: 40, y: 80, p: 0.5, t: 0, a: 0, dt: 0 },
        { x: 180, y: 120, p: 0.5, t: 0, a: 0, dt: 40 },
        { x: 320, y: 140, p: 0.5, t: 0, a: 0, dt: 80 },
      ],
    };
    const deps = {
      registry: reg,
      wetPool,
      coloring,
      customPatternTiles,
      activeStrokes,
      layerCtxs: [mockCtx],
      logicalWidth: 400,
      logicalHeight: 300,
    };
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: () => ({
        width: 128,
        height: 128,
        getContext: () => ({
          save: () => undefined,
          restore: () => undefined,
          clearRect: () => undefined,
          drawImage: () => undefined,
          fill: () => {
            fillCalls.push(1);
          },
          beginPath: () => undefined,
          roundRect: () => undefined,
          translate: () => undefined,
          rotate: () => undefined,
          rect: () => undefined,
          createImageData: (w: number, h: number) => ({
            width: w,
            height: h,
            data: new Uint8ClampedArray(w * h * 4),
          }),
          putImageData: () => undefined,
        }),
      }),
    } as unknown as Document;

    try {
      animator.begin(longStroke, deps, 1, 1);
      expect(animator.isActive()).toBe(true);
      expect(activeStrokes.size).toBe(1);
      const mid = animator.advance(40);
      expect(mid.done).toBe(false);
      expect(wetPool.getBackingStoreBytes()).toBeGreaterThan(0);

      const end = animator.advance(1000);
      expect(end.done).toBe(true);
      expect(animator.isActive()).toBe(false);
      expect(animator.hasDirtyDryLayer()).toBe(false);
      expect(activeStrokes.size).toBe(0);
      expect(wetPool.getStrokeTiles(-9001)).toHaveLength(0);
      wetPool.disposeAll();
      expect(wetPool.getBackingStoreBytes()).toBe(0);

      // Dry stroke (crayon without coloring page) marks hasDirtyDryLayer() mid-stroke and resets on dispose()
      animator.begin(makeStroke(77), deps, 1, 1);
      expect(animator.hasDirtyDryLayer()).toBe(false);
      animator.advance(16);
      expect(animator.hasDirtyDryLayer()).toBe(true);
      animator.dispose();
      expect(animator.hasDirtyDryLayer()).toBe(false);
    } finally {
      animator.dispose();
      globalThis.document = prevDoc;
    }
  });

  it('recovers shifted region IDs via startPt and routes reorder_layer and remap_artboard in replay host', async () => {
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: () => {
        let curW = 32;
        let curH = 32;
        return {
          get width() {
            return curW;
          },
          set width(v: number) {
            curW = v;
          },
          get height() {
            return curH;
          },
          set height(v: number) {
            curH = v;
          },
          getContext: () => ({
            clearRect: () => undefined,
            drawImage: () => undefined,
            putImageData: () => undefined,
            createImageData: (w: number, h: number) => ({
              width: w,
              height: h,
              data: new Uint8ClampedArray(w * h * 4),
            }),
          }),
        };
      },
    } as unknown as Document;

    try {
      const reg = new CanvasSurfaceRegistry();
      const coloring = new ColoringLayerController();
      const W = 24;
      const H = 24;
      const ink = new Uint8Array(W * H * 4);
      for (let y = 0; y < H; y++) {
        ink[(y * W + 12) * 4 + 3] = 255;
      }
      coloring.registerCustomAsset({
        id: 'custom-coloring-shift',
        createdAt: 1,
        trayVisible: false,
        width: W,
        height: H,
        finish: 'matte',
        rgbaBytes: ink.buffer,
      });
      await coloring.loadPage('custom-coloring-shift', reg, W, H);
      expect(coloring.getCustomAsset('custom-coloring-shift')?.id).toBe('custom-coloring-shift');

      const regLeft = coloring.getRegionAt(4, 10);
      const regRight = coloring.getRegionAt(20, 10);
      expect(regLeft).toBeGreaterThan(0);
      expect(regRight).toBeGreaterThan(0);
      expect(regLeft).not.toBe(regRight);

      // Even if a persisted lockedRegionId shifted (e.g. regLeft vs regRight), startPt resolves right region
      const recovered = coloring.resolveReplayRegionClipMask(regLeft, { x: 20, y: 10 }, reg);
      expect(recovered).not.toBeNull();
      expect(recovered?.offsetX).toBeGreaterThanOrEqual(8);

      const reorders: Array<[number, number]> = [];
      const remaps: number[] = [];
      const host: CommandRunnerHost = {
        registry: reg,
        wetPool: new WetTilePool(),
        coloring,
        stickers: { clearInstances: () => undefined, addInstance: () => undefined } as never,
        customPatternTiles: new Map(),
        getLogicalSize: () => ({ width: W, height: H }),
        getLayerCtx: () => undefined,
        getAllLayerCtxs: () => [],
        setActivePaper: () => undefined,
        reorderLayer: (from, to) => reorders.push([from, to]),
        remapArtboard: (cmd) => remaps.push(cmd.width),
        clearSelectedSticker: () => undefined,
      };
      executeStudioCommand(host, { kind: 'reorder_layer', id: 10, fromIndex: 0, toIndex: 1 });
      executeStudioCommand(host, {
        kind: 'remap_artboard',
        id: 11,
        width: 1600,
        height: 1200,
        sx: 0,
        sy: 0,
        sw: 24,
        sh: 24,
        dx: 0,
        dy: 0,
        drawW: 1600,
        drawH: 1200,
        scale: 1,
      });
      expect(reorders).toEqual([[0, 1]]);
      expect(remaps).toEqual([1600]);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('batches prependCommands + array commands atomically and reconciles buildReplayForOpen', async () => {
    expect(REPLAY_MAX_OPS).toBeGreaterThanOrEqual(4000);
    const prevWin = (globalThis as { window?: unknown }).window;
    (globalThis as { window: unknown }).window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };
    try {
      let attempt = 0;
      const committedSeqs: number[][] = [];
      const mockDb = {
        commitArtworkDelta: async (p: { appendCmds?: Array<{ seq: number; cmd: StudioCommand }> }) => {
          attempt += 1;
          if (attempt === 1) throw new Error('Transient IDB abort');
          committedSeqs.push((p.appendCmds ?? []).map((b) => b.seq));
        },
        getReplay: async () => null,
        getArtworkMeta: async () => null,
        saveArtworkThumbnail: async () => undefined,
        saveArtworkSnapshot: async () => undefined,
      } as unknown as StudioDatabase;
      const mkCmd = (id: number): StudioCommand => ({ kind: 'set_paper', id, paperId: 'warm_ivory' });
      const mockStack = {
        getDimensions: () => ARTBOARD_LANDSCAPE,
        getActiveColoringPageId: () => 'custom-coloring-1',
        getColoringPlacementLayout: () => null,
        getInitialSnapshot: () => ({
          width: 1200,
          height: 1600,
          paperId: 'warm_ivory' as const,
          coloringSheetId: null,
        }),
        getActivePaper: () => 'warm_ivory' as const,
        getActiveStrokeCount: () => 0,
        getActivePatternId: () => null,
        getLayerCount: () => 1,
        getLayerCanvases: () => [],
        getActiveLayerIndex: () => 0,
        getLayerMetaSnapshots: () => [{ visible: true, opacity: 1, blendMode: 'normal' as const }],
        isLineArtVisible: () => true,
        stickers: { getInstances: () => [], getCustomAsset: () => undefined },
        coloring: {
          getCustomAsset: (id: string) =>
            id === 'custom-coloring-1'
              ? {
                  id,
                  createdAt: 1,
                  trayVisible: false,
                  width: 10,
                  height: 10,
                  finish: 'matte' as const,
                  rgbaBytes: new ArrayBuffer(0),
                }
              : undefined,
        },
        consumeLastMutationDelta: () => ({
          dirtyPersistTiles: [],
          replaceAllTiles: false,
          commandCursorDelta: 1,
          prependCommands: [mkCmd(90)],
        }),
      } as unknown as CanvasStack;
      const session = new ArtworkSessionManager(mockDb, mockStack);
      const nextCursor = await session.persistCommand(
        'art-x',
        [mkCmd(91), mkCmd(92)],
        createDefaultPreferences()
      );
      expect({ attempt, nextCursor, committedSeqs }).toEqual({
        attempt: 2,
        nextCursor: 3,
        committedSeqs: [[0, 1, 2]],
      });
      const builtLive = await session.buildReplayForOpen('art-x', [mkCmd(90), mkCmd(91)], false);
      expect(builtLive?.replay.commands.map((c) => c.id)).toEqual([90, 91]);
      expect(builtLive?.meta.initialWidth).toBe(1200);
      expect(builtLive?.meta.customStickers?.map((s) => s.id)).toContain('custom-coloring-1');
    } finally {
      (globalThis as { window: unknown }).window = prevWin;
    }
  });

  it('heals stretched coloring placements, avoids full-row distortion in restoreFromCompiledRow, and preserves rotation sync guarantees', () => {
    const page = {
      id: 'animals-puppy',
      theme: 'animals' as const,
      title: 'Puppy',
      complexity: 1 as const,
      svgBody: '<rect x="100" y="100" width="200" height="200" fill="none" stroke="#111" stroke-width="8"/>',
      portraitSvgBody:
        '<rect x="100" y="100" width="200" height="200" fill="none" stroke="#111" stroke-width="8"/>',
    };
    const healed = sanitizeColoringPlacement(page, 1008, 1920, {
      orientation: 'portrait',
      dx: 0,
      dy: 0,
      drawW: 1008,
      drawH: 1920,
    });
    expect(healed.drawW).toBe(1008);
    expect(healed.drawH).toBe(1344);
    expect(healed.dy).toBe(288);

    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: () => {
        let curW = 1008;
        let curH = 1920;
        return {
          get width() {
            return curW;
          },
          set width(v: number) {
            curW = v;
          },
          get height() {
            return curH;
          },
          set height(v: number) {
            curH = v;
          },
          getContext: () => ({
            clearRect: () => undefined,
            drawImage: () => undefined,
            putImageData: () => undefined,
            createImageData: (w: number, h: number) => ({
              width: w,
              height: h,
              data: new Uint8ClampedArray(w * h * 4),
            }),
          }),
        };
      },
    } as unknown as Document;

    try {
      const reg = new CanvasSurfaceRegistry();
      const ctrl = new ColoringLayerController();
      const cw = 336;
      const ch = 640;
      const alphaRle = encodeColoringInkAlpha(new Uint8ClampedArray(cw * ch * 4));
      const regRle = encodeRegionIdsRle(new Uint16Array(cw * ch));
      ctrl.restoreFromCompiledRow(
        'animals-puppy',
        {
          pageKey: 'k',
          width: cw,
          height: ch,
          alphaRleBytes: alphaRle.slice().buffer,
          regionIsU16: regRle.isU16,
          regionIdsRleBytes: regRle.bytes.slice().buffer,
          regions: [],
        },
        reg
      );
      const fallbackPlace = ctrl.getPlacementLayout();
      expect(fallbackPlace?.drawW).toBe(336);
      expect(fallbackPlace?.drawH).toBe(448);

      let origin: ReturnType<RotationSyncHost['getRotationOrigin']> = {
        width: 1008,
        height: 1920,
        layersRle: [null],
        layerHasPixels: [false],
        lineArtAlphaRle: null,
        regionMap: null,
        coloringPageId: null,
        coloringLayout: null,
        stickers: [],
      };
      let zoomOneCalls = 0;
      let resizedTo = { w: 1920, h: 1008 };
      const host: RotationSyncHost = {
        state: {
          logicalWidth: resizedTo.w,
          logicalHeight: resizedTo.h,
          zoom: 2,
          activeStrokes: new Map(),
          layers: [{} as HTMLCanvasElement],
          layerCtxs: [undefined as unknown as CanvasRenderingContext2D],
          layerHasPixels: [false],
          coloring: ctrl,
          stickers: {
            getInstances: () => [],
            setInstances: () => undefined,
          } as never,
          registry: reg,
        } as never,
        getRotationOrigin: () => origin,
        setRotationOrigin: (snap) => {
          origin = snap;
        },
        resizeArtboardWithRemap: (w, h) => {
          resizedTo = { w, h };
        },
        setZoomOne: () => {
          zoomOneCalls += 1;
        },
        markReplaceAllTilesDelta: () => undefined,
      };
      // Never mutate artboard while zoomed in
      expect(syncRotatedArtboardOp(host, 390, 844, 'play')).toBe(false);
      // Reverting pending rotation restores lossless origin snapshot cleanly
      expect(revertPendingRotationOriginOp(host, 'play')).toBe(true);
      expect(resizedTo).toEqual({ w: 1008, h: 1920 });
      expect(origin).toBeNull();
      expect(zoomOneCalls).toBe(1);
    } finally {
      globalThis.document = prevDoc;
    }
  });
});
