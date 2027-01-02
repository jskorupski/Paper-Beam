import { describe, expect, it } from 'vitest';
import {
  BRUSH_SPECS,
  computeDabGeometry,
  computeSmudgeTransferAlpha,
  getBrushDabMarginPx,
  getWetTileDabMarginPx,
} from '../../src/core/brush-math';
import { FREEHAND_GAP_CLOSE_ALPHA } from '../../src/core/constants';
import {
  expandSymmetryPoint,
  getSymmetryModesForTier,
  resolveSymmetryDabAngle,
  transformSymmetryAngle,
} from '../../src/core/fold-math';
import { type PatternTileStroke, resolvePatternStrokeSizePx } from '../../src/core/pattern-math';
import { quantizePoint, type SampledDab, sampleSegmentDabs } from '../../src/core/spline';
import { quantizePointerSample, StrokeInputSession } from '../../src/core/stroke-smoother';
import {
  classifyStylusButtonMode,
  createAnchoredPressureCurve,
  evalAnchoredPressureCurve,
  isAllowedPenButton,
  isMidAirBarrelHover,
  lerpAngleShort,
  lerpAxialAngle,
  MARKER_CHISEL_RAD,
  normalizeAngleRad,
  resolveHardwareEraserSizePx,
  resolveMarkerChiselAngle,
  resolveStrokeOrientation,
  type StylusPointerEventLike,
  StylusTelemetryTracker,
  shortAngleDiff,
  shortAxialDiff,
} from '../../src/core/stylus-telemetry';
import type { BrushToolId } from '../../src/core/types';
import { disposeAdvancedBrushCaches } from '../../src/render/advanced-brushes';
import {
  type DabRenderParams,
  disposeReusableDabScratch,
  renderBrushDab,
} from '../../src/render/brush-renderer';
import { disposePaperTextureCaches, getTintedCrayonToothPattern } from '../../src/render/paper-textures';
import { renderCustomPatternTile } from '../../src/render/pattern-renderer';
import { MAX_SMUDGE_RADIUS_PX, renderSmudgeDab, resetSmudgeCache } from '../../src/render/smudge-brush';
import { type ActiveStrokeState, stampDabBatch, stampStrokeDab } from '../../src/render/stroke-dab-stepper';
import { renderLiveStrokePreview } from '../../src/render/stroke-preview';
import { WetTilePool } from '../../src/render/wet-tile-pool';
import { createPixelMockCanvas, noop } from './canvas-test-helpers';

const penEv = (id: number, ov: Partial<StylusPointerEventLike> = {}): StylusPointerEventLike => ({
  pointerId: id,
  pointerType: 'pen',
  button: 0,
  buttons: 1,
  ...ov,
});

const mkDab = (x: number, y: number, p = 0.5, t = 0, a = 0, arcDist = 0, v = 0.2): SampledDab => ({
  x,
  y,
  p,
  t,
  a,
  arcDist,
  velocityPxPerMs: v,
});

const mkParams = (tool: BrushToolId, ov: Partial<DabRenderParams> = {}): DabRenderParams => ({
  tool,
  color: '#EE3233',
  sizePx: 26,
  opacity: 1,
  slotIndex: 0,
  strokeSeed: 11,
  dabIndex: 0,
  ...ov,
});

function installFullCanvasDoc() {
  const prevDoc = globalThis.document;
  const created: Array<{ width: number; height: number; dataset: Record<string, string> }> = [];
  const makeCtx = () => ({
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    save: noop,
    restore: noop,
    setTransform: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    clearRect: noop,
    fillRect: noop,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    closePath: noop,
    arc: noop,
    ellipse: noop,
    roundRect: noop,
    fill: noop,
    stroke: noop,
    drawImage: noop,
    createPattern: () => ({}),
    createRadialGradient: () => ({ addColorStop: noop }),
    createImageData: (w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
      width: w,
      height: h,
    }),
    putImageData: noop,
  });
  globalThis.document = {
    createElement: () => {
      const c = {
        width: 128,
        height: 128,
        dataset: {} as Record<string, string>,
        getContext: () => makeCtx(),
      };
      created.push(c);
      return c;
    },
  } as unknown as Document;
  return {
    created,
    restore: () => {
      globalThis.document = prevDoc;
    },
  };
}

