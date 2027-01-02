import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSurpriseColoringPage } from '../../src/content/procedural-coloring';
import { GALLERY_DELETE_UNDO_MS, PREFS_STORAGE_KEY } from '../../src/core/constants';
import type { StoredArtworkMeta, StudioPreferences } from '../../src/core/types';
import { parseAndValidateStudioBackup, serializeStudioBackup } from '../../src/storage/backup-codec';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import { StudioDatabase } from '../../src/storage/studio-db';
import { findActiveDeskPopoverTrigger } from '../../src/ui/a11y-focus-helpers';
import {
  shouldHighlightSolidSwatch,
  syncDeskPopoverTriggers,
  syncFolioHeaderUi,
  syncToolButtonsUi,
} from '../../src/ui/desk-toolbar';
import { GalleryView } from '../../src/ui/gallery-view';
import { ParentGateModal } from '../../src/ui/parent-gate-modal';
import { PatternPickerPopover } from '../../src/ui/pattern-picker-popover';
import {
  type InstallPlatform,
  initPwaInstallController,
  populateParentInstallSection,
} from '../../src/ui/pwa-install-controller';
import { applyCrossTabPreferencesOp } from '../../src/ui/studio-app-bindings';
import { SurpriseRollerBar } from '../../src/ui/surprise-roller-bar';
import { installThemeListeners } from '../../src/ui/theme-controller';
import { TierController } from '../../src/ui/tier-controller';
import { noop } from './canvas-test-helpers';
import {
  createUiDomEnv,
  flushMicrotasks,
  getActiveFocusEl,
  RichButton,
  RichCanvas,
  RichDialog,
  RichEl,
} from './dom-test-helpers';

const cleanups: Array<() => void> = [];

function setupEnv(width = 1024, height = 768) {
  const env = createUiDomEnv(width, height);
  cleanups.push(env.restore);
  return env;
}

const touchDown = (pointerId: number, clientX: number, clientY: number) =>
  Object.assign(new Event('pointerdown'), { pointerId, pointerType: 'touch', clientX, clientY });

function makeArt(id: string, idx: number, coloring = false, rev = 1): StoredArtworkMeta {
  const bytes = new Uint8Array([idx & 255, rev & 255, 0xaa, 0xbb]).buffer;
  return {
    id,
    createdAt: 1_000_000 + idx * 1000,
    updatedAt: 1_000_000 + idx * 1000,
    width: 1200,
    height: 1600,
    layerCount: 1,
    paperId: 'warm_ivory',
    coloringSheetId: coloring ? 'animals-puppy' : undefined,
    referencedAssetIds: [],
    thumbnailBytes: bytes,
    thumbnailRevision: rev,
    compositeBytes: new ArrayBuffer(0),
  };
}

afterEach(() => {
  vi.useRealTimers();
  while (cleanups.length > 0) cleanups.pop()?.();
});

