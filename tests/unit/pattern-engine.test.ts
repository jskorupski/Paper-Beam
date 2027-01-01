import { describe, expect, it } from 'vitest';
import { getStarterPatternById, STARTER_PATTERNS } from '../../src/content/starter-patterns';
import { FREEHAND_GAP_CLOSE_ALPHA, WET_TILE_SIZE } from '../../src/core/constants';
import {
  getPatternTilingsForTier,
  getWrappedStampPositions,
  MAX_PATTERN_DAB_RADIUS_PX,
  PATTERN_TILE_SIZE,
  PATTERN_TILING_BY_TIER,
} from '../../src/core/pattern-math';
import { buildRegionIdMap } from '../../src/core/region-mask';
import type { PatternTilingMode, StarterPatternMotif } from '../../src/core/types';
import type { CanvasStack } from '../../src/render/canvas-stack';
import {
  applyPatternBucketFill,
  fillColoringRegionWithPatternRgba,
  fillFreehandRegionWithPatternRgba,
} from '../../src/render/pattern-bucket-fill';
import {
  compositePatternWetTile,
  disposePatternWetCaches,
  renderPatternBrushDab,
} from '../../src/render/pattern-wet-compositor';
import type { StudioDatabase } from '../../src/storage/studio-db';
import { ArtworkSessionManager } from '../../src/ui/artwork-session';
import {
  shouldHighlightSolidSwatch,
  syncDeskPopoverTriggers,
  syncToolButtonsUi,
} from '../../src/ui/desk-toolbar';
import {
  buildPatternPickerItemIds,
  DEFAULT_PATTERN_SWATCH_ID,
  PATTERN_ADD_ITEM_ID,
  PATTERN_SOLID_ITEM_ID,
  resolveBrushPatternPickerVisibility,
  resolvePatternPickerPage,
  resolvePatternPickerPageSize,
  resolvePatternPreviewSpec,
  resolveToolPatternBadgeId,
} from '../../src/ui/pattern-picker-popover';
import { shouldClearActivePatternOnToolChange } from '../../src/ui/studio-app-bindings';
import { resolveToolAfterPatternCommit } from '../../src/ui/studio-modals';
import { installSpyCanvasDoc } from './canvas-test-helpers';

const VALID_TILINGS = new Set<PatternTilingMode>(['grid', 'brick', 'half_drop', 'kaleidoscope']);
const VALID_MOTIFS = new Set<StarterPatternMotif>([
  'polka',
  'stars',
  'hearts',
  'stripes',
  'waves',
  'checkers',
  'diamonds',
  'confetti',
  'florals',
  'fish',
  'planets',
  'leaves',
]);

describe('Starter Patterns & Tier Gating', () => {
  it('exposes 12 distinct seamless starter patterns with unique IDs and valid motifs/tilings', () => {
    expect(STARTER_PATTERNS).toHaveLength(12);
    const expectedIds = [
      'pat-polka',
      'pat-stars',
      'pat-hearts',
      'pat-stripes',
      'pat-waves',
      'pat-checkers',
      'pat-diamonds',
      'pat-confetti',
      'pat-florals',
      'pat-fish',
      'pat-planets',
      'pat-leaves',
    ];
    expect(STARTER_PATTERNS.map((p) => p.id)).toEqual(expectedIds);

    const seenIds = new Set<string>();
    const seenMotifs = new Set<StarterPatternMotif>();
    for (const pat of STARTER_PATTERNS) {
      expect(seenIds.has(pat.id)).toBe(false);
      seenIds.add(pat.id);
      expect(VALID_TILINGS.has(pat.tiling)).toBe(true);
      expect(VALID_MOTIFS.has(pat.motif)).toBe(true);
      seenMotifs.add(pat.motif);
      expect(pat.bgHex).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(pat.accentHex).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(pat.label.trim().length).toBeGreaterThan(2);
      expect(getStarterPatternById(pat.id)).toEqual(pat);
    }
    expect(seenMotifs.size).toBe(12);
    expect(getStarterPatternById('pat-unknown')).toBeUndefined();
  });

  it('enforces exact Studio Tier gating for Pattern Tiling modes', () => {
    expect(PATTERN_TILING_BY_TIER.play).toEqual([]);
    expect(getPatternTilingsForTier('play')).toEqual([]);

    const createModes = getPatternTilingsForTier('create');
    expect(createModes).toEqual(['grid', 'brick', 'kaleidoscope']);
    expect(createModes).not.toContain('half_drop');

    const studioModes = getPatternTilingsForTier('studio');
    expect(studioModes).toEqual(['grid', 'brick', 'half_drop', 'kaleidoscope']);
    expect(studioModes).toContain('half_drop');
  });
});

