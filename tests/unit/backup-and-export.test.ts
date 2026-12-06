import { describe, expect, it } from 'vitest';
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
});
