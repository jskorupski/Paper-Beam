<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/logo-dark.png" />
    <img src="public/logo-light.png" alt="Paperbeam Creative Studio logo" width="420" />
  </picture>

  <p>
    <strong>Zero ads &middot; Zero accounts &middot; Zero analytics &middot; Works anywhere, even in Airplane Mode</strong>
  </p>

  <p>
    An open-source creative studio built for kids ages 5 to 9 across iPad, iPhone, Android tablets &amp; phones, and desktop browsers &mdash; with tactile art tools, 36 illustrated coloring pages, folded-paper cutouts, custom stickers, and Movie Replay.
  </p>
</div>

---

## Why Paperbeam?

Most creative apps for kids trade calm focus for subscription walls, noisy pop-ups, or background tracking. **Paperbeam** is built like a warm tabletop studio on paper card stock: kids pick up a tool, feel realistic wax crayon or soft chalk drag across textured paper, cut out folded snowflakes, stamp hand-drawn stickers, and replay how their drawing came to life.

Everything runs directly inside your browser using **100% on-device storage** (`IndexedDB`) with zero external servers or telemetry.

---

## Key Features

- **Natural Brushes & Paper Stocks:** Wax Crayon, Smooth Marker, Watercolor, Rainbow & Glitter Magic, Dusty Chalk, Paint Spray, Magic Flood-Fill Bucket, Fine Liner Ink, Blend/Smudge, and Soft Eraser on textured **Warm Ivory**, **Cotton Watercolor**, **Kraft Craft**, and **Midnight** paper stocks.
- **36 Illustrated Coloring Pages + Smart Assist:** Six themed collections (*Animals & Pets*, *Magical Fantasy*, *Nature & Seasons*, *Space & Robots*, *Dinos, Vehicles & Ocean*, and *Everyday & Stories*) with optional **Stay-Inside-Lines** masking. Older kids can also turn any freehand drawing into its own ink coloring sheet.
- **Tactile Paper Craft Studios:**
  - **Paper Cutout Studio:** Fold virtual paper (`2-`, `4-`, `6-`, `8-fold`, `4-panel` & `6-panel` Accordion folds), snip with safety scissors or punch shapes with live preview, unfold, and peel/move the die-cut paper across layers.
  - **Custom Sticker Maker:** Pick from 72 starter stickers or draw your own die-cut sticker, resize/rotate with visual handles, and stamp freely.
  - **Pattern Brush & Maker:** Paint with seamless Grid, Brick, Half-Drop, or Kaleidoscope tile patterns.
- **Live Symmetry & Multi-Layer Desk:** Horizontal, Vertical, `4-`, `6-`, `8-`, and `12-way` Kaleidoscope symmetry, Pinwheel, and Spiral guides, plus up to 3 reorderable paint layers and 5-finger simultaneous multi-touch painting with palm rejection.
- **Three Gentle Growth Stages:**
  - **Play (Ages 5&ndash;6):** Curated brushes, bold colors, mirror symmetry, shapes, stickers, cutouts, and Stay-Inside-Lines.
  - **Create (Ages 6&ndash;7):** Adds Eyedropper, Pattern Maker, 2 Paint Layers, more paper folds, Pinch-Zoom/Pan, and soft/bold opacity.
  - **Studio (Ages 8&ndash;9):** Unlocks Fine Liner Ink, Blend/Smudge, continuous sliders, color mixer + saved swatches, 3 layers, and drawing-to-coloring conversion.
- **Gallery & Movie Replay:** Every artwork saves automatically on your device with `1×`, `2×`, and `4×` stroke-by-stroke Movie Replay, printable sheets, and crisp PNG export.
- **Parent Settings (2-Second Hold Gate):** Press and hold the top-right **Lock** button for 2 seconds to lock stages, switch Left-Handed / High Contrast / Reduced Motion / Light-Dark theme, toggle sound and haptics, check local storage usage, apply offline updates, or export/restore portable `.json` studio backups.

---

## Install & Offline Updates

Paperbeam is a cross-platform **Progressive Web App (PWA)** designed to keep the canvas uncluttered while making offline installation one tap away:

