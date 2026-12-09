# AGENTS.md — Agentic Engineering Guide for Paperbeam

Authoritative engineering entrypoint for autonomous coding agents and contributors working on **Paperbeam** (`paperbeam`), an offline-first, 100% private tactile creative studio PWA for children ages **5.5 to 9** across **modern iOS/iPadOS and Android phones & tablets** (plus desktop). Deep-dive domain specifications live in **on-demand reference docs** (`docs/*.md`, Section 2); keep this file `<= 23,500 bytes` (`RULE-BUDGET-01`).

---

## 1. Core Product, Child-UX & Engineering Invariants (NON-NEGOTIABLE)

1. **100% Private, Zero-Analytics, Offline-First (`COPPA-ZERO-NET-01`, `PWA-UPDATE-01`)**:
   - **NEVER** add analytics SDKs, telemetry beacons, cookies, ad networks, or external font/script CDNs. All fonts (`/fonts/*.woff2`), SVGs, and assets are strictly self-hosted.
   - Enforce strict CSP in `public/_headers` & `index.html`: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; worker-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'` (plus `frame-ancestors 'self'` in headers). Use `element.style.setProperty(...)` for dynamic CSS vars; avoid inline `style=""` attributes.
   - `public/sw.js` caches the atomic shell with SHA-256 versioning from `vite.config.ts`, uses `stripRedirectFlag()` (Android WebAPK fix), leaves `/version.json` network-only, and **never** reloads mid-stroke or after `hasUserInteracted` latches on cold boot.
2. **Age-Scaling 3 Studio Tiers (`TIER-ISOLATION-01`) & Slim Desk Bar (`CHILD-ERGONOMICS-01`, `IA-MODE-PURITY-01`)**:
   - **Play (5–6)**: 8 primary tools (Crayon, Marker, Watercolor, Rainbow/Glitter 2-pip, Chalk, dense-core Spray, Magic Bucket, Soft Eraser; new sheets auto-revert Eraser/non-marking tools via `resolveFreshSheetTool`), 3 size pebbles, 18 crayons (`Brights` & `Softs` dot tabs) + Paper White (always visible!) + Rainbow Swirl, unified `+ New` Sheet Chooser (`Blank`, `Magic`, 36 `Coloring Pages` + corner `#btn-surprise-reroll`) with `No Spill: ON` by default, Live Mirror (`Mirror X`, `4-Way`, `6-Way`), Interactive Shapes (`9` play shapes with `Magic Trail` default + `Stamp`, `Fill | Outline`, & floating `#shape-active-pill`), Paper Cutout Studio (`2/4/6-fold`, zoomed Punch-only `4-Fold`, crease snap, corner phone PiP -> movable L3 cutout), 72 Theme Stickers (`Plain | Glitter | Holo` borders + corner Trash), Gallery + Replay.
   - **Create (6–7)**: Unlocks Eyedropper, Pattern Brush + Maker (`Grid`, `Brick`, `Kaleidoscope`), Make Own Stickers (`#sticker-mode-switch`), Snip Cutout Scissors + `S`/`L` punch toggle, `12` Shapes + `6` Scene Stamps (`Stamp`/`Grow`/`Trail`), Live Symmetry (`Mirror Y`, `8-Way`), `8-fold` + `4-panel` Accordion, 4 size pebbles + Soft/Bold opacity, 3 Recent colors, 2 Layers, Pinch-Zoom/Pan.
   - **Studio (8–9)**: Unlocks Fine Liner Ink, Smudge/Blend (`r <= 48px`), continuous Size/Opacity sliders, Hue Ring + S/B Square + 6 Saved Swatches, 3 Reorderable Paint Layers, `12-way` Kaleidoscope / Pinwheel / Spiral symmetry, `6-panel` Accordion + Glitter/Foil cutout paper (`solid|glitter|foil`) + `Box` shapes + `12` Stamps + `Half-Drop` patterns, `"Outline Page"`.
   - Switching tiers is **100% non-destructive** (`INTERACT-13`); downgrading to Play auto-binds `activeLayerId` to top visible layer. Tier Switcher (`0.8s` hold / modal) is lockable in Parent Gate (`2000ms` continuous press).
   - Child-facing UI uses **Slim Desk Bar**: unified **Peek Sketchbook Ribbon (`#sheets-nav-pill` `[Sheets ▾ | + New]` -> `#sheets-ribbon-popover` `Now`/`Last` recent sheets & Gallery; `+ New` -> New Sheet Chooser w/ `Blank`, `?` Surprise & 36 templates)** + docked `[Undo | Redo]` + `[Desk]` utilities menu (`0` mode-tab bloat; Stickers & Cutout live in 1-tap add-on drawers/Craft menu). Tablets (`>= 700px` & `>= 451px` height) show the balanced 2-column Tool Rail + Paint Dish (`>= 56×56px`, `>= 12px` gap); Phones (`<= 699px` or `<= 450px` landscape) use a 1-row 5-button Slim Dock (`Color`, `Brush ▾`, `Eraser`, `Stickers`, `Craft`) + outside-canvas contextual HUD (portrait top `#folio-header` / landscape `52px` trailing strip; `MOBILE-CHROME-BUDGET-01`: `canvasTop - safeTop <= 72px` clean / `<= 116px` active HUD, `0px` canvas occlusion), `>= 44×44px` (`>= 6px` gap), `BEZEL-GUARD-01`: `>= 10px` (`8px` min on `320px` SE) safe inset, concentric `22px`/`26px` zero-flicker Pan Rails (`resolvePanRailLayout`), and Tap-or-Hold opaque L3 selection. See [`docs/INTERACTION_PHILOSOPHY.md`](docs/INTERACTION_PHILOSOPHY.md) for `INTERACT-01`–`INTERACT-14` (Free-Sweep Eraser, L3 Movable Cutouts, Sticker Handle Transform).
