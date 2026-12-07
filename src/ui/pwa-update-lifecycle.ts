/**
 * PWA Offline & Update Lifecycle Coordinator (`PWA-UPDATE-01`).
 * Latches `hasUserInteracted` on first pointer/keyboard input so cold-boot SW activations
 * and idle session resumes never interrupt active drawing strokes or open dialogs,
 * plus reload-loop circuit breaking and triple-guarded manual update apply.
 */

export const RELOAD_LOOP_GUARD_KEY = 'paperbeam.pwa.lastReloadAt';
export const RELOAD_COOLDOWN_MS = 10_000;
export const IDLE_RESUME_THRESHOLD_MS = 5 * 60_000;
export const UPDATE_CHECK_THROTTLE_MS = 60_000;
export const PERIODIC_UPDATE_CHECK_MS = 30 * 60_000;

export interface PwaUpdateController {
  hasUserInteracted(): boolean;
  isStrokeActive(): boolean;
  hasWaitingWorker(): boolean;
  applyPendingUpdate(): boolean;
  checkForUpdate(): Promise<void>;
  registerFlushHook(fn: () => Promise<void>): void;
  onWaitingChange(listener: (waiting: boolean) => void): () => void;
}

export interface PwaLifecycleHost {
  hadControllerAtBoot: boolean;
  isStrokeActive: () => boolean;
  isModalOpen?: () => boolean;
  reloadPage: () => void;
  readLastReloadAt?: () => number;
  writeLastReloadAt?: (ts: number) => void;
  now?: () => number;
}

export class PwaUpdateStateMachine {
  private interacted = false;
  private approved = false;
  private pendingActivationReload = false;
  private reloadTriggered = false;
  private waitingWorker: ServiceWorker | null = null;
  private listeners = new Set<(waiting: boolean) => void>();

  constructor(private readonly host: PwaLifecycleHost) {}

  markUserInteracted(): void {
    this.interacted = true;
  }

  hasUserInteracted(): boolean {
    return this.interacted;
  }

  isUpdateApproved(): boolean {
    return this.approved;
  }

  hasWaitingWorker(): boolean {
    return this.waitingWorker !== null;
  }

  onWaitingChange(listener: (waiting: boolean) => void): () => void {
    this.listeners.add(listener);
    listener(this.hasWaitingWorker());
    return () => this.listeners.delete(listener);
  }

  setWaitingWorker(worker: ServiceWorker | null): void {
    this.waitingWorker = worker;
    const has = worker !== null;
    for (const listener of this.listeners) {
      listener(has);
    }
  }

  canAutoReloadColdBoot(): boolean {
    return (
      !this.interacted &&
      !this.host.isStrokeActive() &&
      this.host.hadControllerAtBoot &&
      !this.isInReloadCooldown()
    );
  }

  canAutoReloadOnIdleResume(hiddenDurationMs: number): boolean {
    if (hiddenDurationMs < IDLE_RESUME_THRESHOLD_MS) return false;
    if (this.waitingWorker === null || this.reloadTriggered) return false;
    if (this.host.isStrokeActive()) return false;
    if (this.host.isModalOpen?.()) return false;
    return !this.isInReloadCooldown();
  }

  canAutoReloadOnControllerChange(hasWaiting = this.waitingWorker !== null): boolean {
    if (this.host.isStrokeActive()) return false;
    if (this.approved) return true;
    if (this.interacted) return false;
    return this.host.hadControllerAtBoot || hasWaiting;
  }

  notifyStrokeSettled(): void {
    if (this.pendingActivationReload && !this.reloadTriggered && !this.host.isStrokeActive()) {
      this.triggerSafeReload();
    }
  }

  private isInReloadCooldown(): boolean {
    const nowMs = this.host.now?.() ?? Date.now();
    const lastMs = this.host.readLastReloadAt?.() ?? 0;
    return lastMs > 0 && nowMs - lastMs < RELOAD_COOLDOWN_MS;
  }

  triggerSafeReload(): void {
    if (this.reloadTriggered) return;
    if (this.host.isStrokeActive()) {
      this.pendingActivationReload = true;
      return;
    }
    if (!this.approved && this.isInReloadCooldown()) return;
    this.pendingActivationReload = false;
    this.reloadTriggered = true;
    this.host.writeLastReloadAt?.(this.host.now?.() ?? Date.now());
    this.host.reloadPage();
  }

  applyPendingUpdate(fallbackTimerMs = 1500, explicit = true): boolean {
    const waiting = this.waitingWorker;
    if (!waiting || this.host.isStrokeActive()) return false;
    if (explicit) {
      this.approved = true;
    } else if (this.isInReloadCooldown()) {
      return false;
    }

    if (waiting.state === 'activated') {
      this.triggerSafeReload();
      return true;
    }
    if (waiting.state === 'redundant') {
      this.setWaitingWorker(null);
      return false;
    }

    let fallbackId = 0;
    const onStateChange = () => {
      if (waiting.state === 'activated') {
        waiting.removeEventListener('statechange', onStateChange);
        if (fallbackId) clearTimeout(fallbackId);
        this.triggerSafeReload();
      } else if (waiting.state === 'redundant') {
        waiting.removeEventListener('statechange', onStateChange);
        if (fallbackId) clearTimeout(fallbackId);
        this.setWaitingWorker(null);
      }
    };
    waiting.addEventListener('statechange', onStateChange);
    waiting.postMessage({ type: 'SKIP_WAITING' });

    fallbackId = window.setTimeout(() => {
      waiting.removeEventListener('statechange', onStateChange);
      if (this.reloadTriggered) return;
      if (waiting.state === 'redundant') {
        this.setWaitingWorker(null);
        return;
      }
      if (this.host.isStrokeActive()) {
        this.pendingActivationReload = true;
      } else {
        this.triggerSafeReload();
      }
    }, fallbackTimerMs);
    return true;
  }
}

