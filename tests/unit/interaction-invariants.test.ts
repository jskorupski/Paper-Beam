import { describe, expect, it } from 'vitest';
import { SoundEngine } from '../../src/audio/sound-engine';
import {
  BRUSH_SPECS,
  resolveEffectiveToolEdge,
  resolveEffectiveToolOpacity,
  SIZE_HIDDEN_TOOLS,
  shouldUseWetTileComposite,
} from '../../src/core/brush-math';
import { CommandHistory } from '../../src/core/command-log';
import {
  BUTTON_TAP_AUDIO_COOLDOWN_MS,
  MAX_ACTIVE_RIPPLES,
  MAX_FOLD_CUT_OPS,
  MAX_STICKERS_PER_SHEET,
  MAX_TRAY_CUSTOM_PATTERNS,
  MAX_TRAY_CUSTOM_STICKERS,
  UNDO_CHECKPOINT_STRIDE,
} from '../../src/core/constants';
import { buildRegionIdMap } from '../../src/core/region-mask';
import { compressRgba32, decompressRgba32 } from '../../src/core/rle-codec';
import { computeShapeTrailStep, shiftHexColorHsl } from '../../src/core/shape-trail-math';
import type { FillCommand, PatternFillCommand, StoredArtworkMeta, StrokeCommand } from '../../src/core/types';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { computeSobelClosedEdgeMask } from '../../src/render/coloring-converter';
import { ColoringLayerController } from '../../src/render/coloring-layer-controller';
import { type CommandRunnerHost, executeStudioCommand } from '../../src/render/command-runner';
import { stackHasVisualMarksOp, stackSetPaperOp } from '../../src/render/stack-host-builders';
import { CURATED_STICKER_RASTER_PX, StickerLayerManager } from '../../src/render/sticker-layer';
import { commitWetToolStroke } from '../../src/render/stroke-commit';
import { TileUndoManager } from '../../src/render/tile-undo';
import { WetTilePool } from '../../src/render/wet-tile-pool';
import { createDefaultPreferences, sanitizePreferences } from '../../src/storage/prefs-store';
import { formatRailBrushSizeState } from '../../src/ui/desk-tool-grid';
import { syncPopoverUiState } from '../../src/ui/desk-toolbar';
import {
  computeSheetFilterCounts,
  filterAndOrderSheets,
  formatSheetRecency,
} from '../../src/ui/gallery-sheet-helpers';
import {
  getAllowedShapeModesForTier,
  getDefaultShapeModeForTier,
  resolveShapeStampRadius,
  resolveShapeTrailBaseRadius,
  ShapeInteractionController,
  shouldShowShapeSizePresets,
} from '../../src/ui/shape-interaction';
import { getDefaultActiveBrushForPicker } from '../../src/ui/studio-app-bindings';
import { resolveToolAfterPatternCommit } from '../../src/ui/studio-modals';
import { resolveFreshSheetTool } from '../../src/ui/studio-viewport-sync';
import { SYMMETRY_BADGE_LABELS, syncSymmetryModifierButtons } from '../../src/ui/symmetry-popover';

function makeStroke(id: number, layerIndex = 0, tool: 'crayon' | 'eraser' = 'crayon'): StrokeCommand {
  const pts = [
    { x: 40 + id, y: 40, p: 0.5, t: 0, a: 0, dt: 0 },
    { x: 90 + id, y: 90, p: 0.5, t: 0, a: 0, dt: 16 },
  ];
  const base = { kind: 'stroke' as const, id, layerIndex, tool, color: '#EE3233', size: 28, opacity: 1 };
  const rest = { symmetry: 'none' as const, slotIndex: 0, seed: 100 + id, points: pts };
  return { ...base, ...rest, eraseAllLayers: tool === 'eraser' ? true : undefined };
}