3. **Canvas Memory Budget, Anti-Flicker & Determinism (`CANVAS-MEM-01`, `FLICKER-ZERO-01`, `REPLAY-DET-01`)**:
   - Canonical logical space: `1600×1200` landscape, `1200×1600` portrait phone default, `1200×1200` square; Curated (`portrait-layouts.ts`) & Procedural Coloring SVGs provide native `1600×1200` landscape (`svgBody`) AND `1200×1600` portrait (`portraitSvgBody`) layouts matching device orientation (`selectColoringSvgForDimensions`), expanding non-destructively with paintable whitespace (`computeExpandedArtboardForViewport`, `<= 2.4 MP`) on mid-drawing rotation.
   - Display canvas uses `{ alpha: false, desynchronized: false }` with cached `WeakMap` paper `CanvasPattern`s, `'source-over'` wet compositing with single-alpha `getWetCommitAlpha`, zero live alpha-mismatch tails, and `l1-preview-scratch` for Eraser Stay-Inside-Lines / zoomed wet strokes (`maxDelta=0` live vs committed RGB).
   - `CanvasSurfaceRegistry` enforces `<= 96 MB` peak backing store (incl. 2× display double-buffering), tears down surfaces (`width = 0; height = 0`, `ImageBitmap.close()`), and uses `WetTilePool` (sparse `128×128` tiles, cap `192` = `12.58 MB`, `96`-tile symmetry warm reserve) + per-arm CoW `TileUndoManager` (`25`/`40` depth, `24 MB` cap, `1–4ms` undo, multi-rect symmetry dirty compositing & rAF-coalesced strokes) for isolated multi-finger wet strokes and rollbacks.
   - Pre-quantize pointer coords (`0.25px`) before live rendering; lazy dab-by-dab Movie Replay (`REPLAY_MAX_OPS = 600`, `18s` pacing, `0×0` deferred canvas) logs discrete `StudioCommand`s (`mulberry32`) + `{ willReadFrequently }` checkpoints (cap 6), decoupled from O(1) boot/mode switches.
   - Store **`ArrayBuffer`/`Uint8Array` (never `Blob`)** in `DrawingStudioDB` v3 (`artwork_tiles` sparse `256×256` `PBR2`/`deflate-raw`, `coloring_cache` bounded by `COLORING_CACHE_MAX_ENTRIES = 24` LRU + lazy flush on first procedural mark, `WarmNotebookCache <= 6 MB`, async JPEG Q0.78 thumbnails); persist delta tiles eagerly on `pointerup`. Procedural `?` Surprise IDs use append-only `proc:v1:...` recipe DNA (~50 B). Custom assets are **immutable & ref-counted**.
4. **Autonomous Self-Auditing & Live Visual Verification (`SELF-AUDIT-01`, `LIVE-VISUAL-VERIFY-01`, `ARTWORK-AUDIT-01`)**:
   - **NEVER** declare a feature, fix, or milestone complete without running autonomous live-browser verification (`npm run audit:self`) AND visually inspecting generated `<= 1.4 MB` filmstrips/contact sheets across BOTH tablets and phones plus `--high-contrast`.
   - Every new feature, brush, mode, modal, or gesture MUST add/update its real-gesture CDP interaction flow in `scripts/ux-interaction-audit.ts` (pixel diffs, latency `< 16ms`, Android 0ms post-stroke taps, Active-Stroke Toolbar Lock, audio/haptics spies, `0` external requests).
   - **Artwork Audit (`ARTWORK-AUDIT-01`)**: Run `npm run audit:artwork` (`scripts/artwork-audit.ts`, port `4182`; auto-run in `self-audit --mode milestone|full`) after vector/UI/craft changes. Verifies both landscape (`1600×1200`) and portrait (`1200×1600`) compositions across all 36 Curated + 40 Procedural Surprise coloring pages (`<= 0.5%` edge clip, `>= 4` fillable regions, healthy ink fraction, white-fill occlusion keying), plus 24 Scene Stamps, UI `<symbol>` icons, 6 Fold-Cut modes, 72 Stickers, and 12 Patterns, emitting `<= 1.4 MB` JPEG contact sheets (incl. `artwork-coloring-portrait-1/2.jpg`, `artwork-procedural.jpg`, and `artwork-procedural-portrait.jpg`) for visual inspection.
