import { SAFARI_EDGE_GUARD_PX } from '../core/constants';

/**
 * Viewport geometry synchronization & native app zoom-lock (`VIEWPORT-ZOOM-LOCK-01`).
 * Freezes `--app-height` when a `<dialog>` modal is open so virtual keyboards never shrink the canvas.
 */

const IOS_STANDALONE_KEYBOARD_DELTA_PX = 120;

/**
 * Detects an iOS/iPadOS installed Home Screen PWA (standalone WebKit), where
 * `<meta name="apple-mobile-web-app-status-bar-style" content="default">` insets `WKWebView`
 * below the status bar so CSS `100vh` overshoots the visible frame by ~24–59px while
 * `visualViewport.height` can transiently under-measure during cold launch.
 * Strictly false on Android Chrome (tab or PWA), regular iOS Safari tabs, and desktop.
 */
export function isIosStandalonePwa(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  if ((navigator as Navigator & { standalone?: boolean }).standalone === true) {
    return true;
  }
  const standaloneDisplay =
    typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches;
  if (!standaloneDisplay) return false;
  return (
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('-webkit-touch-callout', 'none')
  );
}

/** Syncs `<html data-ios-standalone="true">` to mirror `isIosStandalonePwa()` for CSS hardening. */
export function syncIosStandaloneRootFlag(): boolean {
  const standalone = isIosStandalonePwa();
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    if (root?.dataset) {
      if (standalone) {
        root.dataset.iosStandalone = 'true';
      } else {
        delete root.dataset.iosStandalone;
      }
    }
  }
  return standalone;
}

