import { ARTBOARD_LANDSCAPE } from './constants';

/** Fixed ~1.92 MP logical artboard budget across all screen aspect ratios (`CANVAS-MEM-01`). */
export const ARTBOARD_TARGET_PIXELS = 1_920_000;
/** Cap display canvas backing store to ~2.2 MP (<= 17.6 MB incl. 2x WebKit double-buffering). */
export const DISPLAY_MAX_PIXELS = 2_200_000;
/** Max backing pixels when non-destructively expanding artboard paper after device rotation (`CANVAS-MEM-01`). */
export const EXPANDED_ARTBOARD_MAX_PIXELS = 2_400_000;
/** Shared aspect-ratio and edge bounds across screen-matching, expansion, and prefs validation. */
export const MIN_ARTBOARD_AR = 0.35;
export const MAX_ARTBOARD_AR = 3.25;
export const MIN_ARTBOARD_DIM = 576;
export const MAX_ARTBOARD_DIM = 2304;

function clampTilePairToPixelBudget(width: number, height: number): { width: number; height: number } {
  let w = Math.max(MIN_ARTBOARD_DIM, Math.min(MAX_ARTBOARD_DIM, width));
  let h = Math.max(MIN_ARTBOARD_DIM, Math.min(MAX_ARTBOARD_DIM, height));
  while (w * h > EXPANDED_ARTBOARD_MAX_PIXELS && (w > MIN_ARTBOARD_DIM || h > MIN_ARTBOARD_DIM)) {
    if (w >= h && w > MIN_ARTBOARD_DIM) w -= 16;
    else if (h > MIN_ARTBOARD_DIM) h -= 16;
    else break;
  }
  return { width: w, height: h };
}

export interface ExpandedArtboardLayout {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  width: number;
  height: number;
  dx: number;
  dy: number;
  drawW: number;
  drawH: number;
  scale: number;
}

