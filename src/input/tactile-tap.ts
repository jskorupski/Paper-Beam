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
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true
  );
  shell.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'mouse') {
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
  let downX = 0;
  let downY = 0;

  button.addEventListener('pointerdown', (e) => {
    if (shell.dataset.strokeActive === 'true') return;
    if (e.pointerType === 'mouse') {
      suppressNextClickUntilMs = 0;
      return;
    }
    activePointerId = e.pointerId;
    downX = e.clientX;
    downY = e.clientY;
  });

  button.addEventListener('pointerup', (e) => {
    if (shell.dataset.strokeActive === 'true') {
      activePointerId = null;
      return;
    }
    if (e.pointerType !== 'mouse' && activePointerId === e.pointerId) {
      activePointerId = null;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 12) return;
      const rect = button.getBoundingClientRect();
      if (
        e.clientX >= rect.left - 4 &&
        e.clientX <= rect.right + 4 &&
        e.clientY >= rect.top - 4 &&
        e.clientY <= rect.bottom + 4
      ) {
        const untilMs = performance.now() + 450;
        suppressNextClickUntilMs = untilMs;
        shellGhostClickGuards.set(shell, { untilMs, x: e.clientX, y: e.clientY });
        handler();
      }
    }
  });

  button.addEventListener('pointercancel', () => {
    activePointerId = null;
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
