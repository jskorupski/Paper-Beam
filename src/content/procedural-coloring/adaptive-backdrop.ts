import { createPrng } from '../../core/prng';
import type { ColoringComplexity } from '../../core/types';
import type { ProceduralBackdropId, ProceduralRecipeV1 } from './recipe';
import {
  type BuiltProceduralScene,
  computeHeroPlacement,
  computeSvgBounds,
  placeNonOverlappingSideProp,
} from './svg-bounds';
import {
  svgHorizonBand as horizonBand,
  P,
  round1,
  svgCircle,
  svgCloud,
  svgCrescent,
  svgEllipse,
  svgFlower,
  svgKelpFrond,
  svgPath,
  svgSparkle,
  svgStar,
  svgSunWithRays,
  svgToadstool,
} from './svg-primitives';

const sunWithRays = (cx: number, cy: number, r: number, rayCount = 8): string =>
  svgSunWithRays(cx, cy, r, rayCount, 12, 32);

const kelpFrond = (baseX: number, baseY: number, height: number, lean: number): string =>
  svgKelpFrond(baseX, baseY, height, lean, 'adaptive');

function waveBand(w: number, h: number, baseY: number, amp: number): string {
  const x0 = -24;
  const x1 = w + 24;
  const count = Math.max(4, Math.round(w / 180));
  const step = (x1 - x0) / count;
  let d = `M${x0} ${round1(baseY)}`;
  for (let i = 0; i < count; i++) {
    const cx = x0 + step * (i + 0.5);
    const ex = x0 + step * (i + 1);
    d += ` Q${round1(cx)} ${round1(baseY - amp)} ${round1(ex)} ${round1(baseY)}`;
  }
  d += ` V${h + 24} H${x0} Z`;
  return svgPath(d);
}

