/**
 * PWA Offline & Update Lifecycle Coordinator (`PWA-UPDATE-01`).
 * Latches `hasUserInteracted` on first pointer/keyboard input so cold-boot SW activations
 * NEVER reload mid-stroke or interrupt a drawing session, and exposes triple-guarded manual update apply.
 */

export interface PwaUpdateController {
  hasUserInteracted(): boolean;
  isStrokeActive(): boolean;
  hasWaitingWorker(): boolean;
  applyPendingUpdate(): boolean;
  onWaitingChange(listener: (waiting: boolean) => void): () => void;
}

export interface PwaLifecycleHost {
  hadControllerAtBoot: boolean;
  isStrokeActive: () => boolean;
  reloadPage: () => void;
}

export class PwaUpdateStateMachine {
  private interacted = false;
  private approved = false;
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
    return !this.interacted && !this.host.isStrokeActive() && this.host.hadControllerAtBoot;
  }

  canAutoReloadOnControllerChange(hasWaiting = this.waitingWorker !== null): boolean {
    if (this.host.isStrokeActive()) return false;
    if (this.approved) return true;
    if (this.interacted) return false;
    return this.host.hadControllerAtBoot || hasWaiting;
  }

  triggerSafeReload(): void {
    if (this.reloadTriggered || this.host.isStrokeActive()) return;
    this.reloadTriggered = true;
    this.host.reloadPage();
  }

  applyPendingUpdate(fallbackTimerMs = 1500): boolean {
    const waiting = this.waitingWorker;
    if (!waiting || this.host.isStrokeActive()) return false;
    this.approved = true;

    const onStateChange = () => {
      if (waiting.state === 'activated') {
        waiting.removeEventListener('statechange', onStateChange);
        this.triggerSafeReload();
      }
    };
    waiting.addEventListener('statechange', onStateChange);
    waiting.postMessage({ type: 'SKIP_WAITING' });

    window.setTimeout(() => {
      if (!this.reloadTriggered && !this.host.isStrokeActive()) {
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

export function initPwaUpdateLifecycle(): PwaUpdateController {
  if (activeController) return activeController;

  const isStrokeActive = () => document.getElementById('app-shell')?.dataset.strokeActive === 'true';
  const hadControllerAtBoot =
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    Boolean(navigator.serviceWorker.controller);

  const machine = new PwaUpdateStateMachine({
    hadControllerAtBoot,
    isStrokeActive,
    reloadPage: () => window.location.reload(),
  });

  const latchInput = () => machine.markUserInteracted();
  window.addEventListener('pointerdown', latchInput, { capture: true, passive: true, once: true });
  window.addEventListener('keydown', latchInput, { capture: true, passive: true, once: true });

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && window.location.port !== '8443') {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // Multi-tab & stroke guard: reload only if explicitly approved or before first user interaction
      if (machine.canAutoReloadOnControllerChange()) {
        machine.triggerSafeReload();
      }
    });

    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('/sw.js', { updateViaCache: 'none' })
        .then((reg) => {
          const watchInstalling = (installing: ServiceWorker | null) => {
            if (!installing) return;
            installing.addEventListener('statechange', () => {
              if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                machine.setWaitingWorker(installing);
              }
            });
          };
          if (reg.waiting) {
            machine.setWaitingWorker(reg.waiting);
          }
          if (reg.installing) {
            watchInstalling(reg.installing);
          }
          reg.addEventListener('updatefound', () => {
            watchInstalling(reg.installing);
          });
        })
        .catch(() => undefined);
    });
  }

  activeController = {
    hasUserInteracted: () => machine.hasUserInteracted(),
    isStrokeActive,
    hasWaitingWorker: () => machine.hasWaitingWorker(),
    applyPendingUpdate: () => machine.applyPendingUpdate(),
    onWaitingChange: (listener) => machine.onWaitingChange(listener),
  };
  return activeController;
}
