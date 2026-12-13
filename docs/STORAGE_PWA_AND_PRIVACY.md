# Storage, Offline PWA, Privacy & Static Deployment

Deep-dive specification for `src/storage/*`, `public/*`, `vite*.config.ts`, and `wrangler.jsonc`.

---

## 1. Strict Privacy & CSP (`COPPA-ZERO-NET-01`)

- **Zero External Network Activity:** No analytics, crash reporters, cookies, or font/script CDNs. All `.woff2` fonts, SVGs, templates, stickers, and patterns are self-hosted and bundled/precached locally.
- **Security Headers (`public/_headers` & `index.html`):**
  - `Content-Security-Policy`: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; worker-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'`
  - `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()`.

---

## 2. IndexedDB (`DrawingStudioDB`) & WebKit Durability (`SAVE-COMPAT-01`)

- **ArrayBuffer-Only Rule:** Never store `Blob` in IDB (Safari WebKit throws intermittent `TransactionInactiveError` across background resumes). Convert every buffer to `ArrayBuffer` / `Uint8Array` before opening IDB transactions.
- **Object Stores (`IDB_VERSION = 3`):**
  - `artworks` (key `id`, index `updatedAt`): `~200 B` metadata (`{ id, title?, createdAt, updatedAt, width, height, layerCount, paperId, coloringSheetId?, coloringLayout?, deletedAt?, referencedAssetIds, thumbnailBytes: emptyBuf, compositeBytes: emptyBuf }`).
  - `artwork_tiles` (key `['artworkId', 'layer', 'tx', 'ty']`, index `by_artwork`): sparse `256×256` RGBA tiles encoded with `PBR2` or `deflate-raw` (`tile-codec.ts`) for O(1) boot & sheet switching.
  - `artwork_thumbnails` (key `artworkId`): `{ artworkId, thumbnailBytes: ArrayBuffer }` isolated from stroke metadata writes (async JPEG Q0.78 / PNG, read by `GalleryView` with `content-visibility: auto`).
  - `artwork_commands` (key `['artworkId', 'seq']`, index `by_artwork`): quantized zig-zag varint delta commands (`point-codec.ts`, `< 1 KB` per 180-point touch stroke) for lazy Movie Replay.
  - `coloring_cache` (key `pageKey`): compiled coloring assets (`alphaRleBytes`, `regionIsU16`, `regionIdsRleBytes`, `regions`, `lastUsedAt`), bounded to `COLORING_CACHE_MAX_ENTRIES = 24` via LRU pruning in `putCompiledColoringPage`. Procedural `proc:v1:...` Surprise pages (~50 B recipe IDs) stay in RAM during re-rolls and flush to `coloring_cache` lazily on first mark.
  - `stickers` & `patterns` (key `id`, index `createdAt`): immutable assets (`PBR2`-compressed for cutouts & converted custom coloring assets; `trayVisible` soft-delete flag).
  - `preferences`: keyed store mirrored to `localStorage['paperbeam.prefs.v1']` (250ms debounced writes + `pagehide` flush).
- **1-Slot `WarmNotebookCache` & Serialized Persistence (`persistTail`):** `ArtworkSessionManager` holds a single `<= 6 MB` compressed RAM cache for instant sheet switching. Every command + dirty `256×256` tile delta appends onto a serialized `persistTail` queue on `pointerup` so rapid tool switches (`crayon → marker → eraser`) or asset saves never interleave, unioning `referencedAssetIds` and retaining `initialColoringSheetId`. `flushPendingPersistence()` drains pending writes on `visibilitychange`/`pagehide`, Replay, sheet switch, `+ New`, or Gallery opens.
- **Ref-Counted Immutable Assets:** Editing a custom sticker/pattern allocates a new `assetId`. Tray deletion sets `trayVisible = false` so existing sheets and Replays remain intact. Built-in `stk-`/`pat-` IDs are filtered from `referencedAssetIds`; custom assets hydrate lazily and orphan cleanup runs on boot + gallery delete.
- **iOS 7-Day ITP Mitigation & Quota Guard:** Non-standalone iOS Safari (`isNonStandaloneIos()`) shows a Parent Settings guide + one-time Gallery nudge after the 3rd artwork recommending **Add to Home Screen** (exempt from 7-day IDB eviction) and JSON backup. `enforceStorageQuotaGuard()` requests `navigator.storage?.persist?.()` silently and purges soft-deleted sheets past the `60s` Undo window when usage exceeds `80%`.

