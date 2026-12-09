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
    parts.push(
      svgPath(
        `M${round1(cx + Math.cos(a) * (r + 14))} ${round1(cy + Math.sin(a) * (r + 14))} ` +
          `L${round1(cx + Math.cos(a) * (r + 36))} ${round1(cy + Math.sin(a) * (r + 36))}`,
        'none'
      )
    );
  }
  return parts.join('');
}

function kelpFrond(baseX: number, baseY: number, height: number, lean: number): string {
  const topY = baseY - height;
  const midY = baseY - height * 0.52;
  return svgPath(
    `M${round1(baseX - 16)} ${round1(baseY)} ` +
      `C${round1(baseX - 34 + lean * 0.4)} ${round1(midY)} ${round1(baseX - 10 + lean)} ${round1(topY + 42)} ${round1(baseX + lean)} ${round1(topY)} ` +
      `C${round1(baseX + 30 + lean)} ${round1(topY + 34)} ${round1(baseX + 28 + lean * 0.5)} ${round1(midY + 14)} ${round1(baseX + 16)} ${round1(baseY)} Z`
  );
}

/**
 * Generates native portrait `viewBox="0 0 1200 1600"` background scenery across all 12 habitats,
 * keeping upper sky (`y: 90..390`) and grounded foreground (`y: 1220..1530`) rich while leaving center open.
 */
