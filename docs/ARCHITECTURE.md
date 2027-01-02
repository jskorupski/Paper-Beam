# PaperBeam Technical Architecture Guide

Developer-focused overview of PaperBeam's zero-dependency TypeScript engine, layered Canvas 2D renderer, multi-touch gesture pipeline, copy-on-write tile undo, and offline-first `IndexedDB` persistence.

---

## 1. Design Principles & Why Canvas 2D

PaperBeam renders on hardware-accelerated **Canvas 2D** (Metal on iOS/iPadOS Safari, Skia on Android Chrome) rather than WebGL or DOM-heavy frameworks:

- **Zero Context Loss:** Canvas 2D avoids `webglcontextlost`, shader-compile hitches, and synchronous `gl.readPixels` bottlenecks during Flood Fill, Sticker die-cut trimming, Eyedropper sampling, and Outline Page extraction.
- **Deterministic Replay & Instant Cold Boot:** Pixel state is stored as sparse compressed `256×256` RGBA tiles in `IndexedDB` alongside quantized `StudioCommand` records (`0.25px` coords + `mulberry32` PRNG), keeping startup O(1) while still supporting stroke-by-stroke Movie Replay.
- **Strict Privacy by Construction:** No network SDKs, external CDNs, cookies, or inline `<script>` / `style=""` attributes; enforced via Content Security Policy headers ([`public/_headers`](../public/_headers)) and self-hosted fonts/SVGs.

---

## 2. Module Boundaries & Data Flow

```mermaid
flowchart LR
  Input["src/input/<br/>Touch & Pointer"] --> UI["src/ui/<br/>UI Controllers"]
  Content["src/content/<br/>SVGs & Assets"] --> Render["src/render/<br/>Canvas Engine"]
  UI --> Core["src/core/<br/>Math & Codecs"]
  Core --> Render
  UI --> Storage["src/storage/<br/>IDB v3 & Export"]
  UI --> Audio["src/audio/<br/>Foley & Haptics"]
  Render --> Storage
```

- **[`src/core/`](../src/core/):** Pure headless TypeScript with zero DOM or Canvas dependencies (`constants.ts`, `stylus-telemetry.ts`, splines, brush math, flood fill, symmetry math, EDF sticker borders, fold clipping, rotation viewport math, and binary RLE/varint codecs).
- **[`src/content/`](../src/content/):** Self-hosted SVG symbol sprites (`ui-icons.ts`, `ui-tool-icons.ts`), 36 landscape + portrait curated coloring pages ([coloring/index.ts](../src/content/coloring/index.ts)), and the procedural coloring generator ([procedural-coloring/index.ts](../src/content/procedural-coloring/index.ts)).
- **[`src/render/`](../src/render/):** Surface memory budget enforcement, `128×128` wet tile pooling, procedural paper textures, brush/watercolor/pattern compositors, CoW tile undo, Fold-Cut & Sticker layers, and Movie Replay.
- **[`src/input/`](../src/input/):** Touch state machine, 2-finger pinch/pan controller, Pointer Events Level 3 stylus hover preview & hardware eraser/barrel buttons (`stylus-hover-preview.ts`, `stylus-button-ops.ts`, `craft-canvas-guard.ts`), iOS WebKit timestamp/cancel guards, and zoom lock.
- **[`src/storage/`](../src/storage/) & [`src/audio/`](../src/audio/):** Serialized `ArrayBuffer` `IndexedDB` persistence, `.paperbeam-backup.json` export/restore, PNG/print flattening, and `-6 dBFS`-limited synthesized Web Audio foley & haptics.
- **[`src/ui/`](../src/ui/) & [`src/styles/`](../src/styles/):** Responsive zero-framework controllers and CSS token sheets adapting across desktop, iPad/compact tablets, and phones.

---

## 3. Layered Canvas 2D Pipeline & Zero-FBO-Switch Brushes

