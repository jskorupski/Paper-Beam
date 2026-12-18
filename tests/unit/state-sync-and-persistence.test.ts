import { describe, expect, it, vi } from 'vitest';
import { CommandHistory } from '../../src/core/command-log';
import { CURRENT_REPLAY_VERSION, isReplayVersionSupported, REPLAY_MAX_OPS } from '../../src/core/constants';
import { hasReplayableCommandsAfterClear, trimReplayAfterFullClear } from '../../src/core/replay-trim';
import { encodeTileRgbaSync } from '../../src/core/tile-codec';
import type {
  PatternAsset,
  StickerAsset,
  StoredArtworkMeta,
  StrokeCommand,
  StudioCommand,
} from '../../src/core/types';
import type { CanvasStack } from '../../src/render/canvas-stack';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { ensureResizedPaintLayers, resolveDefaultActiveLayer } from '../../src/render/command-runner';
import { reorderLayerOp } from '../../src/render/layer-ops';
import { restoreStackFromTileBundleOp } from '../../src/render/stack-tile-ops';
import { markCommandLayerHasPixels } from '../../src/render/stack-undo-wrappers';
import { parseAndValidateStudioBackup, serializeStudioBackup } from '../../src/storage/backup-codec';
import {
  createDefaultPreferences,
  loadPreferences,
  savePreferences,
  savePreferencesDebounced,
} from '../../src/storage/prefs-store';
import { type StudioDatabase, selectEvictedColoringCacheKeys } from '../../src/storage/studio-db';
import {
  buildReplayForOpenOp,
  collectCustomAssetIds,
  isCustomAssetRef,
  isCustomPatternRef,
} from '../../src/ui/artwork-asset-refs';
import { ArtworkSessionManager } from '../../src/ui/artwork-session';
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
      save: () => undefined,
      restore: () => undefined,
      setTransform: () => undefined,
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
      hasReplayableMarks: false,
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
    expect(decoded.hasReplayableMarks).toBe(false);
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
      sessionState: { commandCursor: 9, baseRestoredCursor: 10, replayVersion: CURRENT_REPLAY_VERSION },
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

  it('trims replay after full-sheet Clear while preserving partial multi-layer clears and pre-clear Undo', () => {
    const strokeA: StrokeCommand = {
      kind: 'stroke',
      id: 1,
      tool: 'crayon',
      color: '#D9443A',
      size: 20,
      opacity: 1,
      symmetry: 'none',
      slotIndex: 0,
      layerIndex: 0,
      points: [{ x: 100, y: 100, p: 0.5, t: 0, a: 0, dt: 0 }],
      seed: 1,
    };
    const strokeB: StrokeCommand = {
      ...strokeA,
      id: 5,
      layerIndex: 0,
      points: [{ x: 400, y: 400, p: 0.5, t: 0, a: 0, dt: 0 }],
    };
    const clearAll: StudioCommand = { kind: 'clear_layer', id: 2, layerIndex: 0, allLayers: true };
    const setPaper: StudioCommand = { kind: 'set_paper', id: 3, paperId: 'kraft_tan' };
    const setColor: StudioCommand = { kind: 'set_coloring', id: 4, pageId: 'animals-puppy' };

    // Play full-sheet Clear drops prior strokes and carries forward post-clear setup
    const afterClear = trimReplayAfterFullClear([strokeA, setPaper, clearAll, setColor, strokeB], {});
    expect(afterClear.hadFullClear).toBe(true);
    expect(afterClear.commands.map((c) => c.id)).toEqual([4, 5]);
    expect(afterClear.meta.initialPaperId).toBe('kraft_tan');
    expect(hasReplayableCommandsAfterClear([strokeA, clearAll])).toBe(false);
    expect(hasReplayableCommandsAfterClear([strokeA, clearAll, strokeB])).toBe(true);

    // Undoing the Clear restores pre-clear strokeA
    const undone = trimReplayAfterFullClear([strokeA, setPaper], {});
    expect(undone.hadFullClear).toBe(false);
    expect(undone.commands.map((c) => c.id)).toEqual([1, 3]);

    // Create/Studio single-layer Clear with another painted layer or sticker preserves history
    const layer1Paint: StrokeCommand = { ...strokeA, id: 10, layerIndex: 1 };
    const clearL1Only: StudioCommand = {
      kind: 'clear_layer',
      id: 11,
      layerIndex: 1,
      allLayers: false,
      clearStickers: false,
    };
    const partial = trimReplayAfterFullClear([strokeA, layer1Paint, clearL1Only, strokeB], {});
    expect(partial.hadFullClear).toBe(false);
    expect(partial.commands).toHaveLength(4);
  });

  it('gates replayVersion cleanly and preserves legacy vs v2 across backups', () => {
    expect(isReplayVersionSupported(undefined)).toBe(false);
    expect(isReplayVersionSupported(1)).toBe(false);
    expect(isReplayVersionSupported(CURRENT_REPLAY_VERSION)).toBe(true);

    const basePrefs = createDefaultPreferences();
    const legacyMeta: StoredArtworkMeta = {
      id: 'legacy-1',
      createdAt: 1,
      updatedAt: 2,
      width: 1600,
      height: 1200,
      layerCount: 1,
      paperId: 'warm_ivory',
      referencedAssetIds: [],
      thumbnailBytes: new ArrayBuffer(0),
      compositeBytes: new ArrayBuffer(0),
      commandCursor: 3,
    };
    const v2Meta: StoredArtworkMeta = { ...legacyMeta, id: 'v2-1', replayVersion: CURRENT_REPLAY_VERSION };
    const json = serializeStudioBackup({
      preferences: basePrefs,
      artworks: [legacyMeta, v2Meta],
      replays: [],
      stickers: [],
      patterns: [],
    });
    const parsed = parseAndValidateStudioBackup(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.artworks.find((a) => a.id === 'legacy-1')?.replayVersion).toBeUndefined();
    expect(parsed.artworks.find((a) => a.id === 'v2-1')?.replayVersion).toBe(CURRENT_REPLAY_VERSION);
  });

  it('keeps IDB commandCursor and truncateFromSeq bit-exact when set_paper round-trip pops', async () => {
    const commits: Array<{
      commandCursor: number;
      truncateFromSeq?: number;
      appendLen: number;
      paperId: string;
    }> = [];
    let livePaper: 'warm_ivory' | 'kraft_tan' | 'starry_midnight' = 'warm_ivory';
    let nextDelta = { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: 1 };
    const fakeDb = {
      commitArtworkDelta: async (p: {
        commandCursor: number;
        truncateFromSeq?: number;
        appendCmds?: unknown[];
        paperId: string;
      }) => {
        commits.push({
          commandCursor: p.commandCursor,
          truncateFromSeq: p.truncateFromSeq,
          appendLen: p.appendCmds?.length ?? 0,
          paperId: p.paperId,
        });
      },
    } as unknown as StudioDatabase;
    const fakeStack = {
      consumeLastMutationDelta: () => nextDelta,
      getDimensions: () => ({ width: 1600, height: 1200 }),
      getInitialSnapshot: () => ({
        width: 1600,
        height: 1200,
        paperId: 'warm_ivory' as const,
        coloringSheetId: null,
      }),
      getLayerCount: () => 1,
      getActivePaper: () => livePaper,
      getActiveColoringPageId: () => null,
      getColoringPlacementLayout: () => null,
      getActiveLayerIndex: () => 0,
      getLayerMetaSnapshots: () => [{ visible: true, opacity: 1, blendMode: 'normal' as const }],
      isLineArtVisible: () => true,
      stickers: { getInstances: () => [] },
      getActivePatternId: () => null,
      hasVisualMarks: () => true,
      getLayerCanvases: () => [],
      captureAllPersistTiles: async () => [],
    } as unknown as CanvasStack;

    const prevWin = globalThis.window;
    globalThis.window = { setTimeout: () => 0, clearTimeout: () => undefined } as unknown as Window &
      typeof globalThis;
    try {
      const session = new ArtworkSessionManager(fakeDb, fakeStack);
      const prefs = createDefaultPreferences();
      session.setArtworkState('art-paper', 1, 1, 0);

      // Push A -> B (seq 1 -> cursor 2)
      livePaper = 'kraft_tan';
      nextDelta = { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: 1 };
      expect(
        await session.persistCommand('art-paper', { kind: 'set_paper', id: 2, paperId: 'kraft_tan' }, prefs)
      ).toBe(2);

      // Coalesce B -> C (truncate seq 1, write seq 1 -> cursor 2)
      livePaper = 'starry_midnight';
      nextDelta = { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: -1 };
      expect(
        await session.persistCommand(
          'art-paper',
          { kind: 'set_paper', id: 2, paperId: 'starry_midnight' },
          prefs
        )
      ).toBe(2);

      // Pop C -> A (truncate seq 1, append [] -> cursor 1)
      livePaper = 'warm_ivory';
      nextDelta = { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: -1 };
      expect(await session.persistCommand('art-paper', [], prefs)).toBe(1);

      expect(commits).toEqual([
        { commandCursor: 2, truncateFromSeq: 1, appendLen: 1, paperId: 'kraft_tan' },
        { commandCursor: 2, truncateFromSeq: 1, appendLen: 1, paperId: 'starry_midnight' },
        { commandCursor: 1, truncateFromSeq: 1, appendLen: 0, paperId: 'warm_ivory' },
      ]);
      expect(session.getArtworkCommandCursor('art-paper')).toBe(1);
    } finally {
      globalThis.window = prevWin;
    }
  });

  it('clears pendingUndoQueue on persistCommand so Undo -> Draw -> Undo preserves exact order and cursor', async () => {
    const events: Array<{ op: 'cmd' | 'undo'; cursor: number; paper: string }> = [];
    let livePaper: 'warm_ivory' | 'cold_press' | 'kraft_tan' = 'warm_ivory';
    let nextDelta = { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: 1 };
    let cmdCommitCount = 0;

    const fakeDb = {
      commitArtworkDelta: async (p: { commandCursor: number; paperId: string }) => {
        cmdCommitCount += 1;
        if (cmdCommitCount === 1) await new Promise((r) => setTimeout(r, 25));
        events.push({ op: 'cmd', cursor: p.commandCursor, paper: p.paperId });
      },
      commitUndoDelta: async (p: { commandCursor: number; paperId: string }) => {
        events.push({ op: 'undo', cursor: p.commandCursor, paper: p.paperId });
      },
    } as unknown as StudioDatabase;

    const fakeStack = {
      consumeLastMutationDelta: () => nextDelta,
      getDimensions: () => ({ width: 1600, height: 1200 }),
      getInitialSnapshot: () => ({
        width: 1600,
        height: 1200,
        paperId: 'warm_ivory' as const,
        coloringSheetId: null,
      }),
      getLayerCount: () => 1,
      getActivePaper: () => livePaper,
      getActiveColoringPageId: () => null,
      getColoringPlacementLayout: () => null,
      getActiveLayerIndex: () => 0,
      getLayerMetaSnapshots: () => [{ visible: true, opacity: 1, blendMode: 'normal' as const }],
      isLineArtVisible: () => true,
      stickers: { getInstances: () => [] },
      getActivePatternId: () => null,
      hasVisualMarks: () => true,
      getLayerCanvases: () => [],
      captureAllPersistTiles: async () => [],
    } as unknown as CanvasStack;

    const prevWin = globalThis.window;
    globalThis.window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    } as unknown as Window & typeof globalThis;
    try {
      const session = new ArtworkSessionManager(fakeDb, fakeStack);
      const prefs = createDefaultPreferences();

      // 1) Initial slow stroke keeps persistTail busy
      livePaper = 'cold_press';
      nextDelta = { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: 1 };
      const p1 = session.persistCommand(
        'art-race-undo',
        { kind: 'set_paper', id: 1, paperId: 'cold_press' },
        prefs
      );

      // 2) While persistTail is busy: Undo 1 -> Draw cmd2 -> Undo 2 synchronously
      livePaper = 'warm_ivory';
      nextDelta = { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: -1 };
      const pUndo1 = session.persistUndoRedoOrReorder('art-race-undo', prefs);

      livePaper = 'kraft_tan';
      nextDelta = { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: 1 };
      const pCmd2 = session.persistCommand(
        'art-race-undo',
        { kind: 'set_paper', id: 2, paperId: 'kraft_tan' },
        prefs
      );

      livePaper = 'warm_ivory';
      nextDelta = { dirtyPersistTiles: [], replaceAllTiles: false, commandCursorDelta: -1 };
      const pUndo2 = session.persistUndoRedoOrReorder('art-race-undo', prefs);

      await Promise.all([p1, pUndo1, pCmd2, pUndo2]);
      await session.flushPendingPersistence();

      // Undo 2 MUST run after cmd2 with warm_ivory (not coalesce into Undo 1 before cmd2)
      expect(events).toEqual([
        { op: 'cmd', cursor: 1, paper: 'cold_press' },
        { op: 'undo', cursor: 0, paper: 'warm_ivory' },
        { op: 'cmd', cursor: 1, paper: 'kraft_tan' },
        { op: 'undo', cursor: 0, paper: 'warm_ivory' },
      ]);
      expect(session.getArtworkCommandCursor('art-race-undo')).toBe(0);
    } finally {
      globalThis.window = prevWin;
    }
  });

  it('does not duplicate post-Clear or REPLAY_MAX_OPS commands in buildReplayForOpenOp', async () => {
    const mkStroke = (id: number): StudioCommand => ({
      kind: 'stroke',
      id,
      layerIndex: 0,
      tool: 'crayon',
      color: '#EE3233',
      size: 20,
      opacity: 1,
      symmetry: 'none',
      slotIndex: 0,
      seed: id,
      points: [
        { x: 10, y: 10, p: 0.5, t: 0, a: 0, dt: 0 },
        { x: 30, y: 30, p: 0.5, t: 0, a: 0, dt: 10 },
      ],
    });
    const s1 = mkStroke(1);
    const clearAll: StudioCommand = {
      kind: 'clear_layer',
      id: 2,
      layerIndex: 0,
      allLayers: true,
      clearStickers: true,
    };
    const s2 = mkStroke(3);
    const s3 = mkStroke(4);
    const mockStack = {
      getDimensions: () => ({ width: 1600, height: 1200 }),
      getInitialSnapshot: () => ({
        width: 1600,
        height: 1200,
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
    const mockDb = {
      getReplay: async () => ({ artworkId: 'art-clr', seed: 1337, commands: [s1, clearAll, s2, s3] }),
      getArtworkMeta: async () => null,
      getStickerAsset: async () => null,
      getPatternAsset: async () => null,
    };

    const res = await buildReplayForOpenOp({
      artworkId: 'art-clr',
      liveCommands: [s3],
      restoredFromTiles: true,
      db: mockDb as never,
      stack: mockStack as never,
      customPatternsById: new Map(),
      sessionState: { commandCursor: 4, baseRestoredCursor: 3, replayVersion: CURRENT_REPLAY_VERSION },
      referencedAssetIds: [],
    });
    expect(res?.replay.commands.map((c) => c.id)).toEqual([3, 4]);

    // Also verify capped log (>= REPLAY_MAX_OPS) never appends duplicate live tail
    const cappedCmds = Array.from({ length: REPLAY_MAX_OPS }, (_, i) => mkStroke(i + 1));
    const cappedRes = await buildReplayForOpenOp({
      artworkId: 'art-cap',
      liveCommands: [mkStroke(REPLAY_MAX_OPS + 1)],
      restoredFromTiles: true,
      db: {
        ...mockDb,
        getReplay: async () => ({ artworkId: 'art-cap', seed: 1337, commands: cappedCmds }),
      } as never,
      stack: mockStack as never,
      customPatternsById: new Map(),
      sessionState: {
        commandCursor: REPLAY_MAX_OPS + 1,
        baseRestoredCursor: REPLAY_MAX_OPS,
        replayVersion: CURRENT_REPLAY_VERSION,
      },
      referencedAssetIds: [],
    });
    expect(cappedRes?.replay.commands).toHaveLength(REPLAY_MAX_OPS);
  });

  it('resolves missing legacy activeLayerIndex to topmost visible populated layer during tile restore', async () => {
    expect(resolveDefaultActiveLayer([true, true, true], [true, true, false], 3)).toBe(1);
    expect(resolveDefaultActiveLayer([true, true, true], [true, false, true], 3)).toBe(2);
    expect(resolveDefaultActiveLayer([true, false, false], [true, true, false], 3)).toBe(0);
    expect(resolveDefaultActiveLayer([true, true], [false, false], 2)).toBe(1);

    const noop = () => undefined;
    const origDoc = globalThis.document;
    globalThis.document = { createElement: () => makeCanvas(256, 256, 'staging') } as unknown as Document;
    const layers = [makeCanvas(256, 256, 'l0'), makeCanvas(256, 256, 'l1')];
    const layerHasPixels = [false, false];
    let restoredActiveIdx = -1;
    let hasPixelsAtSetTime = false;
    const tileBytes = encodeTileRgbaSync(new Uint32Array(256 * 256).fill(0xff00ff00)).slice().buffer;

    try {
      const ok = await restoreStackFromTileBundleOp({
        meta: {
          id: 'art-legacy-no-active',
          createdAt: 1,
          updatedAt: 2,
          width: 256,
          height: 256,
          layerCount: 2,
          paperId: 'warm_ivory',
          referencedAssetIds: [],
          thumbnailBytes: new ArrayBuffer(0),
          compositeBytes: new ArrayBuffer(0),
        },
        tiles: [
          {
            artworkId: 'art-legacy-no-active',
            layer: 1,
            tx: 0,
            ty: 0,
            w: 256,
            h: 256,
            codec: 1,
            bytes: tileBytes,
          },
        ],
        tier: 'create',
        layers,
        layerCtxs: layers.map((l) => l.getContext('2d') as CanvasRenderingContext2D),
        layerVisible: [true, true],
        layerOpacity: [1, 1],
        layerBlendMode: ['normal', 'normal'],
        layerHasPixels,
        stickers: { setInstances: noop } as never,
        coloring: { clear: noop, loadPage: async () => undefined } as never,
        registry: new CanvasSurfaceRegistry(),
        resizeArtboard: noop,
        ensureLayerCount: noop,
        setActivePaper: noop,
        setInitialPaper: noop,
        setInitialColoringPageId: noop,
        setLineArtVisible: noop,
        setActiveLayerIndex: (idx) => {
          restoredActiveIdx = idx;
          hasPixelsAtSetTime = Boolean(layerHasPixels[1]);
        },
      });
      expect(ok).toBe(true);
      expect(hasPixelsAtSetTime).toBe(true);
      expect(restoredActiveIdx).toBe(1);
    } finally {
      globalThis.document = origDoc;
    }
  });
});
