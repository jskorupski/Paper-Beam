import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandHistory } from '../../src/core/command-log';
import { BUCKET_FILL_COOLDOWN_MS, MAX_BACKING_STORE_BYTES } from '../../src/core/constants';
import { buildRegionIdMap } from '../../src/core/region-mask';
import { trimReplayAfterFullClear } from '../../src/core/replay-trim';
import * as rle from '../../src/core/rle-codec';
import { decodeTileRgbaInto, encodeTileRgbaAsync, PERSIST_TILE_SIZE } from '../../src/core/tile-codec';
import type * as T from '../../src/core/types';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { ColoringLayerController } from '../../src/render/coloring-layer-controller';
import { encodeLineArtCanvasAlphaRle, RegionMaskCache } from '../../src/render/coloring-mask-cache';
import { buildUnionRegionClipMask, executeColoringFillOp } from '../../src/render/coloring-rasterizer';
import * as runner from '../../src/render/command-runner';
import { ensureScratchSurface } from '../../src/render/layer-ops';
import { buildOriginPersistSourceOp, commitRotationOriginOp } from '../../src/render/rotation-expansion';
import * as craft from '../../src/render/stack-craft-undo';
import * as tileOps from '../../src/render/stack-tile-ops';
import type { StackInternalState } from '../../src/render/stack-types';
import * as wrappers from '../../src/render/stack-undo-wrappers';
import { resolvePendingNoSpillStrokeLock } from '../../src/render/stroke-commit';
import type { ActiveStrokeState } from '../../src/render/stroke-dab-stepper';
import * as tileStore from '../../src/render/tile-store';
import * as tileUndo from '../../src/render/tile-undo';
import { WetTilePool } from '../../src/render/wet-tile-pool';
import * as helpers from './canvas-test-helpers';

type TestCanvas = helpers.PixelMockCanvas & { dataset: Record<string, string> };
type ShapeArgs = craft.PlaceShapeArgs;
type FillArgs = Parameters<typeof craft.stackBucketFillWithCooldown>[0]['args'];

const origDoc = globalThis.document;
const origCS = globalThis.CompressionStream;
const origDS = globalThis.DecompressionStream;
const asEl = (c: TestCanvas) => c as unknown as HTMLCanvasElement;
const tc = (layer: number, tx: number, ty: number) => ({ layer, tx, ty });
const mkPt = (x: number, y: number, t = 0): T.QuantizedPoint => ({ x, y, p: 0.5, t, a: 0, dt: 16 });
const mkLay = (dx: number, dy: number, drawW: number, drawH: number): T.ColoringPlacementLayout =>
  Object.assign({ orientation: 'landscape' as const, dx, dy }, { drawW, drawH });
const mkSt = (instanceId = 's1', cx = 32): T.StickerInstance =>
  Object.assign(
    { instanceId, assetId: 'st-star', cx, cy: cx },
    { scale: 1, rotationRad: 0, finish: 'matte' as const }
  );
const mkRemap = (id: number, scale = 0.5, sx = 20, sy = 10): T.RemapArtboardCommand =>
  Object.assign(
    { kind: 'remap_artboard' as const, id, sx, sy, sw: 1600, sh: 1200 },
    { width: 1200, height: 1600, dx: 100, dy: 50, drawW: 800, drawH: 600, scale }
  );

function makeTestCanvas(w = 0, h = 0, nullCtx = false): TestCanvas {
  if (nullCtx) {
    const empty = { width: w, height: h, buf: new Uint8ClampedArray(0), dataset: {} };
    return Object.assign(empty, { getContext: () => null as unknown as CanvasRenderingContext2D });
  }
  const c = Object.assign(helpers.createPixelMockCanvas(w, h), { dataset: {} as Record<string, string> });
  const ctx = c.getContext() as unknown as Record<string, unknown>;
  let [tx, ty] = [0, 0];
  const stk: Array<[number, number, unknown]> = [];
  for (const k of ['scale', 'clip', 'rect', 'roundRect', 'quadraticCurveTo', 'bezierCurveTo'])
    ctx[k] = helpers.noop;
  for (const k of ['arc', 'ellipse', 'moveTo', 'lineTo'] as const) {
    const orig = ctx[k] as (x: number, y: number, ...r: unknown[]) => void;
    ctx[k] = (x: number, y: number, ...r: unknown[]) => orig(x + tx, y + ty, ...r);
  }
  Object.assign(ctx, { fillStyle: '#ee3233', strokeStyle: '#ee3233' });
  ctx.save = () => stk.push([tx, ty, ctx.globalCompositeOperation]);
  ctx.restore = () => {
    const top = stk.pop();
    if (top) [tx, ty, ctx.globalCompositeOperation] = top;
  };
  ctx.setTransform = () => {
    [tx, ty] = [0, 0];
  };
  ctx.translate = (x: number, y: number) => {
    [tx, ty] = [tx + x, ty + y];
  };
  ctx.fillRect = (x: number, y: number, rw: number, rh: number) => {
    const s = typeof ctx.fillStyle === 'string' ? ctx.fillStyle : '#ee3233';
    const rgba = [s.charCodeAt(1) | 0, s.charCodeAt(3) | 0, s.charCodeAt(5) | 0, 255];
    const [sx, sy] = [Math.max(0, Math.floor(x + tx)), Math.max(0, Math.floor(y + ty))];
    const [ex, ey] = [Math.min(c.width, Math.ceil(x + tx + rw)), Math.min(c.height, Math.ceil(y + ty + rh))];
    const srcIn = ctx.globalCompositeOperation === 'source-in';
    for (let py = sy; py < ey; py++) {
      for (let px = sx; px < ex; px++) {
        const p = (py * c.width + px) * 4;
        if (!srcIn || c.buf[p + 3] !== 0) c.buf.set(rgba, p);
      }
    }
  };
  return c;
}