```mermaid
flowchart TD
  L0["L0 Paper Grain<br/>256x256 Tile"] --> Display["Display Canvas<br/>Alpha-False"]
  L1["L1 Paint Layers<br/>1-3 User Layers"] --> Scratch["Preview Scratch<br/>Wet & Zoom Pass"]
  Wet["WetTilePool<br/>128x128 Tiles"] --> Scratch
  Scratch --> Display
  L2["L2 Line-Art<br/>+ Region Map"] --> Display
  L3["L3 Stickers &<br/>Paper Cutouts"] --> Display
```

### Surface Stack & Memory Ceiling (`<= 96 MB`)
- `CanvasSurfaceRegistry` ([`src/render/canvas-surface-registry.ts`](../src/render/canvas-surface-registry.ts)) tracks every allocated backing store across L0–L3, double-buffered display canvases, and sub-studios against a **96 MB** cap, zeroing temporary canvases (`width = 0; height = 0`) and closing `ImageBitmap`s on teardown.
- **L0 (`~0.25 MB`):** Seamless `256×256` craft paper stock tile (`warm_ivory`, `cold_press`, `kraft_tan`, `starry_midnight`) plus an `overlay` grain pass above paint layers.
- **L1 (1–3 layers):** Canonical artboard sizes (`1600×1200` landscape, `1200×1600` portrait, `1200×1200` square) with Create/Studio layer opacity (`100%`/`70%`/`40%`) and Studio blend modes (`normal`, `multiply`, `screen`).
- **L2 + Region Map:** Anti-aliased `#2B241D` ink outlines (tinted warm parchment on `starry_midnight`) paired with a compact `Uint8Array` (or `Uint16Array` above 254 regions) `regionMap` where `0 = wall` and `1..N = fillable region IDs`.
- **L3:** Vector scene graph referencing trimmed `<= 384×384` sticker/cutout surfaces with pre-baked `14px` drop shadows (no per-frame `shadowBlur`).

### Sparse `WetTilePool` & Tactile Brushes
- Concurrent wet strokes (Marker, Watercolor, Spray, Magic, Pattern Brush, Soft Eraser) check out only touched `128×128` tiles from `WetTilePool` ([`src/render/wet-tile-pool.ts`](../src/render/wet-tile-pool.ts), capped at `192` tiles = `12.58 MB`, with a `96`-tile symmetry warm reserve) keyed by packed `(tx, ty)` coordinates.
- **Zero-FBO-Switch Textured Brushes:** Crayon and Chalk stamp cached world-space pre-tinted tooth pattern tiles (`16`-slot LRU) with zero offscreen target switches per dab; Watercolor uses two-pass hybrid compositing (`multiply` glaze + `source-over` coat) plus seamless capillary edge-rim backruns with zero pixel readbacks; Smudge uses per-dab GPU pickup tiles (`22%` paper fade-out); Display compositing pads dirty bounds by `+4px` logical bleed and matches `imageSmoothingQuality = 'high'` between live strokes and committed frames so strokes never flicker or shift color on lift.

---

## 4. Smart Coloring, Symmetry & Craft Studios

