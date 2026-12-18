import { describe, expect, it } from 'vitest';
import {
  CURATED_STICKERS,
  getCuratedStickerById,
  getStickersByTheme,
} from '../../src/content/starter-stickers';
import { CommandHistory } from '../../src/core/command-log';
import {
  applyDieCutBorderToRgba,
  computeExactSquaredDistanceField,
  DIE_CUT_BORDER_PX,
  extractTrimmedStickerBounds,
  fitStickerDimensions,
  MIN_STICKER_OPAQUE_PX,
  STICKER_MAX_DIM,
} from '../../src/core/die-cut';
import type { StickerAsset, ThemeId } from '../../src/core/types';
import { placeStickerOp } from '../../src/render/command-runner';
import {
  STICKER_CACHE_MAX_LRU,
  StickerLayerManager,
  sanitizeStickerFinish,
} from '../../src/render/sticker-layer';

const ALL_THEMES: readonly ThemeId[] = ['animals', 'fantasy', 'nature', 'space', 'dinos_ocean', 'everyday'];

function extractSvgPathPoints(pathData: string): Array<{ x?: number; y?: number }> {
  const tokens = pathData.match(/[A-Za-z]|[-+]?\d*\.?\d+/g) ?? [];
  const pts: Array<{ x?: number; y?: number }> = [];
  let cmd = '';
  let i = 0;

  while (i < tokens.length) {
    const tok = tokens[i];
    if (!tok) break;
    if (/^[A-Za-z]$/.test(tok)) {
      cmd = tok;
      i++;
      if (cmd === 'Z' || cmd === 'z') continue;
    }

    const upper = cmd.toUpperCase();
    if (upper === 'M' || upper === 'L' || upper === 'T') {
      const x = Number(tokens[i++]);
      const y = Number(tokens[i++]);
      pts.push({ x, y });
      if (upper === 'M') cmd = cmd === 'M' ? 'L' : 'l';
    } else if (upper === 'H') {
      pts.push({ x: Number(tokens[i++]) });
    } else if (upper === 'V') {
      pts.push({ y: Number(tokens[i++]) });
    } else if (upper === 'Q' || upper === 'S') {
      pts.push({ x: Number(tokens[i++]), y: Number(tokens[i++]) });
      pts.push({ x: Number(tokens[i++]), y: Number(tokens[i++]) });
    } else if (upper === 'C') {
      pts.push({ x: Number(tokens[i++]), y: Number(tokens[i++]) });
      pts.push({ x: Number(tokens[i++]), y: Number(tokens[i++]) });
      pts.push({ x: Number(tokens[i++]), y: Number(tokens[i++]) });
    } else if (upper === 'A') {
      // Skip rx, ry, xAxisRotation, largeArcFlag, sweepFlag; verify endpoint (x, y)
      i += 5;
      pts.push({ x: Number(tokens[i++]), y: Number(tokens[i++]) });
    } else {
      i++;
    }
  }

  return pts;
}

