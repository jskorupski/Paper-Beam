import { PARENT_GATE_HOLD_MS } from '../core/constants';
import type { BackupRestoreResult, PaperId, StudioPreferences, ThemePreference } from '../core/types';
import { bindTimedHoldPointer, isHoldTargetValid } from '../input/hold-ring';
import type { StudioDatabase } from '../storage/studio-db';
import { hasOtherOpenDialog, prepDialogReturn } from './a11y-focus-helpers';
import { setCssProps } from './dom-svg-helpers';
import { type BooleanPrefKey, renderParentGateCard } from './parent-gate-view';
import { getPwaUpdateController } from './pwa-update-lifecycle';
import { getSystemTheme } from './theme-controller';

export const PARENT_HOLD_DURATION_MS = PARENT_GATE_HOLD_MS;

export interface ParentGateCallbacks {
  db: StudioDatabase;
  getPrefs(): StudioPreferences;
  getActivePaper?: () => PaperId;
  getActiveCanvas(): HTMLCanvasElement;
  onAfterExport?: () => void;
  onUpdatePrefs(patch: Partial<StudioPreferences>): void;
  onExportBackup(): Promise<string>;
  onImportBackup(json: string): Promise<BackupRestoreResult>;
  onTapFeedback(): void;
  onBeforeOpen?: () => void;
  onBeforeRefreshStorage?: () => Promise<void>;
}

function formatStorageSize(bytes: number): string {
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return gb >= 10 ? `${gb.toFixed(0)} GB` : `${gb.toFixed(1)} GB`;
  const mb = bytes / (1024 * 1024);
  return mb >= 10 ? `${mb.toFixed(0)} MB` : `${mb.toFixed(1)} MB`;
}

/**
 * Parent Area Modal unlocked by a continuous 2000ms hold on `#btn-parent-gate`.
 * Renders editorial Fraunces + Plus Jakarta Sans controls inside `#parent-gate-card`.
 */
export class ParentGateModal {
  private shell: HTMLElement;
  private callbacks: ParentGateCallbacks;
  private gateBtn: HTMLButtonElement;
  private dialog: HTMLDialogElement;
  private card: HTMLElement;

  private cancelPointerHold: (() => void) | null = null;

  private toggleInputs = new Map<BooleanPrefKey, HTMLInputElement>();
  private themeButtons = new Map<ThemePreference, HTMLButtonElement>();
  private storageLabelEl: HTMLElement | null = null;
  private storageTrackEl: HTMLElement | null = null;
  private storageFillEl: HTMLElement | null = null;
  private storageSeq = 0;
  private statusEl: HTMLElement | null = null;
  private updateBtnEl: HTMLButtonElement | null = null;
  private updateBtnLabelEl: HTMLSpanElement | null = null;
  private updateCheckInFlight = false;
  private interactiveCheckPending = false;
  private rendered = false;

  constructor(shell: HTMLElement, callbacks: ParentGateCallbacks) {
    this.shell = shell;
    this.callbacks = callbacks;

    const gateBtn = document.getElementById('btn-parent-gate');
    const dialog = document.getElementById('parent-gate-dialog');
    const card = document.getElementById('parent-gate-card');

    if (!(gateBtn instanceof HTMLButtonElement) || !(dialog instanceof HTMLDialogElement) || !card) {
      throw new Error('Missing parent gate DOM elements');
    }

    this.gateBtn = gateBtn;
    this.dialog = dialog;
    this.card = card;

    this.installHoldRing();
    this.bindHoldGate();
    this.dialog.addEventListener('click', (e) => {
      if (e.target === this.dialog) {
        this.close();
      }
    });
  }

  private installHoldRing(): void {
    this.gateBtn.style.setProperty('position', 'relative');
    const existing = this.gateBtn.querySelector('.parent-hold-ring');
    if (existing) {
      existing.className = 'hold-border-ring parent-hold-ring';
      return;
    }

    const ring = document.createElement('span');
    ring.className = 'hold-border-ring parent-hold-ring';
    ring.setAttribute('aria-hidden', 'true');
    this.gateBtn.appendChild(ring);
  }

  private cancelHold(): void {
    this.cancelPointerHold?.();
  }

  private completeHold(): void {
    this.cancelHold();
    this.callbacks.onTapFeedback();
    this.open();
  }

