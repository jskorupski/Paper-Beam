import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, loadEnv, type Plugin } from 'vite';

/** Minifies static SVG path `d` attribute syntax without altering geometry or arc flags. */
function minifySvgPathData(d: string): string {
  return d
    .trim()
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/([MmLlHhVvCcSsQqTtAaZz])\s+/g, '$1')
    .replace(/\s+([MmLlHhVvCcSsQqTtAaZz])/g, '$1')
    .replace(/(\d|\.)\s+-/g, '$1-');
}

const STANDALONE_SVG_PATH_RE =
  /^[Mm]\s*-?\d[\d.,\s+-]*[MmLlHhVvCcSsQqTtAaZz][\d.,\s+MmLlHhVvCcSsQqTtAaZz-]*$/;

/** Minifies a static SVG chunk inside a string or template quasi without touching `${...}` borders. */
function minifySvgQuasi(raw: string, isStart: boolean, isEnd: boolean): string {
  if (isStart && isEnd && STANDALONE_SVG_PATH_RE.test(raw.trim())) {
    return minifySvgPathData(raw);
  }
  if (!raw.includes('<') && !raw.includes('>') && !raw.includes('d="')) return raw;
  let out = raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/>\s+</g, '><')
    .replace(/\s+\/>/g, '/>')
    .replace(/\s+>/g, '>')
    .replace(/d="([^"]+)"/g, (_m, d: string) => `d="${minifySvgPathData(d)}"`)
    .replace(/([a-zA-Z0-9"'])\s{2,}(?=[a-zA-Z_-]+=)/g, '$1 ');
  if (isStart) out = out.replace(/^\s+(?=<)/, '');
  if (isEnd) out = out.replace(/(?<=>)\s+$/, '');
  return out;
}

/** Scans TS source and minifies SVG markup strictly inside string/template literal chunks. */
function minifySvgLiteralsInTs(code: string): string {
  let out = '';
  let i = 0;
  const len = code.length;
  while (i < len) {
    const ch = code[i];
    if (ch === '/' && code[i + 1] === '/') {
      const nl = code.indexOf('\n', i);
      const end = nl === -1 ? len : nl + 1;
      out += code.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      const close = code.indexOf('*/', i + 2);
      const end = close === -1 ? len : close + 2;
      out += code.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let j = i + 1;
      while (j < len && code[j] !== quote) {
        if (code[j] === '\\') j += 2;
        else j += 1;
      }
      const raw = code.slice(i + 1, j);
      out += quote + minifySvgQuasi(raw, true, true) + (j < len ? quote : '');
      i = j < len ? j + 1 : len;
      continue;
    }
    if (ch === '`') {
      out += '`';
      i += 1;
      let chunkStart = i;
      let isFirstChunk = true;
      while (i < len) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (code[i] === '`') {
          out += `${minifySvgQuasi(code.slice(chunkStart, i), isFirstChunk, true)}\``;
          i += 1;
          break;
        }
        if (code[i] === '$' && code[i + 1] === '{') {
          out += `${minifySvgQuasi(code.slice(chunkStart, i), isFirstChunk, false)}\${`;
          isFirstChunk = false;
          i += 2;
          let depth = 1;
          const exprStart = i;
          while (i < len && depth > 0) {
            const ec = code[i];
            if (ec === "'" || ec === '"' || ec === '`') {
              const q = ec;
              i += 1;
              while (i < len && code[i] !== q) {
                if (code[i] === '\\') i += 2;
                else i += 1;
              }
              if (i < len) i += 1;
              continue;
            }
            if (ec === '{') depth += 1;
            else if (ec === '}') depth -= 1;
            i += 1;
          }
          out += code.slice(exprStart, i);
          chunkStart = i;
          continue;
        }
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Build-time SVG comment, whitespace, and path `d` minifier (`enforce: 'pre'`) for `src/content/*`.
 * Keeps source SVGs human-readable while reclaiming ~24+ kB of minified bundle headroom.
 */
function contentSvgMinifyPlugin(): Plugin {
  return {
    name: 'paperbeam-content-svg-minify',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      if (!/[\\/]src[\\/]content[\\/].*\.ts$/.test(id)) return null;
      const minified = minifySvgLiteralsInTs(code);
      return minified === code ? null : { code: minified, map: null };
    },
  };
}

/** Strips HTML comments and inter-tag whitespace from production `dist/index.html`. */
function htmlMinifyPlugin(): Plugin {
  return {
    name: 'paperbeam-html-minify',
    apply: 'build',
    transformIndexHtml(html) {
      return html
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<([a-zA-Z0-9-]+)(\s[^>]*?)>/g, (_m, tag: string, attrs: string) => {
          const compact = attrs
            .replace(/\s*\n\s*/g, ' ')
            .replace(/\s{2,}/g, ' ')
            .trim();
          return compact ? `<${tag} ${compact}>` : `<${tag}>`;
        })
        .replace(/>\s+</g, '><')
        .trim();
    },
  };
}

/**
 * Automatically stamps a deterministic SHA-256 build hash and hashed bundle asset list
 * into `dist/sw.js` and `dist/version.json` on every `vite build`.
 * Guarantees installed PWAs detect updates reliably without manual `CACHE_VERSION` edits.
 */
function pwaAutoVersionPlugin(configuredSiteUrl?: string): Plugin {
  return {
    name: 'paperbeam-pwa-auto-version',
    apply: 'build',
    closeBundle() {
      const distDir = resolve(process.cwd(), 'dist');
      const swPath = resolve(distDir, 'sw.js');
      const versionJsonPath = resolve(distDir, 'version.json');
      const indexHtmlPath = resolve(distDir, 'index.html');
      const sitemapPath = resolve(distDir, 'sitemap.xml');
      const robotsPath = resolve(distDir, 'robots.txt');
      const assetsDir = resolve(distDir, 'assets');
      const pkgPath = resolve(process.cwd(), 'package.json');

      if (!existsSync(swPath) || !existsSync(indexHtmlPath)) return;

      const defaultSiteUrl = 'https://paperbeam.example.com';
      const siteUrl = (configuredSiteUrl || defaultSiteUrl).replace(/\/+$/, '');
      if (siteUrl !== defaultSiteUrl) {
        for (const p of [indexHtmlPath, sitemapPath, robotsPath]) {
          if (!existsSync(p)) continue;
          const body = readFileSync(p, 'utf8').replaceAll(defaultSiteUrl, siteUrl);
          writeFileSync(p, body, 'utf8');
        }
      }

      const hash = createHash('sha256');
      hash.update(readFileSync(indexHtmlPath));

      const assetUrls: string[] = [];
      if (existsSync(assetsDir)) {
        const files = readdirSync(assetsDir).sort();
        for (const file of files) {
          if (file.endsWith('.js') || file.endsWith('.css')) {
            const fullPath = resolve(assetsDir, file);
            hash.update(readFileSync(fullPath));
            assetUrls.push(`/assets/${file}`);
          }
        }
      }

      const fontsDir = resolve(distDir, 'fonts');
      if (existsSync(fontsDir)) {
        const fontFiles = readdirSync(fontsDir).sort();
        for (const file of fontFiles) {
          if (file.endsWith('.woff2')) {
            hash.update(readFileSync(resolve(fontsDir, file)));
          }
        }
      }

      for (const staticAsset of [
        'manifest.webmanifest',
        'early-install.js',
        'favicon.ico',
        'favicon-32x32.png',
        'favicon-48x48.png',
        'icon.svg',
        'icon-maskable.svg',
        'icon-192.png',
        'icon-512.png',
        'icon-maskable-192.png',
        'icon-maskable-512.png',
        'apple-touch-icon.png',
        'og-image.png',
        'logo-light.png',
        'logo-dark.png',
      ]) {
        const assetPath = resolve(distDir, staticAsset);
        if (existsSync(assetPath)) {
          hash.update(readFileSync(assetPath));
        }
      }

      hash.update(readFileSync(swPath));
      const shortHash = hash.digest('hex').slice(0, 8);
      let pkgVersion = '0.1.0';
      if (existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
          if (pkg.version) pkgVersion = pkg.version;
        } catch {
          // Fallback to default version string
        }
      }

      const cacheVersion = `paperbeam-v${pkgVersion}-${shortHash}`;

      let swContent = readFileSync(swPath, 'utf8');
      swContent = swContent.replace(
        /const CACHE_VERSION = ['"][^'"]+['"];/,
        `const CACHE_VERSION = '${cacheVersion}';`
      );
      if (assetUrls.length > 0) {
        const assetEntries = assetUrls.map((u) => `  '${u}',`).join('\n');
        swContent = swContent.replace(
          /const APP_SHELL_URLS = \[\n/,
          `const APP_SHELL_URLS = [\n${assetEntries}\n`
        );
      }
      writeFileSync(swPath, swContent, 'utf8');

      const versionPayload = {
        version: pkgVersion,
        buildHash: `pb-${shortHash}`,
        cacheVersion,
        releasedAt: new Date().toISOString(),
      };
      writeFileSync(versionJsonPath, `${JSON.stringify(versionPayload, null, 2)}\n`, 'utf8');
    },
  };
}

/**
 * Strict COPPA-clean security headers (`COPPA-ZERO-NET-01`), matching `public/_headers`.
 */
export const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; worker-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
  'X-Frame-Options': 'SAMEORIGIN',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

/**
 * Single-bundle offline-PWA warning threshold in kB of minified uncompressed JS (`BUNDLE-BUDGET-01`).
 */
export const SINGLE_BUNDLE_WARNING_LIMIT_KB = 1000;

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  return {
    base: '/',
    define: {
      __PAPERBEAM_LAN_DEVTOOLS__: 'false',
    },
    plugins: [
      contentSvgMinifyPlugin(),
      htmlMinifyPlugin(),
      pwaAutoVersionPlugin(process.env.VITE_SITE_URL || env.VITE_SITE_URL),
    ],
    build: {
      target: 'es2022',
      cssTarget: ['safari17.5', 'chrome123'],
      modulePreload: { polyfill: false },
      outDir: 'dist',
      assetsDir: 'assets',
      sourcemap: false,
      minify: true,
      chunkSizeWarningLimit: SINGLE_BUNDLE_WARNING_LIMIT_KB,
    },
    server: {
      host: '127.0.0.1',
      port: 4173,
      strictPort: true,
      headers: SECURITY_HEADERS,
    },
    preview: {
      host: '127.0.0.1',
      port: 4173,
      strictPort: true,
      headers: SECURITY_HEADERS,
    },
  };
});
