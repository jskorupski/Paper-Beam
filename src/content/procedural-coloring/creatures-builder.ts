import type { Prng } from '../../core/prng';
import { renderHeadAccessory, renderSideProp } from './accessories';
import { renderBackdrop } from './backdrops';
import { renderExtraCreature } from './creatures-extra';
import type { ProceduralRecipeV1 } from './recipe';
import type { BuiltProceduralScene } from './svg-bounds';
import {
  type FaceMood,
  P,
  PN,
  pickFaceMood,
  svgCircle,
  svgCuteEyes,
  svgEllipse,
  svgHeart,
  svgRect,
  svgSmile,
  svgStar,
} from './svg-primitives';

const ACCESSORY_NAMES: Record<string, string> = {
  none: '',
  crown: 'Royal ',
  wizard: 'Wizard ',
  bow: 'Sweet ',
  party: 'Party ',
  flower_crown: 'Spring ',
  beanie: 'Cozy ',
  beret: 'Artist ',
};

const SUBJECT_NAMES: Record<string, string> = {
  puppy: 'Puppy',
  kitty: 'Kitty',
  bunny: 'Bunny',
  bear: 'Bear',
  frog: 'Froggy',
  owl: 'Owlet',
  fox: 'Fox',
  panda: 'Panda',
  penguin: 'Penguin',
  elephant: 'Elephant',
};

const PROP_NAMES: Record<string, string> = {
  balloon: ' & Balloon',
  ice_cream: ' & Ice Cream',
  flower_bouquet: ' & Blooms',
  star_wand: ' & Star Wand',
  ladybug_friend: ' & Ladybug',
  gift_box: ' & Surprise Gift',
  kite: ' & Kite',
  giant_brush: ' & Paint Brush',
};

function renderBellyDetail(detail: string, cx: number, cy: number): string {
  if (detail === 'belly_hearts') {
    return [svgEllipse(cx, cy, 108, 122), svgHeart(cx, cy, 48)].join('');
  }
  if (detail === 'belly_stripes') {
    return [
      svgEllipse(cx, cy, 108, 122),
      PN`M${cx - 92} ${cy - 34} Q${cx} ${cy - 14} ${cx + 92} ${cy - 34} M${cx - 104} ${cy + 14} Q${cx} ${cy + 34} ${cx + 104} ${cy + 14} M${cx - 82} ${cy + 62} Q${cx} ${cy + 78} ${cx + 82} ${cy + 62}`,
    ].join('');
  }
  return svgEllipse(cx, cy, 108, 122);
}

function renderSmallWings(cx: number, cy: number): string {
  return [
    P`M${cx - 145} ${cy} C${cx - 320} ${cy - 135} ${cx - 345} ${cy + 55} ${cx - 185} ${cy + 85} Z`,
    P`M${cx + 145} ${cy} C${cx + 320} ${cy - 135} ${cx + 345} ${cy + 55} ${cx + 185} ${cy + 85} Z`,
  ].join('');
}

