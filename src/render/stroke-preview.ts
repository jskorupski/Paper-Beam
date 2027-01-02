import {
  getDabStepPx,
  getMarkerGlazePasses,
  getWetCommitAlpha,
  getWetCompositeOp,
  getWetDabOpacity,
  getWetTileDabMarginPx,
} from '../core/brush-math';
import { ARTBOARD_LANDSCAPE, WET_TILE_SIZE } from '../core/constants';
import { expandSymmetryPointInto, resolveSymmetryDabAngle, type SymmetryCopy } from '../core/fold-math';
import { sampleSegmentDabs } from '../core/spline';
import { cloneSmudgeSlotToPreview } from './advanced-brushes';
import { type DabRenderParams, renderBrushDab } from './brush-renderer';
import { compositePatternWetTile } from './pattern-wet-compositor';
import type { ActiveStrokeState, DabSample } from './stroke-dab-stepper';
import {
  acquireWatercolorTailTile,
  compositeWatercolorTiles,
  IDLE_TAIL_TILE_POOL_CAP,
  trimWatercolorTailTilePool,
} from './watercolor-compositor';
import { maskTileCtxWithClip, packTileKey, type StrokeTileEntry, type WetTilePool } from './wet-tile-pool';

const previewSymScratch: SymmetryCopy[] = [];
const smudgeCopyIndicesScratch: number[] = [];
const smudgeArmXScratch: number[] = [];
const smudgeArmYScratch: number[] = [];
const smudgeArmAngScratch: number[] = [];
const smudgeArmScaleScratch: number[] = [];
const previewDabScratch: DabSample = { x: 0, y: 0, p: 0.5, t: 0, a: 0, arcDist: 0, velocityPxPerMs: 0 };
const previewRenderParamsScratch: DabRenderParams = {
  tool: 'crayon',
  subMode: 'rainbow',
  color: '#000000',
  sizePx: 20,
  opacity: 1,
  slotIndex: 0,
  strokeSeed: 0,
  dabIndex: 0,
};

function clearPreviewParamsRefs(): void {
  previewRenderParamsScratch.patternTile = undefined;
  previewRenderParamsScratch.sourceLayerCtx = undefined;
  previewRenderParamsScratch.clipMask = undefined;
  previewRenderParamsScratch.wetTileLookup = undefined;
}

interface TailDabItem {
  dab: DabSample;
  seed: number;
  dabIndex: number;
  sizePx?: number;
  prevX?: number;
  prevY?: number;
}

function stampTailBucketDabs(
  targetCtx: CanvasRenderingContext2D,
  stroke: ActiveStrokeState,
  items: readonly TailDabItem[],
  originX: number,
  originY: number
): void {
  previewRenderParamsScratch.tool = stroke.tool;
  previewRenderParamsScratch.subMode = stroke.subMode;
  previewRenderParamsScratch.color = stroke.color;
  previewRenderParamsScratch.sizePx = stroke.sizePx;
  previewRenderParamsScratch.opacity = getWetDabOpacity(stroke.tool, stroke.opacity);
  previewRenderParamsScratch.brushEdge = stroke.brushEdge;
  previewRenderParamsScratch.slotIndex = stroke.slotIndex;
  previewRenderParamsScratch.patternTile = stroke.patternTile;
  previewRenderParamsScratch.eraseAsMask = stroke.tool === 'eraser';
  previewRenderParamsScratch.sourceLayerCtx = undefined;
  previewRenderParamsScratch.clipMask = undefined;
  previewRenderParamsScratch.wetTileLookup = undefined;
  previewRenderParamsScratch.maskOutputToClip = undefined;
  previewRenderParamsScratch.useSmudgePreviewSlot = undefined;
  previewRenderParamsScratch.smudgeRunId = undefined;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    previewRenderParamsScratch.sizePx = item.sizePx ?? stroke.sizePx;
    previewRenderParamsScratch.strokeSeed = item.seed;
    previewRenderParamsScratch.dabIndex = item.dabIndex;
    previewRenderParamsScratch.prevX = item.prevX;
    previewRenderParamsScratch.prevY = item.prevY;
    renderBrushDab(targetCtx, item.dab, previewRenderParamsScratch, originX, originY);
  }
  clearPreviewParamsRefs();
}

