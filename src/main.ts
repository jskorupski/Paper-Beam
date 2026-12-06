import { ARTBOARD_LANDSCAPE, ARTBOARD_PORTRAIT } from './core/constants';
import type { BrushToolId, StudioMode, StudioTier } from './core/types';

const CORE_PLAY_SWATCHES = [
  { id: 'vermilion', hex: '#EE3233', label: 'Fire Vermilion' },
  { id: 'tangerine', hex: '#FF7A1A', label: 'Tangerine' },
  { id: 'sunshine', hex: '#FCD116', label: 'Sunshine Yellow' },
  { id: 'mint', hex: '#00A86B', label: 'Mint Green' },
  { id: 'cyan', hex: '#00AEEF', label: 'Sky Cyan' },
  { id: 'cobalt', hex: '#275DAD', label: 'Ocean Cobalt' },
  { id: 'violet', hex: '#7B4BB7', label: 'Grape Violet' },
  { id: 'pink', hex: '#FF69B4', label: 'Bubblegum Pink' },
  { id: 'cocoa', hex: '#7C4728', label: 'Warm Cocoa' },
  { id: 'ink', hex: '#23272F', label: 'Charcoal Ink' },
  { id: 'white', hex: '#FFFFFF', label: 'Paper White' },
] as const;

function syncViewportDimensions(): void {
  const height = window.visualViewport?.height ?? window.innerHeight;
  document.documentElement.style.setProperty('--app-height', `${Math.round(height)}px`);

  const canvas = document.getElementById('studio-canvas');
  if (!(canvas instanceof HTMLCanvasElement)) return;
  const isPortraitPhone = window.innerWidth <= 760 && window.innerHeight > window.innerWidth;
  const target = isPortraitPhone ? ARTBOARD_PORTRAIT : ARTBOARD_LANDSCAPE;
  if (canvas.width !== target.width || canvas.height !== target.height) {
    canvas.width = target.width;
    canvas.height = target.height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#FCF9F2';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  }
}

function bootstrapPaperbeam(): void {
  const shell = document.getElementById('app-shell');
  const rack = document.getElementById('crayon-rack');
  const canvas = document.getElementById('studio-canvas');
  if (!shell || !rack || !(canvas instanceof HTMLCanvasElement)) return;

  let currentTier: StudioTier = 'play';
  let currentMode: StudioMode = 'draw';
  let activeColor: string = CORE_PLAY_SWATCHES[0].hex;
  let activeTool: BrushToolId = 'crayon';

  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#FCF9F2';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  for (const [idx, swatch] of CORE_PLAY_SWATCHES.entries()) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = idx === 0 ? 'swatch-btn active' : 'swatch-btn';
    btn.dataset.touchRole = 'primary';
    btn.dataset.swatchId = swatch.id;
    btn.setAttribute('aria-label', swatch.label);
    btn.setAttribute('aria-pressed', idx === 0 ? 'true' : 'false');
    btn.style.setProperty('background-color', swatch.hex);
    btn.addEventListener('click', () => {
      activeColor = swatch.hex;
      for (const el of rack.querySelectorAll('.swatch-btn')) {
        el.classList.remove('active');
        el.setAttribute('aria-pressed', 'false');
      }
      btn.classList.add('active');
      btn.setAttribute('aria-pressed', 'true');
    });
    rack.appendChild(btn);
  }

  for (const toolEl of document.querySelectorAll<HTMLButtonElement>('.tool-btn')) {
    toolEl.addEventListener('click', () => {
      const toolId = toolEl.dataset.tool as BrushToolId | undefined;
      if (!toolId) return;
      activeTool = toolId;
      for (const el of document.querySelectorAll('.tool-btn')) {
        el.classList.remove('active');
        el.setAttribute('aria-pressed', 'false');
      }
      toolEl.classList.add('active');
      toolEl.setAttribute('aria-pressed', 'true');
    });
  }

  // Minimal M0 live canvas mark validation (replaced by full engine in M1)
  let drawing = false;
  canvas.addEventListener('pointerdown', (e) => {
    drawing = true;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
    if (ctx) {
      ctx.fillStyle = activeTool === 'eraser' ? '#FCF9F2' : activeColor;
      ctx.beginPath();
      ctx.arc(x, y, 14, 0, Math.PI * 2);
      ctx.fill();
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing || !ctx) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
    ctx.fillStyle = activeTool === 'eraser' ? '#FCF9F2' : activeColor;
    ctx.beginPath();
    ctx.arc(x, y, 14, 0, Math.PI * 2);
    ctx.fill();
  });
  const endDraw = () => {
    drawing = false;
  };
  canvas.addEventListener('pointerup', endDraw);
  canvas.addEventListener('pointercancel', endDraw);

  syncViewportDimensions();
  window.addEventListener('resize', syncViewportDimensions);
  window.visualViewport?.addEventListener('resize', syncViewportDimensions);

  window.__STUDIO_DEBUG__ = {
    getTier: () => currentTier,
    setTier: (tier) => {
      currentTier = tier;
      shell.dataset.tier = tier;
    },
    getMode: () => currentMode,
    openMode: (mode) => {
      currentMode = mode;
      shell.dataset.mode = mode;
    },
    setHighContrast: (enabled) => {
      document.body.classList.toggle('high-contrast', enabled);
    },
    setReducedMotion: (enabled) => {
      document.body.classList.toggle('reduced-motion', enabled);
    },
    setColorShapeHelpers: (enabled) => {
      document.body.classList.toggle('color-shape-helpers', enabled);
    },
    setLeftHanded: (enabled) => {
      document.body.classList.toggle('left-handed', enabled);
    },
    setSeed: () => undefined,
    getCanvasPixelHash: () => {
      if (!ctx) return '0';
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let hash = 2166136261;
      for (let i = 0; i < data.length; i += 17) {
        hash ^= data[i];
        hash = Math.imul(hash, 16777619);
      }
      return (hash >>> 0).toString(16);
    },
    readCanvasPixel: (x, y) => {
      if (!ctx) return [0, 0, 0, 0];
      const d = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data;
      return [d[0], d[1], d[2], d[3]];
    },
    getUndoDepth: () => 0,
    getBackingStoreBytes: () => canvas.width * canvas.height * 4,
    openParentGate: () => undefined,
    closeModals: () => undefined,
  };
}

if ('serviceWorker' in navigator && window.location.port !== '8443') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => undefined);
  });
}

bootstrapPaperbeam();
