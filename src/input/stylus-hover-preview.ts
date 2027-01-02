import { computeDabGeometry } from '../core/brush-math';
import {
  lerpAxialAngle,
  type NormalizedStylusTelemetry,
  resolveHardwareEraserSizePx,
  resolveMarkerChiselAngle,
  resolveStrokeOrientation,
} from '../core/stylus-telemetry';
import type { CanvasStack } from '../render/canvas-stack';
import type { ActiveBrushParams } from './pointer-helpers';
import { isHardwareEraseButtonMode, resolveHardwareEraserEdge } from './stylus-button-ops';

const MIN_HOVER_CURSOR_CSS_PX = 8;
const MAX_SMUDGE_HOVER_RADIUS_PX = 48;
const RETICLE_CURSOR_CSS_PX = 16;
const TARGET_TOOL_CURSOR_CSS_PX = 22;
const SHAPE_CURSOR_CSS_PX = 24;

const FLOATING_OVERLAY_IDS = [
  'brush-popover',
  'addons-popover',
  'paper-popover',
  'shapes-popover',
  'symmetry-popover',
  'layers-popover',
  'sticker-studio-drawer',
] as const;

const PHONE_ONLY_OVERLAY_IDS = ['desk-menu-popover', 'color-tray-popover'] as const;

export type StylusHoverMode = 'brush' | 'eraser' | 'bucket' | 'eyedropper' | 'shape' | 'reticle';
export type StylusHoverShape = 'circle' | 'chisel';
export type StylusHoverStyle = 'solid' | 'dashed';

export interface HoverPreviewGeometry {
  mode: StylusHoverMode;
  shape: StylusHoverShape;
  style: StylusHoverStyle;
  widthCssPx: number;
  heightCssPx: number;
  rotationRad: number;
  color: string;
}

export interface StylusHoverPreviewOptions {
  isOverlayBlocked?: () => boolean;
  isReducedMotion?: () => boolean;
  isShapeArmed?: () => boolean;
}

interface PendingHoverFrame {
  clientX: number;
  clientY: number;
  telemetry: NormalizedStylusTelemetry;
  params: ActiveBrushParams;
  deviceSeenTwist: boolean;
}

function isPhoneViewportLayout(): boolean {
  return (
    typeof window !== 'undefined' &&
    (window.innerWidth <= 699 || (window.innerHeight <= 450 && window.innerWidth > window.innerHeight))
  );
}

/**
 * Mirrors `dismissOpenDeskPopoverIfAny` (`studio-modals.ts`) to determine whether a floating overlay
 * or modal dialog is open (`P0-2`). Docked tablet/desktop `#color-tray-popover` and `#desk-menu-popover`
 * are NEVER treated as blocking overlays when `window.innerWidth >= 700`.
 */
export function isStylusHoverBlockedByOverlay(): boolean {
  if (typeof document === 'undefined') return false;
  const getById =
    typeof document.getElementById === 'function' ? document.getElementById.bind(document) : null;
  if (getById) {
    for (const id of FLOATING_OVERLAY_IDS) {
      const el = getById(id);
      if (el && !el.hidden) return true;
    }
    if (isPhoneViewportLayout()) {
      for (const id of PHONE_ONLY_OVERLAY_IDS) {
        const el = getById(id);
        if (el && !el.hidden) return true;
      }
    } else {
      const mixEl = getById('tier-color-controls');
      if (mixEl && !mixEl.hidden) return true;
    }
  }
  if (typeof document.querySelector === 'function' && document.querySelector('dialog[open]') !== null) {
    return true;
  }
  return false;
}

/** Returns true when app or OS reduced-motion preferences suppress the live hover cursor. */
export function isStylusHoverReducedMotion(params?: Pick<ActiveBrushParams, 'reducedMotion'>): boolean {
  if (params?.reducedMotion === true) return true;
  if (typeof document !== 'undefined' && document.body?.classList?.contains('reduced-motion')) {
    return true;
  }
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return true;
  }
  return false;
}

/**
 * Pure visual geometry solver for `StylusHoverPreview` matching actual per-tool rendered nib scales
 * (`fineliner ×0.62`, `crayon ×1.1/×0.88`, `chalk ×1.4/×0.96`, `marker` sharp `2.1×0.72` / soft `×1.12`,
 * `spray ×1.65/×1.95`, `smudge` capped `48px`, hardware-eraser via `resolveHardwareEraserSizePx`,
 * CSS floor `>= 8px`, minimal reticle over selected sticker handles `P2-2`).
 */