describe('Seamless Pattern Modulo Wrapping & Tiling Math', () => {
  it('wraps boundary stamps in grid mode across left/right/top/bottom seams', () => {
    expect(PATTERN_TILE_SIZE).toBe(256);
    expect(MAX_PATTERN_DAB_RADIUS_PX).toBe(102);

    const center = getWrappedStampPositions(128, 128, 14, 'grid');
    expect(center).toEqual([{ x: 128, y: 128, copyIndex: 0 }]);

    const leftEdge = getWrappedStampPositions(4, 128, 12, 'grid');
    expect(leftEdge.map((p) => ({ x: p.x, y: p.y }))).toEqual([
      { x: 4, y: 128 },
      { x: 260, y: 128 },
    ]);

    const bottomEdge = getWrappedStampPositions(128, 252, 12, 'grid');
    expect(bottomEdge.map((p) => ({ x: p.x, y: p.y }))).toEqual([
      { x: 128, y: 252 },
      { x: 128, y: -4 },
    ]);

    const corner = getWrappedStampPositions(4, 4, 12, 'grid');
    expect(corner).toHaveLength(4);
    expect(corner.map((p) => [p.x, p.y])).toEqual([
      [4, 4],
      [260, 4],
      [4, 260],
      [260, 260],
    ]);
  });

  it('staggers X by ±128 on dy = ±256 in brick mode', () => {
    const topLeft = getWrappedStampPositions(40, 4, 12, 'brick');
    expect(topLeft.map((p) => [p.x, p.y])).toContainEqual([40, 4]);
    expect(topLeft.map((p) => [p.x, p.y])).toContainEqual([168, 260]);

    const bottomRight = getWrappedStampPositions(200, 252, 12, 'brick');
    expect(bottomRight.map((p) => [p.x, p.y])).toContainEqual([200, 252]);
    expect(bottomRight.map((p) => [p.x, p.y])).toContainEqual([72, -4]);
  });

  it('staggers Y by ±128 on dx = ±256 in half_drop mode', () => {
    const leftTop = getWrappedStampPositions(4, 40, 12, 'half_drop');
    expect(leftTop.map((p) => [p.x, p.y])).toContainEqual([4, 40]);
    expect(leftTop.map((p) => [p.x, p.y])).toContainEqual([260, 168]);

    const rightBottom = getWrappedStampPositions(252, 200, 12, 'half_drop');
    expect(rightBottom.map((p) => [p.x, p.y])).toContainEqual([252, 200]);
    expect(rightBottom.map((p) => [p.x, p.y])).toContainEqual([-4, 72]);
  });

  it('reflects all 4 mirror quadrants and wraps edges in kaleidoscope mode', () => {
    const interior = getWrappedStampPositions(40, 60, 12, 'kaleidoscope');
    expect(interior.map((p) => [p.x, p.y])).toEqual([
      [40, 60],
      [216, 60],
      [40, 196],
      [216, 196],
    ]);

    const edge = getWrappedStampPositions(4, 40, 12, 'kaleidoscope');
    const coords = edge.map((p) => [p.x, p.y]);
    expect(coords).toContainEqual([4, 40]);
    expect(coords).toContainEqual([252, 40]);
    expect(coords).toContainEqual([4, 216]);
    expect(coords).toContainEqual([252, 216]);
    expect(coords).toContainEqual([260, 40]);
    expect(coords).toContainEqual([-4, 40]);
  });

  it('clamps oversized dab radii to MAX_PATTERN_DAB_RADIUS_PX and rejects NaN inputs cleanly', () => {
    const huge = getWrappedStampPositions(128, 128, 999, 'grid');
    // At center 128 with margin clamped to 102, 128 + 256 = 384 > 256 + 102 = 358, so no duplicate wrap
    expect(huge).toHaveLength(1);

    for (const mode of ['grid', 'brick', 'half_drop', 'kaleidoscope'] as const) {
      const pts = getWrappedStampPositions(12, 240, 40, mode);
      expect(pts.length).toBeGreaterThan(0);
      for (const p of pts) {
        expect(Number.isFinite(p.x)).toBe(true);
        expect(Number.isFinite(p.y)).toBe(true);
        expect(p.x).toBeGreaterThanOrEqual(-MAX_PATTERN_DAB_RADIUS_PX);
        expect(p.x).toBeLessThanOrEqual(PATTERN_TILE_SIZE + MAX_PATTERN_DAB_RADIUS_PX);
        expect(p.y).toBeGreaterThanOrEqual(-MAX_PATTERN_DAB_RADIUS_PX);
        expect(p.y).toBeLessThanOrEqual(PATTERN_TILE_SIZE + MAX_PATTERN_DAB_RADIUS_PX);
      }
    }

    expect(getWrappedStampPositions(Number.NaN, 10, 12, 'grid')).toEqual([]);
    expect(getWrappedStampPositions(10, Number.POSITIVE_INFINITY, 12, 'brick')).toEqual([]);
    expect(getWrappedStampPositions(10, 10, 12, 'grid', 0)).toEqual([]);
  });
});

