import type { Prng } from '../../core/prng';
import type { ColoringComplexity } from '../../core/types';
import { renderHeadAccessory, renderSideProp } from './accessories';
import { renderBackdrop } from './backdrops';
import { renderExtraNatureSubject } from './nature-extra';
import type { ProceduralRecipeV1 } from './recipe';
import type { BuiltProceduralScene } from './svg-bounds';
import {
  P,
  PN,
  pickFaceMood,
  svgCircle,
  svgCuteEyes,
  svgEllipse,
  svgFlower,
  svgHeart,
  svgPath,
  svgSmile,
  svgStar,
} from './svg-primitives';

const NATURE_TITLES: Record<string, string> = {
  sea_turtle: 'Friendly Sea Turtle',
  octopus: 'Happy Octopus',
  whale: 'Spouting Baby Whale',
  jellyfish: 'Dancing Jellyfish',
  butterfly: 'Garden Butterfly',
  snail: 'Spiral Meadow Snail',
  dolphin: 'Leaping Dolphin',
  seahorse: 'Royal Seahorse',
  bumblebee: 'Happy Bumblebee',
  bronto_dino: 'Gentle Dinosaur',
};

function renderShellOrBellDetail(
  detail: string,
  complexity: ColoringComplexity,
  cx: number,
  cy: number,
  rx: number,
  ry: number
): string {
  const parts: string[] = [];
  if (detail === 'petals' || detail === 'mandala') {
    parts.push(
      svgFlower(cx, cy, complexity >= 2 ? 2.1 : 1.5, detail === 'mandala' && complexity === 3 ? 8 : 6)
    );
    if (complexity >= 2) {
      parts.push(svgCircle(cx, cy, Math.min(rx, ry) * 0.24));
    }
    return parts.join('');
  }
  if (detail === 'mosaic') {
    parts.push(svgCircle(cx, cy, Math.min(rx, ry) * 0.42));
    const count = complexity === 3 ? 8 : 6;
    for (let i = 0; i < count; i++) {
      const a = (i * Math.PI * 2) / count;
      const sx = cx + Math.cos(a) * rx * 0.42;
      const sy = cy + Math.sin(a) * ry * 0.42;
      const ex = cx + Math.cos(a) * rx * 0.94;
      const ey = cy + Math.sin(a) * ry * 0.94;
      parts.push(PN`M${sx} ${sy} L${ex} ${ey}`);
    }
    return parts.join('');
  }
  // bands
  parts.push(
    PN`M${cx - rx * 0.85} ${cy - ry * 0.32} Q${cx} ${cy - ry * 0.12} ${cx + rx * 0.85} ${cy - ry * 0.32} M${cx - rx * 0.92} ${cy + ry * 0.25} Q${cx} ${cy + ry * 0.45} ${cx + rx * 0.92} ${cy + ry * 0.25}`
  );
  if (complexity >= 2) {
    parts.push(svgCircle(cx, cy - ry * 0.56, 26), svgStar(cx, cy + ry * 0.02, 34));
  }
  return parts.join('');
}

