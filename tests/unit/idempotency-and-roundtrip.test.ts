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
import { type RotationOriginSnapshot, syncRotatedArtboardOp } from '../../src/render/rotation-expansion';
import { StickerLayerManager } from '../../src/render/sticker-layer';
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
});
