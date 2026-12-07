# Architecture, Constants & Invariant Index

Authoritative reference for Paperbeam's engineering invariants, single-source-of-truth constants (`src/core/constants.ts`), and architectural guardrails.

---

## 1. Master Invariant Index

| ID | Rule Summary | Enforced By |
| :--- | :--- | :--- |
| **`COPPA-ZERO-NET-01`** | Zero analytics, zero external scripts/fonts/CDNs, strict CSP (`default-src 'self'`), `0` external network requests in E2E/UX audit. | `architecture-and-guardrails.test.ts`, `ux-interaction-audit.ts`, `public/_headers` |
| **`CHILD-ERGONOMICS-01`** | Slim Desk Bar with dual visual signposting (distinct SVG silhouette + concise label + `aria-label`); hitboxes `>= 56×56px` (`>= 12px` gap) tablet / `>= 44×44px` (`>= 6px` gap) phone. | `ui-probe.ts`, `ux-interaction-audit.ts` |
| **`BEZEL-GUARD-01`** | `padding-inline: max(20px, env(safe-area-inset-*))` on tablets; `10px` on phones (`8px` min on `320px` iPhone SE) + `28px` edge `touchstart` defense strictly on `#canvas-stage`. | `ui-probe.ts`, `pointer-controller.ts` |
| **`TIER-ISOLATION-01`** | `Play` / `Create` / `Studio` switching is 100% non-destructive; downgrading auto-binds `activeLayerId` to topmost visible layer; tier-gated DOM hidden cleanly. | `tier-controller.ts`, `ux-interaction-audit.ts` |
| **`CANVAS-MEM-01`** | Peak backing store `<= 96 MB` incl. 2× display double-buffering; `CanvasSurfaceRegistry` zeroes temp canvases and `.close()`s evicted `ImageBitmap`s; `WetTilePool` `128×128` cap `192` tiles (`12.58 MB`, `32`-tile warm reserve). | `canvas-surface-registry.ts`, `wet-tile-pool.ts`, unit tests |
| **`GPU-FBO-01`** | Hot textured brushes (Crayon, Chalk) stamp zero-FBO-switch pre-tinted world-space tooth tiles (`MAX_TINTED_TOOTH_TILES = 16`); pixel readbacks (`getImageData`) isolate onto temporary `{ willReadFrequently: true }` staging canvases (never on active GPU paint layers). | `paper-textures.ts`, `brush-renderer.ts`, `advanced-brushes.ts` |
| **`ZORDER-BLEND-01`** | Later strokes & fills stack physically on top of earlier work: Marker & Watercolor use non-commutative 2-pass hybrid glazes (`multiply` glaze + `source-over` top coat), Coloring solid Bucket uses `'source-over'` with identical-color no-op suppression, Freehand Bucket uses `replaceOpaque` over existing solid paint, and Smudge deduplicates per-dab pickup across wet tiles with 16% blank-paper fade-out. | `brush-math.ts`, `watercolor-compositor.ts`, `coloring-layer-controller.ts`, `advanced-brushes.ts` |
| **`REPLAY-DET-01`** | Pointer inputs pre-quantized (`0.25px`); discrete `StudioCommand`s + `mulberry32` PRNG + synchronous RLE checkpoints replay bit-identical pixel hashes. | `command-log.ts`, `undo-and-movie-replay.test.ts` |
| **`SAVE-COMPAT-01`** | Append-only IDB/backup schema; store `ArrayBuffer`/`Uint8Array` (never `Blob` in IDB); custom stickers/patterns immutable & ref-counted (`trayVisible`). | `studio-db.ts`, `backup-codec.ts`, unit tests |
| **`PWA-UPDATE-01`** | `stripRedirectFlag()` in `sw.js`, `/version.json` + `/sitemap.xml` + `/robots.txt` network-only, `hasUserInteracted` cold-boot latch, idle-resume safe auto-update with flush + loop guard, zero-clutter `pwa-install-controller.ts`, and `VITE_SITE_URL` canonical/SEO tags. | `sw.js`, `pwa-update-lifecycle.ts`, `pwa-install-controller.ts`, E2E |
| **`AUDIO-HAPTICS-01`** | Default ON; synchronous `audioCtx.resume()` on first `pointerdown`; `-6 dBFS` limiter; 2 foley + 6 chime channels; Android LRA `vibrate` + iOS discrete sub-bass fallback. | `sound-engine.ts`, `audio-and-haptics-coverage.test.ts` |
| **`SELF-AUDIT-01`** | Mandatory autonomous `npm run audit:self` gate after every feature/milestone (`0` reliance on human manual testing). | `AGENTS.md`, `scripts/self-audit.ts` |
| **`LIVE-VISUAL-VERIFY-01`** | Inspect generated `<= 1.4 MB` contact sheets / action filmstrips across tablets, phones & High Contrast and cite verified previews (`VISUAL-SUMMARY-01`). | `AGENTS.md`, `scripts/self-audit.ts` |
| **`ARCH-ERGONOMICS-01`** | Every tracked file (except `package-lock.json`) `<= 800 lines` and `<= 45,000 bytes`; zero `biome-ignore` in `src/`; zero postfix `!`. | `architecture-and-guardrails.test.ts`, `biome.json` |
| **`RULE-BUDGET-01`** | `AGENTS.md` `<= 23,500 bytes` (below context truncation caps); 6 `docs/*.md` guides present (incl. `docs/INTERACTION_PHILOSOPHY.md`). | `architecture-and-guardrails.test.ts` |
| **`IA-MODE-PURITY-01` & `NOTEBOOK-MODES-01`** | `#studio-mode-switch` strictly limited to 2 independent desk notebooks (`Draw` & `Color`); `#btn-coloring-pages` (`Pages`) changes coloring sheets inside `Color`, `Studio` Ink Lines toggles L2 visibility, `To Page` forks cleanly without mutating `Draw`, and stickers/cutouts/patterns live in drawers/Craft menu. | `docs/INTERACTION_PHILOSOPHY.md`, `notebook-controller.ts`, `interaction-invariants.test.ts` |
| **`CANVAS-VIEWPORT-01`** | `#studio-canvas` fills `.paper-mat` edge-to-edge (`<= 2.2 MP` display backing); empty `Draw` sheets auto-match stage orientation (`~1.92 MP` 16px-aligned), painted sheets lock logical dimensions without cropping, and `Zoom`/`Fit All` (`computeCoverFillZoom` with `railSlotPx`) + sleek zero-flicker `resolvePanRailLayout` Pan Rails + bounded 2-finger pan eliminate orientation toggle clutter. | `viewport-canvas-math.ts`, `camera-viewport-ops.ts`, `viewport-canvas-math.test.ts` |
| **`MOBILE-CHROME-BUDGET-01`** | Clean phone `Draw` collapses `#folio-header` to `0px`, docks active phone HUD cleanly outside `#studio-canvas` (`0px` canvas occlusion: portrait top strip / landscape `52px` trailing strip), uses 1-row `44px`/`6px` Slim Dock, and satisfies `stageRect.top - safeTop <= 72px` clean / `<= 116px` active HUD (`MOBILE-CANVAS-AREA-01`). | `agent-harness.ts`, `ui-probe.ts`, `interaction-philosophy-flows.ts` |
| **`PANEL-OVERFLOW-01`, `SCROLL-THEME-01` & `CORNER-RADIUS-01`** | Zero horizontal/unintended scrollbars or wrapped button text across popovers/drawers/modals; explicit `[data-allow-scroll="y"]` scrollers use themed >=3:1 scrollbars + edge shadows (`src/styles/scroll-policy.css`); nested CTAs/cards maintain concentric corner radii (`src/styles/concentric-radii.css`). | `panel-radius-audit.ts`, `agent-harness.ts`, `ui-probe.ts`, `responsive-cross-platform.spec.ts` |
| **`INTERACT-01..14`** | Free-Sweep Coloring Eraser (protects L2 ink), Wet-Tile cancelable eraser, Tall/Wide lock-free orientation, L3 sticker/cutout handle transform without brush hijack, multi-layer RLE checkpoints, clean exports. | `docs/INTERACTION_PHILOSOPHY.md`, `interaction-invariants.test.ts`, `ux-interaction-audit.ts` |
| **`BUNDLE-BUDGET-01`** | Single atomic SW-precached bundle `<= 1,000 kB` minified (`warn >= 900 kB`); total SW precache `<= 1.5 MB`. | `vite.config.ts`, `architecture-and-guardrails.test.ts` |
| **`BROWSER-PURE-SRC-01`** | Zero `node:*` imports or `process.*` references anywhere inside `src/`. | `architecture-and-guardrails.test.ts` |
| **`REPO-PORTABILITY-01`** | Zero OS home paths, personal domains/emails, LAN IPs, local agent-config paths, host harness strings, secrets, or Cloudflare account/zone IDs in tracked files. | `architecture-and-guardrails.test.ts` |
| **`VIEWPORT-ZOOM-LOCK-01`** | Zero `touch-action: auto \| manipulation \| pinch-zoom` in CSS; `user-scalable=no` in `index.html`; `installNativeAppZoomLock`. | `architecture-and-guardrails.test.ts`, `viewport-guard.ts` |
| **`DOC-TEST-SYNC-01`** | Docs, module tables, comments, and unit/E2E tests stay synced with every code change. | `AGENTS.md` |

