import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CURATED_STICKERS,
  getCuratedStickerById,
  getStickersByTheme,
} from '../../src/content/starter-stickers';
import { CommandHistory } from '../../src/core/command-log';
import { STICKER_WORK_SIZE } from '../../src/core/constants';
import {
  applyDieCutBorderToRgba,
  computeExactSquaredDistanceField,
  DIE_CUT_BORDER_PX,
  extractTrimmedStickerBounds,
  fitStickerDimensions,
  MIN_STICKER_OPAQUE_PX,
  STICKER_MAX_DIM,
} from '../../src/core/die-cut';
import { compressAssetRgbaBuffer, isValidCompressedRgbaBuffer } from '../../src/core/rle-codec';
import type { StickerAsset, StoredArtworkMeta, StudioCommand, ThemeId } from '../../src/core/types';
import {
  type ActiveBrushParams,
  PointerController,
  type PointerControllerCallbacks,
} from '../../src/input/pointer-controller';
import { canPromoteDeselectedTouch, classifyActiveDragDown } from '../../src/input/pointer-helpers';
import type { CanvasStack } from '../../src/render/canvas-stack';
import { placeStickerOp } from '../../src/render/command-runner';
import {
  STICKER_CACHE_MAX_LRU,
  StickerLayerManager,
  sanitizeStickerFinish,
} from '../../src/render/sticker-layer';
import { parseAndValidateStudioBackup, serializeStudioBackup } from '../../src/storage/backup-codec';
import { runCommitArtworkDeltaOp, runCommitUndoDeltaOp } from '../../src/storage/db-tile-ops';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import type { StudioDatabase } from '../../src/storage/studio-db';
import { ArtworkSessionManager } from '../../src/ui/artwork-session';
import { createStickerInteractionController } from '../../src/ui/sticker-interaction';
import { STICKER_DRAW_BUFFER_PX, StickerStudioModal } from '../../src/ui/sticker-maker-ui';
import {
  createMockArtworkIdb,
  createStub2dContext,
  installMockDomEnv,
  MockButtonElement,
  MockCanvasElement,
  MockDomElement,
  makePointerEvent,
  noop,
} from './canvas-test-helpers';

const ALL_THEMES: readonly ThemeId[] = ['animals', 'fantasy', 'nature', 'space', 'dinos_ocean', 'everyday'];

const mkAsset = (
  id: string,
  createdAt: number,
  w = 96,
  h = 96,
  finish: 'matte' | 'sparkle' | 'holo' = 'matte',
  rgbaBytes: ArrayBuffer = new ArrayBuffer(w * h * 4)
): StickerAsset => ({ id, createdAt, trayVisible: true, width: w, height: h, finish, rgbaBytes });

const mkInst = (instanceId: string, assetId: string, cx: number, cy: number, finish: unknown = 'matte') => ({
  instanceId,
  assetId,
  cx,
  cy,
  scale: 1,
  rotationRad: 0,
  finish: finish as 'matte',
});

function extractSvgPathPoints(pathData: string): Array<{ x?: number; y?: number }> {
  const t = pathData.match(/[A-Za-z]|[-+]?\d*\.?\d+/g) ?? [];
  const pts: Array<{ x?: number; y?: number }> = [];
  for (let cmd = '', i = 0; i < t.length; ) {
    const tok = t[i];
    if (!tok) break;
    if (/^[A-Za-z]$/.test(tok)) {
      cmd = tok;
      i++;
      if (cmd === 'Z' || cmd === 'z') continue;
    }
    const u = cmd.toUpperCase();
    if (u === 'H') pts.push({ x: Number(t[i++]) });
    else if (u === 'V') pts.push({ y: Number(t[i++]) });
    else if (u === 'A') {
      i += 5;
      pts.push({ x: Number(t[i++]), y: Number(t[i++]) });
    } else if ('MLTQSC'.includes(u)) {
      const pairs = u === 'C' ? 3 : u === 'Q' || u === 'S' ? 2 : 1;
      for (let k = 0; k < pairs; k++) pts.push({ x: Number(t[i++]), y: Number(t[i++]) });
      if (u === 'M') cmd = cmd === 'M' ? 'L' : 'l';
    } else i++;
  }
  return pts;
}

