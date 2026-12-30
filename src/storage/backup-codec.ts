import { BRUSH_SPECS } from '../core/brush-math';
import { isCompressedRgbaBuffer } from '../core/rle-codec';
import type {
  BackupPayloadV1,
  BackupSerializedArtwork,
  BackupSerializedPattern,
  BackupSerializedSticker,
  ColoringPlacementLayout,
  LayerBlendMode,
  LayerMetaSnapshot,
  PaperId,
  PatternAsset,
  PatternTilingMode,
  StickerAsset,
  StickerFinish,
  StickerInstance,
  StoredArtworkMeta,
  StoredArtworkReplay,
  StudioCommand,
  StudioPreferences,
} from '../core/types';
import { sanitizePreferences } from './prefs-store';

export const MAX_BACKUP_BYTES = 25 * 1024 * 1024;
const MAX_BACKUP_DIM_PX = 4096;

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64_ALPHABET.length; i++) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(i)] = i;
}

const CRC32_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[n] = c >>> 0;
}

const VALID_PAPERS = new Set<PaperId>(['warm_ivory', 'cold_press', 'kraft_tan', 'starry_midnight']);
const VALID_FINISHES = new Set<StickerFinish>(['matte', 'sparkle', 'holo']);
const VALID_TILINGS = new Set<PatternTilingMode>(['grid', 'brick', 'half_drop', 'kaleidoscope']);
const VALID_BLEND_MODES = new Set<LayerBlendMode>(['normal', 'multiply', 'screen']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidDim(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_BACKUP_DIM_PX;
}

function isLayerIdx(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 8;
}

function isValidAssetRgbaPayload(buf: ArrayBuffer, width: number, height: number): boolean {
  const expectedPixels = width * height;
  if (buf.byteLength === expectedPixels * 4) return true;
  const bytes = new Uint8Array(buf);
  if (!isCompressedRgbaBuffer(bytes)) return false;
  if (bytes[3] === 0x31 && bytes.byteLength < 12) return false;
  const dv = new DataView(buf);
  return dv.getUint32(4, true) === expectedPixels;
}

function isValidQuantizedPoint(pt: unknown): boolean {
  return (
    isPlainObject(pt) &&
    isFiniteNum(pt.x) &&
    isFiniteNum(pt.y) &&
    isFiniteNum(pt.p) &&
    isFiniteNum(pt.t) &&
    isFiniteNum(pt.a) &&
    isFiniteNum(pt.dt)
  );
}

function isValidStudioCommand(raw: unknown): raw is StudioCommand {
  if (!isPlainObject(raw) || typeof raw.kind !== 'string' || !isFiniteNum(raw.id)) return false;
  switch (raw.kind) {
    case 'stroke':
      return (
        isLayerIdx(raw.layerIndex) &&
        typeof raw.tool === 'string' &&
        Object.hasOwn(BRUSH_SPECS, raw.tool) &&
        typeof raw.color === 'string' &&
        isFiniteNum(raw.size) &&
        isFiniteNum(raw.opacity) &&
        typeof raw.symmetry === 'string' &&
        isFiniteNum(raw.slotIndex) &&
        isFiniteNum(raw.seed) &&
        Array.isArray(raw.points) &&
        raw.points.every(isValidQuantizedPoint)
      );
    case 'fill':
      return (
        isLayerIdx(raw.layerIndex) &&
        isFiniteNum(raw.x) &&
        isFiniteNum(raw.y) &&
        typeof raw.color === 'string' &&
        isFiniteNum(raw.seed)
      );
    case 'pattern_fill':
      return (
        isLayerIdx(raw.layerIndex) &&
        typeof raw.patternId === 'string' &&
        isFiniteNum(raw.x) &&
        isFiniteNum(raw.y)
      );
    case 'shape':
      return (
        isLayerIdx(raw.layerIndex) &&
        typeof raw.shapeKind === 'string' &&
        isFiniteNum(raw.cx) &&
        isFiniteNum(raw.cy) &&
        isFiniteNum(raw.rx) &&
        isFiniteNum(raw.ry) &&
        isFiniteNum(raw.rotationRad) &&
        typeof raw.color === 'string' &&
        typeof raw.styleMode === 'string' &&
        isFiniteNum(raw.strokeWidth)
      );
    case 'stamp_cutout':
      return (
        isLayerIdx(raw.layerIndex) &&
        typeof raw.foldMode === 'string' &&
        typeof raw.paperColor === 'string' &&
        isFiniteNum(raw.cx) &&
        isFiniteNum(raw.cy) &&
        isFiniteNum(raw.sizePx) &&
        Array.isArray(raw.cuts)
      );
    case 'place_sticker':
      return (
        isPlainObject(raw.instance) &&
        typeof raw.instance.instanceId === 'string' &&
        typeof raw.instance.assetId === 'string' &&
        isFiniteNum(raw.instance.cx) &&
        isFiniteNum(raw.instance.cy) &&
        isFiniteNum(raw.instance.scale) &&
        isFiniteNum(raw.instance.rotationRad) &&
        typeof raw.instance.finish === 'string' &&
        VALID_FINISHES.has(raw.instance.finish as StickerFinish)
      );
    case 'transform_sticker':
      return (
        typeof raw.instanceId === 'string' &&
        isFiniteNum(raw.cx) &&
        isFiniteNum(raw.cy) &&
        isFiniteNum(raw.scale) &&
        isFiniteNum(raw.rotationRad)
      );
    case 'remove_sticker':
      return typeof raw.instanceId === 'string';
    case 'set_coloring':
      return raw.pageId === null || typeof raw.pageId === 'string';
    case 'clear_layer':
      return isLayerIdx(raw.layerIndex);
    case 'set_paper':
      return typeof raw.paperId === 'string' && VALID_PAPERS.has(raw.paperId as PaperId);
    case 'set_layer_style':
      return isLayerIdx(raw.layerIndex);
    case 'reorder_layer':
      return isLayerIdx(raw.fromIndex) && isLayerIdx(raw.toIndex);
    case 'remap_artboard':
      return (
        isValidDim(raw.width) &&
        isValidDim(raw.height) &&
        isFiniteNum(raw.sx) &&
        isFiniteNum(raw.sy) &&
        isFiniteNum(raw.sw) &&
        raw.sw > 0 &&
        isFiniteNum(raw.sh) &&
        raw.sh > 0 &&
        isFiniteNum(raw.dx) &&
        isFiniteNum(raw.dy) &&
        isFiniteNum(raw.drawW) &&
        raw.drawW > 0 &&
        isFiniteNum(raw.drawH) &&
        raw.drawH > 0 &&
        isFiniteNum(raw.scale) &&
        raw.scale > 0
      );
    default:
      return false;
  }
}

/**
 * Deterministic IEEE 802.3 32-bit CRC checksum over UTF-8 bytes, returned as lowercase 8-hex string.
 */
export function computeCrc32Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ bytes[i]) & 0xff];
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