describe('Curated 72-Sticker Catalog (`src/content/starter-stickers.ts`)', () => {
  it('provides exactly 72 unique stickers (12 per theme) with zero external URLs and safe 6..94 bounds', () => {
    expect(CURATED_STICKERS).toHaveLength(72);

    const ids = new Set<string>();
    for (const theme of ALL_THEMES) {
      const list = getStickersByTheme(theme);
      expect(list).toHaveLength(12);
    }

    for (const stk of CURATED_STICKERS) {
      expect(stk.id.startsWith('stk-')).toBe(true);
      expect(ids.has(stk.id)).toBe(false);
      ids.add(stk.id);

      expect(getCuratedStickerById(stk.id)?.id).toBe(stk.id);
      expect(stk.pathData).not.toMatch(/https?:\/\//i);
      expect(stk.fillHex).toMatch(/^#[0-9A-F]{6}$/i);

      const pts = extractSvgPathPoints(stk.pathData);
      expect(pts.length).toBeGreaterThanOrEqual(3);
      for (const pt of pts) {
        if (pt.x !== undefined) {
          expect(pt.x).toBeGreaterThanOrEqual(6);
          expect(pt.x).toBeLessThanOrEqual(94);
        }
        if (pt.y !== undefined) {
          expect(pt.y).toBeGreaterThanOrEqual(6);
          expect(pt.y).toBeLessThanOrEqual(94);
        }
      }
    }
  });
});

describe('Felzenszwalb Exact EDT & Die-Cut Vinyl Contour (`src/core/die-cut.ts`)', () => {
  it('computes exact squared Euclidean distances on a 2D mask', () => {
    const w = 9;
    const h = 9;
    const mask = new Uint8Array(w * h);
    mask[4 * w + 4] = 255; // center (4,4)
    mask[1 * w + 7] = 1; // corner-ish (7,1)

    const distSq = computeExactSquaredDistanceField(mask, w, h);
    expect(distSq[4 * w + 4]).toBe(0);
    expect(distSq[1 * w + 7]).toBe(0);
    // (0,0) is closer to (4,4) -> 16+16=32 than to (7,1) -> 49+1=50
    expect(distSq[0]).toBe(32);
    // (6,2) is closer to (7,1) -> 1+1=2 than to (4,4) -> 4+4=8
    expect(distSq[2 * w + 6]).toBe(2);
    // Brute-force verify every pixel
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dA = (x - 4) * (x - 4) + (y - 4) * (y - 4);
        const dB = (x - 7) * (x - 7) + (y - 1) * (y - 1);
        expect(distSq[y * w + x]).toBe(Math.min(dA, dB));
      }
    }
  });

  it('rejects sprites with fewer than 24 opaque pixels and accepts >= 24', () => {
    expect(MIN_STICKER_OPAQUE_PX).toBe(24);
    expect(DIE_CUT_BORDER_PX).toBe(14);
    expect(STICKER_MAX_DIM).toBe(384);

    const w = 64;
    const h = 64;
    const tooSmall = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < 23; i++) {
      const p4 = (10 * w + 10 + i) * 4;
      tooSmall[p4] = 238;
      tooSmall[p4 + 1] = 50;
      tooSmall[p4 + 2] = 51;
      tooSmall[p4 + 3] = 255;
    }
    expect(applyDieCutBorderToRgba(tooSmall, w, h, { finish: 'matte' })).toBeNull();
    expect(extractTrimmedStickerBounds(tooSmall, w, h)).toBeNull();

    // Add 24th pixel
    const p24 = (10 * w + 33) * 4;
    tooSmall[p24] = 238;
    tooSmall[p24 + 1] = 50;
    tooSmall[p24 + 2] = 51;
    tooSmall[p24 + 3] = 255;
    const valid = applyDieCutBorderToRgba(tooSmall, w, h, { finish: 'matte' });
    expect(valid).not.toBeNull();
    expect(valid?.opaqueCount).toBe(24);
  });

  it('renders crisp 14px #FFFDF9 vinyl contour with matte, sparkle, and holo finishes within < 80ms on 256x256', () => {
    const w = 256;
    const h = 256;
    const src = new Uint8ClampedArray(w * h * 4);

    // Draw solid 60x60 square centered at (98..157, 98..157)
    for (let y = 98; y < 158; y++) {
      for (let x = 98; x < 158; x++) {
        const p4 = (y * w + x) * 4;
        src[p4] = 0;
        src[p4 + 1] = 174;
        src[p4 + 2] = 239;
        src[p4 + 3] = 255;
      }
    }

    const t0 = performance.now();
    const matte = applyDieCutBorderToRgba(src, w, h, { finish: 'matte', seed: 42 });
    const elapsedMs = performance.now() - t0;

    expect(matte).not.toBeNull();
    expect(elapsedMs).toBeLessThan(80);
    if (!matte) return;

    // Inside sprite remains original cyan
    const centerIdx = (128 * w + 128) * 4;
    expect([
      matte.rgba[centerIdx],
      matte.rgba[centerIdx + 1],
      matte.rgba[centerIdx + 2],
      matte.rgba[centerIdx + 3],
    ]).toEqual([0, 174, 239, 255]);

    // 10px away from left edge (x=88, y=128) is crisp #FFFDF9 vinyl
    const rimIdx = (128 * w + 88) * 4;
    expect([
      matte.rgba[rimIdx],
      matte.rgba[rimIdx + 1],
      matte.rgba[rimIdx + 2],
      matte.rgba[rimIdx + 3],
    ]).toEqual([255, 253, 249, 255]);

    // 14px away (x=84, y=128) is still opaque; 15px away (x=83, y=128) is soft feathered; 18px away (x=80) is 0
    expect(matte.rgba[(128 * w + 84) * 4 + 3]).toBe(255);
    const featherAlpha = matte.rgba[(128 * w + 83) * 4 + 3] ?? 0;
    expect(featherAlpha).toBeGreaterThan(0);
    expect(featherAlpha).toBeLessThan(255);
    expect(matte.rgba[(128 * w + 80) * 4 + 3]).toBe(0);

    // Holo & Sparkle finishes produce distinct rim pixel values compared to matte
    const holo = applyDieCutBorderToRgba(src, w, h, { finish: 'holo', seed: 42 });
    const sparkle = applyDieCutBorderToRgba(src, w, h, { finish: 'sparkle', seed: 42 });
    expect(holo).not.toBeNull();
    expect(sparkle).not.toBeNull();

    let holoDiffs = 0;
    let sparkleDiffs = 0;
    let sparkVsHoloDiffs = 0;
    for (let x = 84; x < 98; x++) {
      for (let y = 100; y < 156; y++) {
        const p4 = (y * w + x) * 4;
        if (holo && holo.rgba[p4 + 1] !== matte.rgba[p4 + 1]) holoDiffs++;
        if (sparkle && sparkle.rgba[p4 + 2] !== matte.rgba[p4 + 2]) sparkleDiffs++;
        if (holo && sparkle && holo.rgba[p4 + 2] !== sparkle.rgba[p4 + 2]) sparkVsHoloDiffs++;
      }
    }
    expect(holoDiffs).toBeGreaterThan(200);
    expect(sparkleDiffs).toBeGreaterThan(200);
    expect(sparkVsHoloDiffs).toBeGreaterThan(200);

    const fitted = fitStickerDimensions(60, 60);
    expect(fitted.canvasWidth).toBeLessThanOrEqual(STICKER_MAX_DIM);
    expect(fitted.canvasHeight).toBeLessThanOrEqual(STICKER_MAX_DIM);
  });
});

