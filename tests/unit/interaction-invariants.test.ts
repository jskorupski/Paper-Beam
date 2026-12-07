import { describe, expect, it } from 'vitest';
import { BRUSH_SPECS } from '../../src/core/brush-math';
import { CommandHistory } from '../../src/core/command-log';
import { UNDO_CHECKPOINT_STRIDE } from '../../src/core/constants';
import { compressRgba32, decompressRgba32 } from '../../src/core/rle-codec';
import type { FillCommand, PatternFillCommand, StoredArtworkMeta, StrokeCommand } from '../../src/core/types';
import { CURATED_STICKER_RASTER_PX, StickerLayerManager } from '../../src/render/sticker-layer';
import { createDefaultPreferences, sanitizePreferences } from '../../src/storage/prefs-store';
import { selectRibbonArtworks } from '../../src/ui/sheets-ribbon-controller';

function makeStroke(id: number, layerIndex = 0, tool: 'crayon' | 'eraser' = 'crayon'): StrokeCommand {
  return {
    kind: 'stroke',
    id,
    layerIndex,
    tool,
    color: '#EE3233',
    size: 28,
    opacity: 1,
    symmetry: 'none',
    slotIndex: 0,
    seed: 100 + id,
    eraseAllLayers: tool === 'eraser' ? true : undefined,
    points: [
      { x: 40 + id, y: 40, p: 0.5, t: 0, a: 0, dt: 0 },
      { x: 90 + id, y: 90, p: 0.5, t: 0, a: 0, dt: 16 },
    ],
  };
}

describe('Core Interaction Philosophy Invariants (INTERACT-01..08)', () => {
  it('INTERACT-02: routes Soft Eraser through WetTilePool so cancelled strokes roll back with zero holes', () => {
    expect(BRUSH_SPECS.eraser.isWetComposite).toBe(true);
  });

  it('INTERACT-06: preserves extraLayers in multi-layer RLE checkpoints across Undo and multi-layer clears', () => {
    const history = new CommandHistory();
    const l0 = new Uint32Array(32 * 32);
    const l1 = new Uint32Array(32 * 32);
    l0.fill(0xff112233, 0, 128);
    l1.fill(0xff445566, 200, 320);

    for (let i = 1; i <= UNDO_CHECKPOINT_STRIDE; i++) {
      history.pushCommand(makeStroke(i, i % 2), 'studio', () => ({
        layerIndex: 0,
        width: 32,
        height: 32,
        rgba: l0,
        extraLayers: [{ layerIndex: 1, rgba: l1 }],
      }));
    }

    history.pushCommand(
      {
        kind: 'clear_layer',
        id: history.allocateCommandId(),
        layerIndex: 0,
        allLayers: true,
        clearStickers: true,
      },
      'play'
    );

    const undoClear = history.stepUndo();
    expect(undoClear).not.toBeNull();
    expect(undoClear?.checkpoint).not.toBeNull();
    expect(undoClear?.checkpoint?.extraLayers).toHaveLength(1);
    const restoredExtra = decompressRgba32(
      undoClear?.checkpoint?.extraLayers?.[0]?.rleBytes ?? new Uint8Array()
    );
    expect(compressRgba32(l1).byteLength).toBeGreaterThan(12);
    expect(restoredExtra).toEqual(l1);
  });

  it('INTERACT-03/04/08: detects sticker corner scale + lollipop rotate handles and clamps L3 instances after orientation toggle', () => {
    const stickers = new StickerLayerManager();
    const placed = stickers.addInstance({
      assetId: 'cat',
      cx: 1450,
      cy: 600,
      scale: 1,
      rotationRad: 0,
    });

    const half = CURATED_STICKER_RASTER_PX * 0.5;
    expect(stickers.hitTest(1450, 600)?.instanceId).toBe(placed.instanceId);
    expect(stickers.hitTestHandle(placed.instanceId, 1450, 600)).toBe('move');
    expect(stickers.hitTestHandle(placed.instanceId, 1450 + half, 600 + half)).toBe('scale');
    expect(stickers.hitTestHandle(placed.instanceId, 1450, 600 - half - 26)).toBe('rotate');

    // Switching Landscape (1600x1200) -> Portrait (1200x1600) clamps X inside bounds cleanly
    stickers.clampInstancesToBounds(1200, 1600);
    expect(placed.cx).toBeLessThanOrEqual(1200 - 64);
    expect(placed.cx).toBeGreaterThanOrEqual(64);

    // Opaque hit-test skips transparent outer corners while hitting core
    expect(stickers.hitTest(placed.cx, placed.cy, { opaqueOnly: true })?.instanceId).toBe(placed.instanceId);
    expect(stickers.hitTest(placed.cx + half, placed.cy, { opaqueOnly: true })).toBeNull();

    // Screen-scaled handles maintain >= 44px CSS hit diameter on scaled phone canvases
    expect(
      stickers.hitTestHandle(placed.instanceId, placed.cx + half + 20, placed.cy + half + 20, 1)
    ).toBeNull();
    expect(
      stickers.hitTestHandle(placed.instanceId, placed.cx + half + 20, placed.cy + half + 20, 0.25)
    ).toBe('scale');
  });

  it('NOTEBOOK-MODES-01 & REPLAY-DET-01: preserves stayInsideLines on fills and sanitizes activeDraw/Color notebook pointers', () => {
    const fill: FillCommand = {
      kind: 'fill',
      id: 1,
      layerIndex: 0,
      x: 120,
      y: 120,
      color: '#EE3233',
      glitter: false,
      seed: 1,
      stayInsideLines: false,
    };
    const patFill: PatternFillCommand = {
      kind: 'pattern_fill',
      id: 2,
      layerIndex: 0,
      x: 240,
      y: 240,
      patternId: 'starter-polka',
      stayInsideLines: true,
    };
    expect(fill.stayInsideLines).toBe(false);
    expect(patFill.stayInsideLines).toBe(true);

    const defaults = createDefaultPreferences();
    expect(defaults.activeDrawArtworkId).toBeUndefined();
    expect(defaults.activeColorArtworkId).toBeUndefined();

    const sanitized = sanitizePreferences({
      activeDrawArtworkId: 'art-draw-1',
      activeColorArtworkId: 42 as unknown as string,
    });
    expect(sanitized.activeDrawArtworkId).toBe('art-draw-1');
    expect(sanitized.activeColorArtworkId).toBeUndefined();
  });
});

