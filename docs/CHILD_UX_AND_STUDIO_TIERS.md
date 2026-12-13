# Child UX, Warm Tactile Art Desk & 3 Studio Tiers

Deep-dive specification for `src/ui/*`, `src/styles/*`, and `src/audio/*` across ages **5.5 to 9** on **modern iOS and Android phones & tablets**.

---

## 1. Slim Desk Bar & Craft Visual System

- **Surface & Palette Tokens:**
  - Desk Surface: lightened warm `#F4ECE0` birch oat linen in light mode (`Twilight Oat / Smoked Clay` `#3F3832` desk / `#484039` folio / `#534A42` clay in dark mode) paired with crisp tactile craft-paper edges & tight unclipped perimeter margins (`viewport-canvas-math.ts`) so the paper edge stays visible across desktops and tablets.
  - Default Paper: `#FCF9F2` (Warm Ivory, plus Cold-Press, Kraft Tan `#E8D4B7`, Starry Midnight `#1E2542`).
  - Clay/Ceramic Buttons: `#FFFDF8` (`--ceramic-cream`), `#E4D6C1` bevel (`--clay-bevel`), `3px` bottom lip depressing `2px` on press, `16px–20px` squircle radius.
  - Active Tool Cues (3 redundant colorblind-safe signals): crisp `#D95D39` terracotta ring + subtle warm highlight + `< 50ms` bounce & sound (`#1B365D` in High Contrast). No `translateY`/`scale` layout shift on active buttons or swatches so neighbor touch gaps never shrink.
- **Typography (`public/fonts/`):** Self-hosted `Fraunces` (folio/brand headers) + `Plus Jakarta Sans` (early-reader 1–2 word labels & adult parent controls). Kid-facing workspace requires zero reading mastery.
- **Distinct Multicolor Illustrations + Simple Early-Reader CTAs (`IA-EARLY-READER-01`) & Standard Action Icons (`UI-ICON-STD-01`):** Every tool, unified Sheet Navigation pill (`Sheets ▾`, `+ New`), Shape toggle (`Fill`/`Outline`/`Trail`/`Stamp`/`Grow`/`Box` + `#shape-active-pill`), Sticker tab (`Pack`/`Make Own`), Paper Cutout control (`Punch`/`Snip`, `S`/`L`, Studio `Solid`/`Glitter`/`Foil`), Mix tab, Paper chip (`Ivory`/`Cotton`/`Kraft`/`Midnight`), Opacity/Blend chip, Desk Theme toggle (`Auto`/`Light`/`Dark`), and action pill pairs a distinctive multicolor SVG illustration (`src/content/ui-tool-icons.ts`, `src/content/ui-icons.ts`) with a simple 1–2 word label and full `aria-label`. All three timed-hold triggers (`#btn-tier` `0.8s`, `.gallery-delete-btn` `1.5s`, `#btn-parent-gate` `2.0s`) share `.hold-border-ring`, a rounded-perimeter border sweep (`inset: 0`) matching each button's exact corner radius. See [`docs/INTERACTION_PHILOSOPHY.md`](docs/INTERACTION_PHILOSOPHY.md) for cross-feature interaction rules (`INTERACT-01`–`INTERACT-14`).

---

## 2. Core 10 Play Crayon Palette (CVD-Tested) + Paper White + Rainbow

1. Fire Vermilion (`#EE3233`)
2. Tangerine (`#FF7A1A`)
3. Sunshine Yellow (`#FCD116`)
4. Mint-Leaf Green (`#00A86B`, blue-shifted for deuteranopia safety)
5. Sky Cyan (`#00AEEF`)
6. Ocean Cobalt (`#275DAD`)
7. Grape Violet (`#7B4BB7`)
8. Bubblegum Pink (`#FF69B4`)
9. Warm Cocoa (`#7C4728`)
10. Charcoal Ink (`#23272F`)
- Plus **Paper White (`#FFFFFF` with `#CFC3B0` ring, ALWAYS visible on all papers)** and **Rainbow Swirl**.
- Optional Parent toggle **Color-Shape Helpers** embosses subtle geometric micro-symbols on crayon wrappers.

---

## 3. Cross-Platform Breakpoints & Ergonomic Floors

