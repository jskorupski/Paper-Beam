import type { Prng } from '../../core/prng';
import { renderSideProp } from './accessories';
import { renderBackdrop } from './backdrops';
import type { ProceduralRecipeV1 } from './recipe';
import {
  renderExtraPilotFeatures,
  renderExtraSpaceSubject,
  renderVehicleAccessoryDetail,
} from './space-extra';
import type { BuiltProceduralScene } from './svg-bounds';
import {
  P,
  PN,
  svgCircle,
  svgCloud,
  svgCuteEyes,
  svgEllipse,
  svgHeart,
  svgRect,
  svgSmile,
  svgStar,
} from './svg-primitives';

const VEHICLE_NAMES: Record<string, string> = {
  rocket: 'Rocket Ship',
  ufo: 'Flying Saucer',
  submarine: 'Ocean Submarine',
  train: 'Adventure Train',
  sailboat: 'Sunny Sailboat',
  hot_air_balloon: 'Sky Balloon',
  astronaut: 'Space Explorer',
  space_rover: 'Moon Rover',
  biplane: 'Cloud Biplane',
  pirate_ship: 'Starlight Ship',
};

const PILOT_NAMES: Record<string, string> = {
  kitty_pilot: 'Captain Kitty',
  puppy_pilot: 'Captain Puppy',
  bunny_pilot: 'Captain Bunny',
  alien_pilot: 'Space Alien',
  bear_pilot: 'Captain Bear',
  frog_pilot: 'Captain Froggy',
  fox_pilot: 'Captain Fox',
};

function renderPilotInWindow(variant: string, cx: number, cy: number, r: number): string {
  const parts: string[] = [svgCircle(cx, cy, r)];
  const headR = r * 0.56;
  const hy = cy + r * 0.14;

  if (variant === 'kitty_pilot') {
    parts.push(
      P`M${cx - headR * 0.85} ${hy - headR * 0.3} L${cx - headR * 0.95} ${hy - headR * 1.25} L${cx - headR * 0.25} ${hy - headR * 0.8} Z`,
      P`M${cx + headR * 0.85} ${hy - headR * 0.3} L${cx + headR * 0.95} ${hy - headR * 1.25} L${cx + headR * 0.25} ${hy - headR * 0.8} Z`
    );
  } else if (variant === 'puppy_pilot') {
    parts.push(
      svgEllipse(cx - headR * 0.9, hy + 4, headR * 0.28, headR * 0.52, 16),
      svgEllipse(cx + headR * 0.9, hy + 4, headR * 0.28, headR * 0.52, -16)
    );
  } else if (variant === 'bunny_pilot') {
    parts.push(
      svgEllipse(cx - headR * 0.42, hy - headR * 1.05, headR * 0.22, headR * 0.58, -8),
      svgEllipse(cx + headR * 0.42, hy - headR * 1.05, headR * 0.22, headR * 0.58, 8)
    );
  } else if (variant === 'alien_pilot') {
    parts.push(
      PN`M${cx} ${hy - headR * 0.85} V${hy - headR * 1.38}`,
      svgCircle(cx, hy - headR * 1.44, headR * 0.18)
    );
  } else if (variant === 'frog_pilot' || variant === 'fox_pilot') {
    parts.push(renderExtraPilotFeatures(variant, cx, hy, headR));
  } else {
    parts.push(
      svgCircle(cx - headR * 0.72, hy - headR * 0.72, headR * 0.3),
      svgCircle(cx + headR * 0.72, hy - headR * 0.72, headR * 0.3)
    );
  }

  parts.push(svgCircle(cx, hy, headR));
  parts.push(svgCuteEyes(cx, hy - 4, headR * 0.42, headR * 0.19, false));
  if (variant === 'alien_pilot') {
    parts.push(svgCircle(cx, hy - headR * 0.34, headR * 0.14));
  }
  parts.push(svgSmile(cx, hy + headR * 0.24, headR * 0.26, variant !== 'alien_pilot'));
  return parts.join('');
}

