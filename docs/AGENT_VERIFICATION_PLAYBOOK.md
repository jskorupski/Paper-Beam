# Agent Verification, Self-Audit & Playbook (`SELF-AUDIT-01`)

Operational playbook for Paperbeam's autonomous 5-layer testing, visual inspection, and real-device LAN QA infrastructure.

---

## 1. Golden Verification Sequence & Port Map

Always build fresh `dist/` (`npm run verify:fast`) before running any preview-based browser tool:

| Step | Command | Sandbox | Port | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **1. Fast Preflight** | `npm run verify:fast` | `BypassSandbox: false` | None | `biome check` + `vitest run tests/unit` + `tsc --noEmit && vite build` |
| **2. Multi-Viewport Probe** | `./node_modules/.bin/tsx scripts/ui-probe.ts ...` | `BypassSandbox: true` | `4180` | 15-viewport × 10-state iOS/Android/Desktop geometry, hitboxes, `BEZEL-GUARD-01`, `MOBILE-CHROME-BUDGET-01` |
| **3. Live UX Interaction Audit** | `./node_modules/.bin/tsx scripts/ux-interaction-audit.ts ...` | `BypassSandbox: true` | `4181` | 17 real CDP touch/pen/hold/pinch/keyboard flows (`FLICKER-ZERO-01`, `INTERACT-01..14`, `<= 1.4 MB` filmstrips) |
| **4. Artwork Contact Audit** | `npm run audit:artwork` (`scripts/artwork-audit.ts`) | `BypassSandbox: true` | `4182` | `ARTWORK-AUDIT-01`: 36 Coloring Pages, 24 Stamps, UI `<symbol>`s, 6 Folds, 72 Stickers, 12 Patterns |
| **5. Unified Self-Audit Gate** | `./node_modules/.bin/tsx scripts/self-audit.ts ...` | `BypassSandbox: true` | `4178–4182` | Autonomous `--mode quick \| milestone \| full` orchestrator (`milestone`/`full` auto-runs `artwork-audit`) |
| **6. Visual Goldens** | `./node_modules/.bin/playwright test -c playwright.visual.config.ts` | `BypassSandbox: true` | `4178` | 23 SwiftShader-pinned deterministic goldens (never concurrent with E2E) |
| **7. Cross-Platform E2E** | `./node_modules/.bin/playwright test` | `BypassSandbox: true` | `4178` | 3 deep Chromium specs (core, responsive, offline/PWA) + `webkit-ipad` WebKit smoke |
| **8. Visual Gallery** | `./node_modules/.bin/tsx scripts/visual-harness.ts` | `BypassSandbox: true` | `4179` | 23-shot multi-theme/tier/viewport golden gallery (`visual-goldens-*.jpg`, `<= 1.4 MB`) |
| **9. LAN HTTPS Device QA** | `./node_modules/.bin/vite --config vite.lan.config.ts` | `BypassSandbox: false` (`IsDaemon: true`) | `8443` | Real iPad, iPhone, Android tablet & phone over Wi-Fi (`LAN-SW-BYPASS-01`) |

---

## 2. Sandbox & Prefix-Matchable Command Rules (`SANDBOX-SOP-01`)

1. Invoke `./node_modules/.bin/*` directly (`vite`, `tsx`, `playwright`, `biome`) — never `npx`, `env`, `timeout`, or `&`.
2. Pass output folders via `--out-dir <path>`, never `VAR=val` env prefixes.
3. Never chain `BypassSandbox: true` commands with `&&`, `;`, or `$()`. Run `npm run verify:fast` (`BypassSandbox: false`) first, then run `./node_modules/.bin/tsx scripts/self-audit.ts --skip-build ...` (`BypassSandbox: true`) standalone.
4. Mutating `git` (`git add -A`, `git commit -m "..."`) uses `BypassSandbox: true` as standalone commands. **Never run `git push` unless explicitly instructed.**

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

- `scripts/ui-probe.ts --viewports matrix --all-states` verifies all 15 viewports across 10+ live states (`1` Play default, `2` Undo/Redo, `3` Coloring Stay-Inside, `4` Color Tray / Brush Popover / Desk Menu Popup, `5` Craft Popover / Confirm Clear, `6` Tier Switcher, `7` Create + Softs, `8` Studio + Mix / Craft / Layers / Symmetry / Shapes, `9` all modals w/ 3-card Gallery & Live Sticker Drawer, `10` Left-Handed + High-Contrast + `emulateMedia({ reducedMotion: 'reduce' })` + Color-Shape Helpers, `11` Light/Dark/Desk Menu) plus `TOPBAR-STABILITY-01`, `CANVAS-AREA-01`, `MOBILE-CHROME-BUDGET-01`, `PANEL-OVERFLOW-01`, and `SCROLL-THEME-01`.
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

