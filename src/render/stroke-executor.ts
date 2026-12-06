import { BRUSH_SPECS, getDabStepPx } from '../core/brush-math';
import { WET_TILE_SIZE } from '../core/constants';
import { expandSymmetryPoint } from '../core/fold-math';
import { sampleSplineDabs } from '../core/spline';
import type { BrushToolId, QuantizedPoint, RainbowSubMode, StrokeCommand, SymmetryMode } from '../core/types';
import { renderBrushDab } from './brush-renderer';
import type { CanvasSurfaceRegistry } from './canvas-surface-registry';
import type { ColoringLayerController } from './coloring-layer-controller';
import type { WetTilePool } from './wet-tile-pool';

export interface ActiveStrokeState {
  pointerId: number;
  slotIndex: number;
  layerIndex: number;
  tool: BrushToolId;
  subMode: RainbowSubMode;
  color: string;
  sizePx: number;
  opacity: number;
  seed: number;
  symmetry: SymmetryMode;
  symmetryCenter: { x: number; y: number };
  points: QuantizedPoint[];
  committedSegIdx: number;
  carry: number;
  arcDist: number;
  dabIndex: number;
  isWet: boolean;
  lockedRegionId: number;
  clipMask: HTMLCanvasElement | null;
}

export interface DabSample {
  x: number;
  y: number;
  p: number;
  t: number;
  a: number;
  arcDist: number;
  velocityPxPerMs: number;
}

export function getWetCompositeOp(tool: BrushToolId): GlobalCompositeOperation {
  if (tool === 'eraser') return 'destination-out';
  if (tool === 'marker' || tool === 'watercolor') return 'multiply';
  return 'source-over';
}

export function stampStrokeDab(params: {
  layerCtx: CanvasRenderingContext2D;
  wetPool: WetTilePool;
  poolStrokeId: number;
  tool: BrushToolId;
  subMode: RainbowSubMode;
  color: string;
  sizePx: number;
  opacity: number;
  slotIndex: number;
  seed: number;
  dabIndex: number;
  dab: DabSample;
  isWet: boolean;
  hasClipMask: boolean;
  logicalWidth: number;
  logicalHeight: number;
  symmetry?: SymmetryMode;
  symmetryCenter?: { x: number; y: number };
}): void {
  const effectiveTool = params.tool === 'eraser' && params.hasClipMask ? 'crayon' : params.tool;
  const sym = params.symmetry ?? 'none';
  const cx = params.symmetryCenter?.x ?? params.logicalWidth * 0.5;
  const cy = params.symmetryCenter?.y ?? params.logicalHeight * 0.5;
  const copies = expandSymmetryPoint(params.dab.x, params.dab.y, cx, cy, sym, params.dab.arcDist);

  for (const copy of copies) {
    const copyDab: DabSample = {
      ...params.dab,
      x: copy.x,
      y: copy.y,
      a: params.dab.a + copy.angleDeltaRad,
    };
    const copySeed =
      copy.copyIndex === 0 ? params.seed : (params.seed ^ Math.imul(copy.copyIndex, 0x9e3779b9)) >>> 0;

    if (params.isWet) {
      const margin = params.sizePx * 1.5;
      const entries = params.wetPool.touchBounds(
        params.poolStrokeId,
        copyDab.x - margin,
        copyDab.y - margin,
        copyDab.x + margin,
        copyDab.y + margin,
        params.logicalWidth,
        params.logicalHeight
      );
      for (const entry of entries) {
        renderBrushDab(
          entry.tile.ctx,
          copyDab,
          {
            tool: effectiveTool,
            subMode: params.subMode,
            color: params.color,
            sizePx: params.sizePx,
            opacity: params.opacity,
            slotIndex: params.slotIndex,
            strokeSeed: copySeed,
            dabIndex: params.dabIndex,
          },
          entry.tx * WET_TILE_SIZE,
          entry.ty * WET_TILE_SIZE
        );
      }
    } else {
      renderBrushDab(params.layerCtx, copyDab, {
        tool: params.tool,
        subMode: params.subMode,
        color: params.color,
        sizePx: params.sizePx,
        opacity: params.opacity,
        slotIndex: params.slotIndex,
        strokeSeed: copySeed,
        dabIndex: params.dabIndex,
      });
    }
  }
}

