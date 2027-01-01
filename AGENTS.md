# AGENTS.md — Engineering Entrypoint for PaperBeam

Offline-first, zero-analytics tactile creative studio PWA for ages **5.5–9** on iOS/iPadOS, Android, and desktop. Read domain specs on demand (`docs/*.md`, Section 2) before editing a subsystem. Core workflow skill: [`.agents/skills/paperbeam-workflow/SKILL.md`](.agents/skills/paperbeam-workflow/SKILL.md). Keep this file `<= 14,000 bytes` (`RULE-BUDGET-01`).

---

## 1. Non-Negotiable Engineering Guardrails

1. **Zero-Network Privacy & Strict CSP (`COPPA-ZERO-NET-01`, `PWA-UPDATE-01`)**:
   - **NEVER** add analytics, telemetry beacons, cookies, ads, or external CDNs. All fonts (`/fonts/*.woff2`), icons, and creative assets are self-hosted.
   - Strict CSP (`public/_headers`, `index.html`): `default-src 'self'`; zero inline `<script>` or `style=""` (use `element.style.setProperty(...)`).
   - `public/sw.js` precaches the SHA-256 atomic shell (`vite.config.ts`), uses `stripRedirectFlag()`, leaves `/version.json`, `/sitemap.xml`, and `/robots.txt` network-only, and never reloads mid-stroke or after cold-boot `hasUserInteracted`.
2. **Canvas Memory, Determinism & Storage (`CANVAS-MEM-01`, `FLICKER-ZERO-01`, `REPLAY-DET-01`, `SAVE-COMPAT-01`)**:
   - Canvas2D stack (`CanvasSurfaceRegistry <= 96 MB` peak backing store); `WetTilePool` sparse `128×128` tiles (`cap 192 = 12.58 MB`); quantized coords (`0.25px`) + `mulberry32` + `TileUndoManager` (`25`/`40` depth, `24 MB` cap); lazy Movie Replay (`REPLAY_MAX_OPS = 4000`, `CURRENT_REPLAY_VERSION = 2`).
   - Store strictly `ArrayBuffer`/`Uint8Array` (never `Blob`) in `DrawingStudioDB` `v3`; custom stickers/patterns/cutouts are immutable & ref-counted (`trayVisible`).
3. **Ergonomics, Multi-Touch & Viewport Floors (`CHILD-ERGONOMICS-01`, `TIER-ISOLATION-01`, `IOS-TOUCH-PALM-01`)**:
   - `Play` (5–6), `Create` (6–7), and `Studio` (8–9) tiers switch non-destructively (`INTERACT-13`); child UX uses the Slim Desk Bar (`My Art [N]` 1-tap `#gallery-dialog`, terracotta `+ New`, `[Undo | Redo]`, undoable `[Clear]`, `[Desk]`), orientation-matched sheets (`1600×1200` / `1200×1600`), palm filter (`major >= 108 || area >= 9000` + `400ms` pen cooldown), and multi-touch age split (`Play` 5-finger draw; `Create`/`Studio` 2-finger pinch takeover).
4. **Ergonomics, Bundle & Portability Caps (`ARCH-ERGONOMICS-01`, `BUNDLE-BUDGET-01`, `REPO-PORTABILITY-01`)**:
   - Every tracked file (except `package-lock.json`) `<= 800 lines` and `<= 45,000 bytes`; zero `biome-ignore` or `node:` imports in `src/`; zero postfix `!`; single JS bundle `<= 1,000 kB`.
   - Zero OS home paths, personal emails/domains (use `.env.example` / `VITE_SITE_URL` + `.env.local`), LAN IPs, secrets, `.certs/`, or host-specific harness strings in tracked files.
5. **Process, Port & Git Hygiene (`SANDBOX-SOP-01`, `GIT-COMMIT-SOP-01`)**:
   - Invoke `./node_modules/.bin/*` directly (`vite`, `tsx`, `playwright`, `biome`). Never leak background Vite/Chrome processes or write temporary scripts/images inside the repo.
   - Ports: `4173` dev/preview · `4178` Playwright E2E/Visual (never concurrent) · `4179` `visual-harness` · `4180` `ui-probe` · `4181` `ux-interaction-audit` · `4182` `artwork-audit` · `4183` `safari-audit` · `8443` `vite.lan.config.ts`.
   - Run standalone commands (pass `--out-dir` explicitly; avoid `&&`, `;`, `$()`, `VAR=val` prefixes where sandboxed execution rules apply). **NEVER run `git push` unless explicitly instructed.**

