import { ALL_COLORING_PAGES } from '../../src/content/coloring';
import {
  generateProceduralColoringPage,
  PROCEDURAL_CATALOG,
  PROCEDURAL_THEMES,
} from '../../src/content/procedural-coloring';

export interface ColoringBatchItem {
  id: string;
  theme: string;
  title: string;
  svgBody: string;
}

/**
 * Builds curated + procedural coloring page batches in both canonical landscape
 * (`1600x1200`) and dedicated portrait (`1200x1600`) compositions for `artwork-audit.ts`.
 */
export function buildColoringAuditBatches(): {
  curatedLandscape: ColoringBatchItem[];
  curatedPortrait: ColoringBatchItem[];
  proceduralLandscape: ColoringBatchItem[];
  proceduralPortrait: ColoringBatchItem[];
} {
  const curatedLandscape: ColoringBatchItem[] = ALL_COLORING_PAGES.map((p) => ({
    id: p.id,
    theme: p.theme,
    title: p.title,
    svgBody: p.svgBody,
  }));

  const curatedPortrait: ColoringBatchItem[] = ALL_COLORING_PAGES.map((p) => ({
    id: `${p.id}--portrait`,
    theme: p.theme,
    title: p.title,
    svgBody: p.portraitSvgBody ?? p.svgBody,
  }));

  const proceduralDefs = PROCEDURAL_THEMES.flatMap((t, ti) => {
    const cat = PROCEDURAL_CATALOG[t.id];
    return cat.subjects.map((subject, si) => {
      const complexity = ((si % 3) + 1) as 1 | 2 | 3;
      return generateProceduralColoringPage({
        version: 1,
        theme: t.id,
        complexity,
        subject,
        variant: cat.variants[si % cat.variants.length],
        accessory: cat.accessories[(si + 1) % cat.accessories.length],
        prop: cat.props[si % cat.props.length],
        backdrop: cat.backdrops[si % cat.backdrops.length],
        detail: cat.details[si % cat.details.length],
        seed: 1009 + ti * 313 + complexity * 73 + si * 977,
      });
    });
  });

  const proceduralLandscape: ColoringBatchItem[] = proceduralDefs.map((p, idx) => ({
    id: p.id,
    theme: p.theme,
    title: `${p.title} (T${(idx % 3) + 1})`,
    svgBody: p.svgBody,
  }));

  const proceduralPortrait: ColoringBatchItem[] = proceduralDefs.map((p, idx) => ({
    id: `${p.id}--portrait`,
    theme: p.theme,
    title: `${p.title} (T${(idx % 3) + 1})`,
    svgBody: p.portraitSvgBody ?? p.svgBody,
  }));

  return {
    curatedLandscape,
    curatedPortrait,
    proceduralLandscape,
    proceduralPortrait,
  };
}
