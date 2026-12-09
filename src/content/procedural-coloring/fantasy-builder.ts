import type { Prng } from '../../core/prng';
import type { ColoringComplexity } from '../../core/types';
import { renderHeadAccessory, renderSideProp } from './accessories';
import { renderBackdrop } from './backdrops';
import { renderExtraFantasySubject, renderFantasyDetailAccent } from './fantasy-extra';
import type { ProceduralRecipeV1 } from './recipe';
import {
  type FaceMood,
  pickFaceMood,
  svgCircle,
  svgCuteEyes,
  svgEllipse,
  svgFlower,
  svgHeart,
  svgPath,
  svgRect,
  svgSmile,
  svgSparkle,
} from './svg-primitives';

const FANTASY_TITLES: Record<string, string> = {
  unicorn: 'Magic Unicorn',
  dragon: 'Storybook Dragon',
  fairy_cat: 'Fairy Kitty',
  castle: 'Cloudtop Castle',
  mushroom_house: 'Toadstool Cottage',
  treehouse: 'Whispering Treehouse',
  mermaid: 'Coral Mermaid',
  phoenix: 'Starlight Phoenix',
  gnome_wizard: 'Storybook Gnome',
  gingerbread_house: 'Candy Cottage',
};

function renderMythicCreature(
  recipe: ProceduralRecipeV1,
  mood: FaceMood
): {
  svg: string;
  headTopY: number;
  propPos: [number, number];
} {
  if (recipe.subject === 'mermaid' || recipe.subject === 'phoenix' || recipe.subject === 'gnome_wizard') {
    return renderExtraFantasySubject(recipe.subject, recipe.variant, recipe.detail, mood, recipe.complexity);
  }
  const cx = 800;
  const parts: string[] = [];

  if (recipe.subject === 'unicorn') {
    // Flowing segmented mane + rainbow tail + winged torso + spiraled horn
    parts.push(
      svgPath('M585 450 C480 465 445 565 490 640 C445 705 475 795 555 820 C525 895 570 970 645 965 Z'),
      svgPath('M625 650 C595 790 585 935 585 1030 H1015 C1015 935 1005 790 975 650 Z'),
      svgEllipse(cx, 835, 118, 128)
    );
    // Hooves + Optional butterfly/pegasus wings in royal/complexity>=2
    parts.push(svgEllipse(675, 1005, 58, 36), svgEllipse(925, 1005, 58, 36));
    if (recipe.complexity >= 2 || recipe.variant === 'royal') {
      parts.push(
        svgPath('M595 665 C415 545 365 695 455 775 C425 835 495 885 595 835 Z'),
        svgPath('M1005 665 C1185 545 1235 695 1145 775 C1175 835 1105 885 1005 835 Z')
      );
    }
    // Ears + Horn + Head
    parts.push(
      svgPath('M625 365 L555 210 L705 305 Z'),
      svgPath('M975 365 L1045 210 L895 305 Z'),
      svgPath('M754 300 L800 105 L846 300 Z'),
      svgPath('M768 250 L834 222 M778 195 L822 175 M788 148 L812 138', 'none')
    );
    parts.push(svgEllipse(cx, 480, 212, 192));
    parts.push(
      svgPath('M740 290 C715 340 752 385 815 368 C858 395 905 358 888 302 C855 275 780 272 740 290 Z')
    );
    parts.push(svgCuteEyes(cx, 455, 94, 30, true, mood));
    parts.push(svgEllipse(cx, 595, 142, 86));
    parts.push(svgCircle(745, 574, 9, '#2B241D', true), svgCircle(855, 574, 9, '#2B241D', true));
    parts.push(svgSmile(cx, 610, 48, false));
    if (recipe.detail === 'hearts') parts.push(svgHeart(cx, 835, 46));
    return { svg: parts.join(''), headTopY: 280, propPos: [1155, 705] };
  }

  if (recipe.subject === 'dragon') {
    // Scalloped wings + curvy heart-tip tail + scaly belly + rounded dragon snout
    parts.push(
      svgPath('M575 565 C405 425 275 485 295 655 C340 635 385 675 415 725 C465 705 510 735 550 765 Z'),
      svgPath('M555 615 Q410 560 335 630 M550 665 Q445 650 410 715', 'none'),
      svgPath(
        'M1025 565 C1195 425 1325 485 1305 655 C1260 635 1215 675 1185 725 C1135 705 1090 735 1050 765 Z'
      ),
      svgPath('M1045 615 Q1190 560 1265 630 M1050 665 Q1155 650 1190 715', 'none'),
      svgPath(
        'M975 845 C1165 925 1325 825 1280 705 C1325 675 1298 612 1252 642 C1232 605 1178 632 1198 692 C1162 758 1085 778 985 752 Z'
      )
    );
    parts.push(svgEllipse(cx, 785, 225, 210));
    parts.push(svgEllipse(cx, 815, 130, 145));
    parts.push(
      svgPath('M705 745 Q800 778 895 745 M690 805 Q800 842 910 805 M710 868 Q800 898 890 868', 'none')
    );
    parts.push(svgEllipse(670, 975, 76, 44), svgEllipse(930, 975, 76, 44));
    // Horns + head
    parts.push(
      svgPath('M675 305 Q645 190 700 175 Q735 235 735 300 Z'),
      svgPath('M925 305 Q955 190 900 175 Q865 235 865 300 Z')
    );
    parts.push(svgEllipse(cx, 445, 208, 172));
    parts.push(svgCuteEyes(cx, 405, 88, 28, true, mood));
    parts.push(svgEllipse(cx, 515, 140, 78));
    parts.push(svgCircle(745, 495, 10), svgCircle(855, 495, 10));
    parts.push(svgSmile(cx, 530, 44, false));
    return { svg: parts.join(''), headTopY: 265, propPos: [440, 745] };
  }

  // fairy_cat
  parts.push(
    svgPath('M605 585 C405 425 335 585 450 700 C375 775 435 900 580 825 Z'),
    svgPath('M995 585 C1195 425 1265 585 1150 700 C1225 775 1165 900 1020 825 Z'),
    svgCircle(485, 620, 32),
    svgCircle(1115, 620, 32)
  );
  parts.push(svgPath('M600 615 C530 740 540 940 655 985 H945 C1060 940 1070 740 1000 615 Z'));
  parts.push(svgEllipse(cx, 810, 108, 122));
  parts.push(svgEllipse(675, 972, 68, 40), svgEllipse(925, 972, 68, 40));
  parts.push(svgEllipse(680, 775, 44, 72, 10), svgEllipse(920, 775, 44, 72, -10));
  parts.push(
    svgPath('M590 350 L520 185 L700 275 Z'),
    svgPath('M1010 350 L1080 185 L900 275 Z'),
    svgEllipse(cx, 450, 215, 180),
    svgCuteEyes(cx, 425, 92, 28, true, mood),
    svgSmile(cx, 498, 34, true),
    svgPath('M625 468 L510 450 M620 498 L502 498 M975 468 L1090 450 M980 498 L1098 498', 'none')
  );
  return { svg: parts.join(''), headTopY: 268, propPos: [1155, 710] };
}

