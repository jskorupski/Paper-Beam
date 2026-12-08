import type { ColoringComplexity } from '../../core/types';
import {
  round1,
  svgCircle,
  svgEllipse,
  svgFlower,
  svgHeart,
  svgPath,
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
      svgPath(
        `M${round1(cx - w)} ${round1(baseY)} ` +
          `L${round1(cx - w * 1.08)} ${round1(baseY - h * 0.82)} ` +
          `L${round1(cx - w * 0.44)} ${round1(baseY - h * 0.42)} ` +
          `L${round1(cx)} ${round1(baseY - h * 1.08)} ` +
          `L${round1(cx + w * 0.44)} ${round1(baseY - h * 0.42)} ` +
          `L${round1(cx + w * 1.08)} ${round1(baseY - h * 0.82)} ` +
          `L${round1(cx + w)} ${round1(baseY)} Z`
      ),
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
      svgPath(
        `M${round1(cx - 88 * s)} ${round1(baseY - 4 * s)} ` +
          `Q${round1(cx - 65 * s)} ${round1(baseY - 125 * s)} ${round1(cx + 26 * s)} ${round1(baseY - 172 * s)} ` +
          `Q${round1(cx + 56 * s)} ${round1(baseY - 105 * s)} ${round1(cx + 88 * s)} ${round1(baseY - 4 * s)} Z`
      ),
      svgStar(cx - 6 * s, baseY - 72 * s, 26 * s),
    ].join('');
  }

  if (accessory === 'bow') {
    const y = topY + 6 * s;
    return [
      svgPath(
        `M${round1(cx - 14 * s)} ${round1(y)} ` +
          `C${round1(cx - 65 * s)} ${round1(y - 54 * s)} ${round1(cx - 102 * s)} ${round1(y - 12 * s)} ${round1(cx - 88 * s)} ${round1(y + 24 * s)} ` +
          `C${round1(cx - 72 * s)} ${round1(y + 52 * s)} ${round1(cx - 32 * s)} ${round1(y + 28 * s)} ${round1(cx - 14 * s)} ${round1(y)} Z`
      ),
      svgPath(
        `M${round1(cx + 14 * s)} ${round1(y)} ` +
          `C${round1(cx + 65 * s)} ${round1(y - 54 * s)} ${round1(cx + 102 * s)} ${round1(y - 12 * s)} ${round1(cx + 88 * s)} ${round1(y + 24 * s)} ` +
          `C${round1(cx + 72 * s)} ${round1(y + 52 * s)} ${round1(cx + 32 * s)} ${round1(y + 28 * s)} ${round1(cx + 14 * s)} ${round1(y)} Z`
      ),
      svgCircle(cx, y + 2 * s, 22 * s),
    ].join('');
  }

  if (accessory === 'party') {
    const baseY = topY + 14 * s;
    return [
      svgPath(
        `M${round1(cx - 64 * s)} ${round1(baseY)} L${round1(cx)} ${round1(baseY - 150 * s)} L${round1(cx + 64 * s)} ${round1(baseY)} Z`
      ),
      svgPath(
        `M${round1(cx - 42 * s)} ${round1(baseY - 50 * s)} Q${round1(cx)} ${round1(baseY - 38 * s)} ${round1(cx + 42 * s)} ${round1(baseY - 50 * s)} ` +
          `M${round1(cx - 24 * s)} ${round1(baseY - 96 * s)} Q${round1(cx)} ${round1(baseY - 86 * s)} ${round1(cx + 24 * s)} ${round1(baseY - 96 * s)}`,
        'none'
      ),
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
      svgPath(
        `M${round1(cx - 76 * s)} ${round1(baseY)} C${round1(cx - 76 * s)} ${round1(baseY - 72 * s)} ${round1(cx + 76 * s)} ${round1(baseY - 72 * s)} ${round1(cx + 76 * s)} ${round1(baseY)} Z`
      ),
      svgRect(cx - 94 * s, baseY - 14 * s, 188 * s, 32 * s, 14 * s),
    ].join('');
  }

  if (accessory === 'goggles') {
    const y = topY + 28 * s;
    return [
      svgPath(`M${round1(cx - 102 * s)} ${round1(y)} H${round1(cx + 102 * s)}`, 'none'),
      svgCircle(cx - 52 * s, y, 32 * s),
      svgCircle(cx + 52 * s, y, 32 * s),
      svgCircle(cx - 52 * s, y, 20 * s),
      svgCircle(cx + 52 * s, y, 20 * s),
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
      svgPath(
        `M${round1(px)} ${round1(py + 20)} Q${round1(px + 24)} ${round1(py + 95)} ${round1(px - 10)} ${round1(py + 165)}`,
        'none'
      ),
      svgEllipse(px, py - 58, 72, 92, -6),
      svgPath(
        `M${round1(px - 14)} ${round1(py + 34)} L${round1(px)} ${round1(py + 22)} L${round1(px + 14)} ${round1(py + 34)} Z`
      ),
      complexity >= 2 ? svgStar(px - 8, py - 65, 24) : svgCircle(px - 22, py - 88, 14),
    ].join('');
  }

  if (prop === 'ice_cream' || prop === 'cupcake') {
    return [
      svgPath(
        `M${round1(px - 44)} ${round1(py)} L${round1(px)} ${round1(py + 115)} L${round1(px + 44)} ${round1(py)} Z`
      ),
      svgPath(
        `M${round1(px - 26)} ${round1(py + 40)} H${round1(px + 26)} M${round1(px - 14)} ${round1(py + 75)} H${round1(px + 14)}`,
        'none'
      ),
      svgCircle(px, py - 24, 48),
      complexity >= 2 ? svgCircle(px, py - 76, 36) : '',
      svgCircle(px + 4, py - (complexity >= 2 ? 116 : 76), 14),
    ].join('');
  }

  if (prop === 'flower_bouquet' || prop === 'tulip') {
    return [
      svgPath(
        `M${round1(px)} ${round1(py - 28)} Q${round1(px + 12)} ${round1(py + 55)} ${round1(px)} ${round1(py + 135)}`,
        'none'
      ),
      svgPath(
        `M${round1(px)} ${round1(py + 55)} C${round1(px - 56)} ${round1(py + 24)} ${round1(px - 48)} ${round1(py + 88)} ${round1(px)} ${round1(py + 82)} Z`
      ),
      svgPath(
        `M${round1(px)} ${round1(py + 62)} C${round1(px + 56)} ${round1(py + 32)} ${round1(px + 48)} ${round1(py + 96)} ${round1(px)} ${round1(py + 88)} Z`
      ),
      svgFlower(px, py - 46, 1.15, complexity === 3 ? 6 : 5),
    ].join('');
  }

  if (prop === 'star_wand' || prop === 'rainbow_wand') {
    return [
      svgPath(`M${round1(px - 28)} ${round1(py + 125)} L${round1(px + 14)} ${round1(py - 32)}`, 'none'),
      svgStar(px + 18, py - 56, 56),
      svgStar(px + 18, py - 56, 26),
      complexity >= 2 ? svgSparkle(px - 34, py - 95, 20) : '',
    ].join('');
  }

  if (prop === 'ladybug_friend') {
    return [
      svgCircle(px, py + 55, 52),
      svgCircle(px, py + 12, 30),
      svgPath(`M${round1(px)} ${round1(py + 24)} V${round1(py + 106)}`, 'none'),
      svgCircle(px - 22, py + 52, 11),
      svgCircle(px + 22, py + 52, 11),
      svgCircle(px - 18, py + 82, 9),
      svgCircle(px + 18, py + 82, 9),
      svgPath(
        `M${round1(px - 14)} ${round1(py - 12)} L${round1(px - 26)} ${round1(py - 32)} M${round1(px + 14)} ${round1(py - 12)} L${round1(px + 26)} ${round1(py - 32)}`,
        'none'
      ),
    ].join('');
  }

  if (prop === 'gift_box' || prop === 'treasure_chest') {
    return [
      svgRect(px - 62, py - 10, 124, 108, 14),
      svgRect(px - 70, py - 34, 140, 32, 10),
      svgPath(`M${round1(px)} ${round1(py - 34)} V${round1(py + 98)}`, 'none'),
      svgPath(
        `M${round1(px - 8)} ${round1(py - 38)} C${round1(px - 52)} ${round1(py - 84)} ${round1(px - 62)} ${round1(py - 40)} ${round1(px - 8)} ${round1(py - 38)} Z`
      ),
      svgPath(
        `M${round1(px + 8)} ${round1(py - 38)} C${round1(px + 52)} ${round1(py - 84)} ${round1(px + 62)} ${round1(py - 40)} ${round1(px + 8)} ${round1(py - 38)} Z`
      ),
    ].join('');
  }

  if (prop === 'potion_bottle') {
    return [
      svgRect(px - 20, py - 78, 40, 26, 6),
      svgRect(px - 24, py - 54, 48, 40, 8),
      svgCircle(px, py + 32, 58),
      svgPath(
        `M${round1(px - 54)} ${round1(py + 30)} Q${round1(px)} ${round1(py + 48)} ${round1(px + 54)} ${round1(py + 30)}`,
        'none'
      ),
      svgHeart(px, py + 40, 22),
    ].join('');
  }

  if (prop === 'crystal_gem') {
    return [
      svgPath(
        `M${round1(px)} ${round1(py - 72)} L${round1(px + 56)} ${round1(py - 12)} L${round1(px + 38)} ${round1(py + 96)} H${round1(px - 38)} L${round1(px - 56)} ${round1(py - 12)} Z`
      ),
      svgPath(
        `M${round1(px - 56)} ${round1(py - 12)} H${round1(px + 56)} M${round1(px)} ${round1(py - 72)} L${round1(px - 22)} ${round1(py - 12)} L${round1(px)} ${round1(py + 96)} M${round1(px)} ${round1(py - 72)} L${round1(px + 22)} ${round1(py - 12)} L${round1(px)} ${round1(py + 96)}`,
        'none'
      ),
    ].join('');
  }

  if (prop === 'starfish' || prop === 'pearl_shell') {
    return prop === 'starfish'
      ? [svgStar(px, py + 30, 68, 28, 5), svgCircle(px, py + 30, 14)].join('')
      : [
          svgPath(
            `M${round1(px - 68)} ${round1(py + 65)} C${round1(px - 82)} ${round1(py - 28)} ${round1(px + 82)} ${round1(py - 28)} ${round1(px + 68)} ${round1(py + 65)} H${round1(px - 68)} Z`
          ),
          svgPath(
            `M${round1(px)} ${round1(py + 65)} L${round1(px - 36)} ${round1(py - 2)} M${round1(px)} ${round1(py + 65)} V${round1(py - 10)} M${round1(px)} ${round1(py + 65)} L${round1(px + 36)} ${round1(py - 2)}`,
            'none'
          ),
          svgCircle(px, py + 42, 20),
        ].join('');
  }

  if (prop === 'bubble_wand') {
    return [
      svgPath(`M${round1(px)} ${round1(py + 120)} V${round1(py + 10)}`, 'none'),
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
        svgPath(
          `M${round1(fx + 38 * s)} ${round1(fy)} L${round1(fx + 74 * s)} ${round1(fy - 26 * s)} V${round1(fy + 26 * s)} Z`
        ),
        svgEllipse(fx, fy, 48 * s, 30 * s),
        svgCircle(fx - 20 * s, fy - 5 * s, 7 * s, '#2B241D', true),
      ].join('');
    return [f(px, py + 20, 1), complexity >= 2 ? f(px + 18, py - 72, 0.75) : ''].join('');
  }

  return '';
}
