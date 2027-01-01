import { compressRgba32, decompressRgba32Into, isAllTransparentRgba } from './rle-codec';

export const PERSIST_TILE_SIZE = 256;
export const TILE_DEFLATE_THRESHOLD_BYTES = 48_000;

export type TileCodecId = 1 | 2; // 1 = PBR2 RLE, 2 = deflate-raw

async function compressDeflateRaw(raw: Uint8Array): Promise<ArrayBuffer | null> {
  if (typeof CompressionStream !== 'function') return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    const writePromise = writer.write(copy).then(() => writer.close());
    const bufPromise = new Response(cs.readable).arrayBuffer();
    const [, compressed] = await Promise.all([writePromise, bufPromise]);
    return compressed;
  } catch {
    return null;
  }
}

async function decompressDeflateRaw(compressed: ArrayBuffer): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('DecompressionStream unavailable for deflate-raw tile');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(new Uint8Array(compressed)).then(() => writer.close());
  const bufPromise = new Response(ds.readable).arrayBuffer();
  const [, rawBuf] = await Promise.all([writePromise, bufPromise]);
  return new Uint8Array(rawBuf);
}

/**
 * Synchronous tile compression (`PBR2`) for instant main-thread CoW undo patches.
 */
export function encodeTileRgbaSync(rgba: Uint32Array): Uint8Array {
  return compressRgba32(rgba);
}

/**
 * Async tile encoder: uses ultra-fast `PBR2` for sparse/flat tiles (`<= 48 KB`),
 * and automatically drops to native `deflate-raw` for dense/noisy spray & pattern tiles.
 */
export async function encodeTileRgbaAsync(
  rgba: Uint32Array
): Promise<{ empty: boolean; codec: TileCodecId; bytes: ArrayBuffer }> {
  if (isAllTransparentRgba(rgba)) {
    return { empty: true, codec: 1, bytes: new ArrayBuffer(0) };
  }
  const pbr = compressRgba32(rgba);
  if (pbr.byteLength <= TILE_DEFLATE_THRESHOLD_BYTES) {
    const out = new Uint8Array(pbr.byteLength);
    out.set(pbr);
    return { empty: false, codec: 1, bytes: out.buffer };
  }

  const rawBytes = new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  const deflated = await compressDeflateRaw(rawBytes);
  if (deflated && deflated.byteLength < pbr.byteLength) {
    return { empty: false, codec: 2, bytes: deflated };
  }
  const out = new Uint8Array(pbr.byteLength);
  out.set(pbr);
  return { empty: false, codec: 1, bytes: out.buffer };
}

export async function decodeTileRgbaInto(codec: number, bytes: ArrayBuffer, out: Uint32Array): Promise<void> {
  if (codec === 2) {
    const rawBytes = await decompressDeflateRaw(bytes);
    const outBytes = new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
    if (rawBytes.byteLength !== outBytes.byteLength) {
      throw new Error(
        `Invalid deflate-raw tile byte length: got ${rawBytes.byteLength}, expected ${outBytes.byteLength}`
      );
    }
    outBytes.set(rawBytes);
    return;
  }
  if (codec === 1) {
    const encoded = new Uint8Array(bytes);
    if (encoded.byteLength >= 8) {
      const dv = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
      const pixelCount = dv.getUint32(4, true);
      if (pixelCount !== out.length) {
        throw new Error(`Invalid PBR tile pixel count: got ${pixelCount}, expected ${out.length}`);
      }
    }
    decompressRgba32Into(encoded, out);
    return;
  }
  throw new Error(`Unsupported tile codec: ${codec}`);
}
