import { decodeQuantizedPoints, encodeQuantizedPoints } from '../core/point-codec';
import type { StrokeCommand, StudioCommand } from '../core/types';

export interface StoredCommandEnvelope {
  artworkId: string;
  seq: number;
  seed: number;
  cmd: StudioCommand | StoredCompactStroke;
}

export type StoredCompactStroke = Omit<StrokeCommand, 'points'> & {
  encodedPoints: ArrayBuffer;
};

function isArrayBufferLike(val: unknown): val is ArrayBuffer {
  return val instanceof ArrayBuffer || Object.prototype.toString.call(val) === '[object ArrayBuffer]';
}

function isCompactStroke(cmd: StudioCommand | StoredCompactStroke): cmd is StoredCompactStroke {
  return cmd.kind === 'stroke' && 'encodedPoints' in cmd && isArrayBufferLike(cmd.encodedPoints);
}

/** Strips inline `points` arrays from stroke commands into compact `ArrayBuffer` varint payloads for IDB. */
export function encodeStoredCommand(cmd: StudioCommand): StudioCommand | StoredCompactStroke {
  if (cmd.kind !== 'stroke') return cmd;
  const encoded = new Uint8Array(encodeQuantizedPoints(cmd.points));
  const { points: _pts, ...rest } = cmd;
  return {
    ...rest,
    encodedPoints: encoded.buffer,
  };
}

/** Restores decoded `QuantizedPoint[]` coordinates from an IDB command envelope. */
export function decodeStoredCommand(raw: StudioCommand | StoredCompactStroke): StudioCommand {
  if (isCompactStroke(raw)) {
    const { encodedPoints, ...rest } = raw;
    return {
      ...rest,
      kind: 'stroke',
      points: decodeQuantizedPoints(new Uint8Array(encodedPoints)),
    };
  }
  return raw as StudioCommand;
}