/**
 * Portable stack-safe RFC 4648 Base64 encoder for `ArrayBuffer` (works in both browser & Node Vitest).
 */
export function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  if (bytes.length === 0) return '';

  const chunks: string[] = [];
  let current = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? bytes[i + 1] : 0;
    const b2 = hasB2 ? bytes[i + 2] : 0;

    const c0 = b0 >>> 2;
    const c1 = ((b0 & 0x03) << 4) | (b1 >>> 4);
    const c2 = ((b1 & 0x0f) << 2) | (b2 >>> 6);
    const c3 = b2 & 0x3f;

    current +=
      BASE64_ALPHABET[c0] +
      BASE64_ALPHABET[c1] +
      (hasB1 ? BASE64_ALPHABET[c2] : '=') +
      (hasB2 ? BASE64_ALPHABET[c3] : '=');

    if (current.length >= 16384) {
      chunks.push(current);
      current = '';
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks.join('');
}

/**
 * Portable strict RFC 4648 Base64 decoder returning a fresh `ArrayBuffer`.
 */
export function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const clean = b64.replace(/[\r\n\t ]+/g, '');
  if (clean.length === 0) return new ArrayBuffer(0);
  if (clean.length % 4 !== 0) {
    throw new Error('Invalid base64 length');
  }

  let padding = 0;
  if (clean.endsWith('==')) padding = 2;
  else if (clean.endsWith('=')) padding = 1;

  const outLen = (clean.length / 4) * 3 - padding;
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < clean.length; i += 4) {
    const isLast = i + 4 === clean.length;
    const ch0 = clean.charCodeAt(i);
    const ch1 = clean.charCodeAt(i + 1);
    const ch2 = clean.charCodeAt(i + 2);
    const ch3 = clean.charCodeAt(i + 3);

    const v0 = ch0 < 128 ? BASE64_LOOKUP[ch0] : -1;
    const v1 = ch1 < 128 ? BASE64_LOOKUP[ch1] : -1;
    const v2 = ch2 === 61 && isLast && padding >= 1 ? 0 : ch2 < 128 ? BASE64_LOOKUP[ch2] : -1;
    const v3 = ch3 === 61 && isLast && padding >= 1 ? 0 : ch3 < 128 ? BASE64_LOOKUP[ch3] : -1;

    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new Error('Invalid base64 character');
    }
    if (!isLast && (ch2 === 61 || ch3 === 61)) {
      throw new Error('Invalid base64 padding');
    }
    if (ch2 === 61 && ch3 !== 61) {
      throw new Error('Invalid base64 padding');
    }

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outIdx++] = (triple >>> 16) & 0xff;
    if (outIdx < outLen) out[outIdx++] = (triple >>> 8) & 0xff;
    if (outIdx < outLen) out[outIdx++] = triple & 0xff;
  }

  return out.buffer;
}

