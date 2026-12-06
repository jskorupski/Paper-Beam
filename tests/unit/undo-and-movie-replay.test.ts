import { describe, expect, it } from 'vitest';
import { CommandHistory } from '../../src/core/command-log';
import { MAX_CHECKPOINTS, UNDO_CHECKPOINT_STRIDE } from '../../src/core/constants';
import { compressRgba32, decompressRgba32 } from '../../src/core/rle-codec';
import type { StrokeCommand } from '../../src/core/types';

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
});