describe('Stylus Telemetry Normalization (L3, P0-1, P0-3, P0-4, P1-1)', () => {
  it('filters mid-air barrel hover, rejects aux pen buttons, and sizes hardware eraser (P0-1)', () => {
    expect([undefined, -1, 0, 2, 5].every((b) => isAllowedPenButton(b))).toBe(true);
    expect([1, 3, 4, 6].every((b) => !isAllowedPenButton(b))).toBe(true);

    expect(isMidAirBarrelHover(penEv(1, { button: 2, buttons: 2, pressure: 0 }))).toBe(true);
    expect(isMidAirBarrelHover(penEv(1, { button: 2, buttons: 3, pressure: 0 }))).toBe(false);
    expect(isMidAirBarrelHover(penEv(1, { button: 2, buttons: 2, pressure: 0.35 }))).toBe(false);
    expect(isMidAirBarrelHover(penEv(1, { button: 5, buttons: 32, pressure: 0 }))).toBe(false);
    expect(isMidAirBarrelHover(penEv(1, { button: 0, buttons: 1, pressure: 0 }))).toBe(false);
    expect(isMidAirBarrelHover({ pointerType: 'mouse', button: 2, buttons: 2, pressure: 0 })).toBe(false);

    expect(classifyStylusButtonMode(penEv(1, { button: 5, buttons: 32 }))).toBe('eraser_tail');
    expect(classifyStylusButtonMode(penEv(1, { button: 2, buttons: 2 }))).toBe('barrel');
    expect(classifyStylusButtonMode(penEv(1))).toBe('tip');
    expect(classifyStylusButtonMode({ pointerType: 'mouse', button: 2, buttons: 2 })).toBe('tip');

    expect([
      resolveHardwareEraserSizePx(3, 'studio'),
      resolveHardwareEraserSizePx(26, 'play'),
      resolveHardwareEraserSizePx(72, 'play'),
      resolveHardwareEraserSizePx(72, 'studio'),
      resolveHardwareEraserSizePx(140),
    ]).toEqual([18, 26, 48, 72, 96]);
  });

  it('normalizes L3 tilt, guards altitudeAngle===0 (P0-3), falls back to tiltX/Y, and handles pressure-less pen', () => {
    const tracker = new StylusTelemetryTracker();
    const down = { isPointerDown: true };

    const l3 = tracker.normalize(
      penEv(1, { pressure: 0.3, altitudeAngle: Math.PI / 4, azimuthAngle: Math.PI * 2 - 0.4 }),
      down
    );
    expect([l3.isHover, l3.hasRealPressure, l3.hasTilt]).toEqual([false, true, true]);
    expect(l3.pressure).toBeCloseTo(0.3, 6);
    expect(l3.tiltMag).toBeCloseTo(0.5, 6);
    expect(l3.tiltAzimuth).toBeCloseTo(-0.4, 6);

    const unpop = tracker.normalize(penEv(2, { pressure: 0.4, altitudeAngle: 0, tiltX: 0, tiltY: 0 }), down);
    expect([unpop.tiltMag, unpop.hasTilt]).toEqual([0, false]);

    const realFlat = tracker.normalize(
      penEv(3, { pressure: 0.4, altitudeAngle: 0, azimuthAngle: 0.5, tiltX: 85, tiltY: 0 }),
      down
    );
    expect(realFlat.tiltMag).toBe(1);
    expect(realFlat.tiltAzimuth).toBeCloseTo(0.5, 6);

    const planar = tracker.normalize(
      penEv(4, { pressure: 0.5, altitudeAngle: Math.PI / 2, tiltX: 45, tiltY: 0 }),
      down
    );
    expect(planar.tiltMag).toBeCloseTo(0.5, 6);
    expect(planar.tiltAzimuth).toBeCloseTo(0, 6);

    const usbc = tracker.normalize(penEv(5, { pressure: 0 }), down);
    expect([usbc.pressure, usbc.hasRealPressure]).toEqual([0.5, false]);

    // P0-1 (#373): pen pointerdown with buttons===0, pressure===0 creates contact session (not hover!),
    // while mid-air barrel pointerdown stays hover; mouse always reports hasRealPressure=false (P2-2)
    const zeroBtnDown = tracker.normalize(penEv(6, { button: 0, buttons: 0, pressure: 0 }), down);
    const zeroBtnMove = tracker.normalize(penEv(6, { button: -1, buttons: 0, pressure: 0 }));
    expect([zeroBtnDown.isHover, zeroBtnDown.pressure, zeroBtnMove.isHover, zeroBtnMove.pressure]).toEqual([
      false,
      0.5,
      false,
      0.5,
    ]);
    const midAirDown = tracker.normalize(penEv(7, { button: 2, buttons: 2, pressure: 0 }), down);
    expect([midAirDown.isHover, midAirDown.pressure]).toEqual([true, 0]);
    const mouseRes = tracker.normalize({ pointerId: 8, pointerType: 'mouse', buttons: 1, pressure: 0.5 });
    expect([mouseRes.pressure, mouseRes.hasRealPressure]).toEqual([0.5, false]);

    const hover = tracker.normalize(
      penEv(9, { button: -1, buttons: 2, pressure: 0, altitudeAngle: Math.PI / 3, azimuthAngle: 1.1 }),
      { isHover: true }
    );
    expect([hover.isHover, hover.buttonMode, hover.pressure]).toEqual([true, 'barrel', 0]);
    expect(hover.tiltMag).toBeCloseTo(1 / 3, 6);
    expect(hover.tiltAzimuth).toBeCloseTo(1.1, 6);
  });

  it('carries forward pressure/tilt/twist on pointerup (P1-1) and locks per-stroke Marker source (P0-4)', () => {
    const tracker = new StylusTelemetryTracker();
    const down1 = tracker.normalize(
      penEv(10, { pressure: 0.12, altitudeAngle: Math.PI / 6, azimuthAngle: 1.25, twist: 0 }),
      { isPointerDown: true }
    );
    expect(tracker.getLockedMarkerSource(10)).toBe('tilt');

    const move1 = tracker.normalize(
      penEv(10, { button: -1, pressure: 0.14, altitudeAngle: Math.PI / 6, azimuthAngle: 1.3, twist: 35 })
    );
    expect([tracker.getLockedMarkerSource(10), tracker.hasDeviceSeenTwist()]).toEqual(['tilt', true]);
    const orient1 = resolveStrokeOrientation('marker', move1, 'sharp', tracker.getLockedMarkerSource(10));
    expect(orient1.tiltMag).toBeCloseTo(down1.tiltMag, 4);
    expect(orient1.tiltAzimuth).toBeCloseTo(1.3, 4);

    // P1-2 (#373): browser coalesced sub-event with finite zeroed defaults falls back to parent without wiping tilt/twist/pressure
    const cev = tracker.normalize(
      {
        pointerId: 10,
        pointerType: 'pen',
        buttons: 0,
        pressure: 0,
        altitudeAngle: Math.PI / 2,
        azimuthAngle: 0,
        tiltX: 0,
        tiltY: 0,
        twist: 0,
      },
      {
        isHover: false,
        fallbackEvent: penEv(10, {
          pressure: 0.16,
          altitudeAngle: Math.PI / 6,
          azimuthAngle: 1.35,
          twist: 40,
        }),
      }
    );
    expect(cev.pressure).toBeCloseTo(0.16, 6);
    expect(cev.tiltMag).toBeCloseTo(2 / 3, 5);
    expect(cev.tiltAzimuth).toBeCloseTo(1.35, 6);
    expect(cev.twistRad).toBeCloseTo((40 * Math.PI) / 180, 5);

    const up1 = tracker.normalize(
      penEv(10, { buttons: 0, pressure: 0, altitudeAngle: Math.PI / 2, azimuthAngle: 0, twist: 0 }),
      { isPointerUp: true }
    );
    expect(up1.pressure).toBeCloseTo(0.16, 6);
    expect([up1.hasRealPressure, up1.hasTilt, up1.hasTwist]).toEqual([true, true, true]);
    expect(up1.tiltMag).toBeCloseTo(2 / 3, 5);
    expect(up1.tiltAzimuth).toBeCloseTo(1.35, 5);
    expect(up1.twistRad).toBeCloseTo((40 * Math.PI) / 180, 5);
    tracker.delete(10);

    const down2 = tracker.normalize(
      penEv(11, { pressure: 0.5, altitudeAngle: Math.PI / 4, azimuthAngle: 0.9, twist: 270 }),
      { isPointerDown: true }
    );
    expect(tracker.getLockedMarkerSource(11)).toBe('twist');
    expect(down2.twistRad).toBeCloseTo(-Math.PI / 2, 5); // P2-1: normalized into (-pi, pi]
    const twOrient = resolveStrokeOrientation('marker', down2, 'sharp', tracker.getLockedMarkerSource(11));
    expect(twOrient.tiltMag).toBe(0);
    expect(twOrient.tiltAzimuth).toBeCloseTo(-Math.PI / 2, 5);

    const tiny = { tiltMag: 0.004, tiltAzimuth: 1.5, hasTilt: true, twistRad: 0, hasTwist: false };
    expect(resolveStrokeOrientation('marker', tiny, 'sharp', 'tilt')).toEqual({ tiltMag: 0, tiltAzimuth: 0 });

    tracker.clearActivePointers();
    expect(tracker.hasDeviceSeenTwist()).toBe(true);
    tracker.reset();
    expect(tracker.hasDeviceSeenTwist()).toBe(false);
  });
});

