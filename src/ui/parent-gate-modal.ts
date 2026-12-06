import { PAPER_STOCKS } from '../core/color-palettes';
import { PARENT_GATE_HOLD_MS } from '../core/constants';
import type { BackupRestoreResult, StudioPreferences } from '../core/types';
import { bindTactileButtonTap } from '../input/pointer-controller';
import { printCurrentArtworkSheet, shareOrDownloadArtworkPng } from '../storage/export-media';
import type { StudioDatabase } from '../storage/studio-db';
import { getPwaUpdateController } from './pwa-update-lifecycle';

export const PARENT_HOLD_DURATION_MS = PARENT_GATE_HOLD_MS;
const HOLD_MOVE_CANCEL_PX = 28;
const HOLD_RING_RADIUS = 24;
const HOLD_RING_CIRCUMFERENCE = 2 * Math.PI * HOLD_RING_RADIUS;

export interface ParentGateCallbacks {
  db: StudioDatabase;
  getPrefs(): StudioPreferences;
  getActiveCanvas(): HTMLCanvasElement;
  onUpdatePrefs(patch: Partial<StudioPreferences>): void;
  onExportBackup(): Promise<string>;
  onImportBackup(json: string): Promise<BackupRestoreResult>;
  onTapFeedback(): void;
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

  private ringSvg: SVGSVGElement | null = null;
  private ringCircle: SVGCircleElement | null = null;
  private holdSession: HoldSession | null = null;

  private toggleInputs = new Map<BooleanPrefKey, HTMLInputElement>();
  private storageLabelEl: HTMLElement | null = null;
  private storageFillEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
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
    const existing = this.gateBtn.querySelector('.parent-hold-ring');
    if (existing instanceof SVGSVGElement) {
      this.ringSvg = existing;
      const circle = existing.querySelector('circle');
      if (circle instanceof SVGCircleElement) {
        this.ringCircle = circle;
      }
      return;
    }

    this.gateBtn.style.setProperty('position', 'relative');

    const svgNs = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('viewBox', '0 0 56 56');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('parent-hold-ring');
    svg.style.setProperty('position', 'absolute');
    svg.style.setProperty('inset', '0');
    svg.style.setProperty('width', '100%');
    svg.style.setProperty('height', '100%');
    svg.style.setProperty('pointer-events', 'none');
    svg.style.setProperty('transform', 'rotate(-90deg)');
    svg.style.setProperty('opacity', '0');

    const circle = document.createElementNS(svgNs, 'circle');
    circle.setAttribute('cx', '28');
    circle.setAttribute('cy', '28');
    circle.setAttribute('r', String(HOLD_RING_RADIUS));
    circle.setAttribute('fill', 'none');
    circle.setAttribute('stroke', 'var(--accent-coral)');
    circle.setAttribute('stroke-width', '3.5');
    circle.setAttribute('stroke-linecap', 'round');
    circle.style.setProperty('stroke-dasharray', String(HOLD_RING_CIRCUMFERENCE));
    circle.style.setProperty('stroke-dashoffset', String(HOLD_RING_CIRCUMFERENCE));

