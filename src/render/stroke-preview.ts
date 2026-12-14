import {
  getDabStepPx,
  getMarkerGlazePasses,
  getWetCommitAlpha,
  getWetCompositeOp,
  getWetDabOpacity,
  getWetTileDabMarginPx,
} from '../core/brush-math';
import { ARTBOARD_LANDSCAPE, WET_TILE_SIZE } from '../core/constants';
import { expandSymmetryPointInto, type SymmetryCopy } from '../core/fold-math';
import { sampleSegmentDabs } from '../core/spline';
import { renderBrushDab } from './brush-renderer';
import { compositePatternWetTile } from './pattern-wet-compositor';
import type { ActiveStrokeState, DabSample } from './stroke-executor';
import { acquireWatercolorTailTile, compositeWatercolorTiles } from './watercolor-compositor';
import { maskTileCtxWithClip, packTileKey, type StrokeTileEntry, type WetTilePool } from './wet-tile-pool';

const previewSymScratch: SymmetryCopy[] = [];

interface TailDabItem {
  dab: DabSample;
  seed: number;
  dabIndex: number;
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
  const eraseAsMask = stroke.tool === 'eraser';
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    renderBrushDab(
      targetCtx,
      item.dab,
      {
        tool: stroke.tool,
        subMode: stroke.subMode,
        color: stroke.color,
        sizePx: stroke.sizePx,
        opacity: getWetDabOpacity(stroke.tool, stroke.opacity),
        brushEdge: stroke.brushEdge,
        slotIndex: stroke.slotIndex,
        strokeSeed: item.seed,
        dabIndex: item.dabIndex,
        prevX: item.prevX,
        prevY: item.prevY,
        patternTile: stroke.patternTile,
        eraseAsMask,
      },
      originX,
      originY
    );
  }
}

