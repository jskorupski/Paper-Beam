# Child UX, Tactile Desk Tokens & Studio Tiers

Specification for `src/ui/*`, `src/styles/*`, and `src/audio/*` across ages **5.5–9** on iOS, iPadOS, Android, and desktop.

---

## 1. Visual Design System & Ergonomics

- **Surface & Paper Tokens (`src/styles/base-tokens.css`):**
  - Warm `#F4ECE0` birch oat linen desk in light mode (`#3F3832` desk / `#484039` folio / `#534A42` clay in dark mode) with visible crisp craft-paper edges (`viewport-canvas-math.ts`).
  - 4 Craft Paper stocks (`PAPER_STOCKS`): `#FCF9F2` **Warm Ivory**, `#F7F5EE` **Cotton Watercolor**, `#E8D4B7` **Kraft Craft**, and `#1E2542` **Midnight**.
  - Clay buttons: `#FFFDF8` (`--ceramic-cream`), `#E4D6C1` bevel (`--clay-bevel`), `3px` lip depressing `2px` on press, concentric squircle radii (`src/styles/concentric-radii.css`). Active states use `#D95D39` terracotta ring + `#B44222` (`--terracotta-text`, `>= 4.5:1` AA) label ink + warm highlight + audio/haptic cue (`#1B365D` in High Contrast) with **zero `translateY`/`scale` layout shift**.
- **Self-Hosted Typography (`public/fonts/`):** `Fraunces` (display titles) + `Plus Jakarta Sans` (short 1–2 word labels & parent UI). Kid workspace requires zero reading fluency.
- **Dual Visual Signposting (`IA-EARLY-READER-01`) & Standard Icons (`UI-ICON-STD-01`):**
  - Multicolor SVG craft illustrations (`ui-tool-icons.ts`, `ui-icons.ts`) paired with 1–2 word labels (`My Art`, `New`, `Undo`, `Redo`, `Clear`, `Paint`, `Mirror`, `Add`, `Paper`, `Stickers`, `Shapes`, `Cutout`).
  - Timed-hold controls (`#btn-tier` `0.8s`, `.gallery-delete-btn` `1.5s`, `#btn-parent-gate` `2.0s`) share `.hold-border-ring` (`inset: 0`) tracing the control's outer corner radius.
- **CVD-Tested Crayon Palette (`src/core/color-palettes.ts`):** 10 Play colors (`Fire Vermilion`, `Tangerine`, `Sunshine Yellow`, `Mint Leaf Green`, `Sky Cyan`, `Ocean Cobalt`, `Grape Violet`, `Bubblegum Pink`, `Warm Cocoa`, `Charcoal Ink`) + always-visible **Paper White** (`#FFFFFF` w/ `#CFC3B0` ring) + **Rainbow Swirl**, plus `Peach Sorbet`, `Buttercream`, `Dream Lavender`, `Seafoam Mint`, `Cotton Candy`, `Warm Apricot`, `Golden Honey`, and `Deep Espresso` in `Softs`. Optional **Color-Shape Helpers** emboss geometric symbols on swatches.

---

## 2. Age-Scaling 3 Studio Tiers (`TIER-ISOLATION-01`)

Switching tiers is **100% non-destructive** (`INTERACT-13`): `resolveActiveLayerForTier` binds `Play` to the topmost visible populated layer (or Layer 1 when unpainted, keeping 1-layer Create sheets on L1 and multi-layer painted L3 sheets on L3), avoids parking `Create`/`Studio` on a hidden layer when another exposed layer is visible, and resets unsupported symmetry; `resolveEffectiveLayerCountForTier` keeps populated upper Studio layers (e.g., Layer 3) visible and editable when opened or switched in `Create` while keeping fresh `Create` sheets at 2 layers; opening or reloading any saved artwork uses `resolveRestoredActiveLayer` to land naturally on the topmost visible populated layer (falling back to Layer 1 on blank sheets) while `StoredArtworkMeta.activeLayerIndex` preserves backup and undo fidelity.

