<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/logo-dark.png" />
    <img src="public/logo-light.png" alt="PaperBeam Creative Studio logo" width="420" />
  </picture>

  <p>
    Offline-first art studio where simple strokes, folds, and cutouts turn into tactile craft on iPad, iPhone, Android, and desktop.
  </p>

  <p>
    <strong>Offline-first PWA &middot; Zero ads or tracking &middot; Designed for ages 5&ndash;9</strong>
  </p>

  <p>
    <a href="https://paperbeam.skorupski.org"><strong>Launch PaperBeam Live &rarr; paperbeam.skorupski.org</strong></a>
  </p>
</div>

---

PaperBeam feels like a calm art tabletop on paper cardstock — zero accounts, subscriptions, or noisy pop-ups. Kids paint with tactile brushes, color inside the lines, cut folded paper shapes, and replay every stroke saved locally on-device.

## Features

- **Tactile Brushes & Craft Paper:** Crayon, Marker, Watercolor, Rainbow/Glitter, Chalk, Spray, Magic Bucket, Fine Liner, Smudge, and Soft Eraser across **Warm Ivory**, **Cotton Watercolor**, **Kraft Craft**, and **Midnight** paper.
- **Curated & Magic Surprise Coloring Pages:** 36 illustrated pages plus procedural **Magic** generators (40 subjects across 4 themes) with portrait and landscape layouts, **No Spill** masking, and **Outline Page** photo-to-line conversion in Studio.
- **Paper Craft Studios:** Zoomed folded **Paper Cutouts** (`2–8` folds & Accordion), **Stickers** (`72` curated + **Make Own** die-cut studio), interactive **Shapes** (`Trail`, `Stamp`, `Grow`, `Box`), and seamless **Pattern Maker**.
- **Live Symmetry, Multi-Touch & Stylus:** Mirror, Kaleidoscope (`4–12`-way), Pinwheel, and Spiral guides across brushes, eraser, and shapes, alongside up to 3 layers, palm rejection, 5-finger painting in Play, 2-finger pinch-zoom/pan in Create & Studio, and Apple Pencil / Android S Pen / USI / Wacom stylus support (pressure, tilt/twist nibs, live hover preview, and hardware eraser/barrel button).
- **Sketchbook, Gallery & Replay:** Terracotta **`+ New`** sheet chooser, 1-tap **`My Art`** sheet browser (`All | Drawings | Coloring`, live count badge, `Now` pin & recency chips), local auto-saves, `1×/2×/4×` stroke-by-stroke Movie Replay, PNG export, and printable sheets.
- **Parent Controls:** Timed hold gates protect tier locks, high contrast, reduced motion, left-handed desk mirroring, app updates, and `.json` backups.

### Growth Stages

| Stage | Ages | Unlocked Capabilities |
| :--- | :---: | :--- |
| **Play** | 5–6 | Core brushes (fresh sheets auto-reset Eraser), `Brights` & `Softs`, mirrors, trail/stamp shapes, stickers, 2/4/6-fold punch cutouts, **No Spill** |
| **Create** | 6–7 | Eyedropper, Pattern Brush & Pattern Fill, Pattern Maker, Make Own stickers, 2 paint layers, `Grow` shapes, scissor & `S`/`L` punch cutouts, pinch-zoom/pan, `Light`/`Bold` opacity |
| **Studio** | 8–9 | Fine Liner, Smudge/Blend, `Size`/`Opacity` sliders & `Sharp`/`Soft` edges, custom color mixer + swatches, 3 layers, `Box` shapes, Glitter/Foil cutout paper, **Outline Page** |

## Install & Offline Updates

| Platform | How to Install |
| :--- | :--- |
| **Android, Chrome & Edge** | Tap **Install** in the top bar (tablets/desktop), **Desk** menu (phones), or **Parent Settings → Offline App**. |
| **iPhone & iPad (Safari)** | Tap **Install** for the 3-step **Add to Home Screen** guide (also protects artwork beyond Safari's 7-day tab cleanup). |
| **macOS Safari** | Choose **File → Add to Dock**. |

Updates are checked silently on launch, reconnect, and tab return, flushing local saves cleanly without ever reloading mid-stroke or inside open modals.

## Architecture

See the **[Technical Architecture Guide](docs/ARCHITECTURE.md)** for a full developer walkthrough of the rendering, input, and storage systems.

- **Canvas Engine:** Zero-framework TypeScript + Canvas2D layered stack with sparse `128×128` wet tile pooling, copy-on-write tile undo, and deterministic command logs.
- **Local Persistence:** On-device `IndexedDB` storing compressed `ArrayBuffer` tiles (`PBR2` / `deflate-raw`), delta commands, and async JPEG thumbnails with zero backend servers.
- **Strict CSP & Privacy:** Self-hosted `.woff2` fonts and SVG sprites, `default-src 'self'` CSP, SHA-256 versioned Service Worker, and zero analytics or cookies.
- **Accessibility:** Screen-reader landmarks, keyboard/live announcements, High Contrast borders, Reduced Motion, colorblind swatch symbols, and Left-Handed layout.

## Development

**Prerequisites:** Node.js 20.19+, npm, and Playwright Chromium (`./node_modules/.bin/playwright install chromium`) for browser suites.

```bash
npm install               # Install dependencies
npm run dev               # Local dev server (http://127.0.0.1:4173)
npm run dev:lan           # HTTPS LAN server for iPad/phone QA (:8443)
npm run verify:fast       # Biome lint + Vitest unit suite + tsc + Vite build
npm run test:e2e          # Cross-platform Playwright E2E suite
npm run audit:artwork     # Landscape & portrait coloring/craft contact-sheet audit
npm run audit:self        # Autonomous multi-viewport UI & gesture audit
npm run icons:generate    # Regenerate PWA icons, logos & OG card
```

### Static Deployment

Builds into `dist/` for Cloudflare Workers Static Assets ([wrangler.jsonc](wrangler.jsonc)) and strict cache/CSP headers ([public/_headers](public/_headers)):

```bash
VITE_SITE_URL=https://your-domain.example npm run build
VITE_SITE_URL=https://your-domain.example npm run icons:generate
```

### Project Layout

- `index.html`, `public/`, `src/main.ts` — App shell, strict CSP, service worker, and bootstrap
- `src/core/` — Pure math, brush geometry, flood-fill, symmetry, palettes, and binary codecs
- `src/content/` — Self-hosted icons, 36 curated + procedural coloring pages, stamps, stickers, and patterns
- `src/render/` — `CanvasStack`, tile pooling, paper textures, craft renderers, and Movie Replay
- `src/input/`, `src/storage/`, `src/audio/` — Multi-touch palm rejection, `IndexedDB` persistence, and procedural Web Audio foley & haptics
- `src/ui/`, `src/styles/` — Zero-framework responsive desk UI controllers, design tokens, and adaptive tablet/phone stylesheets
- `scripts/`, `tests/` — Autonomous multi-viewport probes, UX interaction audits, artwork audits, Vitest unit suites, and Playwright E2E/visual goldens

## License

Released under the [MIT License](LICENSE).
