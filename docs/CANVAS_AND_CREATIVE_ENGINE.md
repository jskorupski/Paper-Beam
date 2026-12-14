# Canvas, Creative Engines & Multi-Touch Architecture

Deep-dive engineering spec for `src/core/*`, `src/render/*`, `src/input/*`, and `src/content/*`.

---

## 1. Layered Canvas 2D Pipeline & Memory Budget (`CANVAS-MEM-01`)

PaperBeam uses hardware-accelerated **Canvas 2D** (Metal on iOS Safari, Skia on Android Chrome) rather than WebGL to eliminate `webglcontextlost`, shader hitches, and `gl.readPixels` stalls during Flood Fill, Sticker die-cut trimming, Eyedropper sampling, and Outline Page extraction.

| Layer | Backing Size | Composition & Behavior |
| :--- | :--- | :--- |
| **L0 — Craft Paper** | `~0.25 MB` | Procedural 3-octave heightmap + `256×256` seamless grain tile (`warm_ivory`, `cold_press`, `kraft_tan`, `starry_midnight`) + neutral `overlay` emboss pass above L1. |
| **L1 — Paint Layer(s)** | `7.68 MB`–`23.04 MB` | Play `1`, Create `2`, Studio `3` layers at logical canvas resolution; Create/Studio opacity (`100%/70%/40%`) & Studio blend (`normal`, `multiply`, `screen`) via `SetLayerStyleCommand`. |
| **L2 — Coloring Line-Art** | `7.68 MB` + `<= 3.84 MB` | Anti-aliased outlines composited over L1 + `Uint8Array` (`<= 254` regions) or `Uint16Array` `regionMap` (`0 = wall`), cached in `coloring_cache` (`REGION_MASK_LRU_CAP = 12`, `MAX_REGION_MASK_BYTES = 16 MB`) with 1-byte alpha RLE. |
| **L3 — Vector Stickers & Cutouts** | LRU `<= 16` (active pinned `<= 32`) | `StickerInstance[]` referencing trimmed `<= 384×384` canvases with pre-baked `14px` drop shadows (zero runtime `shadowBlur`), compressed with `PBR2` at rest for custom cutouts. |
| **Display Composite Stage** | `<= 2.2 MP` (`~17.6 MB` w/ 2× WebKit double-buffer) | `viewport-canvas-math.ts`, `camera-viewport-ops.ts`, `stack-dirty-rect.ts`, and `display-compositor.ts` size `#studio-canvas` to `.paper-mat` via rAF-coalesced `ResizeObserver`, match `imageSmoothingQuality = 'high'` between live strokes and committed frames, batch multi-rect symmetry dirty bounds (`DirtyRectTracker`, `+4px` logical bleed, `FLICKER-ZERO-01`), preview zoomed/wet blends in `l1-preview-scratch`, and isolate `getImageData` onto temporary `{ willReadFrequently: true }` staging canvases. |

- **Sparse `WetTilePool` (`128×128` tiles, cap `192` = `12.58 MB`, `32`/`96`-tile symmetry warm reserve):** Active strokes check out only touched tiles via packed integer keys (`packTileKey`) and tool dab margins (`getWetTileDabMarginPx`), batch segment dabs per tile inside `stampDabBatch` (and outer-pass/inner-tile in `stroke-preview.ts`), roll back cleanly on `pointercancel`, and commit atomically on `pointerup`.
- **Teardown:** `CanvasSurfaceRegistry` enforces the `96 MB` peak cap, sets `width = 0; height = 0` and closes `ImageBitmap`s on eviction, and releases modal `Fold`, `Sticker`, and `Pattern` buffers on close.

---

## 2. Core Creative Algorithms (`src/core/*` & `src/render/*`)