export function computeHoverPreviewGeometry(input: {
  params: ActiveBrushParams;
  telemetry: NormalizedStylusTelemetry;
  cssPerLogicalPx: number;
  isShapeArmed: boolean;
  isOverStickerHandle: boolean;
  deviceSeenTwist: boolean;
}): HoverPreviewGeometry {
  const { params, telemetry, isShapeArmed, isOverStickerHandle, deviceSeenTwist } = input;
  const scale =
    Number.isFinite(input.cssPerLogicalPx) && input.cssPerLogicalPx > 0 ? input.cssPerLogicalPx : 1;

  // Hardware eraser tail / barrel button overrides every tool, Shape, and Sticker handle.
  if (isHardwareEraseButtonMode(telemetry.buttonMode)) {
    const eraserSize = resolveHardwareEraserSizePx(params.sizePx, params.tier);
    const eraserEdge = resolveHardwareEraserEdge(params);
    const geom = computeDabGeometry('eraser', eraserSize, 1, 0.5, 0, 0, 0, eraserEdge);
    const diamCss = Math.max(MIN_HOVER_CURSOR_CSS_PX, geom.radiusX * 2 * scale);
    return {
      mode: 'eraser',
      shape: 'circle',
      style: 'dashed',
      widthCssPx: diamCss,
      heightCssPx: diamCss,
      rotationRad: 0,
      color: params.color,
    };
  }

  // P1-3: mirror pointerdown precedence — (1) hardware eraser -> (2) armed Shape -> (3) Eyedropper
  // -> (4) selected Sticker handle reticle (`P2-2`) -> (5) Bucket -> (6) brushes.
  if (isShapeArmed) {
    return {
      mode: 'shape',
      shape: 'circle',
      style: 'solid',
      widthCssPx: SHAPE_CURSOR_CSS_PX,
      heightCssPx: SHAPE_CURSOR_CSS_PX,
      rotationRad: 0,
      color: params.color,
    };
  }

  if (params.tool === 'eyedropper') {
    return {
      mode: 'eyedropper',
      shape: 'circle',
      style: 'solid',
      widthCssPx: TARGET_TOOL_CURSOR_CSS_PX,
      heightCssPx: TARGET_TOOL_CURSOR_CSS_PX,
      rotationRad: 0,
      color: params.color,
    };
  }

  if (isOverStickerHandle) {
    return {
      mode: 'reticle',
      shape: 'circle',
      style: 'solid',
      widthCssPx: RETICLE_CURSOR_CSS_PX,
      heightCssPx: RETICLE_CURSOR_CSS_PX,
      rotationRad: 0,
      color: params.color,
    };
  }

  if (params.tool === 'bucket') {
    return {
      mode: 'bucket',
      shape: 'circle',
      style: 'solid',
      widthCssPx: TARGET_TOOL_CURSOR_CSS_PX,
      heightCssPx: TARGET_TOOL_CURSOR_CSS_PX,
      rotationRad: 0,
      color: params.color,
    };
  }

  const tiltMag = telemetry.hasTilt ? telemetry.tiltMag : 0;
  const tiltAzimuth = telemetry.hasTilt ? telemetry.tiltAzimuth : 0;
  const hoverVel = params.tool === 'watercolor' ? 1.0 : params.tool === 'fineliner' ? 0.34 : 0;
  const geom = computeDabGeometry(
    params.tool,
    params.sizePx,
    params.opacity,
    0.5,
    tiltMag,
    tiltAzimuth,
    hoverVel,
    params.brushEdge
  );

  if (params.tool === 'eraser') {
    const diamCss = Math.max(MIN_HOVER_CURSOR_CSS_PX, geom.radiusX * 2 * scale);
    return {
      mode: 'eraser',
      shape: 'circle',
      style: 'dashed',
      widthCssPx: diamCss,
      heightCssPx: diamCss,
      rotationRad: 0,
      color: params.color,
    };
  }

  if (params.tool === 'marker') {
    if (params.brushEdge === 'soft') {
      const diamCss = Math.max(MIN_HOVER_CURSOR_CSS_PX, geom.radiusX * 1.12 * 2 * scale);
      return {
        mode: 'brush',
        shape: 'circle',
        style: 'solid',
        widthCssPx: diamCss,
        heightCssPx: diamCss,
        rotationRad: 0,
        color: params.color,
      };
    }
    const orient = resolveStrokeOrientation('marker', telemetry, 'sharp', deviceSeenTwist ? 'twist' : 'tilt');
    const chisel = resolveMarkerChiselAngle(orient.tiltMag, orient.tiltAzimuth);
    const wCss = Math.max(MIN_HOVER_CURSOR_CSS_PX, geom.radiusX * 2.1 * scale);
    const hCss = Math.max(MIN_HOVER_CURSOR_CSS_PX, Math.max(2.4, geom.radiusX * 0.72) * scale);
    return {
      mode: 'brush',
      shape: 'chisel',
      style: 'solid',
      widthCssPx: wCss,
      heightCssPx: hCss,
      rotationRad: chisel.angleRad,
      color: params.color,
    };
  }

  if (params.tool === 'fineliner') {
    const nibR = Math.max(0.75, geom.radiusX * 0.62);
    const diamCss = Math.max(MIN_HOVER_CURSOR_CSS_PX, nibR * 2 * scale);
    return {
      mode: 'brush',
      shape: 'circle',
      style: 'solid',
      widthCssPx: diamCss,
      heightCssPx: diamCss,
      rotationRad: 0,
      color: params.color,
    };
  }

  if (params.tool === 'crayon') {
    const wCss = Math.max(MIN_HOVER_CURSOR_CSS_PX, geom.radiusX * 1.1 * 2 * scale);
    const hCss = Math.max(MIN_HOVER_CURSOR_CSS_PX, geom.radiusY * 0.88 * 2 * scale);
    const rot = tiltMag > 0.35 ? lerpAxialAngle(0, tiltAzimuth, Math.min(1, (tiltMag - 0.35) / 0.15)) : 0;
    return {
      mode: 'brush',
      shape: 'circle',
      style: 'solid',
      widthCssPx: wCss,
      heightCssPx: hCss,
      rotationRad: rot,
      color: params.color,
    };
  }

  if (params.tool === 'chalk') {
    const wCss = Math.max(MIN_HOVER_CURSOR_CSS_PX, geom.radiusX * 1.4 * 2 * scale);
    const hCss = Math.max(MIN_HOVER_CURSOR_CSS_PX, geom.radiusY * 0.96 * 2 * scale);
    const rot = tiltMag > 0.35 ? lerpAxialAngle(0, tiltAzimuth, Math.min(1, (tiltMag - 0.35) / 0.15)) : 0;
    return {
      mode: 'brush',
      shape: 'circle',
      style: 'solid',
      widthCssPx: wCss,
      heightCssPx: hCss,
      rotationRad: rot,
      color: params.color,
    };
  }

  if (params.tool === 'spray') {
    const spread = Math.max(5, geom.radiusX * (params.brushEdge === 'soft' ? 1.95 : 1.65));
    const diamCss = Math.max(MIN_HOVER_CURSOR_CSS_PX, spread * 2 * scale);
    return {
      mode: 'brush',
      shape: 'circle',
      style: 'dashed',
      widthCssPx: diamCss,
      heightCssPx: diamCss,
      rotationRad: 0,
      color: params.color,
    };
  }

  if (params.tool === 'smudge') {
    const r = Math.min(MAX_SMUDGE_HOVER_RADIUS_PX, geom.radiusX);
    const diamCss = Math.max(MIN_HOVER_CURSOR_CSS_PX, r * 2 * scale);
    return {
      mode: 'brush',
      shape: 'circle',
      style: 'dashed',
      widthCssPx: diamCss,
      heightCssPx: diamCss,
      rotationRad: 0,
      color: params.color,
    };
  }

  const extraScale = params.tool === 'watercolor' && params.brushEdge === 'soft' ? 1.15 : 1;
  const diamCss = Math.max(MIN_HOVER_CURSOR_CSS_PX, geom.radiusX * extraScale * 2 * scale);
  return {
    mode: 'brush',
    shape: 'circle',
    style: 'solid',
    widthCssPx: diamCss,
    heightCssPx: diamCss,
    rotationRad: 0,
    color: params.color,
  };
}

