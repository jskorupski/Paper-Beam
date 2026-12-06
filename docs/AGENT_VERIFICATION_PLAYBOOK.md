# Agent Verification, Self-Audit & Playbook (`SELF-AUDIT-01`)

Operational playbook for Paperbeam's autonomous 5-layer testing, visual inspection, and real-device LAN QA infrastructure.

---

## 1. Golden Verification Sequence & Port Map

Always build fresh `dist/` (`npm run verify:fast`) before running any preview-based browser tool:

| Step | Command | Sandbox | Port | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **1. Fast Preflight** | `npm run verify:fast` | `BypassSandbox: false` | None | `biome check` + `vitest run tests/unit` + `tsc --noEmit && vite build` |
| **2. Multi-Viewport Probe** | `./node_modules/.bin/tsx scripts/ui-probe.ts ...` | `BypassSandbox: true` | `4180` | 10-viewport iOS/Android/Desktop geometry, hitboxes, `BEZEL-GUARD-01` |
| **3. Live UX Interaction Audit** | `./node_modules/.bin/tsx scripts/ux-interaction-audit.ts ...` | `BypassSandbox: true` | `4181` | 13 real CDP touch/pen/hold/pinch/keyboard flows + `<= 1.4 MB` action filmstrips |
| **4. Artwork Contact Audit** | `npm run audit:artwork` (`scripts/artwork-audit.ts`) | `BypassSandbox: true` | `4182` | `ARTWORK-AUDIT-01`: 36 Coloring Pages, 24 Stamps, UI `<symbol>`s, 6 Folds, 72 Stickers, 12 Patterns |
| **5. Unified Self-Audit Gate** | `./node_modules/.bin/tsx scripts/self-audit.ts ...` | `BypassSandbox: true` | `4178–4182` | Autonomous `--mode quick \| milestone \| full` orchestrator (`milestone`/`full` auto-runs `artwork-audit`) |
| **6. Visual Goldens** | `./node_modules/.bin/playwright test -c playwright.visual.config.ts` | `BypassSandbox: true` | `4178` | 18 SwiftShader-pinned deterministic goldens (never concurrent with E2E) |
| **7. Cross-Platform E2E** | `./node_modules/.bin/playwright test` | `BypassSandbox: true` | `4178` | 3 deep Chromium specs (core, responsive, offline/PWA) + `webkit-ipad` WebKit smoke |
| **8. Visual Gallery** | `./node_modules/.bin/tsx scripts/visual-harness.ts` | `BypassSandbox: true` | `4179` | 18-shot multi-theme/tier/viewport golden gallery (`visual-goldens-*.jpg`, `<= 1.4 MB`) |
| **9. LAN HTTPS Device QA** | `./node_modules/.bin/vite --config vite.lan.config.ts` | `BypassSandbox: false` (`IsDaemon: true`) | `8443` | Real iPad, iPhone, Android tablet & phone over Wi-Fi (`LAN-SW-BYPASS-01`) |

---

## 2. Sandbox & Prefix-Matchable Command Rules (`SANDBOX-SOP-01`)

1. Invoke `./node_modules/.bin/*` directly (`vite`, `tsx`, `playwright`, `biome`) — never `npx`, `env`, `timeout`, or `&`.
2. Pass output folders via `--out-dir <path>`, never `VAR=val` env prefixes.
3. Never chain `BypassSandbox: true` commands with `&&`, `;`, or `$()`. Run `npm run verify:fast` (`BypassSandbox: false`) first, then run `./node_modules/.bin/tsx scripts/self-audit.ts --skip-build ...` (`BypassSandbox: true`) standalone.
4. Mutating `git` (`git add -A`, `git commit -m "..."`) uses `BypassSandbox: true` as standalone commands. **Never run `git push` unless explicitly instructed.**

---

## 3. 10-Viewport Cross-Platform Matrix (`VIEWPORT-MATRIX-01`)

