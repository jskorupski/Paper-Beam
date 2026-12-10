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
  - `artwork_commands` (composite key `['artworkId', 'seq']`, index `by_artwork`): append-only per-command rows encoding `stroke.points` via lossless zig-zag varint delta `point-codec.ts` (`encodeQuantizedPoints` / `decodeQuantizedPoints`, `< 1 KB` per 180-point touch stroke) for lazy dab-by-dab Movie Replay.
  - `coloring_cache` (key `pageKey`): persistent compiled coloring assets (`{ pageKey, width, height, alphaRleBytes: ArrayBuffer, regionIsU16, regionIdsRleBytes: ArrayBuffer, regions, lastUsedAt }`, using `Uint8Array` region IDs when `<= 254` regions) bounded to `COLORING_CACHE_MAX_ENTRIES = 24` rows via atomic LRU pruning in `putCompiledColoringPage`. Procedural `proc:v1:...` Surprise pages (~50 B `coloringSheetId` recipe DNA) render into RAM-only `pageCache` during pre-stroke re-rolling (writing 0 IDB bytes) and flush into `coloring_cache` lazily upon the first committed mark.
  - `stickers` (key `id`, index `createdAt`): `{ id, createdAt, width, height, finish, trayVisible: boolean, rgbaBytes: ArrayBuffer }` (`PBR2`-compressed for cutouts & converted custom coloring assets).
  - `patterns` (key `id`, index `createdAt`): `{ id, createdAt, tiling, width, height, trayVisible: boolean, rgbaBytes: ArrayBuffer }`.
  - `preferences` (key `key`, mirrored to `localStorage['paperbeam.prefs.v1']` with 250ms debounced slider writes + `pagehide` flush).
- **1-Slot `WarmNotebookCache` & Serialized Delta Persistence (`persistTail`):** `ArtworkSessionManager` keeps a single-slot `<= 6 MB` compressed RAM `WarmNotebookCache` (`0 MB` GPU backing store) for instant Draw↔Color switching, capturing switch thumbnails eagerly inside the active snapshot. Every `< 1 KB` `StudioCommand` + dirty `256×256` tile delta appends onto a serialized `persistTail` promise queue on `pointerup` so rapid tool switches (`crayon → marker → eraser`) or asset saves (`pendingAssetSaves`) never interleave or drop state, delta saves union `referencedAssetIds` and retain `initialColoringSheetId`, and `flushPendingPersistence()` drains pending writes + flushes dirty state on `visibilitychange`/`pagehide`, Replay, sheet switching, `+ New`, or Gallery opens. JPEG Q0.78 thumbnails encode asynchronously on an epoch-guarded timer.
- **Immutable Reference-Counted Assets:** Editing a custom sticker/pattern creates a new `assetId`. Deleting from a tray sets `trayVisible = false` so existing artworks & Movie Replays stay intact; `purgeExpiredDeletedArtworks()` cascades deletions across `artwork_tiles`, `artwork_commands`, and `artwork_thumbnails` while preserving `referencedAssetIds` and `initialColoringSheetId`, and deletes orphaned `trayVisible: false` stickers/patterns (boot + gallery delete). Built-in non-custom `stk-`/`pat-` IDs are filtered from persistent `referencedAssetIds` via custom prefix classification (`stk-custom-`, `pat-custom-`, `cutout-`, `custom-coloring-`), and custom assets hydrate lazily on demand.
- **iOS Safari 7-Day ITP Mitigation:** Non-standalone iOS Safari tabs evict IDB after 7 inactive days (`navigator.storage.persist()` returns `false`). Detect `isNonStandaloneIos()` (`ios-safari` only) to show a calm Parent-Area guide + one-time Gallery nudge after the 3rd saved artwork encouraging **Add to Home Screen** (exempt from ITP) and periodic JSON backup.
- **Quota Guard:** Request `navigator.storage?.persist?.()` silently on first save; meter via `estimate()`; if `> 80%`, `enforceStorageQuotaGuard()` purges soft-deleted artworks past a `60s` recovery window (`purgeExpiredDeletedArtworks(60_000, protectedAssetIds)`) so Undo-delete/restore keeps working.

---

## 3. Backup, Export & Offline Service Worker (`PWA-UPDATE-01`)

