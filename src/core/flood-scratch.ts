/**
 * Shared, releasable flood-fill and connected-component scratch pool (`src/core/flood-scratch.ts`).
 * Unifies `flood-fill.ts`, `pattern-bucket-fill.ts`, and `region-mask.ts` behind a single buffer pair,
 * eliminating ~19.2 MB of duplicate permanent TypedArray heap.
 */

let sharedVisited: Uint8Array | null = null;
let sharedQueue: Int32Array | null = null;

export function ensureFloodScratch(totalPixels: number): { visited: Uint8Array; queue: Int32Array } {
  if (!sharedVisited || sharedVisited.length < totalPixels) {
    sharedVisited = new Uint8Array(totalPixels);
  } else {
    sharedVisited.fill(0, 0, totalPixels);
  }
  if (!sharedQueue || sharedQueue.length < totalPixels) {
    sharedQueue = new Int32Array(totalPixels);
  }
  return { visited: sharedVisited, queue: sharedQueue };
}

export function releaseFloodScratch(): void {
  sharedVisited = null;
  sharedQueue = null;
}
