import type { Prng } from '../../core/prng';
import type { ColoringComplexity } from '../../core/types';
import type { ProceduralBackdropId } from './recipe';
import {
  round1,
  svgCircle,
  svgCloud,
  svgCrescent,
  svgEllipse,
  svgFlower,
  svgPath,
  svgSparkle,
  svgStar,
  svgToadstool,
} from './svg-primitives';

function sunWithRays(cx: number, cy: number, r: number, rayCount = 8): string {
  const parts: string[] = [svgCircle(cx, cy, r)];
  for (let i = 0; i < rayCount; i++) {
    const a = (i * Math.PI * 2) / rayCount;
    const x1 = cx + Math.cos(a) * (r + 14);
    const y1 = cy + Math.sin(a) * (r + 14);
    const x2 = cx + Math.cos(a) * (r + 38);
    const y2 = cy + Math.sin(a) * (r + 38);
    parts.push(svgPath(`M${round1(x1)} ${round1(y1)} L${round1(x2)} ${round1(y2)}`, 'none'));
  }
  return parts.join('');
}

function kelpFrond(baseX: number, baseY: number, height: number, lean: number): string {
  const topY = baseY - height;
  const midY = baseY - height * 0.52;
  return svgPath(
    `M${round1(baseX - 18)} ${round1(baseY)} ` +
      `C${round1(baseX - 38 + lean * 0.4)} ${round1(midY)} ${round1(baseX - 12 + lean)} ${round1(topY + 45)} ${round1(baseX + lean)} ${round1(topY)} ` +
      `C${round1(baseX + 34 + lean)} ${round1(topY + 35)} ${round1(baseX + 32 + lean * 0.5)} ${round1(midY + 15)} ${round1(baseX + 18)} ${round1(baseY)} Z`
  );
}

function coralBranch(baseX: number, baseY: number, dir: 1 | -1): string {
  const d = dir;
  return svgPath(
    `M${round1(baseX - 24)} ${round1(baseY)} ` +
      `C${round1(baseX - 30)} ${round1(baseY - 90)} ${round1(baseX - 88 * d)} ${round1(baseY - 125)} ${round1(baseX - 74 * d)} ${round1(baseY - 185)} ` +
      `C${round1(baseX - 65 * d)} ${round1(baseY - 215)} ${round1(baseX - 30 * d)} ${round1(baseY - 205)} ${round1(baseX - 26 * d)} ${round1(baseY - 140)} ` +
      `C${round1(baseX - 10 * d)} ${round1(baseY - 185)} ${round1(baseX - 8 * d)} ${round1(baseY - 255)} ${round1(baseX + 18 * d)} ${round1(baseY - 260)} ` +
      `C${round1(baseX + 46 * d)} ${round1(baseY - 255)} ${round1(baseX + 38 * d)} ${round1(baseY - 185)} ${round1(baseX + 26 * d)} ${round1(baseY - 140)} ` +
      `C${round1(baseX + 54 * d)} ${round1(baseY - 180)} ${round1(baseX + 86 * d)} ${round1(baseY - 165)} ${round1(baseX + 74 * d)} ${round1(baseY - 115)} ` +
      `C${round1(baseX + 60 * d)} ${round1(baseY - 78)} ${round1(baseX + 30)} ${round1(baseY - 58)} ${round1(baseX + 24)} ${round1(baseY)} Z`
  );
}

/**
 * Generates painter-order background scenery (sky corners + horizon/habitat)
 * inside safe margins `[65..1535] x [65..1125]`, keeping the central hero stage open.
 */
