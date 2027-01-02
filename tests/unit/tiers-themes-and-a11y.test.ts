import { describe, expect, it } from 'vitest';
import { SCENE_STAMPS } from '../../src/content/scene-stamps';
import { getSwatchesForTier } from '../../src/core/color-palettes';
import { CommandHistory } from '../../src/core/command-log';
import { MAX_PAINT_LAYERS_BY_TIER } from '../../src/core/constants';
import { buildRegionIdMap } from '../../src/core/region-mask';
import { getShapesForTier, PLAY_SHAPES } from '../../src/core/shapes';
import type { SampledDab } from '../../src/core/spline';
import { encodeTileRgbaSync } from '../../src/core/tile-codec';
import {
  MAX_SMUDGE_RADIUS_PX,
  renderAdvancedBrushDab,
  sampleCanvasHexColor,
} from '../../src/render/advanced-brushes';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { computeSobelClosedEdgeMask, EDGE_GRADIENT_THRESHOLD } from '../../src/render/coloring-converter';
import {
  resolveActiveLayerForTier,
  resolveEffectiveLayerCountForTier,
} from '../../src/render/command-runner';
import { performStackSetLayerStyle, type StackInternalState } from '../../src/render/stack-host-builders';
import { restoreStackFromTileBundleOp } from '../../src/render/stack-tile-ops';
import { createDefaultPreferences, sanitizePreferences } from '../../src/storage/prefs-store';
import {
  getPickerRememberedBrushes,
  isCompactTabletViewport,
  isPhoneViewport,
  isPortraitPhoneViewport,
  syncToolButtonsUi,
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
  counts: {
    save: number;
    restore: number;
    fill: number;
    stroke: number;
    arc: number;
    ellipse: number;
    radialGrad: number;
    lineTo: number;
  };
} {
  const sampledWidths: number[] = [];
  const counts = { save: 0, restore: 0, fill: 0, stroke: 0, arc: 0, ellipse: 0, radialGrad: 0, lineTo: 0 };
  const gradient = { addColorStop: () => undefined };
  const mockCtx = {
    canvas: { width: 400, height: 400 },
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    save: () => {
      counts.save += 1;
    },
    restore: () => {
      counts.restore += 1;
    },
    translate: () => undefined,
    rotate: () => undefined,
    beginPath: () => undefined,
    arc: () => {
      counts.arc += 1;
    },
    ellipse: () => {
      counts.ellipse += 1;
    },
    moveTo: () => undefined,
    lineTo: () => {
      counts.lineTo += 1;
    },
    fill: () => {
      counts.fill += 1;
    },
    stroke: () => {
      counts.stroke += 1;
    },
    clip: () => undefined,
    fillRect: () => undefined,
    drawImage: (_src: unknown, _sx: number, _sy: number, sw?: number) => {
      if (typeof sw === 'number') sampledWidths.push(sw);
    },
    createPattern: () => null,
    createRadialGradient: () => {
      counts.radialGrad += 1;
      return gradient;
    },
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
  return { ctx: mockCtx as unknown as CanvasRenderingContext2D, sampledWidths, counts };
}

describe('Studio Tiers, Swatch Palettes, Advanced Brushes & Drawing-to-Coloring', () => {
  it('computes non-destructive layer downgrade indices across Play, Create, and Studio', () => {
    expect(TIER_HOLD_MS).toBe(800);
    expect(MAX_PAINT_LAYERS_BY_TIER).toEqual({ play: 1, create: 2, studio: 3 });

    expect(getSafeDowngradedLayerIndex(3, [true, false, true], 'play', [true, false, true])).toBe(2);
    expect(getSafeDowngradedLayerIndex(3, [true, true, false], 'play', [true, true, false])).toBe(1);
    expect(getSafeDowngradedLayerIndex(3, [true, true, false], 'play', [true, false, false])).toBe(0);
    expect(getSafeDowngradedLayerIndex(3, [true, false, true], 'play')).toBe(0);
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

    const runAdv = (
      tool: 'chalk' | 'spray' | 'fineliner' | 'pattern_brush',
      extra: { prevX?: number; prevY?: number } = {}
    ) => {
      const m = createMockCtx([39, 93, 173, 255]);
      renderAdvancedBrushDab(m.ctx, dab, {
        tool,
        color: '#275DAD',
        sizePx: 32,
        opacity: 0.85,
        strokeSeed: 1337,
        dabIndex: 2,
        ...extra,
      });
      expect(m.counts.save).toBe(m.counts.restore);
      return m;
    };
    const chalk = runAdv('chalk');
    expect(chalk.counts.ellipse).toBeGreaterThanOrEqual(1);
    expect(chalk.counts.arc).toBeGreaterThanOrEqual(8);
    expect(chalk.counts.fill).toBeGreaterThanOrEqual(2);

    const spray = runAdv('spray');
    expect(spray.counts).toMatchObject({ radialGrad: 1, arc: 1, fill: 1 });

    const finelinerDot = runAdv('fineliner');
    expect(finelinerDot.counts).toMatchObject({ arc: 1, fill: 1, stroke: 0 });

    const finelinerSeg = runAdv('fineliner', { prevX: 112, prevY: 116 });
    expect(finelinerSeg.counts).toMatchObject({ lineTo: 1, stroke: 1 });
    expect(finelinerSeg.ctx.lineCap).toBe('round');
    expect(finelinerSeg.ctx.lineWidth).toBeGreaterThan(2);

    const pattern = runAdv('pattern_brush');
    expect(pattern.counts).toMatchObject({ arc: 1, fill: 1 });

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
    let prefersDark = true;
    const mqlTarget = new EventTarget();
    Object.defineProperty(mqlTarget, 'matches', { configurable: true, get: () => prefersDark });
    const winTarget = new EventTarget();
    Object.defineProperty(winTarget, 'matchMedia', { configurable: true, value: () => mqlTarget });
    globalThis.window = winTarget as unknown as Window & typeof globalThis;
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

      // System on a light OS resolves to light while preserving dark media meta tag
      prefersDark = false;
      expect(applyThemePreference('system', false)).toBe('light');
      expect(attrs.get('theme-color')).toBe('#F4ECE0');
      expect(attrs.get('theme-color-dark')).toBe('#3F3832');
      expect(applyThemePreference('system', true)).toBe('light');
      expect(attrs.get('theme-color')).toBe('#EBE3D5');
      expect(attrs.get('theme-color-dark')).toBe('#120E0B');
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

      // Unified Slim Landscape Dock covers 700-1440px x 451-1050px landscape
      for (const [w, h] of [
        [900, 800],
        [1194, 834],
        [1280, 800],
      ] as const) {
        setVp(w, h);
        expect(isPhoneViewport()).toBe(false);
        expect(isCompactTabletViewport()).toBe(true);
      }

      // Large desktop & large portrait tablets keep the wide 2-col workstation rail
      for (const [w, h] of [
        [1920, 1080],
        [1024, 1366],
      ] as const) {
        setVp(w, h);
        expect(isPhoneViewport()).toBe(false);
        expect(isCompactTabletViewport()).toBe(false);
      }
    } finally {
      globalThis.window = prevWin;
    }
  });

  it('clamps previousDrawingTool, brushSizePx, shapes/stamps, and Create layer bounds on tier downgrade', () => {
    // Prime remembered picker brushes to Studio/Create-only tools before downgrading to Play
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    globalThis.window = { innerWidth: 800, innerHeight: 800 } as unknown as Window & typeof globalThis;
    globalThis.document = {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as Document;
    try {
      syncToolButtonsUi('fineliner');
      expect(getPickerRememberedBrushes()).toEqual({ compact: 'fineliner', extra: 'fineliner' });
    } finally {
      globalThis.window = prevWin;
      globalThis.document = prevDoc;
    }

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

    expect(getPickerRememberedBrushes()).toEqual({ compact: 'crayon', extra: 'chalk' });

    // sanitizePreferences() clamps persisted activeTool & brushSizePx against tier on cold boot
    const sanPlay = sanitizePreferences({ tier: 'play', activeTool: 'pattern_brush', brushSizePx: 96 });
    expect(sanPlay.activeTool).toBe('crayon');
    expect(sanPlay.brushSizePx).toBe(48);
    const sanCreate = sanitizePreferences({ tier: 'create', activeTool: 'smudge', brushSizePx: 96 });
    expect(sanCreate.activeTool).toBe('crayon');
    expect(sanCreate.brushSizePx).toBe(72);
    const sanCreateOk = sanitizePreferences({ tier: 'create', activeTool: 'pattern_brush', brushSizePx: 72 });
    expect(sanCreateOk.activeTool).toBe('pattern_brush');
    expect(sanCreateOk.brushSizePx).toBe(72);
    const sanStudio = sanitizePreferences({ tier: 'studio', activeTool: 'fineliner', brushSizePx: 96 });
    expect(sanStudio.activeTool).toBe('fineliner');
    expect(sanStudio.brushSizePx).toBe(96);

    expect(resolveToolAfterEyedropper('create', 'fineliner')).toBe('crayon');
    expect(resolveToolAfterEyedropper('create', 'pattern_brush')).toBe('pattern_brush');
    expect(resolveToolOnColorSelect('play', 'rainbow_glitter', 'rainbow', 'fineliner')).toBe('crayon');
    expect(resolveToolOnColorSelect('play', 'rainbow_glitter', 'rainbow', 'pattern_brush')).toBe('crayon');
    expect(resolveToolOnColorSelect('create', 'pattern_brush', 'rainbow', 'marker')).toBe('marker');
    expect(resolveToolOnColorSelect('studio', 'pattern_brush', 'glitter', 'fineliner')).toBe('fineliner');
    expect(resolveToolOnColorSelect('create', 'pattern_brush', 'rainbow', 'pattern_brush')).toBe('crayon');
    expect(resolveToolOnColorSelect('create', 'bucket', 'rainbow', 'marker')).toBe('bucket');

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

    // Wave 6b: Play binds to topmost visible populated layer (stays on L1 when L2 is empty, keeps populated L3)
    expect(resolveActiveLayerForTier('play', 2, [true, true], 1, [true, false])).toBe(0);
    expect(resolveActiveLayerForTier('play', 3, [true, true, true], 0, [true, false, true])).toBe(2);
    expect(resolveActiveLayerForTier('play', 2, [true, true], 1, [false, false])).toBe(0);

    // Create/Studio never park on a hidden layer when another exposed layer is visible
    expect(resolveActiveLayerForTier('create', 3, [true, false, true], 1, [true, true, false])).toBe(0);
    expect(resolveActiveLayerForTier('studio', 3, [true, true, false], 2, [true, true, true])).toBe(1);
    expect(resolveActiveLayerForTier('create', 2, [false, false], 1, [true, false])).toBe(1);
  });

  it('shifts activeLayerIndex on hiding active layer and opens bundles on topmost visible populated layer', async () => {
    const history = new CommandHistory();
    const state = {
      currentTier: 'studio',
      layers: [{}, {}, {}],
      layerVisible: [true, true, true],
      layerOpacity: [1, 1, 1],
      layerBlendMode: ['normal', 'normal', 'normal'],
      layerHasPixels: [true, true, false],
      activeLayerIndex: 1,
      history,
    } as unknown as StackInternalState;

    let undoRecorded = false;
    performStackSetLayerStyle(
      state,
      1,
      { visible: false },
      true,
      () => {
        undoRecorded = true;
      },
      () => ({
        paperId: 'warm_ivory',
        coloringPageId: null,
        coloringPlacement: null,
        lineArtVisible: true,
        activeLayerIndex: state.activeLayerIndex,
        layers: [],
        stickers: [],
      }),
      () => undefined,
      (idx) => {
        state.activeLayerIndex = idx;
      }
    );
    expect(undoRecorded).toBe(true);
    expect(state.layerVisible[1]).toBe(false);
    expect(state.activeLayerIndex).toBe(0);

    // Hiding the last visible layer keeps activeLayerIndex unchanged
    performStackSetLayerStyle(
      state,
      0,
      { visible: false },
      true,
      () => undefined,
      () => ({
        paperId: 'warm_ivory',
        coloringPageId: null,
        coloringPlacement: null,
        lineArtVisible: true,
        activeLayerIndex: state.activeLayerIndex,
        layers: [],
        stickers: [],
      }),
      () => undefined,
      (idx) => {
        state.activeLayerIndex = idx;
      }
    );
    // Layer 2 (idx 2) is still visible in Studio, so active shifts to 2; hiding 2 keeps 2
    expect(state.activeLayerIndex).toBe(2);
    performStackSetLayerStyle(
      state,
      2,
      { visible: false },
      true,
      () => undefined,
      () => ({
        paperId: 'warm_ivory',
        coloringPageId: null,
        coloringPlacement: null,
        lineArtVisible: true,
        activeLayerIndex: state.activeLayerIndex,
        layers: [],
        stickers: [],
      }),
      () => undefined,
      (idx) => {
        state.activeLayerIndex = idx;
      }
    );
    expect(state.activeLayerIndex).toBe(2);

    // Opening a tile bundle saved with activeLayerIndex=0 behind painted L2/L3 lands on topmost visible painted layer
    const mkCanvas = () => {
      const c = {
        width: 256,
        height: 256,
        getContext: () => ({
          canvas: c,
          clearRect: () => undefined,
          save: () => undefined,
          restore: () => undefined,
          setTransform: () => undefined,
          drawImage: () => undefined,
          getImageData: () => ({ data: new Uint8ClampedArray(256 * 256 * 4) }),
          putImageData: () => undefined,
          createImageData: (iw: number, ih: number) => ({ data: new Uint8ClampedArray(iw * ih * 4) }),
        }),
      } as unknown as HTMLCanvasElement;
      return c;
    };
    const origDoc = globalThis.document;
    globalThis.document = { createElement: mkCanvas } as unknown as Document;
    const tileBytes = encodeTileRgbaSync(new Uint32Array(256 * 256).fill(0xff00ff00)).slice().buffer;
    const noop = () => undefined;
    try {
      const layers = [mkCanvas(), mkCanvas(), mkCanvas()];
      let restoredIdx = -1;
      await restoreStackFromTileBundleOp({
        meta: {
          id: 'art-multi-under',
          createdAt: 1,
          updatedAt: 2,
          width: 256,
          height: 256,
          layerCount: 3,
          activeLayerIndex: 0,
          paperId: 'warm_ivory',
          referencedAssetIds: [],
          thumbnailBytes: new ArrayBuffer(0),
          compositeBytes: new ArrayBuffer(0),
        },
        tiles: [
          {
            artworkId: 'art-multi-under',
            layer: 0,
            tx: 0,
            ty: 0,
            w: 256,
            h: 256,
            codec: 1,
            bytes: tileBytes,
          },
          {
            artworkId: 'art-multi-under',
            layer: 2,
            tx: 0,
            ty: 0,
            w: 256,
            h: 256,
            codec: 1,
            bytes: tileBytes,
          },
        ],
        tier: 'studio',
        layers,
        layerCtxs: layers.map((l) => l.getContext('2d') as CanvasRenderingContext2D),
        layerVisible: [true, true, true],
        layerOpacity: [1, 1, 1],
        layerBlendMode: ['normal', 'normal', 'normal'],
        layerHasPixels: [false, false, false],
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
          restoredIdx = idx;
        },
      });
      expect(restoredIdx).toBe(2);

      // Single-layer Studio sheet (only L1 painted) restores to 0
      restoredIdx = -1;
      await restoreStackFromTileBundleOp({
        meta: {
          id: 'art-single-studio',
          createdAt: 1,
          updatedAt: 2,
          width: 256,
          height: 256,
          layerCount: 3,
          activeLayerIndex: 2,
          paperId: 'warm_ivory',
          referencedAssetIds: [],
          thumbnailBytes: new ArrayBuffer(0),
          compositeBytes: new ArrayBuffer(0),
        },
        tiles: [
          {
            artworkId: 'art-single-studio',
            layer: 0,
            tx: 0,
            ty: 0,
            w: 256,
            h: 256,
            codec: 1,
            bytes: tileBytes,
          },
        ],
        tier: 'studio',
        layers,
        layerCtxs: layers.map((l) => l.getContext('2d') as CanvasRenderingContext2D),
        layerVisible: [true, true, true],
        layerOpacity: [1, 1, 1],
        layerBlendMode: ['normal', 'normal', 'normal'],
        layerHasPixels: [false, false, false],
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
          restoredIdx = idx;
        },
      });
      expect(restoredIdx).toBe(0);
    } finally {
      globalThis.document = origDoc;
    }
  });
});