function renderAdaptiveHabitat(
  backdrop: ProceduralBackdropId,
  complexity: ColoringComplexity,
  w: number,
  h: number,
  sunOnLeft: boolean
): string {
  const ar = w / h;
  const isWide = ar > 1.55;
  const isTall = ar < 0.72;
  const unit = Math.min(w, h) / 1000;
  const s = (v: number) => round1(v * unit);
  const skyY = isTall ? h * 0.105 : h * 0.17;
  const groundY = isTall ? h * 0.775 : h * 0.79;
  const leftX = w * 0.13;
  const rightX = w * 0.87;
  const wingL = w * 0.08;
  const wingR = w * 0.92;
  const parts: string[] = [];

  if (backdrop === 'meadow') {
    parts.push(horizonBand(w, h, groundY, Math.round(h * 0.05), isWide ? 3 : 2));
    parts.push(horizonBand(w, h, groundY + h * 0.08, Math.round(h * 0.03), 2));
    parts.push(sunWithRays(sunOnLeft ? leftX : rightX, skyY, Number(s(58)), complexity === 3 ? 10 : 7));
    parts.push(svgCloud(sunOnLeft ? rightX - w * 0.03 : leftX + w * 0.03, skyY, unit * 0.88));
    if (isTall) {
      parts.push(svgCloud(w * 0.5, skyY + h * 0.055, unit * 0.68));
    }
    if (complexity >= 2 || isWide) {
      parts.push(svgCloud(w * (sunOnLeft ? 0.28 : 0.72), skyY + h * 0.08, unit * 0.62));
    }
    parts.push(svgFlower(w * 0.12, groundY + h * 0.04, unit * 0.95, 5));
    parts.push(svgFlower(w * 0.88, groundY + h * 0.04, unit * 0.95, 5));
    if (isWide || complexity >= 3) {
      parts.push(svgFlower(wingL, groundY - h * 0.02, unit * 0.75, 6));
      parts.push(svgFlower(wingR, groundY - h * 0.02, unit * 0.75, 6));
    }
    if (isTall) {
      parts.push(svgFlower(w * 0.34, groundY + h * 0.11, unit * 0.8, 5));
      parts.push(svgFlower(w * 0.66, groundY + h * 0.11, unit * 0.8, 5));
    }
    return parts.join('');
  }

  if (backdrop === 'mushroom_grove') {
    parts.push(horizonBand(w, h, groundY, Math.round(h * 0.04), 2));
    parts.push(svgCloud(leftX + w * 0.04, skyY, unit * 0.82));
    parts.push(svgCloud(rightX - w * 0.04, skyY + h * 0.01, unit * 0.85));
    if (complexity >= 2 || isTall) {
      parts.push(
        svgSparkle(leftX, skyY + h * 0.12, Number(s(26))),
        svgSparkle(rightX, skyY + h * 0.12, Number(s(26)))
      );
    }
    parts.push(svgToadstool(w * 0.12, groundY + h * 0.05, unit * 1.05, true));
    parts.push(svgToadstool(w * 0.88, groundY + h * 0.05, unit * 1.02, true));
    if (isWide || complexity >= 2) {
      parts.push(svgToadstool(w * 0.22, groundY + h * 0.08, unit * 0.68, complexity === 3));
      parts.push(svgToadstool(w * 0.78, groundY + h * 0.08, unit * 0.68, complexity === 3));
    }
    return parts.join('');
  }

  if (backdrop === 'rainbow_clouds') {
    const bandCenterY = isTall ? h * 0.75 : h * 0.78;
    const baseR = Math.min(w * 0.44, h * 0.56);
    for (let i = 0; i < 4; i++) {
      const r = baseR - i * unit * 44;
      const inner = Math.max(40, r - unit * 40);
      parts.push(
        P`M${w * 0.5 - r} ${bandCenterY} A${r} ${r} 0 0 1 ${w * 0.5 + r} ${bandCenterY} L${w * 0.5 + inner} ${bandCenterY} A${inner} ${inner} 0 0 0 ${w * 0.5 - inner} ${bandCenterY} Z`
      );
    }
    parts.push(horizonBand(w, h, bandCenterY + h * 0.02, Math.round(h * 0.02), 3));
    parts.push(svgCloud(leftX, bandCenterY, unit * 0.96), svgCloud(rightX, bandCenterY, unit * 0.96));
    parts.push(svgStar(leftX, skyY, Number(s(36))), svgStar(rightX, skyY, Number(s(36))));
    if (isWide || complexity >= 2) {
      parts.push(svgSparkle(wingL, h * 0.44, Number(s(28))), svgSparkle(wingR, h * 0.44, Number(s(28))));
    }
    if (isTall) {
      parts.push(svgCloud(w * 0.5, skyY + h * 0.04, unit * 0.72));
    }
    return parts.join('');
  }

  if (backdrop === 'castle_hills') {
    parts.push(horizonBand(w, h, groundY, Math.round(h * 0.07), isWide ? 3 : 2));
    parts.push(svgCrescent(rightX, skyY, Number(s(54))));
    parts.push(svgStar(leftX, skyY, Number(s(34))), svgStar(w * 0.25, skyY + h * 0.06, Number(s(24))));
    if (isTall) parts.push(svgCloud(w * 0.52, skyY + h * 0.05, unit * 0.74));
    if (isWide || complexity >= 2) {
      parts.push(svgStar(w * 0.74, skyY + h * 0.02, Number(s(26))));
      const tw = Number(s(66));
      const th = Number(s(95));
      for (const tx of [w * 0.1, w * 0.9]) {
        const ty = groundY - h * 0.02;
        parts.push(P`M${tx - tw * 0.5} ${ty} V${ty - th} H${tx + tw * 0.5} V${ty} Z`);
        parts.push(
          P`M${tx - tw * 0.6} ${ty - th} L${tx} ${ty - th - Number(s(55))} L${tx + tw * 0.6} ${ty - th} Z`
        );
      }
    }
    return parts.join('');
  }

  if (backdrop === 'coral_reef') {
    parts.push(horizonBand(w, h, groundY, Math.round(h * 0.04), 2));
    parts.push(kelpFrond(w * 0.09, groundY + h * 0.04, h * 0.24, -unit * 18));
    parts.push(kelpFrond(w * 0.91, groundY + h * 0.04, h * 0.24, unit * 18));
    if (isWide || complexity >= 2) {
      parts.push(kelpFrond(w * 0.17, groundY + h * 0.05, h * 0.18, unit * 14));
      parts.push(kelpFrond(w * 0.83, groundY + h * 0.05, h * 0.18, -unit * 14));
    }
    parts.push(
      svgCircle(leftX, skyY + h * 0.04, Number(s(22))),
      svgCircle(leftX + w * 0.03, skyY + h * 0.1, Number(s(14)))
    );
    parts.push(
      svgCircle(rightX, skyY + h * 0.03, Number(s(24))),
      svgCircle(rightX - w * 0.03, skyY + h * 0.09, Number(s(14)))
    );
    return parts.join('');
  }

  if (backdrop === 'garden_pond') {
    parts.push(horizonBand(w, h, groundY - h * 0.02, Math.round(h * 0.04), 2));
    parts.push(sunWithRays(sunOnLeft ? leftX : rightX, skyY, Number(s(54)), 7));
    parts.push(svgCloud(sunOnLeft ? rightX : leftX, skyY, unit * 0.82));
    parts.push(svgEllipse(w * 0.14, groundY + h * 0.08, Number(s(76)), Number(s(28))));
    parts.push(svgEllipse(w * 0.86, groundY + h * 0.08, Number(s(76)), Number(s(28))));
    parts.push(svgFlower(w * 0.14, groundY + h * 0.05, unit * 0.84, 6));
    parts.push(svgFlower(w * 0.86, groundY + h * 0.05, unit * 0.84, 6));
    if (isWide) {
      parts.push(kelpFrond(wingL, groundY, h * 0.18, -unit * 12));
      parts.push(kelpFrond(wingR, groundY, h * 0.18, unit * 12));
    }
    return parts.join('');
  }

  if (backdrop === 'space_cosmos' || backdrop === 'asteroid_belt') {
    parts.push(horizonBand(w, h, groundY + h * 0.02, Math.round(h * 0.06), 1));
    parts.push(svgCircle(leftX, skyY + h * 0.03, Number(s(62))));
    parts.push(svgEllipse(leftX, skyY + h * 0.035, Number(s(110)), Number(s(25)), -16, 'none'));
    parts.push(svgCircle(rightX, skyY + h * 0.02, Number(s(56))));
    parts.push(svgCircle(rightX - Number(s(14)), skyY + h * 0.008, Number(s(13))));
    parts.push(
      svgStar(w * 0.3, skyY - h * 0.02, Number(s(28))),
      svgStar(w * 0.7, skyY - h * 0.02, Number(s(28)))
    );
    if (isTall) parts.push(svgStar(w * 0.5, skyY + h * 0.055, Number(s(26))));
    if (isWide || complexity >= 2) {
      parts.push(svgSparkle(wingL, h * 0.45, Number(s(24))), svgSparkle(wingR, h * 0.45, Number(s(24))));
    }
    parts.push(svgEllipse(w * 0.18, groundY + h * 0.09, Number(s(48)), Number(s(18))));
    parts.push(svgEllipse(w * 0.82, groundY + h * 0.09, Number(s(48)), Number(s(18))));
    return parts.join('');
  }

  if (backdrop === 'starry_night') {
    parts.push(horizonBand(w, h, groundY, Math.round(h * 0.05), 2));
    parts.push(svgCrescent(sunOnLeft ? leftX : rightX, skyY, Number(s(56))));
    parts.push(svgCloud(sunOnLeft ? rightX : leftX, skyY + h * 0.02, unit * 0.8));
    parts.push(svgStar(w * 0.28, skyY, Number(s(28))), svgStar(w * 0.72, skyY + h * 0.01, Number(s(28))));
    if (isTall) parts.push(svgSparkle(w * 0.5, skyY + h * 0.055, Number(s(26))));
    if (isWide || complexity >= 2) {
      parts.push(svgSparkle(wingL, h * 0.42, Number(s(24))), svgSparkle(wingR, h * 0.42, Number(s(24))));
    }
    parts.push(
      svgFlower(w * 0.14, groundY + h * 0.06, unit * 0.76, 5),
      svgFlower(w * 0.86, groundY + h * 0.06, unit * 0.76, 5)
    );
    return parts.join('');
  }

  if (backdrop === 'mountain_peaks') {
    parts.push(sunWithRays(sunOnLeft ? leftX : rightX, skyY, Number(s(54)), 8));
    parts.push(svgCloud(sunOnLeft ? rightX : leftX, skyY, unit * 0.84));
    const py = groundY + h * 0.02;
    const peakH = h * 0.27;
    for (const px of [w * 0.14, w * 0.86]) {
      const pw = w * 0.16;
      parts.push(P`M${px - pw} ${py} L${px} ${py - peakH} L${px + pw} ${py} Z`);
      parts.push(
        P`M${px - pw * 0.36} ${py - peakH * 0.64} L${px} ${py - peakH} L${px + pw * 0.36} ${py - peakH * 0.64} L${px} ${py - peakH * 0.58} Z`
      );
    }
    parts.push(horizonBand(w, h, groundY, Math.round(h * 0.04), 2));
    return parts.join('');
  }

  if (backdrop === 'sunny_beach') {
    parts.push(sunWithRays(sunOnLeft ? leftX : rightX, skyY, Number(s(58)), 9));
    parts.push(svgCloud(sunOnLeft ? rightX : leftX, skyY, unit * 0.84));
    parts.push(waveBand(w, h, groundY - h * 0.03, Math.round(h * 0.022)));
    parts.push(horizonBand(w, h, groundY + h * 0.05, Math.round(h * 0.03), 2));
    parts.push(
      svgStar(w * 0.16, groundY + h * 0.1, Number(s(24)), 10, 5),
      svgStar(w * 0.84, groundY + h * 0.1, Number(s(24)), 10, 5)
    );
    return parts.join('');
  }

  // ocean_waves
  parts.push(sunWithRays(rightX, skyY, Number(s(56)), 8));
  parts.push(svgCloud(leftX, skyY, unit * 0.86));
  if (isTall) parts.push(svgCloud(w * 0.5, skyY + h * 0.06, unit * 0.64));
  parts.push(waveBand(w, h, groundY - h * 0.02, Math.round(h * 0.028)));
  parts.push(waveBand(w, h, groundY + h * 0.08, Math.round(h * 0.024)));
  return parts.join('');
}

