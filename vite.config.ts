import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, loadEnv, type Plugin } from 'vite';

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
    plugins: [pwaAutoVersionPlugin(process.env.VITE_SITE_URL || env.VITE_SITE_URL)],
    build: {
      target: 'es2022',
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