export function buildNatureOceanPage(recipe: ProceduralRecipeV1, prng: Prng): BuiltProceduralScene {
  const backdropSvg = renderBackdrop(recipe.backdrop, recipe.complexity, prng);
  const parts: string[] = [];
  const accentParts: string[] = [];
  const mood = pickFaceMood(recipe.seed, recipe.variant);
  const cx = 800;
  let headTopY = 260;
  let headX = 800;
  let propPos: [number, number] = [1235, 760];

  if (
    recipe.subject === 'dolphin' ||
    recipe.subject === 'seahorse' ||
    recipe.subject === 'bumblebee' ||
    recipe.subject === 'bronto_dino'
  ) {
    const extra = renderExtraNatureSubject(
      recipe.subject,
      recipe.variant,
      recipe.detail,
      mood,
      recipe.complexity
    );
    parts.push(extra.svg);
    headX = extra.headX;
    headTopY = extra.headTopY;
    propPos = extra.propPos;
  } else if (recipe.subject === 'sea_turtle') {
    parts.push(
      P`M565 445 C425 365 360 475 445 575 C495 625 565 595 595 535 Z`,
      P`M1035 445 C1175 365 1240 475 1155 575 C1105 625 1035 595 1005 535 Z`,
      P`M615 800 C515 895 540 995 635 970 C675 945 695 875 680 810 Z`,
      P`M985 800 C1085 895 1060 995 965 970 C925 945 905 875 920 810 Z`,
      svgEllipse(cx, 355, 118, 125),
      svgCuteEyes(cx, 330, 56, 22, true, mood),
      svgSmile(cx, 385, 32, false),
      svgEllipse(cx, 635, 225, 255),
      svgEllipse(cx, 635, 180, 212),
      renderShellOrBellDetail(recipe.detail, recipe.complexity, cx, 635, 178, 210)
    );
    headTopY = 232;
    propPos = [1255, 795];
  } else if (recipe.subject === 'octopus') {
    // 8 looping tentacle arms + giant smiling dome
    const tentPaths = [
      'M625 650 C495 695 405 795 445 885 C475 945 550 915 535 860 C520 815 580 765 650 740 Z',
      'M975 650 C1105 695 1195 795 1155 885 C1125 945 1050 915 1065 860 C1080 815 1020 765 950 740 Z',
      'M655 705 C565 790 505 905 565 975 C605 1020 675 985 655 930 C640 885 675 815 720 755 Z',
      'M945 705 C1035 790 1095 905 1035 975 C995 1020 925 985 945 930 C960 885 925 815 880 755 Z',
      'M735 730 C705 830 685 945 745 995 C790 1030 825 965 785 920 C760 885 775 810 795 740 Z',
      'M865 730 C895 830 915 945 855 995 C810 1030 775 965 815 920 C840 885 825 810 805 740 Z',
    ];
    for (const d of tentPaths) parts.push(svgPath(d));
    parts.push(svgCircle(cx, 505, 225));
    if (recipe.complexity >= 2 || recipe.variant === 'mosaic') {
      parts.push(
        svgCircle(495, 865, 16),
        svgCircle(1105, 865, 16),
        svgCircle(605, 955, 16),
        svgCircle(995, 955, 16)
      );
    }
    parts.push(svgCuteEyes(cx, 515, 86, 30, true, mood), svgSmile(cx, 578, 38, false));
    headTopY = 282;
    propPos = [1250, 745];
  } else if (recipe.subject === 'whale') {
    // Playful smiling whale + fluke + water spout hearts/drops
    parts.push(
      P`M1145 645 C1265 620 1355 510 1320 435 C1245 450 1205 515 1175 565 C1205 505 1295 470 1365 515 C1355 605 1245 675 1145 700 Z`,
      P`M430 635 C430 415 620 355 835 385 C1040 412 1170 535 1170 675 C1170 815 1010 865 765 865 C545 865 430 775 430 635 Z`,
      P`M485 755 Q745 865 1035 765 Q985 865 755 865 Q545 865 485 755 Z`,
      PN`M585 795 V852 M675 810 V864 M765 815 V865 M855 810 V862`,
      P`M765 725 C715 805 635 885 690 925 C745 965 820 875 815 745 Z`,
      // Water spout
      P`M740 375 C730 275 675 215 605 235 C585 245 605 290 645 280 C680 272 715 315 722 375 Z`,
      P`M775 375 C785 265 845 205 920 225 C945 235 925 285 882 275 C845 265 805 310 798 375 Z`,
      svgHeart(760, 210, 30),
      svgCircle(575, 585, 32),
      svgCircle(582, 588, 11, '#2B241D', true),
      PN`M455 695 Q545 745 625 700`
    );
    headX = 720;
    headTopY = 365;
    propPos = [415, 815];
  } else if (recipe.subject === 'jellyfish') {
    const waveX = [605, 685, 765, 845, 925];
    for (const wx of waveX) {
      parts.push(PN`M${wx} 615 Q${wx - 42} 725 ${wx + 14} 825 Q${wx + 62} 910 ${wx - 6} 995`);
    }
    parts.push(
      P`M540 595 C520 335 1080 335 1060 595 Q1000 645 940 605 Q870 650 800 605 Q730 650 660 605 Q600 645 540 595 Z`,
      renderShellOrBellDetail(recipe.detail, recipe.complexity, cx, 465, 195, 115),
      svgCuteEyes(cx, 535, 72, 24, true, mood),
      svgSmile(cx, 562, 26, false)
    );
    headTopY = 385;
    propPos = [1235, 755];
  } else if (recipe.subject === 'butterfly') {
    // Large joyful symmetrical wings + ornate detail zones + cute smiling butterfly head
    parts.push(
      P`M775 545 C655 315 335 280 325 495 C315 655 520 695 775 650 Z`,
      P`M825 545 C945 315 1265 280 1275 495 C1285 655 1080 695 825 650 Z`,
      P`M775 655 C555 685 405 795 455 925 C500 1035 685 995 775 805 Z`,
      P`M825 655 C1045 685 1195 795 1145 925 C1100 1035 915 995 825 805 Z`,
      // Wing inner ornate medallions scaled by detail & complexity
      svgCircle(525, 495, 92),
      svgCircle(1075, 495, 92),
      svgCircle(595, 830, 68),
      svgCircle(1005, 830, 68)
    );
    if (recipe.complexity >= 2 || recipe.detail === 'mandala') {
      parts.push(
        svgFlower(525, 495, 1.35, 6),
        svgFlower(1075, 495, 1.35, 6),
        svgHeart(595, 830, 32),
        svgHeart(1005, 830, 32)
      );
    }
    if (recipe.complexity === 3) {
      parts.push(
        svgCircle(405, 470, 26),
        svgCircle(1195, 470, 26),
        svgCircle(650, 420, 28),
        svgCircle(950, 420, 28)
      );
    }
    // Segmented thorax & abdomen + head + antennae
    parts.push(
      svgEllipse(cx, 695, 58, 175),
      PN`M748 635 H852 M744 705 H856 M754 775 H846`,
      svgCircle(cx, 465, 88),
      PN`M765 385 Q725 275 660 285 M835 385 Q875 275 940 285`,
      svgCircle(652, 285, 22),
      svgCircle(948, 285, 22),
      svgCuteEyes(cx, 455, 38, 18, true, mood),
      svgSmile(cx, 492, 22, false)
    );
    headTopY = 375;
    propPos = [1310, 775];
  } else {
    // snail
    parts.push(
      P`M445 865 C430 785 520 755 585 780 L945 780 C1050 780 1170 725 1190 835 C1205 915 1115 955 960 955 H545 C465 955 445 915 445 865 Z`,
      svgCircle(835, 620, 225),
      renderShellOrBellDetail(recipe.detail, recipe.complexity, 835, 620, 200, 200),
      PN`M835 620 m-14 0 a 22 22 0 1 0 44 0 a 52 52 0 1 0 -104 0 a 86 86 0 1 0 172 0 a 122 122 0 1 0 -244 0`,
      // Smiling snail head on left
      PN`M525 615 L495 505 M585 605 L615 495`,
      svgCircle(495, 490, 28),
      svgCircle(615, 490, 28),
      svgCircle(498, 492, 10, '#2B241D', true),
      svgCircle(612, 492, 10, '#2B241D', true),
      svgCircle(545, 705, 118),
      svgCuteEyes(545, 685, 44, 22, true, mood),
      svgSmile(545, 745, 30, false)
    );
    headX = 545;
    headTopY = 588;
    propPos = [1255, 815];
  }

  if (recipe.variant === 'swirl') {
    accentParts.push(svgCircle(410, 395, 22), svgCircle(440, 345, 14), svgCircle(1190, 395, 22));
  } else if (recipe.variant === 'playful') {
    accentParts.push(svgStar(415, 395, 24), svgStar(1185, 395, 24));
  }

  if (recipe.accessory !== 'none' && recipe.subject !== 'butterfly') {
    parts.push(
      renderHeadAccessory(recipe.accessory, headX, headTopY, recipe.subject === 'snail' ? 0.72 : 0.85)
    );
  }
  const heroSvg = parts.join('');
  const sidePropSvg = renderSideProp(recipe.prop, propPos[0], propPos[1], recipe.complexity);
  const accentSvg = accentParts.join('');
  const foregroundSvg = heroSvg + accentSvg + sidePropSvg;
  const grounded =
    recipe.subject === 'snail' || recipe.subject === 'bronto_dino' || recipe.subject === 'bumblebee';
  const propKind =
    recipe.prop === 'bubble_wand' || recipe.prop === 'fish_friends' || recipe.prop === 'balloon'
      ? 'floating'
      : 'grounded';

  return {
    title: NATURE_TITLES[recipe.subject] ?? 'Nature Friend',
    backdropSvg,
    svgBody: `<g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">${backdropSvg}${foregroundSvg}</g>`,
    heroSvg,
    sidePropSvg,
    accentSvg,
    foregroundSvg,
    isWide:
      recipe.subject === 'whale' ||
      recipe.subject === 'butterfly' ||
      recipe.subject === 'dolphin' ||
      recipe.subject === 'bronto_dino',
    grounded,
    propKind,
  };
}
