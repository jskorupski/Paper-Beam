(() => {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    window.__PB_DEFERRED_INSTALL_PROMPT = event;
  });

  const RECOVERY_KEY = 'paperbeam.pwa.bootRecoveryAt';
  const RECOVERY_COOLDOWN_MS = 30000;
  let recoveryInFlight = false;

  const isProductionShell = () => Boolean(document.querySelector('script[src*="/assets/"]'));

  const canAttemptRecovery = () => {
    try {
      if (!window.sessionStorage) return false;
      const last = Number(window.sessionStorage.getItem(RECOVERY_KEY) || '0');
      if (last > 0 && Date.now() - last < RECOVERY_COOLDOWN_MS) {
        return false;
      }
      window.sessionStorage.setItem(RECOVERY_KEY, String(Date.now()));
      return true;
    } catch {
      return false;
    }
  };

  const recoverFromBrokenShell = () => {
    if (recoveryInFlight || window.__PB_APP_BOOTED) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (!canAttemptRecovery()) return;
    recoveryInFlight = true;

    const cleanupCaches =
      'caches' in window
        ? caches
            .keys()
            .then((keys) =>
              Promise.all(
                keys.map((key) => (key.startsWith('paperbeam-') ? caches.delete(key) : Promise.resolve(false)))
              )
            )
            .catch(() => undefined)
        : Promise.resolve();

    const cleanupWorkers =
      typeof navigator !== 'undefined' && 'serviceWorker' in navigator
        ? navigator.serviceWorker
            .getRegistrations()
            .then((regs) => Promise.all(regs.map((reg) => reg.unregister().catch(() => false))))
            .catch(() => undefined)
        : Promise.resolve();

    Promise.all([cleanupCaches, cleanupWorkers]).finally(() => {
      window.location.reload();
    });
  };

  window.addEventListener(
    'error',
    (event) => {
      const target = event.target;
      if (!target || target.tagName !== 'SCRIPT') return;
      const src = target.getAttribute?.('src') || target.src || '';
      if (src.includes('/assets/') && !window.__PB_APP_BOOTED) {
        recoverFromBrokenShell();
      }
    },
    true
  );

  window.addEventListener(
    'load',
    () => {
      if (!isProductionShell() || window.__PB_APP_BOOTED) return;
      window.setTimeout(() => {
        if (isProductionShell() && !window.__PB_APP_BOOTED && navigator.onLine !== false) {
          recoverFromBrokenShell();
        }
      }, 4000);
    },
    { once: true }
  );
})();
