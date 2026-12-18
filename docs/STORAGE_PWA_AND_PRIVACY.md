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
  - `artwork_thumbnails` (key `artworkId`): `{ artworkId, thumbnailBytes: ArrayBuffer }` isolated from stroke metadata writes (async JPEG Q0.78 / PNG, skipped by `countActiveArtworks()` for top-bar badges and read only by `GalleryView` with `content-visibility: auto`, releasing `allArtworks` on modal close).
  - `artwork_commands` (key `['artworkId', 'seq']`, index `by_artwork`): quantized zig-zag varint delta commands (`point-codec.ts`, `< 1 KB` per 180-point touch stroke) for lazy Movie Replay.
  - `coloring_cache` (key `pageKey`): compiled coloring assets (`alphaRleBytes`, `regionIsU16`, `regionIdsRleBytes`, `regions`, `lastUsedAt`), bounded to `COLORING_CACHE_MAX_ENTRIES = 24` via `store.count() <= 24` fast-path and cursor-only LRU pruning in `putCompiledColoringPage`. Procedural `proc:v1:...` Surprise pages (~50 B recipe IDs) stay in RAM during re-rolls and flush to `coloring_cache` lazily on first mark.
  - `stickers` & `patterns` (key `id`, index `createdAt`): immutable assets (`PBR2`-compressed for custom stickers, custom patterns, cutouts, and converted custom coloring outlines, with legacy raw RGBA decode compatibility; `trayVisible` soft-delete flag; sticker tray thumbs downsampled to `<= 128×128`).
  - `preferences`: keyed store mirrored to `localStorage['paperbeam.prefs.v1']` (250ms debounced writes + `pagehide` flush; `Object.hasOwn` sanitization).
- **Abort-Safe Transactions (`runIdbTx`), 1-Slot `WarmNotebookCache` & Serialized Persistence (`persistTail`):** Every IDB transaction routes through `runIdbTx` (`db-tile-ops.ts`), wiring `tx.onabort`/`tx.onerror`, pre-encoding commands before opening transactions, calling `tx.abort()` on setup throws, and resetting dead handles on `InvalidStateError`. `ArtworkSessionManager` holds a single `<= 6 MB` compressed RAM cache for instant sheet switching, snapshots Undo/Redo tiles & metadata synchronously (clearing coalesced `pendingUndoQueue` entries on intervening commands/meta updates), and serializes all deltas on `persistTail`, unioning `referencedAssetIds` and resetting `initial*` metadata when starting from `commandCursor === 0`. `flushPendingPersistence()` drains pending writes before snapshots, Replay, sheet switches, `+ New`, Gallery, or backups; concurrent sheet switches pass `isCancelled` guards into tile-bundle and replay restores.
- **Ref-Counted Immutable Assets:** Editing a custom sticker/pattern allocates a new `assetId`. Tray deletion sets `trayVisible = false` so existing sheets and Replays remain intact. Built-in `stk-`/`pat-` IDs are filtered from `referencedAssetIds`; custom pattern assets hydrate lazily into `CanvasStack.customPatternAssets` (re-hydrating seamlessly across `PATTERN_TILE_CACHE_CAP = 16` evictions), and orphan `trayVisible: false` cleanup runs unconditionally on boot/quota guard while shielding live `history` and `tileUndo` refs.
- **iOS 7-Day ITP Mitigation & Quota Guard:** Non-standalone iOS Safari (`isNonStandaloneIos()`) shows a Parent Settings guide + one-time Gallery nudge after the 3rd artwork recommending **Add to Home Screen** (exempt from 7-day IDB eviction) and JSON backup. `enforceStorageQuotaGuard()` requests `navigator.storage?.persist?.()` silently and purges soft-deleted sheets past the `60s` Undo window when usage exceeds `80%`.

---

## 3. Export, JSON Backup, Offline SW & Cloudflare (`PWA-UPDATE-01`)

- **PNG & Print (`export-media.ts`):** Flattens L0–L3 offscreen (`toBlob('image/png')`) -> `navigator.share({ files })` on mobile (distinguishing `AbortError` as `'cancelled'`) or `<a download>` with 60s deferred `URL.revokeObjectURL` for Safari compatibility; `printCurrentArtworkSheet()` composites a clean 1× unzoomed light-mat print image removed on `afterprint`.
- **Atomic Backup (`backup-codec.ts`):** Versioned `.paperbeam-backup.json` embedding scene metadata (`lineArtVisible`, `activeLayerIndex`, `commandCursor`, `replayVersion`, `coloringLayout`, `layers`, `stickers`, `initial*`) and custom assets (incl. `trayVisible: false`) + CRC32 checksum; strictly validates command schemas, dimensions (`1..4096`), and RGBA/PBR2 asset payloads before pre-encoded atomic IDB replacement. Exporting flushes pending persistence first and skips phantom writes on untouched blank sheets. Artworks with missing/legacy `replayVersion < CURRENT_REPLAY_VERSION` (`2`) remain editable/exportable while disabling stale Replay controls until cleared.
- **Service Worker & Auto-Update (`public/sw.js`, `public/early-install.js`, `src/ui/pwa-update-lifecycle.ts`):**
  - `vite.config.ts` `pwaAutoVersionPlugin()` stamps SHA-256 `CACHE_VERSION`, hashed `/assets/*` & media files into `dist/sw.js` and `dist/version.json`, and substitutes `VITE_SITE_URL` across `dist/index.html`, `dist/sitemap.xml`, and `dist/robots.txt`.
  - `public/sw.js` applies `stripRedirectFlag()` (Chromium WebAPK fix), verifies `/assets/*` install responses with MIME/hash-skew guards (`isValidResponseForPath()`, `{ cache: 'reload' }`), deletes partial `SHELL_CACHE` on install failure, triggers immediate `skipWaiting()` only for non-empty poisoned caches (`hasPoisonedPreviousShellCache()`), and leaves `/version.json`, `/sitemap.xml`, and `/robots.txt` network-only.
  - `public/early-install.js` provides a 30s-cooldown boot watchdog (`sessionStorage['paperbeam.pwa.bootRecoveryAt']`) that clears `paperbeam-*` caches (never IDB/`localStorage`) and reloads once if hashed JS fails to boot while online.
  - Registers `/sw.js` (`{ updateViaCache: 'none' }`) on load (retrying registration automatically when online if initial boot registration failed). Cold-boot `hasUserInteracted` never reloads mid-stroke or after interaction; active tabs poll `registration.update()` on `visibilitychange`, `online`, and 30m timers, flushing IDB with a 1500ms timeout guard and re-verifying interaction/modal/stroke state before idle-resume updates (`>= 5m` hidden or `15s` pre-interaction wake window). Parent Settings provides `#btn-parent-pwa-update`.
- **Zero-Clutter Install Coordinator (`pwa-install-controller.ts`):** Captures `beforeinstallprompt`, detects iOS/iPadOS Safari vs Chrome/Edge vs standalone (`display-mode: standalone`, `navigator.standalone`, `android-app://`), surfaces `#btn-desk-install` only when actionable, and opens `#install-help-dialog` on iOS or Parent `#parent-install-card`.
- **Cloudflare Static Assets:** `wrangler.jsonc` sets `"name": "paper-beam"`, `assets.directory = "./dist"`, `"not_found_handling": "none"`, and zero account/zone IDs. `public/_headers` disables caching on `/`, `/index.html`, `/sw.js`, `/early-install.js`, `/manifest.webmanifest`, `/version.json`, and sets `immutable` 1-year caching on `/assets/*` and `/fonts/*`.
