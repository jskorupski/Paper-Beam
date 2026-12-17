# Core Interaction Philosophy, Mobile IA & Cross-Feature Rules

Authoritative interaction contract for **PaperBeam**. For breakpoint geometry and tier unlock tables, see [`docs/CHILD_UX_AND_STUDIO_TIERS.md`](CHILD_UX_AND_STUDIO_TIERS.md).

---

## 1. Slim Desk Bar Information Architecture

### `IA-MODE-PURITY-01` & `UNIFIED-SHEETS-01`: Unlinked `My Art` Browser + Terracotta `+ New`
- All artworks—freehand drawings and coloring sheets—share **one unified Sheets model** (`#sheets-nav-pill`: ceramic **`My Art`** `#btn-sheets-ribbon` w/ live tabular `#sheets-count-badge` + high-contrast terracotta **`+ New`** `#btn-quick-new-sheet`), eliminating dual notebook modes or nested sheet-ribbon popovers (`0` mode-tab bloat).
- Tapping **New** (`#btn-quick-new-sheet` or Gallery `#btn-gallery-new`) opens `#coloring-picker-dialog` (**New Sheet**) with uniform single-scroll cards:
  1. **`Blank`** (`[data-sheet-choice="blank"]`): creates a screen-matched blank sheet and auto-reverts non-marking tools (`eraser`, `eyedropper`, `smudge`) via `resolveFreshSheetTool`.
  2. **`Magic` Surprise** (`[data-sheet-choice="random"]` + 4 `[data-surprise-theme]` cards): opens a procedural illustration (**40 base subjects across 12 habitats**) composed natively in portrait or landscape with floating corner `#btn-surprise-reroll`.
  3. **36 Coloring Templates**: native landscape/portrait templates with `No Spill: ON` by default.
- Tapping **`My Art`** (`#btn-sheets-ribbon`) opens the Unified Sheets Browser (`#gallery-dialog`) in **1 tap** (`All | Drawings | Coloring` filters, `Now` active-sheet pin, recency chips, Replay/Save/Delete, and terracotta `+ New`), backed by `WarmNotebookCache` and `256×256` tile persistence. In `Studio`, `#layers-popover` exposes a top locked **Ink Lines** toggle (`#btn-toggle-lineart`), while **Outline** / **Outline Page** (`#btn-drawing-to-coloring` / `#btn-tablet-outline`) extracts edges onto a new coloring sheet with a confirmation toast (keeping the original art saved in `My Art`).

### `IA-BUCKET-SEPARATION-01`: Strict 4-Bucket Mental Model
1. **Sheet Lifecycle (`[My Art N | + New]`, `[Undo | Redo]`, `[Clear]`):** 1-tap sheet browsing (`#gallery-dialog`), sheet creation (`#coloring-picker-dialog`), and promoted top-bar `Clear` (`#btn-clear-trigger`, `#icon-clear-sheet`) with visual confirmation + 1-tap Undo rescue.
2. **Paint & Symmetry Dock:** Responsive brush tools (with `Eraser` inside `#brush-popover` on phones, in Tool Rail on tablets/desktop alongside a paired live **`Size`** control `#btn-rail-brush-size` beside `Paper`, and promoted alongside `Fill` & `Crayon ▾` on compact tablets), always-accessible indigo-badged **Mirror** modifier (`#btn-dock-mirror` / `#btn-tablet-mirror`), and focused **Paper** selector (`#btn-paper-sheet` -> `#paper-popover`). On wide sidebar viewports, selecting any tool (including `Magic`) closes popovers cleanly, while `#btn-rail-brush-size` (or 2nd-tapping any sized tool) opens the tuning-only `#brush-popover`.
3. **Add-On Craft Makers:** Grouped `#addons-popover` on phones / top `#folio-header` pills on large tablets & desktop (`Stickers`, `Shapes`, `Cutout`, plus `Create` `Patterns` and `Studio` `Outline Page` & `Lines`), mirrored into the 8-Button Compact Dock on compact tablets.
4. **Desk Utilities (`#desk-menu-popover`):** Tier switcher (`0.8s` hold / modal), Zoom (`1× / 1.35× / 2×`), Layers (`Create+`), Sound toggle, Parent Lock (`2.0s` hold), Replay (`#btn-desk-replay` on narrow phones `<= 459px`), and Gallery fallback (`#btn-desk-gallery`).

