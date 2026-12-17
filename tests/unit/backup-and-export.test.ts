import { describe, expect, it, vi } from 'vitest';
import { MAX_TRAY_CUSTOM_PATTERNS, MAX_TRAY_CUSTOM_STICKERS } from '../../src/core/constants';
import {
  compressAssetRgbaBuffer,
  decodeAssetRgbaToBytes,
  isCompressedRgbaBuffer,
} from '../../src/core/rle-codec';
import type {
  BackupPayloadV1,
  PatternAsset,
  StickerAsset,
  StoredArtworkMeta,
  StoredArtworkReplay,
} from '../../src/core/types';
import {
  arrayBufferToBase64,
  base64ToArrayBuffer,
  computeCrc32Hex,
  MAX_BACKUP_BYTES,
  parseAndValidateStudioBackup,
  serializeStudioBackup,
} from '../../src/storage/backup-codec';
import { runReplaceAllRecordsAtomicOp } from '../../src/storage/db-bulk-ops';
import { runIdbTx } from '../../src/storage/db-tile-ops';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import { PARENT_HOLD_DURATION_MS } from '../../src/ui/parent-gate-modal';

function makePatternBytes(seed: number, length: number): ArrayBuffer {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    bytes[i] = (seed + i * 37) & 0xff;
  }
  return bytes.buffer;
}

function bytesEqual(a: ArrayBuffer, b: ArrayBuffer): boolean {
  const ua = new Uint8Array(a);
  const ub = new Uint8Array(b);
  if (ua.byteLength !== ub.byteLength) return false;
  for (let i = 0; i < ua.byteLength; i++) {
    if (ua[i] !== ub[i]) return false;
  }
  return true;
}

