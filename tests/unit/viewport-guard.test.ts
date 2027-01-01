import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  installViewportGuard,
  isIosStandalonePwa,
  resolveViewportHeightPx,
  syncIosStandaloneRootFlag,
} from '../../src/input/viewport-guard';

interface MockEnv {
  winTarget: EventTarget;
  docTarget: EventTarget;
  props: Map<string, string>;
  dataset: Record<string, string>;
  scrollTo: ReturnType<typeof vi.fn>;
  setDims: (next: {
    innerW?: number;
    innerH?: number;
    docH?: number;
    vvH?: number;
    vvScale?: number;
    scrollX?: number;
    scrollY?: number;
  }) => void;
  setOpenDialog: (open: boolean) => void;
  setStandalone: (opts: {
    navStandalone?: boolean;
    displayStandalone?: boolean;
    webkitCallout?: boolean;
  }) => void;
  triggerResizeObserver: () => void;
  roDisconnected: () => boolean;
}

describe('viewport-guard iOS/iPadOS standalone hardening', () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  const prevCss = globalThis.CSS;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevRo = globalThis.ResizeObserver;

  let env: MockEnv;

  beforeEach(() => {
    vi.useFakeTimers();
    const winTarget = new EventTarget();
    const docTarget = new EventTarget();
    const props = new Map<string, string>();
    const dataset: Record<string, string> = {};
    const scrollTo = vi.fn();
    let innerW = 810;
    let innerH = 1050;
    let docH = 1050;
    let vvH = 1050;
    let vvScale = 1;
    let scrollX = 0;
    let scrollY = 0;
    let openDialog = false;
    let displayStandalone = false;
    let roCallback: (() => void) | null = null;
    let disconnected = false;

    const syncRaf = (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    };
    globalThis.requestAnimationFrame = syncRaf;

    Object.assign(winTarget, {
      visualViewport: {
        get height() {
          return vvH;
        },
        get scale() {
          return vvScale;
        },
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
      matchMedia: (q: string) => ({ matches: displayStandalone && q === '(display-mode: standalone)' }),
      scrollTo,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      requestAnimationFrame: syncRaf,
    });
    Object.defineProperties(winTarget, {
      innerWidth: { configurable: true, get: () => innerW },
      innerHeight: { configurable: true, get: () => innerH },
      scrollX: { configurable: true, get: () => scrollX },
      scrollY: { configurable: true, get: () => scrollY },
    });

    globalThis.window = winTarget as unknown as Window & typeof globalThis;
    globalThis.document = Object.assign(docTarget, {
      visibilityState: 'visible',
      querySelector: (sel: string) => (sel === 'dialog[open]' && openDialog ? ({} as Element) : null),
      documentElement: {
        dataset,
        get clientHeight() {
          return docH;
        },
        style: {
          setProperty: (k: string, v: string) => props.set(k, v),
          removeProperty: (k: string) => props.delete(k),
        },
      },
    }) as unknown as Document;

    globalThis.ResizeObserver = class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallback = () => cb([], this);
      }
      observe() {
        disconnected = false;
      }
      unobserve() {}
      disconnect() {
        disconnected = true;
      }
    } as unknown as typeof ResizeObserver;

    const setStandalone = (opts: {
      navStandalone?: boolean;
      displayStandalone?: boolean;
      webkitCallout?: boolean;
    }) => {
      displayStandalone = Boolean(opts.displayStandalone);
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: opts.navStandalone === undefined ? {} : { standalone: opts.navStandalone },
      });
      Object.defineProperty(globalThis, 'CSS', {
        configurable: true,
        value: {
          supports: (prop: string) => Boolean(opts.webkitCallout) && prop === '-webkit-touch-callout',
        },
      });
    };
    setStandalone({ navStandalone: false, displayStandalone: false, webkitCallout: false });

    env = {
      winTarget,
      docTarget,
      props,
      dataset,
      scrollTo,
      setDims: (next) => {
        if (next.innerW !== undefined) innerW = next.innerW;
        if (next.innerH !== undefined) innerH = next.innerH;
        if (next.docH !== undefined) docH = next.docH;
        if (next.vvH !== undefined) vvH = next.vvH;
        if (next.vvScale !== undefined) vvScale = next.vvScale;
        if (next.scrollX !== undefined) scrollX = next.scrollX;
        if (next.scrollY !== undefined) scrollY = next.scrollY;
      },
      setOpenDialog: (open) => {
        openDialog = open;
      },
      setStandalone,
      triggerResizeObserver: () => {
        if (!disconnected) roCallback?.();
      },
      roDisconnected: () => disconnected,
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNavigator });
    Object.defineProperty(globalThis, 'CSS', { configurable: true, value: prevCss });
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.ResizeObserver = prevRo;
  });

  it('detects iOS/iPadOS standalone PWAs cleanly without matching Android, Safari tabs, or desktop', () => {
    env.setStandalone({ navStandalone: true, displayStandalone: false, webkitCallout: false });
    expect(isIosStandalonePwa()).toBe(true);
    expect(syncIosStandaloneRootFlag()).toBe(true);
    expect(env.dataset.iosStandalone).toBe('true');

    env.setStandalone({ navStandalone: false, displayStandalone: true, webkitCallout: true });
    expect(isIosStandalonePwa()).toBe(true);

    env.setStandalone({ navStandalone: false, displayStandalone: true, webkitCallout: false });
    expect(isIosStandalonePwa()).toBe(false);
    expect(syncIosStandaloneRootFlag()).toBe(false);
    expect(env.dataset.iosStandalone).toBeUndefined();

    env.setStandalone({ navStandalone: false, displayStandalone: false, webkitCallout: true });
    expect(isIosStandalonePwa()).toBe(false);
  });

  it('resolves exact visible height without 100vh overshoot or cold-boot visualViewport gaps', () => {
    env.setStandalone({ navStandalone: true, displayStandalone: true, webkitCallout: true });

    // iPad 9th Gen status-bar-style="default": innerHeight=1080, clientHeight=1050, visualViewport=1050
    env.setDims({ innerW: 810, innerH: 1080, docH: 1050, vvH: 1050, vvScale: 1 });
    expect(resolveViewportHeightPx()).toBe(1050);

    // iPad 9th Gen settled frame
    env.setDims({ innerH: 1056, docH: 1056, vvH: 1056, vvScale: 1 });
    expect(resolveViewportHeightPx()).toBe(1056);

    // iPad mini cold-boot visualViewport under-measure (24px short) -> sticks to layoutH
    env.setDims({ innerW: 744, innerH: 1133, docH: 1133, vvH: 1109, vvScale: 1 });
    expect(resolveViewportHeightPx()).toBe(1133);

    // Real software keyboard open (delta >= 120px) when unzoomed -> tracks visualViewport
    env.setDims({ innerW: 810, innerH: 1056, docH: 1056, vvH: 680, vvScale: 1 });
    expect(resolveViewportHeightPx()).toBe(680);

    // Pinch-zoomed visualViewport ignored -> sticks to layoutH
    env.setDims({ innerW: 810, innerH: 1056, docH: 1056, vvH: 680, vvScale: 1.5 });
    expect(resolveViewportHeightPx()).toBe(1056);

    // Non-standalone Safari tab / Android / desktop -> prefers visualViewport height
    env.setStandalone({ navStandalone: false, displayStandalone: false, webkitCallout: true });
    env.setDims({ innerW: 390, innerH: 844, docH: 844, vvH: 715, vvScale: 1 });
    expect(resolveViewportHeightPx()).toBe(715);
  });

  it('tracks cold-boot settle, orientation, focusout, ResizeObserver, phantom scroll reset, and dialog lock', () => {
    env.setStandalone({ navStandalone: true, displayStandalone: true, webkitCallout: true });
    env.setDims({ innerW: 810, innerH: 1080, docH: 1056, vvH: 1056, scrollY: 28 });

    const onResize = vi.fn();
    const onClose = vi.fn();
    const handle = installViewportGuard(onResize, onClose);

    // Initial sync sets --app-height, marks root flag, and resets phantom scroll offset
    expect(env.props.get('--app-height')).toBe('1056px');
    expect(env.dataset.iosStandalone).toBe('true');
    expect(env.scrollTo).toHaveBeenCalledWith(0, 0);
    expect(onResize).toHaveBeenCalledTimes(1);

    // Cold-boot settle at 120ms with unchanged height -> no redundant callback
    vi.advanceTimersByTime(120);
    expect(onResize).toHaveBeenCalledTimes(1);

    // Cold-boot settle at 350ms after WebKit adjusts clientHeight -> updates live
    env.setDims({ innerH: 1050, docH: 1050, vvH: 1050 });
    vi.advanceTimersByTime(230);
    expect(env.props.get('--app-height')).toBe('1050px');
    expect(onResize).toHaveBeenCalledTimes(2);

    // Orientation change settles at 140ms and 360ms
    env.winTarget.dispatchEvent(new Event('orientationchange'));
    expect(onResize).toHaveBeenCalledTimes(3);
    env.setDims({ innerW: 1080, innerH: 780, docH: 780, vvH: 780 });
    vi.advanceTimersByTime(140);
    expect(env.props.get('--app-height')).toBe('780px');
    expect(onResize).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(220);
    expect(onResize).toHaveBeenCalledTimes(4);

    // focusout recovers after keyboard dismiss
    env.setDims({ innerW: 1080, innerH: 780, docH: 780, vvH: 480 });
    env.docTarget.dispatchEvent(new Event('focusout'));
    vi.advanceTimersByTime(140);
    expect(env.props.get('--app-height')).toBe('480px');
    expect(onResize).toHaveBeenCalledTimes(5);

    // ResizeObserver handles iPadOS 26 Windowed Mode frame changes
    env.setDims({ innerW: 720, innerH: 640, docH: 640, vvH: 640 });
    env.triggerResizeObserver();
    expect(env.props.get('--app-height')).toBe('640px');
    expect(onResize).toHaveBeenCalledTimes(6);

    // Open dialog freezes height until width changes or dialog closes
    env.setOpenDialog(true);
    env.setDims({ innerW: 720, innerH: 500, docH: 500, vvH: 500 });
    env.winTarget.dispatchEvent(new Event('resize'));
    expect(env.props.get('--app-height')).toBe('640px');
    expect(onResize).toHaveBeenCalledTimes(6);

    env.setOpenDialog(false);
    env.setDims({ innerW: 810, innerH: 1050, docH: 1050, vvH: 1050 });
    env.docTarget.dispatchEvent(new Event('close'));
    expect(env.props.get('--app-height')).toBe('1050px');
    expect(onClose).toHaveBeenCalledTimes(1);

    // dispose() disconnects ResizeObserver and clears pending timers
    env.docTarget.dispatchEvent(new Event('focusout'));
    handle.dispose();
    expect(env.roDisconnected()).toBe(true);
    env.setDims({ innerW: 810, innerH: 900, docH: 900, vvH: 900 });
    const countBefore = onResize.mock.calls.length;
    vi.advanceTimersByTime(500);
    expect(onResize).toHaveBeenCalledTimes(countBefore);
  });
});