const installDoc = (nullCtx = false) => {
  globalThis.document = { createElement: () => makeTestCanvas(0, 0, nullCtx) } as unknown as Document;
};
const countOpaque = (buf: Uint8ClampedArray) => {
  let n = 0;
  for (let i = 3; i < buf.length; i += 4) if (buf[i] > 0) n += 1;
  return n;
};
const paintPx = (c: TestCanvas, x: number, y: number, rgba: [number, number, number, number]) =>
  c.buf.set(rgba, (y * c.width + x) * 4);
const setExt = (reg: CanvasSurfaceRegistry, bytes: number | null) =>
  reg.setExternalBytesProvider(bytes === null ? null : () => bytes);

function makeSplitMap(size = 120, wallHalf = 12) {
  const half = size >> 1;
  const ink = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = half - wallHalf; x <= half + wallHalf; x++) ink[(y * size + x) * 4 + 3] = 255;
  return buildRegionIdMap(ink, size, size);
}

function makeStack(size = 256, layerCount = 2) {
  const harness = helpers.createMinimalStackHarness(size, makeTestCanvas(size, size), 'none');
  const state = harness.state as unknown as StackInternalState;
  const { ctx } = harness;
  const layers: TestCanvas[] = [];
  const { layers: ls, layerCtxs: cs, layerVisible: vs, layerOpacity: os, layerBlendMode: bs } = state;
  const ps = state.layerHasPixels;
  for (const a of [ls, cs, vs, os, bs, ps]) a.length = 0;
  const addLayer = (idx: number) => {
    const c = state.registry.allocateCanvas(`l1-layer-${idx}`, state.logicalWidth, state.logicalHeight);
    const t = c as unknown as TestCanvas;
    layers.push(t);
    ls.push(c);
    cs.push(t.getContext());
    vs.push(true);
    os.push(1);
    bs.push('normal');
    ps.push(false);
  };
  for (let i = 0; i < layerCount; i++) addLayer(i);
  let selectedId: string | null = null;
  let lastDelta: tileOps.StackTileMutationDelta | null = null;
  const spies = {
    renderFull: vi.fn(),
    markDirty: vi.fn(),
    syncTier: vi.fn(),
    finishPixelMutation: vi.fn((i: number) => {
      ps[i] = true;
    }),
  };
  const clearSel = () => {
    selectedId = null;
  };
  state.executeCommand = (cmd: T.StudioCommand) => {
    const { registry, wetPool, coloring, stickers, customPatternTiles, setActivePaper } = state;
    const host: runner.CommandRunnerHost = Object.assign(
      { registry, wetPool, coloring, stickers, customPatternTiles, layerHasPixels: ps, setActivePaper },
      { getLogicalSize: () => ({ width: state.logicalWidth, height: state.logicalHeight }) },
      { getLayerCtx: (i: number) => cs[i], getAllLayerCtxs: () => cs, clearSelectedSticker: clearSel }
    );
    runner.executeStudioCommand(host, cmd);
  };
  Object.assign(ctx, spies);
  ctx.setSelectedStickerId = (id) => {
    selectedId = id;
  };
  ctx.setDelta = (d) => {
    lastDelta = d;
  };
  ctx.resizeArtboard = (w, hh) => {
    [state.logicalWidth, state.logicalHeight] = [w, hh];
    for (const l of layers) Object.assign(l, { width: w, height: hh });
  };
  ctx.ensureLayerCount = (n) => {
    while (layers.length < n) addLayer(layers.length);
  };
  return { state, ctx, layers, spies, getSelectedId: () => selectedId, getDelta: () => lastDelta };
}

afterEach(() => {
  vi.restoreAllMocks();
  tileStore.disposeTileStoreScratch();
  tileUndo.disposeTileUndoScratch();
  globalThis.document = origDoc;
  globalThis.CompressionStream = origCS;
  globalThis.DecompressionStream = origDS;
});

