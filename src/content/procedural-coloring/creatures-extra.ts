import type { Prng } from '../../core/prng';
import {
  type FaceMood,
  P,
  PN,
  round1,
  svgCircle,
  svgCuteEyes,
  svgEllipse,
  svgHeart,
  svgPath,
  svgRect,
  svgSmile,
  svgStar,
} from './svg-primitives';

function renderPoseExtras(variant: string, cx: number): string {
  if (variant === 'jump') {
    return [
      PN`M${cx - 125} 985 Q${cx} 945 ${cx + 125} 985`,
      svgStar(cx - 210, 560, 26),
      svgStar(cx + 210, 560, 26),
    ].join('');
  }
  if (variant === 'hug_heart') {
    return [svgHeart(cx, 795, 76), svgEllipse(665, 795, 58, 42, 24), svgEllipse(935, 795, 58, 42, -24)].join(
      ''
    );
  }
  return '';
}

export function renderExtraCreature(
  subject: string,
  variant: string,
  detail: string,
  mood: FaceMood,
  prng: Prng
): { svg: string; headTopY: number; propAnchor: [number, number] } {
  const cx = 800;
  const isPeek = variant === 'peek';
  const isWave = variant === 'wave' || variant === 'jump';
  const isJump = variant === 'jump';
  const headY = isPeek ? 495 : isJump ? 415 : 445;
  const bodyY = isPeek ? 790 : isJump ? 735 : 770;
  const parts: string[] = [];

  if (detail === 'belly_wings') {
    parts.push(P`M655 690 C480 555 455 745 615 775 Z`, P`M945 690 C1120 555 1145 745 985 775 Z`);
  }

  if (subject === 'fox') {
    const tailDir = prng.nextFloat() < 0.5 ? 1 : -1;
    const tx = cx + 170 * tailDir;
    parts.push(
      P`M${tx} ${bodyY + 80} C${tx + 215 * tailDir} ${bodyY + 60} ${tx + 245 * tailDir} ${bodyY - 125} ${tx + 125 * tailDir} ${bodyY - 155} C${tx + 55 * tailDir} ${bodyY - 150} ${tx + 45 * tailDir} ${bodyY - 10} ${tx - 10 * tailDir} ${bodyY + 35} Z`,
      PN`M${tx + 95 * tailDir} ${bodyY - 110} Q${tx + 150 * tailDir} ${bodyY - 105} ${tx + 185 * tailDir} ${bodyY - 68}`
    );
  } else if (subject === 'panda') {
    parts.push(svgCircle(cx - 195, bodyY + 110, 48));
  }

  if (subject === 'penguin') {
    parts.push(
      svgPath(
        isWave
          ? 'M595 620 C455 520 420 620 535 725 C575 745 605 690 595 620 Z'
          : 'M595 625 C475 705 495 855 595 855 C625 815 625 700 595 625 Z'
      ),
      svgPath(
        isJump
          ? 'M1005 620 C1145 520 1180 620 1065 725 C1025 745 995 690 1005 620 Z'
          : 'M1005 625 C1125 705 1105 855 1005 855 C975 815 975 700 1005 625 Z'
      ),
      svgEllipse(cx, bodyY - 45, 225, 265),
      P`M635 ${bodyY - 145} Q715 ${bodyY - 220} 800 ${bodyY - 165} Q885 ${bodyY - 220} 965 ${bodyY - 145} C1010 ${bodyY + 25} 945 ${bodyY + 185} 800 ${bodyY + 195} C655 ${bodyY + 185} 590 ${bodyY + 25} 635 ${bodyY - 145} Z`,
      svgEllipse(695, bodyY + 215, 72, 34),
      svgEllipse(905, bodyY + 215, 72, 34),
      PN`M785 455 Q800 390 835 415 M770 462 Q760 405 735 425`,
      svgCuteEyes(cx, 540, 82, 26, true, mood),
      P`M760 578 H840 L800 628 Z`,
      renderPoseExtras(variant, cx)
    );
    if (detail === 'belly_hearts') parts.push(svgHeart(cx, bodyY + 35, 48));
    if (detail === 'belly_stripes') {
      parts.push(svgRect(645, 620, 310, 44, 18), P`M855 664 V755 H915 V664 Z`);
    }
    return { svg: parts.join(''), headTopY: 455, propAnchor: [1185, 725] };
  }

  if (subject === 'elephant') {
    const bellyY = bodyY + 10;
    parts.push(
      PN`M1015 805 Q1135 845 1145 775`,
      svgEllipse(1145, 775, 26, 16, -20),
      P`M585 600 C510 735 515 935 645 985 H955 C1085 935 1090 735 1015 600 Z`,
      svgEllipse(cx, bellyY, 118, 128),
      svgEllipse(665, 965, 74, 42),
      svgEllipse(935, 965, 74, 42),
      svgEllipse(640, 800, 48, 92, 12),
      svgEllipse(960, 800, 48, 92, -12),
      // Wide gentle elephant ears
      P`M595 ${headY - 85} C395 ${headY - 125} 345 ${headY + 115} 505 ${headY + 165} C565 ${headY + 175} 605 ${headY + 85} 605 ${round1(headY)} Z`,
      P`M1005 ${headY - 85} C1205 ${headY - 125} 1255 ${headY + 115} 1095 ${headY + 165} C1035 ${headY + 175} 995 ${headY + 85} 995 ${round1(headY)} Z`,
      svgEllipse(cx, headY, 215, 195),
      svgCuteEyes(cx, headY - 38, 94, 28, true, mood),
      // Happy curled trunk
      P`M758 ${headY + 15} C735 ${headY + 135} 675 ${headY + 185} 595 ${headY + 155} C550 ${headY + 135} 575 ${headY + 82} 615 ${headY + 105} C655 ${headY + 125} 715 ${headY + 85} 735 ${headY + 15} Z`,
      renderPoseExtras(variant, cx)
    );
    if (detail === 'belly_hearts') parts.push(svgHeart(cx, bellyY, 44));
    return { svg: parts.join(''), headTopY: headY - 190, propAnchor: [1175, 705] };
  }

  // Shared torso/peek body for fox & panda
  if (isPeek) {
    parts.push(
      P`M440 770 Q800 695 1160 770 L1105 1020 H495 Z`,
      svgRect(420, 735, 760, 74, 37),
      svgEllipse(635, 768, 66, 44),
      svgEllipse(965, 768, 66, 44)
    );
  } else {
    parts.push(
      P`M585 ${bodyY - 170} C515 ${bodyY - 40} 520 ${bodyY + 165} 645 ${bodyY + 220} H955 C1080 ${bodyY + 165} 1085 ${bodyY - 40} 1015 ${bodyY - 170} Z`,
      svgEllipse(cx, bodyY + 35, 108, 122),
      isWave ? svgEllipse(545, bodyY - 145, 48, 92, -38) : svgEllipse(645, bodyY + 40, 48, 95, 10),
      svgEllipse(955, bodyY + 40, 48, 95, -10),
      svgEllipse(665, bodyY + 202, 74, 42),
      svgEllipse(935, bodyY + 202, 74, 42),
      renderPoseExtras(variant, cx)
    );
    if (detail === 'belly_hearts') parts.push(svgHeart(cx, bodyY + 35, 44));
  }

  if (subject === 'fox') {
    parts.push(
      P`M595 ${headY - 85} L520 ${headY - 255} L710 ${headY - 165} Z`,
      P`M605 ${headY - 108} L552 ${headY - 210} L680 ${headY - 150} Z`,
      P`M1005 ${headY - 85} L1080 ${headY - 255} L890 ${headY - 165} Z`,
      P`M995 ${headY - 108} L1048 ${headY - 210} L920 ${headY - 150} Z`,
      P`M570 ${headY + 20} C520 ${headY - 135} 685 ${headY - 190} 800 ${headY - 185} C915 ${headY - 190} 1080 ${headY - 135} 1030 ${headY + 20} L1070 ${headY + 55} Q935 ${headY + 175} 800 ${headY + 165} Q665 ${headY + 175} 530 ${headY + 55} Z`,
      PN`M575 ${headY + 40} Q685 ${headY + 25} 800 ${headY + 95} Q915 ${headY + 25} 1025 ${headY + 40}`,
      svgCuteEyes(cx, headY - 24, 96, 27, true, mood),
      svgSmile(cx, headY + 75, 34, true)
    );
    return { svg: parts.join(''), headTopY: headY - 185, propAnchor: isPeek ? [1235, 695] : [1140, 680] };
  }

  // Panda head with iconic cheek patches & round bear ears
  parts.push(
    svgCircle(600, headY - 135, 70),
    svgCircle(1000, headY - 135, 70),
    svgEllipse(cx, headY, 232, 192),
    svgEllipse(700, headY - 22, 58, 48, -20),
    svgEllipse(900, headY - 22, 58, 48, 20),
    svgCuteEyes(cx, headY - 24, 96, 26, false, mood),
    svgSmile(cx, headY + 62, 34, true)
  );
  return { svg: parts.join(''), headTopY: headY - 190, propAnchor: isPeek ? [1235, 695] : [1140, 680] };
}