const positivePx = (value: number | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

/**
 * Resolves the exact visible viewport height in CSS pixels without ever falling back to `100vh`.
 * In iOS/iPadOS standalone mode, prefers `min(innerHeight, clientHeight)` to avoid both `100vh`
 * status-bar overshoot and cold-boot `visualViewport` under-measure, switching to `visualViewport`
 * only when unzoomed and shrunk enough to indicate a real software keyboard.
 */
export function resolveViewportHeightPx(): number {
  if (typeof window === 'undefined') return 0;
  const innerH = positivePx(window.innerHeight);
  const docH = typeof document !== 'undefined' ? positivePx(document.documentElement?.clientHeight) : 0;
  const vv = window.visualViewport;
  const vvH = positivePx(vv?.height);
  if (isIosStandalonePwa()) {
    const layoutCandidates = [innerH, docH].filter((v) => v > 0);
    const layoutH = layoutCandidates.length > 0 ? Math.min(...layoutCandidates) : vvH;
    const vvUnzoomed = !vv || Math.abs((vv.scale ?? 1) - 1) < 0.05;
    if (vvUnzoomed && vvH > 0 && layoutH > 0 && layoutH - vvH >= IOS_STANDALONE_KEYBOARD_DELTA_PX) {
      return Math.round(vvH);
    }
    return Math.round(layoutH);
  }
  return Math.round(vvH > 0 ? vvH : innerH || docH);
}

export interface ViewportGuardHandle {
  dispose: () => void;
}

export function installViewportGuard(
  onResizeCallback: () => void,
  onDialogClose?: () => void
): ViewportGuardHandle {
  const abort = new AbortController();
  const { signal } = abort;
  let bootTimer1 = 0;
  let bootTimer2 = 0;
  let orientTimer = 0;
  let orientTimer2 = 0;
  let resumeTimer = 0;
  let blurTimer = 0;
  let lastInnerWidth = window.innerWidth;
  let lastAppliedHeight = 0;
  const syncHeight = (fromClose = false, forceCallback = true): void => {
    const openModal = document.querySelector('dialog[open]');
    const curW = window.innerWidth;
    const widthChanged = curW !== lastInnerWidth;
    if (openModal && !widthChanged) return;
    lastInnerWidth = curW;
    const iosStandalone = syncIosStandaloneRootFlag();
    const height = resolveViewportHeightPx();
    if (height > 0) {
      document.documentElement.style.setProperty('--app-height', `${height}px`);
    }
    if (
      iosStandalone &&
      !openModal &&
      (window.scrollY !== 0 || window.scrollX !== 0) &&
      typeof window.scrollTo === 'function'
    ) {
      window.scrollTo(0, 0);
    }
    const changed = height !== lastAppliedHeight || widthChanged;
    lastAppliedHeight = height;
    if (forceCallback || changed || fromClose) {
      onResizeCallback();
      if (fromClose) onDialogClose?.();
    }
  };

  syncHeight(false, true);
  if (isIosStandalonePwa()) {
    bootTimer1 = window.setTimeout(() => syncHeight(false, false), 120);
    bootTimer2 = window.setTimeout(() => syncHeight(false, false), 350);
  }
  window.addEventListener('resize', () => syncHeight(false, true), { passive: true, signal });
  window.addEventListener('pageshow', () => syncHeight(false, true), { passive: true, signal });
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'visible') {
        syncHeight(false, true);
        window.clearTimeout(resumeTimer);
        resumeTimer = window.setTimeout(() => syncHeight(false, false), 120);
      }
    },
    { passive: true, signal }
  );
  document.addEventListener(
    'focusout',
    () => {
      if (!isIosStandalonePwa()) return;
      window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(() => syncHeight(false, false), 140);
    },
    { passive: true, signal }
  );
  window.addEventListener(
    'orientationchange',
    () => {
      syncHeight(false, true);
      window.clearTimeout(orientTimer);
      window.clearTimeout(orientTimer2);
      orientTimer = window.setTimeout(() => syncHeight(false, false), 140);
      orientTimer2 = window.setTimeout(() => syncHeight(false, false), 360);
    },
    { passive: true, signal }
  );
  window.visualViewport?.addEventListener('resize', () => syncHeight(false, true), { passive: true, signal });
  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver === 'function' && document.documentElement) {
    resizeObserver = new ResizeObserver(() => syncHeight(false, false));
    resizeObserver.observe(document.documentElement);
  }
  document.addEventListener(
    'close',
    () => {
      if (signal.aborted) return;
      requestAnimationFrame(() => {
        if (!signal.aborted) syncHeight(true, true);
      });
    },
    { capture: true, signal }
  );

  // Prevent Safari pinch/gesture zoom & desktop ctrl+wheel zoom (touch-action handles touch scrolling on compositor)
  const prevent = (e: Event) => e.preventDefault();
  document.addEventListener('gesturestart', prevent, { passive: false, signal });
  document.addEventListener('gesturechange', prevent, { passive: false, signal });
  document.addEventListener('gestureend', prevent, { passive: false, signal });
  if (typeof window.matchMedia !== 'function' || window.matchMedia('(pointer: fine)').matches) {
    window.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey) e.preventDefault();
      },
      { passive: false, signal }
    );
  }

  return {
    dispose: () => {
      abort.abort();
      resizeObserver?.disconnect();
      resizeObserver = null;
      window.clearTimeout(bootTimer1);
      window.clearTimeout(bootTimer2);
      window.clearTimeout(orientTimer);
      window.clearTimeout(orientTimer2);
      window.clearTimeout(resumeTimer);
      window.clearTimeout(blurTimer);
      bootTimer1 = 0;
      bootTimer2 = 0;
      orientTimer = 0;
      orientTimer2 = 0;
      resumeTimer = 0;
      blurTimer = 0;
    },
  };
}

/** Attaches `#canvas-stage`-scoped Safari edge-swipe/Scribble prevention and canvas touchmove lock. */
export function attachCanvasEdgeDefense(
  stage: HTMLElement,
  canvas: HTMLCanvasElement,
  signal: AbortSignal
): void {
  stage.addEventListener(
    'touchstart',
    (e) => {
      const touches = e.changedTouches;
      for (let i = 0; i < touches.length; i++) {
        const touch = touches[i];
        const isEdge =
          touch.clientX < SAFARI_EDGE_GUARD_PX || touch.clientX > window.innerWidth - SAFARI_EDGE_GUARD_PX;
        const touchType = (touch as Touch & { touchType?: string }).touchType;
        if (isEdge || touchType === 'stylus') {
          e.preventDefault();
          return;
        }
      }
    },
    { passive: false, signal }
  );
  canvas.addEventListener(
    'touchmove',
    (e) => {
      if (e.cancelable) e.preventDefault();
    },
    { passive: false, signal }
  );
  const suppressContextMenu = (e: Event) => {
    e.preventDefault();
  };
  const suppressAuxClick = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  };
  stage.addEventListener('contextmenu', suppressContextMenu, { signal });
  canvas.addEventListener('contextmenu', suppressContextMenu, { signal });
  stage.addEventListener('auxclick', suppressAuxClick, { signal });
  canvas.addEventListener('auxclick', suppressAuxClick, { signal });
}