### `UI-ICON-STD-01`: Standard Action Semantics
- Non-blocking popovers and live drawers pin `#icon-check` (`✓`, `.done-pill-btn`) strictly to the **top-right corner** (`margin-left: auto`) on the single header row—including `#btn-close-sticker-studio` in Play tier—for consistent dismissal muscle memory; blocking modal dialogs and cancel buttons use `#icon-close` (`×`, `.modal-close-btn`); zoom toggles `#icon-zoom` ↔ `#icon-zoom-out`; layer visibility uses `#icon-eye-open` / `#icon-eye-off` and reordering `#icon-chevron-up` / `#icon-chevron-down`; Clear uses Trash `#icon-clear-sheet`; Add-Ons uses `#icon-addons-menu`; Parent Settings uses `#icon-upload` (Restore) and `#icon-refresh` (Update). All anchored popovers (`src/styles/popover-anchoring.css`) open directly beside their triggering rail/bar button across desktop, compact tablet landscape/portrait, phones, and Left-Handed mode.

---

## 2. Mobile Chrome, Clipping & Scroll Budgets

- **`MOBILE-CHROME-BUDGET-01` & `MOBILE-CANVAS-AREA-01`:** On phones (`<= 699px` or `<= 450px` landscape height) and compact tablets, `#folio-header` collapses to **`0px`** (`canvasTop - safeTop <= 72px`), keeping clean freehand phone portrait headroom unobstructed across `320×568` SE up to `412×915` S24 Ultra. `#compact-top-context` mounts `No Spill` and `Layers` (`w >= 405`, `Layers` tucked `< 510` during Coloring) inside `#top-calm-bar`; overflow pills (`No Spill` at `<= 404px`, zoomed `Fit All`) float cleanly at `right: 8px` / `right: 58px` (mirrored left in Left-Handed) inside `.paper-mat` opposite `#btn-sticker-delete` and `#shape-active-pill`.
- **`PANEL-OVERFLOW-01`, `CLIP-GUARD-01` & `SCROLL-THEME-01`:** Popovers, drawers, menus, tabs, badges, cards, and modals must show zero unintended scrollbars, clipped child rects, or wrapped/truncated button text (`scrollWidth <= clientWidth + 2`), and open dialogs clamp to `100dvh` on rotation. Vertical scrollers (`#coloring-pages-grid`, `#shapes-popover-grid`, `#sticker-gallery-grid`, `.gallery-grid`, `.parent-gate-body`, `.box-scroll-body`, `.brush-scroll-body`, `#sticker-own-pane`, `.fold-studio-body`, `.pattern-studio-body`) declare `data-allow-scroll="y"` with high-contrast themed scrollbars (`src/styles/scroll-policy.css`).
- **`CORNER-RADIUS-01`:** Nested controls enforce concentric corner radii (`innerRadius <= outerRadius - padding`, `src/styles/concentric-radii.css`), verified by [`scripts/lib/panel-radius-audit.ts`](../scripts/lib/panel-radius-audit.ts).

---

## 3. Core Cross-Feature Rules (`INTERACT-01` through `INTERACT-14`)

