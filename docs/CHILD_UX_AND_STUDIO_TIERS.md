# Child UX, Warm Tactile Art Desk & 3 Studio Tiers

Deep-dive specification for `src/ui/*`, `src/styles/*`, and `src/audio/*` across ages **5.5 to 9** on **modern iOS and Android phones & tablets**.

---

## 1. Option 1 — Atelier Slim Bar & Craft Visual System

- **Surface & Palette Tokens:**
  - Desk Surface: `#F4ECE0` (birch oat linen, subtle grain).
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
  - 2-way Sheet Mode pill (`Draw`, `Color`) + integrated inline Desk utilities (`Gallery`, Tier `0.8s` hold / modal, `[Undo | Redo]` rocker, `Sound`, `Lock` `2.0s` hold).
  - Tablet **Craft Pills** inside `#folio-header` (`Stickers`, `Cutout`, plus `Shapes`, `Mirror`, `Patterns` in Create/Studio) alongside `Layers`, `Stay Inside`, and `Remove` (when sticker/cutout selected).
  - Left Rail (`>= 56×56px`, `>= 12px` gap, mirrors Right in Left-Handed mode): 6 primary brushes + `Craft` (`Cutout`, `Shapes`, `Mirror`, `Patterns`, `To Page`, `Paper`, `Tall/Wide Orientation`, `+ New`, `Clear`); `Create+` also shows `Active Brush ▾` for Chalk/Spray/Picker/Pattern/Ink/Blend.
  - Flattened Ceramic **Paint Dish** along bottom (`Brights` / `Softs` / `Mix` tabs + wrap-free crayon wells + `>= 20px` bezel clearance); Studio `Mix` floats upward above the Paint Dish (`bottom: calc(100% + 10px)`) so active tool rails & canvas area stay unobstructed.
- **Phone Portrait (`<= 699px`: iPhone SE `320×568`, Android `360×800`, iPhone 13 Pro `390×715` Safari / `390×844`, Galaxy S24 Ultra `412×783` Chrome / `412×915`):**
  - Uses `height: var(--app-height, 100dvh)` (frozen when dialogs open) and defaults blank sheets to **`1200×1600` (3:4 portrait)**. Clean `Draw` collapses `#folio-header` to **`0px`** (`MOBILE-CHROME-BUDGET-01`: `canvasTop - safeTop <= 124px`); Coloring/Zoom/Sticker selection float corner pills cleanly without pushing down paper.
  - Top Slim Bar (`[Gallery? (>379px)] [Draw|Color] [Undo|Redo] [Desk]`) puts Desk utilities (Tier, Zoom, Layers, Sound, Lock, and Gallery at `<= 379px`) inside `#desk-menu-popover`.
  - Zero-scroll **1-row 5-button Slim Dock** (`Color`, `Active Brush ▾`, `Eraser`, `Stickers`, `Craft`) with `>= 48×48px` hitboxes and `>= 8px` gaps. Tapping `Stickers` opens the half-sheet **`#sticker-studio-drawer`** keeping the vertical live artboard interactive above it; tapping `Brush ▾` opens Brush & Size picker; tapping `Color` opens the 5-col (4-col `<= 340px`) palette.
- **Phone Landscape (`height <= 450px` in landscape: `844×390`, `915×412`):**
  - Slim `48px` Top Bar + single-column 5-button Left Dock + `0px` floating HUD, strictly inside `max(20px, env(safe-area-inset-left/right))` with anchored popovers clear of the left rail.

---

## 4. Destructive Safety, A11y & Tactile Audio (`AUDIO-HAPTICS-01`)

- **Non-Destructive Flow:** Prominent `+ New Sheet` auto-saves current art and opens fresh paper.
- **Clear Canvas:** Visual confirmation card (blank sheet + green Check / red X) AND pushes `clearLayer` onto Undo stack (1-tap rescue!).
- **Gallery Delete:** `1.5s` hold radial ring + `5s` Undo snackbar pill.
- **Parent Hold-Gate (`2000ms`):** Top-right padlock-gear opens adult settings (PNG Export, Print Sheet, JSON Backup/Restore, Tier Lock, Left-Handed Mirror, High Contrast, Reduced Motion, Color-Shape Helpers, Storage Meter, iOS Add-to-Home-Screen guide).
- **Audio & Haptics:** Default ON, synchronous `audioCtx.resume()` on first `pointerdown`, `-6 dBFS` soft limiter, **2 continuous foley channels** (crayon wax, marker, wet brush, rubber eraser) separate from **6 discrete chime voices** (glitter kalimba, bucket plop, scissor snip, unfold whoosh, sticker peel-pop, undo/redo marimba, tier triad). Android uses `navigator.vibrate(10..100ms)`; iOS uses graceful discrete sub-bass speaker thumps on discrete events only.