describe('TierController Tier Lock, ParentGateModal, Cross-Tab Theme Sync & Gallery Scale', () => {
  it('enforces TierController Tier Lock across pointer hold, keyboard Enter/Space, e.repeat, open(), .tier-card click, and ARIA', () => {
    vi.useFakeTimers();
    const env = setupEnv();
    const shell = env.addEl(new RichEl('div'), 'app-shell');
    const tierBtn = env.addEl(new RichButton(), 'btn-tier', shell);
    const deskMenuBtn = env.addEl(new RichButton(), 'btn-desk-menu', shell);
    const holdHint = env.addEl(new RichEl('div'), 'tier-hold-hint', shell);
    holdHint.hidden = true;
    const tierDlg = env.addEl(new RichDialog(), 'tier-dialog', shell);
    const tierCard = env.addEl(new RichEl('div'), 'tier-dialog-card', tierDlg);

    const prefs = createDefaultPreferences();
    prefs.tier = 'create';
    prefs.tierLocked = true;
    let lockedBumps = 0;
    const switched: string[] = [];

    const ctrl = new TierController(shell as unknown as HTMLElement, {
      getPrefs: () => prefs,
      onSwitchTier: (t) => switched.push(t),
      onSelectBrushSizePx: noop,
      onSelectOpacity: noop,
      onSelectColorHex: noop,
      onSaveCustomSwatch: noop,
      getLayersInfo: () => ({ count: 2, activeIndex: 0, visibility: [true, true] }),
      onSelectLayer: noop,
      onToggleLayerVisibility: noop,
      onReorderLayer: noop,
      closePopovers: noop,
      onTapFeedback: noop,
      onLockedTierBump: () => {
        lockedBumps += 1;
      },
    });

    // ARIA & class sync when locked
    expect(tierBtn.getAttribute('aria-label')).toBe('Studio Tier: Create (Locked)');
    expect(tierBtn.dataset.locked).toBe('true');
    expect(tierBtn.classList.contains('is-locked')).toBe(true);
    expect(deskMenuBtn.getAttribute('aria-label')).toBe('Studio Desk Menu (Create, Locked)');
    expect(deskMenuBtn.classList.contains('is-locked')).toBe(true);

    // 1. Pointer hold blocked while locked
    tierBtn.dispatchEvent(touchDown(1, 10, 10));
    vi.advanceTimersByTime(20);
    env.flushRaf();
    expect(tierBtn.classList.contains('is-holding')).toBe(false);
    expect(tierBtn.classList.contains('tier-locked-bump')).toBe(true);
    expect(holdHint.hidden).toBe(false);
    expect(holdHint.textContent).toBe('Locked');
    expect(holdHint.dataset.locked).toBe('true');
    expect(env.root.querySelector('#tier-hold-live')?.textContent).toBe('Studio level locked in Parent Area');
    expect(lockedBumps).toBe(1);

    // 2. Keyboard Enter & Space blocked while locked; e.repeat ignored
    tierBtn.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter', repeat: true }));
    expect(lockedBumps).toBe(1);
    tierBtn.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter', repeat: false }));
    tierBtn.dispatchEvent(Object.assign(new Event('keydown'), { key: ' ', repeat: false }));
    expect(lockedBumps).toBe(3);
    expect(tierDlg.open).toBe(false);

    // 3. Programmatic open() while locked notifies and refuses to open
    ctrl.open();
    expect(tierDlg.open).toBe(false);
    expect(lockedBumps).toBe(4);

    // 4. Unlock -> open -> lock flips mid-open -> .tier-card click guard refuses tier switch
    prefs.tierLocked = false;
    ctrl.sync();
    expect(tierBtn.getAttribute('aria-label')).toBe('Studio Tier: Create');
    ctrl.open();
    expect(tierDlg.open).toBe(true);
    prefs.tierLocked = true;
    tierCard.querySelector('.tier-card[data-tier-option="studio"]')?.dispatchEvent(new Event('click'));
    expect(tierDlg.open).toBe(false);
    expect(switched).toEqual([]);
    expect(lockedBumps).toBe(5);
  });

  it('tests ParentGateModal radiogroup arrows, switches, storage meter (0%/<1%/GB/progressbar), and 6 install platforms + accept/dismiss latch', async () => {
    const env = setupEnv();
    const shell = env.addEl(new RichEl('div'), 'app-shell');
    env.addEl(new RichButton(), 'btn-parent-gate', shell);
    const dlg = env.addEl(new RichDialog(), 'parent-gate-dialog', shell);
    const card = env.addEl(new RichEl('div'), 'parent-gate-card', dlg);

    const installHelpDlg = env.addEl(new RichDialog(), 'install-help-dialog', shell);
    const installHeading = new RichEl('h2');
    installHeading.className = 'parent-gate-title';
    installHelpDlg.appendChild(installHeading);
    const installSteps = env.addEl(new RichEl('ol'), 'install-help-steps', installHelpDlg);
    const installAlt = env.addEl(new RichEl('p'), 'install-help-alt-browser', installHelpDlg);

    const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) CriOS/120.0 Safari/604.1',
        maxTouchPoints: 5,
      },
    });
    const ctrl = initPwaInstallController();
    const prefs = createDefaultPreferences();
    let est = { usageBytes: 0, quotaBytes: 1_000_000_000, ratio: 0 };
    const updates: Array<Partial<StudioPreferences>> = [];

    try {
      const modal = new ParentGateModal(shell as unknown as HTMLElement, {
        db: { getStorageEstimate: async () => est } as unknown as StudioDatabase,
        getPrefs: () => prefs,
        getActiveCanvas: () => new RichCanvas() as unknown as HTMLCanvasElement,
        onUpdatePrefs: (patch) => {
          Object.assign(prefs, patch);
          updates.push(patch);
        },
        onExportBackup: async () => '{}',
        onImportBackup: async () => ({ ok: true, artworks: 0, stickers: 0, patterns: 0 }),
        onTapFeedback: noop,
      });

      modal.open();
      await flushMicrotasks();

      // 1. Storage meter: 0 bytes -> "0%" & 0% bar width with role="progressbar"
      const track = card.querySelector('.parent-storage-track');
      const fill = card.querySelector('.parent-storage-fill');
      const label = card.querySelector('.parent-storage-label');
      expect(track?.getAttribute('role')).toBe('progressbar');
      expect(track?.getAttribute('aria-valuenow')).toBe('0');
      expect(fill?.style.getPropertyValue('width')).toBe('0%');
      expect(label?.textContent).toContain('(0%)');

      // <1% with non-zero bytes + GB formatting -> visual bar clamped to 2%, text "<1%"
      modal.close();
      est = { usageBytes: 512 * 1024, quotaBytes: 2 * 1024 * 1024 * 1024, ratio: 0.00024 };
      modal.open();
      await flushMicrotasks();
      expect(label?.textContent).toContain('2.0 GB (<1%)');
      expect(fill?.style.getPropertyValue('width')).toBe('2%');
      expect(track?.getAttribute('aria-valuenow')).toBe('0');

      // quotaBytes === 0 fallback
      modal.close();
      est = { usageBytes: 0, quotaBytes: 0, ratio: 0 };
      modal.open();
      await flushMicrotasks();
      expect(label?.textContent).toContain('Active');
      expect(track?.getAttribute('aria-valuenow')).toBeNull();

      // 2. Theme radiogroup ArrowRight / ArrowUp / ArrowLeft wrapping + roving tabIndex + aria-checked
      const themeGroup = card.querySelector('#parent-theme-group');
      const autoBtn = card.querySelector('[data-theme-pref="system"]');
      const lightBtn = card.querySelector('[data-theme-pref="light"]');
      const darkBtn = card.querySelector('[data-theme-pref="dark"]');
      expect(autoBtn?.tabIndex).toBe(0);
      expect(lightBtn?.tabIndex).toBe(-1);
      themeGroup?.dispatchEvent(Object.assign(new Event('keydown'), { key: 'ArrowRight' }));
      expect(prefs.themePreference).toBe('light');
      expect(lightBtn?.getAttribute('aria-checked')).toBe('true');
      expect(lightBtn?.tabIndex).toBe(0);
      expect(autoBtn?.tabIndex).toBe(-1);
      themeGroup?.dispatchEvent(Object.assign(new Event('keydown'), { key: 'ArrowUp' }));
      expect(prefs.themePreference).toBe('system');
      themeGroup?.dispatchEvent(Object.assign(new Event('keydown'), { key: 'ArrowLeft' }));
      expect(prefs.themePreference).toBe('dark');
      expect(darkBtn?.getAttribute('aria-checked')).toBe('true');

      // 3. All 7 role="switch" toggles update preferences cleanly
      const switches = card.querySelectorAll('.parent-switch-input');
      expect(switches).toHaveLength(7);
      const lockSwitch = switches.find((el) => el.dataset.prefKey === 'tierLocked');
      expect(lockSwitch?.role).toBe('switch');
      if (lockSwitch) {
        lockSwitch.checked = true;
        lockSwitch.dispatchEvent(new Event('change'));
      }
      expect(prefs.tierLocked).toBe(true);
      expect(updates.some((u) => u.tierLocked === true)).toBe(true);

      // 4. All 6 install platforms via populateParentInstallSection
      const titleEl = new RichEl('h3');
      const bodyEl = new RichEl('p');
      const installBtn = new RichButton();
      const cases: Array<[InstallPlatform, string, boolean]> = [
        ['installed', 'Offline App Installed', true],
        ['native-prompt', 'Install Offline App', false],
        ['ios-safari', 'iPhone & iPad Safari: Add to Home Screen', true],
        ['ios-other', 'Open in Safari to Install on iOS', true],
        ['macos-safari', 'Add PaperBeam to Your Mac Dock', true],
        ['browser-manual', 'Install for Full-Screen Offline Use', true],
      ];
      for (const [platform, title, btnHidden] of cases) {
        populateParentInstallSection({
          titleEl: titleEl as unknown as HTMLElement,
          bodyEl: bodyEl as unknown as HTMLElement,
          installBtn: installBtn as unknown as HTMLButtonElement,
          platform,
        });
        expect(titleEl.textContent).toBe(title);
        expect(installBtn.hidden).toBe(btnHidden);
        if (platform === 'ios-other') expect(bodyEl.textContent).toContain('Chrome, Firefox, or Edge');
      }

      // 5. ios-other install-help dialog & native install accept/dismiss latch (zero flicker)
      modal.close();
      ctrl.openInstallHelpDialog();
      expect(installHeading.textContent).toBe('Open in Safari to Install');
      expect(installSteps.hidden).toBe(true);
      expect(installAlt.hidden).toBe(false);
      installHelpDlg.close();

      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/120.0', maxTouchPoints: 5 },
      });
      const seenPlatforms: InstallPlatform[] = [];
      const unsub = ctrl.onChange((p) => seenPlatforms.push(p));

      env.winTarget.dispatchEvent(
        Object.assign(new Event('beforeinstallprompt'), {
          prompt: async () => undefined,
          userChoice: Promise.resolve({ outcome: 'dismissed' as const, platform: 'web' }),
        })
      );
      expect(ctrl.getPlatform()).toBe('native-prompt');
      modal.open();
      card.querySelector('#btn-parent-install-app')?.dispatchEvent(new Event('click'));
      await flushMicrotasks();
      expect(ctrl.getPlatform()).toBe('browser-manual');
      expect(card.querySelector('.parent-status-banner')?.textContent).toContain('Install dismissed');
      expect(getActiveFocusEl()?.id).toBe('btn-close-parent-gate');
      modal.close();

      seenPlatforms.length = 0;
      env.winTarget.dispatchEvent(
        Object.assign(new Event('beforeinstallprompt'), {
          prompt: async () => undefined,
          userChoice: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
        })
      );
      expect(await ctrl.triggerNativeInstall()).toBe('accepted');
      expect(ctrl.getPlatform()).toBe('installed');
      expect(seenPlatforms).toEqual(['native-prompt', 'installed']);
      unsub();
    } finally {
      if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
    }
  });

  it('installs cross-tab theme listeners syncing highContrast & tierLocked via applyCrossTabPreferencesOp', () => {
    const env = setupEnv();
    const prefs = createDefaultPreferences();
    let tierClosed = false;
    let bodyApplied = 0;
    let chromeUpdates = 0;
    let parentSynced = 0;
    const syncedThemes: Array<[string, string]> = [];

    const unsub = installThemeListeners(
      () => prefs.themePreference,
      (p, r) => syncedThemes.push([p, r]),
      () => prefs.highContrast,
      (synced) =>
        applyCrossTabPreferencesOp({
          prefs,
          synced,
          applyBodyPrefs: () => {
            bodyApplied += 1;
          },
          syncTierFromStorage: (t) => {
            prefs.tier = t;
          },
          syncTierUi: noop,
          closeTierDialogIfLocked: () => {
            tierClosed = true;
          },
          syncParentGate: () => {
            parentSynced += 1;
          },
          syncMuteUi: noop,
          onChromeChanged: () => {
            chromeUpdates += 1;
          },
        })
    );

    env.setPrefersDark(true);
    env.mql.dispatchEvent(new Event('change'));
    expect(syncedThemes.at(-1)).toEqual(['system', 'dark']);

    env.winTarget.dispatchEvent(
      Object.assign(new Event('storage'), {
        key: PREFS_STORAGE_KEY,
        newValue: JSON.stringify({ themePreference: 'dark', highContrast: true, tierLocked: true }),
      })
    );
    expect(prefs.highContrast).toBe(true);
    expect(prefs.tierLocked).toBe(true);
    expect(tierClosed).toBe(true);
    expect(bodyApplied).toBe(1);
    expect(parentSynced).toBe(1);
    expect(chromeUpdates).toBe(1);

    env.winTarget.dispatchEvent(
      Object.assign(new Event('storage'), { key: PREFS_STORAGE_KEY, newValue: '{broken' })
    );
    expect(bodyApplied).toBe(1);
    unsub();
  });

  it('scales GalleryView to 45 sheets with ObjectURL diff-cache, renderSeq race, dialog.close cleanup, toast reparenting, stacked undo, focus restore, pendingCardIds lock, safe findCardById, deleted duplicate guard, and backup ID regex', async () => {
    vi.useFakeTimers();
    const env = setupEnv();
    const shell = env.addEl(new RichEl('div'), 'app-shell');
    const dlg = env.addEl(new RichDialog(), 'gallery-dialog', shell);
    const card = env.addEl(new RichEl('div'), 'gallery-dialog-card', dlg);
    const toast = env.addEl(new RichEl('div'), 'studio-undo-toast', shell);
    toast.hidden = true;

    const artworks: StoredArtworkMeta[] = Array.from({ length: 45 }, (_, i) =>
      makeArt(i === 0 ? 'art-"special"]' : `art-${i}`, i, i >= 25)
    );
    const deferred: {
      list: ((rows: StoredArtworkMeta[]) => void) | null;
      del: ((ok: boolean) => void) | null;
    } = { list: null, del: null };
    let deferList = false;
    let deferDelete = false;
    const restoredIds: string[] = [];

    const mockDb = {
      listArtworks: async () =>
        deferList
          ? new Promise<StoredArtworkMeta[]>((r) => {
              deferred.list = r;
            })
          : artworks.filter((a) => !a.deletedAt),
      softDeleteArtwork: async (id: string) => {
        const applyDel = () => {
          const hit = artworks.find((a) => a.id === id);
          if (!hit) return false;
          hit.deletedAt = Date.now();
          return true;
        };
        if (!deferDelete) return applyDel();
        return new Promise<boolean>((r) => {
          deferred.del = (ok) => r(ok ? applyDel() : false);
        });
      },
      restoreArtwork: async (id: string) => {
        const hit = artworks.find((a) => a.id === id);
        if (!hit) return false;
        hit.deletedAt = undefined;
        restoredIds.push(id);
        return true;
      },
      duplicateArtwork: async () => 'art-dup',
      countActiveArtworks: async () => artworks.filter((a) => !a.deletedAt).length,
    } as unknown as StudioDatabase;

    const gallery = new GalleryView(shell as unknown as HTMLElement, {
      db: mockDb,
      getActiveArtworkId: () => 'art-"special"]',
      onOpenArtwork: async () => undefined,
      onPlayReplay: async () => undefined,
      onNewSheet: async () => undefined,
      onTapFeedback: noop,
      onDeletedArtwork: noop,
      onRestoredArtwork: noop,
    });

    const holdDelete = async (btn: RichEl | null | undefined, pid: number) => {
      btn?.dispatchEvent(touchDown(pid, 5, 5));
      vi.advanceTimersByTime(1600);
      env.flushRaf();
      await flushMicrotasks();
    };

    // 1. Open with 45 sheets -> caches 45 ObjectURLs, reuses unchanged URLs on refresh, evicts on filter
    await gallery.open();
    expect(gallery.getRenderedCardCount()).toBe(45);
    expect(gallery.getActiveObjectUrlCount()).toBe(45);
    expect(env.createdUrls.size).toBe(45);

    const revokedBeforeRefresh = env.revokedUrls.length;
    await gallery.refresh();
    expect(env.revokedUrls.length).toBe(revokedBeforeRefresh);

    card.querySelector('[data-gallery-filter="coloring"]')?.dispatchEvent(new Event('click'));
    expect(gallery.getRenderedCardCount()).toBe(20);
    expect(gallery.getActiveObjectUrlCount()).toBe(20);
    expect(env.createdUrls.size).toBe(20);

    // 2. renderSeq race: filter switch mid-refresh supersedes stale async listArtworks
    deferList = true;
    const staleRefresh = gallery.refresh();
    card.querySelector('[data-gallery-filter="drawings"]')?.dispatchEvent(new Event('click'));
    expect(gallery.getRenderedCardCount()).toBe(25);
    deferList = false;
    deferred.list?.(artworks.slice(0, 3));
    await staleRefresh;
    expect(gallery.getRenderedCardCount()).toBe(25);

    // 3. pendingCardIds lock disables sibling card buttons while delete is in-flight
    card.querySelector('[data-gallery-filter="all"]')?.dispatchEvent(new Event('click'));
    const specialCard = card
      .querySelectorAll('.gallery-card')
      .find((c) => c.dataset.artworkId === 'art-"special"]');
    expect(specialCard).toBeTruthy();
    deferDelete = true;
    await holdDelete(specialCard?.querySelector('.gallery-delete-btn'), 1);
    expect(specialCard?.querySelector('.gallery-dup-btn')?.disabled).toBe(true);
    expect(specialCard?.querySelector('.gallery-thumb-btn')?.getAttribute('aria-disabled')).toBe('true');
    deferDelete = false;
    deferred.del?.(true);
    await flushMicrotasks();

    // 4. Stacked sequential deletes -> "Deleted (2)", dialog.close cleanup & reopen toast reparenting
    await holdDelete(card.querySelector('.gallery-card .gallery-delete-btn'), 2);
    expect(toast.textContent).toContain('Deleted (2)');
    expect(toast.parentElement).toBe(dlg);

    dlg.close();
    expect(gallery.getActiveObjectUrlCount()).toBe(0);
    expect(env.createdUrls.size).toBe(0);
    expect(toast.parentElement).toBe(shell);
    await gallery.open();
    expect(toast.parentElement).toBe(dlg);
    // Stale queued native `close` event firing after reopen must NOT wipe cards or reparent toast
    const openCardsBefore = gallery.getRenderedCardCount();
    const openUrlsBefore = gallery.getActiveObjectUrlCount();
    dlg.dispatchEvent(new Event('close'));
    expect(gallery.getRenderedCardCount()).toBe(openCardsBefore);
    expect(gallery.getActiveObjectUrlCount()).toBe(openUrlsBefore);
    expect(toast.parentElement).toBe(dlg);

    // Undo top (2nd), then Undo 1st (special-char ID via safe findCardById without selector crash)
    toast.querySelector('#btn-undo-delete')?.dispatchEvent(new Event('click'));
    await flushMicrotasks();
    toast.querySelector('#btn-undo-delete')?.dispatchEvent(new Event('click'));
    await flushMicrotasks();
    expect(restoredIds).toContain('art-"special"]');
    expect(toast.hidden).toBe(true);

    // 5. Focus restore when 5s Undo toast expires while focused inside open gallery
    await holdDelete(card.querySelector('.gallery-card .gallery-delete-btn'), 3);
    const undoBtn = toast.querySelector('#btn-undo-delete');
    undoBtn?.focus();
    expect(getActiveFocusEl()).toBe(undoBtn);
    vi.advanceTimersByTime(GALLERY_DELETE_UNDO_MS + 100);
    expect(toast.hidden).toBe(true);
    expect(getActiveFocusEl()).not.toBe(undoBtn);
    expect(dlg.contains(getActiveFocusEl())).toBe(true);

    // 6. StudioDatabase.duplicateArtwork() deleted guard returns null
    const db = new StudioDatabase();
    vi.spyOn(db, 'getArtworkMeta').mockResolvedValue({ ...makeArt('art-del', 1), deletedAt: Date.now() });
    vi.spyOn(db, 'getReplay').mockResolvedValue(null);
    vi.spyOn(db, 'getArtworkFastBundle').mockResolvedValue(null);
    expect(await db.duplicateArtwork('art-del')).toBeNull();

    // 7. Backup ID regex rejects malformed IDs containing quotes/brackets while accepting valid IDs
    const badJson = serializeStudioBackup({
      preferences: createDefaultPreferences(),
      artworks: [makeArt('art-"bad"]', 1)],
      replays: [],
      stickers: [],
      patterns: [],
    });
    expect(parseAndValidateStudioBackup(badJson).ok).toBe(false);
    const okJson = serializeStudioBackup({
      preferences: createDefaultPreferences(),
      artworks: [makeArt('art-valid_1:2.3', 1)],
      replays: [],
      stickers: [],
      patterns: [],
    });
    expect(parseAndValidateStudioBackup(okJson).ok).toBe(true);
  });

  it('verifies syncDeskPopoverTriggers, tablet findActiveDeskPopoverTrigger, PatternPickerPopover wide badge, No Spill paused, and SurpriseRollerBar', async () => {
    const env = setupEnv(1920, 1080);
    const shell = env.addEl(new RichEl('div'), 'app-shell');
    const paperMat = new RichEl('div');
    paperMat.className = 'paper-mat';
    shell.appendChild(paperMat);

    // Tablet/desktop docked desk-menu-popover must NOT hijack findActiveDeskPopoverTrigger()
    const deskMenuPop = env.addEl(new RichEl('div'), 'desk-menu-popover', shell);
    deskMenuPop.hidden = false;
    const deskMenuBtn = env.addEl(new RichButton(), 'btn-desk-menu', shell);
    deskMenuBtn.offsetParent = null;
    env.addEl(new RichButton(), 'btn-paper-sheet', shell);
    const brushPop = env.addEl(new RichEl('div'), 'brush-popover', shell);
    brushPop.hidden = true;
    const scrollBody = new RichEl('div');
    scrollBody.className = 'brush-scroll-body';
    brushPop.appendChild(scrollBody);
    const railSizeBtn = env.addEl(new RichButton(), 'btn-rail-brush-size', shell);
    const activeBrushBtn = env.addEl(new RichButton(), 'btn-active-brush', shell);
    const toolRail = env.addEl(new RichEl('div'), 'tool-rail', shell);
    const bucketBtn = new RichButton();
    bucketBtn.className = 'tool-btn active';
    bucketBtn.dataset.tool = 'bucket';
    toolRail.appendChild(bucketBtn);
    const mixPanel = env.addEl(new RichEl('div'), 'tier-color-controls', shell);
    mixPanel.hidden = true;
    const brightsTab = env.addEl(new RichButton(), 'btn-palette-brights', shell);

    expect(findActiveDeskPopoverTrigger()).toBeNull();
    mixPanel.hidden = false;
    expect(findActiveDeskPopoverTrigger()).toBe(brightsTab);
    mixPanel.hidden = true;

    // Disabled #btn-rail-brush-size stays inactive in syncDeskPopoverTriggers & skipped by findActiveDeskPopoverTrigger
    railSizeBtn.disabled = true;
    brushPop.hidden = false;
    syncDeskPopoverTriggers();
    expect(railSizeBtn.classList.contains('active')).toBe(false);
    expect(railSizeBtn.getAttribute('aria-expanded')).toBe('false');
    expect(findActiveDeskPopoverTrigger()).toBe(bucketBtn);

    brushPop.hidden = true;
    env.setViewport(390, 844);
    deskMenuBtn.offsetParent = {};
    expect(findActiveDeskPopoverTrigger()).toBe(deskMenuBtn);
    env.setViewport(1920, 1080);
    deskMenuBtn.offsetParent = null;

    // PatternPickerPopover wide viewport: Fill armed with pattern shows badge on bucket, NOT on #btn-active-brush
    const prefs = { ...createDefaultPreferences(), tier: 'create' as const, activeTool: 'bucket' as const };
    syncToolButtonsUi('chalk', false);
    syncToolButtonsUi('bucket', true);
    const picker = new PatternPickerPopover(shell as unknown as HTMLElement, {
      getActivePatternId: () => 'pat-polka',
      getCustomPatterns: () => [],
      ensureCustomPatternsHydrated: async () => undefined,
      onSelectPattern: noop,
      onSelectSolidColor: noop,
      onOpenPatternMaker: noop,
    });
    picker.sync(prefs, 'pat-polka');
    expect(bucketBtn.dataset.patternArmed).toBe('true');
    expect(activeBrushBtn.dataset.patternArmed).toBeUndefined();

    // shouldHighlightSolidSwatch gates Rainbow Swirl, Pattern Brush, and Pattern Fill
    expect(shouldHighlightSolidSwatch('crayon', 'rainbow', false)).toBe(true);
    expect(shouldHighlightSolidSwatch('rainbow_glitter', 'rainbow', false)).toBe(false);
    expect(shouldHighlightSolidSwatch('rainbow_glitter', 'glitter', false)).toBe(true);
    expect(shouldHighlightSolidSwatch('pattern_brush', 'rainbow', false)).toBe(false);
    expect(shouldHighlightSolidSwatch('bucket', 'rainbow', true)).toBe(false);
    expect(shouldHighlightSolidSwatch('bucket', 'rainbow', false)).toBe(true);

    // syncFolioHeaderUi: No Spill paused when lineArtVisible === false + #btn-desk-layers mirror
    const stayBtn = env.addEl(new RichButton(), 'btn-stay-inside', shell);
    const stayLbl = env.addEl(new RichEl('span'), 'stay-inside-label', stayBtn);
    const deskLayersBtn = env.addEl(new RichButton(), 'btn-desk-layers', shell);
    const deskLayersLbl = new RichEl('span');
    deskLayersLbl.className = 'cta-label';
    deskLayersBtn.appendChild(deskLayersLbl);
    syncFolioHeaderUi({
      prefs: { ...prefs, tier: 'studio', stayInsideLines: true },
      coloringPageId: 'animals-puppy',
      symmetryMode: 'none',
      layerIndex: 0,
      layerCount: 3,
      hasVisibleUpperLayer: true,
      zoom: 1,
      lineArtVisible: false,
    });
    expect(stayBtn.disabled).toBe(true);
    expect(stayBtn.getAttribute('aria-pressed')).toBe('false');
    expect(stayBtn.getAttribute('aria-label')).toBe('No Spill paused while ink lines are hidden');
    expect(stayLbl.textContent).toBe('No Spill: Paused');
    expect(deskLayersLbl.textContent).toBe('L1/3');
    expect(deskLayersBtn.dataset.layerUnder).toBe('true');

    // SurpriseRollerBar syncs selectedTheme on external page load & guards re-entrant roll()
    const rollGate: { release: (() => void) | null } = { release: null };
    let rollCalls = 0;
    const roller = new SurpriseRollerBar(shell as unknown as HTMLElement, {
      getTier: () => 'studio',
      getActivePageId: () => null,
      onRerollPage: async () => {
        rollCalls += 1;
        await new Promise<void>((r) => {
          rollGate.release = r;
        });
      },
      onTapFeedback: noop,
    });
    const spacePage = createSurpriseColoringPage({ theme: 'space', complexity: 3 });
    roller.sync({ mode: 'color', activeColoringPageId: spacePage.id, hasMarks: false });
    const rerollBtn = paperMat.querySelector('#btn-surprise-reroll');
    expect(rerollBtn?.hidden).toBe(false);
    expect(rerollBtn?.getAttribute('aria-label')).toBe('Roll New Space Magic Drawing');

    const p1 = roller.roll();
    expect(rerollBtn?.disabled).toBe(true);
    expect(rerollBtn?.getAttribute('aria-busy')).toBe('true');
    const p2 = roller.roll();
    expect(rollCalls).toBe(1);
    rollGate.release?.();
    await Promise.all([p1, p2]);
    expect(rerollBtn?.disabled).toBe(false);
    expect(rerollBtn?.getAttribute('aria-busy')).toBe('false');
  });
});
