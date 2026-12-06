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
): Promise<'shared' | 'downloaded'> {
  const blob = await flattenCanvasToPngBlob(sourceCanvas, paperColorHex);

  if (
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
          title: 'Paperbeam Artwork',
        });
        return 'shared';
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return 'shared';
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
    URL.revokeObjectURL(objectUrl);
  }

  return 'downloaded';
}

/**
 * Marks the document body for `@media print` sheet formatting and triggers `window.print()`.
 */
export function printCurrentArtworkSheet(): void {
  const body = document.body;
  body.classList.add('is-printing-sheet');

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    body.classList.remove('is-printing-sheet');
    window.removeEventListener('afterprint', cleanup);
  };

  window.addEventListener('afterprint', cleanup, { once: true });
  try {
    window.print();
  } finally {
    window.setTimeout(cleanup, 1500);
  }
}
