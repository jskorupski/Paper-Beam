/**
 * Synchronous Pure-JS 32-bit RGBA PackBits Codec (`src/core/rle-codec.ts`).
 * Compresses sparse 1600x1200 paint layers (`7.68 MB`) to ~50–600 KB synchronously in ~3ms
 * while capping incompressible data at `<= 1.001x` raw (`PBR2`), with backward-compatible
 * decoding for legacy `PBR1` buffers (`CANVAS-MEM-01`).
 */

const MAGIC_V1 = 0x31524250; // 'PBR1' LE
const MAGIC_V2 = 0x32524250; // 'PBR2' LE
const MAGIC_BYTES = 0x31424250; // 'PBB1' LE
const MAGIC_U16 = 0x31554250; // 'PBU1' LE
const REPEAT_FLAG = 0x80000000;
const MIN_REPEAT_RUN = 3;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const ALPHA_MASK_32 = IS_LITTLE_ENDIAN ? 0xff000000 : 0x000000ff;

let scratchU32: Uint32Array | null = null;

function getEncodeScratchU32(minWords: number): Uint32Array {
  if (!scratchU32 || scratchU32.length < minWords) {
    scratchU32 = new Uint32Array(minWords);
  }
  return scratchU32;
}

/** Releases the transient RGBA PackBits encoding scratch buffer. */
export function disposeRleScratch(): void {
  scratchU32 = null;
}

/** Fast scan verifying whether any pixel in `pixels` has non-zero alpha. */
export function isAllTransparentRgba(pixels: Uint32Array): boolean {
  for (let i = 0; i < pixels.length; i++) {
    if ((pixels[i] & ALPHA_MASK_32) !== 0) return false;
  }
  return true;
}

/** Emits a minimal 16-byte `PBR2` run token representing `pixelCount` transparent pixels. */
export function encodeBlankRle(pixelCount: number): Uint8Array {
  const out = new Uint32Array(4);
  if (IS_LITTLE_ENDIAN) {
    out[0] = MAGIC_V2;
    out[1] = pixelCount >>> 0;
    out[2] = (REPEAT_FLAG | pixelCount) >>> 0;
    out[3] = 0;
    return new Uint8Array(out.buffer);
  }
  const buf = new Uint8Array(16);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, MAGIC_V2, true);
  dv.setUint32(4, pixelCount, true);
  dv.setUint32(8, (REPEAT_FLAG | pixelCount) >>> 0, true);
  dv.setUint32(12, 0, true);
  return buf;
}

