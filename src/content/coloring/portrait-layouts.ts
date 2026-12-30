import type { ColoringPageDef } from '../../core/types';
import {
  round1,
  svgCircle,
  svgCloud,
  svgCrescent,
  svgEllipse,
  svgFlower,
  svgHeart,
  svgPath,
  svgSparkle,
  svgStar,
  svgToadstool,
} from '../procedural-coloring/svg-primitives';

export type SkyStyle =
  | 'sunny'
  | 'clouds_only'
  | 'night_magic'
  | 'ocean'
  | 'cosmos'
  | 'cosmos_stars'
  | 'snow'
  | 'autumn'
  | 'party_bunting'
  | 'rainbow_sparkle';

export type GroundStyle =
  | 'meadow_flowers'
  | 'hills_stars'
  | 'seabed_shells'
  | 'craters'
  | 'snow_drifts'
  | 'table_mat'
  | 'clouds'
  | 'none';

export interface PortraitSpec {
  scale: number;
  centerY: number;
  sky: SkyStyle;
  ground: GroundStyle;
}

export function getCuratedLayoutSpec(pageId: string): PortraitSpec {
  return PORTRAIT_SPECS[pageId] ?? DEFAULT_PORTRAIT_SPEC;
}

const DEFAULT_PORTRAIT_SPEC: PortraitSpec = {
  scale: 0.84,
  centerY: 825,
  sky: 'sunny',
  ground: 'meadow_flowers',
};

const PORTRAIT_SPECS: Record<string, PortraitSpec> = {
  // Animals
  'animals-puppy': { scale: 0.9, centerY: 750, sky: 'sunny', ground: 'meadow_flowers' },
  'animals-kitten': { scale: 0.82, centerY: 825, sky: 'party_bunting', ground: 'table_mat' },
  'animals-bunny': { scale: 0.82, centerY: 825, sky: 'sunny', ground: 'meadow_flowers' },
  'animals-elephant': { scale: 0.84, centerY: 825, sky: 'sunny', ground: 'meadow_flowers' },
  'animals-owl': { scale: 0.84, centerY: 820, sky: 'cosmos_stars', ground: 'hills_stars' },
  'animals-barn': { scale: 0.78, centerY: 825, sky: 'clouds_only', ground: 'meadow_flowers' },
  // Fantasy
  'fantasy-unicorn': { scale: 0.84, centerY: 825, sky: 'rainbow_sparkle', ground: 'clouds' },
  'fantasy-castle': { scale: 0.82, centerY: 830, sky: 'night_magic', ground: 'hills_stars' },
  'fantasy-dragon': { scale: 0.84, centerY: 825, sky: 'rainbow_sparkle', ground: 'hills_stars' },
  'fantasy-mermaid': { scale: 0.82, centerY: 825, sky: 'ocean', ground: 'seabed_shells' },
  'fantasy-mushroom': { scale: 0.82, centerY: 830, sky: 'night_magic', ground: 'meadow_flowers' },
  'fantasy-pegasus': { scale: 0.82, centerY: 815, sky: 'rainbow_sparkle', ground: 'clouds' },
  // Nature
  'nature-sunflower': { scale: 0.88, centerY: 825, sky: 'sunny', ground: 'meadow_flowers' },
  'nature-rainbow': { scale: 0.84, centerY: 815, sky: 'clouds_only', ground: 'meadow_flowers' },
  'nature-butterfly': { scale: 0.84, centerY: 825, sky: 'sunny', ground: 'meadow_flowers' },
  'nature-autumn': { scale: 0.82, centerY: 825, sky: 'autumn', ground: 'hills_stars' },
  'nature-snowman': { scale: 0.82, centerY: 830, sky: 'snow', ground: 'snow_drifts' },
  'nature-picnic': { scale: 0.78, centerY: 825, sky: 'clouds_only', ground: 'meadow_flowers' },
  // Space
  'space-rocket': { scale: 0.88, centerY: 820, sky: 'cosmos_stars', ground: 'craters' },
  'space-robot': { scale: 0.86, centerY: 825, sky: 'cosmos', ground: 'craters' },
  'space-saturn': { scale: 0.84, centerY: 805, sky: 'cosmos_stars', ground: 'craters' },
  'space-astronaut': { scale: 0.84, centerY: 825, sky: 'cosmos', ground: 'craters' },
  'space-ufo': { scale: 0.84, centerY: 825, sky: 'cosmos_stars', ground: 'craters' },
  'space-solar': { scale: 0.8, centerY: 805, sky: 'cosmos', ground: 'craters' },
  // Dinos, Vehicles & Ocean
  'dinos-bronto': { scale: 0.78, centerY: 825, sky: 'sunny', ground: 'meadow_flowers' },
  'dinos-trex': { scale: 0.77, centerY: 820, sky: 'sunny', ground: 'meadow_flowers' },
  'dinos-train': { scale: 0.78, centerY: 825, sky: 'sunny', ground: 'hills_stars' },
  'dinos-firetruck': { scale: 0.78, centerY: 825, sky: 'sunny', ground: 'hills_stars' },
  'dinos-whale': { scale: 0.8, centerY: 825, sky: 'clouds_only', ground: 'seabed_shells' },
  'dinos-octopus': { scale: 0.82, centerY: 825, sky: 'ocean', ground: 'seabed_shells' },
  // Everyday
  'everyday-sundae': { scale: 0.88, centerY: 820, sky: 'party_bunting', ground: 'table_mat' },
  'everyday-cupcake': { scale: 0.88, centerY: 820, sky: 'party_bunting', ground: 'table_mat' },
  'everyday-cottage': { scale: 0.8, centerY: 825, sky: 'sunny', ground: 'meadow_flowers' },
  'everyday-dress': { scale: 0.88, centerY: 815, sky: 'party_bunting', ground: 'hills_stars' },
  'everyday-bakery': { scale: 0.78, centerY: 825, sky: 'party_bunting', ground: 'table_mat' },
  'everyday-treehouse': { scale: 0.8, centerY: 825, sky: 'sunny', ground: 'meadow_flowers' },
};

