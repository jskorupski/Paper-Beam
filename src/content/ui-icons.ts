/**
 * Self-hosted SVG `<symbol>` sprite mounted once into `#ui-icon-defs` at boot (`COPPA-ZERO-NET-01`).
 */
const UI_ICON_SYMBOLS = `<defs>
  <symbol id="icon-gallery" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="4" width="14" height="14" rx="3" fill="currentColor" fill-opacity="0.18"/>
    <path d="M7 20h11a3 3 0 0 0 3-3V7"/>
    <circle cx="8" cy="9" r="1.5" fill="currentColor" stroke="none"/>
    <path d="m5 15 3.5-3.5 3 2.5 2-2 2.5 3"/>
  </symbol>
  <symbol id="icon-undo" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
    <path d="M9 14 4 9l5-5"/>
    <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>
  </symbol>
  <symbol id="icon-redo" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
    <path d="m15 14 5-5-5-5"/>
    <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>
  </symbol>
  <symbol id="icon-sound-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M11 5 6 9H3v6h3l5 4Z" fill="currentColor" fill-opacity="0.22"/>
    <path d="M15.5 8.5a5 5 0 0 1 0 7"/>
    <path d="M18.5 6a8.5 8.5 0 0 1 0 12"/>
  </symbol>
  <symbol id="icon-sound-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M11 5 6 9H3v6h3l5 4Z" fill="currentColor" fill-opacity="0.15"/>
    <path d="m16 9 5 6"/><path d="m21 9-5 6"/>
  </symbol>
  <symbol id="icon-parent-lock" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="5" y="11" width="14" height="9" rx="3" fill="currentColor" fill-opacity="0.16"/>
    <path d="M8 11V8a4 4 0 0 1 8 0v3"/>
    <circle cx="12" cy="15.5" r="1.2" fill="currentColor" stroke="none"/>
  </symbol>
  <symbol id="icon-tool-crayon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m15 4 5 5-9.5 9.5L4 20l1.5-6.5Z" fill="currentColor" fill-opacity="0.2"/>
    <path d="m13 6 5 5"/><path d="m7 12 5 5"/>
  </symbol>
  <symbol id="icon-tool-marker" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m16 3 5 5-10 10-5-5Z" fill="currentColor" fill-opacity="0.22"/>
    <path d="m6 13-2.5 5.5 5.5-2.5"/>
  </symbol>
  <symbol id="icon-tool-brush" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M18.5 3.5a2.1 2.1 0 0 1 3 3L12 16l-4 1 1-4Z" fill="currentColor" fill-opacity="0.22"/>
    <path d="M8 17c-2.2 0-3.5 1.3-4 3.5 2.5.4 4.8-.3 5.5-2.2"/>
  </symbol>
  <symbol id="icon-tool-sparkle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 3 14.3 9.7 21 12l-6.7 2.3L12 21l-2.3-6.7L3 12l6.7-2.3Z" fill="currentColor" fill-opacity="0.26"/>
    <circle cx="18.5" cy="5.5" r="1.4" fill="currentColor" stroke="none"/>
  </symbol>
  <symbol id="icon-tool-bucket" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m12 4 7 7-7.5 7.5a2.1 2.1 0 0 1-3 0L4 14a2.1 2.1 0 0 1 0-3Z" fill="currentColor" fill-opacity="0.22"/>
    <path d="M20 15.5c0 1.4-1 2.5-2 2.5s-2-1.1-2-2.5c0-1 2-3.5 2-3.5s2 2.5 2 3.5Z" fill="currentColor"/>
  </symbol>
  <symbol id="icon-tool-eraser" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m7 20 11-11a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0L3 12a2.4 2.4 0 0 0 0 3.4L7 20Z" fill="currentColor" fill-opacity="0.2"/>
    <path d="M6 11l7 7"/><path d="M7 20h13"/>
  </symbol>
  <symbol id="icon-mode-color" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H12v16H5.5A1.5 1.5 0 0 1 4 18.5Z" fill="currentColor" fill-opacity="0.16"/>
    <path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H12v16h6.5a1.5 1.5 0 0 0 1.5-1.5Z"/>
    <circle cx="8" cy="11" r="1.8" fill="currentColor" stroke="none"/>
    <path d="m14.5 9 3 3-3 3"/>
  </symbol>
  <symbol id="icon-stay-inside" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="4" y="4" width="16" height="16" rx="4" stroke-dasharray="3.2 2.5"/>
    <path d="m9 15 6-6 2 2-6 6-3 1Z" fill="currentColor" fill-opacity="0.28"/>
  </symbol>
  <symbol id="icon-shapes" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="8.5" cy="9" r="4" fill="currentColor" fill-opacity="0.2"/>
    <path d="m15.5 4 4.5 8h-9Z" fill="currentColor" fill-opacity="0.2"/>
    <rect x="7" y="14.5" width="9" height="6" rx="1.5"/>
  </symbol>
  <symbol id="icon-paper-sheet" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M6 3h9l5 5v12a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 20V4.5A1.5 1.5 0 0 1 6 3Z" fill="currentColor" fill-opacity="0.16"/>
    <path d="M15 3v5h5"/>
  </symbol>
  <symbol id="icon-new-sheet" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M6 3h8l5 5v12a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 20V4.5A1.5 1.5 0 0 1 6 3Z"/>
    <path d="M12 10v6M9 13h6"/>
  </symbol>
  <symbol id="icon-clear-broom" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 20h16"/><path d="M6 16l7-7 4 4-7 7H6Z" fill="currentColor" fill-opacity="0.2"/><path d="M15 7l4-4"/>
  </symbol>
  <symbol id="icon-zoom" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="11" cy="11" r="6.5" fill="currentColor" fill-opacity="0.14"/>
    <path d="m16 16 4.5 4.5"/><path d="M11 8.5v5M8.5 11h5"/>
  </symbol>
  <symbol id="icon-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">
    <path d="m5 13 4.5 4.5L19 7"/>
  </symbol>
  <symbol id="icon-close" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
    <path d="m6 6 12 12M18 6 6 18"/>
  </symbol>
  <symbol id="icon-theme-animals" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 12c-3 0-5.5 2.5-5 5.2.4 2 2.5 2.8 5 2.8s4.6-.8 5-2.8c.5-2.7-2-5.2-5-5.2Z" fill="currentColor" fill-opacity="0.25"/>
    <circle cx="6.5" cy="9.5" r="1.8" fill="currentColor"/><circle cx="10" cy="6.2" r="1.8" fill="currentColor"/>
    <circle cx="14" cy="6.2" r="1.8" fill="currentColor"/><circle cx="17.5" cy="9.5" r="1.8" fill="currentColor"/>
  </symbol>
  <symbol id="icon-theme-fantasy" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 18 6.5 7l4 4L12 5l1.5 6 4-4L20 18Z" fill="currentColor" fill-opacity="0.24"/>
  </symbol>
  <symbol id="icon-theme-nature" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="3.5" fill="currentColor" fill-opacity="0.25"/>
    <circle cx="12" cy="6" r="2.2"/><circle cx="12" cy="18" r="2.2"/><circle cx="6" cy="12" r="2.2"/><circle cx="18" cy="12" r="2.2"/>
  </symbol>
  <symbol id="icon-theme-space" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 3c3.5 3.5 4 8.5 3 13H9c-1-4.5-.5-9.5 3-13Z" fill="currentColor" fill-opacity="0.22"/>
    <path d="M9 13 5 17h4M15 13l4 4h-4M10.5 16l1.5 4 1.5-4"/>
  </symbol>
  <symbol id="icon-theme-dinos" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M5 17c0-4 3.5-6 7-5l2-6c.5-1.5 3.5-1.5 4 0 .2 1-1.5 1.8-2.2 1.6L14.5 14c.8 2-.5 4-3 4H7l-3-2Z" fill="currentColor" fill-opacity="0.22"/>
  </symbol>
  <symbol id="icon-theme-everyday" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M6 12c0-4 12-4 12 0Z" fill="currentColor" fill-opacity="0.24"/>
    <path d="M7 12h10l-1.5 7h-7Z"/><path d="M12 5v3"/>
  </symbol>
  <symbol id="icon-shape-circle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="7.5" fill="currentColor" fill-opacity="0.24"/>
  </symbol>
  <symbol id="icon-shape-star" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m12 3.2 2.7 5.6 6.2.9-4.5 4.3 1.1 6.1L12 17.2 6.5 20.1l1.1-6.1-4.5-4.3 6.2-.9Z" fill="currentColor" fill-opacity="0.24"/>
  </symbol>
  <symbol id="icon-shape-heart" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 20s-7-4.7-8.4-9.1A4.8 4.8 0 0 1 12 6.6a4.8 4.8 0 0 1 8.4 4.3C19 15.3 12 20 12 20Z" fill="currentColor" fill-opacity="0.24"/>
  </symbol>
  <symbol id="icon-shape-rainbow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3.5 16.5a8.5 8.5 0 0 1 17 0"/><path d="M6.8 16.5a5.2 5.2 0 0 1 10.4 0"/><path d="M10 16.5a2 2 0 0 1 4 0"/>
  </symbol>
  <symbol id="icon-shape-cloud" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M6.5 18h11a4 4 0 0 0 .8-7.9A5.5 5.5 0 0 0 7.7 8.4 4.3 4.3 0 0 0 6.5 18Z" fill="currentColor" fill-opacity="0.24"/>
  </symbol>
  <symbol id="icon-mode-fold" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 3v18M4 8l16 8M20 8 4 16"/>
    <path d="m12 3 3 3-3 3-3-3ZM12 15l3 3-3 3-3-3Z" fill="currentColor" fill-opacity="0.22"/>
  </symbol>
  <symbol id="icon-symmetry" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 3v18M3 12h18" stroke-dasharray="2.5 2.5"/>
    <path d="M5 7c2 0 4 2 4 5s-2 5-4 5M19 7c-2 0-4 2-4 5s2 5 4 5" fill="currentColor" fill-opacity="0.18"/>
  </symbol>
  <symbol id="icon-sym-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="5" fill="currentColor" fill-opacity="0.22"/><path d="m6 6 12 12"/>
  </symbol>
  <symbol id="icon-sym-mirror-x" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 4v16" stroke-dasharray="2.5 2.5"/><path d="m9 7-5 5 5 5Z M15 7l5 5-5 5Z" fill="currentColor" fill-opacity="0.22"/>
  </symbol>
  <symbol id="icon-sym-mirror-y" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 12h16" stroke-dasharray="2.5 2.5"/><path d="m7 9 5-5 5 5Z M7 15l5 5 5-5Z" fill="currentColor" fill-opacity="0.22"/>
  </symbol>
  <symbol id="icon-sym-quad" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 3v18M3 12h18" stroke-dasharray="2 2"/>
    <circle cx="7.5" cy="7.5" r="2.2" fill="currentColor"/><circle cx="16.5" cy="7.5" r="2.2" fill="currentColor"/>
    <circle cx="7.5" cy="16.5" r="2.2" fill="currentColor"/><circle cx="16.5" cy="16.5" r="2.2" fill="currentColor"/>
  </symbol>
  <symbol id="icon-sym-radial6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/>
  </symbol>
  <symbol id="icon-sym-radial8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4"/><circle cx="12" cy="12" r="2.4" fill="currentColor"/>
  </symbol>
  <symbol id="icon-sym-radial12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="8" fill="currentColor" fill-opacity="0.16"/>
    <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4"/><circle cx="12" cy="12" r="2.8" fill="currentColor"/>
  </symbol>
  <symbol id="icon-sym-pinwheel" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 12V4a4 4 0 0 1 4 4Z M12 12h8a4 4 0 0 1-4 4Z M12 12v8a4 4 0 0 1-4-4Z M12 12H4a4 4 0 0 1 4-4Z" fill="currentColor" fill-opacity="0.22"/>
  </symbol>
  <symbol id="icon-sym-spiral" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 12a1 1 0 0 1 2 0 3 3 0 0 1-6 0 5 5 0 0 1 10 0 7 7 0 0 1-14 0 9 9 0 0 1 16-5.5"/>
  </symbol>
  <symbol id="icon-fold-2" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="4" y="4" width="16" height="16" rx="2" fill="currentColor" fill-opacity="0.12"/><path d="M12 4v16" stroke-dasharray="3 2"/>
  </symbol>
  <symbol id="icon-fold-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="4" y="4" width="16" height="16" rx="2" fill="currentColor" fill-opacity="0.12"/><path d="M12 4v16M4 12h16" stroke-dasharray="3 2"/>
  </symbol>
  <symbol id="icon-fold-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 19 5 6h14Z" fill="currentColor" fill-opacity="0.22"/><path d="M12 6v13" stroke-dasharray="2.5 2"/>
  </symbol>
  <symbol id="icon-fold-8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 20 7 5h10Z" fill="currentColor" fill-opacity="0.24"/><circle cx="12" cy="11" r="1.4" fill="currentColor"/>
  </symbol>
  <symbol id="icon-fold-acc4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m3 6 4.5 2L12 6l4.5 2L21 6v12l-4.5 2-4.5-2-4.5 2L3 18Z" fill="currentColor" fill-opacity="0.16"/><path d="M7.5 8v12M12 6v12M16.5 8v12"/>
  </symbol>
  <symbol id="icon-fold-acc6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 6h18v12H3Z" fill="currentColor" fill-opacity="0.14"/><path d="M6 6v12M9 6v12M12 6v12M15 6v12M18 6v12" stroke-dasharray="2 2"/>
  </symbol>
  <symbol id="icon-punch-diamond" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m12 3 7 9-7 9-7-9Z" fill="currentColor" fill-opacity="0.24"/>
  </symbol>
  <symbol id="icon-punch-crescent" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M16 4.5A8 8 0 1 0 19.5 16 6.5 6.5 0 0 1 16 4.5Z" fill="currentColor" fill-opacity="0.24"/>
  </symbol>
  <symbol id="icon-scissors" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="6.5" cy="6.5" r="2.8" fill="currentColor" fill-opacity="0.2"/><circle cx="6.5" cy="17.5" r="2.8" fill="currentColor" fill-opacity="0.2"/><path d="M8.8 8.3 20 17M8.8 15.7 20 7"/>
  </symbol>
  <symbol id="icon-unfold" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 5h6v14H4Z" fill="currentColor" fill-opacity="0.16"/><path d="M14 5h6v14h-6Z" fill="currentColor" fill-opacity="0.28"/><path d="m9 12-3-2v4ZM15 12l3-2v4Z"/>
  </symbol>
  <symbol id="icon-mode-stickers" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M7 4h10a3 3 0 0 1 3 3v6l-7 7H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Z" fill="currentColor" fill-opacity="0.16"/><path d="M13 20v-4a3 3 0 0 1 3-3h4"/><circle cx="10" cy="10" r="1.4" fill="currentColor"/>
  </symbol>
  <symbol id="icon-mode-pattern" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" fill="currentColor" fill-opacity="0.24"/><circle cx="17" cy="7.2" r="3.2"/><circle cx="7.2" cy="17" r="3.2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" fill="currentColor" fill-opacity="0.24"/>
  </symbol>
  <symbol id="icon-sticker-matte" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="7.5" fill="currentColor" fill-opacity="0.2"/>
  </symbol>
  <symbol id="icon-sticker-sparkle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 3 14 9l6 2-6 2-2 6-2-6-6-2 6-2Z" fill="currentColor" fill-opacity="0.26"/><circle cx="18.5" cy="18.5" r="1.2" fill="currentColor"/>
  </symbol>
  <symbol id="icon-sticker-holo" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <polygon points="12 3 19.8 7.5 19.8 16.5 12 21 4.2 16.5 4.2 7.5" fill="currentColor" fill-opacity="0.22"/><path d="M12 3v18M4.2 7.5 19.8 16.5M19.8 7.5 4.2 16.5" stroke-opacity="0.65"/>
  </symbol>
  <symbol id="icon-tool-chalk" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m14 4 6 6-9.5 9.5L4 20l.5-6.5Z" fill="currentColor" fill-opacity="0.18"/><path d="M12.5 6.5 17.5 11.5M5 19h14" stroke-dasharray="2 2"/>
  </symbol>
  <symbol id="icon-tool-spray" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="6" y="10" width="9" height="10" rx="2" fill="currentColor" fill-opacity="0.2"/><path d="M8.5 10V7h4v3"/>
    <circle cx="17.5" cy="5.5" r="1" fill="currentColor"/><circle cx="19.5" cy="8.5" r="1" fill="currentColor"/><circle cx="16.5" cy="8.5" r="1" fill="currentColor"/>
  </symbol>
  <symbol id="icon-tool-eyedropper" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m14.5 4.5 5 5-2 2-1.5-1.5-7 7L5 19l2-4 7-7-1.5-1.5Z" fill="currentColor" fill-opacity="0.18"/><path d="M4 21h2"/>
  </symbol>
  <symbol id="icon-tool-pattern-brush" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="4" y="5" width="12" height="5.5" rx="1.5" fill="currentColor" fill-opacity="0.24"/><path d="M16 7.8h3v5h-9v6.2"/>
  </symbol>
  <symbol id="icon-tool-fineliner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M17.5 3.5a2 2 0 0 1 3 3L9 18l-4 1 1-4Z" fill="currentColor" fill-opacity="0.16"/><path d="M6.5 15.5 8.5 17.5"/>
  </symbol>
  <symbol id="icon-tool-smudge" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 3.5c3.8 4.6 5.5 7.4 5.5 10a5.5 5.5 0 1 1-11 0c0-2.6 1.7-5.4 5.5-10Z" fill="currentColor" fill-opacity="0.24"/><path d="M9.5 15c1.5 1 3.5 1 5 0"/>
  </symbol>
  <symbol id="icon-layers" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="m12 3 9 4.5-9 4.5-9-4.5Z" fill="currentColor" fill-opacity="0.22"/><path d="m3 12 9 4.5 9-4.5M3 16.5 12 21l9-4.5"/>
  </symbol>
  <symbol id="icon-drawing-to-coloring" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3.5" y="4.5" width="14" height="15" rx="3" stroke-dasharray="3 2.5"/>
    <path d="M6.5 14.5c2-4 5-4 8 0" stroke-dasharray="2.5 2"/>
    <path d="m14.5 19.5 6-6-2-2-6 6Z" fill="currentColor" fill-opacity="0.28"/>
    <path d="M19 4v3M17.5 5.5h3" stroke-width="2.1"/>
  </symbol>
  <symbol id="icon-play" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <polygon points="7 5 19 12 7 19" fill="currentColor" fill-opacity="0.26"/>
  </symbol>
  <symbol id="icon-pause" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="6.5" y="5" width="4" height="14" rx="1" fill="currentColor" fill-opacity="0.25"/>
    <rect x="13.5" y="5" width="4" height="14" rx="1" fill="currentColor" fill-opacity="0.25"/>
  </symbol>
  <symbol id="icon-trash" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M5 7h14M9 7V5h6v2M7 7l1 12h8l1-12"/>
  </symbol>
  <symbol id="icon-duplicate" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="8" y="8" width="11" height="11" rx="2" fill="currentColor" fill-opacity="0.2"/><path d="M5 15V6a1 1 0 0 1 1-1h9"/>
  </symbol>
  <symbol id="icon-download" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 4v11M8 11l4 4 4-4M5 19h14"/>
  </symbol>
  <symbol id="icon-print" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M7 8V4h10v4M6 17H4v-6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v6h-2"/>
    <rect x="7" y="14" width="10" height="6" rx="1" fill="currentColor" fill-opacity="0.2"/>
  </symbol>
</defs>`;

export function mountUiIconSprite(): void {
  const sprite = document.getElementById('ui-icon-defs');
  if (sprite) {
    sprite.innerHTML = UI_ICON_SYMBOLS;
  }
}