/** Encodes `Uint32Array` RGBA pixels in `PBR2` PackBits-32 format (`<= 1.001x` worst case). */
export function compressRgba32(pixels: Uint32Array): Uint8Array {
  const len = pixels.length;
  if (len === 0) {
    const empty = new Uint8Array(8);
    const dv = new DataView(empty.buffer);
    dv.setUint32(0, MAGIC_V2, true);
    return empty;
  }

  if (IS_LITTLE_ENDIAN) {
    const out32 = getEncodeScratchU32(len + 64);
    out32[0] = MAGIC_V2;
    out32[1] = len >>> 0;
    let w = 2;
    let i = 0;
    let litStart = 0;

    const flushLit = (end: number): void => {
      const count = end - litStart;
      if (count <= 0) return;
      out32[w++] = count >>> 0;
      for (let k = litStart; k < end; k++) {
        out32[w++] = pixels[k];
      }
      litStart = end;
    };

    while (i < len) {
      const val = pixels[i];
      let runEnd = i + 1;
      while (runEnd < len && pixels[runEnd] === val) {
        runEnd++;
      }
      const runLen = runEnd - i;
      if (runLen >= MIN_REPEAT_RUN) {
        flushLit(i);
        out32[w++] = (REPEAT_FLAG | runLen) >>> 0;
        out32[w++] = val;
        i = runEnd;
        litStart = runEnd;
      } else {
        i = runEnd;
      }
    }
    flushLit(len);
    return new Uint8Array(out32.buffer, 0, w * 4).slice();
  }

  const maxBytes = 8 + (len + 1) * 4;
  const tmp = new Uint8Array(maxBytes);
  const dv = new DataView(tmp.buffer);
  dv.setUint32(0, MAGIC_V2, true);
  dv.setUint32(4, len, true);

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

/** Decodes a `PBR1` or `PBR2` buffer directly into `out` without intermediate allocations. */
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

  if (IS_LITTLE_ENDIAN && (encoded.byteOffset & 3) === 0 && (encoded.byteLength & 3) === 0) {
    const src32 = new Uint32Array(encoded.buffer, encoded.byteOffset, encoded.byteLength >>> 2);
    let cursor = 0;
    let r = 2;
    while (r < src32.length && cursor < pixelCount) {
      const ctrl = src32[r++];
      if ((ctrl & REPEAT_FLAG) !== 0) {
        if (r >= src32.length) throw new Error('Invalid PBR2 buffer: truncated repeat packet');
        const runLen = ctrl & 0x7fffffff;
        const val = src32[r++];
        const end = Math.min(pixelCount, cursor + runLen);
        out.fill(val, cursor, end);
        cursor = end;
      } else {
        const litLen = ctrl;
        if (r + litLen > src32.length) throw new Error('Invalid PBR2 buffer: truncated literal packet');
        const count = Math.min(litLen, pixelCount - cursor);
        out.set(src32.subarray(r, r + count), cursor);
        r += litLen;
        cursor += count;
      }
    }
    if (cursor !== pixelCount) {
      throw new Error(`Invalid PBR2 buffer: decoded ${cursor} pixels, expected ${pixelCount}`);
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

/** Allocates an output buffer matching `encoded` pixel count and decodes into it. */
export function decompressRgba32(encoded: Uint8Array): Uint32Array {
  const { pixelCount } = readCompressedPixelCount(encoded);
  return decompressRgba32Into(encoded, new Uint32Array(pixelCount));
}

/** Returns true when `bytes` begins with a `PBR1` or `PBR2` RGBA RLE header. */
export function isCompressedRgbaBuffer(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x42 &&
    bytes[2] === 0x52 &&
    (bytes[3] === 0x31 || bytes[3] === 0x32)
  );
}

/** Validates complete `PBR1`/`PBR2` header and packet bounds without allocating pixel buffers. */
export function isValidCompressedRgbaBuffer(bytes: Uint8Array, expectedPixels: number): boolean {
  if (!isCompressedRgbaBuffer(bytes)) return false;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = dv.getUint32(0, true);
  if (dv.getUint32(4, true) !== expectedPixels) return false;
  if (magic === MAGIC_V1) {
    if (bytes.byteLength < 12) return false;
    const pairCount = dv.getUint32(8, true);
    if (bytes.byteLength !== 12 + pairCount * 8) return false;
    let cursor = 0;
    let off = 12;
    for (let i = 0; i < pairCount; i++) {
      cursor = Math.min(expectedPixels, cursor + dv.getUint32(off, true));
      off += 8;
    }
    return cursor === expectedPixels;
  }
  let cursor = 0;
  let off = 8;
  while (off + 4 <= bytes.byteLength && cursor < expectedPixels) {
    const ctrl = dv.getUint32(off, true);
    off += 4;
    if ((ctrl & REPEAT_FLAG) !== 0) {
      if (off + 4 > bytes.byteLength) return false;
      cursor = Math.min(expectedPixels, cursor + (ctrl & 0x7fffffff));
      off += 4;
    } else {
      if (ctrl > (bytes.byteLength - off) >>> 2) return false;
      cursor = Math.min(expectedPixels, cursor + ctrl);
      off += ctrl * 4;
    }
  }
  return cursor === expectedPixels;
}

/** Compresses an RGBA `Uint8ClampedArray` into a tight `byteOffset === 0` `PBR2` `ArrayBuffer`. */
export function compressAssetRgbaBuffer(rgba: Uint8ClampedArray): ArrayBuffer {
  const px32 =
    (rgba.byteOffset & 3) === 0
      ? new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.byteLength >>> 2)
      : new Uint32Array(rgba.slice().buffer);
  const compressed = compressRgba32(px32);
  if (compressed.byteOffset === 0 && compressed.byteLength === compressed.buffer.byteLength) {
    return compressed.buffer as ArrayBuffer;
  }
  return compressed.slice().buffer;
}

/** Decodes either `PBR1`/`PBR2`-compressed or legacy raw RGBA asset bytes into `outRgba`. */
export function decodeAssetRgbaToBytes(
  rgbaBytes: ArrayBuffer,
  outRgba: Uint8ClampedArray,
  expectedPixels: number
): void {
  const raw = new Uint8Array(rgbaBytes);
  if (isCompressedRgbaBuffer(raw)) {
    const { pixelCount } = readCompressedPixelCount(raw);
    if (pixelCount !== expectedPixels) {
      throw new Error(`Invalid compressed asset pixel count: got ${pixelCount}, expected ${expectedPixels}`);
    }
    decompressRgba32Into(raw, new Uint32Array(outRgba.buffer, outRgba.byteOffset, expectedPixels));
    return;
  }
  const expectedBytes = expectedPixels * 4;
  const src =
    raw.byteLength === expectedBytes ? raw : raw.subarray(0, Math.min(raw.byteLength, expectedBytes));
  outRgba.set(src);
}

/** Compresses 8-bit region-alpha masks into a bounded `PBB1` byte RLE buffer. */
export function compressBytesRle(data: Uint8Array): Uint8Array {
  const len = data.length;
  const maxBytes = 8 + len * 2 + 4;
  const buf = new Uint8Array(maxBytes);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, MAGIC_BYTES, true);
  dv.setUint32(4, len, true);
  let w = 8;
  let i = 0;
  while (i < len) {
    const val = data[i];
    let run = 1;
    while (i + run < len && run < 127 && data[i + run] === val) run++;
    if (run >= 3) {
      buf[w++] = 0x80 | run;
      buf[w++] = val;
      i += run;
    } else {
      const litStart = i;
      let litLen = 0;
      while (i < len && litLen < 127) {
        const v = data[i];
        if (i + 2 < len && data[i + 1] === v && data[i + 2] === v) break;
        i++;
        litLen++;
      }
      buf[w++] = litLen;
      buf.set(data.subarray(litStart, litStart + litLen), w);
      w += litLen;
    }
  }
  return buf.slice(0, w);
}