function collectPendingTailDabs(stroke: ActiveStrokeState): DabSample[] {
  const pts = stroke.points;
  if (pts.length < 2 || stroke.committedSegIdx >= pts.length - 1 || stroke.tool === 'smudge') {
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
  logicalWidth?: number;
  logicalHeight?: number;
  clipBounds?: { minX: number; minY: number; maxX: number; maxY: number } | null;
  clipRects?: readonly { minX: number; minY: number; maxX: number; maxY: number }[] | null;
}): void {
  const { ctx, stroke, wetPool, previewClipTileCtx, previewClipTileCanvas, clipBounds, clipRects } = params;
  const logicalW = params.logicalWidth ?? ARTBOARD_LANDSCAPE.width;
  const logicalH = params.logicalHeight ?? ARTBOARD_LANDSCAPE.height;
  const tailDabs = collectPendingTailDabs(stroke);
  const activeClipRects = clipRects && clipRects.length > 0 ? clipRects : clipBounds ? [clipBounds] : null;

  if (stroke.isWet) {
    const committedByKey = wetPool.getStrokeTileMap(stroke.pointerId);

    const tailByTile = new Map<
      number,
      {
        tx: number;
        ty: number;
        items: Array<{
          dab: DabSample;
          seed: number;
          dabIndex: number;
          prevX?: number;
          prevY?: number;
        }>;
      }
    >();
    // Clone per-arm continuity map so live tail preview never mutates committed segment coordinates.
    const livePrevCopies = new Map<number, { x: number; y: number }>();
    if (stroke.prevCopies) {
      for (const [k, v] of stroke.prevCopies) livePrevCopies.set(k, { x: v.x, y: v.y });
    }
    if (tailDabs.length > 0 && previewClipTileCtx && previewClipTileCanvas) {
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
          const copyDab: DabSample = { ...dab, x: copy.x, y: copy.y, a: dab.a + copy.angleDeltaRad };
          const copySeed =
            copy.copyIndex === 0 ? stroke.seed : (stroke.seed ^ Math.imul(copy.copyIndex, 0x9e3779b9)) >>> 0;
          const prevCopy = livePrevCopies.get(copy.copyIndex);
          const copyPrevX = prevCopy ? prevCopy.x : copy.copyIndex === 0 ? rawPrevX : undefined;
          const copyPrevY = prevCopy ? prevCopy.y : copy.copyIndex === 0 ? rawPrevY : undefined;
          const tx0 = Math.max(0, Math.floor((copyDab.x - margin) / WET_TILE_SIZE));
          const ty0 = Math.max(0, Math.floor((copyDab.y - margin) / WET_TILE_SIZE));
          const tx1 = Math.min(maxTx, Math.floor((copyDab.x + margin) / WET_TILE_SIZE));
          const ty1 = Math.min(maxTy, Math.floor((copyDab.y + margin) / WET_TILE_SIZE));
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
    if (stroke.tool === 'watercolor' && stroke.symmetry === 'none') {
      const clonedTailTiles = new Map<number, HTMLCanvasElement>();
      const allEntries: StrokeTileEntry[] = [];
      if (committedByKey) {
        for (const [key, entry] of committedByKey.entries()) {
          if (tailByTile.has(key)) continue;
          if (activeClipRects && !tileIntersectsClipRects(entry.tx, entry.ty, activeClipRects, 4)) continue;
          allEntries.push(entry);
        }
      }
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
      compositeWatercolorTiles({
        tiles: allEntries,
        getNeighborCanvas: (tx, ty) => {
          const k = packTileKey(tx, ty);
          return clonedTailTiles.get(k) ?? committedByKey?.get(k)?.tile.canvas ?? null;
        },
        targetCtx: ctx,
        compositeOp: wetOp,
        opacity: stroke.opacity,
        softEdge: stroke.brushEdge === 'soft',
        clipMask: stroke.clipMask,
        strokeCacheId: stroke.pointerId,
        isTransientTile: (tx, ty) => clonedTailTiles.has(packTileKey(tx, ty)),
        getNeighborVersion: (tx, ty) => {
          const k = packTileKey(tx, ty);
          if (clonedTailTiles.has(k)) return -2;
          return committedByKey?.get(k)?.version ?? -1;
        },
      });
      return;
    }

    const passes =
      stroke.tool === 'watercolor'
        ? (() => {
            const useHybrid = wetOp === 'multiply';
            const topScale = stroke.brushEdge === 'soft' ? (useHybrid ? 0.36 : 0.48) : useHybrid ? 0.3 : 0.42;
            const washTopAlpha = Math.max(0.06, Math.min(0.95, topScale * stroke.opacity));
            if (useHybrid) {
              return [
                {
                  op: 'multiply' as GlobalCompositeOperation,
                  alpha: Math.max(0.04, Math.min(0.95, 0.18 * stroke.opacity)),
                },
                { op: 'source-over' as GlobalCompositeOperation, alpha: washTopAlpha },
              ];
            }
            return [{ op: wetOp, alpha: washTopAlpha }];
          })()
        : stroke.tool === 'marker'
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

    // Unmasked wet tools can batch all tiles per pass (100% pass alpha parity with pointerup commit).
    if (!stroke.clipMask && stroke.tool !== 'pattern_brush') {
      const allVisible: Array<{ canvas: HTMLCanvasElement; x: number; y: number }> = [];
      if (committedByKey) {
        for (const [key, entry] of committedByKey.entries()) {
          if (tailByTile.has(key)) continue;
          if (activeClipRects && !tileIntersectsClipRects(entry.tx, entry.ty, activeClipRects, 0)) continue;
          allVisible.push({
            canvas: entry.tile.canvas,
            x: entry.tx * WET_TILE_SIZE,
            y: entry.ty * WET_TILE_SIZE,
          });
        }
      }
      let pooledIdx = 0;
      for (const [key, bucket] of tailByTile.entries()) {
        if (activeClipRects && !tileIntersectsClipRects(bucket.tx, bucket.ty, activeClipRects, 0)) continue;
        const slot = acquireWatercolorTailTile(pooledIdx++);
        if (!slot) continue;
        const committed = committedByKey?.get(key);
        if (committed) {
          slot.ctx.drawImage(committed.tile.canvas, 0, 0);
        }
        const originX = bucket.tx * WET_TILE_SIZE;
        const originY = bucket.ty * WET_TILE_SIZE;
        stampTailBucketDabs(slot.ctx, stroke, bucket.items, originX, originY);
        allVisible.push({ canvas: slot.canvas, x: originX, y: originY });
      }
      for (let pi = 0; pi < passes.length; pi++) {
        const pass = passes[pi];
        ctx.globalCompositeOperation = pass.op;
        ctx.globalAlpha = pass.alpha;
        for (let ei = 0; ei < allVisible.length; ei++) {
          const item = allVisible[ei];
          ctx.drawImage(item.canvas, item.x, item.y);
        }
      }
      ctx.restore();
      return;
    }

    if (committedByKey) {
      for (const [key, entry] of committedByKey.entries()) {
        if (tailByTile.has(key)) continue;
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

    if (previewClipTileCtx && previewClipTileCanvas) {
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
        const copyDab: DabSample = { ...dab, x: copy.x, y: copy.y, a: dab.a + copy.angleDeltaRad };
        const copySeed =
          copy.copyIndex === 0 ? stroke.seed : (stroke.seed ^ Math.imul(copy.copyIndex, 0x9e3779b9)) >>> 0;
        const prevCopy = dryPrevCopies.get(copy.copyIndex);
        renderBrushDab(ctx, copyDab, {
          tool: stroke.tool,
          subMode: stroke.subMode,
          color: stroke.color,
          sizePx: stroke.sizePx,
          opacity: stroke.opacity,
          brushEdge: stroke.brushEdge,
          slotIndex: stroke.slotIndex,
          strokeSeed: copySeed,
          dabIndex: dabIdx,
          prevX: prevCopy ? prevCopy.x : copy.copyIndex === 0 ? rawPrevX : undefined,
          prevY: prevCopy ? prevCopy.y : copy.copyIndex === 0 ? rawPrevY : undefined,
          patternTile: stroke.patternTile,
        });
        const existingPrev = dryPrevCopies.get(copy.copyIndex);
        if (existingPrev) {
          existingPrev.x = copy.x;
          existingPrev.y = copy.y;
        } else {
          dryPrevCopies.set(copy.copyIndex, { x: copy.x, y: copy.y });
        }
      }
    }
    ctx.restore();
  }
}
