/**
 * Multicolor craft `<symbol>` sprites (`viewBox="0 0 48 48"`) for top bar,
 * Studio Tiers, primary/extra drawing tools, studio mode tabs, and Studio Box actions.
 * Uses unique gradient IDs (`pb-grad-*`) to prevent DOM sprite collisions.
 */
export const UI_TOOL_ICON_SYMBOLS = `
  <symbol id="icon-gallery" viewBox="0 0 48 48" fill="none">
    <rect x="11" y="6" width="30" height="27" rx="5" fill="#E8DCC9" stroke="#2D231B" stroke-width="2.2"/>
    <rect x="6" y="12" width="30" height="28" rx="5" fill="#FFFDF8" stroke="#2D231B" stroke-width="2.3"/>
    <circle cx="15" cy="20" r="3.4" fill="#FCD116" stroke="#2D231B" stroke-width="1.6"/>
    <path d="M9.5 34.5l7.5-8.5 5.5 5.2 4-3.8 5.5 7.1Z" fill="#3E7C67" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-sketchbook" viewBox="0 0 48 48" fill="none">
    <rect x="10" y="7" width="31" height="34" rx="6" fill="#FCE8E1" stroke="#2D231B" stroke-width="2.3"/>
    <path d="M17 7v34" stroke="#2D231B" stroke-width="2.3"/>
    <rect x="7" y="13" width="6" height="4" rx="2" fill="#D95D39" stroke="#2D231B" stroke-width="1.7"/>
    <rect x="7" y="22" width="6" height="4" rx="2" fill="#E9A825" stroke="#2D231B" stroke-width="1.7"/>
    <rect x="7" y="31" width="6" height="4" rx="2" fill="#3E7C67" stroke="#2D231B" stroke-width="1.7"/>
    <circle cx="29" cy="18.5" r="4.2" fill="#E9A825" stroke="#2D231B" stroke-width="1.7"/>
    <path d="M21 33.5c3-5.2 11.5-5.2 14.8 0" stroke="#3E7C67" stroke-width="2.8" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-plus-new" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round">
    <path d="M12 5v14M5 12h14"/>
    <circle cx="18.8" cy="5.2" r="1.7" fill="currentColor" stroke="none"/>
  </symbol>
  <symbol id="icon-undo" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M9 13 4 8.5 9 4"/>
    <path d="M4.5 8.5h10a5.2 5.2 0 0 1 0 10.4H11"/>
  </symbol>
  <symbol id="icon-redo" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="m15 13 5-4.5L15 4"/>
    <path d="M19.5 8.5h-10a5.2 5.2 0 0 0 0 10.4H13"/>
  </symbol>
  <symbol id="icon-sound-on" viewBox="0 0 48 48" fill="none">
    <path d="M22 11 12.5 19H7v10h5.5L22 37Z" fill="#E9A825" stroke="#2D231B" stroke-width="2.3" stroke-linejoin="round"/>
    <path d="M29.5 17.5a8.5 8.5 0 0 1 0 13" stroke="var(--sage, #3E7C67)" stroke-width="2.8" stroke-linecap="round"/>
    <path d="M35.5 13a14.5 14.5 0 0 1 0 22" stroke="var(--sage, #3E7C67)" stroke-width="2.8" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-sound-off" viewBox="0 0 48 48" fill="none">
    <path d="M22 11 12.5 19H7v10h5.5L22 37Z" fill="#E8DCC9" stroke="#2D231B" stroke-width="2.3" stroke-linejoin="round"/>
    <path d="m29 18 11 12M40 18 29 30" stroke="#D95D39" stroke-width="3" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-parent-lock" viewBox="0 0 48 48" fill="none">
    <path d="M16 21v-5a8 8 0 0 1 16 0v5" stroke="var(--icon-shackle, #6C5B4D)" stroke-width="3.2" stroke-linecap="round"/>
    <rect x="10" y="21" width="28" height="20" rx="5.5" fill="#F3E5C8" stroke="#2D231B" stroke-width="2.3"/>
    <circle cx="24" cy="30" r="3" fill="#2D231B" stroke="none"/>
    <path d="M24 32v4" stroke="#2D231B" stroke-width="2.4" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-tier-play" viewBox="0 0 48 48" fill="none">
    <path d="M24 40V22" stroke="var(--sage, #2B5B4A)" stroke-width="3.4" stroke-linecap="round"/>
    <path d="M24 26c0-9 7-14 15-14 0 9-6 14-15 14Z" fill="#00A86B" stroke="#2D231B" stroke-width="2.2" stroke-linejoin="round"/>
    <path d="M24 30c0-7.5-5.5-12-13-12 0 7.5 4.8 12 13 12Z" fill="#63D19E" stroke="#2D231B" stroke-width="2.2" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-tier-create" viewBox="0 0 48 48" fill="none">
    <path d="M24 8c9.5 0 16 6.2 16 14 0 5.5-4 8.5-8.5 8.5h-3c-2.2 0-3.5 1.4-3.5 3.2 0 2 1.2 3.3 1.2 4.8 0 2-1.8 3.5-4.2 3.5-8.5 0-14-6.8-14-15C8 15.8 15 8 24 8Z" fill="#FFF3D9" stroke="#2D231B" stroke-width="2.2" stroke-linejoin="round"/>
    <circle cx="16.5" cy="21" r="3.2" fill="#EE3233" stroke="#2D231B" stroke-width="1.5"/>
    <circle cx="23.5" cy="15" r="3.2" fill="#FCD116" stroke="#2D231B" stroke-width="1.5"/>
    <circle cx="31.5" cy="18.5" r="3.2" fill="#00AEEF" stroke="#2D231B" stroke-width="1.5"/>
    <circle cx="17.5" cy="30.5" r="2.8" fill="#00A86B" stroke="#2D231B" stroke-width="1.5"/>
  </symbol>
  <symbol id="icon-tier-studio" viewBox="0 0 48 48" fill="none">
    <path d="M24 6 28.4 16.6 40 17.8 31.2 25.6 33.8 37 24 31.2 14.2 37 16.8 25.6 8 17.8 19.6 16.6Z" fill="#FCD116" stroke="#2D231B" stroke-width="2.3" stroke-linejoin="round"/>
    <circle cx="24" cy="23" r="4.2" fill="#475896" stroke="#2D231B" stroke-width="1.6"/>
  </symbol>
  <symbol id="icon-color-pot" viewBox="0 0 48 48" fill="none">
    <circle cx="24" cy="24" r="18" fill="#FFFDF8" stroke="#2D231B" stroke-width="2.4"/>
    <circle cx="17" cy="17.5" r="4.6" fill="#EE3233" stroke="none"/>
    <circle cx="30" cy="16.5" r="4.6" fill="#FCD116" stroke="none"/>
    <circle cx="31" cy="29.5" r="4.6" fill="#00AEEF" stroke="none"/>
    <circle cx="18" cy="30" r="4.2" fill="#00A86B" stroke="none"/>
  </symbol>
  <symbol id="icon-studio-box" viewBox="0 0 48 48" fill="none">
    <rect x="6" y="18" width="36" height="22" rx="5" fill="#F3D8B1" stroke="#2D231B" stroke-width="2.3"/>
    <path d="M6 23h36" stroke="#2D231B" stroke-width="2.1"/>
    <rect x="9" y="9" width="9" height="14" rx="2.5" fill="#D95D39" stroke="#2D231B" stroke-width="2"/>
    <rect x="20" y="6" width="8.5" height="17" rx="2.5" fill="#3E7C67" stroke="#2D231B" stroke-width="2"/>
    <rect x="30.5" y="10" width="8.5" height="13" rx="2.5" fill="#475896" stroke="#2D231B" stroke-width="2"/>
    <rect x="19" y="26.5" width="10" height="5.5" rx="2" fill="#FCD116" stroke="#2D231B" stroke-width="1.9"/>
  </symbol>
  <symbol id="icon-tool-crayon" viewBox="0 0 48 48" fill="none">
    <g transform="rotate(-42 24 24)">
      <rect x="6" y="17" width="25" height="14" rx="3" fill="url(#pb-grad-crayon)" stroke="#2D231B" stroke-width="2.1"/>
      <rect x="11" y="17" width="16" height="14" fill="#FFF4E0" stroke="#2D231B" stroke-width="2"/>
      <path d="M13 17v14M25 17v14" stroke="#2D231B" stroke-width="2"/>
      <path d="M16.5 21.5c1.5-2 3.5 2 5 0" stroke="#D95D39" stroke-width="2" stroke-linecap="round"/>
      <path d="M16.5 26c1.5-2 3.5 2 5 0" stroke="#D95D39" stroke-width="2" stroke-linecap="round"/>
      <path d="M31 18l11 4.2c1.2.45 1.2 2.15 0 2.6L31 30Z" fill="#EE3233" stroke="#2D231B" stroke-width="2.1" stroke-linejoin="round"/>
      <path d="M32 20.5l7.5 2.5" stroke="#FFAE9E" stroke-width="1.5" stroke-linecap="round"/>
    </g>
  </symbol>
  <symbol id="icon-tool-marker" viewBox="0 0 48 48" fill="none">
    <g transform="rotate(-42 24 24)">
      <rect x="5" y="16" width="24" height="16" rx="4" fill="#FFFDF8" stroke="#2D231B" stroke-width="2.1"/>
      <rect x="9" y="16" width="12" height="16" fill="#00AEEF" stroke="#2D231B" stroke-width="2"/>
      <rect x="29" y="18.5" width="6" height="11" rx="1.5" fill="#D9CCB8" stroke="#2D231B" stroke-width="2"/>
      <path d="M35 20.5l7.5-1.5v8.5L35 27.5Z" fill="#00AEEF" stroke="#2D231B" stroke-width="2.1" stroke-linejoin="round"/>
      <path d="M11 20h8" stroke="#85DCFF" stroke-width="2" stroke-linecap="round"/>
    </g>
  </symbol>
  <symbol id="icon-tool-brush" viewBox="0 0 48 48" fill="none">
    <g transform="rotate(-42 24 24)">
      <path d="M4 21.5c0-2 2-3.5 5-3.5h15v12H9c-3 0-5-1.5-5-3.5v-5Z" fill="url(#pb-grad-brush)" stroke="#2D231B" stroke-width="2.1"/>
      <rect x="24" y="18" width="7" height="12" rx="1" fill="#D8DDE2" stroke="#2D231B" stroke-width="2"/>
      <path d="M26 18v12M29 18v12" stroke="#8B95A1" stroke-width="1.2"/>
      <path d="M31 18.5c5.5 0 11 2.2 12.8 5.5-1.8 3.3-7.3 5.5-12.8 5.5Z" fill="#3E7C67" stroke="#2D231B" stroke-width="2.1" stroke-linejoin="round"/>
      <path d="M38 20.6c2.6.8 4.6 2 5.7 3.4-1.1 1.4-3.1 2.6-5.7 3.4-.9-2.2-.9-4.6 0-6.8Z" fill="#52B797" stroke="none"/>
      <path d="M9 21.2h10" stroke="#F6D7A8" stroke-width="1.6" stroke-linecap="round"/>
    </g>
  </symbol>
  <symbol id="icon-tool-sparkle" viewBox="0 0 48 48" fill="none">
    <path d="M9 40 22 25" stroke="#C88B4B" stroke-width="5.5" stroke-linecap="round"/>
    <path d="M9 40 22 25" stroke="#2D231B" stroke-width="2" stroke-linecap="round"/>
    <path d="M26 7l3.4 8.2 8.6 1-6.5 5.8 1.9 8.5L26 26l-7.4 4.5 1.9-8.5L14 16.2l8.6-1Z" fill="url(#pb-grad-sparkle)" stroke="#2D231B" stroke-width="2" stroke-linejoin="round"/>
    <circle cx="13" cy="12" r="2.2" fill="#FCD116" stroke="#2D231B" stroke-width="1.3"/>
    <circle cx="39" cy="28" r="2.2" fill="#00AEEF" stroke="#2D231B" stroke-width="1.3"/>
    <path d="M37 10v5M34.5 12.5h5" stroke="#D95D39" stroke-width="2" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-tool-bucket" viewBox="0 0 48 48" fill="none">
    <path d="M12 20l13-11 13 13-13 13c-1.8 1.8-4.8 1.8-6.6 0l-6.4-6.4c-1.8-1.8-1.8-4.8 0-6.6Z" fill="#FFFDF8" stroke="#2D231B" stroke-width="2.1" stroke-linejoin="round"/>
    <path d="M13 21.5l12-10.5 6 6-12 10.5Z" fill="#7B4BB7" fill-opacity="0.24" stroke="none"/>
    <path d="M19 13c0-4 3-7 6-7s6 3 6 7" stroke="var(--icon-line, #2D231B)" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M36 25s6 7.5 6 11.2a6 6 0 1 1-12 0c0-3.7 6-11.2 6-11.2Z" fill="#FF69B4" stroke="#2D231B" stroke-width="2.1" stroke-linejoin="round"/>
    <ellipse cx="34.2" cy="35" rx="1.4" ry="2.6" fill="#FFD1EA" stroke="none"/>
  </symbol>
  <symbol id="icon-tool-eraser" viewBox="0 0 48 48" fill="none">
    <g transform="rotate(-35 24 24)">
      <rect x="7" y="15" width="34" height="18" rx="4.5" fill="#FF9EC7" stroke="#2D231B" stroke-width="2.1"/>
      <path d="M7 19.5c0-2.5 2-4.5 4.5-4.5H23v18H11.5C9 33 7 31 7 28.5Z" fill="#FFF3E0" stroke="#2D231B" stroke-width="2"/>
      <path d="M23 15v18" stroke="#2D231B" stroke-width="2"/>
      <path d="M27 19h10" stroke="#FFD6E8" stroke-width="2" stroke-linecap="round"/>
    </g>
    <path d="M10 38h28" stroke="#B5A186" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="4 3"/>
  </symbol>
  <symbol id="icon-tool-chalk" viewBox="0 0 48 48" fill="none">
    <g transform="rotate(-40 24 24)">
      <rect x="9" y="17" width="30" height="14" rx="3" fill="#FFF099" stroke="#2D231B" stroke-width="2.1"/>
      <rect x="13" y="17" width="14" height="14" fill="#C7A9FF" stroke="#2D231B" stroke-width="2"/>
      <path d="M36 17l4 3v8l-4 3" fill="#FFE675" stroke="#2D231B" stroke-width="2" stroke-linejoin="round"/>
    </g>
    <circle cx="38" cy="14" r="1.8" fill="#C7A9FF" stroke="none"/>
    <circle cx="41" cy="19" r="1.4" fill="#E9A825" stroke="none"/>
  </symbol>
  <symbol id="icon-tool-spray" viewBox="0 0 48 48" fill="none">
    <rect x="11" y="18" width="16" height="22" rx="4" fill="#3E7C67" stroke="#2D231B" stroke-width="2.1"/>
    <rect x="14" y="23" width="10" height="11" rx="2" fill="#FFFDF8" stroke="#2D231B" stroke-width="1.6"/>
    <path d="M15 18v-5h8v5" fill="#D8DDE2" stroke="#2D231B" stroke-width="2"/>
    <rect x="16.5" y="9" width="5" height="4" rx="1" fill="#D95D39" stroke="#2D231B" stroke-width="1.8"/>
    <circle cx="29" cy="12" r="1.8" fill="#00AEEF" stroke="none"/>
    <circle cx="34" cy="9" r="2" fill="#00AEEF" stroke="none"/>
    <circle cx="35" cy="15" r="2.2" fill="#00A86B" stroke="none"/>
    <circle cx="40" cy="12" r="1.8" fill="#FCD116" stroke="none"/>
    <circle cx="39" cy="19" r="1.5" fill="#00AEEF" stroke="none"/>
  </symbol>
  <symbol id="icon-tool-eyedropper" viewBox="0 0 48 48" fill="none">
    <g transform="rotate(-42 24 24)">
      <path d="M8 19c0-2.8 2.2-5 5-5h7v20h-7c-2.8 0-5-2.2-5-5Z" fill="#D95D39" stroke="#2D231B" stroke-width="2.1"/>
      <rect x="20" y="17" width="4" height="14" rx="1" fill="#D9CCB8" stroke="#2D231B" stroke-width="2"/>
      <path d="M24 19h13l6 5-6 5H24Z" fill="#E6F6FF" stroke="#2D231B" stroke-width="2" stroke-linejoin="round"/>
      <path d="M28 21h9l3 3-3 3h-9Z" fill="#FCD116" stroke="none"/>
    </g>
    <circle cx="39" cy="39" r="3" fill="#FCD116" stroke="#2D231B" stroke-width="1.6"/>
  </symbol>
  <symbol id="icon-tool-pattern-brush" viewBox="0 0 48 48" fill="none">
    <rect x="8" y="8" width="26" height="12" rx="4" fill="#FF7A1A" stroke="#2D231B" stroke-width="2.1"/>
    <path d="M13 8v12M21 8v12M29 8v12" stroke="#FFFDF8" stroke-width="2"/>
    <circle cx="17" cy="14" r="1.8" fill="#FCD116" stroke="none"/>
    <circle cx="25" cy="14" r="1.8" fill="#FCD116" stroke="none"/>
    <path d="M34 14h4v10H22v5" stroke="var(--icon-line, #2D231B)" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>
    <rect x="18" y="29" width="8" height="12" rx="3" fill="#C88B4B" stroke="#2D231B" stroke-width="2.1"/>
  </symbol>
  <symbol id="icon-tool-fineliner" viewBox="0 0 48 48" fill="none">
    <g transform="rotate(-42 24 24)">
      <rect x="5" y="19" width="26" height="10" rx="3" fill="var(--icon-pen-body, #3D3128)" stroke="#2D231B" stroke-width="2.1"/>
      <rect x="26" y="19" width="5" height="10" fill="#E9A825" stroke="#2D231B" stroke-width="2"/>
      <path d="M31 19l11 5-11 5Z" fill="#E8DCC9" stroke="#2D231B" stroke-width="2" stroke-linejoin="round"/>
      <circle cx="41" cy="24" r="1.8" fill="#23272F" stroke="none"/>
    </g>
  </symbol>
  <symbol id="icon-tool-smudge" viewBox="0 0 48 48" fill="none">
    <path d="M12 36c6 2 11-2 13-7" stroke="#FF69B4" stroke-width="4" stroke-linecap="round" opacity="0.6"/>
    <path d="M9 39c8 2 14-3 17-8" stroke="#00AEEF" stroke-width="3" stroke-linecap="round" opacity="0.5"/>
    <g transform="rotate(-42 24 24)">
      <path d="M8 19h23l11 5-11 5H8a4 4 0 0 1-4-4v-2a4 4 0 0 1 4-4Z" fill="#FFF5E4" stroke="#2D231B" stroke-width="2.1" stroke-linejoin="round"/>
      <path d="M27 19.5v9" stroke="#D9CCB8" stroke-width="1.8"/>
      <path d="M35 21.5 41 24l-6 2.5Z" fill="#C7A9FF" stroke="none"/>
    </g>
  </symbol>
  <symbol id="icon-mode-draw" viewBox="0 0 48 48" fill="none">
    <rect x="7" y="9" width="28" height="30" rx="5" fill="#FCF9F2" stroke="#2D231B" stroke-width="2"/>
    <path d="M12 29c4-8 10-12 16-5" stroke="#D95D39" stroke-width="3" stroke-linecap="round"/>
    <path d="M12 33c5-4 11-4 17-1" stroke="#3E7C67" stroke-width="2.6" stroke-linecap="round"/>
    <g transform="translate(6 -1) rotate(-35 28 24)">
      <rect x="20" y="19" width="16" height="8" rx="2" fill="#EE3233" stroke="#2D231B" stroke-width="1.8"/>
      <path d="m36 19.5 6 3.5-6 3.5Z" fill="#FCD116" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
    </g>
  </symbol>
  <symbol id="icon-mode-color" viewBox="0 0 48 48" fill="none">
    <path d="M6 12c0-2.2 1.8-4 4-4h14v30H10c-2.2 0-4-1.8-4-4Z" fill="#FFFDF8" stroke="#2D231B" stroke-width="2"/>
    <path d="M42 12c0-2.2-1.8-4-4-4H24v30h14c2.2 0 4-1.8 4-4Z" fill="#FCF5E5" stroke="#2D231B" stroke-width="2"/>
    <circle cx="15" cy="21" r="5" fill="#FCD116" stroke="#2D231B" stroke-width="1.7"/>
    <path d="M10 32c2-4 8-4 10 0" fill="#00A86B" stroke="#2D231B" stroke-width="1.7" stroke-linejoin="round"/>
    <path d="M28 19h9M28 25h9M28 31h6" stroke="#D95D39" stroke-width="2.4" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-mode-fold" viewBox="0 0 48 48" fill="none">
    <path d="M10 37 24 9l14 28Z" fill="#E3F2EC" stroke="#2D231B" stroke-width="2" stroke-linejoin="round"/>
    <path d="M24 9v28" stroke="#3E7C67" stroke-width="1.8" stroke-dasharray="3 2.5"/>
    <path d="m24 22 4 3-4 3-4-3Z" fill="#FFFDF8" stroke="#2D231B" stroke-width="1.6"/>
    <circle cx="35" cy="34" r="4.5" fill="#FFFDF8" stroke="#D95D39" stroke-width="2.2"/>
    <circle cx="39" cy="23" r="4.5" fill="#FFFDF8" stroke="#D95D39" stroke-width="2.2"/>
    <path d="m24 26 11 5M24 26l11-2" stroke="var(--icon-shackle, #6C5B4D)" stroke-width="2.2" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-mode-stickers" viewBox="0 0 48 48" fill="none">
    <rect x="7" y="9" width="28" height="30" rx="6" fill="#FAF4EB" stroke="#B5A186" stroke-width="2" stroke-dasharray="4 3"/>
    <path d="M25 14c3.5-4 10-2 10 3.5 0 6.2-10 12.5-10 12.5S15 23.7 15 17.5C15 12 21.5 10 25 14Z" fill="#FF69B4" stroke="#FFFFFF" stroke-width="4.5" stroke-linejoin="round"/>
    <path d="M25 14c3.5-4 10-2 10 3.5 0 6.2-10 12.5-10 12.5S15 23.7 15 17.5C15 12 21.5 10 25 14Z" fill="#FF69B4" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="m31 28 2 4.5 5 .6-3.7 3.3 1 4.8-4.3-2.5-4.3 2.5 1-4.8-3.7-3.3 5-.6Z" fill="#FCD116" stroke="#FFFFFF" stroke-width="3.2" stroke-linejoin="round"/>
    <path d="m31 28 2 4.5 5 .6-3.7 3.3 1 4.8-4.3-2.5-4.3 2.5 1-4.8-3.7-3.3 5-.6Z" fill="#FCD116" stroke="#2D231B" stroke-width="1.6" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-mode-pattern" viewBox="0 0 48 48" fill="none">
    <rect x="7" y="7" width="16" height="16" rx="4" fill="#FCE8E1" stroke="#2D231B" stroke-width="1.9"/>
    <rect x="25" y="7" width="16" height="16" rx="4" fill="#E3F2EC" stroke="#2D231B" stroke-width="1.9"/>
    <rect x="7" y="25" width="16" height="16" rx="4" fill="#FDF3D7" stroke="#2D231B" stroke-width="1.9"/>
    <rect x="25" y="25" width="16" height="16" rx="4" fill="#E9EDFA" stroke="#2D231B" stroke-width="1.9"/>
    <circle cx="15" cy="15" r="4" fill="#D95D39" stroke="none"/>
    <path d="m33 10.5 3.5 4.5-3.5 4.5-3.5-4.5Z" fill="#3E7C67" stroke="none"/>
    <path d="m15 28.5 3.5 4.5-3.5 4.5-3.5-4.5Z" fill="#E9A825" stroke="none"/>
    <circle cx="33" cy="33" r="4" fill="#475896" stroke="none"/>
  </symbol>
  <symbol id="icon-stay-inside" viewBox="0 0 48 48" fill="none">
    <rect x="6" y="8" width="28" height="32" rx="7" fill="#E3F2EC" stroke="#2D231B" stroke-width="2.6"/>
    <path d="M12 20c4-5 8 5 13 0M12 29c4-5 8 5 13 0" stroke="#D95D39" stroke-width="3.6" stroke-linecap="round"/>
    <path d="M39 9v30" stroke="#FCD116" stroke-width="5.6" stroke-linecap="round"/>
    <path d="M39 9v30" stroke="#2D231B" stroke-width="1.6" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-stay-inside-off" viewBox="0 0 48 48" fill="none">
    <rect x="6" y="8" width="28" height="32" rx="7" fill="#FCF9F2" stroke="#8A7462" stroke-width="2.4" stroke-dasharray="5 3.5"/>
    <path d="M11 30c7-11 16-11 31-6" stroke="#D95D39" stroke-width="5" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-zoom" viewBox="0 0 48 48" fill="none">
    <circle cx="21" cy="21" r="12" fill="#E6F6FF" stroke="#2D231B" stroke-width="2.6"/>
    <path d="m30 30 9.5 9.5" stroke="#C88B4B" stroke-width="5.5" stroke-linecap="round"/>
    <path d="m30 30 9.5 9.5" stroke="#2D231B" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M21 15.5v11M15.5 21h11" stroke="#3E7C67" stroke-width="2.8" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-zoom-out" viewBox="0 0 48 48" fill="none">
    <circle cx="21" cy="21" r="12" fill="#E6F6FF" stroke="#2D231B" stroke-width="2.6"/>
    <path d="m30 30 9.5 9.5" stroke="#C88B4B" stroke-width="5.5" stroke-linecap="round"/>
    <path d="m30 30 9.5 9.5" stroke="#2D231B" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M15.5 21h11" stroke="#D95D39" stroke-width="2.8" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-paper-sheet" viewBox="0 0 48 48" fill="none">
    <rect x="13" y="6" width="26" height="31" rx="5" fill="#E8D4B7" stroke="#2D231B" stroke-width="2.2"/>
    <rect x="8" y="10" width="26" height="31" rx="5" fill="#FCF9F2" stroke="#2D231B" stroke-width="2.3"/>
    <circle cx="16" cy="19" r="2.8" fill="#D95D39" stroke="none"/>
    <circle cx="23" cy="25" r="3.8" fill="#3E7C67" stroke="none"/>
    <circle cx="17" cy="32" r="4.5" fill="#E9A825" stroke="none"/>
  </symbol>
  <symbol id="icon-new-sheet" viewBox="0 0 48 48" fill="none">
    <path d="M11 6h18l9 9v25a3 3 0 0 1-3 3H11a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3Z" fill="#FFFDF8" stroke="#2D231B" stroke-width="2.4"/>
    <path d="M29 6v9h9" fill="#E8DCC9" stroke="#2D231B" stroke-width="2.2" stroke-linejoin="round"/>
    <circle cx="23" cy="28" r="8.2" fill="#3E7C67" stroke="none"/>
    <path d="M23 23.5v9M18.5 28h9" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-clear-broom" viewBox="0 0 48 48" fill="none">
    <path d="M36 8 21 23" stroke="#C88B4B" stroke-width="4.5" stroke-linecap="round"/>
    <path d="m17 19 10 10-8 9.5H10L11.5 28Z" fill="#E9A825" stroke="#2D231B" stroke-width="2.4" stroke-linejoin="round"/>
    <path d="M7 39.5h32" stroke="#B5A186" stroke-width="3" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-clear-sheet" viewBox="0 0 48 48" fill="none">
    <path d="M18 11V8.5A2.5 2.5 0 0 1 20.5 6h7A2.5 2.5 0 0 1 30 8.5V11" stroke="var(--icon-line, #2D231B)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    <rect x="8.5" y="11" width="31" height="5.5" rx="2.5" fill="#D95D39" stroke="#2D231B" stroke-width="2.3"/>
    <path d="M12.5 16.5h23l-2.4 22a3.5 3.5 0 0 1-3.5 3.1H18.4a3.5 3.5 0 0 1-3.5-3.1Z" fill="#FFFDF8" stroke="#2D231B" stroke-width="2.3" stroke-linejoin="round"/>
    <path d="M19 22.5v13M24 22.5v13M29 22.5v13" stroke="var(--icon-shackle, #6C5B4D)" stroke-width="2.5" stroke-linecap="round"/>
  </symbol>
  <symbol id="icon-addons-menu" viewBox="0 0 48 48" fill="none">
    <rect x="6" y="7" width="36" height="34" rx="8" fill="#FFFDF8" stroke="#2D231B" stroke-width="2.2"/>
    <path d="M17 13.5c2.1-2.5 5.8-1.1 5.8 2.1 0 3.7-5.8 7.3-5.8 7.3s-5.8-3.6-5.8-7.3c0-3.2 3.7-4.6 5.8-2.1Z" fill="#FF69B4" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="m32 11.5 1.8 3.8 4.2.6-3 2.9.7 4.2-3.7-2-3.7 2 .7-4.2-3-2.9 4.2-.6Z" fill="#FCD116" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M11 36.5 18.5 26.8l7.5 9.7Z" fill="#B8E4D3" stroke="#2D231B" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M18.5 27v9.5" stroke="#3E7C67" stroke-width="1.4" stroke-dasharray="2 2"/>
    <circle cx="33" cy="32.2" r="4.5" fill="#00AEEF" stroke="#2D231B" stroke-width="1.8"/>
  </symbol>
  <symbol id="icon-symmetry" viewBox="0 0 48 48" fill="none">
    <line x1="24" y1="5" x2="24" y2="43" stroke="var(--indigo-studio, #475896)" stroke-width="2.4" stroke-dasharray="4 3"/>
    <path d="M21 17c-6-6-13.5-3-13.5 4.5 0 6 6 9 13.5 4.5Z" fill="#FF69B4" stroke="#2D231B" stroke-width="2.2"/>
    <path d="M27 17c6-6 13.5-3 13.5 4.5 0 6-6 9-13.5 4.5Z" fill="#00AEEF" stroke="#2D231B" stroke-width="2.2"/>
    <path d="M21 27c-4.5 1.5-9 6-6 10.5 3 3 6 0 6-4.5Z" fill="#FCD116" stroke="#2D231B" stroke-width="2.2"/>
    <path d="M27 27c4.5 1.5 9 6 6 10.5-3 3-6 0-6-4.5Z" fill="#FCD116" stroke="#2D231B" stroke-width="2.2"/>
  </symbol>
  <symbol id="icon-shapes" viewBox="0 0 48 48" fill="none">
    <circle cx="16.5" cy="18" r="9" fill="#EE3233" stroke="#2D231B" stroke-width="2.3"/>
    <path d="m31.5 8 9.5 17H22Z" fill="#FCD116" stroke="#2D231B" stroke-width="2.3" stroke-linejoin="round"/>
    <rect x="13.5" y="25.5" width="18" height="14" rx="3.5" fill="#00A86B" stroke="#2D231B" stroke-width="2.3"/>
  </symbol>
  <symbol id="icon-layers" viewBox="0 0 48 48" fill="none">
    <path d="m24 31.5 16.5-7.5-16.5-7.5L7.5 24Z" fill="#E3F2EC" stroke="#2D231B" stroke-width="2.2" stroke-linejoin="round"/>
    <path d="m24 24 16.5-7.5L24 9 7.5 16.5Z" fill="#FCE8E1" stroke="#2D231B" stroke-width="2.2" stroke-linejoin="round"/>
    <path d="m7.5 31.5 16.5 7.5 16.5-7.5" stroke="var(--indigo-studio, #475896)" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
  </symbol>
  <symbol id="icon-drawing-to-coloring" viewBox="0 0 48 48" fill="none">
    <rect x="7" y="9" width="33" height="30" rx="5.5" fill="#FFFDF8" stroke="#2D231B" stroke-width="2.3"/>
    <path d="M12 31.5c4.5-7.5 9-7.5 13.5 0" fill="#00A86B" stroke="#2D231B" stroke-width="2"/>
    <path d="M24 9v30" stroke="#D95D39" stroke-width="2.4" stroke-dasharray="3.5 3"/>
    <circle cx="32" cy="19.5" r="3.8" fill="none" stroke="#2D231B" stroke-width="2.2"/>
    <path d="m38 7 1.8 4.2L44 13l-4.2 1.8L38 19l-1.8-4.2L32 13l4.2-1.8Z" fill="#E9A825" stroke="none"/>
  </symbol>
`;
