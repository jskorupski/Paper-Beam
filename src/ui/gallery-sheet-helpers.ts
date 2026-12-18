import type { StoredArtworkMeta } from '../core/types';
import type { StudioDatabase } from '../storage/studio-db';

export type GallerySheetFilter = 'all' | 'drawings' | 'coloring';

export interface GallerySheetCounts {
  all: number;
  drawings: number;
  coloring: number;
}

/**
 * Counts active (non-deleted) sheets overall and split into free-draw vs coloring sheets.
 */
export function computeSheetFilterCounts(artworks: readonly StoredArtworkMeta[]): GallerySheetCounts {
  let all = 0;
  let drawings = 0;
  let coloring = 0;
  for (const art of artworks) {
    if (art.deletedAt) continue;
    all++;
    if (art.coloringSheetId) coloring++;
    else drawings++;
  }
  return { all, drawings, coloring };
}

/**
 * Filters non-deleted artworks by tab (`all` | `drawings` | `coloring`), orders newest-first,
 * and pins `activeArtworkId` to slot 0 ("Now") when present in the filtered set.
 */
export function filterAndOrderSheets(
  artworks: readonly StoredArtworkMeta[],
  activeArtworkId: string,
  filter: GallerySheetFilter = 'all'
): StoredArtworkMeta[] {
  const sorted = artworks
    .filter((art) => {
      if (art.deletedAt) return false;
      if (filter === 'drawings') return !art.coloringSheetId;
      if (filter === 'coloring') return Boolean(art.coloringSheetId);
      return true;
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);

  if (!activeArtworkId) return sorted;
  const activeIdx = sorted.findIndex((a) => a.id === activeArtworkId);
  if (activeIdx <= 0) return sorted;
  return [sorted[activeIdx], ...sorted.slice(0, activeIdx), ...sorted.slice(activeIdx + 1)];
}

/**
 * Formats an artwork save timestamp into a calm child-readable recency label (`Just now`,
 * `Today`, `Yesterday`, or `Dec 12`).
 */
export function formatSheetRecency(updatedAt: number, nowMs = Date.now()): string {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return 'Saved';
  const diffMs = Math.max(0, nowMs - updatedAt);
  if (diffMs < 2 * 60_000) return 'Just now';

  const now = new Date(nowMs);
  const dt = new Date(updatedAt);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDay = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfDay) / 86_400_000);
  if (dayDiff === 0) return 'Today';
  if (dayDiff === 1) return 'Yesterday';

  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[dt.getMonth()] ?? 'Saved'} ${dt.getDate()}`;
}

/**
 * Updates the top-bar My Art count badge (`#sheets-count-badge`) and button ARIA label.
 */
export function syncTopBarSheetsCountBadge(count: number): void {
  if (typeof document === 'undefined') return;
  const badge = document.getElementById('sheets-count-badge');
  const btn = document.getElementById('btn-sheets-ribbon');
  const safeCount = Math.max(0, Math.floor(count));
  if (badge) {
    badge.hidden = false;
    badge.dataset.empty = safeCount <= 0 ? 'true' : 'false';
    badge.textContent = safeCount > 99 ? '99+' : String(safeCount);
  }
  if (btn) {
    btn.setAttribute(
      'aria-label',
      safeCount > 0 ? `My Art (${safeCount} saved ${safeCount === 1 ? 'sheet' : 'sheets'})` : 'My Art'
    );
  }
}

/** Queries active artwork count from IDB (skipping thumbnails) and refreshes `#sheets-count-badge`. */
export function refreshTopBarSheetsCount(db: StudioDatabase): void {
  void db
    .countActiveArtworks()
    .then((count) => syncTopBarSheetsCountBadge(count))
    .catch(() => undefined);
}
