import { describe, expect, it } from 'vitest';
import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT } from '../../src/core/constants';
import {
  ARTBOARD_TARGET_PIXELS,
  computeCoverFillZoom,
  computeDisplayBackingSize,
  computeExpandedArtboardForViewport,
  computePanOverflowAxes,
  computeScreenMatchedArtboard,
  computeSheetCameraTransform,
  DISPLAY_MAX_PIXELS,
  displayToLogicalPoint,
  EXPANDED_ARTBOARD_MAX_PIXELS,
  logicalToDisplayPoint,
  panFromRailNorm,
  resolvePanRailLayout,
  solveAnchoredPinchPan,
} from '../../src/core/viewport-canvas-math';
import { ensureDisplayBackingSyncedOp } from '../../src/render/camera-viewport-ops';
import type { CanvasStack } from '../../src/render/canvas-stack';
import { CanvasSurfaceRegistry } from '../../src/render/canvas-surface-registry';
import type { ColoringLayerController } from '../../src/render/coloring-layer-controller';
import { ensureResizedPaintLayers } from '../../src/render/command-runner';
import {
  computeOccupiedContentRect,
  type RotationOriginSnapshot,
  type RotationSyncHost,
  syncRotatedArtboardOp,
  syncSameOrientationFreehandFitOp,
} from '../../src/render/rotation-expansion';
import { DirtyRectTracker } from '../../src/render/stack-dirty-rect';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import type { StudioDatabase } from '../../src/storage/studio-db';
import { ArtworkSessionManager } from '../../src/ui/artwork-session';
import { NotebookController } from '../../src/ui/notebook-controller';
import { PanRailController } from '../../src/ui/pan-rail-controller';
import { resolveCoverFillZoomFromMetrics } from '../../src/ui/studio-viewport-sync';

