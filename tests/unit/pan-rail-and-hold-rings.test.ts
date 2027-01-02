import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoredArtworkMeta } from '../../src/core/types';
import { HOLD_MOVE_CANCEL_PX } from '../../src/input/hold-ring';
import { bindTactileButtonTap } from '../../src/input/tactile-tap';
import type { CanvasStack } from '../../src/render/canvas-stack';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import type { StudioDatabase } from '../../src/storage/studio-db';
import { GALLERY_DELETE_HOLD_MS, GalleryView } from '../../src/ui/gallery-view';
import { PanRailController } from '../../src/ui/pan-rail-controller';
import { PARENT_HOLD_DURATION_MS, ParentGateModal } from '../../src/ui/parent-gate-modal';
import { TIER_HOLD_MS, TierController } from '../../src/ui/tier-controller';

function mkEvt(type: string, extra: Record<string, unknown> = {}) {
  return Object.assign(new Event(type, { bubbles: true, cancelable: true }), extra);
}

function createRafQueue() {
  let nextId = 1;
  const map = new Map<number, FrameRequestCallback>();
  return {
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      const id = nextId++;
      map.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      map.delete(id);
    },
    flushOne: (now = 0) => {
      const next = map.entries().next();
      if (next.done) return false;
      const [id, cb] = next.value;
      map.delete(id);
      cb(now);
      return true;
    },
    pendingCount: () => map.size,
  };
}

