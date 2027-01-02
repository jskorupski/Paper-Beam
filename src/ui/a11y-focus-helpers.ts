/**
 * Shared viewport-class, keyboard focus, popover/dialog focus-return, roving-tablist,
 * and swatch-luminance helpers for PaperBeam (`ARCH-ERGONOMICS-01`).
 */

const FOCUSABLE_SEL = 'button,input,[tabindex]:not([tabindex="-1"])';
const DECORATIVE_DATA_KEYS = new Set(['touchRole', 'swatchTone', 'shapeHint']);
const dialogReturnMap = new WeakMap<HTMLDialogElement, HTMLElement>();
const boundReturnDialogs = new WeakSet<HTMLDialogElement>();
const boundTablists = new WeakSet<HTMLElement>();
let lastBrushPopoverTriggerId: string | null = null;

/** Remembers which trigger opened `#brush-popover` so Escape/Close restores focus accurately. */
export function rememberBrushPopoverTrigger(id: string | null): void {
  lastBrushPopoverTriggerId = id;
}

const byId = (id: string): HTMLElement | null =>
  typeof document === 'undefined' ? null : document.getElementById(id);

/** Returns true on phone widths or compact landscape phones that use the 1-row mobile dock. */
export function isPhoneViewport(): boolean {
  return (
    typeof window !== 'undefined' &&
    (window.innerWidth <= 699 || (window.innerHeight <= 450 && window.innerWidth > window.innerHeight))
  );
}

/** Returns true for compact portrait tablets (700–920px) and unified slim landscape dock (700–1440×451–1050px). */
export function isCompactTabletViewport(): boolean {
  if (typeof window === 'undefined' || isPhoneViewport()) return false;
  const { innerWidth: w, innerHeight: h } = window;
  if (h < 451) return false;
  return h >= w ? w >= 700 && w <= 920 : w >= 700 && w <= 1440 && h <= 1050;
}

/** Returns true only for upright portrait (or square) phone layouts matching CSS `(orientation: portrait)`. */
export function isPortraitPhoneViewport(): boolean {
  return typeof window !== 'undefined' && window.innerWidth <= 699 && window.innerHeight >= window.innerWidth;
}

/** Returns true if an element is connected, visible, enabled, and safe to focus. */
function isElementFocusableVisible(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el?.isConnected || el.hidden) return false;
  if ('disabled' in el && (el as HTMLButtonElement).disabled) return false;
  if (el.getAttribute?.('aria-disabled') === 'true') return false;
  const closest = typeof el.closest === 'function' ? el.closest.bind(el) : null;
  if (closest?.('[hidden]')) return false;
  if (typeof el.offsetParent !== 'undefined' && el.offsetParent === null && !closest?.('dialog[open]')) {
    return false;
  }
  return true;
}

function firstVisible(ids: readonly string[]): HTMLElement | null {
  for (const id of ids) {
    const el = byId(id);
    if (isElementFocusableVisible(el)) return el;
  }
  return null;
}

/** Focuses an element without scrolling the viewport when it is visible and enabled. */
export function focusNoScroll(el: HTMLElement | null | undefined): boolean {
  if (!isElementFocusableVisible(el)) return false;
  try {
    el.focus({ preventScroll: true });
  } catch {
    el.focus?.();
  }
  return true;
}

/** Moves keyboard focus to the first visible focusable control inside a container. */
export function focusFirstInContainer(container: HTMLElement | null | undefined): boolean {
  if (!container || container.hidden || typeof container.querySelectorAll !== 'function') return false;
  for (const cand of container.querySelectorAll<HTMLElement>(FOCUSABLE_SEL)) {
    if (focusNoScroll(cand)) return true;
  }
  return false;
}

/** Returns true if any `<dialog open>` other than `excludeDialog` is currently open. */
export function hasOtherOpenDialog(excludeDialog?: HTMLDialogElement | null): boolean {
  const open = typeof document === 'undefined' ? null : document.querySelector?.('dialog[open]');
  return Boolean(open && open !== excludeDialog);
}

/** Resolves the visible trigger button for `#brush-popover` without returning disabled triggers. */
function findBrushPopoverTrigger(
  phone = isPhoneViewport(),
  compact = isCompactTabletViewport()
): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const fallbackIds =
    phone || compact ? ['btn-active-brush', 'btn-rail-brush-size'] : ['btn-rail-brush-size'];
  const candidates =
    lastBrushPopoverTriggerId && !fallbackIds.includes(lastBrushPopoverTriggerId)
      ? [lastBrushPopoverTriggerId, ...fallbackIds]
      : lastBrushPopoverTriggerId
        ? [lastBrushPopoverTriggerId, ...fallbackIds.filter((id) => id !== lastBrushPopoverTriggerId)]
        : fallbackIds;
  const primary = firstVisible(candidates);
  if (primary) return primary;
  for (const sel of ['#tool-rail .tool-btn.active', '.tool-btn.active']) {
    const hit = document.querySelector?.<HTMLElement>(sel) ?? null;
    if (isElementFocusableVisible(hit)) return hit;
  }
  return firstVisible(['btn-active-brush']);
}