describe('Spline ±PI Wrap (P1-2), StrokeSmoother Meta & Symmetry Orientation (P0-4)', () => {
  it('wraps ±PI shortest arc, snaps upright-to-tilted without dummy-0 sweep, and keeps twist lerp smooth', () => {
    expect(normalizeAngleRad(Math.PI * 2)).toBe(0);
    expect(shortAngleDiff(Math.PI - 0.1, -Math.PI + 0.1)).toBeCloseTo(0.2, 6);
    expect(lerpAngleShort(Math.PI - 0.1, -Math.PI + 0.1, 0.5)).toBeCloseTo(Math.PI, 6);

    const pA = quantizePoint(0, 0, 0.5, 0.6, 3.0, 0);
    const pB = quantizePoint(40, 0, 0.5, 0.6, -3.0, 16);
    const wrapDabs = sampleSegmentDabs(pA, pA, pB, pB, 8, 0, 0).dabs;
    expect(wrapDabs.length).toBeGreaterThanOrEqual(4);
    for (const d of wrapDabs) expect(Math.abs(d.a)).toBeGreaterThan(2.9);

    const pUp = quantizePoint(0, 0, 0.5, 0, 0, 0);
    const pTilt = quantizePoint(40, 0, 0.5, 0.6, 1.4, 16);
    for (const d of sampleSegmentDabs(pUp, pUp, pTilt, pTilt, 8, 0, 0).dabs) expect(d.a).toBeCloseTo(1.4, 5);
    for (const d of sampleSegmentDabs(pTilt, pTilt, pUp, pUp, 8, 0, 0).dabs) {
      if (d.t > 0) expect(d.a).toBeCloseTo(1.4, 5);
      else expect(d.a).toBe(0);
    }

    const pTw0 = quantizePoint(0, 0, 0.5, 0, 0, 0);
    const pTw1 = quantizePoint(40, 0, 0.5, 0, 0.8, 16);
    const twDabs = sampleSegmentDabs(pTw0, pTw0, pTw1, pTw1, 10, 0, 0).dabs;
    expect(twDabs[0].a).toBeGreaterThan(0);
    expect(twDabs[0].a).toBeLessThan(0.5);
  });

  it('keeps 6-arg quantizePointerSample compatible and threads pre-normalized tilt through StrokeInputSession', () => {
    expect(quantizePointerSample(12.25, 20.5, 0.5, 45, 0, 10)).toEqual({
      x: 12.25,
      y: 20.5,
      p: 0.5,
      t: 0.5,
      a: 0,
      dt: 10,
    });
    const session = new StrokeInputSession();
    const m0 = { pressure: 0.4, tiltX: 0, tiltY: 0, tiltMag: 0, tiltAzimuth: -1.2 };
    const m1 = { pressure: 0.6, tiltX: 0, tiltY: 0, tiltMag: 0.5, tiltAzimuth: 0.75 };
    expect(session.start(7, 'pen', 100, 100, 1000, 1000, m0)).toEqual({
      x: 100,
      y: 100,
      p: 0.4,
      t: 0,
      a: -1.2,
      dt: 0,
    });
    expect(session.filter(7, 120, 100, 1016, m1)).toEqual({
      x: 120,
      y: 100,
      p: 0.6,
      t: 0.5,
      a: 0.75,
      dt: 16,
    });
  });

  it('transforms azimuth across all 10 symmetry modes with 0-deg jump mirrored Marker chisel (tilt + twist)', () => {
    const [cx, cy, theta, eps] = [800, 600, 0.42, 1e-4];
    const [x0, y0] = [960, 480];
    const [x1, y1] = [x0 + Math.cos(theta) * eps, y0 + Math.sin(theta) * eps];
    for (const mode of getSymmetryModesForTier('studio')) {
      const c0 = expandSymmetryPoint(x0, y0, cx, cy, mode, 120);
      const c1 = expandSymmetryPoint(x1, y1, cx, cy, mode, 120);
      for (let i = 0; i < c0.length; i++) {
        const expected = Math.atan2(c1[i].y - c0[i].y, c1[i].x - c0[i].x);
        expect(Math.abs(shortAngleDiff(expected, transformSymmetryAngle(theta, c0[i])))).toBeLessThan(1e-3);
      }
    }

    const mirroredArm = expandSymmetryPoint(x0, y0, cx, cy, 'mirror_x')[1];
    const targetArm1 = resolveSymmetryDabAngle('marker', 0.15, 0.5, mirroredArm);
    expect(resolveMarkerChiselAngle(0.149, targetArm1).useDefaultSprite).toBe(true);
    const atT = resolveMarkerChiselAngle(0.15, targetArm1).angleRad;
    const aboveT = resolveMarkerChiselAngle(0.152, targetArm1).angleRad;
    expect(atT).toBeCloseTo(MARKER_CHISEL_RAD, 6);
    expect(Math.abs(shortAxialDiff(atT, aboveT))).toBeLessThan(0.03);
    expect(
      Math.abs(shortAxialDiff(resolveMarkerChiselAngle(0.45, targetArm1).angleRad, Math.PI - 0.5))
    ).toBeLessThan(1e-5);

    // P1-1 (#373): PI-periodic axial interpolation eliminates 90-deg flip across +34.4/+35.5 deg (mirror_x) & +144.4/+145.5 deg (Arm 0)
    const arm1A = resolveMarkerChiselAngle(0.225, resolveSymmetryDabAngle('marker', 0.225, 0.6, mirroredArm));
    const arm1B = resolveMarkerChiselAngle(
      0.225,
      resolveSymmetryDabAngle('marker', 0.225, 0.62, mirroredArm)
    );
    expect(Math.abs(shortAxialDiff(arm1A.angleRad, arm1B.angleRad))).toBeLessThan(0.03);
    const arm0A = resolveMarkerChiselAngle(0.225, (144.4 * Math.PI) / 180).angleRad;
    const arm0B = resolveMarkerChiselAngle(0.225, (145.5 * Math.PI) / 180).angleRad;
    expect(Math.abs(shortAxialDiff(arm0A, arm0B))).toBeLessThan(0.03);
    expect(Math.abs(shortAxialDiff(lerpAxialAngle(0, Math.PI - 0.05, 0.5), -0.025))).toBeLessThan(1e-5);

    for (const mode of getSymmetryModesForTier('studio')) {
      for (const copy of expandSymmetryPoint(x0, y0, cx, cy, mode, 60)) {
        const neg = resolveMarkerChiselAngle(0, resolveSymmetryDabAngle('marker', 0, -0.01, copy)).angleRad;
        const zero = resolveMarkerChiselAngle(0, resolveSymmetryDabAngle('marker', 0, 0, copy)).angleRad;
        const pos = resolveMarkerChiselAngle(0, resolveSymmetryDabAngle('marker', 0, 0.01, copy)).angleRad;
        expect(Math.abs(shortAngleDiff(neg, zero))).toBeLessThan(0.015);
        expect(Math.abs(shortAngleDiff(zero, pos))).toBeLessThan(0.015);
        const mirrored = Boolean(copy.reflectX) !== Boolean(copy.reflectY);
        expect(resolveSymmetryDabAngle('marker', 0, 0.3, copy)).toBeCloseTo(mirrored ? -0.3 : 0.3, 6);
      }
    }
  });
});