function collectPendingTailDabs(stroke: ActiveStrokeState): DabSample[] {
  const pts = stroke.points;
  if (pts.length < 2 || stroke.committedSegIdx >= pts.length - 1) {
    return [];
  }
  const step = getDabStepPx(stroke.tool, stroke.sizePx);
  let carry = stroke.carry;
  let arcDist = stroke.arcDist;
  const out: DabSample[] = [];
  for (let i = stroke.committedSegIdx; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const seg = sampleSegmentDabs(p0, p1, p2, p3, step, carry, arcDist);
    for (const dab of seg.dabs) out.push(dab);
    carry = seg.nextCarry;
    arcDist = seg.nextArcDist;
  }
  return out;
}

function tileIntersectsClipRects(
  tx: number,
  ty: number,
  clipRects: readonly { minX: number; minY: number; maxX: number; maxY: number }[],
  padPx: number
): boolean {
  for (let i = 0; i < clipRects.length; i++) {
    const r = clipRects[i];
    const tx0 = Math.floor((r.minX - padPx) / WET_TILE_SIZE);
    const ty0 = Math.floor((r.minY - padPx) / WET_TILE_SIZE);
    const tx1 = Math.floor((r.maxX + padPx) / WET_TILE_SIZE);
    const ty1 = Math.floor((r.maxY + padPx) / WET_TILE_SIZE);
    if (tx >= tx0 && tx <= tx1 && ty >= ty0 && ty <= ty1) return true;
  }
  return false;
}

