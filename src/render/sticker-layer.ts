import { getCuratedStickerById } from '../content/starter-stickers';
import { MAX_STICKERS_PER_SHEET } from '../core/constants';
import { applyDieCutBorderToRgba, DIE_CUT_BORDER_PX } from '../core/die-cut';
import { decodeAssetRgbaToBytes } from '../core/rle-codec';
import type { StickerAsset, StickerFinish, StickerInstance } from '../core/types';

export const STICKER_CACHE_MAX_LRU = 16;
export const STICKER_CACHE_ACTIVE_CAP = MAX_STICKERS_PER_SHEET + 4;
export const CURATED_STICKER_RASTER_PX = 224;

const STICKER_SHADOW_PAD_PX = 14;

interface CachedStickerCanvas {
  key: string;
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  shadowPad: number;
  alphaBytes?: Uint8Array;
}

function bakeStickerShadowCanvas(
  srcCanvas: HTMLCanvasElement,
  width: number,
  height: number,
  pad = STICKER_SHADOW_PAD_PX
): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = width + pad * 2;
  out.height = height + pad * 2;
  const octx = out.getContext('2d');
  if (!octx) {
    out.width = 0;
    out.height = 0;
    return srcCanvas;
  }
  octx.shadowColor = 'rgba(43, 36, 29, 0.18)';
  octx.shadowBlur = 10;
  octx.shadowOffsetX = 0;
  octx.shadowOffsetY = 3;
  octx.drawImage(srcCanvas, pad, pad);
  srcCanvas.width = 0;
  srcCanvas.height = 0;
  return out;
}

function extractAlphaChannel(rgba: ArrayLike<number>): Uint8Array {
  const pxCount = Math.floor(rgba.length / 4);
  const out = new Uint8Array(pxCount);
  for (let i = 0; i < pxCount; i++) {
    out[i] = rgba[i * 4 + 3] ?? 0;
  }
  return out;
}

const OPAQUE_PROBE_OFFSETS = [-8, -4, 0, 4, 8] as const;

function isLocalPointOpaque(cached: CachedStickerCanvas, lx: number, ly: number): boolean {
  const alpha = cached.alphaBytes;
  if (!alpha) return true;
  const cx = Math.round(lx + cached.width * 0.5);
  const cy = Math.round(ly + cached.height * 0.5);
  for (const dy of OPAQUE_PROBE_OFFSETS) {
    const py = cy + dy;
    if (py < 0 || py >= cached.height) continue;
    const row = py * cached.width;
    for (const dx of OPAQUE_PROBE_OFFSETS) {
      const px = cx + dx;
      if (px < 0 || px >= cached.width) continue;
      if ((alpha[row + px] ?? 0) >= 32) return true;
    }
  }
  return false;
}

export interface AddStickerInstanceInput {
  instanceId?: string;
  assetId: string;
  cx: number;
  cy: number;
  scale?: number;
  rotationRad?: number;
  finish?: StickerFinish;
}

export interface TransformStickerPatch {
  cx?: number;
  cy?: number;
  scale?: number;
  rotationRad?: number;
  finish?: StickerFinish;
}

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function sanitizeStickerFinish(finish: unknown): StickerFinish {
  return finish === 'sparkle' || finish === 'holo' || finish === 'matte' ? finish : 'matte';
}

/**
 * Manages the L3 Vector/Vinyl Sticker Scene Graph (`StickerInstance[]`),
 * custom `StickerAsset` registry (`ArrayBuffer`-backed), and bounded LRU raster cache (`MAX_LRU = 16`).
 */
export class StickerLayerManager {
  readonly instances: StickerInstance[] = [];
  readonly customAssets = new Map<string, StickerAsset>();
  private readonly lruCache = new Map<string, CachedStickerCanvas>();
  private nextInstanceSeq = 1;

  registerCustomAsset(asset: StickerAsset): void {
    const finish = sanitizeStickerFinish(asset.finish);
    this.customAssets.set(asset.id, finish === asset.finish ? asset : { ...asset, finish });
    this.invalidateCacheForAsset(asset.id);
  }

