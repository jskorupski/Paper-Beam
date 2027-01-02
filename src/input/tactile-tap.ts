interface GhostClickGuard {
  untilMs: number;
  x: number;
  y: number;
}

const shellGhostClickGuards = new WeakMap<HTMLElement, GhostClickGuard>();
const installedShellGhostGuards = new WeakSet<HTMLElement>();

function ensureShellGhostClickGuard(shell: HTMLElement): void {
  if (installedShellGhostGuards.has(shell)) return;
  installedShellGhostGuards.add(shell);
  shell.addEventListener(
    'click',
    (e) => {
      if (e.detail === 0) return;
      const guard = shellGhostClickGuards.get(shell);
      if (!guard) return;
      if (performance.now() >= guard.untilMs) {
        shellGhostClickGuards.delete(shell);
        return;
      }
      if (Math.hypot(e.clientX - guard.x, e.clientY - guard.y) <= 40) {
        shellGhostClickGuards.delete(shell);
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true
  );
  shell.addEventListener(
    'pointerdown',
    (e) => {
      const guard = shellGhostClickGuards.get(shell);
      if (!guard) return;
      if (e.pointerType === 'mouse' || Math.hypot(e.clientX - guard.x, e.clientY - guard.y) > 40) {
        shellGhostClickGuards.delete(shell);
      }
    },
    true
  );
}

/**
 * Installs Android Chrome 0ms post-stroke tap activation (`OUTCOME-SKIP-01`) and
 * Active-Stroke Toolbar Lock across primary UI buttons.
 */
export function bindTactileButtonTap(
  button: HTMLButtonElement,
  shell: HTMLElement,
  handler: () => void
): void {
  ensureShellGhostClickGuard(shell);
  let suppressNextClickUntilMs = 0;
  let activePointerId: number | null = null;
  let downSawButtons = false;
  let downX = 0;
  let downY = 0;

  const armGhostClickSuppression = (clientX: number, clientY: number) => {
    const untilMs = performance.now() + 450;
    suppressNextClickUntilMs = untilMs;
    shellGhostClickGuards.set(shell, { untilMs, x: clientX, y: clientY });
  };

  button.addEventListener('pointerdown', (e) => {
    if (shell.dataset.strokeActive === 'true') return;
    if (e.pointerType === 'mouse') {
      if (typeof e.button === 'number' && e.button > 0) return;
      suppressNextClickUntilMs = 0;
      return;
    }
    // P2-3: reject barrel (2) and aux/middle pen buttons (1, 3, 4) while allowing primary tip (0) & eraser tail (5).
    if (e.pointerType === 'pen' && typeof e.button === 'number' && e.button > 0 && e.button !== 5) {
      return;
    }
    activePointerId = e.pointerId;
    downSawButtons = typeof e.buttons === 'number' && Number.isFinite(e.buttons) && e.buttons > 0;
    downX = e.clientX;
    downY = e.clientY;
  });

  button.addEventListener('pointermove', (e) => {
    if (
      e.pointerType === 'pen' &&
      activePointerId === e.pointerId &&
      downSawButtons &&
      e.buttons === 0 &&
      !(typeof e.pressure === 'number' && Number.isFinite(e.pressure) && e.pressure > 0)
    ) {
      activePointerId = null;
      downSawButtons = false;
    }
  });

  button.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'mouse' || activePointerId !== e.pointerId) {
      if (shell.dataset.strokeActive === 'true' && activePointerId === e.pointerId) {
        activePointerId = null;
        downSawButtons = false;
      }
      return;
    }
    activePointerId = null;
    downSawButtons = false;
    if (shell.dataset.strokeActive === 'true') {
      armGhostClickSuppression(e.clientX, e.clientY);
      return;
    }
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 12) {
      armGhostClickSuppression(e.clientX, e.clientY);
      return;
    }
    const rect = button.getBoundingClientRect();
    const insideBounds =
      e.clientX >= rect.left - 4 &&
      e.clientX <= rect.right + 4 &&
      e.clientY >= rect.top - 4 &&
      e.clientY <= rect.bottom + 4;
    armGhostClickSuppression(e.clientX, e.clientY);
    if (insideBounds) {
      handler();
    }
  });

  button.addEventListener('pointercancel', (e) => {
    if (activePointerId === e.pointerId || e.pointerId === undefined) {
      activePointerId = null;
      downSawButtons = false;
    }
  });

  button.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'pen' && activePointerId === e.pointerId) {
      activePointerId = null;
      downSawButtons = false;
    }
  });

  button.addEventListener('click', (e) => {
    if (shell.dataset.strokeActive === 'true') return;
    if (e.detail !== 0 && performance.now() < suppressNextClickUntilMs) {
      suppressNextClickUntilMs = 0;
      return;
    }
    suppressNextClickUntilMs = 0;
    handler();
  });
}