  private bindHoldGate(): void {
    this.cancelPointerHold = bindTimedHoldPointer({
      button: this.gateBtn,
      shell: this.shell,
      durationMs: PARENT_HOLD_DURATION_MS,
      useCompletionTimer: true,
      canStart: () => !this.dialog.open,
      onComplete: () => this.completeHold(),
    });

    this.gateBtn.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      if (this.dialog.open || !isHoldTargetValid(this.gateBtn, this.shell)) return;
      this.completeHold();
    });
  }

  private applyUnstyledFallbackLayout(): void {
    const computed = window.getComputedStyle(this.card);
    if (computed.backgroundColor !== 'rgba(0, 0, 0, 0)' && computed.backgroundColor !== 'transparent') {
      return;
    }
    setCssProps(this.card, {
      background: 'var(--clay-bg)',
      border: '3px solid var(--clay-border)',
      'border-radius': '28px',
      padding: '20px',
      width: 'min(94vw, 620px)',
      'max-height': '86dvh',
      'overflow-y': 'auto',
      'box-shadow': '0 22px 48px rgba(45, 36, 28, 0.25)',
      display: 'flex',
      'flex-direction': 'column',
      gap: '14px',
    });
  }

  private renderCard(): void {
    if (this.rendered) return;
    this.rendered = true;
    const refs = renderParentGateCard({
      shell: this.shell,
      dialog: this.dialog,
      card: this.card,
      toggleInputs: this.toggleInputs,
      themeButtons: this.themeButtons,
      getPrefs: () => this.callbacks.getPrefs(),
      getActivePaper: this.callbacks.getActivePaper,
      getActiveCanvas: () => this.callbacks.getActiveCanvas(),
      onAfterExport: this.callbacks.onAfterExport,
      onUpdatePrefs: (patch) => this.callbacks.onUpdatePrefs(patch),
      onExportBackup: () => this.callbacks.onExportBackup(),
      onImportBackup: (json) => this.callbacks.onImportBackup(json),
      onTapFeedback: () => this.callbacks.onTapFeedback(),
      close: () => this.close(),
      syncToggleStates: () => this.syncToggleStates(),
      setStatus: (msg) => this.setStatus(msg),
      refreshStorageMeter: () => this.refreshStorageMeter(),
      syncUpdateButton: () => this.syncUpdateButton(),
      runUpdateCheck: (interactive) => this.runUpdateCheck(interactive),
      applyUnstyledFallbackLayout: () => this.applyUnstyledFallbackLayout(),
    });
    this.storageLabelEl = refs.storageLabelEl;
    this.storageTrackEl = refs.storageTrackEl;
    this.storageFillEl = refs.storageFillEl;
    this.statusEl = refs.statusEl;
    this.updateBtnEl = refs.updateBtnEl;
    this.updateBtnLabelEl = refs.updateBtnLabelEl;
    this.syncUpdateButton();
  }

  private setStatus(msg: string): void {
    if (!this.statusEl) return;
    this.statusEl.textContent = msg;
    this.statusEl.hidden = msg.length === 0;
  }

  private syncUpdateButton(): void {
    if (!this.updateBtnEl) return;
    const pwaCtrl = getPwaUpdateController();
    const needsRestart = pwaCtrl?.needsReloadForNewController() ?? false;
    const waiting = pwaCtrl?.hasWaitingWorker() ?? false;
    const installing = pwaCtrl?.hasInstallingWorker() ?? false;
    let label = 'Check for App Updates';
    if (needsRestart) {
      label = 'Restart to Finish Update';
    } else if (waiting) {
      label = 'Update App Now';
    } else if (this.updateCheckInFlight) {
      label = 'Checking for Updates...';
    } else if (installing) {
      label = 'Downloading Update...';
    }
    if (this.updateBtnLabelEl) {
      this.updateBtnLabelEl.textContent = label;
    }
    this.updateBtnEl.classList.toggle('is-update-ready', waiting || needsRestart);
    this.updateBtnEl.setAttribute('aria-busy', this.updateCheckInFlight ? 'true' : 'false');
  }

  private async runUpdateCheck(interactive: boolean): Promise<void> {
    const pwaCtrl = getPwaUpdateController();
    if (!pwaCtrl) {
      if (interactive) {
        this.setStatus('App updates are unavailable in this browser session.');
      }
      return;
    }
    if (pwaCtrl.needsReloadForNewController()) {
      this.syncUpdateButton();
      if (interactive) {
        this.setStatus('Update installed — tap Restart to Finish Update.');
      }
      return;
    }
    if (pwaCtrl.hasWaitingWorker()) {
      this.syncUpdateButton();
      if (interactive) {
        this.setStatus('New version ready — tap Update App Now.');
      }
      return;
    }
    if (this.updateCheckInFlight) {
      if (interactive) {
        this.interactiveCheckPending = true;
        this.setStatus('Checking for app updates...');
      }
      return;
    }
    this.updateCheckInFlight = true;
    this.interactiveCheckPending = interactive;
    this.syncUpdateButton();
    if (interactive) {
      this.setStatus('Checking for app updates...');
    }
    try {
      const status = await pwaCtrl.checkForUpdate();
      if (!this.dialog.open) return;
      const showAllStatuses = interactive || this.interactiveCheckPending;
      if (status === 'update-ready') {
        this.setStatus('New version ready — tap Update App Now.');
      } else if (status === 'downloading') {
        this.setStatus('Downloading new version in background...');
      } else if (showAllStatuses) {
        if (status === 'up-to-date') {
          this.setStatus('PaperBeam is up to date.');
        } else if (status === 'offline') {
          this.setStatus('Offline — connect to Wi-Fi to check for updates.');
        } else {
          this.setStatus('App updates are unavailable in this browser session.');
        }
      }
    } finally {
      this.updateCheckInFlight = false;
      this.interactiveCheckPending = false;
      this.syncUpdateButton();
    }
  }

  private syncToggleStates(): void {
    const prefs = this.callbacks.getPrefs();
    for (const [key, input] of this.toggleInputs) {
      input.checked = Boolean(prefs[key]);
    }
    const sysLabel = getSystemTheme() === 'dark' ? 'Dark' : 'Light';
    for (const [pref, btn] of this.themeButtons) {
      const checked = prefs.themePreference === pref;
      btn.setAttribute('aria-checked', checked ? 'true' : 'false');
      btn.tabIndex = checked ? 0 : -1;
      if (pref === 'system') {
        const lbl = btn.querySelector('.cta-label');
        if (lbl) lbl.textContent = 'Auto';
        else btn.textContent = 'Auto';
        btn.setAttribute('aria-label', `Automatic System Theme (${sysLabel})`);
      }
    }
  }

  syncFromPrefs(): void {
    if (this.rendered) {
      this.syncToggleStates();
    }
  }

  private async refreshStorageMeter(): Promise<void> {
    if (!this.storageLabelEl || !this.storageFillEl) return;
    const seq = ++this.storageSeq;
    await this.callbacks.onBeforeRefreshStorage?.().catch(() => undefined);
    if (seq !== this.storageSeq || !this.dialog.open) return;
    const est = await this.callbacks.db.getStorageEstimate();
    if (seq !== this.storageSeq) return;
    if (est.quotaBytes > 0) {
      const rawPct = Math.min(100, Math.max(0, Math.round(est.ratio * 100)));
      const textPct = est.usageBytes === 0 ? '0%' : rawPct === 0 ? '<1%' : `${rawPct}%`;
      const barPct = est.usageBytes === 0 ? 0 : Math.max(2, rawPct);
      const usedText = formatStorageSize(est.usageBytes);
      const quotaText = formatStorageSize(est.quotaBytes);
      this.storageLabelEl.textContent = `Local Storage: ${usedText} used of ${quotaText} (${textPct})`;
      this.storageFillEl.style.setProperty('width', `${barPct}%`);
      this.storageTrackEl?.setAttribute('aria-valuenow', String(rawPct));
      this.storageTrackEl?.setAttribute('aria-valuetext', `${usedText} of ${quotaText} (${textPct})`);
    } else {
      this.storageLabelEl.textContent = 'Local Storage: Active (on-device IndexedDB)';
      this.storageFillEl.style.setProperty('width', '8%');
      this.storageTrackEl?.removeAttribute('aria-valuenow');
      this.storageTrackEl?.setAttribute('aria-valuetext', 'Active');
    }
  }

  open(): void {
    this.cancelHold();
    if (this.dialog.open || hasOtherOpenDialog(this.dialog)) return;
    prepDialogReturn(this.dialog, ['btn-desk-menu'], this.gateBtn, true);
    this.callbacks.onBeforeOpen?.();
    this.renderCard();
    this.syncToggleStates();
    this.syncUpdateButton();
    this.setStatus('');
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
    void this.refreshStorageMeter();
    void this.runUpdateCheck(false);
  }

  close(): void {
    this.cancelHold();
    if (this.dialog.open) {
      this.dialog.close();
    }
  }
}
