import type { ColoringPageDef } from '../../core/types';

export const EVERYDAY_COLORING_PAGES: readonly ColoringPageDef[] = [
  {
    id: 'everyday-sundae',
    theme: 'everyday',
    title: 'Ice Cream Sundae',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Long sundae spoon & crisp waffle wafer BEHIND scoops -->
        <path d="M475 230 C445 200 475 170 505 200 L665 390 L635 415 Z"/>
        <rect x="895" y="165" width="150" height="260" rx="22" transform="rotate(24 970 295)"/>
        <line x1="948" y1="190" x2="1055" y2="275" fill="none"/>
        <line x1="910" y1="265" x2="1025" y2="355" fill="none"/>
        <line x1="1035" y1="195" x2="885" y2="350" fill="none"/>
        <line x1="1065" y1="275" x2="925" y2="415" fill="none"/>

        <!-- Bottom two plump ice-cream scoops -->
        <circle cx="655" cy="510" r="152"/>
        <circle cx="945" cy="510" r="152"/>

        <!-- Top ice-cream scoop, dripping fudge sauce, whipped cream & cherry -->
        <circle cx="800" cy="355" r="148"/>
        <path d="M654 332 A148 148 0 0 1 946 332 C932 365 908 368 896 336 C882 302 855 312 846 362 C838 402 804 404 794 362 C784 318 752 315 742 355 C730 390 702 385 692 348 C680 315 662 348 654 332 Z"/>
        <path d="M735 215 C735 175 865 175 865 215 C845 228 755 228 735 215 Z"/>
        <circle cx="800" cy="148" r="46"/>
        <path d="M800 102 Q825 82 862 88" fill="none"/>

        <!-- Glass tulip sundae pedestal, stem & scalloped bowl IN FRONT of scoop bottoms -->
        <ellipse cx="800" cy="1032" rx="225" ry="48"/>
        <path d="M748 840 H852 L880 1022 H720 Z"/>
        <path d="M465 560 Q550 608 635 562 Q718 608 800 562 Q882 608 965 562 Q1050 608 1135 560 C1125 758 1002 862 800 862 C598 862 475 758 465 560 Z"/>
        <path d="M615 620 C625 735 675 805 730 832" fill="none"/>
        <path d="M985 620 C975 735 925 805 870 832" fill="none"/>
      </g>`,
  },
  {
    id: 'everyday-cupcake',
    theme: 'everyday',
    title: 'Birthday Cupcake',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Celebration stars -->
        <path d="M275 265 L293 308 L338 314 L304 344 L313 388 L275 366 L237 388 L246 344 L212 314 L257 308 Z"/>
        <path d="M1325 275 L1343 318 L1388 324 L1354 354 L1363 398 L1325 376 L1287 398 L1296 354 L1262 324 L1307 318 Z"/>
        <path d="M250 715 L264 748 L298 762 L264 776 L250 809 L236 776 L202 762 L236 748 Z"/>
        <path d="M1350 715 L1364 748 L1398 762 L1364 776 L1350 809 L1336 776 L1302 762 L1336 748 Z"/>

        <!-- Striped birthday candle & flame behind top swirl -->
        <rect x="768" y="200" width="64" height="150" rx="16"/>
        <line x1="768" y1="242" x2="832" y2="225" fill="none"/>
        <line x1="768" y1="286" x2="832" y2="269" fill="none"/>
        <line x1="800" y1="180" x2="800" y2="200" fill="none"/>
        <path d="M800 88 C838 130 838 178 800 182 C762 178 762 130 800 88 Z"/>

        <!-- Fluted cupcake wrapper (behind scalloped frosting edge!) -->
        <path d="M510 585 H1090 L1005 1005 Q800 1045 595 1005 Z"/>
        <line x1="635" y1="600" x2="675" y2="1018" fill="none"/>
        <line x1="745" y1="600" x2="758" y2="1024" fill="none"/>
        <line x1="855" y1="600" x2="842" y2="1024" fill="none"/>
        <line x1="965" y1="600" x2="925" y2="1018" fill="none"/>

        <!-- Swirly stacked frosting swirls IN FRONT of wrapper -->
        <path d="M510 490 C465 510 465 590 520 605 Q580 640 640 605 Q720 645 800 605 Q880 645 960 605 Q1020 640 1080 605 C1135 590 1135 510 1090 490 Z"/>
        <path d="M560 395 C515 418 525 500 595 512 Q695 535 800 512 Q905 535 1005 512 C1075 500 1085 418 1040 395 Z"/>
        <path d="M635 398 C595 360 645 275 800 275 C955 275 1005 360 965 398 Q880 430 800 408 Q720 430 635 398 Z"/>

        <!-- Sprinkles on frosting -->
        <rect x="650" y="438" width="44" height="18" rx="9" transform="rotate(-22 672 447)"/>
        <rect x="905" y="435" width="44" height="18" rx="9" transform="rotate(24 927 444)"/>
        <rect x="575" y="542" width="46" height="18" rx="9" transform="rotate(15 598 551)"/>
        <rect x="780" y="548" width="46" height="18" rx="9" transform="rotate(-12 803 557)"/>
        <rect x="975" y="538" width="46" height="18" rx="9" transform="rotate(20 998 547)"/>
        <circle cx="715" cy="348" r="16"/>
        <circle cx="885" cy="348" r="16"/>
      </g>`,
  },
  {
    id: 'everyday-cottage',
    theme: 'everyday',
    title: 'Cozy Cottage',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Sky clouds & chimney smoke curl -->
        <path d="M180 235 C148 235 135 200 165 182 C176 142 238 136 262 168 C292 148 345 168 338 205 C362 218 352 248 324 248 H195 C186 248 180 242 180 235 Z"/>
        <path d="M1260 215 C1232 215 1220 185 1246 170 C1256 135 1308 130 1330 158 C1356 140 1404 158 1398 190 C1420 202 1410 228 1384 228 H1274 C1266 228 1260 222 1260 215 Z"/>

        <!-- Smoke curls & brick chimney behind roof -->
        <circle cx="1065" cy="128" r="32"/>
        <circle cx="1032" cy="182" r="40"/>
        <rect x="965" y="232" width="110" height="190" rx="10"/>
        <rect x="950" y="212" width="140" height="36" rx="12"/>

        <!-- Garden ground & bushes -->
        <path d="M110 985 Q800 940 1490 985 V1095 H110 Z"/>
        <path d="M200 985 C145 985 130 905 185 880 C195 815 285 805 320 858 C375 835 445 880 425 945 C445 965 430 985 395 985 Z"/>
        <circle cx="245" cy="910" r="18"/>
        <circle cx="335" cy="918" r="18"/>
        <path d="M1175 985 C1155 985 1140 960 1165 940 C1145 875 1215 835 1270 858 C1305 805 1395 815 1405 880 C1460 905 1445 985 1390 985 Z"/>
        <circle cx="1255" cy="918" r="18"/>
        <circle cx="1345" cy="908" r="18"/>

        <!-- Cottage walls & foundation -->
        <rect x="445" y="515" width="710" height="475"/>
        <rect x="425" y="948" width="750" height="42" rx="14"/>

        <!-- Arched doorway & stepping stone path -->
        <path d="M712 990 V718 A88 88 0 0 1 888 718 V990 Z"/>
        <line x1="770" y1="642" x2="770" y2="990" fill="none"/>
        <line x1="830" y1="642" x2="830" y2="990" fill="none"/>
        <circle cx="852" cy="832" r="14"/>
        <ellipse cx="800" cy="1038" rx="108" ry="26"/>

        <!-- Windows & flower boxes (flowers behind planter boxes!) -->
        <rect x="505" y="595" width="145" height="145" rx="16"/>
        <line x1="577" y1="595" x2="577" y2="740" fill="none"/>
        <line x1="505" y1="667" x2="650" y2="667" fill="none"/>
        <circle cx="535" cy="735" r="20"/>
        <circle cx="577" cy="728" r="22"/>
        <circle cx="620" cy="735" r="20"/>
        <rect x="488" y="742" width="179" height="48" rx="14"/>

        <rect x="950" y="595" width="145" height="145" rx="16"/>
        <line x1="1022" y1="595" x2="1022" y2="740" fill="none"/>
        <line x1="950" y1="667" x2="1095" y2="667" fill="none"/>
        <circle cx="980" cy="735" r="20"/>
        <circle cx="1022" cy="728" r="22"/>
        <circle cx="1065" cy="735" r="20"/>
        <rect x="933" y="742" width="179" height="48" rx="14"/>

        <!-- Storybook sloped roof overhanging walls & chimney -->
        <path d="M365 545 Q590 420 800 205 Q1010 420 1235 545 H365 Z"/>
        <circle cx="800" cy="405" r="56"/>
        <line x1="800" y1="349" x2="800" y2="461" fill="none"/>
        <line x1="744" y1="405" x2="856" y2="405" fill="none"/>
      </g>`,
  },
  {
    id: 'everyday-dress',
    theme: 'everyday',
    title: 'Party Dress & Crown',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Sparkles around dress -->
        <path d="M310 410 L328 450 L368 468 L328 486 L310 526 L292 486 L252 468 L292 450 Z"/>
        <path d="M1290 410 L1308 450 L1348 468 L1308 486 L1290 526 L1272 486 L1232 468 L1272 450 Z"/>
        <path d="M295 790 L308 820 L338 833 L308 846 L295 876 L282 846 L252 833 L282 820 Z"/>
        <path d="M1305 790 L1318 820 L1348 833 L1318 846 L1305 876 L1292 846 L1262 833 L1292 820 Z"/>

        <!-- Jeweled Princess Crown above dress -->
        <path d="M620 250 L585 135 L698 195 L800 100 L902 195 L1015 135 L980 250 Z"/>
        <circle cx="585" cy="128" r="18"/>
        <circle cx="800" cy="96" r="20"/>
        <circle cx="1015" cy="128" r="18"/>
        <rect x="615" y="240" width="370" height="44" rx="16"/>
        <circle cx="710" cy="262" r="15"/>
        <circle cx="800" cy="262" r="18"/>
        <circle cx="890" cy="262" r="15"/>

        <!-- Puffed sleeves behind bodice -->
        <path d="M665 345 C585 320 520 370 538 435 C555 485 620 480 675 450 Z"/>
        <path d="M935 345 C1015 320 1080 370 1062 435 C1045 485 980 480 925 450 Z"/>

        <!-- Flared ballgown skirt & scalloped petticoat hem -->
        <path d="M685 570 H915 C1025 715 1125 875 1155 1025 Q978 1075 800 1038 Q622 1075 445 1025 C475 875 575 715 685 570 Z"/>
        <path d="M460 975 Q545 1018 630 975 Q715 1018 800 975 Q885 1018 970 975 Q1055 1018 1140 975" fill="none"/>
        <!-- Star skirt motifs -->
        <path d="M645 785 L662 824 L704 830 L673 858 L680 900 L645 878 L610 900 L617 858 L586 830 L628 824 Z"/>
        <path d="M800 715 L817 754 L859 760 L828 788 L835 830 L800 808 L765 830 L772 788 L741 760 L783 754 Z"/>
        <path d="M955 785 L972 824 L1014 830 L983 858 L990 900 L955 878 L920 900 L927 858 L896 830 L938 824 Z"/>

        <!-- Sweetheart neckline bodice & center jewel -->
        <path d="M655 345 Q725 320 800 375 Q875 320 945 345 L915 555 H685 Z"/>
        <path d="M800 422 C800 398 765 395 758 420 C752 448 800 482 800 495 C800 482 848 448 842 420 C835 395 800 398 800 422 Z"/>

        <!-- Waist sash & bow IN FRONT of waist seam -->
        <path d="M775 568 L715 715 L775 688 L792 568 Z"/>
        <path d="M825 568 L885 715 L825 688 L808 568 Z"/>
        <rect x="675" y="532" width="250" height="48" rx="18"/>
        <path d="M785 556 C725 505 685 520 685 556 C685 592 725 607 785 556 Z"/>
        <path d="M815 556 C875 505 915 520 915 556 C915 592 875 607 815 556 Z"/>
        <circle cx="800" cy="556" r="24"/>
      </g>`,
  },
  {
    id: 'everyday-bakery',
    theme: 'everyday',
    title: 'Toy Bakery Shop',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Sky cloud & sidewalk ground -->
        <path d="M180 185 C152 185 140 155 168 140 C178 106 232 100 254 130 C280 112 328 130 322 162 C344 174 334 198 308 198 H194 C186 198 180 192 180 185 Z"/>
        <rect x="130" y="1032" width="1340" height="52" rx="20"/>

        <!-- Hanging bakery signpost on left -->
        <rect x="165" y="485" width="185" height="24" rx="12"/>
        <line x1="192" y1="509" x2="192" y2="545" fill="none"/>
        <line x1="268" y1="509" x2="268" y2="545" fill="none"/>
        <rect x="152" y="545" width="155" height="145" rx="28"/>
        <path d="M185 638 C185 590 275 590 275 638 Q230 658 185 638 Z"/>
        <circle cx="230" cy="585" r="18"/>

        <!-- Bakery shop building facade & sign header -->
        <rect x="340" y="250" width="940" height="782" rx="20"/>
        <rect x="315" y="175" width="990" height="165" rx="24"/>
        <rect x="465" y="205" width="690" height="105" rx="28"/>
        <path d="M810 225 L822 248 L848 252 L829 270 L834 295 L810 282 L786 295 L791 270 L772 252 L798 248 Z"/>

        <!-- Storefront display window with tiered cake & croissants -->
        <rect x="405" y="535" width="445" height="305" rx="24"/>
        <rect x="385" y="820" width="485" height="44" rx="16"/>
        <!-- Pedestal cake inside display window -->
        <rect x="528" y="772" width="34" height="48"/>
        <rect x="475" y="754" width="140" height="22" rx="10"/>
        <rect x="488" y="688" width="114" height="66" rx="12"/>
        <rect x="508" y="632" width="74" height="56" rx="12"/>
        <circle cx="545" cy="610" r="18"/>
        <!-- Croissants on tray -->
        <rect x="670" y="792" width="145" height="28" rx="12"/>
        <path d="M685 788 C695 732 790 732 800 788 Z"/>
        <line x1="720" y1="748" x2="720" y2="788" fill="none"/>
        <line x1="765" y1="748" x2="765" y2="788" fill="none"/>

        <!-- Striped bakery door -->
        <rect x="920" y="535" width="290" height="497" rx="20"/>
        <rect x="965" y="580" width="200" height="175" rx="18"/>
        <path d="M998 635 L1045 600" fill="none"/>
        <path d="M998 675 L1075 618" fill="none"/>
        <circle cx="942" cy="795" r="13"/>
        <rect x="975" y="795" width="54" height="190" rx="12"/>
        <rect x="1040" y="795" width="54" height="190" rx="12"/>
        <rect x="1105" y="795" width="54" height="190" rx="12"/>

        <!-- Striped shop awning IN FRONT of storefront top -->
        <path d="M350 340 H505 L470 465 H295 Z"/>
        <path d="M505 340 H655 L640 465 H470 Z"/>
        <path d="M655 340 H810 V465 H640 Z"/>
        <path d="M810 340 H965 L980 465 H810 Z"/>
        <path d="M965 340 H1115 L1150 465 H980 Z"/>
        <path d="M1115 340 H1270 L1325 465 H1150 Z"/>
        <path d="M295 465 H470 A87 42 0 0 1 295 465 Z"/>
        <path d="M470 465 H640 A85 42 0 0 1 470 465 Z"/>
        <path d="M640 465 H810 A85 42 0 0 1 640 465 Z"/>
        <path d="M810 465 H980 A85 42 0 0 1 810 465 Z"/>
        <path d="M980 465 H1150 A85 42 0 0 1 980 465 Z"/>
        <path d="M1150 465 H1325 A87 42 0 0 1 1150 465 Z"/>
      </g>`,
  },
  {
    id: 'everyday-treehouse',
    theme: 'everyday',
    title: 'Treehouse Playground',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Sky clouds & meadow hill -->
        <path d="M165 205 C135 205 122 172 150 156 C160 120 218 114 240 144 C268 126 318 144 312 178 C334 190 324 218 298 218 H178 C170 218 165 212 165 205 Z"/>
        <path d="M1275 195 C1245 195 1232 162 1260 146 C1270 110 1328 104 1350 134 C1378 116 1428 134 1422 168 C1444 180 1434 208 1408 208 H1288 C1280 208 1275 202 1275 195 Z"/>
        <path d="M100 995 Q800 945 1500 995 V1100 H100 Z"/>

        <!-- Gnarled oak trunk, roots & hollow -->
        <path d="M585 1005 C645 920 672 795 672 560 H928 C928 795 955 920 1015 1005 Q920 1022 855 995 Q800 1025 745 995 Q680 1022 585 1005 Z"/>
        <ellipse cx="800" cy="805" rx="48" ry="62"/>
        <path d="M725 655 Q742 710 725 760" fill="none"/>
        <path d="M875 680 Q858 745 878 815" fill="none"/>

        <!-- Lush back scalloped oak canopy IN FRONT of upper trunk -->
        <path d="M365 565 C285 555 245 455 315 395 C295 305 390 220 485 265 C535 165 695 155 755 245 C825 145 995 155 1045 255 C1145 210 1255 295 1235 395 C1310 445 1275 555 1190 565 Z"/>

        <!-- Curvy slide cleanly attached to right platform & rope ladder on left -->
        <rect x="1150" y="875" width="28" height="125" rx="10"/>
        <path d="M980 600 C1075 600 1105 745 1190 855 C1255 940 1335 965 1430 965 V1015 C1310 1015 1215 975 1140 885 C1055 780 1030 655 955 655 Z"/>

        <line x1="465" y1="608" x2="465" y2="1005" fill="none"/>
        <line x1="565" y1="608" x2="565" y2="1005" fill="none"/>
        <rect x="448" y="665" width="134" height="24" rx="10"/>
        <rect x="448" y="745" width="134" height="24" rx="10"/>
        <rect x="448" y="825" width="134" height="24" rx="10"/>
        <rect x="448" y="905" width="134" height="24" rx="10"/>

        <!-- Treehouse cabin, gable roof, foreground leaves & deck platform -->
        <rect x="610" y="345" width="380" height="225" rx="16"/>
        <circle cx="800" cy="452" r="64"/>
        <line x1="800" y1="388" x2="800" y2="516" fill="none"/>
        <line x1="736" y1="452" x2="864" y2="452" fill="none"/>
        <path d="M555 352 L800 165 L1045 352 Z"/>

        <!-- Foreground scalloped leaf clusters framing treehouse sides -->
        <path d="M350 555 C295 545 280 475 335 445 C345 395 425 385 455 435 C500 415 555 455 535 505 C555 535 535 555 495 555 Z"/>
        <path d="M1070 555 C1030 555 1015 530 1035 502 C1018 452 1072 415 1118 435 C1148 385 1228 395 1238 445 C1292 475 1278 545 1222 555 Z"/>

        <!-- Wooden deck railing & platform -->
        <rect x="475" y="492" width="22" height="65" rx="8"/>
        <rect x="545" y="492" width="22" height="65" rx="8"/>
        <rect x="455" y="482" width="160" height="22" rx="10"/>
        <rect x="1032" y="492" width="22" height="65" rx="8"/>
        <rect x="1102" y="492" width="22" height="65" rx="8"/>
        <rect x="985" y="482" width="160" height="22" rx="10"/>
        <rect x="435" y="555" width="730" height="58" rx="18"/>
      </g>`,
  },
];