function renderPortraitSky(sky: SkyStyle): string {
  switch (sky) {
    case 'sunny':
      return [
        svgCircle(210, 195, 56),
        svgPath(
          'M210 112 V128 M210 262 V278 M128 195 H144 M276 195 H292 M152 138 L164 150 M256 240 L268 252 M152 252 L164 240 M256 150 L268 138',
          'none'
        ),
        svgCloud(905, 205, 0.92),
        svgCloud(540, 175, 0.62),
      ].join('');
    case 'clouds_only':
      return [
        svgCloud(255, 200, 0.86),
        svgCloud(920, 205, 0.9),
        svgCloud(585, 172, 0.64),
        svgSparkle(415, 235, 24),
        svgSparkle(745, 225, 22),
      ].join('');
    case 'night_magic':
      return [
        svgCrescent(225, 200, 56),
        svgStar(455, 165, 30),
        svgStar(760, 185, 26),
        svgSparkle(975, 210, 32),
        svgCloud(895, 285, 0.74),
      ].join('');
    case 'ocean':
      return [
        svgCloud(270, 195, 0.86),
        svgCloud(920, 210, 0.78),
        svgCircle(215, 335, 22),
        svgCircle(255, 290, 14),
        svgCircle(990, 335, 22),
        svgCircle(955, 290, 14),
      ].join('');
    case 'cosmos':
      return [
        svgCrescent(215, 195, 52),
        svgStar(455, 170, 28),
        svgStar(735, 175, 28),
        svgCircle(975, 205, 52),
        svgEllipse(975, 210, 96, 22, -16, 'none'),
      ].join('');
    case 'cosmos_stars':
      return [
        svgStar(225, 195, 30),
        svgSparkle(430, 170, 28),
        svgStar(715, 175, 26),
        svgCircle(975, 205, 50),
        svgEllipse(975, 210, 92, 21, -16, 'none'),
      ].join('');
    case 'snow':
      return [
        svgCloud(255, 195, 0.85),
        svgCloud(945, 205, 0.82),
        svgSparkle(535, 185, 26),
        svgSparkle(695, 235, 22),
        svgCircle(195, 320, 14),
        svgCircle(1005, 320, 14),
      ].join('');
    case 'autumn':
      return [
        svgCloud(275, 195, 0.84),
        svgCircle(965, 195, 54),
        svgEllipse(520, 240, 24, 12, -25),
        svgEllipse(690, 205, 22, 11, 22),
      ].join('');
    case 'party_bunting':
      return [
        svgPath('M85 170 Q320 270 570 185 M630 185 Q880 270 1115 170', 'none'),
        svgPath('M185 208 L220 268 L255 215 Z'),
        svgPath('M345 220 L380 280 L415 218 Z'),
        svgPath('M785 218 L820 280 L855 220 Z'),
        svgPath('M945 215 L980 268 L1015 208 Z'),
        svgStar(600, 155, 34),
      ].join('');
    case 'rainbow_sparkle':
      return [
        svgCloud(230, 210, 0.82),
        svgCloud(970, 210, 0.82),
        svgSparkle(480, 165, 28),
        svgStar(600, 185, 32),
        svgSparkle(720, 165, 28),
      ].join('');
  }
}

