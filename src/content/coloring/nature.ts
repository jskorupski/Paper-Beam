import type { ColoringPageDef } from '../../core/types';

export const NATURE_COLORING_PAGES: readonly ColoringPageDef[] = [
  {
    id: 'nature-sunflower',
    theme: 'nature',
    title: 'Sunflower & Bee',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <rect x="765" y="640" width="70" height="450" rx="30"/>
        <ellipse cx="630" cy="860" rx="135" ry="65" transform="rotate(-24 630 860)"/>
        <ellipse cx="970" cy="820" rx="135" ry="65" transform="rotate(24 970 820)"/>
        <circle cx="800" cy="430" r="145"/>
        <ellipse cx="800" cy="195" rx="68" ry="105"/>
        <ellipse cx="800" cy="665" rx="68" ry="105"/>
        <ellipse cx="565" cy="430" rx="105" ry="68"/>
        <ellipse cx="1035" cy="430" rx="105" ry="68"/>
        <ellipse cx="635" cy="265" rx="90" ry="65" transform="rotate(45 635 265)"/>
        <ellipse cx="965" cy="265" rx="90" ry="65" transform="rotate(-45 965 265)"/>
        <ellipse cx="635" cy="595" rx="90" ry="65" transform="rotate(-45 635 595)"/>
        <ellipse cx="965" cy="595" rx="90" ry="65" transform="rotate(45 965 595)"/>
        <ellipse cx="1270" cy="280" rx="95" ry="70"/>
        <ellipse cx="1270" cy="185" rx="55" ry="60"/>
      </g>`,
  },
  {
    id: 'nature-rainbow',
    theme: 'nature',
    title: 'Smiling Rainbow',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <path d="M240 820 A560 560 0 0 1 1360 820"/>
        <path d="M350 820 A450 450 0 0 1 1250 820"/>
        <path d="M460 820 A340 340 0 0 1 1140 820"/>
        <path d="M570 820 A230 230 0 0 1 1030 820"/>
        <line x1="240" y1="820" x2="570" y2="820"/>
        <line x1="1030" y1="820" x2="1360" y2="820"/>
        <ellipse cx="390" cy="870" rx="200" ry="120"/>
        <ellipse cx="1210" cy="870" rx="200" ry="120"/>
        <circle cx="800" cy="200" r="105"/>
      </g>`,
  },
  {
    id: 'nature-butterfly',
    theme: 'nature',
    title: 'Butterfly Garden',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <ellipse cx="800" cy="570" rx="55" ry="230"/>
        <circle cx="800" cy="300" r="65"/>
        <path d="M745 450 C520 180 260 270 360 530 C440 620 670 590 745 550 Z"/>
        <path d="M855 450 C1080 180 1340 270 1240 530 C1160 620 930 590 855 550 Z"/>
        <path d="M745 600 C510 590 360 800 540 900 C650 920 740 760 745 660 Z"/>
        <path d="M855 600 C1090 590 1240 800 1060 900 C950 920 860 760 855 660 Z"/>
        <circle cx="520" cy="430" r="75"/>
        <circle cx="1080" cy="430" r="75"/>
        <circle cx="570" cy="760" r="55"/>
        <circle cx="1030" cy="760" r="55"/>
      </g>`,
  },
  {
    id: 'nature-autumn',
    theme: 'nature',
    title: 'Autumn Tree & Hedgehog',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <rect x="680" y="560" width="160" height="440"/>
        <circle cx="760" cy="360" r="240"/>
        <circle cx="530" cy="430" r="170"/>
        <circle cx="990" cy="430" r="170"/>
        <ellipse cx="1180" cy="890" rx="185" ry="115"/>
        <ellipse cx="1290" cy="915" rx="85" ry="65"/>
        <ellipse cx="320" cy="900" rx="95" ry="60"/>
        <rect x="180" y="1000" width="1240" height="75" rx="35"/>
      </g>`,
  },
  {
    id: 'nature-snowman',
    theme: 'nature',
    title: 'Snowman & Pine Tree',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <circle cx="620" cy="830" r="185"/>
        <circle cx="620" cy="550" r="135"/>
        <circle cx="620" cy="335" r="105"/>
        <rect x="540" y="130" width="160" height="105" rx="15"/>
        <rect x="495" y="220" width="250" height="36" rx="16"/>
        <rect x="520" y="420" width="200" height="55" rx="22"/>
        <path d="M620 350 L725 375 L620 398 Z"/>
        <path d="M1140 240 L1320 520 H960 Z"/>
        <path d="M1140 440 L1360 760 H920 Z"/>
        <rect x="1095" y="760" width="90" height="230"/>
        <rect x="160" y="990" width="1280" height="90" rx="40"/>
      </g>`,
  },
  {
    id: 'nature-picnic',
    theme: 'nature',
    title: 'Spring Meadow',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <circle cx="290" cy="230" r="115"/>
        <ellipse cx="620" cy="240" rx="160" ry="85"/>
        <ellipse cx="1180" cy="270" rx="180" ry="90"/>
        <path d="M120 790 C460 660 1120 660 1480 790 V1080 H120 Z"/>
        <rect x="530" y="770" width="540" height="240" rx="20"/>
        <rect x="690" y="640" width="220" height="130" rx="25"/>
        <circle cx="310" cy="700" r="72"/>
        <circle cx="1290" cy="710" r="72"/>
      </g>`,
  },
];
