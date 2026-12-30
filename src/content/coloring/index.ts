import type { ColoringPageDef, ThemeId } from '../../core/types';
import { isProceduralColoringId, resolveProceduralColoringPage } from '../procedural-coloring';
import { composeAdaptiveCuratedSvg } from './adaptive-composer';
import { ANIMALS_COLORING_PAGES } from './animals';
import { DINOS_OCEAN_COLORING_PAGES } from './dinos-ocean';
import { EVERYDAY_COLORING_PAGES } from './everyday';
import { FANTASY_COLORING_PAGES } from './fantasy';
import { NATURE_COLORING_PAGES } from './nature';
import { buildCuratedPortraitSvgBody } from './portrait-layouts';
import { SPACE_COLORING_PAGES } from './space';

export interface ThemeMeta {
  id: ThemeId;
  label: string;
  accentHex: string;
}

export const STUDIO_THEMES: readonly ThemeMeta[] = [
  { id: 'animals', label: 'Animals & Pets', accentHex: '#FF7A1A' },
  { id: 'fantasy', label: 'Magical Fantasy', accentHex: '#7B4BB7' },
  { id: 'nature', label: 'Nature & Seasons', accentHex: '#00A86B' },
  { id: 'space', label: 'Space & Robots', accentHex: '#275DAD' },
  { id: 'dinos_ocean', label: 'Dinos, Vehicles & Ocean', accentHex: '#00AEEF' },
  { id: 'everyday', label: 'Everyday & Stories', accentHex: '#FF69B4' },
];

export const ALL_COLORING_PAGES: readonly ColoringPageDef[] = [
  ...ANIMALS_COLORING_PAGES,
  ...FANTASY_COLORING_PAGES,
  ...NATURE_COLORING_PAGES,
  ...SPACE_COLORING_PAGES,
  ...DINOS_OCEAN_COLORING_PAGES,
  ...EVERYDAY_COLORING_PAGES,
].map((page) => ({
  ...page,
  portraitSvgBody: page.portraitSvgBody ?? buildCuratedPortraitSvgBody(page),
  composeAdaptiveSvg: (w, h) => composeAdaptiveCuratedSvg(page, w, h),
}));

export function getColoringPageById(pageId: string): ColoringPageDef | undefined {
  if (isProceduralColoringId(pageId)) {
    return resolveProceduralColoringPage(pageId);
  }
  return ALL_COLORING_PAGES.find((p) => p.id === pageId);
}

export function getColoringPagesByTheme(theme: ThemeId): readonly ColoringPageDef[] {
  return ALL_COLORING_PAGES.filter((p) => p.theme === theme).sort((a, b) => a.complexity - b.complexity);
}