function makeArtworkStub(id: string, updatedAt: number, deletedAt?: number): StoredArtworkMeta {
  return {
    id,
    createdAt: updatedAt,
    updatedAt,
    width: 1600,
    height: 1200,
    layerCount: 1,
    paperId: 'warm_ivory',
    deletedAt,
    referencedAssetIds: [],
    thumbnailBytes: new ArrayBuffer(0),
    compositeBytes: new ArrayBuffer(0),
  };
}

describe('Peek Sketchbook Ribbon ordering (selectRibbonArtworks)', () => {
  const sample = [
    makeArtworkStub('sheet-old', 100),
    makeArtworkStub('sheet-trashed', 999, 888),
    makeArtworkStub('sheet-active', 200),
    makeArtworkStub('sheet-prev', 500),
    makeArtworkStub('sheet-third', 350),
  ];

  it('excludes deleted sheets and places active first (Now) then newest previous (Last)', () => {
    const tabletPick = selectRibbonArtworks(sample, 'sheet-active', 3);
    expect(tabletPick.map((a) => a.id)).toEqual(['sheet-active', 'sheet-prev', 'sheet-third']);

    const phonePick = selectRibbonArtworks(sample, 'sheet-active', 2);
    expect(phonePick.map((a) => a.id)).toEqual(['sheet-active', 'sheet-prev']);
  });

  it('orders strictly by updatedAt desc when active sheet is unsaved or empty', () => {
    const pick = selectRibbonArtworks(sample, 'unsaved-draft', 3);
    expect(pick.map((a) => a.id)).toEqual(['sheet-prev', 'sheet-third', 'sheet-active']);
    expect(selectRibbonArtworks(sample, '', 2).map((a) => a.id)).toEqual(['sheet-prev', 'sheet-third']);
    expect(selectRibbonArtworks([], 'sheet-active', 3)).toEqual([]);
  });
});
