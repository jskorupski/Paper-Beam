# Core Interaction Philosophy, Mobile IA & Cross-Feature Rules

Authoritative interaction contract for **Paperbeam**, synthesized from industry benchmarks in children's creative apps (*Toca Boca*, *Procreate Dreams* / *Looom* tactile workspaces, *Sago Mini*, *Crayola Create & Play*, *Khan Academy Kids*) and Paperbeam's 5.5–9 age-scaling architecture. Every UI change, brush update, or craft feature MUST obey this specification.

---

## 1. Slim Desk Bar Information Architecture

### `IA-MODE-PURITY-01` & `UNIFIED-SHEETS-01`: Unified Sheets + Single New Sheet Chooser (`[Sheets ▾ | + New]`)
- All artworks—both blank drawings and coloring templates—share **one unified Sheets mental model** (`#sheets-nav-pill`: `[Sheets ▾ | + New]`), eliminating dual hidden notebook modes and duplicate `Pages` navigation (`0` mode-tab bloat).
- Tapping `+ New` (from Top Bar `#btn-quick-new-sheet`, Sheets Ribbon `#btn-ribbon-new-sheet`, Craft `#btn-new-sheet`, or Gallery `#btn-gallery-new`) opens `#coloring-picker-dialog` (**New Sheet**), displaying uniform quick-scroll cards:
  1. **`Blank`** (`[data-sheet-choice="blank"]`): creates a fresh screen-matched blank sheet (and auto-reverts non-marking tools like Eraser to the child's previous painting brush via `resolveFreshSheetTool`).
  2. **`Magic` Surprise Shelf** (`[data-sheet-choice="random"]` + 4 themed `[data-surprise-theme]` cards): opens an age-scaled procedural illustration (**40 base subjects across 12 habitats**) with native portrait (`1200×1600`) or landscape (`1600×1200`) composition matching the viewport (`1×` fit-all + floating `#btn-surprise-reroll`).
  3. **All 36 Coloring Templates** interleaved across all 6 themes in a single-scroll grid, likewise composed natively in portrait on phones and landscape on tablets/desktops.
- Switching between any existing blank or coloring sheets uses `#sheets-ribbon-popover` (`Now` / `Last` / `All (N)` Gallery) with eager `WarmNotebookCache` / `256×256` tile persistence. In `Studio` tier, `#layers-popover` exposes a top locked **Ink Lines** row (`#btn-toggle-lineart`) to inspect painted areas underneath without deleting the coloring lines, and Craft Box **Outline Page** (`#btn-drawing-to-coloring`) extracts outlines via multi-channel RGBA Sobel detection onto a fresh coloring sheet with a confirmation toast (keeping the original art saved in `Sheets ▾`).

### `IA-BUCKET-SEPARATION-01`: Strict 4-Bucket Mental Model
Every control belongs to exactly one of four child-understandable buckets:
1. **Sheet Navigation & Creation (`[Sheets ▾ | + New]`)**: Top-left **Peek Sketchbook Ribbon (`#sheets-nav-pill`)** provides 1-tap `New` (**New Sheet** chooser: Blank, `?` Surprise, or 36 Coloring Templates) and a quick `Sheets ▾` dropdown showing `"Now"` and `"Last"` thumbnails plus `All (N)` Gallery access.
2. **Paint & Transform Dock (`Color`, `Active Brush ▾`, `Eraser`, `Stickers`, `Craft`)**:
   - Phones (`<= 699px` portrait or `<= 450px` landscape height) render a **1-row 5-button Slim Dock** (`>= 44×44px`, `>= 6px` gap).
   - Tablets (`>= 700px` width & `>= 451px` height) keep the spacious left Tool Rail + bottom Ceramic Paint Dish.
3. **Add-On Craft Makers & Sheet Modifiers**:
   - **Stickers** (`#sticker-studio-drawer`): 1-tap docked half-sheet drawer (`Pack` in Play; `Pack` / `Make Own` in Create+) with framed `Plain | Glitter | Holo` die-cut finish pills keeping the live canvas visible & interactive above/beside it (`>= 41%` canvas visibility on portrait phones).
   - **Craft (`#paper-popover`)**: Opens Cutout (`#fold-studio-dialog` Punch-only `4-Fold` default in Play; `Snip` scissors + `S`/`L` punch in Create+; **Solid Paper**, **Glitter**, and **Metallic Foil** craft finishes in Studio), Interactive Shapes (`Trail | Stamp` with `Trail` default in Play, `Grow` in Create, `Box` in Studio, `Fill | Outline`, 9 Play shapes / Create+ adds 3 shapes + Scene Stamps; `#shape-active-pill` disarms; armed shapes take pointer priority over stickers so trails sweep across stickers without hijacking), Mirror Symmetry (`Create+` adds extra axes), Pattern Maker (`Create+`), **Outline Page** (`Studio`), Paper Stock (`Ivory`, `Cotton`, `Kraft`, `Midnight`), `+ New`, and `Clear`. Tablets also mirror Cutout/Shapes/Mirror/Patterns pills inside `#folio-header`.
4. **Desk Utilities (`#desk-menu-popover`)**:
   - Tier switcher (`0.8s` hold / modal), Zoom (`1× / 1.35× / 2×`), Layers (`Create+`), Sound toggle, Parent Lock (`2.0s` hold), inline Replay (`> 430px` phones + all tablets, or inside Desk `<= 430px`), and Gallery fallback (`#btn-desk-gallery` on phones + `#btn-gallery` inside `#sheets-ribbon-popover`).

### `IA-EARLY-READER-01` & `UI-ICON-STD-01`: Standard Action Icons + Dual Visual Signposting
- Primary controls pair crisp multicolor craft SVG silhouettes (`src/content/ui-tool-icons.ts`, `src/content/ui-icons.ts`) with calm 1–2 word labels (`Draw`, `Color`, `Undo`, `Redo`, `Desk`, `Stickers`, `Craft`, `Add to Page!`) plus complete `aria-label` accessibility metadata.
- **`UI-ICON-STD-01` (Universal Mobile Action Semantics):** Popovers and live drawers use `#icon-check` (`✓`, `.done-pill-btn`) to accept/finish; blocking modal dialogs and destructive cancel actions use `#icon-close` (`×`, `.modal-close-btn`); zoom toggles `#icon-zoom` (`+`) ↔ `#icon-zoom-out` (`-`); layers & Ink Lines use `#icon-eye-open` / `#icon-eye-off` and `#icon-chevron-up` / `#icon-chevron-down`; Clear Confirmation shows `#icon-clear-broom`; and Parent Settings uses `#icon-upload` (Restore) and `#icon-refresh` (App Update).

---

## 2. Mobile Canvas Headroom & Chrome Budgets

- **`MOBILE-CHROME-BUDGET-01`**:
  - On portrait phones in clean freehand `Draw` state and during sticker selection (`<= 699px`), `#folio-header[data-has-phone-hud="false"]` collapses to **`0px`** (`display: none`). Contextual outside-canvas HUD pills (`No Spill: ON/OFF`, `Fit All / 1.35× / 2×`) render **only** when a Coloring Template or Zoom is active, while sticker delete floats cleanly as `#btn-sticker-delete` in the top corner of `.paper-mat` (`0px` canvas shift).
  - Top bar clearance from safe top to paper edge satisfies **`canvasTop - safeTop <= 72px`** in clean phone `Draw` state (`<= 116px` when active outside-canvas `#folio-header` is visible, with zero canvas occlusion).
- **`MOBILE-CANVAS-AREA-01`**:
  - Clean freehand phone portrait maximizes vertical paper headroom (`aspect-aware stageAreaRatio` floor and generous visible artboard height across `320×568` iPhone SE, `360×800` Android, `390×715`/`390×844` iPhone 13 Pro, `412×783`/`412×915` Galaxy S24 Ultra, and phone landscape).
- **`PANEL-OVERFLOW-01` & `SCROLL-THEME-01`**:
  - No popover, drawer, menu, button label, or modal dialog may display horizontal scrollbars, unintended vertical scrollbars, or clipped button labels (`scrollWidth <= clientWidth + 2`) on any target viewport.
  - Explicit vertical scrollers (`#coloring-pages-grid`, `#sticker-gallery-grid`, `.gallery-grid`, `.parent-gate-body`, `.box-scroll-body`, `.brush-scroll-body`, `#sticker-own-pane`, `.fold-studio-body`, `.pattern-studio-body`) MUST declare `data-allow-scroll="y"` and render themed high-contrast kid-friendly scrollbars (`src/styles/scroll-policy.css` with `--scrollbar-thumb` / `--scrollbar-track`, `@supports not (scrollbar-color: auto)` WebKit fallbacks, `prefers-contrast: more` overrides, and scrollability edge shadows/fade hints).
- **`CORNER-RADIUS-01`**:
  - All nested rectangular buttons, CTAs, cards, and canvases enforce concentric corner radii (`innerRadius <= outerRadius - padding` via `src/styles/concentric-radii.css`, verified across all states by `auditPanelsScrollAndRadii`), never exceeding parent radius.

---

## 3. Core Cross-Feature Rules (`INTERACT-01` through `INTERACT-14`)

| ID | Rule Name | Normative Behavior |
| :--- | :--- | :--- |
| **`INTERACT-01`** | **Free-Sweep Coloring Eraser** | Eraser **always bypasses Stay-Inside-Lines region trapping** (`lockedRegionId = 0`, `clipMask = null`) and **ignores active Symmetry** (`symmetry = 'none'`) so children can sweep away stray paint anywhere on the page while **protecting L2 coloring outlines** (eraser never erases coloring book line-art). Radial eraser core uses solid interior falloff (`0.72 * radius`), and opacity sliders/presets hide when Eraser is selected. In `Play` tier, Eraser cleanly erases across **all visible L1 layers** (`eraseAllLayers = true`, retaining wet tiles across layers so hidden multi-layer strokes imported/downgraded from Create/Studio never feel un-erasable!). |
| **`INTERACT-02`** | **Wet-Tile Cancelable Eraser** | `BRUSH_SPECS.eraser.isWetComposite = true` routes live eraser strokes through sparse `WetTilePool` (`destination-out` compositing cleanly on commit). Cancelled or palm-rejected strokes roll back cleanly leaving **`0` eraser holes**. |
| **`INTERACT-03`** | **Orientation-Matched Sheets, Rotation Expansion & Pan Rails** | `#studio-canvas` fills `100%` of `.paper-mat` (`padding: 0` on phones; tight craft-paper perimeter margins on desktop/letterboxed sheets). Blank sheets and fresh curated/procedural coloring pages open natively in portrait (`1200×1600`) on upright phones and landscape (`1600×1200`) on tablets/desktops at `1×` zoom with zero pan-bar clutter. Rotating a sheet mid-drawing (`hasUserMarks`) calls `computeExpandedArtboardForViewport` (`<= 2.4 MP`) to center existing art inside paintable outer whitespace (`regionMap > 0`, paintable even with `No Spill: ON`), while legacy mismatched saves or explicit zooms expose sleek `22px`/`26px` concentric `#pan-rail-h`/`#pan-rail-v` Pan Rails (`resolvePanRailLayout`), `Fit All` <-> `Fill` (`#btn-phone-zoom`), and bounded 2-finger pinch/pan. |
| **`INTERACT-04`** | **Tap-or-Hold Opaque Sticker Selection & Zero Brush Hijack** | Any placed L3 Sticker or Paper Cutout exposes 4 corner **Scale handles** (`0.35×..3.0×`), 1 top lollipop **Rotate handle** (scaled by `displayScale` for `>= 44px` CSS targets), and a zero-shift floating corner Trash button (`#btn-sticker-delete`) inside `.paper-mat`. Quick stationary taps (`< 10px` travel) or holds (`>= 280ms`) on an **opaque pixel** (`alpha >= 32`) of an unselected sticker select/grab it in both Draw and Color modes (even when the Stickers drawer is closed), while dragging immediately (`>= 10px`) paints/fills smoothly on L1 beneath with zero brush hijack; tapping outside deselects without dropping a stray paint dot. |
| **`INTERACT-05`** | **Clean Export Without Transient Overlays** | `captureSnapshotBuffers()` and `renderCleanForExport()` render with `includeTransientOverlays = false`, stripping sticker selection outlines/handles, symmetry guide lines, and bucket-fill ripples from saved thumbnails, PNG exports, and prints. |
| **`INTERACT-06`** | **Multi-Layer RLE Checkpoints** | RLE Undo/Replay checkpoints capture `layerIndex` plus `extraLayers` across all paint layers so Undo across Clear Sheet, Play all-layer Eraser, or Create/Studio multi-layer switches restores bit-identically without cross-layer corruption or size mismatch errors. |
| **`INTERACT-07`** | **Eager DB Replay Sync** | `DrawingStudioDB.appendReplayCommand()` persists `width`, `height`, `layerCount`, and `paperId` eagerly, and `ArtworkSessionController` hydrates **all** custom stickers and patterns (even `trayVisible: false` L3 cutouts) plus exact truncated command logs on Undo/Redo/Reload. |
| **`INTERACT-08`** | **Movable/Scalable L3 Cutout Craft** | Paper Cutout Studio (`#fold-studio-dialog`) displays an enlarged live unfolded snowflake/origami preview alongside `"1. Fold Style"` (`4-Fold` Play default), `"2. Craft Punch"` (Play) / `"2. Punch or Snip"` (`Create+`), `#fold-status-hint` live guidance, and `"3. Paper Color"`. `"Add to Page!"` converts the clipped unfolded paper cutout (`clipPoly` enforced per fold wedge) into a crisp non-tray L3 `StickerAsset` (`trayVisible: false`) placed auto-selected so children can drag, scale, and rotate their craft! |
| **`INTERACT-09`** | **Starry Midnight Lineart Contrast** | When Coloring Book is active on `starry_midnight` dark blue paper, L2 coloring ink is tinted to warm parchment (`#EAE3D2`) via scratch canvas so outlines stay vivid and crisp. |
| **`INTERACT-10`** | **Pattern Active Indicator** | When Pattern Brush (`pattern_brush`) or Pattern Fill is armed with a custom/starter pattern, the active tool button renders a distinct `.pattern-active` indicator ring and badge dot. |
| **`INTERACT-11`** | **Single-Popover Exclusivity** | Opening any anchored popover (`#color-tray-popover`, `#brush-popover`, `#paper-popover`, `#desk-menu-popover`, `#layers-popover`, `#shapes-popover`, `#symmetry-popover`) immediately closes sibling popovers, and tapping canvas/Close/Esc dismisses cleanly. |
| **`INTERACT-12`** | **Active-Stroke Toolbar Lock** | While one or more painting pointers are down (`data-stroke-active="true"`), toolbar & orientation buttons lock against accidental palm taps without interrupting stroke commit/cancel. |
| **`INTERACT-13`** | **Tier Non-Destructive Downgrade** | Downgrading `Studio -> Create -> Play` preserves every painted pixel, cutout, and sticker; clamps unsupported symmetry (`symmetry = 'none'`) cleanly; and binds `activeLayerIndex` to the topmost visible layer. |
| **`INTERACT-14`** | **Undoable Craft Actions** | Shapes, Scene Stamps, Cutouts, Stickers (`place`/`transform`/`delete`), Pattern Fills, Coloring Page changes, Paper Stock changes, and `Clear` all push discrete `StudioCommand` entries onto the single Undo/Redo timeline. |

---

## 4. Canonical Cross-Feature Interaction Matrix

| Active Tool / State | Draw Mode (Blank Paper) | Color Mode (Coloring Page) | Over Existing L3 Sticker / Cutout | Multi-Layer (Create / Studio) |
| :--- | :--- | :--- | :--- | :--- |
| **Dry/Wet Brush** (`Crayon`, `Marker`, `Paint`, etc.) | Paints on `activeLayerIndex` | Locked to start region if `No Spill: ON`; free if `OFF` | Zero hijack on unselected stickers; paints L1 beneath L3 (`L3` stays sharp on top) | Paints only `activeLayerIndex`; respects Symmetry & Pattern tile |
| **Soft Eraser** | Erases paint via `WetTilePool`; Play wipes all visible L1 layers | **Bypass region trap (`INTERACT-01`)** + **ignores Symmetry**; protects L2 ink | Does not eat L3 Sticker/Cutout assets (use `Remove` pill on selected L3 item) | Play wipes all visible L1; Create/Studio wipes `activeLayerIndex`; cancel leaves `0` hole |
| **Bucket / Pattern Fill** | Fills bounded area on `activeLayerIndex` | **Always** obeys `regionMap` coloring outlines (`2px` wall dilation), even if `No Spill: OFF` | Fills L1 cleanly under L3 stickers/cutouts | Single-layer flood fill (`allLayers: false`); undoable |
| **Stickers Drawer / Cutout Craft** | Live half-sheet drawer / guided cutout modal drops L3 asset | Drops L3 asset non-destructively above L2 & L1 | Corner scales, lollipop rotates, `Remove` deletes; outside tap deselects without dot | Always lives on L3 Vector/Bitmap overlay regardless of active L1 layer |
| **Sheet Switch (`Sheets ▾` / `+ New`)** | `+ New` -> `Blank` creates screen-matched paper; `Sheets ▾` restores prior sheets losslessly | `+ New` -> `?` Surprise or flat 36 templates open fresh coloring sheet (`No Spill: ON` default) | Preserves every sheet's own L3 Stickers/Cutouts (`INTERACT-03` clamps on resize) | Studio Craft Box **Outline Page** forks cleanly onto a new coloring sheet without mutating original Draw layers |
