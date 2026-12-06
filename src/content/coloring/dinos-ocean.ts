import type { ColoringPageDef } from '../../core/types';

export const DINOS_OCEAN_COLORING_PAGES: readonly ColoringPageDef[] = [
  {
    id: 'dinos-bronto',
    theme: 'dinos_ocean',
    title: 'Happy Brontosaurus',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <path d="M440 720 C440 500 720 450 860 540 L940 240 C970 160 1130 170 1150 260 C1160 320 1070 340 1030 330 L960 640 C1000 770 920 870 760 870 H520 C420 870 330 820 260 720 C350 750 400 740 440 720 Z"/>
        <rect x="520" y="860" width="110" height="170" rx="30"/>
        <rect x="780" y="860" width="110" height="170" rx="30"/>
        <circle cx="620" cy="650" r="55"/>
        <circle cx="770" cy="690" r="42"/>
        <circle cx="1075" cy="235" r="24"/>
        <circle cx="290" cy="240" r="95"/>
        <rect x="180" y="1025" width="1240" height="65" rx="30"/>
      </g>`,
  },
  {
    id: 'dinos-trex',
    theme: 'dinos_ocean',
    title: 'Baby Dino Hatchling',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <path d="M510 690 L610 580 L700 680 L800 570 L900 680 L1000 580 L1090 690 C1090 920 970 1030 800 1030 C630 1030 510 920 510 690 Z"/>
        <circle cx="800" cy="395" r="195"/>
        <ellipse cx="800" cy="465" rx="125" ry="70"/>
        <circle cx="725" cy="355" r="28"/>
        <circle cx="875" cy="355" r="28"/>
        <path d="M740 205 L780 120 L820 205 Z"/>
        <path d="M840 215 L895 140 L920 230 Z"/>
        <ellipse cx="320" cy="910" rx="115" ry="75"/>
      </g>`,
  },
  {
    id: 'dinos-train',
    theme: 'dinos_ocean',
    title: 'Choo-Choo Train',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <rect x="330" y="470" width="560" height="330" rx="28"/>
        <rect x="890" y="340" width="360" height="460" rx="28"/>
        <rect x="970" y="420" width="200" height="170" rx="20"/>
        <path d="M410 470 L370 300 H540 L500 470 Z"/>
        <circle cx="460" cy="870" r="105"/>
        <circle cx="710" cy="870" r="105"/>
        <circle cx="1070" cy="850" r="125"/>
        <ellipse cx="450" cy="180" rx="120" ry="70"/>
        <ellipse cx="640" cy="150" rx="145" ry="80"/>
        <rect x="160" y="990" width="1280" height="70" rx="28"/>
      </g>`,
  },
  {
    id: 'dinos-firetruck',
    theme: 'dinos_ocean',
    title: 'Fire Truck',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <rect x="250" y="460" width="700" height="370" rx="35"/>
        <path d="M950 410 H1240 L1350 610 V830 H950 Z"/>
        <rect x="1010" y="465" width="215" height="145" rx="18"/>
        <rect x="340" y="340" width="560" height="80" rx="20"/>
        <rect x="340" y="540" width="240" height="180" rx="18"/>
        <rect x="630" y="540" width="240" height="180" rx="18"/>
        <circle cx="490" cy="875" r="115"/>
        <circle cx="1140" cy="875" r="115"/>
        <rect x="1060" y="330" width="90" height="80" rx="28"/>
      </g>`,
  },
  {
    id: 'dinos-whale',
    theme: 'dinos_ocean',
    title: 'Smiling Whale',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <path d="M270 670 C270 430 610 380 880 480 C1050 540 1160 660 1240 600 L1340 490 L1320 690 L1410 780 L1210 740 C1070 840 760 880 510 860 C350 845 270 760 270 670 Z"/>
        <ellipse cx="520" cy="790" rx="185" ry="60"/>
        <circle cx="450" cy="590" r="32"/>
        <ellipse cx="640" cy="270" rx="95" ry="60"/>
        <ellipse cx="830" cy="270" rx="95" ry="60"/>
        <rect x="140" y="920" width="1320" height="160" rx="45"/>
        <circle cx="290" cy="370" r="55"/>
      </g>`,
  },
  {
    id: 'dinos-octopus',
    theme: 'dinos_ocean',
    title: 'Coral Reef Octopus',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <circle cx="800" cy="440" r="215"/>
        <circle cx="715" cy="430" r="34"/>
        <circle cx="885" cy="430" r="34"/>
        <ellipse cx="450" cy="800" rx="120" ry="65" transform="rotate(-35 450 800)"/>
        <ellipse cx="640" cy="860" rx="70" ry="135"/>
        <ellipse cx="960" cy="860" rx="70" ry="135"/>
        <ellipse cx="1150" cy="800" rx="120" ry="65" transform="rotate(35 1150 800)"/>
        <ellipse cx="290" cy="490" rx="115" ry="70"/>
        <path d="M1190 470 L1360 390 L1360 550 Z"/>
        <circle cx="1310" cy="240" r="60"/>
      </g>`,
  },
];
