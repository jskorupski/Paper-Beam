import { describe, expect, it } from 'vitest';
import { getColoringPageById } from '../../src/content/coloring';
import {
  createSurpriseColoringPage,
  encodeProceduralRecipe,
  generateProceduralColoringPage,
  isProceduralColoringId,
  PROCEDURAL_CATALOG,
  PROCEDURAL_THEMES,
  parseProceduralRecipe,
  rollProceduralRecipe,
  tierToComplexity,
} from '../../src/content/procedural-coloring';
import { COLORING_CACHE_MAX_ENTRIES } from '../../src/core/constants';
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

  it('avoids repeating the excluded page ID on consecutive Surprise rolls', () => {
    const first = encodeProceduralRecipe(
      rollProceduralRecipe({ theme: 'animals', complexity: 1, seed: 424242 })
    );
    const second = encodeProceduralRecipe(
      rollProceduralRecipe({ theme: 'animals', complexity: 1, excludeId: first, seed: 424242 })
    );
    expect(second).not.toBe(first);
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
