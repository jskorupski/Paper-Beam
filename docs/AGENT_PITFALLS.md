# Agent Domain Pitfalls & Do/Don't Reference

Known regressions and browser/hardware quirks grouped by subsystem. Scan the section matching your task before editing.

---

## 1. Canvas, Brushes & Rendering (`GPU-FBO-01`, `FLICKER-ZERO-01`)

- **Do not** stamp per-dab scratch canvases with `destination-in` + `drawImage(scratch)` inside hot brush loops (~700 FBO switches/stroke). Stamp bounded pre-tinted pattern tiles (`MAX_TINTED_TOOTH_TILES = 16`).
- **Do not** set `{ willReadFrequently: true }` on GPU-composited L1 paint layers; isolate pixel readbacks (`getImageData`) onto short-lived staging canvases.
- **Do** guard newly used `CanvasRenderingContext2D` methods (`typeof ctx.fillRect === 'function'`) in `src/render/*` so Node Vitest mock contexts stay safe.
- **Do not** clamp `resolveDisplayBackingScale` lower bound to `>= 1` on 4K/ultrawide displays (`DISPLAY_MAX_PIXELS = 2_200_000` (`2.2 MP`) in `viewport-canvas-math.ts` requires `< 1` scale to avoid CSS aspect stretch).
- **Do** call `hibernateStackL1Op`/`wakeStackL1Op` around Movie Replay and guard `releaseCanvas` / `clearRegionMaskCache` for lightweight unit mocks during `rotation-expansion.ts` staging allocation.
- **Do not** vary `imageSmoothingQuality` between live stroke previews and committed renders; compute integer display dirty rects first and expand inverse-projected `dirtyLogicalRect` by `+4px` so Skia's bicubic filter never leaves RGB seam drift on `scaleX < 1` phones.
- **Do not** block `ReplayPlayer` intermediate frames with unclipped full-canvas redraws (`fastPreview: true` + `dirtyLogicalRect`, followed by one final settled `renderFrame(null, false)` on pause/finish/seek). Inspect Playwright `trace.zip` screencast wall-vs-frame timestamps if `toHaveScreenshot` stalls under SwiftShader.
- **Never** stroke semi-transparent `drawInsetPaperBorder` during partial `displayDirtyClips` frames (skipping outer-mat clear causes 120Hz alpha buildup along inset edges), and **never** pre-fill non-inset full-frame backdrops with `#FCF9F2` cream paper (always fill with `matBgColor` and clip sub-threshold gaps to `sheetRect`).
- **Do** pass pre-advance `prevArcDist` and unswept `committedSegIdx..` points into `snapshotDryStrokeUndoArea` on dry `spiral` extend/end so rotating spiral arms never leave uncaptured tiles behind on Undo or Cancel.
- **Do** key `getStarryTintedLineArt` (`l2-starry-tint`) per `CanvasSurfaceRegistry` with `lineArtVersion` invalidation, wrap `registry.allocateCanvas` in `try/catch` for graceful OOM fallback, and release via `disposeStarryInkTintCache(registry)`.
- **Never** run `eraser` or `destination-out` live stroke previews directly onto the `{ alpha: false }` display canvas when `l1-preview-scratch` is `null` (punching transparent holes turns an opaque display surface solid black).
- **Do** call `cancelShapeTrail()` on `pointercancel` or armed `Studio -> Play` downgrades (restoring L1 from `dryBackupCanvas`, popping recent trail commands via `history.popRecentCommands`, and releasing the backup surface), and keep all `SCENE_STAMPS` `pathData` subpaths closed (`Z`) so Fill mode never renders open silhouettes.
- **Do** expand `brick` (`256×512`) and `half_drop` (`512×256`) tiles onto cached canvases in `pattern-bucket-fill.ts` (`getExpandedPatternCanvas`, cleared via `disposeExpandedPatternCaches()`, invoked by `disposePatternWetCaches()` in `pattern-wet-compositor.ts`), and pass pre-computed `Math.ceil(jitterR) + 1` as the `3×3` wrap cull margin in `stampPatternTileDab` so `102px` jittered dabs never clip across tile seams.
- **Do** clip `fold_6`/`fold_8` radial cutouts with a `+4px` circular outer margin (so outer-edge punches break cleanly through the rim), scale scissor slit widths proportionally to `targetSize`, and run 1-pass `alpha = 24..95` AA fringe cleanup in `pruneDetachedCutoutScraps`.

