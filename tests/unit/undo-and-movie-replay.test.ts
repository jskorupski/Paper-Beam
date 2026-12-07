import { describe, expect, it } from 'vitest';
import { CommandHistory } from '../../src/core/command-log';
import { MAX_CHECKPOINTS, UNDO_CHECKPOINT_STRIDE } from '../../src/core/constants';
import { compressRgba32, decompressRgba32 } from '../../src/core/rle-codec';
import type { StrokeCommand } from '../../src/core/types';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { ColoringLayerController } from '../../src/render/coloring-layer-controller';
import { ReplayStrokeAnimator } from '../../src/render/replay-stroke-animator';
import type { ActiveStrokeState } from '../../src/render/stroke-executor';
import { WetTilePool } from '../../src/render/wet-tile-pool';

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
});
