import { createSvgUse } from './dom-svg-helpers';

interface ButtonSpec {
  id?: string;
  className: string;
  ariaLabel: string;
  ariaPressed?: 'true' | 'false';
  dataset?: Record<string, string>;
  iconHref?: string;
  iconViewBox?: string;
  label?: string;
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string>,
  text?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  }
  if (text !== undefined) el.textContent = text;
  return el;
}

function makeBtn(spec: ButtonSpec): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  if (spec.id) btn.id = spec.id;
  btn.className = spec.className;
  btn.dataset.touchRole = 'primary';
  if (spec.dataset) {
    for (const [k, v] of Object.entries(spec.dataset)) btn.dataset[k] = v;
  }
  btn.setAttribute('aria-label', spec.ariaLabel);
  if (spec.ariaPressed) btn.setAttribute('aria-pressed', spec.ariaPressed);
  if (spec.iconHref) {
    btn.appendChild(createSvgUse(spec.iconHref, 'btn-svg', spec.iconViewBox ?? '0 0 24 24'));
  }
  if (spec.label) {
    btn.appendChild(makeEl('span', { class: 'cta-label' }, spec.label));
  }
  return btn;
}

function makeZeroCanvas(id: string, ariaLabel: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.id = id;
  canvas.width = 0;
  canvas.height = 0;
  canvas.setAttribute('aria-label', ariaLabel);
  return canvas;
}

/**
 * Hydrates `#fold-studio-dialog` DOM interior on demand (CSP-safe, zero inline styles).
 * Guarded so pre-mocked unit tests continue unchanged.
 */
export function ensureFoldStudioDialogShell(): void {
  if (typeof document === 'undefined') return;
  const dlg = document.getElementById('fold-studio-dialog');
  if (!dlg || document.getElementById('fold-preview-canvas') || (dlg.childNodes?.length ?? 0) > 0) return;

  const card = makeEl('div', { class: 'dialog-card fold-studio-card' });

  const header = makeEl('div', { class: 'picker-header' });
  header.appendChild(makeEl('span', { class: 'tray-title' }, 'Paper Cutout'));
  const right = makeEl('div', { class: 'top-group-right' });
  right.append(
    makeBtn({
      id: 'btn-fold-undo',
      className: 'clay-btn',
      ariaLabel: 'Undo Last Cut',
      iconHref: '#icon-undo',
      label: 'Undo',
    }),
    makeBtn({
      id: 'btn-close-fold-studio',
      className: 'clay-btn modal-close-btn',
      ariaLabel: 'Close Paper Cutout',
      iconHref: '#icon-close',
    })
  );
  header.appendChild(right);

  const body = makeEl('div', { class: 'fold-studio-body explicit-scroll', 'data-allow-scroll': 'y' });
  const previewsRow = makeEl('div', { class: 'fold-previews-row' });

  const previewCol = makeEl('div', { class: 'fold-canvas-mat fold-preview-col' });
  previewCol.append(
    makeEl('span', { id: 'fold-wedge-badge', class: 'fold-step-badge' }, 'Tap paper to punch!'),
    makeZeroCanvas('fold-preview-canvas', 'Folded Paper Sheet')
  );

  const liveCol = makeEl('div', {
    id: 'fold-live-col',
    class: 'fold-canvas-mat fold-live-col',
    'aria-expanded': 'false',
  });
  liveCol.append(
    makeEl('span', { class: 'fold-step-badge' }, 'Your Cutout'),
    makeZeroCanvas('fold-live-unfolded-canvas', 'Live Unfolded Cutout Preview')
  );
  previewsRow.append(previewCol, liveCol);

  const controlsCol = makeEl('div', { class: 'fold-controls-col' });
  controlsCol.appendChild(
    makeEl('div', {
      id: 'fold-mode-tabs',
      class: 'coloring-theme-tabs',
      role: 'tablist',
      'aria-label': 'Paper Fold Styles',
    })
  );

  const toolModeBar = makeEl('div', {
    id: 'fold-tool-mode-bar',
    class: 'fold-tool-mode-bar create-only-tool',
  });
  const cutToolGroup = makeEl('div', {
    class: 'fold-segmented-group',
    role: 'group',
    'aria-label': 'Cut Tool',
  });
  cutToolGroup.append(
    makeBtn({
      id: 'btn-fold-punch-mode',
      className: 'clay-btn active',
      ariaLabel: 'Shape Punch Tool',
      ariaPressed: 'true',
      iconHref: '#icon-shape-heart',
      label: 'Punch',
    }),
    makeBtn({
      id: 'btn-fold-scissors',
      className: 'clay-btn',
      ariaLabel: 'Safety Scissors',
      ariaPressed: 'false',
      iconHref: '#icon-scissors',
      label: 'Snip',
    })
  );
  const punchSizeGroup = makeEl('div', {
    id: 'fold-punch-size-group',
    class: 'fold-segmented-group',
    role: 'group',
    'aria-label': 'Punch Hole Size',
  });
  punchSizeGroup.append(
    makeBtn({
      className: 'clay-btn fold-punch-size-btn',
      ariaLabel: 'Small Punch',
      ariaPressed: 'false',
      dataset: { foldSize: 'small' },
      label: 'S',
    }),
    makeBtn({
      className: 'clay-btn fold-punch-size-btn active',
      ariaLabel: 'Large Punch',
      ariaPressed: 'true',
      dataset: { foldSize: 'large' },
      label: 'L',
    })
  );
  toolModeBar.append(cutToolGroup, punchSizeGroup);

  const toolsStrip = makeEl('div', { class: 'fold-tools-strip' });
  toolsStrip.appendChild(
    makeEl('div', {
      id: 'fold-punch-row',
      class: 'fold-punch-row',
      role: 'group',
      'aria-label': 'Shape Punches',
    })
  );

  const paperBar = makeEl('div', { class: 'fold-paper-bar' });
  paperBar.appendChild(
    makeEl('div', {
      id: 'fold-paper-row',
      class: 'fold-paper-row',
      role: 'group',
      'aria-label': 'Paper Colors',
    })
  );
  const finishRow = makeEl('div', {
    id: 'fold-finish-row',
    class: 'fold-finish-row studio-only-tool',
    role: 'group',
    'aria-label': 'Paper Finish',
  });
  finishRow.append(
    makeBtn({
      className: 'clay-btn fold-finish-btn active',
      ariaLabel: 'Solid Craft Paper',
      ariaPressed: 'true',
      dataset: { foldFinish: 'solid' },
      iconHref: '#icon-paper-ivory',
      label: 'Paper',
    }),
    makeBtn({
      className: 'clay-btn fold-finish-btn',
      ariaLabel: 'Glitter Craft Paper',
      ariaPressed: 'false',
      dataset: { foldFinish: 'glitter' },
      iconHref: '#icon-sticker-sparkle',
      label: 'Glitter',
    }),
    makeBtn({
      className: 'clay-btn fold-finish-btn',
      ariaLabel: 'Metallic Foil Paper',
      ariaPressed: 'false',
      dataset: { foldFinish: 'foil' },
      iconHref: '#icon-sticker-holo',
      label: 'Foil',
    })
  );
  paperBar.appendChild(finishRow);
  controlsCol.append(toolModeBar, toolsStrip, paperBar);
  body.append(previewsRow, controlsCol);

  const bottomActions = makeEl('div', { class: 'fold-bottom-actions' });
  bottomActions.append(
    makeEl('p', {
      id: 'fold-status-hint',
      class: 'fold-status-hint',
      role: 'status',
      'aria-live': 'polite',
    }),
    makeBtn({
      id: 'btn-fold-commit',
      className: 'clay-btn confirm-yes',
      ariaLabel: 'Unfold and Add Cutout to Page',
      iconHref: '#icon-unfold',
      label: 'Unfold & Add!',
    })
  );

  card.append(header, body, bottomActions);
  dlg.appendChild(card);
}

