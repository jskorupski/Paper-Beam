# Agent Verification & Self-Audit Playbook (`SELF-AUDIT-01`)

Operational commands, ports, 21-viewport matrix, and device QA checklist. For subsystem pitfalls and Do/Don't lessons, see [`docs/AGENT_PITFALLS.md`](AGENT_PITFALLS.md).

---

## 1. Verification Stack & Port Map

Always build fresh `dist/` (`npm run verify:fast`) before running any preview-based browser tool:

| Layer | Command | Mode | Port | Coverage |
| :--- | :--- | :--- | :--- | :--- |
| **1. Preflight** | `npm run verify:fast` | Offline | — | `biome check` + 52 Vitest unit suites + `tsc --noEmit` + `vite build` |
| **2. Viewport Probe** | `./node_modules/.bin/tsx scripts/ui-probe.ts ...` | Loopback Browser | `4180` | 21 viewports × 11 states (`ui-probe-states.ts`, `ui-probe-modals-and-themes.ts`, `viewport-geometry-audit.ts`, `ui-probe-aspect-checks.ts`, `contact-sheet.ts`; `--concurrency 1..4`, default `1`): geometry, hitboxes, `SHEET-FILL-01`, `BACKING-AR-01`, `ASPECT-RESIZE-01`, `BEZEL-GUARD-01`, `MOBILE-CHROME-BUDGET-01`, `CLIP-GUARD-01`, contrast & concentric radii |
| **3. UX Interaction Audit** | `./node_modules/.bin/tsx scripts/ux-interaction-audit.ts ...` | Loopback Browser | `4181` | 17 real CDP touch/pen/hold/pinch/keyboard flows (`scripts/ux-flows/*`, incl. `notebooks-and-ia-flows.ts` & `brush-flicker-checks.ts`; `--concurrency 1..4`, default `1`; `FLICKER-ZERO-01`, `INTERACT-01..14`, `<= 1.4 MB` filmstrips) |
| **4. Artwork Audit** | `npm run audit:artwork` | Loopback Browser | `4182` | `ARTWORK-AUDIT-01` (`artwork-audit-batches.ts`, `artwork-audit-evaluators.ts`, `contact-sheet.ts`): 36 curated + 40 procedural pages (`1600×1200` & `1200×1600`), 82 adaptive full-bleed checks (`procedural-tall` all 40 subjects + 14-page samples across `960×1984`, `2112×912`, `2304×816` sky/ground separation), 24 stamps, UI icons, 6 folds, 72 stickers, 12 patterns |
| **5. Unified Self-Audit** | `./node_modules/.bin/tsx scripts/self-audit.ts ...` | Loopback Browser | `4178–4182` | Orchestrates `--mode quick \| milestone \| full` (`milestone`/`full` auto-run `artwork-audit`), forwards `--concurrency` (default `1`), and reports per-step & total timings |
| **6. Visual Goldens** | `./node_modules/.bin/playwright test -c playwright.visual.config.ts` | Loopback Browser | `4178` | 23 SwiftShader deterministic goldens (never concurrent with E2E) |
| **7. E2E Suite** | `./node_modules/.bin/playwright test` | Loopback Browser | `4178` | 19 specs (`studio-core`, `studio-craft-and-sheets`, `brush-compositing-and-coloring-matrix`, `craft-studios-edge-cases`, `focus-and-selection-clip`, `multitouch-pinch-and-interrupts`, `responsive-cross-platform`, `offline-and-backup`, `procedural-coloring`, `replay-parity`, `replay-spiral-landscape`, `sizing-rotation-zoom`, `state-sync-persistence`, `state-sync-replay-and-tiers`, `stylus-cross-platform`, `layer-selection-polish`, `pattern-swatch-and-picker`, `tiers-a11y-gallery-scale`, `webkit-smoke`) |
| **8. Safari 27+ WebDriver** | `npm run audit:safari` | Loopback + Safari | `4183` / `4444` | Real macOS `safaridriver` touch/mouse/palm/`lostpointercapture`/IDB/compact-tablet audit (`safari-webdriver.ts`) with foreground activation (`open -a Safari`, opt-out `--no-activate`), warmup retry, and non-weakening `blocked-no-macos-focus` verdict (opt-in `--allow-background-mouse-fallback`) |
| **9. Visual Gallery** | `./node_modules/.bin/tsx scripts/visual-harness.ts` | Loopback Browser | `4179` | 23 multi-theme/tier/viewport golden scenarios (`visual-harness-scenarios.ts`, `contact-sheet.ts` -> `visual-goldens-1..3.jpg`, `<= 1.4 MB`) |
| **10. LAN HTTPS QA** | `./node_modules/.bin/vite --config vite.lan.config.ts` | Daemon / LAN | `8443` | Physical iPad/iPhone/Android Wi-Fi verification (`LAN-SW-BYPASS-01`) |

---

## 2. Command & Sandbox Hygiene (`SANDBOX-SOP-01`)

1. Invoke `./node_modules/.bin/*` directly (`vite`, `tsx`, `playwright`, `biome`) — avoid `npx`, `env`, `timeout`, or `&`.
2. Pass artifact destinations explicitly via `--out-dir <path>`; never prepend `VAR=val`. Note `scripts/ui-probe.ts` does not accept `--skip-build` (only `self-audit.ts` does).
3. Run loopback browser commands and mutating git commands standalone (without `&&`, `;`, or `$()`).
4. **Never run `git push`** unless explicitly instructed by the user.

---

