import type { ColoringPageDef } from '../../core/types';

export const DINOS_OCEAN_COLORING_PAGES: readonly ColoringPageDef[] = [
  {
    id: 'dinos-bronto',
    theme: 'dinos_ocean',
    title: 'Happy Brontosaurus',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Prehistoric sky clouds, volcano & palm tree in background -->
        <path d="M170 235 C140 235 125 200 155 182 C165 142 225 135 250 168 C280 148 335 168 330 205 C355 218 345 252 315 252 H185 C175 252 170 245 170 235 Z"/>
        <path d="M520 190 C495 190 482 160 508 145 C518 112 568 106 588 134 C612 118 655 134 652 165 C672 176 664 205 640 205 H532 C525 205 520 198 520 190 Z"/>

        <!-- Volcano smoke puff & cone -->
        <path d="M235 450 C205 445 195 405 225 385 C225 345 275 330 305 358 C335 335 385 358 378 398 C402 415 390 455 358 455 Z"/>
        <path d="M135 965 L250 515 Q300 532 350 515 L465 965 Z"/>
        <path d="M242 548 L268 595 L300 555 L332 595 L358 548" fill="none"/>

        <!-- Prehistoric palm tree on right -->
        <path d="M1335 975 Q1315 725 1365 520 L1412 528 Q1375 725 1395 975 Z"/>
        <path d="M1372 525 C1295 445 1190 465 1155 535 C1225 515 1300 520 1372 525 Z"/>
        <path d="M1378 522 C1315 410 1235 370 1170 395 C1245 430 1310 470 1378 522 Z"/>
        <path d="M1388 520 C1385 405 1445 355 1500 375 C1460 420 1425 468 1388 520 Z"/>
        <path d="M1392 525 C1450 455 1505 475 1505 545 C1465 520 1428 518 1392 525 Z"/>

        <!-- Rolling prehistoric meadow ground -->
        <path d="M100 965 Q800 905 1500 965 V1095 H100 Z"/>

        <!-- Back legs & dorsal spine plates behind dino body -->
        <rect x="460" y="775" width="96" height="205" rx="34"/>
        <rect x="700" y="775" width="96" height="205" rx="34"/>
        <path d="M485 555 L505 475 L565 525 Z"/>
        <path d="M565 515 L605 435 L655 495 Z"/>
        <path d="M655 495 L705 425 L750 495 Z"/>
        <path d="M750 500 L805 440 L835 515 Z"/>

        <!-- Brontosaurus body, sweeping tail, long neck & friendly head -->
        <path d="M405 705 C425 505 715 445 855 545 L930 235 C958 145 1135 150 1155 245 C1168 310 1090 345 1035 330 L965 655 C1000 785 910 865 755 865 H485 C355 865 245 805 170 695 C265 735 345 730 405 705 Z"/>
        <!-- Spots on body (behind foreground legs) -->
        <circle cx="575" cy="645" r="50"/>
        <circle cx="715" cy="685" r="40"/>
        <circle cx="480" cy="735" r="32"/>
        <!-- Face details -->
        <circle cx="1072" cy="222" r="24"/>
        <circle cx="1076" cy="220" r="10" fill="#2B241D"/>
        <circle cx="1072" cy="215" r="4" stroke="none"/>
        <path d="M1045 282 Q1095 305 1135 275" fill="none"/>

        <!-- Foreground chunky legs overlapping belly bottom -->
        <rect x="515" y="795" width="110" height="215" rx="38"/>
        <rect x="765" y="795" width="110" height="215" rx="38"/>
        <path d="M528 990 A18 18 0 0 1 564 990" fill="none"/>
        <path d="M576 990 A18 18 0 0 1 612 990" fill="none"/>
        <path d="M778 990 A18 18 0 0 1 814 990" fill="none"/>
        <path d="M826 990 A18 18 0 0 1 862 990" fill="none"/>
      </g>`,
  },
  {
    id: 'dinos-trex',
    theme: 'dinos_ocean',
    title: 'Baby Dino Hatchling',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Prehistoric meadow & ferns behind egg -->
        <path d="M110 985 Q800 925 1490 985 V1100 H110 Z"/>
        <path d="M235 980 C165 890 135 785 180 715 C225 775 245 875 265 980 Z"/>
        <path d="M275 980 C245 865 260 740 325 695 C345 775 330 885 310 980 Z"/>
        <path d="M1325 980 C1305 875 1295 775 1335 705 C1390 760 1395 870 1365 980 Z"/>
        <path d="M1368 980 C1395 885 1435 805 1480 775 C1495 845 1455 925 1405 980 Z"/>

        <!-- Cute head crests & tiny arms behind baby dino head/body -->
        <path d="M720 210 L758 115 L805 198 Z"/>
        <path d="M825 205 L885 125 L910 222 Z"/>
        <path d="M625 525 C555 505 520 540 538 582 C552 612 605 605 645 580 Z"/>
        <path d="M975 525 C1045 505 1080 540 1062 582 C1048 612 995 605 955 580 Z"/>

        <!-- Baby dino torso & head (sits inside egg!) -->
        <ellipse cx="800" cy="640" rx="225" ry="205"/>
        <circle cx="800" cy="375" r="192"/>
        <ellipse cx="800" cy="445" rx="122" ry="66"/>
        <circle cx="722" cy="338" r="34"/>
        <circle cx="726" cy="338" r="15" fill="#2B241D"/>
        <circle cx="718" cy="330" r="6" stroke="none"/>
        <circle cx="878" cy="338" r="34"/>
        <circle cx="882" cy="338" r="15" fill="#2B241D"/>
        <circle cx="874" cy="330" r="6" stroke="none"/>
        <circle cx="765" cy="422" r="10" fill="#2B241D"/>
        <circle cx="835" cy="422" r="10" fill="#2B241D"/>
        <path d="M745 462 Q800 502 855 462" fill="none"/>
        <circle cx="655" cy="415" r="24"/>
        <circle cx="945" cy="415" r="24"/>

        <!-- Foreground zig-zag cracked bottom shell AFTER dino body -->
        <path d="M490 655 L595 562 L695 662 L800 555 L905 662 L1005 562 L1110 655 C1110 915 985 1040 800 1040 C615 1040 490 915 490 655 Z"/>
        <path d="M720 715 L770 795 L735 865 L785 925" fill="none"/>
        <circle cx="625" cy="835" r="38"/>
        <circle cx="955" cy="795" r="46"/>
        <circle cx="890" cy="930" r="28"/>
      </g>`,
  },
  {
    id: 'dinos-train',
    theme: 'dinos_ocean',
    title: 'Choo-Choo Train',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Puffing smoke clouds & sky sun -->
        <circle cx="1365" cy="205" r="78"/>
        <path d="M765 205 C715 205 695 145 745 122 C768 82 848 82 872 122 C922 145 902 205 852 205 Z"/>
        <path d="M565 235 C525 235 508 188 548 170 C568 135 632 135 652 170 C692 188 675 235 635 235 Z"/>
        <path d="M415 282 C382 282 370 245 402 230 C416 202 468 202 482 230 C514 245 502 282 468 282 Z"/>

        <!-- Railroad track ties & steel rail -->
        <rect x="195" y="1015" width="75" height="65" rx="12"/>
        <rect x="345" y="1015" width="75" height="65" rx="12"/>
        <rect x="495" y="1015" width="75" height="65" rx="12"/>
        <rect x="645" y="1015" width="75" height="65" rx="12"/>
        <rect x="795" y="1015" width="75" height="65" rx="12"/>
        <rect x="945" y="1015" width="75" height="65" rx="12"/>
        <rect x="1095" y="1015" width="75" height="65" rx="12"/>
        <rect x="1245" y="1015" width="75" height="65" rx="12"/>
        <rect x="115" y="982" width="1370" height="44" rx="18"/>

        <!-- Cowcatcher, chassis, smokestack & steam dome behind main engine -->
        <path d="M340 725 L165 925 H355 V725 Z"/>
        <line x1="255" y1="825" x2="345" y2="825" fill="none"/>
        <line x1="210" y1="875" x2="345" y2="875" fill="none"/>
        <rect x="310" y="765" width="975" height="92" rx="22"/>
        <path d="M405 495 L370 315 H535 L500 495 Z"/>
        <rect x="355" y="295" width="195" height="36" rx="16"/>
        <path d="M625 490 C625 395 755 395 755 490 Z"/>

        <!-- Boiler, brass bands, headlamp & cab -->
        <rect x="330" y="475" width="560" height="325" rx="38"/>
        <rect x="545" y="475" width="38" height="325"/>
        <rect x="765" y="475" width="38" height="325"/>
        <rect x="280" y="515" width="54" height="105" rx="18"/>
        <circle cx="425" cy="605" r="46"/>
        <path d="M398 665 Q425 692 452 665" fill="none"/>

        <!-- Cab & roof overhang -->
        <rect x="880" y="330" width="375" height="470" rx="26"/>
        <rect x="850" y="285" width="435" height="58" rx="26"/>
        <rect x="965" y="405" width="205" height="175" rx="22"/>
        <rect x="955" y="625" width="225" height="115" rx="18"/>

        <!-- Spoked wheels IN FRONT of chassis & cab -->
        <circle cx="455" cy="875" r="105"/>
        <circle cx="455" cy="875" r="68"/>
        <line x1="387" y1="875" x2="523" y2="875" fill="none"/>
        <line x1="455" y1="807" x2="455" y2="943" fill="none"/>
        <line x1="407" y1="827" x2="503" y2="923" fill="none"/>
        <line x1="503" y1="827" x2="407" y2="923" fill="none"/>

        <circle cx="695" cy="875" r="105"/>
        <circle cx="695" cy="875" r="68"/>
        <line x1="627" y1="875" x2="763" y2="875" fill="none"/>
        <line x1="695" y1="807" x2="695" y2="943" fill="none"/>
        <line x1="647" y1="827" x2="743" y2="923" fill="none"/>
        <line x1="743" y1="827" x2="647" y2="923" fill="none"/>

        <circle cx="1065" cy="855" r="125"/>
        <circle cx="1065" cy="855" r="84"/>
        <line x1="981" y1="855" x2="1149" y2="855" fill="none"/>
        <line x1="1065" y1="771" x2="1065" y2="939" fill="none"/>
        <line x1="1006" y1="796" x2="1124" y2="914" fill="none"/>
        <line x1="1124" y1="796" x2="1006" y2="914" fill="none"/>

        <!-- Connecting rod & hubcaps in front of spokes -->
        <rect x="440" y="852" width="640" height="36" rx="18"/>
        <circle cx="455" cy="870" r="28"/>
        <circle cx="695" cy="870" r="28"/>
        <circle cx="1065" cy="862" r="34"/>
      </g>`,
  },
  {
    id: 'dinos-firetruck',
    theme: 'dinos_ocean',
    title: 'Fire Truck',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Sky clouds & road surface -->
        <path d="M185 235 C150 235 135 198 168 180 C180 138 245 132 270 165 C302 145 358 166 352 204 C378 218 368 252 336 252 H200 C190 252 185 245 185 235 Z"/>
        <path d="M1265 215 C1235 215 1222 182 1250 166 C1260 130 1318 125 1340 154 C1368 136 1418 154 1412 188 C1435 200 1425 230 1398 230 H1278 C1270 230 1265 224 1265 215 Z"/>
        <rect x="115" y="995" width="1370" height="80" rx="28"/>

        <!-- Ladder on roof BEHIND light bar & cab top -->
        <rect x="295" y="315" width="765" height="80" rx="20"/>
        <rect x="295" y="340" width="765" height="30"/>
        <rect x="360" y="315" width="26" height="80"/>
        <rect x="465" y="315" width="26" height="80"/>
        <rect x="570" y="315" width="26" height="80"/>
        <rect x="675" y="315" width="26" height="80"/>
        <rect x="780" y="315" width="26" height="80"/>
        <rect x="885" y="315" width="26" height="80"/>

        <!-- Rear hose & locker body + cab -->
        <rect x="180" y="750" width="65" height="85" rx="20"/>
        <rect x="225" y="445" width="745" height="405" rx="34"/>
        <!-- Rolled hose compartment -->
        <rect x="295" y="515" width="285" height="235" rx="24"/>
        <rect x="330" y="555" width="185" height="48" rx="24"/>
        <rect x="330" y="608" width="185" height="48" rx="24"/>
        <rect x="330" y="661" width="185" height="48" rx="24"/>
        <rect x="515" y="620" width="44" height="32" rx="10"/>
        <!-- Equipment shutter locker -->
        <rect x="620" y="515" width="280" height="235" rx="24"/>
        <line x1="645" y1="575" x2="875" y2="575" fill="none"/>
        <line x1="645" y1="632" x2="875" y2="632" fill="none"/>
        <line x1="645" y1="689" x2="875" y2="689" fill="none"/>

        <!-- Cab & window -->
        <path d="M970 390 H1255 L1385 595 V850 H970 Z"/>
        <path d="M1025 450 H1218 L1305 595 H1025 Z"/>
        <rect x="1030" y="655" width="70" height="26" rx="12"/>
        <rect x="1340" y="745" width="78" height="88" rx="22"/>
        <circle cx="1352" cy="685" r="30"/>

        <!-- Flashing siren light bar IN FRONT of ladder end -->
        <rect x="1035" y="312" width="115" height="82" rx="32"/>
        <line x1="1092" y1="278" x2="1092" y2="232" fill="none"/>
        <line x1="1035" y1="292" x2="998" y2="255" fill="none"/>
        <line x1="1150" y1="292" x2="1187" y2="255" fill="none"/>

        <!-- Chunky foreground wheels & hubcaps -->
        <circle cx="485" cy="875" r="122"/>
        <circle cx="485" cy="875" r="74"/>
        <circle cx="485" cy="875" r="32"/>
        <circle cx="1145" cy="875" r="122"/>
        <circle cx="1145" cy="875" r="74"/>
        <circle cx="1145" cy="875" r="32"/>
      </g>`,
  },
  {
    id: 'dinos-whale',
    theme: 'dinos_ocean',
    title: 'Smiling Whale',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Sky sun, clouds & sailboat on distant horizon -->
        <circle cx="215" cy="200" r="72"/>
        <line x1="215" y1="95" x2="215" y2="115" fill="none"/>
        <line x1="215" y1="285" x2="215" y2="305" fill="none"/>
        <line x1="110" y1="200" x2="130" y2="200" fill="none"/>
        <line x1="300" y1="200" x2="320" y2="200" fill="none"/>
        <line x1="142" y1="127" x2="158" y2="143" fill="none"/>
        <line x1="272" y1="257" x2="288" y2="273" fill="none"/>
        <line x1="288" y1="127" x2="272" y2="143" fill="none"/>
        <line x1="158" y1="257" x2="142" y2="273" fill="none"/>

        <path d="M980 225 C948 225 935 190 965 174 C976 136 1034 130 1058 160 C1086 142 1138 160 1132 196 C1155 208 1146 238 1118 238 H995 C986 238 980 232 980 225 Z"/>

        <!-- Sailboat riding back wave -->
        <rect x="1285" y="295" width="22" height="290" rx="10"/>
        <path d="M1296 310 L1145 550 H1296 Z"/>
        <path d="M1308 335 L1435 550 H1308 Z"/>
        <path d="M1115 570 H1470 L1415 675 H1170 Z"/>

        <!-- Distant ocean horizon behind whale -->
        <path d="M100 660 Q320 600 540 660 T980 660 T1500 660 V1100 H100 Z"/>

        <!-- Water fountain spout & drops behind whale back -->
        <path d="M605 460 C600 325 510 250 420 270 C470 305 540 345 558 465 Z"/>
        <path d="M615 460 C620 325 710 250 800 270 C750 305 680 345 662 465 Z"/>
        <path d="M395 190 C365 235 375 268 405 268 C435 268 445 235 395 190 Z"/>
        <path d="M825 190 C775 235 785 268 815 268 C845 268 855 235 825 190 Z"/>
        <path d="M610 175 C575 235 585 280 610 280 C635 280 645 235 610 175 Z"/>

        <!-- Joyful smiling whale -->
        <path d="M235 675 C235 435 575 375 845 485 C1015 555 1135 670 1235 595 L1335 470 L1320 680 L1425 780 L1215 735 C1070 845 755 885 495 865 C330 850 235 765 235 675 Z"/>
        <!-- Belly & pectoral fin -->
        <path d="M285 755 Q520 695 755 775 Q540 875 285 755 Z"/>
        <path d="M605 720 C675 765 735 855 680 895 C630 925 565 865 555 785 Z"/>
        <!-- Eye & smile -->
        <circle cx="430" cy="595" r="32"/>
        <circle cx="434" cy="595" r="14" fill="#2B241D"/>
        <circle cx="426" cy="587" r="5" stroke="none"/>
        <path d="M275 685 Q365 725 465 682" fill="none"/>

        <!-- Foreground rolling ocean waves overlapping whale belly! -->
        <path d="M100 845 Q240 765 380 845 T660 845 T940 845 T1220 845 T1500 845 V1100 H100 Z"/>
        <path d="M100 965 Q275 895 450 965 T800 965 T1150 965 T1500 965 V1100 H100 Z"/>
        <path d="M280 915 Q325 895 365 920" fill="none"/>
        <path d="M845 920 Q890 900 930 925" fill="none"/>
      </g>`,
  },
  {
    id: 'dinos-octopus',
    theme: 'dinos_ocean',
    title: 'Coral Reef Octopus',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <!-- Ocean bubbles -->
        <circle cx="440" cy="235" r="46"/>
        <path d="M418 220 A24 24 0 0 1 445 202" fill="none"/>
        <circle cx="525" cy="145" r="28"/>
        <circle cx="1165" cy="220" r="42"/>
        <path d="M1145 206 A22 22 0 0 1 1170 190" fill="none"/>
        <circle cx="1095" cy="135" r="24"/>

        <!-- Branching coral & sea plants -->
        <path d="M180 1005 V760 C135 735 120 665 155 645 C185 628 205 685 215 725 V585 C215 540 265 540 265 585 V695 C295 660 345 660 355 695 C365 735 305 765 265 795 V1005 Z"/>
        <path d="M1265 1005 V745 C1215 715 1205 645 1245 630 C1280 618 1295 675 1305 710 V545 C1305 498 1358 498 1358 545 V675 C1395 635 1455 645 1455 688 C1455 732 1390 765 1358 795 V1005 Z"/>

        <!-- Sandy ocean seabed -->
        <path d="M100 995 Q800 920 1500 995 V1105 H100 Z"/>

        <!-- Smiling Starfish on seabed -->
        <path d="M1280 835 L1315 910 L1395 920 L1335 975 L1352 1055 L1280 1015 L1208 1055 L1225 975 L1165 920 L1245 910 Z"/>
        <circle cx="1262" cy="942" r="9" fill="#2B241D"/>
        <circle cx="1298" cy="942" r="9" fill="#2B241D"/>
        <path d="M1264 972 Q1280 988 1296 972" fill="none"/>

        <!-- Back pair of curvy octopus tentacles (#1 & #6) -->
        <path d="M625 530 C505 510 405 570 375 670 C350 755 435 815 495 755 C520 730 500 688 465 698 C442 705 435 675 458 645 C492 602 565 595 645 608 Z"/>
        <path d="M975 530 C1095 510 1195 570 1225 670 C1250 755 1165 815 1105 755 C1080 730 1100 688 1135 698 C1158 705 1165 675 1142 645 C1108 602 1035 595 955 608 Z"/>

        <!-- Unified seamless baby octopus head + 4 front curvy tentacles (#2, #3, #4, #5) -->
        <path d="M800 185 C965 185 1050 325 1010 475 C990 545 1045 615 1098 675 C1162 748 1152 868 1068 898 C1008 920 968 865 1002 822 C1022 796 1062 818 1052 842 C1078 820 1072 752 1012 700 C965 660 935 632 915 618 C915 695 948 788 938 868 C928 948 865 992 825 956 C795 928 815 882 848 894 C862 899 868 878 864 845 C858 785 848 695 832 630 H768 C752 695 742 785 736 845 C732 878 738 899 752 894 C785 882 805 928 775 956 C735 992 672 948 662 868 C652 788 685 695 685 618 C665 632 635 660 588 700 C528 752 522 820 548 842 C538 818 578 796 598 822 C632 865 592 920 532 898 C448 868 438 748 502 675 C555 615 610 545 590 475 C550 325 635 185 800 185 Z"/>

        <!-- Suction cups along tentacles -->
        <circle cx="495" cy="790" r="18"/>
        <circle cx="535" cy="725" r="16"/>
        <circle cx="695" cy="835" r="18"/>
        <circle cx="715" cy="755" r="16"/>
        <circle cx="885" cy="755" r="16"/>
        <circle cx="905" cy="835" r="18"/>
        <circle cx="1065" cy="725" r="16"/>
        <circle cx="1105" cy="790" r="18"/>

        <!-- Cute smiling octopus face -->
        <circle cx="718" cy="395" r="42"/>
        <circle cx="722" cy="395" r="18" fill="#2B241D"/>
        <circle cx="712" cy="385" r="7" stroke="none"/>
        <circle cx="882" cy="395" r="42"/>
        <circle cx="886" cy="395" r="18" fill="#2B241D"/>
        <circle cx="876" cy="385" r="7" stroke="none"/>
        <circle cx="662" cy="455" r="22"/>
        <circle cx="938" cy="455" r="22"/>
        <path d="M748 470 Q800 518 852 470" fill="none"/>
      </g>`,
  },
];
