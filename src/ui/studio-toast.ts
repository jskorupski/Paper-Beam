let infoToastTimerId = 0;
let infoToastRafId = 0;

/** Pre-mounts the polite `#studio-info-toast` live region so AT observes the very first message. */
export function ensureInfoToast(shell: HTMLElement): HTMLElement {
  let toast = document.getElementById('studio-info-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'studio-info-toast';
    toast.className = 'studio-info-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.hidden = true;
    shell.appendChild(toast);
  }
  return toast;
}

/** Displays a transient polite status toast inside the studio shell. */
export function showInfoToast(shell: HTMLElement, message: string): void {
  const existed = Boolean(document.getElementById('studio-info-toast'));
  const toast = ensureInfoToast(shell);
  if (infoToastRafId && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(infoToastRafId);
    infoToastRafId = 0;
  }
  toast.hidden = false;
  if (!existed && typeof requestAnimationFrame === 'function') {
    toast.textContent = '';
    infoToastRafId = requestAnimationFrame(() => {
      infoToastRafId = 0;
      toast.textContent = message;
    });
  } else {
    toast.textContent = message;
  }
  if (infoToastTimerId) window.clearTimeout(infoToastTimerId);
  infoToastTimerId = window.setTimeout(() => {
    toast.hidden = true;
  }, 3500);
}