describe('Pattern Bucket Fill (Coloring Wall Dilation & Freehand Flood Fill)', () => {
  it('fills coloring region with 2px wall dilation and 0% bleed into neighbor regions', () => {
    const w = 32;
    const h = 32;
    const lineArt = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x < 2 || x >= w - 2 || y < 2 || y >= h - 2 || (x >= 14 && x < 18)) {
          const p = (y * w + x) * 4;
          lineArt[p] = 43;
          lineArt[p + 1] = 36;
          lineArt[p + 2] = 29;
          lineArt[p + 3] = 255;
        }
      }
    }
    const map = buildRegionIdMap(lineArt, w, h);
    expect(map.regions).toHaveLength(2);

    const patW = 4;
    const patH = 4;
    const pat = new Uint8ClampedArray(patW * patH * 4);
    for (let y = 0; y < patH; y++) {
      for (let x = 0; x < patW; x++) {
        const p = (y * patW + x) * 4;
        pat[p] = (x + y) % 2 === 0 ? 238 : 0;
        pat[p + 1] = (x + y) % 2 === 0 ? 50 : 174;
        pat[p + 2] = (x + y) % 2 === 0 ? 51 : 239;
        pat[p + 3] = 255;
      }
    }

    const paint = new Uint8ClampedArray(w * h * 4);
    const leftId = map.ids[10 * w + 8];
    const rightId = map.ids[10 * w + 24];
    expect(leftId).toBeGreaterThan(0);
    expect(rightId).toBeGreaterThan(0);
    expect(leftId).not.toBe(rightId);

    const changed = fillColoringRegionWithPatternRgba(paint, map, leftId, pat, patW, patH);
    expect(changed).toBe(true);
    // Left region filled with checkerboard pattern
    expect(paint[(10 * w + 8) * 4 + 3]).toBe(255);
    expect(paint[(10 * w + 9) * 4]).not.toBe(paint[(10 * w + 8) * 4]);
    // 2px wall-only dilation enters x=14..15 inside barrier, stops before right region x>=18
    expect(paint[(10 * w + 15) * 4 + 3]).toBe(255);
    expect(paint[(10 * w + 18) * 4 + 3]).toBe(0);
    expect(paint[(10 * w + 24) * 4 + 3]).toBe(0);

    // Freehand pattern fill stops cleanly at dark ink barrier
    const freehand = new Uint8ClampedArray(lineArt);
    const fhChanged = fillFreehandRegionWithPatternRgba(freehand, w, h, 8, 10, pat, patW, patH);
    expect(fhChanged).toBe(true);
    expect(freehand[(10 * w + 8) * 4 + 3]).toBe(255);
    expect(freehand[(10 * w + 24) * 4 + 3]).toBe(0);
  });
});

