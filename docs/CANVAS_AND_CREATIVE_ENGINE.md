# Canvas, Creative Engines & Multi-Touch Architecture

Deep-dive technical guide for `src/core/*`, `src/render/*`, `src/input/*`, and `src/content/*`.

---

## 1. Layered Canvas 2D Pipeline & `CanvasSurfaceRegistry` (`CANVAS-MEM-01`)

Paperbeam uses hardware-accelerated **Canvas 2D** (Metal on iOS/iPadOS Safari, Skia on Android Chrome) rather than WebGL to eliminate `webglcontextlost`, shader-compile hitches, and synchronous `gl.readPixels` stalls during Flood Fill, Sticker trim, Eyedropper, and Coloring conversion.

- **Layer Stack:**
  - **L0 — Paper & Background (`~0.25 MB`):** Procedural seamless `256×256` paper pattern + `Uint8Array(65536)` paper-tooth LUT.
  - **L1 — Paint Layer(s) (`7.68 MB`–`23.04 MB`):** Play `1`, Create `2`, Studio `3` layers at canonical logical resolution (`1600×1200`, `1200×1600`, or `1200×1200`).
  - **L2 — Coloring Line-Art Overlay (`7.68 MB` + `3.84 MB` TypedArray):** Crisp ink layer composited above L1 + `Uint16Array` `regionMap` (`0 = wall`, `1..N = regions`).
  - **L3 — Vector Sticker Scene Graph (`<= 9.4 MB` LRU):** `StickerInstance[]` referencing an LRU cache (cap `16`, `.close()` on eviction) of trimmed `<= 384×384` `ImageBitmap`/canvases.
  - **Full-Stage Display Composite Canvas (`<= 2.2 MP`, `~17.6 MB` incl. 2× WebKit double-buffering):** `src/core/viewport-canvas-math.ts` + `src/render/camera-viewport-ops.ts` size `#studio-canvas` to fill `100%` of `.paper-mat` via `ResizeObserver` (`syncDisplayViewportSize`, capped to `DISPLAY_MAX_PIXELS`). `computeSheetCameraTransform()` fits the logical artboard (centering inset sheets like `4:3` coloring pages on portrait screens over a subtle `--folio-card-bg` desk mat + drop shadow), bounds 2-finger pan cleanly, and routes scaled wet strokes through `l1-preview-scratch` (`FLICKER-ZERO-01`). Empty `Draw` sheets auto-match the stage (`computeScreenMatchedArtboard`, `~1.92 MP`); painted sheets lock logical size and never crop. Coloring ink visibility (`showLineArt`) toggles cleanly on L2 without altering history, and `FillCommand`/`PatternFillCommand` log `stayInsideLines` for bit-exact `REPLAY-DET-01`.
- **Sparse `WetTilePool` (`256×256` tiles, cap `48` = `12.58 MB`):** Each concurrent `ActiveStroke` (wet Marker/Watercolor, Stay-Inside-Lines, multi-finger) checks out only the `256×256` tiles its stroke touches, rolls back cleanly on `pointercancel`, and commits atomically on `pointerup`.
- **Explicit Memory Lifecycle:** `CanvasSurfaceRegistry` tracks total allocated bytes (`<= 96 MB` ceiling), sets `canvas.width = 0; canvas.height = 0` on every release, and tears down modal studio buffers (`Fold`, `Sticker`, `Pattern`) on close.

---

## 2. Core Creative Algorithms (`src/core/*`)