export interface StudioBackupData {
  preferences: StudioPreferences;
  artworks: StoredArtworkMeta[];
  replays: StoredArtworkReplay[];
  stickers: StickerAsset[];
  patterns: PatternAsset[];
}

export type ParseBackupResult = ({ ok: true } & StudioBackupData) | { ok: false; error: string };

/**
 * Serializes studio preferences, artworks, replays, and ALL stickers/patterns
 * (including `trayVisible: false` assets referenced by artworks) into an atomic CRC32-signed JSON backup.
 */
export function serializeStudioBackup(input: StudioBackupData & { exportedAt?: number }): string {
  const exportedAt =
    typeof input.exportedAt === 'number' && Number.isFinite(input.exportedAt) ? input.exportedAt : Date.now();

  const artworks: BackupSerializedArtwork[] = input.artworks.map((art) => {
    const { thumbnailBytes, compositeBytes, ...rest } = art;
    return {
      ...rest,
      thumbnailB64: arrayBufferToBase64(thumbnailBytes),
      compositeB64: arrayBufferToBase64(compositeBytes),
    };
  });

  const stickers: BackupSerializedSticker[] = input.stickers.map((stk) => {
    const { rgbaBytes, ...rest } = stk;
    return {
      ...rest,
      rgbaB64: arrayBufferToBase64(rgbaBytes),
    };
  });

  const patterns: BackupSerializedPattern[] = input.patterns.map((pat) => {
    const { rgbaBytes, ...rest } = pat;
    return {
      ...rest,
      rgbaB64: arrayBufferToBase64(rgbaBytes),
    };
  });

  const canonicalPayload = {
    schemaVersion: 1 as const,
    exportedAt,
    preferences: input.preferences,
    artworks,
    replays: input.replays,
    stickers,
    patterns,
  };

  const crc32 = computeCrc32Hex(JSON.stringify(canonicalPayload));
  const payload: BackupPayloadV1 = {
    schemaVersion: 1,
    exportedAt,
    crc32,
    preferences: input.preferences,
    artworks,
    replays: input.replays,
    stickers,
    patterns,
  };

  return JSON.stringify(payload);
}