function renderArchitecture(
  subject: string,
  complexity: ColoringComplexity,
  detail: string,
  prng: Prng
): string {
  const parts: string[] = [];

  if (subject === 'castle') {
    const threeTowers = complexity >= 2 || prng.nextFloat() < 0.6;
    // Left & right flanking towers
    parts.push(svgRect(370, 480, 190, 500), svgRect(1040, 480, 190, 500));
    parts.push(svgPath('M340 480 L465 245 L590 480 Z'), svgPath('M1010 480 L1135 245 L1260 480 Z'));
    parts.push(svgPath('M465 245 V175 L555 204 L465 228 Z'), svgPath('M1135 245 V175 L1225 204 L1135 228 Z'));
    if (threeTowers) {
      parts.push(svgRect(685, 310, 230, 260));
      parts.push(svgPath('M655 310 L800 135 L945 310 Z'));
      parts.push(svgPath('M800 135 V85 L895 112 L800 134 Z'));
      parts.push(svgCircle(800, 435, 56));
      parts.push(svgPath('M800 379 V491 M744 435 H856', 'none'));
    }
    // Battlement keep + Arched gate + Windows
    parts.push(
      svgPath('M560 560 H620 V522 H690 V560 H760 V522 H840 V560 H910 V522 H980 V560 H1040 V980 H560 Z')
    );
    parts.push(svgPath('M425 710 V630 A40 40 0 0 1 505 630 V710 Z'));
    parts.push(svgPath('M1095 710 V630 A40 40 0 0 1 1175 630 V710 Z'));
    parts.push(svgPath('M685 980 V775 A115 115 0 0 1 915 775 V980 Z'));
    parts.push(svgPath('M742 682 V980 M800 660 V980 M858 682 V980', 'none'));
    if (detail === 'stained_glass' || complexity === 3) {
      parts.push(svgCircle(800, 435, 28), svgHeart(800, 770, 32));
    }
    return parts.join('');
  }

  if (subject === 'mushroom_house') {
    // Cozy oversized mushroom cottage with arched wood door, windows, chimney, and front flowers
    parts.push(svgRect(995, 265, 86, 150, 12));
    parts.push(svgCircle(1045, 210, 26), svgCircle(1080, 160, 22));
    // Stem walls
    parts.push(svgPath('M535 555 C525 735 505 885 480 990 H1120 C1095 885 1075 735 1065 555 Z'));
    // Mushroom roof cap
    parts.push(svgPath('M355 570 C345 270 1255 270 1245 570 C1050 615 550 615 355 570 Z'));
    // Spotted cap circles
    parts.push(svgCircle(540, 445, 58), svgCircle(800, 385, 68), svgCircle(1055, 455, 54));
    if (complexity >= 2) {
      parts.push(svgCircle(665, 515, 36), svgCircle(940, 512, 36));
    }
    // Round arched door + side windows + stepping stones
    parts.push(svgPath('M710 990 V775 A90 90 0 0 1 890 775 V990 Z'));
    parts.push(svgCircle(852, 875, 13));
    parts.push(svgCircle(610, 745, 54), svgPath('M610 691 V799 M556 745 H664', 'none'));
    parts.push(svgCircle(990, 745, 54), svgPath('M990 691 V799 M936 745 H1044', 'none'));
    parts.push(svgFlower(465, 975, 0.85, 5), svgFlower(1135, 975, 0.85, 5));
    return parts.join('');
  }

  // treehouse
  parts.push(
    // Thick oak trunk + roots + bushy canopy
    svgPath('M665 985 Q690 780 685 570 H915 Q910 780 935 985 H665 Z'),
    svgPath('M720 620 L740 570 M880 620 L860 570', 'none'),
    svgPath(
      'M415 545 C315 545 280 395 365 340 C355 215 510 155 620 225 C695 140 905 140 980 225 C1090 155 1245 215 1235 340 C1320 395 1285 545 1185 545 Z'
    )
  );
  // Cozy wooden cabin nestled in canopy + arched doorway + ladder + tire/plank swing
  parts.push(svgRect(585, 355, 430, 235, 16));
  parts.push(svgPath('M545 360 L800 205 L1055 360 Z'));
  parts.push(svgPath('M740 590 V455 A60 60 0 0 1 860 455 V590 Z'));
  parts.push(svgCircle(665, 465, 42), svgCircle(935, 465, 42));
  // Rope ladder
  parts.push(
    svgPath(
      'M755 590 V975 M845 590 V975 M755 660 H845 M755 730 H845 M755 800 H845 M755 870 H845 M755 940 H845',
      'none'
    )
  );
  // Hanging swing on left branch
  parts.push(svgPath('M460 545 V775 M520 545 V775', 'none'), svgRect(435, 775, 110, 26, 12));
  if (complexity >= 2) {
    parts.push(svgFlower(615, 975, 0.8, 5), svgFlower(985, 975, 0.8, 5));
  }
  return parts.join('');
}

