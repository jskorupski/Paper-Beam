# Child UX, Warm Tactile Art Desk & 3 Studio Tiers

Deep-dive specification for `src/ui/*`, `src/styles/*`, and `src/audio/*` across ages **5.5 to 9** on **modern iOS and Android phones & tablets**.

---

## 1. Slim Desk Bar & Craft Visual System

- **Surface & Palette Tokens:**
  - Desk Surface: `#F4ECE0` (birch oat linen, subtle grain); Dark Mode uses **Twilight Oat / Smoked Clay** (`#3F3832` desk / `#484039` folio / `#534A42` clay) to soften frame contrast around the bright drawing sheet.
  - Default Paper: `#FCF9F2` (Warm Ivory, plus Cold-Press, Kraft Tan `#E8D4B7`, Starry Midnight `#1E2542`).
  - Clay/Ceramic Buttons: `#FFFDF8` (`--ceramic-cream`), `#E4D6C1` bevel (`--clay-bevel`), `3px` bottom lip depressing `2px` on press, `16px–20px` squircle radius.
  - Active Tool Cues (3 redundant colorblind-safe signals): crisp `#D95D39` terracotta ring + subtle warm highlight + `< 50ms` bounce & sound (`#1B365D` in High Contrast). No `translateY`/`scale` layout shift on active buttons or swatches so neighbor touch gaps never shrink.
- **Typography (`public/fonts/`):** Self-hosted `Fraunces` (folio/brand headers) + `Plus Jakarta Sans` (early-reader 1–2 word labels & adult parent controls). Kid-facing workspace requires zero reading mastery.
- **Distinct Multicolor Illustrations + Simple Early-Reader CTAs (`IA-EARLY-READER-01`) & Standard Action Icons (`UI-ICON-STD-01`):** Every tool (`Crayon`, `Marker`, `Paint`, `Magic`, `Fill`, `Eraser`, `Craft`, `Color`, `Stickers`), 2-way Sheet Mode pill (`Draw`, `Color`), and action pill pairs a distinctive multicolor SVG illustration (`src/content/ui-tool-icons.ts`, `src/content/ui-icons.ts`) with a simple 1–2 word label (`<= 2` short words) and full `aria-label`. Standard mobile/tablet utility icons align with universal conventions so children never have to mentally remap common controls: green checkmark (`✓` `#icon-check`) confirms/closes popovers, drawers, Layers, and craft commits; (`×` `#icon-close`) closes/cancels modal dialogs and tip banners; visibility eye (`#icon-eye-open` / `#icon-eye-off`), reorder chevrons (`#icon-chevron-up` / `#icon-chevron-down`), Zoom In/Out (`#icon-zoom` / `#icon-zoom-out`), Clear Broom confirm (`#icon-clear-broom`), Upload (`#icon-upload`), and Update Refresh (`#icon-refresh`). See [`docs/INTERACTION_PHILOSOPHY.md`](docs/INTERACTION_PHILOSOPHY.md) for cross-feature interaction rules (`INTERACT-01`–`INTERACT-14`).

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

- **Tablet & Desktop (`>= 700px` width & `>= 451px` height — iPad mini `744×1133`/`1133×744`, iPad `1024×768`, iPad Pro `1024×1366`/`1366×1024`, Android Tablet `1280×800`):**
  - **Peek Sketchbook Ribbon (`#sheets-nav-pill`)** pairs `#btn-sheets-ribbon` (`Sheets ▾`) and `#btn-quick-new-sheet` (`+ New`), dropping `#sheets-ribbon-popover` (`+ New`, up to 3 recent thumbnail cards labeled `Now` + `Last`, and `#btn-gallery` `All (N)`) right beneath the top bar (compacting to icon-only at `<= 1160px` / `<= 920px`). Alongside: 2-way Sheet Mode pill (`Draw`, `Color`), front-and-center `Replay` (whose modal matches the live paper stage bounds on tablets/desktop), Tier `0.8s` hold / modal, `[Undo | Redo]` rocker, `Sound`, and `Lock` (`2.0s` hold).
  - Tablet **Craft Pills** inside `#folio-header` (`Stickers`, `Cutout`, `Mirror`, and `Shapes` on `>= 921px`, plus `Patterns` in Create/Studio portraits too, plus Studio `To Page` & `Lines`) alongside `Fill`/`Fit All` (when canvas overflows), `L1/2` / `L1/3` Layers (with `56×42` live layer thumbnails + opacity/blend style chips), `Stay Inside`, and `Remove` (when sticker/cutout selected).
  - Left Rail (`>= 56×56px`, `>= 12px` gap, mirrors Right in Left-Handed mode): uses the balanced **2-column (`144px`)** layout across all tiers (`8` Play tools — Crayon, Marker, Paint, Magic, Chalk, Spray, Fill, Eraser — plus full-width `Craft`; Create adds `Picker` & `Pattern`; Studio adds `Ink` & `Blend`).
  - Flattened Ceramic **Paint Dish** along bottom (`#palette-tabs` hidden in Play tier so `Brights` never floats alone; `Brights` / `Softs` / `Mix` tabs shown in Create/Studio + wrap-free crayon wells + `>= 20px` bezel clearance); Studio `Mix` floats upward above the Paint Dish (`bottom: calc(100% + 10px)`) so active tool rails & canvas area stay unobstructed.