/** Resolves the visible trigger button for `#sticker-studio-drawer`. */
export function findStickerDrawerTrigger(): HTMLElement | null {
  return firstVisible([
    'btn-tablet-stickers',
    'btn-compact-stickers',
    'btn-dock-addons',
    'btn-mode-stickers',
  ]);
}

/** Resolves the visible focus-return target for an open floating popover or Desktop Mix panel. */
export function findActiveDeskPopoverTrigger(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const phone = isPhoneViewport();
  const compact = isCompactTabletViewport();
  const table: ReadonlyArray<readonly [string, readonly string[]]> = [
    ['addons-popover', ['btn-dock-addons']],
    ['paper-popover', ['btn-paper-sheet']],
    [
      'shapes-popover',
      phone ? ['btn-dock-addons'] : compact ? ['btn-compact-shapes'] : ['btn-tablet-shapes'],
    ],
    ['symmetry-popover', phone || compact ? ['btn-dock-mirror'] : ['btn-tablet-mirror']],
    ['layers-popover', phone ? ['btn-layers', 'btn-desk-menu'] : ['btn-layers']],
    ['brush-popover', []],
    ...(phone
      ? ([
          ['desk-menu-popover', ['btn-desk-menu']],
          ['color-tray-popover', ['btn-color-pot']],
        ] as const)
      : []),
  ];
  for (const [popId, ids] of table) {
    const pop = byId(popId);
    if (!pop || pop.hidden) continue;
    if (popId === 'brush-popover') return findBrushPopoverTrigger(phone, compact);
    const hit = firstVisible(ids);
    if (hit) return hit;
    const tool = document.querySelector?.<HTMLElement>('.tool-btn.active') ?? null;
    return isElementFocusableVisible(tool) ? tool : firstVisible(['btn-paper-sheet']);
  }
  if (!phone) {
    const mixEl = byId('tier-color-controls');
    if (mixEl && !mixEl.hidden) {
      return firstVisible(['btn-palette-brights', 'btn-palette-cycle', 'btn-palette-mix']);
    }
  }
  return null;
}

/** Captures a visible return trigger before hiding launching popovers prior to `<dialog>` launch. */
export function resolveVisibleReturnTrigger(
  preferred?: HTMLElement | null,
  fallbackIds: readonly string[] = []
): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const active =
    typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  const cand = preferred ?? active;
  const phone = isPhoneViewport();
  if (cand) {
    const closest = typeof cand.closest === 'function' ? cand.closest.bind(cand) : null;
    if (phone && closest?.('#desk-menu-popover')) {
      const hit = firstVisible(['btn-desk-menu']);
      if (hit) return hit;
    }
    if (phone && closest?.('#addons-popover')) {
      const hit = firstVisible(['btn-dock-addons']);
      if (hit) return hit;
    }
    if (closest?.('#brush-popover')) {
      const br = findBrushPopoverTrigger(phone);
      if (br) return br;
    }
    if (closest?.('dialog')) {
      const fb = firstVisible(fallbackIds);
      if (fb) return fb;
    }
    if (isElementFocusableVisible(cand)) return cand;
  }
  return firstVisible(fallbackIds);
}

/** Stores a visible focus-return target for a modal `<dialog>` and restores it cleanly on `close`. */
export function rememberDialogReturnFocus(
  dialog: HTMLDialogElement | string | null,
  target: HTMLElement | null,
  overwrite = true
): void {
  const dlg = typeof dialog === 'string' ? byId(dialog) : dialog;
  if (!(dlg instanceof HTMLDialogElement)) return;
  if (target && (overwrite || !dialogReturnMap.has(dlg))) dialogReturnMap.set(dlg, target);
  if (boundReturnDialogs.has(dlg)) return;
  boundReturnDialogs.add(dlg);
  dlg.addEventListener('close', () => {
    if (dlg.open) return;
    const saved = dialogReturnMap.get(dlg) ?? null;
    dialogReturnMap.delete(dlg);
    if (!saved || hasOtherOpenDialog()) return;
    const active = document.activeElement;
    const lost =
      !active ||
      active === document.body ||
      active === document.documentElement ||
      (typeof HTMLElement !== 'undefined' &&
        active instanceof HTMLElement &&
        !isElementFocusableVisible(active));
    if (lost && !focusNoScroll(saved)) {
      if (!focusNoScroll(document.querySelector?.<HTMLElement>('.tool-btn.active'))) {
        focusNoScroll(byId('btn-sheets-ribbon'));
      }
    }
  });
}

/** Resolves and stores a dialog's focus-return trigger in one call. */
export function prepDialogReturn(
  dialog: HTMLDialogElement | string | null,
  fallbackIds: readonly string[] = [],
  preferred?: HTMLElement | null,
  overwrite = false
): void {
  rememberDialogReturnFocus(dialog, resolveVisibleReturnTrigger(preferred, fallbackIds), overwrite);
}

