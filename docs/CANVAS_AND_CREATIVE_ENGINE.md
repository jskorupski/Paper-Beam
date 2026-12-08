# Canvas, Creative Engines & Multi-Touch Architecture

Deep-dive technical guide for `src/core/*`, `src/render/*`, `src/input/*`, and `src/content/*`.

---

## 1. Layered Canvas 2D Pipeline & `CanvasSurfaceRegistry` (`CANVAS-MEM-01`)

Paperbeam uses hardware-accelerated **Canvas 2D** (Metal on iOS/iPadOS Safari, Skia on Android Chrome) rather than WebGL to eliminate `webglcontextlost`, shader-compile hitches, and synchronous `gl.readPixels` stalls during Flood Fill, Sticker trim, Eyedropper, and Coloring conversion.

- **Layer Stack:**
  - **L0 — Paper & Background (`~0.25 MB`):** Procedural 3-octave heightmap + `256×256` seamless grain tile (`warm_ivory`, `cold_press`, `kraft_tan`, `starry_midnight`) + neutral `overlay` paper emboss over L1.
  - **L1 — Paint Layer(s) (`7.68 MB`–`23.04 MB`):** Play `1`, Create `2`, Studio `3` layers at canonical logical resolution (`1600×1200`, `1200×1600`, or `1200×1200`), with per-layer opacity (`100%/70%/40%`) and Studio blend modes (`normal`, `multiply` Tint, `screen` Glow) stored via `SetLayerStyleCommand` (`set_layer_style`).
  - **L2 — Coloring Line-Art Overlay (`7.68 MB` + `<= 3.84 MB` TypedArray):** Crisp ink layer composited above L1 + `Uint8Array` (when `<= 254` regions) or `Uint16Array` `regionMap` (`0 = wall`, `1..N = regions`), persisted in `coloring_cache` (`REGION_MASK_LRU_CAP = 12`, `MAX_REGION_MASK_BYTES = 16 MB`) with 1-byte ink-alpha RLE.
  - **L3 — Vector Sticker Scene Graph (`STICKER_CACHE_MAX_LRU = 16`, active-scene pinned `<= 32`):** `StickerInstance[]` referencing an active-scene-pinned LRU cache of trimmed `<= 384×384` canvases with pre-baked `14px` drop shadows (zero runtime `shadowBlur`), compressed at rest with `PBR2` for custom cutouts.
  - **Full-Stage Display Composite Canvas (`<= 2.2 MP`, `~17.6 MB` incl. 2× WebKit double-buffering):** `src/core/viewport-canvas-math.ts`, `src/render/camera-viewport-ops.ts`, `src/render/stack-dirty-rect.ts`, and `src/render/display-compositor.ts` size `#studio-canvas` to fill `100%` of `.paper-mat` via rAF-coalesced `ResizeObserver`, keep `imageSmoothingQuality = 'high'` identically between live strokes and committed frames, track disjoint **multi-rect symmetry dirty bounds** (`DirtyRectTracker`, `mergeDisjointDirtyRects`, `O(K)` `consumeCompositeRects` wet-tile filtering) with padded integer display bounds + `+4px` logical bleed (`FLICKER-ZERO-01`), route scaled/styled/multiply wet strokes through `l1-preview-scratch`, and isolate pixel readbacks onto temporary `{ willReadFrequently: true }` staging canvases.
- **Sparse `WetTilePool` (`128×128` tiles, cap `192` = `12.58 MB`, `32`-tile / `96`-tile symmetry warm reserve):** Each concurrent `ActiveStroke` checks out only the `128×128` tiles touched via O(1) key maps, rolls back cleanly on `pointercancel`, commits atomically on `pointerup`, and raises the warm tile reserve from `32` to `96` in symmetry mode to prevent mid-drag allocation churn.
- **Explicit Memory Lifecycle:** `CanvasSurfaceRegistry` tracks total allocated bytes (`<= 96 MB` ceiling), sets `canvas.width = 0; canvas.height = 0` on every release, and tears down modal studio buffers (`Fold`, `Sticker`, `Pattern`) on close.

---

## 2. Core Creative Algorithms (`src/core/*`)

