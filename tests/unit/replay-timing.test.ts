import { describe, expect, it } from 'vitest';
import {
  buildReplayTimelinePlan,
  computePolylineArcLength,
  detectReplayShapeTrailRun,
  REPLAY_MAX_DURATION_MS,
} from '../../src/core/replay-timing';
import type { BrushToolId, ShapeCommand, StrokeCommand, StudioCommand } from '../../src/core/types';
import { sanitizeStudioCommand } from '../../src/storage/backup-command-sanitize';

function makeStroke(tool: BrushToolId, lengthPx = 600, id = 1, size = 24): StrokeCommand {
  return {
    kind: 'stroke',
    id,
    layerIndex: 0,
    tool,
    color: '#EE3233',
    size,
    opacity: 1,
    symmetry: 'none',
    slotIndex: 0,
    seed: 123,
    points: [
      { x: 100, y: 200, p: 0.6, t: 0, a: 0, dt: 0 },
      { x: 100 + lengthPx / 2, y: 200, p: 0.6, t: 0, a: 0, dt: 16 },
      { x: 100 + lengthPx, y: 200, p: 0.6, t: 0, a: 0, dt: 16 },
    ],
  };
}

function makeShape(overrides: Partial<ShapeCommand> & { id: number; cx: number; cy: number }): ShapeCommand {
  return {
    kind: 'shape',
    layerIndex: 0,
    shapeKind: 'rainbow_arc',
    rx: 34,
    ry: 34,
    rotationRad: 0,
    color: '#EE3233',
    styleMode: 'fill',
    strokeWidth: 5,
    ...overrides,
  };
}

describe('replay-timing', () => {
  it('computes polyline arc length accurately', () => {
    expect(computePolylineArcLength([])).toBe(0);
    expect(computePolylineArcLength([{ x: 10, y: 10 }])).toBe(0);
    expect(
      computePolylineArcLength([
        { x: 0, y: 0 },
        { x: 300, y: 400 },
      ])
    ).toBeCloseTo(500, 4);
  });

  it('paces equal-length strokes identically across brushes regardless of dab spacing', () => {
    const tools: BrushToolId[] = [
      'fineliner',
      'crayon',
      'chalk',
      'spray',
      'watercolor',
      'marker',
      'smudge',
      'pattern_brush',
    ];
    const cmds = tools.map((tool, idx) => makeStroke(tool, 600, idx + 1, tool === 'fineliner' ? 8 : 48));
    const plan = buildReplayTimelinePlan(cmds);
    const baseline = plan.cmdDurationMsAt1x[0];
    expect(baseline).toBeGreaterThan(400);
    expect(baseline).toBeLessThan(520);
    for (const ms of plan.cmdDurationMsAt1x) {
      expect(ms).toBeCloseTo(baseline, 4);
    }
  });

  it('groups explicit trailId Shape Trails and matches brush stroke velocity', () => {
    const trail: ShapeCommand[] = Array.from({ length: 20 }, (_, i) =>
      makeShape({ id: i + 1, cx: 100 + (i * 600) / 19, cy: 240, trailId: 7 })
    );
    const brush = makeStroke('crayon', 600, 99);
    const plan = buildReplayTimelinePlan([...trail, brush]);
    expect(plan.trailGroupCount).toBe(1);
    expect(detectReplayShapeTrailRun(trail, 0)).toBe(20);
    const trailTotal = plan.cmdDurationMsAt1x.slice(0, 20).reduce((a, b) => a + b, 0);
    const brushDuration = plan.cmdDurationMsAt1x[20];
    expect(trailTotal).toBeGreaterThan(400);
    expect(trailTotal).toBeLessThan(650);
    expect(Math.abs(trailTotal - brushDuration) / brushDuration).toBeLessThan(0.25);
  });

  it('auto-groups legacy saved Shape Trails without trailId and rejects distant shapes', () => {
    const legacyTrail: ShapeCommand[] = Array.from({ length: 16 }, (_, i) =>
      makeShape({ id: i + 1, cx: 200, cy: 150 + i * 38 })
    );
    expect(detectReplayShapeTrailRun(legacyTrail, 0)).toBe(16);
    const plan = buildReplayTimelinePlan(legacyTrail);
    expect(plan.trailGroupCount).toBe(1);
    expect(plan.totalDurationMsAt1x).toBeGreaterThan(380);
    expect(plan.totalDurationMsAt1x).toBeLessThan(650);

    const separateStamps: ShapeCommand[] = [
      makeShape({ id: 1, cx: 120, cy: 120, rx: 40, ry: 40 }),
      makeShape({ id: 2, cx: 900, cy: 700, rx: 40, ry: 40 }),
    ];
    expect(detectReplayShapeTrailRun(separateStamps, 0)).toBe(1);
    const sepPlan = buildReplayTimelinePlan(separateStamps);
    expect(sepPlan.trailGroupCount).toBe(0);
    expect(sepPlan.cmdDurationMsAt1x[0]).toBe(260);
    expect(sepPlan.cmdDurationMsAt1x[1]).toBe(260);
  });

  it('does not merge two distinct trailIds even when adjacent spatially', () => {
    const cmds: ShapeCommand[] = [
      makeShape({ id: 1, cx: 100, cy: 100, trailId: 1 }),
      makeShape({ id: 2, cx: 130, cy: 100, trailId: 1 }),
      makeShape({ id: 3, cx: 150, cy: 100, trailId: 2 }),
      makeShape({ id: 4, cx: 180, cy: 100, trailId: 2 }),
    ];
    expect(detectReplayShapeTrailRun(cmds, 0)).toBe(2);
    expect(detectReplayShapeTrailRun(cmds, 2)).toBe(2);
    expect(buildReplayTimelinePlan(cmds).trailGroupCount).toBe(2);
  });

  it('assigns 0ms to remap_artboard and enforces the 18s cap cleanly', () => {
    const commands: StudioCommand[] = [
      {
        kind: 'remap_artboard',
        id: 1,
        width: 1200,
        height: 1600,
        sx: 0,
        sy: 0,
        sw: 1600,
        sh: 1200,
        dx: 0,
        dy: 0,
        drawW: 1200,
        drawH: 900,
        scale: 1,
      },
      ...Array.from({ length: 120 }, (_, i) => makeStroke('crayon', 500, i + 2)),
    ];
    const plan = buildReplayTimelinePlan(commands);
    expect(plan.cmdDurationMsAt1x[0]).toBe(0);
    expect(plan.scaleFactor).toBeLessThan(1);
    expect(plan.totalDurationMsAt1x).toBeLessThanOrEqual(REPLAY_MAX_DURATION_MS + 1);
  });

  it('preserves valid trailId during backup command sanitization', () => {
    const valid = sanitizeStudioCommand(makeShape({ id: 1, cx: 100, cy: 100, trailId: 42 }));
    expect(valid && valid.kind === 'shape' ? valid.trailId : undefined).toBe(42);
    const bad = sanitizeStudioCommand({ ...makeShape({ id: 2, cx: 100, cy: 100 }), trailId: -3 });
    expect(bad).toBeNull();
  });
});