| ID | Rule Name | Normative Behavior |
| :--- | :--- | :--- |
| **`INTERACT-01`** | **Symmetry-Aware Free-Sweep Eraser** | Eraser **always bypasses Stay-Inside-Lines region trapping** (`lockedRegionId = 0`, `clipMask = null`), **obeys active Symmetry** (`symmetry`), and **protects L2 coloring outlines**. Play & Studio Sharp use solid-core radial falloff (`0.72 * radius`); Studio `Soft` Edge feathers (`0.16..1.0 * radius`). In `Play`, Eraser erases across all visible L1 layers (`eraseAllLayers = true`); opacity UI hides when Eraser/Bucket/Eyedropper is active. |
| **`INTERACT-02`** | **Wet-Tile Cancelable Eraser** | `BRUSH_SPECS.eraser.isWetComposite = true` routes live eraser strokes through `WetTilePool` (`destination-out` on commit). Cancelled or palm-rejected strokes roll back leaving **`0` holes**. |
| **`INTERACT-03`** | **Orientation-Matched Sheets & Pan Rails** | `#studio-canvas` fills `100%` of `.paper-mat` (`padding: 0` on phones; tight craft-paper perimeter margins elsewhere) locked to rendered aspect. Fresh sheets compose natively in portrait (`1200×1600`) on upright phones and landscape (`1600×1200`) on tablets/desktops at `1×` zoom; settled mid-drawing rotation expands non-destructively (`<= 2.4 MP`, deferred from IDB until marked) with paintable outer margins (`regionMap > 0`), while detail zoom (`2× Zoom` or pinch) reveals concentric `22px`/`26px` `#pan-rail-h`/`#pan-rail-v` tracks (`resolvePanRailLayout`) and `Fit All`. |
| **`INTERACT-04`** | **Tap-or-Hold Sticker Selection & Zero Brush Hijack** | Placed L3 Stickers/Cutouts expose 4 corner Scale handles (`0.35×..3.0×`), top Rotate lollipop (`>= 44px` CSS hit target), and corner Trash (`#btn-sticker-delete`). Quick taps (`< 10px`) or holds (`>= 280ms`) on an opaque pixel (`alpha >= 32`) select even when the drawer is closed; drags (`>= 10px`) paint L1 beneath without hijacking; outside tap deselects cleanly without painting a dot. |
| **`INTERACT-05`** | **Clean Export Without Overlays** | `captureSnapshotBuffers()` and `renderCleanForExport()` render with `includeTransientOverlays = false`, stripping selection handles, symmetry guide lines, and bucket ripples from thumbnails, PNG exports, and prints. |
| **`INTERACT-06`** | **Multi-Layer RLE Checkpoints** | RLE checkpoints capture `layerIndex` + `extraLayers` across all paint layers so Undo across Clear Sheet, Play all-layer Eraser, or Create/Studio switches restores bit-identically. |
| **`INTERACT-07`** | **Eager DB Replay Sync** | `DrawingStudioDB.appendReplayCommand()` persists `width`, `height`, `layerCount`, and `paperId` eagerly; `ArtworkSessionManager` hydrates all referenced assets (including `trayVisible: false` cutouts) and truncated command logs across Undo/Redo/Reload. |
| **`INTERACT-08`** | **Movable L3 Cutout Craft** | `#fold-studio-dialog` pairs a zoomed unfolded live preview with `1. Fold Style`, `2. Craft Punch` (`Punch \| Snip` in `Create+`), `#fold-status-hint`, and `3. Paper Color` (`Solid \| Glitter \| Foil` in `Studio`), exporting clipped wedge geometry (`clipPoly`) as a selectable L3 `StickerAsset` (`trayVisible: false`). |
| **`INTERACT-09`** | **Starry Midnight Lineart Contrast** | Active coloring line-art on `starry_midnight` dark paper tints L2 ink to warm parchment (`#EAE3D2`) via scratch canvas for high contrast. |
| **`INTERACT-10`** | **Pattern Active Indicator** | Armed `pattern_brush` or Pattern Fill renders `.pattern-active` indicator ring and badge dot on the active tool button; committing from Pattern Maker preserves `pattern_brush` when active and defaults other tools to `Fill`. |
| **`INTERACT-11`** | **Single-Popover Exclusivity** | Opening any anchored popover, `#sticker-studio-drawer`, Studio `Mix`, or modal trigger closes sibling floating panels immediately; canvas taps (including `#brush-popover`/`#layers-popover` dismissal), Done (`✓`), and `Escape` dismiss cleanly with zero stray marks or unintended layer unhiding. |
| **`INTERACT-12`** | **Active-Stroke Toolbar Lock** | While painting pointers are down (`data-stroke-active="true"`), toolbar and orientation controls lock against accidental wrist/palm taps. |
| **`INTERACT-13`** | **Tier Non-Destructive Downgrade** | Downgrading preserves every pixel, cutout, and sticker; clamps tools (`activeTool`, `previousDrawingTool`, remembered picker brushes), Play brush size (`<= 48px`), shapes/stamps, unsupported symmetry (`'none'`), and Create layer badges (`<= 2`); clears `activePatternId` in Play; restores coloring `Lines` outside Studio; and binds `activeLayerIndex` to the topmost visible layer within tier bounds. |
| **`INTERACT-14`** | **Undoable Craft Actions & Coalescing** | Shapes, Scene Stamps, Cutouts, Stickers (`place`/`transform`/`delete`), Pattern Fills, Coloring Page changes, Paper Stock changes (consecutive `set_paper` switches coalesce into `1` Undo slot; blank-sheet `Clear` stays disabled), and `Clear` push discrete `StudioCommand`s onto the Undo/Redo timeline. |