1. **Deterministic Brush Engine (`spline.ts`, `brush-math.ts`, `prng.ts`):**
   - Pre-quantize pointer inputs to `0.25px` fixed-point before live rendering (`REPLAY-DET-01`).
   - Centripetal Catmull-Rom spline (`α = 0.5`) sampled at fixed arc-length steps; `mulberry32` seeded per stroke + pointer slot.
   - Crayon & Chalk stamp pre-tinted world-space `256×256` paper-tooth mask tiles (`paper-textures.ts`, 16-slot LRU `MAX_TINTED_TOOTH_TILES`, `0` FBO switches/dab, `GPU-FBO-01`); Marker uses `-35°` chisel nib + non-commutative 2-pass hybrid glaze (`multiply` `0.22` + `source-over` `0.72`; white uses `'source-over'`); Watercolor uses `compositeWatercolorTiles` (cold-press granulation wash with hybrid glaze `multiply` `0.18` + `source-over` `0.30` + seamless 2px capillary wet-edge backrun rim `source-over` `0.42` with `0` `getImageData`); Pattern Brush composites through `WetTilePool` once per tile via `pattern-wet-compositor.ts` (`source-in` world-aligned `CanvasPattern`); Spray stamps pre-baked radial splatter sprites; Rainbow renders a 5-strand prismatic ribbon + hex sequins/glitter; Fine Liner draws velocity-tapered ink segments; Smudge uses per-dab deduplicated GPU `96×96` pickup transfer with 16% blank-paper fade-out and `0` readbacks; Eraser uses `destination-out` on active L1 (`allLayers` in Play); Eyedropper samples a `1×1` staging canvas (`willReadFrequently`).
2. **Smart Coloring (`flood-fill.ts`, `region-mask.ts`, `coloring-converter.ts`, `pattern-bucket-fill.ts`):**
   - 36 procedural SVGs authored in `viewBox="0 0 1600 1200"` (`stroke-width="8"` `#2B241D`).
   - `regionMap`: barrier `alpha >= 96`, 4-connected labeling (`< 12ms` once on load), `8px` spiral outline snap, `willLockRegionAt(x, y)` parity guard for Undo snapshots.
   - **Magic Bucket:** O(1) region fill with `2px` **wall-only dilation** (`regionMap[idx] === 0` strictly → zero white halo, `0%` bleed) using `'source-over'` over L1 (with pure-GPU fast paths for solid fills inside locked regions & blank/coloring `pattern_fill`), **always obeying active coloring `regionMap` outlines** even when brush `No Spill` is toggled OFF. Freehand fill composites `L1` over white `[255,255,255]` in integer math (prevents transparent-vs-black `ΔRGB=0` leak), runs typed-array span queue (`< 16ms`), and writes via `destination-over` with `1px` `alpha >= 48` gap closer on blank paper or `replaceOpaque` over existing solid fills.
   - **No Spill (Brush Outline Lock):** Per-stroke bbox 1-bit `regionMaskCanvas` (`destination-in` per wet tile at 120Hz) + golden lock shimmer + gentle boundary bump cue when toggled ON (`#icon-stay-inside` / `#icon-stay-inside-off`).
   - **Drawing → Coloring Page (Studio):** RGBA gradient `max(|∇R|, |∇G|, |∇B|, |∇α|) > 35` + morphological close (`r=3` dilate, `r=2` erode) onto L2 + fresh `regionMap`.
3. **Virtual Folded-Paper & Symmetry (`fold-math.ts`, `fold-renderer.ts`):**
   - Canonical `768×768` wedge; modes: `2-fold`, `4-fold`, `6-fold`, `8-fold`, `4/6-panel Accordion`.
   - 1-tap Craft Punches (default) + Safety Scissors (`36px` above-finger offset on phones; auto-closes partial child snips; `18px` safety slit for 1-crossing cuts). 4-connected spine-bridging check keeps single `>= 12%` main component and prunes detached scraps into falling confetti animation. Canvas 2D crease-hinge Unfold (`Reduced Motion` crossfade).
   - Live `D_n` / `C_n` / Spiral symmetry draws `2N`/`N` copies with `seed ^ (k * 0x9E3779B9)` using precomputed static trig LUTs (`RADIAL_3/4/6_TRIG`, `PINWHEEL_8_TRIG`) and cached dashed guide paths (`GUIDE_LINE_CACHE`, drawn in a single batched `stroke()`).
