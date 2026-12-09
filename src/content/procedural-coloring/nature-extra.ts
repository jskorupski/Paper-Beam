import {
  type FaceMood,
  round1,
  svgCircle,
  svgCuteEyes,
  svgEllipse,
  svgFlower,
  svgHeart,
  svgPath,
  svgSmile,
  svgStar,
} from './svg-primitives';

export function renderExtraNatureSubject(
  subject: string,
  variant: string,
  detail: string,
  mood: FaceMood,
  complexity: number
): { svg: string; headX: number; headTopY: number; propPos: [number, number] } {
  const cx = 800;
  const parts: string[] = [];

  if (subject === 'dolphin') {
    parts.push(
      // Dorsal fin + arched leaping dolphin + tail fluke + pectoral fin
      svgPath('M780 415 C805 305 905 285 885 435 Z'),
      svgPath(
        'M425 710 C425 465 695 360 925 455 C1075 515 1135 675 1075 795 L1005 745 C1015 625 915 545 775 565 C655 585 575 695 495 735 C455 745 435 725 425 710 Z'
      ),
      svgPath(
        'M1035 765 C1135 755 1215 815 1175 875 C1115 845 1080 835 1055 830 C1075 865 1110 925 1045 965 C985 915 995 825 1035 765 Z'
      ),
      svgPath('M665 625 C615 705 645 795 725 755 C745 715 725 655 665 625 Z'),
      svgPath('M545 645 Q695 575 865 615', 'none'),
      svgCircle(565, 575, 26),
      svgCircle(569, 577, 10, '#2B241D', true),
      svgPath('M455 685 Q520 715 575 680', 'none'),
      // Water splash arc beneath
      svgPath('M495 855 Q645 795 795 855 Q915 795 1015 855', 'none'),
      svgCircle(605, 815, 16),
      svgCircle(885, 815, 16)
    );
    if (detail === 'mosaic' || detail === 'bands') {
      parts.push(svgStar(815, 505, 26), svgCircle(940, 565, 20));
    }
    if (variant === 'playful' || complexity >= 2) {
      parts.push(svgHeart(675, 365, 24));
    }
    return { svg: parts.join(''), headX: 635, headTopY: 425, propPos: [1255, 765] };
  }

  if (subject === 'seahorse') {
    parts.push(
      svgPath('M885 495 C995 455 1045 555 965 635 C1035 665 1005 745 905 725 Z'),
      svgPath('M735 285 L775 215 L815 265 L865 205 L885 285 Z'),
      svgPath(
        'M675 405 L565 435 C545 445 545 485 575 485 L685 475 C675 575 670 675 725 775 C785 885 885 925 915 855 C935 805 885 775 850 805 C830 825 855 855 870 845 C845 875 795 835 770 765 C845 715 925 585 885 415 C875 305 715 275 675 405 Z'
      ),
      svgPath('M715 545 Q775 565 835 545 M725 615 Q785 635 845 615 M735 685 Q790 705 840 685', 'none'),
      svgCircle(765, 385, 28),
      svgCircle(769, 387, 10, '#2B241D', true),
      svgCircle(815, 435, 18)
    );
    if (detail === 'mosaic' || complexity >= 2) {
      parts.push(svgCircle(745, 770, 14), svgCircle(795, 815, 14));
    }
    return { svg: parts.join(''), headX: 795, headTopY: 235, propPos: [1225, 775] };
  }

  if (subject === 'bumblebee') {
    // Giant round wings + fuzzy smiling striped bumblebee hovering over garden bloom
    parts.push(
      svgPath('M755 515 C645 275 375 305 405 485 C430 615 620 625 755 565 Z'),
      svgPath('M845 515 C955 275 1225 305 1195 485 C1170 615 980 625 845 565 Z'),
      svgEllipse(cx, 665, 215, 155),
      svgPath('M685 535 V795 M765 512 V818 M845 512 V818 M925 535 V795', 'none'),
      svgPath('M1015 665 L1075 645 L1015 685 Z'),
      svgCircle(635, 585, 138),
      svgPath('M585 455 Q535 355 475 365 M655 450 Q665 345 725 355', 'none'),
      svgCircle(472, 365, 22),
      svgCircle(725, 355, 22),
      svgCuteEyes(635, 565, 46, 22, true, mood),
      svgSmile(635, 618, 28, false),
      svgFlower(615, 925, 1.35, 6),
      svgFlower(985, 935, 1.15, 5)
    );
    if (detail === 'petals' || detail === 'mandala') {
      parts.push(svgHeart(535, 465, 28), svgHeart(1065, 465, 28));
    }
    return { svg: parts.join(''), headX: 635, headTopY: 448, propPos: [1255, 765] };
  }

  // bronto_dino
  parts.push(
    svgEllipse(740, 920, 48, 88),
    svgEllipse(965, 920, 48, 88),
    svgPath(
      'M675 565 C655 745 725 905 905 905 C1065 905 1165 815 1235 845 C1195 765 1105 715 1005 645 C935 595 825 605 755 615 C740 535 735 455 715 395 C695 335 555 315 535 405 C515 475 605 515 675 495 Z'
    ),
    svgCircle(615, 405, 88),
    svgCuteEyes(615, 390, 38, 18, true, mood),
    svgSmile(615, 435, 24, false),
    svgCircle(865, 715, 40),
    svgCircle(965, 765, 32),
    svgCircle(795, 795, 28),
    svgPath(`M785 ${round1(700)} Q865 735 945 700`, variant === 'swirl' ? 'none' : 'none')
  );
  if (detail === 'mandala' || complexity >= 2) {
    parts.push(svgFlower(865, 715, 0.72, 5));
  }
  return { svg: parts.join(''), headX: 615, headTopY: 315, propPos: [415, 815] };
}
