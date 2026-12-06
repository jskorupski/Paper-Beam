import { Buffer } from 'node:buffer';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const ARTIFACT_SCRATCH_DIR = process.env.VISUAL_OUT_DIR ?? resolve(process.cwd(), 'test-results', 'visual');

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

async function main(): Promise<void> {
  const publicDir = resolve(process.cwd(), 'public');
  mkdirSync(ARTIFACT_SCRATCH_DIR, { recursive: true });

  const svgAny = readFileSync(resolve(publicDir, 'icon.svg'), 'utf8');
  const svgMaskable = readFileSync(resolve(publicDir, 'icon-maskable.svg'), 'utf8');
  const frauncesB64 = readFileSync(resolve(publicDir, 'fonts', 'fraunces-latin-var.woff2')).toString(
    'base64'
  );
  const jakartaB64 = readFileSync(resolve(publicDir, 'fonts', 'plus-jakarta-sans-latin-var.woff2')).toString(
    'base64'
  );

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

    const svgAppleTouch = svgAny
      .replace(
        '<rect x="6" y="6" width="500" height="500" rx="112"',
        '<rect x="0" y="0" width="512" height="512"'
      )
      .replace(
        '<rect x="6" y="6" width="500" height="500" rx="112"',
        '<rect x="0" y="0" width="512" height="512"'
      )
      .replace(
        '<rect x="10" y="10" width="492" height="492" rx="108" stroke="#DECBB3" stroke-width="4"/>',
        ''
      );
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

    const ogPage = await browser.newPage({
      viewport: { width: 1200, height: 630 },
      deviceScaleFactor: 1,
    });
    await ogPage.setContent(`<!doctype html>
      <html>
        <head>
          <style>
            @font-face { font-family: 'Fraunces'; src: url(data:font/woff2;base64,${frauncesB64}) format('woff2'); font-weight: 400 800; }
            @font-face { font-family: 'Plus Jakarta Sans'; src: url(data:font/woff2;base64,${jakartaB64}) format('woff2'); font-weight: 400 800; }
            * { margin: 0; padding: 0; box-sizing: border-box; }
            body {
              width: 1200px; height: 630px; overflow: hidden;
              display: flex; align-items: center; justify-content: center; gap: 64px;
              background: radial-gradient(circle at 22% 24%, #FFF1C2 0%, #F5EBDD 58%, #E9D9C2 100%);
              font-family: 'Plus Jakarta Sans', system-ui, sans-serif; color: #31251B;
            }
            .icon-wrap { width: 320px; height: 320px; filter: drop-shadow(0 18px 28px rgba(72,49,26,0.16)); }
            .copy { max-width: 560px; }
            h1 { font-family: 'Fraunces', serif; font-size: 76px; font-weight: 700; letter-spacing: -0.02em; margin-bottom: 16px; }
            p { font-size: 28px; line-height: 1.4; color: #5C4938; font-weight: 600; }
            .pills { display: flex; gap: 12px; margin-top: 28px; }
            .pill { padding: 10px 18px; border-radius: 999px; background: #FFFDF9; border: 2px solid #DECBB3; font-size: 20px; font-weight: 700; color: #4A392A; }
          </style>
        </head>
        <body>
          <div class="icon-wrap">${svgAny}</div>
          <div class="copy">
            <h1>Paperbeam</h1>
            <p>Sunlit creative art desk for drawing, smart coloring, paper cutouts, stickers &amp; patterns.</p>
            <div class="pills">
              <span class="pill">Ages 5–9</span>
              <span class="pill">Offline PWA</span>
              <span class="pill">100% Private</span>
            </div>
          </div>
        </body>
      </html>`);
    await ogPage.evaluate(() => document.fonts.ready);
    await ogPage.screenshot({ path: resolve(publicDir, 'og-image.png') });
    await ogPage.close();
    process.stdout.write('Generated public/og-image.png (1200x630) and public/favicon.ico\n');
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
