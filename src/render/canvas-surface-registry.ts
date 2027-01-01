import { MAX_BACKING_STORE_BYTES } from '../core/constants';

export interface TrackedSurface {
  id: string;
  canvas: HTMLCanvasElement;
  bytes: number;
}

/**
 * Centralized Canvas & ImageBitmap memory governor (`CANVAS-MEM-01 <= 96 MB`).
 * Ensures WebKit IOSurface backing stores are torn down explicitly (`width = 0; height = 0`)
 * and evicted `ImageBitmap` handles call `.close()`.
 */
export class CanvasSurfaceRegistry {
  private surfaces = new Map<string, TrackedSurface>();
  private bitmaps = new Map<string, { bitmap: ImageBitmap; bytes: number }>();
  private displayBufferMultiplier = 2; // WebKit 2x display double-buffering headroom
  private externalBytesProvider: (() => number) | null = null;

  setExternalBytesProvider(fn: (() => number) | null): void {
    this.externalBytesProvider = fn;
  }

  allocateCanvas(id: string, width: number, height: number, isDisplayBuffer = false): HTMLCanvasElement {
    this.releaseCanvas(id);
    const bytes = width * height * 4 * (isDisplayBuffer ? this.displayBufferMultiplier : 1);
    const projected = this.getTotalBytes() + bytes;
    if (projected > MAX_BACKING_STORE_BYTES) {
      throw new Error(
        `CANVAS-MEM-01 budget exceeded allocating "${id}" (${Math.round(projected / 1048576)}MB > 96MB)`
      );
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    this.surfaces.set(id, { id, canvas, bytes });
    return canvas;
  }

  trackExistingDisplayCanvas(id: string, canvas: HTMLCanvasElement): void {
    const bytes = canvas.width * canvas.height * 4 * this.displayBufferMultiplier;
    this.surfaces.set(id, { id, canvas, bytes });
  }

  releaseCanvas(id: string): void {
    const existing = this.surfaces.get(id);
    if (!existing) return;
    existing.canvas.width = 0;
    existing.canvas.height = 0;
    this.surfaces.delete(id);
  }

  /** Swaps two tracked surface IDs without tearing down either underlying canvas. */
  swapCanvasIds(idA: string, idB: string): void {
    if (idA === idB) return;
    const entryA = this.surfaces.get(idA);
    const entryB = this.surfaces.get(idB);
    this.surfaces.delete(idA);
    this.surfaces.delete(idB);
    if (entryA) {
      entryA.id = idB;
      this.surfaces.set(idB, entryA);
    }
    if (entryB) {
      entryB.id = idA;
      this.surfaces.set(idA, entryB);
    }
  }

  trackBitmap(id: string, bitmap: ImageBitmap): void {
    this.releaseBitmap(id);
    const bytes = bitmap.width * bitmap.height * 4;
    const projected = this.getTotalBytes() + bytes;
    if (projected > MAX_BACKING_STORE_BYTES) {
      throw new Error(
        `CANVAS-MEM-01 budget exceeded tracking bitmap "${id}" (${Math.round(projected / 1048576)}MB > 96MB)`
      );
    }
    this.bitmaps.set(id, { bitmap, bytes });
  }

  releaseBitmap(id: string): void {
    const existing = this.bitmaps.get(id);
    if (!existing) return;
    existing.bitmap.close();
    this.bitmaps.delete(id);
  }

  getOwnBytes(): number {
    let total = 0;
    for (const s of this.surfaces.values()) total += s.bytes;
    for (const b of this.bitmaps.values()) total += b.bytes;
    return total;
  }

  getTotalBytes(): number {
    return this.getOwnBytes() + (this.externalBytesProvider ? this.externalBytesProvider() : 0);
  }

  getSurfaceCount(): number {
    return this.surfaces.size;
  }

  releaseAllExcept(keepIds: ReadonlySet<string>): void {
    for (const id of [...this.surfaces.keys()]) {
      if (!keepIds.has(id)) {
        this.releaseCanvas(id);
      }
    }
    for (const id of [...this.bitmaps.keys()]) {
      if (!keepIds.has(id)) {
        this.releaseBitmap(id);
      }
    }
  }
}
