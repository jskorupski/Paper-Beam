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
import { buildCreaturesPage } from '../../src/content/procedural-coloring/creatures-builder';
import { buildFantasyPage } from '../../src/content/procedural-coloring/fantasy-builder';
import { buildNatureOceanPage } from '../../src/content/procedural-coloring/nature-ocean-builder';
import { buildSpaceAdventurePage } from '../../src/content/procedural-coloring/space-adventure-builder';
import {
  computeSvgBounds,
  rectsIntersect,
  type SvgRect,
} from '../../src/content/procedural-coloring/svg-bounds';
import { COLORING_CACHE_MAX_ENTRIES } from '../../src/core/constants';
import { createPrng } from '../../src/core/prng';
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

  it('opens all sheets cleanly unzoomed at 1x Fit-All under user-only detail zoom', () => {
    expect(shouldAutoCoverFillViewport(1.75, 'proc:v1:fantasy:1:abc')).toBe(false);
    expect(shouldAutoCoverFillViewport(1.75, 'animals-puppy')).toBe(false);
    expect(shouldAutoCoverFillViewport(1.05, 'animals-puppy')).toBe(false);
    expect(shouldAutoCoverFillViewport(1.75, null)).toBe(false);
  });

  it('computes accurate SVG bounding boxes across all 5 geometry tags, rotations, and compact arcs', () => {
    const circle = computeSvgBounds('<circle cx="100" cy="200" r="50"/>');
    expect(circle).toEqual({
      minX: 50,
      minY: 150,
      maxX: 150,
      maxY: 250,
      width: 100,
      height: 100,
      cx: 100,
      cy: 200,
    });

    const rotEllipse = computeSvgBounds(
      '<ellipse cx="100" cy="100" rx="60" ry="20" transform="rotate(90 100 100)"/>'
    );
    expect(rotEllipse?.width).toBeCloseTo(40, 1);
    expect(rotEllipse?.height).toBeCloseTo(120, 1);

    const rotRect = computeSvgBounds(
      '<rect x="0" y="0" width="100" height="40" transform="rotate(90 0 0)"/>'
    );
    expect(rotRect?.minX).toBeCloseTo(-40, 1);
    expect(rotRect?.maxX).toBeCloseTo(0, 1);
    expect(rotRect?.minY).toBeCloseTo(0, 1);
    expect(rotRect?.maxY).toBeCloseTo(100, 1);

    const line = computeSvgBounds('<line x1="10" y1="80" x2="50" y2="20"/>');
    expect(line).toEqual({ minX: 10, minY: 20, maxX: 50, maxY: 80, width: 40, height: 60, cx: 30, cy: 50 });

    // Snail spiral with relative `a` arcs & compact/spaced flags (diameters 44 bottom + 104 top -> h=22+52=74)
    const spiral = computeSvgBounds('<path d="M835 620 m-14 0 a 22 22 0 1 0 44 0 a 52 52 0 10-104 0"/>');
    expect(spiral).not.toBeNull();
    expect((spiral?.maxX ?? 0) - (spiral?.minX ?? 0)).toBeGreaterThan(95);
    expect((spiral?.maxY ?? 0) - (spiral?.minY ?? 0)).toBeGreaterThan(70);
  });

  it('scales heroes prominently without clipping or hero/prop overlap across all 40 procedural subjects × 4 layouts', () => {
    const parseGroups = (svg: string): Array<{ transform: string | null; body: string }> => {
      const out: Array<{ transform: string | null; body: string }> = [];
      const re = /<g\b([^>]*)>([\s\S]*?)<\/g>/g;
      let m = re.exec(svg);
      while (m !== null) {
        const tm = m[1].match(/transform="([^"]+)"/);
        out.push({ transform: tm ? tm[1] : null, body: m[2] });
        m = re.exec(svg);
      }
      return out;
    };
    const transformRect = (r: SvgRect, tr: string): SvgRect => {
      const m = tr.match(
        /translate\(\s*([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s*\)\s*scale\(\s*([+-]?\d*\.?\d+)\s*\)/
      );
      expect(m).not.toBeNull();
      const tx = Number(m?.[1] ?? 0);
      const ty = Number(m?.[2] ?? 0);
      const sc = Number(m?.[3] ?? 1);
      const minX = r.minX * sc + tx;
      const minY = r.minY * sc + ty;
      const maxX = r.maxX * sc + tx;
      const maxY = r.maxY * sc + ty;
      return {
        minX,
        minY,
        maxX,
        maxY,
        width: maxX - minX,
        height: maxY - minY,
        cx: (minX + maxX) * 0.5,
        cy: (minY + maxY) * 0.5,
      };
    };

    const layouts = [
      { label: 'tall', w: 960, h: 1984, minWFrac: 0.72, minHFrac: 0.45, checkReroll: true },
      { label: 'portrait', w: 1200, h: 1600, minWFrac: 0.62, minHFrac: 0.48, checkReroll: true },
      { label: 'landscape', w: 1600, h: 1200, minWFrac: 0.36, minHFrac: 0.55, checkReroll: false },
      { label: 'wide', w: 2112, h: 912, minWFrac: 0.25, minHFrac: 0.65, checkReroll: false },
    ] as const;

    for (const { id: theme } of PROCEDURAL_THEMES) {
      const cat = PROCEDURAL_CATALOG[theme];
      cat.subjects.forEach((subject, idx) => {
        const recipe = {
          version: 1 as const,
          theme,
          complexity: ((idx % 3) + 1) as 1 | 2 | 3,
          subject,
          variant: cat.variants[idx % cat.variants.length],
          accessory: cat.accessories[idx % cat.accessories.length],
          prop: cat.props[idx % cat.props.length],
          backdrop: cat.backdrops[idx % cat.backdrops.length],
          detail: cat.details[idx % cat.details.length],
          seed: 7001 + idx * 313,
        };
        const page = generateProceduralColoringPage(recipe);
        const prng = createPrng(recipe.seed);
        const built =
          theme === 'animals'
            ? buildCreaturesPage(recipe, prng)
            : theme === 'fantasy'
              ? buildFantasyPage(recipe, prng)
              : theme === 'nature'
                ? buildNatureOceanPage(recipe, prng)
                : buildSpaceAdventurePage(recipe, prng);
        const heroRaw = computeSvgBounds(built.heroSvg);
        expect(heroRaw).not.toBeNull();

        for (const layout of layouts) {
          const svg =
            layout.label === 'portrait'
              ? (page.portraitSvgBody ?? '')
              : layout.label === 'landscape'
                ? page.svgBody
                : (page.composeAdaptiveSvg?.(layout.w, layout.h) ?? '');
          const groups = parseGroups(svg);
          const isUnboostedLandscape = layout.label === 'landscape' && groups.length === 1;
          if (!isUnboostedLandscape) {
            expect(groups.length, `${theme}/${subject} @ ${layout.label}`).toBeGreaterThanOrEqual(2);
          }
          const heroGroup = isUnboostedLandscape ? groups[0] : groups[1];
          const heroRect =
            !isUnboostedLandscape && heroGroup.transform && heroRaw
              ? transformRect(heroRaw, heroGroup.transform)
              : heroRaw;
          expect(heroRect).not.toBeNull();
          if (!heroRect) continue;

          // Zero clipping
          expect(heroRect.minX, `${theme}/${subject} @ ${layout.label} minX`).toBeGreaterThanOrEqual(-2);
          expect(heroRect.minY, `${theme}/${subject} @ ${layout.label} minY`).toBeGreaterThanOrEqual(-2);
          expect(heroRect.maxX, `${theme}/${subject} @ ${layout.label} maxX`).toBeLessThanOrEqual(
            layout.w + 2
          );
          expect(heroRect.maxY, `${theme}/${subject} @ ${layout.label} maxY`).toBeLessThanOrEqual(
            layout.h + 2
          );

          // Hero prominence floor
          const fillsW = heroRect.width >= layout.w * layout.minWFrac;
          const fillsH = heroRect.height >= layout.h * layout.minHFrac;
          expect(
            fillsW || fillsH,
            `${theme}/${subject} @ ${layout.label} size ${Math.round(heroRect.width)}x${Math.round(heroRect.height)}`
          ).toBe(true);

          // Check placed side prop (if any separate transformed group after hero/accent)
          const propGroups = groups
            .slice(2)
            .filter((g) => g.transform && g.transform !== heroGroup.transform);
          for (const pg of propGroups) {
            const rawP = computeSvgBounds(pg.body);
            if (!rawP || !pg.transform) continue;
            const pRect = transformRect(rawP, pg.transform);
            expect(pRect.minX).toBeGreaterThanOrEqual(-2);
            expect(pRect.minY).toBeGreaterThanOrEqual(-2);
            expect(pRect.maxX).toBeLessThanOrEqual(layout.w + 2);
            expect(pRect.maxY).toBeLessThanOrEqual(layout.h + 2);
            expect(
              rectsIntersect(pRect, heroRect, 4),
              `${theme}/${subject} @ ${layout.label} prop overlaps hero`
            ).toBe(false);
            if (layout.checkReroll) {
              const rerollBox: SvgRect = {
                minX: layout.w * 0.73,
                minY: layout.h * 0.83,
                maxX: layout.w,
                maxY: layout.h,
                width: layout.w * 0.27,
                height: layout.h * 0.17,
                cx: layout.w * 0.865,
                cy: layout.h * 0.915,
              };
              expect(
                rectsIntersect(pRect, rerollBox, 0),
                `${theme}/${subject} @ ${layout.label} prop hits reroll button`
              ).toBe(false);
            }
          }
        }
      });
    }
  });

  it('scales all 36 curated coloring pages prominently without clipping on 960x1984 tall phones', () => {
    const w = 960;
    const h = 1984;
    for (const page of ALL_COLORING_PAGES) {
      const svg = page.composeAdaptiveSvg?.(w, h) ?? '';
      const raw = computeSvgBounds(page.svgBody);
      expect(raw, page.id).not.toBeNull();
      const match = svg.match(
        /transform="translate\(\s*([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s*\)\s*scale\(\s*([+-]?\d*\.?\d+)\s*\)"/
      );
      expect(match, `${page.id} transform`).not.toBeNull();
      if (!raw || !match) continue;
      const tx = Number(match[1]);
      const ty = Number(match[2]);
      const sc = Number(match[3]);
      const minX = raw.minX * sc + tx;
      const minY = raw.minY * sc + ty;
      const maxX = raw.maxX * sc + tx;
      const maxY = raw.maxY * sc + ty;
      const rw = maxX - minX;
      const rh = maxY - minY;
      expect(minX, `${page.id} minX`).toBeGreaterThanOrEqual(-2);
      expect(minY, `${page.id} minY`).toBeGreaterThanOrEqual(-2);
      expect(maxX, `${page.id} maxX`).toBeLessThanOrEqual(w + 2);
      expect(maxY, `${page.id} maxY`).toBeLessThanOrEqual(h + 2);
      expect(rw >= w * 0.7 || rh >= h * 0.5, `${page.id} size ${Math.round(rw)}x${Math.round(rh)}`).toBe(
        true
      );
    }

    // Verify authored x=800 symmetry axis stays centered on canvas center for mirror_x
    const puppy = getColoringPageById('animals-puppy');
    expect(puppy).toBeDefined();
    for (const [pw, ph] of [
      [960, 1984],
      [1392, 1044],
    ] as const) {
      const pSvg = puppy?.composeAdaptiveSvg?.(pw, ph) ?? '';
      const pMatch = pSvg.match(
        /transform="translate\(\s*([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s*\)\s*scale\(\s*([+-]?\d*\.?\d+)\s*\)"/
      );
      expect(pMatch, `animals-puppy ${pw}x${ph} transform`).not.toBeNull();
      if (!pMatch) continue;
      const ptx = Number(pMatch[1]);
      const psc = Number(pMatch[3]);
      expect(Math.abs(800 * psc + ptx - pw * 0.5)).toBeLessThanOrEqual(1);
    }
  });
});
