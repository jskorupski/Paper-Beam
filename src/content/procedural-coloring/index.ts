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
import {
  type BuiltProceduralScene,
  computeHeroPlacement,
  computeSvgBounds,
  placeNonOverlappingSideProp,
} from './svg-bounds';
import { round1 } from './svg-primitives';

export {
  encodeProceduralRecipe,
  isProceduralColoringId,
  isProceduralTheme,
  PROCEDURAL_CATALOG,
  PROCEDURAL_THEMES,
  type ProceduralBackdropId,
  type ProceduralTheme,
  parseProceduralRecipe,
  rollProceduralRecipe,
  tierToComplexity,
};

function wrapGroup(content: string, strokeW: number | string, transform?: string): string {
  const tr = transform ? ` transform="${transform}"` : '';
  return `<g stroke="#2B241D" stroke-width="${strokeW}" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2"${tr}>${content}</g>`;
}

function accentFitsRect(
  accentSvg: string,
  scale: number,
  tx: number,
  ty: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): boolean {
  if (!accentSvg) return false;
  const ab = computeSvgBounds(accentSvg);
  if (!ab) return false;
  return (
    ab.minX * scale + tx >= minX &&
    ab.maxX * scale + tx <= maxX &&
    ab.minY * scale + ty >= minY &&
    ab.maxY * scale + ty <= maxY
  );
}

/**
 * Deterministically compiles any `ProceduralRecipeV1` into a canonical `ColoringPageDef`
 * (`viewBox="0 0 1600 1200"`, `#FCF9F2` painter occlusion, `10px` `#2B241D` ink).
 */
export function generateProceduralColoringPage(recipe: ProceduralRecipeV1): ColoringPageDef {
  const prng = createPrng(recipe.seed);
  let built: BuiltProceduralScene;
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

  const hb = computeSvgBounds(built.heroSvg);
  const landSunOnLeft = (recipe.seed & 1) === 0;
  let canonicalSvgBody = built.svgBody;
  if (hb && hb.width < 920 && hb.height < 820) {
    const landPlace = computeHeroPlacement({
      heroBounds: hb,
      safeLeft: 180,
      safeRight: 1420,
      safeTop: 110,
      safeBottom: 1020,
      grounded: built.grounded,
      groundAnchorY: 985,
      maxScale: 1.18,
      targetStroke: 10,
    });
    const landProp = placeNonOverlappingSideProp({
      propSvg: built.sidePropSvg,
      propKind: built.propKind,
      canvasW: 1600,
      canvasH: 1200,
      heroRect: landPlace.heroRect,
      heroScale: landPlace.scale,
      skyBottomY: 280,
      groundY: 985,
      sunOnLeft: landSunOnLeft,
      targetStroke: 10,
      avoidBottomRightReroll: false,
      preferBesideHero: true,
    });
    const landAccent = accentFitsRect(
      built.accentSvg,
      landPlace.scale,
      landPlace.tx,
      landPlace.ty,
      64,
      72,
      1536,
      1128
    )
      ? wrapGroup(built.accentSvg, round1(landPlace.heroStroke), landPlace.transform)
      : '';
    canonicalSvgBody =
      wrapGroup(built.backdropSvg, 10) +
      wrapGroup(built.heroSvg, round1(landPlace.heroStroke), landPlace.transform) +
      landAccent +
      landProp;
  }

  const portSunOnLeft = createPrng(recipe.seed ^ 0x51a7f31).nextFloat() < 0.5;
  const portraitBg = renderPortraitBackdrop(
    recipe.backdrop,
    recipe.complexity,
    createPrng(recipe.seed ^ 0x51a7f31)
  );
  let portraitSvgBody: string;
  if (hb && hb.width >= 1 && hb.height >= 1) {
    const portPlace = computeHeroPlacement({
      heroBounds: hb,
      safeLeft: 78,
      safeRight: 1122,
      safeTop: 280,
      safeBottom: 1270,
      grounded: built.grounded,
      groundAnchorY: 1265,
      maxScale: 1.42,
      targetStroke: 10,
    });
    const portProp = placeNonOverlappingSideProp({
      propSvg: built.sidePropSvg,
      propKind: built.propKind,
      canvasW: 1200,
      canvasH: 1600,
      heroRect: portPlace.heroRect,
      heroScale: portPlace.scale,
      skyBottomY: 270,
      groundY: 1260,
      sunOnLeft: portSunOnLeft,
      targetStroke: 10,
      avoidBottomRightReroll: true,
      preferBesideHero: false,
    });
    portraitSvgBody =
      wrapGroup(portraitBg, 10) +
      wrapGroup(built.heroSvg, round1(portPlace.heroStroke), portPlace.transform) +
      portProp;
  } else {
    const scale = built.isWide ? 0.86 : 0.94;
    const strokeW = built.isWide ? 11 : 10.5;
    portraitSvgBody =
      wrapGroup(portraitBg, 10) +
      wrapGroup(built.foregroundSvg, strokeW, `translate(600 840) scale(${scale}) translate(-800 -610)`);
  }

  return {
    id: encodeProceduralRecipe(recipe),
    theme: recipe.theme,
    title: built.title,
    complexity: recipe.complexity,
    svgBody: canonicalSvgBody,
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
