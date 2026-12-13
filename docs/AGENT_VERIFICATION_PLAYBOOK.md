# Agent Verification, Self-Audit & Playbook (`SELF-AUDIT-01`)

Operational playbook for PaperBeam's autonomous 5-layer testing, visual inspection, and real-device LAN QA infrastructure.

---

## 1. Golden Verification Sequence & Port Map

Always build fresh `dist/` (`npm run verify:fast`) before running any preview-based browser tool:

| Step | Command | Mode | Port | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **1. Fast Preflight** | `npm run verify:fast` | Offline | None | `biome check` + `vitest run tests/unit` + `tsc --noEmit && vite build` |
| **2. Multi-Viewport Probe** | `./node_modules/.bin/tsx scripts/ui-probe.ts ...` | Loopback Browser | `4180` | 15-viewport × 10-state iOS/Android/Desktop geometry, hitboxes, `BEZEL-GUARD-01`, `MOBILE-CHROME-BUDGET-01` |
| **3. Live UX Interaction Audit** | `./node_modules/.bin/tsx scripts/ux-interaction-audit.ts ...` | Loopback Browser | `4181` | 17 real CDP touch/pen/hold/pinch/keyboard flows (`FLICKER-ZERO-01`, `INTERACT-01..14`, `<= 1.4 MB` filmstrips) |
| **4. Artwork Contact Audit** | `npm run audit:artwork` (`scripts/artwork-audit.ts`) | Loopback Browser | `4182` | `ARTWORK-AUDIT-01`: 36 Curated & 40 Procedural Coloring Pages (both `1600×1200` & `1200×1600`), 24 Stamps, UI `<symbol>`s, 6 Folds, 72 Stickers, 12 Patterns |
| **5. Unified Self-Audit Gate** | `./node_modules/.bin/tsx scripts/self-audit.ts ...` | Loopback Browser | `4178–4182` | Autonomous `--mode quick \| milestone \| full` orchestrator (`milestone`/`full` auto-runs `artwork-audit`) |
| **6. Visual Goldens** | `./node_modules/.bin/playwright test -c playwright.visual.config.ts` | Loopback Browser | `4178` | 23 SwiftShader-pinned deterministic goldens (never concurrent with E2E) |
| **7. Cross-Platform E2E** | `./node_modules/.bin/playwright test` | Loopback Browser | `4178` | 7 deep Chromium specs (`studio-core`, `responsive-cross-platform`, `offline-and-backup`, `procedural-coloring`, `replay-parity`, `sizing-rotation-zoom`, `state-sync-persistence`) + `webkit-smoke` |
| **8. Real Safari 27+ WebDriver** | `npm run audit:safari` (`scripts/safari-audit.ts`) | Loopback + macOS Safari | `4183` / `4444` | Drives `/System/Cryptexes/App/usr/bin/safaridriver`: mouse + iOS `52–68px` finger contacts across all Play brushes, palm rejection, `lostpointercapture`, Undo/Redo, Coloring, IDB reload & compact-tablet layout |
| **9. Visual Gallery** | `./node_modules/.bin/tsx scripts/visual-harness.ts` | Loopback Browser | `4179` | 23-shot multi-theme/tier/viewport golden gallery (`visual-goldens-*.jpg`, `<= 1.4 MB`) |
| **10. LAN HTTPS Device QA** | `./node_modules/.bin/vite --config vite.lan.config.ts` | Daemon / LAN | `8443` | Real iPad, iPhone, Android tablet & phone over Wi-Fi (`LAN-SW-BYPASS-01`) |

---

## 2. Command Hygiene Rules (`SANDBOX-SOP-01`)

1. Invoke `./node_modules/.bin/*` directly (`vite`, `tsx`, `playwright`, `biome`) — never `npx`, `env`, `timeout`, or `&`.
2. Pass output folders via `--out-dir <path>`, never `VAR=val` env prefixes.
3. Run standalone commands without `&&`, `;`, or `$()` when targeting restricted sandboxes (`npm run verify:fast` first, then standalone `--skip-build` self-audit commands).
4. Mutating `git` (`git add -A`, `git commit -m "..."`) runs standalone; **never run `git push` unless explicitly instructed.**

---

## 3. 15-Viewport Cross-Platform Matrix (`VIEWPORT-MATRIX-01`, `scripts/lib/viewport-matrix.ts`)