---

## 2. iOS, Safari 27.2 & Touch/Pointer Lifecycle (`IOS-TOUCH-PALM-01`, `IOS-PWA-EDGE-01`)

- **Never** calibrate `PALM_MAJOR_AXIS_PX` below `108` (`area 9000`): iOS WebKit reports `PointerEvent.width/height = 2 * UITouch.majorRadius ≈ 44–72 CSS px` for normal finger taps.
- **Do** normalize coalesced and primary pointer timestamps into `performance.now()` (`Safari 27.2` emits OS-uptime `~8e11` timestamps on pointer events alongside `performance.now()` + `(0, 0)` on `lostpointercapture`).
- **Never** commit `(0, 0)` on `touch`/`pen` `lostpointercapture`; commit `mouse` `lostpointercapture` at `lastClientPos`.
- **Do** route all timed press-and-hold triggers (`0.8s` Tier, `1.5s` Gallery Delete, `2.0s` Parent Gate) through `src/input/hold-ring.ts` (`bindTimedHoldPointer` / `attachHoldInterruptListeners`) so `window.blur`, `visibilitychange(hidden)`, `lostpointercapture`, mid-hold `strokeActive`, hidden ancestors, and `> 28px` drift always cancel cleanly without leaving `.is-holding` or timers stuck.
- **Do** gate `#ios-top-edge-guard` strictly inside `@media (display-mode: standalone)` + `@supports (-webkit-touch-callout: none)` in `desk-color-tray.css` (print override in `a11y-dark-hc-and-print.css`) with high-specificity `body #app-shell` top padding so Android Chrome and browser tabs remain unaffected. Note iOS caches manifest/status-bar metadata at Add-to-Home-Screen install time until removed and re-added.
- **Do** test iPad mini Safari browser-chrome heights (`744×1010`, `1133×630`) alongside standalone presets (`744×1133`, `1133×744`).

---

## 3. CSS, Responsive Layout & Popovers (`TOPBAR-STABILITY-01`, `CLIP-GUARD-01`)

