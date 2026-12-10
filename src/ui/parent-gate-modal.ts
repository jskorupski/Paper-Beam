import { PAPER_STOCKS } from '../core/color-palettes';
import { PARENT_GATE_HOLD_MS } from '../core/constants';
import type { BackupRestoreResult, PaperId, StudioPreferences, ThemePreference } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import { printCurrentArtworkSheet, shareOrDownloadArtworkPng } from '../storage/export-media';
import type { StudioDatabase } from '../storage/studio-db';
import { getPwaInstallController, populateParentInstallSection } from './pwa-install-controller';
import { getPwaUpdateController } from './pwa-update-lifecycle';
import { getSystemTheme } from './theme-controller';

export const PARENT_HOLD_DURATION_MS = PARENT_GATE_HOLD_MS;
const HOLD_MOVE_CANCEL_PX = 28;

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
}

type BooleanPrefKey =
  | 'tierLocked'
  | 'leftHanded'
  | 'highContrast'
  | 'reducedMotion'
  | 'colorShapeHelpers'
  | 'sfxEnabled'
  | 'hapticsEnabled';

interface ToggleSpec {
  key: BooleanPrefKey;
  title: string;
  hint: string;
}

const PARENT_TOGGLE_SPECS: readonly ToggleSpec[] = [
  { key: 'tierLocked', title: 'Lock Studio Tier', hint: 'Keep Play, Create, or Studio fixed' },
  { key: 'leftHanded', title: 'Left-Handed Desk', hint: 'Move tools rail to the right side' },
  { key: 'highContrast', title: 'High Contrast Outlines', hint: 'Bolder frames and button borders' },
  { key: 'reducedMotion', title: 'Reduced Motion', hint: 'Calm transitions with minimal motion' },
  { key: 'colorShapeHelpers', title: 'Color-Shape Crayon Symbols', hint: 'Distinct icons on each swatch' },
  { key: 'sfxEnabled', title: 'Sound Effects', hint: 'Gentle brush foley and chimes' },
  { key: 'hapticsEnabled', title: 'Haptic Feedback', hint: 'Soft tactile taps on supported devices' },
];

interface HoldSession {
  pointerId: number;
  startX: number;
  startY: number;
  startMs: number;
  timerId: number;
  rafId: number;
}