- **Export Media (`export-media.ts`):** Flattens L0–L3 onto clean offscreen canvas → `toBlob('image/png')` → `navigator.share({ files })` on iOS/Android with `<a download>` desktop fallback. Print uses clean `@media print` CSS + `window.print()`.
- **Atomic JSON Backup (`backup-codec.ts`):** Versioned `.paperbeam-backup.json` embedding scene metadata (`lineArtVisible`, `activeLayerIndex`, `commandCursor`, `replayVersion`, `layers`, `stickers`, `initial*`) and referenced assets (including `trayVisible: false`) + CRC32 checksum; validates structure and size bounds before atomic IDB transaction swap (resetting cleanly if a 0-artwork backup is imported). Legacy artworks missing `replayVersion >= CURRENT_REPLAY_VERSION` keep editable/exportable tiles while hiding stale Replay controls until upgraded via a full-sheet Clear.
- **Service Worker & Auto-Update (`public/sw.js`, `src/ui/pwa-update-lifecycle.ts`):**
  - `vite.config.ts` `pwaAutoVersionPlugin()` stamps SHA-256 `CACHE_VERSION` + all hashed `/assets/*` and public icon/media files into `dist/sw.js`, updates `dist/version.json`, and stamps `VITE_SITE_URL` (from process env or `.env.local`, defaulting to `https://paperbeam.example.com` as shown in `.env.example`) across `dist/index.html`, `dist/sitemap.xml`, and `dist/robots.txt`.
  - `stripRedirectFlag()` prevents Chromium/Android WebAPK `ERR_FAILED` redirect flashes; `/assets/*` bundles are enforced as critical during SW install (`cache.match(url)` fallback verification with `{ cache: 'reload' }` HTTP cache bypass, MIME validation via `isValidResponseForPath()`, and HTML-to-bundle hash skew detection across `expectedAssets`). Subresource reads stay scoped strictly to the current worker's `SHELL_CACHE`/`RUNTIME_CACHE`, while `hasPoisonedPreviousShellCache()` triggers immediate `skipWaiting()` if an older cache contains corrupted HTML/assets. `/version.json`, `/sitemap.xml`, and `/robots.txt` are network-only.
  - `public/early-install.js` also provides a strict-CSP, cooldown-guarded (`sessionStorage['paperbeam.pwa.bootRecoveryAt']`, 30s) boot watchdog: if a production `/assets/*.js` bundle fails to load or `__PB_APP_BOOTED` stays unset 4s after `load` while online, it clears `paperbeam-*` caches (never `indexedDB`/`localStorage`), unregisters the broken SW, and reloads once cleanly.
  - Registers `/sw.js` (`{ updateViaCache: 'none' }`) immediately on boot. `hasUserInteracted` latches `true` on first `pointerdown`/`keydown`; cold-boot SW activation never reloads after user interaction or mid-stroke. Active tabs check `registration.update()` on `visibilitychange`, `online`, and a periodic 30-minute timer; waiting updates flush dirty IDB artwork state first and auto-apply safely on idle tab resume (`>= 5 minutes` hidden, plus a `15s` pre-interaction resume window if the update finishes downloading right after waking from overnight sleep, no active stroke or open modal, reload-loop guarded via `sessionStorage`). Parent Settings exposes an always-visible **Check for App Updates** / **Update App Now** control (`#btn-parent-pwa-update`) with live status feedback (`controllerchange` + `statechange === 'activated'` + `4000ms` fallback).
- **Zero-Clutter Install Coordinator (`src/ui/pwa-install-controller.ts`):**
  - Captures `beforeinstallprompt` early cleanly on non-installed Chromium/Edge devices and detects iOS/iPadOS Safari vs non-Safari browsers vs macOS Safari vs standalone/installed states (`display-mode: standalone`, `navigator.standalone`, `android-app://`).
  - Never clutters tablet headers when installed or in standard desktop browsers; exposes `#btn-desk-install` in `#desk-menu-popover` for actionable devices (`native-prompt`, `ios-safari`, `ios-other`) opening either the native prompt or `#install-help-dialog` (3-step iOS Add-to-Home-Screen guide), plus platform-aware status & install button (`#parent-install-card`, `#btn-parent-install-app`) inside Parent Settings.

---

## 4. Cloudflare Pages Deployment

- `wrangler.jsonc`: `"name": "paper-beam"`, static `assets.directory = "./dist"`, `"not_found_handling": "none"` (so missing hashed `/assets/*.js` bundles return HTTP `404` instead of cached `200 text/html`), zero `account_id`/`zone_id` (`REPO-PORTABILITY-01`).
- `public/_headers`: `no-cache, no-store, must-revalidate` on `/`, `/index.html`, `/sw.js`, `/manifest.webmanifest`, `/version.json`; `max-age=31536000, immutable` on `/assets/*` and `/fonts/*`.