| Preset | Dimensions | DPR | Safe-Area Sim | Target Class |
| :--- | :--- | :--- | :--- | :--- |
| `iphone-se` | `320×568` | 2 | `0` | Ultra-compact iOS phone worst-case |
| `android-phone` | `360×800` | 3 | `24px` T / `24px` B | Modern Android phone portrait |
| `iphone-13-pro` | `390×844` | 3 | `47px` T / `34px` B | iPhone 13/14 Pro portrait |
| `iphone-13-pro-safari` | `390×715` | 3 | `0` | iPhone 13/14 Pro Safari usable web height |
| `s24-ultra-portrait` | `412×915` | 3 | `28px` T / `24px` B | Galaxy S24 Ultra portrait |
| `s24-ultra-chrome` | `412×783` | 3 | `0` | S24 Ultra Chrome w/ omnibox & nav bar |
| `iphone-landscape` | `844×390` | 2 | `47px` L/R / `21px` B | iPhone landscape Dynamic Island |
| `s24-ultra-landscape` | `915×412` | 3 | `28px` L/R / `24px` B | Galaxy S24 Ultra landscape |
| `ipad-mini-portrait` | `744×1133` | 2 | `24px` T / `20px` B | iPad mini portrait (`>= 700px` tablet) |
| `ipad-mini-landscape` | `1133×744` | 2 | `24px` T / `20px` B | iPad mini landscape compact height |
| `ipad-landscape` | `1024×768` | 2 | `24px` T / `20px` B | Primary iPad landscape |
| `ipad-pro-portrait` | `1024×1366` | 2 | `24px` T / `20px` B | iPad Pro 12.9" portrait |
| `ipad-pro-landscape` | `1366×1024` | 2 | `24px` T / `20px` B | iPad Pro 12.9" landscape |
| `android-tablet` | `1280×800` | 2 | `24px` T / `24px` B | Primary Android tablet |
| `desktop` | `1280×800` | 2 | `0` | Desktop Chrome / Safari |

- `scripts/ui-probe.ts --viewports matrix --all-states` verifies all 15 viewports across 10+ live states (`1` Play default, `2` Undo/Redo, `3` Coloring Stay-Inside, `3b` Procedural Magic Floating Re-Roll CTA, `4a–4d2` Color Tray / Brush Popover / Desk Menu Popup / Unified `My Art` Sheets Browser + `Drawings`/`Coloring` filters, `5` Craft Popover / Confirm Clear, `6` Tier Switcher, `7` Create + Softs, `8` Studio + Mix / Craft / Layers / Symmetry / Shapes, `9` all modals w/ Unified Sheets Browser & Live Sticker Drawer, `10` Left-Handed + High-Contrast + `emulateMedia({ reducedMotion: 'reduce' })` + Color-Shape Helpers, `11` Light/Dark/Desk Menu) plus `TOPBAR-STABILITY-01`, `CANVAS-AREA-01`, `MOBILE-CHROME-BUDGET-01`, `PANEL-OVERFLOW-01`, `CLIP-GUARD-01` (child-rect & `100dvh` rotation clipping checks in `scripts/lib/panel-radius-audit.ts`), and `SCROLL-THEME-01`.
- `FLICKER-ZERO-01` (inside `scripts/ux-flows/core-flows.ts`): samples Marker live-stroke vs post-`pointerup` committed RGB on both `warm_ivory` and `starry_midnight` (`maxDelta === 0`).

---

## 4. Self-Audit Usage & `<= 1.4 MB` Visual Verification (`LIVE-VISUAL-VERIFY-01`)

```sh
# Quick dev loop (~25s): ui-probe quick + touched UX flows
./node_modules/.bin/tsx scripts/self-audit.ts --skip-build --mode quick --out-dir <artifact-dir>

# Milestone gate: matrix probe (15 viewports × 10 states) + UX flows + artwork-audit (ARTWORK-AUDIT-01)
./node_modules/.bin/tsx scripts/self-audit.ts --skip-build --mode milestone --out-dir <artifact-dir>

# Standalone artwork contact-sheet audit (port 4182; also auto-run in milestone/full)
./node_modules/.bin/tsx scripts/artwork-audit.ts --out-dir <artifact-dir>
```

