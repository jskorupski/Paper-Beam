import { describe, expect, it, vi } from 'vitest';
import { hasReplayableCommandsAfterClear, trimReplayAfterFullClear } from '../../src/core/replay-trim';
import { compressAssetRgbaBuffer } from '../../src/core/rle-codec';
import { encodeTileRgbaSync } from '../../src/core/tile-codec';
import type { PatternAsset, StickerAsset, StoredArtworkMeta, StudioCommand } from '../../src/core/types';
import type { CanvasStack } from '../../src/render/canvas-stack';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { resolveDefaultActiveLayer } from '../../src/render/command-runner';
import { ReplayPlayer } from '../../src/render/replay-player';
import { restoreStackFromTileBundleOp } from '../../src/render/stack-tile-ops';
import type { StudioDatabase } from '../../src/storage/studio-db';
import { buildReplayForOpenOp, loadReplayPayloadOp } from '../../src/ui/artwork-asset-refs';
import { hasUserSheetMarks } from '../../src/ui/notebook-controller';

function installReplayDomEnv() {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevDialogEl = globalThis.HTMLDialogElement;
  class MockHTMLElement {
    [key: string]: unknown;
  }
  class MockHTMLDialogElement extends MockHTMLElement {}
  globalThis.HTMLElement = MockHTMLElement as unknown as typeof HTMLElement;
  globalThis.HTMLDialogElement = MockHTMLDialogElement as unknown as typeof HTMLDialogElement;

  const makeMockStyle = () => {
    const props = new Map<string, string>();
    return {
      setProperty: (k: string, v: string) => props.set(k, v),
      getPropertyValue: (k: string) => props.get(k) ?? '',
    };
  };

  const makeElement = (tag: string): Record<string, unknown> => {
    const attrs = new Map<string, string>();
    const classes = new Set<string>();
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const children: Array<Record<string, unknown>> = [];
    let cw = 0;
    let ch = 0;
    let buf = new Uint8ClampedArray(4);

    const ctx = {
      canvas: null as unknown,
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
      save: () => undefined,
      restore: () => undefined,
      setTransform: () => undefined,
      translate: () => undefined,
      rotate: () => undefined,
      scale: () => undefined,
      beginPath: () => undefined,
      closePath: () => undefined,
      rect: () => undefined,
      roundRect: () => undefined,
      arc: () => undefined,
      ellipse: () => undefined,
      moveTo: () => undefined,
      lineTo: () => undefined,
      clip: () => undefined,
      fill: () => undefined,
      stroke: () => undefined,
      createPattern: () => null,
      createRadialGradient: () => ({ addColorStop: () => undefined }),
      clearRect: () => buf.fill(0),
      fillRect: () => {
        if (buf.length >= 4) {
          buf[0] = 200;
          buf[3] = 255;
        }
      },
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      getImageData: (x: number, y: number, w: number, h: number) => {
        const out = new Uint8ClampedArray(Math.max(4, w * h * 4));
        if (x === 0 && y === 0 && w === cw && h === ch) out.set(buf.subarray(0, out.length));
        return { width: w, height: h, data: out };
      },
      putImageData: (img: { data: Uint8ClampedArray }) => {
        buf.set(img.data.subarray(0, buf.length));
      },
      drawImage: () => undefined,
    };

    const baseInstance = tag.toLowerCase() === 'dialog' ? new MockHTMLDialogElement() : new MockHTMLElement();
    const el: Record<string, unknown> = Object.assign(baseInstance, {
      tagName: tag.toUpperCase(),
      innerHTML: '',
      id: '',
      className: '',
      type: '',
      min: '0',
      max: '0',
      value: '0',
      disabled: false,
      open: false,
      textContent: '',
      dataset: {} as Record<string, string>,
      style: makeMockStyle(),
      classList: {
        add: (...c: string[]) => {
          for (const item of c) classes.add(item);
        },
        remove: (...c: string[]) => {
          for (const item of c) classes.delete(item);
        },
        toggle: (c: string, force?: boolean) => {
          if (force === undefined ? !classes.has(c) : force) classes.add(c);
          else classes.delete(c);
        },
        contains: (c: string) => classes.has(c),
      },
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
        listeners.get(type)?.delete(fn);
      },
      append: (...nodes: Array<Record<string, unknown>>) => {
        children.push(...nodes);
      },
      appendChild: (node: Record<string, unknown>) => {
        children.push(node);
        return node;
      },
      querySelector: (sel: string): Record<string, unknown> | null => {
        const visit = (list: Array<Record<string, unknown>>): Record<string, unknown> | null => {
          for (const child of list) {
            if (sel === 'use' && child.tagName === 'USE') return child;
            if (sel.startsWith('#') && child.id === sel.slice(1)) return child;
            const nested = visit((child._children as Array<Record<string, unknown>>) ?? []);
            if (nested) return nested;
          }
          return null;
        };
        return visit(children);
      },
      showModal: () => {
        el.open = true;
      },
      close: () => {
        el.open = false;
      },
      get width() {
        return cw;
      },
      set width(v: number) {
        cw = v;
        buf = new Uint8ClampedArray(Math.max(4, cw * ch * 4));
      },
      get height() {
        return ch;
      },
      set height(v: number) {
        ch = v;
        buf = new Uint8ClampedArray(Math.max(4, cw * ch * 4));
      },
      getContext: () => ctx,
      _children: children,
    });
    ctx.canvas = el;
    return el;
  };

  const shell = makeElement('div');
  const dialog = makeElement('dialog');
  dialog.id = 'replay-dialog';
  const card = makeElement('div');
  card.id = 'replay-dialog-card';
  globalThis.document = {
    createElement: (tag: string) => makeElement(tag),
    createElementNS: (_ns: string, tag: string) => makeElement(tag),
    getElementById: (id: string) =>
      id === 'replay-dialog' ? dialog : id === 'replay-dialog-card' ? card : null,
    documentElement: { dataset: {} },
    body: shell,
  } as unknown as Document;

  const winListeners = new Map<string, Set<() => void>>();
  globalThis.window = {
    innerWidth: 1024,
    innerHeight: 768,
    visualViewport: {
      width: 1024,
      height: 768,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
    addEventListener: (t: string, fn: () => void) => {
      let set = winListeners.get(t);
      if (!set) {
        set = new Set();
        winListeners.set(t, set);
      }
      set.add(fn);
    },
    removeEventListener: (t: string, fn: () => void) => {
      winListeners.get(t)?.delete(fn);
    },
  } as unknown as Window & typeof globalThis;

  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => undefined;

  return {
    shell: shell as unknown as HTMLElement,
    restore: () => {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancelRaf;
      globalThis.HTMLElement = prevHtmlEl;
      globalThis.HTMLDialogElement = prevDialogEl;
    },
  };
}

