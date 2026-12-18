import { describe, expect, it } from 'vitest';
import { SCENE_STAMPS } from '../../src/content/scene-stamps';
import { getSwatchesForTier } from '../../src/core/color-palettes';
import { MAX_PAINT_LAYERS_BY_TIER } from '../../src/core/constants';
import { buildRegionIdMap } from '../../src/core/region-mask';
import { getShapesForTier, PLAY_SHAPES } from '../../src/core/shapes';
import type { SampledDab } from '../../src/core/spline';
import {
  MAX_SMUDGE_RADIUS_PX,
  renderAdvancedBrushDab,
  sampleCanvasHexColor,
} from '../../src/render/advanced-brushes';
import { computeSobelClosedEdgeMask, EDGE_GRADIENT_THRESHOLD } from '../../src/render/coloring-converter';
import {
  resolveActiveLayerForTier,
  resolveEffectiveLayerCountForTier,
} from '../../src/render/command-runner';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import {
  getPickerRememberedBrushes,
  isCompactTabletViewport,
  isPhoneViewport,
  isPortraitPhoneViewport,
} from '../../src/ui/desk-toolbar';
import { isShapeAllowedForTier } from '../../src/ui/shape-interaction';
import {
  clampBrushSizeForTier,
  clampTierDowngradePrefs,
  resolveToolAfterEyedropper,
  resolveToolForTier,
  resolveToolOnColorSelect,
} from '../../src/ui/studio-viewport-sync';
import { applyThemePreference, resolveTheme, resolveThemeChromeColor } from '../../src/ui/theme-controller';
import { getSafeDowngradedLayerIndex, TIER_HOLD_MS } from '../../src/ui/tier-controller';

function createMockCtx(pixelRgba: [number, number, number, number]): {
  ctx: CanvasRenderingContext2D;
  sampledWidths: number[];
} {
  const sampledWidths: number[] = [];
  const gradient = { addColorStop: () => undefined };
  const mockCtx = {
    canvas: { width: 400, height: 400 },
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    save: () => undefined,
    restore: () => undefined,
    translate: () => undefined,
    rotate: () => undefined,
    beginPath: () => undefined,
    arc: () => undefined,
    ellipse: () => undefined,
    moveTo: () => undefined,
    lineTo: () => undefined,
    fill: () => undefined,
    stroke: () => undefined,
    clip: () => undefined,
    fillRect: () => undefined,
    drawImage: (_src: unknown, _sx: number, _sy: number, sw?: number) => {
      if (typeof sw === 'number') sampledWidths.push(sw);
    },
    createPattern: () => null,
    createRadialGradient: () => gradient,
    getImageData: (_x: number, _y: number, w: number, h: number) => {
      sampledWidths.push(w);
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        data[i * 4] = pixelRgba[0];
        data[i * 4 + 1] = pixelRgba[1];
        data[i * 4 + 2] = pixelRgba[2];
        data[i * 4 + 3] = pixelRgba[3];
      }
      return { data, width: w, height: h };
    },
  };
  return { ctx: mockCtx as unknown as CanvasRenderingContext2D, sampledWidths };
}

