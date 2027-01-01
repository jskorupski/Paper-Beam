import { describe, expect, it } from 'vitest';
import { getColoringPageById } from '../../src/content/coloring';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import {
  computeDefaultColoringPlacement,
  formatColoringPlacementKey,
  sanitizeColoringPlacement,
} from '../../src/render/coloring-rasterizer';
import { hibernateStackL1Op, wakeStackL1Op } from '../../src/render/stack-rotation-ops';
import {
  computeCrc32Hex,
  parseAndValidateStudioBackup,
  serializeStudioBackup,
} from '../../src/storage/backup-codec';
import { createDefaultPreferences, sanitizePreferences } from '../../src/storage/prefs-store';
import { clearStaleActivePrefs } from '../../src/ui/notebook-helpers';

describe('Wave E — Viewport Sync, Boot, Memory Hibernation & Adaptive Coloring', () => {
  it('validates prefs-store lastActive dimensions across the full 576..2304 artboard envelope', () => {
    const okTall = sanitizePreferences({ lastActiveWidth: 960, lastActiveHeight: 1984 });
    expect([okTall.lastActiveWidth, okTall.lastActiveHeight]).toEqual([960, 1984]);

    const okWide = sanitizePreferences({ lastActiveWidth: 2304, lastActiveHeight: 816 });
    expect([okWide.lastActiveWidth, okWide.lastActiveHeight]).toEqual([2304, 816]);

    const tooSmall = sanitizePreferences({ lastActiveWidth: 400, lastActiveHeight: 800 });
    expect(tooSmall.lastActiveWidth).toBeUndefined();

    const tooHuge = sanitizePreferences({ lastActiveWidth: 2304, lastActiveHeight: 2304 });
    expect(tooHuge.lastActiveWidth).toBeUndefined();
  });

  it('rejects non-positive remap_artboard dimensions in backup-codec validation', () => {
    const prefs = createDefaultPreferences();
    const baseJson = serializeStudioBackup({
      preferences: prefs,
      artworks: [],
      replays: [],
      stickers: [],
      patterns: [],
    });
    const parsed = JSON.parse(baseJson) as {
      schemaVersion: number;
      exportedAt: number;
      crc32: string;
      preferences: typeof prefs;
      artworks: unknown[];
      replays: unknown[];
      stickers: unknown[];
      patterns: unknown[];
    };
    parsed.artworks = [
      {
        id: 'bad-remap',
        createdAt: 1,
        updatedAt: 1,
        width: 1200,
        height: 1600,
        layerCount: 1,
        paperId: 'warm_ivory',
        activeLayerIndex: 0,
        layers: [{ visible: true, opacity: 1, blendMode: 'normal' }],
        lineArtVisible: true,
        stickers: [],
        commandCursor: 1,
        replayVersion: 2,
        revision: 0,
        thumbnailRevision: 0,
        referencedAssetIds: [],
        thumbnailB64: '',
        compositeB64: '',
      },
    ];
    parsed.replays = [
      {
        artworkId: 'bad-remap',
        baseSeed: 1,
        commands: [
          {
            kind: 'remap_artboard',
            id: 1,
            width: 1200,
            height: 1600,
            sx: 0,
            sy: 0,
            sw: 0,
            sh: 100,
            dx: 0,
            dy: 0,
            drawW: 1200,
            drawH: 1600,
            scale: 0,
          },
        ],
      },
    ];
    const body = {
      schemaVersion: parsed.schemaVersion,
      exportedAt: parsed.exportedAt,
      preferences: parsed.preferences,
      artworks: parsed.artworks,
      replays: parsed.replays,
      stickers: parsed.stickers,
      patterns: parsed.patterns,
    };
    parsed.crc32 = computeCrc32Hex(JSON.stringify(body));
    const res = parseAndValidateStudioBackup(JSON.stringify(parsed));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.toLowerCase()).not.toContain('checksum');
    }
  });

  it('clears stale active artwork pointers safely on ITP wipe', () => {
    const prevWin = globalThis.window;
    const store = new Map<string, string>();
    globalThis.window = {
      matchMedia: () => ({ matches: false }),
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
    } as unknown as Window & typeof globalThis;
    try {
      const p = createDefaultPreferences();
      p.lastActiveArtworkId = 'gone-id';
      p.lastActiveWidth = 960;
      p.lastActiveHeight = 1984;
      p.lastActiveColoringSheetId = 'animals-puppy';
      clearStaleActivePrefs(p);
      expect(p.lastActiveArtworkId).toBeUndefined();
      expect(p.lastActiveWidth).toBeUndefined();
      expect(p.lastActiveHeight).toBeUndefined();
      expect(p.lastActiveColoringSheetId).toBeUndefined();
    } finally {
      globalThis.window = prevWin;
    }
  });

  it('differentiates adaptive vs legacy coloring placement keys and preserves legacy saved layouts', () => {
    const page = getColoringPageById('animals-puppy');
    expect(page).toBeDefined();
    if (!page) return;
    expect(typeof page.composeAdaptiveSvg).toBe('function');

    const adaptive = computeDefaultColoringPlacement(page, 960, 1984);
    expect(adaptive.framing).toBe('adaptive');
    expect([adaptive.drawW, adaptive.drawH, adaptive.sourceWidth, adaptive.sourceHeight]).toEqual([
      960, 1984, 960, 1984,
    ]);

    const legacy = sanitizeColoringPlacement(page, 1200, 1600, {
      orientation: 'portrait',
      dx: 0,
      dy: 0,
      drawW: 1200,
      drawH: 1600,
    });
    expect(legacy.framing).toBeUndefined();
    expect(formatColoringPlacementKey(adaptive)).not.toBe(formatColoringPlacementKey(legacy));
    expect(formatColoringPlacementKey(adaptive)).toContain(':adaptive:960x1984');
  });

  it('hibernates and wakes L1 layer surfaces cleanly using real CanvasSurfaceRegistry without losing pixel buffers', () => {
    const prevDoc = globalThis.document;
    const pixels = new Uint8ClampedArray(16 * 16 * 4);
    pixels[0] = 238;
    pixels[1] = 50;
    pixels[2] = 51;
    pixels[3] = 255;
    let restoredBytes: Uint8ClampedArray | null = null;
    globalThis.document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          clearRect: () => undefined,
          drawImage: () => undefined,
          createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          getImageData: () => ({ data: new Uint8ClampedArray(pixels) }),
          putImageData: (img: { data: Uint8ClampedArray }) => {
            restoredBytes = new Uint8ClampedArray(img.data);
          },
        }),
      }),
    } as unknown as Document;

    try {
      const registry = new CanvasSurfaceRegistry();
      const l0 = registry.allocateCanvas('l1-layer-0', 16, 16);
      const l1 = registry.allocateCanvas('l1-layer-1', 16, 16);
      const scratch = registry.allocateCanvas('l1-preview-scratch', 16, 16);
      expect(scratch.width).toBe(16);
      const bytesBefore = registry.getTotalBytes();
      expect(bytesBefore).toBe(16 * 16 * 4 * 3);

      const fakeState = {
        logicalWidth: 16,
        logicalHeight: 16,
        layers: [l0, l1],
        layerCtxs: [
          l0.getContext('2d') as CanvasRenderingContext2D,
          l1.getContext('2d') as CanvasRenderingContext2D,
        ],
        layerHasPixels: [true, false],
        registry,
      };
      let transientReleased = false;
      const hib = hibernateStackL1Op(fakeState as never, () => {
        transientReleased = true;
        registry.releaseCanvas('l1-preview-scratch');
      });
      expect(transientReleased).toBe(true);
      expect(registry.getTotalBytes()).toBe(0);
      expect(l0.width).toBe(0);
      expect(l1.width).toBe(0);
      expect(fakeState.layers).toHaveLength(0);
      expect(fakeState.layerCtxs).toHaveLength(0);
      expect(hib?.layersRle[0]).not.toBeNull();
      expect(hib?.layersRle[1]).toBeNull();

      wakeStackL1Op(hib, fakeState as never, (count) => {
        for (let i = 0; i < count; i++) {
          const c = registry.allocateCanvas(`l1-layer-${i}`, 16, 16);
          fakeState.layers.push(c);
          fakeState.layerCtxs.push(c.getContext('2d') as CanvasRenderingContext2D);
        }
      });
      expect(registry.getTotalBytes()).toBe(16 * 16 * 4 * 2);
      expect(fakeState.layers).toHaveLength(2);
      expect(restoredBytes?.[0]).toBe(238);
      expect(restoredBytes?.[3]).toBe(255);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('round-trips adaptive coloringLayout metadata losslessly through backup codec', () => {
    const prefs = createDefaultPreferences();
    const layout = {
      orientation: 'portrait' as const,
      dx: 0,
      dy: 0,
      drawW: 960,
      drawH: 2000,
      framing: 'adaptive' as const,
      sourceWidth: 960,
      sourceHeight: 2000,
    };
    const json = serializeStudioBackup({
      preferences: prefs,
      artworks: [
        {
          id: 'adaptive-art',
          createdAt: 1,
          updatedAt: 2,
          width: 960,
          height: 2000,
          layerCount: 1,
          paperId: 'warm_ivory',
          coloringSheetId: 'animals-puppy',
          coloringLayout: layout,
          initialColoringLayout: layout,
          referencedAssetIds: [],
          thumbnailBytes: new ArrayBuffer(0),
          compositeBytes: new ArrayBuffer(0),
        },
      ],
      replays: [],
      stickers: [],
      patterns: [],
    });
    const res = parseAndValidateStudioBackup(json);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.artworks[0]?.coloringLayout).toEqual(layout);
    expect(res.artworks[0]?.initialColoringLayout).toEqual(layout);
  });
});
