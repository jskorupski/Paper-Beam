/**
 * Viewport geometry synchronization & native app zoom-lock (`VIEWPORT-ZOOM-LOCK-01`).
 * Freezes `--app-height` when a `<dialog>` modal is open so virtual keyboards never shrink the canvas.
 */

export function installViewportGuard(onResizeCallback: () => void): void {
  const syncHeight = (): void => {
    const openModal = document.querySelector('dialog[open]');
    if (openModal) return;
    const height = window.visualViewport?.height ?? window.innerHeight;
    document.documentElement.style.setProperty('--app-height', `${Math.round(height)}px`);
    onResizeCallback();
  };

  syncHeight();
  window.addEventListener('resize', syncHeight);
  window.addEventListener('orientationchange', syncHeight);
  window.visualViewport?.addEventListener('resize', syncHeight);

  // Prevent Safari pinch/gesture zoom & desktop ctrl+wheel zoom
  const prevent = (e: Event) => e.preventDefault();
  document.addEventListener('gesturestart', prevent, { passive: false });
  document.addEventListener('gesturechange', prevent, { passive: false });
  document.addEventListener('gestureend', prevent, { passive: false });
  window.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey) e.preventDefault();
    },
    { passive: false }
  );
  window.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length > 1 && !(e.target instanceof HTMLCanvasElement)) {
        e.preventDefault();
      }
    },
    { passive: false }
  );
}