describe('Studio Tiers, Swatch Palettes, Advanced Brushes & Drawing-to-Coloring', () => {
  it('computes non-destructive layer downgrade indices across Play, Create, and Studio', () => {
    expect(TIER_HOLD_MS).toBe(800);
    expect(MAX_PAINT_LAYERS_BY_TIER).toEqual({ play: 1, create: 2, studio: 3 });

    expect(getSafeDowngradedLayerIndex(3, [true, false, true], 'play')).toBe(2);
    expect(getSafeDowngradedLayerIndex(3, [true, true, false], 'play')).toBe(1);
    expect(getSafeDowngradedLayerIndex(3, [false, false, false], 'play')).toBe(0);
    expect(getSafeDowngradedLayerIndex(0, [], 'play')).toBe(0);

    expect(getSafeDowngradedLayerIndex(3, [true, true, true], 'create')).toBe(1);
    expect(getSafeDowngradedLayerIndex(3, [true, false, true], 'create')).toBe(0);
    expect(getSafeDowngradedLayerIndex(3, [true, true, true], 'studio')).toBe(2);
  });

  it('enforces exact swatch counts per tier with Paper White always present', () => {
    const playSwatches = getSwatchesForTier('play');
    const createSwatches = getSwatchesForTier('create');
    const studioSwatches = getSwatchesForTier('studio');

    expect(playSwatches).toHaveLength(11);
    expect(createSwatches).toHaveLength(19);
    expect(studioSwatches).toHaveLength(19);

    expect(playSwatches.some((s) => s.hex.toUpperCase() === '#FFFFFF')).toBe(true);
    expect(createSwatches.some((s) => s.hex.toUpperCase() === '#FFFFFF')).toBe(true);
    expect(studioSwatches.some((s) => s.hex.toUpperCase() === '#FFFFFF')).toBe(true);
  });

  it('clamps smudge radius to <= 48px and samples canvas hex colors accurately', () => {
    expect(MAX_SMUDGE_RADIUS_PX).toBeLessThanOrEqual(48);
    expect(MAX_SMUDGE_RADIUS_PX).toBe(48);

    const opaque = createMockCtx([238, 50, 51, 255]);
    expect(sampleCanvasHexColor(opaque.ctx, 10, 10, 400, 400)).toBe('#EE3233');
    expect(sampleCanvasHexColor(opaque.ctx, 10, 10, 0, 400)).toBeNull();

    const transparent = createMockCtx([238, 50, 51, 11]);
    expect(sampleCanvasHexColor(transparent.ctx, 10, 10, 400, 400)).toBeNull();

    const dab: SampledDab = {
      x: 120,
      y: 120,
      p: 0.7,
      t: 0.2,
      a: 0,
      arcDist: 20,
      velocityPxPerMs: 0.4,
    };

    for (const tool of ['chalk', 'spray', 'fineliner', 'pattern_brush'] as const) {
      renderAdvancedBrushDab(opaque.ctx, dab, {
        tool,
        color: '#275DAD',
        sizePx: 32,
        opacity: 0.85,
        strokeSeed: 1337,
        dabIndex: 2,
      });
    }

    // Even with an oversized 240px brush, smudge patch width never exceeds 2 * MAX_SMUDGE_RADIUS_PX (96px)
    const smudgeMock = createMockCtx([39, 93, 173, 255]);
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: () => ({
        width: 96,
        height: 96,
        getContext: () => ({
          save: () => undefined,
          restore: () => undefined,
          setTransform: () => undefined,
          clearRect: () => undefined,
          translate: () => undefined,
          rotate: () => undefined,
          beginPath: () => undefined,
          ellipse: () => undefined,
          fill: () => undefined,
          drawImage: () => undefined,
          createRadialGradient: () => ({ addColorStop: () => undefined }),
        }),
      }),
    } as unknown as Document;
    try {
      renderAdvancedBrushDab(smudgeMock.ctx, dab, {
        tool: 'smudge',
        color: '#275DAD',
        sizePx: 240,
        opacity: 0.8,
        strokeSeed: 1337,
        dabIndex: 3,
        prevX: 108,
        prevY: 112,
      });
    } finally {
      globalThis.document = prevDoc;
    }
    expect(smudgeMock.sampledWidths.length).toBe(1);
    expect(smudgeMock.sampledWidths[0]).toBeLessThanOrEqual(MAX_SMUDGE_RADIUS_PX * 2);
  });

  it('seals a 1px gap in a 64x64 square into a closed fillable interior coloring region', () => {
    expect(EDGE_GRADIENT_THRESHOLD).toBe(28);
    const width = 64;
    const height = 64;
    const rgba = new Uint8ClampedArray(width * height * 4);

    // Draw a black 1px hollow square (12..52) with a 1px gap at (32, 12)
    for (let x = 12; x <= 52; x++) {
      for (const y of [12, 52]) {
        if (y === 12 && x === 32) continue;
        const p = (y * width + x) * 4;
        rgba[p] = 20;
        rgba[p + 1] = 20;
        rgba[p + 2] = 20;
        rgba[p + 3] = 255;
      }
    }
    for (let y = 12; y <= 52; y++) {
      for (const x of [12, 52]) {
        const p = (y * width + x) * 4;
        rgba[p] = 20;
        rgba[p + 1] = 20;
        rgba[p + 2] = 20;
        rgba[p + 3] = 255;
      }
    }

    const mask = computeSobelClosedEdgeMask(rgba, width, height, EDGE_GRADIENT_THRESHOLD);
    expect(mask[12 * width + 32]).toBe(1);

    const inkRgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < mask.length; i++) {
      if (mask[i] === 1) {
        const p = i * 4;
        inkRgba[p] = 43;
        inkRgba[p + 1] = 36;
        inkRgba[p + 2] = 29;
        inkRgba[p + 3] = 255;
      }
    }

    const regionMap = buildRegionIdMap(inkRgba, width, height);
    const interiorId = regionMap.ids[32 * width + 32];
    const exteriorId = regionMap.ids[4 * width + 4];
    expect(interiorId).toBeGreaterThan(0);
    expect(exteriorId).toBeGreaterThan(0);
    expect(interiorId).not.toBe(exteriorId);
  });

  it('resolves system/light/dark theme preferences and chrome colors deterministically across contrast modes', () => {
    expect(resolveTheme('system', 'light')).toBe('light');
    expect(resolveTheme('system', 'dark')).toBe('dark');
    expect(resolveTheme('light', 'dark')).toBe('light');
    expect(resolveTheme('dark', 'light')).toBe('dark');

    expect(resolveThemeChromeColor('light', false)).toBe('#F4ECE0');
    expect(resolveThemeChromeColor('dark', false)).toBe('#3F3832');
    expect(resolveThemeChromeColor('light', true)).toBe('#EBE3D5');
    expect(resolveThemeChromeColor('dark', true)).toBe('#120E0B');

    const attrs = new Map<string, string>();
    const makeMeta = (key: string) => ({
      setAttribute: (_name: string, value: string) => {
        attrs.set(key, value);
      },
    });
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    globalThis.window = {
      matchMedia: () => ({ matches: true }),
    } as unknown as Window & typeof globalThis;
    globalThis.document = {
      documentElement: { dataset: {} },
      querySelector: (selector: string) => {
        if (selector === 'meta[name="color-scheme"]') return makeMeta('color-scheme');
        if (selector === 'meta[name="apple-mobile-web-app-status-bar-style"]')
          return makeMeta('apple-status');
        return null;
      },
      getElementById: (id: string) => {
        if (id === 'meta-theme-color') return makeMeta('theme-color');
        if (id === 'meta-theme-color-dark') return makeMeta('theme-color-dark');
        return null;
      },
    } as unknown as Document;

    try {
      const darkResolved = applyThemePreference('dark', false);
      expect(darkResolved).toBe('dark');
      expect(document.documentElement.dataset.theme).toBe('dark');
      expect(document.documentElement.dataset.contrast).toBe('normal');
      expect(attrs.get('theme-color')).toBe('#3F3832');
      expect(attrs.get('theme-color-dark')).toBe('#3F3832');
      expect(attrs.get('apple-status')).toBe('default');

      // Explicit Light override on dark OS updates dark media meta tag too so Safari stays in Light
      const lightResolved = applyThemePreference('light', false);
      expect(lightResolved).toBe('light');
      expect(attrs.get('theme-color')).toBe('#F4ECE0');
      expect(attrs.get('theme-color-dark')).toBe('#F4ECE0');
      expect(attrs.get('color-scheme')).toBe('light');

      // System + High Contrast sets dark media meta tag to #120E0B when OS prefers dark
      const sysHcResolved = applyThemePreference('system', true);
      expect(sysHcResolved).toBe('dark');
      expect(document.documentElement.dataset.contrast).toBe('high');
      expect(attrs.get('theme-color')).toBe('#120E0B');
      expect(attrs.get('theme-color-dark')).toBe('#120E0B');
      expect(attrs.get('color-scheme')).toBe('light dark');
      expect(attrs.get('apple-status')).toBe('default');
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });

  it('unlocks Chalk and Spray in Play while gating Pattern/Eyedropper to Create and Ink/Smudge to Studio', () => {
    for (const tool of [
      'crayon',
      'marker',
      'watercolor',
      'rainbow_glitter',
      'chalk',
      'spray',
      'bucket',
      'eraser',
    ] as const) {
      expect(resolveToolForTier('play', tool)).toBe(tool);
    }
    for (const tool of ['eyedropper', 'pattern_brush', 'fineliner', 'smudge'] as const) {
      expect(resolveToolForTier('play', tool)).toBe('crayon');
    }
    expect(resolveToolForTier('create', 'eyedropper')).toBe('eyedropper');
    expect(resolveToolForTier('create', 'pattern_brush')).toBe('pattern_brush');
    expect(resolveToolForTier('create', 'fineliner')).toBe('crayon');
    expect(resolveToolForTier('create', 'smudge')).toBe('crayon');
    expect(resolveToolForTier('studio', 'fineliner')).toBe('fineliner');
    expect(resolveToolForTier('studio', 'smudge')).toBe('smudge');
    expect(PLAY_SHAPES).toHaveLength(9);
    expect(getShapesForTier('play')).toHaveLength(9);
    expect(getShapesForTier('create')).toHaveLength(12);
    expect(getShapesForTier('studio')).toHaveLength(13);
  });

  it('matches CSS orientation parity for square 800x800, 700x700, 500x500, 640x480 landscape, and 900x800 narrow desktop', () => {
    const prevWin = globalThis.window;
    const setVp = (w: number, h: number) => {
      globalThis.window = { innerWidth: w, innerHeight: h } as unknown as Window & typeof globalThis;
    };
    try {
      // Square 761-920px (e.g. 800x800) & 700x700 match CSS (orientation: portrait) -> compact tablet
      setVp(800, 800);
      expect(isPhoneViewport()).toBe(false);
      expect(isCompactTabletViewport()).toBe(true);

      setVp(700, 700);
      expect(isPhoneViewport()).toBe(false);
      expect(isCompactTabletViewport()).toBe(true);

      // Square 500x500 matches portrait phone
      setVp(500, 500);
      expect(isPhoneViewport()).toBe(true);
      expect(isPortraitPhoneViewport()).toBe(true);

      // 640x480 (<= 699px landscape, h >= 451px) matches phone landscape (!isPortraitPhoneViewport)
      setVp(640, 480);
      expect(isPhoneViewport()).toBe(true);
      expect(isPortraitPhoneViewport()).toBe(false);
      expect(isCompactTabletViewport()).toBe(false);

      // 900x800 (narrow non-compact landscape, h > 760) stays wide non-compact tablet
      setVp(900, 800);
      expect(isPhoneViewport()).toBe(false);
      expect(isCompactTabletViewport()).toBe(false);
    } finally {
      globalThis.window = prevWin;
    }
  });

  it('clamps previousDrawingTool, brushSizePx, shapes/stamps, and Create layer bounds on tier downgrade', () => {
    const prefs = {
      ...createDefaultPreferences(),
      tier: 'studio' as const,
      activeTool: 'fineliner' as const,
      brushSizePx: 96,
    };
    const nextPrev = clampTierDowngradePrefs('play', prefs, 'pattern_brush');
    expect(prefs.tier).toBe('play');
    expect(prefs.activeTool).toBe('crayon');
    expect(prefs.brushSizePx).toBe(48);
    expect(nextPrev).toBe('crayon');
    expect(clampBrushSizeForTier('play', 72)).toBe(48);
    expect(clampBrushSizeForTier('create', 72)).toBe(72);

    const remembered = getPickerRememberedBrushes();
    expect(resolveToolForTier('play', remembered.compact)).toBe(remembered.compact);
    expect(resolveToolForTier('play', remembered.extra)).toBe(remembered.extra);

    expect(resolveToolAfterEyedropper('create', 'fineliner')).toBe('crayon');
    expect(resolveToolAfterEyedropper('create', 'pattern_brush')).toBe('pattern_brush');
    expect(resolveToolOnColorSelect('play', 'rainbow_glitter', 'rainbow', 'fineliner')).toBe('crayon');
    expect(resolveToolOnColorSelect('play', 'rainbow_glitter', 'rainbow', 'pattern_brush')).toBe('crayon');

    const rocket = SCENE_STAMPS[0];
    const studioOnlyStamp = SCENE_STAMPS[8];
    expect(isShapeAllowedForTier({ kind: 'polygon', label: 'Hexagon' }, 'studio')).toBe(true);
    expect(isShapeAllowedForTier({ kind: 'polygon', label: 'Hexagon' }, 'create')).toBe(false);
    expect(isShapeAllowedForTier({ kind: 'diamond', label: 'Diamond' }, 'play')).toBe(false);
    expect(
      isShapeAllowedForTier({ kind: 'circle', stampPath: rocket.pathData, label: rocket.label }, 'play')
    ).toBe(false);
    expect(
      isShapeAllowedForTier({ kind: 'circle', stampPath: rocket.pathData, label: rocket.label }, 'create')
    ).toBe(true);
    expect(
      isShapeAllowedForTier(
        { kind: 'circle', stampPath: studioOnlyStamp.pathData, label: studioOnlyStamp.label },
        'create'
      )
    ).toBe(false);
    expect(
      isShapeAllowedForTier(
        { kind: 'circle', stampPath: studioOnlyStamp.pathData, label: studioOnlyStamp.label },
        'studio'
      )
    ).toBe(true);

    // Downgrading Studio Layer 3 -> Create picks topmost visible layer inside Create's 2-layer cap when L3 is empty,
    // and preserves access to populated L3 when L3 already contains pixels (Bug A1).
    expect(resolveEffectiveLayerCountForTier('create', 2, [false, false])).toBe(2);
    expect(resolveEffectiveLayerCountForTier('create', 3, [true, true, false])).toBe(2);
    expect(resolveEffectiveLayerCountForTier('create', 3, [true, false, true])).toBe(3);
    expect(resolveActiveLayerForTier('create', 3, [true, false, true], 2)).toBe(0);
    expect(resolveActiveLayerForTier('create', 3, [true, true, true], 2)).toBe(1);
    expect(resolveActiveLayerForTier('create', 3, [true, false, true], 2, [true, false, true])).toBe(2);
    expect(resolveActiveLayerForTier('create', 3, [true, true, true], 2, [true, true, false])).toBe(1);
    expect(getSafeDowngradedLayerIndex(3, [true, true, true], 'create', [true, false, true])).toBe(2);
    expect(Math.min(3, MAX_PAINT_LAYERS_BY_TIER.create)).toBe(2);
  });
});