export function renderBackdrop(
  backdrop: ProceduralBackdropId,
  complexity: ColoringComplexity,
  prng: Prng
): string {
  const parts: string[] = [];
  const sunOnLeft = prng.nextFloat() < 0.5;

  if (backdrop === 'meadow') {
    parts.push(sunWithRays(sunOnLeft ? 210 : 1385, 195, 62, complexity === 3 ? 10 : 7));
    parts.push(svgCloud(sunOnLeft ? 1310 : 285, 185, 0.92));
    if (complexity >= 2) {
      parts.push(svgCloud(sunOnLeft ? 395 : 1200, 315, 0.65));
    }
    parts.push(svgPath('M80 960 Q450 865 820 940 Q1180 875 1520 950 V1105 H80 Z'));
    parts.push(svgPath('M160 1030 Q790 935 1440 1035 V1105 H160 Z'));
    parts.push(svgFlower(225, 920, 1.05, 5));
    parts.push(svgFlower(1370, 915, 1.0, 5));
    if (complexity >= 3) {
      parts.push(svgFlower(350, 965, 0.78, 6));
      parts.push(svgFlower(1250, 970, 0.78, 6));
    }
    return parts.join('');
  }

  if (backdrop === 'mushroom_grove') {
    parts.push(svgCloud(260, 190, 0.85));
    parts.push(svgCloud(1335, 200, 0.88));
    if (complexity >= 2) {
      parts.push(svgSparkle(195, 345, 28), svgSparkle(1405, 355, 28));
    }
    parts.push(svgPath('M80 955 Q800 885 1520 955 V1105 H80 Z'));
    parts.push(svgToadstool(230, 960, 1.15, true));
    parts.push(svgToadstool(1365, 955, 1.1, true));
    if (complexity >= 2) {
      parts.push(svgToadstool(375, 980, 0.72, complexity === 3));
      parts.push(svgToadstool(1225, 980, 0.72, complexity === 3));
    }
    return parts.join('');
  }

  if (backdrop === 'rainbow_clouds') {
    const bands = [640, 580, 520, 460];
    for (const r of bands) {
      parts.push(
        svgPath(
          `M${round1(800 - r)} 920 A${r} ${r} 0 0 1 ${round1(800 + r)} 920 L${round1(800 + r - 56)} 920 A${r - 56} ${r - 56} 0 0 0 ${round1(800 - r + 56)} 920 Z`
        )
      );
    }
    parts.push(svgCloud(255, 935, 1.08));
    parts.push(svgCloud(1345, 935, 1.08));
    parts.push(svgStar(210, 205, 42), svgStar(1390, 205, 42));
    if (complexity >= 2) {
      parts.push(svgCloud(315, 215, 0.68), svgCloud(1285, 215, 0.68));
    }
    if (complexity === 3) {
      parts.push(svgSparkle(180, 520, 32), svgSparkle(1420, 520, 32));
    }
    return parts.join('');
  }

  if (backdrop === 'castle_hills') {
    parts.push(svgCrescent(1360, 195, 58));
    parts.push(svgStar(210, 185, 36), svgStar(320, 265, 26));
    if (complexity >= 2) {
      parts.push(svgCloud(270, 195, 0.85), svgStar(1210, 175, 28));
    }
    // Distant hills framing the sides
    parts.push(svgPath('M80 960 Q360 800 740 940 Q1160 815 1520 950 V1105 H80 Z'));
    // Tiny banner hills at left & right edges
    if (complexity >= 2) {
      parts.push(
        svgPath('M140 875 V745 H235 V860 Z'),
        svgPath('M128 745 L188 665 L248 745 Z'),
        svgPath('M188 665 V620 L238 640 L188 656 Z')
      );
      parts.push(
        svgPath('M1365 865 V745 H1460 V875 Z'),
        svgPath('M1352 745 L1412 665 L1472 745 Z'),
        svgPath('M1412 665 V620 L1462 640 L1412 656 Z')
      );
    }
    if (complexity === 3) {
      parts.push(svgFlower(305, 995, 0.8, 5), svgFlower(1295, 995, 0.8, 5));
    }
    return parts.join('');
  }

  if (backdrop === 'coral_reef') {
    parts.push(svgPath('M80 950 Q420 890 800 945 Q1180 895 1520 955 V1105 H80 Z'));
    parts.push(coralBranch(210, 965, 1));
    parts.push(coralBranch(1385, 965, -1));
    parts.push(kelpFrond(345, 970, 260, -24));
    parts.push(kelpFrond(1255, 970, 250, 24));
    parts.push(
      svgCircle(215, 240, 26),
      svgCircle(185, 310, 18),
      svgCircle(1390, 235, 28),
      svgCircle(1425, 305, 18)
    );
    if (complexity >= 2) {
      parts.push(kelpFrond(135, 980, 200, 14), kelpFrond(1465, 980, 200, -14));
    }
    if (complexity === 3) {
      parts.push(
        svgCircle(265, 175, 16),
        svgCircle(1345, 175, 16),
        svgEllipse(330, 1035, 34, 18),
        svgEllipse(1275, 1035, 32, 18)
      );
    }
    return parts.join('');
  }

  if (backdrop === 'garden_pond') {
    parts.push(sunWithRays(sunOnLeft ? 215 : 1385, 195, 58, 7));
    parts.push(svgCloud(sunOnLeft ? 1315 : 285, 190, 0.86));
    parts.push(svgPath('M80 915 Q800 860 1520 915 V1105 H80 Z'));
    // Lily pads at left/right corners
    parts.push(
      svgPath('M140 990 A120 44 0 1 1 355 985 L255 992 Z'),
      svgPath('M1245 985 A120 44 0 1 1 1460 990 L1350 992 Z')
    );
    parts.push(svgFlower(240, 945, 0.92, 6), svgFlower(1355, 945, 0.92, 6));
    if (complexity >= 2) {
      parts.push(kelpFrond(145, 915, 210, -16), kelpFrond(1455, 915, 210, 16));
    }
    if (complexity === 3) {
      parts.push(
        svgPath('M430 1035 Q485 1020 540 1035 M1060 1035 Q1115 1020 1170 1035', 'none'),
        svgCircle(400, 225, 16),
        svgCircle(1200, 225, 16)
      );
    }
    return parts.join('');
  }

  if (backdrop === 'space_cosmos') {
    // Distant ringed planet + moon + stars + curved planet surface below
    parts.push(svgCircle(245, 245, 76));
    parts.push(svgEllipse(245, 250, 132, 30, -18, 'none'));
    parts.push(svgCircle(1355, 225, 68));
    parts.push(svgCircle(1335, 210, 16), svgCircle(1382, 246, 12));
    parts.push(svgStar(440, 175, 30), svgStar(1165, 180, 32), svgStar(195, 520, 28), svgStar(1405, 515, 28));
    parts.push(svgPath('M80 965 Q800 845 1520 965 V1105 H80 Z'));
    if (complexity >= 2) {
      parts.push(svgEllipse(310, 1015, 54, 22), svgEllipse(1285, 1015, 58, 22));
      parts.push(svgSparkle(360, 415, 24), svgSparkle(1245, 420, 24));
    }
    if (complexity === 3) {
      parts.push(svgStar(140, 745, 26), svgStar(1460, 745, 26));
    }
    return parts.join('');
  }

  if (backdrop === 'starry_night') {
    const moonX = sunOnLeft ? 235 : 1365;
    parts.push(svgCrescent(moonX, 200, 62));
    parts.push(svgCloud(sunOnLeft ? 1295 : 305, 225, 0.82));
    parts.push(svgStar(sunOnLeft ? 405 : 1195, 165, 32), svgStar(210, 445, 28), svgStar(1390, 445, 28));
    parts.push(svgPath('M80 960 Q450 865 810 950 Q1175 865 1520 960 V1105 H80 Z'));
    if (complexity >= 2) {
      parts.push(svgSparkle(325, 330, 26), svgSparkle(1275, 335, 26), svgFlower(240, 995, 0.8, 5));
    }
    if (complexity === 3) {
      parts.push(svgStar(145, 620, 24), svgStar(1455, 620, 24), svgFlower(1360, 995, 0.8, 5));
    }
    return parts.join('');
  }

  if (backdrop === 'mountain_peaks') {
    parts.push(sunWithRays(sunOnLeft ? 225 : 1375, 195, 58, 8));
    parts.push(svgCloud(sunOnLeft ? 1310 : 290, 195, 0.86));
    // Twin side peaks keeping the middle foreground open
    parts.push(
      svgPath('M80 970 L255 615 L445 970 Z'),
      svgPath('M198 730 L255 615 L314 730 L282 710 L255 735 L228 710 Z'),
      svgPath('M1155 970 L1345 615 L1520 970 Z'),
      svgPath('M1288 730 L1345 615 L1404 730 L1372 710 L1345 735 L1318 710 Z')
    );
    parts.push(svgPath('M80 970 Q800 905 1520 970 V1105 H80 Z'));
    if (complexity >= 2) {
      parts.push(svgPath('M160 975 L205 855 L250 975 Z'), svgPath('M1350 975 L1395 855 L1440 975 Z'));
    }
    if (complexity === 3) {
      parts.push(svgFlower(315, 1020, 0.78, 5), svgFlower(1285, 1020, 0.78, 5));
    }
    return parts.join('');
  }

  if (backdrop === 'asteroid_belt') {
    parts.push(svgCircle(255, 225, 68), svgCircle(1355, 215, 54));
    parts.push(
      svgPath('M170 505 C140 445 225 405 275 450 C310 485 280 555 215 545 C180 540 165 520 170 505 Z'),
      svgCircle(215, 485, 14),
      svgPath(
        'M1315 495 C1295 435 1375 415 1425 455 C1455 490 1420 555 1360 545 C1325 535 1310 515 1315 495 Z'
      ),
      svgCircle(1365, 480, 14)
    );
    parts.push(svgStar(415, 175, 28), svgStar(1195, 185, 28));
    parts.push(svgPath('M80 965 Q800 865 1520 965 V1105 H80 Z'));
    if (complexity >= 2) {
      parts.push(
        svgPath('M130 345 Q245 295 365 285', 'none'),
        svgEllipse(280, 1020, 48, 20),
        svgEllipse(1320, 1020, 52, 20)
      );
    }
    if (complexity === 3) {
      parts.push(svgSparkle(155, 725, 26), svgSparkle(1445, 725, 26));
    }
    return parts.join('');
  }

  if (backdrop === 'sunny_beach') {
    parts.push(sunWithRays(sunOnLeft ? 215 : 1385, 185, 64, 9));
    parts.push(svgCloud(sunOnLeft ? 1315 : 285, 185, 0.88));
    // Gently lapping surf + warm sandy shore
    parts.push(svgPath('M80 915 Q450 880 800 915 Q1150 880 1520 915 V1105 H80 Z'));
    parts.push(svgPath('M80 975 Q800 925 1520 975 V1105 H80 Z'));
    // Twin palm silhouettes at far left/right
    parts.push(
      svgPath('M185 955 Q205 795 235 660', 'none'),
      svgPath('M235 660 C165 625 115 660 120 710 C165 685 200 680 235 660 Z'),
      svgPath('M235 660 C225 585 285 570 330 615 C290 630 265 645 235 660 Z'),
      svgPath('M1415 955 Q1395 795 1365 660', 'none'),
      svgPath('M1365 660 C1435 625 1485 660 1480 710 C1435 685 1400 680 1365 660 Z'),
      svgPath('M1365 660 C1375 585 1315 570 1270 615 C1310 630 1335 645 1365 660 Z')
    );
    if (complexity >= 2) {
      parts.push(svgStar(310, 1025, 28, 12, 5), svgStar(1290, 1025, 28, 12, 5));
    }
    return parts.join('');
  }

  // ocean_waves default
  parts.push(sunWithRays(1355, 200, 60, 8));
  parts.push(svgCloud(275, 195, 0.92));
  if (complexity >= 2) parts.push(svgCloud(540, 155, 0.62));
  parts.push(
    svgPath(
      'M80 925 Q180 865 280 925 Q380 865 480 925 Q580 865 680 925 Q780 865 880 925 Q980 865 1080 925 Q1180 865 1280 925 Q1380 865 1480 925 L1520 925 V1105 H80 Z'
    )
  );
  parts.push(
    svgPath(
      'M100 1005 Q220 950 340 1005 Q460 950 580 1005 Q700 950 820 1005 Q940 950 1060 1005 Q1180 950 1300 1005 Q1420 950 1500 1005 V1105 H100 Z'
    )
  );
  if (complexity === 3) {
    parts.push(svgCircle(200, 465, 16), svgCircle(235, 425, 11), svgCircle(1400, 470, 16));
  }
  return parts.join('');
}
