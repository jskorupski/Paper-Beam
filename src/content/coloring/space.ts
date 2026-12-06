import type { ColoringPageDef } from '../../core/types';

export const SPACE_COLORING_PAGES: readonly ColoringPageDef[] = [
  {
    id: 'space-rocket',
    theme: 'space',
    title: 'Blast-Off Rocket',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <path d="M800 130 C960 310 980 620 930 820 H670 C620 620 640 310 800 130 Z"/>
        <path d="M685 330 H915"/>
        <circle cx="800" cy="500" r="95"/>
        <circle cx="800" cy="500" r="52"/>
        <path d="M665 650 L510 860 L670 820 Z"/>
        <path d="M935 650 L1090 860 L930 820 Z"/>
        <path d="M710 820 L800 1070 L890 820 Z"/>
        <circle cx="320" cy="290" r="95"/>
        <circle cx="1280" cy="360" r="75"/>
      </g>`,
  },
  {
    id: 'space-robot',
    theme: 'space',
    title: 'Helper Robot',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <rect x="590" y="210" width="420" height="270" rx="50"/>
        <circle cx="800" cy="115" r="45"/>
        <rect x="785" y="160" width="30" height="50"/>
        <circle cx="715" cy="330" r="44"/>
        <circle cx="885" cy="330" r="44"/>
        <rect x="530" y="510" width="540" height="340" rx="45"/>
        <rect x="650" y="590" width="300" height="170" rx="24"/>
        <rect x="370" y="540" width="160" height="90" rx="40"/>
        <rect x="1070" y="540" width="160" height="90" rx="40"/>
        <rect x="610" y="850" width="130" height="190" rx="30"/>
        <rect x="860" y="850" width="130" height="190" rx="30"/>
      </g>`,
  },
  {
    id: 'space-saturn',
    theme: 'space',
    title: 'Saturn & Moon',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <circle cx="820" cy="600" r="230"/>
        <ellipse cx="820" cy="600" rx="460" ry="120" transform="rotate(-18 820 600)"/>
        <ellipse cx="820" cy="600" rx="370" ry="82" transform="rotate(-18 820 600)"/>
        <circle cx="290" cy="270" r="120"/>
        <circle cx="255" cy="240" r="32"/>
        <circle cx="330" cy="310" r="22"/>
        <path d="M1280 210 L1315 280 L1390 290 L1335 340 L1348 415 L1280 378 L1212 415 L1225 340 L1170 290 L1245 280 Z"/>
        <circle cx="310" cy="910" r="85"/>
      </g>`,
  },
  {
    id: 'space-astronaut',
    theme: 'space',
    title: 'Space Astronaut',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <circle cx="800" cy="350" r="200"/>
        <ellipse cx="800" cy="355" rx="135" ry="105"/>
        <rect x="610" y="550" width="380" height="310" rx="65"/>
        <rect x="700" y="620" width="200" height="120" rx="22"/>
        <rect x="420" y="575" width="190" height="95" rx="44"/>
        <rect x="990" y="575" width="190" height="95" rx="44"/>
        <rect x="625" y="860" width="140" height="200" rx="40"/>
        <rect x="835" y="860" width="140" height="200" rx="40"/>
        <circle cx="290" cy="300" r="88"/>
      </g>`,
  },
  {
    id: 'space-ufo',
    theme: 'space',
    title: 'Alien Saucer',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <path d="M560 470 C560 240 1040 240 1040 470 Z"/>
        <ellipse cx="800" cy="520" rx="470" ry="125"/>
        <ellipse cx="800" cy="400" rx="115" ry="85"/>
        <circle cx="755" cy="390" r="24"/>
        <circle cx="845" cy="390" r="24"/>
        <circle cx="520" cy="530" r="42"/>
        <circle cx="800" cy="555" r="42"/>
        <circle cx="1080" cy="530" r="42"/>
        <path d="M620 635 L490 1060 H1110 L980 635 Z"/>
        <circle cx="250" cy="240" r="78"/>
        <circle cx="1340" cy="250" r="78"/>
      </g>`,
  },
  {
    id: 'space-solar',
    theme: 'space',
    title: 'Solar System',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <circle cx="290" cy="600" r="195"/>
        <circle cx="620" cy="430" r="75"/>
        <circle cx="770" cy="780" r="105"/>
        <circle cx="1010" cy="380" r="130"/>
        <ellipse cx="1010" cy="380" rx="225" ry="60" transform="rotate(-16 1010 380)"/>
        <circle cx="1290" cy="760" r="125"/>
        <circle cx="530" cy="190" r="55"/>
        <circle cx="1360" cy="210" r="65"/>
      </g>`,
  },
];