/**
 * rAF-coalesced, CSP-safe live stylus hover cursor mounted lazily inside `.stylus-hover-layer`
 * within `.paper-mat` (`z-index: 5`, `overflow: hidden`, `pointer-events: none`).
 */
export class StylusHoverPreview {
  readonly #stage: HTMLElement;
  readonly #canvas: HTMLCanvasElement;
  readonly #stack: CanvasStack;
  readonly #options: StylusHoverPreviewOptions;

  #layerEl: HTMLElement | null = null;
  #cursorEl: HTMLElement | null = null;
  #matOrigin: { left: number; top: number } | null = null;
  #rafId: number | null = null;
  #pending: PendingHoverFrame | null = null;
  #lastRendered: PendingHoverFrame | null = null;
  #visible = false;
  #lastW = -1;
  #lastH = -1;
  #lastColor = '';
  #lastMode = '';
  #lastShape = '';
  #lastStyle = '';

  constructor(
    stage: HTMLElement,
    canvas: HTMLCanvasElement,
    stack: CanvasStack,
    options: StylusHoverPreviewOptions = {}
  ) {
    this.#stage = stage;
    this.#canvas = canvas;
    this.#stack = stack;
    this.#options = options;
  }

  isVisible(): boolean {
    return this.#visible;
  }

