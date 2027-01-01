import { PREFS_STORAGE_KEY } from '../core/constants';
import type { ResolvedTheme, StudioPreferences, ThemePreference } from '../core/types';
import { sanitizePreferences } from '../storage/prefs-store';
import { byId } from './dom-svg-helpers';

const THEME_COLOR_LIGHT = '#F4ECE0';
const THEME_COLOR_DARK = '#3F3832';
const THEME_COLOR_LIGHT_HC = '#EBE3D5';
const THEME_COLOR_DARK_HC = '#120E0B';
const DARK_MQ = '(prefers-color-scheme: dark)';

/**
 * Resolves the exact outer desk chrome color matching `--birch-oat` across Light, Dark,
 * and High Contrast combinations.
 */
export function resolveThemeChromeColor(resolved: ResolvedTheme, highContrast = false): string {
  if (resolved === 'dark') {
    return highContrast ? THEME_COLOR_DARK_HC : THEME_COLOR_DARK;
  }
  return highContrast ? THEME_COLOR_LIGHT_HC : THEME_COLOR_LIGHT;
}

/**
 * Returns the host OS / browser `prefers-color-scheme` resolution (`'light' | 'dark'`).
 */
export function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia(DARK_MQ).matches ? 'dark' : 'light';
}

/**
 * Resolves a stored `'system' | 'light' | 'dark'` preference to a concrete theme without
 * mutating the stored preference.
 */
export function resolveTheme(
  pref: ThemePreference,
  systemTheme: ResolvedTheme = getSystemTheme()
): ResolvedTheme {
  if (pref === 'light' || pref === 'dark') {
    return pref;
  }
  return systemTheme;
}

/**
 * Applies `color-scheme` meta hint, `:root[data-theme]` / `:root[data-contrast]` attributes,
 * and mobile browser chrome `theme-color` metadata so both CSS `light-dark()` and iOS PWA
 * top-edge/status-bar tokens stay synchronized across all color variations.
 */
export function applyThemePreference(pref: ThemePreference, highContrast = false): ResolvedTheme {
  const resolved = resolveTheme(pref);
  if (typeof document === 'undefined') {
    return resolved;
  }

  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themePref = pref;
  root.dataset.contrast = highContrast ? 'high' : 'normal';

  const metaScheme = document.querySelector('meta[name="color-scheme"]');
  if (metaScheme) {
    metaScheme.setAttribute('content', pref === 'system' ? 'light dark' : pref);
  }

  const chromeColor = resolveThemeChromeColor(resolved, highContrast);
  const metaTheme = byId('meta-theme-color');
  if (metaTheme) {
    metaTheme.setAttribute('content', chromeColor);
  }

  const metaThemeDark = byId('meta-theme-color-dark');
  if (metaThemeDark) {
    metaThemeDark.setAttribute(
      'content',
      pref === 'system' ? resolveThemeChromeColor('dark', highContrast) : chromeColor
    );
  }

  const metaApple = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (metaApple) {
    metaApple.setAttribute('content', 'default');
  }

  return resolved;
}

/**
 * Subscribes to live OS `prefers-color-scheme` changes and cross-tab `localStorage` preference
 * updates. Never mutates a stored explicit `'light'` or `'dark'` override when the OS changes.
 */
export function installThemeListeners(
  getPref: () => ThemePreference,
  onThemeUpdated: (pref: ThemePreference, resolved: ResolvedTheme) => void,
  getHighContrast: () => boolean = () => false,
  onCrossTabPrefs?: (synced: StudioPreferences, resolved: ResolvedTheme) => void
): () => void {
  if (typeof window === 'undefined') {
    return () => undefined;
  }

  const mql = typeof window.matchMedia === 'function' ? window.matchMedia(DARK_MQ) : null;
  const onMediaChange = (): void => {
    const pref = getPref();
    const resolved = applyThemePreference(pref, getHighContrast());
    onThemeUpdated(pref, resolved);
  };
  mql?.addEventListener('change', onMediaChange);

  const onStorage = (e: StorageEvent): void => {
    if (e.key !== PREFS_STORAGE_KEY) return;
    try {
      const parsed = e.newValue ? sanitizePreferences(JSON.parse(e.newValue)) : sanitizePreferences(null);
      const resolved = applyThemePreference(parsed.themePreference, parsed.highContrast);
      if (onCrossTabPrefs) {
        onCrossTabPrefs(parsed, resolved);
      } else {
        onThemeUpdated(parsed.themePreference, resolved);
      }
    } catch {
      // Ignore malformed cross-tab payload
    }
  };
  window.addEventListener('storage', onStorage);

  return () => {
    mql?.removeEventListener('change', onMediaChange);
    window.removeEventListener('storage', onStorage);
  };
}