5. **Local Process, Port, Git & Public-Repo Portability (`SANDBOX-SOP-01`, `GIT-COMMIT-SOP-01`, `REPO-PORTABILITY-01`)**:
   - Invoke `./node_modules/.bin/*` directly (`vite`, `tsx`, `playwright`, `biome`). Never leak Vite/Chrome processes.
   - Ports: `4173` dev/preview · `4178` Playwright E2E & Visual Goldens (never concurrent) · `4179` `visual-harness.ts` · `4180` `ui-probe.ts` · `4181` `ux-interaction-audit.ts` · `4182` `artwork-audit.ts` · `8443` `vite.lan.config.ts`.
   - **Offline / sandboxed checks**: `npm run verify:fast` (`lint` + `test:unit` + `build`), `./node_modules/.bin/tsc --noEmit`, read-only `git`.
   - **Loopback browser & mutating git commands** (run standalone without `&&`, `;`, `$()`, or leading `VAR=val` — pass `--out-dir`): `./node_modules/.bin/tsx scripts/self-audit.ts ...`, `ui-probe.ts`, `ux-interaction-audit.ts`, `artwork-audit.ts`, `visual-harness.ts`, `playwright test`, `generate-icons.ts`, and `git add -A` / `git commit -m "..."`. **NEVER run `git push` unless explicitly instructed.**
   - Every tracked file (except `package-lock.json`) `<= 800 lines` and `<= 45,000 bytes` (`ARCH-ERGONOMICS-01`), zero `biome-ignore` in `src/`, zero postfix `!`, single bundle `<= 1,000 kB` (`BUNDLE-BUDGET-01`).
   - **Public-Repo Privacy & Forkability (`REPO-PORTABILITY-01`)**: Zero OS home paths, personal emails, personal domains (use `.env.example` / `VITE_SITE_URL` + `.env.local`), LAN IPs, `.certs/`, secrets, Cloudflare IDs, or host-specific harness strings in tracked files. Note: `rg` may be unavailable in restricted shells — prefer `grep -rn`.

---

## 2. On-Demand Deep-Dive Reference Docs (Read Before Editing a Domain!)

| Reference File | Load Before Editing... | Key Specs Inside |
| :--- | :--- | :--- |
| **[`docs/ARCHITECTURE_AND_RULES.md`](docs/ARCHITECTURE_AND_RULES.md)** | Any architecture, constant, or guardrail | Master invariant ID index, constants table, file/bundle budgets, CSP rules |
| **[`docs/CANVAS_AND_CREATIVE_ENGINE.md`](docs/CANVAS_AND_CREATIVE_ENGINE.md)** | `src/core/*`, `src/render/*`, `src/input/*`, `src/content/*` | Layer stack, `WetTilePool`, brushes, O(1) region-ID map, Stay-Inside-Lines, Fold-Cut, Die-Cut EDF, Pattern wrap, RLE Replay, multi-touch |
| **[`docs/CHILD_UX_AND_STUDIO_TIERS.md`](docs/CHILD_UX_AND_STUDIO_TIERS.md)** | `src/ui/*`, `src/styles/*`, `src/audio/*` | Slim Desk Bar tokens, 3 Studio Tiers, 15-viewport responsive rules, safety, A11y, Web Audio/Haptics |
| **[`docs/INTERACTION_PHILOSOPHY.md`](docs/INTERACTION_PHILOSOPHY.md)** | Cross-feature tools, IA, Eraser, Stickers, Cutouts | `IA-MODE-PURITY-01`, `MOBILE-CHROME-BUDGET-01`, `INTERACT-01..14`, and Cross-Feature Interaction Matrix |
| **[`docs/STORAGE_PWA_AND_PRIVACY.md`](docs/STORAGE_PWA_AND_PRIVACY.md)** | `src/storage/*`, `public/*`, `vite*.config.ts`, `wrangler.jsonc` | `DrawingStudioDB` ArrayBuffer schema, ref-counted assets, iOS ITP defense, JSON backup, PNG/Print export, SW lifecycle, Cloudflare |
| **[`docs/AGENT_VERIFICATION_PLAYBOOK.md`](docs/AGENT_VERIFICATION_PLAYBOOK.md)** | `scripts/*`, `tests/*`, or running audits | 5-layer verification stack, 15-viewport × 10-state probe, 17 UX flows, `self-audit` CLI, `:8443` LAN QA, repo gotchas & lessons |