function decodeArtworkRecord(raw: unknown): StoredArtworkMeta | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.id !== 'string' ||
    raw.id.length === 0 ||
    !isFiniteNum(raw.createdAt) ||
    !isFiniteNum(raw.updatedAt) ||
    !isValidDim(raw.width) ||
    !isValidDim(raw.height) ||
    typeof raw.layerCount !== 'number' ||
    !Number.isInteger(raw.layerCount) ||
    raw.layerCount < 1 ||
    raw.layerCount > 8 ||
    typeof raw.paperId !== 'string' ||
    !VALID_PAPERS.has(raw.paperId as PaperId) ||
    !Array.isArray(raw.referencedAssetIds) ||
    typeof raw.thumbnailB64 !== 'string' ||
    typeof raw.compositeB64 !== 'string'
  ) {
    return null;
  }

  const referencedAssetIds = raw.referencedAssetIds.filter((id): id is string => typeof id === 'string');
  if (referencedAssetIds.length !== raw.referencedAssetIds.length) return null;

  const thumbnailBytes = base64ToArrayBuffer(raw.thumbnailB64);
  const compositeBytes = base64ToArrayBuffer(raw.compositeB64);

  const meta: StoredArtworkMeta = {
    id: raw.id,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    width: raw.width,
    height: raw.height,
    layerCount: raw.layerCount,
    paperId: raw.paperId as PaperId,
    referencedAssetIds,
    thumbnailBytes,
    compositeBytes,
  };
  if (typeof raw.coloringSheetId === 'string') meta.coloringSheetId = raw.coloringSheetId;
  const parseLayout = (val: unknown): ColoringPlacementLayout | undefined => {
    if (!isPlainObject(val)) return undefined;
    if (
      (val.orientation === 'portrait' || val.orientation === 'landscape') &&
      isFiniteNum(val.dx) &&
      isFiniteNum(val.dy) &&
      isFiniteNum(val.drawW) &&
      val.drawW > 0 &&
      isFiniteNum(val.drawH) &&
      val.drawH > 0
    ) {
      const framing: ColoringPlacementLayout['framing'] =
        val.framing === 'adaptive' || val.framing === 'legacy' ? val.framing : undefined;
      const sourceWidth = isValidDim(val.sourceWidth) ? val.sourceWidth : undefined;
      const sourceHeight = isValidDim(val.sourceHeight) ? val.sourceHeight : undefined;
      return {
        orientation: val.orientation,
        dx: val.dx,
        dy: val.dy,
        drawW: val.drawW,
        drawH: val.drawH,
        ...(framing ? { framing } : {}),
        ...(sourceWidth !== undefined ? { sourceWidth } : {}),
        ...(sourceHeight !== undefined ? { sourceHeight } : {}),
      };
    }
    return undefined;
  };
  const parsedCl = parseLayout(raw.coloringLayout);
  if (parsedCl) meta.coloringLayout = parsedCl;
  if (isValidDim(raw.initialWidth)) meta.initialWidth = raw.initialWidth;
  if (isValidDim(raw.initialHeight)) meta.initialHeight = raw.initialHeight;
  if (typeof raw.initialPaperId === 'string' && VALID_PAPERS.has(raw.initialPaperId as PaperId)) {
    meta.initialPaperId = raw.initialPaperId as PaperId;
  }
  if (typeof raw.initialColoringSheetId === 'string' || raw.initialColoringSheetId === null) {
    meta.initialColoringSheetId = raw.initialColoringSheetId;
  }
  const parsedInitCl = parseLayout(raw.initialColoringLayout);
  if (parsedInitCl) meta.initialColoringLayout = parsedInitCl;
  if (typeof raw.lineArtVisible === 'boolean') meta.lineArtVisible = raw.lineArtVisible;
  if (
    typeof raw.activeLayerIndex === 'number' &&
    Number.isInteger(raw.activeLayerIndex) &&
    raw.activeLayerIndex >= 0
  ) {
    meta.activeLayerIndex = raw.activeLayerIndex;
  }
  if (
    typeof raw.commandCursor === 'number' &&
    Number.isInteger(raw.commandCursor) &&
    raw.commandCursor >= 0
  ) {
    meta.commandCursor = raw.commandCursor;
  }
  if (typeof raw.replayVersion === 'number' && Number.isFinite(raw.replayVersion)) {
    meta.replayVersion = raw.replayVersion;
  }
  if (Array.isArray(raw.layers)) {
    const layers: LayerMetaSnapshot[] = [];
    for (const item of raw.layers) {
      if (
        isPlainObject(item) &&
        typeof item.visible === 'boolean' &&
        typeof item.opacity === 'number' &&
        Number.isFinite(item.opacity) &&
        typeof item.blendMode === 'string' &&
        VALID_BLEND_MODES.has(item.blendMode as LayerBlendMode)
      ) {
        layers.push({
          visible: item.visible,
          opacity: Math.max(0, Math.min(1, item.opacity)),
          blendMode: item.blendMode as LayerBlendMode,
        });
      }
    }
    if (layers.length > 0) meta.layers = layers;
  }
  if (Array.isArray(raw.stickers)) {
    const stickers: StickerInstance[] = [];
    for (const s of raw.stickers) {
      if (
        isPlainObject(s) &&
        typeof s.instanceId === 'string' &&
        typeof s.assetId === 'string' &&
        typeof s.cx === 'number' &&
        Number.isFinite(s.cx) &&
        typeof s.cy === 'number' &&
        Number.isFinite(s.cy) &&
        typeof s.scale === 'number' &&
        Number.isFinite(s.scale) &&
        typeof s.rotationRad === 'number' &&
        Number.isFinite(s.rotationRad) &&
        typeof s.finish === 'string' &&
        VALID_FINISHES.has(s.finish as StickerFinish)
      ) {
        stickers.push({
          instanceId: s.instanceId,
          assetId: s.assetId,
          cx: s.cx,
          cy: s.cy,
          scale: s.scale,
          rotationRad: s.rotationRad,
          finish: s.finish as StickerFinish,
        });
      }
    }
    meta.stickers = stickers;
  }
  if (typeof raw.hasReplayableMarks === 'boolean') meta.hasReplayableMarks = raw.hasReplayableMarks;
  if (typeof raw.deletedAt === 'number') meta.deletedAt = raw.deletedAt;
  return meta;
}

