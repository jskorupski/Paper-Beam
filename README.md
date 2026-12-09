<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/logo-dark.png" />
    <img src="public/logo-light.png" alt="Paperbeam Creative Studio logo" width="420" />
  </picture>

  <p>
    Where simple strokes, folds, and cutouts turn into tactile art on iPad, iPhone, Android, and desktop.
  </p>

  <p>
    <strong>Offline-first PWA &middot; Zero ads or tracking &middot; Designed for ages 5&ndash;9</strong>
  </p>

  <p>
    <a href="https://paperbeam.skorupski.org"><strong>Launch Paperbeam Live &rarr; paperbeam.skorupski.org</strong></a>
  </p>
</div>

---

Paperbeam feels like a calm art tabletop on paper cardstock: zero accounts, subscription walls, or noisy pop-ups. Kids pick up textured crayons or watercolor brushes, cut folded snowflakes, stamp custom stickers, and watch their artwork replay stroke by stroke — all stored locally on-device.

---

## Features

- **Tactile Brushes & Craft Paper Desk:** Crayon, Marker, Watercolor, Rainbow/Glitter, Chalk, rich-core Spray, Magic Flood-Fill Bucket, Fine Liner, Smudge, and Soft Eraser on a lightened warm **Craft Paper** tabletop (**Warm Ivory**, **Cotton Watercolor**, **Kraft Craft**, and **Midnight** dark mode with refined cardstock borders & unclipped edges; opening any fresh sheet automatically returns non-marking tools like Eraser to your previous brush).
- **36 Curated + Themed Magic Surprise Coloring Pages:** Six illustrated collections plus 5 lavender Magic cards inside **`+ New`** (**`?` Surprise** + themed **Animals**, **Fantasy**, **Nature**, and **Space** generators with **40 base characters/vehicles across 12 scenic habitats**, expressive moods/poses, and smart anti-repeat re-rolling), native portrait (`1200×1600`) & landscape (`1600×1200`) compositions that match phone upright screens and tablet/desktop widescreens full-viewport (plus non-destructive paintable margin expansion if you rotate mid-drawing), **No Spill** brush masking, a zero-shift floating **New** re-roll button before painting starts, and **Outline Page** conversion in Studio tier.
- **Paper Craft Studios:** Zoomed & crease-guided **Paper Cutout Studio** (`2–8` folds & Accordion, phone corner live preview, and **Glitter**/**Foil** craft paper in Studio), **Sticker Maker** (`72` curated stickers + **Make Own** die-cut studio in Create+ with distinct **Plain**, **Glitter**, and **Holo** borders), **Shapes** (age-scaled **Magic Trail**, **Stamp**, center-out **Grow**, and **Box** with **Fill/Outline** and floating dismiss pill), and seamless **Pattern Maker**.
- **Live Symmetry & Multi-Touch:** Mirror, Kaleidoscope (`4–12`-way), Pinwheel, and Spiral guides alongside up to 3 layers and 5-finger simultaneous painting with palm rejection.
- **Peek Sketchbook, Gallery & Movie Replay:** 1-tap **+ New** sheet chooser grouping dashed **Blank**, the sparkle-badged **Magic** generator tray (**Surprise** + 4 themes), and 36 scrolling **Coloring Pages** presets, a compact **Sheets ▾** switcher ribbon showing recent **Now / Last** sheets, full **Gallery** browsing with automatic on-device saves, `1×/2×/4×` stroke playback, PNG export, and printable sheets.
- **Parent Settings:** Smooth perimeter-glow timed holds on **Tier** (`0.8s`), **Gallery Delete** (`1.5s`), and **Lock** (`2.0s`) protect age locks, accessibility themes, offline updates, and `.json` backups.

### Three Growth Stages

| Stage | Ages | Focus |
| :--- | :---: | :--- |
| **Play** | 5–6 | Curated brushes (auto-restored from Eraser on new sheets), `Brights` & `Softs` colors, mirror symmetry, interactive `Trail`/`Stamp` (`Fill`/`Outline`) shapes, stickers with border styles, punch-only 4-fold cutouts, and **No Spill** |
| **Create** | 6–7 | Adds Eyedropper, Pattern Maker, Make Own stickers, 2 paint layers, `Grow` shapes + `S`/`L` punch & scissors cutouts, pinch-zoom/pan, and Soft/Bold opacity |
| **Studio** | 8–9 | Unlocks Fine Liner ink, Smudge/Blend, custom color mixer + swatches, 3 blendable layers, `Box` stretch shapes, Glitter/Foil cutout paper, and **Outline Page** coloring conversion |

---

## Install & Offline Updates

| Platform | How to Install |
| :--- | :--- |
| **Android, Chrome & Edge** | Tap **Install** in the top bar (tablets/desktop), **Desk** menu (phones), or **Parent Settings → Offline App**. |
| **iPhone & iPad (Safari)** | Tap **Install** to view the 3-step **Add to Home Screen** guide (**Safari → Share → Add to Home Screen**). Also protects saves from Safari&rsquo;s 7-day tab cleanup. |
| **macOS Safari** | Choose **File → Add to Dock**. |

Updates published to a live domain are checked silently in the background on launch, reconnect, and tab return — Paperbeam **never reloads mid-stroke** or while a modal is open, flushing local work before applying updates cleanly on idle resume or via **Parent Settings**.

---

## Under the Hood

- **Rendering Engine:** Framework-free TypeScript + Canvas2D layered stack with sparse `128×128` wet tile pooling, copy-on-write tile undo, and deterministic PRNG command logs for bit-exact Movie Replay.
- **On-Device Storage:** Local `IndexedDB` storing compressed `ArrayBuffer` tiles (`PBR2` / `deflate-raw`), delta stroke commands, and async JPEG thumbnails (never `Blob`), with zero backend servers.
- **Offline & Privacy Architecture:** Strictly self-hosted `.woff2` fonts and SVG sprites, `default-src 'self'` Content Security Policy, SHA-256 versioned service worker, and zero telemetry/cookies (COPPA-aligned).
- **Accessibility:** Full screen-reader landmarks (`aria-pressed`, `aria-label`, live announcements), High Contrast outlines, Reduced Motion mode, colorblind-safe swatches, and Left-Handed workspace mirroring.

---

## Development & Deployment

**Prerequisites:** Node.js 20+ and npm (plus Playwright Chromium via `./node_modules/.bin/playwright install chromium` for browser tests, and Google Chrome if running `npm run icons:generate`).

```bash
npm install               # Install dependencies
npm run dev               # Local dev server (http://127.0.0.1:4173)
npm run dev:lan           # HTTPS LAN server for iPad/phone QA (:8443)
npm run verify:fast       # Biome lint + Vitest unit suite + tsc + Vite build
npm run test:e2e          # Cross-platform Playwright E2E suite
npm run audit:artwork       # Landscape & portrait coloring/craft contact-sheet audit
npm run audit:self        # Autonomous multi-viewport UI & gesture audit
npm run icons:generate    # Regenerate PWA icons, logos & OG card
```

### Static Hosting & Custom Domain

Builds output to `dist/` with Cloudflare Workers Static Assets config ([wrangler.jsonc](wrangler.jsonc)) and strict cache/CSP headers ([public/_headers](public/_headers)):

```bash
# Stamp your canonical URL into dist/index.html, dist/sitemap.xml & dist/robots.txt
# (also supported via `.env.local` — see `.env.example`)
VITE_SITE_URL=https://your-domain.example npm run build

# Optional: include your domain on the generated Open Graph card
VITE_SITE_URL=https://your-domain.example npm run icons:generate
```

### Project Layout

- `index.html`, `public/early-install.js`, `src/main.ts` — App shell, strict CSP, metadata, and bootstrap
- `src/core/` — Pure math, brush geometry, flood-fill, fold symmetry, palettes, and codecs
- `src/content/` — Self-hosted icons, 36 curated coloring pages + `portrait-layouts.ts`, procedural Magic Surprise builders (landscape & portrait), stamps, 72 stickers, and 12 patterns
- `src/render/` — `CanvasStack`, tile pooling, paper textures, fold/sticker/pattern renderers, and replay
- `src/input/` & `src/storage/` — Multi-touch palm rejection, pointer pipeline, `IndexedDB`, and JSON/PNG export
- `src/ui/`, `src/styles/`, `scripts/`, `tests/` — Desk UI views, PWA install/update lifecycle, CSS, and audits

---

## License

Released under the [MIT License](LICENSE).
