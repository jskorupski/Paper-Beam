import { UI_TOOL_ICON_SYMBOLS } from './ui-tool-icons';

/**
 * Self-hosted SVG `<symbol>` sprite mounted once into `#ui-icon-defs` at boot (`COPPA-ZERO-NET-01`).
 * Split into `ui-tool-icons.ts` (primary/tool/studio multicolor icons) + `ui-icons.ts` (themes,
 * stamps, symmetry, fold-cut, stickers, and modal actions) to keep every file well under 800 lines.
 */
const UI_MODAL_AND_CRAFT_SYMBOLS = `
  <symbol id="icon-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">
    <path d="m5 13 4.5 4.5L19 7"/>
  </symbol>
  <symbol id="icon-close" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
    <path d="m6 6 12 12M18 6 6 18"/>
  </symbol>
  <symbol id="icon-theme-animals" viewBox="0 0 24 24" fill="none">
    <path d="M12 12c-3 0-5.5 2.5-5 5.2.4 2 2.5 2.8 5 2.8s4.6-.8 5-2.8c.5-2.7-2-5.2-5-5.2Z" fill="#D95D39" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
    <circle cx="6.5" cy="9.5" r="1.8" fill="#E9A825" stroke="#2D231B" stroke-width="1.4"/>
    <circle cx="10" cy="6.2" r="1.8" fill="#E9A825" stroke="#2D231B" stroke-width="1.4"/>
    <circle cx="14" cy="6.2" r="1.8" fill="#E9A825" stroke="#2D231B" stroke-width="1.4"/>
    <circle cx="17.5" cy="9.5" r="1.8" fill="#E9A825" stroke="#2D231B" stroke-width="1.4"/>
  </symbol>
  <symbol id="icon-theme-fantasy" viewBox="0 0 24 24" fill="none">
    <path d="M4 18 6.5 7l4 4L12 5l1.5 6 4-4L20 18Z" fill="#FCD116" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
    <circle cx="12" cy="14" r="1.5" fill="#FF69B4" stroke="none"/>
  </symbol>
  <symbol id="icon-theme-nature" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="6" r="2.5" fill="#FF69B4" stroke="#2D231B" stroke-width="1.5"/>
    <circle cx="12" cy="18" r="2.5" fill="#FF69B4" stroke="#2D231B" stroke-width="1.5"/>
    <circle cx="6" cy="12" r="2.5" fill="#FF69B4" stroke="#2D231B" stroke-width="1.5"/>
    <circle cx="18" cy="12" r="2.5" fill="#FF69B4" stroke="#2D231B" stroke-width="1.5"/>
    <circle cx="12" cy="12" r="3.4" fill="#FCD116" stroke="#2D231B" stroke-width="1.6"/>
  </symbol>
  <symbol id="icon-theme-space" viewBox="0 0 24 24" fill="none">
    <path d="M12 3c3.5 3.5 4 8.5 3 13H9c-1-4.5-.5-9.5 3-13Z" fill="#00AEEF" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M9 13 5 17h4M15 13l4 4h-4" fill="#EE3233" stroke="#2D231B" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M10.5 16l1.5 4 1.5-4" fill="#FCD116" stroke="#2D231B" stroke-width="1.5" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-theme-dinos" viewBox="0 0 24 24" fill="none">
    <path d="M5 17c0-4 3.5-6 7-5l2-6c.5-1.5 3.5-1.5 4 0 .2 1-1.5 1.8-2.2 1.6L14.5 14c.8 2-.5 4-3 4H7l-3-2Z" fill="#00A86B" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-theme-everyday" viewBox="0 0 24 24" fill="none">
    <path d="M6 12c0-4 12-4 12 0Z" fill="#FF7A1A" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M7 12h10l-1.5 7h-7Z" fill="#FFF4D9" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M12 5v3" stroke="#2D231B" stroke-width="1.8" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-shape-circle" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="12" r="7.5" fill="#EE3233" stroke="#2D231B" stroke-width="2"/>
  </symbol>
  <symbol id="icon-shape-star" viewBox="0 0 24 24" fill="none">
    <path d="m12 3.2 2.7 5.6 6.2.9-4.5 4.3 1.1 6.1L12 17.2 6.5 20.1l1.1-6.1-4.5-4.3 6.2-.9Z" fill="#FCD116" stroke="#2D231B" stroke-width="1.9" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-shape-heart" viewBox="0 0 24 24" fill="none">
    <path d="M12 20s-7-4.7-8.4-9.1A4.8 4.8 0 0 1 12 6.6a4.8 4.8 0 0 1 8.4 4.3C19 15.3 12 20 12 20Z" fill="#FF69B4" stroke="#2D231B" stroke-width="1.9" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-shape-rainbow" viewBox="0 0 24 24" fill="none" stroke-width="2.2" stroke-linecap="round">
    <path d="M3.5 16.5a8.5 8.5 0 0 1 17 0" stroke="#EE3233"/>
    <path d="M6.8 16.5a5.2 5.2 0 0 1 10.4 0" stroke="#FCD116"/>
    <path d="M10 16.5a2 2 0 0 1 4 0" stroke="#00AEEF"/>
  </symbol>
  <symbol id="icon-shape-cloud" viewBox="0 0 24 24" fill="none">
    <path d="M6.5 18h11a4 4 0 0 0 .8-7.9A5.5 5.5 0 0 0 7.7 8.4 4.3 4.3 0 0 0 6.5 18Z" fill="#E6F6FF" stroke="#2D231B" stroke-width="1.9" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-shape-square" viewBox="0 0 24 24" fill="none">
    <rect x="4.5" y="4.5" width="15" height="15" rx="3.2" fill="#00AEEF" stroke="#2D231B" stroke-width="2"/>
  </symbol>
  <symbol id="icon-shape-triangle" viewBox="0 0 24 24" fill="none">
    <path d="M12 4 20.5 19H3.5Z" fill="#FF7A1A" stroke="#2D231B" stroke-width="2" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-shape-moon" viewBox="0 0 24 24" fill="none">
    <path d="M15.8 4.2A8 8 0 1 0 19.6 16a6.4 6.4 0 0 1-3.8-11.8Z" fill="#FCD116" stroke="#2D231B" stroke-width="1.9" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-shape-flower" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="6.4" r="2.6" fill="#FF69B4" stroke="#2D231B" stroke-width="1.5"/>
    <circle cx="12" cy="17.6" r="2.6" fill="#FF69B4" stroke="#2D231B" stroke-width="1.5"/>
    <circle cx="6.4" cy="12" r="2.6" fill="#FF69B4" stroke="#2D231B" stroke-width="1.5"/>
    <circle cx="17.6" cy="12" r="2.6" fill="#FF69B4" stroke="#2D231B" stroke-width="1.5"/>
    <circle cx="12" cy="12" r="3.2" fill="#FCD116" stroke="#2D231B" stroke-width="1.6"/>
  </symbol>
  <symbol id="icon-shape-diamond" viewBox="0 0 24 24" fill="none">
    <path d="M12 3.2 19.5 12 12 20.8 4.5 12Z" fill="#00A86B" stroke="#2D231B" stroke-width="1.9" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-shape-arrow" viewBox="0 0 24 24" fill="none">
    <path d="M3.5 9.5h9V5.2l8 6.8-8 6.8v-4.3h-9Z" fill="#7B4BB7" stroke="#2D231B" stroke-width="1.9" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-shape-speech" viewBox="0 0 24 24" fill="none">
    <path d="M5.5 5h13a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H10l-4 3.5V17H5.5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z" fill="#C7A9FF" stroke="#2D231B" stroke-width="1.9" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-shape-polygon" viewBox="0 0 24 24" fill="none">
    <polygon points="12 3.2 19.6 7.6 19.6 16.4 12 20.8 4.4 16.4 4.4 7.6" fill="#275DAD" stroke="#2D231B" stroke-width="1.9" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-sym-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="5" fill="var(--birch-grain, #E8DCC9)"/><path d="m6 6 12 12"/>
  </symbol>
  <symbol id="icon-sym-mirror-x" viewBox="0 0 24 24" fill="none">
    <path d="M12 4v16" stroke="var(--indigo-studio, #475896)" stroke-width="2" stroke-dasharray="2.5 2.5"/>
    <path d="m9 7-5 5 5 5Z" fill="#FF69B4" stroke="#2D231B" stroke-width="1.7" stroke-linejoin="round"/>
    <path d="m15 7 5 5-5 5Z" fill="#00AEEF" stroke="#2D231B" stroke-width="1.7" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-sym-mirror-y" viewBox="0 0 24 24" fill="none">
    <path d="M4 12h16" stroke="var(--indigo-studio, #475896)" stroke-width="2" stroke-dasharray="2.5 2.5"/>
    <path d="m7 9 5-5 5 5Z" fill="#FCD116" stroke="#2D231B" stroke-width="1.7" stroke-linejoin="round"/>
    <path d="m7 15 5 5 5-5Z" fill="#00A86B" stroke="#2D231B" stroke-width="1.7" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-sym-quad" viewBox="0 0 24 24" fill="none">
    <path d="M12 3v18M3 12h18" stroke="var(--indigo-studio, #475896)" stroke-width="1.8" stroke-dasharray="2 2"/>
    <circle cx="7.5" cy="7.5" r="2.3" fill="#EE3233" stroke="#2D231B" stroke-width="1.3"/>
    <circle cx="16.5" cy="7.5" r="2.3" fill="#00AEEF" stroke="#2D231B" stroke-width="1.3"/>
    <circle cx="7.5" cy="16.5" r="2.3" fill="#FCD116" stroke="#2D231B" stroke-width="1.3"/>
    <circle cx="16.5" cy="16.5" r="2.3" fill="#00A86B" stroke="#2D231B" stroke-width="1.3"/>
  </symbol>
  <symbol id="icon-sym-radial6" viewBox="0 0 24 24" fill="none">
    <path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9" stroke="var(--indigo-studio, #475896)" stroke-width="2" stroke-linecap="round"/>
    <circle cx="12" cy="12" r="2.8" fill="#FCD116" stroke="#2D231B" stroke-width="1.6"/>
  </symbol>
  <symbol id="icon-sym-radial8" viewBox="0 0 24 24" fill="none">
    <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4" stroke="var(--indigo-studio, #475896)" stroke-width="1.9" stroke-linecap="round"/>
    <circle cx="12" cy="12" r="2.8" fill="#D95D39" stroke="#2D231B" stroke-width="1.6"/>
  </symbol>
  <symbol id="icon-sym-radial12" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="12" r="8.2" fill="#E9EDFA" stroke="var(--indigo-studio, #475896)" stroke-width="1.6"/>
    <path d="M12 2.8v18.4M2.8 12h18.4M5.5 5.5l13 13M18.5 5.5l-13 13M7.4 4l9.2 16M16.6 4 7.4 20" stroke="#475896" stroke-width="1.4" stroke-linecap="round"/>
    <circle cx="12" cy="12" r="2.8" fill="#E9A825" stroke="#2D231B" stroke-width="1.5"/>
  </symbol>
  <symbol id="icon-sym-pinwheel" viewBox="0 0 24 24" fill="none">
    <path d="M12 12V4a4 4 0 0 1 4 4Z" fill="#EE3233" stroke="#2D231B" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M12 12h8a4 4 0 0 1-4 4Z" fill="#FCD116" stroke="#2D231B" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M12 12v8a4 4 0 0 1-4-4Z" fill="#00AEEF" stroke="#2D231B" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M12 12H4a4 4 0 0 1 4-4Z" fill="#00A86B" stroke="#2D231B" stroke-width="1.6" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-sym-pinwheel6" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="12" r="9" fill="#FFF7EB" stroke="var(--indigo-studio, #475896)" stroke-width="1.3"/>
    <path d="M12 12 Q10 6 14 4.2 Q16 8 12 12Z" fill="#EE3233" stroke="#2D231B" stroke-width="1.1"/>
    <path d="M12 12 Q17 8.5 19.6 11 Q17.2 14.5 12 12Z" fill="#FF7A1A" stroke="#2D231B" stroke-width="1.1"/>
    <path d="M12 12 Q18 15 16.2 18.6 Q12.8 18 12 12Z" fill="#FCD116" stroke="#2D231B" stroke-width="1.1"/>
    <path d="M12 12 Q14 18 10 19.8 Q8 16 12 12Z" fill="#00A86B" stroke="#2D231B" stroke-width="1.1"/>
    <path d="M12 12 Q7 15.5 4.4 13 Q6.8 9.5 12 12Z" fill="#00AEEF" stroke="#2D231B" stroke-width="1.1"/>
    <path d="M12 12 Q6 9 7.8 5.4 Q11.2 6 12 12Z" fill="#7B4BB7" stroke="#2D231B" stroke-width="1.1"/>
    <circle cx="12" cy="12" r="1.9" fill="#FFFDF8" stroke="#2D231B" stroke-width="1.2"/>
  </symbol>
  <symbol id="icon-sym-pinwheel8" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="12" r="9" fill="#EFF3FF" stroke="var(--indigo-studio, #475896)" stroke-width="1.3"/>
    <path d="M12 4.2v15.6M4.2 12h15.6M6.5 6.5l11 11M17.5 6.5l-11 11" stroke="#475896" stroke-width="1.4" stroke-linecap="round"/>
    <path d="M12 4.2a2.8 2.8 0 0 1 2.5 1.5M19.8 12a2.8 2.8 0 0 1-1.5 2.5M12 19.8a2.8 2.8 0 0 1-2.5-1.5M4.2 12a2.8 2.8 0 0 1 1.5-2.5" stroke="#EE3233" stroke-width="1.6" stroke-linecap="round"/>
    <circle cx="12" cy="12" r="2.6" fill="#00AEEF" stroke="#2D231B" stroke-width="1.4"/>
  </symbol>
  <symbol id="icon-sym-spiral" viewBox="0 0 24 24" fill="none">
    <path d="M12 12c1.2-.2 1.8.8 1.4 1.8-.6 1.5-2.8 1.8-4 .6-1.8-1.7-1.5-4.8.6-6.3 2.8-2 6.8-.9 8.2 2.3 1.6 3.7-.4 8.2-4.4 9.3-4.6 1.3-9.3-1.9-9.8-6.7" stroke="var(--icon-spiral, #7B4BB7)" stroke-width="2.1" stroke-linecap="round"/>
    <circle cx="18.5" cy="5.5" r="1.6" fill="#FCD116" stroke="#2D231B" stroke-width="1"/>
  </symbol>
  <symbol id="icon-fold-2" viewBox="0 0 24 24" fill="none">
    <rect x="4" y="4" width="16" height="16" rx="2" fill="#E3F2EC" stroke="#2D231B" stroke-width="1.8"/>
    <path d="M12 4v16" stroke="#3E7C67" stroke-width="1.8" stroke-dasharray="3 2"/>
  </symbol>
  <symbol id="icon-fold-4" viewBox="0 0 24 24" fill="none">
    <rect x="4" y="4" width="16" height="16" rx="2" fill="#FDF3D7" stroke="#2D231B" stroke-width="1.8"/>
    <path d="M12 4v16M4 12h16" stroke="#D95D39" stroke-width="1.8" stroke-dasharray="3 2"/>
  </symbol>
  <symbol id="icon-fold-6" viewBox="0 0 24 24" fill="none">
    <path d="M12 19 5 6h14Z" fill="#E3F2EC" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M12 6v13" stroke="#3E7C67" stroke-width="1.7" stroke-dasharray="2.5 2"/>
  </symbol>
  <symbol id="icon-fold-8" viewBox="0 0 24 24" fill="none">
    <path d="M12 20 7 5h10Z" fill="#E9EDFA" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
    <circle cx="12" cy="11" r="1.5" fill="#475896" stroke="none"/>
  </symbol>
  <symbol id="icon-fold-acc4" viewBox="0 0 24 24" fill="none">
    <path d="m3 6 4.5 2L12 6l4.5 2L21 6v12l-4.5 2-4.5-2-4.5 2L3 18Z" fill="#FCE8E1" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M7.5 8v12M12 6v12M16.5 8v12" stroke="#D95D39" stroke-width="1.5"/>
  </symbol>
  <symbol id="icon-fold-acc6" viewBox="0 0 24 24" fill="none">
    <path d="M3 6h18v12H3Z" fill="#E9EDFA" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M6 6v12M9 6v12M12 6v12M15 6v12M18 6v12" stroke="#475896" stroke-width="1.5" stroke-dasharray="2 2"/>
  </symbol>
  <symbol id="icon-punch-diamond" viewBox="0 0 24 24" fill="none">
    <path d="m12 3 7 9-7 9-7-9Z" fill="#00AEEF" stroke="#2D231B" stroke-width="1.9" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-punch-crescent" viewBox="0 0 24 24" fill="none">
    <path d="M16 4.5A8 8 0 1 0 19.5 16 6.5 6.5 0 0 1 16 4.5Z" fill="#FCD116" stroke="#2D231B" stroke-width="1.9" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-scissors" viewBox="0 0 24 24" fill="none">
    <circle cx="6.5" cy="6.5" r="2.8" fill="#FFFDF8" stroke="#D95D39" stroke-width="2"/>
    <circle cx="6.5" cy="17.5" r="2.8" fill="#FFFDF8" stroke="#D95D39" stroke-width="2"/>
    <path d="M8.8 8.3 20 17M8.8 15.7 20 7" stroke="var(--icon-line, #2D231B)" stroke-width="2" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-unfold" viewBox="0 0 24 24" fill="none">
    <path d="M4 5h6v14H4Z" fill="#E8DCC9" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M14 5h6v14h-6Z" fill="#E3F2EC" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="m9 12-3-2v4Z" fill="#2D231B" stroke="none"/>
    <path d="m15 12 3-2v4Z" fill="#2D231B" stroke="none"/>
  </symbol>
  <symbol id="icon-sticker-matte" viewBox="0 0 24 24" fill="none">
    <rect x="2.8" y="2.8" width="18.4" height="18.4" rx="5.2" fill="#FFFDF9" stroke="#7A6B5C" stroke-width="2"/>
    <rect x="6.8" y="6.8" width="10.4" height="10.4" rx="2.6" fill="#E8DFD1" stroke="#A69684" stroke-width="1.4" stroke-dasharray="2.4 1.6"/>
  </symbol>
  <symbol id="icon-sticker-sparkle" viewBox="0 0 24 24" fill="none">
    <rect x="2.8" y="2.8" width="18.4" height="18.4" rx="5.2" fill="#FFE07D" stroke="#A87018" stroke-width="2"/>
    <rect x="6.8" y="6.8" width="10.4" height="10.4" rx="2.6" fill="#E8DFD1" stroke="#C79642" stroke-width="1.4" stroke-dasharray="2.4 1.6"/>
    <path d="m18.5 2.5.7 2.1 2.1.7-2.1.7-.7 2.1-.7-2.1-2.1-.7 2.1-.7Z" fill="#FFFDF8" stroke="#A87018" stroke-width="0.8"/>
    <path d="m5 15.8.5 1.5 1.5.5-1.5.5-.5 1.5-.5-1.5-1.5-.5 1.5-.5Z" fill="#FFFDF8" stroke="#A87018" stroke-width="0.8"/>
  </symbol>
  <symbol id="icon-sticker-holo" viewBox="0 0 24 24" fill="none">
    <path d="M8 2.8h8a5.2 5.2 0 0 1 5.2 5.2v2L2.8 14V8A5.2 5.2 0 0 1 8 2.8Z" fill="#FF7EA5"/>
    <path d="M21.2 10v6a5.2 5.2 0 0 1-5.2 5.2H8a5.2 5.2 0 0 1-5.2-5.2v-2Z" fill="#63C7FF"/>
    <path d="M2.8 11 19 2.8M4 19 21.2 9.5" stroke="#FCD116" stroke-width="2.4" opacity="0.72"/>
    <rect x="2.8" y="2.8" width="18.4" height="18.4" rx="5.2" stroke="#5A458C" stroke-width="2"/>
    <rect x="6.8" y="6.8" width="10.4" height="10.4" rx="2.6" fill="#E8DFD1" stroke="#7A56B8" stroke-width="1.4" stroke-dasharray="2.4 1.6"/>
  </symbol>
  <symbol id="icon-play" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <polygon points="7 5 19 12 7 19" fill="currentColor" fill-opacity="0.28"/>
  </symbol>
  <symbol id="icon-pause" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="6.5" y="5" width="4" height="14" rx="1" fill="currentColor" fill-opacity="0.26"/>
    <rect x="13.5" y="5" width="4" height="14" rx="1" fill="currentColor" fill-opacity="0.26"/>
  </symbol>
  <symbol id="icon-trash" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M5 7h14M9 7V5h6v2M7 7l1 12h8l1-12"/>
  </symbol>
  <symbol id="icon-duplicate" viewBox="0 0 24 24" fill="none">
    <rect x="8" y="8" width="11" height="11" rx="2" fill="#E3F2EC" stroke="#2D231B" stroke-width="1.9"/>
    <path d="M5 15V6a1 1 0 0 1 1-1h9" stroke="var(--icon-line, #2D231B)" stroke-width="1.9" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-download" viewBox="0 0 24 24" fill="none">
    <path d="M12 4v11M8 11l4 4 4-4" stroke="var(--sage, #3E7C67)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M5 19h14" stroke="var(--icon-line, #2D231B)" stroke-width="2.2" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-print" viewBox="0 0 24 24" fill="none">
    <path d="M7 8V4h10v4" fill="#FFFDF8" stroke="#2D231B" stroke-width="1.9" stroke-linejoin="round"/>
    <path d="M6 17H4v-6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v6h-2" fill="#E8DCC9" stroke="#2D231B" stroke-width="1.9" stroke-linejoin="round"/>
    <rect x="7" y="14" width="10" height="6" rx="1" fill="#FFFDF8" stroke="#2D231B" stroke-width="1.9"/>
  </symbol>
  <symbol id="icon-plus" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 5v14M5 12h14"/>
  </symbol>
  <symbol id="icon-eye-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/>
    <circle cx="12" cy="12" r="2.8" fill="currentColor"/>
  </symbol>
  <symbol id="icon-eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/>
    <circle cx="12" cy="12" r="2.6"/>
    <path d="m4 4 16 16"/>
  </symbol>
  <symbol id="icon-chevron-up" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="m6 14.5 6-6 6 6"/>
  </symbol>
  <symbol id="icon-chevron-down" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="m6 9.5 6 6 6-6"/>
  </symbol>
  <symbol id="icon-chevron-left" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="m14.5 6-6 6 6 6"/>
  </symbol>
  <symbol id="icon-chevron-right" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="m9.5 6 6 6-6 6"/>
  </symbol>
  <symbol id="icon-upload" viewBox="0 0 24 24" fill="none">
    <path d="M12 15V4M8 8l4-4 4 4" stroke="var(--indigo-studio, #475896)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M5 19h14" stroke="var(--icon-line, #2D231B)" stroke-width="2.2" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-refresh" viewBox="0 0 24 24" fill="none">
    <path d="M20 11a8 8 0 0 0-14.5-4.5M4 4v4.5h4.5M4 13a8 8 0 0 0 14.5 4.5M20 20v-4.5h-4.5" stroke="var(--sage, #3E7C67)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-desk-menu" viewBox="0 0 24 24" fill="currentColor">
    <circle cx="5.5" cy="12" r="2.2"/>
    <circle cx="12" cy="12" r="2.2"/>
    <circle cx="18.5" cy="12" r="2.2"/>
  </symbol>
  <symbol id="icon-install-app" viewBox="0 0 24 24" fill="none">
    <rect x="4" y="3" width="16" height="18" rx="3.5" fill="var(--birch-light, #FAF4EB)" stroke="var(--icon-line, #2D231B)" stroke-width="2"/>
    <path d="M12 7v7.5M8.8 11.8 12 15l3.2-3.2" stroke="var(--terracotta, #D95D39)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M9.5 18h5" stroke="var(--icon-line, #2D231B)" stroke-width="2" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-ios-share" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 15V3.5M8.2 7.2 12 3.5l3.8 3.7"/>
    <path d="M8.5 10.5H6a2 2 0 0 0-2 2V19a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6.5a2 2 0 0 0-2-2h-2.5"/>
  </symbol>
  <symbol id="icon-surprise-question" viewBox="0 0 48 48" fill="none">
    <path d="M16.5 17.5a8.5 8.5 0 0 1 16.5 2.5c0 4.5-4.2 6.2-6.8 8.3-1.4 1.1-2 2.2-2 4.2" stroke="var(--surprise-plum-ink, currentColor)" stroke-width="5.8" stroke-linecap="round"/>
    <path d="M16.5 17.5a8.5 8.5 0 0 1 16.5 2.5c0 4.5-4.2 6.2-6.8 8.3-1.4 1.1-2 2.2-2 4.2" stroke="var(--icon-line, #2D231B)" stroke-width="2" stroke-linecap="round"/>
    <circle cx="24.2" cy="39.5" r="3.4" fill="var(--surprise-plum-ink, currentColor)" stroke="var(--icon-line, #2D231B)" stroke-width="2"/>
    <path d="m38 9 1.1 2.8 2.9 1.1-2.9 1.1L38 16.8l-1.1-2.8-2.9-1.1 2.9-1.1Z" fill="#FCD116" stroke="#2D231B" stroke-width="1.2" stroke-linejoin="round"/>
    <path d="m10 31 .9 2.2 2.1.8-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.8Z" fill="#FCD116" stroke="#2D231B" stroke-width="1.1" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-shape-mode-fill" viewBox="0 0 24 24" fill="none">
    <rect x="4" y="4" width="16" height="16" rx="4.5" fill="var(--terracotta, #D95D39)" stroke="var(--icon-line, #2D231B)" stroke-width="2"/>
    <path d="M8 8.5h5" stroke="#FFFDF8" stroke-width="2" stroke-linecap="round" opacity="0.8"/>
  </symbol>
  <symbol id="icon-shape-mode-outline" viewBox="0 0 24 24" fill="none">
    <rect x="4.5" y="4.5" width="15" height="15" rx="4.5" fill="none" stroke="var(--icon-line, #2D231B)" stroke-width="2.3"/>
    <rect x="8.5" y="8.5" width="7" height="7" rx="2" fill="none" stroke="var(--terracotta, #D95D39)" stroke-width="1.5" stroke-dasharray="2.5 2"/>
  </symbol>
  <symbol id="icon-shape-mode-drag" viewBox="0 0 24 24" fill="none">
    <rect x="5.5" y="5.5" width="13" height="13" rx="3.5" fill="#DCEBFB" stroke="#00AEEF" stroke-width="1.8"/>
    <path d="M16 4h4v4M8 20H4v-4M20 4l-5.5 5.5M4 20l5.5-5.5" stroke="var(--terracotta, #D95D39)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-shape-mode-trail" viewBox="0 0 24 24" fill="none">
    <path d="M4 17.5c3.5-5.5 8-2 11.5-8.5" stroke="var(--icon-line, #2D231B)" stroke-width="1.8" stroke-dasharray="2.5 2.5" stroke-linecap="round"/>
    <circle cx="5.5" cy="17.5" r="2.2" fill="#00AEEF" stroke="var(--icon-line, #2D231B)" stroke-width="1.4"/>
    <circle cx="11.2" cy="12.5" r="2.8" fill="#FF69B4" stroke="var(--icon-line, #2D231B)" stroke-width="1.4"/>
    <path d="m17.5 4 1.1 2.4 2.6.4-1.9 1.8.4 2.6-2.2-1.2-2.3 1.2.4-2.6-1.9-1.8 2.6-.4Z" fill="#FCD116" stroke="var(--icon-line, #2D231B)" stroke-width="1.3" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-sticker-pack" viewBox="0 0 24 24" fill="none">
    <rect x="4" y="4" width="16" height="16" rx="4" fill="#FFFDF8" stroke="var(--icon-line, #2D231B)" stroke-width="1.9"/>
    <path d="M9 12.2c0-1.4 1.8-2 2.7-.7.9-1.3 2.7-.7 2.7.7 0 2-2.7 3.6-2.7 3.6S9 14.2 9 12.2Z" fill="#FF69B4" stroke="var(--icon-line, #2D231B)" stroke-width="1.3" stroke-linejoin="round"/>
    <path d="m15.5 6.8.7 1.3 1.4.2-1 1 .2 1.4-1.3-.7-1.3.7.2-1.4-1-1 1.4-.2Z" fill="#FCD116" stroke="var(--icon-line, #2D231B)" stroke-width="1.1" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-sticker-make" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="12" r="8" fill="#FFFDF8" stroke="var(--terracotta, #D95D39)" stroke-width="1.8" stroke-dasharray="3 2.2"/>
    <path d="m9.5 14.5 5.8-5.8a1.5 1.5 0 0 1 2.1 2.1l-5.8 5.8-2.9.8Z" fill="#FCD116" stroke="var(--icon-line, #2D231B)" stroke-width="1.7" stroke-linejoin="round"/>
    <path d="m7.2 7 .6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4L5.2 9l1.4-.6Z" fill="#00AEEF"/>
  </symbol>
  <symbol id="icon-color-mixer" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="12" r="8.5" fill="#FFFDF8" stroke="var(--icon-line, #2D231B)" stroke-width="1.8"/>
    <path d="M12 3.5A8.5 8.5 0 0 1 20.5 12H12Z" fill="#FCD116"/>
    <path d="M20.5 12A8.5 8.5 0 0 1 12 20.5V12Z" fill="#00AEEF"/>
    <path d="M12 20.5A8.5 8.5 0 0 1 3.5 12H12Z" fill="#7B4BB7"/>
    <path d="M3.5 12A8.5 8.5 0 0 1 12 3.5V12Z" fill="#EE3233"/>
    <circle cx="12" cy="12" r="3" fill="#FFFDF8" stroke="var(--icon-line, #2D231B)" stroke-width="1.6"/>
  </symbol>
  <symbol id="icon-opacity-soft" viewBox="0 0 24 24" fill="none">
    <path d="M12 4.2C8.5 8.8 6.5 11.7 6.5 14.5a5.5 5.5 0 0 0 11 0c0-2.8-2-5.7-5.5-10.3Z" fill="var(--terracotta, #D95D39)" fill-opacity="0.38" stroke="var(--icon-line, #2D231B)" stroke-width="1.9" stroke-linejoin="round"/>
    <path d="M9.5 15.5a2.5 2.5 0 0 0 2.5 2.5" stroke="#FFFDF8" stroke-width="1.6" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-opacity-bold" viewBox="0 0 24 24" fill="none">
    <path d="M12 4.2C8.5 8.8 6.5 11.7 6.5 14.5a5.5 5.5 0 0 0 11 0c0-2.8-2-5.7-5.5-10.3Z" fill="var(--terracotta, #D95D39)" stroke="var(--icon-line, #2D231B)" stroke-width="1.9" stroke-linejoin="round"/>
    <path d="M9.5 14.8a2.6 2.6 0 0 0 2.6 2.7" stroke="#FFFDF8" stroke-width="1.8" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-paper-ivory" viewBox="0 0 24 24" fill="none">
    <rect x="4.5" y="3.5" width="15" height="17" rx="3" fill="#FCF9F2" stroke="var(--icon-line, #2D231B)" stroke-width="1.8"/>
    <circle cx="15" cy="8.5" r="2.2" fill="#FCD116" stroke="var(--icon-line, #2D231B)" stroke-width="1.2"/>
    <path d="M7.5 15.5h9" stroke="#CBB79D" stroke-width="1.6" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-paper-cotton" viewBox="0 0 24 24" fill="none">
    <rect x="4.5" y="3.5" width="15" height="17" rx="3" fill="#EFF2F5" stroke="var(--icon-line, #2D231B)" stroke-width="1.8"/>
    <path d="M12 7.5c-1.8 2.2-2.7 3.7-2.7 5.2a2.7 2.7 0 0 0 5.4 0c0-1.5-.9-3-2.7-5.2Z" fill="#00AEEF" fill-opacity="0.55" stroke="var(--icon-line, #2D231B)" stroke-width="1.3" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-paper-kraft" viewBox="0 0 24 24" fill="none">
    <rect x="4.5" y="3.5" width="15" height="17" rx="3" fill="#E8D4B7" stroke="var(--icon-line, #2D231B)" stroke-width="1.8"/>
    <path d="M7.5 9l4-2.5M8.5 14.5l6.5-4M10.5 17.5l5-3" stroke="#8C5E3C" stroke-width="1.6" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-paper-midnight" viewBox="0 0 24 24" fill="none">
    <rect x="4.5" y="3.5" width="15" height="17" rx="3" fill="#1E2542" stroke="#FCD116" stroke-width="1.6"/>
    <path d="M13 8a4.2 4.2 0 1 0 3.7 6.1A3.6 3.6 0 0 1 13 8Z" fill="#FCD116"/>
    <circle cx="8.5" cy="8.5" r="1" fill="#FFFDF8"/>
    <circle cx="15.5" cy="8" r="1.1" fill="#FCD116"/>
  </symbol>
  <symbol id="icon-layer-op-100" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="12" r="7.5" fill="var(--indigo-studio, #475896)" stroke="var(--icon-line, #2D231B)" stroke-width="1.9"/>
  </symbol>
  <symbol id="icon-layer-op-70" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="12" r="7.5" fill="var(--indigo-studio, #475896)" fill-opacity="0.55" stroke="var(--icon-line, #2D231B)" stroke-width="1.9"/>
  </symbol>
  <symbol id="icon-layer-op-40" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="12" r="7.5" fill="var(--indigo-studio, #475896)" fill-opacity="0.22" stroke="var(--icon-line, #2D231B)" stroke-width="1.9" stroke-dasharray="3 2"/>
  </symbol>
  <symbol id="icon-blend-normal" viewBox="0 0 24 24" fill="none">
    <circle cx="9.5" cy="12" r="5" fill="#FCD116" stroke="var(--icon-line, #2D231B)" stroke-width="1.7"/>
    <circle cx="14.5" cy="12" r="5" fill="#00AEEF" stroke="var(--icon-line, #2D231B)" stroke-width="1.7"/>
  </symbol>
  <symbol id="icon-blend-multiply" viewBox="0 0 24 24" fill="none">
    <circle cx="9.5" cy="12" r="5" fill="#FCD116" fill-opacity="0.72" stroke="var(--icon-line, #2D231B)" stroke-width="1.7"/>
    <circle cx="14.5" cy="12" r="5" fill="#00AEEF" fill-opacity="0.65" stroke="var(--icon-line, #2D231B)" stroke-width="1.7"/>
  </symbol>
  <symbol id="icon-blend-screen" viewBox="0 0 24 24" fill="none">
    <circle cx="9.5" cy="12" r="5" fill="#FF7A1A" fill-opacity="0.65" stroke="var(--icon-line, #2D231B)" stroke-width="1.6"/>
    <circle cx="14.5" cy="12" r="5" fill="#00AEEF" fill-opacity="0.65" stroke="var(--icon-line, #2D231B)" stroke-width="1.6"/>
    <path d="m12 6.5.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8Z" fill="#FFF9D6" stroke="var(--icon-line, #2D231B)" stroke-width="1.1"/>
  </symbol>
  <symbol id="icon-theme-auto" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="12" r="8" fill="#FCD116" stroke="var(--icon-line, #2D231B)" stroke-width="1.9"/>
    <path d="M12 4a8 8 0 0 1 0 16V4Z" fill="#475896"/>
    <circle cx="12" cy="12" r="8" stroke="var(--icon-line, #2D231B)" stroke-width="1.9"/>
  </symbol>
  <symbol id="icon-theme-light" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="12" r="4.5" fill="#FCD116" stroke="var(--icon-line, #2D231B)" stroke-width="1.8"/>
    <path d="M12 3.2v2.2M12 18.6v2.2M3.2 12h2.2M18.6 12h2.2M5.8 5.8l1.6 1.6M16.6 16.6l1.6 1.6M18.2 5.8l-1.6 1.6M7.4 16.6l-1.6 1.6" stroke="var(--icon-line, #2D231B)" stroke-width="1.8" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-theme-dark" viewBox="0 0 24 24" fill="none">
    <path d="M14.5 5a7 7 0 1 0 5.5 11.3A6 6 0 0 1 14.5 5Z" fill="#475896" stroke="var(--icon-line, #2D231B)" stroke-width="1.8" stroke-linejoin="round"/>
    <circle cx="17" cy="7.5" r="1.4" fill="#FCD116"/>
    <circle cx="19.5" cy="11" r="1" fill="#FCD116"/>
  </symbol>
`;

