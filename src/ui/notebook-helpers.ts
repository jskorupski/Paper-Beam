import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT } from '../core/constants';
import type { StudioPreferences } from '../core/types';
import { computeScreenMatchedArtboard } from '../core/viewport-canvas-math';
import { savePreferences } from '../storage/prefs-store';
import { isCompactTabletViewport, isPhoneViewport } from './desk-toolbar';

export function resolveScreenMatchedSheetDims(): { width: number; height: number } {
  const grid =
    typeof document !== 'undefined' ? document.querySelector<HTMLElement>('.paper-viewport-grid') : null;
  if (grid && typeof getComputedStyle === 'function') {
    const gr = grid.getBoundingClientRect();
    const cs = getComputedStyle(grid);
    const padX = (Number.parseFloat(cs.paddingLeft) || 0) + (Number.parseFloat(cs.paddingRight) || 0);
    const padY = (Number.parseFloat(cs.paddingTop) || 0) + (Number.parseFloat(cs.paddingBottom) || 0);
    const w = gr.width - padX;
    const h = gr.height - padY;
    if (w > 40 && h > 40) return computeScreenMatchedArtboard(w, h);
  }
  const mat = typeof document !== 'undefined' ? document.querySelector<HTMLElement>('.paper-mat') : null;
  const r = mat?.getBoundingClientRect();
  if (r && r.width > 40 && r.height > 40) {
    return computeScreenMatchedArtboard(r.width, r.height);
  }
  return typeof window !== 'undefined' && window.innerHeight > window.innerWidth
    ? { ...ARTBOARD_PORTRAIT }
    : { ...ARTBOARD_LANDSCAPE };
}

export function preSyncPhoneFolioHeaderForMeasurement(
  showHud: boolean,
  tier?: StudioPreferences['tier']
): void {
  if (typeof document === 'undefined') return;
  const header = document.getElementById('folio-header');
  if (!header) return;
  if (isPhoneViewport()) {
    header.dataset.hasPhoneHud = showHud ? 'true' : 'false';
  }
  if (isCompactTabletViewport()) {
    header.dataset.hasCompactHud = showHud || (tier !== undefined && tier !== 'play') ? 'true' : 'false';
  }
}

export function clearStaleActivePrefs(prefs: StudioPreferences): void {
  if (
    prefs.lastActiveArtworkId === undefined &&
    prefs.lastActiveWidth === undefined &&
    prefs.lastActiveHeight === undefined &&
    prefs.lastActiveColoringSheetId === undefined
  ) {
    return;
  }
  prefs.lastActiveArtworkId = undefined;
  prefs.lastActiveWidth = undefined;
  prefs.lastActiveHeight = undefined;
  prefs.lastActiveColoringSheetId = undefined;
  savePreferences(prefs);
}