- **Large Tablets & Desktop (`>= 700px` width & `>= 451px` height outside Compact Tablet bounds — iPad `1024×768`, iPad Pro `1024×1366`/`1366×1024`, Android Tablet `1280×800`, Desktop `1280×800`):**
  - **Peek Sketchbook Ribbon (`#sheets-nav-pill`)** pairs `#btn-sheets-ribbon` (`Sheets ▾`) and `#btn-quick-new-sheet` (`New`), dropping `#sheets-ribbon-popover` (`+ New`, up to 3 recent thumbnail cards labeled `Now` + `Last`, and `#btn-gallery` `All (N)`) right beneath the top bar (compacting to icon-only at `<= 1160px` / `<= 920px`). Alongside: front-and-center `Replay` (whose modal matches the live paper stage bounds on tablets/desktop), Tier `0.8s` hold / modal, `[Undo | Redo]` rocker + promoted `[Clear]` (`#btn-clear-trigger`, `#icon-clear-sheet`), `Sound`, and `Lock` (`2.0s` hold). Tapping `New` opens the visually grouped **New Sheet** chooser with 3 distinct card styles: dashed peach `Blank`, a grouped lavender sparkle-badged `Magic` shelf (**Surprise** + themed **Animals**, **Fantasy**, **Nature**, and **Space** generators), and 36 paper-white `Coloring Pages` presets; all sheets open at `1×` Fit-All zoom (with pinch-zoom and explicit `2× Zoom` -> `Fit All` for detail work), and Magic sheets show a zero-shift floating corner `#btn-surprise-reroll` (`surprise-roller-bar.ts`) inside `.paper-mat` that vanishes on active stroke/first paint without resizing the canvas.
  - Tablet **Craft Pills** inside `#folio-header` (`Mirror` | grouped `Stickers`, `Shapes`, `Cutout`, plus `Patterns` on `>= 1021px`, Studio `Outline` for RGBA Sobel conversion + toast, and Studio `Lines`) alongside `Fit All` (only while zoomed `> 1.05×`), `L1/2` / `L1/3` Layers (with `56×42` live layer thumbnails + icon-labeled opacity/blend style chips), and `No Spill: ON/OFF` (`#btn-stay-inside`, governing brushes/sprays while Magic Bucket always obeys coloring outlines). All desktop/tablet `.folio-pill` buttons use squircle `12px` corners (`CORNER-RADIUS-01`), popovers hug content without trailing dead space across Play/Create/Studio, and selected stickers/cutouts show a zero-shift floating corner Trash button inside `.paper-mat`.
  - Left Rail (`>= 56×56px`, `>= 12px` gap, mirrors Right in Left-Handed mode): uses the balanced **2-column (`144px`)** layout across all tiers (`8` Play tools — Crayon, Marker, Paint, Magic, Chalk, Spray, Fill, Eraser — plus full-width **`Paper`** background selector `#btn-paper-sheet`; Create adds `Picker` & `Pattern`; Studio adds `Ink` & `Blend`).
  - Flattened Ceramic **Paint Dish** along bottom (`#palette-tabs` displays `Brights` / `Softs` dot-paired tabs across **all** tiers so young artists can pick vibrant or pastel/skin colors; Studio unlocks the third `Mix` tab + wrap-free crayon wells + `>= 20px` bezel clearance); Studio `Mix` floats upward above the Paint Dish (`bottom: calc(100% + 10px)`) so active tool rails & canvas area stay unobstructed.