function makeReplayCommands(count: number): StudioCommand[] {
  const cmds: StudioCommand[] = [];
  for (let i = 1; i <= count; i++) {
    if (i === 5) {
      cmds.push({
        kind: 'set_layer_style',
        id: i,
        layerIndex: 1,
        visible: true,
        opacity: 0.7,
        blendMode: 'multiply',
      });
    } else if (i === 10) {
      cmds.push({ kind: 'reorder_layer', id: i, fromIndex: 0, toIndex: 1 });
    } else if (i === 15) {
      cmds.push({
        kind: 'remap_artboard',
        id: i,
        width: 96,
        height: 64,
        sx: 0,
        sy: 0,
        sw: 64,
        sh: 64,
        dx: 16,
        dy: 0,
        drawW: 64,
        drawH: 64,
        scale: 1,
      });
    } else if (i === 18) {
      cmds.push({ kind: 'set_coloring', id: i, pageId: 'custom-coloring-cp' });
    } else {
      cmds.push({
        kind: 'set_paper',
        id: i,
        paperId: i % 2 === 0 ? 'cold_press' : 'warm_ivory',
      });
    }
  }
  return cmds;
}

describe('Movie Replay Checkpoints, Teardown, Error Recovery & Soft-Deleted Assets', () => {
  it('captures checkpoints (>=20 ops), scrubs forward & backward across style/reorder/remap/coloring, and tears down to 0 bytes on close()', async () => {
    const env = installReplayDomEnv();
    try {
      const onClose = vi.fn();
      const player = new ReplayPlayer(env.shell, { onTapFeedback: () => undefined, onClose });
      const commands = makeReplayCommands(42);
      const customColoring: StickerAsset = {
        id: 'custom-coloring-cp',
        createdAt: 1,
        trayVisible: false,
        width: 16,
        height: 16,
        finish: 'matte',
        rgbaBytes: new Uint8Array(16 * 16 * 4).buffer,
      };

      await player.open(
        { artworkId: 'art-cp', seed: 1337, commands },
        { width: 64, height: 64, layerCount: 2, paperId: 'warm_ivory', customStickers: [customColoring] },
        { autoPlay: false, speed: 4 }
      );
      expect(player.getBackingStoreBytes()).toBeGreaterThan(0);

      // Seek to end (42) -> captures checkpoints at stride 20 (cursor 20 & 40)
      await player.seekToCommand(42);
      expect(player.getProgress().cursor).toBe(42);
      expect(player.getCheckpointCount()).toBeGreaterThanOrEqual(2);

      // Scrub backward across checkpoint 40 -> 20 -> 12 (before remap_artboard & set_coloring)
      await player.seekToCommand(12);
      expect(player.getProgress().cursor).toBe(12);

      // Scrub to 0, then scrub FORWARD past checkpoint 20 & 40 -> exercises nearestCp forward jump!
      await player.seekToCommand(0);
      expect(player.getProgress().cursor).toBe(0);
      await player.seekToCommand(41);
      expect(player.getProgress().cursor).toBe(41);

      // Close tears down all backing stores to 0 bytes and clears pendingSeekIndex
      (player as unknown as { pendingSeekIndex: number | null }).pendingSeekIndex = 30;
      player.close();
      expect(player.getBackingStoreBytes()).toBe(0);
      expect((player as unknown as { pendingSeekIndex: number | null }).pendingSeekIndex).toBeNull();
      expect(player.getCheckpointCount()).toBe(0);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      env.restore();
    }
  });

  it('recovers cleanly when coloring.loadPage throws during open() or seek/step without hanging or leaking backing store bytes', async () => {
    const env = installReplayDomEnv();
    try {
      const player = new ReplayPlayer(env.shell, { onTapFeedback: () => undefined });
      const coloring = (
        player as unknown as { coloring: { loadPage: (...args: unknown[]) => Promise<unknown> } }
      ).coloring;
      const loadSpy = vi.spyOn(coloring, 'loadPage').mockRejectedValueOnce(new Error('decode boom'));

      // Error on initial coloring load in open() tears down surfaces completely
      await expect(
        player.open(
          { artworkId: 'art-err', seed: 1, commands: [{ kind: 'set_paper', id: 1, paperId: 'kraft_tan' }] },
          { width: 64, height: 64, initialColoringSheetId: 'animals-puppy' },
          { autoPlay: false }
        )
      ).rejects.toThrow('decode boom');
      expect(player.getBackingStoreBytes()).toBe(0);

      // Error on mid-replay set_coloring command clears coloring and still advances cursor cleanly
      loadSpy.mockRejectedValueOnce(new Error('mid-replay coloring boom'));
      await player.open(
        {
          artworkId: 'art-err-2',
          seed: 1,
          commands: [
            { kind: 'set_coloring', id: 1, pageId: 'animals-puppy' },
            { kind: 'set_paper', id: 2, paperId: 'cold_press' },
          ],
        },
        { width: 64, height: 64 },
        { autoPlay: false }
      );
      await player.seekToCommand(2);
      expect(player.getProgress().cursor).toBe(2);
      player.close();
      expect(player.getBackingStoreBytes()).toBe(0);
    } finally {
      env.restore();
    }
  });

  it('hydrates soft-deleted (trayVisible: false) stickers, cutouts, outlines, and patterns in loadReplayPayloadOp and falls back to liveCommands on IDB error', async () => {
    const hiddenSticker: StickerAsset = {
      id: 'stk-custom-softdel',
      createdAt: 100,
      trayVisible: false,
      width: 16,
      height: 16,
      finish: 'matte',
      rgbaBytes: compressAssetRgbaBuffer(new Uint8ClampedArray(16 * 16 * 4)),
    };
    const hiddenCutout: StickerAsset = {
      id: 'cutout-softdel',
      createdAt: 101,
      trayVisible: false,
      width: 16,
      height: 16,
      finish: 'sparkle',
      rgbaBytes: compressAssetRgbaBuffer(new Uint8ClampedArray(16 * 16 * 4)),
    };
    const hiddenOutline: StickerAsset = {
      id: 'custom-coloring-softdel',
      createdAt: 102,
      trayVisible: false,
      width: 16,
      height: 16,
      finish: 'matte',
      rgbaBytes: compressAssetRgbaBuffer(new Uint8ClampedArray(16 * 16 * 4)),
    };
    const hiddenPattern: PatternAsset = {
      id: 'pat-custom-softdel',
      createdAt: 103,
      trayVisible: false,
      width: 16,
      height: 16,
      tiling: 'grid',
      rgbaBytes: compressAssetRgbaBuffer(new Uint8ClampedArray(16 * 16 * 4)),
    };

    const cmds: StudioCommand[] = [
      {
        kind: 'place_sticker',
        id: 1,
        instance: {
          instanceId: 'i-1',
          assetId: hiddenSticker.id,
          cx: 50,
          cy: 50,
          scale: 1,
          rotationRad: 0,
          finish: 'matte',
        },
      },
      {
        kind: 'place_sticker',
        id: 2,
        instance: {
          instanceId: 'i-2',
          assetId: hiddenCutout.id,
          cx: 80,
          cy: 80,
          scale: 1,
          rotationRad: 0,
          finish: 'sparkle',
        },
      },
      { kind: 'pattern_fill', id: 3, layerIndex: 0, patternId: hiddenPattern.id, x: 20, y: 20 },
    ];
    const artMeta: StoredArtworkMeta = {
      id: 'art-softdel',
      createdAt: 1,
      updatedAt: 2,
      width: 1600,
      height: 1200,
      layerCount: 1,
      paperId: 'warm_ivory',
      coloringSheetId: hiddenOutline.id,
      initialColoringSheetId: hiddenOutline.id,
      replayVersion: 2,
      commandCursor: 3,
      referencedAssetIds: [hiddenSticker.id, hiddenCutout.id, hiddenOutline.id, hiddenPattern.id],
      thumbnailBytes: new ArrayBuffer(0),
      compositeBytes: new ArrayBuffer(0),
    };

    const stickerMap = new Map<string, StickerAsset>([
      [hiddenSticker.id, hiddenSticker],
      [hiddenCutout.id, hiddenCutout],
      [hiddenOutline.id, hiddenOutline],
    ]);
    const mockDb = {
      getReplay: async () => ({ artworkId: 'art-softdel', seed: 77, commands: cmds }),
      getArtworkMeta: async () => artMeta,
      getStickerAsset: async (id: string) => stickerMap.get(id) ?? null,
      getPatternAsset: async (id: string) => (id === hiddenPattern.id ? hiddenPattern : null),
    } as unknown as StudioDatabase;

    const emptyRamStack = {
      stickers: { getCustomAsset: () => undefined },
      coloring: { getCustomAsset: () => undefined },
      getDimensions: () => ({ width: 1600, height: 1200 }),
      getInitialSnapshot: () => ({
        width: 1600,
        height: 1200,
        paperId: 'warm_ivory' as const,
        coloringSheetId: null,
      }),
      getActivePaper: () => 'warm_ivory' as const,
      getActiveColoringPageId: () => null,
      getColoringPlacementLayout: () => null,
      getLayerCount: () => 1,
    } as unknown as CanvasStack;

    const payload = await loadReplayPayloadOp({
      artworkId: 'art-softdel',
      db: mockDb,
      stack: emptyRamStack,
      customPatternsById: new Map(),
    });
    expect(payload).not.toBeNull();
    expect(payload?.meta.customStickers?.map((s) => s.id).sort()).toEqual([
      'custom-coloring-softdel',
      'cutout-softdel',
      'stk-custom-softdel',
    ]);
    expect(payload?.meta.customPatterns?.map((p) => p.id)).toEqual(['pat-custom-softdel']);

    // When IDB throws (private browsing), buildReplayForOpenOp falls back to live RAM commands without throwing
    const throwingDb = {
      getReplay: async () => {
        throw new Error('SecurityError');
      },
      getArtworkMeta: async () => {
        throw new Error('SecurityError');
      },
      getStickerAsset: async () => {
        throw new Error('SecurityError');
      },
      getPatternAsset: async () => {
        throw new Error('SecurityError');
      },
    } as unknown as StudioDatabase;
    const ramFallback = await buildReplayForOpenOp({
      artworkId: 'art-ram',
      liveCommands: cmds,
      restoredFromTiles: false,
      db: throwingDb,
      stack: emptyRamStack,
      customPatternsById: new Map([[hiddenPattern.id, hiddenPattern]]),
      referencedAssetIds: [hiddenPattern.id],
    });
    expect(ramFallback?.replay.commands).toHaveLength(3);
    expect(ramFallback?.meta.customPatterns?.map((p) => p.id)).toEqual([hiddenPattern.id]);
  });

  it('preserves coloring layout in trimReplayAfterFullClear, requires visual ops in hasReplayableCommandsAfterClear, and respects storedCommandCount in hasSheetContent', () => {
    const stroke: StudioCommand = {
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
    };
    const remap: StudioCommand = {
      kind: 'remap_artboard',
      id: 2,
      width: 1600,
      height: 1000,
      sx: 0,
      sy: 0,
      sw: 1200,
      sh: 1600,
      dx: 425,
      dy: 0,
      drawW: 750,
      drawH: 1000,
      scale: 0.625,
    };
    const clearAll: StudioCommand = { kind: 'clear_layer', id: 3, layerIndex: 0, allLayers: true };
    const afterStroke: StudioCommand = { ...stroke, id: 4 };
    const metaLayout = { orientation: 'portrait' as const, dx: 425, dy: 0, drawW: 750, drawH: 1000 };

    // Pre-clear remap + clear + stroke preserves meta.coloringLayout when cut dims match and tail has no remap/set_coloring
    const trimmed = trimReplayAfterFullClear([stroke, remap, clearAll, afterStroke], {
      width: 1600,
      height: 1000,
      initialWidth: 1200,
      initialHeight: 1600,
      coloringSheetId: 'animals-puppy',
      coloringLayout: metaLayout,
      initialColoringSheetId: 'animals-puppy',
    });
    expect(trimmed.hadFullClear).toBe(true);
    expect(trimmed.meta.initialWidth).toBe(1600);
    expect(trimmed.meta.initialHeight).toBe(1000);
    expect(trimmed.meta.initialColoringLayout).toEqual(metaLayout);

    // hasReplayableCommandsAfterClear returns false when only non-visual metadata cmds follow a clear
    expect(
      hasReplayableCommandsAfterClear([
        stroke,
        clearAll,
        { kind: 'set_paper', id: 5, paperId: 'cold_press' },
        { kind: 'set_layer_style', id: 6, layerIndex: 0, opacity: 0.7 },
      ])
    ).toBe(false);
    expect(hasReplayableCommandsAfterClear([stroke, clearAll, afterStroke])).toBe(true);

    // hasSheetContent contract: storedCommandCount > 0 indicates content even on blank tile-restored sheets with 0 live history
    const blankStack = {
      hasVisualMarks: () => false,
      history: { getCursor: () => 0 },
    } as unknown as CanvasStack;
    const hasSheetContent = (storedCommandCount: number) =>
      hasUserSheetMarks(blankStack) || blankStack.history.getCursor() > 0 || storedCommandCount > 0;
    expect(hasSheetContent(0)).toBe(false);
    expect(hasSheetContent(3)).toBe(true);
  });

  it('resolves missing legacy activeLayerIndex to topmost visible populated layer during tile restore', async () => {
    expect(resolveDefaultActiveLayer([true, true, true], [true, true, false], 3)).toBe(1);
    expect(resolveDefaultActiveLayer([true, true, true], [true, false, true], 3)).toBe(2);
    expect(resolveDefaultActiveLayer([true, false, false], [true, true, false], 3)).toBe(0);
    expect(resolveDefaultActiveLayer([true, true], [false, false], 2)).toBe(1);

    const noop = () => undefined;
    const env = installReplayDomEnv();
    const layers = [
      document.createElement('canvas') as HTMLCanvasElement,
      document.createElement('canvas') as HTMLCanvasElement,
    ];
    for (const c of layers) {
      c.width = 256;
      c.height = 256;
    }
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
      env.restore();
    }
  });
});