function renderSmudgeTailPreview(
  ctx: CanvasRenderingContext2D,
  stroke: ActiveStrokeState,
  tailDabs: readonly DabSample[],
  sourceLayerCtx: CanvasRenderingContext2D
): void {
  const dabCount = tailDabs.length;
  if (dabCount === 0) return;
  const armCount = expandSymmetryPointInto(
    tailDabs[0].x,
    tailDabs[0].y,
    stroke.symmetryCenter.x,
    stroke.symmetryCenter.y,
    stroke.symmetry,
    tailDabs[0].arcDist,
    previewSymScratch
  );
  if (armCount <= 0) return;

  // Pre-expand all tail dabs once outside the arm loop (`O(dabs)` instead of `O(arms * dabs)`).
  smudgeCopyIndicesScratch.length = armCount;
  for (let ai = 0; ai < armCount; ai++) {
    const copy = previewSymScratch[ai];
    smudgeCopyIndicesScratch[ai] = copy.copyIndex;
    smudgeArmXScratch[ai] = copy.x;
    smudgeArmYScratch[ai] = copy.y;
    smudgeArmAngScratch[ai] = resolveSymmetryDabAngle('smudge', tailDabs[0].t, tailDabs[0].a, copy);
    smudgeArmScaleScratch[ai] = copy.scale ?? 1;
  }
  for (let i = 1; i < dabCount; i++) {
    const dab = tailDabs[i];
    const copyCount = expandSymmetryPointInto(
      dab.x,
      dab.y,
      stroke.symmetryCenter.x,
      stroke.symmetryCenter.y,
      stroke.symmetry,
      dab.arcDist,
      previewSymScratch
    );
    const base = i * armCount;
    for (let ai = 0; ai < armCount; ai++) {
      if (ai < copyCount) {
        const copy = previewSymScratch[ai];
        smudgeArmXScratch[base + ai] = copy.x;
        smudgeArmYScratch[base + ai] = copy.y;
        smudgeArmAngScratch[base + ai] = resolveSymmetryDabAngle('smudge', dab.t, dab.a, copy);
        smudgeArmScaleScratch[base + ai] = copy.scale ?? 1;
      } else {
        smudgeArmXScratch[base + ai] = Number.NaN;
      }
    }
  }

  previewRenderParamsScratch.tool = 'smudge';
  previewRenderParamsScratch.subMode = stroke.subMode;
  previewRenderParamsScratch.color = stroke.color;
  previewRenderParamsScratch.sizePx = stroke.sizePx;
  previewRenderParamsScratch.opacity = stroke.opacity;
  previewRenderParamsScratch.brushEdge = stroke.brushEdge;
  previewRenderParamsScratch.slotIndex = stroke.slotIndex;
  previewRenderParamsScratch.patternTile = undefined;
  previewRenderParamsScratch.eraseAsMask = undefined;
  previewRenderParamsScratch.sourceLayerCtx = sourceLayerCtx;
  previewRenderParamsScratch.clipMask = stroke.clipMask;
  previewRenderParamsScratch.wetTileLookup = undefined;
  previewRenderParamsScratch.maskOutputToClip = stroke.clipMask !== null;
  previewRenderParamsScratch.useSmudgePreviewSlot = true;
  previewRenderParamsScratch.smudgeRunId = stroke.smudgeRunId;

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  for (let ai = 0; ai < armCount; ai++) {
    const copyIndex = smudgeCopyIndicesScratch[ai];
    const copySeed = copyIndex === 0 ? stroke.seed : (stroke.seed ^ Math.imul(copyIndex, 0x9e3779b9)) >>> 0;
    if (!cloneSmudgeSlotToPreview(copySeed)) continue;
    const prevCopy = stroke.prevCopies?.get(copyIndex);
    let armPrevX = prevCopy ? prevCopy.x : copyIndex === 0 ? stroke.prevX : undefined;
    let armPrevY = prevCopy ? prevCopy.y : copyIndex === 0 ? stroke.prevY : undefined;
    previewRenderParamsScratch.strokeSeed = copySeed;
    for (let i = 0; i < dabCount; i++) {
      const idx = i * armCount + ai;
      const cx = smudgeArmXScratch[idx];
      if (Number.isNaN(cx)) continue;
      const cy = smudgeArmYScratch[idx];
      const dab = tailDabs[i];
      previewDabScratch.x = cx;
      previewDabScratch.y = cy;
      previewDabScratch.p = dab.p;
      previewDabScratch.t = dab.t;
      previewDabScratch.a = smudgeArmAngScratch[idx];
      previewDabScratch.arcDist = dab.arcDist;
      previewDabScratch.velocityPxPerMs = dab.velocityPxPerMs;
      previewRenderParamsScratch.dabIndex = stroke.dabIndex + i;
      previewRenderParamsScratch.sizePx = Math.max(2, stroke.sizePx * (smudgeArmScaleScratch[idx] ?? 1));
      previewRenderParamsScratch.prevX = armPrevX;
      previewRenderParamsScratch.prevY = armPrevY;
      renderBrushDab(ctx, previewDabScratch, previewRenderParamsScratch);
      armPrevX = cx;
      armPrevY = cy;
    }
  }
  ctx.restore();
  clearPreviewParamsRefs();
}

/**
 * Renders an in-flight active stroke onto the display canvas cleanly with zero live vs committed
 * alpha mismatch (using wet tiles or direct tail dabs).
 */
