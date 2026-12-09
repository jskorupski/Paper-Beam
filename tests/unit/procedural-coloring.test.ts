import { describe, expect, it } from 'vitest';
import { ALL_COLORING_PAGES, getColoringPageById } from '../../src/content/coloring';
import {
  createSurpriseColoringPage,
  encodeProceduralRecipe,
  generateProceduralColoringPage,
  isProceduralColoringId,
  PROCEDURAL_CATALOG,
  PROCEDURAL_THEMES,
  type ProceduralBackdropId,
  parseProceduralRecipe,
  rollProceduralRecipe,
  tierToComplexity,
} from '../../src/content/procedural-coloring';
import { COLORING_CACHE_MAX_ENTRIES } from '../../src/core/constants';
import { selectColoringSvgForDimensions } from '../../src/render/coloring-rasterizer';
import { selectEvictedColoringCacheKeys } from '../../src/storage/studio-db';
import { shouldAutoCoverFillViewport } from '../../src/ui/studio-viewport-sync';

describe('Procedural Storybook Coloring Generator & Cache LRU', () => {
  it('encodes and parses compact deterministic proc:v1 recipe IDs with graceful fallback', () => {
    const sample = {
      version: 1 as const,
      theme: 'fantasy' as const,
      complexity: 2 as const,
      subject: 'unicorn',
      variant: 'royal',
      accessory: 'wizard',
      prop: 'potion_bottle',
      backdrop: 'castle_hills' as const,
      detail: 'hearts',
      seed: 987654321,
    };

    const encoded = encodeProceduralRecipe(sample);
    expect(encoded.startsWith('proc:v1:fantasy:2:unicorn:')).toBe(true);
    expect(encoded.length).toBeLessThanOrEqual(96);
    expect(isProceduralColoringId(encoded)).toBe(true);

    const parsed = parseProceduralRecipe(encoded);
    expect(parsed).toEqual(sample);

    // Deterministic SVG identity across repeated generation & getColoringPageById lookup
    const pageA = generateProceduralColoringPage(sample);
    const pageB = getColoringPageById(encoded);
    expect(pageB).toBeDefined();
    expect(pageB?.id).toBe(encoded);
    expect(pageB?.title).toBe(pageA.title);
    expect(pageB?.svgBody).toBe(pageA.svgBody);

    // Malformed / unknown tokens degrade gracefully inside whitelist without crashing
    const degraded = parseProceduralRecipe(
      'proc:v1:animals:9:unknown_pet:weird:weird_hat:weird_prop:unknown_bg:weird_det:notaseed'
    );
    expect(degraded).not.toBeNull();
    if (degraded) {
      expect(degraded.complexity).toBe(1);
      expect(PROCEDURAL_CATALOG.animals.subjects).toContain(degraded.subject);
      const rendered = generateProceduralColoringPage(degraded);
      expect(rendered.svgBody).toContain('fill="#FCF9F2"');
    }
    expect(parseProceduralRecipe('animals-puppy')).toBeNull();
  });

  it('generates 120 valid storybook pages across 4 themes × 3 complexities without external URLs', () => {
    const complexities = [
      tierToComplexity('play'),
      tierToComplexity('create'),
      tierToComplexity('studio'),
    ] as const;
    expect(complexities).toEqual([1, 2, 3]);

    for (const themeMeta of PROCEDURAL_THEMES) {
      for (const complexity of complexities) {
        for (let i = 0; i < 10; i++) {
          const seed = (i + 1) * 7919 + complexity * 131;
          const page = createSurpriseColoringPage({
            theme: themeMeta.id,
            complexity,
            seed,
          });
          expect(isProceduralColoringId(page.id)).toBe(true);
          expect(page.theme).toBe(themeMeta.id);
          expect(page.complexity).toBe(complexity);
          expect(page.title.length).toBeGreaterThan(3);
          expect(page.svgBody.startsWith('<g stroke="#2B241D"')).toBe(true);
          expect(page.svgBody).toContain('fill="#FCF9F2"');
          expect(page.svgBody).not.toMatch(/https?:\/\//i);
        }
      }
    }
  });

  it('avoids repeating the excluded page ID and switches subject on consecutive theme rolls', () => {
    const first = encodeProceduralRecipe(
      rollProceduralRecipe({ theme: 'animals', complexity: 1, seed: 424242 })
    );
    const firstParsed = parseProceduralRecipe(first);
    const secondRecipe = rollProceduralRecipe({
      theme: 'animals',
      complexity: 1,
      excludeId: first,
      seed: 424242,
    });
    const second = encodeProceduralRecipe(secondRecipe);
    expect(second).not.toBe(first);
    expect(secondRecipe.subject).not.toBe(firstParsed?.subject);
  });

  it('covers all 40 procedural subjects (10 per theme) and 12 habitats deterministically', () => {
    const backdropsSeen = new Set<ProceduralBackdropId>();
    let totalSubjects = 0;

    for (const { id: theme } of PROCEDURAL_THEMES) {
      const cat = PROCEDURAL_CATALOG[theme];
      expect(cat.subjects.length).toBe(10);
      totalSubjects += cat.subjects.length;
      cat.subjects.forEach((subject, idx) => {
        const backdrop = cat.backdrops[idx % cat.backdrops.length];
        backdropsSeen.add(backdrop);
        const recipe = {
          version: 1 as const,
          theme,
          complexity: ((idx % 3) + 1) as 1 | 2 | 3,
          subject,
          variant: cat.variants[idx % cat.variants.length],
          accessory: cat.accessories[idx % cat.accessories.length],
          prop: cat.props[idx % cat.props.length],
          backdrop,
          detail: cat.details[idx % cat.details.length],
          seed: 5003 + idx * 197,
        };
        const built = generateProceduralColoringPage(recipe);
        expect(built.svgBody).toContain('fill="#FCF9F2"');
        expect(built.svgBody.length).toBeGreaterThan(220);
        expect(built.svgBody).not.toMatch(/https?:\/\//i);
        expect(built.portraitSvgBody).toContain('fill="#FCF9F2"');
        expect((built.portraitSvgBody ?? '').length).toBeGreaterThan(220);
        expect(built.portraitSvgBody).not.toMatch(/https?:\/\//i);
        expect(selectColoringSvgForDimensions(built, 1200, 1600)).toEqual({
          srcW: 1200,
          srcH: 1600,
          svgBody: built.portraitSvgBody,
          orientation: 'portrait',
        });
        expect(selectColoringSvgForDimensions(built, 1600, 1200)).toEqual({
          srcW: 1600,
          srcH: 1200,
          svgBody: built.svgBody,
          orientation: 'landscape',
        });
      });
    }

    expect(totalSubjects).toBe(40);
    expect(backdropsSeen.size).toBe(12);
  });

  it('provides valid portraitSvgBody (1200x1600) across all 36 curated coloring pages without external URLs', () => {
    expect(ALL_COLORING_PAGES).toHaveLength(36);
    for (const page of ALL_COLORING_PAGES) {
      expect(page.portraitSvgBody).toBeTruthy();
      expect(page.portraitSvgBody).not.toMatch(/https?:\/\//i);
      const portraitChoice = selectColoringSvgForDimensions(page, 1200, 1600);
      expect(portraitChoice.srcW).toBe(1200);
      expect(portraitChoice.srcH).toBe(1600);
      expect(portraitChoice.svgBody).toBe(page.portraitSvgBody);
    }
  });

  it('bounds coloring_cache to COLORING_CACHE_MAX_ENTRIES (24) by evicting oldest lastUsedAt rows', () => {
    expect(COLORING_CACHE_MAX_ENTRIES).toBe(24);
    const rows = Array.from({ length: 30 }, (_, i) => ({
      pageKey: `key-${i}`,
      lastUsedAt: 1000 + i * 10,
    }));
    // Make key-0 the actively written row even with older timestamp -> must NOT be evicted
    const evicted = selectEvictedColoringCacheKeys(rows, 'key-0', COLORING_CACHE_MAX_ENTRIES);
    expect(evicted).toHaveLength(6);
    expect(evicted).not.toContain('key-0');
    expect(evicted).toEqual(['key-1', 'key-2', 'key-3', 'key-4', 'key-5', 'key-6']);
  });

  it('opens Magic generated pages unzoomed on cropped viewports while preserving Cover-Fill for presets and blank sheets', () => {
    expect(shouldAutoCoverFillViewport(1.75, 'proc:v1:fantasy:1:abc')).toBe(false);
    expect(shouldAutoCoverFillViewport(1.75, 'animals-puppy')).toBe(true);
    expect(shouldAutoCoverFillViewport(1.05, 'animals-puppy')).toBe(false);
    expect(shouldAutoCoverFillViewport(1.75, null)).toBe(true);
  });
});
