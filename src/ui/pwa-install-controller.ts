import { hasOtherOpenDialog, prepDialogReturn } from './a11y-focus-helpers';
import { ensureInstallHelpDialogShell } from './studio-dialog-shells';

/**
 * Zero-clutter Cross-Platform PWA Install Coordinator.
 * Captures `beforeinstallprompt` early, detects iOS/iPadOS/Android/macOS Safari vs standalone states,
 * surfaces a menu-only Install action when non-installed, and drives iOS Add-to-Home-Screen guidance.
 */

export type InstallPlatform =
  'installed' | 'native-prompt' | 'ios-safari' | 'ios-other' | 'macos-safari' | 'browser-manual';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export interface InstallDetectionEnv {
  userAgent: string;
  maxTouchPoints: number;
  standalone?: boolean;
  referrer?: string;
  matchDisplayMode?: (
    mode: 'standalone' | 'fullscreen' | 'minimal-ui' | 'window-controls-overlay'
  ) => boolean;
}

declare global {
  interface Window {
    __PB_DEFERRED_INSTALL_PROMPT?: BeforeInstallPromptEvent | null;
  }
}

export interface PwaInstallController {
  getPlatform: () => InstallPlatform;
  isInstalled: () => boolean;
  canPromptNatively: () => boolean;
  shouldShowDeskInstallMenu: () => boolean;
  triggerNativeInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
  openInstallHelpDialog: (returnTrigger?: HTMLElement | null) => void;
  closeInstallHelpDialog: () => void;
  onChange: (listener: (platform: InstallPlatform) => void) => () => void;
}

export function detectInstalledState(env: InstallDetectionEnv): boolean {
  if (env.standalone === true) return true;
  if (env.referrer?.startsWith('android-app://')) return true;
  if (env.matchDisplayMode) {
    for (const mode of ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'] as const) {
      if (env.matchDisplayMode(mode)) return true;
    }
  }
  return false;
}

export function isIosOrIpadOs(ua: string, maxTouchPoints: number): boolean {
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  return /Macintosh/i.test(ua) && maxTouchPoints > 1;
}

export function detectInstallPlatform(env: InstallDetectionEnv, hasNativePrompt: boolean): InstallPlatform {
  if (detectInstalledState(env)) return 'installed';
  if (hasNativePrompt) return 'native-prompt';

  const ua = env.userAgent;
  if (isIosOrIpadOs(ua, env.maxTouchPoints)) {
    const isAltIosBrowser =
      /CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|GSA|Chrome|Chromium|Firefox|Edg\/|OPR\/|Brave/i.test(ua);
    const isInAppWebView =
      /FBAN|FBAV|Instagram|Line\/|Twitter|WhatsApp|Snapchat|MicroMessenger|BytedanceWebview|TikTok|LinkedInApp|Pinterest|Slack|Discord|Telegram/i.test(
        ua
      );
    const isSafariEngine = /Safari/i.test(ua) && /Version\//i.test(ua);
    if (!isAltIosBrowser && !isInAppWebView && isSafariEngine) {
      return 'ios-safari';
    }
    return 'ios-other';
  }

  const isMacDesktop = /Macintosh/i.test(ua) && env.maxTouchPoints <= 1;
  const isMacSafari =
    isMacDesktop && /Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox|OPR|Brave/i.test(ua);
  if (isMacSafari) return 'macos-safari';

  return 'browser-manual';
}

export function shouldShowDeskInstallMenuOption(platform: InstallPlatform): boolean {
  return platform === 'native-prompt' || platform === 'ios-safari' || platform === 'ios-other';
}

function readBrowserEnv(): InstallDetectionEnv {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const standalone =
    nav && 'standalone' in nav ? Boolean((nav as Navigator & { standalone?: boolean }).standalone) : false;
  return {
    userAgent: nav?.userAgent ?? '',
    maxTouchPoints: nav?.maxTouchPoints ?? 0,
    standalone,
    referrer: typeof document !== 'undefined' ? document.referrer : '',
    matchDisplayMode: (mode) =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia(`(display-mode: ${mode})`).matches,
  };
}

let activeInstallCtrl: PwaInstallController | null = null;

export function getPwaInstallController(): PwaInstallController | null {
  return activeInstallCtrl;
}

