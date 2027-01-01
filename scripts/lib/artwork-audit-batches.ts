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

export interface AdaptiveAuditSpec {
  id: string;
  label: string;
  width: number;
  height: number;
  canvasW: number;
  canvasH: number;
  thumbW: number;
  thumbH: number;
  cols: number;
  aspectRatio: string;
  items: ColoringBatchItem[];
}

/**
 * Builds curated + procedural coloring page batches in canonical landscape (`1600x1200`),
 * dedicated portrait (`1200x1600`), and adaptive full-bleed aspect ratios (`960x1984`,
 * `2112x912`, `2304x816`) for `artwork-audit.ts`.
 */
export function buildColoringAuditBatches(): {
  curatedLandscape: ColoringBatchItem[];
  curatedPortrait: ColoringBatchItem[];
  proceduralLandscape: ColoringBatchItem[];
  proceduralPortrait: ColoringBatchItem[];
  adaptiveSpecs: AdaptiveAuditSpec[];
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

  // Sample 1 curated page per theme (6) + 2 procedural pages per theme (8) = 14 adaptive pages per AR
  const curatedSample = [
    ALL_COLORING_PAGES.find((p) => p.theme === 'animals'),
    ALL_COLORING_PAGES.find((p) => p.theme === 'fantasy'),
    ALL_COLORING_PAGES.find((p) => p.theme === 'nature'),
    ALL_COLORING_PAGES.find((p) => p.theme === 'space'),
    ALL_COLORING_PAGES.find((p) => p.theme === 'dinos_ocean'),
    ALL_COLORING_PAGES.find((p) => p.theme === 'everyday'),
  ].filter((p): p is (typeof ALL_COLORING_PAGES)[number] => Boolean(p));

  const procSample = PROCEDURAL_THEMES.flatMap((t) =>
    proceduralDefs.filter((p) => p.theme === t.id).slice(0, 2)
  );
  const adaptiveSource = [...curatedSample, ...procSample];

  const buildAdaptive = (width: number, height: number, tag: string): ColoringBatchItem[] =>
    adaptiveSource.map((p) => ({
      id: `${p.id}--${tag}`,
      theme: p.theme,
      title: p.title,
      svgBody: p.composeAdaptiveSvg ? p.composeAdaptiveSvg(width, height) : p.svgBody,
    }));

  const proceduralTall: ColoringBatchItem[] = proceduralDefs.map((p, idx) => ({
    id: `${p.id}--960x1984`,
    theme: p.theme,
    title: `${p.title} (T${(idx % 3) + 1})`,
    svgBody: p.composeAdaptiveSvg ? p.composeAdaptiveSvg(960, 1984) : p.svgBody,
  }));

  const adaptiveSpecs: AdaptiveAuditSpec[] = [
    {
      id: 'procedural-tall',
      label: 'All 40 Procedural Subjects — Tall Phone (960×1984)',
      width: 960,
      height: 1984,
      canvasW: 480,
      canvasH: 992,
      thumbW: 148,
      thumbH: 306,
      cols: 8,
      aspectRatio: '960/1984',
      items: proceduralTall,
    },
    {
      id: 'adaptive-tall',
      label: 'Adaptive Tall Phone (960×1984)',
      width: 960,
      height: 1984,
      canvasW: 480,
      canvasH: 992,
      thumbW: 168,
      thumbH: 347,
      cols: 7,
      aspectRatio: '960/1984',
      items: buildAdaptive(960, 1984, '960x1984'),
    },
    {
      id: 'adaptive-wide',
      label: 'Adaptive Wide Landscape (2112×912)',
      width: 2112,
      height: 912,
      canvasW: 960,
      canvasH: 414,
      thumbW: 360,
      thumbH: 155,
      cols: 4,
      aspectRatio: '2112/912',
      items: buildAdaptive(2112, 912, '2112x912'),
    },
    {
      id: 'adaptive-ultrawide',
      label: 'Adaptive Ultrawide (2304×816)',
      width: 2304,
      height: 816,
      canvasW: 960,
      canvasH: 340,
      thumbW: 360,
      thumbH: 128,
      cols: 4,
      aspectRatio: '2304/816',
      items: buildAdaptive(2304, 816, '2304x816'),
    },
  ];

  return {
    curatedLandscape,
    curatedPortrait,
    proceduralLandscape,
    proceduralPortrait,
    adaptiveSpecs,
  };
}