export function replayStrokeCommand(params: {
  cmd: StrokeCommand;
  targetCtx: CanvasRenderingContext2D;
  wetPool: WetTilePool;
  registry: CanvasSurfaceRegistry;
  coloring: ColoringLayerController;
  logicalWidth: number;
  logicalHeight: number;
}): void {
  const { cmd, targetCtx, wetPool, registry, coloring, logicalWidth, logicalHeight } = params;
  const spec = BRUSH_SPECS[cmd.tool];
  const step = getDabStepPx(cmd.tool, cmd.size);
  const dabs = sampleSplineDabs(cmd.points, step);
  const clipMask = cmd.lockedRegionId
    ? coloring.getOrBuildRegionClipMask(cmd.lockedRegionId, registry)
    : null;
  const useWet = spec.isWetComposite || clipMask !== null;
  const tempId = -1000 - cmd.id;

  if (useWet) {
    wetPool.beginStroke(tempId);
  }
  for (let i = 0; i < dabs.length; i++) {
    stampStrokeDab({
      layerCtx: targetCtx,
      wetPool,
      poolStrokeId: tempId,
      tool: cmd.tool,
      subMode: cmd.subMode ?? 'rainbow',
      color: cmd.color,
      sizePx: cmd.size,
      opacity: cmd.opacity,
      slotIndex: cmd.slotIndex,
      seed: cmd.seed,
      dabIndex: i,
      dab: dabs[i],
      isWet: useWet,
      hasClipMask: clipMask !== null,
      logicalWidth,
      logicalHeight,
      symmetry: cmd.symmetry,
      symmetryCenter: cmd.symmetryCenter,
    });
  }
  if (useWet) {
    wetPool.commitStroke(
      tempId,
      targetCtx,
      getWetCompositeOp(cmd.tool),
      spec.defaultAlpha * cmd.opacity,
      clipMask
    );
  }
}

export function renderLiveStrokePreview(params: {
  ctx: CanvasRenderingContext2D;
  stroke: ActiveStrokeState;
  wetPool: WetTilePool;
  previewClipTileCtx: CanvasRenderingContext2D | null;
  previewClipTileCanvas: HTMLCanvasElement | null;
}): void {
  const { ctx, stroke, wetPool, previewClipTileCtx, previewClipTileCanvas } = params;
  if (stroke.isWet) {
    const spec = BRUSH_SPECS[stroke.tool];
    ctx.save();
    ctx.globalCompositeOperation = getWetCompositeOp(stroke.tool);
    ctx.globalAlpha = spec.defaultAlpha * stroke.opacity;
    for (const entry of wetPool.getStrokeTiles(stroke.pointerId)) {
      if (stroke.clipMask && previewClipTileCtx && previewClipTileCanvas) {
        previewClipTileCtx.clearRect(0, 0, WET_TILE_SIZE, WET_TILE_SIZE);
        previewClipTileCtx.globalCompositeOperation = 'source-over';
        previewClipTileCtx.drawImage(entry.tile.canvas, 0, 0);
        previewClipTileCtx.globalCompositeOperation = 'destination-in';
        previewClipTileCtx.drawImage(
          stroke.clipMask,
          entry.tx * WET_TILE_SIZE,
          entry.ty * WET_TILE_SIZE,
          WET_TILE_SIZE,
          WET_TILE_SIZE,
          0,
          0,
          WET_TILE_SIZE,
          WET_TILE_SIZE
        );
        ctx.drawImage(previewClipTileCanvas, entry.tx * WET_TILE_SIZE, entry.ty * WET_TILE_SIZE);
      } else {
        ctx.drawImage(entry.tile.canvas, entry.tx * WET_TILE_SIZE, entry.ty * WET_TILE_SIZE);
      }
    }
    ctx.restore();
  }

  if (stroke.committedSegIdx < stroke.points.length - 1 && stroke.tool !== 'eraser' && !stroke.clipMask) {
    const pts = stroke.points;
    const tailStart = pts[stroke.committedSegIdx];
    const tailEnd = pts[pts.length - 1];
    ctx.save();
    ctx.strokeStyle = stroke.color;
    ctx.globalAlpha = 0.55 * stroke.opacity;
    ctx.lineCap = 'round';
    ctx.lineWidth = stroke.sizePx;
    ctx.beginPath();
    ctx.moveTo(tailStart.x, tailStart.y);
    ctx.lineTo(tailEnd.x, tailEnd.y);
    ctx.stroke();
    ctx.restore();
  }
}