export function buildFantasyPage(
  recipe: ProceduralRecipeV1,
  prng: Prng
): { title: string; svgBody: string; foregroundSvg: string; isWide: boolean } {
  const backdropSvg = renderBackdrop(recipe.backdrop, recipe.complexity, prng);
  const parts: string[] = [];
  const mood = pickFaceMood(recipe.seed, recipe.variant);
  const isArch =
    recipe.subject === 'castle' ||
    recipe.subject === 'mushroom_house' ||
    recipe.subject === 'treehouse' ||
    recipe.subject === 'gingerbread_house';

  if (recipe.subject === 'gingerbread_house') {
    const extra = renderExtraFantasySubject(
      recipe.subject,
      recipe.variant,
      recipe.detail,
      mood,
      recipe.complexity
    );
    parts.push(extra.svg);
    if (recipe.complexity >= 2) {
      parts.push(renderSideProp(recipe.prop, extra.propPos[0], extra.propPos[1], recipe.complexity));
    }
  } else if (isArch) {
    parts.push(renderArchitecture(recipe.subject, recipe.complexity, recipe.detail, prng));
    if (recipe.complexity >= 2) {
      parts.push(renderSideProp(recipe.prop, 1255, 845, recipe.complexity));
    }
  } else {
    const rig = renderMythicCreature(recipe, mood);
    parts.push(rig.svg);
    if (recipe.accessory !== 'none') {
      parts.push(renderHeadAccessory(recipe.accessory, 800, rig.headTopY, 0.92));
    }
    parts.push(renderSideProp(recipe.prop, rig.propPos[0], rig.propPos[1], recipe.complexity));
    if (recipe.complexity >= 2) {
      parts.push(svgSparkle(450, 290, 26), svgSparkle(1150, 290, 26));
    }
  }

  parts.push(renderFantasyDetailAccent(recipe.detail, recipe.variant));
  const foregroundSvg = parts.join('');

  return {
    title: FANTASY_TITLES[recipe.subject] ?? 'Magical Scene',
    svgBody: `<g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">${backdropSvg}${foregroundSvg}</g>`,
    foregroundSvg,
    isWide:
      recipe.subject === 'dragon' ||
      recipe.subject === 'phoenix' ||
      recipe.subject === 'unicorn' ||
      recipe.subject === 'castle' ||
      recipe.subject === 'treehouse' ||
      recipe.subject === 'gingerbread_house' ||
      recipe.complexity >= 2,
  };
}