| Capability | Play (5–6) | Create (6–7) | Studio (8–9) |
| :--- | :--- | :--- | :--- |
| **Drawing & Coloring Tools** | `Crayon`, `Marker`, `Paint` (Watercolor), `Magic` (Rainbow/Glitter 2-pip), `Chalk`, `Spray`, `Fill` (Bucket), `Eraser` (fresh sheets auto-reset non-marking tools) | + `Eyedropper`, `Pattern` Brush & `Pattern Maker` (`Grid`, `Brick`, `Kaleidoscope`) | + `Ink` (`Fine Liner`), `Blend` (`Smudge`, `r <= 48px`), `Half-Drop` patterns, **Outline Page** |
| **Size, Opacity & Edge** | 3 size pebbles (`S \| M \| L`: `9 / 26 / 48px`), hidden on `Fill`; opacity/edge locked to `100%` / `Sharp` | 4 size pebbles (`S \| M \| L \| XL`: `9 / 26 / 48 / 72px`) + per-tool remembered `Light \| Bold` opacity (`SIZE_HIDDEN_TOOLS` & `OPACITY_HIDDEN_TOOLS` respected) | Continuous `Size` (`3–96px`), per-tool remembered `Opacity` (`%`; `Strength` for `Blend`), and per-tool `Edge: Sharp \| Soft` (`Marker`, `Paint`, `Spray`, `Eraser`) |
| **Colors & Layers** | 18 swatches (`Brights` / `Softs` dot tabs) + `Paper White` + `Rainbow Swirl`; `1` paint layer | + `3` Recent colors; persistent **Pattern Swatch** (`#btn-pattern-swatch` -> `#pattern-picker-popover` + phone `#btn-color-pot` armed preview) outside `Brights`/`Softs`/`Mix`; `2` paint layers (opacity `100%/70%/40%`) | + Hue Ring + S/B Square + `6` Saved Swatches (`Mix` tab floating above Paint Dish); `3` reorderable layers (`Normal` / `Tint` / `Glow`) + L2 **Ink Lines** toggle |
| **Live Symmetry (`Mirror`)** | `Mirror X`, `4-Way`, `6-Way` (brushes, eraser, shape Trail/Stamp) | + `Mirror Y`, `8-Way` | + `12-Way`, `6-Spin`, `8-Spin`, `Spiral` |
| **Shapes & Stamps** | `9` shapes (`Magic Trail` default + `Stamp`, 3 `S\|M\|L` size pebbles, `Fill \| Outline`, `#shape-active-pill`) | `12` shapes + `6` Scene Stamps (`Grow` default + `Trail`) | `13` shapes + `12` Scene Stamps (`Grow` / `Box` stretch / `Trail`) |
| **Paper Cutout (`Cutout`)** | `2/4/6-Fold` (zoomed Punch-only `4-Fold` default, `58px` punches, corner phone PiP -> L3 cutout) | + `8-Fold`, `4-Panel` Accordion, `Snip` scissors, `S \| L` punch toggle | + `6-Panel` Accordion, **Solid Paper**, **Glitter**, and **Metallic Foil** (`solid \| glitter \| foil`) craft finishes |
| **Stickers & Camera** | `72` theme stickers (`Plain \| Glitter \| Holo` borders), `1×` fit-all + 5-finger drawing (`pinchZoomEnabled: false`) | + **Make Own** sticker drawer (`#sticker-mode-switch`), 2-finger Pinch-Zoom/Pan (`2× Zoom`) | Same multi-layer Sticker & 2-finger Pinch/Pan studio |

---

## 3. Cross-Platform Breakpoints & Ergonomic Floors

- **Large Tablets & Desktop (`>= 700px` portrait wide `> 920px`, OR landscape `> 760px` / `> 1180px`):**
  - Top bar (`#top-calm-bar`): **`My Art`** (`#btn-sheets-ribbon` w/ live tabular `#sheets-count-badge` opening 1-tap `#gallery-dialog`) + terracotta **`New`** (`#btn-quick-new-sheet` -> `#coloring-picker-dialog` with dashed `Blank`, grouped `Magic` shelf + corner `#btn-surprise-reroll`, and 36 templates), `Replay`, `[Undo | Redo]`, `[Clear]`, Tier badge (`0.8s` hold / modal), `Sound`, `Lock` (`2.0s` hold), and overflow `Desk` utilities when compacting (`<= 1160px` / `<= 920px`).
  - `#folio-header`: Craft Pills (`Mirror`, `Stickers`, `Shapes`, `Cutout`, `Patterns` >= `1021px`, Studio `Outline` & `Lines`), `Fit All` (while zoomed), `Layers` (`Create+`), and `No Spill: ON/OFF`.
  - Left 2-column Tool Rail (`144px` / `136px`, `>= 56×56px`, `>= 12px` gap, mirrors right in Left-Handed with `#layers-popover` inset away from the rail) pairing an always-visible live **`Size`** control (`#btn-rail-brush-size`, proportional dot + `Size S/M/L/XL` or Studio `Size <px>`, disabled on `Fill`/`Picker`) beside `Paper` to open a tuning-only `#brush-popover` anchored next to the bottom-rail trigger (as `#paper-popover` does, while `#symmetry-popover` & `#shapes-popover` center beneath `#folio-header`). Bottom Ceramic Paint Dish keeps `>= 20px` bezel clearance.