---

## 3. Export, JSON Backup, Offline SW & Cloudflare (`PWA-UPDATE-01`)

- **PNG & Print (`export-media.ts`):** Flattens L0–L3 offscreen (`toBlob('image/png')`) -> `navigator.share({ files })` on mobile or `<a download>` on desktop; clean `@media print` CSS for printing.
- **Atomic Backup (`backup-codec.ts`):** Versioned `.paperbeam-backup.json` embedding scene metadata (`lineArtVisible`, `activeLayerIndex`, `commandCursor`, `replayVersion`, `coloringLayout`, `layers`, `stickers`, `initial*`) and custom assets (incl. `trayVisible: false`) + CRC32 checksum; validates structure/size before atomic IDB replacement. Artworks with missing/legacy `replayVersion < CURRENT_REPLAY_VERSION` (`2`) remain editable/exportable while disabling stale Replay controls until cleared.
- **Service Worker & Auto-Update (`public/sw.js`, `public/early-install.js`, `src/ui/pwa-update-lifecycle.ts`):**
  - `vite.config.ts` `pwaAutoVersionPlugin()` stamps SHA-256 `CACHE_VERSION`, hashed `/assets/*` & media files into `dist/sw.js` and `dist/version.json`, and substitutes `VITE_SITE_URL` across `dist/index.html`, `dist/sitemap.xml`, and `dist/robots.txt`.
  - `public/sw.js` applies `stripRedirectFlag()` (Chromium WebAPK fix), verifies `/assets/*` install responses with MIME/hash-skew guards (`isValidResponseForPath()`, `{ cache: 'reload' }`), triggers immediate `skipWaiting()` if stale HTML/assets poison an old cache (`hasPoisonedPreviousShellCache()`), and leaves `/version.json`, `/sitemap.xml`, and `/robots.txt` network-only.
  - `public/early-install.js` provides a 30s-cooldown boot watchdog (`sessionStorage['paperbeam.pwa.bootRecoveryAt']`) that clears `paperbeam-*` caches (never IDB/`localStorage`) and reloads once if hashed JS fails to boot while online.
  - Registers `/sw.js` (`{ updateViaCache: 'none' }`) on load. Cold-boot `hasUserInteracted` never reloads mid-stroke or after interaction; active tabs poll `registration.update()` on `visibilitychange`, `online`, and 30m timers, flushing IDB before idle-resume updates (`>= 5m` hidden or `15s` pre-interaction wake window, modal/stroke-guarded). Parent Settings provides `#btn-parent-pwa-update`.
- **Zero-Clutter Install Coordinator (`pwa-install-controller.ts`):** Captures `beforeinstallprompt`, detects iOS/iPadOS Safari vs Chrome/Edge vs standalone (`display-mode: standalone`, `navigator.standalone`, `android-app://`), surfaces `#btn-desk-install` only when actionable, and opens `#install-help-dialog` on iOS or Parent `#parent-install-card`.
- **Cloudflare Static Assets:** `wrangler.jsonc` sets `"name": "paper-beam"`, `assets.directory = "./dist"`, `"not_found_handling": "none"`, and zero account/zone IDs. `public/_headers` disables caching on `/`, `/index.html`, `/sw.js`, `/manifest.webmanifest`, `/version.json`, and sets `immutable` 1-year caching on `/assets/*` and `/fonts/*`.
