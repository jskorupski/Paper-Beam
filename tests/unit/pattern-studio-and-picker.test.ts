import { afterEach, describe, expect, it } from 'vitest';
import { MAX_TRAY_CUSTOM_PATTERNS, WET_TILE_SIZE } from '../../src/core/constants';
import { MAX_PATTERN_DAB_RADIUS_PX, PATTERN_TILE_SIZE } from '../../src/core/pattern-math';
import type { PatternAsset, StudioPreferences } from '../../src/core/types';
import type { CanvasStack } from '../../src/render/canvas-stack';
import { disposeExpandedPatternCaches, getExpandedPatternCanvas } from '../../src/render/pattern-bucket-fill';
import { stampPatternTileDab } from '../../src/render/pattern-renderer';
import { compositePatternWetTile, disposePatternWetCaches } from '../../src/render/pattern-wet-compositor';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import type { ArtworkSessionManager } from '../../src/ui/artwork-session';
import { PatternStudioModal } from '../../src/ui/pattern-maker-ui';
import { DEFAULT_PATTERN_SWATCH_ID, PatternPickerPopover } from '../../src/ui/pattern-picker-popover';
import { ensurePatternBrushArmedOp } from '../../src/ui/studio-app-bindings';
import { createStudioModals, type StudioModalsContext } from '../../src/ui/studio-modals';
import {
  installMockDomEnv,
  installSpyCanvasDoc,
  MockButtonElement,
  MockCanvasElement,
  MockDialogElement,
  MockDomElement,
  noop,
} from './canvas-test-helpers';

const makeCustomPattern = (id: string, createdAt: number): PatternAsset => ({
  id,
  createdAt,
  trayVisible: true,
  width: 16,
  height: 16,
  tiling: 'brick',
  rgbaBytes: new ArrayBuffer(16 * 16 * 4),
});

describe('Pattern Wet Compositor Expansion Cache & Wrap-Safe Dab Culling', () => {
  afterEach(() => {
    disposePatternWetCaches();
  });

  it('reuses brick & half_drop expanded canvases in compositePatternWetTile and zeroes them on disposeExpandedPatternCaches', () => {
    const { state, restore } = installSpyCanvasDoc({ defaultDim: 64 });
    try {
      const brickTile = {
        width: 32,
        height: 32,
        dataset: { patternTiling: 'brick' },
      } as unknown as HTMLCanvasElement;
      const halfDropTile = {
        width: 32,
        height: 32,
        dataset: { patternTiling: 'half_drop' },
      } as unknown as HTMLCanvasElement;
      const expBrick = getExpandedPatternCanvas(brickTile, 'brick');
      expect(getExpandedPatternCanvas(brickTile, 'brick')).toBe(expBrick);
      expect([expBrick.width, expBrick.height]).toEqual([32, 64]);

      const expDrop = getExpandedPatternCanvas(halfDropTile, 'half_drop');
      expect(getExpandedPatternCanvas(halfDropTile, 'half_drop')).toBe(expDrop);
      expect([expDrop.width, expDrop.height]).toEqual([64, 32]);

      const tileCanvas = { width: WET_TILE_SIZE, height: WET_TILE_SIZE } as HTMLCanvasElement;
      const targetCtx = {
        save: noop,
        restore: noop,
        drawImage: noop,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
      } as unknown as CanvasRenderingContext2D;

      compositePatternWetTile({
        tileCanvas,
        tx: 0,
        ty: 0,
        targetCtx,
        patternTile: brickTile,
        color: '#000',
        alpha: 1,
      });
      compositePatternWetTile({
        tileCanvas,
        tx: 1,
        ty: 0,
        targetCtx,
        patternTile: brickTile,
        color: '#000',
        alpha: 1,
      });
      expect(state.createPatternCalls).toBe(1);

      compositePatternWetTile({
        tileCanvas,
        tx: 0,
        ty: 1,
        targetCtx,
        patternTile: halfDropTile,
        color: '#000',
        alpha: 1,
      });
      expect(state.createPatternCalls).toBe(2);

      disposeExpandedPatternCaches();
      expect([expBrick.width, expBrick.height, expDrop.width, expDrop.height]).toEqual([0, 0, 0, 0]);

      const rebuilt = getExpandedPatternCanvas(brickTile, 'brick');
      expect(rebuilt).not.toBe(expBrick);
      expect([rebuilt.width, rebuilt.height]).toEqual([32, 64]);
    } finally {
      disposePatternWetCaches();
      restore();
    }
  });

  it('passes pre-computed jitterR (+1 ceil margin) to wrap culling with zero seam clipping at radius=102', () => {
    for (const tiling of ['grid', 'brick', 'half_drop', 'kaleidoscope'] as const) {
      let checkedMaxCapWrap = false;
      for (let seed = 1; seed <= 30; seed++) {
        const arcs: Array<{ x: number; y: number; r: number }> = [];
        const ctx = {
          save: noop,
          restore: noop,
          beginPath: noop,
          fill: noop,
          arc: (x: number, y: number, r: number) => arcs.push({ x, y, r }),
          fillStyle: '',
        } as unknown as CanvasRenderingContext2D;

        // At x = y = 256 - 94 = 162, even min jitterR (102*0.94 = 95.88) crosses right & bottom seams
        stampPatternTileDab(
          ctx,
          PATTERN_TILE_SIZE - 94,
          PATTERN_TILE_SIZE - 94,
          '#EE3233',
          204,
          seed,
          tiling,
          PATTERN_TILE_SIZE
        );
        const drawnR = arcs[0].r;
        expect(drawnR).toBeLessThanOrEqual(MAX_PATTERN_DAB_RADIUS_PX);
        expect(arcs.every((a) => a.r === drawnR)).toBe(true);
        expect(arcs.length).toBeGreaterThanOrEqual(4);
        expect(arcs.some((a) => a.x < 0)).toBe(true);
        expect(arcs.some((a) => a.y < 0)).toBe(true);
        if (drawnR >= 101.9) checkedMaxCapWrap = true;
      }
      expect(checkedMaxCapWrap).toBe(true);
    }

    // Jitter expanding above base radius (baseR=50 -> jitterR up to 53 at x=204 -> wraps x=-52)
    let sawExpandedWrap = false;
    for (let seed = 1; seed <= 40; seed++) {
      const arcs: Array<{ x: number; y: number; r: number }> = [];
      const ctx = {
        save: noop,
        restore: noop,
        beginPath: noop,
        fill: noop,
        arc: (x: number, y: number, r: number) => arcs.push({ x, y, r }),
        fillStyle: '',
      } as unknown as CanvasRenderingContext2D;
      stampPatternTileDab(ctx, 204, 128, '#00AEEF', 100, seed, 'grid', PATTERN_TILE_SIZE);
      if (arcs[0].r > 52) {
        expect(arcs.some((a) => a.x < 0)).toBe(true);
        sawExpandedWrap = true;
      }
    }
    expect(sawExpandedWrap).toBe(true);
  });
});