## 3. 21-Viewport Matrix (`VIEWPORT-MATRIX-01`, `scripts/lib/viewport-matrix.ts`)

| Preset | Dimensions | DPR | Safe-Area Sim | Target Class |
| :--- | :--- | :---: | :--- | :--- |
| `iphone-se` | `320×568` | 2 | `0` | Ultra-compact phone worst case |
| `android-phone` | `360×800` | 3 | `24px` T / `24px` B | Modern Android phone portrait |
| `iphone-13-pro` | `390×844` | 3 | `47px` T / `34px` B | iPhone 13/14 Pro portrait |
| `iphone-13-pro-safari` | `390×715` | 3 | `0` | iPhone Safari usable chrome height |
| `s24-ultra-portrait` | `412×915` | 3 | `28px` T / `24px` B | Galaxy S24 Ultra portrait |
| `s24-ultra-chrome` | `412×783` | 3 | `0` | S24 Ultra Chrome omnibox height |
| `iphone-landscape` | `844×390` | 2 | `47px` L/R / `21px` B | Phone landscape Dynamic Island |
| `s24-ultra-landscape` | `915×412` | 3 | `28px` L/R / `24px` B | Galaxy S24 Ultra landscape |
| `ipad-mini-portrait` | `744×1133` | 2 | `24px` T / `20px` B | Compact tablet portrait (`>= 700px`) |
| `ipad-mini-landscape` | `1133×744` | 2 | `24px` T / `20px` B | Compact tablet landscape |
| `ipad-pro-11-landscape` | `1194×834` | 2 | `24px` T / `20px` B | iPad Pro 11" landscape (`canvasAreaFloor >= 0.60`) |
| `ipad-landscape` | `1024×768` | 2 | `24px` T / `20px` B | Primary iPad landscape |
| `ipad-pro-portrait` | `1024×1366` | 2 | `24px` T / `20px` B | iPad Pro 12.9" portrait |
| `ipad-pro-landscape` | `1366×1024` | 2 | `24px` T / `20px` B | iPad Pro 12.9" landscape |
| `android-tablet` | `1280×800` | 2 | `24px` T / `24px` B | Primary Android tablet |
| `desktop` | `1280×800` | 2 | `0` | Desktop Chrome / Safari |
| `desktop-fhd` | `1920×1080` | 1 | `0` | Full HD desktop widescreen |
| `desktop-ultrawide` | `2560×1080` | 1 | `0` | Ultrawide desktop (`< 1` DPR cap test) |
| `square-split` | `800×800` | 2 | `0` | Square split-screen window |
| `ipad-split-half` | `507×768` | 2 | `0` | iPad Split View half pane |
| `narrow-tall` | `375×1024` | 2 | `0` | Extreme tall portrait edge case |

- `scripts/ui-probe.ts --viewports matrix --all-states` verifies states `1`–`11` (Play default, Undo/Redo, Coloring `No Spill`, Magic Re-Roll CTA, Color/Brush/Desk/Unified `My Art` Browser + `Coloring`/`All` filters, Confirm Clear, Tier Switcher, Create + `Softs`, Studio + `Mix`/`Layers`/`Symmetry`/`Shapes`, `8h-pattern-picker` inline `#brush-pattern-picker` inside `#brush-popover`, all modals & Sticker Drawer, Left-Handed + High-Contrast + Reduced Motion, Dark/Light) alongside `TOPBAR-STABILITY-01`, `PANEL-OVERFLOW-01`, `CLIP-GUARD-01` (`scripts/lib/panel-radius-audit.ts`, `scripts/lib/viewport-geometry-audit.ts`), and `SCROLL-THEME-01`.

---

## 4. Self-Audit CLI & Pre-Deploy Doc Hygiene Gate

```sh
# Quick dev loop: ui-probe quick + UX flows
./node_modules/.bin/tsx scripts/self-audit.ts --skip-build --mode quick --out-dir <artifact-dir>

# Milestone gate: 21-viewport probe + UX flows + artwork-audit
./node_modules/.bin/tsx scripts/self-audit.ts --skip-build --mode milestone --out-dir <artifact-dir>
```

- Always visually inspect generated `<= 1.4 MB` JPEG contact sheets and filmstrips before completing work.
- **Pre-Commit / Pre-Deploy Doc Sync (`DOC-TEST-SYNC-01`):**
  1. Update affected sections of `README.md`, `docs/ARCHITECTURE.md`, `AGENTS.md`, `docs/*.md`, and `docs/AGENT_PITFALLS.md`.
  2. Remove stale UI names, deleted paths, and historical changelog narrative; document current behavior only.
  3. Re-run `npm run verify:fast` after final doc edits to verify automated link, path, constant, and portability checks pass.

---

## 5. Physical Device `:8443` LAN QA Checklist

1. Apple Pencil & S Pen pressure, broadside tilt, chisel twist, live hover preview, and hardware eraser/barrel button work cleanly while suppressing concurrent palm touches (`400ms` contact-only cooldown) with zero iOS Scribble hijack.
2. Multi-finger painting (2–5 fingers in Play) works cleanly; resting palms (`>= 108px` or `>= 9,000 px²`) are ignored while `44–72px` iOS finger contacts draw normally.
3. Zero pull-to-refresh, zero edge swipe-back (`>= 20px` tablet / `>= 10px` phone clearance), zero `300ms` Android post-stroke tap lockout, zero long-press text loupe.
4. Clean audio (`-6 dBFS`), Android LRA haptics / iOS sub-bass thumps, zero memory crashes across 20+ strokes & studio switches, and offline airplane-mode launch works after Home Screen install.