- Every UX flow writes a compressed `before → during → after` JPEG filmstrip (`<= 1.4 MB`). Visually inspect every generated preview image before declaring done, and keep any PNG/JPEG previews `<= 1.4 MB` before linking.
- **Artwork Audit (`ARTWORK-AUDIT-01`)**: `npm run audit:artwork` (`scripts/artwork-audit.ts`, port `4182`, batches in `scripts/lib/artwork-audit-batches.ts`) runs automatically in `self-audit --mode milestone` and `--mode full`. It verifies all **36 Curated Coloring Pages + 40 Procedural Surprise Subjects** in both **`1600×1200` landscape AND `1200×1600` portrait** (edge clip `<= 0.5%`, `>= 4` closed fillable regions, healthy ink fraction `0.006..0.25`, white-fill occlusion keying `lum >= 238 -> alpha = 0`), plus all **24 Scene Stamps**, **UI SVG `<symbol>` icons**, **6 Fold-Cut modes**, **72 Starter Stickers**, and **12 Patterns**, emitting `<= 1.4 MB` JPEG contact sheets (`artwork-coloring-1/2.jpg`, `artwork-coloring-portrait-1/2.jpg`, `artwork-procedural.jpg`, `artwork-procedural-portrait.jpg`, `artwork-stamps-and-folds.jpg`, `artwork-ui-icons.jpg`, `artwork-stickers.jpg`, `artwork-patterns.jpg`). Visually inspect every landscape & portrait contact sheet for clipping, double suns/moons, detached ground frames, or age-appropriate quality for ages 5.5–9.
- **Custom `.mts` temporary scripts**: import `scripts/lib/agent-harness.ts` via `pathToFileURL(path.resolve(process.cwd(), 'scripts/lib/agent-harness.ts'))`.

---

## 5. Repo Pitfalls, Hard-Won Lessons & Real-Device `:8443` QA Checklist

- **Core Hygiene & Public-Repo Pitfalls:** Never use postfix `!` (`noNonNullAssertion`); never store `Blob` in IDB; always check `wc -l <= 800` after `biome check --write`; use `grep -rn` (not `rg`); keep `AGENTS.md <= 23,500 bytes`; never hardcode personal domains, personal emails, LAN IPs, `.certs/` artifacts, or host-specific tool identifiers in tracked files (use `.env.example` / `VITE_SITE_URL` + `.env.local`); use `playwright test <spec> --update-snapshots=all` (spec path before flag); never use `touch-action: manipulation` in CSS; note `scripts/ui-probe.ts` does NOT accept `--skip-build` (only `self-audit.ts` does).
- **Zero-FBO-Switch Brushes (`GPU-FBO-01`):** Never use a shared scratch canvas + `destination-in` + `drawImage(scratch)` per dab on hot brushes (causes ~700 FBO switches/stroke and real mobile/SwiftShader lag); stamp bounded pre-tinted world-space pattern tiles (`MAX_TINTED_TOOTH_TILES = 16`), never attach `{ willReadFrequently: true }` to GPU-composited L1 canvases (isolate `getImageData` onto temporary staging canvases), and guard newly added 2D context methods (`typeof ctx.fillRect === 'function'`) in `src/render/*` for Node Vitest mock contexts.
- **Downsampled Anti-Flicker Clipping (`FLICKER-ZERO-01`):** Never downgrade `imageSmoothingQuality` dynamically during live strokes vs committed frames, and always compute integer display dirty bounds first and inverse-project outward (`+4px` logical) for `dirtyLogicalRect` so Skia's bicubic filter never introduces 30–55 RGB seam drift on `scaleX < 1` high-DPR phones.
- **SwiftShader `toHaveScreenshot` Timeouts & Replay Backlog:** Inspect Playwright `trace.zip` `screencast-frame` `timestamp` vs `frameSwapWallTime`; monotonic divergence proves GPU command-queue saturation (not CSS animation hangs). Keep `ReplayPlayer` intermediate frames lightweight (`dirtyLogicalRect` + `fastPreview: true`) and always render one final settled `renderFrame(null, false)` on pause/finish/seek.
- **Async Concurrency Traps (`ArtworkSessionManager` & `Viewport Sync`):** Guard `persistCommand`/`syncReplayCommands` post-write `scheduleSnapshotSave` with `flushingCount === 0 && snapshotEpoch === startEpoch` so background command writes never cancel an explicit `flushSnapshotNow` triggered by Gallery/Replay. Always measure artboards against the invariant `.paper-viewport-grid` (not pan-rail-shrunk `.paper-mat`), guard async sheet loads with `isLoadingSheet()`, and debounce window orientation expansion (`~75ms`) while `zoom <= 1.01` so `#btn-desk-zoom` / Pan Rail toggles never trigger rotation expansion + `setZoom(1)` feedback loops.
- **Browser Test Timing & Flow Rules:** Wait 2 `requestAnimationFrame`s (`waitForLayoutSettle`) after toggling `#folio-header`, `#pan-rail-h`, `#sticker-studio-drawer`, or `#btn-phone-zoom` before measuring `getSheetClientRect()` or `getCanvasPixelHash()`. Test active-sheet Direct Replay BEFORE `convertDrawingToColoringPage()` forks an empty 0-command Coloring sheet.
- **Tactile DOM, Bucket & Region-Lock Traps:** Never rebuild `#crayon-rack` swatch DOM synchronously on active click while `shellGhostClickGuards` / tactile tap events settle — mutate `.active` and `aria-pressed` in place on the active tab so rapid clicks stay responsive. Always clear transient Magic Bucket ripple animations on undo/redo/clear so stale rings never linger, and gate `willLockRegionAt` / Stay-Inside-Lines flood-fill & brush region locking strictly on active Coloring sheets (never trapping freehand Draw canvases).
- **CSS Layout, File-Cap & Geometry Lessons:**
  - `position: absolute` popovers ignore inner `%`-containing constraints (like `min(440px, 100%)`) during `max-content` width calculation, creating huge desktop dead space in Create/Studio tiers unless the outer popover sets an explicit width or flex/grid bounds (`agent-harness.ts` enforces `popover-dead-space <= 100px` and `folio-pill-radius <= 16px`).
  - Keep timed-hold overlay children (`.hold-border-ring`) at `inset: 0` (never negative `inset`) so `element.scrollWidth` matches `clientWidth` and passes narrow-phone `btn-text-clip` audits.
  - Because `src/styles/concentric-radii.css` imports last in `main.css`, mobile radius/padding overrides MUST live inside its own `@media` blocks rather than trusting earlier stylesheets. Watch `index.html <= 45,000 bytes` (inject repeated SVG `<use>` markup dynamically via `desk-tool-grid.ts`) and keep `modals-and-studios.css <= 800 lines` (park overflow craft/studio polish in `craft-studios.css`).
  - Always audit text-only buttons + higher-age tier grids (Shapes, Brush Picker, Symmetry, Pattern Maker, Stickers) via desktop probe contact sheets (`probe-states-desktop-1280x800-*.jpg`).
