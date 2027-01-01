import { byId } from './dom-svg-helpers';

/**
 * PWA Offline & Update Lifecycle Coordinator (`PWA-UPDATE-01`).
 * Latches `hasUserInteracted` on first pointer/keyboard input so cold-boot SW activations
 * and idle session resumes never interrupt active drawing strokes or open dialogs,
 * plus reload-loop circuit breaking and triple-guarded manual update apply.
 */

const RELOAD_LOOP_GUARD_KEY = 'paperbeam.pwa.lastReloadAt';
export const RELOAD_COOLDOWN_MS = 10_000;
export const IDLE_RESUME_THRESHOLD_MS = 5 * 60_000;
export const IDLE_RESUME_WINDOW_MS = 15_000;
const UPDATE_CHECK_THROTTLE_MS = 60_000;
const PERIODIC_UPDATE_CHECK_MS = 30 * 60_000;

export type PwaUpdateCheckStatus = 'update-ready' | 'downloading' | 'up-to-date' | 'offline' | 'unsupported';

export interface PwaUpdateController {
  hasUserInteracted(): boolean;
  isStrokeActive(): boolean;
  hasWaitingWorker(): boolean;
  hasInstallingWorker(): boolean;
  needsReloadForNewController(): boolean;
  applyPendingUpdate(): boolean;
  checkForUpdate(): Promise<PwaUpdateCheckStatus>;
  registerFlushHook(fn: () => Promise<void>): void;
  onWaitingChange(listener: (waiting: boolean) => void): () => void;
}

export interface PwaLifecycleHost {
  hadControllerAtBoot: boolean;
  isStrokeActive: () => boolean;
  isModalOpen?: () => boolean;
  flushBeforeReload?: () => Promise<void>;
  reloadPage: () => void;
  readLastReloadAt?: () => number;
  writeLastReloadAt?: (ts: number) => void;
  now?: () => number;
}

export class PwaUpdateStateMachine {
  #interacted = false;
  #interactionSeq = 0;
  #idleResumeWindowOpen = false;
  #approved = false;
  #pendingActivationReload = false;
  #reloadTriggered = false;
  #needsReloadForNewControllerFlag = false;
  #waitingWorker: ServiceWorker | null = null;
  #listeners = new Set<(waiting: boolean) => void>();

  readonly #host: PwaLifecycleHost;

  constructor(host: PwaLifecycleHost) {
    this.#host = host;
  }

  markUserInteracted(): void {
    this.#interacted = true;
    this.#interactionSeq += 1;
    this.#idleResumeWindowOpen = false;
  }

  hasUserInteracted(): boolean {
    return this.#interacted;
  }

  isIdleResumeWindowOpen(): boolean {
    return this.#idleResumeWindowOpen;
  }