let activeController: PwaUpdateController | null = null;

export function getPwaUpdateController(): PwaUpdateController | null {
  return activeController;
}

function safeReadLastReloadAt(): number {
  try {
    const raw = window.sessionStorage?.getItem(RELOAD_LOOP_GUARD_KEY);
    return raw ? Number(raw) || 0 : 0;
  } catch {
    return 0;
  }
}

function safeWriteLastReloadAt(ts: number): void {
  try {
    window.sessionStorage?.setItem(RELOAD_LOOP_GUARD_KEY, String(ts));
  } catch {
    // Ignore storage restriction in private browsing
  }
}

export function initPwaUpdateLifecycle(): PwaUpdateController {
  if (activeController) return activeController;

  const isStrokeActive = () => document.getElementById('app-shell')?.dataset.strokeActive === 'true';
  const isModalOpen = () => Boolean(document.querySelector('dialog[open]'));
  const hadControllerAtBoot =
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    Boolean(navigator.serviceWorker.controller);

  const machine = new PwaUpdateStateMachine({
    hadControllerAtBoot,
    isStrokeActive,
    isModalOpen,
    reloadPage: () => window.location.reload(),
    readLastReloadAt: safeReadLastReloadAt,
    writeLastReloadAt: safeWriteLastReloadAt,
  });

  let flushHook: (() => Promise<void>) | null = null;
  let activeReg: ServiceWorkerRegistration | null = null;
  let lastCheckMs = 0;
  let hiddenSinceMs: number | null =
    typeof document !== 'undefined' && document.visibilityState === 'hidden' ? Date.now() : null;
  let applying = false;

  const latchInput = () => machine.markUserInteracted();
  window.addEventListener('pointerdown', latchInput, { capture: true, passive: true, once: true });
  window.addEventListener('keydown', latchInput, { capture: true, passive: true, once: true });

  const settleStroke = () => {
    window.setTimeout(() => machine.notifyStrokeSettled(), 0);
  };
  window.addEventListener('pointerup', settleStroke, { capture: true, passive: true });
  window.addEventListener('pointercancel', settleStroke, { capture: true, passive: true });

  const applyWithFlush = async (explicit: boolean, idleDurationMs?: number): Promise<boolean> => {
    if (applying || !machine.hasWaitingWorker() || isStrokeActive()) return false;
    applying = true;
    try {
      try {
        await flushHook?.();
      } catch {
        // Non-fatal: still evaluate waiting SW update
      }
      if (!explicit) {
        if (idleDurationMs !== undefined) {
          if (!machine.canAutoReloadOnIdleResume(idleDurationMs)) return false;
        } else if (!machine.canAutoReloadColdBoot()) {
          return false;
        }
      }
      return machine.applyPendingUpdate(1500, explicit);
    } finally {
      applying = false;
    }
  };

  const handleWaitingDiscovered = (worker: ServiceWorker | null) => {
    machine.setWaitingWorker(worker);
    if (worker && machine.canAutoReloadColdBoot()) {
      void applyWithFlush(false);
    }
  };

  const runThrottledCheck = async (force = false) => {
    if (!activeReg) return;
    const now = Date.now();
    if (!force && now - lastCheckMs < UPDATE_CHECK_THROTTLE_MS) return;
    lastCheckMs = now;
    try {
      await activeReg.update();
    } catch {
      // Offline — silently ignore
    }
  };

  const registerServiceWorker = () => {
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        activeReg = reg;
        lastCheckMs = Date.now();
        const watchInstalling = (installing: ServiceWorker | null) => {
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              handleWaitingDiscovered(installing);
            }
          });
        };
        if (reg.waiting) {
          handleWaitingDiscovered(reg.waiting);
        }
        if (reg.installing) {
          watchInstalling(reg.installing);
        }
        reg.addEventListener('updatefound', () => {
          watchInstalling(reg.installing);
        });
      })
      .catch(() => undefined);
  };

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && window.location.port !== '8443') {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (activeReg && !activeReg.waiting) {
        machine.setWaitingWorker(null);
      }
      if (machine.canAutoReloadOnControllerChange()) {
        machine.triggerSafeReload();
      }
    });

    if (document.readyState === 'complete') {
      registerServiceWorker();
    } else {
      window.addEventListener('load', registerServiceWorker, { once: true });
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        hiddenSinceMs = Date.now();
        return;
      }
      if (document.visibilityState === 'visible') {
        const hiddenDuration = hiddenSinceMs !== null ? Date.now() - hiddenSinceMs : 0;
        hiddenSinceMs = null;
        if (machine.canAutoReloadOnIdleResume(hiddenDuration)) {
          void applyWithFlush(false, hiddenDuration);
          return;
        }
        void runThrottledCheck(false);
      }
    });

    window.addEventListener('online', () => {
      void runThrottledCheck(false);
    });

    window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void runThrottledCheck(false);
      }
    }, PERIODIC_UPDATE_CHECK_MS);
  }

  activeController = {
    hasUserInteracted: () => machine.hasUserInteracted(),
    isStrokeActive,
    hasWaitingWorker: () => machine.hasWaitingWorker(),
    applyPendingUpdate: () => {
      if (!machine.hasWaitingWorker() || isStrokeActive() || applying) return false;
      void applyWithFlush(true);
      return true;
    },
    checkForUpdate: () => runThrottledCheck(true),
    registerFlushHook: (fn) => {
      flushHook = fn;
    },
    onWaitingChange: (listener) => machine.onWaitingChange(listener),
  };
  return activeController;
}