- **Portrait/Landscape Coloring, Rotation Expansion & Tool Hygiene Lessons:**
  - Audit BOTH `1600×1200` and `1200×1600` coloring batches in `artwork-audit.ts`; keep portrait ground frames as open `fill="none"` curves + closed motifs (never detached bottom boxes), avoid double suns/moons (`clouds_only`, `cosmos_stars`), and align `animals-puppy` portrait `centerY` (`750`) near `0.34 * h` for automated fill-region scans.
  - Note `selectColoringSvgForDimensions` returns `{ svgBody, srcW, srcH, orientation }`, and Magic Surprise theme cards use `data-surprise-theme="animals|fantasy|nature|space"` (there is no `creatures` button attribute).
  - Rotation handling (`syncStudioViewportLayout` + `src/render/rotation-expansion.ts`) distinguishes empty sheets (`!hasUserMarks`, re-orienting `L2` cleanly) from painted sheets (`hasUserMarks`): accidental tilts back restore a compressed `RotationOriginSnapshot` (`0` quality loss, Undo intact), while repeated active-drawing rotations crop outer empty margins via `computeOccupiedContentRect` before calling `computeExpandedArtboardForViewport` (`<= 2.4 MP`, reaching a `scale = 1` fixed point instead of ratcheting smaller) and persist `coloringLayout` across IDB & JSON backups (`tests/unit/idempotency-and-roundtrip.test.ts` guards 20-cycle rotation, sticker remap, camera/pan, tier switch, RLE/backup, and procedural re-roll stability). Fresh sheets also call `resolveFreshSheetTool` so non-marking tools (`eraser`, `eyedropper`, `smudge`) auto-revert cleanly.