describe('PatternStudioModal Guards, StudioModals Tray Pruning & PatternPickerPopover Lifecycle', () => {
  it('guards PatternStudioModal commit on closed dialog, clears strokes/activePointerId on close/clear, blocks multi-touch, and skips overflow prune for already-visible patterns', () => {
    const shell = new MockDomElement('div');
    const dialog = new MockDialogElement();
    const drawCanvas = new MockCanvasElement();
    const previewCanvas = new MockCanvasElement();
    const clearBtn = new MockButtonElement();
    const byId = new Map<string, MockDomElement>([
      ['pattern-studio-dialog', dialog],
      ['pattern-draw-canvas', drawCanvas],
      ['pattern-tiled-preview', previewCanvas],
      ['pattern-color-row', new MockDomElement('div')],
      ['pattern-bg-row', new MockDomElement('div')],
      ['pattern-tiling-row', new MockDomElement('div')],
      ['btn-close-pattern-studio', new MockButtonElement()],
      ['btn-pattern-undo', new MockButtonElement()],
      ['btn-pattern-clear', clearBtn],
      ['btn-pattern-commit', new MockButtonElement()],
    ]);
    const env = installMockDomEnv({ width: 1280, height: 800, byId });
    try {
      const commits: string[] = [];
      const modal = new PatternStudioModal(shell as unknown as HTMLElement, {
        onCommit: (r) => commits.push(r.patternId),
        onTapFeedback: noop,
      });
      modal.open('studio');
      expect([drawCanvas.width, previewCanvas.width]).toEqual([PATTERN_TILE_SIZE, PATTERN_TILE_SIZE * 2]);

      const priv = modal as unknown as {
        activePointerId: number | null;
        strokes: unknown[];
        commitCurrentPattern: () => void;
      };
      drawCanvas.dispatchEvent(
        Object.assign(new Event('pointerdown'), { pointerId: 1, button: 0, clientX: 40, clientY: 40 })
      );
      drawCanvas.dispatchEvent(
        Object.assign(new Event('pointerdown'), { pointerId: 2, button: 0, clientX: 90, clientY: 90 })
      );
      expect(priv.activePointerId).toBe(1);
      env.winTarget.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 1 }));
      expect(priv.strokes).toHaveLength(1);

      drawCanvas.dispatchEvent(
        Object.assign(new Event('pointerdown'), { pointerId: 3, button: 0, clientX: 50, clientY: 50 })
      );
      expect(priv.activePointerId).toBe(3);
      clearBtn.dispatchEvent(new Event('click'));
      expect([priv.activePointerId, priv.strokes.length]).toEqual([null, 0]);

      drawCanvas.dispatchEvent(
        Object.assign(new Event('pointerdown'), { pointerId: 4, button: 0, clientX: 60, clientY: 60 })
      );
      env.winTarget.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 4 }));
      expect(priv.strokes).toHaveLength(1);
      modal.close();
      expect([priv.strokes.length, drawCanvas.width, previewCanvas.width]).toEqual([0, 0, 0]);
      priv.commitCurrentPattern();
      expect(commits).toHaveLength(0);

      // createStudioModals skips pruneOverflowCustomPatterns(23) when patternId is already visible in tray
      for (const [id, el] of [
        ['coloring-picker-dialog', new MockDialogElement()],
        ['coloring-pages-grid', new MockDomElement('div')],
        ['btn-close-coloring-picker', new MockButtonElement()],
        ['fold-studio-dialog', new MockDialogElement()],
        ['fold-preview-canvas', new MockCanvasElement()],
        ['fold-mode-tabs', new MockDomElement('div')],
        ['fold-punch-row', new MockDomElement('div')],
        ['fold-paper-row', new MockDomElement('div')],
        ['btn-fold-scissors', new MockButtonElement()],
        ['btn-fold-undo', new MockButtonElement()],
        ['btn-fold-commit', new MockButtonElement()],
        ['btn-close-fold-studio', new MockButtonElement()],
        ['symmetry-popover-grid', new MockDomElement('div')],
        ['sticker-studio-drawer', new MockDomElement('section')],
        ['sticker-pack-pane', new MockDomElement('div')],
        ['sticker-own-pane', new MockDomElement('div')],
        ['btn-sticker-tab-pack', new MockButtonElement()],
        ['btn-sticker-tab-own', new MockButtonElement()],
        ['sticker-theme-tabs', new MockDomElement('div')],
        ['sticker-gallery-grid', new MockDomElement('div')],
        ['sticker-draw-canvas', new MockCanvasElement()],
        ['sticker-color-row', new MockDomElement('div')],
        ['btn-sticker-clear', new MockButtonElement()],
        ['btn-sticker-commit', new MockButtonElement()],
        ['btn-close-sticker-studio', new MockButtonElement()],
        ['gallery-dialog', new MockDialogElement()],
        ['gallery-dialog-card', new MockDomElement('div')],
        ['replay-dialog', new MockDialogElement()],
        ['replay-dialog-card', new MockDomElement('div')],
        ['btn-parent-gate', new MockButtonElement()],
        ['parent-gate-dialog', new MockDialogElement()],
        ['parent-gate-card', new MockDomElement('div')],
      ] as const) {
        byId.set(id, el);
      }

      const pruneCalls: number[] = [];
      const visiblePatterns: PatternAsset[] = [];
      const bundle = createStudioModals({
        shell: shell as unknown as HTMLElement,
        stack: {
          setActivePattern: noop,
          stickers: { getInstances: () => [], getTrayCustomAssets: () => [] },
        },
        db: { savePatternAsset: async () => undefined },
        session: {
          getVisibleCustomPatterns: () => visiblePatterns,
          pruneOverflowCustomPatterns: (cap: number) => pruneCalls.push(cap),
          trackAssetSave: (_p: Promise<void>, pat?: PatternAsset) => {
            if (pat && !visiblePatterns.some((x) => x.id === pat.id)) visiblePatterns.push(pat);
          },
          ensureCustomAssetsHydrated: async () => undefined,
        },
        sound: { playButtonTap: noop, playBucketPop: noop, playBrushFoley: noop },
        haptics: { trigger: noop },
        getPrefs: () => ({
          ...createDefaultPreferences(),
          tier: 'studio' as const,
          activeTool: 'pattern_brush' as const,
        }),
        syncToolUi: noop,
        renderSwatches: noop,
      } as unknown as StudioModalsContext);
      const patStudio = bundle.patternStudio as unknown as {
        onCommit: (r: { patternId: string; starterId: null; tiling: 'brick'; asset: PatternAsset }) => void;
      };
      const p1 = makeCustomPattern('pat-custom-dup', 100);
      patStudio.onCommit({ patternId: p1.id, starterId: null, tiling: 'brick', asset: p1 });
      expect(pruneCalls).toEqual([MAX_TRAY_CUSTOM_PATTERNS - 1]);
      patStudio.onCommit({ patternId: p1.id, starterId: null, tiling: 'brick', asset: p1 });
      expect(pruneCalls).toEqual([MAX_TRAY_CUSTOM_PATTERNS - 1]);
    } finally {
      env.restore();
    }
  });

  it('refreshes phone-portrait <-> phone-landscape 8<->12 pageSize, validates stale lastUsedPatternId, preserves manual page turn across async hydration, clamps stepPage, and zeroes grid canvases', async () => {
    const shell = new MockDomElement('div');
    const brushPopover = new MockDomElement('div');
    brushPopover.id = 'brush-popover';
    const scrollBody = new MockDomElement('div');
    scrollBody.classList.add('brush-scroll-body');
    brushPopover.appendChild(scrollBody);

    const byId = new Map<string, MockDomElement>([['brush-popover', brushPopover]]);
    const env = installMockDomEnv({ width: 390, height: 844, byId });
    try {
      let customPatterns: PatternAsset[] = [];
      let resolveHydrate: () => void = noop;
      const picker = new PatternPickerPopover(shell as unknown as HTMLElement, {
        getActivePatternId: () => 'pat-polka',
        getCustomPatterns: () => customPatterns,
        ensureCustomPatternsHydrated: () =>
          new Promise<void>((r) => {
            resolveHydrate = r;
          }),
        onSelectPattern: noop,
        onSelectSolidColor: noop,
        onOpenPatternMaker: noop,
      });

      const prefs: StudioPreferences = {
        ...createDefaultPreferences(),
        tier: 'studio',
        activeTool: 'pattern_brush',
      };

      picker.onBrushPopoverOpen(prefs, 'pat-polka');
      const grid = byId.get('brush-pattern-grid');
      const indicator = byId.get('brush-pattern-page-indicator');
      const prevBtn = byId.get('btn-pattern-page-prev') as MockButtonElement | undefined;
      const nextBtn = byId.get('btn-pattern-page-next') as MockButtonElement | undefined;
      expect(grid?.querySelectorAll('.brush-pattern-card')).toHaveLength(8);
      expect([indicator?.textContent, prevBtn?.disabled, nextBtn?.disabled]).toEqual(['1 / 2', true, false]);

      // Clamp Prev at 0 and Next at totalPages - 1
      prevBtn?.dispatchEvent(new Event('click'));
      expect(indicator?.textContent).toBe('1 / 2');
      nextBtn?.dispatchEvent(new Event('click'));
      expect([indicator?.textContent, nextBtn?.disabled]).toEqual(['2 / 2', true]);
      nextBtn?.dispatchEvent(new Event('click'));
      expect(indicator?.textContent).toBe('2 / 2');

      // Async hydration adds 5 patterns (18 total -> 3 pages): preserves manual Page 2 turn
      customPatterns = Array.from({ length: 5 }, (_, i) => makeCustomPattern(`pat-c-${i}`, 1000 + i));
      resolveHydrate?.();
      await Promise.resolve();
      await Promise.resolve();
      expect(indicator?.textContent).toBe('2 / 3');

      // Phone rotation 390x844 <-> 844x390 refreshes 8 <-> 12 cards per page
      env.setViewport(844, 390);
      picker.sync(prefs, 'pat-polka');
      expect(grid?.querySelectorAll('.brush-pattern-card')).toHaveLength(12);
      expect(indicator?.textContent).toBe('1 / 2');
      env.setViewport(390, 844);
      picker.sync(prefs, 'pat-polka');
      expect(grid?.querySelectorAll('.brush-pattern-card')).toHaveLength(8);

      // releaseGridCanvases zeroes thumb canvases and empties grid
      const thumbs = (grid?.querySelectorAll('canvas') ?? []) as MockCanvasElement[];
      expect(thumbs.length).toBeGreaterThan(0);
      picker.releaseGridCanvases();
      expect(thumbs.every((c) => c.width === 0 && c.height === 0)).toBe(true);
      expect(grid?.childElementCount).toBe(0);

      // ensurePatternBrushArmedOp resets stale lastUsedPatternId after backup restore
      picker.sync(prefs, 'pat-stale-from-backup');
      const armed: Array<[string | null, PatternAsset | undefined]> = [];
      ensurePatternBrushArmedOp(
        prefs,
        {
          getActivePatternId: () => null,
          setActivePattern: (id: string | null, asset?: PatternAsset) => armed.push([id, asset]),
        } as unknown as CanvasStack,
        picker,
        { getVisibleCustomPatterns: () => customPatterns } as unknown as ArtworkSessionManager
      );
      expect(picker.getLastUsedPatternId()).toBe(DEFAULT_PATTERN_SWATCH_ID);
      expect(armed).toEqual([[DEFAULT_PATTERN_SWATCH_ID, undefined]]);
    } finally {
      env.restore();
    }
  });
});