function renderSpaceProp(prop: string, complexity: number): string {
  if (prop === 'saturn_buddy') {
    return [
      svgCircle(1235, 445, 76),
      svgEllipse(1235, 450, 140, 32, -20, 'none'),
      svgCuteEyes(1235, 438, 28, 12, false),
      svgSmile(1235, 466, 16, false),
    ].join('');
  }
  if (prop === 'moon_flag') {
    return [PN`M1230 925 V735`, P`M1230 735 L1360 775 L1230 818 Z`, svgStar(1275, 776, 20)].join('');
  }
  if (prop === 'comet') {
    return [PN`M325 460 Q405 395 485 375 M305 510 Q385 455 465 440`, svgStar(505, 405, 46)].join('');
  }
  if (prop === 'balloon_bunch') {
    return renderSideProp('balloon', 1245, 450, complexity as 1 | 2 | 3);
  }
  if (prop === 'fish_school') {
    return renderSideProp('fish_friends', 1235, 585, complexity as 1 | 2 | 3);
  }
  if (prop === 'shooting_star') {
    return [PN`M1125 385 Q1220 335 1335 300 M1155 435 Q1245 395 1355 370`, svgStar(1105, 405, 44)].join('');
  }
  if (prop === 'floating_planet') {
    return [svgCircle(1245, 465, 68), svgEllipse(1245, 470, 122, 26, 16, 'none')].join('');
  }
  return [svgStar(420, 445, 36), svgHeart(1195, 465, 32)].join('');
}