4. **Live Sticker Maker, Interactive Shapes & Pattern Maker (`die-cut.ts`, `shapes.ts`, `pattern-math.ts`):**
   - Sticker Maker (`512×512`): Equal-radius `14px` close + 2-pass Felzenszwalb exact squared-EDF (`< 3ms`) with `14px` `#FFFDF9` vinyl contour inside `64px`-padded `384×384` bounds (`<= 2.0×` upscale cap, `>= 24` opaque px), and distinct **Plain** (`#FFFDF9` + warm rim), **Glitter** (warm gold `#FFE694` grain + bright star glints), and **Holo** (prismatic rainbow foil + diagonal sheen) finishes. Tool-aware hit-testing isolates Brushes from Stickers.
   - Shapes Tool (`shapes.ts`, `shape-trail-math.ts`, `shapes-popover.ts`, `shape-interaction.ts`): Supports `Drag | Trail` and `Fill | Outline` (`9` Play shapes / `12` Create / `13` Studio + curated stamps) with zero-jump tap preview (`0.085 * minDim`, `14px` latch) and deterministic denser `Trail` bursts (`opacity`, `rx`/`ry` wave, tilt & tint sparkle). In `coloring-converter.ts`, multi-channel RGBA Sobel extraction (`EDGE_GRADIENT_THRESHOLD = 28`) captures yellow/pastel/white strokes cleanly onto `#2B241D` coloring outlines.
   - Pattern Maker (`256×256`): Grid, Brick (`256×512`), Half-Drop (`512×256`), Kaleidoscope; max effective radius `<= 102px`; shares `dabSeed = rng.nextU32()` across wrapped edge stamps.
5. **1–4 ms CoW Touched-Tile Session Undo & Lazy Dab-by-Dab Movie Replay (`tile-undo.ts`, `tile-store.ts`, `rle-codec.ts`, `command-log.ts`, `replay-player.ts`, `replay-stroke-animator.ts`):**
   - `TileUndoManager` captures **per-arm** Copy-on-Write touched `128×128` `PBR2` RLE patches (`snapshotDryStrokeUndoArea`, avoiding bounding-box over-capture in symmetry modes; `UNDO_DEPTH_BY_TIER`: `25` Play / `40` Create & Studio, `24 MB` cap), grouped Shape Trail Undo (`beginShapeTrail` / `endShapeTrail`), Layer-reorder swaps, and L0–L3 scene deltas with zero command-replay stalls on Undo/Redo and clears active ripples cleanly.
   - Lazy Movie Replay decouples command replay from boot and Draw↔Color switching: `StudioCommand` logs (`REPLAY_MAX_OPS = 600`, auto-bakes oldest `300` past cap) load lazily into a `0×0` deferred `#replay-canvas` (`replay-ui-builder.ts`) with dynamic `18s` stroke pacing and `{ willReadFrequently: true }` staging checkpoints (`K = 10` / `20`, `max = 6`), using `ColoringCacheStore` to avoid SVG rebuilds.
---

## 3. Cross-Platform Pointer & Gesture State Machine (`src/input/`)

- `touch-state-machine.ts`: `CANDIDATE | DRAWING | PALM_REJECTED | GESTURE`.
  - Hardware `pen` priority + `400ms` cooldown suppresses concurrent touch (`PALM_REJECTED`).
  - Palm filter: `major >= 48 || area >= 2200` (ignoring `<= 1px` dummy geometry) or stationary bezel rest (`<= 16px`).
  - `32ms` candidate buffer: `< 32ms` tap commits dot/stamp on `pointerup`; `pointercancel` drops buffer cleanly; widened 2-finger grace (`300ms`/`36px`) escalates cleanly to `GESTURE` across **all** tools (including touch `bucket` & `eyedropper`) with focal-point pinch/pan (`1×..max(coverZoom, 2.0)` in Play, `1×..4×` in Create/Studio) and up to `5` simultaneous co-draw fingers.
  - **Active-Stroke Toolbar Lock:** `dataset.strokeActive = 'true'` blocks stray wrist clicks on rails during active strokes.
- `pointer-controller.ts`: rAF-coalesced `extendStroke` queuing (flushed synchronously on up/cancel/gesture to eliminate mobile drag backlog in symmetry & heavy brushes), interactive `Drag | Trail` Shape handlers (dispatched ahead of sticker hit-testing whenever a Shape is armed so trails sweep freely over placed stickers), Android 0ms post-stroke `bindTactileButtonTap` with shell-scoped `shellGhostClickGuards` (suppressing synthetic ghost-clicks within `40px`/`450ms` after layout-shifting popover updates while allowing keyboard `detail === 0` and mouse activation) + `#canvas-stage`-scoped `28px` edge `touchstart` `preventDefault()`.