1. **Deterministic Brush Engine (`spline.ts`, `brush-math.ts`, `prng.ts`):**
   - Pre-quantize pointer inputs to `0.25px` fixed-point before live rendering (`REPLAY-DET-01`).
   - Centripetal Catmull-Rom spline (`α = 0.5`) sampled at fixed arc-length steps; `mulberry32` seeded per stroke + pointer slot.
   - Crayon & Chalk sample `paperToothLUT` (Crayon retains `alpha >= 64` centerline core so freehand fills don't leak); Marker & Watercolor accumulate on `WetTilePool` tiles and composite with `multiply` on commit; Rainbow cycles hue with `(slotIndex * 72°) % 360°` offset across fingers; Stylus `pressure` & `tiltX/Y` drive width and elliptical broadside shading; Spray logs discrete `16ms` ticks; Eraser uses `destination-out` strictly on active L1 layer.
2. **Smart Coloring (`flood-fill.ts`, `region-mask.ts`, `coloring-converter.ts`):**
   - 36 procedural SVGs authored in `viewBox="0 0 1600 1200"` (`stroke-width="8"` `#2B241D`).
   - `regionMap`: barrier `alpha >= 96`, 4-connected labeling (`< 12ms` once on load), `8px` spiral outline snap.
   - **Magic Bucket:** O(1) region fill with `2px` **wall-only dilation** (`regionMap[idx] === 0` strictly → zero white halo, `0%` bleed). Freehand fill composites `L1` over white `[255,255,255]` in integer math (prevents transparent-vs-black `ΔRGB=0` leak), runs typed-array span queue (`< 16ms`), and writes via `destination-over` with `1px` `alpha >= 48` gap closer.
   - **Stay-Inside-Lines:** Per-stroke bbox 1-bit `regionMaskCanvas` (`destination-in` per wet tile at 120Hz) + golden lock shimmer + gentle boundary bump cue.
   - **Drawing → Coloring Page (Studio):** RGBA gradient `max(|∇R|, |∇G|, |∇B|, |∇α|) > 35` + morphological close (`r=3` dilate, `r=2` erode) onto L2 + fresh `regionMap`.
3. **Virtual Folded-Paper & Symmetry (`fold-math.ts`, `fold-renderer.ts`):**
   - Canonical `768×768` wedge; modes: `2-fold`, `4-fold`, `6-fold`, `8-fold`, `4/6-panel Accordion`.
   - 1-tap Craft Punches (default) + Safety Scissors (`36px` above-finger offset on phones; auto-closes partial child snips; `18px` safety slit for 1-crossing cuts). 4-connected spine-bridging check keeps single `>= 12%` main component and prunes detached scraps into falling confetti animation. Canvas 2D crease-hinge Unfold (`Reduced Motion` crossfade).
   - Live `D_n` / `C_n` / Spiral symmetry draws `2N`/`N` copies with `seed ^ (k * 0x9E3779B9)`.
4. **Live Sticker Maker & Pattern Maker (`die-cut.ts`, `pattern-math.ts`):**
   - Sticker Maker (`512×512`): Equal-radius `14px` close + 2-pass Felzenszwalb exact squared-EDF (`< 3ms`) with `14px` `#FFFDF9` vinyl contour inside `64px`-padded `384×384` bounds (`<= 2.0×` upscale cap, `>= 24` opaque px), Matte / Sparkle Rim / Holo finishes. Tool-aware hit-testing isolates Brushes from Stickers.
   - Pattern Maker (`256×256`): Grid, Brick (`256×512`), Half-Drop (`512×256`), Kaleidoscope; max effective radius `<= 102px`; shares `dabSeed = rng.nextU32()` across wrapped edge stamps.
5. **Synchronous RLE Undo & Movie Replay (`rle-codec.ts`, `command-log.ts`, `replay-player.ts`):**
   - Delta-quantized `StudioCommand` log (`~25–45 KB`/art, auto-bakes oldest 1,500 ops past 2,500 ops).
   - Synchronous pure-JS RLE/LZ4 compression of `Uint32Array` paint layers (`3–5ms`, cap 6 checkpoints in Undo `K=10` and Replay `stride = ceil(N/6)`). Adaptive `4–18s` replay (`1×/2×/4×`).

---

## 3. Cross-Platform Pointer & Gesture State Machine (`src/input/`)

- `touch-state-machine.ts`: `CANDIDATE | DRAWING | PALM_REJECTED | GESTURE`.
  - Hardware `pen` priority + `400ms` cooldown suppresses concurrent touch (`PALM_REJECTED`).
  - Palm filter: `major >= 48 || area >= 2200` (ignoring `<= 1px` dummy geometry) or stationary bezel rest (`<= 16px`).
  - `32ms` candidate buffer: `< 32ms` tap commits dot/stamp on `pointerup`; `pointercancel` drops buffer cleanly; Create/Studio 2-finger pinch/pan escalates to `GESTURE` (Play Tablet stays pure co-draw; Play Phone uses `1×/2×` magnifier). Up to `5` simultaneous co-draw fingers.
  - **Active-Stroke Toolbar Lock:** `dataset.strokeActive = 'true'` blocks stray wrist clicks on rails during active strokes.
- `pointer-controller.ts`: Android 0ms post-stroke `TapSuppressionController` guard + `#canvas-stage`-scoped `28px` edge `touchstart` `preventDefault()`.
