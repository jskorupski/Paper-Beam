import { describe, expect, it, vi } from 'vitest';
import { CommandHistory } from '../../src/core/command-log';
import type { PatternAsset, StickerAsset, StoredArtworkMeta, StudioCommand } from '../../src/core/types';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { ensureResizedPaintLayers } from '../../src/render/command-runner';
import { reorderLayerOp } from '../../src/render/layer-ops';
import { markCommandLayerHasPixels } from '../../src/render/stack-undo-wrappers';
import { parseAndValidateStudioBackup, serializeStudioBackup } from '../../src/storage/backup-codec';
import {
  createDefaultPreferences,
  loadPreferences,
  savePreferences,
  savePreferencesDebounced,
} from '../../src/storage/prefs-store';
import { selectEvictedColoringCacheKeys } from '../../src/storage/studio-db';
import {
  buildReplayForOpenOp,
  collectCustomAssetIds,
  isCustomAssetRef,
  isCustomPatternRef,
} from '../../src/ui/artwork-asset-refs';
import { PwaUpdateStateMachine } from '../../src/ui/pwa-update-lifecycle';

function makeCanvas(w: number, h: number, fillTag?: string) {
  const c = {
    width: w,
    height: h,
    tag: fillTag ?? `${w}x${h}`,
    cleared: false,
    getContext: () => ({
      canvas: c,
      fillTag,
      clearRect: () => {
        c.cleared = true;
      },
      drawImage: (src: { tag?: string }) => {
        c.tag = `copied:${src.tag ?? 'unknown'}`;
      },
      getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 0]) }),
      putImageData: () => undefined,
      createImageData: (iw: number, ih: number) => ({ data: new Uint8ClampedArray(iw * ih * 4) }),
    }),
  } as unknown as HTMLCanvasElement & { tag: string; cleared: boolean };
  return c;
}