export interface SheetCameraTransform {
  fitScale: number;
  scale: number;
  sheetLeft: number;
  sheetTop: number;
  sheetWidth: number;
  sheetHeight: number;
  panX: number;
  panY: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Computes screen-matched logical artboard dimensions within ~1.92 MP rounded to 16px tiles,
 * so new freehand drawings fill the user's current screen orientation edge-to-edge without exceeding
 * mobile IOSurface backing budgets.
 */
export function computeScreenMatchedArtboard(
  stageWidth: number,
  stageHeight: number
): { width: number; height: number } {
  if (!Number.isFinite(stageWidth) || !Number.isFinite(stageHeight) || stageWidth <= 0 || stageHeight <= 0) {
    return { ...ARTBOARD_LANDSCAPE };
  }
  const ar = clamp(stageWidth / stageHeight, MIN_ARTBOARD_AR, MAX_ARTBOARD_AR);
  let rawW = Math.sqrt(ARTBOARD_TARGET_PIXELS * ar);
  let rawH = Math.sqrt(ARTBOARD_TARGET_PIXELS / ar);
  if (rawW > MAX_ARTBOARD_DIM) {
    rawW = MAX_ARTBOARD_DIM;
    rawH = rawW / ar;
  }
  if (rawH > MAX_ARTBOARD_DIM) {
    rawH = MAX_ARTBOARD_DIM;
    rawW = rawH * ar;
  }
  const roundTile = (v: number) =>
    Math.max(MIN_ARTBOARD_DIM, Math.min(MAX_ARTBOARD_DIM, Math.round(v / 16) * 16));
  return clampTilePairToPixelBudget(roundTile(rawW), roundTile(rawH));
}

/**
 * Expands the artboard with paintable whitespace (or uniformly scales within `EXPANDED_ARTBOARD_MAX_PIXELS`)
 * when the viewport aspect mismatches beyond `minAspectRatio` (default `1.15`), cropping empty outer margins
 * first when `contentRect` is provided so repeated round-trips reach a lossless fixed point (`scale = 1`).
 * `maxScale` (`1..2.5`) allows recovering previously committed cross-orientation downscales on return.
 */
export function computeExpandedArtboardForViewport(
  curW: number,
  curH: number,
  stageW: number,
  stageH: number,
  contentRect?: { sx: number; sy: number; sw: number; sh: number },
  minAspectRatio = 1.15,
  maxScale = 1
): ExpandedArtboardLayout | null {
  if (
    !Number.isFinite(curW) ||
    !Number.isFinite(curH) ||
    !Number.isFinite(stageW) ||
    !Number.isFinite(stageH) ||
    curW <= 0 ||
    curH <= 0 ||
    stageW <= 20 ||
    stageH <= 20
  ) {
    return null;
  }
  const dispAr = clamp(stageW / stageH, MIN_ARTBOARD_AR, MAX_ARTBOARD_AR);
  const curAr = curW / curH;
  if (Math.max(dispAr / curAr, curAr / dispAr) <= minAspectRatio) {
    return null;
  }

  const sx = contentRect ? Math.max(0, Math.min(curW - 1, Math.floor(contentRect.sx))) : 0;
  const sy = contentRect ? Math.max(0, Math.min(curH - 1, Math.floor(contentRect.sy))) : 0;
  const maxSw = Math.max(1, curW - sx);
  const maxSh = Math.max(1, curH - sy);
  const srcW = contentRect ? Math.max(1, Math.min(maxSw, Math.ceil(contentRect.sw))) : curW;
  const srcH = contentRect ? Math.max(1, Math.min(maxSh, Math.ceil(contentRect.sh))) : curH;

  let rawW = Math.max(srcW, srcH * dispAr);
  let rawH = Math.max(srcH, srcW / dispAr);
  const rawPixels = rawW * rawH;
  if (rawPixels < ARTBOARD_TARGET_PIXELS) {
    const upScale = Math.sqrt(ARTBOARD_TARGET_PIXELS / rawPixels);
    rawW *= upScale;
    rawH *= upScale;
  }
  const pixels = rawW * rawH;
  const maxBudgetScale = Math.min(
    1,
    pixels > EXPANDED_ARTBOARD_MAX_PIXELS ? Math.sqrt(EXPANDED_ARTBOARD_MAX_PIXELS / pixels) : 1,
    MAX_ARTBOARD_DIM / rawW,
    MAX_ARTBOARD_DIM / rawH
  );
  if (maxBudgetScale < 1) {
    rawW *= maxBudgetScale;
    rawH *= maxBudgetScale;
  }

  const floorTile = (v: number) =>
    Math.max(MIN_ARTBOARD_DIM, Math.min(MAX_ARTBOARD_DIM, Math.floor(v / 16) * 16));
  const roundTile = (v: number) =>
    Math.max(MIN_ARTBOARD_DIM, Math.min(MAX_ARTBOARD_DIM, Math.round(v / 16) * 16));
  let width = roundTile(rawW);
  let height = roundTile(rawH);
  // Prevent rounding from clipping below srcW/srcH when ceil stays inside budgets
  if (srcW <= MAX_ARTBOARD_DIM && width < srcW && rawW >= srcW - 12) {
    const ceilW = Math.min(MAX_ARTBOARD_DIM, Math.ceil(srcW / 16) * 16);
    if (ceilW * height <= EXPANDED_ARTBOARD_MAX_PIXELS) width = ceilW;
  }
  if (srcH <= MAX_ARTBOARD_DIM && height < srcH && rawH >= srcH - 12) {
    const ceilH = Math.min(MAX_ARTBOARD_DIM, Math.ceil(srcH / 16) * 16);
    if (width * ceilH <= EXPANDED_ARTBOARD_MAX_PIXELS) height = ceilH;
  }
  if (width * height > EXPANDED_ARTBOARD_MAX_PIXELS) {
    width = floorTile(rawW);
    height = floorTile(rawH);
  }
  const clamped = clampTilePairToPixelBudget(width, height);
  width = clamped.width;
  height = clamped.height;

  if (width === curW && height === curH && sx === 0 && sy === 0 && srcW === curW && srcH === curH) {
    return null;
  }

  const effectiveMaxScale = clamp(Number.isFinite(maxScale) ? maxScale : 1, 1, 2.5);
  const scale = Math.min(effectiveMaxScale, width / srcW, height / srcH);
  const drawW = Math.round(srcW * scale);
  const drawH = Math.round(srcH * scale);
  return {
    sx,
    sy,
    sw: srcW,
    sh: srcH,
    width,
    height,
    dx: Math.round((width - drawW) / 2),
    dy: Math.round((height - drawH) / 2),
    drawW,
    drawH,
    scale,
  };
}

/**
 * Computes sharp DPR-aware display canvas backing dimensions capped to `DISPLAY_MAX_PIXELS`.
 */
export function computeDisplayBackingSize(
  cssWidth: number,
  cssHeight: number,
  dpr = 1
): { width: number; height: number } {
  const safeCssW = Math.max(1, cssWidth);
  const safeCssH = Math.max(1, cssHeight);
  const effDpr = clamp(Number.isFinite(dpr) ? dpr : 1, 1, 2);
  let width = safeCssW * effDpr;
  let height = safeCssH * effDpr;
  const pixels = width * height;
  if (pixels > DISPLAY_MAX_PIXELS) {
    const downScale = Math.sqrt(DISPLAY_MAX_PIXELS / pixels);
    width *= downScale;
    height *= downScale;
  }
  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
  };
}