export function buildSpaceAdventurePage(recipe: ProceduralRecipeV1, prng: Prng): BuiltProceduralScene {
  const backdropSvg = renderBackdrop(recipe.backdrop, recipe.complexity, prng);
  const parts: string[] = [];
  const cx = 800;

  if (
    recipe.subject === 'hot_air_balloon' ||
    recipe.subject === 'astronaut' ||
    recipe.subject === 'space_rover' ||
    recipe.subject === 'biplane' ||
    recipe.subject === 'pirate_ship'
  ) {
    parts.push(
      renderExtraSpaceSubject(
        recipe.subject,
        recipe.variant,
        recipe.accessory,
        recipe.detail,
        recipe.complexity,
        renderPilotInWindow
      )
    );
  } else if (recipe.subject === 'rocket') {
    // Blast-off cloud plumes + fins + rocket fuselage + stripes + pilot window
    parts.push(
      svgCloud(cx - 125, 920, 0.85),
      svgCloud(cx + 125, 920, 0.85),
      svgCloud(cx, 955, 1.05),
      P`M735 795 Q800 945 865 795 Z`,
      P`M660 640 L525 805 H680 Z`,
      P`M940 640 L1075 805 H920 Z`,
      P`M790 665 L770 815 H830 L810 665 Z`,
      P`M800 185 C630 315 620 585 675 795 H925 C980 585 970 315 800 185 Z`,
      PN`M694 340 Q800 375 906 340 M668 690 Q800 725 932 690`
    );
    if (recipe.complexity >= 2 || recipe.accessory === 'striped') {
      parts.push(PN`M655 615 Q800 645 945 615`);
    }
    parts.push(svgCircle(cx, 505, 114));
    parts.push(renderPilotInWindow(recipe.variant, cx, 505, 86));
  } else if (recipe.subject === 'ufo') {
    // Glass bubble cockpit + flying saucer hull + lights + starry beam
    parts.push(
      P`M640 645 L515 955 H1085 L960 645 Z`,
      svgStar(705, 825, 32),
      svgStar(895, 825, 32),
      svgHeart(800, 755, 30),
      svgEllipse(cx, 555, 295, 118),
      svgEllipse(cx, 555, 215, 62),
      svgCircle(590, 560, 26),
      svgCircle(800, 595, 26),
      svgCircle(1010, 560, 26),
      P`M625 495 C625 275 975 275 975 495 C900 520 700 520 625 495 Z`,
      renderPilotInWindow(recipe.variant, cx, 405, 92)
    );
    if (recipe.complexity >= 2) {
      parts.push(svgCircle(685, 582, 22), svgCircle(915, 582, 22));
    }
  } else if (recipe.subject === 'submarine') {
    // Periscope + conning tower + yellow-sub style hull + rudder + porthole pilot + front searchlight
    parts.push(
      P`M785 375 V260 H875`,
      svgRect(865, 238, 42, 44, 10),
      P`M705 460 V365 H895 V460 Z`,
      P`M430 615 L360 545 V695 L430 635 Z`,
      svgEllipse(cx, 625, 335, 175),
      PN`M525 545 Q800 500 1075 545 M525 710 Q800 755 1075 710`,
      svgCircle(cx - 50, 625, 106),
      renderPilotInWindow(recipe.variant, cx - 50, 625, 80),
      svgCircle(965, 625, 58),
      svgCircle(965, 625, 34)
    );
    if (recipe.complexity >= 2) {
      parts.push(svgCircle(580, 625, 42));
    }
  } else if (recipe.subject === 'train') {
    // Smokestack + boiler + cab + pilot in cab window + 3 wheels + track
    parts.push(
      PN`M340 915 H1200`,
      svgRect(450, 425, 96, 130, 12),
      svgCloud(490, 325, 0.72),
      svgCloud(610, 240, 0.9),
      svgRect(435, 550, 385, 225, 26),
      svgRect(780, 405, 315, 370, 22),
      P`M745 405 L938 325 L1130 405 Z`,
      P`M435 775 L355 865 H480 Z`,
      svgRect(435, 765, 680, 56, 20),
      svgCircle(938, 565, 108),
      renderPilotInWindow(recipe.variant, 938, 565, 84),
      svgCircle(540, 845, 68),
      svgCircle(725, 845, 68),
      svgCircle(940, 825, 90),
      svgCircle(940, 825, 38),
      svgCircle(540, 845, 24),
      svgCircle(725, 845, 24)
    );
    if (recipe.complexity >= 2) {
      parts.push(PN`M570 550 V765 M690 550 V765`);
    }
  } else {
    // sailboat sitting proudly above the wave line
    parts.push(
      PN`M800 725 V205`,
      P`M800 205 L920 245 L800 285 Z`,
      P`M780 295 Q555 425 495 695 H780 Z`,
      P`M825 345 Q1025 475 1065 695 H825 Z`,
      svgStar(670, 535, 42),
      P`M430 695 H1170 L1075 880 H525 Z`,
      PN`M468 770 H1132`,
      svgCircle(cx, 785, 72),
      renderPilotInWindow(recipe.variant, cx, 785, 54)
    );
  }

  const heroSvg = parts.join('');
  const propRaw = renderSpaceProp(recipe.prop, recipe.complexity);
  const isPairAccentProp = recipe.prop === 'rainbow_trail';
  const sidePropSvg = isPairAccentProp ? '' : propRaw;
  const accentSvg =
    renderVehicleAccessoryDetail(recipe.subject, recipe.accessory, recipe.detail) +
    (isPairAccentProp ? propRaw : '');
  const title = `${PILOT_NAMES[recipe.variant] ?? 'Explorer'}'s ${VEHICLE_NAMES[recipe.subject] ?? 'Adventure'}`;
  const foregroundSvg = heroSvg + accentSvg + sidePropSvg;
  const grounded =
    recipe.subject === 'train' ||
    recipe.subject === 'astronaut' ||
    recipe.subject === 'space_rover' ||
    recipe.subject === 'sailboat' ||
    recipe.subject === 'pirate_ship' ||
    recipe.subject === 'rocket';
  const propKind = recipe.prop === 'moon_flag' ? 'grounded' : 'floating';

  return {
    title,
    backdropSvg,
    svgBody: `<g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">${backdropSvg}${foregroundSvg}</g>`,
    heroSvg,
    sidePropSvg,
    accentSvg,
    foregroundSvg,
    isWide:
      recipe.subject === 'train' ||
      recipe.subject === 'pirate_ship' ||
      recipe.subject === 'sailboat' ||
      recipe.subject === 'submarine' ||
      recipe.subject === 'biplane',
    grounded,
    propKind,
  };
}