function decodeReplayRecord(raw: unknown): StoredArtworkReplay | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.artworkId !== 'string' ||
    raw.artworkId.length === 0 ||
    !isFiniteNum(raw.seed) ||
    !Array.isArray(raw.commands)
  ) {
    return null;
  }
  for (const cmd of raw.commands) {
    if (!isValidStudioCommand(cmd)) return null;
  }
  return {
    artworkId: raw.artworkId,
    seed: raw.seed,
    commands: raw.commands as StoredArtworkReplay['commands'],
  };
}

function decodeStickerRecord(raw: unknown): StickerAsset | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.id !== 'string' ||
    raw.id.length === 0 ||
    !isFiniteNum(raw.createdAt) ||
    typeof raw.trayVisible !== 'boolean' ||
    !isValidDim(raw.width) ||
    !isValidDim(raw.height) ||
    typeof raw.finish !== 'string' ||
    !VALID_FINISHES.has(raw.finish as StickerFinish) ||
    typeof raw.rgbaB64 !== 'string'
  ) {
    return null;
  }
  const rgbaBytes = base64ToArrayBuffer(raw.rgbaB64);
  if (!isValidAssetRgbaPayload(rgbaBytes, raw.width, raw.height)) return null;
  return {
    id: raw.id,
    createdAt: raw.createdAt,
    trayVisible: raw.trayVisible,
    width: raw.width,
    height: raw.height,
    finish: raw.finish as StickerFinish,
    rgbaBytes,
  };
}

function decodePatternRecord(raw: unknown): PatternAsset | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.id !== 'string' ||
    raw.id.length === 0 ||
    !isFiniteNum(raw.createdAt) ||
    typeof raw.trayVisible !== 'boolean' ||
    !isValidDim(raw.width) ||
    !isValidDim(raw.height) ||
    typeof raw.tiling !== 'string' ||
    !VALID_TILINGS.has(raw.tiling as PatternTilingMode) ||
    typeof raw.rgbaB64 !== 'string'
  ) {
    return null;
  }
  const rgbaBytes = base64ToArrayBuffer(raw.rgbaB64);
  if (!isValidAssetRgbaPayload(rgbaBytes, raw.width, raw.height)) return null;
  return {
    id: raw.id,
    createdAt: raw.createdAt,
    trayVisible: raw.trayVisible,
    width: raw.width,
    height: raw.height,
    tiling: raw.tiling as PatternTilingMode,
    rgbaBytes,
  };
}