/**
 * Computes camera scale, sheet placement, and naturally bounded pan offsets so the artboard
 * fits cleanly when zoom=1 and pans smoothly edge-to-edge when zoomed in without losing the page.
 */
export function computeSheetCameraTransform(
  displayWidth: number,
  displayHeight: number,
  logicalWidth: number,
  logicalHeight: number,
  zoom = 1,
  panX = 0,
  panY = 0
): SheetCameraTransform {
  const safeDispW = Math.max(1, displayWidth);
  const safeDispH = Math.max(1, displayHeight);
  const safeLogW = Math.max(1, logicalWidth);
  const safeLogH = Math.max(1, logicalHeight);
  const safeZoom = clamp(Number.isFinite(zoom) ? zoom : 1, 1, 4);
  const unpaddedScale = Math.min(safeDispW / safeLogW, safeDispH / safeLogH);
  const gapX = (safeDispW - safeLogW * unpaddedScale) * 0.5;
  const gapY = (safeDispH - safeLogH * unpaddedScale) * 0.5;
  const minEdgeThreshold = Math.max(8, Math.min(safeDispW, safeDispH) * 0.024);
  // Blend letterbox mat padding continuously across 1.00..1.06 so initial pinch zoom has zero jump
  const padWeight = Math.max(gapX, gapY) > minEdgeThreshold ? clamp((1.06 - safeZoom) / 0.06, 0, 1) : 0;
  let pad = 0;
  let fitScale = unpaddedScale;
  if (padWeight > 0 && safeDispW > 80 && safeDispH > 80) {
    pad = Math.max(8, Math.min(16, Math.round(Math.min(safeDispW, safeDispH) * 0.018))) * padWeight;
    const availW = Math.max(1, safeDispW - pad * 2);
    const availH = Math.max(1, safeDispH - pad * 2);
    fitScale = Math.min(availW / safeLogW, availH / safeLogH);
  }
  const scale = fitScale * safeZoom;
  const sheetWidth = safeLogW * scale;
  const sheetHeight = safeLogH * scale;

  // Logical pan bounds: keep paper anchored inside viewport (centered if sheet <= viewport axis)
  const maxPanX = safeZoom <= 1.001 ? 0 : Math.max(0, (sheetWidth - safeDispW) / (2 * scale));
  const maxPanY = safeZoom <= 1.001 ? 0 : Math.max(0, (sheetHeight - safeDispH) / (2 * scale));
  const clampedPanX = safeZoom <= 1.001 ? 0 : clamp(panX, -maxPanX, maxPanX);
  const clampedPanY = safeZoom <= 1.001 ? 0 : clamp(panY, -maxPanY, maxPanY);

  const sheetLeft = (safeDispW - sheetWidth) * 0.5 + clampedPanX * scale;
  const sheetTop = (safeDispH - sheetHeight) * 0.5 + clampedPanY * scale;

  return {
    fitScale,
    scale,
    sheetLeft,
    sheetTop,
    sheetWidth,
    sheetHeight,
    panX: clampedPanX,
    panY: clampedPanY,
  };
}

/**
 * Closed-form pinch-zoom & pan solver that keeps logical `(anchorLogicalX, anchorLogicalY)`
 * pinned exactly under display coordinates `(targetDispX, targetDispY)` across zoom updates
 * with zero cumulative rounding drift.
 */
