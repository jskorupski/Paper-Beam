import { describe, expect, it } from 'vitest';
import { getDabStepPx, SIZE_PEBBLE_PX } from '../../src/core/brush-math';
import { CommandHistory } from '../../src/core/command-log';
import { sampleSegmentDabs, sampleSplineDabs } from '../../src/core/spline';
import {
  PRECISION_MIN_CHORD_PX,
  quantizePointerSample,
  StrokeInputSession,
  StrokeInputSmoother,
  TOUCH_MIN_CHORD_PX,
} from '../../src/core/stroke-smoother';
import type { QuantizedPoint } from '../../src/core/types';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import { ColoringLayerController } from '../../src/render/coloring-layer-controller';
import {
  type StackCommandOpsHost,
  stackBeginStrokeOp,
  stackExtendStrokeOp,
} from '../../src/render/stack-command-ops';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import { WetTilePool } from '../../src/render/wet-tile-pool';

function maxTurnSpikeRad(points: ReadonlyArray<{ x: number; y: number }>): number {
  let maxTurn = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const ax = points[i].x - points[i - 1].x;
    const ay = points[i].y - points[i - 1].y;
    const bx = points[i + 1].x - points[i].x;
    const by = points[i + 1].y - points[i].y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < 0.01 || lb < 0.01) continue;
    const dot = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)));
    maxTurn = Math.max(maxTurn, Math.acos(dot));
  }
  return maxTurn;
}