type StubFn<T> = (ctx: CanvasRenderingContext2D, c: HTMLCanvasElement) => T;
function withStubDoc<T>(ops: string[], readW: number[], fn: StubFn<T>): T {
  const img = (w: number, hh: number) => ({ width: w, height: hh, data: new Uint8ClampedArray(w * hh * 4) });
  const gd = (_x: number, _y: number, w: number, hh: number) => {
    readW.push(w);
    return img(w, hh);
  };
  const mk = () => {
    const c = { width: 48, height: 48, dataset: {}, getContext: () => ctx };
    const t: Record<string, unknown> = { canvas: c, globalCompositeOperation: 'source-over', globalAlpha: 1 };
    const h: Record<string, unknown> = { createPattern: () => ({}), createImageData: img, getImageData: gd };
    h.drawImage = () => ops.push(String(t.globalCompositeOperation));
    const ctx = new Proxy(t, { get: (o, k) => (k in o ? o[k as string] : (h[k as string] ?? (() => 0))) });
    return { c: c as unknown as HTMLCanvasElement, ctx: ctx as unknown as CanvasRenderingContext2D };
  };
  const prev = globalThis.document;
  globalThis.document = { createElement: () => mk().c } as unknown as Document;
  try {
    const { c, ctx } = mk();
    return fn(ctx, c);
  } finally {
    globalThis.document = prev;
  }
}

describe('Core Interaction Philosophy Invariants (INTERACT-01..08)', () => {
  it('INTERACT-02: routes Soft Eraser through WetTilePool so cancelled strokes roll back with zero holes', () => {
    const ops: string[] = [];
    withStubDoc(ops, [], (layerCtx) => {
      expect(BRUSH_SPECS.eraser.isWetComposite && shouldUseWetTileComposite('eraser', 1, false)).toBe(true);
      const wetPool = new WetTilePool();
      wetPool.beginStroke(1);
      expect(wetPool.touchBounds(1, 20, 20, 40, 40, 128, 128).length).toBeGreaterThan(0);
      wetPool.rollbackStroke(1);
      expect([wetPool.getStrokeTiles(1).length, ops.length]).toEqual([0, 0]);
      wetPool.beginStroke(2);
      wetPool.touchBounds(2, 20, 20, 40, 40, 128, 128);
      const p = { wetPool, pointerId: 2, tool: 'eraser' as const, color: '#000', opacity: 1 };
      commitWetToolStroke({ ...p, targetCtx: layerCtx, clipMask: null });
      expect(ops).toContain('destination-out');
      wetPool.disposeAll();
    });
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

    // Switching Landscape (1600x1200) -> Portrait (1200x1600) clamps X inside keep-visible margin cleanly
    stickers.clampInstancesToBounds(1200, 1600);
    expect(placed.cx).toBeLessThanOrEqual(1200 - 24);
    expect(placed.cx).toBeGreaterThanOrEqual(24);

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
    const readW: number[] = [];
    withStubDoc([], readW, (layerCtx, patCanvas) => {
      const ink = new Uint8ClampedArray(48 * 48 * 4);
      for (let y = 0; y < 48; y++) ink[(y * 48 + 24) * 4 + 3] = 255;
      const [coloring, registry] = [new ColoringLayerController(), new CanvasSurfaceRegistry()];
      const map = buildRegionIdMap(ink, 48, 48);
      coloring.setCustomColoringLayer('split', {} as HTMLCanvasElement, map, registry);
      const sz = { getLogicalSize: () => ({ width: 48, height: 48 }), getLayerCtx: () => layerCtx };
      const h0 = { registry, coloring, customPatternTiles: new Map([['starter-polka', patCanvas]]) };
      const host = { ...h0, ...sz, isLayerBlank: () => true } as unknown as CommandRunnerHost;
      const fill: FillCommand = JSON.parse(
        '{"kind":"fill","id":1,"layerIndex":0,"x":10,"y":24,"color":"#EE3233","glitter":false,"seed":1,"stayInsideLines":true}'
      );
      executeStudioCommand(host, fill);
      expect(readW[readW.length - 1]).toBeLessThan(48);
      executeStudioCommand(host, { ...fill, id: 2, stayInsideLines: false });
      expect(readW[readW.length - 1]).toBe(48);
      const pat: PatternFillCommand = JSON.parse(
        '{"kind":"pattern_fill","id":3,"layerIndex":0,"x":10,"y":24,"patternId":"starter-polka","stayInsideLines":true}'
      );
      executeStudioCommand(host, pat);
      expect(registry.getSurfaceCount()).toBeGreaterThan(0);
      coloring.clearRegionMaskCache(registry);
      executeStudioCommand(host, { ...pat, id: 4, stayInsideLines: false });
      expect(registry.getSurfaceCount()).toBe(0);
    });

    const defaults = createDefaultPreferences();
    expect(defaults.activeDrawArtworkId).toBeUndefined();
    expect(defaults.activeColorArtworkId).toBeUndefined();

    const sanitized = sanitizePreferences({
      activeDrawArtworkId: 'art-draw-1',
      activeColorArtworkId: 42 as unknown as string,
      brushEdge: 'soft',
    });
    expect(sanitized.activeDrawArtworkId).toBe('art-draw-1');
    expect(sanitized.activeColorArtworkId).toBeUndefined();
    expect(defaults.brushEdge).toBe('sharp');
    expect(sanitized.brushEdge).toBe('soft');
    expect(sanitizePreferences({ brushEdge: 'invalid' as unknown as 'sharp' }).brushEdge).toBe('sharp');
    expect(sanitizePreferences({ brushEdge: 'sharp' }).brushEdge).toBe('sharp');
  });
});

