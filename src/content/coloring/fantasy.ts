import type { ColoringPageDef } from '../../core/types';

export const FANTASY_COLORING_PAGES: readonly ColoringPageDef[] = [
  {
    id: 'fantasy-unicorn',
    theme: 'fantasy',
    title: 'Unicorn & Rainbow',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <path d="M260 950 A540 540 0 0 1 1340 950" />
        <path d="M350 950 A450 450 0 0 1 1250 950" />
        <path d="M440 950 A360 360 0 0 1 1160 950" />
        <path d="M260 950 H440" />
        <path d="M1160 950 H1340" />
        <path d="M770 300 L820 120 L870 300 Z"/>
        <circle cx="800" cy="520" r="220"/>
        <ellipse cx="800" cy="630" rx="145" ry="95"/>
        <path d="M620 350 L560 220 L690 290 Z"/>
        <path d="M980 350 L1040 220 L910 290 Z"/>
        <circle cx="715" cy="465" r="30"/>
        <circle cx="885" cy="465" r="30"/>
        <ellipse cx="340" cy="980" rx="160" ry="85"/>
        <ellipse cx="1260" cy="980" rx="160" ry="85"/>
      </g>`,
  },
  {
    id: 'fantasy-castle',
    theme: 'fantasy',
    title: 'Fairy Castle',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <rect x="340" y="470" width="210" height="530"/>
        <rect x="1050" y="470" width="210" height="530"/>
        <rect x="550" y="540" width="500" height="460"/>
        <rect x="700" y="320" width="200" height="220"/>
        <path d="M310 470 L445 230 L580 470 Z"/>
        <path d="M1020 470 L1155 230 L1290 470 Z"/>
        <path d="M670 320 L800 100 L930 320 Z"/>
        <path d="M690 1000 V790 A110 110 0 0 1 910 790 V1000 Z"/>
        <rect x="410" y="610" width="70" height="110" rx="35"/>
        <rect x="1120" y="610" width="70" height="110" rx="35"/>
        <path d="M800 100 V40 L900 70 L800 100 Z"/>
      </g>`,
  },
  {
    id: 'fantasy-dragon',
    theme: 'fantasy',
    title: 'Friendly Baby Dragon',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <ellipse cx="780" cy="740" rx="230" ry="250"/>
        <ellipse cx="780" cy="770" rx="135" ry="170"/>
        <circle cx="780" cy="400" r="185"/>
        <path d="M660 250 L610 130 L720 215 Z"/>
        <path d="M900 250 L950 130 L840 215 Z"/>
        <path d="M560 540 C340 430 280 680 510 730 Z"/>
        <path d="M1000 540 C1220 430 1280 680 1050 730 Z"/>
        <circle cx="715" cy="370" r="30"/>
        <circle cx="845" cy="370" r="30"/>
        <path d="M1000 840 C1190 920 1340 820 1290 700 C1230 760 1130 770 1005 740 Z"/>
      </g>`,
  },
  {
    id: 'fantasy-mermaid',
    theme: 'fantasy',
    title: 'Mermaid & Seashell',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <circle cx="800" cy="320" r="140"/>
        <path d="M675 260 C660 140 940 140 925 260 C960 390 910 510 860 520 H740 C690 510 640 390 675 260 Z"/>
        <rect x="720" y="460" width="160" height="190" rx="60"/>
        <path d="M710 650 C680 860 760 990 960 980 C930 890 880 830 880 650 Z"/>
        <path d="M950 970 C1060 900 1160 950 1120 1060 C1040 1050 980 1020 950 970 Z"/>
        <path d="M950 970 C1010 1060 960 1140 870 1080 C890 1020 920 990 950 970 Z"/>
        <circle cx="340" cy="830" r="150"/>
        <circle cx="340" cy="830" r="70"/>
        <circle cx="1270" cy="310" r="75"/>
      </g>`,
  },
  {
    id: 'fantasy-mushroom',
    theme: 'fantasy',
    title: 'Fairy Mushroom House',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <path d="M360 560 C360 220 1240 220 1240 560 Z"/>
        <rect x="520" y="560" width="560" height="440" rx="40"/>
        <path d="M710 1000 V740 A90 90 0 0 1 890 740 V1000 Z"/>
        <circle cx="580" cy="400" r="75"/>
        <circle cx="840" cy="330" r="90"/>
        <circle cx="1050" cy="430" r="65"/>
        <circle cx="620" cy="740" r="65"/>
        <circle cx="980" cy="740" r="65"/>
        <ellipse cx="330" cy="950" rx="130" ry="90"/>
        <ellipse cx="1270" cy="950" rx="130" ry="90"/>
      </g>`,
  },
  {
    id: 'fantasy-pegasus',
    theme: 'fantasy',
    title: 'Starry Pegasus',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <ellipse cx="780" cy="730" rx="280" ry="180"/>
        <path d="M560 640 L480 390 L630 330 L680 580 Z"/>
        <ellipse cx="470" cy="350" rx="125" ry="90"/>
        <path d="M720 600 C740 280 1050 220 1120 420 C1020 540 880 620 720 600 Z"/>
        <rect x="570" y="880" width="75" height="170" rx="30"/>
        <rect x="900" y="880" width="75" height="170" rx="30"/>
        <ellipse cx="310" cy="920" rx="170" ry="95"/>
        <ellipse cx="1260" cy="870" rx="170" ry="95"/>
        <path d="M1260 240 L1295 315 L1375 325 L1315 380 L1330 460 L1260 420 L1190 460 L1205 380 L1145 325 L1225 315 Z"/>
      </g>`,
  },
];