---

## 2. On-Demand Spec Router (Read Before Editing)

| Read Before Editing... | Reference Document | Scope |
| :--- | :--- | :--- |
| Any architecture, constant, or guardrail | [`docs/ARCHITECTURE_AND_RULES.md`](docs/ARCHITECTURE_AND_RULES.md) | Master invariant IDs, `src/core/constants.ts` table, budgets, CSP |
| `src/core/*`, `src/render/*`, `src/input/*`, `src/content/*` | [`docs/CANVAS_AND_CREATIVE_ENGINE.md`](docs/CANVAS_AND_CREATIVE_ENGINE.md) | L0–L3 stack, `WetTilePool`, brushes, Flood Fill, Symmetry, Fold-Cut, CoW Undo, Replay, touch/pinch |
| `src/ui/*`, `src/styles/*`, `src/audio/*` | [`docs/CHILD_UX_AND_STUDIO_TIERS.md`](docs/CHILD_UX_AND_STUDIO_TIERS.md) | Design tokens, CVD palette, 3 Studio Tiers table, breakpoints, safety, Web Audio/Haptics |
| Cross-feature UX, IA, Shapes, Eraser, Stickers, Cutouts | [`docs/INTERACTION_PHILOSOPHY.md`](docs/INTERACTION_PHILOSOPHY.md) | `My Art` + `+ New` IA, mobile headroom, `CLIP-GUARD-01`, `INTERACT-01..14`, Interaction Matrix |
| `src/storage/*`, `public/*`, `vite*.config.ts`, `wrangler.jsonc` | [`docs/STORAGE_PWA_AND_PRIVACY.md`](docs/STORAGE_PWA_AND_PRIVACY.md) | `DrawingStudioDB` `v3` schema, `persistTail`, ref-counted assets, ITP defense, SW update, Cloudflare |
| `scripts/*`, `tests/*`, or running audits | [`docs/AGENT_VERIFICATION_PLAYBOOK.md`](docs/AGENT_VERIFICATION_PLAYBOOK.md) | 5-layer test stack, 20 viewports, 17 UX flows, `self-audit` / `artwork-audit` CLI, `:8443` QA |
| Touching GPU brushes, iOS WebKit, CSS popovers, IDB, or tests | [`docs/AGENT_PITFALLS.md`](docs/AGENT_PITFALLS.md) | Domain-grouped Do / Don't failure modes and regressions to avoid |
| Human developer onboarding | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Developer narrative architecture guide & Mermaid diagrams (linked from [`README.md`](README.md)) |

---

## 3. Directory & Module Map