### Deterministic Brush Engine (`spline.ts`, `brush-math.ts`, `brush-renderer.ts`, `advanced-brushes.ts`, `watercolor-compositor.ts`)
- **Geometry:** Pre-quantizes pointer inputs to `0.25px` before live rendering (`REPLAY-DET-01`); evaluates centripetal Catmull-Rom splines (`α = 0.5`) at fixed arc-length steps; seeds `mulberry32` per stroke & pointer slot. Brush sizes (`3–96px`) stay locked to canvas space across zoom levels so zoomed-in detail strokes always match zoomed-out line weights.
- **Zero-FBO-Switch Textured Brushes (`GPU-FBO-01`):** Crayon and Chalk stamp pre-tinted world-space `256×256` tooth tiles (`paper-textures.ts`, `MAX_TINTED_TOOTH_TILES = 16`, `0` FBO switches/dab). Marker stamps cached rotated `-35°` chisel nibs with non-commutative 2-pass glaze (`multiply` `0.22` + `source-over` `0.72`; white uses `'source-over'`).
- **Watercolor, Spray, Pattern, Magic, Fine Liner, Smudge, Eraser:**
  - **Watercolor (`watercolor-compositor.ts`):** Granulation wash (`multiply` `0.18` + `source-over` `0.30`) + seamless `2px` edge-strip neighbor sampling & capillary wet-edge backrun rim (`source-over` `0.42`, `0` `getImageData`), or a soft rimless wet-on-wet wash when Studio `Edge: Soft` is active.
  - **Pattern Brush (`pattern-wet-compositor.ts`):** Composites world-aligned `CanvasPattern` through `WetTilePool` (`source-in`) once per tile.
  - **Spray:** Dense pre-baked radial splatter sprites (`spacingFactor: 0.34`, `defaultAlpha: 0.84`, `0.42` center mist + 68 Gaussian speckles) or soft radial airbrush mist under Studio `Edge: Soft`.
  - **Rainbow/Glitter & Fine Liner:** 5-strand prismatic ribbon + hex sequins; velocity-tapered ink segments. Any dry brush (`Crayon`, `Chalk`, `Spray`, `Ink`, `Magic`) below `100%` opacity automatically routes through `WetTilePool` (`shouldUseWetTileComposite`) for single-pass uniform translucency with zero dab-overlap blotching.
  - **Smudge (`Strength`):** Per-dab deduplicated GPU `96×96` pickup transfer sampled every 2nd move dab (`spacingFactor: 0.38`) with `22%` blank-paper fade-out, smooth `0.10–0.72` linear blend strength (`computeSmudgeTransferAlpha`), and `0` readbacks.
  - **Eraser, Edge & Per-Tool Tuning:** `destination-out` on active L1 (`allLayers` in Play), **obeys Symmetry**, bypasses `No Spill` traps, protects L2 ink, and auto-reverts to `previousDrawingTool` on fresh sheets (`resolveFreshSheetTool`). `Play` locks `opacity = 1` and `brushEdge = 'sharp'`; `Create`/`Studio` remember `opacity` and Studio `Edge: Sharp | Soft` (`EDGE_SOFTNESS_TOOLS`: `marker`, `watercolor`, `spray`, `eraser`) per tool while hiding size on `SIZE_HIDDEN_TOOLS` (`bucket`, `eyedropper`) and hiding opacity on `OPACITY_HIDDEN_TOOLS` (`bucket`, `eyedropper`, `eraser`). Eyedropper reads via `1×1` `{ willReadFrequently: true }` staging canvas.