- **Curated + Procedural `proc:v1` SVGs:** Both the 36 curated pages and the 4 procedural themes (**40 base subjects**, **12 habitats**, expressive eyes, poses, and props) provide native `1600×1200` landscape, `1200×1600` portrait, and adaptive full-bleed `composeAdaptiveSvg(w, h)` layouts with edge-bleeding horizons and uniformly scaled hero artwork. Procedural pages serialize as ~50-byte `proc:v1:...` recipe IDs and compile lazily into `coloring_cache` (`24` LRU entries) on first mark.
- **Magic Bucket & No Spill (`No Spill: ON`):** Barrier ink (`alpha >= 96`) with `8px` spiral outline snapping and **2px wall-only dilation** eliminates white halo rings without bleeding across walls. Freehand bucket fill composites L1 over opaque white before span filling (`1px` gap closer) so transparent edges never leak across fills.
- **Outline Page (`coloring-converter.ts`):** Studio converts freehand drawings into new coloring sheets using multi-channel RGBA Sobel edge detection (`EDGE_GRADIENT_THRESHOLD = 28`) and morphological closing onto L2.
- **Folded Paper Cutouts (`fold-math.ts`, `fold-renderer.ts`):** Canonical `768×768` folded wedge zoomed cleanly in the dialog with `Punch` shapes, `Snip` safety scissors, spine-connectivity pruning (`>= 12%` component check + falling confetti), and Studio Solid/Glitter/Foil finishes before converting into movable L3 cutouts.
- **Sticker Die-Cut & Patterns:** Sticker Maker runs an `O(W·H)` two-pass Felzenszwalb squared Euclidean Distance Transform (`< 3ms`) to grow crisp `14px` Plain, Glitter, or Holo vinyl borders. Pattern Maker renders seamless `Grid`, `Brick` (`256×512`), `Half-Drop` (`512×256`), and `Kaleidoscope` wraps inside a `256×256` tile.
- **Symmetry:** Precomputed trigonometric tables (`D_n`, `C_n`, and Spiral modes) drive multi-arm brushes, erasers, and `Trail`/`Stamp` shapes simultaneously, while `SymmetryGuideFadeController` softly reveals guide axes only during active symmetric marks.

---

## 5. Multi-Touch Age Split, Pointer Safety & Rotation Expansion

