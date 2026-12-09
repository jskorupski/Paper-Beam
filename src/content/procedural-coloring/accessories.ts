import type { ColoringComplexity } from '../../core/types';
import {
  round1,
  svgCircle,
  svgCrescent,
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

  if (accessory === 'beanie') {
    const baseY = topY + 18 * s;
    return [
      svgPath(
        `M${round1(cx - 88 * s)} ${round1(baseY)} C${round1(cx - 86 * s)} ${round1(baseY - 108 * s)} ${round1(cx + 86 * s)} ${round1(baseY - 108 * s)} ${round1(cx + 88 * s)} ${round1(baseY)} Z`
      ),
      svgPath(
        `M${round1(cx - 38 * s)} ${round1(baseY - 14 * s)} Q${round1(cx - 28 * s)} ${round1(baseY - 68 * s)} ${round1(cx)} ${round1(baseY - 82 * s)} Q${round1(cx + 28 * s)} ${round1(baseY - 68 * s)} ${round1(cx + 38 * s)} ${round1(baseY - 14 * s)}`,
        'none'
      ),
      svgRect(cx - 98 * s, baseY - 20 * s, 196 * s, 36 * s, 16 * s),
      svgCircle(cx, baseY - 98 * s, 26 * s),
    ].join('');
  }

  if (accessory === 'beret') {
    const baseY = topY + 14 * s;
    return [
      svgEllipse(cx + 12 * s, baseY - 22 * s, 118 * s, 44 * s, -8),
      svgPath(
        `M${round1(cx + 10 * s)} ${round1(baseY - 66 * s)} Q${round1(cx + 24 * s)} ${round1(baseY - 94 * s)} ${round1(cx + 38 * s)} ${round1(baseY - 88 * s)}`,
        'none'
      ),
    ].join('');
  }

  if (accessory === 'crescent_crown') {
    const baseY = topY + 12 * s;
    return [
      svgPath(
        `M${round1(cx - 84 * s)} ${round1(baseY)} Q${round1(cx)} ${round1(baseY - 24 * s)} ${round1(cx + 84 * s)} ${round1(baseY)} L${round1(cx + 68 * s)} ${round1(baseY - 46 * s)} L${round1(cx + 28 * s)} ${round1(baseY - 24 * s)} L${round1(cx)} ${round1(baseY - 56 * s)} L${round1(cx - 28 * s)} ${round1(baseY - 24 * s)} L${round1(cx - 68 * s)} ${round1(baseY - 46 * s)} Z`
      ),
      svgCrescent(cx, baseY - 96 * s, 28 * s),
      svgStar(cx + 24 * s, baseY - 102 * s, 14 * s),
    ].join('');
  }

  if (accessory === 'sunhat') {
    const baseY = topY + 18 * s;
    return [
      svgEllipse(cx, baseY, 152 * s, 34 * s),
      svgPath(
        `M${round1(cx - 82 * s)} ${round1(baseY - 4 * s)} C${round1(cx - 76 * s)} ${round1(baseY - 92 * s)} ${round1(cx + 76 * s)} ${round1(baseY - 92 * s)} ${round1(cx + 82 * s)} ${round1(baseY - 4 * s)} Z`
      ),
      svgPath(
        `M${round1(cx - 80 * s)} ${round1(baseY - 26 * s)} Q${round1(cx)} ${round1(baseY - 14 * s)} ${round1(cx + 80 * s)} ${round1(baseY - 26 * s)}`,
        'none'
      ),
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

  if (prop === 'kite') {
    return [
      svgPath(
        `M${round1(px)} ${round1(py + 28)} Q${round1(px + 28)} ${round1(py + 96)} ${round1(px - 18)} ${round1(py + 158)}`,
        'none'
      ),
      svgPath(
        `M${round1(px)} ${round1(py - 120)} L${round1(px + 66)} ${round1(py - 46)} L${round1(px)} ${round1(py + 44)} L${round1(px - 66)} ${round1(py - 46)} Z`
      ),
      svgPath(
        `M${round1(px)} ${round1(py - 120)} V${round1(py + 44)} M${round1(px - 66)} ${round1(py - 46)} H${round1(px + 66)}`,
        'none'
      ),
      svgHeart(px + 16, py + 110, 18),
    ].join('');
  }

  if (prop === 'giant_brush') {
    return [
      svgPath(
        `M${round1(px - 22)} ${round1(py + 135)} L${round1(px + 24)} ${round1(py - 32)} L${round1(px + 42)} ${round1(py - 22)} L${round1(px - 4)} ${round1(py + 142)} Z`
      ),
      svgPath(
        `M${round1(px + 18)} ${round1(py - 32)} C${round1(px + 20)} ${round1(py - 92)} ${round1(px + 72)} ${round1(py - 110)} ${round1(px + 68)} ${round1(py - 60)} C${round1(px + 64)} ${round1(py - 28)} ${round1(px + 44)} ${round1(py - 18)} ${round1(px + 18)} ${round1(py - 32)} Z`
      ),
      svgEllipse(px - 12, py + 112, 48, 34, -18),
      svgCircle(px - 26, py + 106, 8),
      svgCircle(px - 4, py + 120, 8),
    ].join('');
  }

  if (prop === 'lantern') {
    return [
      svgPath(`M${round1(px)} ${round1(py - 95)} V${round1(py - 46)}`, 'none'),
      svgPath(
        `M${round1(px - 36)} ${round1(py - 46)} H${round1(px + 36)} L${round1(px + 52)} ${round1(py - 20)} H${round1(px - 52)} Z`
      ),
      svgRect(px - 42, py - 20, 84, 96, 16),
      svgRect(px - 48, py + 76, 96, 22, 8),
      svgHeart(px, py + 28, 22),
      complexity >= 2 ? svgSparkle(px - 62, py - 45, 18) : '',
    ].join('');
  }

  if (prop === 'magic_book') {
    return [
      svgPath(
        `M${round1(px - 76)} ${round1(py + 4)} Q${round1(px - 36)} ${round1(py - 16)} ${round1(px)} ${round1(py + 12)} Q${round1(px + 36)} ${round1(py - 16)} ${round1(px + 76)} ${round1(py + 4)} V${round1(py + 96)} Q${round1(px + 36)} ${round1(py + 76)} ${round1(px)} ${round1(py + 102)} Q${round1(px - 36)} ${round1(py + 76)} ${round1(px - 76)} ${round1(py + 96)} Z`
      ),
      svgPath(`M${round1(px)} ${round1(py + 12)} V${round1(py + 102)}`, 'none'),
      svgStar(px, py - 46, 30),
      svgSparkle(px - 46, py - 74, 16),
    ].join('');
  }

  if (prop === 'sandcastle') {
    return [
      svgRect(px - 58, py + 18, 116, 76, 8),
      svgRect(px - 30, py - 34, 60, 56, 6),
      svgPath(
        `M${round1(px - 36)} ${round1(py - 34)} L${round1(px)} ${round1(py - 84)} L${round1(px + 36)} ${round1(py - 34)} Z`
      ),
      svgPath(
        `M${round1(px)} ${round1(py - 84)} V${round1(py - 122)} L${round1(px + 34)} ${round1(py - 108)} L${round1(px)} ${round1(py - 96)} Z`
      ),
      svgPath(
        `M${round1(px - 18)} ${round1(py + 94)} V${round1(py + 58)} A18 18 0 0 1 ${round1(px + 18)} ${round1(py + 58)} V${round1(py + 94)} Z`
      ),
    ].join('');
  }

  if (prop === 'watering_can') {
    return [
      svgPath(
        `M${round1(px - 24)} ${round1(py - 2)} C${round1(px - 32)} ${round1(py - 56)} ${round1(px + 32)} ${round1(py - 56)} ${round1(px + 26)} ${round1(py - 2)}`,
        'none'
      ),
      svgPath(
        `M${round1(px - 42)} ${round1(py + 46)} L${round1(px - 88)} ${round1(py - 12)} L${round1(px - 72)} ${round1(py - 26)} L${round1(px - 34)} ${round1(py + 18)} Z`
      ),
      svgRect(px - 42, py - 4, 84, 92, 16),
      svgHeart(px, py + 42, 20),
    ].join('');
  }

  return '';
}