describe('Brush Dynamics, C^∞ Curves, Render Guards & Margins (P0-5, P1-3, P1-5, P2-1)', () => {
  it('preserves IEEE-754 identity at p=0.5, t=0 across all 12 tools, smooth C^∞ Watercolor curve & Marker edge', () => {
    const r0 = 0.72 + 0.56 * 0.5 ** 0.8;
    const tools: BrushToolId[] = [
      'crayon',
      'marker',
      'watercolor',
      'rainbow_glitter',
      'bucket',
      'eraser',
      'chalk',
      'spray',
      'eyedropper',
      'pattern_brush',
      'fineliner',
      'smudge',
    ];
    for (const tool of tools) {
      const g = computeDabGeometry(tool, 32, 0.8, 0.5, 0, 0, 0.5);
      let expectedR = 16 * r0;
      if (tool === 'fineliner') expectedR *= Math.max(0.36, 1.15 - 0.5 * 0.44);
      else if (tool === 'watercolor') expectedR *= 1 + Math.max(0, 0.24 - 0.5 * 0.28);
      expect([g.radiusX, g.radiusY, g.toothThreshold]).toEqual([expectedR, expectedR, 63]);
      expect(g.alpha).toBe(Math.max(0.08, Math.min(1, BRUSH_SPECS[tool].defaultAlpha * 0.8 * 0.825)));
    }

    const curve = createAnchoredPressureCurve(0.64, 1.32);
    expect(evalAnchoredPressureCurve(curve, 0.5)).toBe(1);
    const eps = 1e-4;
    const dL = (evalAnchoredPressureCurve(curve, 0.5) - evalAnchoredPressureCurve(curve, 0.5 - eps)) / eps;
    const dR = (evalAnchoredPressureCurve(curve, 0.5 + eps) - evalAnchoredPressureCurve(curve, 0.5)) / eps;
    expect(Math.abs(dL - dR) / dL).toBeLessThan(1e-3);

    expect(computeDabGeometry('marker', 40, 1, 0.5, 0, 0, 0, 'sharp').radiusX).toBe(
      computeDabGeometry('marker', 40, 1, 0.5, 0, 0, 0, 'soft').radiusX
    );
    expect(computeDabGeometry('marker', 40, 1, 0.1, 0, 0, 0, 'soft').radiusX).toBeLessThan(
      computeDabGeometry('marker', 40, 1, 0.1, 0, 0, 0, 'sharp').radiusX
    );
    expect(computeDabGeometry('marker', 40, 1, 1.0, 0, 0, 0, 'soft').radiusX).toBeGreaterThan(
      computeDabGeometry('marker', 40, 1, 1.0, 0, 0, 0, 'sharp').radiusX
    );

    const rAt = (p: number) => computeDabGeometry('watercolor', 40, 1, p, 0, 0, 0.05).radiusX;
    expect(Math.abs(rAt(0.5) - rAt(0.495))).toBeLessThan(0.45);
    expect(rAt(0)).toBe(rAt(0.5)); // P2-3: pressure=0 maps to effectivePressure=0.5 for Watercolor slowSwell
  });

  it('verifies Crayon/Chalk tilt & core alpha, sharp Watercolor alpha restore, Glitter PRNG, Smudge clamp, mirrored Marker & dispose', () => {
    const { created, restore } = installFullCanvasDoc();
    try {
      const fills: string[] = [];
      const rots: number[] = [];
      const texCtx = {
        canvas: { width: 256, height: 256 },
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        fillStyle: '',
        save: noop,
        restore: noop,
        translate: noop,
        rotate: noop,
        beginPath: noop,
        moveTo: noop,
        lineTo: noop,
        closePath: noop,
        arc: noop,
        createPattern: () => ({}),
        ellipse: (_x: number, _y: number, _rx: number, _ry: number, rot: number) => rots.push(rot),
        fill: () => {
          if (typeof texCtx.fillStyle === 'string') fills.push(texCtx.fillStyle);
        },
      } as unknown as CanvasRenderingContext2D;

      renderBrushDab(
        texCtx,
        mkDab(80, 80, 0.05, 0, 0, 10),
        mkParams('crayon', { dabIndex: 1, prevX: 60, prevY: 80 })
      );
      const upAlpha = Number(fills[fills.length - 1]?.match(/rgba\(\d+,\d+,\d+,([0-9.]+)\)/)?.[1] ?? 0);
      expect(upAlpha).toBeGreaterThanOrEqual(0.24);
      expect(Math.round(upAlpha * 255)).toBeGreaterThanOrEqual(FREEHAND_GAP_CLOSE_ALPHA);

      fills.length = 0;
      rots.length = 0;
      renderBrushDab(
        texCtx,
        mkDab(80, 80, 0.5, 0.9, 1.2, 10),
        mkParams('crayon', { dabIndex: 2, prevX: 60, prevY: 80 })
      );
      const tiltAlpha = Number(fills[fills.length - 1]?.match(/rgba\(\d+,\d+,\d+,([0-9.]+)\)/)?.[1] ?? 1);
      expect(tiltAlpha).toBeGreaterThanOrEqual(0.06);
      expect(tiltAlpha).toBeLessThan(0.14);
      expect(rots[0]).toBeCloseTo(1.2, 4);

      rots.length = 0;
      renderBrushDab(
        texCtx,
        mkDab(80, 80, 0.5, 0.9, -0.8, 10),
        mkParams('chalk', { dabIndex: 3, prevX: 60, prevY: 80 })
      );
      expect(rots[0]).toBeCloseTo(-0.8, 4);

      expect(getTintedCrayonToothPattern(texCtx, 200, 50, 50, 'light')).not.toBeNull();
      disposePaperTextureCaches();
      expect(created.length).toBeGreaterThan(0);
      expect(created.every((c) => c.width === 0 && c.height === 0)).toBe(true);

      let wcAlphaInDraw = -1;
      const wcCtx = {
        canvas: { width: 128, height: 128 },
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        drawImage: () => {
          wcAlphaInDraw = wcCtx.globalAlpha;
        },
      } as unknown as CanvasRenderingContext2D;
      renderBrushDab(
        wcCtx,
        mkDab(64, 64, 0.2, 0, 0, 0, 0.1),
        mkParams('watercolor', { color: '#00AEEF', brushEdge: 'sharp', strokeSeed: 42 })
      );
      expect(wcAlphaInDraw).toBeCloseTo(0.76, 4);
      expect(wcCtx.globalAlpha).toBe(1);

      const erAlphas: number[] = [];
      const erCtx = {
        canvas: { width: 128, height: 128 },
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        save: noop,
        restore: noop,
        drawImage: () => erAlphas.push(erCtx.globalAlpha),
      } as unknown as CanvasRenderingContext2D;
      renderBrushDab(erCtx, mkDab(40, 40, 0.2), mkParams('eraser', { brushEdge: 'sharp' }));
      renderBrushDab(erCtx, mkDab(40, 40, 0.2), mkParams('eraser', { brushEdge: 'soft' }));
      expect(erAlphas[0]).toBe(1);
      expect(erAlphas[1]).toBeCloseTo(0.79, 4);

      const capGlitter = (p: number): string[] => {
        const out: string[] = [];
        const gCtx = {
          canvas: { width: 128, height: 128 },
          fillStyle: '',
          save: noop,
          restore: noop,
          beginPath: noop,
          arc: noop,
          moveTo: noop,
          lineTo: noop,
          closePath: noop,
          fill: () => out.push(String(gCtx.fillStyle)),
        } as unknown as CanvasRenderingContext2D;
        renderBrushDab(
          gCtx,
          mkDab(64, 64, p, 0, 0, 20),
          mkParams('rainbow_glitter', { subMode: 'glitter', strokeSeed: 99, dabIndex: 3 })
        );
        return out;
      };
      const g50 = capGlitter(0.5);
      expect(capGlitter(0.55)).toHaveLength(g50.length);
      const g100 = capGlitter(1.0);
      expect(g100).toHaveLength(g50.length + 2);
      expect(g100.slice(1, g50.length)).toEqual(g50.slice(1));

      const smAlphas: number[] = [];
      const scratch = createPixelMockCanvas(96, 96);
      const srcLayer = createPixelMockCanvas(128, 128);
      const smCtx = {
        canvas: { width: 128, height: 128 },
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        save: noop,
        restore: noop,
        drawImage: () => smAlphas.push(smCtx.globalAlpha),
      } as unknown as CanvasRenderingContext2D;
      const getSc = () => ({ canvas: scratch as unknown as HTMLCanvasElement, ctx: scratch.getContext() });
      const runSm = (opacity: number, p: number, seed: number): number => {
        smAlphas.length = 0;
        const base = { opacity, strokeSeed: seed, sourceLayerCtx: srcLayer.getContext() };
        renderSmudgeDab(
          smCtx,
          mkDab(40, 40, p, 0, 0, 0, 0),
          40,
          40,
          16,
          { ...base, dabIndex: 0 },
          0,
          0,
          getSc
        );
        renderSmudgeDab(
          smCtx,
          mkDab(56, 40, p, 0, 0, 16),
          56,
          40,
          16,
          { ...base, dabIndex: 1, prevX: 40, prevY: 40 },
          0,
          0,
          getSc
        );
        return smAlphas[0] ?? -1;
      };
      expect(runSm(0.5, 0.5, 501)).toBeCloseTo(computeSmudgeTransferAlpha(0.5), 6);
      expect(runSm(1.0, 1.0, 502)).toBe(0.95);
      expect(runSm(0.15, 0.001, 503)).toBeGreaterThanOrEqual(0.06);

      const pool = new WetTilePool();
      const markerRots: number[] = [];
      const rotCtx = {
        canvas: { width: 400, height: 400 },
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        fillStyle: '',
        save: noop,
        restore: noop,
        translate: noop,
        rotate: (ang: number) => markerRots.push(ang),
        beginPath: noop,
        roundRect: noop,
        fill: noop,
      } as unknown as CanvasRenderingContext2D;
      const symBase = {
        layerCtx: rotCtx,
        wetPool: pool,
        tool: 'marker' as const,
        subMode: 'rainbow' as const,
        color: '#EE3233',
        sizePx: 26,
        opacity: 1,
        brushEdge: 'sharp' as const,
        slotIndex: 0,
        hasClipMask: false,
        logicalWidth: 400,
        logicalHeight: 400,
        symmetry: 'mirror_x' as const,
        symmetryCenter: { x: 200, y: 200 },
      };
      stampStrokeDab({
        ...symBase,
        poolStrokeId: 1,
        seed: 7,
        dabIndex: 0,
        dab: mkDab(100, 100, 0.5, 0.5, 0.4, 0, 0),
        isWet: false,
      });
      expect(markerRots).toHaveLength(2);
      expect(Math.abs(shortAxialDiff(markerRots[0], 0.4))).toBeLessThan(1e-4);
      expect(Math.abs(shortAxialDiff(markerRots[1], Math.PI - 0.4))).toBeLessThan(1e-4);

      stampDabBatch({
        ...symBase,
        poolStrokeId: 2,
        seed: 8,
        startDabIndex: 0,
        dabs: [mkDab(100, 100, 0.5, 0, 0.3, 0, 0), mkDab(120, 100, 0.5, 0, 0.35, 20)],
        prevCopies: new Map(),
        isWet: true,
      });
      expect(pool.getStrokeTiles(2).length).toBeGreaterThanOrEqual(2);

      markerRots.length = 0;
      const prevStroke: ActiveStrokeState = {
        pointerId: 3,
        slotIndex: 0,
        layerIndex: 0,
        tool: 'marker',
        subMode: 'rainbow',
        color: '#EE3233',
        sizePx: 26,
        opacity: 1,
        brushEdge: 'sharp',
        seed: 9,
        symmetry: 'mirror_x',
        symmetryCenter: { x: 200, y: 200 },
        points: [quantizePoint(100, 100, 0.5, 0.5, 0.4, 0), quantizePoint(112, 100, 0.5, 0.5, 0.4, 16)],
        committedSegIdx: 0,
        carry: 0,
        arcDist: 0,
        dabIndex: 0,
        isWet: false,
        lockedRegionId: 0,
        clipMask: null,
      };
      renderLiveStrokePreview({
        ctx: rotCtx,
        stroke: prevStroke,
        wetPool: pool,
        previewClipTileCtx: null,
        previewClipTileCanvas: null,
        logicalWidth: 400,
        logicalHeight: 400,
      });
      expect(markerRots.length).toBeGreaterThanOrEqual(2);
      expect(Math.abs(shortAxialDiff(markerRots[1], Math.PI - 0.4))).toBeLessThan(1e-4);
      pool.disposeAll();
    } finally {
      resetSmudgeCache();
      disposeReusableDabScratch();
      disposeAdvancedBrushCaches();
      disposePaperTextureCaches();
      restore();
    }
  });

  it('interpolates Pattern stroke pressure and renders bgHex erase strokes (P1-5)', () => {
    expect([
      resolvePatternStrokeSizePx(20),
      resolvePatternStrokeSizePx(20, 0),
      resolvePatternStrokeSizePx(20, 0.5),
    ]).toEqual([20, 20, 20]);
    expect(resolvePatternStrokeSizePx(20, 0.1)).toBeCloseTo(20 * 0.664, 5);
    expect(resolvePatternStrokeSizePx(20, 1.0)).toBeCloseTo(20 * 1.42, 5);

    const prevDoc = globalThis.document;
    const dabs: Array<{ color: string; r: number }> = [];
    globalThis.document = {
      createElement: () => {
        const ctx = {
          fillStyle: '',
          fillRect: noop,
          save: noop,
          restore: noop,
          beginPath: noop,
          arc: (_x: number, _y: number, r: number) => dabs.push({ color: String(ctx.fillStyle), r }),
          fill: noop,
        };
        return { width: 0, height: 0, dataset: {}, getContext: () => ctx };
      },
    } as unknown as Document;
    try {
      const strokes: PatternTileStroke[] = [
        {
          color: '#EE3233',
          sizePx: 20,
          seed: 10,
          points: [
            { x: 40, y: 128, p: 0.1 },
            { x: 100, y: 128, p: 1.0 },
          ],
        },
        { color: '#EE3233', sizePx: 24, seed: 20, erase: true, points: [{ x: 128, y: 128, p: 0.5 }] },
      ];
      renderCustomPatternTile('grid', '#FFFDF8', strokes, 256);
      const red = dabs.filter((d) => d.color === '#EE3233');
      expect(red.length).toBeGreaterThanOrEqual(4);
      expect(red[red.length - 1].r).toBeGreaterThan(red[0].r * 1.8);
      expect(dabs.filter((d) => d.color === '#FFFDF8')).toHaveLength(1);

      dabs.length = 0;
      renderCustomPatternTile('grid', '#D4F0F7', strokes, 256);
      expect(dabs.some((d) => d.color === '#D4F0F7')).toBe(true);
      expect(dabs.some((d) => d.color === '#FFFDF8')).toBe(false);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('guarantees max-pressure + max-tilt margins exceed worst-case half-extents across all stroke tools', () => {
    const s = 96;
    const g = (tool: BrushToolId, edge?: 'sharp' | 'soft') =>
      computeDabGeometry(tool, s, 1, 1, 1, 0, 0, edge);
    expect(getBrushDabMarginPx('chalk', s)).toBeGreaterThan(g('chalk').radiusX * 1.4 * 1.45 + 2);
    expect(getBrushDabMarginPx('crayon', s)).toBeGreaterThan(g('crayon').radiusX * 1.1 * 1.175 + 2);
    const sp = g('spray').radiusX;
    expect(getBrushDabMarginPx('spray', s)).toBeGreaterThan(Math.max(sp * 1.95, sp * 1.65 * 1.15) + 2);
    const wcR = g('watercolor').radiusX * 1.12;
    expect(getWetTileDabMarginPx('watercolor', s)).toBeGreaterThan(Math.max((wcR * 64) / 54, wcR * 1.15) + 4);
    expect(getBrushDabMarginPx('watercolor', s)).toBeGreaterThan(getWetTileDabMarginPx('watercolor', s));
    const ms = g('marker', 'sharp').radiusX;
    expect(getWetTileDabMarginPx('marker', s)).toBeGreaterThan(Math.hypot(ms * 1.05, ms * 0.36) + 2);
    expect(getWetTileDabMarginPx('marker', s)).toBeGreaterThan(g('marker', 'soft').radiusX * 1.12 + 2);
    expect(getWetTileDabMarginPx('eraser', s)).toBeGreaterThan(g('eraser').radiusX + 2);
    expect(getWetTileDabMarginPx('pattern_brush', s)).toBeGreaterThan(g('pattern_brush').radiusX + 2);
    expect(getBrushDabMarginPx('rainbow_glitter', s)).toBeGreaterThan(
      g('rainbow_glitter').radiusX * 1.72 + 2
    );
    expect(getBrushDabMarginPx('fineliner', s)).toBeGreaterThan(g('fineliner').radiusX * 0.62 * 1.35 + 2);
    expect(getBrushDabMarginPx('smudge', s)).toBeGreaterThan(MAX_SMUDGE_RADIUS_PX + 2);
  });
});