function renderPortraitGround(ground: GroundStyle): string {
  switch (ground) {
    case 'meadow_flowers':
      return [
        svgPath('M120 1370 Q360 1320 600 1365 Q840 1320 1080 1370', 'none'),
        svgPath(
          'M170 1460 L185 1415 L200 1460 M585 1470 L600 1425 L615 1470 M1000 1460 L1015 1415 L1030 1460',
          'none'
        ),
        svgFlower(265, 1420, 0.96, 5),
        svgFlower(935, 1420, 0.96, 5),
        svgToadstool(445, 1478, 0.62, true),
        svgToadstool(755, 1478, 0.62, true),
      ].join('');
    case 'hills_stars':
      return [
        svgPath('M120 1375 Q360 1315 600 1365 Q840 1315 1080 1375', 'none'),
        svgStar(265, 1425, 30),
        svgHeart(600, 1420, 28),
        svgStar(935, 1425, 30),
        svgSparkle(430, 1455, 22),
        svgSparkle(770, 1455, 22),
      ].join('');
    case 'seabed_shells':
      return [
        svgPath('M120 1355 Q300 1315 480 1355 Q660 1315 840 1355 Q960 1325 1080 1355', 'none'),
        svgStar(265, 1430, 36, 16, 5),
        svgPath('M545 1455 C545 1395 655 1395 655 1455 Z'),
        svgPath('M600 1405 V1455 M575 1412 L592 1455 M625 1412 L608 1455', 'none'),
        svgEllipse(935, 1430, 42, 22),
      ].join('');
    case 'craters':
      return [
        svgPath('M130 1360 Q600 1300 1070 1360', 'none'),
        svgEllipse(275, 1425, 58, 22),
        svgEllipse(600, 1450, 46, 18),
        svgEllipse(925, 1425, 58, 22),
        svgStar(435, 1420, 22),
        svgStar(765, 1420, 22),
      ].join('');
    case 'snow_drifts':
      return [
        svgPath('M120 1370 Q360 1320 600 1365 Q840 1320 1080 1370', 'none'),
        svgSparkle(265, 1430, 28),
        svgCircle(600, 1430, 22),
        svgSparkle(935, 1430, 28),
      ].join('');
    case 'table_mat':
      return [
        svgPath('M140 1365 Q290 1420 445 1365 Q600 1420 755 1365 Q910 1420 1060 1365', 'none'),
        svgHeart(290, 1445, 28),
        svgStar(600, 1445, 30),
        svgHeart(910, 1445, 28),
      ].join('');
    case 'clouds':
      return [svgCloud(245, 1405, 0.92), svgCloud(955, 1405, 0.92), svgStar(600, 1415, 30)].join('');
    case 'none':
      return '';
  }
}

/**
 * Composes a dedicated native `viewBox="0 0 1200 1600"` portrait coloring layout
 * for any of the 36 curated preset coloring pages.
 */
export function buildCuratedPortraitSvgBody(page: ColoringPageDef): string {
  const spec = PORTRAIT_SPECS[page.id] ?? DEFAULT_PORTRAIT_SPEC;
  const sky = renderPortraitSky(spec.sky);
  const ground = renderPortraitGround(spec.ground);
  const strokeW = round1(10 / spec.scale);
  return (
    `<g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">${sky}${ground}</g>` +
    `<g stroke="#2B241D" stroke-width="${strokeW}" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2" transform="translate(600 ${spec.centerY}) scale(${spec.scale}) translate(-800 -600)">${page.svgBody}</g>`
  );
}