describe('Atomic CRC32 Backup Codec, Base64 & Parent Gate Constants', () => {
  it('computes deterministic IEEE 802.3 CRC32 lowercase 8-hex checksums', () => {
    expect(computeCrc32Hex('')).toBe('00000000');
    expect(computeCrc32Hex('123456789')).toBe('cbf43926');
    const a = computeCrc32Hex('paperbeam-studio-backup-v1');
    const b = computeCrc32Hex('paperbeam-studio-backup-v1');
    const c = computeCrc32Hex('paperbeam-studio-backup-v2');
    expect(a).toMatch(/^[0-9a-f]{8}$/);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(computeCrc32Hex('🎨')).not.toBe(computeCrc32Hex('🖌️'));
  });

  it('roundtrips ArrayBuffer <-> Base64 byte-for-byte across empty, odd, full-byte, and 128 KB payloads', () => {
    const empty = new ArrayBuffer(0);
    expect(arrayBufferToBase64(empty)).toBe('');
    expect(base64ToArrayBuffer('').byteLength).toBe(0);

    const allBytes = new Uint8Array(256);
    for (let i = 0; i < 256; i++) allBytes[i] = i;
    const decodedAll = base64ToArrayBuffer(arrayBufferToBase64(allBytes.buffer));
    expect(bytesEqual(allBytes.buffer, decodedAll)).toBe(true);

    for (const len of [1, 2, 3, 4, 5, 1023]) {
      const buf = makePatternBytes(len * 13, len);
      const b64 = arrayBufferToBase64(buf);
      const out = base64ToArrayBuffer(b64);
      expect(bytesEqual(buf, out)).toBe(true);
    }

    const large = makePatternBytes(99, 128 * 1024);
    const largeOut = base64ToArrayBuffer(arrayBufferToBase64(large));
    expect(bytesEqual(large, largeOut)).toBe(true);

    expect(() => base64ToArrayBuffer('not!valid!b64')).toThrow();
    expect(() => base64ToArrayBuffer('abc')).toThrow();
  });

  it('roundtrips full studio backup preserving binary ArrayBuffers and trayVisible: false assets', () => {
    const prefs = {
      ...createDefaultPreferences(),
      tier: 'studio' as const,
      tierLocked: true,
      leftHanded: true,
      highContrast: true,
    };

    const thumbBuf = makePatternBytes(11, 517);
    const compBuf = makePatternBytes(23, 2049);
    const hiddenStickerBuf = makePatternBytes(41, 1024);
    const visibleStickerBuf = makePatternBytes(57, 768);
    const hiddenPatternBuf = makePatternBytes(73, 512);

    const artworks: StoredArtworkMeta[] = [
      {
        id: 'art-1',
        createdAt: 1700000000000,
        updatedAt: 1700000005000,
        width: 1600,
        height: 1200,
        layerCount: 3,
        paperId: 'cold_press',
        coloringSheetId: 'ani-cat',
        referencedAssetIds: ['stk-hidden-1', 'pat-hidden-1'],
        thumbnailBytes: thumbBuf,
        compositeBytes: compBuf,
      },
    ];

    const replays: StoredArtworkReplay[] = [
      {
        artworkId: 'art-1',
        seed: 4242,
        commands: [
          {
            kind: 'place_sticker',
            id: 1,
            instance: {
              instanceId: 'inst-1',
              assetId: 'stk-hidden-1',
              cx: 400,
              cy: 300,
              scale: 1,
              rotationRad: 0.25,
              finish: 'sparkle',
            },
          },
          {
            kind: 'pattern_fill',
            id: 2,
            layerIndex: 0,
            patternId: 'pat-hidden-1',
            x: 800,
            y: 600,
          },
        ],
      },
    ];

    const stickers: StickerAsset[] = [
      {
        id: 'stk-hidden-1',
        createdAt: 1700000001000,
        trayVisible: false,
        width: 16,
        height: 16,
        finish: 'sparkle',
        rgbaBytes: hiddenStickerBuf,
      },
      {
        id: 'stk-visible-2',
        createdAt: 1700000002000,
        trayVisible: true,
        width: 16,
        height: 12,
        finish: 'holo',
        rgbaBytes: visibleStickerBuf,
      },
    ];

    const patterns: PatternAsset[] = [
      {
        id: 'pat-hidden-1',
        createdAt: 1700000003000,
        trayVisible: false,
        width: 16,
        height: 8,
        tiling: 'half_drop',
        rgbaBytes: hiddenPatternBuf,
      },
    ];

    const json = serializeStudioBackup({
      preferences: prefs,
      artworks,
      replays,
      stickers,
      patterns,
      exportedAt: 1700000010000,
    });

    const parsedPayload = JSON.parse(json) as BackupPayloadV1;
    expect(parsedPayload.schemaVersion).toBe(1);
    expect(parsedPayload.crc32).toMatch(/^[0-9a-f]{8}$/);
    expect(parsedPayload.stickers).toHaveLength(2);
    expect(parsedPayload.patterns).toHaveLength(1);

    const restored = parseAndValidateStudioBackup(json);
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;

    expect(restored.preferences).toEqual(prefs);
    expect(restored.artworks).toHaveLength(1);
    expect(restored.artworks[0].thumbnailBytes).not.toBe(thumbBuf);
    expect(bytesEqual(restored.artworks[0].thumbnailBytes, thumbBuf)).toBe(true);
    expect(bytesEqual(restored.artworks[0].compositeBytes, compBuf)).toBe(true);
    expect(restored.artworks[0].coloringSheetId).toBe('ani-cat');
    expect(restored.replays).toEqual(replays);

    expect(restored.stickers).toHaveLength(2);
    const hiddenSticker = restored.stickers.find((s) => s.id === 'stk-hidden-1');
    expect(hiddenSticker?.trayVisible).toBe(false);
    expect(hiddenSticker ? bytesEqual(hiddenSticker.rgbaBytes, hiddenStickerBuf) : false).toBe(true);

    const hiddenPattern = restored.patterns.find((p) => p.id === 'pat-hidden-1');
    expect(hiddenPattern?.trayVisible).toBe(false);
    expect(hiddenPattern?.tiling).toBe('half_drop');
    expect(hiddenPattern ? bytesEqual(hiddenPattern.rgbaBytes, hiddenPatternBuf) : false).toBe(true);
  });

  it('rejects tampered JSON, tampered CRC32, unsupported schemaVersion, bad arrays, and > 25 MB payloads', () => {
    const json = serializeStudioBackup({
      preferences: createDefaultPreferences(),
      artworks: [],
      replays: [],
      stickers: [],
      patterns: [],
      exportedAt: 1700000010000,
    });

    expect(parseAndValidateStudioBackup('{not-json').ok).toBe(false);

    const tamperedPayload = JSON.parse(json) as BackupPayloadV1;
    tamperedPayload.preferences.tier = 'studio';
    expect(parseAndValidateStudioBackup(JSON.stringify(tamperedPayload)).ok).toBe(false);

    const tamperedCrc = JSON.parse(json) as BackupPayloadV1;
    tamperedCrc.crc32 = tamperedCrc.crc32 === '00000000' ? 'ffffffff' : '00000000';
    expect(parseAndValidateStudioBackup(JSON.stringify(tamperedCrc)).ok).toBe(false);

    const badSchema = JSON.parse(json) as Record<string, unknown>;
    badSchema.schemaVersion = 2;
    expect(parseAndValidateStudioBackup(JSON.stringify(badSchema)).ok).toBe(false);

    const badArrays = JSON.parse(json) as Record<string, unknown>;
    badArrays.artworks = {};
    expect(parseAndValidateStudioBackup(JSON.stringify(badArrays)).ok).toBe(false);

    const oversized = 'x'.repeat(MAX_BACKUP_BYTES + 1);
    expect(parseAndValidateStudioBackup(oversized).ok).toBe(false);
  });

  it('locks Parent Hold-Gate constant at 2000ms', () => {
    expect(PARENT_HOLD_DURATION_MS).toBe(2000);
  });

  it('rejects malformed backup commands, invalid asset dims/bytes, and aborts without wiping IDB', async () => {
    const signPayload = (body: Omit<BackupPayloadV1, 'crc32'>): string => {
      const crc32 = computeCrc32Hex(JSON.stringify(body));
      return JSON.stringify({ ...body, crc32 });
    };
    const baseBody: Omit<BackupPayloadV1, 'crc32'> = {
      schemaVersion: 1,
      exportedAt: 1700000010000,
      preferences: createDefaultPreferences(),
      artworks: [],
      replays: [],
      stickers: [],
      patterns: [],
    };

    // Valid CRC32 but malformed stroke command (`points: null`) and `null` element
    const badStrokeBackup = signPayload({
      ...baseBody,
      replays: [
        {
          artworkId: 'art-bad',
          seed: 1337,
          commands: [{ kind: 'stroke', id: 1, points: null } as never],
        },
      ],
    });
    expect(parseAndValidateStudioBackup(badStrokeBackup).ok).toBe(false);

    const nullCmdBackup = signPayload({
      ...baseBody,
      replays: [{ artworkId: 'art-null', seed: 1, commands: [null as never] }],
    });
    expect(parseAndValidateStudioBackup(nullCmdBackup).ok).toBe(false);

    // Out-of-bounds sticker dim & mismatched rgba byteLength
    const badStickerDim = signPayload({
      ...baseBody,
      stickers: [
        {
          id: 'stk-bad-dim',
          createdAt: 1,
          trayVisible: true,
          width: 9999,
          height: 16,
          finish: 'matte',
          rgbaB64: arrayBufferToBase64(new ArrayBuffer(16)),
        },
      ],
    });
    expect(parseAndValidateStudioBackup(badStickerDim).ok).toBe(false);

    const badPatternBytes = signPayload({
      ...baseBody,
      patterns: [
        {
          id: 'pat-bad-len',
          createdAt: 1,
          trayVisible: true,
          width: 16,
          height: 16,
          tiling: 'grid',
          rgbaB64: arrayBufferToBase64(new ArrayBuffer(12)),
        },
      ],
    });
    expect(parseAndValidateStudioBackup(badPatternBytes).ok).toBe(false);

    // Pre-encoding in runReplaceAllRecordsAtomicOp rejects BEFORE opening IDB tx or clearing stores
    const clearCalls: string[] = [];
    const txSpy = vi.fn(() => {
      throw new Error('transaction should not open for invalid commands');
    });
    const fakeDb = { transaction: txSpy } as unknown as IDBDatabase;
    await expect(
      runReplaceAllRecordsAtomicOp(
        fakeDb,
        {
          artworks: [],
          replays: [{ artworkId: 'art-bad', seed: 1, commands: [{ kind: 'stroke', points: null } as never] }],
          stickers: [],
          patterns: [],
        },
        new Map()
      )
    ).rejects.toThrow();
    expect(txSpy).not.toHaveBeenCalled();

    // Mid-transaction throw aborts tx cleanly so cleared stores never commit
    let aborted = false;
    const abortingDb = {
      transaction: () => ({
        objectStore: (name: string) => ({
          clear: () => clearCalls.push(name),
          put: () => {
            throw new Error('simulated quota throw');
          },
        }),
        abort: () => {
          aborted = true;
        },
        oncomplete: null,
        onerror: null,
        onabort: null,
      }),
    } as unknown as IDBDatabase;
    await expect(
      runReplaceAllRecordsAtomicOp(
        abortingDb,
        {
          artworks: [
            {
              id: 'a1',
              createdAt: 1,
              updatedAt: 2,
              width: 16,
              height: 16,
              layerCount: 1,
              paperId: 'warm_ivory',
              referencedAssetIds: [],
              thumbnailBytes: new ArrayBuffer(0),
              compositeBytes: new ArrayBuffer(0),
            },
          ],
          replays: [],
          stickers: [],
          patterns: [],
        },
        new Map()
      )
    ).rejects.toThrow('simulated quota throw');
    expect(aborted).toBe(true);
    expect(clearCalls.length).toBeGreaterThan(0);
  });

  it('rejects runIdbTx cleanly on tx.onabort and resets handle on InvalidStateError', async () => {
    // Safari background abort fires tx.onabort without tx.onerror
    const abortDb = {
      transaction: () => {
        const tx = {
          error: new Error('Safari background abort'),
          oncomplete: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onabort: null as (() => void) | null,
          abort: () => undefined,
        };
        queueMicrotask(() => tx.onabort?.());
        return tx;
      },
    } as unknown as IDBDatabase;
    await expect(runIdbTx(abortDb, 'artworks', 'readonly', 'testAbort', () => () => 1)).rejects.toThrow(
      'Safari background abort'
    );

    // Dead DB handle throws InvalidStateError -> calls onInvalidState reset callback
    const resetSpy = vi.fn();
    const deadDb = {
      transaction: () => {
        const err = new Error('The database connection is closing');
        err.name = 'InvalidStateError';
        throw err;
      },
    } as unknown as IDBDatabase;
    await expect(
      runIdbTx(deadDb, 'artworks', 'readonly', 'testInvalidState', () => () => 1, resetSpy)
    ).rejects.toThrow('closing');
    expect(resetSpy).toHaveBeenCalledTimes(1);
  });

  it('roundtrips PBR2 custom stickers/patterns + legacy raw RGBA and fits 32 stickers + 24 patterns under 25 MB', () => {
    const makeStickerRgba = (seed: number, w: number, h: number): Uint8ClampedArray => {
      const out = new Uint8ClampedArray(w * h * 4);
      for (let y = 32; y < h - 32; y++) {
        for (let x = 32; x < w - 32; x++) {
          const i = (y * w + x) * 4;
          out[i] = (seed * 29) & 0xff;
          out[i + 1] = 140;
          out[i + 2] = 210;
          out[i + 3] = 255;
        }
      }
      return out;
    };

    // PBR2 & legacy raw RGBA roundtrip verification
    const rawRgba = makeStickerRgba(7, 64, 64);
    const compressedBuf = compressAssetRgbaBuffer(rawRgba);
    expect(isCompressedRgbaBuffer(new Uint8Array(compressedBuf))).toBe(true);
    expect(compressedBuf.byteLength).toBeLessThan(rawRgba.byteLength);

    const decodedPbr = new Uint8ClampedArray(64 * 64 * 4);
    decodeAssetRgbaToBytes(compressedBuf, decodedPbr, 64 * 64);
    expect(Array.from(decodedPbr)).toEqual(Array.from(rawRgba));

    const decodedLegacy = new Uint8ClampedArray(64 * 64 * 4);
    decodeAssetRgbaToBytes(rawRgba.slice().buffer, decodedLegacy, 64 * 64);
    expect(Array.from(decodedLegacy)).toEqual(Array.from(rawRgba));

    // Full app-cap backup: 32 max-size custom stickers (384x384) + 24 custom patterns (256x256)
    const stickers: StickerAsset[] = Array.from({ length: MAX_TRAY_CUSTOM_STICKERS }, (_, i) => ({
      id: `stk-custom-${i + 1}`,
      createdAt: 1000 + i,
      trayVisible: true,
      width: 384,
      height: 384,
      finish: 'matte',
      rgbaBytes: compressAssetRgbaBuffer(makeStickerRgba(i + 1, 384, 384)),
    }));
    const patterns: PatternAsset[] = Array.from({ length: MAX_TRAY_CUSTOM_PATTERNS }, (_, i) => ({
      id: `pat-custom-${i + 1}`,
      createdAt: 2000 + i,
      trayVisible: true,
      width: 256,
      height: 256,
      tiling: 'grid',
      rgbaBytes: compressAssetRgbaBuffer(makeStickerRgba(i + 40, 256, 256)),
    }));

    const json = serializeStudioBackup({
      preferences: createDefaultPreferences(),
      artworks: [],
      replays: [],
      stickers,
      patterns,
      exportedAt: 1700000020000,
    });
    const byteLength = new TextEncoder().encode(json).byteLength;
    expect(byteLength).toBeLessThan(MAX_BACKUP_BYTES);
    expect(byteLength).toBeLessThan(2 * 1024 * 1024);

    const parsed = parseAndValidateStudioBackup(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.stickers).toHaveLength(MAX_TRAY_CUSTOM_STICKERS);
    expect(parsed.patterns).toHaveLength(MAX_TRAY_CUSTOM_PATTERNS);
  });
});