describe('State-Tracking & DB-Sync Regression Guards', () => {
  it('classifies custom sticker, pattern, cutout, and outline IDs vs curated assets', () => {
    expect(isCustomPatternRef('pat-custom-123-1')).toBe(true);
    expect(isCustomPatternRef('custom-pat-legacy')).toBe(true);
    expect(isCustomPatternRef('pat-polka-bright')).toBe(false);

    expect(isCustomAssetRef('stk-custom-123-1')).toBe(true);
    expect(isCustomAssetRef('pat-custom-123-1')).toBe(true);
    expect(isCustomAssetRef('cutout-999')).toBe(true);
    expect(isCustomAssetRef('custom-coloring-555')).toBe(true);
    expect(isCustomAssetRef('stk-cat')).toBe(false);
    expect(isCustomAssetRef('pat-stars')).toBe(false);

    const cmds: StudioCommand[] = [
      {
        kind: 'place_sticker',
        id: 1,
        instance: {
          instanceId: 'i1',
          assetId: 'stk-custom-111',
          cx: 200,
          cy: 200,
          scale: 1,
          rotationRad: 0,
          finish: 'matte',
        },
      },
      {
        kind: 'pattern_fill',
        id: 2,
        layerIndex: 0,
        patternId: 'pat-custom-222',
        x: 300,
        y: 300,
      },
      {
        kind: 'place_sticker',
        id: 3,
        instance: {
          instanceId: 'i2',
          assetId: 'stk-cat',
          cx: 100,
          cy: 100,
          scale: 1,
          rotationRad: 0,
          finish: 'matte',
        },
      },
    ];
    const refs = collectCustomAssetIds({
      commands: cmds,
      coloringSheetId: null,
      initialColoringSheetId: 'custom-coloring-333',
      referencedAssetIds: ['cutout-444', 'pat-polka'],
    });
    expect([...refs.stickerIds].sort()).toEqual(['custom-coloring-333', 'cutout-444', 'stk-custom-111']);
    expect([...refs.patternIds]).toEqual(['pat-custom-222']);
  });

  it('keeps CanvasSurfaceRegistry IDs synchronized across layer reorder and two-pass resize', () => {
    const origDoc = globalThis.document;
    globalThis.document = {
      createElement: () => makeCanvas(1600, 1200, 'new'),
    } as unknown as Document;
    try {
      const registry = new CanvasSurfaceRegistry();
      const c0 = registry.allocateCanvas('l1-layer-0', 800, 600);
      const c1 = registry.allocateCanvas('l1-layer-1', 800, 600);
      (c0 as unknown as { tag: string }).tag = 'red-layer';
      (c1 as unknown as { tag: string }).tag = 'blue-layer';
      const layers = [c0, c1];
      const ctxs = layers.map((l) => l.getContext('2d') as CanvasRenderingContext2D);
      const vis = [true, true];

      const nextIdx = reorderLayerOp(layers, ctxs, vis, 0, 0, 1, 2, [1, 1], ['normal', 'normal'], registry);
      expect(nextIdx).toBe(1);
      expect(layers[0]).toBe(c1);
      expect(layers[1]).toBe(c0);

      ensureResizedPaintLayers(layers, ctxs, 2, 1200, 1600, registry, true);
      expect((layers[0] as unknown as { tag: string }).tag).toBe('copied:copied:blue-layer');
      expect((layers[1] as unknown as { tag: string }).tag).toBe('copied:copied:red-layer');
      expect(c0.width).toBe(0);
      expect(c1.width).toBe(0);
    } finally {
      globalThis.document = origDoc;
    }
  });

  it('tracks layerHasPixels across reorder_layer and ignores set_layer_style', () => {
    const flags = [false, false, false];
    markCommandLayerHasPixels(flags, {
      kind: 'stroke',
      id: 1,
      layerIndex: 0,
      tool: 'crayon',
      color: '#EE3233',
      size: 20,
      opacity: 1,
      symmetry: 'none',
      slotIndex: 0,
      seed: 1,
      points: [{ x: 10, y: 10, p: 0.5, t: 0, a: 0, dt: 0 }],
    });
    expect(flags).toEqual([true, false, false]);

    markCommandLayerHasPixels(flags, {
      kind: 'set_layer_style',
      id: 2,
      layerIndex: 2,
      opacity: 0.5,
    });
    expect(flags).toEqual([true, false, false]);

    markCommandLayerHasPixels(flags, {
      kind: 'reorder_layer',
      id: 3,
      fromIndex: 0,
      toIndex: 1,
    });
    expect(flags).toEqual([false, true, false]);
  });

  it('cancels pending debounced preferences when savePreferences commits a newer object', () => {
    vi.useFakeTimers();
    const store = new Map<string, string>();
    const origWindow = globalThis.window;
    const origDoc = globalThis.document;
    globalThis.document = {
      addEventListener: () => undefined,
      visibilityState: 'visible',
    } as unknown as Document;
    globalThis.window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: () => undefined,
      matchMedia: () => ({ matches: false }),
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
    } as unknown as Window & typeof globalThis;
    try {
      const stalePrefs = { ...createDefaultPreferences(), tierLocked: false, brushSizePx: 14 };
      savePreferencesDebounced(stalePrefs, 250);
      const newerPrefs = { ...stalePrefs, tierLocked: true, brushSizePx: 40 };
      savePreferences(newerPrefs);
      vi.advanceTimersByTime(500);
      expect(loadPreferences().tierLocked).toBe(true);
      expect(loadPreferences().brushSizePx).toBe(40);
    } finally {
      vi.useRealTimers();
      globalThis.window = origWindow;
      globalThis.document = origDoc;
    }
  });

  it('round-trips lineArtVisible, activeLayerIndex, layers, stickers, commandCursor, and initial metadata in backups', () => {
    const empty = new ArrayBuffer(0);
    const art: StoredArtworkMeta = {
      id: 'art-roundtrip',
      createdAt: 1000,
      updatedAt: 2000,
      width: 1200,
      height: 1600,
      layerCount: 3,
      paperId: 'starry_midnight',
      coloringSheetId: 'animals-puppy',
      coloringLayout: { orientation: 'portrait', dx: 10, dy: 20, drawW: 1180, drawH: 1560 },
      initialWidth: 1600,
      initialHeight: 1200,
      initialPaperId: 'warm_ivory',
      initialColoringSheetId: 'animals-puppy',
      initialColoringLayout: { orientation: 'landscape', dx: 0, dy: 0, drawW: 1600, drawH: 1200 },
      lineArtVisible: false,
      activeLayerIndex: 2,
      commandCursor: 7,
      layers: [
        { visible: true, opacity: 1, blendMode: 'normal' },
        { visible: false, opacity: 0.5, blendMode: 'multiply' },
        { visible: true, opacity: 0.8, blendMode: 'screen' },
      ],
      stickers: [
        {
          instanceId: 'stk-inst-1',
          assetId: 'stk-custom-5',
          cx: 400,
          cy: 500,
          scale: 1.5,
          rotationRad: 0.25,
          finish: 'sparkle',
        },
      ],
      referencedAssetIds: ['stk-custom-5'],
      thumbnailBytes: empty,
      compositeBytes: empty,
    };
    const json = serializeStudioBackup({
      preferences: createDefaultPreferences(),
      artworks: [art],
      replays: [],
      stickers: [],
      patterns: [],
      exportedAt: 5000,
    });
    const parsed = parseAndValidateStudioBackup(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const decoded = parsed.artworks[0];
    expect(decoded.lineArtVisible).toBe(false);
    expect(decoded.activeLayerIndex).toBe(2);
    expect(decoded.commandCursor).toBe(7);
    expect(decoded.layers).toEqual(art.layers);
    expect(decoded.stickers).toEqual(art.stickers);
    expect(decoded.initialWidth).toBe(1600);
    expect(decoded.initialHeight).toBe(1200);
    expect(decoded.initialPaperId).toBe('warm_ivory');
  });

  it('splices post-undo redraw commands cleanly in buildReplayForOpenOp without duplication', async () => {
    const makeCmd = (id: number): StudioCommand => ({
      kind: 'set_paper',
      id,
      paperId: id % 2 === 0 ? 'cold_press' : 'warm_ivory',
    });
    const persisted = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(makeCmd);
    const liveNewCmd = makeCmd(99);
    const customPat: PatternAsset = {
      id: 'pat-custom-777',
      createdAt: 1,
      trayVisible: true,
      width: 16,
      height: 16,
      tiling: 'grid',
      rgbaBytes: new ArrayBuffer(16),
    };
    const customStk: StickerAsset = {
      id: 'stk-custom-888',
      createdAt: 1,
      trayVisible: true,
      width: 16,
      height: 16,
      finish: 'matte',
      rgbaBytes: new ArrayBuffer(16),
    };
    const mockDb = {
      getReplay: async () => ({ artworkId: 'art-1', seed: 1337, commands: persisted.slice(0, 9) }),
      getArtworkMeta: async () => null,
      getStickerAsset: async (id: string) => (id === 'stk-custom-888' ? customStk : null),
      getPatternAsset: async (id: string) => (id === 'pat-custom-777' ? customPat : null),
    };
    const mockStack = {
      getDimensions: () => ({ width: 1200, height: 1600 }),
      getInitialSnapshot: () => ({
        width: 1200,
        height: 1600,
        paperId: 'warm_ivory' as const,
        coloringSheetId: null,
      }),
      getActiveColoringPageId: () => null,
      getActivePaper: () => 'warm_ivory' as const,
      getColoringPlacementLayout: () => null,
      getLayerCount: () => 1,
      stickers: { getCustomAsset: () => undefined },
      coloring: { getCustomAsset: () => undefined },
    };

    const res = await buildReplayForOpenOp({
      artworkId: 'art-1',
      liveCommands: [liveNewCmd],
      restoredFromTiles: true,
      db: mockDb as never,
      stack: mockStack as never,
      customPatternsById: new Map(),
      // User started from 10 cmds, undid 2 (-> 8), and drew 1 live cmd (-> cursor 9)
      sessionState: { commandCursor: 9, baseRestoredCursor: 10 },
      referencedAssetIds: ['pat-custom-777', 'stk-custom-888'],
    });
    expect(res).not.toBeNull();
    // Should match 8 prefix commands + 1 live command = 9 total (no duplicate command)
    expect(res?.replay.commands).toHaveLength(9);
  });

  it('tracks pendingActivationReload and blocks idle-resume reload if user interacts mid-flush', () => {
    const reloadPage = vi.fn();
    let strokeActive = true;
    const sm = new PwaUpdateStateMachine({
      hadControllerAtBoot: true,
      isStrokeActive: () => strokeActive,
      reloadPage,
    });
    sm.setWaitingWorker({ state: 'installed', postMessage: vi.fn(), addEventListener: vi.fn() } as never);
    sm.triggerSafeReload();
    expect(sm.hasPendingActivationReload()).toBe(true);
    expect(reloadPage).not.toHaveBeenCalled();

    strokeActive = false;
    sm.beginIdleResumeWindow(10 * 60_000);
    expect(sm.canAutoReloadPendingIdleResume()).toBe(true);
    sm.markUserInteracted();
    expect(sm.canAutoReloadPendingIdleResume()).toBe(false);
    expect(selectEvictedColoringCacheKeys([{ pageKey: 'k1', lastUsedAt: 1 }], 'k1', 1)).toEqual([]);
  });

  it('keeps CommandHistory fallback clean when stepping Undo after layer swap', () => {
    const history = new CommandHistory();
    history.pushCommand({ kind: 'set_paper', id: 1, paperId: 'cold_press' }, 'play');
    expect(history.getCursor()).toBe(1);
    const step = history.stepUndo();
    expect(step?.targetCursor).toBe(0);
  });
});
