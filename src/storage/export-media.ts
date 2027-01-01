/**
 * Artwork PNG flattening, Web Share / Download export, and clean print helper (`src/storage/export-media.ts`).
 */

/**
 * Flattens a source artboard canvas onto a temporary offscreen canvas backed by `paperColorHex`
 * and encodes a clean `image/png` Blob, tearing down the temporary canvas in `finally`.
 */
export async function flattenCanvasToPngBlob(
  sourceCanvas: HTMLCanvasElement,
  paperColorHex = '#FCF9F2'
): Promise<Blob> {
  const width = sourceCanvas.width;
  const height = sourceCanvas.height;
  if (width <= 0 || height <= 0) {
    throw new Error('Cannot export an empty canvas with zero dimensions');
  }

  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = width;
  tempCanvas.height = height;

  try {
    const ctx = tempCanvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D context unavailable for PNG export');
    }
    ctx.fillStyle = paperColorHex;
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(sourceCanvas, 0, 0);

    return await new Promise<Blob>((resolve, reject) => {
      tempCanvas.toBlob((blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Canvas PNG encoding returned null'));
        }
      }, 'image/png');
    });
  } finally {
    tempCanvas.width = 0;
    tempCanvas.height = 0;
  }
}

/**
 * Exports the active artwork PNG using Web Share Level 2 (`navigator.share({ files })`) when
 * supported by `navigator.canShare`, falling back to a temporary `<a download>` link with immediate URL revocation.
 */
export async function shareOrDownloadArtworkPng(
  sourceCanvas: HTMLCanvasElement,
  filename = 'paperbeam-artwork.png',
  paperColorHex = '#FCF9F2'
): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const blob = await flattenCanvasToPngBlob(sourceCanvas, paperColorHex);

  const isCoarsePointer =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;

  if (
    isCoarsePointer &&
    typeof File !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.canShare === 'function' &&
    typeof navigator.share === 'function'
  ) {
    const file = new File([blob], filename, { type: 'image/png' });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title: 'PaperBeam Artwork',
        });
        return 'shared';
      } catch (err) {
        if (typeof err === 'object' && err !== null && 'name' in err && err.name === 'AbortError') {
          return 'cancelled';
        }
      }
    }
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  }

  return 'downloaded';
}

function buildCleanPrintSheetContainer(
  sourceCanvas: HTMLCanvasElement,
  paperColorHex: string
): HTMLElement | null {
  const width = sourceCanvas.width;
  const height = sourceCanvas.height;
  if (width <= 0 || height <= 0) return null;

  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = width;
  tempCanvas.height = height;
  let dataUrl = '';
  try {
    const ctx = tempCanvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = paperColorHex;
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(sourceCanvas, 0, 0);
    dataUrl = tempCanvas.toDataURL('image/png');
  } finally {
    tempCanvas.width = 0;
    tempCanvas.height = 0;
  }
  if (!dataUrl) return null;

  const container = document.createElement('div');
  container.id = 'paperbeam-print-sheet';
  container.className = 'paperbeam-print-sheet';
  const img = document.createElement('img');
  img.className = 'paperbeam-print-img';
  img.alt = 'PaperBeam Artwork';
  img.src = dataUrl;
  container.appendChild(img);
  return container;
}

let activePrintCleanup: (() => void) | null = null;
let printSessionSeq = 0;

/**
 * Mounts a clean 1x unzoomed light-mat artwork sheet for `@media print` (when `sourceCanvas`
 * is provided), awaits image decode, triggers `window.print()`, and tears down cleanly.
 */
export async function printCurrentArtworkSheet(
  sourceCanvas?: HTMLCanvasElement,
  paperColorHex = '#FCF9F2'
): Promise<void> {
  activePrintCleanup?.();
  const seq = ++printSessionSeq;
  const body = document.body;
  document.getElementById('paperbeam-print-sheet')?.remove();
  const printContainer = sourceCanvas ? buildCleanPrintSheetContainer(sourceCanvas, paperColorHex) : null;
  if (printContainer) {
    body.appendChild(printContainer);
    body.classList.add('has-clean-print-sheet');
  }
  body.classList.add('is-printing-sheet');

  let cleanedUp = false;
  const printMql = typeof window.matchMedia === 'function' ? window.matchMedia('print') : null;
  let fallbackTimer = 0;
  const onMqlChange = (e: MediaQueryListEvent) => {
    if (!e.matches) cleanup();
  };
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (activePrintCleanup === cleanup) activePrintCleanup = null;
    window.clearTimeout(fallbackTimer);
    body.classList.remove('is-printing-sheet', 'has-clean-print-sheet');
    printContainer?.remove();
    window.removeEventListener('afterprint', cleanup);
    printMql?.removeEventListener?.('change', onMqlChange);
  };
  activePrintCleanup = cleanup;

  const printImg = printContainer?.querySelector('img') as HTMLImageElement | null;
  if (
    printImg &&
    typeof printImg.decode === 'function' &&
    (!printImg.complete || printImg.naturalWidth === 0)
  ) {
    let decodeTimer = 0;
    await Promise.race([
      printImg.decode().catch(() => undefined),
      new Promise<void>((resolve) => {
        decodeTimer = window.setTimeout(resolve, 1500);
      }),
    ]);
    window.clearTimeout(decodeTimer);
  }
  if (cleanedUp || seq !== printSessionSeq) return;

  window.addEventListener('afterprint', cleanup, { once: true });
  printMql?.addEventListener?.('change', onMqlChange);
  try {
    window.print();
  } finally {
    fallbackTimer = window.setTimeout(cleanup, 30_000);
  }
}
