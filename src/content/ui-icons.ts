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
    <circle cx="12" cy="12" r="8" fill="#E9EDFA" stroke="var(--indigo-studio, #475896)" stroke-width="1.6"/>
    <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4" stroke="#475896" stroke-width="1.7" stroke-linecap="round"/>
    <circle cx="12" cy="12" r="3" fill="#E9A825" stroke="#2D231B" stroke-width="1.6"/>
  </symbol>
  <symbol id="icon-sym-pinwheel" viewBox="0 0 24 24" fill="none">
    <path d="M12 12V4a4 4 0 0 1 4 4Z" fill="#EE3233" stroke="#2D231B" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M12 12h8a4 4 0 0 1-4 4Z" fill="#FCD116" stroke="#2D231B" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M12 12v8a4 4 0 0 1-4-4Z" fill="#00AEEF" stroke="#2D231B" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M12 12H4a4 4 0 0 1 4-4Z" fill="#00A86B" stroke="#2D231B" stroke-width="1.6" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-sym-spiral" viewBox="0 0 24 24" fill="none">
    <path d="M12 12a1 1 0 0 1 2 0 3 3 0 0 1-6 0 5 5 0 0 1 10 0 7 7 0 0 1-14 0 9 9 0 0 1 16-5.5" stroke="var(--icon-spiral, #7B4BB7)" stroke-width="2.3" stroke-linecap="round"/>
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
    <circle cx="12" cy="12" r="7.5" fill="#FF69B4" stroke="#2D231B" stroke-width="2"/>
  </symbol>
  <symbol id="icon-sticker-sparkle" viewBox="0 0 24 24" fill="none">
    <path d="M12 3 14 9l6 2-6 2-2 6-2-6-6-2 6-2Z" fill="#FCD116" stroke="#2D231B" stroke-width="1.9" stroke-linejoin="round"/>
    <circle cx="18.5" cy="18.5" r="1.4" fill="#00AEEF" stroke="none"/>
  </symbol>
  <symbol id="icon-sticker-holo" viewBox="0 0 24 24" fill="none">
    <polygon points="12 3 19.8 7.5 19.8 16.5 12 21 4.2 16.5 4.2 7.5" fill="#C7A9FF" stroke="#2D231B" stroke-width="1.9" stroke-linejoin="round"/>
    <path d="M12 3v18M4.2 7.5 19.8 16.5M19.8 7.5 4.2 16.5" stroke="#FFFDF8" stroke-width="1.6" opacity="0.8"/>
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