- **Android, Chrome & Edge (Phone, Tablet, Desktop):** When your browser supports native installation, an **Install** button appears cleanly in the top-right utility bar on tablets/desktops (or inside the **Desk** menu on phones), as well as inside **Parent Settings → Offline App**. Tap it to install Paperbeam full-screen with its adaptive home screen icon.
- **iPhone & iPad (Safari):** iOS does not expose a native install banner, so **Install** inside the utility bar / **Desk** menu opens a visual 3-step **Add to Home Screen** guide (also shown inside **Parent Settings**). Open the site in **Safari → Share → Add to Home Screen** so Paperbeam runs full-screen offline and preserves saved artwork past Safari&rsquo;s 7-day tab cleanup window.
- **macOS Safari:** Choose **File → Add to Dock** in Safari (also summarized in **Parent Settings** when visiting on macOS Safari).
- **Automatic Offline Updates:** Whenever a new release is pushed to your domain, Paperbeam checks in the background on load, when coming back online, periodically while open, and when returning to an idle tab. It **never reloads mid-stroke** or while a dialog is open &mdash; pending updates flush local artwork state first, apply automatically on idle return, or can be applied immediately via **Apply Offline App Update** in **Parent Settings**.

---

## Privacy & Child Safety

- **Zero-Network COPPA Design:** Zero analytics SDKs, zero cookies, zero tracking beacons, zero external fonts/CDNs, and strict Content Security Policy (`default-src 'self'`).
- **Accessible by Default:** Screen-reader landmarks (`aria-pressed`, `aria-label`, live announcements), High Contrast palette mode, Reduced Motion support, colorblind-safe palettes, and Left-Handed desk mirroring.

---

## Developer Quick Start

### Prerequisites

- **Node.js 20+** and **npm**
- **Playwright Chromium** (`./node_modules/.bin/playwright install chromium`) for browser E2E/self-audit tests
- **Google Chrome** (used by `npm run icons:generate` via Playwright `channel: 'chrome'` when regenerating PNG assets)

### Commands

```bash
# 1. Install dependencies
npm install

# 2. Start local dev server (http://127.0.0.1:4173)
npm run dev

# 3. Start HTTPS LAN dev server for physical iPad/Android device testing (:8443)
npm run dev:lan

# 4. Fast lint + unit tests + typecheck + production build
npm run verify:fast

# 5. Autonomous browser & interaction self-audit
./node_modules/.bin/tsx scripts/self-audit.ts --skip-build --mode quick

# 6. Playwright E2E suite & visual golden regression checks
./node_modules/.bin/playwright test
./node_modules/.bin/playwright test -c playwright.visual.config.ts

# 7. Regenerate app icons, adaptive masks, README logos & social preview card
npm run icons:generate
```

### Deployment

Paperbeam builds static assets into `dist/` and ships with Cloudflare Workers Static Assets configuration (`wrangler.jsonc`) and security/cache headers (`public/_headers`):

```bash
# Default placeholder build (dist/index.html, dist/sitemap.xml & dist/robots.txt)
npm run build

# Stamp your own canonical domain into dist/index.html, dist/sitemap.xml & dist/robots.txt
# (also supported via `.env.local` — see `.env.example`)
VITE_SITE_URL=https://your-domain.example npm run build
```

When publishing under a custom domain and regenerating social cards, pass `--site-url` (or `VITE_SITE_URL`) before committing `public/og-image.png`: `VITE_SITE_URL=https://your-domain.example npm run icons:generate`. Keep `public/_headers` active so `/`, `/index.html`, `/sw.js`, `/manifest.webmanifest`, and `/version.json` stay `no-cache, no-store, must-revalidate` while hashed `/assets/*` bundles stay cached (`immutable`).

### Repository Layout

- `index.html`, `public/early-install.js`, `src/main.ts` — App shell, strict CSP, SEO/social metadata, and bootstrap
- `src/core/` — Framework-free math, brush geometry, flood-fill, fold symmetry, palettes, and replay codecs
- `src/content/` — Self-hosted UI icon sprites, 36 SVG coloring pages, 24 stamps, 72 starter stickers, and 12 patterns
- `src/render/` — Layered `CanvasStack`, tile pooling, paper textures, fold/sticker/pattern renderers, and replay playback
- `src/input/` — Multi-touch state machine, pointer handling, and viewport pinch/zoom guards
- `src/storage/` — IndexedDB `ArrayBuffer` tile storage, preferences, JSON backup, PNG export, and print helpers
- `src/ui/` & `src/styles/` — Accessible desk controls, dialogs, PWA install coordinator, update lifecycle, and responsive stylesheets
- `scripts/` & `tests/` — Vitest unit suites, Playwright E2E/visual suites, icon pipeline, and live browser audit tools

---

## License

Released under the [MIT License](LICENSE).