class DomStub extends EventTarget {
  id = '';
  className = '';
  hidden = false;
  isConnected = true;
  offsetParent: unknown = {};
  textContent = '';
  type = '';
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: DomStub[] = [];
  parentElement: DomStub | null = null;
  styleVals = new Map<string, string>();
  style = {
    display: '',
    setProperty: (k: string, v: string) => {
      this.styleVals.set(k, v);
      if (k === 'display') this.style.display = v;
    },
    removeProperty: (k: string) => {
      this.styleVals.delete(k);
      if (k === 'display') this.style.display = '';
    },
    getPropertyValue: (k: string) => this.styleVals.get(k) ?? '',
  };
  private classes = new Set<string>();
  classList = {
    add: (...c: string[]) => {
      for (const x of c) this.classes.add(x);
    },
    remove: (...c: string[]) => {
      for (const x of c) this.classes.delete(x);
    },
    toggle: (c: string, force?: boolean) => {
      const next = force ?? !this.classes.has(c);
      if (next) this.classes.add(c);
      else this.classes.delete(c);
      return next;
    },
    contains: (c: string) => this.classes.has(c),
  };
  set innerHTML(_v: string) {
    this.children = [];
  }
  appendChild<T extends DomStub>(child: T): T {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  append(...nodes: DomStub[]): void {
    for (const n of nodes) this.appendChild(n);
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
    if (k === 'class') this.className = v;
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  closest(sel: string): DomStub | null {
    let cur: DomStub | null = this;
    while (cur) {
      if (sel === '[hidden]' && cur.hidden) return cur;
      if (sel === 'dialog[open]' && cur instanceof DialogStub && cur.open) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelector(sel: string): DomStub | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  querySelectorAll(sel: string): DomStub[] {
    const out: DomStub[] = [];
    const walk = (n: DomStub) => {
      for (const c of n.children) {
        if (sel.startsWith('.') && c.className.split(/\s+/).includes(sel.slice(1))) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  setPointerCapture(): void {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 120, bottom: 120, width: 120, height: 120 };
  }
  focus(): void {}
}

class ButtonStub extends DomStub {}
class DialogStub extends DomStub {
  open = false;
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
  }
}

describe('PanRailController, Tactile Tap Guards & Timed Hold Rings', () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevGcs = globalThis.getComputedStyle;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevBtnEl = globalThis.HTMLButtonElement;
  const prevDlgEl = globalThis.HTMLDialogElement;

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (prevWin !== undefined) globalThis.window = prevWin;
    if (prevDoc !== undefined) globalThis.document = prevDoc;
    if (prevGcs !== undefined) globalThis.getComputedStyle = prevGcs;
    if (prevHtmlEl !== undefined) globalThis.HTMLElement = prevHtmlEl;
    if (prevBtnEl !== undefined) globalThis.HTMLButtonElement = prevBtnEl;
    if (prevDlgEl !== undefined) globalThis.HTMLDialogElement = prevDlgEl;
  });

  it('exercises PanRailController scrubbing, unhiding both rails before measuring trackSpanH, blur/visibility/lostcapture, keyboard, gesture lock, and strokeActive block', () => {
    const winTarget = new EventTarget();
    const docTarget = new EventTarget();
    let docHidden = false;
    globalThis.window = Object.assign(winTarget, {
      innerWidth: 1920,
      innerHeight: 1080,
      matchMedia: () => ({ matches: false }),
    }) as unknown as Window & typeof globalThis;
    globalThis.getComputedStyle = (() => ({
      paddingLeft: '0px',
      paddingRight: '0px',
      paddingTop: '0px',
      paddingBottom: '0px',
    })) as unknown as typeof getComputedStyle;

    const gridW = 600;
    const gridH = 450;
    const slot = 32;
    let railHTrackReadWhileVHidden = false;

    const railH = new DomStub();
    railH.hidden = true;
    const railV = new DomStub();
    railV.hidden = true;
    const thumbH = new DomStub();
    const thumbV = new DomStub();

    // Dynamic trackH width shrinks from 600 -> 568 once railV is unhidden; verify railV is unhidden BEFORE measure!
    const trackH = new DomStub();
    trackH.getBoundingClientRect = () => ({
      left: 100,
      top: 450,
      width: 400,
      height: 24,
      right: 500,
      bottom: 474,
    });
    Object.defineProperties(trackH, {
      clientWidth: {
        configurable: true,
        get: () => {
          if (railV.hidden) railHTrackReadWhileVHidden = true;
          return railV.hidden ? gridW : gridW - slot;
        },
      },
      clientHeight: { configurable: true, get: () => 24 },
    });
    const trackV = new DomStub();
    trackV.getBoundingClientRect = () => ({
      left: 600,
      top: 50,
      width: 24,
      height: 360,
      right: 624,
      bottom: 410,
    });
    Object.defineProperties(trackV, {
      clientWidth: { configurable: true, get: () => 24 },
      clientHeight: { configurable: true, get: () => (railH.hidden ? gridH : gridH - slot) },
    });
    thumbH.getBoundingClientRect = () => ({
      left: 220,
      top: 450,
      width: 100,
      height: 24,
      right: 320,
      bottom: 474,
    });
    thumbV.getBoundingClientRect = () => ({
      left: 600,
      top: 150,
      width: 24,
      height: 100,
      right: 624,
      bottom: 250,
    });
    railH.querySelector = () => trackH;
    railV.querySelector = () => trackV;

    const byId: Record<string, DomStub> = {
      'pan-rail-h': railH,
      'pan-rail-v': railV,
      'pan-thumb-h': thumbH,
      'pan-thumb-v': thumbV,
    };
    Object.assign(docTarget, {
      body: new DomStub(),
      getElementById: (id: string) => byId[id] ?? null,
    });
    Object.defineProperty(docTarget, 'hidden', { configurable: true, get: () => docHidden });
    globalThis.document = docTarget as unknown as Document;

    let zoom = 2.0;
    let panX = 0;
    let panY = 0;
    let tapFeedbackCount = 0;
    const stack = {
      getDimensions: () => ({ width: 1600, height: 1200 }),
      getZoom: () => zoom,
      getPan: () => ({ x: panX, y: panY }),
      setZoom: (z: number, px: number, py: number) => {
        zoom = z;
        panX = px;
        panY = py;
      },
    } as unknown as CanvasStack;

    const shell = new DomStub();
    shell.dataset.strokeActive = 'false';
    const grid = new DomStub();
    grid.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: gridW,
      height: gridH,
      right: gridW,
      bottom: gridH,
    });

    const ctrl = new PanRailController(
      shell as unknown as HTMLElement,
      grid as unknown as HTMLElement,
      grid as unknown as HTMLElement,
      stack,
      { onTapFeedback: () => (tapFeedbackCount += 1) }
    );

    // 1. Both rails unhidden BEFORE measuring trackSpanH
    expect(ctrl.sync()).toBe(true);
    expect(railH.hidden).toBe(false);
    expect(railV.hidden).toBe(false);
    expect(railHTrackReadWhileVHidden).toBe(false);
    // Mid-pan (norm=0.5) on 568px shrunk span yields tx ~139.3px (not ~147.1px from stale unshrunk 600px)
    const txInitial = Number.parseFloat(thumbH.style.getPropertyValue('--thumb-tx'));
    expect(txInitial).toBeCloseTo(139.3, 1);
    expect(txInitial).toBeLessThan(145);

    // 2. Grab ON thumb preserves grab offset (norm = (250 - 30 - 100) / 300 = 0.4), dragging moves smoothly
    railH.dispatchEvent(
      mkEvt('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 250, clientY: 460 })
    );
    expect(railH.classList.contains('is-dragging')).toBe(true);
    const panOnThumbGrab = panX;
    expect(panOnThumbGrab).toBeGreaterThan(0); // norm=0.4 -> positive panX

    // Simultaneous H/V lock: railV pointerdown ignored while scrubbing H
    const panYBeforeV = panY;
    railV.dispatchEvent(
      mkEvt('pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 612, clientY: 320 })
    );
    expect(railV.classList.contains('is-dragging')).toBe(false);
    expect(panY).toBe(panYBeforeV);

    winTarget.dispatchEvent(
      mkEvt('pointermove', { pointerId: 1, pointerType: 'mouse', clientX: 310, clientY: 460 })
    );
    expect(panX).toBeLessThan(panOnThumbGrab); // norm=0.6 -> negative panX

    // window blur releases .is-dragging & activeScrubAxis
    winTarget.dispatchEvent(new Event('blur'));
    expect(railH.classList.contains('is-dragging')).toBe(false);

    // Track jump click outside thumb (clientX=350 -> norm=(350-50-100)/300 = 0.6667) jumps immediately
    railH.dispatchEvent(
      mkEvt('pointerdown', { pointerId: 3, pointerType: 'mouse', button: 0, clientX: 350, clientY: 460 })
    );
    const panAfterTrackJump = panX;
    expect(panAfterTrackJump).toBeLessThan(-100);
    // Mouse lostpointercapture ends drag cleanly
    railH.dispatchEvent(mkEvt('lostpointercapture', { pointerId: 3, pointerType: 'mouse' }));
    expect(railH.classList.contains('is-dragging')).toBe(false);

    // 3. Touch & pen Safari lostpointercapture(0,0) ignored; visibilitychange(hidden) releases drag
    railV.dispatchEvent(
      mkEvt('pointerdown', { pointerId: 5, pointerType: 'touch', clientX: 612, clientY: 200 })
    );
    expect(railV.classList.contains('is-dragging')).toBe(true);
    railV.dispatchEvent(
      mkEvt('lostpointercapture', { pointerId: 5, pointerType: 'touch', clientX: 0, clientY: 0 })
    );
    expect(railV.classList.contains('is-dragging')).toBe(true);
    winTarget.dispatchEvent(
      mkEvt('pointermove', { pointerId: 5, pointerType: 'touch', clientX: 612, clientY: 290 })
    );
    expect(panY).not.toBe(panYBeforeV);

    docHidden = true;
    docTarget.dispatchEvent(new Event('visibilitychange'));
    expect(railV.classList.contains('is-dragging')).toBe(false);
    docHidden = false;

    railV.dispatchEvent(
      mkEvt('pointerdown', { pointerId: 6, pointerType: 'pen', clientX: 612, clientY: 200 })
    );
    railV.dispatchEvent(
      mkEvt('lostpointercapture', { pointerId: 6, pointerType: 'pen', clientX: 0, clientY: 0 })
    );
    expect(railV.classList.contains('is-dragging')).toBe(true);
    winTarget.dispatchEvent(
      mkEvt('pointerup', { pointerId: 6, pointerType: 'pen', clientX: 612, clientY: 200 })
    );
    expect(railV.classList.contains('is-dragging')).toBe(false);

    // 4. Keyboard Arrow / Home / End on both rails
    panX = 0;
    panY = 0;
    railH.dispatchEvent(mkEvt('keydown', { key: 'ArrowRight' }));
    expect(panX).toBeLessThan(0);
    railH.dispatchEvent(mkEvt('keydown', { key: 'ArrowLeft' }));
    expect(panX).toBeCloseTo(0, 5);
    railH.dispatchEvent(mkEvt('keydown', { key: 'Home' }));
    expect(panX).toBeGreaterThan(300);
    railH.dispatchEvent(mkEvt('keydown', { key: 'End' }));
    expect(panX).toBeLessThan(-300);

    railV.dispatchEvent(mkEvt('keydown', { key: 'ArrowDown' }));
    expect(panY).toBeLessThan(0);
    railV.dispatchEvent(mkEvt('keydown', { key: 'ArrowUp' }));
    expect(panY).toBeCloseTo(0, 5);
    railV.dispatchEvent(mkEvt('keydown', { key: 'Home' }));
    expect(panY).toBeGreaterThan(200);
    railV.dispatchEvent(mkEvt('keydown', { key: 'End' }));
    expect(panY).toBeLessThan(-200);

    // 5. strokeActive === 'true' blocks pointerdown and keyboard scrubbing
    shell.dataset.strokeActive = 'true';
    const lockedPanX = panX;
    const lockedTaps = tapFeedbackCount;
    railH.dispatchEvent(
      mkEvt('pointerdown', { pointerId: 8, pointerType: 'mouse', button: 0, clientX: 250, clientY: 460 })
    );
    railH.dispatchEvent(mkEvt('keydown', { key: 'Home' }));
    expect(railH.classList.contains('is-dragging')).toBe(false);
    expect(panX).toBe(lockedPanX);
    expect(tapFeedbackCount).toBe(lockedTaps);
    shell.dataset.strokeActive = 'false';

    // 6. setGestureActive(true) locks rail visibility across zoom->1 until setGestureActive(false) syncs
    ctrl.setGestureActive(true);
    zoom = 1.0;
    panX = 0;
    panY = 0;
    expect(ctrl.sync()).toBe(false);
    expect(railH.hidden).toBe(false);
    expect(railV.hidden).toBe(false);
    ctrl.setGestureActive(false);
    expect(railH.hidden).toBe(true);
    expect(railV.hidden).toBe(true);

    ctrl.dispose();
  });

  it('hardens bindTactileButtonTap against strokeActive click bypass, >12px drag-cancel clicks, concurrent 2nd-finger guard wipes, and stale pen leave', () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    const shell = new DomStub();
    shell.dataset.strokeActive = 'false';
    const btn = new ButtonStub();
    let count = 0;
    bindTactileButtonTap(btn as unknown as HTMLButtonElement, shell as unknown as HTMLElement, () => {
      count += 1;
    });

    // 1. Direct click while strokeActive === 'true' is suppressed
    shell.dataset.strokeActive = 'true';
    btn.dispatchEvent(mkEvt('click', { detail: 1, clientX: 40, clientY: 40 }));
    expect(count).toBe(0);

    // Touch starts before strokeActive, strokeActive flips true before pointerup -> suppresses pointerup & trailing ghost click
    shell.dataset.strokeActive = 'false';
    btn.dispatchEvent(mkEvt('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 40, clientY: 40 }));
    shell.dataset.strokeActive = 'true';
    btn.dispatchEvent(mkEvt('pointerup', { pointerId: 1, pointerType: 'touch', clientX: 40, clientY: 40 }));
    shell.dataset.strokeActive = 'false';
    const trailingAfterStroke = mkEvt('click', { detail: 1, clientX: 40, clientY: 40 });
    shell.dispatchEvent(trailingAfterStroke);
    if (!trailingAfterStroke.defaultPrevented) btn.dispatchEvent(trailingAfterStroke);
    expect(trailingAfterStroke.defaultPrevented).toBe(true);
    expect(count).toBe(0);

    // 2. > 12px drag-cancel suppresses BOTH pointerup and trailing synthetic click
    vi.advanceTimersByTime(500);
    btn.dispatchEvent(mkEvt('pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 40, clientY: 40 }));
    btn.dispatchEvent(mkEvt('pointerup', { pointerId: 2, pointerType: 'touch', clientX: 56, clientY: 40 }));
    const dragGhostClick = mkEvt('click', { detail: 1, clientX: 56, clientY: 40 });
    shell.dispatchEvent(dragGhostClick);
    if (!dragGhostClick.defaultPrevented) btn.dispatchEvent(dragGhostClick);
    expect(dragGhostClick.defaultPrevented).toBe(true);
    expect(count).toBe(0);

    // 3. Concurrent 2nd finger pointerdown within <= 40px does NOT wipe ghost-click guard
    vi.advanceTimersByTime(500);
    btn.dispatchEvent(mkEvt('pointerdown', { pointerId: 3, pointerType: 'touch', clientX: 40, clientY: 40 }));
    btn.dispatchEvent(mkEvt('pointerup', { pointerId: 3, pointerType: 'touch', clientX: 40, clientY: 40 }));
    expect(count).toBe(1);
    shell.dispatchEvent(
      mkEvt('pointerdown', { pointerId: 4, pointerType: 'touch', clientX: 65, clientY: 40 })
    );
    const guardedGhost = mkEvt('click', { detail: 1, clientX: 42, clientY: 40 });
    shell.dispatchEvent(guardedGhost);
    expect(guardedGhost.defaultPrevented).toBe(true);

    // 4. Stale pen pointerleave clears activePointerId (matching pointerId only)
    vi.advanceTimersByTime(500);
    btn.dispatchEvent(mkEvt('pointerdown', { pointerId: 9, pointerType: 'pen', clientX: 40, clientY: 40 }));
    btn.dispatchEvent(mkEvt('pointerleave', { pointerId: 10, pointerType: 'pen' }));
    btn.dispatchEvent(mkEvt('pointerleave', { pointerId: 9, pointerType: 'pen' }));
    btn.dispatchEvent(mkEvt('pointerup', { pointerId: 9, pointerType: 'pen', clientX: 40, clientY: 40 }));
    expect(count).toBe(1);
  });

  it('cancels all 3 timed hold rings (0.8s Tier, 1.5s Gallery Delete, 2.0s Parent Gate) on blur, visibilitychange, lostcapture, strokeActive, hidden ancestor, pointerId leave, and Tier drift', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    const raf = createRafQueue();
    const winTarget = new EventTarget();
    const docTarget = new EventTarget();
    let docHidden = false;

    globalThis.HTMLElement = DomStub as unknown as typeof HTMLElement;
    globalThis.HTMLButtonElement = ButtonStub as unknown as typeof HTMLButtonElement;
    globalThis.HTMLDialogElement = DialogStub as unknown as typeof HTMLDialogElement;
    globalThis.window = Object.assign(winTarget, {
      innerWidth: 1024,
      innerHeight: 768,
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame: raf.requestAnimationFrame,
      cancelAnimationFrame: raf.cancelAnimationFrame,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      getComputedStyle: () => ({ backgroundColor: '#ffffff' }),
    }) as unknown as Window & typeof globalThis;

    const shell = new DomStub();
    shell.dataset.strokeActive = 'false';

    // Tier DOM
    const tierHost = new DomStub();
    const tierBtn = new ButtonStub();
    tierBtn.id = 'btn-tier';
    tierHost.appendChild(tierBtn);
    const tierDialog = new DialogStub();
    tierDialog.id = 'tier-dialog';
    const tierCard = new DomStub();
    tierCard.id = 'tier-dialog-card';

    // Gallery DOM
    const galleryDialog = new DialogStub();
    galleryDialog.id = 'gallery-dialog';
    const galleryCard = new DomStub();
    galleryCard.id = 'gallery-dialog-card';
    galleryDialog.appendChild(galleryCard);

    // Parent Gate DOM
    const parentHost = new DomStub();
    const parentBtn = new ButtonStub();
    parentBtn.id = 'btn-parent-gate';
    parentHost.appendChild(parentBtn);
    const parentDialog = new DialogStub();
    parentDialog.id = 'parent-gate-dialog';
    const parentCard = new DomStub();
    parentCard.id = 'parent-gate-card';

    const byId: Record<string, DomStub> = {
      'app-shell': shell,
      'btn-tier': tierBtn,
      'tier-dialog': tierDialog,
      'tier-dialog-card': tierCard,
      'gallery-dialog': galleryDialog,
      'gallery-dialog-card': galleryCard,
      'btn-parent-gate': parentBtn,
      'parent-gate-dialog': parentDialog,
      'parent-gate-card': parentCard,
    };

    Object.assign(docTarget, {
      body: new DomStub(),
      documentElement: new DomStub(),
      getElementById: (id: string) => byId[id] ?? null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag: string) => {
        if (tag === 'button') return new ButtonStub();
        if (tag === 'dialog') return new DialogStub();
        return new DomStub();
      },
      createElementNS: () => new DomStub(),
    });
    Object.defineProperty(docTarget, 'hidden', { configurable: true, get: () => docHidden });
    globalThis.document = docTarget as unknown as Document;

    const prefs = createDefaultPreferences();
    new TierController(shell as unknown as HTMLElement, {
      getPrefs: () => prefs,
      onSwitchTier: () => undefined,
      onSelectBrushSizePx: () => undefined,
      onSelectOpacity: () => undefined,
      onSelectColorHex: () => undefined,
      onSaveCustomSwatch: () => undefined,
      getLayersInfo: () => ({ count: 1, activeIndex: 0, visibility: [true] }),
      onSelectLayer: () => undefined,
      onToggleLayerVisibility: () => undefined,
      onReorderLayer: () => undefined,
      closePopovers: () => undefined,
      onTapFeedback: () => undefined,
      onLockedTierBump: () => undefined,
    });

    const deletedIds: string[] = [];
    const sampleArt: StoredArtworkMeta = {
      id: 'art-hold-1',
      createdAt: 100,
      updatedAt: 200,
      width: 1200,
      height: 1600,
      layerCount: 1,
      paperId: 'warm_ivory',
      referencedAssetIds: [],
      thumbnailBytes: new ArrayBuffer(0),
      compositeBytes: new ArrayBuffer(0),
    };
    const gallery = new GalleryView(shell as unknown as HTMLElement, {
      db: {
        listArtworks: async () => [sampleArt],
        softDeleteArtwork: async (id: string) => {
          deletedIds.push(id);
          return true;
        },
        restoreArtwork: async () => true,
        duplicateArtwork: async () => null,
      } as unknown as StudioDatabase,
      onOpenArtwork: async () => undefined,
      onPlayReplay: async () => undefined,
      onNewSheet: async () => undefined,
      onTapFeedback: () => undefined,
      onDeletedArtwork: () => undefined,
      onRestoredArtwork: () => undefined,
    });
    await gallery.open();
    const galleryDelBtn = galleryCard.querySelector('.gallery-delete-btn');
    expect(galleryDelBtn).not.toBeNull();
    if (!galleryDelBtn) return;

    new ParentGateModal(shell as unknown as HTMLElement, {
      db: {
        getStorageEstimate: async () => ({ usageBytes: 0, quotaBytes: 0, ratio: 0 }),
      } as unknown as StudioDatabase,
      getPrefs: () => prefs,
      getActiveCanvas: () => ({}) as HTMLCanvasElement,
      onUpdatePrefs: () => undefined,
      onExportBackup: async () => '{}',
      onImportBackup: async () => ({ ok: true, artworks: 0, stickers: 0, patterns: 0 }),
      onTapFeedback: () => undefined,
    });

    // Helper verifying EVERY shared interruption guard on a given hold ring target
    const verifyRingInterrupts = (spec: {
      name: string;
      btn: DomStub;
      ancestor: DomStub;
      durationMs: number;
      didComplete: () => boolean;
      resetComplete: () => void;
    }) => {
      const startHold = (pid: number) => {
        spec.btn.dispatchEvent(
          mkEvt('pointerdown', { pointerId: pid, pointerType: 'touch', clientX: 50, clientY: 50 })
        );
        expect(spec.btn.classList.contains('is-holding'), `${spec.name} holding`).toBe(true);
      };

      const finishAndAssertCanceled = (pid: number, reason: string) => {
        expect(spec.btn.classList.contains('is-holding'), `${spec.name} ${reason}`).toBe(false);
        expect(spec.btn.style.getPropertyValue('--hold-deg')).toBe('0deg');
        vi.advanceTimersByTime(spec.durationMs + 100);
        raf.flushOne();
        spec.btn.dispatchEvent(
          mkEvt('pointerup', { pointerId: pid, pointerType: 'touch', clientX: 50, clientY: 50 })
        );
        expect(spec.didComplete(), `${spec.name} must not complete after ${reason}`).toBe(false);
      };

      // 1. window.blur
      startHold(10);
      winTarget.dispatchEvent(new Event('blur'));
      finishAndAssertCanceled(10, 'blur');

      // 2. visibilitychange(hidden)
      startHold(11);
      docHidden = true;
      docTarget.dispatchEvent(new Event('visibilitychange'));
      docHidden = false;
      finishAndAssertCanceled(11, 'visibilitychange');

      // 3. lostpointercapture (ignores mismatching pointerId, cancels on active pointerId)
      startHold(12);
      spec.btn.dispatchEvent(mkEvt('lostpointercapture', { pointerId: 999 }));
      expect(spec.btn.classList.contains('is-holding')).toBe(true);
      spec.btn.dispatchEvent(mkEvt('lostpointercapture', { pointerId: 12 }));
      finishAndAssertCanceled(12, 'lostpointercapture');

      // 4. mid-hold strokeActive === 'true' cancels on rAF tick
      startHold(13);
      shell.dataset.strokeActive = 'true';
      raf.flushOne();
      shell.dataset.strokeActive = 'false';
      finishAndAssertCanceled(13, 'strokeActive');

      // 5. hidden ancestor ([hidden]) cancels mid-hold on rAF tick
      startHold(14);
      spec.ancestor.hidden = true;
      raf.flushOne();
      spec.ancestor.hidden = false;
      finishAndAssertCanceled(14, 'hidden-ancestor');

      // 6. pointerId-checked pointerleave (other pointerId ignored; active pointerId cancels)
      startHold(15);
      spec.btn.dispatchEvent(mkEvt('pointerleave', { pointerId: 999 }));
      expect(spec.btn.classList.contains('is-holding')).toBe(true);
      spec.btn.dispatchEvent(mkEvt('pointerleave', { pointerId: 15 }));
      finishAndAssertCanceled(15, 'pointerleave');

      // 7. Full continuous hold completes cleanly
      startHold(16);
      vi.advanceTimersByTime(spec.durationMs + 20);
      raf.flushOne();
      expect(spec.didComplete(), `${spec.name} should complete after ${spec.durationMs}ms`).toBe(true);
      spec.resetComplete();
    };

    // Tier drift > 28px cancels while <= 28px stays holding
    tierBtn.dispatchEvent(
      mkEvt('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 50 })
    );
    tierBtn.dispatchEvent(
      mkEvt('pointermove', {
        pointerId: 1,
        pointerType: 'touch',
        clientX: 50 + HOLD_MOVE_CANCEL_PX,
        clientY: 50,
      })
    );
    expect(tierBtn.classList.contains('is-holding')).toBe(true);
    tierBtn.dispatchEvent(
      mkEvt('pointermove', {
        pointerId: 1,
        pointerType: 'touch',
        clientX: 50 + HOLD_MOVE_CANCEL_PX + 1,
        clientY: 50,
      })
    );
    expect(tierBtn.classList.contains('is-holding')).toBe(false);
    vi.advanceTimersByTime(TIER_HOLD_MS + 50);
    raf.flushOne();
    expect(tierDialog.open).toBe(false);

    verifyRingInterrupts({
      name: 'tier-0.8s',
      btn: tierBtn,
      ancestor: tierHost,
      durationMs: TIER_HOLD_MS,
      didComplete: () => tierDialog.open,
      resetComplete: () => tierDialog.close(),
    });

    verifyRingInterrupts({
      name: 'gallery-delete-1.5s',
      btn: galleryDelBtn,
      ancestor: galleryDialog,
      durationMs: GALLERY_DELETE_HOLD_MS,
      didComplete: () => deletedIds.length > 0,
      resetComplete: () => {
        deletedIds.length = 0;
      },
    });

    verifyRingInterrupts({
      name: 'parent-gate-2.0s',
      btn: parentBtn,
      ancestor: parentHost,
      durationMs: PARENT_HOLD_DURATION_MS,
      didComplete: () => parentDialog.open,
      resetComplete: () => parentDialog.close(),
    });
  });
});
