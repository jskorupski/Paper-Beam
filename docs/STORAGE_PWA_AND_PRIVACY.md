# Storage, Offline PWA, Privacy & Cloudflare Deployment

Deep-dive specification for `src/storage/*`, `public/*`, `vite*.config.ts`, and `wrangler.jsonc`.

---

## 1. Strict COPPA-Clean Privacy (`COPPA-ZERO-NET-01`)

- **Zero External Network Activity:** No analytics, no crash reporters, no cookies, no Google Fonts CDN. Every font (`/fonts/*.woff2`), icon, coloring sheet, sticker, and pattern is self-hosted and bundled/precached locally.
- **Security Headers (`public/_headers` & `index.html`):**
  - `Content-Security-Policy`: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; worker-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'`
  - `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()`.

---

## 2. IndexedDB (`DrawingStudioDB`) & iOS WebKit Durability (`SAVE-COMPAT-01`)

- **Never Store `Blob` in IDB:** WebKit intermittently throws `TransactionInactiveError` / `UnknownError` when reading/writing `Blob` objects across background resumes. Store **`ArrayBuffer` / `Uint8Array`** (converted before opening the IDB transaction) in all stores.
- **Object Stores (`v3`, `IDB_VERSION = 3`):**
  - `artworks` (key `id`, index `updatedAt`): `{ id, title?, createdAt, updatedAt, width, height, layerCount, paperId, coloringSheetId?, deletedAt?, referencedAssetIds: string[], thumbnailBytes: emptyBuf, compositeBytes: emptyBuf }`. Metadata rows stay `~200 B` for fast `updatedAt` bumps.
  - `artwork_tiles` (composite key `['artworkId', 'layer', 'tx', 'ty']`, index `by_artwork`): sparse `256×256` RGBA tiles encoded with `PBR2` PackBits-32 RLE or `deflate-raw` (`tile-codec.ts`), enabling O(1) cold boot & instant Draw↔Color notebook switching without command replay.
  - `artwork_thumbnails` (key `artworkId`): `{ artworkId, thumbnailBytes: ArrayBuffer }` (JPEG Q0.78 / PNG thumbnails isolated from stroke-time metadata writes; generated non-blockingly and read cleanly by `GalleryView` with `content-visibility: auto`).
  - `artwork_commands` (composite key `['artworkId', 'seq']`, index `by_artwork`): append-only per-command rows encoding `stroke.points` via lossless zig-zag varint delta `point-codec.ts` (`encodeQuantizedPoints` / `decodeQuantizedPoints`, `< 1 KB` per 180-point touch stroke) for lazy Option B Movie Replay.
  - `coloring_cache` (key `pageId`): persistent compiled coloring assets (`{ pageId, width, height, lineAlphaRle: ArrayBuffer, regionIdsRle: ArrayBuffer, regionBounds }`, using `Uint8Array` region IDs when `<= 254` regions) so coloring sheets restore without re-parsing SVGs.
  - `stickers` (key `id`, index `createdAt`): `{ id, createdAt, width, height, finish, trayVisible: boolean, rgbaBytes: ArrayBuffer }` (`PBR2`-compressed for cutouts & converted custom coloring assets).
  - `patterns` (key `id`, index `createdAt`): `{ id, createdAt, tiling, width, height, trayVisible: boolean, rgbaBytes: ArrayBuffer }`.
  - `preferences` (key `key`, mirrored to `localStorage['paperbeam.prefs.v1']` with 250ms debounced slider writes + `pagehide` flush).
- **1-Slot `WarmNotebookCache` & Eager Delta Persistence:** `ArtworkSessionManager` keeps a single-slot `<= 6 MB` compressed RAM `WarmNotebookCache` (`0 MB` GPU backing store) for instant Draw↔Color switching. Every `< 1 KB` `StudioCommand` + dirty `256×256` tile delta commits eagerly on `pointerup` without full-sheet re-encoding, while JPEG Q0.78 thumbnails encode asynchronously on an epoch-guarded timer.
- **Immutable Reference-Counted Assets:** Editing a custom sticker/pattern creates a new `assetId`. Deleting from a tray sets `trayVisible = false` so existing artworks & Movie Replays stay intact; `purgeExpiredDeletedArtworks()` cascades deletions across `artwork_tiles`, `artwork_commands`, `artwork_replays`, `artwork_thumbnails`, and deletes orphaned `trayVisible: false` stickers/patterns (boot + gallery delete). Built-in `stk-`/`pat-` IDs are filtered from persistent `referencedAssetIds` and custom assets hydrate lazily on demand.
- **iOS Safari 7-Day ITP Mitigation:** Non-standalone iOS Safari tabs evict IDB after 7 inactive days (`navigator.storage.persist()` returns `false`). Detect `isIOS && !isStandalone` to show a calm Parent-Area guide + one-time Gallery nudge after the 3rd saved artwork encouraging **Add to Home Screen** (exempt from ITP) and periodic JSON backup.
- **Quota Guard:** Request `navigator.storage?.persist?.()` silently on first save; meter via `estimate()`; if `> 80%` or `QuotaExceededError`, prune oldest non-active replay logs first (preserving composite art, thumbnails, and stickers).

---

## 3. Backup, Export & Offline Service Worker (`PWA-UPDATE-01`)

- **Export Media (`export-media.ts`):** Flattens L0–L3 onto clean offscreen canvas → `toBlob('image/png')` → `navigator.share({ files })` on iOS/Android with `<a download>` desktop fallback. Print uses clean `@media print` CSS + `window.print()`.
- **Atomic JSON Backup (`backup-codec.ts`):** Versioned `.paperbeam-backup.json` embedding referenced assets (including `trayVisible: false`) + CRC32 checksum; validates structure and size bounds before atomic IDB transaction swap.
- **Service Worker (`public/sw.js`, `src/ui/pwa-update-lifecycle.ts`):**
  - `vite.config.ts` `pwaAutoVersionPlugin()` stamps SHA-256 `CACHE_VERSION` + hashed `/assets/*` into `dist/sw.js` and updates `dist/version.json`.
  - `stripRedirectFlag()` prevents Chromium/Android WebAPK `ERR_FAILED` redirect flashes. `/version.json` is network-only.
  - `hasUserInteracted` latches `true` on first `pointerdown`/`keydown`; cold-boot SW activation never reloads after user interaction or mid-stroke. Triple-guard update reload (`controllerchange` + `statechange === 'activated'` + `1500ms` fallback).

---

## 4. Cloudflare Pages Deployment

- `wrangler.jsonc`: `"name": "paperbeam"`, static `assets.directory = "./dist"`, `"not_found_handling": "single-page-application"`, zero `account_id`/`zone_id` (`REPO-PORTABILITY-01`).
- `public/_headers`: `no-cache, no-store, must-revalidate` on `/`, `/index.html`, `/sw.js`, `/manifest.webmanifest`, `/version.json`; `max-age=31536000, immutable` on `/assets/*` and `/fonts/*`.