export function renderLiveStrokePreview(params: {
  ctx: CanvasRenderingContext2D;
  stroke: ActiveStrokeState;
  wetPool: WetTilePool;
  previewClipTileCtx: CanvasRenderingContext2D | null;
  previewClipTileCanvas: HTMLCanvasElement | null;
  sourceLayerCtx?: CanvasRenderingContext2D;
  logicalWidth?: number;
  logicalHeight?: number;
  clipBounds?: { minX: number; minY: number; maxX: number; maxY: number } | null;
  clipRects?: readonly { minX: number; minY: number; maxX: number; maxY: number }[] | null;
}): void {
  const { ctx, stroke, wetPool, previewClipTileCtx, previewClipTileCanvas, clipBounds, clipRects } = params;
  if (stroke.pendingNoSpillLock) return;
  const logicalW = params.logicalWidth ?? ARTBOARD_LANDSCAPE.width;
  const logicalH = params.logicalHeight ?? ARTBOARD_LANDSCAPE.height;
  const tailDabs = collectPendingTailDabs(stroke);
  const activeClipRects = clipRects && clipRects.length > 0 ? clipRects : clipBounds ? [clipBounds] : null;

  if (stroke.tool === 'smudge') {
    if (stroke.isWet) {
      const committedByKey = wetPool.getStrokeTileMap(stroke.pointerId);
      if (committedByKey) {
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        for (const entry of committedByKey.values()) {
          if (activeClipRects && !tileIntersectsClipRects(entry.tx, entry.ty, activeClipRects, 0)) continue;
          if (stroke.clipMask && previewClipTileCtx && previewClipTileCanvas) {
            previewClipTileCtx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
            previewClipTileCtx.globalCompositeOperation = 'source-over';
            previewClipTileCtx.globalAlpha = 1;
            previewClipTileCtx.drawImage(entry.tile.canvas, 0, 0);
            if (maskTileCtxWithClip(previewClipTileCtx, entry.tx, entry.ty, stroke.clipMask)) {
              ctx.drawImage(previewClipTileCanvas, entry.tx * WET_TILE_SIZE, entry.ty * WET_TILE_SIZE);
            }
          } else {
            ctx.drawImage(entry.tile.canvas, entry.tx * WET_TILE_SIZE, entry.ty * WET_TILE_SIZE);
          }
        }
        ctx.restore();
      }
    }
    if (tailDabs.length > 0 && params.sourceLayerCtx) {
      renderSmudgeTailPreview(ctx, stroke, tailDabs, params.sourceLayerCtx);
    }
    return;
  }

  if (stroke.isWet) {
    const committedByKey = wetPool.getStrokeTileMap(stroke.pointerId);

    let tailByTile: Map<number, { tx: number; ty: number; items: TailDabItem[] }> | null = null;
    if (tailDabs.length > 0 && previewClipTileCtx && previewClipTileCanvas) {
      tailByTile = new Map();
      // Clone per-arm continuity map only when uncommitted tail dabs exist.
      const livePrevCopies = new Map<number, { x: number; y: number }>();
      if (stroke.prevCopies) {
        for (const [k, v] of stroke.prevCopies) livePrevCopies.set(k, { x: v.x, y: v.y });
      }
      const margin = getWetTileDabMarginPx(stroke.tool, stroke.sizePx);
      const maxTx = Math.floor((logicalW - 1) / WET_TILE_SIZE);
      const maxTy = Math.floor((logicalH - 1) / WET_TILE_SIZE);
      for (let i = 0; i < tailDabs.length; i++) {
        const dab = tailDabs[i];
        const dabIdx = stroke.dabIndex + i;
        const rawPrevX = i > 0 ? tailDabs[i - 1].x : stroke.prevX;
        const rawPrevY = i > 0 ? tailDabs[i - 1].y : stroke.prevY;
        const copyCount = expandSymmetryPointInto(
          dab.x,
          dab.y,
          stroke.symmetryCenter.x,
          stroke.symmetryCenter.y,
          stroke.symmetry,
          dab.arcDist,
          previewSymScratch
        );
        for (let ci = 0; ci < copyCount; ci++) {
          const copy = previewSymScratch[ci];
          const copyDab: DabSample = {
            x: copy.x,
            y: copy.y,
            p: dab.p,
            t: dab.t,
            a: resolveSymmetryDabAngle(stroke.tool, dab.t, dab.a, copy),
            arcDist: dab.arcDist,
            velocityPxPerMs: dab.velocityPxPerMs,
          };
          const copySeed =
            copy.copyIndex === 0 ? stroke.seed : (stroke.seed ^ Math.imul(copy.copyIndex, 0x9e3779b9)) >>> 0;
          const prevCopy = livePrevCopies.get(copy.copyIndex);
          const copyPrevX = prevCopy ? prevCopy.x : copy.copyIndex === 0 ? rawPrevX : undefined;
          const copyPrevY = prevCopy ? prevCopy.y : copy.copyIndex === 0 ? rawPrevY : undefined;
          const copyScale = copy.scale ?? 1;
          const copySizePx = copyScale === 1 ? stroke.sizePx : Math.max(2, stroke.sizePx * copyScale);
          const copyMargin = copyScale === 1 ? margin : getWetTileDabMarginPx(stroke.tool, copySizePx);
          const tx0 = Math.max(0, Math.floor((copyDab.x - copyMargin) / WET_TILE_SIZE));
          const ty0 = Math.max(0, Math.floor((copyDab.y - copyMargin) / WET_TILE_SIZE));
          const tx1 = Math.min(maxTx, Math.floor((copyDab.x + copyMargin) / WET_TILE_SIZE));
          const ty1 = Math.min(maxTy, Math.floor((copyDab.y + copyMargin) / WET_TILE_SIZE));
          for (let ty = ty0; ty <= ty1; ty++) {
            for (let tx = tx0; tx <= tx1; tx++) {
              const key = packTileKey(tx, ty);
              let bucket = tailByTile.get(key);
              if (!bucket) {
                bucket = { tx, ty, items: [] };
                tailByTile.set(key, bucket);
              }
              bucket.items.push({
                dab: copyDab,
                seed: copySeed,
                dabIndex: dabIdx,
                sizePx: copySizePx,
                prevX: copyPrevX,
                prevY: copyPrevY,
              });
            }
          }
          const existingPrev = livePrevCopies.get(copy.copyIndex);
          if (existingPrev) {
            existingPrev.x = copy.x;
            existingPrev.y = copy.y;
          } else {
            livePrevCopies.set(copy.copyIndex, { x: copy.x, y: copy.y });
          }
        }
      }
    }

    // Fast watercolor path composites transient tail tiles directly with committed neighbors for edge blooms.
    const wetOp = getWetCompositeOp(stroke.tool, stroke.color);
    if (stroke.tool === 'watercolor') {
      const clonedTailTiles = tailByTile && tailByTile.size > 0 ? new Map<number, HTMLCanvasElement>() : null;
      const allEntries: StrokeTileEntry[] = [];
      if (committedByKey) {
        for (const [key, entry] of committedByKey.entries()) {
          if (tailByTile?.has(key)) continue;
          if (activeClipRects && !tileIntersectsClipRects(entry.tx, entry.ty, activeClipRects, 4)) continue;
          allEntries.push(entry);
        }
      }
      if (tailByTile && clonedTailTiles) {
        let pooledIdx = 0;
        for (const [key, bucket] of tailByTile.entries()) {
          if (activeClipRects && !tileIntersectsClipRects(bucket.tx, bucket.ty, activeClipRects, 4)) continue;
          const slot = acquireWatercolorTailTile(pooledIdx++);
          if (!slot) continue;
          const committed = committedByKey?.get(key);
          if (committed) slot.ctx.drawImage(committed.tile.canvas, 0, 0);
          const originX = bucket.tx * WET_TILE_SIZE;
          const originY = bucket.ty * WET_TILE_SIZE;
          stampTailBucketDabs(slot.ctx, stroke, bucket.items, originX, originY);
          clonedTailTiles.set(key, slot.canvas);
          allEntries.push({
            tx: bucket.tx,
            ty: bucket.ty,
            tile: { canvas: slot.canvas, ctx: slot.ctx },
            version: -2,
          });
        }
      }
      compositeWatercolorTiles({
        tiles: allEntries,
        getNeighborCanvas: (tx, ty) => {
          const k = packTileKey(tx, ty);
          return clonedTailTiles?.get(k) ?? committedByKey?.get(k)?.tile.canvas ?? null;
        },
        targetCtx: ctx,
        compositeOp: wetOp,
        opacity: stroke.opacity,
        softEdge: stroke.brushEdge === 'soft',
        clipMask: stroke.clipMask,
        strokeCacheId: stroke.pointerId >= 0 ? stroke.pointerId : undefined,
        isTransientTile: clonedTailTiles ? (tx, ty) => clonedTailTiles.has(packTileKey(tx, ty)) : undefined,
        getNeighborVersion: (tx, ty) => {
          const k = packTileKey(tx, ty);
          if (clonedTailTiles?.has(k)) return -2;
          return committedByKey?.get(k)?.version ?? -1;
        },
      });
      return;
    }

    const passes =
      stroke.tool === 'marker'
        ? getMarkerGlazePasses(stroke.color, stroke.opacity)
        : [{ op: wetOp, alpha: getWetCommitAlpha(stroke.tool, stroke.opacity) }];
    const patAlpha = passes[0]?.alpha ?? stroke.opacity;
    const drawWithPasses = (srcCanvas: HTMLCanvasElement, dx: number, dy: number) => {
      if (stroke.tool === 'pattern_brush') {
        compositePatternWetTile({
          tileCanvas: srcCanvas,
          tx: Math.round(dx / WET_TILE_SIZE),
          ty: Math.round(dy / WET_TILE_SIZE),
          targetCtx: ctx,
          patternTile: stroke.patternTile,
          color: stroke.color,
          alpha: patAlpha,
        });
        return;
      }
      for (const pass of passes) {
        ctx.globalCompositeOperation = pass.op;
        ctx.globalAlpha = pass.alpha;
        ctx.drawImage(srcCanvas, dx, dy);
      }
    };

    ctx.save();

    // Unmasked wet tools: reuse single preview tile when 1 pass, or chunk <= 24 tiles for 2-pass marker.
    if (!stroke.clipMask && stroke.tool !== 'pattern_brush') {
      if (passes.length === 1) {
        const pass = passes[0];
        ctx.globalCompositeOperation = pass.op;
        ctx.globalAlpha = pass.alpha;
        if (committedByKey) {
          for (const [key, entry] of committedByKey.entries()) {
            if (tailByTile?.has(key)) continue;
            if (activeClipRects && !tileIntersectsClipRects(entry.tx, entry.ty, activeClipRects, 0)) continue;
            ctx.drawImage(entry.tile.canvas, entry.tx * WET_TILE_SIZE, entry.ty * WET_TILE_SIZE);
          }
        }
        if (tailByTile && previewClipTileCtx && previewClipTileCanvas) {
          for (const [key, bucket] of tailByTile.entries()) {
            if (activeClipRects && !tileIntersectsClipRects(bucket.tx, bucket.ty, activeClipRects, 0))
              continue;
            previewClipTileCtx.setTransform(1, 0, 0, 1, 0, 0);
            previewClipTileCtx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
            previewClipTileCtx.globalCompositeOperation = 'source-over';
            previewClipTileCtx.globalAlpha = 1;
            const committed = committedByKey?.get(key);
            if (committed) previewClipTileCtx.drawImage(committed.tile.canvas, 0, 0);
            const originX = bucket.tx * WET_TILE_SIZE;
            const originY = bucket.ty * WET_TILE_SIZE;
            stampTailBucketDabs(previewClipTileCtx, stroke, bucket.items, originX, originY);
            ctx.drawImage(previewClipTileCanvas, originX, originY);
          }
        }
        ctx.restore();
        return;
      }

      const committedVisible: Array<{ canvas: HTMLCanvasElement; x: number; y: number }> = [];
      if (committedByKey) {
        for (const [key, entry] of committedByKey.entries()) {
          if (tailByTile?.has(key)) continue;
          if (activeClipRects && !tileIntersectsClipRects(entry.tx, entry.ty, activeClipRects, 0)) continue;
          committedVisible.push({
            canvas: entry.tile.canvas,
            x: entry.tx * WET_TILE_SIZE,
            y: entry.ty * WET_TILE_SIZE,
          });
        }
      }
      if (committedVisible.length > 0) {
        for (let pi = 0; pi < passes.length; pi++) {
          const pass = passes[pi];
          ctx.globalCompositeOperation = pass.op;
          ctx.globalAlpha = pass.alpha;
          for (let ei = 0; ei < committedVisible.length; ei++) {
            const item = committedVisible[ei];
            ctx.drawImage(item.canvas, item.x, item.y);
          }
        }
      }

      if (tailByTile && tailByTile.size > 0) {
        const tailChunk: Array<{ canvas: HTMLCanvasElement; x: number; y: number }> = [];
        const flushTailChunk = () => {
          if (tailChunk.length === 0) return;
          for (let pi = 0; pi < passes.length; pi++) {
            const pass = passes[pi];
            ctx.globalCompositeOperation = pass.op;
            ctx.globalAlpha = pass.alpha;
            for (let ei = 0; ei < tailChunk.length; ei++) {
              const item = tailChunk[ei];
              ctx.drawImage(item.canvas, item.x, item.y);
            }
          }
          tailChunk.length = 0;
        };
        for (const [key, bucket] of tailByTile.entries()) {
          if (activeClipRects && !tileIntersectsClipRects(bucket.tx, bucket.ty, activeClipRects, 0)) continue;
          const slot = acquireWatercolorTailTile(tailChunk.length);
          if (!slot) continue;
          const committed = committedByKey?.get(key);
          if (committed) slot.ctx.drawImage(committed.tile.canvas, 0, 0);
          const originX = bucket.tx * WET_TILE_SIZE;
          const originY = bucket.ty * WET_TILE_SIZE;
          stampTailBucketDabs(slot.ctx, stroke, bucket.items, originX, originY);
          tailChunk.push({ canvas: slot.canvas, x: originX, y: originY });
          if (tailChunk.length >= IDLE_TAIL_TILE_POOL_CAP) flushTailChunk();
        }
        flushTailChunk();
        trimWatercolorTailTilePool(IDLE_TAIL_TILE_POOL_CAP);
      }
      ctx.restore();
      return;
    }

    if (committedByKey) {
      for (const [key, entry] of committedByKey.entries()) {
        if (tailByTile?.has(key)) continue;
        if (activeClipRects && !tileIntersectsClipRects(entry.tx, entry.ty, activeClipRects, 0)) continue;
        if (stroke.clipMask && previewClipTileCtx && previewClipTileCanvas) {
          previewClipTileCtx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
          previewClipTileCtx.globalCompositeOperation = 'source-over';
          previewClipTileCtx.globalAlpha = 1;
          previewClipTileCtx.drawImage(entry.tile.canvas, 0, 0);
          if (maskTileCtxWithClip(previewClipTileCtx, entry.tx, entry.ty, stroke.clipMask)) {
            drawWithPasses(previewClipTileCanvas, entry.tx * WET_TILE_SIZE, entry.ty * WET_TILE_SIZE);
          }
        } else {
          drawWithPasses(entry.tile.canvas, entry.tx * WET_TILE_SIZE, entry.ty * WET_TILE_SIZE);
        }
      }
    }

    if (tailByTile && previewClipTileCtx && previewClipTileCanvas) {
      for (const [key, bucket] of tailByTile.entries()) {
        if (activeClipRects && !tileIntersectsClipRects(bucket.tx, bucket.ty, activeClipRects, 0)) continue;
        previewClipTileCtx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
        previewClipTileCtx.globalCompositeOperation = 'source-over';
        previewClipTileCtx.globalAlpha = 1;
        const committed = committedByKey?.get(key);
        if (committed) {
          previewClipTileCtx.drawImage(committed.tile.canvas, 0, 0);
        }
        const originX = bucket.tx * WET_TILE_SIZE;
        const originY = bucket.ty * WET_TILE_SIZE;
        stampTailBucketDabs(previewClipTileCtx, stroke, bucket.items, originX, originY);
        if (
          !stroke.clipMask ||
          maskTileCtxWithClip(previewClipTileCtx, bucket.tx, bucket.ty, stroke.clipMask)
        ) {
          drawWithPasses(previewClipTileCanvas, originX, originY);
        }
      }
    }

    ctx.restore();
    return;
  }

  if (tailDabs.length > 0) {
    ctx.save();
    ctx.globalCompositeOperation = getWetCompositeOp(stroke.tool, stroke.color);
    ctx.globalAlpha = 1;
    // Clone dry arm positions so fast move tails never overwrite committed anchor points.
    const dryPrevCopies = new Map<number, { x: number; y: number }>();
    if (stroke.prevCopies) {
      for (const [k, v] of stroke.prevCopies) dryPrevCopies.set(k, { x: v.x, y: v.y });
    }
    previewRenderParamsScratch.tool = stroke.tool;
    previewRenderParamsScratch.subMode = stroke.subMode;
    previewRenderParamsScratch.color = stroke.color;
    previewRenderParamsScratch.sizePx = stroke.sizePx;
    previewRenderParamsScratch.opacity = stroke.opacity;
    previewRenderParamsScratch.brushEdge = stroke.brushEdge;
    previewRenderParamsScratch.slotIndex = stroke.slotIndex;
    previewRenderParamsScratch.patternTile = stroke.patternTile;
    previewRenderParamsScratch.eraseAsMask = undefined;
    previewRenderParamsScratch.sourceLayerCtx = undefined;
    previewRenderParamsScratch.clipMask = undefined;
    previewRenderParamsScratch.wetTileLookup = undefined;
    previewRenderParamsScratch.maskOutputToClip = undefined;
    previewRenderParamsScratch.useSmudgePreviewSlot = undefined;
    previewRenderParamsScratch.smudgeRunId = undefined;

    for (let i = 0; i < tailDabs.length; i++) {
      const dab = tailDabs[i];
      const dabIdx = stroke.dabIndex + i;
      const rawPrevX = i > 0 ? tailDabs[i - 1].x : stroke.prevX;
      const rawPrevY = i > 0 ? tailDabs[i - 1].y : stroke.prevY;
      previewDabScratch.p = dab.p;
      previewDabScratch.t = dab.t;
      previewDabScratch.arcDist = dab.arcDist;
      previewDabScratch.velocityPxPerMs = dab.velocityPxPerMs;
      previewRenderParamsScratch.dabIndex = dabIdx;
      const copyCount = expandSymmetryPointInto(
        dab.x,
        dab.y,
        stroke.symmetryCenter.x,
        stroke.symmetryCenter.y,
        stroke.symmetry,
        dab.arcDist,
        previewSymScratch
      );
      for (let ci = 0; ci < copyCount; ci++) {
        const copy = previewSymScratch[ci];
        previewDabScratch.x = copy.x;
        previewDabScratch.y = copy.y;
        previewDabScratch.a = resolveSymmetryDabAngle(stroke.tool, dab.t, dab.a, copy);
        const copySeed =
          copy.copyIndex === 0 ? stroke.seed : (stroke.seed ^ Math.imul(copy.copyIndex, 0x9e3779b9)) >>> 0;
        const prevCopy = dryPrevCopies.get(copy.copyIndex);
        previewRenderParamsScratch.strokeSeed = copySeed;
        previewRenderParamsScratch.prevX = prevCopy
          ? prevCopy.x
          : copy.copyIndex === 0
            ? rawPrevX
            : undefined;
        previewRenderParamsScratch.prevY = prevCopy
          ? prevCopy.y
          : copy.copyIndex === 0
            ? rawPrevY
            : undefined;
        renderBrushDab(ctx, previewDabScratch, previewRenderParamsScratch);
        const existingPrev = dryPrevCopies.get(copy.copyIndex);
        if (existingPrev) {
          existingPrev.x = copy.x;
          existingPrev.y = copy.y;
        } else {
          dryPrevCopies.set(copy.copyIndex, { x: copy.x, y: copy.y });
        }
      }
    }
    clearPreviewParamsRefs();
    ctx.restore();
  }
}