describe('1. Craft undo & stack undo wrappers', () => {
  it('orders pending rotation before shape-trail commands and rolls back cancelled trails', () => {
    installDoc();
    const { state, ctx, layers } = makeStack(256, 1);
    paintPx(layers[0], 10, 10, [10, 20, 30, 255]);
    state.layerHasPixels[0] = true;
    const slot: craft.ShapeTrailSlot = { session: null };
    expect(craft.endShapeTrailSlotOp(slot, ctx, 'studio', true, helpers.noop)).toEqual([]);
    craft.beginShapeTrailSlotOp(slot, ctx);
    craft.beginShapeTrailSlotOp(slot, ctx);
    expect(craft.endShapeTrailSlotOp(slot, ctx, 'studio', true, helpers.noop)).toEqual([]);
    const a1: ShapeArgs = ['circle', 40, 40, 12, 12, '#ee3233', 'fill', 4, 'studio'];
    const a2: ShapeArgs = ['circle', 180, 180, 12, 12, '#2266ee', 'fill', 4, 'studio'];
    expect(craft.stampShapeTrailSlotOp(slot, ctx, a1)?.kind).toBe('shape');
    expect(craft.stampShapeTrailSlotOp(slot, ctx, a2)?.kind).toBe('shape');
    let beforeScene: tileUndo.UndoSceneSnapshot | undefined;
    const committed = craft.endShapeTrailSlotOp(slot, ctx, 'studio', true, (scene) => {
      beforeScene = scene;
      state.history.pushCommand(mkRemap(state.history.allocateCommandId(), 1, 0, 0), 'studio');
    });
    const d = ctx.tileUndo.peekUndoEntry()?.commandCursorDelta;
    expect([committed.length, beforeScene?.activeLayerIndex, d]).toEqual([2, 0, 2]);
    const ks = state.history.getActiveCommands().map((c) => c.kind);
    expect(ks).toEqual(['remap_artboard', 'shape', 'shape']);
    const beforeCancel = countOpaque(layers[0].buf);
    craft.beginShapeTrailSlotOp(slot, ctx);
    craft.stampShapeTrailSlotOp(slot, ctx, ['circle', 200, 40, 10, 10, '#00aa55', 'fill', 4, 'studio']);
    expect(countOpaque(layers[0].buf)).toBeGreaterThan(beforeCancel);
    craft.cancelShapeTrailSlotOp(slot, ctx);
    expect([countOpaque(layers[0].buf), state.history.getActiveCommands().length]).toEqual([beforeCancel, 3]);
  });

  it('covers stackStampCutoutWithUndo and stackPlaceShapeWithUndo symmetry deduplication', () => {
    installDoc();
    const { state, ctx, layers, spies, getDelta } = makeStack(256, 1);
    const undo = () => wrappers.stackRunTileUndoOrRedoWithCtx(ctx, 'undo');
    const cuts: T.FoldCutOp[] = [{ kind: 'punch', punch: 'circle', x: 0.5, y: 0.5, radius: 0.1 }];
    const c1 = craft.stackStampCutoutWithUndo(ctx, ['fold_2', '#ff6644', cuts, 'studio', 100]);
    const c2 = craft.stackStampCutoutWithUndo(ctx, ['fold_2', '#3366ff', cuts, 'studio']);
    expect([c1.kind, c2.sizePx]).toEqual(['stamp_cutout', 184]);
    expect(spies.finishPixelMutation).toHaveBeenCalledWith(0);
    expect([undo(), undo(), countOpaque(layers[0].buf)]).toEqual([true, true, 0]);
    const u = undefined;
    const sArgs: ShapeArgs = ['circle', 50, 50, 20, 20, '#e33', 'fill', 6, 'studio', u, 0, 1, 'radial_6', 14];
    expect(craft.stackPlaceShapeWithUndo(ctx, sArgs).symmetry).toBe('radial_6');
    const keys = (ctx.tileUndo.peekUndoEntry()?.beforeTiles ?? []).map((t) => `${t.layer}:${t.tx}:${t.ty}`);
    expect([keys.length > 1, new Set(keys).size === keys.length]).toEqual([true, true]);
    const hasDirty = (getDelta()?.dirtyPersistTiles.length ?? 0) > 0;
    expect([hasDirty, countOpaque(layers[0].buf) > 0]).toEqual([true, true]);
    expect([undo(), countOpaque(layers[0].buf), state.history.getCursor()]).toEqual([true, 0, 0]);
  });

  it('records scene-only undo for sticker place, preview/commit transform, and delete', () => {
    installDoc();
    const { state, ctx, spies, getSelectedId } = makeStack(256, 1);
    const undo = () => wrappers.stackRunTileUndoOrRedoWithCtx(ctx, 'undo');
    const id = craft.stackPlaceStickerWithUndo(ctx, 'st-star', 'studio', 100, 100).instance.instanceId;
    expect(getSelectedId()).toBe(id);
    const beforeDrag = ctx.captureSceneSnapshot();
    expect(craft.stackTransformStickerWithUndo(ctx, id, 130, 140, { recordCommand: false })).toBeNull();
    expect([spies.markDirty.mock.calls.length > 0, ctx.tileUndo.getUndoDepth()]).toEqual([true, 1]);
    const opts = { scale: 1.5, rotationRad: 0.5, tier: 'studio' as const, beforeScene: beforeDrag };
    expect(craft.stackTransformStickerWithUndo(ctx, id, 150, 160, opts)?.kind).toBe('transform_sticker');
    expect(craft.stackTransformStickerWithUndo(ctx, null, 10, 10)).toBeNull();
    expect([undo(), state.stickers.getInstanceById(id)?.cx]).toEqual([true, 100]);
    expect(craft.stackDeleteStickerWithUndo(ctx, state.history, id, 'studio')?.kind).toBe('remove_sticker');
    expect(craft.stackDeleteStickerWithUndo(ctx, state.history, 'missing', 'studio')).toBeNull();
    expect([undo(), state.stickers.getInstances().length]).toEqual([true, 1]);
  });

  it('throttles rapid freehand fills in stackBucketFillWithCooldown but allows rapid coloring fills', () => {
    installDoc();
    const { state, ctx, layers } = makeStack(120, 1);
    let [now, lastAt] = [1000, 0];
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const commitRot = vi.fn();
    const setTs = (ts: number) => {
      lastAt = ts;
    };
    const runFill = (activePageId: string | null, x: number, y: number, color: string) => {
      const args: FillArgs = [x, y, color, 'studio', false, null];
      const o1 = {
        getCtx: () => ctx,
        activePageId,
        lastFreehandFillAt: lastAt,
        setLastFreehandFillAt: setTs,
      };
      return craft.stackBucketFillWithCooldown({ ...o1, commitRotation: commitRot, args });
    };
    expect(runFill(null, 10, 10, '#ff3344')?.kind).toBe('fill');
    now += Math.max(1, BUCKET_FILL_COOLDOWN_MS - 10);
    expect(runFill(null, 10, 10, '#2244ff')).toBeNull();
    now += BUCKET_FILL_COOLDOWN_MS + 10;
    expect(runFill(null, 10, 10, '#ff3344')).toBeNull();
    const ln = asEl(makeTestCanvas(120, 120));
    state.coloring.setCustomColoringLayer('c1', ln, makeSplitMap(120, 12), state.registry);
    layers[0].buf.fill(0);
    const [k1, k2] = [runFill('c1', 20, 60, '#00aa55')?.kind, runFill('c1', 100, 60, '#3366ff')?.kind];
    expect([k1, k2, commitRot.mock.calls.length]).toEqual(['fill', 'fill', 3]);
  });

  it('reorders layers with undo and restores tile bundles with cancellation guards', async () => {
    installDoc();
    const { state, ctx, layers, spies, getDelta } = makeStack(128, 2);
    const reord = (a: number, b: number) => wrappers.stackReorderLayerWithUndo(ctx, a, b);
    expect([reord(-1, 0), reord(0, 2), reord(1, 1)]).toEqual([null, null, null]);
    paintPx(layers[0], 4, 4, [255, 0, 0, 255]);
    state.layerHasPixels[0] = true;
    state.layerOpacity[0] = 0.5;
    state.layerBlendMode[1] = 'multiply';
    expect(reord(0, 1)?.kind).toBe('reorder_layer');
    const sw = [state.activeLayerIndex, state.layerOpacity[1], state.layerBlendMode[0]];
    expect(sw).toEqual([1, 0.5, 'multiply']);
    const dl = getDelta()?.dirtyPersistTiles.map((t) => t.layer);
    expect(state.layerHasPixels).toEqual([false, true]);
    expect(dl?.sort()).toEqual([0, 1]);
    const px = new Uint32Array(64 * 64);
    px[0] = 0xff112233;
    const enc = await encodeTileRgbaAsync(px);
    const lMeta: T.LayerMetaSnapshot[] = [
      { visible: true, opacity: 1, blendMode: 'normal' },
      { visible: true, opacity: 0.7, blendMode: 'screen' },
    ];
    const meta: T.StoredArtworkMeta = Object.assign(
      { id: 'art-1', createdAt: 1, updatedAt: 2, width: 64, height: 64, paperId: 'cold_press' as const },
      { layerCount: 3, layers: lMeta, stickers: [], referencedAssetIds: [] },
      { thumbnailBytes: new ArrayBuffer(0), compositeBytes: new ArrayBuffer(0) }
    );
    const rec: T.StoredTileRecord = { artworkId: 'art-1', layer: 1, tx: 0, ty: 0, w: 64, h: 64, ...enc };
    const restore = (fn?: () => boolean) =>
      wrappers.stackRestoreTileBundleWithCtx(ctx, meta, [rec], 'studio', fn);
    let checks = 0;
    expect(await restore(() => true)).toBe(false);
    expect([await restore(() => ++checks >= 3), spies.syncTier.mock.calls.length]).toEqual([false, 0]);
    expect(await restore()).toBe(true);
    expect([state.layers.length, state.activePaper]).toEqual([3, 'cold_press']);
    expect([state.layerHasPixels, spies.syncTier.mock.calls.length]).toEqual([[false, true, false], 1]);
  });
});

