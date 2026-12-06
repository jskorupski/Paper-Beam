import type { ColoringPageDef } from '../../core/types';

export const ANIMALS_COLORING_PAGES: readonly ColoringPageDef[] = [
  {
    id: 'animals-puppy',
    theme: 'animals',
    title: 'Happy Puppy',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <ellipse cx="470" cy="430" rx="120" ry="200" transform="rotate(18 470 430)"/>
        <ellipse cx="1130" cy="430" rx="120" ry="200" transform="rotate(-18 1130 430)"/>
        <ellipse cx="800" cy="790" rx="250" ry="240"/>
        <circle cx="800" cy="440" r="260"/>
        <ellipse cx="800" cy="520" rx="120" ry="90"/>
        <ellipse cx="800" cy="485" rx="48" ry="34"/>
        <circle cx="690" cy="390" r="32"/>
        <circle cx="910" cy="390" r="32"/>
        <rect x="650" y="650" width="300" height="64" rx="30"/>
        <circle cx="800" cy="740" r="46"/>
        <ellipse cx="640" cy="990" rx="95" ry="60"/>
        <ellipse cx="960" cy="990" rx="95" ry="60"/>
        <path d="M1040 820 C1180 760 1230 620 1170 560 C1120 520 1070 620 1020 710 Z"/>
      </g>`,
  },
  {
    id: 'animals-kitten',
    theme: 'animals',
    title: 'Kitten in Basket',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <path d="M560 360 L490 140 L690 250 Z"/>
        <path d="M1040 360 L1110 140 L910 250 Z"/>
        <ellipse cx="800" cy="410" rx="260" ry="220"/>
        <circle cx="700" cy="380" r="32"/>
        <circle cx="900" cy="380" r="32"/>
        <path d="M775 435 L825 435 L800 468 Z"/>
        <path d="M430 620 H1170 L1080 990 H520 Z"/>
        <rect x="400" y="570" width="800" height="75" rx="35"/>
        <line x1="600" y1="645" x2="630" y2="990"/>
        <line x1="800" y1="645" x2="800" y2="990"/>
        <line x1="1000" y1="645" x2="970" y2="990"/>
        <circle cx="1220" cy="920" r="105"/>
      </g>`,
  },
  {
    id: 'animals-bunny',
    theme: 'animals',
    title: 'Bunny and Carrot',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <ellipse cx="670" cy="230" rx="68" ry="180" transform="rotate(-10 670 230)"/>
        <ellipse cx="930" cy="230" rx="68" ry="180" transform="rotate(10 930 230)"/>
        <circle cx="800" cy="490" r="195"/>
        <ellipse cx="800" cy="830" rx="220" ry="230"/>
        <ellipse cx="800" cy="840" rx="125" ry="150"/>
        <circle cx="725" cy="460" r="28"/>
        <circle cx="875" cy="460" r="28"/>
        <ellipse cx="800" cy="515" rx="34" ry="24"/>
        <path d="M1110 690 L1320 630 L1210 980 Z"/>
        <path d="M1180 650 C1150 530 1240 500 1250 630 Z"/>
        <path d="M1240 645 C1270 520 1360 540 1300 655 Z"/>
        <ellipse cx="490" cy="890" rx="80" ry="80"/>
      </g>`,
  },
  {
    id: 'animals-elephant',
    theme: 'animals',
    title: 'Splashing Elephant',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <ellipse cx="470" cy="500" rx="170" ry="220"/>
        <ellipse cx="1130" cy="500" rx="170" ry="220"/>
        <ellipse cx="800" cy="780" rx="260" ry="230"/>
        <circle cx="800" cy="480" r="220"/>
        <path d="M740 530 C740 710 640 760 560 720 C510 695 540 620 600 640 C650 655 680 600 680 520 Z"/>
        <circle cx="710" cy="430" r="28"/>
        <circle cx="890" cy="430" r="28"/>
        <path d="M510 240 C480 140 580 120 590 230 Z"/>
        <path d="M400 320 C320 260 360 180 440 240 Z"/>
        <ellipse cx="800" cy="1030" rx="420" ry="70"/>
      </g>`,
  },
  {
    id: 'animals-owl',
    theme: 'animals',
    title: 'Smiling Owl',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <rect x="160" y="870" width="1280" height="80" rx="35"/>
        <ellipse cx="1290" cy="790" rx="120" ry="60" transform="rotate(-22 1290 790)"/>
        <ellipse cx="800" cy="560" rx="270" ry="310"/>
        <path d="M550 320 L480 170 L670 250 Z"/>
        <path d="M1050 320 L1120 170 L930 250 Z"/>
        <circle cx="690" cy="440" r="105"/>
        <circle cx="910" cy="440" r="105"/>
        <circle cx="690" cy="440" r="42"/>
        <circle cx="910" cy="440" r="42"/>
        <path d="M760 500 L840 500 L800 580 Z"/>
        <ellipse cx="800" cy="710" rx="160" ry="135"/>
        <path d="M460 520 C420 670 500 790 570 760 Z"/>
        <path d="M1140 520 C1180 670 1100 790 1030 760 Z"/>
        <circle cx="290" cy="220" r="95"/>
      </g>`,
  },
  {
    id: 'animals-barn',
    theme: 'animals',
    title: 'Farmyard Barn',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <path d="M420 520 L550 260 L800 160 L1050 260 L1180 520 Z"/>
        <rect x="440" y="520" width="720" height="480"/>
        <rect x="650" y="690" width="300" height="310"/>
        <line x1="650" y1="690" x2="950" y2="1000"/>
        <line x1="950" y1="690" x2="650" y2="1000"/>
        <rect x="730" y="340" width="140" height="140" rx="12"/>
        <circle cx="1290" cy="210" r="95"/>
        <ellipse cx="260" cy="850" rx="140" ry="120"/>
        <circle cx="190" cy="730" r="78"/>
        <rect x="1180" y="760" width="260" height="240" rx="20"/>
        <ellipse cx="800" cy="1050" rx="680" ry="65"/>
      </g>`,
  },
];
