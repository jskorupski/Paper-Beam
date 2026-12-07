/**
 * Synchronous Pure-JS 32-bit RGBA PackBits Codec (`src/core/rle-codec.ts`).
 * Compresses sparse 1600x1200 paint layers (`7.68 MB`) to ~50–600 KB synchronously in ~3ms
 * while capping incompressible data at `<= 1.001x` raw (`PBR2`), with backward-compatible
 * decoding for legacy `PBR1` buffers (`CANVAS-MEM-01`).
 */

const MAGIC_V1 = 0x31524250; // 'PBR1' LE
const MAGIC_V2 = 0x32524250; // 'PBR2' LE
const REPEAT_FLAG = 0x80000000;
const MIN_REPEAT_RUN = 3;

export function compressRgba32(pixels: Uint32Array): Uint8Array {
  const len = pixels.length;
  const maxBytes = 8 + (len + 1) * 4;
  const tmp = new Uint8Array(maxBytes);
  const dv = new DataView(tmp.buffer);
  dv.setUint32(0, MAGIC_V2, true);
  dv.setUint32(4, len, true);
  if (len === 0) return tmp.slice(0, 8);

  let writeOff = 8;
  let i = 0;
  let litStart = 0;

  const flushLiteral = (end: number): void => {
    const count = end - litStart;
    if (count <= 0) return;
    dv.setUint32(writeOff, count, true);
    writeOff += 4;
    for (let k = litStart; k < end; k++) {
      dv.setUint32(writeOff, pixels[k] >>> 0, true);
      writeOff += 4;
    }
    litStart = end;
  };

  while (i < len) {
    const val = pixels[i] >>> 0;
    let runEnd = i + 1;
    while (runEnd < len && pixels[runEnd] >>> 0 === val) {
      runEnd++;
    }
    const runLen = runEnd - i;
    if (runLen >= MIN_REPEAT_RUN) {
      flushLiteral(i);
      dv.setUint32(writeOff, (REPEAT_FLAG | runLen) >>> 0, true);
      dv.setUint32(writeOff + 4, val, true);
      writeOff += 8;
      i = runEnd;
      litStart = runEnd;
    } else {
      i = runEnd;
    }
  }
  flushLiteral(len);

  return tmp.slice(0, writeOff);
}

function readCompressedPixelCount(encoded: Uint8Array): { magic: number; pixelCount: number; dv: DataView } {
  if (encoded.byteLength < 8) {
    throw new Error('Invalid RLE buffer: truncated header');
  }
  const dv = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  const magic = dv.getUint32(0, true);
  if (magic !== MAGIC_V1 && magic !== MAGIC_V2) {
    throw new Error('Invalid RLE buffer: bad magic header');
  }
  if (magic === MAGIC_V1 && encoded.byteLength < 12) {
    throw new Error('Invalid RLE buffer: truncated PBR1 header');
  }
  return { magic, pixelCount: dv.getUint32(4, true), dv };
}

export function decompressRgba32Into(encoded: Uint8Array, out: Uint32Array): Uint32Array {
  const { magic, pixelCount, dv } = readCompressedPixelCount(encoded);
  if (out.length < pixelCount) {
    throw new Error(`Invalid RLE destination buffer: length ${out.length} < ${pixelCount}`);
  }

  if (magic === MAGIC_V1) {
    const pairCount = dv.getUint32(8, true);
    if (encoded.byteLength !== 12 + pairCount * 8) {
      throw new Error('Invalid RLE buffer: length mismatch');
    }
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

  let cursor = 0;
  let readOffset = 8;
  while (readOffset + 4 <= encoded.byteLength && cursor < pixelCount) {
    const ctrl = dv.getUint32(readOffset, true);
    readOffset += 4;
    if ((ctrl & REPEAT_FLAG) !== 0) {
      if (readOffset + 4 > encoded.byteLength) {
        throw new Error('Invalid PBR2 buffer: truncated repeat packet');
      }
      const runLen = ctrl & 0x7fffffff;
      const val = dv.getUint32(readOffset, true);
      readOffset += 4;
      const end = Math.min(pixelCount, cursor + runLen);
      out.fill(val, cursor, end);
      cursor = end;
    } else {
      const litLen = ctrl;
      if (readOffset + litLen * 4 > encoded.byteLength) {
        throw new Error('Invalid PBR2 buffer: truncated literal packet');
      }
      const end = Math.min(pixelCount, cursor + litLen);
      for (let i = cursor; i < end; i++) {
        out[i] = dv.getUint32(readOffset, true);
        readOffset += 4;
      }
      cursor = end;
    }
  }
  if (cursor !== pixelCount) {
    throw new Error(`Invalid PBR2 buffer: decoded ${cursor} pixels, expected ${pixelCount}`);
  }
  return out;
}

export function decompressRgba32(encoded: Uint8Array): Uint32Array {
  const { pixelCount } = readCompressedPixelCount(encoded);
  return decompressRgba32Into(encoded, new Uint32Array(pixelCount));
}