const makePbr1 = (px: number, pairs: Array<[number, number]>) =>
  new Uint8Array(new Uint32Array([0x31524250, px, pairs.length, ...pairs.flat()]).buffer);

describe('Curated 72-Sticker Catalog (`src/content/starter-stickers.ts`)', () => {
  it('provides 72 unique stickers (12 per theme) with zero external URLs and safe 6..94 bounds', () => {
    expect(CURATED_STICKERS).toHaveLength(72);
    const ids = new Set<string>();
    for (const theme of ALL_THEMES) expect(getStickersByTheme(theme)).toHaveLength(12);
    for (const stk of CURATED_STICKERS) {
      expect([stk.id.startsWith('stk-'), ids.has(stk.id), getCuratedStickerById(stk.id)?.id]).toEqual([
        true,
        false,
        stk.id,
      ]);
      ids.add(stk.id);
      expect(stk.pathData).not.toMatch(/https?:\/\//i);
      expect(stk.fillHex).toMatch(/^#[0-9A-F]{6}$/i);
      const pts = extractSvgPathPoints(stk.pathData);
      expect(pts.length).toBeGreaterThanOrEqual(3);
      for (const pt of pts) {
        if (pt.x !== undefined) expect(pt.x >= 6 && pt.x <= 94).toBe(true);
        if (pt.y !== undefined) expect(pt.y >= 6 && pt.y <= 94).toBe(true);
      }
    }
  });
});

describe('Felzenszwalb Exact EDT & Die-Cut Vinyl Contour (`src/core/die-cut.ts`)', () => {
  it('computes exact squared Euclidean distances and enforces 24px opaque floor', () => {
    const mask = new Uint8Array(81);
    mask[4 * 9 + 4] = 255;
    mask[1 * 9 + 7] = 1;
    const distSq = computeExactSquaredDistanceField(mask, 9, 9);
    expect([distSq[40], distSq[16], distSq[0], distSq[24]]).toEqual([0, 0, 32, 2]);
    for (let y = 0; y < 9; y++)
      for (let x = 0; x < 9; x++) {
        expect(distSq[y * 9 + x]).toBe(Math.min((x - 4) ** 2 + (y - 4) ** 2, (x - 7) ** 2 + (y - 1) ** 2));
      }

    expect([MIN_STICKER_OPAQUE_PX, DIE_CUT_BORDER_PX, STICKER_MAX_DIM]).toEqual([24, 14, 384]);
    const tooSmall = new Uint8ClampedArray(64 * 64 * 4);
    for (let i = 0; i < 23; i++) tooSmall.set([238, 50, 51, 255], (640 + 10 + i) * 4);
    expect([
      applyDieCutBorderToRgba(tooSmall, 64, 64, { finish: 'matte' }),
      extractTrimmedStickerBounds(tooSmall, 64, 64),
    ]).toEqual([null, null]);
    tooSmall.set([238, 50, 51, 255], (640 + 33) * 4);
    expect(applyDieCutBorderToRgba(tooSmall, 64, 64, { finish: 'matte' })?.opaqueCount).toBe(24);
  });

  it('renders crisp 14px #FFFDF9 vinyl contour with matte, sparkle, and holo finishes on 256x256', () => {
    const w = 256;
    const src = new Uint8ClampedArray(w * w * 4);
    for (let y = 98; y < 158; y++)
      for (let x = 98; x < 158; x++) src.set([0, 174, 239, 255], (y * w + x) * 4);
    const matte = applyDieCutBorderToRgba(src, w, w, { finish: 'matte', seed: 42 });
    expect(matte).not.toBeNull();
    if (!matte) return;
    expect(Array.from(matte.rgba.subarray((128 * w + 128) * 4, (128 * w + 128) * 4 + 4))).toEqual([
      0, 174, 239, 255,
    ]);
    expect(Array.from(matte.rgba.subarray((128 * w + 88) * 4, (128 * w + 88) * 4 + 4))).toEqual([
      255, 253, 249, 255,
    ]);
    const featherAlpha = matte.rgba[(128 * w + 83) * 4 + 3] ?? 0;
    expect([matte.rgba[(128 * w + 84) * 4 + 3], matte.rgba[(128 * w + 80) * 4 + 3]]).toEqual([255, 0]);
    expect(featherAlpha > 0 && featherAlpha < 255).toBe(true);

    const holo = applyDieCutBorderToRgba(src, w, w, { finish: 'holo', seed: 42 });
    const sparkle = applyDieCutBorderToRgba(src, w, w, { finish: 'sparkle', seed: 42 });
    let hDiff = 0;
    let sDiff = 0;
    let hsDiff = 0;
    for (let x = 84; x < 98; x++)
      for (let y = 100; y < 156; y++) {
        const p4 = (y * w + x) * 4;
        if (holo && holo.rgba[p4 + 1] !== matte.rgba[p4 + 1]) hDiff++;
        if (sparkle && sparkle.rgba[p4 + 2] !== matte.rgba[p4 + 2]) sDiff++;
        if (holo && sparkle && holo.rgba[p4 + 2] !== sparkle.rgba[p4 + 2]) hsDiff++;
      }
    expect(Math.min(hDiff, sDiff, hsDiff)).toBeGreaterThan(200);
    const fitted = fitStickerDimensions(60, 60);
    expect(Math.max(fitted.canvasWidth, fitted.canvasHeight)).toBeLessThanOrEqual(STICKER_MAX_DIM);
  });
});

describe('L3 Sticker Scene Graph, Cloning & Finish Sanitization (`src/render/sticker-layer.ts`)', () => {
  it('manages instances, nextInstanceSeq, command cloning, tray hiding, and finish sanitization', () => {
    expect(STICKER_CACHE_MAX_LRU).toBe(16);
    const mgr = new StickerLayerManager();
    const custom = mkAsset('stk-custom-1', 1000, 96, 96, 'holo');
    mgr.registerCustomAsset(custom);
    const i1 = mgr.addInstance({ assetId: 'stk-cat', cx: 300, cy: 300, scale: 1, finish: 'matte' });
    const i2 = mgr.addInstance({
      assetId: custom.id,
      cx: 320,
      cy: 310,
      scale: 1.2,
      rotationRad: Math.PI / 4,
    });
    expect([mgr.getTrayCustomAssets().length, mgr.getInstances().length, i2.finish]).toEqual([1, 2, 'holo']);
    expect([mgr.hitTest(320, 310)?.instanceId, mgr.hitTest(900, 900)]).toEqual([i2.instanceId, null]);
    mgr.transformInstance(i2.instanceId, 700, 500, 1.5, 0.25);
    expect([mgr.getInstanceById(i2.instanceId)?.cx, mgr.hitTest(300, 300)?.instanceId]).toEqual([
      700,
      i1.instanceId,
    ]);
    mgr.hideCustomAssetFromTray(custom.id);
    expect([mgr.getTrayCustomAssets().length, mgr.getCustomAsset(custom.id)?.id]).toEqual([0, custom.id]);
    expect([mgr.removeInstance(i1.instanceId), mgr.removeInstance('missing')]).toEqual([true, false]);
    mgr.dispose();
    expect(mgr.getInstances()).toHaveLength(0);

    mgr.setInstances([
      mkInst('stk-inst-1', 'stk-cat', 200, 200, 'unknown'),
      mkInst('stk-inst-7', 'stk-star', 500, 300),
    ]);
    expect(mgr.getInstanceById('stk-inst-1')?.finish).toBe('matte');
    expect(mgr.addInstance({ assetId: 'stk-puppy', cx: 900, cy: 400 }).instanceId).toBe('stk-inst-8');
    mgr.addInstance({ instanceId: 'stk-inst-20', assetId: 'stk-cat', cx: 600, cy: 500 });
    expect(mgr.addInstance({ assetId: 'stk-cat', cx: 700, cy: 500 }).instanceId).toBe('stk-inst-21');

    const cmd = placeStickerOp({
      stickers: mgr,
      history: new CommandHistory(),
      assetId: 'stk-puppy',
      tier: 'play',
      logicalWidth: 1600,
      logicalHeight: 1200,
      cx: 400,
      cy: 300,
      finish: 'glitter' as never,
    });
    mgr.transformInstance(cmd.instance.instanceId, 1100, 800, 1.8, 0.5);
    expect([
      cmd.instance.cx,
      cmd.instance.scale,
      cmd.instance.finish,
      sanitizeStickerFinish('sparkle'),
      sanitizeStickerFinish('holo'),
      sanitizeStickerFinish('glitter'),
      sanitizeStickerFinish(undefined),
    ]).toEqual([400, 1, 'matte', 'sparkle', 'holo', 'matte', 'matte']);
    mgr.registerCustomAsset(mkAsset('stk-bad-fin', 1, 16, 16, 'glitter' as never));
    const added = mgr.addInstance({ assetId: 'stk-cat', cx: 100, cy: 100, finish: 'glitter' as never });
    mgr.transformInstance(added.instanceId, { finish: 'foil' as never });
    expect([
      mgr.getCustomAsset('stk-bad-fin')?.finish,
      added.finish,
      mgr.getInstanceById(added.instanceId)?.finish,
    ]).toEqual(['matte', 'matte', 'matte']);
  });
});

describe('PBR1/PBR2 Validation, Decode Guards, Undo-to-0 Refs, Handles, Sticker Maker & Pen Priority', () => {
  const prevRaf = globalThis.requestAnimationFrame;
  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.requestAnimationFrame = prevRaf;
  });

  it('validates PBR1/PBR2 packet bounds in backups and isolates corrupt decodes without canvas leaks', () => {
    const validPbr2 = new Uint8Array(compressAssetRgbaBuffer(new Uint8ClampedArray(256).fill(255)));
    const truncLit = new Uint8Array(new Uint32Array([0x32524250, 64, 10]).buffer);
    const validPbr1 = makePbr1(64, [[64, 0xffffffff]]);
    expect([
      isValidCompressedRgbaBuffer(validPbr2, 64),
      isValidCompressedRgbaBuffer(validPbr2.slice(0, validPbr2.byteLength - 2), 64),
      isValidCompressedRgbaBuffer(truncLit, 64),
      isValidCompressedRgbaBuffer(validPbr1, 64),
      isValidCompressedRgbaBuffer(makePbr1(64, [[32, 0xffffffff]]), 64),
      isValidCompressedRgbaBuffer(validPbr1.slice(0, 14), 64),
    ]).toEqual([true, false, false, true, false, false]);

    const badBackup = serializeStudioBackup({
      preferences: createDefaultPreferences(),
      artworks: [],
      replays: [],
      stickers: [mkAsset('stk-corrupt', 1, 8, 8, 'matte', truncLit.buffer)],
      patterns: [],
    });
    expect(parseAndValidateStudioBackup(badBackup).ok).toBe(false);

    const created: MockCanvasElement[] = [];
    const env = installMockDomEnv({ onCreateCanvas: (c) => created.push(c) });
    try {
      const mgr = new StickerLayerManager();
      mgr.registerCustomAsset(mkAsset('stk-bad', 1, 8, 8, 'matte', truncLit.buffer));
      mgr.addInstance({ assetId: 'stk-bad', cx: 100, cy: 100 });
      expect(() => mgr.renderToContext(createStub2dContext())).not.toThrow();
      expect(created.length > 0 && created.every((c) => c.width === 0 && c.height === 0)).toBe(true);
    } finally {
      env.restore();
    }
  });

  it('preserves referencedAssetIds across Undo-to-0 and Redo including replay-only custom stickers, cutouts, and patterns', async () => {
    const { rows: artworks, db: fakeDb } = createMockArtworkIdb<StoredArtworkMeta>();
    const baseMeta = {
      artworkId: 'art-u0',
      revision: 1,
      width: 800,
      height: 600,
      layerCount: 1,
      paperId: 'warm_ivory' as const,
      activeLayerIndex: 0,
      layers: [{ visible: true, opacity: 1, blendMode: 'normal' as const }],
      lineArtVisible: true,
      stickers: [],
      upserts: [],
      deletes: [],
    };
    const nextSeq = new Map<string, number>();
    const refs3 = ['stk-custom-1', 'cutout-2', 'pat-custom-3'];
    await runCommitArtworkDeltaOp(
      fakeDb,
      { ...baseMeta, commandCursor: 3, referencedAssetIds: refs3 },
      nextSeq
    );
    await runCommitUndoDeltaOp(fakeDb, {
      ...baseMeta,
      revision: 2,
      commandCursor: 0,
      referencedAssetIds: [],
    });
    expect(artworks.get('art-u0')?.referencedAssetIds).toEqual(refs3);
    await runCommitArtworkDeltaOp(
      fakeDb,
      { ...baseMeta, revision: 3, commandCursor: 0, referencedAssetIds: [], resetReferencedAssets: true },
      nextSeq
    );
    expect(artworks.get('art-u0')?.referencedAssetIds).toEqual([]);

    const history = new CommandHistory();
    const cmds: StudioCommand[] = [
      { kind: 'place_sticker', id: 1, instance: mkInst('i1', 'stk-custom-10', 50, 50) },
      { kind: 'place_sticker', id: 2, instance: mkInst('i2', 'cutout-20', 50, 50) },
      { kind: 'pattern_fill', id: 3, layerIndex: 0, patternId: 'pat-custom-30', x: 10, y: 10 },
    ];
    for (const c of cmds) history.pushCommand(c, 'studio');
    for (let i = 0; i < 3; i++) history.stepUndo();
    expect(history.getCursor()).toBe(0);

    const savedUndoRefs: string[][] = [];
    const env = installMockDomEnv();
    try {
      const dims = { width: 800, height: 600 };
      const stackStub = {
        history,
        stickers: { getInstances: () => [] },
        getActivePatternId: () => null,
        getActiveColoringPageId: () => null,
        getInitialSnapshot: () => ({ ...dims, paperId: 'warm_ivory', coloringSheetId: null }),
        getDimensions: () => dims,
        getLayerCount: () => 1,
        getActivePaper: () => 'warm_ivory',
        getActiveLayerIndex: () => 0,
        getLayerMetaSnapshots: () => [{ visible: true, opacity: 1, blendMode: 'normal' }],
        isLineArtVisible: () => true,
        getLayerCanvases: () => [],
        consumeLastMutationDelta: () => ({
          dirtyPersistTiles: [],
          replaceAllTiles: false,
          commandCursorDelta: -3,
        }),
      };
      const session = new ArtworkSessionManager(
        {
          commitUndoDelta: async (p: { referencedAssetIds: string[] }) =>
            savedUndoRefs.push(p.referencedAssetIds),
        } as unknown as StudioDatabase,
        stackStub as unknown as CanvasStack
      );
      session.setArtworkState('art-u0', 1, 3, 2);
      await session.persistUndoRedoOrReorder('art-u0', createDefaultPreferences());
      for (let i = 0; i < 3; i++) history.stepRedo();
      await session.persistUndoRedoOrReorder('art-u0', createDefaultPreferences());
      expect([savedUndoRefs[0]?.sort(), savedUndoRefs[1]?.sort()]).toEqual([
        ['cutout-20', 'pat-custom-30', 'stk-custom-10'],
        ['cutout-20', 'pat-custom-30', 'stk-custom-10'],
      ]);
    } finally {
      env.restore();
    }
  });

  it('supports rotated non-square hit-testing, CSS-invariant 0.35x handles, 0.15 scale floor, newest-first tray, custom key reuse, and >16 LRU canvas zeroing', () => {
    const mgr = new StickerLayerManager();
    for (const [id, ts, fin] of [
      ['stk-old', 100, 'matte'],
      ['stk-new', 500, 'holo'],
      ['stk-mid', 300, 'matte'],
    ] as const) {
      mgr.registerCustomAsset(mkAsset(id, ts, 200, 80, fin));
    }
    expect(mgr.getTrayCustomAssets().map((a) => a.id)).toEqual(['stk-new', 'stk-mid', 'stk-old']);

    const rot = mgr.addInstance({
      assetId: 'stk-new',
      cx: 500,
      cy: 500,
      scale: 1,
      rotationRad: Math.PI / 2,
      finish: 'matte',
    });
    const rotHit = [rot.finish, mgr.hitTest(500, 580)?.instanceId, mgr.hitTest(580, 500)];
    const tiny = mgr.addInstance({ assetId: 'stk-cat', cx: 300, cy: 300, scale: 0.05 });
    mgr.transformInstance(tiny.instanceId, { scale: 0.1 });
    mgr.remapInstancesForResize(0, 0, 0.2, 1600, 1200);
    expect([...rotHit, tiny.scale]).toEqual(['holo', rot.instanceId, null, 0.15]);

    let liveScale = 0.2;
    const snap = {
      paperId: 'warm_ivory' as const,
      coloringPageId: null,
      lineArtVisible: true,
      activeLayerIndex: 0,
      layers: [],
      stickers: [],
    };
    const ctrl = createStickerInteractionController({
      stack: {
        stickers: {
          getInstances: () => [{ ...tiny, scale: liveScale }],
          getInstanceById: () => ({ ...tiny, scale: liveScale }),
          hitTestHandle: () => 'scale',
          hitTest: () => null,
        },
        getSelectedStickerId: () => tiny.instanceId,
        captureSceneSnapshot: () => snap,
        transformSelectedSticker: (_cx: number, _cy: number, opts?: { scale?: number }) => {
          if (opts?.scale !== undefined) liveScale = opts.scale;
          return null;
        },
        getDimensions: () => ({ width: 1600, height: 1200 }),
      } as unknown as CanvasStack,
      sound: { playButtonTap: noop, playClearWhoosh: noop } as never,
      haptics: { trigger: noop } as never,
      getPrefs: () => createDefaultPreferences(),
      persistCommand: async () => undefined,
      syncUndoRedoUi: noop,
      syncColoringUi: noop,
    });
    ctrl.onPointerDown({ x: 350, y: 350 }, 1);
    ctrl.onDragMove({ x: 305, y: 305 });
    expect(liveScale).toBe(0.2);

    const small = mgr.addInstance({ assetId: 'stk-cat', cx: 600, cy: 600, scale: 0.35, rotationRad: 0 });
    expect([
      mgr.hitTestHandle(small.instanceId, 600, 600, 0.25),
      mgr.hitTestHandle(small.instanceId, 600, 600 - (112 + 50.4) * 0.35, 0.25),
      mgr.hitTestHandle(small.instanceId, 600 + 112 * 0.35 + 15, 600 + 112 * 0.35 + 15, 0.25),
    ]).toEqual(['move', 'rotate', 'scale']);

    const canvases: MockCanvasElement[] = [];
    const env = installMockDomEnv({ onCreateCanvas: (c) => canvases.push(c) });
    try {
      const lruMgr = new StickerLayerManager();
      const targetCtx = createStub2dContext();
      const repeated = mkAsset('stk-repeat', 1, 16, 16, 'holo');
      lruMgr.registerCustomAsset(repeated);
      lruMgr.addInstance({ assetId: repeated.id, cx: 100, cy: 100, finish: 'matte' });
      lruMgr.renderToContext(targetCtx);
      const afterFirst = canvases.length;
      lruMgr.addInstance({ assetId: repeated.id, cx: 140, cy: 140, finish: 'sparkle' });
      lruMgr.renderToContext(targetCtx);
      expect(canvases.length).toBe(afterFirst);

      lruMgr.clearInstances();
      const baked: MockCanvasElement[] = [];
      for (let i = 0; i < STICKER_CACHE_MAX_LRU + 3; i++) {
        const a = mkAsset(`stk-evict-${i}`, i + 10, 16, 16, 'matte');
        lruMgr.registerCustomAsset(a);
        const startIdx = canvases.length;
        lruMgr.addInstance({ assetId: a.id, cx: 50, cy: 50 });
        lruMgr.renderToContext(targetCtx);
        lruMgr.clearInstances();
        if (canvases[startIdx + 1]) baked.push(canvases[startIdx + 1]);
      }
      expect([lruMgr.getCacheSize(), baked[0]?.width, baked[0]?.height]).toEqual([
        STICKER_CACHE_MAX_LRU,
        0,
        0,
      ]);
    } finally {
      env.restore();
    }
  });

  it('uses 512px lazy StickerStudioModal buffers, willReadFrequently readback, pointer/tab cleanup, and <24px toast refusal', () => {
    expect([STICKER_DRAW_BUFFER_PX, STICKER_WORK_SIZE]).toEqual([512, 512]);
    const shell = new MockDomElement('div');
    const drawCanvas = new MockCanvasElement();
    const commitBtn = new MockButtonElement();
    const byId = new Map<string, MockDomElement>([
      ['sticker-studio-drawer', Object.assign(new MockDomElement('section'), { hidden: true })],
      ['sticker-draw-canvas', drawCanvas],
      ['btn-sticker-commit', commitBtn],
    ]);
    for (const id of [
      'sticker-pack-pane',
      'sticker-own-pane',
      'sticker-theme-tabs',
      'sticker-gallery-grid',
      'sticker-color-row',
    ])
      byId.set(id, new MockDomElement('div'));
    for (const id of [
      'btn-sticker-tab-pack',
      'btn-sticker-tab-own',
      'btn-sticker-clear',
      'btn-close-sticker-studio',
    ])
      byId.set(id, new MockButtonElement());

    const created: MockCanvasElement[] = [];
    let readOpaque: number | undefined;
    const env = installMockDomEnv({
      byId,
      onCreateCanvas: (c) => {
        if (readOpaque !== undefined) c.readOpaqueCount = readOpaque;
        created.push(c);
      },
    });
    try {
      const corruptBuf = new Uint8Array([0x50, 0x42, 0x52, 0x32, 64, 0, 0, 0, 99, 0, 0, 0]).buffer;
      let createdStickers = 0;
      const modal = new StickerStudioModal(shell as unknown as HTMLElement, {
        onSelectCuratedSticker: noop,
        onCreateCustomSticker: () => {
          createdStickers += 1;
        },
        getCustomStickers: () => [mkAsset('stk-bad-thumb', 1, 200, 200, 'matte', corruptBuf)],
        onTapFeedback: noop,
      });

      modal.open('create');
      expect([drawCanvas.width, created.every((c) => c.width === 0 && c.height === 0)]).toEqual([0, true]);
      modal.setSubTab('own');
      expect([drawCanvas.width, drawCanvas.height]).toEqual([512, 512]);

      const priv = modal as unknown as { activePointerId: number | null };
      const fireDraw = (type: string, p: Record<string, unknown>) =>
        drawCanvas.dispatchEvent(makePointerEvent(type, p));
      fireDraw('pointerdown', { pointerId: 1, clientX: 50, clientY: 50, pointerType: 'touch' });
      fireDraw('pointerdown', { pointerId: 2, clientX: 80, clientY: 80, pointerType: 'touch' });
      expect(priv.activePointerId).toBe(1);
      fireDraw('lostpointercapture', { pointerId: 1 });
      expect(priv.activePointerId).toBeNull();
      fireDraw('pointerdown', { pointerId: 3, clientX: 50, clientY: 50, pointerType: 'touch' });
      modal.setSubTab('pack');
      expect(priv.activePointerId).toBeNull();

      modal.setSubTab('own');
      const beforeCommit = created.length;
      readOpaque = 10;
      fireDraw('pointerdown', { pointerId: 4, clientX: 50, clientY: 50, pointerType: 'mouse' });
      commitBtn.dispatchEvent(new Event('click'));
      const commitCanvases = created.slice(beforeCommit);
      expect([
        createdStickers,
        commitCanvases.some((c) => c.contextOpts.some((o) => o?.willReadFrequently === true)),
        commitCanvases.every((c) => c.width === 0 && c.height === 0),
        byId.get('studio-info-toast')?.textContent.includes('Draw a little bigger'),
      ]).toEqual([0, true, true, true]);
    } finally {
      env.restore();
    }
  });

  it('gives hardware pen priority over active touch Shape/Sticker drags and promotes 2-finger pinch within 220ms after sticker deselect', () => {
    const touchSample = {
      pointerId: 1,
      pointerType: 'touch' as const,
      clientX: 100,
      clientY: 100,
      width: 16,
      height: 16,
      timestampMs: 1000,
      viewportWidth: 1024,
      viewportHeight: 768,
    };
    const meta = {
      pointerId: 1,
      downSample: touchSample,
      downEvent: new Event('pointerdown') as PointerEvent,
      lastClientX: 100,
      lastClientY: 100,
      arcTravel: 0,
      downMs: 1000,
    };
    expect([
      classifyActiveDragDown({
        activeId: 1,
        meta,
        sample: { ...touchSample, pointerId: 2, pointerType: 'pen', timestampMs: 1050 },
        allowGesture: true,
        isPalm: false,
        maxTravelPx: 24,
      }),
      canPromoteDeselectedTouch(
        meta,
        new Set([1]),
        { ...touchSample, pointerId: 2, timestampMs: 1200 },
        true,
        false
      ),
      canPromoteDeselectedTouch(
        meta,
        new Set([1]),
        { ...touchSample, pointerId: 2, timestampMs: 1300 },
        true,
        false
      ),
    ]).toEqual(['pen-cancel', true, false]);

    let nowMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    globalThis.requestAnimationFrame = (cb) => {
      cb(nowMs);
      return 1;
    };
    const env = installMockDomEnv({ width: 1024, height: 768 });
    Object.defineProperties(env.winTarget, {
      requestAnimationFrame: { configurable: true, value: globalThis.requestAnimationFrame },
      cancelAnimationFrame: { configurable: true, value: noop },
    });
    const rect = { left: 0, top: 0, width: 1024, height: 768 };
    const canvas = Object.assign(new EventTarget(), {
      width: 1024,
      height: 768,
      setPointerCapture: noop,
      getBoundingClientRect: () => rect,
    });
    const events: string[] = [];
    let shapeArmed = true;
    let stickerDownMode: 'handled' | 'deselected' | false = false;
    const params: ActiveBrushParams = {
      tier: 'create',
      tool: 'crayon',
      subMode: 'rainbow',
      color: '#EE3233',
      sizePx: 20,
      opacity: 1,
      pinchZoomEnabled: true,
    };
    const callbacks: PointerControllerCallbacks = {
      getParams: () => params,
      onFirstPointerDown: noop,
      isShapeArmed: () => shapeArmed,
      isShapeTrailMode: () => false,
      onShapePointerDown: () => (shapeArmed ? Boolean(events.push('shape-down')) : false),
      onShapePointerCancel: () => events.push('shape-cancel'),
      onTrySelectOrDragStickerDown: () => stickerDownMode,
      onStickerDragCancel: () => events.push('sticker-cancel'),
      onGestureActiveChange: (active) => events.push(`gesture:${active}`),
      onStrokeSample: noop,
      onStrokeEnd: noop,
      onBucketFill: noop,
    };
    const stack = {
      stickers: { getInstances: () => [{ instanceId: 'i1' }] },
      clientToLogical: (x: number, y: number) => ({ x, y }),
      getZoom: () => 1,
      getPan: () => ({ x: 0, y: 0 }),
      setZoom: noop,
      beginStroke: () => Boolean(events.push('stroke-begin')),
      extendStroke: noop,
      endStroke: () => null,
      cancelStroke: noop,
      getActiveStrokeCount: () => 0,
      getDimensions: () => ({ width: 1024, height: 768 }),
      getSheetClientRect: () => rect,
    } as unknown as CanvasStack;

    const ctrl = new PointerController(
      canvas as unknown as HTMLCanvasElement,
      new EventTarget() as unknown as HTMLElement,
      Object.assign(new EventTarget(), { dataset: {} }) as unknown as HTMLElement,
      stack,
      callbacks
    );
    const down = (p: Record<string, unknown>) => canvas.dispatchEvent(makePointerEvent('pointerdown', p));
    const move = (p: Record<string, unknown>) => canvas.dispatchEvent(makePointerEvent('pointermove', p));
    const up = (p: Record<string, unknown>) => env.winTarget.dispatchEvent(makePointerEvent('pointerup', p));
    try {
      down({ pointerId: 1, pointerType: 'touch', clientX: 200, clientY: 200 });
      nowMs += 60;
      move({ pointerId: 1, pointerType: 'touch', clientX: 220, clientY: 200 });
      shapeArmed = false;
      nowMs += 20;
      down({ pointerId: 2, pointerType: 'pen', clientX: 300, clientY: 300 });
      expect(events).toEqual(expect.arrayContaining(['shape-down', 'shape-cancel', 'stroke-begin']));
      up({ pointerId: 2, pointerType: 'pen', clientX: 300, clientY: 300 });

      nowMs += 500;
      events.length = 0;
      stickerDownMode = 'handled';
      down({ pointerId: 3, pointerType: 'touch', clientX: 200, clientY: 200 });
      stickerDownMode = false;
      nowMs += 30;
      down({ pointerId: 4, pointerType: 'pen', clientX: 320, clientY: 320 });
      expect(events).toEqual(expect.arrayContaining(['sticker-cancel', 'stroke-begin']));
      up({ pointerId: 4, pointerType: 'pen', clientX: 320, clientY: 320 });

      nowMs += 500;
      events.length = 0;
      stickerDownMode = 'deselected';
      down({ pointerId: 5, pointerType: 'touch', clientX: 200, clientY: 200 });
      stickerDownMode = false;
      nowMs += 100;
      down({ pointerId: 6, pointerType: 'touch', clientX: 400, clientY: 200 });
      expect(events).toContain('gesture:true');
    } finally {
      ctrl.dispose();
      env.restore();
    }
  });
});