  getCursorElement(): HTMLElement | null {
    return this.#cursorEl;
  }

  invalidateLayout(): void {
    this.#matOrigin = null;
  }

  #resolveContainer(): HTMLElement | null {
    const mat =
      typeof this.#stage.querySelector === 'function'
        ? this.#stage.querySelector<HTMLElement>('.paper-mat')
        : null;
    if (mat) return mat;
    if (this.#canvas.parentElement) return this.#canvas.parentElement;
    return this.#stage;
  }

  #ensureMounted(): HTMLElement | null {
    if (this.#cursorEl) return this.#cursorEl;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    const container = this.#resolveContainer();
    if (!container || typeof container.appendChild !== 'function') return null;

    const layer = document.createElement('div');
    layer.className = 'stylus-hover-layer';
    layer.setAttribute('aria-hidden', 'true');

    const cursor = document.createElement('div');
    cursor.id = 'stylus-hover-cursor';
    cursor.className = 'stylus-hover-cursor';
    cursor.setAttribute('aria-hidden', 'true');
    cursor.hidden = true;

    layer.appendChild(cursor);
    container.appendChild(layer);
    this.#layerEl = layer;
    this.#cursorEl = cursor;
    this.#matOrigin = null;
    return cursor;
  }

  #isBlocked(params: ActiveBrushParams): boolean {
    if (this.#options.isReducedMotion?.() || isStylusHoverReducedMotion(params)) return true;
    if (this.#options.isOverlayBlocked?.() || isStylusHoverBlockedByOverlay()) return true;
    return false;
  }

  #getMatOrigin(): { left: number; top: number } | null {
    if (this.#matOrigin) return this.#matOrigin;
    const container = this.#resolveContainer();
    const target =
      container && typeof container.getBoundingClientRect === 'function' ? container : this.#layerEl;
    if (!target || typeof target.getBoundingClientRect !== 'function') return null;
    const r = target.getBoundingClientRect();
    if (!Number.isFinite(r.left) || !Number.isFinite(r.top)) return null;
    this.#matOrigin = { left: r.left, top: r.top };
    return this.#matOrigin;
  }

  #isOverSelectedStickerHandle(logicalX: number, logicalY: number, cssPerLogicalPx: number): boolean {
    const selectedId =
      typeof this.#stack.getSelectedStickerId === 'function' ? this.#stack.getSelectedStickerId() : null;
    if (!selectedId) return false;
    const hit =
      typeof this.#stack.stickers?.hitTestHandle === 'function'
        ? this.#stack.stickers.hitTestHandle(selectedId, logicalX, logicalY, cssPerLogicalPx)
        : null;
    return hit !== null;
  }

  updateFromEvent(
    e: Pick<PointerEvent, 'clientX' | 'clientY'>,
    telemetry: NormalizedStylusTelemetry,
    params: ActiveBrushParams,
    deviceSeenTwist = false
  ): void {
    if (this.#isBlocked(params) || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) {
      this.hide();
      return;
    }
    const logical = this.#stack.clientToLogical(e.clientX, e.clientY);
    const dims = this.#stack.getDimensions();
    if (logical.x < 0 || logical.x > dims.width || logical.y < 0 || logical.y > dims.height) {
      this.hide();
      return;
    }
    this.#pending = {
      clientX: e.clientX,
      clientY: e.clientY,
      telemetry,
      params,
      deviceSeenTwist,
    };
    if (this.#rafId !== null) return;
    const schedule =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame.bind(window)
        : typeof globalThis.requestAnimationFrame === 'function'
          ? globalThis.requestAnimationFrame.bind(globalThis)
          : null;
    if (!schedule) {
      this.#flush();
      return;
    }
    let flushedSync = false;
    const id = schedule(() => {
      flushedSync = true;
      this.#rafId = null;
      this.#flush();
    });
    if (!flushedSync) {
      this.#rafId = id;
    }
  }

