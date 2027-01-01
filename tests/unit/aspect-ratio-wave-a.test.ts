import { describe, expect, it } from 'vitest';
import { trimReplayAfterFullClear } from '../../src/core/replay-trim';
import {
  computeExpandedArtboardForViewport,
  computeScreenMatchedArtboard,
  EXPANDED_ARTBOARD_MAX_PIXELS,
  MAX_ARTBOARD_DIM,
  MIN_ARTBOARD_DIM,
} from '../../src/core/viewport-canvas-math';
import { symmetrizeContentRect } from '../../src/render/rotation-expansion';
import { resolveRestoredInitialColoringLayout } from '../../src/render/stack-rotation-ops';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import { TileUndoManager, type UndoSceneSnapshot } from '../../src/render/tile-undo';
import { buildLegacyClearResetOverrideOp } from '../../src/ui/artwork-asset-refs';

function blankScene(): UndoSceneSnapshot {
  return {
    paperId: 'warm_ivory',
    coloringPageId: null,
    coloringPlacement: null,
    lineArtVisible: true,
    activeLayerIndex: 0,
    layers: [{ visible: true, opacity: 1, blendMode: 'normal' }],
    stickers: [],
    layerHasPixels: [false],
  };
}

describe('Wave A aspect-ratio integrity & undo-preserving rotations', () => {
  it('computes ultrawide screen-matched artboards within strict 2.4 MP & <0.2% AR drift', () => {
    const uw = computeScreenMatchedArtboard(2354, 833);
    expect(uw.width).toBe(2304);
    expect(uw.height).toBe(816);
    expect(uw.width * uw.height).toBeLessThanOrEqual(EXPANDED_ARTBOARD_MAX_PIXELS);
    const stageAr = 2354 / 833;
    const sheetAr = uw.width / uw.height;
    expect(Math.max(stageAr / sheetAr, sheetAr / stageAr)).toBeLessThan(1.002);

    const pairs: Array<[number, number, number, number]> = [
      [960, 1984, 915, 412],
      [2176, 880, 412, 915],
      [1232, 1552, 1133, 744],
      [1920, 1080, 390, 844],
      [2304, 816, 412, 915],
      [1200, 1600, 2354, 833],
    ];
    for (const [cw, ch, sw, sh] of pairs) {
      const lay = computeExpandedArtboardForViewport(cw, ch, sw, sh, undefined, 1.035);
      expect(lay).not.toBeNull();
      if (!lay) continue;
      expect(lay.width * lay.height).toBeLessThanOrEqual(EXPANDED_ARTBOARD_MAX_PIXELS);
      expect(lay.width).toBeGreaterThanOrEqual(MIN_ARTBOARD_DIM);
      expect(lay.height).toBeGreaterThanOrEqual(MIN_ARTBOARD_DIM);
      expect(lay.width).toBeLessThanOrEqual(MAX_ARTBOARD_DIM);
      expect(lay.height).toBeLessThanOrEqual(MAX_ARTBOARD_DIM);
      expect(lay.width % 16).toBe(0);
      expect(lay.height % 16).toBe(0);
    }
  });

  it('recovers committed cross-orientation downscale via maxScale while keeping small doodles at 1x', () => {
    const flip1 = computeExpandedArtboardForViewport(
      960,
      1984,
      915,
      412,
      { sx: 0, sy: 0, sw: 960, sh: 1984 },
      1.035,
      1
    );
    expect(flip1).not.toBeNull();
    expect(flip1?.scale ?? 1).toBeLessThan(0.6);

    const committedDownscale = flip1?.scale ?? 1;
    const recovery = computeExpandedArtboardForViewport(
      flip1?.width ?? 2304,
      flip1?.height ?? 880,
      382,
      785,
      { sx: flip1?.dx ?? 0, sy: flip1?.dy ?? 0, sw: flip1?.drawW ?? 400, sh: flip1?.drawH ?? 880 },
      1.035,
      Math.min(2.5, 1 / committedDownscale)
    );
    expect(recovery).not.toBeNull();
    expect(recovery?.scale ?? 1).toBeGreaterThan(1.6);
    expect(committedDownscale * (recovery?.scale ?? 1)).toBeGreaterThan(0.85);

    // Small centered doodle with maxScale=1 stays strictly 1.0
    const doodle = computeExpandedArtboardForViewport(
      960,
      1984,
      915,
      412,
      { sx: 380, sy: 880, sw: 200, sh: 200 },
      1.035,
      1
    );
    expect(doodle?.scale).toBe(1);
  });

  it('symmetrizes content rects around canvas center so symmetry axes never drift', () => {
    const rect = symmetrizeContentRect({ sx: 100, sy: 200, sw: 200, sh: 300 }, 1000, 800);
    // Center is (500, 400); left extent = 400, right extent = 200 -> halfW = 400
    expect(rect.sx).toBe(100);
    expect(rect.sx + rect.sw).toBe(900);
    // Top extent = 200, bottom extent = 100 -> halfH = 200
    expect(rect.sy).toBe(200);
    expect(rect.sy + rect.sh).toBe(600);
  });

  it('preserves user undo/redo depth across remapTransition entries and tracks origin RLE bytes', () => {
    const mgr = new TileUndoManager();
    const scene = blankScene();
    mgr.push(
      { commandCursorDelta: 1, beforeScene: scene, afterScene: scene, beforeTiles: [], afterTiles: [] },
      'studio'
    );
    mgr.push(
      {
        commandCursorDelta: 1,
        beforeScene: scene,
        afterScene: scene,
        beforeTiles: [],
        afterTiles: [],
        remapTransition: {
          beforeOrigin: {
            width: 960,
            height: 1984,
            layersRle: [new Uint8Array(1024)],
            layerHasPixels: [true],
            lineArtAlphaRle: new Uint8Array(512),
            regionMap: null,
            coloringPageId: null,
            coloringLayout: null,
            stickers: [],
          },
          afterLayout: {
            sx: 0,
            sy: 0,
            sw: 960,
            sh: 1984,
            width: 2176,
            height: 880,
            dx: 875,
            dy: 0,
            drawW: 426,
            drawH: 880,
            scale: 426 / 960,
          },
        },
      },
      'studio'
    );
    mgr.push(
      { commandCursorDelta: 1, beforeScene: scene, afterScene: scene, beforeTiles: [], afterTiles: [] },
      'studio'
    );

    expect(mgr.getUndoDepth()).toBe(2);
    expect(mgr.canUndo()).toBe(true);
    expect(mgr.getTotalBytes()).toBeGreaterThan(1500);
    expect(mgr.peekUndoEntry()?.remapTransition).toBeUndefined();
    expect(mgr.undo([], 2176, 880)?.changed).toBe(true);
    expect(mgr.peekUndoEntry()?.remapTransition).toBeDefined();
    expect(mgr.getUndoDepth()).toBe(1);
    expect(mgr.getRedoDepth()).toBe(1);
    expect(mgr.stepUndoRemapTransition()?.remapTransition?.beforeOrigin.width).toBe(960);
    expect(mgr.getRedoDepth()).toBe(1);
  });

  it('preserves 3.0x sticker scale and avoids 64px inward yank during bounds clamping', () => {
    const stickers = new StickerLayerManager();
    const big = stickers.addInstance({ assetId: 'stk-cat', cx: 30, cy: 32, scale: 3.0, rotationRad: 0 });
    stickers.remapInstancesForResize(0, 0, 1, 1200, 1600, 0, 0);
    expect(big.scale).toBe(3.0);
    expect(big.cx).toBe(30);
    expect(big.cy).toBe(32);
    big.cx = -10;
    stickers.clampInstancesToBounds(1200, 1600);
    expect(big.cx).toBe(24);
  });

  it('blocks poisoned post-rotation initialColoringLayout and builds legacy clear reset overrides', () => {
    const poisoned = resolveRestoredInitialColoringLayout({
      id: 'a1',
      createdAt: 1,
      updatedAt: 1,
      width: 2176,
      height: 880,
      initialWidth: 960,
      initialHeight: 1984,
      layerCount: 1,
      paperId: 'warm_ivory',
      coloringSheetId: 'animals-puppy',
      coloringLayout: { orientation: 'portrait', dx: 800, dy: 0, drawW: 420, drawH: 880 },
      referencedAssetIds: [],
      thumbnailBytes: new ArrayBuffer(0),
      compositeBytes: new ArrayBuffer(0),
    });
    expect(poisoned).toBeNull();

    const sameDims = resolveRestoredInitialColoringLayout({
      id: 'a2',
      createdAt: 1,
      updatedAt: 1,
      width: 960,
      height: 1984,
      initialWidth: 960,
      initialHeight: 1984,
      layerCount: 1,
      paperId: 'warm_ivory',
      coloringSheetId: 'animals-puppy',
      coloringLayout: { orientation: 'portrait', dx: 0, dy: 200, drawW: 960, drawH: 1280 },
      referencedAssetIds: [],
      thumbnailBytes: new ArrayBuffer(0),
      compositeBytes: new ArrayBuffer(0),
    });
    expect(sameDims?.drawW).toBe(960);

    const override = buildLegacyClearResetOverrideOp(true, {
      width: 1200,
      height: 1600,
      paperId: 'kraft_tan',
      coloringSheetId: 'animals-puppy',
    });
    expect(override).toEqual({
      initialWidth: 1200,
      initialHeight: 1600,
      initialPaperId: 'kraft_tan',
      initialColoringSheetId: 'animals-puppy',
      initialColoringLayout: undefined,
    });

    const trimmed = trimReplayAfterFullClear(
      [
        {
          kind: 'remap_artboard',
          id: 1,
          width: 2176,
          height: 880,
          sx: 0,
          sy: 0,
          sw: 960,
          sh: 1984,
          dx: 875,
          dy: 0,
          drawW: 426,
          drawH: 880,
          scale: 426 / 960,
        },
        { kind: 'clear_layer', id: 2, layerIndex: 0, allLayers: true, clearStickers: true },
      ],
      {
        width: 2176,
        height: 880,
        initialWidth: 960,
        initialHeight: 1984,
        coloringSheetId: 'animals-puppy',
        coloringLayout: { orientation: 'portrait', dx: 875, dy: 0, drawW: 426, drawH: 880 },
      }
    );
    expect(trimmed.hadFullClear).toBe(true);
    expect(trimmed.meta.initialWidth).toBe(2176);
    expect(trimmed.meta.initialHeight).toBe(880);
    expect(trimmed.meta.initialColoringLayout).toEqual({
      orientation: 'portrait',
      dx: 875,
      dy: 0,
      drawW: 426,
      drawH: 880,
    });
  });
});
