# Child UX, Warm Tactile Art Desk & 3 Studio Tiers

Deep-dive specification for `src/ui/*`, `src/styles/*`, and `src/audio/*` across ages **5.5 to 9** on **modern iOS and Android phones & tablets**.

---

## 1. Atelier Storybook Option C Visual System

- **Surface & Palette Tokens:**
  - Desk Surface: `#F4ECE0` (birch oat linen, subtle grain).
  - Default Paper: `#FCF9F2` (Warm Ivory, plus Cold-Press, Kraft Tan `#E8D4B7`, Starry Midnight `#1E2542`).
  - Clay/Ceramic Buttons: `#FFFDF8` (`--ceramic-cream`), `#E4D6C1` bevel (`--clay-bevel`), `3px` bottom lip depressing `2px` on press, `16px–20px` squircle radius.
  - Active Tool Cues (3 redundant colorblind-safe signals): crisp `#D95D39` terracotta ring + subtle warm highlight + `< 50ms` bounce & sound (`#1B365D` in High Contrast). No `translateY`/`scale` layout shift on active buttons or swatches so neighbor touch gaps never shrink.
- **Typography (`public/fonts/`):** Self-hosted `Fraunces` (folio/brand headers) + `Plus Jakarta Sans` (early-reader 1–2 word labels & adult parent controls). Kid-facing workspace requires zero reading mastery.
- **Distinct Multicolor Illustrations + Simple Early-Reader CTAs:** Every tool (`Crayon`, `Marker`, `Paint`, `Magic`, `Fill`, `Eraser`, `Box`, `Colors`), Binder Notebook Index Tab (`Draw`, `Color`, `Cut`, `Stickers`, `Patterns`), and action pill pairs a distinctive multicolor SVG illustration (`src/content/ui-tool-icons.ts`, `src/content/ui-icons.ts`) with a simple 1–2 word label (`<= 2` short words) and full `aria-label`.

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
  - Top Calm Bar (`56px+`): `Gallery`, Studio Tier Pill (`0.8s` hold / preview card), docked wooden `[Undo | Redo]` rocker (dims `.is-disabled` instead of hiding to eliminate bar layout shift), `Sound`, `Lock` (`2.0s` hold).
  - Permanent **Binder Notebook Index Tabs** (`Draw`, `Color`, `Cut`, `Stickers`, `Patterns`) attached directly atop the ivory folio paper (`0` hidden studio menus, `0` horizontal scrollbars).
  - Left Rail (`>= 56×56px`, `>= 12px` gap, mirrors Right in Left-Handed mode): 6 primary brushes + `Box` (`Paper`, extra tier brushes, `New`, `Clear`); anchored popovers open clear of the top bar.
  - Flattened Ceramic **Paint Dish** along bottom (`Brights` / `Softs` / `Mix` tabs + wrap-free crayon wells + `>= 20px` bezel clearance); Studio `Mix` floats upward above the Paint Dish (`bottom: calc(100% + 10px)`) so active tool rails & canvas area stay unobstructed.
- **Phone Portrait (`<= 699px`: iPhone SE `320×568`, Android `360×800`, iPhone 13 Pro `390×844`, Galaxy S24 Ultra `412×915` / `412×783` Chrome):**
  - Uses `height: var(--app-height, 100dvh)` (frozen when dialogs open) and defaults blank sheets (and blank coloring exits) to **`1200×1600` (3:4 portrait)**. Enables 1-tap `1× / 2×` Magnifier pill in ALL tiers (incl. Play).
  - Zero-scroll **`4×2` Paint-Pot Dock** (`Colors`, `Crayon`, `Marker`, `Paint`, `Magic`, `Fill`, `Eraser`, `Box`) with `48×48px+` hitboxes and `>= 8px` gaps; tapping `Colors` opens the anchored 5-column (4-col `<= 340px`) color tray popover. Compact phones (`<= 365px`) tuck Tier Switcher cleanly inside `Box` so top-bar `[Undo | Redo]` never crowds.
- **Phone Landscape (`height <= 450px` in landscape: `844×390`, `915×412`):**
  - Slim `48px` Top Strip + zero-scroll **`2×4` Left Dock** + full-width Binder Tabs atop folio, strictly inside `max(20px, env(safe-area-inset-left/right))` with floating `6-col` Paint Dish & Box popovers anchored right of the dock.

---

## 4. Destructive Safety, A11y & Tactile Audio (`AUDIO-HAPTICS-01`)

- **Non-Destructive Flow:** Prominent `+ New Sheet` auto-saves current art and opens fresh paper.
- **Clear Canvas:** Visual confirmation card (blank sheet + green Check / red X) AND pushes `clearLayer` onto Undo stack (1-tap rescue!).
- **Gallery Delete:** `1.5s` hold radial ring + `5s` Undo snackbar pill.
- **Parent Hold-Gate (`2000ms`):** Top-right padlock-gear opens adult settings (PNG Export, Print Sheet, JSON Backup/Restore, Tier Lock, Left-Handed Mirror, High Contrast, Reduced Motion, Color-Shape Helpers, Storage Meter, iOS Add-to-Home-Screen guide).
- **Audio & Haptics:** Default ON, synchronous `audioCtx.resume()` on first `pointerdown`, `-6 dBFS` soft limiter, **2 continuous foley channels** (crayon wax, marker, wet brush, rubber eraser) separate from **6 discrete chime voices** (glitter kalimba, bucket plop, scissor snip, unfold whoosh, sticker peel-pop, undo/redo marimba, tier triad). Android uses `navigator.vibrate(10..100ms)`; iOS uses graceful discrete sub-bass speaker thumps on discrete events only.