/**
 * Composes a full-bleed edge-to-edge procedural coloring page at arbitrary `(width, height)`
 * with closed sky/ground regions and hero-first bounding-box scaling (zero clipping/overlap).
 */
export function composeAdaptiveProceduralSvg(params: {
  recipe: ProceduralRecipeV1;
  built: Pick<
    BuiltProceduralScene,
    'heroSvg' | 'sidePropSvg' | 'accentSvg' | 'foregroundSvg' | 'isWide' | 'grounded' | 'propKind'
  >;
  width: number;
  height: number;
}): string {
  const w = Math.max(1, Math.round(params.width));
  const h = Math.max(1, Math.round(params.height));
  const ar = w / h;
  const prng = createPrng(params.recipe.seed ^ 0x4d4150);
  const sunOnLeft = prng.nextFloat() < 0.5;
  const bg = renderAdaptiveHabitat(params.recipe.backdrop, params.recipe.complexity, w, h, sunOnLeft);
  const isTall = ar < 0.72;
  const isPortrait = ar < 0.85;
  const isSquare = ar >= 0.85 && ar < 1.15;
  const isWide = ar > 1.55;
  const bgStrokeNum = Math.max(8, Math.min(14, (Math.min(w, h) / 1000) * 10));
  const bgStroke = round1(bgStrokeNum);

  const hb = computeSvgBounds(params.built.heroSvg) ?? computeSvgBounds(params.built.foregroundSvg);
  if (!hb || hb.width < 1 || hb.height < 1) {
    const safeW = w * (isTall ? 0.9 : params.built.isWide ? 0.82 : 0.74);
    const safeH = h * (isTall ? 0.6 : 0.76);
    const scale = Math.min(safeW / 1420, safeH / 1040);
    const centerY = isTall ? h * 0.55 : h * 0.54;
    const heroStroke = round1(Math.max(5.5, Math.min(16, bgStrokeNum / Math.max(0.45, scale))));
    return (
      `<g stroke="#2B241D" stroke-width="${bgStroke}" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">${bg}</g>` +
      `<g stroke="#2B241D" stroke-width="${heroStroke}" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2" transform="translate(${round1(w * 0.5)} ${round1(centerY)}) scale(${round1(scale)}) translate(-800 -610)">${params.built.foregroundSvg}</g>`
    );
  }

  let safeLeft: number;
  let safeRight: number;
  let safeTop: number;
  let safeBottom: number;
  let groundAnchorY: number;
  let maxScale: number;
  if (ar < 0.65) {
    safeLeft = w * 0.055;
    safeRight = w * 0.945;
    safeTop = h * 0.195;
    safeBottom = h * 0.795;
    groundAnchorY = h * 0.79;
    maxScale = 1.55;
  } else if (isPortrait) {
    safeLeft = w * 0.065;
    safeRight = w * 0.935;
    safeTop = h * 0.185;
    safeBottom = h * 0.805;
    groundAnchorY = h * 0.795;
    maxScale = 1.45;
  } else if (isSquare) {
    safeLeft = w * 0.09;
    safeRight = w * 0.91;
    safeTop = h * 0.14;
    safeBottom = h * 0.86;
    groundAnchorY = h * 0.83;
    maxScale = 1.38;
  } else {
    safeLeft = w * (isWide ? 0.19 : 0.14);
    safeRight = w * (isWide ? 0.81 : 0.86);
    safeTop = h * 0.09;
    safeBottom = h * (isWide ? 0.91 : 0.88);
    groundAnchorY = h * 0.85;
    maxScale = 1.38;
  }

  const placement = computeHeroPlacement({
    heroBounds: hb,
    safeLeft,
    safeRight,
    safeTop,
    safeBottom,
    grounded: params.built.grounded,
    groundAnchorY,
    maxScale,
    targetStroke: bgStrokeNum,
  });

  const propGroup = placeNonOverlappingSideProp({
    propSvg: params.built.sidePropSvg,
    propKind: params.built.propKind,
    canvasW: w,
    canvasH: h,
    heroRect: placement.heroRect,
    heroScale: placement.scale,
    skyBottomY: h * (isPortrait ? 0.19 : 0.25),
    groundY: h * (isTall ? 0.775 : 0.79),
    sunOnLeft,
    targetStroke: bgStrokeNum,
    avoidBottomRightReroll: isPortrait,
    preferBesideHero: !isPortrait,
  });

  let accentGroup = '';
  if (!isPortrait && params.built.accentSvg) {
    const ab = computeSvgBounds(params.built.accentSvg);
    if (
      ab &&
      ab.minX * placement.scale + placement.tx >= w * 0.04 &&
      ab.maxX * placement.scale + placement.tx <= w * 0.96 &&
      ab.minY * placement.scale + placement.ty >= h * 0.06 &&
      ab.maxY * placement.scale + placement.ty <= h * 0.94
    ) {
      accentGroup = `<g stroke="#2B241D" stroke-width="${round1(placement.heroStroke)}" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2" transform="${placement.transform}">${params.built.accentSvg}</g>`;
    }
  }

  return (
    `<g stroke="#2B241D" stroke-width="${bgStroke}" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">${bg}</g>` +
    `<g stroke="#2B241D" stroke-width="${round1(placement.heroStroke)}" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2" transform="${placement.transform}">${params.built.heroSvg}</g>` +
    accentGroup +
    propGroup
  );
}