    svg.appendChild(circle);
    this.gateBtn.appendChild(svg);
    this.ringSvg = svg;
    this.ringCircle = circle;
  }

  private updateRingProgress(progress: number): void {
    const clamped = Math.max(0, Math.min(1, progress));
    if (this.ringSvg) {
      this.ringSvg.style.setProperty('opacity', clamped > 0 ? '1' : '0');
    }
    if (this.ringCircle) {
      const offset = HOLD_RING_CIRCUMFERENCE * (1 - clamped);
      this.ringCircle.style.setProperty('stroke-dashoffset', String(offset));
    }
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
    badge.textContent = 'COPPA 100% offline & local';
    badge.style.setProperty('font-family', 'var(--font-ui)');
    badge.style.setProperty('margin', '2px 0 0');

    titleWrap.append(title, badge);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.id = 'btn-close-parent-gate';
    closeBtn.className = 'clay-btn';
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
    toggleList.style.setProperty('display', 'flex');
    toggleList.style.setProperty('flex-direction', 'column');
    toggleList.style.setProperty('gap', '8px');

    for (const spec of PARENT_TOGGLE_SPECS) {
      const row = document.createElement('label');
      row.className = 'parent-toggle-row';
      row.style.setProperty('display', 'flex');
      row.style.setProperty('align-items', 'center');
      row.style.setProperty('justify-content', 'space-between');
      row.style.setProperty('gap', '12px');
      row.style.setProperty('min-height', '48px');
      row.style.setProperty('padding', '8px 12px');
      row.style.setProperty('border-radius', '16px');
      row.style.setProperty('background', '#faf4e8');
      row.style.setProperty('cursor', 'pointer');

      const textCol = document.createElement('span');
      textCol.className = 'parent-toggle-text';
      textCol.style.setProperty('display', 'flex');
      textCol.style.setProperty('flex-direction', 'column');

      const labelEl = document.createElement('span');
      labelEl.className = 'parent-toggle-label';
      labelEl.textContent = spec.title;
      labelEl.style.setProperty('font-weight', '700');

      const hintEl = document.createElement('span');
      hintEl.className = 'parent-toggle-hint';
      hintEl.textContent = spec.hint;
      hintEl.style.setProperty('font-size', '0.82rem');
      hintEl.style.setProperty('opacity', '0.78');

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
          const paperHex = PAPER_STOCKS[prefs.activePaper].baseHex;
          const result = await shareOrDownloadArtworkPng(
            this.callbacks.getActiveCanvas(),
            `paperbeam-art-${Date.now()}.png`,
            paperHex
          );
          this.setStatus(result === 'shared' ? 'Artwork shared.' : 'PNG downloaded.');
        } catch {
          this.setStatus('Could not export PNG.');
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
    restoreLabel.style.setProperty('display', 'inline-flex');
    restoreLabel.style.setProperty('align-items', 'center');
    restoreLabel.style.setProperty('justify-content', 'center');
    restoreLabel.style.setProperty('gap', '8px');
    restoreLabel.style.setProperty('min-height', '48px');
    restoreLabel.style.setProperty('padding', '10px 14px');
    restoreLabel.style.setProperty('border-radius', '16px');
    restoreLabel.style.setProperty('border', '2px solid var(--clay-border)');
    restoreLabel.style.setProperty('background', 'var(--clay-bg)');
    restoreLabel.style.setProperty('font-weight', '700');
    restoreLabel.style.setProperty('cursor', 'pointer');
    restoreLabel.textContent = 'Restore Backup File';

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
    storageCard.style.setProperty('padding', '12px');
    storageCard.style.setProperty('border-radius', '16px');
    storageCard.style.setProperty('background', '#faf4e8');
    storageCard.style.setProperty('display', 'flex');
    storageCard.style.setProperty('flex-direction', 'column');
    storageCard.style.setProperty('gap', '6px');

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
    tipCard.className = 'parent-tip-card';
    tipCard.setAttribute('aria-label', 'Offline Privacy and iPhone or iPad Home Screen Tip');
    tipCard.style.setProperty('padding', '12px 14px');
    tipCard.style.setProperty('border-radius', '16px');
    tipCard.style.setProperty('border', '1.5px solid var(--clay-border)');
    tipCard.style.setProperty('background', '#fffdf9');

    const tipTitle = document.createElement('h3');
    tipTitle.className = 'parent-tip-title';
    tipTitle.textContent = 'iPhone & iPad Safari: Add to Home Screen';
    tipTitle.style.setProperty('font-family', 'var(--font-display)');
    tipTitle.style.setProperty('font-size', '0.98rem');
    tipTitle.style.setProperty('margin', '0 0 4px');

    const tipBody = document.createElement('p');
    tipBody.className = 'parent-tip-body';
    tipBody.textContent =
      'Paperbeam is COPPA 100% offline & local with zero analytics or servers. On iOS Safari, tap Share then Add to Home Screen so Safari preserves saved artworks beyond 7-day tab cleanup.';
    tipBody.style.setProperty('font-size', '0.84rem');
    tipBody.style.setProperty('line-height', '1.4');
    tipBody.style.setProperty('margin', '0');

    tipCard.append(tipTitle, tipBody);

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
      '#icon-new-sheet',
      'Apply Offline App Update',
      async () => {
        this.callbacks.onTapFeedback();
        if (pwaCtrl?.applyPendingUpdate()) {
          this.setStatus('Updating Paperbeam...');
        }
      }
    );
    updateBtn.hidden = !(pwaCtrl?.hasWaitingWorker() ?? false);
    pwaCtrl?.onWaitingChange((waiting) => {
      updateBtn.hidden = !waiting;
    });

    this.card.append(header, toggleList, actionsGrid, updateBtn, statusBanner, storageCard, tipCard);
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
    btn.style.setProperty('display', 'inline-flex');
    btn.style.setProperty('align-items', 'center');
    btn.style.setProperty('justify-content', 'center');
    btn.style.setProperty('gap', '8px');
    btn.style.setProperty('min-height', '48px');
    btn.style.setProperty('padding', '10px 14px');
    btn.style.setProperty('border-radius', '16px');
    btn.style.setProperty('border', '2px solid var(--clay-border)');
    btn.style.setProperty('background', 'var(--clay-bg)');
    btn.style.setProperty('color', 'var(--ink-primary)');
    btn.style.setProperty('font-family', 'var(--font-ui)');
    btn.style.setProperty('font-weight', '700');
    btn.style.setProperty('cursor', 'pointer');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'btn-svg');
    svg.setAttribute('viewBox', '0 0 24 24');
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

  private syncToggleStates(): void {
    const prefs = this.callbacks.getPrefs();
    for (const [key, input] of this.toggleInputs) {
      input.checked = Boolean(prefs[key]);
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
      this.storageLabelEl.textContent = 'Local Storage: Active (private on-device IndexedDB)';
      this.storageFillEl.style.setProperty('width', '8%');
    }
  }

  open(): void {
    this.cancelHold();
    this.renderCard();
    this.syncToggleStates();
    this.setStatus('');
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
    void this.refreshStorageMeter();
  }

  close(): void {
    this.cancelHold();
    if (this.dialog.open) {
      this.dialog.close();
    }
  }
}