function renderCreatureBody(
  subject: string,
  variant: string,
  detail: string,
  mood: FaceMood,
  prng: Prng
): {
  svg: string;
  headTopY: number;
  propAnchor: [number, number];
} {
  if (subject === 'fox' || subject === 'panda' || subject === 'penguin' || subject === 'elephant') {
    return renderExtraCreature(subject, variant, detail, mood, prng);
  }
  const cx = 800;
  const isPeek = variant === 'peek';
  const isWave = variant === 'wave' || variant === 'jump';
  const isJump = variant === 'jump';
  const isHug = variant === 'hug_heart';
  const headY = isPeek ? 495 : isJump ? 415 : 440;
  const bodyY = isPeek ? 790 : isJump ? 735 : 770;
  const parts: string[] = [];

  if (detail === 'belly_wings' && subject !== 'owl') {
    parts.push(renderSmallWings(cx, 690));
  }

  // Tail behind body
  if (subject === 'puppy' || subject === 'kitty') {
    const tailDir = prng.nextFloat() < 0.5 ? 1 : -1;
    const tx = cx + 175 * tailDir;
    parts.push(
      subject === 'kitty'
        ? P`M${tx} ${bodyY + 85} C${tx + 170 * tailDir} ${bodyY + 85} ${tx + 215 * tailDir} ${bodyY - 95} ${tx + 145 * tailDir} ${bodyY - 125} C${tx + 95 * tailDir} ${bodyY - 135} ${tx + 115 * tailDir} ${bodyY - 10} ${tx} ${bodyY + 40} Z`
        : P`M${tx} ${bodyY + 70} C${tx + 125 * tailDir} ${bodyY + 25} ${tx + 150 * tailDir} ${bodyY - 75} ${tx + 98 * tailDir} ${bodyY - 95} C${tx + 62 * tailDir} ${bodyY - 105} ${tx + 45 * tailDir} ${bodyY + 10} ${tx - 10 * tailDir} ${bodyY + 45} Z`
    );
  } else if (subject === 'bunny' || subject === 'bear') {
    parts.push(svgCircle(cx - 195, bodyY + 120, 52));
  }

  if (isPeek) {
    // Cozy basket/mound + peeking head & torso + front paws resting on rim
    parts.push(svgEllipse(cx, 725, 195, 175));
    parts.push(P`M440 770 Q800 695 1160 770 L1105 1020 H495 Z`);
    parts.push(svgRect(420, 735, 760, 74, 37));
    parts.push(svgEllipse(635, 768, 66, 44), svgEllipse(965, 768, 66, 44));
    parts.push(PN`M610 784 V808 M660 784 V808 M940 784 V808 M990 784 V808`);
  } else if (subject === 'owl') {
    // Perched owl silhouette with feathered tummy and wing flippers
    parts.push(svgRect(435, 955, 730, 50, 25));
    parts.push(svgEllipse(cx, 710, 225, 250));
    parts.push(
      P`M575 615 C485 675 495 835 585 885 C625 815 625 695 575 615 Z`,
      P`M1025 615 C1115 675 1105 835 1015 885 C975 815 975 695 1025 615 Z`
    );
    parts.push(svgEllipse(cx, 775, 145, 155));
    parts.push(
      PN`M700 725 Q730 755 760 725 M770 725 Q800 755 830 725 M840 725 Q870 755 900 725 M725 795 Q762 825 800 795 Q838 825 875 795`
    );
    parts.push(svgEllipse(720, 962, 48, 28), svgEllipse(880, 962, 48, 28));
  } else {
    // Standing/sitting torso
    parts.push(P`M585 600 C515 730 520 935 645 990 H955 C1080 935 1085 730 1015 600 Z`);
    parts.push(renderBellyDetail(detail, cx, 805));

    // Arms (left waving if `wave`/`jump`, curled if `hug_heart`)
    if (isHug) {
      parts.push(svgHeart(cx, 795, 76), svgEllipse(670, 795, 58, 42, 24), svgEllipse(930, 795, 58, 42, -24));
    } else if (isWave) {
      parts.push(svgEllipse(545, isJump ? 590 : 625, 48, 92, -38));
      if (isJump) parts.push(svgEllipse(1055, 590, 48, 92, 38));
      else parts.push(svgEllipse(955, 810, 48, 95, -10));
    } else {
      parts.push(svgEllipse(645, 810, 48, 95, 10));
      parts.push(svgEllipse(955, 810, 48, 95, -10));
    }

    if (isJump) {
      parts.push(PN`M675 985 Q800 945 925 985`, svgStar(585, 555, 26), svgStar(1015, 555, 26));
    }

    // Feet
    parts.push(svgEllipse(665, 972, 74, 42), svgEllipse(935, 972, 74, 42));
    parts.push(PN`M645 970 V995 M685 970 V995 M915 970 V995 M955 970 V995`);
  }

  // Ears & Head by species
  let headTopY = headY - 175;
  if (subject === 'puppy') {
    parts.push(
      P`M585 ${headY - 85} C440 ${headY - 80} 395 ${headY + 90} 455 ${headY + 195} C505 ${headY + 245} 585 ${headY + 175} 595 ${headY + 80} Z`,
      P`M1015 ${headY - 85} C1160 ${headY - 80} 1205 ${headY + 90} 1145 ${headY + 195} C1095 ${headY + 245} 1015 ${headY + 175} 1005 ${headY + 80} Z`
    );
    parts.push(svgEllipse(cx, headY, 225, 195));
    parts.push(svgEllipse(695, headY - 40, 62, 54, -10));
    parts.push(svgCuteEyes(cx, headY - 35, 98, 28, true, mood));
    parts.push(svgEllipse(cx, headY + 70, 96, 66));
    parts.push(svgSmile(cx, headY + 68, 36, true));
    headTopY = headY - 195;
  } else if (subject === 'kitty') {
    parts.push(
      P`M585 ${headY - 95} L515 ${headY - 265} L695 ${headY - 175} Z`,
      P`M596 ${headY - 115} L548 ${headY - 220} L664 ${headY - 160} Z`,
      P`M1015 ${headY - 95} L1085 ${headY - 265} L905 ${headY - 175} Z`,
      P`M1004 ${headY - 115} L1052 ${headY - 220} L936 ${headY - 160} Z`
    );
    parts.push(svgEllipse(cx, headY, 225, 185));
    parts.push(
      PN`M770 ${headY - 168} V${headY - 125} M800 ${headY - 175} V${headY - 120} M830 ${headY - 168} V${headY - 125}`
    );
    parts.push(svgCuteEyes(cx, headY - 24, 96, 28, true, mood));
    parts.push(svgSmile(cx, headY + 50, 34, true));
    parts.push(
      PN`M625 ${headY + 25} L505 ${headY + 5} M620 ${headY + 55} L495 ${headY + 55} M975 ${headY + 25} L1095 ${headY + 5} M980 ${headY + 55} L1105 ${headY + 55}`
    );
    headTopY = headY - 185;
  } else if (subject === 'bunny') {
    parts.push(
      svgEllipse(695, headY - 225, 52, 138, -10),
      svgEllipse(698, headY - 215, 24, 92, -10),
      svgEllipse(905, headY - 225, 52, 138, 10),
      svgEllipse(902, headY - 215, 24, 92, 10)
    );
    parts.push(svgEllipse(cx, headY + 12, 215, 175));
    parts.push(svgCuteEyes(cx, headY - 18, 90, 26, true, mood));
    parts.push(svgEllipse(cx, headY + 58, 86, 56));
    parts.push(svgSmile(cx, headY + 58, 34, true));
    headTopY = headY - 160;
  } else if (subject === 'bear') {
    parts.push(
      svgCircle(605, headY - 135, 68),
      svgCircle(605, headY - 135, 36),
      svgCircle(995, headY - 135, 68),
      svgCircle(995, headY - 135, 36)
    );
    parts.push(svgEllipse(cx, headY, 228, 192));
    parts.push(svgCuteEyes(cx, headY - 30, 92, 26, false, mood));
    parts.push(svgEllipse(cx, headY + 54, 98, 72));
    parts.push(svgSmile(cx, headY + 54, 34, true));
    headTopY = headY - 190;
  } else if (subject === 'frog') {
    // Big joyful frog with raised eye bumps & rosy cheeks
    parts.push(svgEllipse(cx, headY + 28, 245, 155));
    parts.push(svgCircle(685, headY - 108, 72), svgCircle(915, headY - 108, 72));
    parts.push(svgCuteEyes(cx, headY - 108, 115, 42, true, mood));
    parts.push(svgCircle(635, headY + 35, 32), svgCircle(965, headY + 35, 32));
    parts.push(PN`M685 ${headY + 52} Q800 ${headY + 135} 915 ${headY + 52}`);
    headTopY = headY - 140;
  } else {
    // Owl head integrated smoothly on top of body
    const oY = 475;
    parts.push(
      P`M600 ${oY - 85} L550 ${oY - 185} L675 ${oY - 135} Z`,
      P`M1000 ${oY - 85} L1050 ${oY - 185} L925 ${oY - 135} Z`
    );
    parts.push(svgEllipse(cx, oY, 208, 165));
    parts.push(svgCircle(710, oY - 10, 74), svgCircle(890, oY - 10, 74));
    parts.push(svgCuteEyes(cx, oY - 10, 90, 34, true, mood));
    parts.push(P`M772 ${oY + 25} H828 L800 ${oY + 82} Z`);
    headTopY = oY - 162;
  }

  return {
    svg: parts.join(''),
    headTopY,
    propAnchor: isPeek ? [1235, 695] : [1135, 680],
  };
}