/**
 * Parses and validates a `.paperbeam-backup.json` payload: enforces 25 MB size bound,
 * `schemaVersion === 1`, array structure, canonical CRC32 checksum, and fresh `ArrayBuffer` decoding.
 */
export function parseAndValidateStudioBackup(jsonText: string): ParseBackupResult {
  if (typeof jsonText !== 'string' || jsonText.length === 0) {
    return { ok: false, error: 'Backup file is empty.' };
  }
  if (new TextEncoder().encode(jsonText).byteLength > MAX_BACKUP_BYTES) {
    return { ok: false, error: 'Backup file exceeds the 25 MB size limit.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'Backup file is not valid JSON.' };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Backup root must be a JSON object.' };
  }
  if (parsed.schemaVersion !== 1) {
    return { ok: false, error: 'Unsupported backup schema version.' };
  }
  if (typeof parsed.exportedAt !== 'number' || !Number.isFinite(parsed.exportedAt)) {
    return { ok: false, error: 'Backup timestamp is missing or invalid.' };
  }
  if (typeof parsed.crc32 !== 'string' || !/^[0-9a-fA-F]{8}$/.test(parsed.crc32)) {
    return { ok: false, error: 'Backup checksum is missing or malformed.' };
  }
  if (!isPlainObject(parsed.preferences)) {
    return { ok: false, error: 'Backup preferences are missing or invalid.' };
  }
  if (
    !Array.isArray(parsed.artworks) ||
    !Array.isArray(parsed.replays) ||
    !Array.isArray(parsed.stickers) ||
    !Array.isArray(parsed.patterns)
  ) {
    return { ok: false, error: 'Backup collections must be arrays.' };
  }

  const canonicalPayload = {
    schemaVersion: 1 as const,
    exportedAt: parsed.exportedAt,
    preferences: parsed.preferences,
    artworks: parsed.artworks,
    replays: parsed.replays,
    stickers: parsed.stickers,
    patterns: parsed.patterns,
  };
  const expectedCrc = computeCrc32Hex(JSON.stringify(canonicalPayload));
  if (expectedCrc !== parsed.crc32.toLowerCase()) {
    return { ok: false, error: 'Backup checksum mismatch (file may be corrupted or modified).' };
  }

  try {
    const artworks: StoredArtworkMeta[] = [];
    for (const rawArt of parsed.artworks) {
      const decoded = decodeArtworkRecord(rawArt);
      if (!decoded) return { ok: false, error: 'Invalid artwork record in backup.' };
      artworks.push(decoded);
    }

    const replays: StoredArtworkReplay[] = [];
    for (const rawReplay of parsed.replays) {
      const decoded = decodeReplayRecord(rawReplay);
      if (!decoded) return { ok: false, error: 'Invalid replay record in backup.' };
      replays.push(decoded);
    }

    const stickers: StickerAsset[] = [];
    for (const rawSticker of parsed.stickers) {
      const decoded = decodeStickerRecord(rawSticker);
      if (!decoded) return { ok: false, error: 'Invalid sticker record in backup.' };
      stickers.push(decoded);
    }

    const patterns: PatternAsset[] = [];
    for (const rawPattern of parsed.patterns) {
      const decoded = decodePatternRecord(rawPattern);
      if (!decoded) return { ok: false, error: 'Invalid pattern record in backup.' };
      patterns.push(decoded);
    }

    return {
      ok: true,
      preferences: sanitizePreferences(parsed.preferences),
      artworks,
      replays,
      stickers,
      patterns,
    };
  } catch {
    return { ok: false, error: 'Failed to decode binary asset payloads in backup.' };
  }
}