---

## 4. Cross-Feature Interaction Matrix

| Active Tool / State | Freehand Sheet | Coloring Sheet (`No Spill`) | Over Existing L3 Sticker / Cutout | Multi-Layer (Create / Studio) |
| :--- | :--- | :--- | :--- | :--- |
| **Brushes** (`Crayon`, `Marker`, `Paint`, etc.) | Paints `activeLayerIndex` | Clipped to start region if `No Spill: ON`; free if `OFF` | Drag paints L1 underneath (`< 10px` tap on opaque sticker selects L3) | Paints active layer only; honors active Symmetry & Patterns |
| **Soft Eraser** | Erases paint via `WetTilePool` | **Bypasses region trap** & **obeys Symmetry** (`INTERACT-01`); protects L2 ink | Leaves L3 stickers/cutouts untouched (delete via corner Trash) | Play erases all visible L1 layers; Create/Studio erase active layer; cancel leaves `0` holes |
| **Shapes** (`Trail`/`Stamp`/`Grow`/`Box`) & **Mirror** | Mirror lights indigo `.modifier-active` + badge (`2×`..`∞`); guides fade smoothly on lift | Shapes paint on L1 beneath L2 ink (`Trail`/`Stamp` obey Symmetry) | Never hijacks unselected L3 stickers (`#shape-active-pill` disarms) | Paints `activeLayerIndex`; mirrored trails undo in one CoW step |
| **Bucket / Pattern Fill** | Span-fills bounded area on `activeLayerIndex` | **Always obeys `regionMap`** (`2px` wall dilation), even if `No Spill: OFF` | Fills L1 cleanly beneath L3 assets | Single-layer fill (`allLayers: false`); undoable |
| **Stickers / Cutout Studio** | Half-sheet drawer / Fold dialog drops L3 asset | Drops L3 asset non-destructively above L2 & L1 | Corner handles scale, lollipop rotates, corner Trash deletes | Always resides on L3 regardless of active L1 layer |
| **Sheets (`My Art` / `+ New`)** | `+ New` -> `Blank` opens screen-matched paper; `My Art` opens `#gallery-dialog` in 1 tap | `+ New` -> `Magic` Surprise or 36 templates (`No Spill: ON` default) | Preserves per-sheet L3 stickers/cutouts cleanly across switches | Studio **Outline** / **Outline Page** forks onto a new coloring sheet non-destructively |
