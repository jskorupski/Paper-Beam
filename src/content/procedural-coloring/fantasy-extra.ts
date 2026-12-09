import {
  type FaceMood,
  svgCircle,
  svgCrescent,
  svgCuteEyes,
  svgEllipse,
  svgFlower,
  svgHeart,
  svgPath,
  svgRect,
  svgSmile,
  svgSparkle,
  svgStar,
} from './svg-primitives';

export function renderExtraFantasySubject(
  subject: string,
  variant: string,
  detail: string,
  mood: FaceMood,
  complexity: number
): { svg: string; headTopY: number; propPos: [number, number] } {
  const cx = 800;
  const parts: string[] = [];

  if (subject === 'mermaid') {
    // Sweeping scalloped tail + sea rock perch + flowing wavy hair + joyful smiling merfolk
    parts.push(
      svgPath('M525 895 Q765 815 1035 905 L1005 1015 H555 Z'),
      svgPath(
        'M675 725 C645 865 715 955 865 955 C1010 955 1120 895 1165 785 C1085 835 995 855 915 845 C865 840 855 775 865 725 Z'
      ),
      svgPath(
        'M1145 795 C1215 725 1305 745 1290 835 C1245 820 1205 835 1175 865 C1225 875 1275 915 1235 975 C1155 955 1115 885 1145 795 Z'
      ),
      svgPath('M715 815 Q800 845 895 815 M765 875 Q875 905 975 865', 'none'),
      svgPath('M710 535 C685 605 685 695 700 745 H900 C915 695 915 605 890 535 Z'),
      svgEllipse(745, 620, 44, 28, -12),
      svgEllipse(855, 620, 44, 28, 12),
      svgPath('M695 570 L565 655', 'none'),
      svgPath('M905 570 L1035 645', 'none'),
      svgPath('M615 395 C520 445 505 605 570 675 C625 655 655 555 660 475 Z'),
      svgPath('M985 395 C1080 445 1095 605 1030 675 C975 655 945 555 940 475 Z'),
      svgCircle(cx, 415, 138),
      svgPath('M665 385 Q745 305 805 345 Q875 305 935 385', 'none'),
      svgCuteEyes(cx, 415, 58, 22, true, mood),
      svgSmile(cx, 468, 28, false),
      svgFlower(915, 340, 0.85, 5)
    );
    if (detail === 'hearts') parts.push(svgHeart(cx, 695, 24));
    if (variant === 'starry' || complexity >= 2) parts.push(svgStar(1055, 640, 26));
    return { svg: parts.join(''), headTopY: 278, propPos: [415, 765] };
  }

  if (subject === 'phoenix') {
    // Flame tail plumes + outstretched feathered wings + royal crest + proud head
    parts.push(
      svgPath(
        'M745 815 C645 935 555 995 620 1030 C715 1030 765 925 800 845 C835 925 885 1030 980 1030 C1045 995 955 935 855 815 Z'
      ),
      svgPath('M635 585 C425 415 285 485 335 645 C395 620 445 665 485 715 C535 695 575 725 615 755 Z'),
      svgPath(
        'M965 585 C1175 415 1315 485 1265 645 C1205 620 1155 665 1115 715 C1065 695 1025 725 985 755 Z'
      ),
      svgEllipse(cx, 695, 165, 205),
      svgPath('M735 285 L715 185 L775 245 L800 155 L825 245 L885 185 L865 285 Z'),
      svgCircle(cx, 395, 138),
      svgCuteEyes(cx, 380, 62, 24, true, mood),
      svgPath('M770 412 H830 L800 468 Z'),
      svgEllipse(cx, 695, 92, 122)
    );
    if (detail === 'hearts') parts.push(svgHeart(cx, 695, 42));
    else parts.push(svgStar(cx, 695, 44));
    return { svg: parts.join(''), headTopY: 255, propPos: [1235, 795] };
  }

  if (subject === 'gnome_wizard') {
    // Cozy jolly bearded gnome holding belt buckle & friendly smile
    parts.push(
      svgEllipse(695, 965, 68, 40),
      svgEllipse(905, 965, 68, 40),
      svgPath('M595 610 C530 745 535 915 625 945 H975 C1065 915 1070 745 1005 610 Z'),
      svgPath('M555 755 H1045', 'none'),
      svgRect(755, 725, 90, 62, 12),
      svgEllipse(565, 715, 46, 86, 26),
      svgEllipse(1035, 715, 46, 86, -26),
      svgCircle(cx, 445, 165),
      svgPath('M615 485 C585 655 685 775 800 795 C915 775 1015 655 985 485 Z'),
      svgCuteEyes(cx, 425, 64, 24, false, mood),
      svgEllipse(cx, 475, 40, 32),
      svgSmile(cx, 520, 32, false)
    );
    if (variant === 'starry') parts.push(svgStar(705, 865, 24), svgStar(895, 865, 24));
    return { svg: parts.join(''), headTopY: 280, propPos: [1185, 725] };
  }

  // gingerbread_house
  parts.push(
    svgRect(990, 265, 90, 145, 10),
    svgHeart(1035, 200, 24),
    svgRect(515, 535, 570, 445, 24),
    svgPath('M435 545 L800 250 L1165 545 Z'),
    svgPath(
      'M445 545 Q505 595 565 545 Q625 595 685 545 Q745 595 800 545 Q855 595 915 545 Q975 595 1035 545 Q1095 595 1155 545',
      'none'
    ),
    svgRect(535, 555, 54, 425, 18),
    svgRect(1011, 555, 54, 425, 18),
    svgPath('M710 980 V760 A90 90 0 0 1 890 760 V980 Z'),
    svgHeart(800, 845, 36),
    svgCircle(660, 725, 48),
    svgCircle(940, 725, 48),
    svgCircle(800, 425, 54),
    svgPath('M800 371 V479 M746 425 H854', 'none'),
    svgCircle(605, 465, 28),
    svgCircle(995, 465, 28)
  );
  if (variant === 'starry') parts.push(svgCrescent(800, 185, 32));
  if (detail === 'banners' || complexity >= 2) {
    parts.push(svgFlower(445, 965, 0.85, 5), svgFlower(1155, 965, 0.85, 5));
  }
  return { svg: parts.join(''), headTopY: 250, propPos: [1255, 845] };
}

export function renderFantasyDetailAccent(detail: string, variant: string): string {
  const parts: string[] = [];
  if (detail === 'banners') {
    parts.push(
      svgPath('M235 245 Q395 315 545 250', 'none'),
      svgPath('M330 278 L362 332 L398 282 Z'),
      svgPath('M432 280 L466 332 L496 270 Z'),
      svgPath('M1055 250 Q1205 315 1365 245', 'none'),
      svgPath('M1104 270 L1134 332 L1168 280 Z'),
      svgPath('M1202 282 L1238 332 L1270 278 Z')
    );
  } else if (detail === 'sparkles') {
    parts.push(svgSparkle(360, 275, 28), svgSparkle(1240, 275, 28), svgStar(800, 96, 28));
  } else if (detail === 'hearts') {
    parts.push(svgHeart(390, 320, 26), svgHeart(1210, 320, 26));
  }
  if (variant === 'starry') {
    parts.push(svgSparkle(470, 235, 22), svgSparkle(1130, 235, 22));
  }
  return parts.join('');
}
