import type { ColoringComplexity } from '../../core/types';
import {
  P,
  PN,
  svgCircle,
  svgCrescent,
  svgEllipse,
  svgFlower,
  svgHeart,
  svgRect,
  svgSparkle,
  svgStar,
  svgToadstool,
} from './svg-primitives';

/**
 * Renders headgear onto a character's crown socket `(cx, topY)`.
 * Stays safely below `y = 85` so large hats never clip the canvas margin.
 */
export function renderHeadAccessory(accessory: string, cx: number, topY: number, scale = 1): string {
  const s = scale;
  if (accessory === 'none') return '';

  if (accessory === 'crown' || accessory === 'tiara') {
    const w = 88 * s;
    const h = 68 * s;
    const baseY = topY + 12 * s;
    return [
      P`M${cx - w} ${baseY} L${cx - w * 1.08} ${baseY - h * 0.82} L${cx - w * 0.44} ${baseY - h * 0.42} L${cx} ${baseY - h * 1.08} L${cx + w * 0.44} ${baseY - h * 0.42} L${cx + w * 1.08} ${baseY - h * 0.82} L${cx + w} ${baseY} Z`,
      svgCircle(cx, baseY - h * 1.15, 13 * s),
      svgCircle(cx - w * 1.08, baseY - h * 0.9, 10 * s),
      svgCircle(cx + w * 1.08, baseY - h * 0.9, 10 * s),
      svgCircle(cx, baseY - h * 0.36, 12 * s),
    ].join('');
  }

  if (accessory === 'wizard') {
    const baseY = topY + 14 * s;
    return [
      svgEllipse(cx, baseY, 138 * s, 28 * s),
      P`M${cx - 88 * s} ${baseY - 4 * s} Q${cx - 65 * s} ${baseY - 125 * s} ${cx + 26 * s} ${baseY - 172 * s} Q${cx + 56 * s} ${baseY - 105 * s} ${cx + 88 * s} ${baseY - 4 * s} Z`,
      svgStar(cx - 6 * s, baseY - 72 * s, 26 * s),
    ].join('');
  }

  if (accessory === 'bow') {
    const y = topY + 6 * s;
    return [
      P`M${cx - 14 * s} ${y} C${cx - 65 * s} ${y - 54 * s} ${cx - 102 * s} ${y - 12 * s} ${cx - 88 * s} ${y + 24 * s} C${cx - 72 * s} ${y + 52 * s} ${cx - 32 * s} ${y + 28 * s} ${cx - 14 * s} ${y} Z`,
      P`M${cx + 14 * s} ${y} C${cx + 65 * s} ${y - 54 * s} ${cx + 102 * s} ${y - 12 * s} ${cx + 88 * s} ${y + 24 * s} C${cx + 72 * s} ${y + 52 * s} ${cx + 32 * s} ${y + 28 * s} ${cx + 14 * s} ${y} Z`,
      svgCircle(cx, y + 2 * s, 22 * s),
    ].join('');
  }

  if (accessory === 'party') {
    const baseY = topY + 14 * s;
    return [
      P`M${cx - 64 * s} ${baseY} L${cx} ${baseY - 150 * s} L${cx + 64 * s} ${baseY} Z`,
      PN`M${cx - 42 * s} ${baseY - 50 * s} Q${cx} ${baseY - 38 * s} ${cx + 42 * s} ${baseY - 50 * s} M${cx - 24 * s} ${baseY - 96 * s} Q${cx} ${baseY - 86 * s} ${cx + 24 * s} ${baseY - 96 * s}`,
      svgCircle(cx, baseY - 158 * s, 24 * s),
    ].join('');
  }

  if (accessory === 'flower_crown') {
    const y = topY + 12 * s;
    return [
      svgFlower(cx - 72 * s, y + 6 * s, 0.72 * s, 5),
      svgFlower(cx + 72 * s, y + 6 * s, 0.72 * s, 5),
      svgFlower(cx, y - 8 * s, 0.88 * s, 5),
    ].join('');
  }

  if (accessory === 'star_halo') {
    const y = topY - 46 * s;
    return [
      svgEllipse(cx, y + 24 * s, 94 * s, 22 * s, 0, 'none'),
      svgStar(cx, y, 28 * s),
      svgSparkle(cx - 82 * s, y + 18 * s, 18 * s),
      svgSparkle(cx + 82 * s, y + 18 * s, 18 * s),
    ].join('');
  }

  if (accessory === 'sailor_hat') {
    const baseY = topY + 12 * s;
    return [
      P`M${cx - 76 * s} ${baseY} C${cx - 76 * s} ${baseY - 72 * s} ${cx + 76 * s} ${baseY - 72 * s} ${cx + 76 * s} ${baseY} Z`,
      svgRect(cx - 94 * s, baseY - 14 * s, 188 * s, 32 * s, 14 * s),
    ].join('');
  }

  if (accessory === 'goggles') {
    const y = topY + 28 * s;
    return [
      PN`M${cx - 102 * s} ${y} H${cx + 102 * s}`,
      svgCircle(cx - 52 * s, y, 32 * s),
      svgCircle(cx + 52 * s, y, 32 * s),
      svgCircle(cx - 52 * s, y, 20 * s),
      svgCircle(cx + 52 * s, y, 20 * s),
    ].join('');
  }

  if (accessory === 'beanie') {
    const baseY = topY + 18 * s;
    return [
      P`M${cx - 88 * s} ${baseY} C${cx - 86 * s} ${baseY - 108 * s} ${cx + 86 * s} ${baseY - 108 * s} ${cx + 88 * s} ${baseY} Z`,
      PN`M${cx - 38 * s} ${baseY - 14 * s} Q${cx - 28 * s} ${baseY - 68 * s} ${cx} ${baseY - 82 * s} Q${cx + 28 * s} ${baseY - 68 * s} ${cx + 38 * s} ${baseY - 14 * s}`,
      svgRect(cx - 98 * s, baseY - 20 * s, 196 * s, 36 * s, 16 * s),
      svgCircle(cx, baseY - 98 * s, 26 * s),
    ].join('');
  }

  if (accessory === 'beret') {
    const baseY = topY + 14 * s;
    return [
      svgEllipse(cx + 12 * s, baseY - 22 * s, 118 * s, 44 * s, -8),
      PN`M${cx + 10 * s} ${baseY - 66 * s} Q${cx + 24 * s} ${baseY - 94 * s} ${cx + 38 * s} ${baseY - 88 * s}`,
    ].join('');
  }

  if (accessory === 'crescent_crown') {
    const baseY = topY + 12 * s;
    return [
      P`M${cx - 84 * s} ${baseY} Q${cx} ${baseY - 24 * s} ${cx + 84 * s} ${baseY} L${cx + 68 * s} ${baseY - 46 * s} L${cx + 28 * s} ${baseY - 24 * s} L${cx} ${baseY - 56 * s} L${cx - 28 * s} ${baseY - 24 * s} L${cx - 68 * s} ${baseY - 46 * s} Z`,
      svgCrescent(cx, baseY - 96 * s, 28 * s),
      svgStar(cx + 24 * s, baseY - 102 * s, 14 * s),
    ].join('');
  }

  if (accessory === 'sunhat') {
    const baseY = topY + 18 * s;
    return [
      svgEllipse(cx, baseY, 152 * s, 34 * s),
      P`M${cx - 82 * s} ${baseY - 4 * s} C${cx - 76 * s} ${baseY - 92 * s} ${cx + 76 * s} ${baseY - 92 * s} ${cx + 82 * s} ${baseY - 4 * s} Z`,
      PN`M${cx - 80 * s} ${baseY - 26 * s} Q${cx} ${baseY - 14 * s} ${cx + 80 * s} ${baseY - 26 * s}`,
      svgFlower(cx + 58 * s, baseY - 32 * s, 0.72 * s, 5),
    ].join('');
  }

  return '';
}