function makeArtworkStub(id: string, updatedAt: number, deletedAt?: number): StoredArtworkMeta {
  const empty = new ArrayBuffer(0);
  const a = { id, createdAt: updatedAt, updatedAt, width: 1600, height: 1200, layerCount: 1 };
  return Object.assign(a, {
    paperId: 'warm_ivory' as const,
    deletedAt,
    referencedAssetIds: [],
    thumbnailBytes: empty,
    compositeBytes: empty,
  });
}

describe('Unified Sheets Browser filtering and recency helpers', () => {
  const sample: StoredArtworkMeta[] = [
    makeArtworkStub('sheet-old', 100),
    makeArtworkStub('sheet-trashed', 999, 888),
    { ...makeArtworkStub('sheet-color', 420), coloringSheetId: 'animals-puppy' },
    makeArtworkStub('sheet-active', 200),
    makeArtworkStub('sheet-prev', 500),
  ];

  it('excludes deleted sheets, filters All/Drawings/Coloring, and pins active sheet first', () => {
    expect(computeSheetFilterCounts(sample)).toEqual({ all: 4, drawings: 3, coloring: 1 });
    expect(filterAndOrderSheets(sample, 'sheet-active', 'all').map((a) => a.id)).toEqual([
      'sheet-active',
      'sheet-prev',
      'sheet-color',
      'sheet-old',
    ]);
    expect(filterAndOrderSheets(sample, 'sheet-active', 'drawings').map((a) => a.id)).toEqual([
      'sheet-active',
      'sheet-prev',
      'sheet-old',
    ]);
    expect(filterAndOrderSheets(sample, 'sheet-active', 'coloring').map((a) => a.id)).toEqual([
      'sheet-color',
    ]);
  });

  it('orders strictly by updatedAt desc when active sheet is unsaved and formats recency', () => {
    const now = new Date(2026, 11, 13, 14, 0, 0).getTime();
    expect(filterAndOrderSheets(sample, 'unsaved-draft', 'all').map((a) => a.id)).toEqual([
      'sheet-prev',
      'sheet-color',
      'sheet-active',
      'sheet-old',
    ]);
    expect(filterAndOrderSheets([], 'sheet-active', 'all')).toEqual([]);
    expect(formatSheetRecency(now - 30_000, now)).toBe('Just now');
    expect(formatSheetRecency(new Date(2026, 11, 13, 9, 0, 0).getTime(), now)).toBe('Today');
    expect(formatSheetRecency(new Date(2026, 11, 12, 16, 0, 0).getTime(), now)).toBe('Yesterday');
    expect(formatSheetRecency(new Date(2026, 11, 10, 11, 0, 0).getTime(), now)).toBe('Dec 10');
  });
});

