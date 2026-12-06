# Child UX, Warm Tactile Art Desk & 3 Studio Tiers

Deep-dive specification for `src/ui/*`, `src/styles/*`, and `src/audio/*` across ages **5.5 to 9** on **modern iOS and Android phones & tablets**.

---

## 1. Sunlit Tactile Art Desk Visual System

- **Surface & Palette Tokens:**
  - Desk Surface: `#F2EAE0` (warm oat linen, subtle grain).
  - Default Paper: `#FCF9F2` (Warm Ivory, plus Cold-Press, Kraft Tan `#E8D4B7`, Starry Midnight `#1E2542`).
  - Clay/Wooden Buttons: `#FFFDF9`, `#E5D9C8` bevel, `3px` bottom lip depressing `2px` on press, `16px–20px` squircle radius.
  - Active Tool Cues (3 redundant colorblind-safe signals): `6px` lift toward paper + `#E86A33` warm coral ring (`#1B365D` in High Contrast) + `< 50ms` bounce & sound.
- **Typography (`public/fonts/`):** Self-hosted `Fraunces` (parent/brand accents) + `Plus Jakarta Sans` (clean adult parent controls). Kid-facing workspace uses **zero required reading**.
- **100% Distinct Zero-Text Silhouettes:** Every tool icon has a unique silhouette (stubby wax crayon, angled chisel marker, wide bristle brush, starburst rainbow/glitter, pouring bucket, pink block eraser, open safety scissors + folded wedge, peeling white-bordered heart sticker, repeating tile grid, framed coloring magnet, subtle padlock-gear Parent Gate).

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

- **Tablet Landscape (`>= 1024px`: iPad `1024×768`, iPad Air `1180×820`, Android Tablet `1280×800`):**
  - Top Calm Bar (`56–60px`): Gallery, Studio Tier Badge (`0.8s` hold / preview card), 4 Mode Pills (`Draw`, `Color`, `Fold`, `Stickers`, + `Create/Studio` overflow), Undo, Redo (appears after Undo in Play), Mute, Parent Hold-Gate (`2.0s`).
  - Left Rail (`76–84px`, mirrors Right in Left-Handed mode): 6 primary tools (`>= 56×56px`, `>= 12px` gap); size pebbles & paper/clear sit in anchored tool/paper popovers so vertical rail fits `768px` cleanly.
  - Bottom Centered Crayon Rack (`68–76px`): all swatches accessible with `>= 20px` bezel clearance.
- **Tablet Portrait (`768×1024`, `800×1280`):** Collapses direct mode pills into single chunky Studio Mode Pill; horizontal-scroll Crayon Rack with subtle edge affordance if `> 10` swatches.
- **Phone Portrait (`320–430px`: iPhone SE `320×568`, Android `360×800`, iPhone Pro `393×852`):**
  - Uses `height: var(--app-height, 100dvh)` (frozen when dialogs open) and defaults new sheets to **`1200×1600` (3:4 portrait)** so canvas keeps `~58–62%` area! Enables 1-tap `1× / 2×` Magnifier pill in ALL tiers (incl. Play) for tapping small coloring details.
  - Slim 4–5 slot Top Bar (`48px` hitboxes, `8px` gaps, `16px` min inset on `320px`); on `height <= 600px` (`iphone-se`), compact bottom dock toggles `[Tools | Colors]` with live active swatch badge.
- **Phone Landscape (`800×360`, `844×390`):**
  - Slim `48px` Top Strip + `52px` Left Tool Rail + `52px` Right Color Rail mounted strictly *below* top strip (`top: 52px`) and *inside* `max(20px, env(safe-area-inset-left/right))` — zero Dynamic Island / corner pill overlap!

---

## 4. Destructive Safety, A11y & Tactile Audio (`AUDIO-HAPTICS-01`)

- **Non-Destructive Flow:** Prominent `+ New Sheet` auto-saves current art and opens fresh paper.
- **Clear Canvas:** Visual confirmation card (blank sheet + green Check / red X) AND pushes `clearLayer` onto Undo stack (1-tap rescue!).
- **Gallery Delete:** `1.5s` hold radial ring + `5s` Undo snackbar pill.
- **Parent Hold-Gate (`2000ms`):** Top-right padlock-gear opens adult settings (PNG Export, Print Sheet, JSON Backup/Restore, Tier Lock, Left-Handed Mirror, High Contrast, Reduced Motion, Color-Shape Helpers, Storage Meter, iOS Add-to-Home-Screen guide).
- **Audio & Haptics:** Default ON, synchronous `audioCtx.resume()` on first `pointerdown`, `-6 dBFS` soft limiter, **2 continuous foley channels** (crayon wax, marker, wet brush, rubber eraser) separate from **6 discrete chime voices** (glitter kalimba, bucket plop, scissor snip, unfold whoosh, sticker peel-pop, undo/redo marimba, tier triad). Android uses `navigator.vibrate(10..100ms)`; iOS uses graceful discrete sub-bass speaker thumps on discrete events only.
