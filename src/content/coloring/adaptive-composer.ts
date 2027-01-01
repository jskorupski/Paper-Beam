import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT } from '../../core/constants';
import type { ColoringPageDef } from '../../core/types';
import { computeHeroPlacement, computeSvgBounds, type SvgRect } from '../procedural-coloring/svg-bounds';
import {
  svgHorizonBand as horizonBand,
  round1,
  svgCircle,
  svgCloud,
  svgCrescent,
  svgEllipse,
  svgFlower,
  svgHeart,
  svgPath,
  svgSparkle,
  svgStar,
  svgToadstool,
} from '../procedural-coloring/svg-primitives';
import { type GroundStyle, getCuratedLayoutSpec, type SkyStyle } from './portrait-layouts';

const curatedBoundsCache = new Map<string, SvgRect | null>();

function getCuratedBounds(page: ColoringPageDef): SvgRect | null {
  if (curatedBoundsCache.has(page.id)) {
    return curatedBoundsCache.get(page.id) ?? null;
  }
  const bounds = computeSvgBounds(page.svgBody);
  curatedBoundsCache.set(page.id, bounds);
  return bounds;
}

function renderAdaptiveSky(
  sky: SkyStyle,
  w: number,
  h: number,
  unit: number,
  isWide: boolean,
  isTall: boolean
): string {
  const y = isTall ? h * 0.105 : h * 0.16;
  const lx = w * 0.12;
  const rx = w * 0.88;
  const s = (v: number) => Number(round1(v * unit));
  const wing = isWide ? svgSparkle(w * 0.06, h * 0.44, s(22)) + svgSparkle(w * 0.94, h * 0.44, s(22)) : '';
  switch (sky) {
    case 'sunny':
      return (
        svgCircle(lx, y, s(52)) +
        svgCloud(rx, y, unit * 0.85) +
        (isTall ? svgCloud(w * 0.5, y + h * 0.05, unit * 0.66) : '') +
        wing
      );
    case 'clouds_only':
      return (
        svgCloud(lx, y, unit * 0.84) +
        svgCloud(rx, y, unit * 0.84) +
        (isTall ? svgCloud(w * 0.5, y + h * 0.06, unit * 0.64) : '') +
        wing
      );
    case 'night_magic':
      return (
        svgCrescent(lx, y, s(52)) +
        svgStar(w * 0.3, y - h * 0.01, s(26)) +
        svgStar(w * 0.72, y, s(26)) +
        svgSparkle(rx, y + h * 0.02, s(28)) +
        wing
      );
    case 'ocean':
      return (
        svgCloud(lx, y, unit * 0.82) +
        svgCloud(rx, y, unit * 0.78) +
        svgCircle(lx, y + h * 0.1, s(20)) +
        svgCircle(rx, y + h * 0.1, s(20)) +
        wing
      );
    case 'cosmos':
    case 'cosmos_stars':
      return (
        svgCrescent(lx, y, s(48)) +
        svgCircle(rx, y, s(48)) +
        svgEllipse(rx, y + 4, s(88), s(20), -16, 'none') +
        svgStar(w * 0.35, y, s(24)) +
        svgStar(w * 0.65, y, s(24)) +
        wing
      );
    case 'snow':
      return (
        svgCloud(lx, y, unit * 0.82) +
        svgCloud(rx, y, unit * 0.82) +
        svgSparkle(w * 0.42, y + h * 0.04, s(24)) +
        svgSparkle(w * 0.58, y + h * 0.04, s(24)) +
        wing
      );
    case 'autumn':
      return (
        svgCloud(lx, y, unit * 0.82) +
        svgCircle(rx, y, s(50)) +
        svgEllipse(w * 0.38, y + h * 0.05, s(22), s(11), -22) +
        svgEllipse(w * 0.62, y + h * 0.04, s(20), s(10), 20) +
        wing
      );
    case 'party_bunting':
      return (
        svgPath(
          `M-24 ${round1(y - h * 0.02)} Q${round1(w * 0.25)} ${round1(y + h * 0.06)} ${round1(w * 0.5)} ${round1(y)} Q${round1(w * 0.75)} ${round1(y + h * 0.06)} ${w + 24} ${round1(y - h * 0.02)}`,
          'none'
        ) +
        svgStar(w * 0.5, y - h * 0.03, s(28)) +
        wing
      );
    case 'rainbow_sparkle':
      return (
        svgCloud(lx, y, unit * 0.82) +
        svgCloud(rx, y, unit * 0.82) +
        svgSparkle(w * 0.38, y, s(24)) +
        svgStar(w * 0.5, y + h * 0.02, s(28)) +
        svgSparkle(w * 0.62, y, s(24)) +
        wing
      );
  }
}

