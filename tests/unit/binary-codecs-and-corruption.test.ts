import { describe, expect, it } from 'vitest';
import { decodeQuantizedPoints, encodeQuantizedPoints } from '../../src/core/point-codec';
import {
  compressBytesRle,
  compressRgba32,
  compressU16Rle,
  decodeAssetRgbaToBytes,
  decompressBytesRleInto,
  decompressRgba32Into,
  decompressU16RleInto,
} from '../../src/core/rle-codec';
import { decodeTileRgbaInto, encodeTileRgbaAsync, encodeTileRgbaSync } from '../../src/core/tile-codec';
import type { StrokeCommand, StudioCommand } from '../../src/core/types';
import { decodeStoredCommand, encodeStoredCommand } from '../../src/storage/db-command-codec';

describe('Binary Codec Corruption, Overflow & Boundary Guards', () => {
  it('validates point-codec NaN/Infinity, signed 31-bit bounds, varint overflow, and unbounded count OOM rejection', () => {
    expect(() => encodeQuantizedPoints([{ x: Number.NaN, y: 10, p: 0.5, t: 0, a: 0, dt: 0 }])).toThrow(
      'non-finite'
    );
    expect(() =>
      encodeQuantizedPoints([{ x: Number.POSITIVE_INFINITY, y: 10, p: 0.5, t: 0, a: 0, dt: 0 }])
    ).toThrow('non-finite');
    expect(() => encodeQuantizedPoints([{ x: 0x20000000, y: 10, p: 0.5, t: 0, a: 0, dt: 0 }])).toThrow(
      'out-of-range'
    );
    expect(() => decodeQuantizedPoints(new Uint8Array([0x00, 1, 0, 0]))).toThrow('Invalid encoded');
    // Varint shift >= 35 overflow (5 continuation bytes)
    expect(() =>
      decodeQuantizedPoints(new Uint8Array([0x50, 1, 0, 0x80, 0x80, 0x80, 0x80, 0x80, 0]))
    ).toThrow('varint overflow');
    // Varint shift === 28 with high bits set (0x10..0x70)
    expect(() => decodeQuantizedPoints(new Uint8Array([0x50, 1, 0, 0x80, 0x80, 0x80, 0x80, 0x10]))).toThrow(
      'varint overflow'
    );
    // Unbounded count OOM rejection (count = 1000000 with only 6 payload bytes)
    expect(() => decodeQuantizedPoints(new Uint8Array([0x50, 1, 0, 0xc0, 0x84, 0x3d, 0, 0, 0]))).toThrow(
      'truncated point payload'
    );
  });

  it('validates rle-codec PBB1/PBU1 truncation & exact length, unaligned PBR2 decode, and decodeAssetRgbaToBytes pixel count', () => {
    const encB = compressBytesRle(new Uint8Array([1, 1, 1, 1, 2, 3, 4]));
    expect(() => decompressBytesRleInto(encB.subarray(0, encB.length - 1), new Uint8Array(7))).toThrow(
      /truncated|decoded/
    );
    const badB = new Uint8Array(encB);
    new DataView(badB.buffer).setUint32(4, 20, true);
    expect(() => decompressBytesRleInto(badB, new Uint8Array(20))).toThrow('decoded 7 bytes, expected 20');

    const encU = compressU16Rle(new Uint16Array([5, 5, 5, 5, 9, 10]));
    expect(() => decompressU16RleInto(encU.subarray(0, encU.length - 1), new Uint16Array(6))).toThrow(
      /truncated|decoded/
    );
    const badU = new Uint8Array(encU);
    new DataView(badU.buffer).setUint32(4, 15, true);
    expect(() => decompressU16RleInto(badU, new Uint16Array(15))).toThrow('decoded 6 values, expected 15');

    // Unaligned byteOffset PBR2 decode
    const srcPx = new Uint32Array([0xff112233, 0xff112233, 0xff112233, 0xff445566]);
    const pbr = compressRgba32(srcPx);
    const unalignedBuf = new Uint8Array(pbr.byteLength + 1);
    unalignedBuf.set(pbr, 1);
    const unalignedOut = new Uint32Array(4);
    decompressRgba32Into(unalignedBuf.subarray(1), unalignedOut);
    expect(unalignedOut).toEqual(srcPx);

    // decodeAssetRgbaToBytes pixelCount !== expectedPixels throws
    expect(() => decodeAssetRgbaToBytes(pbr.slice().buffer, new Uint8ClampedArray(64), 16)).toThrow(
      'pixel count'
    );
  });

  it('validates tile-codec unsupported codecs, deflate-raw length mismatch, CompressionStream fallback, and db-command-codec', async () => {
    await expect(decodeTileRgbaInto(99, new ArrayBuffer(0), new Uint32Array(4))).rejects.toThrow(
      'Unsupported tile codec'
    );
    const smallPbr = encodeTileRgbaSync(new Uint32Array(4).fill(0xff00ff00));
    await expect(decodeTileRgbaInto(1, smallPbr.slice().buffer, new Uint32Array(8))).rejects.toThrow(
      'pixel count'
    );

    const dense = new Uint32Array(192 * 176);
    for (let i = 0; i < dense.length; i++) {
      dense[i] = (0xff000000 | (((i & 31) * 7) << 16) | (((i >> 3) & 63) << 8) | ((i * 5) & 0xff)) >>> 0;
    }
    const deflatedRes = await encodeTileRgbaAsync(dense);
    if (typeof CompressionStream === 'function') {
      expect(deflatedRes.codec).toBe(2);
      await expect(decodeTileRgbaInto(2, deflatedRes.bytes, new Uint32Array(16))).rejects.toThrow(
        'Invalid deflate-raw tile byte length'
      );
      const prevCs = globalThis.CompressionStream;
      (globalThis as { CompressionStream?: unknown }).CompressionStream = undefined;
      try {
        const fallbackRes = await encodeTileRgbaAsync(dense);
        expect(fallbackRes.codec).toBe(1);
      } finally {
        (globalThis as { CompressionStream?: unknown }).CompressionStream = prevCs;
      }
    }

    const strokeCmd: StrokeCommand = {
      kind: 'stroke',
      id: 42,
      layerIndex: 1,
      tool: 'marker',
      color: '#0072B2',
      size: 18,
      opacity: 0.75,
      symmetry: 'mirror_x',
      slotIndex: 0,
      seed: 99,
      points: [
        { x: 10.25, y: 20.5, p: 0.625, t: 0.15, a: 1.25, dt: 0 },
        { x: 42.75, y: 55.0, p: 0.85, t: 0.2, a: 1.3, dt: 16 },
      ],
    };
    const encoded = encodeStoredCommand(strokeCmd);
    expect('encodedPoints' in encoded).toBe(true);
    expect('points' in encoded).toBe(false);
    expect(decodeStoredCommand(encoded)).toEqual(strokeCmd);

    const fillCmd: StudioCommand = {
      kind: 'fill',
      id: 43,
      layerIndex: 0,
      x: 50,
      y: 60,
      color: '#EE3233',
      seed: 7,
    };
    expect(encodeStoredCommand(fillCmd)).toBe(fillCmd);
    expect(decodeStoredCommand(fillCmd)).toBe(fillCmd);

    expect(() =>
      decodeStoredCommand({
        ...strokeCmd,
        encodedPoints: new Uint8Array([0x00, 0x00, 0x00, 0x00]).buffer,
      } as never)
    ).toThrow('Invalid encoded stroke points header');
  });
});