/** Decodes a `PBB1` byte RLE buffer directly into caller-owned `out` storage. */
export function decompressBytesRleInto(encoded: Uint8Array, out: Uint8Array): Uint8Array {
  const dv = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  if (encoded.byteLength < 8 || dv.getUint32(0, true) !== MAGIC_BYTES) {
    throw new Error('Invalid PBB1 byte RLE buffer');
  }
  const expected = dv.getUint32(4, true);
  if (out.length < expected) throw new Error('PBB1 destination too small');
  let r = 8;
  let c = 0;
  while (r < encoded.byteLength && c < expected) {
    const hdr = encoded[r++];
    if ((hdr & 0x80) !== 0) {
      if (r >= encoded.byteLength) throw new Error('Invalid PBB1 buffer: truncated repeat packet');
      const run = hdr & 0x7f;
      const val = encoded[r++];
      const end = Math.min(expected, c + run);
      out.fill(val, c, end);
      c = end;
    } else {
      if (r + hdr > encoded.byteLength) throw new Error('Invalid PBB1 buffer: truncated literal packet');
      const count = Math.min(hdr, expected - c);
      out.set(encoded.subarray(r, r + count), c);
      r += hdr;
      c += count;
    }
  }
  if (c !== expected) {
    throw new Error(`Invalid PBB1 buffer: decoded ${c} bytes, expected ${expected}`);
  }
  return out;
}

/** Compresses 16-bit coloring region ID maps into `PBU1` RLE bytes (`> 254` regions). */
export function compressU16Rle(data: Uint16Array): Uint8Array {
  const len = data.length;
  const buf = new Uint8Array(8 + len * 3 + 8);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, MAGIC_U16, true);
  dv.setUint32(4, len, true);
  let w = 8;
  let i = 0;
  while (i < len) {
    const val = data[i];
    let run = 1;
    while (i + run < len && run < 0x7fff && data[i + run] === val) run++;
    if (run >= 3) {
      dv.setUint16(w, 0x8000 | run, true);
      dv.setUint16(w + 2, val, true);
      w += 4;
      i += run;
    } else {
      const litStart = i;
      let litLen = 0;
      while (i < len && litLen < 0x7fff) {
        const v = data[i];
        if (i + 2 < len && data[i + 1] === v && data[i + 2] === v) break;
        i++;
        litLen++;
      }
      dv.setUint16(w, litLen, true);
      w += 2;
      for (let k = 0; k < litLen; k++) {
        dv.setUint16(w, data[litStart + k], true);
        w += 2;
      }
    }
  }
  return buf.slice(0, w);
}

/** Decodes a `PBU1` RLE buffer directly into a caller-supplied `Uint16Array`. */
export function decompressU16RleInto(encoded: Uint8Array, out: Uint16Array): Uint16Array {
  const dv = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  if (encoded.byteLength < 8 || dv.getUint32(0, true) !== MAGIC_U16) {
    throw new Error('Invalid PBU1 u16 RLE buffer');
  }
  const expected = dv.getUint32(4, true);
  if (out.length < expected) throw new Error('PBU1 destination too small');
  let r = 8;
  let c = 0;
  while (r < encoded.byteLength && c < expected) {
    if (r + 2 > encoded.byteLength) throw new Error('Invalid PBU1 buffer: truncated packet header');
    const hdr = dv.getUint16(r, true);
    r += 2;
    if ((hdr & 0x8000) !== 0) {
      if (r + 2 > encoded.byteLength) throw new Error('Invalid PBU1 buffer: truncated repeat packet');
      const run = hdr & 0x7fff;
      const val = dv.getUint16(r, true);
      r += 2;
      const end = Math.min(expected, c + run);
      out.fill(val, c, end);
      c = end;
    } else {
      if (r + hdr * 2 > encoded.byteLength) throw new Error('Invalid PBU1 buffer: truncated literal packet');
      const count = Math.min(hdr, expected - c);
      for (let k = 0; k < count; k++) {
        out[c++] = dv.getUint16(r + k * 2, true);
      }
      r += hdr * 2;
    }
  }
  if (c !== expected) {
    throw new Error(`Invalid PBU1 buffer: decoded ${c} values, expected ${expected}`);
  }
  return out;
}