export function buildCreaturesPage(recipe: ProceduralRecipeV1, prng: Prng): BuiltProceduralScene {
  const backdropSvg = renderBackdrop(recipe.backdrop, recipe.complexity, prng);
  const heroParts: string[] = [];

  const mood = pickFaceMood(recipe.seed, recipe.variant);
  const rig = renderCreatureBody(recipe.subject, recipe.variant, recipe.detail, mood, prng);
  heroParts.push(rig.svg);

  // Accessory on head crown socket
  const accScale = recipe.subject === 'frog' ? 0.88 : 1;
  heroParts.push(renderHeadAccessory(recipe.accessory, 800, rig.headTopY, accScale));
  const heroSvg = heroParts.join('');

  // Companion/Prop anchored beside paw (left or right alternating with seed)
  const propOnLeft = recipe.variant === 'wave' || recipe.variant === 'jump' ? false : prng.nextFloat() < 0.35;
  const propX = propOnLeft ? 455 : rig.propAnchor[0];
  const sidePropSvg = renderSideProp(recipe.prop, propX, rig.propAnchor[1], recipe.complexity);
  const propKind =
    recipe.prop === 'balloon' || recipe.prop === 'kite' || recipe.prop === 'star_wand'
      ? 'floating'
      : 'grounded';

  const accWord = ACCESSORY_NAMES[recipe.accessory] ?? '';
  const subjWord = SUBJECT_NAMES[recipe.subject] ?? 'Friend';
  const propWord = recipe.complexity >= 2 ? (PROP_NAMES[recipe.prop] ?? '') : '';
  const peekWord =
    recipe.variant === 'peek'
      ? 'Peeking '
      : recipe.variant === 'jump'
        ? 'Happy '
        : recipe.variant === 'hug_heart'
          ? 'Loving '
          : '';
  const title = `${accWord}${peekWord}${subjWord}${propWord}`.trim();
  const foregroundSvg = heroSvg + sidePropSvg;

  return {
    title,
    backdropSvg,
    svgBody: `<g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">${backdropSvg}${foregroundSvg}</g>`,
    heroSvg,
    sidePropSvg,
    accentSvg: '',
    foregroundSvg,
    isWide: recipe.subject === 'elephant' || recipe.variant === 'peek' || recipe.detail === 'belly_wings',
    grounded: true,
    propKind,
  };
}