describe('Full-Stage Camera Viewport & Screen-Matched Sheet Math (CANVAS-VIEWPORT-01)', () => {
  it('computes 16px-aligned screen-matched logical artboards within ~1.92 MP across phone and tablet orientations', () => {
    const viewports = [
      { w: 390, h: 660 }, // portrait phone
      { w: 1024, h: 700 }, // landscape tablet
      { w: 320, h: 480 }, // compact SE phone
      { w: 600, h: 600 }, // square stage
    ];
    for (const vp of viewports) {
      const dims = computeScreenMatchedArtboard(vp.w, vp.h);
      expect(dims.width % 16).toBe(0);
      expect(dims.height % 16).toBe(0);
      expect(dims.width * dims.height).toBeLessThanOrEqual(ARTBOARD_TARGET_PIXELS + 80_000);
      const vpAr = vp.w / vp.h;
      const sheetAr = dims.width / dims.height;
      expect(Math.abs(sheetAr - vpAr) / vpAr).toBeLessThan(0.03);
    }
  });

  it('caps DPR-aware display canvas backing store to <= DISPLAY_MAX_PIXELS while preserving CSS aspect ratio', () => {
    const s24 = computeDisplayBackingSize(412, 780, 3);
    expect(s24.width * s24.height).toBeLessThanOrEqual(DISPLAY_MAX_PIXELS + 10);
    expect(Math.abs(s24.width / s24.height - 412 / 780)).toBeLessThan(0.01);

    const ipadPro = computeDisplayBackingSize(1366, 940, 2);
    expect(ipadPro.width * ipadPro.height).toBeLessThanOrEqual(DISPLAY_MAX_PIXELS + 10);
    expect(Math.abs(ipadPro.width / ipadPro.height - 1366 / 940)).toBeLessThan(0.01);
  });

  it('roundtrips logical <-> display coordinates accurately and bounds pan cleanly inside the viewport', () => {
    const coverZoom = computeCoverFillZoom(390, 660, 1600, 1200);
    expect(coverZoom).toBeGreaterThan(2);
    expect(coverZoom).toBeLessThanOrEqual(3.2);

    const matchedZoom = computeCoverFillZoom(800, 600, 1600, 1200);
    expect(matchedZoom).toBe(2);

    // Letterboxed sheets center symmetrically with >= 8px mat margin on all 4 sides (S24 Ultra + iPad mini)
    for (const box of [
      { dispW: 412, dispH: 783, logW: 1600, logH: 1200 },
      { dispW: 744, dispH: 1133, logW: 1600, logH: 1200 },
      { dispW: 1133, dispH: 744, logW: 1200, logH: 1600 },
    ]) {
      const cam = computeSheetCameraTransform(box.dispW, box.dispH, box.logW, box.logH, 1, 0, 0);
      const left = cam.sheetLeft;
      const right = box.dispW - (cam.sheetLeft + cam.sheetWidth);
      const top = cam.sheetTop;
      const bottom = box.dispH - (cam.sheetTop + cam.sheetHeight);
      expect(Math.abs(left - right)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(top - bottom)).toBeLessThanOrEqual(0.5);
      expect(Math.min(left, right, top, bottom)).toBeGreaterThanOrEqual(8);
    }

    const ov = computePanOverflowAxes(390, 660, 1600, 1200, coverZoom, 0, 0);
    expect(ov.canPanX).toBe(true);
    expect(ov.canPanY).toBe(false);
    expect(ov.normX).toBeCloseTo(0.5, 4);
    expect(panFromRailNorm(ov.maxPanX, 0)).toBeCloseTo(ov.maxPanX, 4);
    expect(panFromRailNorm(ov.maxPanX, 1)).toBeCloseTo(-ov.maxPanX, 4);

    for (const zoom of [1, 1.5, coverZoom]) {
      const cam = computeSheetCameraTransform(390, 680, 1600, 1200, zoom, 9999, -9999);
      const disp = logicalToDisplayPoint(cam, 800, 600);
      const roundtrip = displayToLogicalPoint(cam, disp.x, disp.y);
      expect(Math.abs(roundtrip.x - 800)).toBeLessThan(0.5);
      expect(Math.abs(roundtrip.y - 600)).toBeLessThan(0.5);

      if (zoom <= 1.001) {
        expect(cam.panX).toBe(0);
        expect(cam.panY).toBe(0);
      } else {
        expect(cam.sheetLeft).toBeLessThanOrEqual(1);
        expect(cam.sheetLeft + cam.sheetWidth).toBeGreaterThanOrEqual(389);
      }
    }
  });

  it('keeps cross-axis pan overflow at 0 with railSlotPx and maintains fixed-point zero oscillation across zoom/pan sweeps', () => {
    const coverWithSlot = computeCoverFillZoom(390, 660, 1600, 1200, 26);
    const settled = resolvePanRailLayout({
      gridWidth: 390,
      gridHeight: 660,
      logicalWidth: 1600,
      logicalHeight: 1200,
      zoom: coverWithSlot,
      panX: 0,
      panY: 0,
      railSlotPx: 26,
      prevShowH: false,
      prevShowV: false,
    });
    expect(settled.showH).toBe(true);
    expect(settled.showV).toBe(false);
    expect(settled.maxPanY).toBe(0);

    const viewports = [
      { w: 412, h: 783 },
      { w: 390, h: 715 },
      { w: 320, h: 568 },
      { w: 844, h: 390 },
    ];
    for (const vp of viewports) {
      let prevShowH = false;
      let prevShowV = false;
      let flipH = 0;
      let flipV = 0;
      for (let z = 100; z <= 400; z += 2) {
        const res = resolvePanRailLayout({
          gridWidth: vp.w,
          gridHeight: vp.h,
          logicalWidth: 1600,
          logicalHeight: 1200,
          zoom: z / 100,
          panX: 0,
          panY: 0,
          railSlotPx: 26,
          prevShowH,
          prevShowV,
        });
        if (prevShowH && !res.showH) flipH++;
        if (prevShowV && !res.showV) flipV++;
        prevShowH = res.showH;
        prevShowV = res.showV;
      }
      expect(flipH).toBe(0);
      expect(flipV).toBe(0);

      // Horizontal scrub at cover-fill zoom must never toggle showV
      const zCover = computeCoverFillZoom(vp.w, vp.h, 1600, 1200, 26);
      const base = resolvePanRailLayout({
        gridWidth: vp.w,
        gridHeight: vp.h,
        logicalWidth: 1600,
        logicalHeight: 1200,
        zoom: zCover,
        panX: 0,
        panY: 0,
        railSlotPx: 26,
        prevShowH: false,
        prevShowV: false,
      });
      for (let step = 0; step <= 10; step++) {
        const norm = step / 10;
        const scrubbed = resolvePanRailLayout({
          gridWidth: vp.w,
          gridHeight: vp.h,
          logicalWidth: 1600,
          logicalHeight: 1200,
          zoom: zCover,
          panX: panFromRailNorm(base.maxPanX, norm),
          panY: 0,
          railSlotPx: 26,
          prevShowH: base.showH,
          prevShowV: base.showV,
        });
        expect(scrubbed.showH).toBe(base.showH);
        expect(scrubbed.showV).toBe(base.showV);
      }
    }
  });

  it('keeps tight unclipped craft-paper margins on letterboxed sheets while keeping matched blank sheets full-bleed', () => {
    const desktopInset = computeSheetCameraTransform(1080, 545, 1600, 1200, 1, 0, 0);
    expect(desktopInset.sheetLeft).toBeGreaterThanOrEqual(6);
    expect(desktopInset.sheetTop).toBeGreaterThanOrEqual(6);
    expect(desktopInset.sheetLeft + desktopInset.sheetWidth).toBeLessThanOrEqual(1080 - 6);
    expect(desktopInset.sheetTop + desktopInset.sheetHeight).toBeLessThanOrEqual(545 - 8);

    const phoneInset = computeSheetCameraTransform(760, 1240, 1600, 1200, 1, 0, 0);
    expect(phoneInset.sheetLeft).toBeGreaterThanOrEqual(6);
    expect(phoneInset.sheetTop).toBeGreaterThanOrEqual(6);
    expect(phoneInset.sheetLeft + phoneInset.sheetWidth).toBeLessThanOrEqual(760 - 6);
    expect(phoneInset.sheetTop + phoneInset.sheetHeight).toBeLessThanOrEqual(1240 - 8);

    const matched = computeScreenMatchedArtboard(1080, 545);
    const fullBleed = computeSheetCameraTransform(1080, 545, matched.width, matched.height, 1, 0, 0);
    expect(fullBleed.sheetWidth / 1080).toBeGreaterThanOrEqual(0.98);
    expect(fullBleed.sheetHeight / 545).toBeGreaterThanOrEqual(0.98);
  });

  it('expands artboards non-destructively on significant rotation within EXPANDED_ARTBOARD_MAX_PIXELS and ignores minor aspect drift', () => {
    expect(computeExpandedArtboardForViewport(1600, 1200, 800, 620)).toBeNull();

    const phoneToLand = computeExpandedArtboardForViewport(1200, 1600, 844, 390);
    expect(phoneToLand).not.toBeNull();
    if (phoneToLand) {
      expect(phoneToLand.width).toBeGreaterThan(phoneToLand.height);
      expect(phoneToLand.width % 16).toBe(0);
      expect(phoneToLand.height % 16).toBe(0);
      expect(phoneToLand.width * phoneToLand.height).toBeLessThanOrEqual(
        EXPANDED_ARTBOARD_MAX_PIXELS + 90_000
      );
      expect(phoneToLand.dx).toBeGreaterThanOrEqual(0);
      expect(phoneToLand.dy).toBeGreaterThanOrEqual(0);
      expect(phoneToLand.dx * 2 + phoneToLand.drawW).toBeLessThanOrEqual(phoneToLand.width + 1);
    }

    const landToPortrait = computeExpandedArtboardForViewport(1600, 1200, 390, 844);
    expect(landToPortrait).not.toBeNull();
    if (landToPortrait) {
      expect(landToPortrait.height).toBeGreaterThan(landToPortrait.width);
      expect(landToPortrait.width * landToPortrait.height).toBeLessThanOrEqual(
        EXPANDED_ARTBOARD_MAX_PIXELS + 90_000
      );
      expect(landToPortrait.dy).toBeGreaterThan(0);
    }
  });

  it('smoothly blends letterbox padding across 1.00..1.06x zoom and keeps pinch focal point locked', () => {
    const z1 = computeSheetCameraTransform(1080, 545, 1600, 1200, 1.0, 0, 0);
    const z103 = computeSheetCameraTransform(1080, 545, 1600, 1200, 1.03, 0, 0);
    const z106 = computeSheetCameraTransform(1080, 545, 1600, 1200, 1.06, 0, 0);

    expect(z103.sheetWidth).toBeGreaterThan(z1.sheetWidth);
    expect(z106.sheetWidth).toBeGreaterThan(z103.sheetWidth);
    const ratio1 = z103.sheetWidth - z1.sheetWidth;
    const ratio2 = z106.sheetWidth - z103.sheetWidth;
    expect(Math.abs(ratio1 - ratio2)).toBeLessThan(8);

    // Anchored pinch focal solver keeps interior focal logical coordinate under current screen midpoint
    const startFocal = displayToLogicalPoint(z1, 540, 272);
    const targetPan = solveAnchoredPinchPan({
      displayWidth: 1080,
      displayHeight: 545,
      logicalWidth: 1600,
      logicalHeight: 1200,
      nextZoom: 2.2,
      anchorLogicalX: startFocal.x,
      anchorLogicalY: startFocal.y,
      targetDispX: 565,
      targetDispY: 290,
    });
    const zoomed = computeSheetCameraTransform(1080, 545, 1600, 1200, 2.2, targetPan.panX, targetPan.panY);
    const mapped = logicalToDisplayPoint(zoomed, startFocal.x, startFocal.y);
    expect(Math.abs(mapped.x - 565)).toBeLessThan(2);
    expect(Math.abs(mapped.y - 290)).toBeLessThan(2);
  });

  it('syncs stale display backing immediately when cachedCanvasRect is invalidated', () => {
    let measureCalls = 0;
    const curW = 800;
    const curH = 600;
    const registry = new CanvasSurfaceRegistry();
    const displayCanvas = {
      width: 400,
      height: 300,
      getBoundingClientRect: () => {
        measureCalls++;
        return { left: 0, top: 0, width: curW, height: curH };
      },
    } as unknown as HTMLCanvasElement;
    const tracker = new DirtyRectTracker();

    // Valid cached rect stays an O(1) zero-layout-read no-op
    const cachedRes = ensureDisplayBackingSyncedOp(
      {
        displayCanvas,
        displayCtx: {} as CanvasRenderingContext2D,
        registry,
        vp: { width: 400, height: 300 },
        logicalWidth: 1600,
        logicalHeight: 1200,
        zoom: 1,
        panX: 0,
        panY: 0,
        cachedCanvasRect: { left: 0, top: 0, width: 400, height: 300 },
      },
      tracker
    );
    expect(cachedRes.resized).toBe(false);
    expect(measureCalls).toBe(0);

    // Invalidated rect syncs vp + displayCanvas backing store immediately
    const vp = { width: 400, height: 300 };
    const staleRes = ensureDisplayBackingSyncedOp(
      {
        displayCanvas,
        displayCtx: {} as CanvasRenderingContext2D,
        registry,
        vp,
        logicalWidth: 1600,
        logicalHeight: 1200,
        zoom: 1,
        panX: 0,
        panY: 0,
        cachedCanvasRect: null,
      },
      tracker
    );
    expect(measureCalls).toBe(1);
    expect(staleRes.resized).toBe(true);
    expect(vp).toEqual({ width: 800, height: 600 });
    expect(displayCanvas.width).toBe(800);
    expect(displayCanvas.height).toBe(600);
  });

  it('remaps L1 paint layers even when target dimensions match while remap shifts or scales content', () => {
    const drawCalls: Array<unknown[]> = [];
    const oldCanvas = {
      width: 1600,
      height: 1200,
    } as unknown as HTMLCanvasElement;
    const oldCtx = {
      getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, 255]) }),
    } as unknown as CanvasRenderingContext2D;
    const newCtx = {
      clearRect: () => undefined,
      drawImage: (...args: unknown[]) => drawCalls.push(args),
    } as unknown as CanvasRenderingContext2D;
    const allocatedCanvas = {
      width: 1600,
      height: 1200,
      getContext: () => newCtx,
    } as unknown as HTMLCanvasElement;
    const fakeRegistry = {
      allocateCanvas: () => allocatedCanvas,
    } as unknown as CanvasSurfaceRegistry;

    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          drawImage: () => undefined,
          getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, 255]) }),
        }),
      }),
    } as unknown as Document;
    try {
      const layers = [oldCanvas];
      const ctxs = [oldCtx];
      ensureResizedPaintLayers(layers, ctxs, 1, 1600, 1200, fakeRegistry, true, {
        dx: 120,
        dy: 0,
        drawW: 1360,
        drawH: 1020,
      });
      expect(drawCalls).toHaveLength(1);
      expect(drawCalls[0]?.slice(5)).toEqual([120, 0, 1360, 1020]);
      expect(layers[0]).toBe(allocatedCanvas);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('preserves faint brush washes and 4px edge padding in computeOccupiedContentRect', () => {
    const rgba = new Uint8ClampedArray(20 * 20 * 4);
    rgba[(10 * 20 + 10) * 4 + 3] = 5;
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          clearRect: () => undefined,
          drawImage: () => undefined,
          getImageData: () => ({ data: rgba }),
        }),
      }),
    } as unknown as Document;
    try {
      const rect = computeOccupiedContentRect({
        layers: [{} as HTMLCanvasElement],
        layerHasPixels: [true],
        coloring: { getLineArtCanvas: () => null } as unknown as ColoringLayerController,
        stickers: new StickerLayerManager(),
        width: 20,
        height: 20,
      });
      expect(rect).toEqual({ sx: 10, sy: 10, sw: 1, sh: 1 });
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('uses 26px pan rail slot on compact tablets and resets PanRailController track spans on rotation while honoring OS reduced-motion', () => {
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    const prevGetComputedStyle = globalThis.getComputedStyle;
    const setVp = (w: number, h: number, reducedMotion = false) => {
      globalThis.window = {
        innerWidth: w,
        innerHeight: h,
        matchMedia: (q: string) => ({ matches: reducedMotion && q.includes('prefers-reduced-motion') }),
      } as unknown as Window & typeof globalThis;
    };

    try {
      const mockStack = {
        getDimensions: () => ({ width: 1600, height: 1200 }),
        getFillZoom: (slot: number) => slot,
        getZoom: () => 2,
        getPan: () => ({ x: -300, y: -200 }),
        setZoom: () => undefined,
      } as unknown as CanvasStack;

      for (const [w, h] of [
        [744, 1133],
        [1133, 744],
        [800, 800],
        [390, 844],
      ] as const) {
        setVp(w, h);
        const z = resolveCoverFillZoomFromMetrics(
          { innerWidth: 700, innerHeight: 500, coverRatio: 1.4 },
          mockStack
        );
        expect(z).toBeCloseTo(computeCoverFillZoom(700, 500, 1600, 1200, 26), 5);
      }

      setVp(1280, 800);
      expect(
        resolveCoverFillZoomFromMetrics({ innerWidth: 1000, innerHeight: 600, coverRatio: 1.3 }, mockStack)
      ).toBeCloseTo(computeCoverFillZoom(1000, 600, 1600, 1200, 32), 5);

      let gridW = 1000;
      let gridH = 580;
      let trackW = 960;
      let trackH = 540;
      let animateCalls = 0;

      const makeEl = (props: Record<string, unknown> = {}) => {
        const styleVals = new Map<string, string>();
        return {
          hidden: true,
          style: {
            setProperty: (k: string, v: string) => styleVals.set(k, v),
            getPropertyValue: (k: string) => styleVals.get(k) ?? '',
          },
          attrs: new Map<string, string>(),
          setAttribute(k: string, v: string) {
            this.attrs.set(k, v);
          },
          classList: { add: () => undefined, remove: () => undefined, contains: () => false },
          addEventListener: () => undefined,
          animate: () => {
            animateCalls++;
          },
          ...props,
        };
      };

      const thumbH = makeEl();
      const thumbV = makeEl();
      const trackHNode = {
        get clientWidth() {
          return trackW;
        },
        get clientHeight() {
          return 22;
        },
      };
      const trackVNode = {
        get clientWidth() {
          return 22;
        },
        get clientHeight() {
          return trackH;
        },
      };
      const railH = makeEl({ querySelector: () => trackHNode });
      const railV = makeEl({ querySelector: () => trackVNode });
      const byId: Record<string, unknown> = {
        'pan-rail-h': railH,
        'pan-rail-v': railV,
        'pan-thumb-h': thumbH,
        'pan-thumb-v': thumbV,
      };

      globalThis.document = {
        body: { classList: { contains: () => false } },
        getElementById: (id: string) => byId[id] ?? null,
      } as unknown as Document;
      globalThis.getComputedStyle = (() => ({
        paddingLeft: '4px',
        paddingRight: '4px',
        paddingTop: '4px',
        paddingBottom: '4px',
      })) as unknown as typeof getComputedStyle;

      const shell = { dataset: { strokeActive: 'false' } } as unknown as HTMLElement;
      const viewportGrid = {
        getBoundingClientRect: () => ({ width: gridW, height: gridH }),
      } as unknown as HTMLElement;

      setVp(1133, 744, true);
      const ctrl = new PanRailController(shell, viewportGrid, viewportGrid, mockStack, {
        onTapFeedback: () => undefined,
      });
      ctrl.sync();
      expect(animateCalls).toBe(0);
      const txBefore = Number.parseFloat(thumbH.style.getPropertyValue('--thumb-tx'));

      setVp(744, 1133, true);
      gridW = 700;
      gridH = 920;
      trackW = 660;
      trackH = 880;
      ctrl.sync();
      const txAfter = Number.parseFloat(thumbH.style.getPropertyValue('--thumb-tx'));
      expect(txAfter).toBeLessThan(txBefore);
      expect(txAfter).toBeLessThanOrEqual(660);
    } finally {
      globalThis.window = prevWin;
      globalThis.document = prevDoc;
      globalThis.getComputedStyle = prevGetComputedStyle;
    }
  });

  it('expands same-orientation freehand sheets at minAspectRatio=1.035 while preserving 1200x1600/1600x1200 presets and lossless origin revert', () => {
    // 412x860 -> 412x915 (992x1920 -> 960x1984): ignored at default 1.15, expanded losslessly at 1.035
    const centeredSmall = { sx: 220, sy: 400, sw: 520, sh: 900 };
    expect(computeExpandedArtboardForViewport(992, 1920, 382, 789, centeredSmall)).toBeNull();
    const fit860 = computeExpandedArtboardForViewport(992, 1920, 382, 789, centeredSmall, 1.035);
    expect(fit860).not.toBeNull();
    expect(fit860?.width).toBe(960);
    expect(fit860?.height).toBe(1984);
    expect(fit860?.scale).toBe(1);

    // 412x783 -> 412x915 (1056x1824 -> 960x1984 for centered marks, 1056x2176 for full-bleed marks)
    const fit783 = computeExpandedArtboardForViewport(1056, 1824, 382, 789, centeredSmall, 1.035);
    expect(fit783).not.toBeNull();
    expect(fit783?.width).toBe(960);
    expect(fit783?.height).toBe(1984);
    expect(fit783?.scale).toBe(1);

    const fit783Full = computeExpandedArtboardForViewport(1056, 1824, 382, 789, undefined, 1.035);
    expect(fit783Full).not.toBeNull();
    expect(fit783Full?.width).toBe(1056);
    expect(fit783Full?.height).toBe(2176);
    expect(fit783Full?.scale).toBe(1);

    // Build mock RotationSyncHost to exercise syncSameOrientationFreehandFitOp end-to-end
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          clearRect: () => undefined,
          drawImage: () => undefined,
          putImageData: () => undefined,
          createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          getImageData: (_x: number, _y: number, w: number, h: number) => {
            const data = new Uint8ClampedArray(w * h * 4);
            const px = Math.floor(w * 0.5);
            const py = Math.floor(h * 0.5);
            data[(py * w + px) * 4 + 3] = 255;
            return { data };
          },
        }),
      }),
    } as unknown as Document;

    try {
      const makeHost = (w: number, h: number, opts?: { coloringId?: string | null; hasMarks?: boolean }) => {
        let origin: RotationOriginSnapshot | null = null;
        const state = {
          logicalWidth: w,
          logicalHeight: h,
          zoom: 1,
          activeStrokes: new Map(),
          layers: [{} as HTMLCanvasElement],
          layerCtxs: [
            { clearRect: () => undefined, drawImage: () => undefined } as unknown as CanvasRenderingContext2D,
          ],
          layerHasPixels: [opts?.hasMarks ?? true],
          coloring: {
            getActivePageId: () => opts?.coloringId ?? null,
            getLineArtCanvas: () => null,
            getRegionMap: () => null,
            getPlacementLayout: () => null,
          },
          stickers: { getInstances: () => [], setInstances: () => undefined },
          registry: {},
        };
        const host: RotationSyncHost = {
          state: state as never,
          getRotationOrigin: () => origin,
          setRotationOrigin: (snap) => {
            origin = snap;
          },
          resizeArtboardWithRemap: (nw, nh) => {
            state.logicalWidth = nw;
            state.logicalHeight = nh;
          },
          setZoomOne: () => undefined,
          markReplaceAllTilesDelta: () => undefined,
        };
        return { host, state, getOrigin: () => origin };
      };

      // 1056x1824 -> 960x1984 on 412x915, stays stable on subsequent resize, reverts cleanly on 412x783
      const s24 = makeHost(1056, 1824);
      expect(syncSameOrientationFreehandFitOp(s24.host, 382, 789, 'studio')).toBe(true);
      expect({ w: s24.state.logicalWidth, h: s24.state.logicalHeight }).toEqual({ w: 960, h: 1984 });
      expect(s24.getOrigin()?.width).toBe(1056);
      expect(s24.getOrigin()?.height).toBe(1824);
      expect(s24.getOrigin()?.fitThreshold).toBe(1.035);
      // Normal rotation sync on the same 382x789 viewport must NOT spuriously revert the 1.035 fit
      expect(syncRotatedArtboardOp(s24.host, 382, 789, 'studio')).toBe(false);
      expect({ w: s24.state.logicalWidth, h: s24.state.logicalHeight }).toEqual({ w: 960, h: 1984 });
      // Returning to 412x783 (382x657) reverts losslessly back to 1056x1824 and clears origin
      expect(syncSameOrientationFreehandFitOp(s24.host, 382, 657, 'studio')).toBe(true);
      expect({ w: s24.state.logicalWidth, h: s24.state.logicalHeight }).toEqual({ w: 1056, h: 1824 });
      expect(s24.getOrigin()).toBeNull();

      // Decision 1 (Auto-Fill): presets & coloring pages auto-fill losslessly; alias skips unmarked freehand
      const presetP = makeHost(ARTBOARD_PORTRAIT.width, ARTBOARD_PORTRAIT.height);
      expect(syncSameOrientationFreehandFitOp(presetP.host, 382, 657, 'studio')).toBe(true);
      expect([presetP.getOrigin()?.width, presetP.getOrigin()?.height]).toEqual([1200, 1600]);
      expect(presetP.state.logicalWidth).not.toBe(1200);
      const presetL = makeHost(ARTBOARD_LANDSCAPE.width, ARTBOARD_LANDSCAPE.height);
      expect(syncSameOrientationFreehandFitOp(presetL.host, 789, 500, 'studio')).toBe(true);
      expect([presetL.getOrigin()?.width, presetL.getOrigin()?.height]).toEqual([1600, 1200]);
      const coloring = makeHost(1056, 1824, { coloringId: 'animals-puppy' });
      expect(syncSameOrientationFreehandFitOp(coloring.host, 382, 789, 'studio')).toBe(true);
      expect([coloring.state.logicalWidth, coloring.state.logicalHeight]).toEqual([960, 1984]);
      const blank = makeHost(1056, 1824, { hasMarks: false });
      expect(syncSameOrientationFreehandFitOp(blank.host, 382, 789, 'studio')).toBe(false);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('protects IDB meta, snapshots, and prefs from transient rotated dimensions and clears stale dims on delete', async () => {
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    const store = new Map<string, string>();
    globalThis.document = {
      addEventListener: () => undefined,
      getElementById: () => null,
      querySelector: () => null,
      visibilityState: 'visible',
    } as unknown as Document;
    globalThis.window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: () => undefined,
      matchMedia: () => ({ matches: false }),
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
    } as unknown as Window & typeof globalThis;

    try {
      const undoCommits: Array<{ width: number; height: number; activeLayerIndex?: number }> = [];
      let snapshotCaptures = 0;
      const mockDb = {
        commitUndoDelta: async (payload: { width: number; height: number; activeLayerIndex?: number }) => {
          undoCommits.push({
            width: payload.width,
            height: payload.height,
            activeLayerIndex: payload.activeLayerIndex,
          });
        },
        saveArtworkThumbnail: async () => undefined,
        saveArtworkSnapshot: async () => undefined,
        listArtworks: async () => [],
        listAllStickers: async () => [],
        listAllPatterns: async () => [],
      } as unknown as StudioDatabase;

      const mockStack = {
        getDimensions: () => ({ width: 2160, height: 880 }),
        hasPendingRotationOrigin: () => true,
        getPersistSnapshotSource: () => ({
          width: 960,
          height: 1984,
          coloringLayout: undefined,
          stickers: [],
          captureTiles: async () => ({ upserts: [], deletes: [] }),
        }),
        getInitialSnapshot: () => ({
          width: 960,
          height: 1984,
          paperId: 'warm_ivory' as const,
          coloringSheetId: null,
        }),
        getLayerCount: () => 3,
        getActivePaper: () => 'warm_ivory' as const,
        getActiveColoringPageId: () => null,
        getColoringPlacementLayout: () => null,
        getActiveLayerIndex: () => 1,
        getLayerMetaSnapshots: () => [
          { visible: true, opacity: 1, blendMode: 'normal' as const },
          { visible: true, opacity: 1, blendMode: 'normal' as const },
          { visible: true, opacity: 1, blendMode: 'normal' as const },
        ],
        isLineArtVisible: () => true,
        stickers: { getInstances: () => [] },
        getActivePatternId: () => null,
        hasVisualMarks: () => true,
        resizeArtboard: () => undefined,
        resetBlankArtboard: () => undefined,
        captureSnapshotBuffers: async () => {
          snapshotCaptures += 1;
          return { thumbnailBytes: new ArrayBuffer(4), compositeBytes: new ArrayBuffer(4) };
        },
      } as unknown as CanvasStack;

      const session = new ArtworkSessionManager(mockDb, mockStack);
      const prefs = createDefaultPreferences();
      prefs.tier = 'studio';
      session.setArtworkState('art-s24', 1, 1, 0);

      // 1. persistSceneMetaOnly uses lossless origin 960x1984 (NEVER transient 2160x880!)
      await session.persistSceneMetaOnly('art-s24', prefs);
      expect(undoCommits).toEqual([{ width: 960, height: 1984, activeLayerIndex: 1 }]);

      // 2. flushSnapshotNow skips while pending rotation origin is active even when revision > 0
      await session.flushSnapshotNow('art-s24', prefs);
      expect(snapshotCaptures).toBe(0);

      // 3. NotebookController.flushIfDirty -> rememberActivePointer writes origin dims into prefs
      const nb = new NotebookController({
        db: mockDb,
        stack: mockStack,
        session,
        shell: { dataset: {} } as unknown as HTMLElement,
        getPrefs: () => prefs,
        getMode: () => 'draw',
        setMode: () => undefined,
        getActiveArtworkId: () => 'art-s24',
        setActiveArtworkId: () => undefined,
        getStoredCommandCount: () => 1,
        setStoredCommandCount: () => undefined,
        closeStickerDrawer: () => undefined,
        closePopovers: () => undefined,
        prepareToolForFreshSheet: () => undefined,
        applySmartInitialCamera: () => undefined,
        syncAllUi: () => undefined,
        playClearFeedback: () => undefined,
      });

      await nb.flushIfDirty();
      expect(prefs.lastActiveWidth).toBe(960);
      expect(prefs.lastActiveHeight).toBe(1984);
      expect(snapshotCaptures).toBe(0);

      // 4. handleArtworkDeleted clears stale lastActiveWidth/Height/ColoringSheetId on active delete
      prefs.lastActiveColoringSheetId = 'animals-puppy';
      nb.handleArtworkDeleted('art-s24');
      await Promise.resolve();
      expect(prefs.lastActiveArtworkId).toBeUndefined();
      expect(prefs.lastActiveWidth).toBeUndefined();
      expect(prefs.lastActiveHeight).toBeUndefined();
      expect(prefs.lastActiveColoringSheetId).toBeUndefined();
    } finally {
      globalThis.window = prevWin;
      globalThis.document = prevDoc;
    }
  });
});