describe('StrokeInputSmoother & Cross-Frame Chord Gating', () => {
  it('suppresses exact duplicates and sub-threshold micro-chords cleanly per pointer type', () => {
    const touch = new StrokeInputSmoother('touch', 100, 100, 0);
    expect(touch.push(100, 100, 16)).toBeNull();
    expect(touch.push(101.2, 101.0, 32)).toBeNull();
    const acceptedTouch = touch.push(118, 100, 48);
    expect(acceptedTouch).not.toBeNull();
    expect(
      Math.hypot((acceptedTouch?.x ?? 100) - 100, (acceptedTouch?.y ?? 100) - 100)
    ).toBeGreaterThanOrEqual(TOUCH_MIN_CHORD_PX);

    const pen = new StrokeInputSmoother('pen', 200, 200, 0);
    expect(pen.push(200, 200, 8)).toBeNull();
    expect(pen.push(200.4, 200.4, 16)).toBeNull();
    const penMoved = pen.push(200 + PRECISION_MIN_CHORD_PX + 0.1, 200, 24);
    expect(penMoved).toEqual({ x: 200 + PRECISION_MIN_CHORD_PX + 0.1, y: 200 });
  });

  it('passes stylus and mouse moves verbatim without filter lag', () => {
    for (const kind of ['pen', 'mouse'] as const) {
      const smoother = new StrokeInputSmoother(kind, 50, 80, 0);
      const raw = [
        { x: 64.5, y: 92.25, ms: 8 },
        { x: 91.75, y: 118.5, ms: 16 },
        { x: 132.0, y: 109.75, ms: 24 },
      ];
      for (const s of raw) {
        expect(smoother.push(s.x, s.y, s.ms)).toEqual({ x: s.x, y: s.y });
      }
      expect(smoother.finish(148.25, 121.0, 32)).toEqual({ x: 148.25, y: 121.0 });
    }
  });

  it('preserves 2D rotational invariance on fast circular touch arcs', () => {
    const cx = 600;
    const cy = 800;
    const r = 180;
    const smoother = new StrokeInputSmoother('touch', cx + r, cy, 0);
    const pts: Array<{ x: number; y: number }> = [{ x: cx + r, y: cy }];
    for (let k = 1; k <= 36; k++) {
      const ang = (k / 36) * Math.PI * 2;
      const out = smoother.push(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r, k * 16.67);
      if (out) pts.push(out);
    }
    const minX = Math.min(...pts.map((p) => p.x));
    const maxX = Math.max(...pts.map((p) => p.x));
    const minY = Math.min(...pts.map((p) => p.y));
    const maxY = Math.max(...pts.map((p) => p.y));
    const widthSpan = maxX - minX;
    const heightSpan = maxY - minY;
    // Isotropic 2D velocity cutoff keeps horizontal & vertical spans within 3% on a full circle
    expect(Math.abs(widthSpan - heightSpan) / Math.max(widthSpan, heightSpan)).toBeLessThan(0.03);
  });

  it('reduces angular corner spikes on simulated 60Hz iPad-mini S=9px finger curves while keeping REPLAY-DET-01 bit-identity', () => {
    // Simulate iPad mini CSS pixel snapping + ~0.45 CSS px digitizer jitter scaled 1.8x to logical artboard
    const scale = 1.8;
    const rawCssPts: Array<{ x: number; y: number; ms: number }> = [];
    for (let f = 0; f <= 48; f++) {
      const u = f / 48;
      const trueCssX = 120 + u * 280;
      const trueCssY = 240 + Math.sin(u * Math.PI * 1.5) * 95;
      const jitterX = Math.sin(f * 2.7) * 0.45;
      const jitterY = Math.cos(f * 3.1) * 0.45;
      rawCssPts.push({
        x: Math.round(trueCssX + jitterX),
        y: Math.round(trueCssY + jitterY),
        ms: f * 16.67,
      });
    }

    const rawLogical: QuantizedPoint[] = rawCssPts.map((p) =>
      quantizePointerSample(p.x * scale, p.y * scale, 0.5, 0, 0, p.ms)
    );
    const smoother = new StrokeInputSmoother('touch', rawCssPts[0].x * scale, rawCssPts[0].y * scale, 0);
    const smoothedLogical: QuantizedPoint[] = [rawLogical[0]];
    for (let i = 1; i < rawCssPts.length; i++) {
      const pt = smoother.push(rawCssPts[i].x * scale, rawCssPts[i].y * scale, rawCssPts[i].ms);
      if (pt) smoothedLogical.push(quantizePointerSample(pt.x, pt.y, 0.5, 0, 0, rawCssPts[i].ms));
    }
    const tail = smoother.finish(
      rawCssPts[rawCssPts.length - 1].x * scale,
      rawCssPts[rawCssPts.length - 1].y * scale,
      rawCssPts[rawCssPts.length - 1].ms
    );
    if (tail) {
      smoothedLogical.push(
        quantizePointerSample(tail.x, tail.y, 0.5, 0, 0, rawCssPts[rawCssPts.length - 1].ms)
      );
    }

    const step = getDabStepPx('crayon', SIZE_PEBBLE_PX.s);
    const rawDabs = sampleSplineDabs(rawLogical, step);
    const smoothDabs = sampleSplineDabs(smoothedLogical, step);

    expect(maxTurnSpikeRad(smoothedLogical)).toBeLessThan(maxTurnSpikeRad(rawLogical) * 0.72);
    // Smoothed dabs stay closer to the underlying noiseless curve than raw jagged 60Hz samples
    const meanDistToTrueCurve = (dabs: ReadonlyArray<{ x: number; y: number }>) => {
      let sum = 0;
      for (const d of dabs) {
        const u = Math.max(0, Math.min(1, (d.x / scale - 120) / 280));
        const trueX = (120 + u * 280) * scale;
        const trueY = (240 + Math.sin(u * Math.PI * 1.5) * 95) * scale;
        sum += Math.hypot(d.x - trueX, d.y - trueY);
      }
      return sum / Math.max(1, dabs.length);
    };
    expect(meanDistToTrueCurve(smoothDabs)).toBeLessThan(2.5);
    expect(meanDistToTrueCurve(smoothDabs)).toBeLessThanOrEqual(meanDistToTrueCurve(rawDabs) + 0.5);

    // Incremental vs full replay bit-identity check (`REPLAY-DET-01`)
    const incDabs = [smoothDabs[0]];
    let carry = 0;
    let arc = 0;
    for (let i = 0; i < smoothedLogical.length - 1; i++) {
      const seg = sampleSegmentDabs(
        smoothedLogical[Math.max(0, i - 1)],
        smoothedLogical[i],
        smoothedLogical[i + 1],
        smoothedLogical[Math.min(smoothedLogical.length - 1, i + 2)],
        step,
        carry,
        arc
      );
      incDabs.push(...seg.dabs);
      carry = seg.nextCarry;
      arc = seg.nextArcDist;
    }
    expect(incDabs).toEqual(smoothDabs);
  });

  it('closes fast-lift tail cleanly, suppresses sub-1px lift drift, and keeps finishAtLast idempotent', () => {
    const fast = new StrokeInputSmoother('touch', 100, 100, 0);
    fast.push(145, 100, 16);
    const tail = fast.finish(175, 100, 24);
    expect(tail).not.toBeNull();
    expect(tail?.x ?? 0).toBeGreaterThan(150);
    expect(tail?.x ?? 200).toBeLessThan(175);
    expect(fast.finishAtLast(30)).toBeNull();

    const tiny = new StrokeInputSmoother('touch', 200, 200, 0);
    expect(tiny.finish(200.6, 200.4, 16)).toBeNull();
    expect(tiny.finishAtLast(20)).toBeNull();
  });

  it('tracks per-pointer StrokeInputSession cleanly and drops exact duplicates inside stackExtendStrokeOp', () => {
    const session = new StrokeInputSession();
    const meta = { pressure: 0.5, tiltX: 0, tiltY: 0 };
    const q0 = session.start(9, 'touch', 100, 100, 1000, 1000, meta);
    expect(session.has(9)).toBe(true);
    expect(session.filter(9, 100, 100, 1016, meta)).toBeNull();
    const q1 = session.filter(9, 140, 120, 1032, meta);
    expect(q1).not.toBeNull();

    const registry = new CanvasSurfaceRegistry();
    const fakeCtx = {
      clearRect: () => {},
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      arc: () => {},
      ellipse: () => {},
      translate: () => {},
      rotate: () => {},
      moveTo: () => {},
      lineTo: () => {},
      closePath: () => {},
      fill: () => {},
      drawImage: () => {},
    } as unknown as CanvasRenderingContext2D;
    const host: StackCommandOpsHost = {
      registry,
      wetPool: new WetTilePool(),
      history: new CommandHistory(),
      coloring: new ColoringLayerController(),
      stickers: new StickerLayerManager(),
      customPatternTiles: new Map(),
      layers: [{} as HTMLCanvasElement],
      layerCtxs: [fakeCtx],
      activeStrokes: new Map(),
      ripples: [],
      activeLayerIndex: 0,
      activePatternId: null,
      baseSeed: 1,
      logicalWidth: 1200,
      logicalHeight: 1600,
      symmetryMode: 'none',
      currentTier: 'play',
      executeCommand: () => {},
    };
    stackBeginStrokeOp(host, 9, 0, 'crayon', 'rainbow', '#1A73E8', 9, 1, q0);
    expect(stackExtendStrokeOp(host, 9, [q0])).toBe(false);
    if (q1) {
      expect(stackExtendStrokeOp(host, 9, [q1, q1])).toBe(true);
      expect(host.activeStrokes.get(9)?.points).toHaveLength(2);
    }
    session.delete(9);
    expect(session.has(9)).toBe(false);
  });
});