  beginIdleResumeWindow(hiddenDurationMs: number): boolean {
    if (hiddenDurationMs < IDLE_RESUME_THRESHOLD_MS) return false;
    if (this.#reloadTriggered) return false;
    if (this.#host.isStrokeActive()) return false;
    if (this.#host.isModalOpen?.()) return false;
    if (this.#isInReloadCooldown()) return false;
    this.#idleResumeWindowOpen = true;
    return true;
  }

  closeIdleResumeWindow(): void {
    this.#idleResumeWindowOpen = false;
  }

  isUpdateApproved(): boolean {
    return this.#approved;
  }

  hasWaitingWorker(): boolean {
    return this.#waitingWorker !== null;
  }

  hasPendingActivationReload(): boolean {
    return this.#pendingActivationReload;
  }

  needsReloadForNewController(): boolean {
    return this.#needsReloadForNewControllerFlag;
  }

  markControllerChangedWithoutReload(): void {
    this.#needsReloadForNewControllerFlag = true;
    this.notifyListeners();
  }

  notifyListeners(): void {
    const has = this.#waitingWorker !== null;
    for (const listener of this.#listeners) {
      listener(has);
    }
  }

  approveAndReload(): boolean {
    if (this.#reloadTriggered || this.#host.isStrokeActive()) return false;
    this.#approved = true;
    this.triggerSafeReload();
    return true;
  }

  onWaitingChange(listener: (waiting: boolean) => void): () => void {
    this.#listeners.add(listener);
    listener(this.hasWaitingWorker());
    return () => this.#listeners.delete(listener);
  }

  setWaitingWorker(worker: ServiceWorker | null): void {
    this.#waitingWorker = worker;
    this.notifyListeners();
  }

  canAutoReloadColdBoot(): boolean {
    return (
      !this.#interacted &&
      !this.#host.isStrokeActive() &&
      this.#host.hadControllerAtBoot &&
      !this.#isInReloadCooldown()
    );
  }

  canAutoReloadOnIdleResume(hiddenDurationMs: number): boolean {
    if (hiddenDurationMs < IDLE_RESUME_THRESHOLD_MS) return false;
    if (this.#waitingWorker === null || this.#reloadTriggered) return false;
    if (this.#host.isStrokeActive()) return false;
    if (this.#host.isModalOpen?.()) return false;
    return !this.#isInReloadCooldown();
  }

  canAutoReloadPendingIdleResume(): boolean {
    if (!this.#idleResumeWindowOpen) return false;
    if (this.#waitingWorker === null || this.#reloadTriggered) return false;
    if (this.#host.isStrokeActive()) return false;
    if (this.#host.isModalOpen?.()) return false;
    return !this.#isInReloadCooldown();
  }

  canAutoReloadOnControllerChange(hasWaiting = this.#waitingWorker !== null): boolean {
    if (this.#host.isStrokeActive()) return false;
    if (this.#approved) return true;
    if (this.#interacted || this.#host.isModalOpen?.()) return false;
    return this.#host.hadControllerAtBoot || hasWaiting;
  }

  notifyStrokeSettled(): void {
    if (this.#pendingActivationReload && !this.#reloadTriggered && !this.#host.isStrokeActive()) {
      this.triggerSafeReload();
    }
  }

  #isInReloadCooldown(): boolean {
    const nowMs = this.#host.now?.() ?? Date.now();
    const lastMs = this.#host.readLastReloadAt?.() ?? 0;
    return lastMs > 0 && nowMs - lastMs < RELOAD_COOLDOWN_MS;
  }

  triggerSafeReload(): void {
    if (this.#reloadTriggered) return;
    if (this.#host.isStrokeActive()) {
      this.#pendingActivationReload = true;
      return;
    }
    if (!this.#approved && this.#isInReloadCooldown()) return;
    this.#pendingActivationReload = false;
    this.#reloadTriggered = true;
    this.#host.writeLastReloadAt?.(this.#host.now?.() ?? Date.now());
    this.#host.reloadPage();
  }

  applyPendingUpdate(fallbackTimerMs = 4000, explicit = true): boolean {
    const waiting = this.#waitingWorker;
    if (!waiting || this.#host.isStrokeActive()) return false;
    if (explicit) {
      this.#approved = true;
    } else if (this.#isInReloadCooldown() || this.#host.isModalOpen?.()) {
      return false;
    }

    const startInteractionSeq = this.#interactionSeq;
    const canFinishReload = (): boolean =>
      explicit ||
      this.#approved ||
      (this.#interactionSeq === startInteractionSeq &&
        !this.#host.isStrokeActive() &&
        !this.#host.isModalOpen?.() &&
        !this.#isInReloadCooldown());

    const finishReload = () => {
      if (this.#reloadTriggered) return;
      if (!canFinishReload()) return;
      if (this.#host.flushBeforeReload) {
        void this.#host.flushBeforeReload().then(() => {
          if (this.#reloadTriggered || !canFinishReload()) return;
          this.triggerSafeReload();
        });
        return;
      }
      this.triggerSafeReload();
    };

    if (waiting.state === 'activated') {
      finishReload();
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
        finishReload();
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
      if (this.#reloadTriggered) return;
      if (waiting.state === 'redundant') {
        this.setWaitingWorker(null);
        return;
      }
      if ((explicit || this.#approved) && this.#host.isStrokeActive()) {
        this.#pendingActivationReload = true;
      } else {
        finishReload();
      }
    }, fallbackTimerMs);
    return true;
  }
}

let activeController: PwaUpdateController | null = null;

/** Returns the active singleton `PwaUpdateController` if `initPwaUpdateLifecycle` has run. */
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

/**
 * Initializes immediate SW update checks and wires cold-boot, idle-resume (`>= 5 min`),
 * and manual Parent Settings update flows with stroke/modal protection.
 */
export function initPwaUpdateLifecycle(): PwaUpdateController {
  if (activeController) return activeController;

  const isStrokeActive = () => byId('app-shell')?.dataset.strokeActive === 'true';
  const isModalOpen = () => {
    if (document.querySelector('dialog[open]')) return true;
    const stickerDrawer = byId('sticker-studio-drawer');
    return Boolean(stickerDrawer && !stickerDrawer.hidden);
  };
  const hadControllerAtBoot =
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    Boolean(navigator.serviceWorker.controller);

  let flushHook: (() => Promise<void>) | null = null;
  const flushBeforeReload = async () => {
    if (!flushHook) return;
    try {
      await Promise.race([flushHook(), new Promise<void>((resolve) => window.setTimeout(resolve, 1500))]);
    } catch {
      // Non-fatal: still complete deferred reload
    }
  };

  const machine = new PwaUpdateStateMachine({
    hadControllerAtBoot,
    isStrokeActive,
    isModalOpen,
    flushBeforeReload,
    reloadPage: () => window.location.reload(),
    readLastReloadAt: safeReadLastReloadAt,
    writeLastReloadAt: safeWriteLastReloadAt,
  });

  let activeReg: ServiceWorkerRegistration | null = null;
  let regPromise: Promise<ServiceWorkerRegistration | null> | null = null;
  let installingWorker: ServiceWorker | null = null;
  const watchedWorkers = new WeakSet<ServiceWorker>();
  let lastCheckMs = 0;
  let hiddenSinceMs: number | null =
    typeof document !== 'undefined' && document.visibilityState === 'hidden' ? Date.now() : null;
  let idleResumeCleanup: (() => void) | null = null;
  let applying = false;

  const clearIdleResumeWindow = () => {
    machine.closeIdleResumeWindow();
    if (idleResumeCleanup) {
      const cleanup = idleResumeCleanup;
      idleResumeCleanup = null;
      cleanup();
    }
  };

  const latchInput = () => {
    machine.markUserInteracted();
    clearIdleResumeWindow();
  };
  window.addEventListener('pointerdown', latchInput, { capture: true, passive: true });
  window.addEventListener('keydown', latchInput, { capture: true, passive: true });

  const openIdleResumeWindow = (hiddenDurationMs: number) => {
    clearIdleResumeWindow();
    if (!machine.beginIdleResumeWindow(hiddenDurationMs)) return;
    const onInput = () => {
      machine.markUserInteracted();
      clearIdleResumeWindow();
    };
    window.addEventListener('pointerdown', onInput, { capture: true, passive: true });
    window.addEventListener('keydown', onInput, { capture: true, passive: true });
    const timerId = window.setTimeout(clearIdleResumeWindow, IDLE_RESUME_WINDOW_MS);
    idleResumeCleanup = () => {
      window.removeEventListener('pointerdown', onInput, { capture: true });
      window.removeEventListener('keydown', onInput, { capture: true });
      window.clearTimeout(timerId);
    };
  };

  const settleStroke = () => {
    window.setTimeout(() => {
      if (!machine.hasPendingActivationReload() || isStrokeActive()) return;
      void flushBeforeReload().then(() => machine.notifyStrokeSettled());
    }, 0);
  };
  window.addEventListener('pointerup', settleStroke, { capture: true, passive: true });
  window.addEventListener('pointercancel', settleStroke, { capture: true, passive: true });

  const applyWithFlush = async (
    mode: 'explicit' | 'cold-boot' | 'idle-resume' | 'pending-idle-resume',
    idleDurationMs?: number
  ): Promise<boolean> => {
    if (applying || !machine.hasWaitingWorker() || isStrokeActive()) return false;
    applying = true;
    try {
      await flushBeforeReload();
      if (mode === 'idle-resume') {
        if (
          !machine.canAutoReloadOnIdleResume(idleDurationMs ?? 0) ||
          !machine.canAutoReloadPendingIdleResume()
        ) {
          return false;
        }
        clearIdleResumeWindow();
      } else if (mode === 'pending-idle-resume') {
        if (!machine.canAutoReloadPendingIdleResume()) return false;
        clearIdleResumeWindow();
      } else if (mode === 'cold-boot') {
        if (!machine.canAutoReloadColdBoot()) return false;
      }
      return machine.applyPendingUpdate(4000, mode === 'explicit');
    } finally {
      applying = false;
    }
  };

  const handleWaitingDiscovered = (worker: ServiceWorker | null) => {
    machine.setWaitingWorker(worker);
    if (worker && machine.canAutoReloadColdBoot()) {
      void applyWithFlush('cold-boot');
    } else if (worker && machine.canAutoReloadPendingIdleResume()) {
      void applyWithFlush('pending-idle-resume');
    }
  };

  const watchInstalling = (installing: ServiceWorker | null) => {
    if (!installing) return;
    if (installing.state === 'installing') {
      installingWorker = installing;
    }
    if (watchedWorkers.has(installing)) return;
    watchedWorkers.add(installing);
    installing.addEventListener('statechange', () => {
      if (
        installingWorker === installing &&
        (installing.state === 'installed' ||
          installing.state === 'activated' ||
          installing.state === 'redundant')
      ) {
        installingWorker = null;
      }
      if (installing.state === 'installed' && navigator.serviceWorker.controller) {
        handleWaitingDiscovered(installing);
      } else if (installing.state === 'redundant') {
        machine.notifyListeners();
      }
    });
  };

  const ensureRegistration = (): Promise<ServiceWorkerRegistration | null> => {
    if (activeReg) return Promise.resolve(activeReg);
    if (!regPromise) {
      regPromise = registerServiceWorker().finally(() => {
        regPromise = null;
      });
    }
    return regPromise;
  };

  const runThrottledCheck = async (force = false): Promise<PwaUpdateCheckStatus> => {
    if (
      typeof navigator === 'undefined' ||
      !('serviceWorker' in navigator) ||
      window.location.port === '8443'
    ) {
      return 'unsupported';
    }
    if (!activeReg && (regPromise || navigator.onLine !== false)) {
      await ensureRegistration();
    }
    if (!activeReg) {
      return navigator.onLine === false ? 'offline' : 'unsupported';
    }
    if (activeReg.waiting && !machine.hasWaitingWorker()) {
      handleWaitingDiscovered(activeReg.waiting);
    }
    if (machine.hasWaitingWorker()) {
      return 'update-ready';
    }
    if (navigator.onLine === false) {
      return 'offline';
    }
    const now = Date.now();
    if (!force && now - lastCheckMs < UPDATE_CHECK_THROTTLE_MS) {
      return activeReg.installing || installingWorker ? 'downloading' : 'up-to-date';
    }
    lastCheckMs = now;
    try {
      await activeReg.update();
    } catch {
      return 'offline';
    }
    if (activeReg.waiting) {
      handleWaitingDiscovered(activeReg.waiting);
      return 'update-ready';
    }
    if (activeReg.installing) {
      watchInstalling(activeReg.installing);
      return 'downloading';
    }
    return machine.hasWaitingWorker() ? 'update-ready' : 'up-to-date';
  };

  const registerServiceWorker = (): Promise<ServiceWorkerRegistration | null> => {
    return navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        activeReg = reg;
        lastCheckMs = Date.now();
        if (reg.waiting) {
          handleWaitingDiscovered(reg.waiting);
        }
        if (reg.installing) {
          watchInstalling(reg.installing);
        }
        reg.addEventListener('updatefound', () => {
          watchInstalling(reg.installing);
        });
        return reg;
      })
      .catch(() => null);
  };

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && window.location.port !== '8443') {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (activeReg && !activeReg.waiting) {
        machine.setWaitingWorker(null);
      }
      if (machine.canAutoReloadOnControllerChange()) {
        void flushBeforeReload().then(() => {
          if (machine.canAutoReloadOnControllerChange()) {
            machine.triggerSafeReload();
          } else if (hadControllerAtBoot) {
            machine.markControllerChangedWithoutReload();
          }
        });
      } else if (hadControllerAtBoot) {
        machine.markControllerChangedWithoutReload();
      }
    });

    void ensureRegistration();

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        hiddenSinceMs = Date.now();
        clearIdleResumeWindow();
        return;
      }
      if (document.visibilityState === 'visible') {
        const hiddenDuration = hiddenSinceMs !== null ? Date.now() - hiddenSinceMs : 0;
        hiddenSinceMs = null;
        if (machine.canAutoReloadOnIdleResume(hiddenDuration)) {
          openIdleResumeWindow(hiddenDuration);
          void applyWithFlush('idle-resume', hiddenDuration);
          return;
        }
        if (hiddenDuration >= IDLE_RESUME_THRESHOLD_MS) {
          openIdleResumeWindow(hiddenDuration);
          void runThrottledCheck(true).then((status) => {
            if (status !== 'downloading' && status !== 'update-ready') {
              clearIdleResumeWindow();
            }
          });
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
    hasInstallingWorker: () => installingWorker !== null || Boolean(activeReg?.installing),
    needsReloadForNewController: () => machine.needsReloadForNewController(),
    applyPendingUpdate: () => {
      if (isStrokeActive() || applying) return false;
      if (machine.needsReloadForNewController()) {
        applying = true;
        void flushBeforeReload()
          .then(() => {
            machine.approveAndReload();
          })
          .finally(() => {
            applying = false;
          });
        return true;
      }
      if (!machine.hasWaitingWorker()) return false;
      void applyWithFlush('explicit');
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