/**
 * Hydrates `#pattern-studio-dialog` DOM interior on demand (CSP-safe, zero inline styles).
 * Guarded so pre-mocked unit tests continue unchanged.
 */
export function ensurePatternStudioDialogShell(): void {
  if (typeof document === 'undefined') return;
  const dlg = document.getElementById('pattern-studio-dialog');
  if (!dlg || document.getElementById('pattern-draw-canvas') || (dlg.childNodes?.length ?? 0) > 0) return;

  const card = makeEl('div', { class: 'dialog-card pattern-studio-card' });

  const header = makeEl('div', { class: 'picker-header' });
  header.appendChild(makeEl('span', { class: 'tray-title' }, 'New Pattern'));
  const right = makeEl('div', { class: 'top-group-right' });
  right.append(
    makeBtn({
      id: 'btn-pattern-undo',
      className: 'clay-btn',
      ariaLabel: 'Undo Stroke',
      iconHref: '#icon-undo',
      iconViewBox: '0 0 48 48',
      label: 'Undo',
    }),
    makeBtn({
      id: 'btn-pattern-clear',
      className: 'clay-btn danger-chip',
      ariaLabel: 'Clear Pattern Tile',
      iconHref: '#icon-clear-sheet',
      iconViewBox: '0 0 48 48',
      label: 'Clear',
    }),
    makeBtn({
      id: 'btn-close-pattern-studio',
      className: 'clay-btn modal-close-btn',
      ariaLabel: 'Close Pattern Maker',
      iconHref: '#icon-close',
    })
  );
  header.appendChild(right);

  const body = makeEl('div', { class: 'pattern-studio-body explicit-scroll', 'data-allow-scroll': 'y' });
  const canvasesRow = makeEl('div', { class: 'pattern-canvases-row' });
  canvasesRow.append(
    makeZeroCanvas('pattern-draw-canvas', 'Pattern Tile Canvas'),
    makeZeroCanvas('pattern-tiled-preview', 'Tiled Pattern Preview')
  );
  body.append(
    canvasesRow,
    makeEl('div', {
      id: 'pattern-tiling-row',
      class: 'fold-punch-row',
      role: 'group',
      'aria-label': 'Pattern Repeat Style',
    }),
    makeEl('div', {
      id: 'pattern-bg-row',
      class: 'pattern-bg-row',
      role: 'group',
      'aria-label': 'Tile Background Color',
    }),
    makeEl('div', {
      id: 'pattern-color-row',
      class: 'fold-paper-row',
      role: 'group',
      'aria-label': 'Pattern Colors',
    })
  );

  const bottomActions = makeEl('div', { class: 'fold-bottom-actions' });
  bottomActions.appendChild(
    makeBtn({
      id: 'btn-pattern-commit',
      className: 'clay-btn confirm-yes',
      ariaLabel: 'Use Pattern Fill',
      iconHref: '#icon-check',
      label: 'Use Pattern!',
    })
  );

  card.append(header, body, bottomActions);
  dlg.appendChild(card);
}

