/**
 * Synchronous Pure-JS 32-bit RGBA Run-Length Codec (`src/core/rle-codec.ts`).
 * Compresses sparse 1600x1200 paint layers (`7.68 MB`) to ~50–600 KB synchronously in ~3ms
 * with zero async `toBlob` races and zero WebKit IOSurface allocation (`CANVAS-MEM-01`).
 *
 * Format:
 *   Header (12 bytes): 'PBR1' (4B magic) + pixelCount u32 LE (4B) + pairCount u32 LE (4B)
 *   Body: [runLength u32 LE (4B), rgba32 u32 LE (4B)] * pairCount
 */

const MAGIC = 0x31524250; // 'PBR1' LE

export function compressRgba32(pixels: Uint32Array): Uint8Array {
  const len = pixels.length;
  if (len === 0) {
    const empty = new Uint8Array(12);
    const dv = new DataView(empty.buffer);
    dv.setUint32(0, MAGIC, true);
    dv.setUint32(4, 0, true);
    dv.setUint32(8, 0, true);
    return empty;
  }

  // First pass counts exact RLE pairs so we allocate once with zero resizing
  let pairs = 1;
  let current = pixels[0] >>> 0;
  for (let i = 1; i < len; i++) {
    const next = pixels[i] >>> 0;
    if (next !== current) {
      pairs++;
      current = next;
    }
  }

  const out = new Uint8Array(12 + pairs * 8);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MAGIC, true);
  dv.setUint32(4, len, true);
  dv.setUint32(8, pairs, true);

  let writeOffset = 12;
  let runVal = pixels[0] >>> 0;
  let runLen = 1;

  for (let i = 1; i < len; i++) {
    const next = pixels[i] >>> 0;
    if (next === runVal) {
      runLen++;
    } else {
      dv.setUint32(writeOffset, runLen, true);
      dv.setUint32(writeOffset + 4, runVal, true);
      writeOffset += 8;
      runVal = next;
      runLen = 1;
    }
  }
  dv.setUint32(writeOffset, runLen, true);
  dv.setUint32(writeOffset + 4, runVal, true);

  return out;
}

export function decompressRgba32(encoded: Uint8Array): Uint32Array {
  if (encoded.byteLength < 12) {
    throw new Error('Invalid RLE buffer: truncated header');
  }
  const dv = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  if (dv.getUint32(0, true) !== MAGIC) {
    throw new Error('Invalid RLE buffer: bad magic header');
  }
  const pixelCount = dv.getUint32(4, true);
  const pairCount = dv.getUint32(8, true);
  if (encoded.byteLength !== 12 + pairCount * 8) {
    throw new Error('Invalid RLE buffer: length mismatch');
  }

  const out = new Uint32Array(pixelCount);
  let cursor = 0;
  let readOffset = 12;

  for (let i = 0; i < pairCount; i++) {
    const runLen = dv.getUint32(readOffset, true);
    const runVal = dv.getUint32(readOffset + 4, true);
    readOffset += 8;
    const end = Math.min(pixelCount, cursor + runLen);
    out.fill(runVal, cursor, end);
    cursor = end;
  }

  if (cursor !== pixelCount) {
    throw new Error(`Invalid RLE buffer: decoded ${cursor} pixels, expected ${pixelCount}`);
  }
  return out;
}