---

## 2. Locked Source-of-Truth Constants (`src/core/constants.ts`)

- **Artboard Resolutions:** `1600×1200` landscape, `1200×1600` portrait phone default, `1200×1200` square; Coloring SVGs `viewBox="0 0 1600 1200"`.
- **Sub-Studios:** Pattern tile `256×256` (`256×512` Brick, `512×256` Half-Drop; max brush effective radius `102px`); Fold wedge `768×768` (min spine component `>= 12%`); Sticker working `512×512` → trimmed `<= 384×384` (`14px` close + `14px` EDF border, `64px` margin, `<= 2.0×` upscale, `>= 24` opaque px).
- **Layers & Memory:** `1` (Play), `2` (Create), `3` (Studio) paint layers; `CanvasSurfaceRegistry` cap `96 MB`; `WetTilePool` `WET_TILE_SIZE = 128` (`128×128`), `WET_TILE_POOL_CAP = 192` (`12.58 MB`, `32`-tile warm reserve); `MAX_TINTED_TOOTH_TILES` 16-slot LRU; CoW `TileUndoManager` `128×128` depth `25` (Play) / `40` (Create & Studio), `UNDO_MAX_BYTES = 24 MB`, `REPLAY_MAX_OPS = 600` (`bake = 300`), max `6` RLE checkpoints (`K = 10`); `DrawingStudioDB` `v3` sparse `256×256` tiles + `WarmNotebookCache` `<= 6 MB`.
- **Coloring:** Barrier `alpha >= 96`, `8px` spiral snap, `2px` wall-only dilation (`regionMap === 0`); freehand white-composited fill + `1px` `alpha >= 48` gap close.
- **Input & Safety:** Palm `major >= 48 || area >= 2200`; Pen cooldown `400ms`; Candidate buffer `32ms` (commits dot on `< 32ms` tap); Tier hold `800ms`; Gallery delete hold `1500ms` (`5000ms` Undo snackbar); Parent hold-gate `2000ms`.