- **iOS WebKit Touch, Safari 27.2 & Compact Tablet Pitfalls (`IOS-TOUCH-PALM-01`, `IOS-PWA-EDGE-01`):**
  - Never set `PALM_MAJOR_AXIS_PX` near `48px` (`area 2200`): iOS WebKit sets `PointerEvent.width/height = 2 * UITouch.majorRadius ≈ 44–72 CSS px` for normal fingers, silently dropping every touch stroke if calibrated below `108px` / `9,000 px²`.
  - Real Safari 27.2 reports OS-uptime `event.timeStamp` (`~8e11`) on pointer events while emitting `performance.now()` + `(0, 0)` on `lostpointercapture` — always normalize timestamps into `performance.now()`, guard finite coalesced metadata, never cancel `touch`/`pen` on `lostpointercapture`, and commit `mouse` `lostpointercapture` at `lastClientPos`.
  - Test iPad mini Safari browser chrome heights explicitly (`744x1010` portrait, `1133x630` landscape) via `--viewports` alongside Home-Screen presets (`744x1133`, `1133x744`); `scripts/lib/agent-harness.ts` classifies compact tablets separately (`minHitbox >= 46`, `minGap >= 5`, `0.62`/`0.56` floors) and `safari-audit.ts` tests real WebKit (`safaridriver --enable`).
  - Keep `#ios-top-edge-guard` strictly gated by `@media (display-mode: standalone)` + `@supports (-webkit-touch-callout: none)` in `desk-chrome.css` with high-specificity `body #app-shell` top padding so responsive breakpoints never re-expose top Liquid Glass feathering and Android Chrome is untouched. Note iOS caches standalone PWA metadata (`manifest`, `apple-mobile-web-app-status-bar-style`) at install time until removed & re-added to Home Screen.
  - Scrollable dense popovers like `#shapes-popover` must put `explicit-scroll` + `data-allow-scroll="y"` on an inner child grid (`#shapes-popover-grid`) while keeping `.desk-popover { overflow: hidden }` so narrow `320×568` Studio Studio viewports avoid unintended outer popover scrollbars.
- **Top-Bar CSS Grid, Modifier State, Guide Fade & Tier Controls Lessons:**
  - Never lay out `#top-calm-bar` with `justify-content: space-between` when `.top-group-right` (`#compact-top-context`) dynamically mounts `No Spill` / `Layers`; use 3-column CSS Grid (`grid-template-columns: auto auto minmax(0, 1fr)` + `.top-group-right { justify-self: end }`) so `#btn-undo`, `#btn-redo`, and `#btn-clear-trigger` maintain `dx = 0` (`TOPBAR-STABILITY-01`).
  - Isolate persistent modifier state (`.modifier-active`, `data-symmetry-active`, `.modifier-badge`) from `.popover-open` in `syncDeskPopoverTriggers` so closing `#symmetry-popover` never wipes Mirror's active highlight, and de-highlight rail/dock brush buttons while Shapes is armed.
  - Because `SymmetryGuideFadeController` animates `120ms` fade-in + `160ms` hold + `320ms` fade-out (`~480ms`) on symmetric strokes, erasures, and shapes, pixel-hash equality checks after undo while Symmetry remains ON must `waitForFunction` until `getSymmetryGuideOpacity() < 0.01`.
  - Keep `QUICK_VIEWPORT_KEYS` inclusive of compact tablet + phone orientations (`ipad-mini-portrait`, `ipad-landscape`, `iphone-13-pro`, `iphone-landscape`, `iphone-se`, `desktop`), use `[data-shape-stamp="..."]` (not `data-shape-kind`) in Shapes flow selectors, and verify Create `Light`/`Bold` chips + Studio labeled sliders / `#studio-edge-row` (`Sharp | Soft`) inside `#brush-popover`.
  - Keep `#btn-active-brush` preserving `activeTool` (`Eraser`, `Fill`, etc.) on phones (while compact tablets revert `NON_BRUSH_TOOLS` on `Crayon ▾` and double-tap `Eraser` directly), set `.paper-viewport-grid { gap: 0 }` with `:not([hidden])` margins on Pan Rails (plus `.paper-mat { contain: layout style }`), and lock `.paper-chip[data-paper-stock="..."].active .cta-label` text contrast against Dark Mode `.clay-btn.active .cta-label` overrides.
- **Physical iOS (iPad/iPhone) & Android (Tablet/Phone) `:8443` Checklist:**
  1. Apple Pencil & S-Pen suppress concurrent palm touches with zero iOS Scribble hijack.
  2. Multi-finger painting (2–5 fingers) works cleanly; resting palms (`>= 108px` or `>= 9,000 px²`) and edge rests are ignored, while `44–72px` iOS fingers draw freely.
  3. Zero Safari/Chrome pull-to-refresh, zero edge swipe-back (`>= 20px` bezel clearance), zero Android `300ms` post-stroke tap lockout, zero long-press text loupe.
  4. Instant first-`pointerdown` CoreAudio/AAudio sound with `-6 dBFS` clarity and Android LRA haptics; zero OOM crash across 20+ strokes & 5 studio switches; offline airplane-mode reload works cleanly after Add-to-Home-Screen / WebAPK install.