describe('2. No-spill deferred stroke lock', () => {
  it('holds on thick ink, locks symmetry union with pinned peer, and falls back to unlocked', () => {
    installDoc();
    const registry = new CanvasSurfaceRegistry();
    const wetPool = new WetTilePool();
    const coloring = new ColoringLayerController();
    coloring.setCustomColoringLayer('split', asEl(makeTestCanvas(120, 120)), makeSplitMap(120, 12), registry);
    const layerCtx = makeTestCanvas(120, 120).getContext();
    const mkStroke = (pointerId: number, pendingNoSpillLock: boolean): ActiveStrokeState =>
      Object.assign(
        { pointerId, slotIndex: 0, layerIndex: 0, tool: 'crayon' as const, subMode: 'rainbow' as const },
        { color: '#ee3233', sizePx: 8, opacity: 1, seed: 42, symmetry: 'mirror_x' as const },
        { symmetryCenter: { x: 60, y: 60 }, points: [mkPt(60, 60)], committedSegIdx: 2, carry: 3 },
        { arcDist: 10, dabIndex: 5, isWet: true, lockedRegionId: 0, pendingNoSpillLock, clipMask: null }
      );
    const active = new Map<number, ActiveStrokeState>();
    const env = Object.assign(
      { activeStrokes: active, coloring, registry, wetPool, layerCtx },
      { logicalWidth: 120, logicalHeight: 120 }
    );
    const run = (stroke: ActiveStrokeState, pt: T.QuantizedPoint) =>
      resolvePendingNoSpillStrokeLock({ ...env, stroke, pt });
    expect(run(mkStroke(1, false), mkPt(60, 60, 1))).toBe(true);
    const pending = mkStroke(2, true);
    wetPool.beginStroke(2);
    expect([run(pending, mkPt(60, 60, 2)), pending.pendingNoSpillLock]).toEqual([false, true]);
    const peer = mkStroke(99, false);
    const cv8 = asEl(makeTestCanvas(8, 8));
    Object.assign(peer, { lockedRegionId: 1, lockedRegionIds: [1, 2] });
    peer.clipMask = { canvas: cv8, offsetX: 0, offsetY: 0, width: 8, height: 8, surfaceId: 'l2-sym-mask' };
    active.set(99, peer);
    active.set(2, pending);
    expect(run(pending, mkPt(20, 60, 3))).toBe(true);
    const locked = [pending.pendingNoSpillLock, pending.clipMask?.surfaceId, pending.dabIndex];
    expect(locked).toEqual([false, 'l2-sym-mask-2', 1]);
    expect(pending.lockedRegionIds).toEqual([1, 2]);
    coloring.setStayInsideLines(false);
    const un = mkStroke(3, true);
    wetPool.beginStroke(3);
    expect(run(un, mkPt(20, 60, 4))).toBe(true);
    expect([un.pendingNoSpillLock, un.lockedRegionId, un.clipMask, un.dabIndex]).toEqual([false, 0, null, 1]);
    wetPool.disposeAll();
  });
});

