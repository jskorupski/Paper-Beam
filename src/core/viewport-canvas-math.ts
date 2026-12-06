import { ARTBOARD_LANDSCAPE } from './constants';

/** Fixed ~1.92 MP logical artboard budget across all screen aspect ratios (`CANVAS-MEM-01`). */
export const ARTBOARD_TARGET_PIXELS = 1_920_000;
/** Cap display canvas backing store to ~2.2 MP (<= 17.6 MB incl. 2x WebKit double-buffering). */
export const DISPLAY_MAX_PIXELS = 2_200_000;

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
  const ar = clamp(stageWidth / stageHeight, 0.42, 2.75);
  const roundTile = (v: number) => Math.max(640, Math.min(2304, Math.round(v / 16) * 16));
  const width = roundTile(Math.sqrt(ARTBOARD_TARGET_PIXELS * ar));
  const height = roundTile(Math.sqrt(ARTBOARD_TARGET_PIXELS / ar));
  return { width, height };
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
  const fitScale = Math.min(safeDispW / safeLogW, safeDispH / safeLogH);
  const safeZoom = clamp(Number.isFinite(zoom) ? zoom : 1, 1, 4);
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
 * Computes the edge-to-edge cover zoom factor for a sheet inside the stage viewport
 * (e.g. expanding a 4:3 coloring page across a vertical portrait phone stage, or 2x when already matched).
 */
export function computeCoverFillZoom(
  displayWidth: number,
  displayHeight: number,
  logicalWidth: number,
  logicalHeight: number
): number {
  const fitScale = Math.min(
    Math.max(1, displayWidth) / Math.max(1, logicalWidth),
    Math.max(1, displayHeight) / Math.max(1, logicalHeight)
  );
  const coverScale = Math.max(
    Math.max(1, displayWidth) / Math.max(1, logicalWidth),
    Math.max(1, displayHeight) / Math.max(1, logicalHeight)
  );
  const ratio = coverScale / Math.max(0.0001, fitScale);
  return ratio > 1.15 ? clamp(ratio, 1.35, 1.85) : 2;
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