describe('Magical deterministic shape trails (computeShapeTrailStep)', () => {
  it('stays 100% deterministic for identical seeds, denser spacing (<1.3x), and varied size/opacity/tint', () => {
    const run = () =>
      Array.from({ length: 8 }, (_, stepIndex) =>
        computeShapeTrailStep({
          kind: 'star',
          hasStampPath: false,
          baseR: 32,
          baseColor: '#EE3233',
          isRainbowSwirl: false,
          stepIndex,
          moveAngle: 0.4,
          seed: 123456,
        })
      );
    const stepsA = run();
    expect(stepsA).toEqual(run());
    expect(stepsA[0].spacingMul).toBeLessThan(1.3);
    expect(new Set(stepsA.map((s) => s.rx)).size).toBeGreaterThan(2);
    expect(new Set(stepsA.map((s) => s.opacity)).size).toBeGreaterThan(2);
    expect(new Set(stepsA.map((s) => s.color)).size).toBeGreaterThan(2);
    expect(new Set(stepsA.map((s) => s.rotationRad)).size).toBeGreaterThan(2);
  });

  it('gives distinct personalities per shape and preserves neutral grays/whites without rainbowing', () => {
    const arrow = computeShapeTrailStep({
      kind: 'arrow',
      hasStampPath: false,
      baseR: 30,
      baseColor: '#00AEEF',
      isRainbowSwirl: false,
      stepIndex: 2,
      moveAngle: 1.25,
      seed: 99,
    });
    expect(Math.abs(arrow.rotationRad - 1.25)).toBeLessThan(0.15);

    const cloud = computeShapeTrailStep({
      kind: 'cloud',
      hasStampPath: false,
      baseR: 30,
      baseColor: '#FFFFFF',
      isRainbowSwirl: false,
      stepIndex: 3,
      moveAngle: 0,
      seed: 42,
    });
    expect(cloud.spacingMul).toBeLessThan(1.0);
    expect(cloud.opacity).toBeLessThan(0.85);

    const neutralWhite = shiftHexColorHsl('#FFFFFF', 22, 0.08);
    expect(neutralWhite.slice(1, 3)).toBe(neutralWhite.slice(3, 5));
    expect(neutralWhite.slice(3, 5)).toBe(neutralWhite.slice(5, 7));

    const neutralInk = shiftHexColorHsl('#23272F', -20, -0.05);
    expect(neutralInk.slice(1, 3)).toBe(neutralInk.slice(3, 5));
    expect(neutralInk.slice(3, 5)).toBe(neutralInk.slice(5, 7));
  });
});