/**
 * Renders a foreground side/hand prop at anchor `(px, py)` on left or right side.
 */
export function renderSideProp(prop: string, px: number, py: number, complexity: ColoringComplexity): string {
  if (prop === 'balloon') {
    return [
      PN`M${px} ${py + 20} Q${px + 24} ${py + 95} ${px - 10} ${py + 165}`,
      svgEllipse(px, py - 58, 72, 92, -6),
      P`M${px - 14} ${py + 34} L${px} ${py + 22} L${px + 14} ${py + 34} Z`,
      complexity >= 2 ? svgStar(px - 8, py - 65, 24) : svgCircle(px - 22, py - 88, 14),
    ].join('');
  }

  if (prop === 'ice_cream' || prop === 'cupcake') {
    return [
      P`M${px - 44} ${py} L${px} ${py + 115} L${px + 44} ${py} Z`,
      PN`M${px - 26} ${py + 40} H${px + 26} M${px - 14} ${py + 75} H${px + 14}`,
      svgCircle(px, py - 24, 48),
      complexity >= 2 ? svgCircle(px, py - 76, 36) : '',
      svgCircle(px + 4, py - (complexity >= 2 ? 116 : 76), 14),
    ].join('');
  }

  if (prop === 'flower_bouquet' || prop === 'tulip') {
    return [
      PN`M${px} ${py - 28} Q${px + 12} ${py + 55} ${px} ${py + 135}`,
      P`M${px} ${py + 55} C${px - 56} ${py + 24} ${px - 48} ${py + 88} ${px} ${py + 82} Z`,
      P`M${px} ${py + 62} C${px + 56} ${py + 32} ${px + 48} ${py + 96} ${px} ${py + 88} Z`,
      svgFlower(px, py - 46, 1.15, complexity === 3 ? 6 : 5),
    ].join('');
  }

  if (prop === 'star_wand' || prop === 'rainbow_wand') {
    return [
      PN`M${px - 28} ${py + 125} L${px + 14} ${py - 32}`,
      svgStar(px + 18, py - 56, 56),
      svgStar(px + 18, py - 56, 26),
      complexity >= 2 ? svgSparkle(px - 34, py - 95, 20) : '',
    ].join('');
  }

  if (prop === 'ladybug_friend') {
    return [
      svgCircle(px, py + 55, 52),
      svgCircle(px, py + 12, 30),
      PN`M${px} ${py + 24} V${py + 106}`,
      svgCircle(px - 22, py + 52, 11),
      svgCircle(px + 22, py + 52, 11),
      svgCircle(px - 18, py + 82, 9),
      svgCircle(px + 18, py + 82, 9),
      PN`M${px - 14} ${py - 12} L${px - 26} ${py - 32} M${px + 14} ${py - 12} L${px + 26} ${py - 32}`,
    ].join('');
  }

  if (prop === 'gift_box' || prop === 'treasure_chest') {
    return [
      svgRect(px - 62, py - 10, 124, 108, 14),
      svgRect(px - 70, py - 34, 140, 32, 10),
      PN`M${px} ${py - 34} V${py + 98}`,
      P`M${px - 8} ${py - 38} C${px - 52} ${py - 84} ${px - 62} ${py - 40} ${px - 8} ${py - 38} Z`,
      P`M${px + 8} ${py - 38} C${px + 52} ${py - 84} ${px + 62} ${py - 40} ${px + 8} ${py - 38} Z`,
    ].join('');
  }

  if (prop === 'potion_bottle') {
    return [
      svgRect(px - 20, py - 78, 40, 26, 6),
      svgRect(px - 24, py - 54, 48, 40, 8),
      svgCircle(px, py + 32, 58),
      PN`M${px - 54} ${py + 30} Q${px} ${py + 48} ${px + 54} ${py + 30}`,
      svgHeart(px, py + 40, 22),
    ].join('');
  }

  if (prop === 'crystal_gem') {
    return [
      P`M${px} ${py - 72} L${px + 56} ${py - 12} L${px + 38} ${py + 96} H${px - 38} L${px - 56} ${py - 12} Z`,
      PN`M${px - 56} ${py - 12} H${px + 56} M${px} ${py - 72} L${px - 22} ${py - 12} L${px} ${py + 96} M${px} ${py - 72} L${px + 22} ${py - 12} L${px} ${py + 96}`,
    ].join('');
  }

  if (prop === 'starfish' || prop === 'pearl_shell') {
    return prop === 'starfish'
      ? [svgStar(px, py + 30, 68, 28, 5), svgCircle(px, py + 30, 14)].join('')
      : [
          P`M${px - 68} ${py + 65} C${px - 82} ${py - 28} ${px + 82} ${py - 28} ${px + 68} ${py + 65} H${px - 68} Z`,
          PN`M${px} ${py + 65} L${px - 36} ${py - 2} M${px} ${py + 65} V${py - 10} M${px} ${py + 65} L${px + 36} ${py - 2}`,
          svgCircle(px, py + 42, 20),
        ].join('');
  }

  if (prop === 'bubble_wand') {
    return [
      PN`M${px} ${py + 120} V${py + 10}`,
      svgCircle(px, py - 18, 30),
      svgCircle(px - 24, py - 88, 26),
      svgCircle(px + 22, py - 135, 34),
      svgCircle(px - 10, py - 188, 18),
    ].join('');
  }

  if (prop === 'mushroom_umbrella') {
    return svgToadstool(px, py + 115, 0.78, true);
  }

  if (prop === 'fish_friends') {
    const f = (fx: number, fy: number, s: number) =>
      [
        P`M${fx + 38 * s} ${fy} L${fx + 74 * s} ${fy - 26 * s} V${fy + 26 * s} Z`,
        svgEllipse(fx, fy, 48 * s, 30 * s),
        svgCircle(fx - 20 * s, fy - 5 * s, 7 * s, '#2B241D', true),
      ].join('');
    return [f(px, py + 20, 1), complexity >= 2 ? f(px + 18, py - 72, 0.75) : ''].join('');
  }

  if (prop === 'kite') {
    return [
      PN`M${px} ${py + 28} Q${px + 28} ${py + 96} ${px - 18} ${py + 158}`,
      P`M${px} ${py - 120} L${px + 66} ${py - 46} L${px} ${py + 44} L${px - 66} ${py - 46} Z`,
      PN`M${px} ${py - 120} V${py + 44} M${px - 66} ${py - 46} H${px + 66}`,
      svgHeart(px + 16, py + 110, 18),
    ].join('');
  }

  if (prop === 'giant_brush') {
    return [
      P`M${px - 22} ${py + 135} L${px + 24} ${py - 32} L${px + 42} ${py - 22} L${px - 4} ${py + 142} Z`,
      P`M${px + 18} ${py - 32} C${px + 20} ${py - 92} ${px + 72} ${py - 110} ${px + 68} ${py - 60} C${px + 64} ${py - 28} ${px + 44} ${py - 18} ${px + 18} ${py - 32} Z`,
      svgEllipse(px - 12, py + 112, 48, 34, -18),
      svgCircle(px - 26, py + 106, 8),
      svgCircle(px - 4, py + 120, 8),
    ].join('');
  }

  if (prop === 'lantern') {
    return [
      PN`M${px} ${py - 95} V${py - 46}`,
      P`M${px - 36} ${py - 46} H${px + 36} L${px + 52} ${py - 20} H${px - 52} Z`,
      svgRect(px - 42, py - 20, 84, 96, 16),
      svgRect(px - 48, py + 76, 96, 22, 8),
      svgHeart(px, py + 28, 22),
      complexity >= 2 ? svgSparkle(px - 62, py - 45, 18) : '',
    ].join('');
  }

  if (prop === 'magic_book') {
    return [
      P`M${px - 76} ${py + 4} Q${px - 36} ${py - 16} ${px} ${py + 12} Q${px + 36} ${py - 16} ${px + 76} ${py + 4} V${py + 96} Q${px + 36} ${py + 76} ${px} ${py + 102} Q${px - 36} ${py + 76} ${px - 76} ${py + 96} Z`,
      PN`M${px} ${py + 12} V${py + 102}`,
      svgStar(px, py - 46, 30),
      svgSparkle(px - 46, py - 74, 16),
    ].join('');
  }

  if (prop === 'sandcastle') {
    return [
      svgRect(px - 58, py + 18, 116, 76, 8),
      svgRect(px - 30, py - 34, 60, 56, 6),
      P`M${px - 36} ${py - 34} L${px} ${py - 84} L${px + 36} ${py - 34} Z`,
      P`M${px} ${py - 84} V${py - 122} L${px + 34} ${py - 108} L${px} ${py - 96} Z`,
      P`M${px - 18} ${py + 94} V${py + 58} A18 18 0 0 1 ${px + 18} ${py + 58} V${py + 94} Z`,
    ].join('');
  }

  if (prop === 'watering_can') {
    return [
      PN`M${px - 24} ${py - 2} C${px - 32} ${py - 56} ${px + 32} ${py - 56} ${px + 26} ${py - 2}`,
      P`M${px - 42} ${py + 46} L${px - 88} ${py - 12} L${px - 72} ${py - 26} L${px - 34} ${py + 18} Z`,
      svgRect(px - 42, py - 4, 84, 92, 16),
      svgHeart(px, py + 42, 20),
    ].join('');
  }

  return '';
}
