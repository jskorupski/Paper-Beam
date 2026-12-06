import type { ColoringPageDef } from '../../core/types';

export const SPACE_COLORING_PAGES: readonly ColoringPageDef[] = [
  {
    id: 'space-rocket',
    theme: 'space',
    title: 'Blast-Off Rocket',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Sky stars & distant ringed planet -->
        <ellipse cx="275" cy="260" rx="145" ry="38" transform="rotate(-18 275 260)"/>
        <ellipse cx="275" cy="260" rx="102" ry="20" transform="rotate(-18 275 260)"/>
        <circle cx="275" cy="260" r="80"/>
        <path d="M137 305 A145 38 -18 0 0 413 215 L372 228 A102 20 -18 0 1 178 292 Z" stroke="none"/>
        <path d="M137 305 A145 38 -18 0 0 413 215" fill="none"/>
        <path d="M178 292 A102 20 -18 0 0 372 228" fill="none"/>
        <path d="M1315 150 A110 110 0 1 0 1385 335 A84 84 0 1 1 1315 150 Z"/>
        <path d="M235 610 L256 662 L310 668 L268 704 L280 758 L235 728 L190 758 L202 704 L160 668 L214 662 Z"/>
        <path d="M1345 585 L1362 628 L1408 634 L1372 664 L1382 710 L1345 685 L1308 710 L1318 664 L1282 634 L1328 628 Z"/>
        <path d="M470 140 L482 170 L512 182 L482 194 L470 224 L458 194 L428 182 L458 170 Z"/>

        <!-- Puffy exhaust clouds behind rocket nozzle -->
        <path d="M620 960 C550 960 520 1055 595 1085 C635 1105 700 1095 725 1070 C765 1105 835 1105 875 1070 C900 1095 965 1105 1005 1085 C1080 1055 1050 960 980 960 C965 900 895 880 845 905 C820 885 780 885 755 905 C705 880 635 900 620 960 Z"/>
        <path d="M715 840 C695 920 745 995 800 1045 C855 995 905 920 885 840 Z"/>
        <path d="M755 845 C748 900 775 948 800 978 C825 948 852 900 845 845 Z"/>

        <!-- Swept striped fins behind rocket body -->
        <path d="M675 605 C565 655 495 765 495 865 L685 800 Z"/>
        <path d="M535 765 L672 720 L678 765 L510 822 Z"/>
        <path d="M925 605 C1035 655 1105 765 1105 865 L915 800 Z"/>
        <path d="M1065 765 L928 720 L922 765 L1090 822 Z"/>

        <!-- Thruster nozzle -->
        <path d="M715 785 L685 850 H915 L885 785 Z"/>

        <!-- Rocket body & separate nosecone (zero X-ray overlap) -->
        <path d="M668 330 Q800 368 932 330 C968 515 948 680 905 795 H695 C652 680 632 515 668 330 Z"/>
        <path d="M800 115 C885 205 920 270 932 330 Q800 368 668 330 C680 270 715 205 800 115 Z"/>
        <path d="M672 685 Q800 715 928 685 L916 742 Q800 770 684 742 Z"/>

        <!-- Porthole window -->
        <circle cx="800" cy="520" r="108"/>
        <circle cx="800" cy="520" r="72"/>
        <path d="M755 490 A52 52 0 0 1 810 468" fill="none"/>
      </g>`,
  },
  {
    id: 'space-robot',
    theme: 'space',
    title: 'Helper Robot',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Sky stars -->
        <path d="M235 170 L255 215 L302 222 L266 254 L276 300 L235 276 L194 300 L204 254 L168 222 L215 215 Z"/>
        <path d="M1355 180 L1373 222 L1418 228 L1384 258 L1393 302 L1355 279 L1317 302 L1326 258 L1292 228 L1337 222 Z"/>
        <circle cx="290" cy="840" r="36"/>
        <circle cx="1320" cy="820" r="42"/>

        <!-- Accordion arms behind torso -->
        <rect x="445" y="535" width="95" height="76" rx="28"/>
        <rect x="365" y="545" width="90" height="72" rx="28"/>
        <path d="M375 550 C315 510 250 535 250 580 C250 625 315 650 375 610 C340 605 320 595 320 580 C320 565 340 555 375 550 Z"/>

        <rect x="1060" y="535" width="95" height="76" rx="28" transform="rotate(-18 1107 573)"/>
        <rect x="1135" y="495" width="90" height="72" rx="28" transform="rotate(-32 1180 531)"/>
        <path d="M1200 475 C1245 415 1315 425 1330 468 C1345 510 1285 555 1225 530 C1255 515 1272 498 1265 484 C1258 470 1235 468 1200 475 Z"/>

        <!-- Legs behind torso & boots -->
        <rect x="630" y="810" width="108" height="145" rx="22"/>
        <line x1="636" y1="870" x2="732" y2="870" fill="none"/>
        <line x1="636" y1="910" x2="732" y2="910" fill="none"/>
        <rect x="862" y="810" width="108" height="145" rx="22"/>
        <line x1="868" y1="870" x2="964" y2="870" fill="none"/>
        <line x1="868" y1="910" x2="964" y2="910" fill="none"/>

        <!-- Chunky boots with soles -->
        <path d="M585 955 C585 925 615 910 650 910 H725 C750 910 765 930 765 960 V1045 H585 Z"/>
        <rect x="572" y="1025" width="206" height="42" rx="18"/>
        <path d="M835 960 C835 930 850 910 875 910 H950 C985 910 1015 925 1015 955 V1045 H835 Z"/>
        <rect x="822" y="1025" width="206" height="42" rx="18"/>

        <!-- Antenna & ear bolts behind head -->
        <rect x="784" y="155" width="32" height="80" rx="12"/>
        <circle cx="800" cy="128" r="40"/>
        <rect x="542" y="295" width="66" height="104" rx="26"/>
        <rect x="992" y="295" width="66" height="104" rx="26"/>

        <!-- Neck & torso -->
        <rect x="735" y="452" width="130" height="68" rx="18"/>
        <rect x="530" y="500" width="540" height="335" rx="54"/>
        <rect x="605" y="560" width="390" height="215" rx="28"/>
        <!-- Chest heart, dial gauge & buttons -->
        <path d="M710 630 C710 600 665 595 655 628 C645 660 710 705 710 720 C710 705 775 660 765 628 C755 595 710 600 710 630 Z"/>
        <circle cx="885" cy="642" r="52"/>
        <line x1="885" y1="642" x2="914" y2="614" fill="none"/>
        <circle cx="840" cy="730" r="22"/>
        <circle cx="905" cy="730" r="22"/>

        <!-- Head & friendly screen face -->
        <rect x="595" y="218" width="410" height="252" rx="58"/>
        <circle cx="715" cy="322" r="46"/>
        <circle cx="715" cy="322" r="20" fill="#2B241D"/>
        <circle cx="705" cy="312" r="7" stroke="none"/>
        <circle cx="885" cy="322" r="46"/>
        <circle cx="885" cy="322" r="20" fill="#2B241D"/>
        <circle cx="875" cy="312" r="7" stroke="none"/>
        <rect x="695" y="395" width="210" height="44" rx="22"/>
        <line x1="748" y1="395" x2="748" y2="439" fill="none"/>
        <line x1="800" y1="395" x2="800" y2="439" fill="none"/>
        <line x1="852" y1="395" x2="852" y2="439" fill="none"/>
      </g>`,
  },
  {
    id: 'space-saturn',
    theme: 'space',
    title: 'Saturn & Moon',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Crescent moon & cratered small moon -->
        <path d="M290 140 A145 145 0 1 0 390 385 A110 110 0 1 1 290 140 Z"/>
        <circle cx="265" cy="915" r="115"/>
        <circle cx="225" cy="885" r="32"/>
        <circle cx="305" cy="955" r="24"/>
        <circle cx="300" cy="865" r="16"/>

        <!-- Stars & mini sparkles -->
        <path d="M1320 155 L1352 222 L1426 232 L1372 282 L1385 355 L1320 320 L1255 355 L1268 282 L1214 232 L1288 222 Z"/>
        <path d="M1340 845 L1356 885 L1396 901 L1356 917 L1340 957 L1324 917 L1284 901 L1324 885 Z"/>
        <path d="M510 175 L522 205 L552 217 L522 229 L510 259 L498 229 L468 217 L498 205 Z"/>
        <circle cx="1160" cy="185" r="22"/>
        <circle cx="480" cy="1005" r="24"/>

        <!-- Saturn back ring band (before planet circle) -->
        <ellipse cx="835" cy="595" rx="460" ry="116" transform="rotate(-20 835 595)"/>
        <ellipse cx="835" cy="595" rx="285" ry="62" transform="rotate(-20 835 595)"/>

        <!-- Saturn planet sphere (occludes back ring behind planet) -->
        <circle cx="835" cy="595" r="220"/>
        <!-- Subtle cloud bands & craters on upper/lower Saturn -->
        <path d="M645 485 Q835 435 1025 485" fill="none"/>
        <path d="M665 725 Q835 685 1005 725" fill="none"/>
        <circle cx="770" cy="430" r="22"/>
        <circle cx="910" cy="755" r="28"/>

        <!-- Saturn front ring occlusion & crisp front arcs (wraps genuinely in front!) -->
        <path d="M403 752 A460 116 -20 0 0 1267 438 L1103 498 A285 62 -20 0 1 567 692 Z" stroke="none"/>
        <path d="M403 752 A460 116 -20 0 0 1267 438" fill="none"/>
        <path d="M567 692 A285 62 -20 0 0 1103 498" fill="none"/>
      </g>`,
  },
  {
    id: 'space-astronaut',
    theme: 'space',
    title: 'Space Astronaut',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Sky planets & stars -->
        <circle cx="245" cy="240" r="95"/>
        <circle cx="215" cy="215" r="24"/>
        <circle cx="280" cy="275" r="18"/>
        <path d="M500 135 L516 175 L556 191 L516 207 L500 247 L484 207 L444 191 L484 175 Z"/>
        <path d="M1370 155 L1392 204 L1444 211 L1405 246 L1415 298 L1370 272 L1325 298 L1335 246 L1296 211 L1348 204 Z"/>

        <!-- Curved moon surface at bottom -->
        <path d="M110 1085 Q800 945 1490 1085 V1110 H110 Z"/>
        <ellipse cx="330" cy="1055" rx="58" ry="18"/>
        <ellipse cx="1110" cy="1062" rx="46" ry="14"/>

        <!-- Planted flag on right -->
        <rect x="1220" y="455" width="24" height="575" rx="12"/>
        <circle cx="1232" cy="438" r="24"/>
        <path d="M1244 472 Q1340 440 1445 478 L1430 622 Q1335 588 1244 618 Z"/>
        <path d="M1340 502 L1353 534 L1388 538 L1362 560 L1369 594 L1340 576 L1311 594 L1318 560 L1292 538 L1327 534 Z"/>

        <!-- Oxygen backpack behind torso & arms -->
        <rect x="550" y="510" width="500" height="295" rx="64"/>

        <!-- Legs & moon boots -->
        <rect x="635" y="790" width="120" height="160" rx="28"/>
        <line x1="640" y1="868" x2="750" y2="868" fill="none"/>
        <rect x="845" y="790" width="120" height="160" rx="28"/>
        <line x1="850" y1="868" x2="960" y2="868" fill="none"/>

        <path d="M595 950 C595 920 625 905 660 905 H740 C760 905 772 925 772 955 V1025 H595 Z"/>
        <rect x="582" y="1008" width="204" height="38" rx="16"/>
        <path d="M828 955 C828 925 840 905 860 905 H940 C975 905 1005 920 1005 950 V1025 H828 Z"/>
        <rect x="814" y="1008" width="204" height="38" rx="16"/>

        <!-- Arms & puffy gloves behind torso shoulders -->
        <path d="M625 560 L440 450 L395 525 L595 650 Z"/>
        <circle cx="400" cy="472" r="52"/>
        <path d="M975 560 L1145 640 L1115 720 L955 645 Z"/>
        <circle cx="1148" cy="685" r="52"/>

        <!-- Spacesuit torso, belt & chest control pack -->
        <rect x="615" y="515" width="370" height="310" rx="68"/>
        <rect x="615" y="742" width="370" height="48" rx="18"/>
        <rect x="760" y="732" width="80" height="68" rx="16"/>
        <rect x="692" y="578" width="216" height="128" rx="24"/>
        <circle cx="745" cy="642" r="24"/>
        <rect x="795" y="616" width="82" height="20" rx="10"/>
        <rect x="795" y="652" width="82" height="20" rx="10"/>

        <!-- Helmet, collar & smiling face inside visor -->
        <circle cx="800" cy="340" r="188"/>
        <rect x="675" y="492" width="250" height="48" rx="24"/>
        <ellipse cx="800" cy="340" rx="138" ry="110"/>
        <path d="M748 250 Q785 225 810 258 Q838 232 858 265" fill="none"/>
        <circle cx="748" cy="332" r="18" fill="#2B241D"/>
        <circle cx="742" cy="325" r="6" stroke="none"/>
        <circle cx="852" cy="332" r="18" fill="#2B241D"/>
        <circle cx="846" cy="325" r="6" stroke="none"/>
        <path d="M758 380 Q800 416 842 380" fill="none"/>
        <path d="M695 292 A92 72 0 0 1 755 250" fill="none"/>
      </g>`,
  },
  {
    id: 'space-ufo',
    theme: 'space',
    title: 'Alien Saucer',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Sky moons & stars -->
        <circle cx="240" cy="235" r="88"/>
        <circle cx="212" cy="212" r="22"/>
        <circle cx="275" cy="265" r="16"/>
        <path d="M1345 145 A105 105 0 1 0 1425 320 A80 80 0 1 1 1345 145 Z"/>
        <path d="M225 690 L241 730 L281 746 L241 762 L225 802 L209 762 L169 746 L209 730 Z"/>
        <path d="M1365 660 L1381 700 L1421 716 L1381 732 L1365 772 L1349 732 L1309 716 L1349 700 Z"/>

        <!-- Tractor beam cleanly BEHIND saucer bottom -->
        <path d="M605 585 L415 1085 H1185 L995 585 Z"/>
        <!-- Beamed sparkles & floating mini planet inside beam -->
        <path d="M640 730 L656 765 L691 781 L656 797 L640 832 L624 797 L589 781 L624 765 Z"/>
        <path d="M965 755 L978 785 L1008 798 L978 811 L965 841 L952 811 L922 798 L952 785 Z"/>
        <path d="M800 845 L822 894 L874 901 L836 936 L846 988 L800 962 L754 988 L764 936 L726 901 L778 894 Z"/>
        <circle cx="675" cy="965" r="36"/>
        <circle cx="945" cy="985" r="28"/>
        <path d="M545 710 Q800 755 1055 710" fill="none"/>
        <path d="M485 885 Q800 935 1115 885" fill="none"/>

        <!-- Main saucer hull (hides tractor beam top cleanly) -->
        <ellipse cx="800" cy="525" rx="490" ry="125"/>
        <path d="M320 538 Q800 620 1280 538" fill="none"/>
        <!-- Saucer rim lights -->
        <circle cx="455" cy="552" r="34"/>
        <circle cx="620" cy="585" r="34"/>
        <circle cx="800" cy="596" r="34"/>
        <circle cx="980" cy="585" r="34"/>
        <circle cx="1145" cy="552" r="34"/>

        <!-- Glass dome IN FRONT of saucer back rim -->
        <path d="M555 468 C555 190 1045 190 1045 468 Q800 520 555 468 Z"/>

        <!-- Cheerful waving alien inside glass dome -->
        <path d="M700 415 L635 350" fill="none"/>
        <circle cx="622" cy="336" r="26"/>
        <path d="M900 415 L965 350" fill="none"/>
        <circle cx="978" cy="336" r="26"/>
        <path d="M715 478 C715 405 885 405 885 478 Q800 494 715 478 Z"/>
        <line x1="762" y1="262" x2="735" y2="215" fill="none"/>
        <circle cx="728" cy="202" r="20"/>
        <line x1="838" y1="262" x2="865" y2="215" fill="none"/>
        <circle cx="872" cy="202" r="20"/>
        <ellipse cx="800" cy="340" rx="108" ry="86"/>
        <circle cx="755" cy="332" r="26"/>
        <circle cx="755" cy="332" r="11" fill="#2B241D"/>
        <circle cx="845" cy="332" r="26"/>
        <circle cx="845" cy="332" r="11" fill="#2B241D"/>
        <path d="M768 380 Q800 406 832 380" fill="none"/>
      </g>`,
  },
  {
    id: 'space-solar',
    theme: 'space',
    title: 'Solar System',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Non-clipped dashed orbit arcs (planets sit on top cleanly) -->
        <path d="M485 180 A420 420 0 0 1 485 1020" fill="none" stroke-width="7" stroke-dasharray="20 22"/>
        <path d="M710 130 A670 670 0 0 1 710 1070" fill="none" stroke-width="7" stroke-dasharray="20 22"/>
        <path d="M980 105 A940 940 0 0 1 980 1095" fill="none" stroke-width="7" stroke-dasharray="20 22"/>
        <path d="M1260 110 A1180 1180 0 0 1 1260 1090" fill="none" stroke-width="7" stroke-dasharray="20 22"/>

        <!-- Sun rays behind sun circle -->
        <path d="M295 395 L328 495 H262 Z"/>
        <path d="M295 805 L328 705 H262 Z"/>
        <path d="M95 600 L195 567 V633 Z"/>
        <path d="M495 600 L395 567 V633 Z"/>
        <path d="M150 455 L235 495 L195 535 Z"/>
        <path d="M440 455 L355 495 L395 535 Z"/>
        <path d="M150 745 L235 705 L195 665 Z"/>
        <path d="M440 745 L355 705 L395 665 Z"/>
        <circle cx="295" cy="600" r="128"/>
        <circle cx="255" cy="582" r="14" fill="#2B241D"/>
        <circle cx="335" cy="582" r="14" fill="#2B241D"/>
        <path d="M262 630 Q295 658 328 630" fill="none"/>

        <!-- Sweeping comet with tail -->
        <path d="M625 225 C715 155 815 135 900 130 C830 165 780 190 735 210 C800 205 855 205 910 195 C830 235 745 255 645 268 Z"/>
        <path d="M585 182 L608 218 L648 205 L628 242 L662 268 L620 272 L615 312 L585 280 L545 292 L565 255 L535 225 L575 222 Z"/>

        <!-- Small rocky cratered planet -->
        <circle cx="540" cy="430" r="62"/>
        <circle cx="520" cy="412" r="16"/>
        <circle cx="562" cy="452" r="12"/>

        <!-- Earth-like planet & cratered moon -->
        <circle cx="730" cy="815" r="108"/>
        <path d="M652 762 C682 742 725 765 712 802 C698 835 660 832 645 805 Z"/>
        <path d="M765 775 C798 765 828 795 818 835 C808 872 765 885 745 855 C730 832 745 785 765 775 Z"/>
        <circle cx="882" cy="705" r="42"/>
        <circle cx="870" cy="692" r="11"/>
        <circle cx="896" cy="718" r="9"/>

        <!-- Textured ringed planet (painter's order ring) -->
        <ellipse cx="1055" cy="405" rx="225" ry="56" transform="rotate(-18 1055 405)"/>
        <ellipse cx="1055" cy="405" rx="145" ry="32" transform="rotate(-18 1055 405)"/>
        <circle cx="1055" cy="405" r="112"/>
        <path d="M962 350 Q1055 322 1148 350" fill="none"/>
        <path d="M975 475 Q1055 452 1135 475" fill="none"/>
        <path d="M841 475 A225 56 -18 0 0 1269 335 L1193 360 A145 32 -18 0 1 917 450 Z" stroke="none"/>
        <path d="M841 475 A225 56 -18 0 0 1269 335" fill="none"/>
        <path d="M917 450 A145 32 -18 0 0 1193 360" fill="none"/>

        <!-- Outer striped planet & mini rocket -->
        <circle cx="1310" cy="775" r="116"/>
        <path d="M1202 735 Q1310 702 1418 735" fill="none"/>
        <path d="M1200 810 Q1310 778 1420 810" fill="none"/>
        <circle cx="1310" cy="848" r="22"/>

        <path d="M1285 245 L1255 275 L1295 275 Z"/>
        <path d="M1375 245 L1405 275 L1365 275 Z"/>
        <path d="M1330 120 C1372 168 1380 232 1365 280 H1295 C1280 232 1288 168 1330 120 Z"/>
        <circle cx="1330" cy="212" r="24"/>

        <!-- Background stars -->
        <path d="M510 960 L526 998 L566 1014 L526 1030 L510 1068 L494 1030 L454 1014 L494 998 Z"/>
        <path d="M1425 480 L1437 508 L1465 520 L1437 532 L1425 560 L1413 532 L1385 520 L1413 508 Z"/>
      </g>`,
  },
];