- **Palm, Stylus & Safari 27+ Defenses ([`src/input/touch-state-machine.ts`](../src/input/touch-state-machine.ts), [`src/input/pointer-controller.ts`](../src/input/pointer-controller.ts), [`src/core/stylus-telemetry.ts`](../src/core/stylus-telemetry.ts)):** Pointer Events Level 3 telemetry (spherical `altitudeAngle`/`azimuthAngle`, `tiltX`/`tiltY`, `twist`, pressure-less stylus neutral anchoring, and `C^∞` anchored pressure curves) drives responsive nib dynamics, a rAF-coalesced dual-contrast hover preview (`stylus-hover-preview.ts`), and Momentary Soft Eraser via hardware `eraser_tail` / `barrel` buttons (`stylus-button-ops.ts`) across Apple Pencil, S Pen, USI, and Wacom styli while preserving identical `p = 0.5` finger/mouse rendering. Real pen contact suppresses concurrent touch (`400ms` contact-only cooldown, leaving hovering pens free to coexist with immediate 2-finger pinch/pan); finger contacts use `PALM_MAJOR_AXIS_PX = 108` / `PALM_AREA_PX2 = 9000` (accommodating WebKit's `44–72px` finger contact boxes while rejecting resting palms); pointer timestamp normalization rejects Safari's OS-uptime timestamps in `getCoalescedEvents()`, and `(0, 0)` `lostpointercapture` events on touch/pen never draw stray lines across the sheet.
- **Clean Multi-Touch Age Split:**
  - **Play (`5–6`):** Supports up to 5 simultaneous drawing fingers with accidental pinch-zoom disabled (`1×` fit-all).
  - **Create & Studio (`6–9`):** Buffers single touches briefly (`44ms` / `9px`) and upgrades cleanly into locked 2-finger anchored pinch-zoom/pan (`solveAnchoredPinchPan`) if a second finger arrives before `220ms` / `44px` of travel, snapping back to `1×` below `1.04×`.
- **Unified Auto-Fill & Orientation Expansion (`rotation-expansion.ts`, `rotation-snapshot.ts`):** Every viewport auto-fills edge-to-edge with zero pillarbox or letterbox dead space (`576..2304`, AR `0.35..3.25`, `<= 2.4 MP`). Rotating an unmarked sheet re-orients natively in place; rotating or reloading a painted sheet expands/auto-fits non-destructively while storing a compressed `RotationOriginSnapshot` so IDB stays untouched until edited and tilting back restores the original resolution losslessly.

---

## 6. Tile Undo, Deterministic Replay & Offline PWA Storage

- **`1–4ms` CoW Tile Undo ([`src/render/tile-undo.ts`](../src/render/tile-undo.ts)):** Each stroke snapshots compressed `128×128` `PBR2` PackBits-32 tiles only for touched coordinates (Play depth `25`, Create/Studio depth `40`, `24 MB` cap), keeping Undo/Redo constant-time regardless of canvas complexity.
- **Lazy Movie Replay (`replay-player.ts`, `command-log.ts`):** Appends quantized zig-zag varint `StudioCommand` rows (`< 1 KB` per 180-point touch stroke) up to `4,000` ops with up to `6` RLE checkpoints and dynamically paces `1×/2×/4×` playback over ~18 seconds on an isolated canvas and dialog chrome mounted lazily on first `open()` (matching `GalleryView` lazy DOM mount and lazy `portraitSvgBody` evaluation for fast cold boot).
- **ArrayBuffer `IndexedDB` v3 ([`src/storage/studio-db.ts`](../src/storage/studio-db.ts)):** Stores strictly `ArrayBuffer`/`Uint8Array` (never `Blob`, avoiding Safari WebKit `TransactionInactiveError` resume failures) across `artworks`, `artwork_tiles` (`256×256` sparse tiles), `artwork_thumbnails`, `artwork_commands`, `coloring_cache`, `stickers`, `patterns`, and `preferences`, flushed cleanly through a serialized `persistTail` promise queue with ref-counted immutable custom assets.
- **Service Worker Lifecycle ([`public/sw.js`](../public/sw.js), [`src/ui/pwa-update-lifecycle.ts`](../src/ui/pwa-update-lifecycle.ts)):** Vite runs build-time SVG/HTML minification and stamps a SHA-256 build hash across core precached shell assets (`<= 1.5 MB` eager `APP_SHELL_URLS`, caching larger non-critical manifest icons on demand in `RUNTIME_CACHE`). Updates check silently on boot, focus, and online transitions, flush pending IDB writes before applying, validate MIME and `HTML assets ⊆ SW shell` skew, and never interrupt an active stroke or cold-boot drawing session.

---

## 7. Verification Layers

PaperBeam enforces correctness across five automated layers (see [`docs/AGENT_VERIFICATION_PLAYBOOK.md`](AGENT_VERIFICATION_PLAYBOOK.md)):

1. **Static & Unit Guardrails (`npm run verify:fast`):** Biome lint, 52 Vitest unit suites (codecs, stylus telemetry/hover/craft parity, replay timing, spiral symmetry, flood fill, tile undo, procedural coloring, shapes/stickers/cutouts/patterns, viewport sync, state sync, perf/memory governance, doc/architecture integrity), TypeScript typecheck, and single-bundle production build (`<= 1,000 kB`).
2. **20-Viewport Matrix Probe (`scripts/ui-probe.ts`):** Automated DOM geometry, hitbox floors, `SHEET-FILL-01`, `BACKING-AR-01`, live resize/URL-bar checks, top-bar stability, overflow/clipping (`CLIP-GUARD-01`), contrast, and concentric corner radii across phones, compact tablets, iPad Pro, Android tablets, split windows, and FHD/ultrawide desktop.
3. **Real-Gesture CDP Audit (`scripts/ux-interaction-audit.ts`):** 17 end-to-end pointer/touch flows checking pixel hashes, zero live-vs-committed flicker, audio/haptics triggers, `0` external requests, and JPEG filmstrips.
4. **Artwork Audit (`scripts/artwork-audit.ts`):** Validates all 36 curated and 40 procedural coloring sheets (landscape, portrait, and adaptive `960×1984` / `2112×912` / `2304×816` sky/ground separation), 24 stamps, 72 stickers, 12 patterns, 6 folds, and SVG icon symbols.
5. **Cross-Browser Suites & Device QA (`tests/e2e/`, `npm run audit:safari`, `:8443` LAN HTTPS):** Playwright E2E + SwiftShader visual goldens, real macOS `safaridriver` touch tests, and local HTTPS testing on iPads/phones.
