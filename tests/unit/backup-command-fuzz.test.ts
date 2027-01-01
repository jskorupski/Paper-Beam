import { describe, expect, it, vi } from 'vitest';
import { encodeBlankRle } from '../../src/core/rle-codec';
import type { BackupPayloadV1, StudioCommand } from '../../src/core/types';
import {
  arrayBufferToBase64,
  computeCrc32Hex,
  parseAndValidateStudioBackup,
  serializeStudioBackup,
} from '../../src/storage/backup-codec';
import { createDefaultPreferences } from '../../src/storage/prefs-store';
import type { StudioDatabase } from '../../src/storage/studio-db';
import { importStudioBackupOp } from '../../src/ui/artwork-asset-refs';

describe('Backup 14-Command Fuzz Sanitizer & Import RAM Safety', () => {
  it('fuzz-validates all 14 StudioCommand schemas, strips __proto__/extra keys, blocks 4096x4096 PBR2 bombs, and rejects non-finite deletedAt', () => {
    const signBody = (body: Record<string, unknown>): string => {
      const crc32 = computeCrc32Hex(JSON.stringify(body));
      return JSON.stringify({ ...body, crc32 });
    };
    const baseBody = () => ({
      schemaVersion: 1,
      exportedAt: 1700000030000,
      preferences: createDefaultPreferences(),
      artworks: [] as unknown[],
      replays: [] as unknown[],
      stickers: [] as unknown[],
      patterns: [] as unknown[],
    });

    const placeStickerCmd: Extract<StudioCommand, { kind: 'place_sticker' }> = {
      kind: 'place_sticker',
      id: 6,
      instance: {
        instanceId: 's1',
        assetId: 'stk-cat',
        cx: 40,
        cy: 40,
        scale: 1,
        rotationRad: 0,
        finish: 'matte',
      },
    };
    const all14Cmds: StudioCommand[] = [
      {
        kind: 'stroke',
        id: 1,
        layerIndex: 0,
        tool: 'crayon',
        color: '#EE3233',
        size: 20,
        opacity: 0.8,
        symmetry: 'mirror_x',
        slotIndex: 0,
        seed: 7,
        points: [{ x: 1, y: 2, p: 0.5, t: 0, a: 0, dt: 0 }],
      },
      { kind: 'fill', id: 2, layerIndex: 0, x: 10, y: 10, color: '#0072B2', seed: 1, stayInsideLines: true },
      { kind: 'pattern_fill', id: 3, layerIndex: 0, patternId: 'pat-polka', x: 12, y: 12 },
      {
        kind: 'shape',
        id: 4,
        layerIndex: 0,
        shapeKind: 'star',
        cx: 50,
        cy: 50,
        rx: 20,
        ry: 20,
        rotationRad: 0.5,
        color: '#EE3233',
        styleMode: 'fill',
        strokeWidth: 4,
      },
      {
        kind: 'stamp_cutout',
        id: 5,
        layerIndex: 0,
        foldMode: 'fold_6',
        paperColor: '#F59E0B',
        cx: 100,
        cy: 100,
        sizePx: 200,
        cuts: [
          { kind: 'punch', punch: 'star', x: 0.2, y: 0.2, radius: 0.1 },
          {
            kind: 'snip',
            points: [
              { x: 0.1, y: 0.1 },
              { x: 0.4, y: 0.4 },
            ],
            safetySlit: true,
          },
        ],
      },
      placeStickerCmd,
      { kind: 'transform_sticker', id: 7, instanceId: 's1', cx: 60, cy: 60, scale: 1.2, rotationRad: 0.2 },
      { kind: 'remove_sticker', id: 8, instanceId: 's1' },
      { kind: 'set_coloring', id: 9, pageId: 'animals-puppy' },
      { kind: 'clear_layer', id: 10, layerIndex: 0, allLayers: true, clearStickers: true },
      { kind: 'set_paper', id: 11, paperId: 'starry_midnight' },
      { kind: 'set_layer_style', id: 12, layerIndex: 0, opacity: 0.7, blendMode: 'multiply', visible: true },
      { kind: 'reorder_layer', id: 13, fromIndex: 0, toIndex: 1 },
      {
        kind: 'remap_artboard',
        id: 14,
        width: 1200,
        height: 1600,
        sx: 0,
        sy: 0,
        sw: 1600,
        sh: 1200,
        dx: 0,
        dy: 200,
        drawW: 1200,
        drawH: 900,
        scale: 0.75,
      },
    ];
    const noisyCmds = all14Cmds.map((c) => ({ ...c, injectedEvil: 'drop-me' }));
    const rawValidJson = signBody({
      ...baseBody(),
      replays: [{ artworkId: 'a-14', seed: 1, commands: noisyCmds }],
    }).replace('"injectedEvil":"drop-me"', '"__proto__":{"polluted":true},"injectedEvil":"drop-me"');
    // Re-sign after injecting __proto__ key in raw JSON string
    const rawValidObj = JSON.parse(rawValidJson) as BackupPayloadV1;
    rawValidObj.crc32 = computeCrc32Hex(
      JSON.stringify({
        schemaVersion: rawValidObj.schemaVersion,
        exportedAt: rawValidObj.exportedAt,
        preferences: rawValidObj.preferences,
        artworks: rawValidObj.artworks,
        replays: rawValidObj.replays,
        stickers: rawValidObj.stickers,
        patterns: rawValidObj.patterns,
      })
    );
    const validRes = parseAndValidateStudioBackup(JSON.stringify(rawValidObj));
    expect(validRes.ok).toBe(true);
    if (validRes.ok) {
      expect(validRes.replays[0].commands).toHaveLength(14);
      expect('injectedEvil' in (validRes.replays[0].commands[0] as unknown as Record<string, unknown>)).toBe(
        false
      );
      expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    }

    // Invalid command variants MUST be rejected
    const invalidCmds: unknown[] = [
      { ...all14Cmds[0], tool: 'toString' },
      { ...all14Cmds[0], size: 0 },
      { ...all14Cmds[0], opacity: 1.5 },
      { ...all14Cmds[0], symmetry: 'bogus_sym' },
      { ...all14Cmds[3], shapeKind: 'hexagon_invalid' },
      { ...all14Cmds[3], styleMode: 'dashed' },
      { ...all14Cmds[4], foldMode: 'fold_99' },
      { ...all14Cmds[4], cuts: [{ kind: 'punch', punch: 'star', x: 0.1, y: 0.1, radius: 0 }] },
      { ...all14Cmds[4], cuts: [{ kind: 'snip', points: [] }] },
      { ...placeStickerCmd, instance: { ...placeStickerCmd.instance, scale: 0 } },
      { ...all14Cmds[10], paperId: 'neon_invalid' },
      { ...all14Cmds[11], blendMode: 'overlay_invalid' },
      { kind: 'unknown_cmd', id: 99 },
    ];
    for (const badCmd of invalidCmds) {
      const badJson = signBody({
        ...baseBody(),
        replays: [{ artworkId: 'bad-cmd', seed: 1, commands: [badCmd] }],
      });
      expect(parseAndValidateStudioBackup(badJson).ok).toBe(false);
    }

    // 4096x4096 PBR2 decompression bomb (16.7M pixels encoded in 16 bytes) rejected by per-asset dim caps
    const bombBytes = encodeBlankRle(4096 * 4096);
    const bombB64 = arrayBufferToBase64(bombBytes.slice().buffer);
    for (const [collection, item] of [
      [
        'stickers',
        {
          id: 'stk-bomb',
          createdAt: 1,
          trayVisible: true,
          width: 4096,
          height: 4096,
          finish: 'matte',
          rgbaB64: bombB64,
        },
      ],
      [
        'stickers',
        {
          id: 'custom-coloring-bomb',
          createdAt: 1,
          trayVisible: false,
          width: 4096,
          height: 4096,
          finish: 'matte',
          rgbaB64: bombB64,
        },
      ],
      [
        'patterns',
        {
          id: 'pat-bomb',
          createdAt: 1,
          trayVisible: true,
          width: 4096,
          height: 4096,
          tiling: 'grid',
          rgbaB64: bombB64,
        },
      ],
    ] as const) {
      const b = baseBody();
      (b[collection] as unknown[]).push(item);
      expect(parseAndValidateStudioBackup(signBody(b)).ok).toBe(false);
    }

    // Non-finite deletedAt rejected; finite deletedAt artworks + matching replays stripped cleanly
    const baseArt = {
      id: 'art-del',
      createdAt: 1,
      updatedAt: 2,
      width: 64,
      height: 64,
      layerCount: 1,
      paperId: 'warm_ivory',
      referencedAssetIds: [],
      thumbnailB64: '',
      compositeB64: '',
    };
    const badDeletedAt = signBody({
      ...baseBody(),
      artworks: [{ ...baseArt, deletedAt: 'not-a-number' }],
    });
    expect(parseAndValidateStudioBackup(badDeletedAt).ok).toBe(false);

    const softDeletedValid = signBody({
      ...baseBody(),
      artworks: [{ ...baseArt, deletedAt: 1700000000000 }],
      replays: [
        { artworkId: 'art-del', seed: 1, commands: [{ kind: 'set_paper', id: 1, paperId: 'cold_press' }] },
      ],
    });
    const strippedRes = parseAndValidateStudioBackup(softDeletedValid);
    expect(strippedRes.ok).toBe(true);
    if (strippedRes.ok) {
      expect(strippedRes.artworks).toHaveLength(0);
      expect(strippedRes.replays).toHaveLength(0);
    }
  });

  it('importStudioBackupOp keeps live RAM assets intact on IDB failure and strips lastActiveWidth/Height on success', async () => {
    const prefs = { ...createDefaultPreferences(), lastActiveWidth: 1600, lastActiveHeight: 1200 };
    const json = serializeStudioBackup({
      preferences: prefs,
      artworks: [],
      replays: [],
      stickers: [],
      patterns: [],
    });

    const resetOnFail = vi.fn();
    const hydrateOnFail = vi.fn(async () => undefined);
    const applyOnFail = vi.fn();
    const failDb = {
      replaceAllRecordsAtomic: async () => {
        throw new Error('IDB blocked');
      },
    } as unknown as StudioDatabase;

    const failRes = await importStudioBackupOp({
      jsonText: json,
      db: failDb,
      resetSessionState: resetOnFail,
      flushPending: async () => undefined,
      hydrateCustomAssets: hydrateOnFail,
      onApplyPreferences: applyOnFail,
    });
    expect(failRes.ok).toBe(false);
    expect(resetOnFail).not.toHaveBeenCalled();
    expect(hydrateOnFail).not.toHaveBeenCalled();
    expect(applyOnFail).not.toHaveBeenCalled();

    // Success strips lastActiveWidth/Height before saving preferences
    const captured = { prefs: null as { lastActiveWidth?: number; lastActiveHeight?: number } | null };
    const okDb = {
      replaceAllRecordsAtomic: async (recs: {
        preferences?: { lastActiveWidth?: number; lastActiveHeight?: number };
      }) => {
        captured.prefs = recs.preferences ?? null;
      },
    } as unknown as StudioDatabase;
    const prevWin = globalThis.window;
    globalThis.window = {
      clearTimeout: () => undefined,
      localStorage: { setItem: () => undefined, getItem: () => null },
    } as unknown as Window & typeof globalThis;
    try {
      const resetOk = vi.fn();
      const okRes = await importStudioBackupOp({
        jsonText: json,
        db: okDb,
        resetSessionState: resetOk,
        flushPending: async () => undefined,
        hydrateCustomAssets: async () => undefined,
        onApplyPreferences: () => undefined,
      });
      expect(okRes.ok).toBe(true);
      expect(resetOk).toHaveBeenCalledTimes(1);
      expect(captured.prefs?.lastActiveWidth).toBeUndefined();
      expect(captured.prefs?.lastActiveHeight).toBeUndefined();
    } finally {
      globalThis.window = prevWin;
    }
  });
});
