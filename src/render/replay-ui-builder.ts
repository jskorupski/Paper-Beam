import { bindTactileButtonTap } from '../input/pointer-controller';
import { createReplaySvgIcon } from './replay-seek-ops';

export interface ReplayUiElements {
  canvas: HTMLCanvasElement;
  playPauseBtn: HTMLButtonElement;
  scrubberEl: HTMLInputElement;
  speedBtns: HTMLButtonElement[];
}

function makeReplayBtn(
  shell: HTMLElement,
  className: string,
  label: string,
  onTapFeedback: () => void,
  onTap: () => void,
  id?: string
): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  if (id) btn.id = id;
  btn.className = className;
  btn.dataset.touchRole = 'primary';
  btn.setAttribute('aria-label', label);
  bindTactileButtonTap(btn, shell, () => {
    onTapFeedback();
    onTap();
  });
  return btn;
}

export interface ReplayDialogMount extends ReplayUiElements {
  shell: HTMLElement;
  dialog: HTMLDialogElement;
  card: HTMLElement;
  ctx: CanvasRenderingContext2D;
}

/** Resolves `#replay-dialog` DOM nodes, mounts toolbar/scrubber chrome, and binds Escape cancel. */
export function mountReplayDialogOp<TCallbacks extends { onTapFeedback(): void }>(params: {
  shellOrCallbacks: HTMLElement | TCallbacks;
  maybeCallbacks?: TCallbacks;
  onTogglePlayPause: () => void;
  onSelectSpeed: (speed: 1 | 2 | 4) => void;
  onClose: () => void;
  onScrub: (targetCursor: number) => void;
}): { callbacks: TCallbacks; mount: ReplayDialogMount } {
  const shell =
    params.shellOrCallbacks instanceof HTMLElement
      ? params.shellOrCallbacks
      : (document.getElementById('app-shell') ?? document.body);
  const callbacks =
    params.shellOrCallbacks instanceof HTMLElement ? params.maybeCallbacks : params.shellOrCallbacks;
  if (!callbacks) throw new Error('ReplayPlayer callbacks are required');
  const dialog = document.getElementById('replay-dialog');
  const card = document.getElementById('replay-dialog-card');
  if (!(dialog instanceof HTMLDialogElement) || !card) {
    throw new Error('Missing replay dialog DOM elements');
  }
  const ui = buildReplayDialogUi({
    card,
    shell,
    onTapFeedback: () => callbacks.onTapFeedback(),
    onTogglePlayPause: params.onTogglePlayPause,
    onSelectSpeed: params.onSelectSpeed,
    onClose: params.onClose,
    onScrub: params.onScrub,
  });
  const ctx = ui.canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Failed to acquire 2D context on #replay-canvas');
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    callbacks.onTapFeedback();
    params.onClose();
  });
  return { callbacks, mount: { ...ui, shell, dialog, card, ctx } };
}

/**
 * Builds Movie Replay dialog chrome with a lazy `0x0` `#replay-canvas` until `open()`.
 */
export function buildReplayDialogUi(params: {
  card: HTMLElement;
  shell: HTMLElement;
  onTapFeedback: () => void;
  onTogglePlayPause: () => void;
  onSelectSpeed: (speed: 1 | 2 | 4) => void;
  onClose: () => void;
  onScrub: (targetCursor: number) => void;
}): ReplayUiElements {
  const { card, shell, onTapFeedback } = params;
  card.innerHTML = '';

  const header = document.createElement('div');
  header.className = 'picker-header replay-header';

  const leftControls = document.createElement('div');
  leftControls.className = 'top-group-left replay-controls';

  const playPauseBtn = makeReplayBtn(
    shell,
    'clay-btn replay-playpause-btn',
    'Play Movie Replay',
    onTapFeedback,
    params.onTogglePlayPause,
    'btn-replay-playpause'
  );
  playPauseBtn.setAttribute('aria-pressed', 'false');
  playPauseBtn.appendChild(createReplaySvgIcon('#icon-play'));
  leftControls.appendChild(playPauseBtn);

  const speedGroup = document.createElement('div');
  speedGroup.className = 'replay-speed-group';
  speedGroup.setAttribute('role', 'group');
  speedGroup.setAttribute('aria-label', 'Replay Speed');

  const speedBtns: HTMLButtonElement[] = [];
  for (const sp of [1, 2, 4] as const) {
    const btn = makeReplayBtn(
      shell,
      sp === 1 ? 'clay-btn replay-speed-btn active' : 'clay-btn replay-speed-btn',
      `${sp}x Speed`,
      onTapFeedback,
      () => params.onSelectSpeed(sp)
    );
    btn.dataset.replaySpeed = String(sp);
    btn.setAttribute('aria-pressed', sp === 1 ? 'true' : 'false');
    btn.textContent = `${sp}×`;
    speedGroup.appendChild(btn);
    speedBtns.push(btn);
  }
  leftControls.appendChild(speedGroup);
  header.appendChild(leftControls);

  const closeBtn = makeReplayBtn(
    shell,
    'clay-btn modal-close-btn',
    'Close Movie Replay',
    onTapFeedback,
    params.onClose,
    'btn-close-replay'
  );
  closeBtn.appendChild(createReplaySvgIcon('#icon-close'));
  header.appendChild(closeBtn);
  card.appendChild(header);

  const stage = document.createElement('div');
  stage.className = 'replay-canvas-stage';
  const canvas = Object.assign(document.createElement('canvas'), {
    id: 'replay-canvas',
    className: 'replay-canvas',
    width: 0,
    height: 0,
  });
  canvas.setAttribute('aria-label', 'Artwork Movie Canvas');
  stage.appendChild(canvas);
  card.appendChild(stage);

  const scrubberRow = document.createElement('div');
  scrubberRow.className = 'replay-scrubber-row';
  const scrubberEl = Object.assign(document.createElement('input'), {
    id: 'replay-scrubber',
    className: 'replay-scrubber',
    type: 'range',
    min: '0',
    max: '0',
    value: '0',
    step: '1',
  });
  scrubberEl.setAttribute('aria-label', 'Movie Timeline');
  scrubberEl.addEventListener('input', () => {
    const target = Number(scrubberEl.value);
    if (Number.isFinite(target)) params.onScrub(target);
  });
  scrubberRow.appendChild(scrubberEl);
  card.appendChild(scrubberRow);

  return { canvas, playPauseBtn, scrubberEl, speedBtns };
}