- **Compact Tablets — Integrated Top-Bar Context + 1-Tap Colors + 8-Button Compact Dock (`700–920px` portrait `>= 451px` height OR `700–1180px × 451–760px` landscape — iPad mini `744×1133`/`1133×744`, iPad mini Safari `744×1010`/`1133×630`, iPad `768×1024`, iPad Safari landscape `1024×650`; `isCompactTabletViewport()` + `src/styles/compact-tablet.css`):**
  - Eliminates vertical craft-bar overhead by collapsing `#folio-header` to **`0px`** (`display: none`) across **all** tiers & modes, promoting contextual pills (`No Spill: ON/OFF`, `Fit All`, Create/Studio `Layers`) directly into `#top-calm-bar` (`#compact-top-context` inside `.top-group-right` so left/center/right top-bar geometry has `0px` horizontal shift) with `>= 48px` hitboxes and `>= 5px` gaps.
  - Combines an **8-button Compact Dock** (`Crayon ▾` -> `#brush-popover` showing **all** tier brushes/sizes/sliders + Create/Studio `Pattern Maker` shortcut, `Fill`, `Eraser`, `Mirror`, `Stickers`, `Shapes`, `Cutout`, `Paper` -> `#paper-popover` hosting paper stocks + Studio `Lines` & `Outline`) with a **1-Tap 12-Swatch Paint Dish** (`>= 46×46px` swatches, 1-tap default/last-used multi-picker activation via `getDefaultActiveBrushForPicker`, tight `max(6px, calc(var(--safe-bottom) * 0.4))` bottom margin).
  - Portrait stacks `Canvas -> 8-Button Dock -> 1-Row Paint Dish` (`#btn-palette-cycle` inline beside the 12 swatches, plus icon-only `Mix` in Studio, keeping total Portrait Dish to a single compact row); Landscape docks a slim `70px` left rail (`right` in Left-Handed mode) beside Canvas + bottom Paint Dish and gives `#sticker-studio-drawer` generous width/height room (`SCROLL-VIEWPORT-ROOM-01`).
  - **iOS Standalone Top-Edge & Full-Height Guard (`IOS-PWA-EDGE-01`)**: `<div id="ios-top-edge-guard">` in `index.html` and `isIosStandalonePwa()` in `src/input/viewport-guard.ts` activate **strictly** inside `@media (display-mode: standalone) { @supports (-webkit-touch-callout: none) { ... } }` (`height: max(14px, var(--safe-top))`, solid `var(--birch-oat)` matching `html`/`body`, `100vh` CSS root height instead of WebKit's status-bar-shortened `visualViewport.height` to eliminate the bottom standalone chin strip, plus `max(14px, calc(var(--safe-top) + 10px))` shell padding so top-bar controls clear the status-bar blur feather cleanly without affecting Android or desktop browsers).
- **Phone Portrait (`<= 699px`: iPhone SE `320×568`, Android `360×800`, iPhone 13 Pro `390×715` Safari / `390×844`, Galaxy S24 Ultra `412×783` Chrome / `412×915`):**
  - Uses `height: var(--app-height, 100dvh)` (frozen when dialogs open), zero `.paper-mat` padding for edge-to-edge sheets, sleek concentric outside-canvas `#pan-rail-h` / `#pan-rail-v` (`22px`/`26px` `role="slider"` tracks solved by fixed-point `resolvePanRailLayout` with `±6px` hit slop, zero stepper clutter), and composes both blank sheets AND all 36 curated + 40 procedural coloring pages natively in portrait (`1200×1600`) so phones open `1×` full-bleed with zero horizontal/vertical letterbox bars (and non-destructively expand paintable whitespace if rotated mid-drawing). Clean `Draw` and sticker selection collapse `#folio-header` to **`0px`** (`MOBILE-CHROME-BUDGET-01`: `canvasTop - safeTop <= 72px`), with floating corner Trash in `.paper-mat` (`0px` canvas shift), while active `No Spill` / Zoom HUD pills dock strictly outside `#studio-canvas` (`0px` canvas occlusion, `<= 116px`), Replay fills the mobile viewport (`100vw × 100dvh`) above its playback scrubber, and inline Replay sits in the Top Bar at `>= 431px`.
  - Top Slim Bar (`[Sheets ▾ | New] [↶|↷] [Clear] [Replay? (>430px)] [Tier emblem + •○○]`) keeps `Sheets`, `New`, `Undo/Redo`, and promoted `Clear` (`#btn-clear-trigger`, compact icon-only at `<= 359px`) visible on all phone widths (`>= 44×44px` down to `320px` SE), shows `#btn-desk-menu`, drops `#sheets-ribbon-popover` (`New`, `Now`, `Last`, `All (N)`), and keeps `#btn-desk-gallery`, Replay, Tier, Zoom, Layers, Sound, and Lock in `#desk-menu-popover` (tablets/desktop retain full top-bar text labels).
  - Zero-scroll **1-row 5-button Slim Dock** (`Color`, `Active Brush ▾` incl. Eraser, `Mirror`, `Add` -> `#addons-popover` for Stickers/Shapes/Cutout/Patterns/Outline Page, and `Paper` -> clean 4-stock Paper selector popover) with `>= 44×44px` hitboxes and `>= 6px` gaps (`--bezel-inline: 10px`, `8px` at `<= 320px`), plus `#folio-header` (`No Spill: ON/OFF` + icon-only `#btn-phone-zoom`) and in Create/Studio a docked 4-button `#studio-quick-strip` (`L1/2|L1/3`, `Shapes`, `Pattern`, and `Bold/Soft` or Studio `Size·%`) directly above the dock (auto-hidden in Play and when `#sticker-studio-drawer` opens).
- **Phone Landscape (`height <= 450px` in landscape: `844×390`, `915×412`):**
  - Slim `48px` Top Bar + single-column 5-button Left Dock (plus 2nd `52px` `#studio-quick-strip` column in Create/Studio = `0px` vertical loss) + outside-canvas `52px` trailing icon-only `#folio-header` strip (`0px` vertical loss, `0px` canvas occlusion), strictly inside `max(10px, env(safe-area-inset-left/right))`.

---

## 4. Destructive Safety, A11y & Tactile Audio (`AUDIO-HAPTICS-01`)

- **Non-Destructive Flow & Fresh-Sheet Tool Safety:** Prominent `+ New Sheet` auto-saves current art, opens fresh paper, and automatically reverts non-marking tools (`eraser`, `eyedropper`, `smudge`) back to the child's previous painting brush (`crayon` fallback) while disarming Shapes so painting resumes immediately.
- **Clear Canvas:** Visual confirmation card (blank sheet + green Check / red X) AND pushes `clearLayer` onto Undo stack (1-tap rescue!).
- **Gallery Delete:** `1.5s` hold radial ring + `5s` Undo snackbar pill.
- **Parent Hold-Gate (`2000ms`):** Top-right padlock-gear opens adult settings (PNG Export, Print Sheet, JSON Backup/Restore, Tier Lock, Left-Handed Mirror, High Contrast, Reduced Motion, Color-Shape Helpers, Storage Meter, iOS Add-to-Home-Screen guide).
- **Audio & Haptics:** Default ON, synchronous `audioCtx.resume()` on first `pointerdown`, `-6 dBFS` soft limiter, **2 continuous foley channels** (crayon wax, marker, wet brush, rubber eraser) separate from **6 discrete chime voices** (glitter kalimba, bucket plop, scissor snip, unfold whoosh, sticker peel-pop, undo/redo marimba, tier triad). Android uses `navigator.vibrate(10..100ms)`; iOS uses graceful discrete sub-bass speaker thumps on discrete events only.