function formatMb(bytes: number): string {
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

  private holdSession: HoldSession | null = null;

  private toggleInputs = new Map<BooleanPrefKey, HTMLInputElement>();
  private themeButtons = new Map<ThemePreference, HTMLButtonElement>();
  private storageLabelEl: HTMLElement | null = null;
  private storageFillEl: HTMLElement | null = null;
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

  private updateRingProgress(progress: number): void {
    const clamped = Math.max(0, Math.min(1, progress));
    this.gateBtn.style.setProperty('--hold-deg', `${Math.round(clamped * 360)}deg`);
  }

  private cancelHold(): void {
    if (!this.holdSession) return;
    window.clearTimeout(this.holdSession.timerId);
    window.cancelAnimationFrame(this.holdSession.rafId);
    this.holdSession = null;
    this.gateBtn.classList.remove('is-holding');
    this.updateRingProgress(0);
  }

  private completeHold(): void {
    this.cancelHold();
    this.callbacks.onTapFeedback();
    this.open();
  }

  private bindHoldGate(): void {
    this.gateBtn.addEventListener('pointerdown', (e) => {
      if (e.button > 0 && e.pointerType === 'mouse') return;
      if (this.shell.dataset.strokeActive === 'true') return;
      if (this.dialog.open) return;

      this.cancelHold();
      try {
        this.gateBtn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic test pointers
      }

      const startMs = performance.now();
      this.gateBtn.classList.add('is-holding');
      this.updateRingProgress(0.02);

      const timerId = window.setTimeout(() => {
        if (!this.holdSession || this.holdSession.pointerId !== e.pointerId) return;
        this.completeHold();
      }, PARENT_HOLD_DURATION_MS);

      const tick = () => {
        if (!this.holdSession || this.holdSession.pointerId !== e.pointerId) return;
        const elapsed = performance.now() - this.holdSession.startMs;
        const progress = Math.min(1, elapsed / PARENT_HOLD_DURATION_MS);
        this.updateRingProgress(progress);
        if (progress < 1) {
          this.holdSession.rafId = window.requestAnimationFrame(tick);
        }
      };

      const rafId = window.requestAnimationFrame(tick);
      this.holdSession = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startMs,
        timerId,
        rafId,
      };
    });

    this.gateBtn.addEventListener('pointermove', (e) => {
      if (!this.holdSession || e.pointerId !== this.holdSession.pointerId) return;
      const drift = Math.hypot(e.clientX - this.holdSession.startX, e.clientY - this.holdSession.startY);
      if (drift > HOLD_MOVE_CANCEL_PX) {
        this.cancelHold();
      }
    });

    const handleRelease = (e: PointerEvent) => {
      if (!this.holdSession || e.pointerId !== this.holdSession.pointerId) return;
      const elapsed = performance.now() - this.holdSession.startMs;
      if (e.type === 'pointerup' && elapsed >= PARENT_HOLD_DURATION_MS) {
        this.completeHold();
        return;
      }
      this.cancelHold();
    };

    this.gateBtn.addEventListener('pointerup', handleRelease);
    this.gateBtn.addEventListener('pointercancel', handleRelease);
    this.gateBtn.addEventListener('pointerleave', () => {
      if (this.holdSession) {
        this.cancelHold();
      }
    });

    this.gateBtn.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      if (this.shell.dataset.strokeActive === 'true' || this.dialog.open) return;
      this.completeHold();
    });
  }

  private applyUnstyledFallbackLayout(): void {
    const computed = window.getComputedStyle(this.card);
    if (computed.backgroundColor !== 'rgba(0, 0, 0, 0)' && computed.backgroundColor !== 'transparent') {
      return;
    }
    this.card.style.setProperty('background', 'var(--clay-bg)');
    this.card.style.setProperty('border', '3px solid var(--clay-border)');
    this.card.style.setProperty('border-radius', '28px');
    this.card.style.setProperty('padding', '20px');
    this.card.style.setProperty('width', 'min(94vw, 620px)');
    this.card.style.setProperty('max-height', '86dvh');
    this.card.style.setProperty('overflow-y', 'auto');
    this.card.style.setProperty('box-shadow', '0 22px 48px rgba(45, 36, 28, 0.25)');
    this.card.style.setProperty('display', 'flex');
    this.card.style.setProperty('flex-direction', 'column');
    this.card.style.setProperty('gap', '14px');
  }

  private renderCard(): void {
    if (this.rendered) return;
    this.rendered = true;
    this.card.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'parent-gate-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'parent-gate-heading-wrap';

    const title = document.createElement('h2');
    title.className = 'parent-gate-title';
    title.textContent = 'Parent Settings';
    title.style.setProperty('font-family', 'var(--font-display)');
    title.style.setProperty('margin', '0');

    const badge = document.createElement('p');
    badge.className = 'parent-gate-subtitle';
    badge.textContent = 'Offline-first on-device art studio';
    badge.style.setProperty('font-family', 'var(--font-ui)');
    badge.style.setProperty('margin', '2px 0 0');

    titleWrap.append(title, badge);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.id = 'btn-close-parent-gate';
    closeBtn.className = 'clay-btn modal-close-btn';
    closeBtn.dataset.touchRole = 'primary';
    closeBtn.setAttribute('aria-label', 'Close Parent Settings');
    closeBtn.innerHTML =
      '<svg class="btn-svg" viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-close"/></svg>';
    bindTactileButtonTap(closeBtn, this.shell, () => {
      this.callbacks.onTapFeedback();
      this.close();
    });

    header.append(titleWrap, closeBtn);
    header.style.setProperty('display', 'flex');
    header.style.setProperty('align-items', 'center');
    header.style.setProperty('justify-content', 'space-between');
    header.style.setProperty('gap', '12px');

    const toggleList = document.createElement('div');
    toggleList.className = 'parent-toggle-list';

    const themeCard = document.createElement('div');
    themeCard.className = 'parent-theme-card';
    const themeTitle = document.createElement('div');
    themeTitle.className = 'parent-toggle-label';
    themeTitle.textContent = 'Desk Appearance';
    const themeHint = document.createElement('div');
    themeHint.className = 'parent-toggle-hint';
    themeHint.textContent = 'Match device setting or choose light/dark desk (canvas colors stay true)';
    const themeGroup = document.createElement('div');
    themeGroup.id = 'parent-theme-group';
    themeGroup.className = 'parent-theme-group';
    themeGroup.setAttribute('role', 'radiogroup');
    themeGroup.setAttribute('aria-label', 'Desk Appearance');

    const themeOptions: readonly { pref: ThemePreference; label: string; icon: string }[] = [
      { pref: 'system', label: 'Auto', icon: '#icon-theme-auto' },
      { pref: 'light', label: 'Light', icon: '#icon-theme-light' },
      { pref: 'dark', label: 'Dark', icon: '#icon-theme-dark' },
    ];
    for (const opt of themeOptions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'clay-btn parent-theme-btn';
      btn.setAttribute('role', 'radio');
      btn.dataset.touchRole = 'primary';
      btn.dataset.themePref = opt.pref;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'btn-svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', opt.icon);
      svg.appendChild(use);
      const span = document.createElement('span');
      span.className = 'cta-label';
      span.textContent = opt.label;
      btn.append(svg, span);
      bindTactileButtonTap(btn, this.shell, () => {
        this.callbacks.onTapFeedback();
        this.callbacks.onUpdatePrefs({ themePreference: opt.pref });
        this.syncToggleStates();
      });
      this.themeButtons.set(opt.pref, btn);
      themeGroup.appendChild(btn);
    }
    themeCard.append(themeTitle, themeHint, themeGroup);
    toggleList.appendChild(themeCard);

    for (const spec of PARENT_TOGGLE_SPECS) {
      const row = document.createElement('label');
      row.className = 'parent-toggle-row';
      row.style.setProperty('min-height', '48px');

      const textCol = document.createElement('span');
      textCol.className = 'parent-toggle-text';

      const labelEl = document.createElement('span');
      labelEl.className = 'parent-toggle-label';
      labelEl.textContent = spec.title;
      labelEl.style.setProperty('font-weight', '700');

      const hintEl = document.createElement('span');
      hintEl.className = 'parent-toggle-hint';
      hintEl.textContent = spec.hint;
      hintEl.style.setProperty('font-size', '0.82rem');

      textCol.append(labelEl, hintEl);

      const input = document.createElement('input');
      input.type = 'checkbox';
      input.role = 'switch';
      input.className = 'parent-switch-input';
      input.dataset.prefKey = spec.key;
      input.setAttribute('aria-label', spec.title);
      input.style.setProperty('width', '26px');
      input.style.setProperty('height', '26px');
      input.style.setProperty('flex-shrink', '0');

      input.addEventListener('change', () => {
        this.callbacks.onTapFeedback();
        this.callbacks.onUpdatePrefs({ [spec.key]: input.checked } as Partial<StudioPreferences>);
      });

      this.toggleInputs.set(spec.key, input);
      row.append(textCol, input);
      toggleList.appendChild(row);
    }

    const actionsGrid = document.createElement('div');
    actionsGrid.className = 'parent-actions-grid';

    const exportPngBtn = this.createActionButton(
      'btn-parent-export-png',
      '#icon-download',
      'Export PNG Artwork',
      async () => {
        this.callbacks.onTapFeedback();
        this.setStatus('Preparing PNG...');
        try {
          const prefs = this.callbacks.getPrefs();
          const paperId = this.callbacks.getActivePaper?.() ?? prefs.activePaper;
          const paperHex = PAPER_STOCKS[paperId].baseHex;
          const result = await shareOrDownloadArtworkPng(
            this.callbacks.getActiveCanvas(),
            `paperbeam-art-${Date.now()}.png`,
            paperHex
          );
          this.setStatus(result === 'shared' ? 'Artwork shared.' : 'PNG downloaded.');
        } catch {
          this.setStatus('Could not export PNG.');
        } finally {
          this.callbacks.onAfterExport?.();
        }
      }
    );

    const printBtn = this.createActionButton(
      'btn-parent-print',
      '#icon-print',
      'Print Coloring / Art Sheet',
      () => {
        this.callbacks.onTapFeedback();
        printCurrentArtworkSheet();
        this.setStatus('Opened print sheet.');
      }
    );

    const downloadBackupBtn = this.createActionButton(
      'btn-parent-backup-download',
      '#icon-download',
      'Download Backup (.json)',
      async () => {
        this.callbacks.onTapFeedback();
        this.setStatus('Creating backup...');
        try {
          const json = await this.callbacks.onExportBackup();
          const blob = new Blob([json], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          try {
            const stamp = new Date().toISOString().slice(0, 10);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `paperbeam-${stamp}.paperbeam-backup.json`;
            anchor.rel = 'noopener';
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
          } finally {
            URL.revokeObjectURL(url);
          }
          this.setStatus('Backup downloaded.');
        } catch {
          this.setStatus('Backup export failed.');
        }
      }
    );

    const restoreLabel = document.createElement('label');
    restoreLabel.className = 'parent-action-btn parent-file-label';
    restoreLabel.dataset.touchRole = 'primary';
    const restoreIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    restoreIcon.setAttribute('class', 'btn-svg');
    restoreIcon.setAttribute('viewBox', '0 0 24 24');
    restoreIcon.setAttribute('aria-hidden', 'true');
    const restoreUse = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    restoreUse.setAttribute('href', '#icon-upload');
    restoreIcon.appendChild(restoreUse);
    const restoreSpan = document.createElement('span');
    restoreSpan.textContent = 'Restore Backup File';
    restoreLabel.append(restoreIcon, restoreSpan);

    const restoreInput = document.createElement('input');
    restoreInput.type = 'file';
    restoreInput.id = 'input-parent-backup-restore';
    restoreInput.className = 'parent-file-input';
    restoreInput.accept = '.json,.paperbeam-backup.json';
    restoreInput.setAttribute('aria-label', 'Restore Backup File');
    restoreInput.style.setProperty('position', 'absolute');
    restoreInput.style.setProperty('width', '1px');
    restoreInput.style.setProperty('height', '1px');
    restoreInput.style.setProperty('opacity', '0');
    restoreInput.style.setProperty('overflow', 'hidden');

    restoreInput.addEventListener('change', async () => {
      const file = restoreInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const result = await this.callbacks.onImportBackup(text);
        if (result.ok) {
          this.setStatus(
            `Restored ${result.artworks} artworks, ${result.stickers} stickers, ${result.patterns} patterns.`
          );
          this.syncToggleStates();
          void this.refreshStorageMeter();
        } else {
          this.setStatus(result.error ?? 'Backup could not be restored.');
        }
      } catch {
        this.setStatus('Failed to read backup file.');
      } finally {
        restoreInput.value = '';
      }
    });

    restoreLabel.appendChild(restoreInput);
    actionsGrid.append(exportPngBtn, printBtn, downloadBackupBtn, restoreLabel);

    const storageCard = document.createElement('section');
    storageCard.className = 'parent-storage-card';
    storageCard.setAttribute('aria-label', 'Device Storage Usage');

    const storageText = document.createElement('div');
    storageText.className = 'parent-storage-label';
    storageText.textContent = 'Storage: checking...';
    storageText.style.setProperty('font-size', '0.88rem');
    storageText.style.setProperty('font-weight', '600');

    const storageTrack = document.createElement('div');
    storageTrack.className = 'parent-storage-track';
    storageTrack.style.setProperty('height', '10px');
    storageTrack.style.setProperty('border-radius', '999px');
    storageTrack.style.setProperty('background', 'var(--clay-border)');
    storageTrack.style.setProperty('overflow', 'hidden');

    const storageFill = document.createElement('div');
    storageFill.className = 'parent-storage-fill';
    storageFill.style.setProperty('height', '100%');
    storageFill.style.setProperty('width', '0%');
    storageFill.style.setProperty('background', 'var(--accent-coral)');
    storageFill.style.setProperty('border-radius', '999px');

    storageTrack.appendChild(storageFill);
    storageCard.append(storageText, storageTrack);
    this.storageLabelEl = storageText;
    this.storageFillEl = storageFill;

    const tipCard = document.createElement('section');
    tipCard.id = 'parent-install-card';
    tipCard.className = 'parent-tip-card';
    tipCard.setAttribute('aria-label', 'Offline App Install Status');
    tipCard.style.setProperty('border', '1.5px solid var(--walnut-outline)');

    const tipTitle = document.createElement('h3');
    tipTitle.className = 'parent-tip-title';
    tipTitle.style.setProperty('font-family', 'var(--font-display)');
    tipTitle.style.setProperty('font-size', '0.98rem');
    tipTitle.style.setProperty('margin', '0 0 4px');

    const tipBody = document.createElement('p');
    tipBody.className = 'parent-tip-body';
    tipBody.style.setProperty('font-size', '0.84rem');
    tipBody.style.setProperty('line-height', '1.4');
    tipBody.style.setProperty('margin', '0');

    const pwaInstall = getPwaInstallController();
    const installBtn = this.createActionButton(
      'btn-parent-install-app',
      '#icon-install-app',
      'Install Offline App',
      async () => {
        this.callbacks.onTapFeedback();
        const outcome = await pwaInstall?.triggerNativeInstall();
        if (outcome === 'accepted') {
          this.setStatus('Installing PaperBeam for offline use...');
        }
      }
    );
    installBtn.classList.add('parent-install-btn');
    const iconSvg = installBtn.querySelector('svg');
    if (iconSvg) iconSvg.setAttribute('viewBox', '0 0 24 24');

    const syncInstallCard = () => {
      populateParentInstallSection({
        titleEl: tipTitle,
        bodyEl: tipBody,
        installBtn,
        platform: pwaInstall?.getPlatform() ?? 'browser-manual',
      });
    };
    syncInstallCard();
    pwaInstall?.onChange(() => syncInstallCard());

    tipCard.append(tipTitle, tipBody, installBtn);

    const statusBanner = document.createElement('div');
    statusBanner.className = 'parent-status-banner';
    statusBanner.setAttribute('role', 'status');
    statusBanner.setAttribute('aria-live', 'polite');
    statusBanner.hidden = true;
    statusBanner.style.setProperty('font-size', '0.86rem');
    statusBanner.style.setProperty('font-weight', '600');
    this.statusEl = statusBanner;

    const pwaCtrl = getPwaUpdateController();
    const updateBtn = this.createActionButton(
      'btn-parent-pwa-update',
      '#icon-refresh',
      'Check for App Updates',
      async () => {
        this.callbacks.onTapFeedback();
        const ctrl = getPwaUpdateController();
        if (ctrl?.hasWaitingWorker()) {
          if (ctrl.applyPendingUpdate()) {
            this.setStatus('Updating PaperBeam...');
          }
          return;
        }
        await this.runUpdateCheck(true);
      }
    );
    this.updateBtnEl = updateBtn;
    this.updateBtnLabelEl = updateBtn.querySelector('span');
    this.syncUpdateButton();
    pwaCtrl?.onWaitingChange((waiting) => {
      this.syncUpdateButton();
      if (waiting && this.dialog.open) {
        this.setStatus('New version ready — tap Update App Now.');
      } else if (!waiting && statusBanner.textContent === 'Updating PaperBeam...') {
        this.setStatus('App update check finished — no pending update.');
      }
    });

    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'parent-gate-body explicit-scroll';
    bodyWrap.dataset.allowScroll = 'y';
    bodyWrap.append(toggleList, actionsGrid, updateBtn, statusBanner, storageCard, tipCard);
    this.card.append(header, bodyWrap);
    this.applyUnstyledFallbackLayout();
  }

  private createActionButton(
    id: string,
    iconHref: string,
    label: string,
    onClick: () => void | Promise<void>
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = id;
    btn.className = 'parent-action-btn';
    btn.dataset.touchRole = 'primary';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'btn-svg');
    const sym = typeof document !== 'undefined' ? document.querySelector(iconHref) : null;
    const viewBox =
      sym?.getAttribute('viewBox') ?? (iconHref === '#icon-new-sheet' ? '0 0 48 48' : '0 0 24 24');
    svg.setAttribute('viewBox', viewBox);
    svg.setAttribute('aria-hidden', 'true');
    const useEl = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    useEl.setAttribute('href', iconHref);
    svg.appendChild(useEl);
    const span = document.createElement('span');
    span.textContent = label;
    btn.append(svg, span);
    bindTactileButtonTap(btn, this.shell, () => {
      void onClick();
    });
    return btn;
  }

  private setStatus(msg: string): void {
    if (!this.statusEl) return;
    this.statusEl.textContent = msg;
    this.statusEl.hidden = msg.length === 0;
  }

  private syncUpdateButton(): void {
    if (!this.updateBtnEl) return;
    const pwaCtrl = getPwaUpdateController();
    const waiting = pwaCtrl?.hasWaitingWorker() ?? false;
    const installing = pwaCtrl?.hasInstallingWorker() ?? false;
    let label = 'Check for App Updates';
    if (waiting) {
      label = 'Update App Now';
    } else if (this.updateCheckInFlight) {
      label = 'Checking for Updates...';
    } else if (installing) {
      label = 'Downloading Update...';
    }
    if (this.updateBtnLabelEl) {
      this.updateBtnLabelEl.textContent = label;
    }
    this.updateBtnEl.classList.toggle('is-update-ready', waiting);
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
    const est = await this.callbacks.db.getStorageEstimate();
    if (est.quotaBytes > 0) {
      const pct = Math.min(100, Math.max(2, Math.round(est.ratio * 100)));
      this.storageLabelEl.textContent = `Local Storage: ${formatMb(est.usageBytes)} used of ${formatMb(est.quotaBytes)} (${pct}%)`;
      this.storageFillEl.style.setProperty('width', `${pct}%`);
    } else {
      this.storageLabelEl.textContent = 'Local Storage: Active (on-device IndexedDB)';
      this.storageFillEl.style.setProperty('width', '8%');
    }
  }

  open(): void {
    this.callbacks.onBeforeOpen?.();
    this.cancelHold();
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