| Path | Responsibility |
| :--- | :--- |
| `index.html`, `src/main.ts` | SPA shell, strict CSP, preloaded `.woff2` fonts, `StudioApp` bootstrap |
| `src/core/` | Pure headless TS (zero DOM/Canvas): `constants`, `types`, `prng`, `spline`, `stroke-smoother`, `brush-math`, `rle-codec`, `point-codec`, `tile-codec`, `command-log`, `replay-trim`, `color-palettes`, `flood-fill`, `flood-scratch`, `region-mask`, `shapes`, `shape-trail-math`, `fold-math`, `die-cut`, `pattern-math`, `viewport-canvas-math` |
| `src/content/` | Curated SVG coloring themes (`coloring/*`: 8 files, 36 portrait/landscape pages + `adaptive-composer`), `procedural-coloring/*` (4 builders, `proc:v1` recipes, backdrops, props & `adaptive-backdrop`), `scene-stamps` (24), `starter-stickers` (72), `starter-patterns` (12), `ui-icons`, `ui-tool-icons` |
| `src/render/` | `canvas-stack`, `canvas-surface-registry`, `camera-viewport-ops`, `wet-tile-pool`, `paper-textures`, `brush-renderer`, `advanced-brushes`, `smudge-brush`, `watercolor-compositor`, `pattern-wet-compositor`, `display-compositor`, `stack-dirty-rect`, `stack-command-ops`, `stack-tile-ops`, `stack-craft-undo`, `stack-undo-wrappers`, `stack-host-builders`, `stack-rotation-ops`, `stroke-executor`, `stroke-commit`, `stroke-preview`, `coloring-rasterizer`, `coloring-layer-controller`, `coloring-mask-cache`, `coloring-converter`, `rotation-expansion`, `command-runner`, `layer-ops`, `fold-renderer`, `cutout-craft`, `sticker-layer`, `pattern-renderer`, `pattern-bucket-fill`, `symmetry-guide-fade`, `tile-store`, `tile-undo`, `replay-player`, `replay-seek-ops`, `replay-stroke-animator`, `replay-ui-builder` |
| `src/input/` | `touch-state-machine`, `pinch-gesture-controller`, `pointer-controller`, `pointer-helpers`, `hold-ring`, `tactile-tap`, `viewport-guard` |
| `src/storage/` | `studio-db`, `db-tile-ops`, `db-bulk-ops`, `db-command-codec`, `prefs-store`, `backup-codec`, `backup-command-sanitize`, `export-media` |
| `src/audio/` | Procedural Web Audio & haptics: `sound-engine`, `haptics` |
| `src/ui/`, `src/styles/` | Zero-framework UI views (`a11y-focus-helpers`, `studio-app`, `studio-app-bindings`, `artwork-session`, `artwork-session-ops`, `artwork-asset-refs`, `notebook-controller`, `notebook-helpers`, `studio-viewport-sync`, `pan-rail-controller`, `desk-toolbar`, `desk-tool-grid`, `gallery-view`, `gallery-sheet-helpers`, `coloring-picker`, `surprise-roller-bar`, `layers-popover-view`, `symmetry-popover`, `shapes-popover`, `shape-interaction`, `sticker-interaction`, `sticker-maker-ui`, `fold-studio-ui`, `pattern-maker-ui`, `pattern-picker-popover`, `tier-controller`, `theme-controller`, `parent-gate-modal`, `pwa-update-lifecycle`, `pwa-install-controller`, `studio-modals`, `studio-modals-debug`, `studio-debug-api`) + layered CSS (incl. `pattern-picker.css`, `popover-anchoring.css`) |
| `scripts/`, `tests/` | `self-audit`, `ui-probe`, `ux-interaction-audit`, `artwork-audit`, `safari-audit`, `visual-harness`, `generate-icons`, `scripts/lib/*`, `scripts/ux-flows/*`, Vitest unit suites, Playwright E2E + SwiftShader visual goldens |

---

## 4. Mandatory Verification & Pre-Deploy Workflow

1. **Offline Preflight:** `./node_modules/.bin/tsc --noEmit` then `npm run verify:fast` (`biome check` + 38 Vitest suites + `tsc` + `vite build`). Verify `wc -l <= 800` after `biome check --write`.
2. **Autonomous Live Audit & Visual Check (`SELF-AUDIT-01`, `LIVE-VISUAL-VERIFY-01`, `ARTWORK-AUDIT-01`):**
   - Feature loop: `./node_modules/.bin/tsx scripts/self-audit.ts --skip-build --mode quick --out-dir <artifact-dir>`
   - UI/craft/vector changes: `npm run audit:artwork -- --out-dir <artifact-dir>` (auto-run in `milestone`/`full`)
   - Milestone gate: `./node_modules/.bin/tsx scripts/self-audit.ts --skip-build --mode milestone --out-dir <artifact-dir>` (`0 P0 / 0 P1 / 0 P2`)
   - Visually inspect generated `<= 1.4 MB` contact sheets and action filmstrips across tablets, phones, and `--high-contrast`.
3. **Pre-Commit / Pre-Deploy Doc Hygiene (`DOC-TEST-SYNC-01`):**
   - Sync any affected entries in `README.md`, `docs/ARCHITECTURE.md`, `AGENTS.md`, `docs/*.md`, and tests; strip stale UI labels, dead paths, and historical patch prose; re-run `npm run verify:fast` after final doc edits to pass automated doc-integrity guardrails.
