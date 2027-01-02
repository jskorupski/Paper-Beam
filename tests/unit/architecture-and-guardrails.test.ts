import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseViewportSpec, QUICK_VIEWPORT_KEYS, VIEWPORT_PRESETS } from '../../scripts/lib/agent-harness';
import {
  ARTBOARD_LANDSCAPE,
  ARTBOARD_PORTRAIT,
  COLORING_CACHE_MAX_ENTRIES,
  CURRENT_REPLAY_VERSION,
  IDB_VERSION,
  MAX_BACKING_STORE_BYTES,
  PALM_AREA_PX2,
  PALM_MAJOR_AXIS_PX,
  WET_TILE_POOL_CAP,
  WET_TILE_SIZE,
} from '../../src/core/constants';
import { DISPLAY_MAX_PIXELS } from '../../src/core/viewport-canvas-math';
import { EDGE_GRADIENT_THRESHOLD } from '../../src/render/coloring-converter';
import { SINGLE_BUNDLE_WARNING_LIMIT_KB } from '../../vite.config';

describe('PaperBeam Architectural, Privacy & Portability Guardrails', () => {
  const repoRoot = path.resolve(process.cwd());

  it('ARCH-ERGONOMICS-01 & RULE-BUDGET-01: enforces <= 800 lines, <= 45 KB file caps, AGENTS.md <= 14 KB, and REPO-PORTABILITY-01', () => {
    const trackedExtensions = new Set([
      '.ts',
      '.mts',
      '.css',
      '.html',
      '.md',
      '.js',
      '.json',
      '.jsonc',
      '.svg',
      '.xml',
      '.txt',
    ]);
    const ignoredDirs = new Set([
      'node_modules',
      'dist',
      '.git',
      '.certs',
      '.wrangler',
      'test-results',
      'playwright-report',
    ]);
    const ignoredFiles = new Set(['package-lock.json']);

    const collectFiles = (dir: string, acc: string[] = []): string[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (ignoredDirs.has(entry.name)) continue;
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          collectFiles(fullPath, acc);
        } else if (!ignoredFiles.has(entry.name) && trackedExtensions.has(path.extname(entry.name))) {
          acc.push(fullPath);
        }
      }
      return acc;
    };

    const files = collectFiles(repoRoot);
    expect(files.length).toBeGreaterThanOrEqual(15);

    const violations: string[] = [];
    const portabilityViolations: string[] = [];
    const forbiddenPatterns: Array<{ label: string; regex: RegExp }> = [
      { label: 'macOS user home path', regex: /\/Users\/[A-Za-z0-9][A-Za-z0-9._-]*/ },
      { label: 'Linux user home path', regex: /\/home\/[A-Za-z0-9][A-Za-z0-9._-]*/ },
      { label: 'Windows user home path', regex: /[A-Za-z]:\\Users\\[A-Za-z0-9][A-Za-z0-9._-]*/ },
      { label: 'Agent local config path', regex: /\.gemini\/[A-Za-z0-9][A-Za-z0-9._-]*/ },
      { label: 'PEM private key', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
      {
        label: 'API token or secret key',
        regex:
          /\b(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})\b/,
      },
      {
        label: 'Personal email address',
        regex: /\b[A-Za-z0-9._%+-]+@(gmail|yahoo|hotmail|outlook|icloud|protonmail|proton)\.[A-Za-z]{2,}\b/i,
      },
      {
        label: 'Private LAN IPv4 address',
        regex: /\b(192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3})\b/,
      },
      {
        label: 'Hardcoded personal domain or surname',
        regex: new RegExp(['sko', 'rupski'].join(''), 'i'),
      },
      {
        label: 'Host-specific agent harness term',
        regex: new RegExp(
          `${['Anti', 'gravity'].join('')}|${['Bypass', 'Sandbox'].join('')}|${['remote', 'preview-images'].join('-')}|${['compress', 'preview-images'].join('-')}`,
          'i'
        ),
      },
    ];

    for (const filePath of files) {
      const rel = path.relative(repoRoot, filePath);
      const buf = fs.readFileSync(filePath);
      const text = buf.toString('utf8');
      const lineCount = text.split('\n').length;
      const byteCount = buf.byteLength;
      const maxBytes = rel === 'AGENTS.md' ? 14_000 : 45_000;
      if (lineCount > 800 || byteCount > maxBytes) {
        violations.push(`${rel} (${lineCount} lines, ${byteCount} bytes, max ${maxBytes})`);
      }
      if (rel === 'tests/unit/architecture-and-guardrails.test.ts') continue;
      for (const { label, regex } of forbiddenPatterns) {
        if (rel === 'README.md' && label === 'Hardcoded personal domain or surname') continue;
        const match = text.match(regex);
        if (match) {
          portabilityViolations.push(`${rel}: ${label} (${match[0]})`);
        }
      }
    }

    expect(violations).toEqual([]);
    expect(portabilityViolations).toEqual([]);

    for (const refDoc of [
      'docs/ARCHITECTURE.md',
      'docs/ARCHITECTURE_AND_RULES.md',
      'docs/CANVAS_AND_CREATIVE_ENGINE.md',
      'docs/CHILD_UX_AND_STUDIO_TIERS.md',
      'docs/STORAGE_PWA_AND_PRIVACY.md',
      'docs/AGENT_VERIFICATION_PLAYBOOK.md',
      'docs/AGENT_PITFALLS.md',
      'docs/INTERACTION_PHILOSOPHY.md',
      '.agents/skills/paperbeam-workflow/SKILL.md',
    ]) {
      expect(fs.existsSync(path.join(repoRoot, refDoc)), `Missing required doc ${refDoc}`).toBe(true);
    }

    const indexHtml = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
    expect(indexHtml).toContain('id="sheets-nav-pill"');
    expect(indexHtml).toContain('id="btn-sheets-ribbon"');
    expect(indexHtml).toContain('id="sheets-count-badge"');
    expect(indexHtml).toContain('id="btn-quick-new-sheet"');
    expect(indexHtml).not.toContain('id="sheets-ribbon-popover"');
    expect(indexHtml).not.toContain('id="studio-mode-switch"');
    expect(indexHtml).not.toContain('id="studio-tabs"');
    expect(indexHtml).not.toContain('id="btn-coloring-pages"');
    expect(indexHtml).not.toContain('id="studio-quick-strip"');

    const panelAuditSrc = fs.readFileSync(
      path.join(repoRoot, 'scripts', 'lib', 'panel-radius-audit.ts'),
      'utf8'
    );
    expect(panelAuditSrc).toContain('btn-vclip');
    expect(panelAuditSrc).toContain('child-clip');
    expect(panelAuditSrc).toContain('text-clip');

    const mobileCss = fs.readFileSync(path.join(repoRoot, 'src', 'styles', 'mobile-slim-desk.css'), 'utf8');
    expect(mobileCss).toContain('grid-template-columns: auto auto minmax(0, 1fr)');

    const stylesDir = path.join(repoRoot, 'src', 'styles');
    const styleFilesOnDisk = fs
      .readdirSync(stylesDir)
      .filter((f) => f.endsWith('.css'))
      .sort();
    for (const cssFile of styleFilesOnDisk) {
      const cssBody = fs.readFileSync(path.join(stylesDir, cssFile), 'utf8');
      expect(cssBody, `Disallowed .folio-header flex-wrap in ${cssFile}`).not.toMatch(
        /\.folio-header\s*\{\s*flex-wrap:\s*wrap/
      );
    }

    const mainCss = fs.readFileSync(path.join(stylesDir, 'main.css'), 'utf8');
    const importedStyles = new Set<string>();
    for (const m of mainCss.matchAll(/@import\s+["']\.\/([^"']+\.css)["'];/g)) {
      importedStyles.add(m[1]);
      expect(fs.existsSync(path.join(stylesDir, m[1])), `Missing imported stylesheet ${m[1]}`).toBe(true);
    }
    for (const cssFile of styleFilesOnDisk) {
      if (cssFile === 'main.css') continue;
      expect(importedStyles.has(cssFile), `Orphan stylesheet not imported in main.css: ${cssFile}`).toBe(
        true
      );
    }

    expect(SINGLE_BUNDLE_WARNING_LIMIT_KB, 'BUNDLE-BUDGET-01 cap <= 1000 kB').toBeLessThanOrEqual(1000);

    const sleepViolations: string[] = [];
    for (const relDir of ['tests/e2e', 'tests/visual', 'scripts/ux-flows']) {
      const scanNoSleep = (dir: string): void => {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) scanNoSleep(full);
          else if (entry.name.endsWith('.ts')) {
            const body = fs.readFileSync(full, 'utf8');
            if (/\bwaitForTimeout\s*\(/.test(body)) {
              sleepViolations.push(path.relative(repoRoot, full));
            }
          }
        }
      };
      scanNoSleep(path.join(repoRoot, relDir));
    }
    expect(sleepViolations, 'waitForTimeout banned in E2E, visual, and ux-flows').toEqual([]);

    const scrollCss = fs.readFileSync(path.join(repoRoot, 'src', 'styles', 'scroll-policy.css'), 'utf8');
    expect(scrollCss).toContain('scrollbar-color:');
    expect(scrollCss).toContain('@supports not (scrollbar-color: auto)');
    expect(scrollCss).toContain('prefers-contrast: more');
    expect(scrollCss).toContain('scroll-state');
    expect(indexHtml).toContain('data-allow-scroll="y"');

    const wranglerJsonc = fs.readFileSync(path.join(repoRoot, 'wrangler.jsonc'), 'utf8');
    expect(wranglerJsonc).not.toContain('account_id');
    expect(wranglerJsonc).not.toContain('zone_id');
  });

  it('BROWSER-PURE-SRC-01 & COPPA-ZERO-NET-01: enforces zero Node imports in src/, zero analytics, self-hosted fonts, and strict CSP', () => {
    const collectSrc = (dir: string, acc: string[] = []): string[] => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collectSrc(full, acc);
        else if (entry.name.endsWith('.ts')) acc.push(full);
      }
      return acc;
    };

    for (const srcFile of collectSrc(path.join(repoRoot, 'src'))) {
      const body = fs.readFileSync(srcFile, 'utf8');
      expect(body).not.toMatch(/from\s+['"]node:/);
      expect(body).not.toContain('biome-ignore');
      expect(body).not.toMatch(/https?:\/\/(www\.)?(googletagmanager|google-analytics|cloudflareinsights)/);
      expect(body).not.toMatch(/<[a-z][^>]*\sstyle="/i);
    }

    const indexHtml = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
    expect(indexHtml).toContain("default-src 'self'");
    expect(indexHtml).toContain('user-scalable=no');
    expect(indexHtml).toContain('<meta name="color-scheme" content="light dark"');
    expect(indexHtml).not.toMatch(/<script\b(?![^>]*\bsrc=)/i);
    expect(indexHtml).not.toContain('fonts.googleapis.com');
    expect(indexHtml).not.toMatch(/\sstyle="/);

    const baseTokensCss = fs.readFileSync(path.join(repoRoot, 'src', 'styles', 'base-tokens.css'), 'utf8');
    expect(baseTokensCss).toContain('color-scheme: light dark');
    expect(baseTokensCss).toContain('light-dark(');

    const headers = fs.readFileSync(path.join(repoRoot, 'public', '_headers'), 'utf8');
    expect(headers).toContain("frame-ancestors 'self'");
    expect(headers).toContain('Referrer-Policy: no-referrer');

    const swJs = fs.readFileSync(path.join(repoRoot, 'public', 'sw.js'), 'utf8');
    expect(swJs).toContain('stripRedirectFlag');
    expect(swJs).toContain('/fonts/fraunces-latin-var.woff2');
    expect(swJs).toContain('/fonts/plus-jakarta-sans-latin-var.woff2');
  });

  it('VIEWPORT-ZOOM-LOCK-01 & CANVAS-MEM-01: validates CSS touch-action locks, memory caps, and 20-preset viewport parser', () => {
    for (const cssFile of fs.readdirSync(path.join(repoRoot, 'src', 'styles'))) {
      if (!cssFile.endsWith('.css')) continue;
      const cssBody = fs.readFileSync(path.join(repoRoot, 'src', 'styles', cssFile), 'utf8');
      expect(cssBody).not.toMatch(/touch-action:\s*(auto|manipulation)/);
      expect(cssBody).not.toMatch(/touch-action:[^;]*pinch-zoom/);
    }

    expect(ARTBOARD_LANDSCAPE.width * ARTBOARD_LANDSCAPE.height * 4).toBe(7_680_000);
    expect(ARTBOARD_PORTRAIT.width * ARTBOARD_PORTRAIT.height * 4).toBe(7_680_000);
    expect(WET_TILE_POOL_CAP * WET_TILE_SIZE * WET_TILE_SIZE * 4).toBeLessThanOrEqual(13_000_000);
    expect(MAX_BACKING_STORE_BYTES).toBe(96 * 1024 * 1024);

    // DOC-TEST-SYNC-01: keep architecture & playbook docs aligned with locked constants and matrix counts
    const archDoc = fs.readFileSync(path.join(repoRoot, 'docs', 'ARCHITECTURE_AND_RULES.md'), 'utf8');
    expect(archDoc).toContain(`${WET_TILE_SIZE}×${WET_TILE_SIZE}`);
    expect(archDoc).toContain(`${WET_TILE_POOL_CAP}`);
    expect(archDoc).toContain(`${PALM_MAJOR_AXIS_PX}`);
    expect(archDoc).toContain(`${PALM_AREA_PX2}`);
    expect(archDoc).not.toContain('256×256` cap `48`');
    expect(archDoc).not.toContain('cap 48 tiles');
    expect(archDoc).not.toContain('major >= 48');
    expect(archDoc).not.toContain('area >= 2200');

    const interactDoc = fs.readFileSync(path.join(repoRoot, 'docs', 'INTERACTION_PHILOSOPHY.md'), 'utf8');
    expect(interactDoc).not.toContain('ignores Symmetry');
    expect(interactDoc).toContain('#btn-gallery-new-sheet');

    const childUxDoc = fs.readFileSync(path.join(repoRoot, 'docs', 'CHILD_UX_AND_STUDIO_TIERS.md'), 'utf8');
    expect(childUxDoc).toContain('AUDIO_LIMITER_DBFS');
    expect(childUxDoc).toContain('AUDIO_FOLEY_CHANNELS');
    expect(childUxDoc).toContain('AUDIO_CHIME_POLYPHONY');
    expect(childUxDoc).not.toContain('<= 1160px');

    const playbookDoc = fs.readFileSync(
      path.join(repoRoot, 'docs', 'AGENT_VERIFICATION_PLAYBOOK.md'),
      'utf8'
    );
    expect(playbookDoc).not.toContain('18-shot');
    expect(playbookDoc).not.toContain('14 viewports');

    const canvasDoc = fs.readFileSync(path.join(repoRoot, 'docs', 'CANVAS_AND_CREATIVE_ENGINE.md'), 'utf8');
    const storageDoc = fs.readFileSync(path.join(repoRoot, 'docs', 'STORAGE_PWA_AND_PRIVACY.md'), 'utf8');
    const pitfallsDoc = fs.readFileSync(path.join(repoRoot, 'docs', 'AGENT_PITFALLS.md'), 'utf8');
    const formattedDisplayMax = DISPLAY_MAX_PIXELS.toLocaleString('en-US').replaceAll(',', '_');
    expect(DISPLAY_MAX_PIXELS).toBe(2_200_000);
    expect(archDoc).toContain(`DISPLAY_MAX_PIXELS = ${formattedDisplayMax}`);
    expect(pitfallsDoc).toContain(`DISPLAY_MAX_PIXELS = ${formattedDisplayMax}`);
    expect(archDoc).toContain(`EDGE_GRADIENT_THRESHOLD = ${EDGE_GRADIENT_THRESHOLD}`);
    expect(archDoc).toContain(`IDB_VERSION = ${IDB_VERSION}`);
    expect(archDoc).toContain(`CURRENT_REPLAY_VERSION = ${CURRENT_REPLAY_VERSION}`);
    expect(archDoc).toContain(`COLORING_CACHE_MAX_ENTRIES = ${COLORING_CACHE_MAX_ENTRIES}`);
    expect(archDoc).toContain('22%');
    expect(canvasDoc).toContain(`EDGE_GRADIENT_THRESHOLD = ${EDGE_GRADIENT_THRESHOLD}`);
    expect(canvasDoc).toContain('22%');
    expect(canvasDoc).not.toContain('> 35');
    expect(storageDoc).toContain(`IDB_VERSION = ${IDB_VERSION}`);
    expect(storageDoc).toContain('CURRENT_REPLAY_VERSION');
    expect(storageDoc).toContain(`COLORING_CACHE_MAX_ENTRIES = ${COLORING_CACHE_MAX_ENTRIES}`);

    const matrix = parseViewportSpec('matrix');
    expect(matrix).toHaveLength(21);
    expect(VIEWPORT_PRESETS['desktop-ultrawide'].width).toBe(2560);
    expect(VIEWPORT_PRESETS['ipad-pro-11-landscape'].width).toBe(1194);
    expect(QUICK_VIEWPORT_KEYS).toContain('ipad-mini-portrait');
    expect(QUICK_VIEWPORT_KEYS).toContain('ipad-pro-11-landscape');
    expect(QUICK_VIEWPORT_KEYS).toContain('iphone-se');
    expect(VIEWPORT_PRESETS['android-phone'].width).toBe(360);
    expect(VIEWPORT_PRESETS['iphone-13-pro-safari'].height).toBe(715);
    expect(VIEWPORT_PRESETS['s24-ultra-portrait'].width).toBe(412);
    expect(VIEWPORT_PRESETS['ipad-mini-portrait'].width).toBe(744);
    expect(VIEWPORT_PRESETS['ipad-landscape'].width).toBe(1024);
  });

  it('UI-ICON-STD-01: verifies every referenced #icon-* exists in the sprite and popover/modal dismiss buttons follow standard icon semantics', () => {
    const iconFiles = [
      fs.readFileSync(path.join(repoRoot, 'src', 'content', 'ui-icons.ts'), 'utf8'),
      fs.readFileSync(path.join(repoRoot, 'src', 'content', 'ui-tool-icons.ts'), 'utf8'),
    ].join('\n');
    const definedSymbols = new Set<string>();
    for (const m of iconFiles.matchAll(/<symbol\s+id="(icon-[^"]+)"/g)) {
      definedSymbols.add(m[1]);
    }

    const collectFiles = (dir: string, acc: string[] = []): string[] => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collectFiles(full, acc);
        else if (entry.name.endsWith('.ts')) acc.push(full);
      }
      return acc;
    };

    const indexHtml = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
    const sources: Array<{ file: string; text: string }> = [
      { file: 'index.html', text: indexHtml },
      ...collectFiles(path.join(repoRoot, 'src')).map((file) => ({
        file: path.relative(repoRoot, file),
        text: fs.readFileSync(file, 'utf8'),
      })),
    ];

    const missing: string[] = [];
    for (const { file, text } of sources) {
      for (const m of text.matchAll(/#(icon-[a-z0-9-]+)/g)) {
        if (!definedSymbols.has(m[1])) {
          missing.push(`${file}: #${m[1]}`);
        }
      }
    }
    expect(missing).toEqual([]);

    for (const id of [
      'btn-close-desk-menu',
      'btn-close-sticker-studio',
      'btn-close-color-tray',
      'btn-close-brush-popover',
      'btn-close-shapes-popover',
      'btn-close-symmetry-popover',
      'btn-close-addons-popover',
      'btn-close-paper-popover',
    ]) {
      const btnMatch = indexHtml.match(new RegExp(`id="${id}"[\\s\\S]*?<\\/button>`));
      expect(btnMatch?.[0], `${id} uses #icon-check`).toContain('#icon-check');
    }

    const layersViewSrc = fs.readFileSync(path.join(repoRoot, 'src', 'ui', 'layers-popover-view.ts'), 'utf8');
    expect(layersViewSrc).toMatch(/btn-close-layers-popover[\s\S]*?#icon-check/);

    for (const id of ['btn-close-coloring-picker']) {
      const btnMatch = indexHtml.match(new RegExp(`id="${id}"[\\s\\S]*?<\\/button>`));
      expect(btnMatch?.[0], `${id} uses #icon-close`).toContain('#icon-close');
    }

    for (const [rel, id] of [
      ['src/ui/studio-dialog-shells.ts', 'btn-close-fold-studio'],
      ['src/ui/studio-dialog-shells.ts', 'btn-close-pattern-studio'],
      ['src/ui/studio-dialog-shells.ts', 'btn-close-install-help'],
      ['src/ui/gallery-shell-and-toast.ts', 'btn-close-gallery'],
      ['src/ui/parent-gate-view.ts', 'btn-close-parent-gate'],
      ['src/render/replay-ui-builder.ts', 'btn-close-replay'],
    ] as const) {
      const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      expect(src, `${id} in ${rel} uses #icon-close`).toMatch(new RegExp(`${id}[\\s\\S]*?#icon-close`));
    }
  });

  it('SEO, Social Metadata, Manifest, License, Human README, and Zero Design-Option Metacommentary', () => {
    const indexHtml = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
    expect(indexHtml).toContain('<link rel="canonical" href="https://paperbeam.example.com/" />');
    expect(indexHtml).toContain('name="description"');
    expect(indexHtml).toContain('name="keywords"');
    expect(indexHtml).toContain('property="og:type" content="website"');
    expect(indexHtml).toContain('property="og:site_name" content="PaperBeam"');
    expect(indexHtml).toContain('property="og:title"');
    expect(indexHtml).toContain('property="og:description"');
    expect(indexHtml).toContain('property="og:image" content="https://paperbeam.example.com/og-image.png"');
    expect(indexHtml).toContain('property="og:image:width" content="1200"');
    expect(indexHtml).toContain('property="og:image:height" content="630"');
    expect(indexHtml).toContain('property="og:image:alt"');
    expect(indexHtml).toContain('name="twitter:card" content="summary_large_image"');
    expect(indexHtml).toContain('name="twitter:title"');
    expect(indexHtml).toContain('name="twitter:description"');
    expect(indexHtml).toContain('name="twitter:image" content="https://paperbeam.example.com/og-image.png"');
    expect(indexHtml).toContain('name="twitter:image:alt"');
    expect(indexHtml).toContain('name="theme-color"');
    expect(fs.existsSync(path.join(repoRoot, 'public', 'og-image.png'))).toBe(true);

    const manifestRaw = fs.readFileSync(path.join(repoRoot, 'public', 'manifest.webmanifest'), 'utf8');
    const manifest = JSON.parse(manifestRaw) as {
      name: string;
      short_name: string;
      description?: string;
      display?: string;
      icons: Array<{ src: string; sizes?: string; purpose?: string }>;
    };
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name).toBe('PaperBeam');
    expect(manifest.description).toBeTruthy();
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.some((i) => i.purpose === 'any')).toBe(true);
    expect(manifest.icons.some((i) => i.purpose === 'maskable')).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === '192x192')).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === '512x512')).toBe(true);
    for (const icon of manifest.icons) {
      const iconPath = path.join(repoRoot, 'public', icon.src.replace(/^\//, ''));
      expect(fs.existsSync(iconPath), `Missing manifest icon ${icon.src}`).toBe(true);
    }

    const sitemap = fs.readFileSync(path.join(repoRoot, 'public', 'sitemap.xml'), 'utf8');
    expect(sitemap).toContain('<urlset');
    expect(sitemap).toContain('<loc>https://paperbeam.example.com/</loc>');

    const robots = fs.readFileSync(path.join(repoRoot, 'public', 'robots.txt'), 'utf8');
    expect(robots).toContain('Sitemap: https://paperbeam.example.com/sitemap.xml');

    const envExample = fs.readFileSync(path.join(repoRoot, '.env.example'), 'utf8');
    expect(envExample).toContain('VITE_SITE_URL=');

    const license = fs.readFileSync(path.join(repoRoot, 'LICENSE'), 'utf8');
    expect(license).toContain('MIT License');

    const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
    expect(readme).toContain('public/logo-dark.png');
    expect(readme).toContain('public/logo-light.png');
    expect(readme).toContain('MIT License');
    expect(readme).toContain('Add to Home Screen');

    const scanTargets: string[] = [
      path.join(repoRoot, 'index.html'),
      path.join(repoRoot, 'README.md'),
      path.join(repoRoot, 'AGENTS.md'),
      path.join(repoRoot, '.agents', 'skills', 'paperbeam-workflow', 'SKILL.md'),
      path.join(repoRoot, 'public', 'manifest.webmanifest'),
    ];
    for (const dirName of ['src', 'docs']) {
      const walk = (d: string) => {
        for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
          const full = path.join(d, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (/\.(ts|css|md)$/.test(entry.name)) scanTargets.push(full);
        }
      };
      walk(path.join(repoRoot, dirName));
    }
    for (const file of scanTargets) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, `Leftover metacommentary in ${path.relative(repoRoot, file)}`).not.toMatch(
        /\batelier\b/i
      );
      expect(content, `Leftover option label in ${path.relative(repoRoot, file)}`).not.toMatch(
        /\boption\s+[1234abcd]\b/i
      );
    }

    // DOC-TEST-SYNC-01: verify markdown links, explicit repo paths, AGENTS module map, and zero stale labels
    const docFiles = [
      'README.md',
      'AGENTS.md',
      '.agents/skills/paperbeam-workflow/SKILL.md',
      ...fs
        .readdirSync(path.join(repoRoot, 'docs'))
        .filter((f) => f.endsWith('.md'))
        .map((f) => path.join('docs', f)),
    ];
    const staleTerms = [
      `${['sheets', 'ribbon', 'popover'].join('-')}`,
      `${'Sheets '}▾`,
      `${'Craft '}Box`,
      `${['brush', 'foley'].join('-')}`,
      `${['coloring', 'registry'].join('-')}`,
      `${'Studio '}Studio`,
      `${'Draw'}↔${'Color'}`,
      `${['append', 'Replay', 'Command'].join('')}`,
      `${['.box', 'scroll', 'body'].join('-')}`,
      `${'1.35'}×`,
      `${'<= 1160'}px`,
      `${['install', 'NativeApp', 'ZoomLock'].join('')}`,
      `${['MAX', 'DISPLAY', 'BACKING', 'PIXELS'].join('_')}`,
      `${['region', 'Mask', 'Canvas'].join('')}`,
      `${['clear', 'Layer'].join('')}`,
      `${'r=3 '}dilate`,
    ];
    const knownTsCssBasenames = new Set<string>();
    const collectBasenames = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (
          entry.name === 'node_modules' ||
          entry.name === 'dist' ||
          entry.name === '.git' ||
          entry.name === 'test-results' ||
          entry.name === 'playwright-report'
        ) {
          continue;
        }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collectBasenames(full);
        else if (entry.name.endsWith('.ts') || entry.name.endsWith('.css')) {
          knownTsCssBasenames.add(entry.name);
        }
      }
    };
    collectBasenames(repoRoot);
    const staleBtnGalleryNewRe = new RegExp(`#${['btn', 'gallery', 'new'].join('-')}(?!-sheet)\\b`);
    for (const relDoc of docFiles) {
      const docAbs = path.join(repoRoot, relDoc);
      const docDir = path.dirname(docAbs);
      const raw = fs.readFileSync(docAbs, 'utf8');
      for (const term of staleTerms) {
        expect(raw, `Stale doc term "${term}" in ${relDoc}`).not.toContain(term);
      }
      expect(raw, `Stale #btn-gallery-new ID in ${relDoc}`).not.toMatch(staleBtnGalleryNewRe);
      const noCode = raw.replace(/```[\s\S]*?```/g, '');
      for (const linkMatch of noCode.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
        const target = linkMatch[1].split('#')[0].trim();
        if (!target || /^(https?:|mailto:)/.test(target) || target.includes('*')) continue;
        const resolved = path.resolve(docDir, target);
        expect(fs.existsSync(resolved), `Broken link in ${relDoc}: ${linkMatch[1]}`).toBe(true);
      }
      for (const pathMatch of noCode.matchAll(
        /`((?:src|scripts|public|docs|tests|\.agents)\/[A-Za-z0-9._/-]+\.(?:ts|mts|js|css|html|md|jsonc?|woff2|png|svg))`/g
      )) {
        const relTarget = pathMatch[1];
        if (relTarget.includes('*')) continue;
        expect(fs.existsSync(path.join(repoRoot, relTarget)), `Dead path in ${relDoc}: ${relTarget}`).toBe(
          true
        );
      }
      for (const bareMatch of noCode.matchAll(/`([A-Za-z0-9._-]+\.(?:ts|css))`/g)) {
        const filename = bareMatch[1];
        if (filename.includes('*')) continue;
        expect(
          knownTsCssBasenames.has(filename),
          `Unknown bare filename reference in ${relDoc}: ${filename}`
        ).toBe(true);
      }
    }

    const agentsRaw = fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8');
    const dirChecks: Array<{ prefix: string; ext: string; dir: string }> = [
      { prefix: '`src/core/`', ext: '.ts', dir: 'src/core' },
      { prefix: '`src/render/`', ext: '.ts', dir: 'src/render' },
      { prefix: '`src/input/`', ext: '.ts', dir: 'src/input' },
      { prefix: '`src/storage/`', ext: '.ts', dir: 'src/storage' },
      { prefix: '`src/audio/`', ext: '.ts', dir: 'src/audio' },
      { prefix: '`src/ui/`', ext: '.ts', dir: 'src/ui' },
    ];
    for (const { prefix, ext, dir } of dirChecks) {
      const row = agentsRaw.split('\n').find((line) => line.startsWith(`| ${prefix}`));
      expect(row, `Missing AGENTS.md Section 3 row for ${prefix}`).toBeTruthy();
      const listed = new Set<string>();
      for (const mod of row?.matchAll(/`([a-z0-9-]+)`/g) ?? []) {
        listed.add(mod[1]);
        const candidate = path.join(repoRoot, dir, `${mod[1]}${ext}`);
        expect(fs.existsSync(candidate), `Dead module in AGENTS.md ${prefix}: ${mod[1]}`).toBe(true);
      }
      const onDisk = fs
        .readdirSync(path.join(repoRoot, dir), { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith(ext))
        .map((e) => e.name.slice(0, -ext.length));
      for (const modName of onDisk) {
        expect(listed.has(modName), `Missing module in AGENTS.md ${prefix}: ${modName}`).toBe(true);
      }
    }

    // Keep user-facing app UI, SEO metadata, manifest, and share imagery free of privacy/COPPA/tracking claims
    for (const rel of [
      'index.html',
      'public/manifest.webmanifest',
      'scripts/generate-icons.ts',
      'src/ui/parent-gate-modal.ts',
      'src/ui/parent-gate-view.ts',
      'src/ui/studio-dialog-shells.ts',
      'src/ui/gallery-shell-and-toast.ts',
      'src/render/replay-ui-builder.ts',
      'src/ui/pwa-install-controller.ts',
    ]) {
      const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      expect(content, `Avoid user-facing COPPA/private/tracking copy in ${rel}`).not.toMatch(
        /\b(coppa|privacy|zero ads|tracking|100% private|private on-device|Calm, Private)\b/i
      );
    }
  });
});
