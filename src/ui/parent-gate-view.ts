import { PAPER_STOCKS } from '../core/color-palettes';
import type { BackupRestoreResult, PaperId, StudioPreferences, ThemePreference } from '../core/types';
import { bindTactileButtonTap } from '../input/tactile-tap';
import { MAX_BACKUP_BYTES } from '../storage/backup-codec';
import { printCurrentArtworkSheet, shareOrDownloadArtworkPng } from '../storage/export-media';
import { focusNoScroll } from './a11y-focus-helpers';
import { createSvgUse, setCssProps } from './dom-svg-helpers';
import { getPwaInstallController, populateParentInstallSection } from './pwa-install-controller';
import { getPwaUpdateController } from './pwa-update-lifecycle';

export type BooleanPrefKey =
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

export interface ParentGateViewHost {
  shell: HTMLElement;
  dialog: HTMLDialogElement;
  card: HTMLElement;
  toggleInputs: Map<BooleanPrefKey, HTMLInputElement>;
  themeButtons: Map<ThemePreference, HTMLButtonElement>;
  getPrefs: () => StudioPreferences;
  getActivePaper?: () => PaperId;
  getActiveCanvas: () => HTMLCanvasElement;
  onAfterExport?: () => void;
  onUpdatePrefs: (patch: Partial<StudioPreferences>) => void;
  onExportBackup: () => Promise<string>;
  onImportBackup: (json: string) => Promise<BackupRestoreResult>;
  onTapFeedback: () => void;
  close: () => void;
  syncToggleStates: () => void;
  setStatus: (msg: string) => void;
  refreshStorageMeter: () => Promise<void>;
  syncUpdateButton: () => void;
  runUpdateCheck: (interactive: boolean) => Promise<void>;
  applyUnstyledFallbackLayout: () => void;
}

export interface ParentGateCardElements {
  storageLabelEl: HTMLElement;
  storageTrackEl: HTMLElement;
  storageFillEl: HTMLElement;
  statusEl: HTMLElement;
  updateBtnEl: HTMLButtonElement;
  updateBtnLabelEl: HTMLSpanElement | null;
}

function createParentIconSvg(iconHref: string, resolveSymbolViewBox = false): SVGSVGElement {
  const fixedViewBox = resolveSymbolViewBox
    ? undefined
    : iconHref === '#icon-new-sheet'
      ? '0 0 48 48'
      : '0 0 24 24';
  return createSvgUse(iconHref, 'btn-svg', fixedViewBox);
}

function createActionButton(
  shell: HTMLElement,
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
  const span = document.createElement('span');
  span.textContent = label;
  btn.append(createParentIconSvg(iconHref, true), span);
  bindTactileButtonTap(btn, shell, () => {
    void onClick();
  });
  return btn;
}