describe('RGBA Outline Page converter (computeSobelClosedEdgeMask)', () => {
  it('detects yellow and pastel strokes cleanly against transparent backdrop without whiting out', () => {
    const w = 24;
    const h = 24;
    const makeBoxBuffer = (r: number, g: number, b: number, a: number) => {
      const buf = new Uint8ClampedArray(w * h * 4);
      for (let y = 6; y < 18; y++) {
        for (let x = 6; x < 18; x++) {
          const p = (y * w + x) * 4;
          buf[p] = r;
          buf[p + 1] = g;
          buf[p + 2] = b;
          buf[p + 3] = a;
        }
      }
      return buf;
    };

    const yellowMask = computeSobelClosedEdgeMask(makeBoxBuffer(252, 209, 22, 255), w, h);
    const pastelMask = computeSobelClosedEdgeMask(makeBoxBuffer(255, 240, 153, 255), w, h);
    const whiteMask = computeSobelClosedEdgeMask(makeBoxBuffer(255, 255, 255, 255), w, h);

    const sum = (m: Uint8Array) => m.reduce((acc, v) => acc + v, 0);
    expect(sum(yellowMask)).toBeGreaterThan(20);
    expect(sum(pastelMask)).toBeGreaterThan(20);
    expect(sum(whiteMask)).toBeGreaterThan(20);
  });

  it('reverts eraser/non-marking tools to previous painting brush on new sheets and clamps tiers', () => {
    expect(resolveFreshSheetTool('play', 'eraser', 'marker')).toBe('marker');
    expect(resolveFreshSheetTool('play', 'eraser', 'eraser')).toBe('crayon');
    expect(resolveFreshSheetTool('play', 'eraser', 'smudge')).toBe('crayon');
    expect(resolveFreshSheetTool('play', 'crayon', 'marker')).toBe('crayon');
    expect(resolveFreshSheetTool('studio', 'eyedropper', 'watercolor')).toBe('watercolor');
    expect(resolveFreshSheetTool('play', 'bucket', 'crayon')).toBe('bucket');
  });

  it('scales shape drag modes, defaults, and Play size pebbles cleanly across Play, Create, and Studio', () => {
    expect(getDefaultShapeModeForTier('play')).toBe('trail');
    expect(getAllowedShapeModesForTier('play')).toEqual(['trail', 'stamp']);
    expect(shouldShowShapeSizePresets('play')).toBe(true);
    expect(getDefaultShapeModeForTier('create')).toBe('grow');
    expect(getAllowedShapeModesForTier('create')).toEqual(['grow', 'trail']);
    expect(shouldShowShapeSizePresets('create')).toBe(false);
    expect(getDefaultShapeModeForTier('studio')).toBe('grow');
    expect(getAllowedShapeModesForTier('studio')).toEqual(['grow', 'box', 'trail']);
    expect(shouldShowShapeSizePresets('studio')).toBe(false);

    const smallStamp = resolveShapeStampRadius({ width: 1600, height: 1200 }, 'play', 's', 28);
    const medStamp = resolveShapeStampRadius({ width: 1600, height: 1200 }, 'play', 'm', 28);
    const largeStamp = resolveShapeStampRadius({ width: 1600, height: 1200 }, 'play', 'l', 28);
    expect(smallStamp).toBeLessThan(medStamp);
    expect(medStamp).toBeLessThan(largeStamp);

    const smallTrail = resolveShapeTrailBaseRadius('play', 's', 28);
    const medTrail = resolveShapeTrailBaseRadius('play', 'm', 28);
    const largeTrail = resolveShapeTrailBaseRadius('play', 'l', 28);
    expect(smallTrail).toBeLessThan(medTrail);
    expect(medTrail).toBeLessThan(largeTrail);

    // Older tiers follow brushSizePx rather than Play's sizePreset
    expect(resolveShapeTrailBaseRadius('create', 's', 40)).toBe(
      resolveShapeTrailBaseRadius('create', 'l', 40)
    );
  });

  it('auto-selects remembered or first tool when opening Brush or Shapes pickers from another tool', () => {
    expect(getDefaultActiveBrushForPicker('eraser', 'marker', { compactTablet: true })).toBe('crayon');
    expect(getDefaultActiveBrushForPicker('bucket', 'marker', { compactTablet: true })).toBe('crayon');
    expect(getDefaultActiveBrushForPicker('smudge', 'marker', { compactTablet: true })).toBe('smudge');
    expect(getDefaultActiveBrushForPicker('eyedropper', 'marker', { compactTablet: true })).toBe(
      'eyedropper'
    );
    expect(getDefaultActiveBrushForPicker('bucket', 'marker', { phone: true })).toBe('bucket');
    expect(getDefaultActiveBrushForPicker('eraser', 'marker', { phone: true })).toBe('eraser');
    expect(getDefaultActiveBrushForPicker('crayon', 'crayon', { phone: false, compactTablet: false })).toBe(
      'chalk'
    );

    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    globalThis.window = { innerWidth: 744, innerHeight: 1133 } as unknown as Window & typeof globalThis;
    globalThis.document = {
      getElementById: () => null,
      querySelector: () => null,
    } as unknown as Document;
    try {
      const ctrl = new ShapeInteractionController(
        { getZoom: () => 1, setTransientShapePreview: () => {} } as never,
        { playButtonTap: () => {} } as never,
        { trigger: () => {} } as never,
        () => createDefaultPreferences(),
        async () => {},
        () => {}
      );
      expect(ctrl.isArmed()).toBe(false);
      expect(ctrl.ensureArmedDefault()).toBe(true);
      expect(ctrl.getArmedShape()?.kind).toBe('circle');
      expect(ctrl.armShape({ kind: 'star', label: 'Star' })).toBe(true);
      expect(ctrl.armShape({ kind: 'star', label: 'Star' })).toBe(true);
      ctrl.disarm();
      expect(ctrl.isArmed()).toBe(false);
      expect(ctrl.ensureArmedDefault()).toBe(true);
      expect(ctrl.getArmedShape()?.kind).toBe('star');
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });

  it('persists Mirror modifier badges & highlight across closed popovers and cleans them on Off', () => {
    expect([
      SYMMETRY_BADGE_LABELS.none,
      SYMMETRY_BADGE_LABELS.mirror_x,
      SYMMETRY_BADGE_LABELS.radial_6,
      SYMMETRY_BADGE_LABELS.spiral,
    ]).toEqual(['', '2×', '6×', '∞']);
    const [attrs, classes, useAttrs] = [
      new Map<string, string>(),
      new Set<string>(),
      new Map<string, string>(),
    ];
    const badge = { className: 'modifier-badge', textContent: '', hidden: true, setAttribute: () => {} };
    const useEl = {
      getAttribute: (k: string) => useAttrs.get(k) ?? null,
      setAttribute: (k: string, v: string) => useAttrs.set(k, v),
    };
    const fakeBtn = {
      dataset: {} as Record<string, string>,
      classList: {
        toggle: (c: string, f?: boolean) => {
          if (f ?? !classes.has(c)) classes.add(c);
          else classes.delete(c);
          return classes.has(c);
        },
        remove: (c: string) => classes.delete(c),
      },
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      querySelector: (sel: string) => (sel === 'use' ? useEl : sel === '.modifier-badge' ? badge : null),
      appendChild: () => {},
    };
    const prevDoc = globalThis.document;
    globalThis.document = {
      getElementById: (id: string) => (id === 'btn-dock-mirror' ? fakeBtn : null),
      createElement: () => badge,
    } as unknown as Document;
    try {
      syncSymmetryModifierButtons('quad');
      expect([
        fakeBtn.dataset.symmetryActive,
        classes.has('modifier-active'),
        badge.textContent,
        badge.hidden,
      ]).toEqual(['true', true, '4×', false]);
      syncSymmetryModifierButtons('none');
      expect([fakeBtn.dataset.symmetryActive, classes.has('modifier-active'), badge.hidden]).toEqual([
        'false',
        false,
        true,
      ]);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('syncs S/M/L/XL size pebble highlights cleanly across presets and fine Studio sizes', () => {
    const mkBtn = (preset: string) => {
      const [cls, attrs] = [new Set<string>(), new Map<string, string>()];
      return {
        dataset: { sizePreset: preset },
        classList: {
          toggle: (c: string, f?: boolean) => {
            if (f === undefined ? !cls.has(c) : f) cls.add(c);
            else cls.delete(c);
            return cls.has(c);
          },
          contains: (c: string) => cls.has(c),
        },
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
      };
    };
    const [sBtn, mBtn, lBtn, xlBtn] = ['s', 'm', 'l', 'xl'].map(mkBtn);
    const pebblesRow = {
      hidden: false,
      style: { setProperty: () => undefined, removeProperty: () => undefined },
    };
    const prevDoc = globalThis.document;
    globalThis.document = {
      getElementById: (id: string) => (id === 'brush-size-pebbles-row' ? pebblesRow : null),
      querySelectorAll: (sel: string) =>
        sel === '[data-size-preset]' ? ([sBtn, mBtn, lBtn, xlBtn] as unknown as NodeListOf<Element>) : [],
    } as unknown as Document;
    try {
      const prefs = createDefaultPreferences();
      for (const [px, expected] of [
        [72, xlBtn],
        [48, lBtn],
        [26, mBtn],
        [9, sBtn],
        [3, sBtn],
      ] as const) {
        prefs.brushSizePx = px;
        syncPopoverUiState(prefs, 'none');
        for (const btn of [sBtn, mBtn, lBtn, xlBtn]) {
          expect(btn.classList.contains('active')).toBe(btn === expected);
          expect(btn.getAttribute('aria-pressed')).toBe(btn === expected ? 'true' : 'false');
        }
      }
      expect([SIZE_HIDDEN_TOOLS.has('bucket'), SIZE_HIDDEN_TOOLS.has('eyedropper')]).toEqual([true, true]);
      prefs.activeTool = 'bucket';
      syncPopoverUiState(prefs, 'none');
      expect(pebblesRow.hidden).toBe(true);
      prefs.activeTool = 'crayon';
      syncPopoverUiState(prefs, 'none');
      expect(pebblesRow.hidden).toBe(false);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('isolates Play from Studio/Create opacity & edge and remembers tuning per tool', () => {
    const prefs = createDefaultPreferences();
    Object.assign(prefs, {
      tier: 'studio',
      activeTool: 'watercolor',
      toolOpacities: { watercolor: 0.4, marker: 0.75 },
      toolEdges: { eraser: 'soft', marker: 'soft' },
    });
    expect([resolveEffectiveToolOpacity(prefs), resolveEffectiveToolEdge(prefs)]).toEqual([0.4, 'sharp']);
    prefs.activeTool = 'fineliner';
    expect([resolveEffectiveToolOpacity(prefs), resolveEffectiveToolEdge(prefs)]).toEqual([1, 'sharp']);
    prefs.activeTool = 'eraser';
    expect([resolveEffectiveToolOpacity(prefs), resolveEffectiveToolEdge(prefs)]).toEqual([1, 'soft']);
    prefs.tier = 'play';
    prefs.activeTool = 'watercolor';
    expect([resolveEffectiveToolOpacity(prefs), resolveEffectiveToolEdge(prefs)]).toEqual([1, 'sharp']);
  });

  it('formats wide-rail Size control live dot/label across tiers and disables on non-sized tools', () => {
    const prefs = createDefaultPreferences();
    Object.assign(prefs, { tier: 'play', activeTool: 'crayon', brushSizePx: 9 });
    expect(formatRailBrushSizeState(prefs)).toMatchObject({ disabled: false, label: 'Size S' });
    prefs.brushSizePx = 28;
    expect(formatRailBrushSizeState(prefs)).toMatchObject({ disabled: false, label: 'Size M' });
    Object.assign(prefs, { tier: 'create', brushSizePx: 68 });
    expect(formatRailBrushSizeState(prefs)).toMatchObject({ disabled: false, label: 'Size XL' });
    Object.assign(prefs, { tier: 'studio', activeTool: 'eraser', brushSizePx: 42 });
    const studioState = formatRailBrushSizeState(prefs);
    expect(studioState).toMatchObject({ disabled: false, label: 'Size 42' });
    expect(studioState.dotPx).toBeGreaterThan(8);
    prefs.activeTool = 'bucket';
    expect(formatRailBrushSizeState(prefs)).toMatchObject({ disabled: true, label: 'Size' });
    prefs.activeTool = 'eyedropper';
    expect(formatRailBrushSizeState(prefs)).toMatchObject({ disabled: true, label: 'Size' });
  });

  it('enforces bounded kid-spam resource caps and button-tap audio cooldown', () => {
    expect([
      MAX_STICKERS_PER_SHEET,
      MAX_FOLD_CUT_OPS,
      MAX_ACTIVE_RIPPLES,
      MAX_TRAY_CUSTOM_STICKERS,
      MAX_TRAY_CUSTOM_PATTERNS,
      BUTTON_TAP_AUDIO_COOLDOWN_MS,
    ]).toEqual([40, 24, 4, 32, 24, 45]);

    const sound = new SoundEngine();
    let unlocked = 0;
    (sound as unknown as { unlockSync: () => void }).unlockSync = () => {
      unlocked += 1;
    };
    sound.playButtonTap();
    sound.playButtonTap();
    expect(unlocked).toBe(1);
  });

  it('coalesces consecutive set_paper switches into a single Undo slot', () => {
    const history = new CommandHistory();
    const undo = new TileUndoManager();
    history.pushCommand(
      { kind: 'set_paper', id: history.allocateCommandId(), paperId: 'cold_press' },
      'play'
    );
    const baseScene = {
      paperId: 'warm_ivory' as const,
      coloringPageId: null,
      lineArtVisible: true,
      activeLayerIndex: 0,
      layers: [],
      stickers: [],
    };
    undo.push(
      {
        beforeTiles: [],
        afterTiles: [],
        beforeScene: baseScene,
        afterScene: { ...baseScene, paperId: 'cold_press' },
        commandCursorDelta: 1,
      },
      'play'
    );
    expect(history.getCursor()).toBe(1);
    expect(undo.canCoalesceTopSetPaper()).toBe(true);

    const replaced = history.replaceLastPaper('starry_midnight');
    undo.updateTopAfterPaper('starry_midnight');
    expect(replaced?.kind).toBe('set_paper');
    expect(history.getCursor()).toBe(1);
    expect(history.getActiveCommands()).toHaveLength(1);
    if (replaced?.kind === 'set_paper') {
      expect(replaced.paperId).toBe('starry_midnight');
    }
    expect(undo.getUndoDepth()).toBe(1);

    // Round-trip A -> B -> A pops the top set_paper cleanly with 0 dead no-op Undo step and preserves A -> C -> D coalescing
    const h2 = new CommandHistory();
    const u2 = new TileUndoManager();
    let activePaper: 'warm_ivory' | 'cold_press' | 'kraft_tan' | 'starry_midnight' = 'warm_ivory';
    let coalesceDeltas = 0;
    const snap = () => ({ ...baseScene, paperId: activePaper });
    const noop = () => undefined;
    const switchPaper = (next: typeof activePaper) =>
      stackSetPaperOp({
        paperId: next,
        activePaper,
        recordCommand: true,
        tileUndo: u2,
        history: h2,
        commitRotation: noop,
        setInitialPaper: noop,
        redraw: noop,
        captureScene: snap,
        setActivePaper: (p) => {
          activePaper = p;
        },
        setCoalesceDelta: () => {
          coalesceDeltas += 1;
        },
        recordSceneUndo: (beforeScene) =>
          u2.push(
            {
              commandCursorDelta: 1,
              beforeScene,
              afterScene: snap(),
              beforeTiles: [],
              afterTiles: [],
              isSetPaper: true,
            },
            'play'
          ),
      });

    expect(switchPaper('kraft_tan')).toBe('pushed');
    expect(u2.getUndoDepth()).toBe(1);
    expect(h2.getCursor()).toBe(1);

    expect(switchPaper('warm_ivory')).toBe('popped');
    expect(u2.getUndoDepth()).toBe(0);
    expect(h2.getCursor()).toBe(0);
    expect(h2.getActiveCommands()).toHaveLength(0);
    expect(coalesceDeltas).toBe(1);

    expect(switchPaper('cold_press')).toBe('pushed');
    expect(switchPaper('starry_midnight')).toBe('coalesced');
    expect(u2.getUndoDepth()).toBe(1);
    expect(h2.getCursor()).toBe(1);
    expect(h2.getActiveCommands()[0]).toMatchObject({ kind: 'set_paper', paperId: 'starry_midnight' });
  });

  it('derives stackHasVisualMarksOp strictly from remaining pixels or stickers, ignoring deleted sticker history', () => {
    const history = new CommandHistory();
    const stickers = new StickerLayerManager();
    const inst = stickers.addInstance({
      assetId: 'stk-cat',
      cx: 400,
      cy: 300,
      scale: 1,
      rotationRad: 0,
      finish: 'matte',
    });
    history.pushCommand({ kind: 'place_sticker', id: 1, instance: inst }, 'play');
    const state = {
      layerHasPixels: [false, false, false],
      stickers,
      history,
    } as unknown as Parameters<typeof stackHasVisualMarksOp>[0];

    expect(stackHasVisualMarksOp(state)).toBe(true);

    // Deleting the only sticker leaves 0 visual marks even though place+remove remain in history
    stickers.removeInstance(inst.instanceId);
    history.pushCommand({ kind: 'remove_sticker', id: 2, instanceId: inst.instanceId }, 'play');
    expect(stackHasVisualMarksOp(state)).toBe(false);

    // Toggling layer style on a blank sheet also never creates visual marks
    history.pushCommand({ kind: 'set_layer_style', id: 3, layerIndex: 0, opacity: 0.7 }, 'studio');
    expect(stackHasVisualMarksOp(state)).toBe(false);

    // Painted pixels mark the sheet non-empty
    state.layerHasPixels[0] = true;
    expect(stackHasVisualMarksOp(state)).toBe(true);

    // Pattern Studio commit preserves pattern_brush when active and defaults other tools to bucket
    expect(resolveToolAfterPatternCommit('pattern_brush')).toBe('pattern_brush');
    expect(resolveToolAfterPatternCommit('crayon')).toBe('bucket');
    expect(resolveToolAfterPatternCommit('bucket')).toBe('bucket');
  });
});