/** Captures focused control identity inside `container` before an `innerHTML` wipe and restores it after. */
export function captureFocusWithin(container: HTMLElement | null): () => void {
  if (!container || typeof document === 'undefined' || typeof HTMLElement === 'undefined') {
    return () => undefined;
  }
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !container.contains?.(active)) return () => undefined;

  const id = active.id;
  const aria = active.getAttribute('aria-label');
  const dataEntry = Object.entries(active.dataset).find(
    ([k, v]) => v !== undefined && !DECORATIVE_DATA_KEYS.has(k)
  );
  const layerIdx = active.closest?.<HTMLElement>('[data-layer-index]')?.dataset.layerIndex;
  const layerCls = active.classList.contains('layer-eye-btn')
    ? '.layer-eye-btn'
    : active.classList.contains('layer-select-btn') || active.classList.contains('layer-move-btn')
      ? '.layer-select-btn'
      : null;
  const utilCls = active.classList.contains('studio-save-swatch-btn')
    ? '.studio-save-swatch-btn'
    : active.classList.contains('studio-hue-range')
      ? '.studio-hue-range'
      : null;

  return () => {
    if (!container.isConnected || container.hidden) return;
    let target: HTMLElement | null = null;
    if (id) {
      const el = byId(id);
      if (el && container.contains(el) && isElementFocusableVisible(el)) target = el;
    }
    if (!target && (dataEntry || aria) && typeof container.querySelectorAll === 'function') {
      const els = Array.from(container.querySelectorAll<HTMLElement>('button,input,[tabindex]'));
      if (dataEntry) {
        const [k, v] = dataEntry;
        target = els.find((el) => el.dataset[k] === v && isElementFocusableVisible(el)) ?? null;
      }
      if (!target && aria) {
        target =
          els.find((el) => el.getAttribute('aria-label') === aria && isElementFocusableVisible(el)) ?? null;
      }
    }
    if (!target && layerIdx !== undefined && layerCls) {
      const hit = container.querySelector<HTMLElement>(`[data-layer-index="${layerIdx}"] ${layerCls}`);
      if (isElementFocusableVisible(hit)) target = hit;
    }
    if (!target && utilCls) {
      const hit = container.querySelector<HTMLElement>(utilCls);
      if (isElementFocusableVisible(hit)) target = hit;
    }
    if (!focusNoScroll(target)) focusFirstInContainer(container);
  };
}

/** Syncs roving `tabIndex` (`0` for active tab, `-1` for inactive tabs) inside a `role="tablist"`. */
export function syncRovingTablist(tablist: HTMLElement | null): void {
  if (!tablist || typeof tablist.querySelectorAll !== 'function') return;
  const tabs = Array.from(tablist.querySelectorAll<HTMLElement>('[role="tab"]'));
  if (tabs.length === 0) return;
  let hasZero = false;
  for (const tab of tabs) {
    const sel = tab.getAttribute('aria-selected') === 'true';
    tab.tabIndex = sel ? 0 : -1;
    if (sel) hasZero = true;
  }
  if (!hasZero && tabs[0]) tabs[0].tabIndex = 0;
}

/** Adds WAI-ARIA `ArrowLeft`/`ArrowRight`/`Home`/`End` roving-tabindex navigation to a `role="tablist"`. */
export function bindRovingTablist(
  tablist: HTMLElement | null,
  onActivate: (tab: HTMLButtonElement) => void
): void {
  if (!tablist || boundTablists.has(tablist)) return;
  boundTablists.add(tablist);
  syncRovingTablist(tablist);
  tablist.addEventListener('keydown', (e) => {
    const k = e.key;
    if (k !== 'ArrowLeft' && k !== 'ArrowRight' && k !== 'Home' && k !== 'End') return;
    const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')).filter(
      isElementFocusableVisible
    );
    if (tabs.length < 2) return;
    let idx = document.activeElement instanceof HTMLButtonElement ? tabs.indexOf(document.activeElement) : -1;
    if (idx < 0)
      idx = Math.max(
        0,
        tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true')
      );
    const nextIdx =
      k === 'ArrowRight'
        ? (idx + 1) % tabs.length
        : k === 'ArrowLeft'
          ? (idx - 1 + tabs.length) % tabs.length
          : k === 'Home'
            ? 0
            : tabs.length - 1;
    const target = tabs[nextIdx];
    if (!target) return;
    e.preventDefault();
    for (const t of tabs) t.tabIndex = t === target ? 0 : -1;
    focusNoScroll(target);
    onActivate(target);
  });
}

/** Returns true when a `#RRGGBB` swatch background needs dark `#23272f` foreground ink for >= 4.5:1 contrast. */
export function isLightSwatchHex(hex: string): boolean {
  const clean = hex.replace('#', '').trim();
  if (clean.length !== 6) return false;
  const ch = (i: number) => {
    const v = (Number.parseInt(clean.slice(i, i + 2), 16) || 0) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(0) + 0.7152 * ch(2) + 0.0722 * ch(4) >= 0.3;
}