- **Never** lay out `#top-calm-bar` with `justify-content: space-between` or `minmax(0, 1fr) auto minmax(0, 1fr)` while `#compact-top-context` mounts dynamically (`minmax(0, 1fr)` lets `.top-group-right` overflow leftward onto `#btn-clear-trigger`); use `grid-template-columns: auto auto minmax(0, 1fr)` + `.top-group-right { justify-self: end }` so `#btn-undo`, `#btn-redo`, and `#btn-clear-trigger` maintain `dx = 0` with zero collisions.
- **Do** keep JS viewport orientation predicates (`h >= w` in `a11y-focus-helpers.ts`, re-exported by `desk-toolbar.ts`) and phone-landscape media queries (`(max-width: 699px) and (orientation: landscape), (max-height: 450px) and (orientation: landscape)`) aligned with CSS `(orientation: portrait)`, publish live `--paint-dish-height` (`syncPaintDishHeightVar` in `studio-pref-resolvers.ts`) so bottom popovers/drawers clear 2-row Paint Dishes on `1024px` tablets, and never reference undefined CSS tokens (use `--espresso-ink`, `--terracotta-text`, `--shell-pad-top`).
- **Do not** rely solely on `%`-based max-widths (`min(440px, 100%)`) inside `position: absolute` popovers (`max-content` layout collapses width wrong unless constrained via outer bounds; `agent-harness.ts` enforces `popover-dead-space <= 100px`).
- **Do** keep timed-hold `.hold-border-ring` children at `inset: 0` (no negative inset) so `element.scrollWidth === clientWidth` on narrow phones.
- **Do** keep `.desk-popover { overflow: hidden }` and place `explicit-scroll` + `data-allow-scroll="y"` on inner scroll grids (`#shapes-popover-grid`, `.gallery-grid`), keep `.brush-popover > .tray-head { flex-shrink: 0 }` so `.brush-scroll-body` scrolls without triggering `panel-vscroll`, and set explicit fixed 2-row grid heights + paging (`grid-template-rows: repeat(2, ...)`, `min-height`) on `.brush-pattern-grid` (never `aspect-ratio: 1/1` in CSS grids) so rows never overlap or grow `#brush-popover` on `320×568` iPhone SE or `844×390` landscape.
- **Do** clamp open `.visual-dialog` / `.gallery-dialog-card` heights using `100dvh` so rotating portrait↔landscape while open never pushes close/action buttons offscreen.
- **Do** remember `src/styles/concentric-radii.css` imports last in `main.css` (place mobile radius/padding overrides inside its `@media` blocks), keep `index.html <= 45,000 bytes` (inject repeated SVG `<use>` markup via `desk-tool-grid.ts` and mount heavy dialogs lazily via `studio-dialog-shells.ts`, `gallery-shell-and-toast.ts`, `parent-gate-view.ts`, and `replay-ui-builder.ts`), and split modal/craft styles across `modals-and-studios.css`, `dialogs-and-install.css`, `gallery-replay-parent.css`, `craft-studios.css`, and `sheet-chooser-and-mirror.css` so every stylesheet stays well under `800` lines.
- **Do** isolate persistent modifier classes (`.modifier-active`, `data-symmetry-active`, `.modifier-badge`) from `.popover-open` in `syncDeskPopoverTriggers`, preserve active `.paper-chip` contrast against Dark Mode overrides, and keep `.paper-viewport-grid { gap: 0 }` with `:not([hidden])` margins on Pan Rails + `.paper-mat { contain: layout style }`.
- **Do** unhide BOTH `#pan-rail-h` and `#pan-rail-v` in `PanRailController.sync()` before measuring `trackSpanH` (`trackH.clientWidth`): reading `trackH` while `#pan-rail-v` is still hidden measures the unshrunk grid width and misaligns horizontal thumb travel.
- **Do** include the desktop floating `Mix` panel (`#tier-color-controls`) in `dismissOpenDeskPopoverIfAny` / `shouldSuppressCanvasTap` alongside `suppressedTouchPointers` so tapping or 2-finger landing on the canvas to dismiss `Mix` never leaves a stray mark.
- **Do** distinguish `'phone-portrait'` (`8` cards) vs `'phone-landscape'` (`12` cards) viewport classes (`resolveViewportClass()` in `studio-app-helpers.ts`, used by `studio-app.ts`) so `PatternPickerPopover` refreshes `pageSize` on phone rotation, and guard modal commits (`FoldStudioModal`, `PatternStudioModal`) with `dialog.open` + re-entrancy locks while surfacing craft limits (`40`-sticker cap, `<24px` custom sticker) via `#studio-info-toast`.

---

## 4. Async State, IndexedDB & Rotation (`SAVE-COMPAT-01`, `CANVAS-VIEWPORT-01`)