export function renderPortraitBackdrop(
  backdrop: ProceduralBackdropId,
  complexity: ColoringComplexity,
  prng: Prng
): string {
  const parts: string[] = [];
  const sunOnLeft = prng.nextFloat() < 0.5;

  if (backdrop === 'meadow') {
    parts.push(sunWithRays(sunOnLeft ? 210 : 990, 200, 62, complexity === 3 ? 10 : 7));
    parts.push(svgCloud(sunOnLeft ? 905 : 295, 225, 0.92));
    if (complexity >= 2) parts.push(svgCloud(sunOnLeft ? 450 : 750, 355, 0.68));
    parts.push(svgPath('M70 1280 Q340 1190 610 1265 Q900 1195 1130 1275 V1525 H70 Z'));
    parts.push(svgPath('M120 1395 Q600 1300 1080 1400 V1525 H120 Z'));
    parts.push(svgFlower(210, 1295, 1.05, 5), svgFlower(990, 1295, 1.0, 5));
    if (complexity >= 3) parts.push(svgFlower(365, 1385, 0.82, 6), svgFlower(835, 1385, 0.82, 6));
    return parts.join('');
  }

  if (backdrop === 'mushroom_grove') {
    parts.push(svgCloud(260, 210, 0.85), svgCloud(940, 220, 0.85));
    if (complexity >= 2) parts.push(svgSparkle(195, 385, 28), svgSparkle(1005, 385, 28));
    parts.push(svgPath('M70 1280 Q600 1205 1130 1280 V1525 H70 Z'));
    parts.push(svgToadstool(205, 1345, 1.1, true), svgToadstool(995, 1340, 1.08, true));
    if (complexity >= 2) {
      parts.push(
        svgToadstool(365, 1410, 0.7, complexity === 3),
        svgToadstool(835, 1410, 0.7, complexity === 3)
      );
    }
    return parts.join('');
  }

  if (backdrop === 'rainbow_clouds') {
    for (const r of [510, 456, 402, 348]) {
      parts.push(
        svgPath(
          `M${round1(600 - r)} 1020 A${r} ${r} 0 0 1 ${round1(600 + r)} 1020 L${round1(600 + r - 48)} 1020 A${r - 48} ${r - 48} 0 0 0 ${round1(600 - r + 48)} 1020 Z`
        )
      );
    }
    parts.push(svgCloud(215, 1045, 0.94), svgCloud(985, 1045, 0.94));
    parts.push(svgStar(200, 200, 38), svgStar(1000, 200, 38));
    if (complexity >= 2) parts.push(svgCloud(430, 225, 0.68), svgCloud(770, 225, 0.68));
    parts.push(svgPath('M70 1340 Q600 1265 1130 1340 V1525 H70 Z'));
    if (complexity === 3) parts.push(svgFlower(260, 1415, 0.85, 5), svgFlower(940, 1415, 0.85, 5));
    return parts.join('');
  }

  if (backdrop === 'castle_hills') {
    parts.push(svgCrescent(965, 205, 56), svgStar(205, 195, 36), svgStar(315, 285, 26));
    if (complexity >= 2) parts.push(svgCloud(380, 215, 0.82), svgStar(815, 175, 26));
    parts.push(svgPath('M70 1285 Q320 1165 600 1275 Q880 1165 1130 1285 V1525 H70 Z'));
    if (complexity >= 2) {
      parts.push(
        svgPath('M120 1225 V1110 H210 V1215 Z'),
        svgPath('M108 1110 L165 1035 L222 1110 Z'),
        svgPath('M990 1215 V1110 H1080 V1225 Z'),
        svgPath('M978 1110 L1035 1035 L1092 1110 Z')
      );
    }
    if (complexity === 3) parts.push(svgFlower(280, 1390, 0.82, 5), svgFlower(920, 1390, 0.82, 5));
    return parts.join('');
  }

  if (backdrop === 'coral_reef') {
    parts.push(svgPath('M70 1285 Q360 1220 600 1275 Q860 1225 1130 1285 V1525 H70 Z'));
    parts.push(kelpFrond(175, 1300, 260, -22), kelpFrond(1025, 1300, 250, 22));
    parts.push(
      svgCircle(205, 240, 26),
      svgCircle(175, 310, 18),
      svgCircle(995, 235, 28),
      svgCircle(1030, 305, 18)
    );
    if (complexity >= 2) parts.push(kelpFrond(290, 1310, 190, 14), kelpFrond(910, 1310, 190, -14));
    parts.push(svgStar(260, 1425, 36, 16, 5), svgEllipse(935, 1425, 42, 24));
    return parts.join('');
  }

  if (backdrop === 'garden_pond') {
    parts.push(sunWithRays(sunOnLeft ? 210 : 990, 200, 56, 7), svgCloud(sunOnLeft ? 905 : 295, 215, 0.84));
    parts.push(svgPath('M70 1255 Q600 1200 1130 1255 V1525 H70 Z'));
    parts.push(
      svgPath('M120 1375 A115 42 0 1 1 335 1370 L235 1377 Z'),
      svgPath('M865 1370 A115 42 0 1 1 1080 1375 L970 1377 Z')
    );
    parts.push(svgFlower(225, 1330, 0.9, 6), svgFlower(975, 1330, 0.9, 6));
    if (complexity >= 2) parts.push(kelpFrond(130, 1255, 200, -14), kelpFrond(1070, 1255, 200, 14));
    return parts.join('');
  }

  if (backdrop === 'space_cosmos') {
    parts.push(svgCircle(235, 235, 72), svgEllipse(235, 240, 124, 28, -18, 'none'));
    parts.push(svgCircle(965, 225, 64), svgCircle(945, 210, 15), svgCircle(990, 244, 11));
    parts.push(svgStar(500, 170, 28), svgStar(705, 185, 30), svgStar(175, 520, 26), svgStar(1025, 515, 26));
    parts.push(svgPath('M70 1295 Q600 1185 1130 1295 V1525 H70 Z'));
    if (complexity >= 2) parts.push(svgEllipse(280, 1395, 54, 22), svgEllipse(920, 1395, 54, 22));
    return parts.join('');
  }

  if (backdrop === 'starry_night') {
    parts.push(svgCrescent(sunOnLeft ? 225 : 975, 205, 60), svgCloud(sunOnLeft ? 900 : 300, 235, 0.82));
    parts.push(svgStar(440, 170, 30), svgStar(760, 180, 26), svgStar(180, 445, 26), svgStar(1020, 445, 26));
    parts.push(svgPath('M70 1290 Q360 1200 600 1275 Q850 1200 1130 1290 V1525 H70 Z'));
    if (complexity >= 2) parts.push(svgFlower(240, 1395, 0.82, 5), svgFlower(960, 1395, 0.82, 5));
    return parts.join('');
  }

  if (backdrop === 'mountain_peaks') {
    parts.push(sunWithRays(sunOnLeft ? 215 : 985, 195, 56, 8), svgCloud(sunOnLeft ? 895 : 305, 215, 0.84));
    parts.push(
      svgPath('M70 1300 L225 995 L385 1300 Z'),
      svgPath('M172 1095 L225 995 L278 1095 L250 1078 L225 1100 L200 1078 Z'),
      svgPath('M815 1300 L975 995 L1130 1300 Z'),
      svgPath('M922 1095 L975 995 L1028 1095 L1000 1078 L975 1100 L950 1078 Z')
    );
    parts.push(svgPath('M70 1300 Q600 1235 1130 1300 V1525 H70 Z'));
    if (complexity >= 2) parts.push(svgFlower(290, 1410, 0.8, 5), svgFlower(910, 1410, 0.8, 5));
    return parts.join('');
  }

  if (backdrop === 'asteroid_belt') {
    parts.push(svgCircle(235, 225, 64), svgCircle(975, 215, 52));
    parts.push(
      svgPath('M140 500 C115 445 190 410 235 450 C265 480 240 545 180 535 Z'),
      svgPath('M965 495 C945 440 1015 415 1060 455 C1090 485 1060 545 1005 535 Z'),
      svgStar(480, 175, 26),
      svgStar(725, 185, 26)
    );
    parts.push(svgPath('M70 1295 Q600 1195 1130 1295 V1525 H70 Z'));
    if (complexity >= 2) parts.push(svgEllipse(275, 1405, 48, 20), svgEllipse(925, 1405, 48, 20));
    return parts.join('');
  }

  if (backdrop === 'sunny_beach') {
    parts.push(sunWithRays(sunOnLeft ? 215 : 985, 190, 62, 9), svgCloud(sunOnLeft ? 895 : 305, 210, 0.86));
    parts.push(svgPath('M70 1245 Q360 1205 600 1245 Q840 1205 1130 1245 V1525 H70 Z'));
    parts.push(svgPath('M70 1335 Q600 1280 1130 1335 V1525 H70 Z'));
    parts.push(
      svgPath('M160 1320 Q180 1175 205 1065', 'none'),
      svgPath('M205 1065 C140 1035 95 1065 100 1110 C140 1085 170 1080 205 1065 Z'),
      svgPath('M205 1065 C195 995 250 985 290 1025 C255 1035 230 1050 205 1065 Z'),
      svgPath('M1040 1320 Q1020 1175 995 1065', 'none'),
      svgPath('M995 1065 C1060 1035 1105 1065 1100 1110 C1060 1085 1030 1080 995 1065 Z'),
      svgPath('M995 1065 C1005 995 950 985 910 1025 C945 1035 970 1050 995 1065 Z')
    );
    return parts.join('');
  }

  // ocean_waves
  parts.push(sunWithRays(965, 200, 58, 8), svgCloud(275, 210, 0.9));
  parts.push(
    svgPath(
      'M70 1255 Q165 1195 260 1255 Q355 1195 450 1255 Q545 1195 640 1255 Q735 1195 830 1255 Q925 1195 1020 1255 Q1075 1220 1130 1255 V1525 H70 Z'
    ),
    svgPath(
      'M70 1375 Q185 1320 300 1375 Q415 1320 530 1375 Q645 1320 760 1375 Q875 1320 990 1375 Q1060 1340 1130 1375 V1525 H70 Z'
    )
  );
  return parts.join('');
}