---

## 3. Directory & Module Map (`src/*`, `scripts/*`, `tests/*`)

| Path | Responsibility |
| :--- | :--- |
| `index.html`, `src/main.ts` | SPA shell, strict CSP, preloaded `.woff2` fonts, `StudioApp` bootstrap |
| `src/core/` | Pure headless TS (zero DOM/Canvas): `constants`, `types`, `prng`, `spline`, `brush-math`, `rle-codec`, `point-codec`, `command-log`, `color-palettes`, `flood-fill`, `region-mask`, `shapes`, `shape-trail-math`, `fold-math`, `die-cut`, `pattern-math`, `viewport-canvas-math` |
| `src/content/` | Procedural SVG coloring themes (12 files, 36 pages), `procedural-coloring/*` (4 themed Magic Surprise builders + `proc:v1` recipes), `coloring-registry`, `scene-stamps` (24), `starter-stickers` (72), `starter-patterns` (12), `ui-icons`, `ui-tool-icons` |
| `src/render/` | `canvas-surface-registry`, `wet-tile-pool`, `paper-textures`, `brush-renderer`, `watercolor-compositor`, `canvas-stack`, `stack-dirty-rect`, `replay-player`, `replay-stroke-animator`, `fold-renderer`, `sticker-layer`, `pattern-renderer`, `coloring-converter` |
| `src/input/` | `touch-state-machine` (pure testable), `pointer-controller` (Android 0ms tap & Safari edge defense), `viewport-guard` |
| `src/storage/` | `studio-db` (`DrawingStudioDB`), `db-command-codec`, `prefs-store`, `backup-codec`, `export-media` |
| `src/audio/` | `sound-engine` (`-6 dBFS` limiter, 2 foley + 6 chime voices), `brush-foley`, `haptics` |
| `src/ui/` & `src/styles/` | Zero-framework UI views (`studio-app`, `artwork-session`, `notebook-controller`, `studio-viewport-sync`, `pan-rail-controller`, `desk-toolbar`, `sheets-ribbon-controller`, `surprise-roller-bar`, `layers-popover-view`, `tier-controller`, `coloring-picker`, `fold-studio-ui`, `sticker-maker-ui`, `pattern-maker-ui`, `gallery-view`, `parent-gate-modal`, `pwa-update-lifecycle`, `pwa-install-controller`) + ordered CSS |
| `scripts/` & `tests/` | `agent-harness.ts`, `viewport-matrix.ts`, `ui-probe.ts`, `ux-interaction-audit.ts`, `artwork-audit.ts`, `self-audit.ts`, `visual-harness.ts`, `generate-icons.ts`, Vitest unit suites, Playwright E2E + SwiftShader visual goldens |

---

## 4. Mandatory Verification & Self-Audit Workflow

1. **Preflight (Offline)**: Run `./node_modules/.bin/tsc --noEmit` (`~2s`), then `npm run verify:fast` (`biome check` + `vitest run tests/unit` + `tsc --noEmit && vite build`). Always verify `wc -l` `<= 800` after `biome check --write`.
2. **Autonomous Self-Audit (Loopback Browser, ports `4178`–`4182`)**:
   - Feature loop: `./node_modules/.bin/tsx scripts/self-audit.ts --skip-build --mode quick --out-dir <artifact-dir>`
   - Artwork sheet check: `npm run audit:artwork` (`./node_modules/.bin/tsx scripts/artwork-audit.ts --out-dir <artifact-dir>`)
   - Milestone exit gate (includes `artwork-audit.ts` in `milestone`/`full`): `./node_modules/.bin/tsx scripts/self-audit.ts --skip-build --mode milestone --out-dir <artifact-dir>`
3. **Mandatory Visual Inspection (`LIVE-VISUAL-VERIFY-01`, `ARTWORK-AUDIT-01`, `VISUAL-SUMMARY-01`)**:
   - Visually inspect generated `<= 1.4 MB` contact sheets (`artwork-*.jpg`), action filmstrips, and probe captures across tablets (`ipad-mini-portrait`, `ipad-mini-landscape`, `ipad-landscape`, `ipad-pro-landscape`, `android-tablet`) and phones (`s24-ultra-portrait`, `iphone-13-pro`, `android-phone`, `iphone-se`, `iphone-landscape`) + `--high-contrast`. Include verified visual summaries when reporting changes.
4. **Milestone Sign-Off (`ux-child-ergonomics`, `visual-craft`, `tech-perf-canvas`, `qa-a11y-verification`)**: Reach **`0 P0 / 0 P1 / 0 P2`** and sync `README.md`, `AGENTS.md`, `docs/*.md`, and tests (`DOC-TEST-SYNC-01`).