const UI_SHARED_GRADIENTS = `
  <linearGradient id="pb-grad-crayon" x1="10" y1="38" x2="38" y2="10" gradientUnits="userSpaceOnUse">
    <stop offset="0%" stop-color="#D9452C"/>
    <stop offset="60%" stop-color="#F15B3E"/>
    <stop offset="100%" stop-color="#FF8266"/>
  </linearGradient>
  <linearGradient id="pb-grad-brush" x1="6" y1="40" x2="34" y2="12" gradientUnits="userSpaceOnUse">
    <stop offset="0%" stop-color="#C88B4B"/>
    <stop offset="100%" stop-color="#E7B574"/>
  </linearGradient>
  <linearGradient id="pb-grad-sparkle" x1="10" y1="8" x2="38" y2="36" gradientUnits="userSpaceOnUse">
    <stop offset="0%" stop-color="#FCD116"/>
    <stop offset="50%" stop-color="#FF69B4"/>
    <stop offset="100%" stop-color="#00AEEF"/>
  </linearGradient>
`;

const UI_ICON_SYMBOLS = `<defs>${UI_SHARED_GRADIENTS}${UI_TOOL_ICON_SYMBOLS}${UI_MODAL_AND_CRAFT_SYMBOLS}</defs>`;

export function getUiIconSpriteMarkup(): string {
  return UI_ICON_SYMBOLS;
}

export function mountUiIconSprite(): void {
  const sprite = document.getElementById('ui-icon-defs');
  if (sprite) {
    sprite.innerHTML = UI_ICON_SYMBOLS;
  }
}
