import {
  getWrappedStampPositions,
  MAX_PATTERN_DAB_RADIUS_PX,
  PATTERN_TILE_SIZE,
  type PatternTileStroke,
  resolvePatternStrokeSizePx,
} from '../core/pattern-math';
import { createPrng, deriveSeed } from '../core/prng';
import { decodeAssetRgbaToBytes } from '../core/rle-codec';
import type { PatternAsset, PatternTilingMode, StarterPatternDef } from '../core/types';

export { applyPatternBucketFill } from './pattern-bucket-fill';

function createTileCanvas(
  width: number,
  height: number
): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to create 2D context for pattern tile');
  return { canvas, ctx };
}

function drawWrapped(x: number, y: number, size: number, drawAt: (px: number, py: number) => void): void {
  const offsets = [0, -size, size] as const;
  for (const dy of offsets) {
    for (const dx of offsets) {
      drawAt(x + dx, y + dy);
    }
  }
}

function drawStarPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  points: number,
  rotRad = -Math.PI / 2
): void {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const ang = rotRad + (i * Math.PI) / points;
    const px = cx + Math.cos(ang) * r;
    const py = cy + Math.sin(ang) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function drawHeartPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(cx, cy + r * 0.72);
  ctx.bezierCurveTo(cx - r * 1.15, cy + r * 0.05, cx - r * 0.95, cy - r * 0.85, cx, cy - r * 0.28);
  ctx.bezierCurveTo(cx + r * 0.95, cy - r * 0.85, cx + r * 1.15, cy + r * 0.05, cx, cy + r * 0.72);
  ctx.closePath();
}