describe('L3 Sticker Scene Graph (`src/render/sticker-layer.ts`)', () => {
  it('manages StickerInstances, custom ArrayBuffer assets, transforms, removals, and rotated hit-testing', () => {
    expect(STICKER_CACHE_MAX_LRU).toBe(16);
    const mgr = new StickerLayerManager();

    const customBytes = new ArrayBuffer(96 * 96 * 4);
    const customAsset: StickerAsset = {
      id: 'stk-custom-1',
      createdAt: 1000,
      trayVisible: true,
      width: 96,
      height: 96,
      finish: 'holo',
      rgbaBytes: customBytes,
    };
    mgr.registerCustomAsset(customAsset);
    expect(mgr.getTrayCustomAssets()).toHaveLength(1);

    const i1 = mgr.addInstance({ assetId: 'stk-cat', cx: 300, cy: 300, scale: 1, finish: 'matte' });
    const i2 = mgr.addInstance({
      assetId: customAsset.id,
      cx: 320,
      cy: 310,
      scale: 1.2,
      rotationRad: Math.PI / 4,
    });

    expect(mgr.getInstances()).toHaveLength(2);
    expect(i2.finish).toBe('holo');

    // Topmost sticker (i2) wins overlapping hitTest
    expect(mgr.hitTest(320, 310)?.instanceId).toBe(i2.instanceId);
    expect(mgr.hitTest(900, 900)).toBeNull();

    // Move i2 away so i1 is hit at (300, 300)
    mgr.transformInstance(i2.instanceId, 700, 500, 1.5, 0.25);
    expect(mgr.getInstanceById(i2.instanceId)?.cx).toBe(700);
    expect(mgr.hitTest(300, 300)?.instanceId).toBe(i1.instanceId);

    // Hide custom asset from tray without deleting it from asset map
    mgr.hideCustomAssetFromTray(customAsset.id);
    expect(mgr.getTrayCustomAssets()).toHaveLength(0);
    expect(mgr.getCustomAsset(customAsset.id)?.id).toBe(customAsset.id);

    expect(mgr.removeInstance(i1.instanceId)).toBe(true);
    expect(mgr.removeInstance('missing-id')).toBe(false);
    expect(mgr.getInstances()).toHaveLength(1);

    mgr.dispose();
    expect(mgr.getInstances()).toHaveLength(0);
  });

  it('advances nextInstanceSeq across setInstances/addInstance and clones PlaceStickerCommand.instance', () => {
    const mgr = new StickerLayerManager();
    mgr.setInstances([
      {
        instanceId: 'stk-inst-1',
        assetId: 'stk-cat',
        cx: 200,
        cy: 200,
        scale: 1,
        rotationRad: 0,
        finish: 'matte',
      },
      {
        instanceId: 'stk-inst-7',
        assetId: 'stk-star',
        cx: 500,
        cy: 300,
        scale: 1,
        rotationRad: 0,
        finish: 'matte',
      },
    ]);
    const added = mgr.addInstance({ assetId: 'stk-puppy', cx: 900, cy: 400 });
    expect(added.instanceId).toBe('stk-inst-8');

    // Explicit higher ID also advances sequence past it
    mgr.addInstance({ instanceId: 'stk-inst-20', assetId: 'stk-cat', cx: 600, cy: 500 });
    const nextAdded = mgr.addInstance({ assetId: 'stk-cat', cx: 700, cy: 500 });
    expect(nextAdded.instanceId).toBe('stk-inst-21');

    // Removing the newly added sticker leaves earlier reloaded stickers untouched
    expect(mgr.removeInstance(added.instanceId)).toBe(true);
    expect(mgr.getInstanceById('stk-inst-1')?.assetId).toBe('stk-cat');
    expect(mgr.getInstanceById('stk-inst-7')?.assetId).toBe('stk-star');

    // placeStickerOp stores an immutable clone so subsequent drags do not mutate history
    const history = new CommandHistory();
    const cmd = placeStickerOp({
      stickers: mgr,
      history,
      assetId: 'stk-puppy',
      tier: 'play',
      logicalWidth: 1600,
      logicalHeight: 1200,
      cx: 400,
      cy: 300,
    });
    mgr.transformInstance(cmd.instance.instanceId, 1100, 800, 1.8, 0.5);
    expect(cmd.instance.cx).toBe(400);
    expect(cmd.instance.cy).toBe(300);
    expect(cmd.instance.scale).toBe(1);
    expect(mgr.getInstanceById(cmd.instance.instanceId)?.cx).toBe(1100);
  });

  it('sanitizes invalid sticker finishes to matte across addInstance, transformInstance, setInstances, and placeStickerOp', () => {
    expect(sanitizeStickerFinish('sparkle')).toBe('sparkle');
    expect(sanitizeStickerFinish('holo')).toBe('holo');
    expect(sanitizeStickerFinish('glitter')).toBe('matte');
    expect(sanitizeStickerFinish(undefined)).toBe('matte');

    const mgr = new StickerLayerManager();
    mgr.registerCustomAsset({
      id: 'stk-custom-bad-fin',
      createdAt: 1,
      trayVisible: true,
      width: 16,
      height: 16,
      finish: 'glitter' as never,
      rgbaBytes: new ArrayBuffer(16 * 16 * 4),
    });
    expect(mgr.getCustomAsset('stk-custom-bad-fin')?.finish).toBe('matte');

    const added = mgr.addInstance({
      assetId: 'stk-cat',
      cx: 100,
      cy: 100,
      finish: 'glitter' as never,
    });
    expect(added.finish).toBe('matte');

    mgr.transformInstance(added.instanceId, { finish: 'foil' as never });
    expect(mgr.getInstanceById(added.instanceId)?.finish).toBe('matte');

    mgr.setInstances([
      {
        instanceId: 'stk-inst-1',
        assetId: 'stk-cat',
        cx: 50,
        cy: 50,
        scale: 1,
        rotationRad: 0,
        finish: 'unknown' as never,
      },
    ]);
    expect(mgr.getInstanceById('stk-inst-1')?.finish).toBe('matte');

    const history = new CommandHistory();
    const cmd = placeStickerOp({
      stickers: mgr,
      history,
      assetId: 'stk-puppy',
      tier: 'create',
      logicalWidth: 1600,
      logicalHeight: 1200,
      finish: 'glitter' as never,
    });
    expect(cmd.instance.finish).toBe('matte');
  });
});
