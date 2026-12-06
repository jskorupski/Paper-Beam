import { PAPER_STOCKS } from '../core/color-palettes';
import { createPrng } from '../core/prng';
import type { PaperId } from '../core/types';

const TEX_SIZE = 256;

let cachedHeightmap: Uint8Array | null = null;
const cachedPaperCanvases = new Map<PaperId, HTMLCanvasElement>();

/**
 * Deterministic tileable `256x256` cold-press paper-tooth heightmap (`0..255`).
 */
export function getPaperHeightmap(): Uint8Array {
  if (cachedHeightmap) return cachedHeightmap;
  const rng = createPrng(0x50415045);
  const grid1 = new Uint8Array(64 * 64);
  for (let i = 0; i < grid1.length; i++) {
    grid1[i] = Math.floor(rng.nextFloat() * 255);
  }

  const map = new Uint8Array(TEX_SIZE * TEX_SIZE);
  for (let y = 0; y < TEX_SIZE; y++) {
    const gy = (y >> 2) & 63;
    const gyNext = (gy + 1) & 63;
    const fy = (y & 3) / 4;
    for (let x = 0; x < TEX_SIZE; x++) {
      const gx = (x >> 2) & 63;
      const gxNext = (gx + 1) & 63;
      const fx = (x & 3) / 4;

      const c00 = grid1[gy * 64 + gx];
      const c10 = grid1[gy * 64 + gxNext];
      const c01 = grid1[gyNext * 64 + gx];
      const c11 = grid1[gyNext * 64 + gxNext];
      const top = c00 + (c10 - c00) * fx;
      const bot = c01 + (c11 - c01) * fx;
      const coarse = top + (bot - top) * fy;

      const fine = (rng.nextFloat() - 0.5) * 48;
      const ridge = Math.sin((x + y) * 0.35) * 14 + Math.cos((x - y) * 0.28) * 12;
      map[y * TEX_SIZE + x] = Math.max(0, Math.min(255, Math.round(coarse * 0.72 + 40 + fine + ridge)));
    }
  }
  cachedHeightmap = map;
  return map;
}

export function getPaperTileCanvas(paperId: PaperId): HTMLCanvasElement {
  const existing = cachedPaperCanvases.get(paperId);
  if (existing) return existing;

  const stock = PAPER_STOCKS[paperId];
  const canvas = document.createElement('canvas');
  canvas.width = TEX_SIZE;
  canvas.height = TEX_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  ctx.fillStyle = stock.baseHex;
  ctx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);

  const img = ctx.getImageData(0, 0, TEX_SIZE, TEX_SIZE);
  const data = img.data;
  const heightmap = getPaperHeightmap();
  const strength = stock.grainAlpha;

  for (let i = 0; i < TEX_SIZE * TEX_SIZE; i++) {
    const h = heightmap[i] - 128;
    const delta = Math.round(h * strength * 0.5);
    const p = i * 4;
    data[p] = Math.max(0, Math.min(255, data[p] + delta));
    data[p + 1] = Math.max(0, Math.min(255, data[p + 1] + delta));
    data[p + 2] = Math.max(0, Math.min(255, data[p + 2] + delta));
  }
  ctx.putImageData(img, 0, 0);

  if (paperId === 'starry_midnight') {
    const rng = createPrng(99173);
    for (let s = 0; s < 18; s++) {
      const sx = rng.range(8, TEX_SIZE - 8);
      const sy = rng.range(8, TEX_SIZE - 8);
      const sr = rng.range(0.7, 1.7);
      ctx.fillStyle = `rgba(255, 248, 214, ${rng.range(0.28, 0.75).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  cachedPaperCanvases.set(paperId, canvas);
  return canvas;
}
