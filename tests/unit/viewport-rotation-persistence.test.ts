import { describe, expect, it } from 'vitest';
import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT } from '../../src/core/constants';
import {
  computeCoverFillZoom,
  computeExpandedArtboardForViewport,
} from '../../src/core/viewport-canvas-math';
import type { CanvasStack } from '../../src/render/canvas-stack';
import {
  type RotationOriginSnapshot,
  type RotationSyncHost,
  syncRotatedArtboardOp,
  syncSameOrientationFreehandFitOp,
} from '../../src/render/rotation-expansion';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import type { StudioDatabase } from '../../src/storage/studio-db';
import { ArtworkSessionManager } from '../../src/ui/artwork-session';
import { NotebookController } from '../../src/ui/notebook-controller';
import { PanRailController } from '../../src/ui/pan-rail-controller';
import { resolveCoverFillZoomFromMetrics } from '../../src/ui/studio-viewport-sync';

describe('PanRail Rotation, Same-Orientation Expansion & IDB Transient-Dim Guard', () => {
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
        [1194, 834],
        [1280, 800],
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

      for (const [w, h] of [
        [1920, 1080],
        [1024, 1366],
      ] as const) {
        setVp(w, h);
        expect(
          resolveCoverFillZoomFromMetrics({ innerWidth: 1000, innerHeight: 600, coverRatio: 1.3 }, mockStack)
        ).toBeCloseTo(computeCoverFillZoom(1000, 600, 1600, 1200, 32), 5);
      }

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