- **Compact Tablets (`700–920px` portrait/square `>= 451px` h, OR `700–1180px × 451–760px` landscape; `isCompactTabletViewport()` + `compact-tablet.css` + `popover-anchoring.css`):**
  - Collapses `#folio-header` to **`0px`** across all tiers; mounts compact `No Spill`, `Fit All`, and Create/Studio `Layers` inside `#top-calm-bar` (`#compact-top-context`) on the 3-column `auto auto minmax(0, 1fr)` grid with `0px` shift (`>= 46px` hitboxes, `>= 5px` gap).
  - Pairs an **8-Button Compact Dock** (`Crayon ▾` w/ 1-tap active/last-used brush activation + `Pattern Maker`, `Fill`, `Eraser` w/ active `▾` tuning cue, `Mirror`, `Stickers`, `Shapes`, `Cutout`, `Paper` w/ Studio `Lines` & `Outline`) with a **1-Row 12-Swatch Paint Dish** (`>= 46×46px` hitboxes, inline `#btn-palette-cycle` outside `role="tablist"` + Studio `Mix` on portrait and `< 1024px` landscape; `70px` left rail in landscape). Popovers & `#sticker-studio-drawer` pin beside their active dock zone and clear live `--paint-dish-height` dynamically across 1- and 2-row Paint Dishes.
- **Phones (`<= 699px` portrait/landscape OR `<= 450px` landscape height; `mobile-slim-desk.css`):**
  - **Portrait:** Edge-to-edge canvas (`height: var(--app-height, 100dvh)`, open-dialog height clamped with `100dvh`), `0px` `#folio-header`, zero `.paper-mat` padding, concentric outside `#pan-rail-h` / `#pan-rail-v` (`22px`/`26px` tracks via `resolvePanRailLayout`), native `1200×1600` sheet composition, inline `Replay` at `>= 460px` (`100vw × 100dvh` playback), `#compact-top-context` mounting `No Spill` + `Layers` at `w >= 405` (`Layers` tucked `< 510` when Coloring active; `#btn-layers` retains compact `L1/2` text inside `44×44` with dynamic `aria-label` and `data-layer-under="true"` cue when painting beneath a populated upper layer), while `<= 404px` floats `No Spill` beside zoomed `Fit All` (`right: 8px` / `right: 58px`, mirrored left in Left-Handed) in `.paper-mat` opposite `#btn-sticker-delete` and `#shape-active-pill`. Bottom **1-row 5-button Slim Dock**: `Color`, `Brush ▾` (incl. Eraser), indigo-badged `Mirror`, `Add` (`#addons-popover`), `Paper` (`>= 44×44px`, `>= 6px` gap, `10px` bezel or `8px` at `<= 320px`), with tuning controls inside `#brush-popover`.
  - **Landscape (`<= 699px` landscape OR `h <= 450px`):** `48px` Top Bar (w/ `No Spill`, `Fit All`, `Layers` in `#compact-top-context`) + 1-column 5-button Left Dock inside safe insets.
- **iOS Standalone Top-Edge & Full-Height Guard (`IOS-PWA-EDGE-01`):** `<div id="ios-top-edge-guard">` and `isIosStandalonePwa()` (`viewport-guard.ts`) activate strictly under `@media (display-mode: standalone)` + `@supports (-webkit-touch-callout: none)` (`100vh` CSS height + solid `var(--birch-oat)` top guard + `--shell-pad-top: max(14px, calc(var(--safe-top) + 10px))` shared by `#app-shell` and `.desk-menu-popover`).

---

## 4. Safety, Accessibility & Audio/Haptics (`AUDIO-HAPTICS-01`)

- **Clear & New Sheet:** Clear disables cleanly when there is nothing to clear (full-sheet pixels/stickers in `Play`; active-layer pixels in `Create`/`Studio`) and otherwise shows visual confirmation + pushes `clearLayer` to Undo (`1`-tap rescue). `+ New` auto-saves marked sheets, reuses active untouched blank sheets, deduplicates double-taps, and reverts non-marking tools (`resolveFreshSheetTool`).
- **Kid-Spam & Boundary Caps (`constants.ts`):** Per-sheet `40`-sticker cap, tray limits (`32` custom stickers, `24` custom patterns with identical-commit dedup), `24`-cut Fold Studio punch/snip cap (`< 6px` duplicate punch filter), `4`-ripple Bucket Fill cap + `120ms` freehand cooldown, `600ms` Outline Page lock/cooldown, gallery/replay open locks, consecutive `set_paper` Undo coalescing, leading+trailing Undo/Redo IDB flush coalescing, and `45ms` tap audio debounce.
- **Delete & Parent Hold-Gate:** Gallery delete requires `1.5s` hold + shows `5s` Undo toast; Parent Lock requires `2.0s` continuous press (`PNG Export`, `Print`, `JSON Backup/Restore`, `Tier Lock`, `Left-Handed`, `High Contrast`, `Reduced Motion`, `Color-Shape Helpers`, `Storage Meter`, `Offline App / Update`).
- **Audio & Haptics:** Default ON, synchronous `audioCtx.resume()` on first `pointerdown`, `-6 dBFS` soft limiter, `2` foley channels (wax, marker, wet brush, eraser) + `6` chime voices (kalimba, bucket plop, snip, unfold whoosh, sticker pop, marimba undo/redo, tier triad). Android uses `navigator.vibrate(10..100ms)`; iOS uses discrete sub-bass thumps.