function drawStarterMotif(ctx: CanvasRenderingContext2D, def: StarterPatternDef, size: number): void {
  const s = size / PATTERN_TILE_SIZE;
  const sc = (v: number): number => v * s;

  switch (def.motif) {
    case 'polka': {
      const dots = [
        { x: 64, y: 64, r: 24, c: def.accentHex },
        { x: 192, y: 64, r: 24, c: '#FF7A1A' },
        { x: 0, y: 192, r: 24, c: '#00AEEF' },
        { x: 128, y: 192, r: 24, c: def.accentHex },
        { x: 128, y: 128, r: 10, c: '#FCD116' },
        { x: 0, y: 0, r: 10, c: '#00A86B' },
      ];
      for (const d of dots) {
        drawWrapped(sc(d.x), sc(d.y), size, (px, py) => {
          ctx.fillStyle = d.c;
          ctx.beginPath();
          ctx.arc(px, py, sc(d.r), 0, Math.PI * 2);
          ctx.fill();
        });
      }
      return;
    }

    case 'stars': {
      const stars = [
        { x: 64, y: 64, r: 24, c: def.accentHex, pts: 5 },
        { x: 192, y: 64, r: 17, c: '#FFB79E', pts: 5 },
        { x: 0, y: 192, r: 22, c: '#00AEEF', pts: 5 },
        { x: 128, y: 192, r: 24, c: def.accentHex, pts: 5 },
        { x: 128, y: 128, r: 10, c: '#FFFFFF', pts: 4 },
        { x: 256, y: 128, r: 9, c: '#9BE8C8', pts: 4 },
      ];
      for (const st of stars) {
        drawWrapped(sc(st.x), sc(st.y), size, (px, py) => {
          ctx.fillStyle = st.c;
          drawStarPath(ctx, px, py, sc(st.r), sc(st.r * 0.44), st.pts);
          ctx.fill();
        });
      }
      return;
    }

    case 'hearts': {
      const hearts = [
        { x: 64, y: 64, r: 25, c: def.accentHex },
        { x: 192, y: 64, r: 18, c: '#7B4BB7' },
        { x: 128, y: 128, r: 12, c: '#FF9EC7' },
        { x: 64, y: 192, r: 18, c: '#FF7A1A' },
        { x: 192, y: 192, r: 25, c: def.accentHex },
      ];
      for (const h of hearts) {
        drawWrapped(sc(h.x), sc(h.y), size, (px, py) => {
          ctx.fillStyle = h.c;
          drawHeartPath(ctx, px, py, sc(h.r));
          ctx.fill();
        });
      }
      return;
    }

    case 'stripes': {
      const step = size / 4;
      ctx.lineCap = 'butt';
      for (let x = -size * 2; x <= size * 2; x += step) {
        ctx.strokeStyle = def.accentHex;
        ctx.lineWidth = step * 0.36;
        ctx.beginPath();
        ctx.moveTo(x, -step);
        ctx.lineTo(x + size + step * 2, size + step);
        ctx.stroke();

        ctx.strokeStyle = '#FF9EC7';
        ctx.lineWidth = step * 0.12;
        ctx.beginPath();
        ctx.moveTo(x + step * 0.45, -step);
        ctx.lineTo(x + step * 0.45 + size + step * 2, size + step);
        ctx.stroke();
      }
      return;
    }

    case 'waves': {
      const rows = 4;
      const rowH = size / rows;
      const amp = rowH * 0.24;
      for (let r = -1; r <= rows; r++) {
        const baseY = r * rowH + rowH * 0.5;
        ctx.strokeStyle = r % 2 === 0 ? def.accentHex : '#00AEEF';
        ctx.lineWidth = sc(10);
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let i = 0; i <= 32; i++) {
          const t = i / 32;
          const x = t * size;
          const y = baseY + Math.sin(t * Math.PI * 4) * amp;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      return;
    }

    case 'checkers': {
      const cell = size / 4;
      for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 4; col++) {
          if ((row + col) % 2 === 0) {
            ctx.fillStyle = def.accentHex;
            ctx.globalAlpha = 0.78;
            ctx.fillRect(col * cell, row * cell, cell, cell);
          } else {
            ctx.fillStyle = '#FCD116';
            ctx.globalAlpha = 0.25;
            ctx.fillRect(col * cell, row * cell, cell, cell);
          }
        }
      }
      ctx.globalAlpha = 1;
      return;
    }

    case 'diamonds': {
      const centers = [
        { x: 64, y: 64, r: 28, c: def.accentHex },
        { x: 192, y: 64, r: 28, c: '#00AEEF' },
        { x: 0, y: 192, r: 28, c: '#00AEEF' },
        { x: 128, y: 192, r: 28, c: def.accentHex },
        { x: 128, y: 128, r: 16, c: '#FCD116' },
      ];
      for (const d of centers) {
        drawWrapped(sc(d.x), sc(d.y), size, (px, py) => {
          const r = sc(d.r);
          ctx.fillStyle = d.c;
          ctx.beginPath();
          ctx.moveTo(px, py - r);
          ctx.lineTo(px + r * 0.78, py);
          ctx.lineTo(px, py + r);
          ctx.lineTo(px - r * 0.78, py);
          ctx.closePath();
          ctx.fill();

          ctx.fillStyle = 'rgba(255,255,255,0.4)';
          ctx.beginPath();
          ctx.moveTo(px, py - r * 0.65);
          ctx.lineTo(px + r * 0.35, py);
          ctx.lineTo(px, py + r * 0.2);
          ctx.lineTo(px - r * 0.35, py);
          ctx.closePath();
          ctx.fill();
        });
      }
      return;
    }

    case 'confetti': {
      const pieces = [
        { x: 36, y: 42, ang: 0.4, c: '#EE3233', w: 20, h: 9 },
        { x: 118, y: 34, ang: -0.6, c: '#00AEEF', w: 18, h: 8 },
        { x: 204, y: 58, ang: 0.9, c: '#FCD116', w: 22, h: 9 },
        { x: 74, y: 124, ang: -0.4, c: '#FF69B4', w: 20, h: 9 },
        { x: 174, y: 138, ang: 0.3, c: '#00A86B', w: 20, h: 9 },
        { x: 42, y: 208, ang: 1.1, c: '#7B4BB7', w: 18, h: 8 },
        { x: 138, y: 214, ang: -0.8, c: '#FF7A1A', w: 22, h: 9 },
        { x: 228, y: 196, ang: 0.5, c: '#00AEEF', w: 18, h: 8 },
      ];
      for (const p of pieces) {
        drawWrapped(sc(p.x), sc(p.y), size, (px, py) => {
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(p.ang);
          ctx.fillStyle = p.c;
          ctx.beginPath();
          ctx.roundRect(sc(-p.w * 0.5), sc(-p.h * 0.5), sc(p.w), sc(p.h), sc(4));
          ctx.fill();
          ctx.restore();
        });
      }
      return;
    }

    case 'florals': {
      const blooms = [
        { x: 64, y: 64, petal: def.accentHex, center: '#FCD116' },
        { x: 192, y: 128, petal: '#7B4BB7', center: '#FFF099' },
        { x: 64, y: 192, petal: '#FF7A1A', center: '#FCD116' },
        { x: 192, y: 0, petal: def.accentHex, center: '#FCD116' },
      ];
      for (const b of blooms) {
        drawWrapped(sc(b.x), sc(b.y), size, (px, py) => {
          ctx.fillStyle = b.petal;
          for (let i = 0; i < 6; i++) {
            const ang = (i * Math.PI) / 3;
            ctx.beginPath();
            ctx.arc(px + Math.cos(ang) * sc(16), py + Math.sin(ang) * sc(16), sc(10), 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.fillStyle = b.center;
          ctx.beginPath();
          ctx.arc(px, py, sc(10), 0, Math.PI * 2);
          ctx.fill();
        });
      }
      return;
    }

    case 'fish': {
      const fishes = [
        { x: 64, y: 64, body: def.accentHex, dir: 1 },
        { x: 192, y: 64, body: '#00AEEF', dir: -1 },
        { x: 0, y: 192, body: '#FF69B4', dir: 1 },
        { x: 128, y: 192, body: def.accentHex, dir: -1 },
      ];
      for (const f of fishes) {
        drawWrapped(sc(f.x), sc(f.y), size, (px, py) => {
          ctx.save();
          ctx.translate(px, py);
          ctx.scale(f.dir, 1);
          ctx.fillStyle = f.body;
          ctx.beginPath();
          ctx.ellipse(0, 0, sc(22), sc(13), 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.beginPath();
          ctx.moveTo(-sc(18), 0);
          ctx.lineTo(-sc(32), -sc(12));
          ctx.lineTo(-sc(32), sc(12));
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.arc(sc(10), -sc(3), sc(3.5), 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#23272F';
          ctx.beginPath();
          ctx.arc(sc(11), -sc(3), sc(1.8), 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        });
      }
      return;
    }

    case 'planets': {
      const bodies = [
        { x: 68, y: 68, r: 22, c: def.accentHex, ring: '#FCD116' },
        { x: 196, y: 196, r: 20, c: '#FF69B4', ring: '#9BE8C8' },
      ];
      for (const b of bodies) {
        drawWrapped(sc(b.x), sc(b.y), size, (px, py) => {
          ctx.fillStyle = b.c;
          ctx.beginPath();
          ctx.arc(px, py, sc(b.r), 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = b.ring;
          ctx.lineWidth = sc(4.5);
          ctx.beginPath();
          ctx.ellipse(px, py, sc(b.r * 1.6), sc(b.r * 0.45), -0.35, 0, Math.PI * 2);
          ctx.stroke();
        });
      }
      for (const st of [
        { x: 196, y: 64, r: 10 },
        { x: 64, y: 196, r: 11 },
        { x: 132, y: 128, r: 7 },
      ]) {
        drawWrapped(sc(st.x), sc(st.y), size, (px, py) => {
          ctx.fillStyle = '#FCD116';
          drawStarPath(ctx, px, py, sc(st.r), sc(st.r * 0.42), 4);
          ctx.fill();
        });
      }
      return;
    }

    case 'leaves': {
      const leaves = [
        { x: 64, y: 64, ang: -0.5, c: def.accentHex },
        { x: 192, y: 64, ang: 0.5, c: '#7BC96F' },
        { x: 0, y: 192, ang: 0.5, c: '#00A86B' },
        { x: 128, y: 192, ang: -0.5, c: '#2E8B57' },
      ];
      for (const lf of leaves) {
        drawWrapped(sc(lf.x), sc(lf.y), size, (px, py) => {
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(lf.ang);
          ctx.fillStyle = lf.c;
          ctx.beginPath();
          ctx.moveTo(0, -sc(26));
          ctx.quadraticCurveTo(sc(22), 0, 0, sc(26));
          ctx.quadraticCurveTo(-sc(22), 0, 0, -sc(26));
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = '#ECF9F0';
          ctx.lineWidth = sc(2.5);
          ctx.beginPath();
          ctx.moveTo(0, -sc(18));
          ctx.lineTo(0, sc(20));
          ctx.stroke();
          ctx.restore();
        });
      }
      return;
    }
  }
}

/**
 * Renders one of the 12 curated starter patterns into a seamless `size × size` tile canvas.
 */
export function renderStarterPatternTile(
  def: StarterPatternDef,
  size = PATTERN_TILE_SIZE
): HTMLCanvasElement {
  const { canvas, ctx } = createTileCanvas(size, size);
  canvas.dataset.patternTiling = 'grid';
  ctx.fillStyle = def.bgHex;
  ctx.fillRect(0, 0, size, size);
  drawStarterMotif(ctx, def, size);
  return canvas;
}

/**
 * Stamps a single dab across all modulo-wrapped positions with shared deterministic seed.
 */
export function stampPatternTileDab(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  color: string,
  sizePx: number,
  seed: number,
  tiling: PatternTilingMode,
  tileSize = PATTERN_TILE_SIZE
): void {
  const scale = tileSize / PATTERN_TILE_SIZE;
  const maxR = MAX_PATTERN_DAB_RADIUS_PX * scale;
  const radius = Math.min(Math.max(2, sizePx * 0.5 * scale), maxR);
  const rng = createPrng(seed);
  const jitterR = Math.min(maxR, radius * (0.94 + rng.nextFloat() * 0.12));
  const positions = getWrappedStampPositions(x * scale, y * scale, Math.ceil(jitterR) + 1, tiling, tileSize);

  ctx.save();
  ctx.fillStyle = color;
  for (const pos of positions) {
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, jitterR, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/**
 * Renders custom child-drawn strokes into a seamless `size × size` pattern tile.
 */
export function renderCustomPatternTile(
  tiling: PatternTilingMode,
  bgHex: string,
  strokes: readonly PatternTileStroke[],
  size = PATTERN_TILE_SIZE
): HTMLCanvasElement {
  const { canvas, ctx } = createTileCanvas(size, size);
  canvas.dataset.patternTiling = tiling;
  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, size, size);

  for (const stroke of strokes) {
    const pts = stroke.points;
    if (pts.length === 0) continue;
    const drawColor = stroke.erase ? bgHex : stroke.color;
    const step = Math.max(2, stroke.sizePx * 0.28);
    let dabIdx = 0;
    stampPatternTileDab(
      ctx,
      pts[0].x,
      pts[0].y,
      drawColor,
      resolvePatternStrokeSizePx(stroke.sizePx, pts[0].p),
      deriveSeed(stroke.seed, ++dabIdx),
      tiling,
      size
    );
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1];
      const curr = pts[i];
      const dist = Math.hypot(curr.x - prev.x, curr.y - prev.y);
      const count = Math.max(1, Math.ceil(dist / step));
      const hasPressure = prev.p !== undefined || curr.p !== undefined;
      const prevP = prev.p !== undefined && Number.isFinite(prev.p) && prev.p > 0 ? prev.p : 0.5;
      const currP = curr.p !== undefined && Number.isFinite(curr.p) && curr.p > 0 ? curr.p : 0.5;
      for (let k = 1; k <= count; k++) {
        const t = k / count;
        const px = prev.x + (curr.x - prev.x) * t;
        const py = prev.y + (curr.y - prev.y) * t;
        const segSizePx = hasPressure
          ? resolvePatternStrokeSizePx(stroke.sizePx, prevP + (currP - prevP) * t)
          : stroke.sizePx;
        stampPatternTileDab(
          ctx,
          px,
          py,
          drawColor,
          segSizePx,
          deriveSeed(stroke.seed, ++dabIdx),
          tiling,
          size
        );
      }
    }
  }
  return canvas;
}

/**
 * Renders a `2×2` live tiled preview onto `targetCanvas` honoring `grid`, `brick`, `half_drop`, and `kaleidoscope`.
 */
export function renderTiledPatternPreview(
  targetCanvas: HTMLCanvasElement,
  tileCanvas: HTMLCanvasElement,
  tiling: PatternTilingMode
): void {
  const ctx = targetCanvas.getContext('2d');
  if (!ctx || tileCanvas.width <= 0 || tileCanvas.height <= 0) return;
  const w = targetCanvas.width;
  const h = targetCanvas.height;
  const tw = w * 0.5;
  const th = h * 0.5;
  ctx.clearRect(0, 0, w, h);

  if (tiling === 'brick') {
    ctx.drawImage(tileCanvas, 0, 0, tw, th);
    ctx.drawImage(tileCanvas, tw, 0, tw, th);
    ctx.drawImage(tileCanvas, -tw * 0.5, th, tw, th);
    ctx.drawImage(tileCanvas, tw * 0.5, th, tw, th);
    ctx.drawImage(tileCanvas, tw * 1.5, th, tw, th);
    return;
  }

  if (tiling === 'half_drop') {
    ctx.drawImage(tileCanvas, 0, 0, tw, th);
    ctx.drawImage(tileCanvas, 0, th, tw, th);
    ctx.drawImage(tileCanvas, tw, -th * 0.5, tw, th);
    ctx.drawImage(tileCanvas, tw, th * 0.5, tw, th);
    ctx.drawImage(tileCanvas, tw, th * 1.5, tw, th);
    return;
  }

  ctx.drawImage(tileCanvas, 0, 0, tw, th);
  ctx.drawImage(tileCanvas, tw, 0, tw, th);
  ctx.drawImage(tileCanvas, 0, th, tw, th);
  ctx.drawImage(tileCanvas, tw, th, tw, th);
}

/**
 * Reconstructs a pattern tile canvas from stored `PatternAsset` RGBA bytes (`PBR2` or legacy raw).
 */
export function createPatternFromRgbaBytes(asset: PatternAsset): HTMLCanvasElement {
  const { canvas, ctx } = createTileCanvas(asset.width, asset.height);
  let ok = false;
  try {
    canvas.dataset.patternTiling = asset.tiling;
    const imgData = ctx.createImageData(asset.width, asset.height);
    decodeAssetRgbaToBytes(asset.rgbaBytes, imgData.data, asset.width * asset.height);
    ctx.putImageData(imgData, 0, 0);
    ok = true;
    return canvas;
  } finally {
    if (!ok) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}