/**
 * Hydrates `#install-help-dialog` DOM interior on demand (CSP-safe, zero inline styles).
 * Guarded so pre-mocked unit tests continue unchanged.
 */
export function ensureInstallHelpDialogShell(): void {
  if (typeof document === 'undefined') return;
  const dlg = document.getElementById('install-help-dialog');
  if (
    !dlg ||
    document.getElementById('btn-close-install-help') ||
    document.getElementById('install-help-steps') ||
    (dlg.childNodes?.length ?? 0) > 0
  ) {
    return;
  }

  const card = makeEl('div', { class: 'dialog-card install-help-card', 'data-allow-scroll': 'y' });
  const header = makeEl('div', { class: 'picker-header' });
  const headingWrap = makeEl('div', { class: 'parent-gate-heading-wrap' });
  headingWrap.append(
    makeEl('h2', { class: 'parent-gate-title' }, 'Add PaperBeam to Home Screen'),
    makeEl('p', { class: 'parent-gate-subtitle' }, 'Runs full-screen offline with on-device saves.')
  );
  header.append(
    headingWrap,
    makeBtn({
      id: 'btn-close-install-help',
      className: 'clay-btn modal-close-btn',
      ariaLabel: 'Close Install Guide',
      iconHref: '#icon-close',
    })
  );

  const steps = makeEl('ol', { id: 'install-help-steps', class: 'install-help-steps' });

  const step1 = makeEl('li', { class: 'install-help-step' });
  const copy1 = makeEl('div', { class: 'install-step-copy' });
  const span1 = document.createElement('span');
  span1.append(
    'Look for the square with an up arrow (',
    createSvgUse('#icon-ios-share', 'inline-share-svg', '0 0 24 24'),
    ") in Safari's toolbar."
  );
  copy1.append(makeEl('strong', undefined, 'Tap the Share button'), span1);
  step1.append(makeEl('span', { class: 'install-step-badge', 'aria-hidden': 'true' }, '1'), copy1);

  const step2 = makeEl('li', { class: 'install-help-step' });
  const copy2 = makeEl('div', { class: 'install-step-copy' });
  const span2 = document.createElement('span');
  span2.append('Scroll down in the share sheet and tap ', makeEl('em', undefined, 'Add to Home Screen'), '.');
  copy2.append(makeEl('strong', undefined, 'Choose \u201CAdd to Home Screen\u201D'), span2);
  step2.append(makeEl('span', { class: 'install-step-badge', 'aria-hidden': 'true' }, '2'), copy2);

  const step3 = makeEl('li', { class: 'install-help-step' });
  const copy3 = makeEl('div', { class: 'install-step-copy' });
  copy3.append(
    makeEl('strong', undefined, 'Open from your Home Screen'),
    makeEl(
      'span',
      undefined,
      'Launches without browser bars and keeps saved artwork safe beyond 7-day tab cleanup.'
    )
  );
  step3.append(makeEl('span', { class: 'install-step-badge', 'aria-hidden': 'true' }, '3'), copy3);

  steps.append(step1, step2, step3);

  const altNote = makeEl('p', { id: 'install-help-alt-browser', class: 'install-help-alt-note' });
  altNote.hidden = true;
  altNote.append(
    "Using another browser on iPhone or iPad? Copy this page's link and open it in ",
    makeEl('strong', undefined, 'Safari'),
    ' first to install PaperBeam onto your Home Screen.'
  );

  card.append(header, steps, altNote);
  dlg.appendChild(card);
}

/** Hydrates all closed modal dialog shells before modal controllers bind DOM refs. */
export function hydrateStudioDialogShells(): void {
  ensureFoldStudioDialogShell();
  ensurePatternStudioDialogShell();
  ensureInstallHelpDialogShell();
}
