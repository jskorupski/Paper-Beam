import { describe, expect, it } from 'vitest';
import {
  encodeProceduralRecipe,
  PROCEDURAL_CATALOG,
  parseProceduralRecipe,
  rollProceduralRecipe,
} from '../../src/content/procedural-coloring';
import { decodeRegionIdsRle, encodeRegionIdsRle } from '../../src/core/region-mask';
import { compressRgba32, decompressRgba32Into } from '../../src/core/rle-codec';
import type { ColoringPlacementLayout, StoredArtworkMeta } from '../../src/core/types';
import {
  computeExpandedArtboardForViewport,
  computeSheetCameraTransform,
  displayToLogicalPoint,
  EXPANDED_ARTBOARD_MAX_PIXELS,
  logicalToDisplayPoint,
  panFromRailNorm,
  resolvePanRailLayout,
} from '../../src/core/viewport-canvas-math';
import { sampleDisplayColorOp } from '../../src/render/camera-viewport-ops';
import { compositeDisplayFrame } from '../../src/render/display-compositor';
import { disposePaperTextureCaches } from '../../src/render/paper-textures';
import { type RotationOriginSnapshot, syncRotatedArtboardOp } from '../../src/render/rotation-expansion';
import { StickerLayerManager } from '../../src/render/sticker-layer';
import type { ActiveStrokeState } from '../../src/render/stroke-executor';
import { renderLiveStrokePreview } from '../../src/render/stroke-preview';
import type { WetTilePool } from '../../src/render/wet-tile-pool';
import { parseAndValidateStudioBackup, serializeStudioBackup } from '../../src/storage/backup-codec';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import { resolveFreshSheetTool, resolveToolForTier } from '../../src/ui/studio-viewport-sync';