  getCustomAsset(assetId: string): StickerAsset | undefined {
    return this.customAssets.get(assetId);
  }

  getCustomAssets(): StickerAsset[] {
    return [...this.customAssets.values()];
  }

  getTrayCustomAssets(): StickerAsset[] {
    return [...this.customAssets.values()]
      .filter((a) => a.trayVisible)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  hideCustomAssetFromTray(assetId: string): void {
    const existing = this.customAssets.get(assetId);
    if (!existing) return;
    this.customAssets.set(assetId, { ...existing, trayVisible: false });
  }

  private advanceInstanceSeqFromId(instanceId: string): void {
    const match = /^stk-inst-(\d+)$/.exec(instanceId);
    if (!match) return;
    const seq = Number.parseInt(match[1], 10);
    if (Number.isFinite(seq) && seq >= this.nextInstanceSeq) {
      this.nextInstanceSeq = seq + 1;
    }
  }

  addInstance(input: StickerInstance | AddStickerInstanceInput): StickerInstance {
    const custom = this.customAssets.get(input.assetId);
    let instanceId = input.instanceId;
    if (instanceId) {
      this.advanceInstanceSeqFromId(instanceId);
    } else {
      while (this.instances.some((item) => item.instanceId === `stk-inst-${this.nextInstanceSeq}`)) {
        this.nextInstanceSeq += 1;
      }
      instanceId = `stk-inst-${this.nextInstanceSeq++}`;
    }
    const scale = Math.max(0.15, Math.min(3.0, input.scale ?? 1));
    const rotationRad = Number.isFinite(input.rotationRad) ? (input.rotationRad ?? 0) : 0;
    const finish: StickerFinish = sanitizeStickerFinish(custom ? custom.finish : input.finish);

    const instance: StickerInstance = {
      instanceId,
      assetId: input.assetId,
      cx: input.cx,
      cy: input.cy,
      scale,
      rotationRad,
      finish,
    };
    this.instances.push(instance);
    return instance;
  }

  transformInstance(instanceId: string, patch: TransformStickerPatch): StickerInstance | null;
  transformInstance(
    instanceId: string,
    cx: number,
    cy: number,
    scale: number,
    rotationRad: number
  ): StickerInstance | null;
  transformInstance(
    instanceId: string,
    cxOrPatch: number | TransformStickerPatch,
    cy?: number,
    scale?: number,
    rotationRad?: number
  ): StickerInstance | null {
    const inst = this.instances.find((item) => item.instanceId === instanceId);
    if (!inst) return null;

    if (typeof cxOrPatch === 'object') {
      if (cxOrPatch.cx !== undefined) inst.cx = cxOrPatch.cx;
      if (cxOrPatch.cy !== undefined) inst.cy = cxOrPatch.cy;
      if (cxOrPatch.scale !== undefined) {
        inst.scale = Math.max(0.15, Math.min(3.0, cxOrPatch.scale));
      }
      if (cxOrPatch.rotationRad !== undefined) inst.rotationRad = cxOrPatch.rotationRad;
      if (cxOrPatch.finish !== undefined) inst.finish = sanitizeStickerFinish(cxOrPatch.finish);
    } else {
      inst.cx = cxOrPatch;
      if (cy !== undefined) inst.cy = cy;
      if (scale !== undefined) inst.scale = Math.max(0.15, Math.min(3.0, scale));
      if (rotationRad !== undefined) inst.rotationRad = rotationRad;
    }

    return inst;
  }

  removeInstance(instanceId: string): boolean {
    const idx = this.instances.findIndex((item) => item.instanceId === instanceId);
    if (idx < 0) return false;
    this.instances.splice(idx, 1);
    return true;
  }

  getInstances(): readonly StickerInstance[] {
    return this.instances;
  }

  getInstanceById(instanceId: string): StickerInstance | undefined {
    return this.instances.find((item) => item.instanceId === instanceId);
  }

  setInstances(next: readonly StickerInstance[]): void {
    this.instances.length = 0;
    for (const item of next) {
      this.advanceInstanceSeqFromId(item.instanceId);
      this.instances.push({ ...item, finish: sanitizeStickerFinish(item.finish) });
    }
  }

  clearInstances(): void {
    this.instances.length = 0;
  }

  getAssetDimensions(assetId: string): { width: number; height: number } {
    const custom = this.customAssets.get(assetId);
    if (custom) {
      return { width: custom.width, height: custom.height };
    }
    if (getCuratedStickerById(assetId)) {
      return { width: CURATED_STICKER_RASTER_PX, height: CURATED_STICKER_RASTER_PX };
    }
    return { width: 192, height: 192 };
  }

  hitTest(x: number, y: number, options?: { opaqueOnly?: boolean }): StickerInstance | null {
    for (let i = this.instances.length - 1; i >= 0; i--) {
      const inst = this.instances[i];
      if (!inst) continue;
      const mode = this.hitTestInstanceInternal(inst, x, y, false, 1, Boolean(options?.opaqueOnly));
      if (mode) return inst;
    }
    return null;
  }

  hitTestHandle(
    instanceId: string,
    x: number,
    y: number,
    displayScale = 1
  ): 'move' | 'scale' | 'rotate' | null {
    const inst = this.getInstanceById(instanceId);
    if (!inst) return null;
    return this.hitTestInstanceInternal(inst, x, y, true, displayScale, false);
  }

  private hitTestInstanceInternal(
    inst: StickerInstance,
    x: number,
    y: number,
    includeHandles: boolean,
    displayScale = 1,
    opaqueOnly = false
  ): 'move' | 'scale' | 'rotate' | null {
    const dims = this.getAssetDimensions(inst.assetId);
    const scale = Math.max(0.15, inst.scale);
    const cssScale = scale * Math.max(0.15, displayScale);
    const dx = x - inst.cx;
    const dy = y - inst.cy;
    const cos = Math.cos(-inst.rotationRad);
    const sin = Math.sin(-inst.rotationRad);
    const lx = (dx * cos - dy * sin) / scale;
    const ly = (dx * sin + dy * cos) / scale;
    const hw = dims.width * 0.5;
    const hh = dims.height * 0.5;

    if (includeHandles) {
      const innerRx = Math.max(1, hw * 0.5);
      const innerRy = Math.max(1, hh * 0.5);
      if ((lx / innerRx) ** 2 + (ly / innerRy) ** 2 <= 1) {
        return 'move';
      }
      const handleR = Math.max(28, 22 / cssScale);
      const drawR = Math.max(7, Math.min(18, 7 / Math.max(0.25, cssScale)));
      const stemOffset = displayScale === 1 ? 26 : Math.max(26, drawR * 2.8);
      let bestHandle: 'scale' | 'rotate' | null = null;
      let bestDist = Infinity;
      const rotDist = Math.hypot(lx, ly - (-hh - stemOffset));
      if (rotDist <= handleR + 4) {
        bestHandle = 'rotate';
        bestDist = rotDist;
      }
      const corners: [number, number][] = [
        [-hw, -hh],
        [hw, -hh],
        [hw, hh],
        [-hw, hh],
      ];
      for (const [cx, cy] of corners) {
        const d = Math.hypot(lx - cx, ly - cy);
        if (d <= handleR && d < bestDist) {
          bestHandle = 'scale';
          bestDist = d;
        }
      }
      if (
        bestHandle === 'scale' &&
        Math.abs(lx) <= hw * 0.7 &&
        Math.abs(ly) <= hh * 0.7 &&
        Math.hypot(lx, ly) < bestDist
      ) {
        return 'move';
      }
      if (bestHandle) return bestHandle;
    }

    if (opaqueOnly) {
      if (Math.abs(lx) > hw || Math.abs(ly) > hh) return null;
      const cached = this.getOrRasterizeCanvas(inst.assetId, inst.finish);
      if (cached?.alphaBytes) {
        return isLocalPointOpaque(cached, lx, ly) ? 'move' : null;
      }
      return Math.abs(lx) <= dims.width * 0.44 && Math.abs(ly) <= dims.height * 0.44 ? 'move' : null;
    }

    const minHalf = 28 / scale;
    const halfW = Math.max(minHalf, dims.width * 0.46);
    const halfH = Math.max(minHalf, dims.height * 0.46);
    if (Math.abs(lx) <= halfW && Math.abs(ly) <= halfH) {
      return 'move';
    }
    return null;
  }

  clampInstancesToBounds(width: number, height: number): void {
    const padX = Math.min(24, width * 0.08);
    const padY = Math.min(24, height * 0.08);
    for (const inst of this.instances) {
      if (inst.cx < padX || inst.cx > width - padX) {
        inst.cx = Math.round(Math.max(padX, Math.min(width - padX, inst.cx)));
      }
      if (inst.cy < padY || inst.cy > height - padY) {
        inst.cy = Math.round(Math.max(padY, Math.min(height - padY, inst.cy)));
      }
    }
  }

  remapInstancesForResize(
    dx: number,
    dy: number,
    scale: number,
    width: number,
    height: number,
    sx = 0,
    sy = 0
  ): void {
    for (const inst of this.instances) {
      inst.cx = Math.round(dx + (inst.cx - sx) * scale);
      inst.cy = Math.round(dy + (inst.cy - sy) * scale);
      inst.scale = Math.max(0.15, Math.min(3.0, inst.scale * scale));
    }
    this.clampInstancesToBounds(width, height);
  }

  private resolveCacheKey(assetId: string, finish: StickerFinish): string {
    const custom = this.customAssets.get(assetId);
    return custom ? custom.id : `${assetId}::${finish}`;
  }

  private intersectsDirtyClips(
    inst: StickerInstance,
    dirtyClips: readonly { minX: number; minY: number; maxX: number; maxY: number }[]
  ): boolean {
    const key = this.resolveCacheKey(inst.assetId, inst.finish);
    const hit = this.lruCache.get(key);
    const dims = hit ?? this.getAssetDimensions(inst.assetId);
    const shadowPad = hit ? hit.shadowPad : STICKER_SHADOW_PAD_PX;
    const hw = (dims.width * 0.5 + shadowPad + 2) * inst.scale;
    const hh = (dims.height * 0.5 + shadowPad + 2) * inst.scale;
    let aabbHw = hw;
    let aabbHh = hh;
    if (inst.rotationRad !== 0) {
      const cos = Math.abs(Math.cos(inst.rotationRad));
      const sin = Math.abs(Math.sin(inst.rotationRad));
      aabbHw = hw * cos + hh * sin;
      aabbHh = hw * sin + hh * cos;
    }
    const sMinX = inst.cx - aabbHw;
    const sMaxX = inst.cx + aabbHw;
    const sMinY = inst.cy - aabbHh;
    const sMaxY = inst.cy + aabbHh;
    for (let i = 0; i < dirtyClips.length; i++) {
      const r = dirtyClips[i];
      if (sMaxX >= r.minX && sMinX <= r.maxX && sMaxY >= r.minY && sMinY <= r.maxY) {
        return true;
      }
    }
    return false;
  }

  renderToContext(
    ctx: CanvasRenderingContext2D,
    selectedInstanceId: string | null = null,
    displayScale = 1,
    dirtyClips?: readonly { minX: number; minY: number; maxX: number; maxY: number }[] | null
  ): void {
    const hasClips = Boolean(dirtyClips && dirtyClips.length > 0);
    for (const inst of this.instances) {
      const isSelected = selectedInstanceId !== null && inst.instanceId === selectedInstanceId;
      if (hasClips && !isSelected && dirtyClips && !this.intersectsDirtyClips(inst, dirtyClips)) {
        continue;
      }
      const cached = this.getOrRasterizeCanvas(inst.assetId, inst.finish);
      if (!cached) continue;

      ctx.save();
      ctx.translate(inst.cx, inst.cy);
      ctx.rotate(inst.rotationRad);
      ctx.scale(inst.scale, inst.scale);

      ctx.drawImage(
        cached.canvas,
        -cached.width / 2 - cached.shadowPad,
        -cached.height / 2 - cached.shadowPad
      );

      if (isSelected) {
        this.drawSelectionOverlay(ctx, cached.width, cached.height, inst.scale, displayScale);
      }

      ctx.restore();
    }
  }

  getCacheSize(): number {
    return this.lruCache.size;
  }

  getBackingStoreBytes(): number {
    let total = 0;
    for (const entry of this.lruCache.values()) {
      total += entry.canvas.width * entry.canvas.height * 4;
    }
    return total;
  }

  clearCache(): void {
    for (const entry of this.lruCache.values()) {
      entry.canvas.width = 0;
      entry.canvas.height = 0;
    }
    this.lruCache.clear();
  }

  clearCustomAssets(): void {
    this.customAssets.clear();
    this.clearCache();
  }

  dispose(): void {
    this.clearCache();
    this.clearInstances();
  }

  private drawSelectionOverlay(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    instScale = 1,
    displayScale = 1
  ): void {
    const hw = width / 2;
    const hh = height / 2;
    const eff = Math.max(0.25, instScale * Math.max(0.15, displayScale));
    const drawR = Math.max(7, Math.min(18, 7 / eff));
    const stemOffset = displayScale === 1 ? 26 : Math.max(26, drawR * 2.8);
    const lineW = Math.max(2.5, Math.min(5, 2.5 / Math.max(0.35, eff)));

    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    ctx.strokeStyle = '#FF7A1A';
    ctx.lineWidth = lineW;
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(-hw, -hh, width, height);
    ctx.setLineDash([]);

    // Rotate lollipop handle at top center
    ctx.beginPath();
    ctx.moveTo(0, -hh);
    ctx.lineTo(0, -hh - stemOffset);
    ctx.strokeStyle = '#FF7A1A';
    ctx.lineWidth = lineW;
    ctx.stroke();

    const handles: [number, number][] = [
      [-hw, -hh],
      [hw, -hh],
      [hw, hh],
      [-hw, hh],
      [0, -hh - stemOffset],
    ];
    for (const [hx, hy] of handles) {
      ctx.beginPath();
      ctx.arc(hx, hy, drawR, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFDF9';
      ctx.fill();
      ctx.lineWidth = lineW;
      ctx.strokeStyle = '#FF7A1A';
      ctx.stroke();
    }
  }

  private invalidateCacheForAsset(assetId: string): void {
    const prefix = `${assetId}::`;
    for (const key of [...this.lruCache.keys()]) {
      if (key === assetId || key.startsWith(prefix)) {
        const entry = this.lruCache.get(key);
        if (entry) {
          entry.canvas.width = 0;
          entry.canvas.height = 0;
        }
        this.lruCache.delete(key);
      }
    }
  }

  private insertCacheEntry(entry: CachedStickerCanvas): void {
    if (this.lruCache.has(entry.key)) {
      const old = this.lruCache.get(entry.key);
      if (old && old.canvas !== entry.canvas) {
        old.canvas.width = 0;
        old.canvas.height = 0;
      }
      this.lruCache.delete(entry.key);
    }

    if (this.lruCache.size >= STICKER_CACHE_MAX_LRU) {
      const activeKeys = new Set<string>();
      for (const inst of this.instances) {
        activeKeys.add(this.resolveCacheKey(inst.assetId, inst.finish));
      }
      const cap = Math.min(STICKER_CACHE_ACTIVE_CAP, Math.max(STICKER_CACHE_MAX_LRU, activeKeys.size + 2));
      for (const oldestKey of [...this.lruCache.keys()]) {
        if (this.lruCache.size < cap) break;
        if (activeKeys.has(oldestKey) && this.lruCache.size < STICKER_CACHE_ACTIVE_CAP) continue;
        const oldest = this.lruCache.get(oldestKey);
        if (oldest) {
          oldest.canvas.width = 0;
          oldest.canvas.height = 0;
        }
        this.lruCache.delete(oldestKey);
      }
    }

    this.lruCache.set(entry.key, entry);
  }

  private getOrRasterizeCanvas(assetId: string, finish: StickerFinish): CachedStickerCanvas | null {
    const key = this.resolveCacheKey(assetId, finish);
    const hit = this.lruCache.get(key);
    if (hit) {
      if (this.lruCache.size >= STICKER_CACHE_MAX_LRU) {
        this.lruCache.delete(key);
        this.lruCache.set(key, hit);
      }
      return hit;
    }

    if (typeof document === 'undefined') {
      return null;
    }

    const custom = this.customAssets.get(assetId);
    if (custom) {
      const rawCanvas = document.createElement('canvas');
      rawCanvas.width = custom.width;
      rawCanvas.height = custom.height;
      let baked: HTMLCanvasElement | null = null;
      try {
        const cctx = rawCanvas.getContext('2d');
        if (!cctx) return null;
        const imgData = cctx.createImageData(custom.width, custom.height);
        decodeAssetRgbaToBytes(custom.rgbaBytes, imgData.data, custom.width * custom.height);
        cctx.putImageData(imgData, 0, 0);
        const alphaBytes = extractAlphaChannel(imgData.data);
        baked = bakeStickerShadowCanvas(rawCanvas, custom.width, custom.height);

        const entry: CachedStickerCanvas = {
          key,
          canvas: baked,
          width: custom.width,
          height: custom.height,
          shadowPad: baked === rawCanvas ? 0 : STICKER_SHADOW_PAD_PX,
          alphaBytes,
        };
        this.insertCacheEntry(entry);
        return entry;
      } catch {
        return null;
      } finally {
        if (baked !== rawCanvas) {
          rawCanvas.width = 0;
          rawCanvas.height = 0;
        }
      }
    }

    const curated = getCuratedStickerById(assetId);
    if (!curated) return null;

    const size = CURATED_STICKER_RASTER_PX;
    const workCanvas = document.createElement('canvas');
    workCanvas.width = size;
    workCanvas.height = size;
    const wctx = workCanvas.getContext('2d', { willReadFrequently: true });
    if (!wctx) {
      workCanvas.width = 0;
      workCanvas.height = 0;
      return null;
    }

    // Map 0..100 vector path into inner 168x168 box with 28px padding for 14px vinyl die-cut rim
    const pad = 28;
    const scale = (size - pad * 2) / 100;
    wctx.save();
    wctx.translate(pad, pad);
    wctx.scale(scale, scale);

    const path = new Path2D(curated.pathData);
    wctx.fillStyle = curated.fillHex;
    wctx.fill(path);

    if (curated.accentHex) {
      wctx.save();
      const grad = wctx.createRadialGradient(34, 30, 4, 50, 50, 52);
      grad.addColorStop(0, curated.accentHex);
      grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      wctx.globalAlpha = 0.42;
      wctx.fillStyle = grad;
      wctx.fill(path);
      wctx.restore();
    }

    wctx.strokeStyle = '#2B241D';
    wctx.lineWidth = 3.2;
    wctx.lineCap = 'round';
    wctx.lineJoin = 'round';
    wctx.stroke(path);
    wctx.restore();

    const raw = wctx.getImageData(0, 0, size, size);
    workCanvas.width = 0;
    workCanvas.height = 0;

    const dieCut = applyDieCutBorderToRgba(raw.data, size, size, {
      borderPx: DIE_CUT_BORDER_PX,
      finish,
      seed: hashString(assetId),
    });
    if (!dieCut) return null;

    const rawOutCanvas = document.createElement('canvas');
    rawOutCanvas.width = dieCut.width;
    rawOutCanvas.height = dieCut.height;
    const octx = rawOutCanvas.getContext('2d');
    if (!octx) {
      rawOutCanvas.width = 0;
      rawOutCanvas.height = 0;
      return null;
    }
    const outImg = octx.createImageData(dieCut.width, dieCut.height);
    outImg.data.set(dieCut.rgba);
    octx.putImageData(outImg, 0, 0);
    const baked = bakeStickerShadowCanvas(rawOutCanvas, dieCut.width, dieCut.height);

    const entry: CachedStickerCanvas = {
      key,
      canvas: baked,
      width: dieCut.width,
      height: dieCut.height,
      shadowPad: baked === rawOutCanvas ? 0 : STICKER_SHADOW_PAD_PX,
      alphaBytes: extractAlphaChannel(dieCut.rgba),
    };
    this.insertCacheEntry(entry);
    return entry;
  }
}