### Smart Coloring, Procedural Surprise & Rotation (`flood-fill.ts`, `region-mask.ts`, `coloring-rasterizer.ts`, `rotation-expansion.ts`)
- **Curated + Procedural `proc:v1` SVGs:** 36 curated templates + **Procedural Magic Surprise** (`src/content/procedural-coloring/`: **40 base subjects** across 4 themes, **12 habitats** in `backdrops.ts`/`backdrops-portrait.ts`, `bright|wink|giggle|starry` eyes, poses, `accessories.ts`), all authored in native `1600×1200` landscape (`svgBody`) and `1200×1600` portrait (`portraitSvgBody` in `portrait-layouts.ts`) via `selectColoringSvgForDimensions`. Procedural `proc:v1:...` (~50 B recipe IDs) pre-render to RAM during re-rolls and persist into `coloring_cache` (`COLORING_CACHE_MAX_ENTRIES = 24`) on first committed mark.
- **Mid-Drawing Rotation (`rotation-expansion.ts`):** Unmarked sheets re-orient natively. Marked sheets store a compressed `RotationOriginSnapshot` (restored losslessly if tilted back before a new stroke commits on `endStroke`) and crop empty outer margins (`computeOccupiedContentRect` with `padPx = 0`) before calling `computeExpandedArtboardForViewport` (`<= 2.4 MP`), persisting `coloringLayout` in metadata and backups with a `scale = 1` fixed point on repeated flips.
- **Region Map, Bucket Fill, No Spill & Outline Page:**
  - `regionMap`: barrier `alpha >= 96`, 4-connected labeling (`< 12ms`), `8px` spiral outline snap, `willLockRegionAt(x, y)` snapshot guard.
  - **Magic Bucket:** O(1) region fill with **2px wall-only dilation** (`regionMap === 0` strictly → `0%` bleed) using `'source-over'` (GPU fast paths for solid fills & `pattern_fill`), **always obeying coloring outlines** even when brush `No Spill` is OFF. Freehand fill composites L1 over white `[255,255,255]`, closes `1px` `alpha >= 48` gaps, and writes via `destination-over` (blank) or `replaceOpaque` (solid).
  - **No Spill:** Per-stroke 1-bit `regionMaskCanvas` (`destination-in` per wet tile at 120Hz) + shimmer/bump cue (`#icon-stay-inside` / `#icon-stay-inside-off`).
  - **Outline Page (`coloring-converter.ts`):** Multi-channel RGBA Sobel (`EDGE_GRADIENT_THRESHOLD = 28`) + morphological close (`r=3` dilate, `r=2` erode) forked onto a fresh L2 coloring sheet.

### Folded Paper Cutout, Live Symmetry, Stickers, Shapes & Patterns
- **Paper Cutout (`fold-math.ts`, `fold-renderer.ts`, `cutout-craft.ts`):** `768×768` folded wedge centered/zoomed (`computeFoldWedgeViewTransform`), dashed terracotta creases, edge snap, corner phone PiP; supports `2/4/6/8-fold` & `4/6-panel` Accordion plus Studio **Solid Paper**, **Glitter**, and **Metallic Foil** (`solid|glitter|foil`). Play offers `58px` punches; Create+ add `S:38`/`L:62` toggle & Scissors (`36px` above-finger offset on phones, `18px` safety slit). Single `>= 12%` spine component check prunes detached scraps into falling confetti before crease-hinge Unfold (`Reduced Motion` crossfade) produces a `StickerAsset`.
- **Live Symmetry:** `D_n` (`mirror_x/y`, `quad`, `radial_6/8/12`), `C_n` (`pinwheel_6/8`), and `spiral` copy strokes deterministically (`seed ^ (k * 0x9E3779B9)`) using static trig LUTs (`RADIAL_3/4/6_TRIG`, `PINWHEEL_8_TRIG`) and batched dashed guide paths (`SymmetryGuideFadeController` smooth fade in/out during active symmetric marks).
- **Stickers & Die-Cut EDF (`die-cut.ts`, `sticker-layer.ts`):** `512×512` drawing buffer -> `14px` close + 2-pass Felzenszwalb exact squared-EDF (`< 3ms`) -> `<= 384×384` trimmed vinyl sticker (`14px` border, `64px` margin, `<= 2.0×` upscale, `>= 24` opaque px) in **Plain** (`#FFFDF9`), **Glitter** (`#FFE694`), or **Holo** finishes.
- **Shapes (`shapes.ts`, `shape-trail-math.ts`, `shape-interaction.ts`):** Play defaults to `Trail` (`+ Stamp`, shared 3-pebble `S|M|L` size); Create upgrades to center-out `Grow` (`+ Trail`, zero jump past `14px` latch; taps stamp); Studio adds freeform `Box` (`Grow | Box | Trail`). All support `Fill | Outline`, `9/12/13` shapes + `0/6/12` stamps, active Symmetry on `Trail`/`Stamp` (with mirrored bounds & multi-arm CoW undo), dashed live preview box, and `#shape-active-pill` disarm.
- **Patterns (`pattern-math.ts`, `pattern-renderer.ts`):** `256×256` tile in `Grid`, `Brick` (`256×512`), `Half-Drop` (`512×256`), and `Kaleidoscope` (max brush effective radius `102px`, shared `dabSeed` across wrapped stamps).