describe('3. OOM & memory-pressure catch paths', () => {
  it('handles RegionMaskCache OOM eviction retry, hard OOM, and null contexts', () => {
    installDoc();
    const [reg, cache] = [new CanvasSurfaceRegistry(), new RegionMaskCache()];
    const ink = new Uint8ClampedArray(90 * 30 * 4);
    for (let y = 0; y < 30; y++) for (const x of [29, 30, 59, 60]) ink[(y * 90 + x) * 4 + 3] = 255;
    const map = buildRegionIdMap(ink, 90, 30);
    const [b1, b2] = [1, 2].map((id) => cache.getOrBuildSingle(map, id, reg)?.bytes ?? 0);
    setExt(reg, MAX_BACKING_STORE_BYTES - (b1 + b2));
    expect(cache.getOrBuildSingle(map, 3, reg, new Set([2]))).not.toBeNull();
    expect(reg.getSurfaceCount()).toBe(2);
    setExt(reg, MAX_BACKING_STORE_BYTES);
    expect(cache.getOrBuildSingle(map, 1, reg)).toBeNull();
    expect(cache.getLockedStrokeRegions(map, [{ x: 10, y: 10 }], reg).clipMask).toBeNull();
    setExt(reg, null);
    installDoc(true);
    expect(cache.getOrBuildSingle(map, 1, reg)).toBeNull();
    expect(encodeLineArtCanvasAlphaRle(asEl(makeTestCanvas(16, 16)), 16, 16)).toBeNull();
  });

  it('handles ensureScratchSurface, dry-backup OOM cleanup, shape-trail OOM, pattern & union mask catches', () => {
    installDoc();
    const reg = new CanvasSurfaceRegistry();
    let pressure = MAX_BACKING_STORE_BYTES;
    reg.setExternalBytesProvider(() => pressure);
    const onPress = vi.fn(() => {
      pressure = 0;
    });
    const surf = ensureScratchSurface(reg, null, 32, 32, onPress);
    expect([surf?.canvas.width, onPress.mock.calls.length]).toEqual([32, 1]);
    expect(ensureScratchSurface(reg, surf, 32, 32)).toBe(surf);
    pressure = MAX_BACKING_STORE_BYTES;
    expect(ensureScratchSurface(reg, null, 64, 64, helpers.noop)).toBeNull();
    expect(ensureScratchSurface(reg, null, 64, 64)).toBeNull();
    const dryReg = new CanvasSurfaceRegistry();
    const [l0, l1] = [asEl(makeTestCanvas(64, 64)), asEl(makeTestCanvas(64, 64))];
    const dBase = Object.assign(
      { beforeScene: helpers.makeEmptyScene(), width: 64, height: 64 },
      { allowDeferredBackup: true, registry: dryReg }
    );
    const allocDry = (ls: HTMLCanvasElement[], tg: number[], all: boolean) =>
      tileOps.allocateDryStrokeUndoSession(
        Object.assign(
          { ...dBase, layers: ls, targetLayers: tg },
          { eraseAllLayers: all, layerHasPixels: ls.map(() => true) }
        )
      );
    setExt(dryReg, MAX_BACKING_STORE_BYTES - 64 * 64 * 4);
    const oom = allocDry([l0, l1], [0, 1], true);
    expect([oom.dryBackupLayers, oom.dryTouchedCoordsByKey]).toEqual([undefined, undefined]);
    expect(dryReg.getSurfaceCount()).toBe(0);
    const { state, ctx, layers } = makeStack(128, 1);
    paintPx(layers[0], 5, 5, [10, 20, 30, 255]);
    state.layerHasPixels[0] = true;
    setExt(state.registry, MAX_BACKING_STORE_BYTES);
    const trail = craft.stackBeginShapeTrail(ctx);
    expect([trail.useDeferredBackup, trail.dryBackupCanvas]).toEqual([false, null]);
    craft.stackStampShapeTrailItem(ctx, trail, ['circle', 40, 40, 8, 8, '#ee3233', 'fill', 4, 'studio']);
    expect(trail.beforeTilesByKey.size).toBeGreaterThan(0);
    expect(craft.stackEndShapeTrail(ctx, trail, 'studio')).toHaveLength(1);
    expect(tileOps.dryBackupSurfaceId(0)).toBe('l1-dry-backup-0');
    const tiles = new Map<string, HTMLCanvasElement>();
    const badBuf = rle.compressRgba32(new Uint32Array(20)).slice().buffer;
    const badAsset: T.PatternAsset = Object.assign(
      { id: 'pat-corrupt', createdAt: 1, trayVisible: true, tiling: 'grid' as const },
      { width: 4, height: 4, rgbaBytes: badBuf }
    );
    const assets = new Map([['pat-corrupt', badAsset]]);
    expect(runner.resolvePatternTileCanvas('pat-corrupt', tiles, assets)).toBeNull();
    expect(runner.resolveStrokePatternTile('pattern_brush', 'pat-corrupt', tiles, assets)).not.toBeNull();
    const map = makeSplitMap(120, 12);
    pressure = MAX_BACKING_STORE_BYTES;
    expect(buildUnionRegionClipMask(map, [1, 2], reg, 'l2-sym-mask', onPress)).not.toBeNull();
    pressure = MAX_BACKING_STORE_BYTES;
    expect(buildUnionRegionClipMask(map, [1, 2], reg, 'l2-sym-mask', helpers.noop)).toBeNull();
    pressure = 0;
    setExt(dryReg, null);
    setExt(state.registry, null);
    installDoc(true);
    expect(ensureScratchSurface(reg, null, 16, 16)).toBeNull();
    expect(craft.stackBeginShapeTrail(ctx).useDeferredBackup).toBe(false);
    expect(buildUnionRegionClipMask(map, [1, 2], reg, 'l2-sym-null')).toBeNull();
    const fill: T.FillCommand = Object.assign(
      { kind: 'fill' as const, id: 1, layerIndex: 0, x: 5, y: 5 },
      { color: '#ee3233', glitter: false, stayInsideLines: true, seed: 1 }
    );
    expect(executeColoringFillOp(map, makeTestCanvas(32, 32).getContext(), 32, 32, fill)).toBe(false);
    expect([allocDry([l0], [0], false).dryBackupLayers, dryReg.getSurfaceCount()]).toEqual([undefined, 0]);
  });
});