| Preset | Dimensions | DPR | Safe-Area Sim | Target Class |
| :--- | :--- | :--- | :--- | :--- |
| `iphone-se` | `320×568` | 2 | `0` | Ultra-compact iOS phone worst-case |
| `android-phone` | `360×800` | 3 | `24px` bottom | Modern Android phone portrait |
| `iphone-pro` | `393×852` | 3 | `47px` top / `21px` bottom | iPhone 14/15/16 Pro portrait |
| `android-phone-landscape` | `800×360` | 2 | `24px` side | Android phone landscape |
| `iphone-landscape` | `844×390` | 2 | `47px` side / `21px` bottom | iPhone landscape Dynamic Island |
| `ipad-portrait` | `768×1024` | 2 | `20px` bottom | iPad portrait |
| `ipad-landscape` | `1024×768` | 2 | `20px` bottom | Primary iPad landscape |
| `ipad-air` | `1180×820` | 2 | `20px` bottom | Primary iPad Air / Pro 11" |
| `android-tablet` | `1280×800` | 2 | `24px` bottom | Primary Android tablet |
| `desktop` | `1280×800` | 2 | `0` | Desktop Chrome / Safari |

---

## 4. Self-Audit Usage & `<= 1.4 MB` Visual Verification (`LIVE-VISUAL-VERIFY-01`)

```sh
# Quick dev loop (~25s): ui-probe quick + touched UX flows
./node_modules/.bin/tsx scripts/self-audit.ts --skip-build --mode quick --out-dir <artifact-dir>

# Milestone gate: matrix probe (10 viewports) + UX flows + artwork-audit (ARTWORK-AUDIT-01)
./node_modules/.bin/tsx scripts/self-audit.ts --skip-build --mode milestone --out-dir <artifact-dir>

# Standalone artwork contact-sheet audit (port 4182; also auto-run in milestone/full)
./node_modules/.bin/tsx scripts/artwork-audit.ts --out-dir <artifact-dir>
```

- Every UX flow writes a compressed `before → during → after` JPEG filmstrip (`<= 1.4 MB`). Inspect via `read_file` before declaring done; if any standalone PNG exceeds `1.4 MB`, compress via the `remote-preview-images` script (`compress-preview-images.mjs <dir>`) before linking to the user.
- **Artwork Audit (`ARTWORK-AUDIT-01`)**: `npm run audit:artwork` (`scripts/artwork-audit.ts`, port `4182`) runs automatically in `self-audit --mode milestone` and `--mode full`. It verifies all **36 Coloring Pages** (edge clip `<= 0.5%`, `>= 4` closed fillable regions, healthy ink fraction `0.006..0.25`, white-fill occlusion keying `lum >= 238 -> alpha = 0`), all **24 Scene Stamps**, all **UI SVG `<symbol>` icons**, and all **6 Fold-Cut modes** (plus M4 **Stickers & Patterns** once added), emitting `<= 1.4 MB` JPEG contact sheets (`artwork-coloring-1.jpg`, `artwork-coloring-2.jpg`, `artwork-stamps-and-folds.jpg`, `artwork-ui-icons.jpg`). Agents **MUST** inspect these contact sheets via `read_file` for visual flaws, X-ray wireframes, clipping, or age-appropriate quality for ages 5.5–9.
- **Custom `.mts` scratch scripts** in `<scratch-dir>`: import `scripts/lib/agent-harness.ts` via `pathToFileURL(path.resolve(process.cwd(), 'scripts/lib/agent-harness.ts'))`.

---

## 5. Repo Pitfalls & Real-Device `:8443` QA Checklist

- **Pitfalls:** Never use postfix `!` (`noNonNullAssertion`); never store `Blob` in IDB; always check `wc -l <= 800` after `biome check --write`; use `grep -rn` (not `rg`); keep `AGENTS.md <= 23,500 bytes`; use `playwright test <spec> --update-snapshots=all` (spec path before flag); never use `touch-action: manipulation` in CSS.
- **Physical iOS (iPad/iPhone) & Android (Tablet/Phone) `:8443` Checklist:**
  1. Apple Pencil & S-Pen suppress concurrent palm touches with zero iOS Scribble hijack.
  2. Multi-finger painting (2–5 fingers) works cleanly; resting palms (`>= 48px`) and edge rests are ignored.
  3. Zero Safari/Chrome pull-to-refresh, zero edge swipe-back (`>= 20px` bezel clearance), zero Android `300ms` post-stroke tap lockout, zero long-press text loupe.
  4. Instant first-`pointerdown` CoreAudio/AAudio sound with `-6 dBFS` clarity and Android LRA haptics; zero OOM crash across 20+ strokes & 5 studio switches; offline airplane-mode reload works cleanly after Add-to-Home-Screen / WebAPK install.