export function initPwaInstallController(): PwaInstallController {
  if (activeInstallCtrl) return activeInstallCtrl;

  let deferredPrompt: BeforeInstallPromptEvent | null =
    typeof window !== 'undefined' ? (window.__PB_DEFERRED_INSTALL_PROMPT ?? null) : null;
  let installedInSession = false;
  if (typeof window !== 'undefined') {
    window.__PB_DEFERRED_INSTALL_PROMPT = null;
  }
  const listeners = new Set<(platform: InstallPlatform) => void>();

  const computePlatform = (): InstallPlatform => {
    if (installedInSession) return 'installed';
    return detectInstallPlatform(readBrowserEnv(), deferredPrompt !== null);
  };
  const notify = () => {
    const p = computePlatform();
    for (const listener of listeners) listener(p);
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      installedInSession = false;
      deferredPrompt = e as BeforeInstallPromptEvent;
      window.__PB_DEFERRED_INSTALL_PROMPT = null;
      notify();
    });

    window.addEventListener('appinstalled', () => {
      installedInSession = true;
      deferredPrompt = null;
      window.__PB_DEFERRED_INSTALL_PROMPT = null;
      notify();
    });

    if (typeof window.matchMedia === 'function') {
      for (const mode of ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'] as const) {
        window.matchMedia(`(display-mode: ${mode})`).addEventListener?.('change', () => notify());
      }
    }
  }

  const closeInstallHelpDialog = () => {
    const dlg = typeof document !== 'undefined' ? document.getElementById('install-help-dialog') : null;
    if (dlg instanceof HTMLDialogElement && dlg.open) {
      dlg.close();
    }
  };

  const openInstallHelpDialog = (returnTrigger?: HTMLElement | null) => {
    ensureInstallHelpDialogShell();
    const dlg = typeof document !== 'undefined' ? document.getElementById('install-help-dialog') : null;
    if (!(dlg instanceof HTMLDialogElement) || hasOtherOpenDialog(dlg)) return;
    const isAltIos = computePlatform() === 'ios-other';
    const heading = dlg.querySelector<HTMLElement>('.parent-gate-title');
    if (heading) {
      heading.textContent = isAltIos ? 'Open in Safari to Install' : 'Add PaperBeam to Home Screen';
    }
    const stepsList = document.getElementById('install-help-steps');
    if (stepsList) {
      stepsList.hidden = isAltIos;
    }
    const altNote = document.getElementById('install-help-alt-browser');
    if (altNote) {
      altNote.hidden = !isAltIos;
    }
    prepDialogReturn(dlg, ['btn-desk-menu'], returnTrigger, Boolean(returnTrigger));
    if (!dlg.open) {
      dlg.showModal();
    }
  };

  activeInstallCtrl = {
    getPlatform: computePlatform,
    isInstalled: () => computePlatform() === 'installed',
    canPromptNatively: () => deferredPrompt !== null,
    shouldShowDeskInstallMenu: () => shouldShowDeskInstallMenuOption(computePlatform()),
    triggerNativeInstall: async () => {
      if (!deferredPrompt) return 'unavailable';
      const promptEvent = deferredPrompt;
      deferredPrompt = null;
      try {
        await promptEvent.prompt();
        const choice = await promptEvent.userChoice;
        if (choice.outcome === 'accepted') {
          installedInSession = true;
        }
        notify();
        return choice.outcome;
      } catch {
        notify();
        return 'dismissed';
      }
    },
    openInstallHelpDialog,
    closeInstallHelpDialog,
    onChange: (listener) => {
      listeners.add(listener);
      listener(computePlatform());
      return () => listeners.delete(listener);
    },
  };

  return activeInstallCtrl;
}

/**
 * Binds the shared `#btn-desk-install` button and `#install-help-dialog` backdrop dismissal
 * inside the studio shell. Returns an unsubscribe callback.
 */
export function bindDeskInstallUi(): () => void {
  ensureInstallHelpDialogShell();
  const ctrl = activeInstallCtrl ?? initPwaInstallController();
  const installBtn = document.getElementById('btn-desk-install');
  const installDlg = document.getElementById('install-help-dialog');
  const onBackdropClick = (e: MouseEvent) => {
    if (installDlg instanceof HTMLDialogElement && e.target === installDlg) {
      installDlg.close();
    }
  };
  if (installDlg instanceof HTMLDialogElement) {
    installDlg.addEventListener('click', onBackdropClick);
  }
  const unsubscribe = ctrl.onChange((platform) => {
    if (!(installBtn instanceof HTMLButtonElement)) return;
    const show = ctrl.shouldShowDeskInstallMenu();
    installBtn.hidden = !show;
    installBtn.setAttribute(
      'aria-label',
      platform === 'ios-safari' || platform === 'ios-other' ? 'Add to Home Screen' : 'Install Offline App'
    );
  });
  return () => {
    unsubscribe();
    if (installDlg instanceof HTMLDialogElement) {
      installDlg.removeEventListener('click', onBackdropClick);
    }
  };
}

/**
 * Populates the Parent Settings Offline App & Install card safely with platform-accurate UI.
 */
export function populateParentInstallSection(opts: {
  titleEl: HTMLElement;
  bodyEl: HTMLElement;
  installBtn: HTMLButtonElement;
  platform: InstallPlatform;
}): void {
  const { titleEl, bodyEl, installBtn, platform } = opts;
  if (platform === 'installed') {
    titleEl.textContent = 'Offline App Installed';
    bodyEl.textContent = 'PaperBeam is running as an installed on-device app with automatic offline updates.';
    installBtn.hidden = true;
    return;
  }
  if (platform === 'native-prompt') {
    titleEl.textContent = 'Install Offline App';
    bodyEl.textContent =
      'Install PaperBeam on this device for full-screen drawing, instant offline launch, and safer artwork storage.';
    installBtn.hidden = false;
    return;
  }
  if (platform === 'ios-safari') {
    titleEl.textContent = 'iPhone & iPad Safari: Add to Home Screen';
    bodyEl.textContent =
      'Tap Safari’s Share button (square with up arrow), then choose Add to Home Screen so PaperBeam runs full-screen offline and preserves artworks beyond 7-day tab cleanup.';
    installBtn.hidden = true;
    return;
  }
  if (platform === 'ios-other') {
    titleEl.textContent = 'Open in Safari to Install on iOS';
    bodyEl.textContent =
      'Alternate and in-app browsers on iPhone/iPad (such as Chrome, Firefox, or Edge) cannot install web apps directly. Open this link in Safari, then tap Share → Add to Home Screen for full-screen offline use.';
    installBtn.hidden = true;
    return;
  }
  if (platform === 'macos-safari') {
    titleEl.textContent = 'Add PaperBeam to Your Mac Dock';
    bodyEl.textContent =
      'In macOS Safari, choose File → Add to Dock for full-screen offline creative sessions with local on-device saves.';
    installBtn.hidden = true;
    return;
  }
  titleEl.textContent = 'Install for Full-Screen Offline Use';
  bodyEl.textContent =
    'Use your browser menu (Install App or Add to Home Screen) to keep PaperBeam offline on this device.';
  installBtn.hidden = true;
}