describe('Idempotency & Repeated Round-Trip Stability Suite', () => {
  it('converges computeExpandedArtboardForViewport to a lossless fixed point (scale=1) across 20 P<->L cycles', () => {
    let curW = 1200;
    let curH = 1600;
    // Initial drawing content centered inside portrait canvas
    let content = { sx: 200, sy: 300, sw: 760, sh: 960 };

    const stageLand = { w: 844, h: 390 };
    const stagePort = { w: 390, h: 844 };

    const settledWidths: number[] = [];
    const settledHeights: number[] = [];

    for (let cycle = 0; cycle < 20; cycle++) {
      const stage = cycle % 2 === 0 ? stageLand : stagePort;
      const layout = computeExpandedArtboardForViewport(curW, curH, stage.w, stage.h, content);
      expect(layout).not.toBeNull();
      if (!layout) return;

      expect(layout.width * layout.height).toBeLessThanOrEqual(EXPANDED_ARTBOARD_MAX_PIXELS + 90_000);
      expect(layout.width).toBeLessThanOrEqual(2304);
      expect(layout.height).toBeLessThanOrEqual(2304);

      if (cycle >= 2) {
        expect(layout.scale).toBe(1);
        settledWidths.push(layout.drawW);
        settledHeights.push(layout.drawH);
      }

      curW = layout.width;
      curH = layout.height;
      content = { sx: layout.dx, sy: layout.dy, sw: layout.drawW, sh: layout.drawH };
    }

    // Zero continuous shrinking after initial settling
    expect(new Set(settledWidths).size).toBe(1);
    expect(new Set(settledHeights).size).toBe(1);
    expect(settledWidths[0]).toBeGreaterThanOrEqual(680);
    expect(settledHeights[0]).toBeGreaterThanOrEqual(860);
  });

  it('keeps sticker scale and normalized content position invariant across 10 rotation round-trips', () => {
    const stickers = new StickerLayerManager();
    let curW = 1200;
    let curH = 1600;
    let content = { sx: 180, sy: 240, sw: 840, sh: 1120 };

    stickers.setInstances([
      {
        instanceId: 'stk-1',
        assetId: 'animals-puppy',
        cx: 600,
        cy: 800,
        scale: 1.15,
        rotationRad: 0.2,
        finish: 'matte',
      },
    ]);

    let stableScale = 0;
    const scalesAfterSettle: number[] = [];
    for (let i = 0; i < 10; i++) {
      const stage = i % 2 === 0 ? { w: 844, h: 390 } : { w: 390, h: 844 };
      const layout = computeExpandedArtboardForViewport(curW, curH, stage.w, stage.h, content);
      expect(layout).not.toBeNull();
      if (!layout) continue;

      stickers.remapInstancesForResize(
        layout.dx,
        layout.dy,
        layout.scale,
        layout.width,
        layout.height,
        layout.sx,
        layout.sy
      );
      const inst = stickers.getInstances()[0];
      expect(inst).toBeDefined();
      if (i === 1) stableScale = inst.scale;
      if (i >= 2) scalesAfterSettle.push(inst.scale);

      const relX = (inst.cx - layout.dx) / layout.drawW;
      const relY = (inst.cy - layout.dy) / layout.drawH;
      expect(Math.abs(relX - 0.5)).toBeLessThan(0.02);
      expect(Math.abs(relY - 0.5)).toBeLessThan(0.02);

      curW = layout.width;
      curH = layout.height;
      content = { sx: layout.dx, sy: layout.dy, sw: layout.drawW, sh: layout.drawH };
    }

    for (const s of scalesAfterSettle) {
      expect(Math.abs(s - stableScale)).toBeLessThan(0.001);
    }
  });

  it('maintains camera pan/zoom round-trip precision and pan-rail stability across repeated zoom cycles', () => {
    for (let i = 0; i < 10; i++) {
      const zoom = 1 + ((i % 4) + 1) * 0.5;
      const camZoomed = computeSheetCameraTransform(390, 680, 1200, 1600, zoom, 45, -80);
      const pt = logicalToDisplayPoint(camZoomed, 420, 910);
      const back = displayToLogicalPoint(camZoomed, pt.x, pt.y);
      expect(Math.abs(back.x - 420)).toBeLessThan(0.25);
      expect(Math.abs(back.y - 910)).toBeLessThan(0.25);

      const camFit = computeSheetCameraTransform(390, 680, 1200, 1600, 1, panFromRailNorm(200, 0.1), 120);
      expect(camFit.panX).toBe(0);
      expect(camFit.panY).toBe(0);

      const rail = resolvePanRailLayout({
        gridWidth: 390,
        gridHeight: 680,
        logicalWidth: 1200,
        logicalHeight: 1600,
        zoom: 1,
        panX: 0,
        panY: 0,
        railSlotPx: 26,
        prevShowH: true,
        prevShowV: true,
      });
      expect(rail.showH).toBe(false);
      expect(rail.showV).toBe(false);
    }
  });

  it('keeps Studio/Create/Play tool resolution idempotent across repeated tier switches', () => {
    for (let i = 0; i < 5; i++) {
      expect(resolveToolForTier('play', resolveToolForTier('studio', 'fineliner'))).toBe('crayon');
      expect(resolveToolForTier('create', resolveToolForTier('studio', 'pattern_brush'))).toBe(
        'pattern_brush'
      );
      expect(resolveFreshSheetTool('play', 'eraser', 'marker')).toBe('marker');
      expect(resolveFreshSheetTool('play', 'eraser', 'eraser')).toBe('crayon');
    }
  });

  it('round-trips PBR2 tiles, RegionIds RLE, and JSON backups with coloringLayout bit-identically over 5 cycles', () => {
    const w = 64;
    const h = 64;
    const srcPx = new Uint32Array(w * h);
    const srcReg = new Uint16Array(w * h);
    for (let i = 0; i < w * h; i++) {
      srcPx[i] = i % 7 === 0 ? 0xff3259ff : 0;
      srcReg[i] = (i % 300) + 1;
    }

    let curPx = new Uint32Array(srcPx);
    let curReg = srcReg;
    for (let i = 0; i < 5; i++) {
      const encodedPx = compressRgba32(curPx);
      const nextPx = new Uint32Array(w * h);
      decompressRgba32Into(encodedPx, nextPx);
      curPx = nextPx;

      const regRle = encodeRegionIdsRle(curReg);
      const decodedReg = decodeRegionIdsRle(regRle.isU16, regRle.bytes, w * h);
      curReg = new Uint16Array(decodedReg);
    }
    expect(Array.from(curPx)).toEqual(Array.from(srcPx));
    expect(Array.from(curReg)).toEqual(Array.from(srcReg));

    const placement: ColoringPlacementLayout = {
      orientation: 'portrait',
      dx: 480,
      dy: 32,
      drawW: 720,
      drawH: 960,
    };
    const meta: StoredArtworkMeta = {
      id: 'art-rot-1',
      createdAt: 1000,
      updatedAt: 2000,
      width: 2048,
      height: 1024,
      layerCount: 1,
      paperId: 'warm_ivory',
      coloringSheetId: 'animals-puppy',
      coloringLayout: placement,
      initialWidth: 1200,
      initialHeight: 1600,
      initialPaperId: 'cold_press',
      initialColoringSheetId: 'animals-puppy',
      initialColoringLayout: placement,
      referencedAssetIds: [],
      thumbnailBytes: new ArrayBuffer(0),
      compositeBytes: new ArrayBuffer(0),
    };
    const prefs = createDefaultPreferences();
    let json = serializeStudioBackup({
      preferences: prefs,
      artworks: [meta],
      replays: [],
      stickers: [],
      patterns: [],
      exportedAt: 123456,
    });
    for (let cycle = 0; cycle < 5; cycle++) {
      const parsed = parseAndValidateStudioBackup(json);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(parsed.artworks[0]?.coloringLayout).toEqual(placement);
      expect(parsed.artworks[0]?.initialWidth).toBe(1200);
      expect(parsed.artworks[0]?.initialHeight).toBe(1600);
      expect(parsed.artworks[0]?.initialPaperId).toBe('cold_press');
      expect(parsed.artworks[0]?.initialColoringSheetId).toBe('animals-puppy');
      expect(parsed.artworks[0]?.initialColoringLayout).toEqual(placement);
      json = serializeStudioBackup({
        preferences: parsed.preferences,
        artworks: parsed.artworks,
        replays: parsed.replays,
        stickers: parsed.stickers,
        patterns: parsed.patterns,
        exportedAt: 123456,
      });
    }
  });

  it('prevents immediate repeats and preserves encode/parse identity across 50 procedural re-rolls', () => {
    let prevId: string | undefined;
    let prevSubject: string | undefined;
    for (let i = 0; i < 50; i++) {
      const recipe = rollProceduralRecipe({
        theme: 'animals',
        complexity: 2,
        excludeId: prevId,
        seed: 1009 + i * 197,
      });
      expect(PROCEDURAL_CATALOG.animals.subjects).toContain(recipe.subject);
      const id = encodeProceduralRecipe(recipe);
      if (prevId) expect(id).not.toBe(prevId);
      if (prevSubject) expect(recipe.subject).not.toBe(prevSubject);
      const parsed = parseProceduralRecipe(id);
      expect(parsed).not.toBeNull();
      if (parsed) {
        expect(parseProceduralRecipe(encodeProceduralRecipe(parsed))).toEqual(parsed);
      }
      prevId = id;
      prevSubject = recipe.subject;
    }
  });

  it('converges S24 Ultra Draw Mode tall content cleanly without continuous shrinking across 12 P<->L cycles', () => {
    let curW = 960;
    let curH = 1984;
    let painted = { minX: 160, minY: 220, maxX: 800, maxY: 1740 };
    const stageLand = { w: 829, h: 333 };
    const stagePort = { w: 378, h: 776 };
    const settledSizes: Array<{ w: number; h: number }> = [];

    for (let cycle = 0; cycle < 12; cycle++) {
      const stage = cycle % 2 === 0 ? stageLand : stagePort;
      const contentRect = {
        sx: painted.minX,
        sy: painted.minY,
        sw: painted.maxX - painted.minX + 1,
        sh: painted.maxY - painted.minY + 1,
      };
      const layout = computeExpandedArtboardForViewport(curW, curH, stage.w, stage.h, contentRect);
      expect(layout).not.toBeNull();
      if (!layout) return;

      const nextMinX = Math.round(layout.dx + (painted.minX - layout.sx) * layout.scale);
      const nextMaxX = Math.round(layout.dx + (painted.maxX - layout.sx) * layout.scale);
      const nextMinY = Math.round(layout.dy + (painted.minY - layout.sy) * layout.scale);
      const nextMaxY = Math.round(layout.dy + (painted.maxY - layout.sy) * layout.scale);
      if (cycle >= 2) {
        expect(layout.scale).toBe(1);
        settledSizes.push({ w: nextMaxX - nextMinX + 1, h: nextMaxY - nextMinY + 1 });
      }
      curW = layout.width;
      curH = layout.height;
      painted = { minX: nextMinX, minY: nextMinY, maxX: nextMaxX, maxY: nextMaxY };
    }

    const first = settledSizes[0];
    for (const s of settledSizes) {
      expect(s.w).toBe(first.w);
      expect(s.h).toBe(first.h);
    }
  });

  it('restores saved rotationOrigin cleanly across dynamic mobile viewport ratios and cancelled touches', () => {
    let origin: RotationOriginSnapshot | null = {
      width: 960,
      height: 1984,
      layersRle: [null],
      layerHasPixels: [false],
      lineArtAlphaRle: null,
      regionMap: null,
      coloringPageId: null,
      coloringLayout: null,
      stickers: [],
    };
    let restoredSize: { w: number; h: number } | null = null;
    const fakeState = {
      activeStrokes: new Map(),
      logicalWidth: 2304,
      logicalHeight: 928,
      layers: [],
      layerCtxs: [],
      layerHasPixels: [false],
      coloring: {
        getLineArtCanvas: () => null,
        getRegionMap: () => null,
        getActivePageId: () => null,
        getPlacementLayout: () => null,
      },
      stickers: { getInstances: () => [], setInstances: () => undefined },
      registry: {},
    };
    const host = {
      state: fakeState as never,
      getRotationOrigin: () => origin,
      setRotationOrigin: (snap: RotationOriginSnapshot | null) => {
        origin = snap;
      },
      resizeArtboardWithRemap: (w: number, h: number) => {
        restoredSize = { w, h };
        fakeState.logicalWidth = w;
        fakeState.logicalHeight = h;
      },
      setZoomOne: () => undefined,
      markReplaceAllTilesDelta: () => undefined,
    };

    // Taller portrait URL bar (~1.20x vs 960/1984) restores origin then re-fits to 1056x1824 (zero pillarbox)
    const didRefit = syncRotatedArtboardOp(host, 405, 700, 'studio');
    expect(didRefit).toBe(true);
    expect(origin?.width).toBe(960);
    expect(origin?.height).toBe(1984);
    expect(restoredSize).toEqual({ w: 1056, h: 1824 });

    // Returning to matching portrait AR (405x837) restores losslessly to 960x1984 and clears origin
    const didRestore = syncRotatedArtboardOp(host, 405, 837, 'studio');
    expect(didRestore).toBe(true);
    expect(origin).toBeNull();
    expect(restoredSize).toEqual({ w: 960, h: 1984 });
  });

  it('does not mutate active stroke prevCopies during dry or wet live tail preview', () => {
    const noop = () => undefined;
    const fakeCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      save: noop,
      restore: noop,
      setTransform: noop,
      clearRect: noop,
      translate: noop,
      rotate: noop,
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      quadraticCurveTo: noop,
      roundRect: noop,
      closePath: noop,
      arc: noop,
      ellipse: noop,
      fill: noop,
      stroke: noop,
      drawImage: noop,
    } as unknown as CanvasRenderingContext2D;
    const fakePool = {
      getStrokeTileMap: () => new Map(),
    } as unknown as WetTilePool;

    const pts = [
      { x: 100, y: 100, p: 0.5, t: 0, a: 0, dt: 0 },
      { x: 160, y: 120, p: 0.5, t: 0, a: 0, dt: 16 },
    ];
    for (const isWet of [false, true]) {
      const prevCopies = new Map<number, { x: number; y: number }>([
        [0, { x: 100, y: 100 }],
        [1, { x: 220, y: 100 }],
      ]);
      const stroke: ActiveStrokeState = {
        pointerId: 1,
        slotIndex: 0,
        layerIndex: 0,
        tool: isWet ? 'marker' : 'rainbow_glitter',
        subMode: 'rainbow',
        color: '#EE3233',
        sizePx: 26,
        opacity: 1,
        seed: 7126,
        symmetry: 'mirror_x',
        symmetryCenter: { x: 160, y: 100 },
        points: pts,
        committedSegIdx: 0,
        carry: 0,
        arcDist: 0,
        dabIndex: 1,
        prevX: 100,
        prevY: 100,
        prevCopies,
        isWet,
        lockedRegionId: 0,
        clipMask: null,
      };
      renderLiveStrokePreview({
        ctx: fakeCtx,
        stroke,
        wetPool: fakePool,
        previewClipTileCtx: isWet ? fakeCtx : null,
        previewClipTileCanvas: isWet ? ({} as HTMLCanvasElement) : null,
        logicalWidth: 320,
        logicalHeight: 200,
      });
      expect(stroke.prevCopies?.get(0)).toEqual({ x: 100, y: 100 });
      expect(stroke.prevCopies?.get(1)).toEqual({ x: 220, y: 100 });
    }
  });

  it('samples exact non-origin (px, py) pixel via sampleDisplayColorOp and honors showLineArt', () => {
    const prevDoc = globalThis.document;
    const width = 40;
    const height = 40;
    const layerPixels = new Uint8ClampedArray(width * height * 4);
    const linePixels = new Uint8ClampedArray(width * height * 4);
    // Paint cobalt (#275DAD) at (25, 18) and dark outline (#2B241D) on top at (25, 18)
    const idx = (18 * width + 25) * 4;
    layerPixels.set([0x27, 0x5d, 0xad, 255], idx);
    linePixels.set([0x2b, 0x24, 0x1d, 255], idx);
    // Paint red (#EE3233) at (0, 0) to detect origin-clamping regression
    layerPixels.set([0xee, 0x32, 0x33, 255], 0);

    const layerCanvas = { width, height, _rgba: layerPixels } as unknown as HTMLCanvasElement;
    const lineCanvas = { width, height, _rgba: linePixels } as unknown as HTMLCanvasElement;

    globalThis.document = {
      createElement: () => {
        let cw = 1;
        let ch = 1;
        let rgba = new Uint8ClampedArray(4);
        let tx = 0;
        let ty = 0;
        const ctx = {
          fillStyle: '#FCF9F2',
          globalCompositeOperation: 'source-over',
          globalAlpha: 1,
          save: () => undefined,
          restore: () => undefined,
          setTransform: (_a: number, _b: number, _c: number, _d: number, e: number, f: number) => {
            tx = e;
            ty = f;
          },
          translate: (dx: number, dy: number) => {
            tx += dx;
            ty += dy;
          },
          createPattern: () => null,
          createImageData: (w: number, h: number) => ({
            width: w,
            height: h,
            data: new Uint8ClampedArray(w * h * 4),
          }),
          putImageData: () => undefined,
          fillRect: (x: number, y: number, w: number, h: number) => {
            const dx0 = Math.round(x + tx);
            const dy0 = Math.round(y + ty);
            if (
              dx0 <= 0 &&
              dy0 <= 0 &&
              dx0 + w > 0 &&
              dy0 + h > 0 &&
              ctx.globalCompositeOperation === 'source-over'
            ) {
              rgba.set([252, 249, 242, 255], 0);
            }
          },
          drawImage: (
            src: { width: number; height: number; _rgba?: Uint8ClampedArray },
            sx: number,
            sy: number,
            sw: number,
            sh: number,
            dx: number,
            dy: number
          ) => {
            if (!src._rgba) return;
            const outX = Math.round(dx + tx);
            const outY = Math.round(dy + ty);
            if (outX !== 0 || outY !== 0 || sw !== 1 || sh !== 1) return;
            const si = (sy * src.width + sx) * 4;
            if ((src._rgba[si + 3] ?? 0) > 0) {
              rgba.set(src._rgba.subarray(si, si + 4), 0);
            }
          },
          getImageData: () => ({ width: cw, height: ch, data: rgba }),
        };
        return {
          get width() {
            return cw;
          },
          set width(v: number) {
            cw = v;
            rgba = new Uint8ClampedArray(Math.max(1, cw * ch * 4));
          },
          get height() {
            return ch;
          },
          set height(v: number) {
            ch = v;
            rgba = new Uint8ClampedArray(Math.max(1, cw * ch * 4));
          },
          getContext: () => ctx,
        };
      },
    } as unknown as Document;

    try {
      const base = {
        logicalWidth: width,
        logicalHeight: height,
        activePaper: 'warm_ivory' as const,
        zoom: 1,
        panX: 0,
        panY: 0,
        layers: [layerCanvas],
        layerVisible: [true],
        layerOpacity: [1],
        layerBlendMode: ['normal' as const],
        activeStrokes: new Map<number, ActiveStrokeState>(),
        wetPool: {} as WetTilePool,
        previewClipTileCtx: null,
        previewClipTileCanvas: null,
        lineArtCanvas: lineCanvas,
        stickers: new StickerLayerManager(),
        selectedStickerId: null,
        symmetryMode: 'none' as const,
        ripples: [],
      };
      // With showLineArt: false, samples underlying cobalt layer at (25, 18) instead of (0, 0) red or ink
      expect(sampleDisplayColorOp({ ...base, showLineArt: false }, null, 25, 18, width, height)).toBe(
        '#275DAD'
      );
      // With showLineArt: true, samples visible L2 ink at (25, 18)
      expect(sampleDisplayColorOp({ ...base, showLineArt: true }, null, 25, 18, width, height)).toBe(
        '#2B241D'
      );
    } finally {
      disposePaperTextureCaches();
      globalThis.document = prevDoc;
    }
  });

  it('composites transientShapePreview at active layer z-order, opacity, and blend mode', () => {
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: () => ({
        width: 256,
        height: 256,
        getContext: () => ({
          createImageData: (w: number, h: number) => ({
            width: w,
            height: h,
            data: new Uint8ClampedArray(w * h * 4),
          }),
          putImageData: () => undefined,
          fillRect: () => undefined,
        }),
      }),
    } as unknown as Document;
    try {
      const events: string[] = [];
      const makeLayer = (tag: string) => ({ tag, width: 100, height: 100 }) as unknown as HTMLCanvasElement;
      const l0 = makeLayer('L0');
      const l1 = makeLayer('L1');
      let curAlpha = 1;
      let curOp = 'source-over';
      const stack: Array<{ a: number; op: string }> = [];
      const ctx = {
        canvas: { width: 100, height: 100 },
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        get globalAlpha() {
          return curAlpha;
        },
        set globalAlpha(v: number) {
          curAlpha = v;
        },
        get globalCompositeOperation() {
          return curOp;
        },
        set globalCompositeOperation(v: string) {
          curOp = v;
        },
        save: () => stack.push({ a: curAlpha, op: curOp }),
        restore: () => {
          const s = stack.pop();
          if (s) {
            curAlpha = s.a;
            curOp = s.op;
          }
        },
        setTransform: () => undefined,
        translate: () => undefined,
        rotate: () => undefined,
        scale: () => undefined,
        createPattern: () => null,
        fillRect: () => undefined,
        strokeRect: () => events.push('guide-box'),
        setLineDash: () => undefined,
        beginPath: () => undefined,
        ellipse: () => undefined,
        arc: () => undefined,
        fill: () => events.push(`shape:${curOp}:${curAlpha.toFixed(2)}`),
        stroke: () => undefined,
        drawImage: (src: { tag?: string }) => {
          if (src?.tag) events.push(`layer:${src.tag}:${curOp}:${curAlpha.toFixed(2)}`);
        },
      } as unknown as CanvasRenderingContext2D;

      compositeDisplayFrame({
        ctx,
        logicalWidth: 100,
        logicalHeight: 100,
        activePaper: 'warm_ivory',
        zoom: 1,
        panX: 0,
        panY: 0,
        layers: [l0, l1],
        layerVisible: [true, true],
        layerOpacity: [0.4, 1],
        layerBlendMode: ['multiply', 'normal'],
        activeStrokes: new Map(),
        wetPool: {} as WetTilePool,
        previewClipTileCtx: null,
        previewClipTileCanvas: null,
        lineArtCanvas: null,
        stickers: new StickerLayerManager(),
        selectedStickerId: null,
        symmetryMode: 'none',
        ripples: [],
        includeTransientOverlays: true,
        transientShapePreview: {
          kind: 'shape',
          id: 0,
          layerIndex: 0,
          shapeKind: 'circle',
          cx: 50,
          cy: 50,
          rx: 20,
          ry: 20,
          rotationRad: 0,
          color: '#EE3233',
          styleMode: 'fill',
          strokeWidth: 4,
        },
      });
      const l0Idx = events.indexOf('layer:L0:multiply:0.40');
      const shapeIdx = events.indexOf('shape:multiply:0.40');
      const l1Idx = events.indexOf('layer:L1:source-over:1.00');
      const guideIdx = events.indexOf('guide-box');
      expect(l0Idx).toBeGreaterThanOrEqual(0);
      expect(shapeIdx).toBeGreaterThan(l0Idx);
      expect(l1Idx).toBeGreaterThan(shapeIdx);
      expect(guideIdx).toBeGreaterThan(l1Idx);
    } finally {
      disposePaperTextureCaches();
      globalThis.document = prevDoc;
    }
  });

  it('skips outer inset border stroke on partial dirty clips and clips non-inset sub-threshold mat gaps', () => {
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: () => ({
        width: 256,
        height: 256,
        getContext: () => ({
          fillStyle: '',
          fillRect: () => undefined,
          createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: () => undefined,
        }),
      }),
    } as unknown as Document;

    try {
      const fills: string[] = [];
      const strokes: string[] = [];
      const clips: string[] = [];
      const noop = () => undefined;
      const ctx = {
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
        createPattern: () => null,
        rect: (x: number, y: number, w: number, h: number) =>
          clips.push(`rect:${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)}`),
        roundRect: () => clips.push('roundRect'),
        clip: () => clips.push('clip'),
        fillRect: () => fills.push(String(ctx.fillStyle)),
        strokeRect: noop,
        setLineDash: noop,
        beginPath: noop,
        ellipse: noop,
        arc: noop,
        fill: noop,
        stroke: () => strokes.push(String(ctx.strokeStyle)),
        drawImage: noop,
      } as unknown as CanvasRenderingContext2D;

      const baseInput = {
        ctx,
        logicalWidth: 1200,
        logicalHeight: 1600,
        displayWidth: 412,
        displayHeight: 760,
        matBgColor: '#3B342E',
        isDarkTheme: true,
        displayScale: 1,
        activePaper: 'warm_ivory' as const,
        zoom: 1,
        panX: 0,
        panY: 0,
        layers: [{ width: 1200, height: 1600 } as HTMLCanvasElement],
        layerVisible: [true],
        activeStrokes: new Map(),
        wetPool: {} as WetTilePool,
        previewClipTileCtx: null,
        previewClipTileCanvas: null,
        lineArtCanvas: null,
        stickers: new StickerLayerManager(),
        selectedStickerId: null,
        symmetryMode: 'none' as const,
        ripples: [],
      };

      const insetPartial = compositeDisplayFrame({
        ...baseInput,
        dirtyLogicalRect: { minX: 0, minY: 0, maxX: 80, maxY: 80 },
        allowPartialClip: true,
      });
      expect(insetPartial.isInset).toBe(true);
      expect(strokes).toEqual([]);

      compositeDisplayFrame(baseInput);
      expect(strokes).toHaveLength(1);

      fills.length = 0;
      clips.length = 0;
      const nonInset = compositeDisplayFrame({ ...baseInput, displayWidth: 412, displayHeight: 542 });
      expect(nonInset.isInset).toBe(false);
      expect(fills[0]).toBe('#3B342E');
      expect(clips.some((c) => c.startsWith('rect:'))).toBe(true);
      expect(clips).toContain('clip');
    } finally {
      disposePaperTextureCaches();
      globalThis.document = prevDoc;
    }
  });
});