function renderAdaptiveGround(
  ground: GroundStyle,
  w: number,
  h: number,
  unit: number,
  isWide: boolean,
  isTall: boolean
): string {
  if (ground === 'none') return '';
  const gy = isTall ? h * 0.78 : h * 0.8;
  const band = horizonBand(w, h, gy, Math.round(h * 0.042), isWide ? 3 : 2);
  const s = (v: number) => Number(round1(v * unit));
  switch (ground) {
    case 'meadow_flowers':
      return (
        band +
        svgFlower(w * 0.12, gy + h * 0.05, unit * 0.88, 5) +
        svgFlower(w * 0.88, gy + h * 0.05, unit * 0.88, 5) +
        (isWide
          ? svgToadstool(w * 0.06, gy + h * 0.08, unit * 0.65, true) +
            svgToadstool(w * 0.94, gy + h * 0.08, unit * 0.65, true)
          : '')
      );
    case 'hills_stars':
      return (
        band +
        svgStar(w * 0.14, gy + h * 0.06, s(26)) +
        svgHeart(w * 0.5, gy + h * 0.08, s(24)) +
        svgStar(w * 0.86, gy + h * 0.06, s(26))
      );
    case 'seabed_shells':
      return (
        band +
        svgStar(w * 0.14, gy + h * 0.07, s(28), s(14), 5) +
        svgEllipse(w * 0.86, gy + h * 0.07, s(38), s(18))
      );
    case 'craters':
      return (
        band +
        svgEllipse(w * 0.16, gy + h * 0.07, s(48), s(18)) +
        svgEllipse(w * 0.84, gy + h * 0.07, s(48), s(18))
      );
    case 'snow_drifts':
      return (
        band +
        svgSparkle(w * 0.16, gy + h * 0.07, s(24)) +
        svgCircle(w * 0.5, gy + h * 0.08, s(18)) +
        svgSparkle(w * 0.84, gy + h * 0.07, s(24))
      );
    case 'table_mat':
      return (
        band +
        svgHeart(w * 0.16, gy + h * 0.07, s(24)) +
        svgStar(w * 0.5, gy + h * 0.08, s(26)) +
        svgHeart(w * 0.84, gy + h * 0.07, s(24))
      );
    case 'clouds':
      return (
        band + svgCloud(w * 0.14, gy + h * 0.02, unit * 0.85) + svgCloud(w * 0.86, gy + h * 0.02, unit * 0.85)
      );
  }
}

/**
 * Composes an adaptive full-bleed SVG for any curated coloring page across arbitrary
 * artboard dimensions, reusing canonical 4:3 / 3:4 bodies when near those ratios.
 */
export function composeAdaptiveCuratedSvg(
  page: ColoringPageDef,
  targetWidth: number,
  targetHeight: number
): string {
  const w = Math.max(1, Math.round(targetWidth));
  const h = Math.max(1, Math.round(targetHeight));
  const ar = w / h;
  const landAr = ARTBOARD_LANDSCAPE.width / ARTBOARD_LANDSCAPE.height;
  const portAr = ARTBOARD_PORTRAIT.width / ARTBOARD_PORTRAIT.height;
  if (Math.abs(ar - landAr) <= 0.04) {
    const sc =
      Math.round(Math.min(w / ARTBOARD_LANDSCAPE.width, h / ARTBOARD_LANDSCAPE.height) * 1000) / 1000;
    const dx = round1((w - ARTBOARD_LANDSCAPE.width * sc) * 0.5);
    const dy = round1((h - ARTBOARD_LANDSCAPE.height * sc) * 0.5);
    return `<g transform="translate(${dx} ${dy}) scale(${sc})">${page.svgBody}</g>`;
  }
  if (Math.abs(ar - portAr) <= 0.04 && page.portraitSvgBody) {
    const sc = Math.round(Math.min(w / ARTBOARD_PORTRAIT.width, h / ARTBOARD_PORTRAIT.height) * 1000) / 1000;
    const dx = round1((w - ARTBOARD_PORTRAIT.width * sc) * 0.5);
    const dy = round1((h - ARTBOARD_PORTRAIT.height * sc) * 0.5);
    return `<g transform="translate(${dx} ${dy}) scale(${sc})">${page.portraitSvgBody}</g>`;
  }

  const spec = getCuratedLayoutSpec(page.id);
  const isWide = ar > 1.55;
  const isTall = ar < 0.72;
  const unit = Math.min(w, h) / 1000;
  const sky = renderAdaptiveSky(spec.sky, w, h, unit, isWide, isTall);
  const ground = renderAdaptiveGround(spec.ground, w, h, unit, isWide, isTall);
  const bgStrokeNum = Math.max(8, Math.min(14, unit * 10));
  const bgStroke = round1(bgStrokeNum);

  const hb = getCuratedBounds(page);
  if (!hb || hb.width < 1 || hb.height < 1) {
    const safeW = w * (isTall ? 0.92 : 0.8);
    const safeH = h * (isTall ? 0.62 : 0.82);
    const scale = Math.min(safeW / ARTBOARD_LANDSCAPE.width, safeH / ARTBOARD_LANDSCAPE.height);
    const centerY = isTall ? h * 0.54 : h * 0.52;
    const heroStroke = round1(Math.max(5.5, Math.min(16, bgStrokeNum / Math.max(0.45, scale))));
    return (
      `<g stroke="#2B241D" stroke-width="${bgStroke}" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">${sky}${ground}</g>` +
      `<g stroke="#2B241D" stroke-width="${heroStroke}" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2" transform="translate(${round1(w * 0.5)} ${round1(centerY)}) scale(${round1(scale)}) translate(-800 -600)">${page.svgBody}</g>`
    );
  }

  const placement = computeHeroPlacement({
    heroBounds: hb,
    safeLeft: w * (isTall ? 0.055 : isWide ? 0.16 : 0.09),
    safeRight: w * (isTall ? 0.945 : isWide ? 0.84 : 0.91),
    safeTop: h * (isTall ? 0.185 : 0.1),
    safeBottom: h * (isTall ? 0.805 : 0.89),
    grounded: spec.ground !== 'none',
    groundAnchorY: h * (isTall ? 0.795 : 0.86),
    maxScale: isTall ? 1.35 : 1.25,
    targetStroke: bgStrokeNum,
    anchorCenterX: 800,
  });

  return (
    `<g stroke="#2B241D" stroke-width="${bgStroke}" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">${sky}${ground}</g>` +
    `<g stroke="#2B241D" stroke-width="${round1(placement.heroStroke)}" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2" transform="${placement.transform}">${page.svgBody}</g>`
  );
}
