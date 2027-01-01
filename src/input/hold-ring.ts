/** Shared drift cancellation radius (CSS px) for timed press-and-hold controls. */
export const HOLD_MOVE_CANCEL_PX = 28;

export interface HoldInterruptOptions {
  button: HTMLElement;
  getActivePointerId: () => number | null;
  isActive?: () => boolean;
  onCancel: () => void;
}

export interface TimedHoldPointerOptions {
  button: HTMLElement;
  shell: HTMLElement;
  durationMs: number;
  useCompletionTimer?: boolean;
  canStart?: () => boolean;
  onStart?: (cancel: () => void) => void;
  onComplete: () => void;
  onShortRelease?: () => void;
  onCancel?: () => void;
}

/**
 * Verifies that a press-and-hold target is still connected, visible, and not
 * preempted by an active canvas stroke (`INTERACT-12`).
 */
export function isHoldTargetValid(button: HTMLElement, shell: HTMLElement): boolean {
  if (shell.dataset.strokeActive === 'true') return false;
  if (!button.isConnected) return false;
  const closest = typeof button.closest === 'function' ? button.closest.bind(button) : null;
  if (closest && closest('[hidden]') !== null) return false;
  if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
    const openDialog = document.querySelector('dialog[open]');
    if (openDialog) {
      const insideOpen =
        typeof openDialog.contains === 'function'
          ? openDialog.contains(button)
          : Boolean(closest && closest('dialog[open]') === openDialog);
      if (!insideOpen) return false;
    }
  }
  if (
    typeof button.offsetParent !== 'undefined' &&
    button.offsetParent === null &&
    !(closest && closest('dialog[open]') !== null)
  ) {
    return false;
  }
  return true;
}

/** Attempts pointer capture on a hold button while ignoring synthetic test pointers. */
export function tryCaptureHoldPointer(button: HTMLElement, pointerId: number): void {
  try {
    button.setPointerCapture(pointerId);
  } catch {
    // Ignore synthetic test pointers
  }
}

/**
 * Attaches temporary interruption listeners (`window` blur, `document` hidden,
 * and `button` `lostpointercapture`) for an active timed hold ring.
 * Returns a cleanup callback to detach all listeners when the hold ends or cancels.
 */
export function attachHoldInterruptListeners(options: HoldInterruptOptions): () => void {
  const { button, getActivePointerId, onCancel } = options;
  const isActive = options.isActive ?? (() => getActivePointerId() !== null);
  const abort = new AbortController();
  const { signal } = abort;

  const cancelIfActive = (): void => {
    if (isActive()) {
      onCancel();
    }
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('blur', cancelIfActive, { signal });
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) cancelIfActive();
      },
      { signal }
    );
  }
  button.addEventListener(
    'lostpointercapture',
    (e) => {
      const activeId = getActivePointerId();
      if (activeId !== null && e.pointerId === activeId) {
        onCancel();
      }
    },
    { signal }
  );

  return () => {
    abort.abort();
  };
}

/**
 * Binds pointer press-and-hold ring animation with drift, capture-loss, blur,
 * visibilitychange, strokeActive, and target-detachment guards.
 * Returns a `cancel` callback for external callers (dialog close, mutual exclusion).
 */
export function bindTimedHoldPointer(options: TimedHoldPointerOptions): () => void {
  const { button, shell, durationMs, useCompletionTimer, canStart, onStart, onComplete, onShortRelease } =
    options;
  let activePointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let startedAt = 0;
  let rafId: number | null = null;
  let timerId: number | null = null;
  let detachInterrupts: (() => void) | null = null;

  const cancel = (): void => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
    detachInterrupts?.();
    detachInterrupts = null;
    if (activePointerId !== null) {
      activePointerId = null;
      button.classList.remove('is-holding');
      button.style.setProperty('--hold-deg', '0deg');
    }
    options.onCancel?.();
  };

  button.addEventListener('pointerdown', (e) => {
    if (e.button > 0 && e.pointerType === 'mouse') return;
    if (!isHoldTargetValid(button, shell)) return;
    if (canStart && !canStart()) return;

    cancel();
    activePointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    startedAt = performance.now();
    onStart?.(cancel);

    detachInterrupts = attachHoldInterruptListeners({
      button,
      getActivePointerId: () => activePointerId,
      onCancel: cancel,
    });
    tryCaptureHoldPointer(button, e.pointerId);
    button.style.setProperty('--hold-deg', '8deg');
    button.classList.add('is-holding');

    if (useCompletionTimer) {
      timerId = window.setTimeout(() => {
        if (activePointerId !== e.pointerId) return;
        if (!isHoldTargetValid(button, shell)) {
          cancel();
          return;
        }
        cancel();
        onComplete();
      }, durationMs);
    }

    const step = (): void => {
      if (activePointerId !== e.pointerId) return;
      if (!isHoldTargetValid(button, shell)) {
        cancel();
        return;
      }
      const elapsed = performance.now() - startedAt;
      const progress = Math.min(1, Math.max(0, elapsed / durationMs));
      button.style.setProperty('--hold-deg', `${Math.round(progress * 360)}deg`);
      if (progress >= 1) {
        cancel();
        onComplete();
        return;
      }
      rafId = window.requestAnimationFrame(step);
    };
    rafId = window.requestAnimationFrame(step);
  });

  button.addEventListener('pointermove', (e) => {
    if (activePointerId !== e.pointerId) return;
    const drift = Math.hypot(e.clientX - startX, e.clientY - startY);
    if (drift > HOLD_MOVE_CANCEL_PX || !isHoldTargetValid(button, shell)) {
      cancel();
    }
  });

  const onRelease = (e: PointerEvent): void => {
    if (activePointerId !== e.pointerId) return;
    const elapsed = performance.now() - startedAt;
    const valid = isHoldTargetValid(button, shell);
    cancel();
    if (e.type === 'pointerup' && valid && elapsed >= durationMs) {
      onComplete();
      return;
    }
    if (e.type === 'pointerup' && elapsed < durationMs) {
      onShortRelease?.();
    }
  };

  button.addEventListener('pointerup', onRelease);
  button.addEventListener('pointercancel', onRelease);
  button.addEventListener('pointerleave', (e) => {
    if (activePointerId !== null && e.pointerId === activePointerId) {
      cancel();
    }
  });

  return cancel;
}