- Every UX flow writes a compressed `before → during → after` JPEG filmstrip (`<= 1.4 MB`). Inspect via `read_file` before declaring done; if any standalone PNG exceeds `1.4 MB`, compress via the `remote-preview-images` script (`compress-preview-images.mjs <dir>`) before linking to the user.
- **Artwork Audit (`ARTWORK-AUDIT-01`)**: `npm run audit:artwork` (`scripts/artwork-audit.ts`, port `4182`) runs automatically in `self-audit --mode milestone` and `--mode full`. It verifies all **36 Coloring Pages** (edge clip `<= 0.5%`, `>= 4` closed fillable regions, healthy ink fraction `0.006..0.25`, white-fill occlusion keying `lum >= 238 -> alpha = 0`), all **24 Scene Stamps**, all **UI SVG `<symbol>` icons**, all **6 Fold-Cut modes**, all **72 Starter Stickers**, and all **12 Patterns**, emitting `<= 1.4 MB` JPEG contact sheets (`artwork-coloring-1.jpg`, `artwork-coloring-2.jpg`, `artwork-stamps-and-folds.jpg`, `artwork-ui-icons.jpg`, `artwork-stickers.jpg`, `artwork-patterns.jpg`). Agents **MUST** inspect these contact sheets via `read_file` for visual flaws, X-ray wireframes, clipping, or age-appropriate quality for ages 5.5–9.
- **Custom `.mts` scratch scripts** in `<scratch-dir>`: import `scripts/lib/agent-harness.ts` via `pathToFileURL(path.resolve(process.cwd(), 'scripts/lib/agent-harness.ts'))`.

---

## 5. Repo Pitfalls, Hard-Won Lessons & Real-Device `:8443` QA Checklist

- **Core Hygiene Pitfalls:** Never use postfix `!` (`noNonNullAssertion`); never store `Blob` in IDB; always check `wc -l <= 800` after `biome check --write`; use `grep -rn` (not `rg`); keep `AGENTS.md <= 23,500 bytes`; use `playwright test <spec> --update-snapshots=all` (spec path before flag); never use `touch-action: manipulation` in CSS; note `scripts/ui-probe.ts` does NOT accept `--skip-build` (only `self-audit.ts` does).
- **Zero-FBO-Switch Brushes (`GPU-FBO-01`):** Never use a shared scratch canvas + `destination-in` + `drawImage(scratch)` per dab on hot brushes (causes ~700 FBO switches/stroke and real mobile/SwiftShader lag); stamp bounded pre-tinted world-space pattern tiles (`MAX_TINTED_TOOTH_TILES = 16`), never attach `{ willReadFrequently: true }` to GPU-composited L1 canvases (isolate `getImageData` onto temporary staging canvases), and guard newly added 2D context methods (`typeof ctx.fillRect === 'function'`) in `src/render/*` for Node Vitest mock contexts.
- **Downsampled Anti-Flicker Clipping (`FLICKER-ZERO-01`):** Never downgrade `imageSmoothingQuality` dynamically during live strokes vs committed frames, and always compute integer display dirty bounds first and inverse-project outward (`+4px` logical) for `dirtyLogicalRect` so Skia's bicubic filter never introduces 30–55 RGB seam drift on `scaleX < 1` high-DPR phones.
- **SwiftShader `toHaveScreenshot` Timeouts & Replay Backlog:** Inspect Playwright `trace.zip` `screencast-frame` `timestamp` vs `frameSwapWallTime`; monotonic divergence proves GPU command-queue saturation (not CSS animation hangs). Keep `ReplayPlayer` intermediate frames lightweight (`dirtyLogicalRect` + `fastPreview: true`) and always render one final settled `renderFrame(null, false)` on pause/finish/seek.
- **Async Concurrency Traps (`ArtworkSessionManager` & `autoFillPending`):** Guard `persistCommand`/`syncReplayCommands` post-write `scheduleSnapshotSave` with `flushingCount === 0 && snapshotEpoch === startEpoch` so background command writes never cancel an explicit `flushSnapshotNow` triggered by Gallery/Replay. Always clear `autoFillPending = false` on explicit user zoom toggles (`Fit All` / `Fill`) so pending `ResizeObserver` rAFs cannot revert user intent.
- **Browser Test Timing & Flow Rules:** Wait 2 `requestAnimationFrame`s (`waitForLayoutSettle`) after toggling `#folio-header`, `#pan-rail-h`, `#sticker-studio-drawer`, or `#btn-phone-zoom` before measuring `getSheetClientRect()` or `getCanvasPixelHash()`. Test active-sheet Direct Replay BEFORE `convertDrawingToColoringPage()` forks an empty 0-command Coloring sheet.
- **Tactile DOM, Bucket & Region-Lock Traps:** Never rebuild `#crayon-rack` swatch DOM synchronously on active click while `shellGhostClickGuards` / tactile tap events settle — mutate `.active` and `aria-pressed` in place on the active tab so rapid clicks stay responsive. Always clear transient Magic Bucket ripple animations on undo/redo/clear so stale rings never linger, and gate `willLockRegionAt` / Stay-Inside-Lines flood-fill & brush region locking strictly on active Coloring sheets (never trapping freehand Draw canvases).
- **Physical iOS (iPad/iPhone) & Android (Tablet/Phone) `:8443` Checklist:**
  1. Apple Pencil & S-Pen suppress concurrent palm touches with zero iOS Scribble hijack.
  2. Multi-finger painting (2–5 fingers) works cleanly; resting palms (`>= 48px`) and edge rests are ignored.
  3. Zero Safari/Chrome pull-to-refresh, zero edge swipe-back (`>= 20px` bezel clearance), zero Android `300ms` post-stroke tap lockout, zero long-press text loupe.
  4. Instant first-`pointerdown` CoreAudio/AAudio sound with `-6 dBFS` clarity and Android LRA haptics; zero OOM crash across 20+ strokes & 5 studio switches; offline airplane-mode reload works cleanly after Add-to-Home-Screen / WebAPK install.
