import type { ColoringPageDef } from '../../core/types';

export const EVERYDAY_COLORING_PAGES: readonly ColoringPageDef[] = [
  {
    id: 'everyday-sundae',
    theme: 'everyday',
    title: 'Ice Cream Sundae',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <circle cx="800" cy="210" r="65"/>
        <circle cx="800" cy="365" r="145"/>
        <circle cx="660" cy="520" r="145"/>
        <circle cx="940" cy="520" r="145"/>
        <path d="M510 590 H1090 L980 860 H620 Z"/>
        <rect x="740" y="860" width="120" height="140"/>
        <ellipse cx="800" cy="1015" rx="220" ry="50"/>
      </g>`,
  },
  {
    id: 'everyday-cupcake',
    theme: 'everyday',
    title: 'Birthday Cupcake',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <rect x="775" y="190" width="50" height="165" rx="18"/>
        <path d="M800 90 C840 135 840 185 800 190 C760 185 760 135 800 90 Z"/>
        <path d="M510 560 C460 340 1140 340 1090 560 Z"/>
        <ellipse cx="800" cy="560" rx="310" ry="70"/>
        <path d="M520 605 H1080 L1010 990 H590 Z"/>
        <line x1="680" y1="625" x2="705" y2="990"/>
        <line x1="800" y1="630" x2="800" y2="990"/>
        <line x1="920" y1="625" x2="895" y2="990"/>
      </g>`,
  },
  {
    id: 'everyday-cottage',
    theme: 'everyday',
    title: 'Cozy Cottage',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <path d="M410 520 L800 210 L1190 520 Z"/>
        <rect x="970" y="230" width="110" height="190"/>
        <rect x="470" y="520" width="660" height="470"/>
        <path d="M715 990 V720 A85 85 0 0 1 885 720 V990 Z"/>
        <rect x="530" y="610" width="125" height="135" rx="14"/>
        <rect x="945" y="610" width="125" height="135" rx="14"/>
        <circle cx="290" cy="220" r="95"/>
        <ellipse cx="270" cy="890" rx="125" ry="95"/>
      </g>`,
  },
  {
    id: 'everyday-dress',
    theme: 'everyday',
    title: 'Party Dress & Crown',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <path d="M620 260 L660 120 L740 190 L800 100 L860 190 L940 120 L980 260 Z"/>
        <path d="M660 330 H940 L900 540 H700 Z"/>
        <rect x="685" y="540" width="230" height="60" rx="22"/>
        <path d="M685 600 H915 L1080 1010 H520 Z"/>
        <circle cx="800" cy="435" r="48"/>
        <circle cx="670" cy="820" r="55"/>
        <circle cx="930" cy="820" r="55"/>
      </g>`,
  },
  {
    id: 'everyday-bakery',
    theme: 'everyday',
    title: 'Toy Bakery Shop',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <rect x="330" y="230" width="940" height="150" rx="22"/>
        <rect x="300" y="380" width="1000" height="110" rx="26"/>
        <rect x="360" y="490" width="880" height="510"/>
        <rect x="440" y="560" width="380" height="240" rx="20"/>
        <rect x="900" y="580" width="240" height="420" rx="18"/>
        <circle cx="560" cy="680" r="65"/>
        <circle cx="710" cy="680" r="65"/>
        <circle cx="1020" cy="700" r="55"/>
      </g>`,
  },
  {
    id: 'everyday-treehouse',
    theme: 'everyday',
    title: 'Treehouse Playground',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none">
        <rect x="700" y="610" width="200" height="420"/>
        <circle cx="500" cy="370" r="220"/>
        <circle cx="1100" cy="370" r="220"/>
        <rect x="590" y="340" width="420" height="270" rx="20"/>
        <path d="M550 340 L800 150 L1050 340 Z"/>
        <rect x="730" y="420" width="140" height="190" rx="16"/>
        <rect x="330" y="620" width="90" height="400"/>
        <path d="M900 660 L1270 1000 H1130 L900 770 Z"/>
      </g>`,
  },
];