- **Never** mutate `#crayon-rack` swatch DOM synchronously on active click while `shellGhostClickGuards` / tactile tap handlers settle; update `.active` and `aria-pressed` in place.
- **Do** guard `persistCommand` / `persistUndoRedoOrReorder` post-write `scheduleSnapshotSave` with `flushingCount === 0 && snapshotEpoch === startEpoch` so background writes cannot cancel an explicit `flushSnapshotNow` on Gallery/Replay opens.
- **Do** measure artboards against the invariant `.paper-viewport-grid` (not pan-rail-shrunk `.paper-mat`), reset zoom (`applySmartInitialCamera`) and pre-sync `#folio-header` HUD flags before `resolveScreenMatchedSheetDims()` on `+ New -> Blank` / coloring-page switches, guard async sheet loads with `isLoadingSheet()`, and debounce window / `visualViewport.height` resize sync while `zoom <= 1.01` so `#btn-desk-zoom` toggles never race rotation expansion.
- **Never** write transient rotated dimensions/thumbnails into IDB or `prefs` while `hasPendingRotationOrigin()` is active: route `persistSceneMetaOnly` and `rememberActivePointer` through `getPersistSnapshotSource()`, return early from `flushSnapshotNow`, and clear stale `lastActiveWidth`/`lastActiveHeight`/`lastActiveColoringSheetId` when deleting the active artwork.
- **Do** crop outer empty margins (`computeOccupiedContentRect` in `rotation-snapshot.ts` with `padPx = 0`) before calling `computeExpandedArtboardForViewport` on active-drawing rotations, restore `RotationOriginSnapshot` on accidental tilt-backs before stroke commit, and keep portrait `animals-puppy` at `centerY: 750` (`portrait-layouts.ts`, positioning the puppy head near `0.34 * h` in `1200×1600`) with open `PN` (`fill="none"`) ground arcs for `artwork-audit.ts`.
- **Do** gate `willLockRegionAt`, `No Spill` locks, and Magic Bucket coloring walls on both Coloring sheet presence AND `lineArtVisible` (persisting `stayInsideLines` on fill commands so hidden L2 ink lines never trap live fills, `No Spill`, or Replay), and clear bucket ripple DOM animations on Undo/Redo/Clear.
- **Do** open/reload saved artworks on the topmost visible populated layer (`resolveRestoredActiveLayer`, falling back to Layer 1 on blank sheets), bind `Play` tier to the topmost visible populated layer (`resolveActiveLayerForTier`, not empty upper layers), shift `activeLayerIndex` to the highest remaining visible layer when hiding the active layer in `setLayerStyle` (unless all exposed layers are hidden), re-sanitize `activeLayerIndex` via `resolveActiveLayerForTier` on cross-tier Tile Undo/Redo (`performTileUndoOrRedoOnStack`), and clamp `Create` above 2 only when upper Studio layers contain pixels (`resolveEffectiveLayerCountForTier`).
- **Never** drop `referencedAssetIds` when undoing to `commandCursor === 0`: collect asset refs across `history.getAllCommands()` in `artwork-session.ts` and preserve existing IDs in `db-tile-ops.ts` unless `resetReferencedAssets: true` is passed on a fresh sheet. Validate complete `PBR1`/`PBR2` packet bounds (`isValidCompressedRgbaBuffer`) on backup import and wrap custom sticker/pattern decodes in `try/catch/finally` staging canvas teardown.

---

## 5. Tests, Artwork & Repo Guardrails

- **Do** use `waitForLayoutSettle` (2 `requestAnimationFrame`s) after toggling `#folio-header`, `#pan-rail-h`, `#sticker-studio-drawer`, or `#btn-phone-zoom` before measuring `getSheetClientRect()` or pixel hashes; wait until `getSymmetryGuideOpacity() < 0.01` (`~480ms` fade) before asserting pixel equality after Undo with Symmetry ON.
- **Do** run direct Replay checks BEFORE `convertDrawingToColoringPage()` forks an empty 0-command sheet; note `[data-shape-stamp="..."]` (not `data-shape-kind`) and `data-surprise-theme="animals|fantasy|nature|space"` selectors.
- **Do** check `wc -l <= 800` after `biome check --write`, use `grep -rn` (not `rg`), keep `playwright test <spec> --update-snapshots=all` (spec before flag), never use postfix `!` or `touch-action: manipulation`, and keep `AGENTS.md <= 14,000 bytes`.
