import {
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

export function renderExtraPilotFeatures(variant: string, cx: number, hy: number, headR: number): string {
  if (variant === 'frog_pilot') {
    return [
      svgCircle(cx - headR * 0.55, hy - headR * 0.82, headR * 0.34),
      svgCircle(cx + headR * 0.55, hy - headR * 0.82, headR * 0.34),
    ].join('');
  }
  if (variant === 'fox_pilot') {
    return [
      svgPath(
        `M${round1(cx - headR * 0.85)} ${round1(hy - headR * 0.25)} L${round1(cx - headR)} ${round1(hy - headR * 1.25)} L${round1(cx - headR * 0.22)} ${round1(hy - headR * 0.8)} Z`
      ),
      svgPath(
        `M${round1(cx + headR * 0.85)} ${round1(hy - headR * 0.25)} L${round1(cx + headR)} ${round1(hy - headR * 1.25)} L${round1(cx + headR * 0.22)} ${round1(hy - headR * 0.8)} Z`
      ),
    ].join('');
  }
  return '';
}

export function renderExtraSpaceSubject(
  subject: string,
  variant: string,
  accessory: string,
  detail: string,
  complexity: number,
  renderPilot: (variant: string, cx: number, cy: number, r: number) => string
): string {
  const cx = 800;
  const parts: string[] = [];

  if (subject === 'hot_air_balloon') {
    parts.push(
      svgPath('M710 645 L735 760 M890 645 L865 760', 'none'),
      svgPath('M800 145 C585 145 525 385 695 645 H905 C1075 385 1015 145 800 145 Z'),
      svgPath('M755 150 Q675 395 745 645 M845 150 Q925 395 855 645', 'none'),
      svgRect(710, 760, 180, 120, 16),
      renderPilot(variant, cx, 705, 58)
    );
    if (accessory === 'striped' || detail === 'waves') {
      parts.push(svgPath('M595 365 Q800 415 1005 365 M635 495 Q800 545 965 495', 'none'));
    }
    if (accessory === 'star_crest' || detail === 'stars') {
      parts.push(svgStar(cx, 330, 52));
    }
    return parts.join('');
  }

  if (subject === 'astronaut') {
    parts.push(
      svgRect(625, 540, 350, 235, 36),
      svgPath('M670 615 C590 735 595 895 685 955 H915 C1005 895 1010 735 930 615 Z'),
      svgEllipse(705, 955, 62, 36),
      svgEllipse(895, 955, 62, 36),
      svgEllipse(565, 685, 44, 92, 38),
      svgEllipse(1035, 685, 44, 92, -38),
      svgCircle(cx, 415, 168),
      svgEllipse(cx, 425, 128, 108),
      renderPilot(variant, cx, 425, 86),
      svgRect(735, 725, 130, 92, 16)
    );
    if (accessory === 'star_crest' || detail === 'stars') {
      parts.push(svgStar(cx, 770, 28));
    } else {
      parts.push(svgHeart(cx, 770, 24));
    }
    if (complexity >= 2) parts.push(svgStar(520, 520, 26), svgStar(1080, 520, 26));
    return parts.join('');
  }

  if (subject === 'space_rover') {
    parts.push(
      svgPath('M965 445 V315', 'none'),
      svgCircle(965, 295, 26),
      svgPath('M615 565 C615 365 965 365 965 565 Z'),
      renderPilot(variant, 790, 485, 76),
      svgRect(515, 555, 570, 185, 34),
      svgCircle(590, 775, 82),
      svgCircle(800, 775, 82),
      svgCircle(1010, 775, 82),
      svgCircle(590, 775, 34),
      svgCircle(800, 775, 34),
      svgCircle(1010, 775, 34)
    );
    if (detail === 'portholes' || accessory === 'classic') {
      parts.push(svgCircle(605, 645, 32), svgCircle(995, 645, 32));
    }
    if (detail === 'stars' || accessory === 'star_crest') {
      parts.push(svgStar(800, 645, 42));
    }
    return parts.join('');
  }

  if (subject === 'biplane') {
    parts.push(
      // Rear tail fin + twin wings + propeller spinner + pilot cockpit
      svgPath('M1025 565 L1135 455 H1215 L1175 605 Z'),
      svgPath('M525 545 C695 495 965 505 1135 585 L1105 685 C935 735 675 725 525 655 Z'),
      svgRect(495, 425, 540, 66, 26),
      svgRect(535, 675, 460, 56, 22),
      svgPath('M615 491 V675 M915 491 V675', 'none'),
      svgEllipse(495, 600, 34, 48),
      svgEllipse(455, 520, 18, 86),
      svgEllipse(455, 680, 18, 86),
      svgCircle(cx - 20, 535, 84),
      renderPilot(variant, cx - 20, 535, 64),
      svgCircle(695, 795, 42),
      svgCircle(895, 795, 42)
    );
    if (detail === 'stars' || accessory === 'star_crest') {
      parts.push(svgStar(1125, 545, 24), svgStar(615, 610, 28));
    }
    return parts.join('');
  }

  // pirate_ship
  parts.push(
    svgPath('M800 710 V220', 'none'),
    svgPath('M800 225 L920 260 L800 295 Z'),
    svgPath('M615 315 Q800 355 985 315 L965 565 Q800 535 635 565 Z'),
    svgStar(800, 440, 48),
    svgPath('M430 680 H1170 L1085 880 H515 Z'),
    svgPath('M485 745 H1115', 'none'),
    svgCircle(cx, 785, 74),
    renderPilot(variant, cx, 785, 56),
    svgCircle(605, 785, 32),
    svgCircle(995, 785, 32)
  );
  if (complexity >= 2) {
    parts.push(svgCuteEyes(800, 440, 16, 7, false), svgSmile(800, 456, 10, false));
  }
  return parts.join('');
}

export function renderVehicleAccessoryDetail(subject: string, accessory: string, detail: string): string {
  const parts: string[] = [];
  if (accessory === 'star_crest') parts.push(svgStar(800, 265, 26));
  if (detail === 'stars' && subject !== 'hot_air_balloon' && subject !== 'astronaut') {
    parts.push(svgStar(440, 285, 26), svgStar(1160, 285, 26));
  }
  if (detail === 'waves') {
    parts.push(svgPath('M355 885 Q425 855 495 885', 'none'), svgPath('M1105 885 Q1175 855 1245 885', 'none'));
  }
  return parts.join('');
}
