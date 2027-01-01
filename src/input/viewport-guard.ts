import { SAFARI_EDGE_GUARD_PX } from '../core/constants';

/**
 * Viewport geometry synchronization & native app zoom-lock (`VIEWPORT-ZOOM-LOCK-01`).
 * Freezes `--app-height` when a `<dialog>` modal is open so virtual keyboards never shrink the canvas.
 */

/**
 * Detects an iOS/iPadOS installed Home Screen PWA (standalone WebKit), where WebKit's
 * `visualViewport.height` & `100dvh` under-measure by the status-bar inset on launch and
 * leave a bottom gap unless CSS forces full physical `100vh`. Strictly false on Android/desktop.
 */
export function isIosStandalonePwa(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const standaloneDisplay =
    (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (!standaloneDisplay) return false;
  return (
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('-webkit-touch-callout', 'none')
  );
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
  let orientTimer = 0;
  let resumeTimer = 0;
  let lastInnerWidth = window.innerWidth;
  const syncHeight = (fromClose = false): void => {
    const openModal = document.querySelector('dialog[open]');
    const curW = window.innerWidth;
    const widthChanged = curW !== lastInnerWidth;
    if (openModal && !widthChanged) return;
    lastInnerWidth = curW;
    if (isIosStandalonePwa()) {
      document.documentElement.style.removeProperty('--app-height');
    } else {
      const height = window.visualViewport?.height ?? window.innerHeight;
      document.documentElement.style.setProperty('--app-height', `${Math.round(height)}px`);
    }
    onResizeCallback();
    if (fromClose) onDialogClose?.();
  };

  syncHeight();
  window.addEventListener('resize', () => syncHeight(false), { passive: true, signal });
  window.addEventListener('pageshow', () => syncHeight(false), { passive: true, signal });
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'visible') {
        syncHeight(false);
        window.clearTimeout(resumeTimer);
        resumeTimer = window.setTimeout(() => syncHeight(false), 120);
      }
    },
    { passive: true, signal }
  );
  window.addEventListener(
    'orientationchange',
    () => {
      syncHeight(false);
      window.clearTimeout(orientTimer);
      orientTimer = window.setTimeout(() => syncHeight(false), 140);
    },
    { passive: true, signal }
  );
  window.visualViewport?.addEventListener('resize', () => syncHeight(false), { passive: true, signal });
  document.addEventListener(
    'close',
    () => {
      if (signal.aborted) return;
      requestAnimationFrame(() => {
        if (!signal.aborted) syncHeight(true);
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
      window.clearTimeout(orientTimer);
      window.clearTimeout(resumeTimer);
      orientTimer = 0;
      resumeTimer = 0;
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
  stage.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
}