describe('Tool-Owned Inline Pattern Picker & Live Badge Logic', () => {
  it('defaults preview to pat-polka, resolves starter & custom patterns, and falls back safely', () => {
    expect(DEFAULT_PATTERN_SWATCH_ID).toBe('pat-polka');

    const customPat = {
      id: 'pat-custom-123',
      createdAt: 1000,
      trayVisible: true,
      width: 256,
      height: 256,
      tiling: 'brick' as const,
      rgbaBytes: new ArrayBuffer(16),
    };

    const starterRes = resolvePatternPreviewSpec('pat-stars', [customPat]);
    expect(starterRes.id).toBe('pat-stars');
    expect(starterRes.label).toBe('Twinkle Stars');
    expect(starterRes.starter?.id).toBe('pat-stars');

    const customRes = resolvePatternPreviewSpec('pat-custom-123', [customPat]);
    expect(customRes.id).toBe('pat-custom-123');
    expect(customRes.label).toBe('My Pattern');
    expect(customRes.custom).toBe(customPat);

    const fallbackRes = resolvePatternPreviewSpec('pat-missing-id', [customPat]);
    expect(fallbackRes.id).toBe('pat-polka');
    expect(fallbackRes.label).toBe('Polka Dots');
  });

  it('preserves pattern_brush and defaults all other tools to bucket on quick pattern selection', () => {
    expect(resolveToolAfterPatternCommit('pattern_brush')).toBe('pattern_brush');
    expect(resolveToolAfterPatternCommit('crayon')).toBe('bucket');
    expect(resolveToolAfterPatternCommit('marker')).toBe('bucket');
    expect(resolveToolAfterPatternCommit('eraser')).toBe('bucket');
    expect(resolveToolAfterPatternCommit('bucket')).toBe('bucket');
  });

  it('shows inline #brush-pattern-picker strictly for Pattern & Fill in Create/Studio', () => {
    expect(resolveBrushPatternPickerVisibility('play', 'bucket')).toBe(false);
    expect(resolveBrushPatternPickerVisibility('play', 'pattern_brush')).toBe(false);
    expect(resolveBrushPatternPickerVisibility('play', 'crayon')).toBe(false);
    expect(resolveBrushPatternPickerVisibility('create', 'pattern_brush')).toBe(true);
    expect(resolveBrushPatternPickerVisibility('create', 'bucket')).toBe(true);
    expect(resolveBrushPatternPickerVisibility('create', 'crayon')).toBe(false);
    expect(resolveBrushPatternPickerVisibility('studio', 'pattern_brush')).toBe(true);
    expect(resolveBrushPatternPickerVisibility('studio', 'bucket')).toBe(true);
    expect(resolveBrushPatternPickerVisibility('studio', 'fineliner')).toBe(false);
  });

  it('resolves live .tool-pattern-badge IDs for Pattern, armed Fill, and #btn-active-brush', () => {
    expect(
      resolveToolPatternBadgeId({
        tier: 'play',
        target: 'pattern_brush',
        activeTool: 'crayon',
        activePatternId: 'pat-stars',
        lastUsedPatternId: 'pat-polka',
      })
    ).toBeNull();

    // Pattern button always displays activePatternId ?? lastUsedPatternId in Create/Studio
    expect(
      resolveToolPatternBadgeId({
        tier: 'create',
        target: 'pattern_brush',
        activeTool: 'crayon',
        activePatternId: null,
        lastUsedPatternId: 'pat-polka',
      })
    ).toBe('pat-polka');

    // Fill button only displays badge when Fill itself is actively armed with a pattern
    expect(
      resolveToolPatternBadgeId({
        tier: 'create',
        target: 'bucket',
        activeTool: 'bucket',
        activePatternId: null,
        lastUsedPatternId: 'pat-stars',
      })
    ).toBeNull();
    expect(
      resolveToolPatternBadgeId({
        tier: 'create',
        target: 'bucket',
        activeTool: 'pattern_brush',
        activePatternId: 'pat-stars',
        lastUsedPatternId: 'pat-stars',
      })
    ).toBeNull();
    expect(
      resolveToolPatternBadgeId({
        tier: 'studio',
        target: 'bucket',
        activeTool: 'bucket',
        activePatternId: 'pat-stars',
        lastUsedPatternId: 'pat-polka',
      })
    ).toBe('pat-stars');

    // #btn-active-brush mirrors activePatternId only when its displayed tool is Pattern or armed Fill
    expect(
      resolveToolPatternBadgeId({
        tier: 'create',
        target: 'active_brush',
        activeTool: 'pattern_brush',
        activePatternId: null,
        lastUsedPatternId: 'pat-hearts',
      })
    ).toBe('pat-hearts');
    expect(
      resolveToolPatternBadgeId({
        tier: 'create',
        target: 'active_brush',
        activeTool: 'bucket',
        activePatternId: null,
        lastUsedPatternId: 'pat-hearts',
      })
    ).toBeNull();
    expect(
      resolveToolPatternBadgeId({
        tier: 'create',
        target: 'active_brush',
        activeTool: 'bucket',
        activePatternId: 'pat-waves',
        lastUsedPatternId: 'pat-hearts',
        activeBrushDisplayTool: 'crayon',
      })
    ).toBeNull();
    expect(
      resolveToolPatternBadgeId({
        tier: 'create',
        target: 'active_brush',
        activeTool: 'bucket',
        activePatternId: 'pat-waves',
        lastUsedPatternId: 'pat-hearts',
      })
    ).toBe('pat-waves');

    // Switching away from Pattern or Pattern Fill clears activePatternId while re-tapping active Fill keeps it
    expect(shouldClearActivePatternOnToolChange('pattern_brush', 'crayon')).toBe(true);
    expect(shouldClearActivePatternOnToolChange('pattern_brush', 'bucket')).toBe(true);
    expect(shouldClearActivePatternOnToolChange('pattern_brush', 'pattern_brush')).toBe(false);
    expect(shouldClearActivePatternOnToolChange('bucket', 'crayon')).toBe(true);
    expect(shouldClearActivePatternOnToolChange('bucket', 'eraser')).toBe(true);
    expect(shouldClearActivePatternOnToolChange('bucket', 'bucket')).toBe(false);

    // Solid color swatch highlight suppresses while Rainbow Swirl, Pattern Brush, or Pattern Fill is active
    expect(shouldHighlightSolidSwatch('crayon', 'glitter', false)).toBe(true);
    expect(shouldHighlightSolidSwatch('rainbow_glitter', 'rainbow', false)).toBe(false);
    expect(shouldHighlightSolidSwatch('rainbow_glitter', 'glitter', false)).toBe(true);
    expect(shouldHighlightSolidSwatch('pattern_brush', 'glitter', true)).toBe(false);
    expect(shouldHighlightSolidSwatch('bucket', 'glitter', true)).toBe(false);
    expect(shouldHighlightSolidSwatch('bucket', 'glitter', false)).toBe(true);
  });

  it('lists visible custom patterns newest-first and excludes overflow-pruned patterns', () => {
    const mockDb = {
      savePatternAsset: async () => undefined,
    } as unknown as StudioDatabase;
    const mockStack = {
      getDimensions: () => ({ width: 1600, height: 1200 }),
      getActivePaper: () => 'warm_ivory',
      getActiveColoringPageId: () => null,
    } as unknown as CanvasStack;
    const session = new ArtworkSessionManager(mockDb, mockStack);

    const makeCustom = (id: string, createdAt: number) => ({
      id,
      createdAt,
      trayVisible: true,
      width: 256,
      height: 256,
      tiling: 'grid' as const,
      rgbaBytes: new ArrayBuffer(8),
    });

    session.trackAssetSave(Promise.resolve(), makeCustom('pat-c1', 100));
    session.trackAssetSave(Promise.resolve(), makeCustom('pat-c2', 300));
    session.trackAssetSave(Promise.resolve(), makeCustom('pat-c3', 200));

    expect(session.getVisibleCustomPatterns().map((p) => p.id)).toEqual(['pat-c2', 'pat-c3', 'pat-c1']);

    session.pruneOverflowCustomPatterns(2);
    expect(session.getVisibleCustomPatterns().map((p) => p.id)).toEqual(['pat-c2', 'pat-c3']);
  });

  it('builds fixed-height 2-row pages (8 desktop/portrait, 12 phone landscape) and jumps to active page', () => {
    expect(resolvePatternPickerPageSize(false)).toBe(8);
    expect(resolvePatternPickerPageSize(true)).toBe(12);
    const mkPat = (id: string, createdAt: number) => ({
      id,
      createdAt,
      trayVisible: true,
      width: 256,
      height: 256,
      tiling: 'grid' as const,
      rgbaBytes: new ArrayBuffer(8),
    });
    const custom = [mkPat('pat-c2', 200), mkPat('pat-c1', 100)];
    const patItems = buildPatternPickerItemIds('pattern_brush', custom);
    expect(patItems[0]).toBe(PATTERN_ADD_ITEM_ID);
    expect(patItems[1]).toBe('pat-c2');
    expect(patItems).not.toContain(PATTERN_SOLID_ITEM_ID);
    expect(patItems).toHaveLength(1 + custom.length + STARTER_PATTERNS.length);

    const fillItems = buildPatternPickerItemIds('bucket', custom);
    expect(fillItems[0]).toBe(PATTERN_SOLID_ITEM_ID);
    expect(fillItems[1]).toBe(PATTERN_ADD_ITEM_ID);
    expect(fillItems).toHaveLength(2 + custom.length + STARTER_PATTERNS.length);
    expect(resolvePatternPickerPage(fillItems, null, 8)).toEqual({ page: 0, totalPages: 2 });
    expect(resolvePatternPickerPage(fillItems, 'pat-c2', 8)).toEqual({ page: 0, totalPages: 2 });
    expect(resolvePatternPickerPage(fillItems, 'pat-leaves', 8)).toEqual({ page: 1, totalPages: 2 });
    expect(resolvePatternPickerPage(fillItems, 'pat-leaves', 12)).toEqual({ page: 1, totalPages: 2 });
    expect(resolvePatternPickerPage(fillItems, 'pat-missing', 8)).toEqual({ page: 0, totalPages: 2 });
  });

  it('never leaks sticky .pattern-active highlight onto inactive Fill or while Shapes are armed', () => {
    const mkToolBtn = (tool: string, inRail = false) => {
      const classes = new Set<string>(['tool-btn']);
      const attrs = new Map<string, string>();
      const dataset: Record<string, string | undefined> = { tool };
      return {
        dataset,
        classList: {
          contains: (c: string) => classes.has(c),
          toggle: (c: string, force?: boolean) => {
            if (force === undefined ? !classes.has(c) : force) classes.add(c);
            else classes.delete(c);
            return classes.has(c);
          },
          add: (c: string) => classes.add(c),
          remove: (c: string) => classes.delete(c),
        },
        getAttribute: (k: string) => attrs.get(k) ?? null,
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        closest: (sel: string) => (sel === '#tool-rail' && inRail ? ({} as Element) : null),
      };
    };

    const shapeBtn = {
      hidden: false,
      dataset: { shapeArmed: 'false' } as Record<string, string>,
      classList: { toggle: () => false },
      getAttribute: () => null,
      setAttribute: () => undefined,
    };
    const railCrayon = mkToolBtn('crayon', true);
    const railBucket = mkToolBtn('bucket', true);
    const gridBucket = mkToolBtn('bucket', false);
    const railPattern = mkToolBtn('pattern_brush', true);
    const allToolBtns = [railCrayon, railBucket, gridBucket, railPattern];

    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    globalThis.window = { innerWidth: 1280, innerHeight: 800 } as unknown as Window & typeof globalThis;
    globalThis.document = {
      getElementById: (id: string) => (id === 'btn-shapes' ? shapeBtn : null),
      querySelector: (sel: string) =>
        sel === '#brush-picker-grid .tool-btn.active'
          ? (allToolBtns.find((b) => !b.closest('#tool-rail') && b.classList.contains('active')) ?? null)
          : null,
      querySelectorAll: (sel: string) => {
        if (sel === '.tool-btn') return allToolBtns as unknown as NodeListOf<Element>;
        if (sel === '.tool-btn[data-tool="bucket"]')
          return [railBucket, gridBucket] as unknown as NodeListOf<Element>;
        if (sel === '#tool-rail .tool-btn[data-tool]')
          return [railCrayon, railBucket, railPattern] as unknown as NodeListOf<Element>;
        return [] as unknown as NodeListOf<Element>;
      },
    } as unknown as Document;

    try {
      syncToolButtonsUi('crayon', true);
      expect(railBucket.classList.contains('pattern-active')).toBe(false);
      expect(gridBucket.classList.contains('pattern-active')).toBe(false);
      expect(railBucket.dataset.patternActive).toBe('false');

      syncToolButtonsUi('bucket', true);
      expect(railBucket.classList.contains('pattern-active')).toBe(true);
      expect(gridBucket.classList.contains('pattern-active')).toBe(true);
      expect(railBucket.dataset.patternActive).toBe('true');

      shapeBtn.dataset.shapeArmed = 'true';
      syncDeskPopoverTriggers();
      expect(railBucket.classList.contains('active')).toBe(false);
      expect(railBucket.classList.contains('pattern-active')).toBe(false);
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });
});

describe('Pattern Bucket GPU Fast Paths, Gap Barriers & Wet Tile Compositor', () => {
  it('runs GPU fast paths with 0 getImageData, handles rid=0 early exit, and expands brick/half_drop tiles', () => {
    const { state, noop, restore } = installSpyCanvasDoc({ defaultDim: 128 });
    const patternSources: HTMLCanvasElement[] = [];
    const layerRects: number[][] = [];
    const layerDraws: number[][] = [];
    const layerCtx = {
      canvas: {},
      save: noop,
      restore: noop,
      setTransform: noop,
      fillRect: (...args: number[]) => layerRects.push(args),
      drawImage: (_src: unknown, ...args: number[]) => layerDraws.push(args),
      createPattern: (src: HTMLCanvasElement) => {
        patternSources.push(src);
        return {};
      },
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      fillStyle: '',
    } as unknown as CanvasRenderingContext2D;

    try {
      const tile = { width: 32, height: 32, dataset: {} } as unknown as HTMLCanvasElement;
      expect(
        applyPatternBucketFill(
          layerCtx,
          120,
          80,
          10,
          10,
          { width: 0, height: 32, dataset: {} } as never,
          null
        )
      ).toBe(false);

      for (const tiling of ['grid', 'brick', 'half_drop'] as const) {
        expect(
          applyPatternBucketFill(layerCtx, 120, 80, 10, 10, tile, null, tiling, { layerIsBlank: true })
        ).toBe(true);
      }
      expect(state.getImageCalls).toBe(0);
      expect(layerRects).toHaveLength(3);
      expect(patternSources[0]).toBe(tile);
      expect([patternSources[1].width, patternSources[1].height]).toEqual([32, 64]);
      expect([patternSources[2].width, patternSources[2].height]).toEqual([64, 32]);

      const map = buildRegionIdMap(new Uint8ClampedArray(64 * 64 * 4), 64, 64);
      const clipMask = {
        canvas: { width: 20, height: 24 } as HTMLCanvasElement,
        offsetX: 12,
        offsetY: 18,
        width: 20,
        height: 24,
      };
      const beforeStaging = state.created.length;
      expect(applyPatternBucketFill(layerCtx, 64, 64, 20, 24, tile, map, 'grid', { clipMask })).toBe(true);
      expect(state.getImageCalls).toBe(0);
      expect(state.ops).toContain('source-in');
      expect(state.translates).toContainEqual([-12, -18]);
      expect(layerDraws[0]).toEqual([0, 0, 20, 24, 12, 18, 20, 24]);
      expect(state.created[beforeStaging].width).toBe(0);

      const wallMap = buildRegionIdMap(new Uint8ClampedArray(32 * 32 * 4).fill(255), 32, 32);
      const countBeforeWall = state.created.length;
      expect(applyPatternBucketFill(layerCtx, 32, 32, 16, 16, tile, wallMap, 'grid')).toBe(false);
      expect(state.created.length).toBe(countBeforeWall);
      expect(state.getImageCalls).toBe(0);
    } finally {
      restore();
    }
  });

  it('closes 1px horizontal/vertical gaps and enforces alpha-48 white barriers in freehand pattern fill', () => {
    const w = 36;
    const pat = new Uint8ClampedArray([
      238, 50, 51, 255, 0, 174, 239, 255, 255, 200, 0, 255, 43, 36, 29, 255,
    ]);
    const makeWhiteBox = (alpha: number, gapWidth: number) => {
      const buf = new Uint8ClampedArray(w * w * 4);
      const setPx = (x: number, y: number) => {
        const p = (y * w + x) * 4;
        buf[p] = 255;
        buf[p + 1] = 255;
        buf[p + 2] = 255;
        buf[p + 3] = alpha;
      };
      for (let i = 8; i <= 28; i++) {
        if (i >= 18 && i < 18 + gapWidth) continue;
        setPx(i, 8);
        setPx(i, 28);
        setPx(8, i);
        setPx(28, i);
      }
      return buf;
    };
    const sealed = makeWhiteBox(FREEHAND_GAP_CLOSE_ALPHA, 1);
    expect(fillFreehandRegionWithPatternRgba(sealed, w, w, 18, 18, pat, 2, 2)).toBe(true);
    expect(sealed[(18 * w + 18) * 4 + 3]).toBe(255);
    expect(sealed[(2 * w + 2) * 4 + 3]).toBe(0);

    const leakedGap = makeWhiteBox(FREEHAND_GAP_CLOSE_ALPHA, 2);
    expect(fillFreehandRegionWithPatternRgba(leakedGap, w, w, 18, 18, pat, 2, 2)).toBe(true);
    expect(leakedGap[(2 * w + 2) * 4 + 3]).toBe(255);

    const faint = makeWhiteBox(FREEHAND_GAP_CLOSE_ALPHA - 1, 0);
    expect(fillFreehandRegionWithPatternRgba(faint, w, w, 18, 18, pat, 2, 2)).toBe(true);
    expect(faint[(2 * w + 2) * 4 + 3]).toBe(255);
  });

  it('stamps renderPatternBrushDab sprites and composites world-aligned pattern wet tiles with cleanup', () => {
    const { state, noop, restore } = installSpyCanvasDoc({ defaultDim: 128 });
    try {
      const dabDraws: number[][] = [];
      const dabCtx = {
        save: noop,
        restore: noop,
        drawImage: (_s: unknown, ...a: number[]) => dabDraws.push(a),
      } as unknown as CanvasRenderingContext2D;
      const sampleDab = { x: 50, y: 60, p: 0.5, t: 0, a: 0, arcDist: 0, velocityPxPerMs: 0 };
      renderPatternBrushDab(dabCtx, sampleDab, 50, 60, '#EE3233', 16, 1, null);
      expect(dabDraws).toEqual([[34, 44, 32, 32]]);

      let arcCalls = 0;
      const fallbackCtx = {
        save: noop,
        restore: noop,
        beginPath: noop,
        arc: () => (arcCalls += 1),
        fill: noop,
      } as unknown as CanvasRenderingContext2D;
      renderPatternBrushDab(fallbackCtx, sampleDab, 50, 60, '#EE3233', 16, 1, null);
      expect(arcCalls).toBe(1);

      const targetDraws: Array<[number, number, number]> = [];
      const targetCtx = {
        save: noop,
        restore: noop,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        drawImage: function (this: { globalAlpha: number }, _s: unknown, x: number, y: number) {
          targetDraws.push([x, y, this.globalAlpha]);
        },
      } as unknown as CanvasRenderingContext2D;
      const tileCanvas = { width: WET_TILE_SIZE, height: WET_TILE_SIZE } as HTMLCanvasElement;
      const patTile = { width: 64, height: 64 } as HTMLCanvasElement;

      compositePatternWetTile({
        tileCanvas,
        tx: 2,
        ty: 3,
        targetCtx,
        patternTile: patTile,
        color: '#000',
        alpha: 0.8,
      });
      compositePatternWetTile({
        tileCanvas,
        tx: 1,
        ty: 0,
        targetCtx,
        patternTile: patTile,
        color: '#000',
        alpha: 0.6,
      });
      expect(state.createPatternCalls).toBe(1);
      expect(state.ops).toContain('source-in');
      expect(state.translates).toContainEqual([-2 * WET_TILE_SIZE, -3 * WET_TILE_SIZE]);
      expect(targetDraws).toEqual([
        [2 * WET_TILE_SIZE, 3 * WET_TILE_SIZE, 0.8],
        [WET_TILE_SIZE, 0, 0.6],
      ]);

      compositePatternWetTile({
        tileCanvas,
        tx: 0,
        ty: 0,
        targetCtx,
        patternTile: null,
        color: '#FF0000',
        alpha: 1,
        clipMask: { canvas: patTile, offsetX: 300, offsetY: 300, width: 64, height: 64 },
      });
      expect(targetDraws).toHaveLength(2);
      disposePatternWetCaches();
      expect(state.created.every((c) => c.width === 0 && c.height === 0)).toBe(true);
    } finally {
      disposePatternWetCaches();
      restore();
    }
  });
});