- **Phone Portrait (`<= 699px`: iPhone SE `320×568`, Android `360×800`, iPhone 13 Pro `390×715` Safari / `390×844`, Galaxy S24 Ultra `412×783` Chrome / `412×915`):**
  - Uses `height: var(--app-height, 100dvh)` (frozen when dialogs open), zero `.paper-mat` padding for edge-to-edge sheets, sleek concentric outside-canvas `#pan-rail-h` / `#pan-rail-v` (`22px`/`26px` `role="slider"` tracks solved by fixed-point `resolvePanRailLayout` with `±6px` hit slop, zero stepper clutter), and defaults blank sheets to **`1200×1600` (3:4 portrait)**. Clean `Draw` collapses `#folio-header` to **`0px`** (`MOBILE-CHROME-BUDGET-01`: `canvasTop - safeTop <= 72px`), while active Color/Zoom/Sticker HUD pills dock strictly outside `#studio-canvas` (`0px` canvas occlusion, `<= 116px`), Replay fills the mobile viewport (`100vw × 100dvh`) above its playback scrubber, and inline Replay sits in the Top Bar at `>= 431px`.
  - Top Slim Bar (`[Sheets ▾ | +New (>384px)] [Draw|Color] [Undo|Redo] [Replay? (>430px)] [Tier Badge Desk]`) shows `Sheets` + `+ New` on `390–430px` phones (hiding inline Replay into `#desk-menu-popover`), flattens to `#btn-sheets-ribbon` (`44×44px`) on `<= 384px` phones (`320px` SE / `360px` Android) where `+ New` and `All (N)` live 1 tap inside `#sheets-ribbon-popover` (`Now` + `Last` up to 2 recent cards), accents `#btn-desk-menu` with live active tier icon + 1–3 pips, and keeps `#btn-desk-gallery`, Replay, Tier, Zoom, Layers, Sound, and Lock in `#desk-menu-popover`.
  - Zero-scroll **1-row 5-button Slim Dock** (`Color`, `Active Brush ▾`, `Eraser`, `Stickers`, `Craft`) with `>= 44×44px` hitboxes and `>= 6px` gaps (`--bezel-inline: 10px`, `8px` at `<= 320px`), plus in Create/Studio a docked 5-button `#studio-quick-strip` (`L1/2|L1/3`, `Mirror`, `Shapes`, `Pattern`, `Bold/Soft` or Studio `Size·%`) directly above the dock (auto-hidden in Play and when `#sticker-studio-drawer` opens).
- **Phone Landscape (`height <= 450px` in landscape: `844×390`, `915×412`):**
  - Slim `48px` Top Bar + single-column 5-button Left Dock (plus 2nd `52px` `#studio-quick-strip` column in Create/Studio = `0px` vertical loss) + outside-canvas `52px` trailing icon-only `#folio-header` strip (`0px` vertical loss, `0px` canvas occlusion), strictly inside `max(10px, env(safe-area-inset-left/right))`.

---

## 4. Destructive Safety, A11y & Tactile Audio (`AUDIO-HAPTICS-01`)

- **Non-Destructive Flow:** Prominent `+ New Sheet` auto-saves current art and opens fresh paper.
- **Clear Canvas:** Visual confirmation card (blank sheet + green Check / red X) AND pushes `clearLayer` onto Undo stack (1-tap rescue!).
- **Gallery Delete:** `1.5s` hold radial ring + `5s` Undo snackbar pill.
- **Parent Hold-Gate (`2000ms`):** Top-right padlock-gear opens adult settings (PNG Export, Print Sheet, JSON Backup/Restore, Tier Lock, Left-Handed Mirror, High Contrast, Reduced Motion, Color-Shape Helpers, Storage Meter, iOS Add-to-Home-Screen guide).
- **Audio & Haptics:** Default ON, synchronous `audioCtx.resume()` on first `pointerdown`, `-6 dBFS` soft limiter, **2 continuous foley channels** (crayon wax, marker, wet brush, rubber eraser) separate from **6 discrete chime voices** (glitter kalimba, bucket plop, scissor snip, unfold whoosh, sticker peel-pop, undo/redo marimba, tier triad). Android uses `navigator.vibrate(10..100ms)`; iOS uses graceful discrete sub-bass speaker thumps on discrete events only.