describe('4. Tile restore, rotation origin & batched tile store', () => {
  it('handles dirty-tile layerHasPixels recalc and swapLayers undo/redo in stack-tile-restore', () => {
    installDoc();
    const { state, ctx, layers } = makeStack(128, 2);
    const runU = (d: 'undo' | 'redo' = 'undo') => wrappers.stackRunTileUndoOrRedoWithCtx(ctx, d);
    paintPx(layers[0], 8, 8, [255, 10, 20, 255]);
    const cap = tileUndo.captureCompressedUndoTile;
    const [t0, t1] = [cap(asEl(layers[0]), 0, 0, 0, 128, 128), cap(asEl(layers[1]), 1, 0, 0, 128, 128)];
    if (!t0 || !t1) throw new Error('expected tiles');
    layers[0].buf.fill(0);
    state.layerHasPixels.fill(false);
    const L = { visible: true, opacity: 1, blendMode: 'normal' as const };
    const sc: tileUndo.UndoSceneSnapshot = { ...helpers.makeEmptyScene(), layers: [L, L] };
    const tb = { beforeTiles: [t0, t1], afterTiles: [t1] };
    ctx.tileUndo.push({ commandCursorDelta: 1, beforeScene: sc, afterScene: sc, ...tb }, 'studio');
    expect([runU('undo'), state.layerHasPixels]).toEqual([true, [true, false]]);
    const [orig0, orig1] = state.layers;
    wrappers.stackReorderLayerWithUndo(ctx, 0, 1);
    expect(state.layers[0]).toBe(orig1);
    expect([runU('undo'), state.layers[0] === orig0]).toEqual([true, true]);
    expect([runU('redo'), state.layers[0] === orig1]).toEqual([true, true]);
  });

  it('commits rotation origin branches and builds origin persist sources in rotation-expansion', async () => {
    installDoc();
    const history = new CommandHistory();
    const lay = Object.assign(
      mkRemap(0, 0.75, 0, 0),
      { sw: 64, sh: 64, width: 64, height: 80 },
      { dx: 0, dy: 8, drawW: 64, drawH: 64 }
    );
    const px = new Uint32Array(64 * 64);
    px[5] = 0xff224466;
    const origin = Object.assign(
      { width: 64, height: 64, layersRle: [rle.compressRgba32(px), null], layerHasPixels: [true, false] },
      { lineArtAlphaRle: new Uint8Array([1, 2, 3]), regionMap: null, coloringPageId: null },
      { coloringLayout: mkLay(0, 0, 64, 64), stickers: [mkSt()], appliedLayout: lay }
    );
    const prepend: T.StudioCommand[] = [];
    const [clearUndo, pushRemap] = [vi.fn(), vi.fn()];
    const cBase = Object.assign(
      { pendingUndo: true, history, tier: 'studio' as const, pendingPrepend: prepend },
      { clearTileUndoAndMarkBundle: clearUndo }
    );
    const commitRot = (orig: typeof origin | null, push?: typeof pushRemap) =>
      commitRotationOriginOp({ ...cBase, origin: orig, pushRemapUndoTransition: push });
    expect(commitRot(origin, pushRemap)).toEqual({ origin: null, pendingUndo: false, appliedScale: 0.75 });
    expect([pushRemap.mock.calls.length, clearUndo.mock.calls.length]).toEqual([1, 0]);
    commitRot(origin);
    expect([commitRot(null).appliedScale, clearUndo.mock.calls.length, prepend.length]).toEqual([1, 2, 2]);
    expect(buildOriginPersistSourceOp(null)).toBeNull();
    const src = buildOriginPersistSourceOp(origin);
    expect(src?.captureOriginSnapshotMeta?.().stickers).toHaveLength(1);
    expect((await src?.captureTiles('art-rot', [], true))?.upserts).toHaveLength(1);
    const part = await src?.captureTiles('art-rot', [tc(0, 0, 0), tc(1, 0, 0)], false);
    expect([part?.upserts.map((u) => u.layer), part?.deletes]).toEqual([[0], [tc(1, 0, 0)]]);
  });

  it('batches >16 tiles across multi-chunk atlases and partial edges in captureAllPersistTiles', async () => {
    installDoc();
    const p4 = PERSIST_TILE_SIZE * 4;
    const dim = p4 + 16; // 5x5 = 25 tiles -> 2 chunks (16 + 9)
    const [l0, l1] = [makeTestCanvas(dim, dim), makeTestCanvas(dim, dim)];
    paintPx(l0, 2, 3, [255, 0, 0, 255]);
    paintPx(l0, p4 + 5, 4, [0, 255, 0, 255]);
    paintPx(l0, 6, p4 + 7, [0, 0, 255, 255]);
    paintPx(l0, p4 + 8, p4 + 9, [255, 255, 0, 255]);
    const ups = await tileStore.captureAllPersistTiles([asEl(l0), asEl(l1)], 'b', dim, dim, [true, false]);
    expect(ups).toHaveLength(4);
    const corner = ups.find((t) => t.tx === 4 && t.ty === 4);
    if (!corner) throw new Error('expected corner tile');
    const out = new Uint32Array(16 * 16);
    await decodeTileRgbaInto(corner.codec, corner.bytes, out);
    const b = new Uint8Array(out.buffer);
    const off = (9 * 16 + 8) * 4;
    const px4 = [b[off], b[off + 1], b[off + 2], b[off + 3]];
    expect([corner.w, corner.h, ...px4]).toEqual([16, 16, 255, 255, 0, 255]);
    const pair = [tc(0, 0, 0), tc(0, 1, 1)];
    const part = await tileStore.capturePersistTiles([asEl(l0)], pair, 'b', dim, dim);
    expect([part.upserts.length, part.deletes.length]).toEqual([1, 1]);
    installDoc(true);
    const nil = await tileStore.capturePersistTiles([asEl(l0)], pair, 'b', dim, dim);
    expect([nil.upserts.length, nil.deletes.length]).toEqual([0, 0]);
  });
});

