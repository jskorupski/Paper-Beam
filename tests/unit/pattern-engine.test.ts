import { describe, expect, it } from 'vitest';
import { getStarterPatternById, STARTER_PATTERNS } from '../../src/content/starter-patterns';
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
  fillColoringRegionWithPatternRgba,
  fillFreehandRegionWithPatternRgba,
} from '../../src/render/pattern-renderer';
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

    const custom = [
      {
        id: 'pat-c2',
        createdAt: 200,
        trayVisible: true,
        width: 256,
        height: 256,
        tiling: 'grid' as const,
        rgbaBytes: new ArrayBuffer(8),
      },
      {
        id: 'pat-c1',
        createdAt: 100,
        trayVisible: true,
        width: 256,
        height: 256,
        tiling: 'grid' as const,
        rgbaBytes: new ArrayBuffer(8),
      },
    ];

    const patItems = buildPatternPickerItemIds('pattern_brush', custom);
    expect(patItems[0]).toBe(PATTERN_ADD_ITEM_ID);
    expect(patItems[1]).toBe('pat-c2');
    expect(patItems).not.toContain(PATTERN_SOLID_ITEM_ID);
    expect(patItems).toHaveLength(1 + custom.length + STARTER_PATTERNS.length);

    const fillItems = buildPatternPickerItemIds('bucket', custom);
    expect(fillItems[0]).toBe(PATTERN_SOLID_ITEM_ID);
    expect(fillItems[1]).toBe(PATTERN_ADD_ITEM_ID);
    expect(fillItems).toHaveLength(2 + custom.length + STARTER_PATTERNS.length);

    // 16 items on Fill at 8/page = 2 full pages; active Solid -> page 0, pat-leaves -> page 1
    expect(resolvePatternPickerPage(fillItems, null, 8)).toEqual({ page: 0, totalPages: 2 });
    expect(resolvePatternPickerPage(fillItems, 'pat-c2', 8)).toEqual({ page: 0, totalPages: 2 });
    expect(resolvePatternPickerPage(fillItems, 'pat-leaves', 8)).toEqual({ page: 1, totalPages: 2 });

    // On 12/page phone landscape, 16 items = 2 pages (12 + 4); idx >= 12 jumps to page 1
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