export function solveAnchoredPinchPan(params: {
  displayWidth: number;
  displayHeight: number;
  logicalWidth: number;
  logicalHeight: number;
  nextZoom: number;
  anchorLogicalX: number;
  anchorLogicalY: number;
  targetDispX: number;
  targetDispY: number;
}): { panX: number; panY: number } {
  const baseCam = computeSheetCameraTransform(
    params.displayWidth,
    params.displayHeight,
    params.logicalWidth,
    params.logicalHeight,
    params.nextZoom,
    0,
    0
  );
  const s = Math.max(0.0001, baseCam.scale);
  return {
    panX: (params.targetDispX - baseCam.sheetLeft) / s - params.anchorLogicalX,
    panY: (params.targetDispY - baseCam.sheetTop) / s - params.anchorLogicalY,
  };
}

/**
 * Computes the edge-to-edge cover zoom factor for a sheet inside the stage viewport
 * (e.g. expanding a 4:3 coloring page across a vertical portrait phone stage, or 2x when already matched),
 * reserving `railSlotPx` on the pan-rail axis so entering Cover-Fill never triggers orthogonal overflow.
 */
export function computeCoverFillZoom(
  displayWidth: number,
  displayHeight: number,
  logicalWidth: number,
  logicalHeight: number,
  railSlotPx = 0
): number {
  const safeGridW = Math.max(1, displayWidth);
  const safeGridH = Math.max(1, displayHeight);
  const safeLogW = Math.max(1, logicalWidth);
  const safeLogH = Math.max(1, logicalHeight);
  const slot = Math.max(0, railSlotPx);
  const logAr = safeLogW / safeLogH;
  const dispAr = safeGridW / safeGridH;
  let effW = safeGridW;
  let effH = safeGridH;
  if (slot > 0 && Math.abs(logAr - dispAr) > 0.02) {
    if (logAr > dispAr) {
      effH = Math.max(1, safeGridH - slot);
    } else {
      effW = Math.max(1, safeGridW - slot);
    }
  }
  const fitScale = Math.min(effW / safeLogW, effH / safeLogH);
  const coverScale = Math.max(effW / safeLogW, effH / safeLogH);
  const ratio = coverScale / Math.max(0.0001, fitScale);
  return ratio > 1.08 ? clamp(ratio, 1.08, 3.2) : 2;
}

export interface PanRailLayoutInput {
  gridWidth: number;
  gridHeight: number;
  logicalWidth: number;
  logicalHeight: number;
  zoom: number;
  panX: number;
  panY: number;
  railSlotPx: number;
  prevShowH: boolean;
  prevShowV: boolean;
}

export interface PanRailLayoutResult {
  showH: boolean;
  showV: boolean;
  maxPanX: number;
  maxPanY: number;
  thumbRatioX: number;
  thumbRatioY: number;
  normX: number;
  normY: number;
}

const ENTER_OVERFLOW_CSS_PX = 10;
const EXIT_OVERFLOW_CSS_PX = 4;

/**
 * Fixed-point layout solver for outside-canvas pan rails against invariant outer grid bounds.
 * Prevents mutual-shrink oscillation (`v-rail` appearing/disappearing during horizontal scrub)
 * by solving fixed points with CSS-pixel hysteresis.
 */