describe('5. Core codec, replay trim & command log edge branches', () => {
  it('validates rle-codec empty, header, PBR1, unaligned PBR2, PBB1 & PBU1 error paths', () => {
    const [dec, decB, decU] = [rle.decompressRgba32, rle.decompressBytesRleInto, rle.decompressU16RleInto];
    const emptyEnc = rle.compressRgba32(new Uint32Array(0));
    expect([emptyEnc.byteLength, dec(emptyEnc).length]).toEqual([8, 0]);
    const truncPbr1 = new Uint8Array([0x50, 0x42, 0x52, 0x31, 0, 0, 0, 0, 0, 0]);
    expect(rle.isValidCompressedRgbaBuffer(truncPbr1, 0)).toBe(false);
    expect(() => dec(new Uint8Array(7))).toThrow('truncated header');
    expect(() => dec(new Uint8Array([88, 88, 88, 88, 0, 0, 0, 0]))).toThrow('bad magic');
    expect(() => dec(truncPbr1)).toThrow('truncated PBR1');
    const pbr1 = new Uint8Array(20);
    const dv1 = new DataView(pbr1.buffer);
    for (const [i, w] of [0x31524250, 4, 1, 4, 0xff00ff00].entries()) dv1.setUint32(i * 4, w >>> 0, true);
    expect([rle.isValidCompressedRgbaBuffer(pbr1, 4), dec(pbr1)[3]]).toEqual([true, 0xff00ff00]);
    expect(() => rle.decompressRgba32Into(pbr1, new Uint32Array(2))).toThrow('destination buffer');
    dv1.setUint32(12, 2, true);
    expect(() => dec(pbr1)).toThrow('decoded 2 pixels');
    dv1.setUint32(8, 2, true);
    expect(() => dec(pbr1)).toThrow('length mismatch');
    const src = new Uint32Array([1, 2, 3, 3, 3, 3, 4]);
    const pbr2 = rle.compressRgba32(src);
    const pad = new Uint8Array(pbr2.byteLength + 1);
    pad.set(pbr2, 1);
    expect(Array.from(dec(pad.subarray(1)))).toEqual(Array.from(src));
    const mkPbr2 = (words: number[], unaligned: boolean) => {
      const b = new Uint8Array(words.length * 4 + (unaligned ? 1 : 0));
      const d = new DataView(b.buffer, unaligned ? 1 : 0);
      for (let i = 0; i < words.length; i++) d.setUint32(i * 4, words[i] >>> 0, true);
      return unaligned ? b.subarray(1) : b;
    };
    for (const u of [false, true]) {
      expect(() => dec(mkPbr2([0x32524250, 4, 0x80000004], u))).toThrow('truncated repeat');
      expect(() => dec(mkPbr2([0x32524250, 4, 4, 1], u))).toThrow('truncated literal');
      expect(() => dec(mkPbr2([0x32524250, 5, 0x80000002, 7], u))).toThrow('decoded 2');
    }
    const pbr2Buf = pbr2.slice().buffer;
    expect(() => rle.decodeAssetRgbaToBytes(pbr2Buf, new Uint8ClampedArray(16), 4)).toThrow('pixel count');
    const rawOut = new Uint8ClampedArray(8);
    rle.decodeAssetRgbaToBytes(new Uint8Array([9, 8, 7, 6]).buffer, rawOut, 2);
    expect(Array.from(rawOut.subarray(0, 4))).toEqual([9, 8, 7, 6]);
    const pbb = rle.compressBytesRle(new Uint8Array([1, 2, 3, 3, 3]));
    expect(() => decB(new Uint8Array(4), new Uint8Array(5))).toThrow('Invalid PBB1');
    expect(() => decB(pbb, new Uint8Array(2))).toThrow('too small');
    expect(() => decB(pbb.subarray(0, pbb.length - 1), new Uint8Array(5))).toThrow('PBB1');
    const pbu = rle.compressU16Rle(new Uint16Array([1, 2, 300, 300, 300]));
    expect(() => decU(new Uint8Array(4), new Uint16Array(5))).toThrow('Invalid PBU1');
    expect(() => decU(pbu, new Uint16Array(2))).toThrow('too small');
    expect(() => decU(pbu.subarray(0, pbu.length - 1), new Uint16Array(5))).toThrow('PBU1');
  });

  it('exercises tile-codec CompressionStream fallback, missing DecompressionStream & length mismatch', async () => {
    const decT = decodeTileRgbaInto;
    const fill32 = (fn: (i: number) => number) =>
      Uint32Array.from({ length: 13_000 }, (_, i) => (0xff000000 | fn(i)) >>> 0);
    const noisy = fill32((i) => (i * 2654435761) & 0xffffff);
    class BadCS {
      constructor() {
        throw new Error('stream fail');
      }
    }
    globalThis.CompressionStream = BadCS as unknown as typeof CompressionStream;
    const fb = await encodeTileRgbaAsync(noisy);
    const rt = new Uint32Array(noisy.length);
    await decT(1, fb.bytes, rt);
    expect([fb.codec, rt[100]]).toEqual([1, noisy[100]]);
    globalThis.CompressionStream = undefined as unknown as typeof CompressionStream;
    expect((await encodeTileRgbaAsync(noisy)).codec).toBe(1);
    globalThis.CompressionStream = origCS;
    const comp = fill32((i) => (i % 2) * 0x102030 + (i >> 8));
    const def = await encodeTileRgbaAsync(comp);
    expect(def.codec).toBe(2);
    await expect(decT(2, def.bytes, new Uint32Array(16))).rejects.toThrow('byte length');
    globalThis.DecompressionStream = undefined as unknown as typeof DecompressionStream;
    await expect(decT(2, def.bytes, new Uint32Array(comp.length))).rejects.toThrow('unavailable');
    await expect(decT(1, fb.bytes, new Uint32Array(8))).rejects.toThrow('pixel count');
    await expect(decT(99, new ArrayBuffer(0), new Uint32Array(4))).rejects.toThrow('Unsupported');
  });

  it('tracks remap_artboard coloringLayout, stickers, and layer reorder across full clears in replay-trim', () => {
    const trim = trimReplayAfterFullClear;
    const remap = mkRemap(2);
    const clrAll: T.StudioCommand = { kind: 'clear_layer', id: 3, layerIndex: 0, allLayers: true };
    const il = mkLay(40, 30, 1000, 800);
    const m0 = { width: 1600, height: 1200, coloringSheetId: 'd', initialColoringLayout: il };
    expect(trim([remap, clrAll], m0).meta.initialColoringLayout).toEqual(mkLay(110, 60, 500, 400));
    const setC: T.StudioCommand = { kind: 'set_coloring', id: 1, pageId: 'rocket' };
    const derLay = trim([setC, remap, clrAll], { width: 1600, height: 1200 }).meta.initialColoringLayout;
    expect(derLay).toEqual(mkLay(90, 45, 800, 600));
    const sh: T.ShapeCommand = Object.assign(
      { kind: 'shape' as const, id: 1, layerIndex: 0, shapeKind: 'circle' as const, cx: 10, cy: 10 },
      { rx: 5, ry: 5, rotationRad: 0, color: '#ff0000', styleMode: 'fill' as const, strokeWidth: 2 }
    );
    const pSt: T.PlaceStickerCommand = { kind: 'place_sticker', id: 2, instance: mkSt('st-1', 50) };
    const bm = 'multiply' as const;
    const sty: T.StudioCommand = {
      kind: 'set_layer_style',
      id: 3,
      layerIndex: 0,
      opacity: 0.4,
      blendMode: bm,
    };
    const reord: T.StudioCommand = { kind: 'reorder_layer', id: 4, fromIndex: 0, toIndex: 1 };
    const c0: T.StudioCommand = { kind: 'clear_layer', id: 5, layerIndex: 0, clearStickers: false };
    const c1: T.StudioCommand = { kind: 'clear_layer', id: 6, layerIndex: 1, clearStickers: false };
    const rmSt: T.StudioCommand = { kind: 'remove_sticker', id: 7, instanceId: 'st-1' };
    const tail: T.ShapeCommand = { ...sh, id: 8 };
    expect(trim([sh, pSt, sty, reord, c0, c1], {}).hadFullClear).toBe(false);
    const trimmed = trim([sh, pSt, sty, reord, rmSt, c0, c1, tail], {});
    expect([trimmed.hadFullClear, trimmed.commands[1] === tail]).toEqual([true, true]);
    expect(trimmed.commands[0]).toMatchObject({ layerIndex: 1, opacity: 0.4, blendMode: 'multiply' });
  });

  it('exercises CommandHistory loadPersistedCommands, reset, and getRedoDepth', () => {
    const hist = new CommandHistory();
    const mkP = (id: number, paperId: T.PaperId): T.StudioCommand => ({ kind: 'set_paper', id, paperId });
    const papers: readonly T.PaperId[] = ['warm_ivory', 'cold_press', 'kraft_tan'];
    for (let i = 0; i < papers.length; i++) hist.pushCommand(mkP(i + 1, papers[i]), 'studio');
    hist.stepUndo();
    hist.stepUndo();
    expect(hist.getRedoDepth()).toBe(2);
    hist.pushCommand(mkP(4, 'starry_midnight'), 'studio');
    expect(hist.getRedoDepth()).toBe(0);
    hist.loadPersistedCommands([mkP(10, 'warm_ivory'), mkP(25, 'cold_press')]);
    expect([hist.getCursor(), hist.getRedoDepth(), hist.allocateCommandId()]).toEqual([2, 0, 26]);
    hist.shiftCursor(-1);
    expect(hist.getRedoDepth()).toBe(1);
    hist.reset();
    expect([hist.getAllCommands().length, hist.getCursor(), hist.getRedoDepth()]).toEqual([0, 0, 0]);
    expect(hist.allocateCommandId()).toBe(1);
  });
});