### `1–4ms` CoW Tile Undo & Lazy Movie Replay
- **`TileUndoManager` (`tile-undo.ts`, `tile-store.ts`, `rle-codec.ts`):** Per-arm CoW `128×128` `PBR2` RLE snapshots (Play `25` / Create & Studio `40` depth, `24 MB` cap); defers dry-stroke capture to `endStroke` via GPU backup (`peerCommittedOnLayer` multi-touch cancel safety); batches chunked readback atlases; groups Shape Trails (`beginShapeTrail`/`endShapeTrail`), layer-reorder swaps (`swapCanvasIds`), and L0–L3 scene deltas; clears bucket ripples cleanly.
- **`ReplayPlayer` (`replay-player.ts`, `replay-stroke-animator.ts`, `command-log.ts`, `replay-trim.ts`):** Decoupled from O(1) boot/sheet switching via `0×0` deferred `#replay-canvas`. Appends up to `REPLAY_MAX_OPS = 4000` commands (`REPLAY_BAKE_COUNT = 2000`) + `{ willReadFrequently: true }` checkpoints (`max = 6`, `stride = 10` / `20`), dynamically paces playback over ~`18s`, cancels stale seeks via epoch tokens, truncates undone tails on subsequent edits, trims post-clear history cleanly while keeping in-session Undo rescue, and gates legacy logs below `CURRENT_REPLAY_VERSION = 2` without altering saved pixels.

---

## 3. Pointer Lifecycle & Multi-Touch State Machine (`src/input/`)

- **`TouchStateMachine` (`touch-state-machine.ts`):** `CANDIDATE | DRAWING | PALM_REJECTED | GESTURE`.
  - Hardware `pen` priority + `400ms` touch cooldown; palm filter `major >= 108 || area >= 9000` (`PALM_MAJOR_AXIS_PX`, `PALM_AREA_PX2`, tolerating WebKit's `44–72px` normal finger boxes) and stationary `<= 16px` bezel rest rejection.
  - **Multi-Touch Age Split:** `Play` (`pinchZoomEnabled: false`) allows 5-finger drawing (`2`-finger pan only when explicitly zoomed). `Create`/`Studio` buffer `44ms`/`9px` and trigger immediate `2`-finger pinch takeover (`gestureLockActive`) if a 2nd finger lands before `220ms` / `44px` travel, ignoring stray palm grazes on long strokes (`>= 220ms` or `>= 44px`).
  - **`PinchGestureController` (`pinch-gesture-controller.ts`, `viewport-canvas-math.ts`):** `solveAnchoredPinchPan` locks initial focal point, blends `1.00..1.06×` mat padding, snaps `< 1.04×` releases back to `1×`, locks Pan Rails (`PanRailController.setGestureActive`) mid-pinch, and sets `data-stroke-active="true"` on the shell during active painting pointers.
- **`pointer-controller.ts`:** Normalizes coalesced & primary timestamps into `performance.now()` (`normalizeCoalescedTime` rejects Safari 27.2's `~8e11` OS-uptime epochs), guards `lostpointercapture` at `(0, 0)` on touch/pen while committing mouse at `lastClientPos`, runs `#studio-canvas` `touchmove` `preventDefault()` + `#canvas-stage` `28px` edge `touchstart` defense, coalesces strokes & pinch batches per rAF, and dispatches Android `0ms` taps via `bindTactileButtonTap` + `shellGhostClickGuards`.