  refresh(params: ActiveBrushParams, deviceSeenTwist?: boolean): void {
    const source = this.#pending ?? this.#lastRendered;
    if (!source || (!this.#visible && !this.#pending)) return;
    this.updateFromEvent(
      { clientX: source.clientX, clientY: source.clientY },
      source.telemetry,
      params,
      deviceSeenTwist ?? source.deviceSeenTwist
    );
  }

  #flush(): void {
    const frame = this.#pending;
    this.#pending = null;
    if (!frame) return;
    if (this.#isBlocked(frame.params)) {
      this.hide();
      return;
    }
    const logical = this.#stack.clientToLogical(frame.clientX, frame.clientY);
    const dims = this.#stack.getDimensions();
    if (logical.x < 0 || logical.x > dims.width || logical.y < 0 || logical.y > dims.height) {
      this.hide();
      return;
    }
    const cursor = this.#ensureMounted();
    const origin = this.#getMatOrigin();
    if (!cursor || !origin) return;

    const sheetRect = this.#stack.getSheetClientRect();
    const cssPerLogicalPx = Math.max(0.05, sheetRect.width / Math.max(1, dims.width));
    const isOverHandle = this.#isOverSelectedStickerHandle(logical.x, logical.y, cssPerLogicalPx);
    const geom = computeHoverPreviewGeometry({
      params: frame.params,
      telemetry: frame.telemetry,
      cssPerLogicalPx,
      isShapeArmed: Boolean(this.#options.isShapeArmed?.()),
      isOverStickerHandle: isOverHandle,
      deviceSeenTwist: frame.deviceSeenTwist,
    });

    const x = frame.clientX - origin.left;
    const y = frame.clientY - origin.top;
    cursor.style.setProperty('--hover-x', `${x.toFixed(1)}px`);
    cursor.style.setProperty('--hover-y', `${y.toFixed(1)}px`);
    cursor.style.setProperty('--hover-rot', `${geom.rotationRad.toFixed(4)}rad`);

    if (this.#lastW < 0 || Math.abs(geom.widthCssPx - this.#lastW) >= 0.5) {
      this.#lastW = geom.widthCssPx;
      cursor.style.setProperty('--hover-w', `${geom.widthCssPx.toFixed(1)}px`);
    }
    if (this.#lastH < 0 || Math.abs(geom.heightCssPx - this.#lastH) >= 0.5) {
      this.#lastH = geom.heightCssPx;
      cursor.style.setProperty('--hover-h', `${geom.heightCssPx.toFixed(1)}px`);
    }
    if (geom.color !== this.#lastColor) {
      this.#lastColor = geom.color;
      cursor.style.setProperty('--hover-color', geom.color);
    }
    if (geom.mode !== this.#lastMode) {
      this.#lastMode = geom.mode;
      cursor.dataset.hoverMode = geom.mode;
    }
    if (geom.shape !== this.#lastShape) {
      this.#lastShape = geom.shape;
      cursor.dataset.hoverShape = geom.shape;
    }
    if (geom.style !== this.#lastStyle) {
      this.#lastStyle = geom.style;
      cursor.dataset.hoverStyle = geom.style;
    }
    if (cursor.hidden) cursor.hidden = false;
    this.#visible = true;
    this.#lastRendered = frame;
  }

  /** Synchronously cancels pending hover rAF and hides the cursor (zero stuck ghosts). */
  hide(): void {
    if (this.#rafId !== null) {
      const cancel =
        typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function'
          ? window.cancelAnimationFrame.bind(window)
          : typeof globalThis.cancelAnimationFrame === 'function'
            ? globalThis.cancelAnimationFrame.bind(globalThis)
            : null;
      cancel?.(this.#rafId);
      this.#rafId = null;
    }
    this.#pending = null;
    this.#visible = false;
    if (this.#cursorEl && !this.#cursorEl.hidden) {
      this.#cursorEl.hidden = true;
    }
  }

  dispose(): void {
    this.hide();
    this.#lastRendered = null;
    this.#matOrigin = null;
    if (this.#layerEl) {
      if (typeof this.#layerEl.remove === 'function') {
        this.#layerEl.remove();
      } else if (
        this.#layerEl.parentElement &&
        typeof this.#layerEl.parentElement.removeChild === 'function'
      ) {
        this.#layerEl.parentElement.removeChild(this.#layerEl);
      }
    }
    this.#layerEl = null;
    this.#cursorEl = null;
    this.#lastW = -1;
    this.#lastH = -1;
    this.#lastColor = '';
    this.#lastMode = '';
    this.#lastShape = '';
    this.#lastStyle = '';
  }
}
