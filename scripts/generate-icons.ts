import { Buffer } from 'node:buffer';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const outDirArgIdx = process.argv.indexOf('--out-dir');
const ARTIFACT_SCRATCH_DIR =
  (outDirArgIdx >= 0 && process.argv[outDirArgIdx + 1]) ||
  process.env.VISUAL_OUT_DIR ||
  resolve(process.cwd(), 'test-results', 'visual');

const siteUrlArgIdx = process.argv.indexOf('--site-url');
const RAW_SITE_URL =
  (siteUrlArgIdx >= 0 && process.argv[siteUrlArgIdx + 1]) || process.env.VITE_SITE_URL || '';
const DISPLAY_DOMAIN = RAW_SITE_URL.replace(/^https?:\/\//i, '').replace(/\/+$/, '');

/**
 * Packs multiple RGBA PNG buffers (16x16, 32x32, 48x48) into a standard multi-resolution `.ico` binary.
 */
function buildMultiSizeIco(entries: ReadonlyArray<{ size: number; png: Uint8Array }>): Uint8Array {
  const count = entries.length;
  const headerSize = 6 + count * 16;
  let totalSize = headerSize;
  for (const entry of entries) {
    totalSize += entry.png.byteLength;
  }

  const out = Buffer.alloc(totalSize);
  out.writeUInt16LE(0, 0);
  out.writeUInt16LE(1, 2);
  out.writeUInt16LE(count, 4);

  let dataOffset = headerSize;
  for (let i = 0; i < count; i++) {
    const { size, png } = entries[i];
    const dirOffset = 6 + i * 16;
    out.writeUInt8(size >= 256 ? 0 : size, dirOffset);
    out.writeUInt8(size >= 256 ? 0 : size, dirOffset + 1);
    out.writeUInt8(0, dirOffset + 2);
    out.writeUInt8(0, dirOffset + 3);
    out.writeUInt16LE(1, dirOffset + 4);
    out.writeUInt16LE(32, dirOffset + 6);
    out.writeUInt32LE(png.byteLength, dirOffset + 8);
    out.writeUInt32LE(dataOffset, dirOffset + 12);
    Buffer.from(png).copy(out, dataOffset);
    dataOffset += png.byteLength;
  }
  return out;
}

function buildFontFaceCss(frauncesB64: string, jakartaB64: string): string {
  return `
    @font-face {
      font-family: 'Fraunces';
      src: url(data:font/woff2;base64,${frauncesB64}) format('woff2');
      font-weight: 400 900;
    }
    @font-face {
      font-family: 'Plus Jakarta Sans';
      src: url(data:font/woff2;base64,${jakartaB64}) format('woff2');
      font-weight: 400 800;
    }
  `;
}

async function main(): Promise<void> {
  const publicDir = resolve(process.cwd(), 'public');
  mkdirSync(ARTIFACT_SCRATCH_DIR, { recursive: true });

  const svgAny = readFileSync(resolve(publicDir, 'icon.svg'), 'utf8');
  const svgMaskable = readFileSync(resolve(publicDir, 'icon-maskable.svg'), 'utf8');
  const svgAppleTouch = svgMaskable.replace('scale(0.73)', 'scale(0.86)');
  const frauncesB64 = readFileSync(resolve(publicDir, 'fonts', 'fraunces-latin-var.woff2')).toString(
    'base64'
  );
  const jakartaB64 = readFileSync(resolve(publicDir, 'fonts', 'plus-jakarta-sans-latin-var.woff2')).toString(
    'base64'
  );
  const fontCss = buildFontFaceCss(frauncesB64, jakartaB64);

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const renderSvgToPngBuffer = async (
      svgMarkup: string,
      size: number,
      omitBackground: boolean
    ): Promise<Uint8Array> => {
      const page = await browser.newPage({
        viewport: { width: size, height: size },
        deviceScaleFactor: 1,
      });
      await page.setContent(
        `<!doctype html>
        <html>
          <head>
            <style>
              * { margin: 0; padding: 0; box-sizing: border-box; }
              html, body { width: ${size}px; height: ${size}px; overflow: hidden; background: transparent; }
              svg { width: ${size}px; height: ${size}px; display: block; }
            </style>
          </head>
          <body>${svgMarkup}</body>
        </html>`
      );
      const buf = (await page.screenshot({ type: 'png', omitBackground })) as Uint8Array;
      await page.close();
      return buf;
    };

    const renderSvgToPng = async (
      svgMarkup: string,
      size: number,
      outPath: string,
      omitBackground: boolean
    ): Promise<Uint8Array> => {
      const buf = await renderSvgToPngBuffer(svgMarkup, size, omitBackground);
      writeFileSync(outPath, buf);
      process.stdout.write(`Generated ${outPath} (${size}x${size})\n`);
      return buf;
    };

    await renderSvgToPng(svgAny, 192, resolve(publicDir, 'icon-192.png'), true);
    await renderSvgToPng(svgAny, 512, resolve(publicDir, 'icon-512.png'), true);
    await renderSvgToPng(svgMaskable, 192, resolve(publicDir, 'icon-maskable-192.png'), false);
    await renderSvgToPng(svgMaskable, 512, resolve(publicDir, 'icon-maskable-512.png'), false);
    await renderSvgToPng(svgAppleTouch, 180, resolve(publicDir, 'apple-touch-icon.png'), false);

    const ico16 = await renderSvgToPngBuffer(svgAny, 16, true);
    const ico32 = await renderSvgToPng(svgAny, 32, resolve(publicDir, 'favicon-32x32.png'), true);
    const ico48 = await renderSvgToPng(svgAny, 48, resolve(publicDir, 'favicon-48x48.png'), true);
    writeFileSync(
      resolve(publicDir, 'favicon.ico'),
      buildMultiSizeIco([
        { size: 16, png: ico16 },
        { size: 32, png: ico32 },
        { size: 48, png: ico48 },
      ])
    );

    const renderLogoLockup = async (variant: 'light' | 'dark', outPath: string): Promise<Uint8Array> => {
      const titleColor = variant === 'light' ? '#2B2017' : '#FBF5EA';
      const subColor = variant === 'light' ? '#6D5642' : '#DFCBB0';
      const page = await browser.newPage({ viewport: { width: 840, height: 192 }, deviceScaleFactor: 1 });
      await page.setContent(`<!doctype html>
        <html>
          <head>
            <style>
              ${fontCss}
              * { margin: 0; padding: 0; box-sizing: border-box; }
              html, body {
                width: 840px; height: 192px; overflow: hidden; background: transparent;
                display: flex; align-items: center; justify-content: center; gap: 30px;
                font-family: 'Plus Jakarta Sans', system-ui, sans-serif;
              }
              .mark { width: 148px; height: 148px; flex-shrink: 0; filter: drop-shadow(0 8px 14px rgba(56, 36, 18, 0.18)); }
              .mark svg { width: 100%; height: 100%; display: block; }
              .text { display: flex; flex-direction: column; justify-content: center; gap: 6px; }
              h1 { font-family: 'Fraunces', serif; font-size: 74px; font-weight: 800; line-height: 1; letter-spacing: -0.025em; color: ${titleColor}; }
              p { font-size: 25px; font-weight: 700; color: ${subColor}; letter-spacing: 0.005em; }
            </style>
          </head>
          <body>
            <div class="mark">${svgAny}</div>
            <div class="text">
              <h1>PaperBeam</h1>
              <p>Creative Offline Art Desk for Kids Ages 5–9</p>
            </div>
          </body>
        </html>`);
      await page.evaluate(() => document.fonts.ready);
      const buf = (await page.screenshot({ type: 'png', omitBackground: true })) as Uint8Array;
      writeFileSync(outPath, buf);
      await page.close();
      process.stdout.write(`Generated ${outPath} (840x192)\n`);
      return buf;
    };

    const logoLightPng = await renderLogoLockup('light', resolve(publicDir, 'logo-light.png'));
    const logoDarkPng = await renderLogoLockup('dark', resolve(publicDir, 'logo-dark.png'));

    const ogPage = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
    await ogPage.setContent(`<!doctype html>
      <html>
        <head>
          <style>
            ${fontCss}
            * { margin: 0; padding: 0; box-sizing: border-box; }
            body {
              width: 1200px; height: 630px; overflow: hidden; position: relative;
              display: flex; align-items: center; justify-content: center; gap: 68px;
              background:
                radial-gradient(circle at 18% 20%, rgba(155, 182, 255, 0.34) 0%, transparent 50%),
                radial-gradient(circle at 84% 82%, rgba(255, 194, 128, 0.34) 0%, transparent 48%),
                linear-gradient(145deg, #3D4E96 0%, #524B8A 55%, #7F4E73 100%);
              font-family: 'Plus Jakarta Sans', system-ui, sans-serif; color: #FCF6EA;
            }
            .beam {
              position: absolute; right: -90px; top: 82px; width: 760px; height: 196px;
              transform: rotate(-18deg); opacity: 0.25;
              background: linear-gradient(180deg, #FF5940 0 25%, #FFCB2B 25% 50%, #18C684 50% 75%, #32B2FF 75% 100%);
              -webkit-mask-image: linear-gradient(90deg, transparent 0%, rgba(0,0,0,0.85) 38%, black 100%);
              mask-image: linear-gradient(90deg, transparent 0%, rgba(0,0,0,0.85) 38%, black 100%);
            }
            .frame {
              position: relative; z-index: 1; display: flex; align-items: center; gap: 58px;
              padding: 48px 56px; border-radius: 40px;
              background: rgba(255, 252, 245, 0.12);
              border: 2.5px solid rgba(255, 245, 224, 0.28);
              box-shadow: 0 28px 60px rgba(24, 18, 44, 0.36);
            }
            .icon-wrap { width: 296px; height: 296px; flex-shrink: 0; filter: drop-shadow(0 18px 34px rgba(20,16,38,0.42)); }
            .icon-wrap svg { width: 100%; height: 100%; display: block; }
            .copy { max-width: 580px; }
            h1 { font-family: 'Fraunces', serif; font-size: 82px; font-weight: 800; letter-spacing: -0.025em; line-height: 1.02; margin-bottom: 16px; color: #FFF9EE; }
            p { font-size: 27px; line-height: 1.42; color: #EDE4D8; font-weight: 600; }
            .pills { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 26px; }
            .pill { padding: 10px 18px; border-radius: 999px; background: rgba(255, 250, 240, 0.16); border: 1.5px solid rgba(255, 242, 218, 0.34); font-size: 19px; font-weight: 700; color: #FFF6E5; }
            .domain { margin-top: 22px; font-size: 18px; font-weight: 700; color: #FAD8A6; letter-spacing: 0.02em; }
          </style>
        </head>
        <body>
          <div class="beam"></div>
          <div class="frame">
            <div class="icon-wrap">${svgAny}</div>
            <div class="copy">
              <h1>PaperBeam</h1>
              <p>Crayon strokes, Magic Surprise coloring, stickers &amp; paper cutouts — offline on every screen.</p>
              <div class="pills">
                <span class="pill">Ages 5–9</span>
                <span class="pill">Calm Offline PWA</span>
                <span class="pill">Draw &middot; Color &middot; Craft</span>
              </div>
              ${DISPLAY_DOMAIN ? `<div class="domain">${DISPLAY_DOMAIN}</div>` : ''}
            </div>
          </div>
        </body>
      </html>`);
    await ogPage.evaluate(() => document.fonts.ready);
    const ogBuf = (await ogPage.screenshot({ path: resolve(publicDir, 'og-image.png') })) as Uint8Array;
    await ogPage.close();
    process.stdout.write('Generated public/og-image.png (1200x630) and public/favicon.ico\n');

    // Emit compact visual verification contact sheet across OS masks, dark/light wallpapers, favicons, OG, and logos
    const auditPage = await browser.newPage({ viewport: { width: 1240, height: 860 }, deviceScaleFactor: 1 });
    const b64 = (u: Uint8Array) => `data:image/png;base64,${Buffer.from(u).toString('base64')}`;
    const maskableB64 = b64(await renderSvgToPngBuffer(svgMaskable, 256, false));
    const appleB64 = b64(readFileSync(resolve(publicDir, 'apple-touch-icon.png')));
    const iconB64 = b64(readFileSync(resolve(publicDir, 'icon-512.png')));
    await auditPage.setContent(`<!doctype html>
      <html>
        <head>
          <style>
            ${fontCss}
            * { margin: 0; padding: 0; box-sizing: border-box; }
            body { width: 1240px; height: 860px; padding: 22px; background: #F2ECE3; font-family: 'Plus Jakarta Sans', sans-serif; color: #2D2118; display: flex; flex-direction: column; gap: 14px; }
            h2 { font-size: 16px; font-weight: 800; }
            .row { display: grid; gap: 12px; }
            .row-top { grid-template-columns: repeat(6, 1fr); }
            .row-mid { grid-template-columns: 1fr 1fr; }
            .card { background: #FFFDF9; border: 1.5px solid #D9CBB8; border-radius: 14px; padding: 10px; display: flex; flex-direction: column; align-items: center; gap: 6px; }
            .card.dark { background: #1B1714; color: #F5ECE0; border-color: #463A30; }
            .lbl { font-size: 11px; font-weight: 700; opacity: 0.82; }
            .preview { width: 116px; height: 116px; display: flex; align-items: center; justify-content: center; }
            .preview img { width: 100%; height: 100%; object-fit: cover; display: block; }
            .m-circle { border-radius: 50%; overflow: hidden; }
            .m-squircle { border-radius: 26%; overflow: hidden; }
            .m-teardrop { border-radius: 50% 50% 50% 10%; overflow: hidden; }
            .fav-strip { display: flex; align-items: center; gap: 14px; height: 116px; }
            .fav-16 { width: 16px; height: 16px; }
            .fav-32 { width: 32px; height: 32px; }
            .fav-48 { width: 48px; height: 48px; }
            .og-box img { width: 100%; border-radius: 10px; border: 1px solid #D9CBB8; }
            .logos { display: flex; flex-direction: column; gap: 10px; width: 100%; }
            .logo-bg-light { background: #FFFFFF; padding: 12px; border-radius: 10px; border: 1px solid #E2D9CC; }
            .logo-bg-dark { background: #0D1117; padding: 12px; border-radius: 10px; }
            .logos img { width: 100%; max-height: 82px; object-fit: contain; display: block; }
          </style>
        </head>
        <body>
          <h2>PaperBeam Cross-Platform Icon, Adaptive Mask, Favicon, Logo &amp; OG Audit</h2>
          <div class="row row-top">
            <div class="card"><div class="preview"><img src="${iconB64}"/></div><div class="lbl">Light BG (any)</div></div>
            <div class="card dark"><div class="preview"><img src="${iconB64}"/></div><div class="lbl">Dark BG (any)</div></div>
            <div class="card"><div class="preview m-squircle"><img src="${appleB64}"/></div><div class="lbl">iOS 180px</div></div>
            <div class="card dark"><div class="preview m-circle"><img src="${maskableB64}"/></div><div class="lbl">Android Circle</div></div>
            <div class="card"><div class="preview m-teardrop"><img src="${maskableB64}"/></div><div class="lbl">Teardrop Mask</div></div>
            <div class="card"><div class="fav-strip"><img class="fav-16" src="${b64(ico16)}"/><img class="fav-32" src="${b64(ico32)}"/><img class="fav-48" src="${b64(ico48)}"/></div><div class="lbl">16 / 32 / 48px</div></div>
          </div>
          <div class="row row-mid">
            <div class="card og-box"><img src="${b64(ogBuf)}"/><div class="lbl">Open Graph / Twitter Card (1200x630)</div></div>
            <div class="card"><div class="logos"><div class="logo-bg-light"><img src="${b64(logoLightPng)}"/></div><div class="logo-bg-dark"><img src="${b64(logoDarkPng)}"/></div></div><div class="lbl">README Logos (GitHub Light &amp; Dark Themes)</div></div>
          </div>
        </body>
      </html>`);
    await auditPage.evaluate(() => document.fonts.ready);
    await auditPage.screenshot({
      path: resolve(ARTIFACT_SCRATCH_DIR, 'icon-audit-sheet.jpg'),
      type: 'jpeg',
      quality: 86,
    });
    await auditPage.close();
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
