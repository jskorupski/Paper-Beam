# Paperbeam

**Sunlit, offline-first, 100% private tactile creative art desk PWA for kids ages 5.5 to 9** — designed for modern iOS/iPadOS and Android tablets & phones (plus desktop).

## Highlights

- **100% Private & Offline-First:** Zero ads, zero analytics, zero tracking, zero external fonts or scripts. Everything saves locally on-device in IndexedDB (`DrawingStudioDB`) and works seamlessly in Airplane Mode after install.
- **Grows From Age 5.5 to 9 (3 Non-Destructive Studio Tiers):**
  - **Play (5–6):** Expressive starter art desk with 8 primary tools (Crayon, Marker, Watercolor, Rainbow/Glitter, Chalk, Airbrush/Spray, Magic Bucket, Soft Eraser), 10 CVD-safe colors + Paper White, Live Mirror (`2/4/6-way`), Basic Shapes, multi-finger co-drawing, Stay-Inside-Lines smart coloring, Paper Fold-Cutouts, Stickers, and Movie Replay.
  - **Create (6–7):** Unlocks Eyedropper, Pattern Brush, Pattern Maker (`Grid`, `Brick`, `Kaleidoscope`), all Shapes & Scene Stamps, deeper Live Symmetry (`Mirror Y`, `8-way`), `8-fold` & Accordion Fold-Cuts, 2 Paint Layers, and Pinch-Zoom/Pan.
  - **Studio (8–9):** Unlocks Fine Liner Ink, Smudge/Blend, continuous Size & Opacity sliders, Hue Ring + Saturation/Brightness Square, 3 Reorderable Paint Layers, `12-way` Kaleidoscope / Pinwheel / Spiral Symmetry, `Half-Drop` patterns, and *"Turn My Drawing into a Coloring Page"*.
- **6 Switchable Creative Themes:** Animals & Pets, Magical Fantasy, Nature & Seasons, Space & Robots, Dinosaurs/Vehicles/Underwater, and Everyday Life & Storytelling Scenes (36 procedural coloring pages, 72 die-cut stickers, 24 scene stamps, 12 starter patterns).
- **Parent Hold-Gate (2.0s Continuous Press):** Export high-res PNGs, print-ready sheets, atomic JSON backup/restore, Tier Lock, Left-Handed Layout Mirror, Accessibility toggles (High Contrast, Reduced Motion, Color-Shape Helpers), and Storage Meter.

## Scripts

- `npm run dev` — Local Vite dev server (`127.0.0.1:4173`)
- `npm run dev:lan` — LAN HTTPS server (`0.0.0.0:8443`) for physical iPad, iPhone & Android testing
- `npm run verify:fast` — Biome lint + Vitest unit/guardrail suite + TypeScript check + Vite build
- `npm run probe:ui` — Multi-viewport DOM geometry & child-ergonomics probe (`:4180`)
- `npm run audit:ux` — Autonomous live-browser CDP UX interaction & filmstrip auditor (`:4181`)
- `npm run audit:self` — Unified zero-human self-audit orchestrator (`--mode quick|milestone|full`)
- `npm run test:e2e` — Cross-platform Playwright E2E suite incl. WebKit smoke (`:4178`)
- `npm run test:visual` — Deterministic SwiftShader visual golden regression suite (`:4178`)
- `npm run verify:visual` — Full multi-viewport visual gallery harness (`:4179`)
- `npm run icons:generate` — Regenerate PWA icons, favicons, and `og-image.png`

## Deployment (Cloudflare Pages)

Static build outputs to `dist/` with strict COPPA CSP headers in `public/_headers`, SHA-256 auto-versioned `public/sw.js`, and SPA asset routing in `wrangler.jsonc`.
