import { createPrng } from '../../core/prng';
import type { ColoringComplexity, ColoringPageDef } from '../../core/types';
import { composeAdaptiveProceduralSvg } from './adaptive-backdrop';
import { renderPortraitBackdrop } from './backdrops-portrait';
import { buildCreaturesPage } from './creatures-builder';
import { buildFantasyPage } from './fantasy-builder';
import { buildNatureOceanPage } from './nature-ocean-builder';
import {
  encodeProceduralRecipe,
  isProceduralColoringId,
  isProceduralTheme,
  PROCEDURAL_CATALOG,
  PROCEDURAL_THEMES,
  type ProceduralBackdropId,
  type ProceduralRecipeV1,
  type ProceduralTheme,
  parseProceduralRecipe,
  rollProceduralRecipe,
  tierToComplexity,
} from './recipe';
import { buildSpaceAdventurePage } from './space-adventure-builder';

export {
  encodeProceduralRecipe,
  isProceduralColoringId,
  isProceduralTheme,
  PROCEDURAL_CATALOG,
  PROCEDURAL_THEMES,
  type ProceduralBackdropId,
  type ProceduralRecipeV1,
  type ProceduralTheme,
  parseProceduralRecipe,
  rollProceduralRecipe,
  tierToComplexity,
};

/**
 * Deterministically compiles any `ProceduralRecipeV1` into a canonical `ColoringPageDef`
 * (`viewBox="0 0 1600 1200"`, `#FCF9F2` painter occlusion, `10px` `#2B241D` ink).
 */
export function generateProceduralColoringPage(recipe: ProceduralRecipeV1): ColoringPageDef {
  const prng = createPrng(recipe.seed);
  let built: { title: string; svgBody: string; foregroundSvg: string; isWide: boolean };
  switch (recipe.theme) {
    case 'animals':
      built = buildCreaturesPage(recipe, prng);
      break;
    case 'fantasy':
      built = buildFantasyPage(recipe, prng);
      break;
    case 'nature':
      built = buildNatureOceanPage(recipe, prng);
      break;
    case 'space':
      built = buildSpaceAdventurePage(recipe, prng);
      break;
  }

  const portraitBg = renderPortraitBackdrop(
    recipe.backdrop,
    recipe.complexity,
    createPrng(recipe.seed ^ 0x51a7f31)
  );
  const scale = built.isWide ? 0.86 : 0.94;
  const strokeW = built.isWide ? 11 : 10.5;
  const portraitSvgBody =
    `<g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">${portraitBg}</g>` +
    `<g stroke="#2B241D" stroke-width="${strokeW}" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2" transform="translate(600 840) scale(${scale}) translate(-800 -610)">${built.foregroundSvg}</g>`;

  return {
    id: encodeProceduralRecipe(recipe),
    theme: recipe.theme,
    title: built.title,
    complexity: recipe.complexity,
    svgBody: built.svgBody,
    portraitSvgBody,
    composeAdaptiveSvg: (w, h) => composeAdaptiveProceduralSvg({ recipe, built, width: w, height: h }),
  };
}

/**
 * Resolves a stored `proc:v1:...` coloring ID back into its deterministic `ColoringPageDef`.
 */
export function resolveProceduralColoringPage(pageId: string): ColoringPageDef | undefined {
  const parsed = parseProceduralRecipe(pageId);
  if (!parsed) return undefined;
  return generateProceduralColoringPage(parsed);
}

/**
 * Rolls a fresh procedural `ColoringPageDef` for `?` Surprise or theme re-roll buttons.
 */
export function createSurpriseColoringPage(opts: {
  theme?: ProceduralTheme;
  complexity: ColoringComplexity;
  excludeId?: string | null;
  seed?: number;
}): ColoringPageDef {
  const recipe = rollProceduralRecipe(opts);
  return generateProceduralColoringPage(recipe);
}