export function resolvePanRailLayout(input: PanRailLayoutInput): PanRailLayoutResult {
  const gridW = Math.max(1, input.gridWidth);
  const gridH = Math.max(1, input.gridHeight);
  const slot = Math.max(0, input.railSlotPx);
  const zoom = Number.isFinite(input.zoom) ? input.zoom : 1;

  if (zoom <= 1.001) {
    return {
      showH: false,
      showV: false,
      maxPanX: 0,
      maxPanY: 0,
      thumbRatioX: 1,
      thumbRatioY: 1,
      normX: 0.5,
      normY: 0.5,
    };
  }

  const threshH = input.prevShowH ? EXIT_OVERFLOW_CSS_PX : ENTER_OVERFLOW_CSS_PX;
  const threshV = input.prevShowV ? EXIT_OVERFLOW_CSS_PX : ENTER_OVERFLOW_CSS_PX;

  const overflowAt = (w: number, h: number) => {
    const cam = computeSheetCameraTransform(
      w,
      h,
      input.logicalWidth,
      input.logicalHeight,
      zoom,
      input.panX,
      input.panY
    );
    return { cam, ovX: cam.sheetWidth - w, ovY: cam.sheetHeight - h };
  };

  const wBoth = Math.max(1, gridW - slot);
  const hBoth = Math.max(1, gridH - slot);
  const both = overflowAt(wBoth, hBoth);
  const bothValid = both.ovX > threshH && both.ovY > threshV;

  let showH = false;
  let showV = false;
  if (bothValid) {
    showH = true;
    showV = true;
  } else {
    const hOnly = overflowAt(gridW, hBoth);
    const vOnly = overflowAt(wBoth, gridH);
    const hValid = hOnly.ovX > threshH;
    const vValid = vOnly.ovY > threshV;
    if (hValid && !vValid) {
      showH = true;
    } else if (vValid && !hValid) {
      showV = true;
    } else if (hValid && vValid) {
      if (input.prevShowH && !input.prevShowV && Math.abs(hOnly.ovX - vOnly.ovY) <= 4) {
        showH = true;
      } else if (input.prevShowV && !input.prevShowH && Math.abs(hOnly.ovX - vOnly.ovY) <= 4) {
        showV = true;
      } else if (hOnly.ovX >= vOnly.ovY) {
        showH = true;
      } else {
        showV = true;
      }
    } else {
      // Fall back cleanly if neither single-rail shrunk candidate crossed threshold while base grid overflowed
      const base = overflowAt(gridW, gridH);
      if (base.ovX > threshH && base.ovX >= base.ovY) {
        showH = true;
      } else if (base.ovY > threshV) {
        showV = true;
      }
    }
  }

  const matW = showV ? wBoth : gridW;
  const matH = showH ? hBoth : gridH;
  const axes = computePanOverflowAxes(
    matW,
    matH,
    input.logicalWidth,
    input.logicalHeight,
    zoom,
    input.panX,
    input.panY
  );
  return {
    showH,
    showV,
    maxPanX: showH ? axes.maxPanX : 0,
    maxPanY: showV ? axes.maxPanY : 0,
    thumbRatioX: axes.thumbRatioX,
    thumbRatioY: axes.thumbRatioY,
    normX: showH ? axes.normX : 0.5,
    normY: showV ? axes.normY : 0.5,
  };
}

export interface PanOverflowAxes {
  canPanX: boolean;
  canPanY: boolean;
  maxPanX: number;
  maxPanY: number;
  thumbRatioX: number;
  thumbRatioY: number;
  normX: number;
  normY: number;
}

export function computePanOverflowAxes(
  displayWidth: number,
  displayHeight: number,
  logicalWidth: number,
  logicalHeight: number,
  zoom: number,
  panX: number,
  panY: number
): PanOverflowAxes {
  const safeDispW = Math.max(1, displayWidth);
  const safeDispH = Math.max(1, displayHeight);
  const cam = computeSheetCameraTransform(
    safeDispW,
    safeDispH,
    logicalWidth,
    logicalHeight,
    zoom,
    panX,
    panY
  );
  const maxPanX = cam.scale > 0 ? Math.max(0, (cam.sheetWidth - safeDispW) / (2 * cam.scale)) : 0;
  const maxPanY = cam.scale > 0 ? Math.max(0, (cam.sheetHeight - safeDispH) / (2 * cam.scale)) : 0;
  const canPanX = zoom > 1.001 && maxPanX > 4;
  const canPanY = zoom > 1.001 && maxPanY > 4;
  return {
    canPanX,
    canPanY,
    maxPanX,
    maxPanY,
    thumbRatioX: clamp(safeDispW / Math.max(1, cam.sheetWidth), 0.14, 1),
    thumbRatioY: clamp(safeDispH / Math.max(1, cam.sheetHeight), 0.14, 1),
    normX: canPanX ? clamp((maxPanX - cam.panX) / (2 * maxPanX), 0, 1) : 0.5,
    normY: canPanY ? clamp((maxPanY - cam.panY) / (2 * maxPanY), 0, 1) : 0.5,
  };
}

export function panFromRailNorm(maxPan: number, norm: number): number {
  if (maxPan <= 0) return 0;
  return clamp((0.5 - clamp(norm, 0, 1)) * 2 * maxPan, -maxPan, maxPan);
}

export function logicalToDisplayPoint(
  cam: SheetCameraTransform,
  lx: number,
  ly: number
): { x: number; y: number } {
  return {
    x: cam.sheetLeft + lx * cam.scale,
    y: cam.sheetTop + ly * cam.scale,
  };
}

export function displayToLogicalPoint(
  cam: SheetCameraTransform,
  dx: number,
  dy: number
): { x: number; y: number } {
  return {
    x: (dx - cam.sheetLeft) / cam.scale,
    y: (dy - cam.sheetTop) / cam.scale,
  };
}
