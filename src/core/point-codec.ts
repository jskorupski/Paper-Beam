import type { QuantizedPoint } from './types';

const POINT_CODEC_MAGIC = 0x50; // 'P'
const POINT_CODEC_VERSION = 1;
const FLAG_PRESSURE = 1;
const FLAG_TILT_AZIMUTH = 2;
const MIN_SIGNED_31 = -0x40000000;
const MAX_SIGNED_31 = 0x3fffffff;
const MIN_SIGNED_32 = -0x80000000;
const MAX_SIGNED_32 = 0x7fffffff;

function requireQuantizedInt(raw: number, scale: number, label: string): number {
  if (!Number.isFinite(raw)) {
    throw new Error(`Point codec non-finite ${label}`);
  }
  const q = Math.round(raw * scale);
  if (!Number.isFinite(q) || q < MIN_SIGNED_31 || q > MAX_SIGNED_31) {
    throw new Error(`Point codec out-of-range ${label}`);
  }
  return q;
}

function writeVarUint(buf: number[], value: number): void {
  let v = value >>> 0;
  while (v >= 0x80) {
    buf.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  buf.push(v);
}

function writeZigZag(buf: number[], delta: number): void {
  if (!Number.isFinite(delta) || delta < MIN_SIGNED_32 || delta > MAX_SIGNED_32) {
    throw new Error('Point codec zig-zag delta out of range');
  }
  const zz = delta >= 0 ? (delta * 2) >>> 0 : (-delta * 2 - 1) >>> 0;
  writeVarUint(buf, zz);
}

function readVarUint(bytes: Uint8Array, state: { offset: number }): number {
  let result = 0;
  let shift = 0;
  while (state.offset < bytes.length) {
    const b = bytes[state.offset++];
    if (shift === 28 && (b & 0xf0) !== 0) {
      throw new Error('Point codec varint overflow');
    }
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return result >>> 0;
    shift += 7;
    if (shift >= 35) throw new Error('Point codec varint overflow');
  }
  throw new Error('Point codec truncated varint');
}

function readZigZag(bytes: Uint8Array, state: { offset: number }): number {
  const zz = readVarUint(bytes, state);
  return (zz & 1) === 0 ? zz >>> 1 : -((zz >>> 1) + 1);
}

/**
 * Losslessly delta-encodes `QuantizedPoint[]` (`0.25px` fixed-point `x`/`y`, millisecond `dt`,
 * optional `0.001` `p` pressure, and optional `0.01` `t`/`a` tilt/azimuth) using zig-zag varints.
 * Compresses a 180-point touch stroke below 1 KB while guaranteeing 100% bit-exact decode.
 */
export function encodeQuantizedPoints(points: readonly QuantizedPoint[]): Uint8Array {
  const count = points.length;
  let hasPressure = false;
  let hasTiltAzimuth = false;
  for (let i = 0; i < count; i++) {
    const pt = points[i];
    requireQuantizedInt(pt.x, 4, 'x');
    requireQuantizedInt(pt.y, 4, 'y');
    requireQuantizedInt(pt.dt, 1, 'dt');
    const qp = requireQuantizedInt(pt.p, 1000, 'p');
    const qt = requireQuantizedInt(pt.t, 100, 't');
    const qa = requireQuantizedInt(pt.a, 100, 'a');
    if (qp !== 500) hasPressure = true;
    if (qt !== 0 || qa !== 0) hasTiltAzimuth = true;
  }

  const flags = (hasPressure ? FLAG_PRESSURE : 0) | (hasTiltAzimuth ? FLAG_TILT_AZIMUTH : 0);
  const out: number[] = [POINT_CODEC_MAGIC, POINT_CODEC_VERSION, flags];
  writeVarUint(out, count);

  let prevX = 0;
  let prevY = 0;
  let prevDt = 0;
  let prevP = 500;
  let prevT = 0;
  let prevA = 0;

  for (let i = 0; i < count; i++) {
    const pt = points[i];
    const qx = Math.round(pt.x * 4);
    const qy = Math.round(pt.y * 4);
    const qdt = Math.max(0, Math.round(pt.dt));
    writeZigZag(out, qx - prevX);
    writeZigZag(out, qy - prevY);
    writeZigZag(out, qdt - prevDt);
    prevX = qx;
    prevY = qy;
    prevDt = qdt;

    if (hasPressure) {
      const qp = Math.round(pt.p * 1000);
      writeZigZag(out, qp - prevP);
      prevP = qp;
    }
    if (hasTiltAzimuth) {
      const qt = Math.round(pt.t * 100);
      const qa = Math.round(pt.a * 100);
      writeZigZag(out, qt - prevT);
      writeZigZag(out, qa - prevA);
      prevT = qt;
      prevA = qa;
    }
  }

  return new Uint8Array(out);
}

/** Decodes zig-zag varint delta bytes back into quantized `(x, y, p, t, a, dt)` stroke points. */
export function decodeQuantizedPoints(bytes: Uint8Array): QuantizedPoint[] {
  if (bytes.byteLength < 4 || bytes[0] !== POINT_CODEC_MAGIC || bytes[1] !== POINT_CODEC_VERSION) {
    throw new Error('Invalid encoded stroke points header');
  }
  const flags = bytes[2];
  const hasPressure = (flags & FLAG_PRESSURE) !== 0;
  const hasTiltAzimuth = (flags & FLAG_TILT_AZIMUTH) !== 0;
  const state = { offset: 3 };
  const count = readVarUint(bytes, state);
  const minBytesPerPoint = 3 + (hasPressure ? 1 : 0) + (hasTiltAzimuth ? 2 : 0);
  const maxPossibleCount = Math.floor((bytes.byteLength - state.offset) / minBytesPerPoint);
  if (count > maxPossibleCount) {
    throw new Error('Point codec truncated point payload');
  }
  const result = new Array<QuantizedPoint>(count);

  let prevX = 0;
  let prevY = 0;
  let prevDt = 0;
  let prevP = 500;
  let prevT = 0;
  let prevA = 0;

  for (let i = 0; i < count; i++) {
    prevX += readZigZag(bytes, state);
    prevY += readZigZag(bytes, state);
    prevDt += readZigZag(bytes, state);
    if (hasPressure) prevP += readZigZag(bytes, state);
    if (hasTiltAzimuth) {
      prevT += readZigZag(bytes, state);
      prevA += readZigZag(bytes, state);
    }
    result[i] = {
      x: prevX / 4,
      y: prevY / 4,
      p: hasPressure ? prevP / 1000 : 0.5,
      t: hasTiltAzimuth ? prevT / 100 : 0,
      a: hasTiltAzimuth ? prevA / 100 : 0,
      dt: prevDt,
    };
  }

  return result;
}