/** Builds the Parent Settings card DOM inside `#parent-gate-card`. */
export function renderParentGateCard(h: ParentGateViewHost): ParentGateCardElements {
  h.card.innerHTML = '';

  const header = document.createElement('div');
  header.className = 'parent-gate-header';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'parent-gate-heading-wrap';

  const title = document.createElement('h2');
  title.className = 'parent-gate-title';
  title.textContent = 'Parent Settings';
  setCssProps(title, { 'font-family': 'var(--font-display)', margin: '0' });

  const badge = document.createElement('p');
  badge.className = 'parent-gate-subtitle';
  badge.textContent = 'Offline-first on-device art studio';
  setCssProps(badge, { 'font-family': 'var(--font-ui)', margin: '2px 0 0' });

  titleWrap.append(title, badge);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.id = 'btn-close-parent-gate';
  closeBtn.className = 'clay-btn modal-close-btn';
  closeBtn.dataset.touchRole = 'primary';
  closeBtn.setAttribute('aria-label', 'Close Parent Settings');
  closeBtn.appendChild(createParentIconSvg('#icon-close'));
  bindTactileButtonTap(closeBtn, h.shell, () => {
    h.onTapFeedback();
    h.close();
  });

  header.append(titleWrap, closeBtn);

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
    const span = document.createElement('span');
    span.className = 'cta-label';
    span.textContent = opt.label;
    btn.append(createParentIconSvg(opt.icon), span);
    bindTactileButtonTap(btn, h.shell, () => {
      h.onTapFeedback();
      h.onUpdatePrefs({ themePreference: opt.pref });
      h.syncToggleStates();
    });
    h.themeButtons.set(opt.pref, btn);
    themeGroup.appendChild(btn);
  }
  themeGroup.addEventListener('keydown', (e) => {
    const delta =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? -1
          : 0;
    if (!delta) return;
    e.preventDefault();
    const curIdx = themeOptions.findIndex((o) => o.pref === h.getPrefs().themePreference);
    const next = themeOptions[(Math.max(0, curIdx) + delta + themeOptions.length) % themeOptions.length];
    h.onTapFeedback();
    h.onUpdatePrefs({ themePreference: next.pref });
    h.syncToggleStates();
    h.themeButtons.get(next.pref)?.focus();
  });
  themeCard.append(themeTitle, themeHint, themeGroup);
  toggleList.appendChild(themeCard);

  for (const spec of PARENT_TOGGLE_SPECS) {
    const row = document.createElement('label');
    row.className = 'parent-toggle-row';

    const textCol = document.createElement('span');
    textCol.className = 'parent-toggle-text';

    const labelEl = document.createElement('span');
    labelEl.className = 'parent-toggle-label';
    labelEl.textContent = spec.title;

    const hintEl = document.createElement('span');
    hintEl.className = 'parent-toggle-hint';
    hintEl.textContent = spec.hint;

    textCol.append(labelEl, hintEl);

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.role = 'switch';
    input.className = 'parent-switch-input';
    input.dataset.prefKey = spec.key;
    input.setAttribute('aria-label', spec.title);

    input.addEventListener('change', () => {
      h.onTapFeedback();
      h.onUpdatePrefs({ [spec.key]: input.checked } as Partial<StudioPreferences>);
    });

    h.toggleInputs.set(spec.key, input);
    row.append(textCol, input);
    toggleList.appendChild(row);
  }

  const actionsGrid = document.createElement('div');
  actionsGrid.className = 'parent-actions-grid';

  const exportPngBtn = createActionButton(
    h.shell,
    'btn-parent-export-png',
    '#icon-download',
    'Export PNG Artwork',
    async () => {
      h.onTapFeedback();
      h.setStatus('Preparing PNG...');
      try {
        const prefs = h.getPrefs();
        const paperId = h.getActivePaper?.() ?? prefs.activePaper;
        const paperHex = PAPER_STOCKS[paperId].baseHex;
        const result = await shareOrDownloadArtworkPng(
          h.getActiveCanvas(),
          `paperbeam-art-${Date.now()}.png`,
          paperHex
        );
        h.setStatus(
          result === 'shared'
            ? 'Artwork shared.'
            : result === 'cancelled'
              ? 'Export cancelled.'
              : 'PNG downloaded.'
        );
      } catch {
        h.setStatus('Could not export PNG.');
      } finally {
        h.onAfterExport?.();
      }
    }
  );

  const printBtn = createActionButton(
    h.shell,
    'btn-parent-print',
    '#icon-print',
    'Print Coloring / Art Sheet',
    async () => {
      h.onTapFeedback();
      try {
        const paperId = h.getActivePaper?.() ?? h.getPrefs().activePaper;
        await printCurrentArtworkSheet(h.getActiveCanvas(), PAPER_STOCKS[paperId].baseHex);
        h.setStatus('Opened print sheet.');
      } catch {
        h.setStatus('Could not open print sheet.');
      } finally {
        h.onAfterExport?.();
      }
    }
  );

  const downloadBackupBtn = createActionButton(
    h.shell,
    'btn-parent-backup-download',
    '#icon-download',
    'Download Backup (.json)',
    async () => {
      h.onTapFeedback();
      h.setStatus('Creating backup...');
      try {
        const json = await h.onExportBackup();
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
          window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
        }
        h.setStatus('Backup downloaded.');
      } catch {
        h.setStatus('Backup export failed.');
      }
    }
  );

  const restoreLabel = document.createElement('label');
  restoreLabel.className = 'parent-action-btn parent-file-label';
  restoreLabel.dataset.touchRole = 'primary';
  const restoreSpan = document.createElement('span');
  restoreSpan.textContent = 'Restore Backup File';
  restoreLabel.append(createParentIconSvg('#icon-upload'), restoreSpan);

  const restoreInput = document.createElement('input');
  restoreInput.type = 'file';
  restoreInput.id = 'input-parent-backup-restore';
  restoreInput.className = 'parent-file-input';
  restoreInput.accept = '.json,.paperbeam-backup.json';
  restoreInput.setAttribute('aria-label', 'Restore Backup File');

  restoreInput.addEventListener('change', async () => {
    const file = restoreInput.files?.[0];
    if (!file) return;
    try {
      if (file.size > MAX_BACKUP_BYTES) {
        h.setStatus('Backup file exceeds the 25 MB size limit.');
        return;
      }
      const text = await file.text();
      const result = await h.onImportBackup(text);
      if (result.ok) {
        h.setStatus(
          `Restored ${result.artworks} artworks, ${result.stickers} stickers, ${result.patterns} patterns.`
        );
        h.syncToggleStates();
        void h.refreshStorageMeter();
      } else {
        h.setStatus(result.error ?? 'Backup could not be restored.');
      }
    } catch {
      h.setStatus('Failed to read backup file.');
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

  const storageTrack = document.createElement('div');
  storageTrack.className = 'parent-storage-track';
  storageTrack.setAttribute('role', 'progressbar');
  storageTrack.setAttribute('aria-label', 'Local Storage Usage');
  storageTrack.setAttribute('aria-valuemin', '0');
  storageTrack.setAttribute('aria-valuemax', '100');
  storageTrack.setAttribute('aria-valuenow', '0');
  const storageFill = document.createElement('div');
  storageFill.className = 'parent-storage-fill';
  storageFill.style.setProperty('width', '0%');

  storageTrack.appendChild(storageFill);
  storageCard.append(storageText, storageTrack);

  const tipCard = document.createElement('section');
  tipCard.id = 'parent-install-card';
  tipCard.className = 'parent-tip-card';
  tipCard.setAttribute('aria-label', 'Offline App Install Status');
  tipCard.style.setProperty('border', '1.5px solid var(--walnut-outline)');

  const tipTitle = document.createElement('h3');
  tipTitle.className = 'parent-tip-title';

  const tipBody = document.createElement('p');
  tipBody.className = 'parent-tip-body';

  const pwaInstall = getPwaInstallController();
  const installBtn = createActionButton(
    h.shell,
    'btn-parent-install-app',
    '#icon-install-app',
    'Install Offline App',
    async () => {
      h.onTapFeedback();
      const outcome = await pwaInstall?.triggerNativeInstall();
      if (outcome === 'accepted' || outcome === 'dismissed') {
        h.setStatus(
          outcome === 'accepted'
            ? 'Installing PaperBeam for offline use...'
            : 'Install dismissed — you can install anytime from your browser menu.'
        );
        focusNoScroll(document.getElementById('btn-close-parent-gate'));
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
  setCssProps(statusBanner, { 'font-size': '0.86rem', 'font-weight': '600' });

  const pwaCtrl = getPwaUpdateController();
  const updateBtn = createActionButton(
    h.shell,
    'btn-parent-pwa-update',
    '#icon-refresh',
    'Check for App Updates',
    async () => {
      h.onTapFeedback();
      const ctrl = getPwaUpdateController();
      if (ctrl?.hasWaitingWorker() || ctrl?.needsReloadForNewController()) {
        if (ctrl.applyPendingUpdate()) {
          h.setStatus('Updating PaperBeam...');
        }
        return;
      }
      await h.runUpdateCheck(true);
    }
  );
  pwaCtrl?.onWaitingChange((waiting) => {
    h.syncUpdateButton();
    if (pwaCtrl.needsReloadForNewController() && h.dialog.open) {
      h.setStatus('Update installed — tap Restart to Finish Update.');
    } else if (waiting && h.dialog.open) {
      h.setStatus('New version ready — tap Update App Now.');
    } else if (!waiting && statusBanner.textContent === 'Updating PaperBeam...') {
      h.setStatus('App update check finished — no pending update.');
    }
  });

  const bodyWrap = document.createElement('div');
  bodyWrap.className = 'parent-gate-body explicit-scroll';
  bodyWrap.dataset.allowScroll = 'y';
  bodyWrap.append(toggleList, actionsGrid, updateBtn, statusBanner, storageCard, tipCard);
  h.card.append(header, bodyWrap);
  h.applyUnstyledFallbackLayout();

  return {
    storageLabelEl: storageText,
    storageTrackEl: storageTrack,
    storageFillEl: storageFill,
    statusEl: statusBanner,
    updateBtnEl: updateBtn,
    updateBtnLabelEl: updateBtn.querySelector('span'),
  };
}
