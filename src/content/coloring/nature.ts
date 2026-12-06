import type { ColoringPageDef } from '../../core/types';

export const NATURE_COLORING_PAGES: readonly ColoringPageDef[] = [
  {
    id: 'nature-sunflower',
    theme: 'nature',
    title: 'Sunflower & Bee',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <ellipse cx="800" cy="1050" rx="475" ry="50"/>
        <path d="M768 530 Q745 795 768 1045 H835 Q810 795 832 530 Z"/>
        <path d="M765 825 C655 725 510 755 495 855 C575 925 705 905 765 855 Z"/>
        <path d="M750 845 Q645 825 535 848" fill="none"/>
        <path d="M825 765 C935 665 1080 695 1095 795 C1015 865 885 845 825 795 Z"/>
        <path d="M840 785 Q945 765 1055 788" fill="none"/>
        <ellipse cx="898" cy="251" rx="56" ry="112" transform="rotate(30 898 251)"/>
        <ellipse cx="995" cy="420" rx="56" ry="112" transform="rotate(90 995 420)"/>
        <ellipse cx="898" cy="589" rx="56" ry="112" transform="rotate(150 898 589)"/>
        <ellipse cx="702" cy="589" rx="56" ry="112" transform="rotate(210 702 589)"/>
        <ellipse cx="605" cy="420" rx="56" ry="112" transform="rotate(270 605 420)"/>
        <ellipse cx="702" cy="251" rx="56" ry="112" transform="rotate(330 702 251)"/>
        <ellipse cx="800" cy="225" rx="56" ry="112"/>
        <ellipse cx="969" cy="323" rx="56" ry="112" transform="rotate(60 969 323)"/>
        <ellipse cx="969" cy="518" rx="56" ry="112" transform="rotate(120 969 518)"/>
        <ellipse cx="800" cy="615" rx="56" ry="112"/>
        <ellipse cx="631" cy="518" rx="56" ry="112" transform="rotate(240 631 518)"/>
        <ellipse cx="631" cy="323" rx="56" ry="112" transform="rotate(300 631 323)"/>
        <circle cx="800" cy="420" r="145"/>
        <circle cx="715" cy="445" r="24"/>
        <circle cx="885" cy="445" r="24"/>
        <circle cx="750" cy="395" r="24"/>
        <circle cx="850" cy="395" r="24"/>
        <circle cx="755" cy="396" r="8" fill="#2B241D" stroke="none"/>
        <circle cx="845" cy="396" r="8" fill="#2B241D" stroke="none"/>
        <path d="M755 462 Q800 502 845 462" fill="none"/>
        <path d="M1395 262 L1432 275 L1395 288 Z"/>
        <ellipse cx="1272" cy="182" rx="46" ry="58" transform="rotate(-18 1272 182)"/>
        <ellipse cx="1340" cy="185" rx="46" ry="58" transform="rotate(18 1340 185)"/>
        <path d="M1230 225 Q1200 160 1168 168 M1255 215 Q1242 150 1212 152" fill="none"/>
        <ellipse cx="1305" cy="275" rx="95" ry="66"/>
        <path d="M1292 210 Q1312 275 1292 340 M1342 214 Q1362 275 1342 336" fill="none"/>
        <circle cx="1245" cy="260" r="16"/>
        <circle cx="1243" cy="260" r="6" fill="#2B241D" stroke="none"/>
        <path d="M1222 292 Q1242 308 1262 292" fill="none"/>
      </g>`,
  },
  {
    id: 'nature-rainbow',
    theme: 'nature',
    title: 'Smiling Rainbow',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <circle cx="235" cy="220" r="86"/>
        <path d="M235 102 V122 M235 318 V338 M117 220 H137 M333 220 H353 M152 137 L166 151 M304 289 L318 303 M318 137 L304 151 M166 289 L152 303" fill="none"/>
        <circle cx="208" cy="208" r="14"/>
        <circle cx="262" cy="208" r="14"/>
        <circle cx="210" cy="209" r="5" fill="#2B241D" stroke="none"/>
        <circle cx="260" cy="209" r="5" fill="#2B241D" stroke="none"/>
        <path d="M206 248 Q235 272 264 248" fill="none"/>
        <path d="M1365 145 L1382 188 L1425 205 L1382 222 L1365 265 L1348 222 L1305 205 L1348 188 Z"/>
        <path d="M1255 265 L1268 295 L1298 308 L1268 321 L1255 351 L1242 321 L1212 308 L1242 295 Z"/>
        <path d="M220 860 A580 580 0 0 1 1380 860 Z"/>
        <path d="M295 860 A505 505 0 0 1 1305 860 Z"/>
        <path d="M370 860 A430 430 0 0 1 1230 860 Z"/>
        <path d="M445 860 A355 355 0 0 1 1155 860 Z"/>
        <path d="M520 860 A280 280 0 0 1 1080 860 Z"/>
        <path d="M595 860 A205 205 0 0 1 1005 860 Z"/>
        <path d="M185 955 C135 955 115 895 160 855 C155 785 230 740 295 775 C340 725 435 740 465 805 C535 805 570 885 520 940 C520 970 485 985 440 975 H215 Z"/>
        <path d="M240 1015 C200 1015 185 965 220 940 C225 890 290 865 335 895 C375 860 445 875 465 925 C515 930 530 990 485 1020 H260 Z"/>
        <circle cx="315" cy="945" r="14"/>
        <circle cx="395" cy="945" r="14"/>
        <circle cx="318" cy="946" r="5" fill="#2B241D" stroke="none"/>
        <circle cx="392" cy="946" r="5" fill="#2B241D" stroke="none"/>
        <path d="M332 978 Q355 998 378 978" fill="none"/>
        <path d="M1075 955 C1025 955 1005 895 1050 855 C1045 785 1120 740 1185 775 C1230 725 1325 740 1355 805 C1425 805 1460 885 1410 940 C1410 970 1375 985 1330 975 H1105 Z"/>
        <path d="M1130 1015 C1090 1015 1075 965 1110 940 C1115 890 1180 865 1225 895 C1265 860 1335 875 1355 925 C1405 930 1420 990 1375 1020 H1150 Z"/>
        <circle cx="1205" cy="945" r="14"/>
        <circle cx="1285" cy="945" r="14"/>
        <circle cx="1208" cy="946" r="5" fill="#2B241D" stroke="none"/>
        <circle cx="1282" cy="946" r="5" fill="#2B241D" stroke="none"/>
        <path d="M1222 978 Q1245 998 1268 978" fill="none"/>
      </g>`,
  },
  {
    id: 'nature-butterfly',
    theme: 'nature',
    title: 'Butterfly Garden',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <ellipse cx="800" cy="1035" rx="640" ry="50"/>
        <path d="M275 885 V1035 M275 975 C215 935 190 965 225 1005 Z" fill="none"/>
        <path d="M275 975 C215 935 190 965 225 1005 Z"/>
        <circle cx="275" cy="805" r="34"/>
        <circle cx="225" cy="835" r="32"/>
        <circle cx="325" cy="835" r="32"/>
        <circle cx="242" cy="885" r="32"/>
        <circle cx="308" cy="885" r="32"/>
        <circle cx="275" cy="848" r="28"/>
        <path d="M1315 870 V1035" fill="none"/>
        <path d="M1315 965 C1375 925 1405 955 1365 995 Z"/>
        <path d="M1255 775 C1245 865 1385 865 1375 775 L1345 805 L1315 765 L1285 805 Z"/>
        <path d="M1145 935 V1035" fill="none"/>
        <circle cx="1145" cy="880" r="24"/>
        <circle cx="1110" cy="905" r="22"/>
        <circle cx="1180" cy="905" r="22"/>
        <circle cx="1124" cy="942" r="22"/>
        <circle cx="1166" cy="942" r="22"/>
        <circle cx="1145" cy="912" r="18"/>
        <path d="M745 560 C515 555 375 765 545 865 C655 895 745 735 745 635 Z"/>
        <path d="M855 560 C1085 555 1225 765 1055 865 C945 895 855 735 855 635 Z"/>
        <circle cx="585" cy="735" r="56"/>
        <circle cx="1015" cy="735" r="56"/>
        <circle cx="655" cy="645" r="28"/>
        <circle cx="945" cy="645" r="28"/>
        <path d="M745 405 C515 145 245 235 345 495 C425 585 665 565 745 520 Z"/>
        <path d="M855 405 C1085 145 1355 235 1255 495 C1175 585 935 565 855 520 Z"/>
        <ellipse cx="505" cy="395" rx="78" ry="62" transform="rotate(-25 505 395)"/>
        <ellipse cx="1095" cy="395" rx="78" ry="62" transform="rotate(25 1095 395)"/>
        <circle cx="615" cy="470" r="32"/>
        <circle cx="985" cy="470" r="32"/>
        <path d="M775 245 Q730 135 670 135 C645 135 645 168 670 168" fill="none"/>
        <path d="M825 245 Q870 135 930 135 C955 135 955 168 930 168" fill="none"/>
        <ellipse cx="800" cy="645" rx="48" ry="185"/>
        <path d="M758 555 Q800 572 842 555 M752 620 Q800 638 848 620 M756 685 Q800 702 844 685 M764 745 Q800 760 836 745" fill="none"/>
        <ellipse cx="800" cy="430" rx="54" ry="72"/>
        <circle cx="800" cy="295" r="68"/>
        <circle cx="772" cy="285" r="16"/>
        <circle cx="828" cy="285" r="16"/>
        <circle cx="774" cy="286" r="6" fill="#2B241D" stroke="none"/>
        <circle cx="826" cy="286" r="6" fill="#2B241D" stroke="none"/>
        <path d="M774 325 Q800 348 826 325" fill="none"/>
      </g>`,
  },
  {
    id: 'nature-autumn',
    theme: 'nature',
    title: 'Autumn Tree & Hedgehog',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <path d="M110 985 Q480 925 840 970 Q1180 1015 1490 955 V1085 H110 Z"/>
        <path d="M560 1005 C625 900 635 725 620 520 H765 C750 725 760 900 825 1005 Z"/>
        <path d="M745 615 Q870 575 945 505 L915 470 Q835 535 745 565 Z"/>
        <path d="M675 675 Q685 785 660 910 M718 645 Q710 755 735 885" fill="none"/>
        <path d="M375 560 C265 560 225 465 290 395 C255 315 325 215 430 235 C475 135 615 110 705 170 C795 105 945 135 985 235 C1090 215 1165 315 1125 395 C1190 465 1145 560 1035 560 C985 615 885 610 835 565 C775 620 645 620 585 565 C535 610 425 615 375 560 Z"/>
        <path d="M455 355 C485 315 555 315 585 355 M825 305 C860 265 930 265 965 305 M655 465 C695 435 765 435 805 465" fill="none"/>
        <path d="M265 695 C225 720 230 775 280 785 C325 770 320 715 265 695 Z"/>
        <path d="M280 785 L295 815" fill="none"/>
        <path d="M1155 625 C1115 650 1120 705 1170 715 C1215 700 1210 645 1155 625 Z"/>
        <path d="M1170 715 L1185 745" fill="none"/>
        <path d="M315 985 L355 935 L405 955 L385 1005 Z"/>
        <path d="M475 1005 L515 955 L565 975 L545 1025 Z"/>
        <path d="M975 965 C930 925 945 845 995 835 C975 785 1030 735 1085 760 C1110 715 1180 710 1210 755 C1260 725 1320 765 1305 820 C1355 835 1365 915 1325 965 Z"/>
        <path d="M1235 835 C1295 825 1385 875 1410 925 C1395 965 1335 985 1235 980 C1185 975 1175 850 1235 835 Z"/>
        <circle cx="1315" cy="895" r="10" fill="#2B241D" stroke="none"/>
        <circle cx="1410" cy="922" r="16"/>
        <path d="M1345 945 Q1370 962 1392 945" fill="none"/>
        <ellipse cx="1075" cy="975" rx="38" ry="22"/>
        <ellipse cx="1225" cy="985" rx="38" ry="22"/>
      </g>`,
  },
  {
    id: 'nature-snowman',
    theme: 'nature',
    title: 'Snowman & Pine Tree',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <path d="M110 965 Q500 915 900 970 Q1200 1005 1490 945 V1085 H110 Z"/>
        <path d="M245 180 V260 M210 200 L280 240 M280 200 L210 240" fill="none"/>
        <path d="M915 150 V218 M885 168 L945 200 M945 168 L885 200" fill="none"/>
        <path d="M1410 175 V245 M1380 192 L1440 228 M1440 192 L1380 228" fill="none"/>
        <rect x="1145" y="795" width="90" height="175"/>
        <path d="M1190 555 L1410 815 L1315 795 L1340 835 L1190 805 L1040 835 L1065 795 L970 815 Z"/>
        <path d="M1190 385 L1365 605 L1285 590 L1305 625 L1190 600 L1075 625 L1095 590 L1015 605 Z"/>
        <path d="M1190 215 L1320 425 L1255 412 L1270 442 L1190 422 L1110 442 L1125 412 L1060 425 Z"/>
        <circle cx="1165" cy="495" r="20"/>
        <circle cx="1225" cy="555" r="20"/>
        <circle cx="1135" cy="695" r="22"/>
        <circle cx="1255" cy="725" r="22"/>
        <path d="M495 535 L355 465 L325 435 M355 465 L320 480" fill="none"/>
        <path d="M725 535 L865 465 L895 435 M865 465 L900 480" fill="none"/>
        <circle cx="610" cy="815" r="175"/>
        <circle cx="610" cy="555" r="130"/>
        <circle cx="610" cy="545" r="18"/>
        <circle cx="610" cy="615" r="18"/>
        <circle cx="610" cy="755" r="18"/>
        <path d="M645 465 L715 585 L655 615 L605 475 Z"/>
        <path d="M540 465 L495 575 L555 595 L595 475 Z"/>
        <rect x="495" y="420" width="230" height="58" rx="24"/>
        <path d="M555 420 V478 M665 420 V478" fill="none"/>
        <circle cx="610" cy="345" r="100"/>
        <circle cx="572" cy="320" r="14"/>
        <circle cx="648" cy="320" r="14"/>
        <circle cx="574" cy="321" r="5" fill="#2B241D" stroke="none"/>
        <circle cx="646" cy="321" r="5" fill="#2B241D" stroke="none"/>
        <circle cx="568" cy="392" r="7" fill="#2B241D" stroke="none"/>
        <circle cx="590" cy="404" r="7" fill="#2B241D" stroke="none"/>
        <circle cx="614" cy="407" r="7" fill="#2B241D" stroke="none"/>
        <circle cx="638" cy="402" r="7" fill="#2B241D" stroke="none"/>
        <circle cx="656" cy="388" r="7" fill="#2B241D" stroke="none"/>
        <path d="M610 348 L742 372 L610 394 Z"/>
        <path d="M652 356 V386 M692 363 V380" fill="none"/>
        <path d="M515 118 H705 L690 242 H530 Z"/>
        <path d="M527 198 H693 L690 236 H530 Z"/>
        <rect x="475" y="232" width="270" height="36" rx="18"/>
      </g>`,
  },
  {
    id: 'nature-picnic',
    theme: 'nature',
    title: 'Spring Meadow',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <circle cx="240" cy="205" r="82"/>
        <path d="M240 92 V110 M240 300 V318 M127 205 H145 M335 205 H353 M160 125 L173 138 M307 272 L320 285 M320 125 L307 138 M173 272 L160 285" fill="none"/>
        <circle cx="215" cy="195" r="12"/>
        <circle cx="265" cy="195" r="12"/>
        <circle cx="217" cy="196" r="4" fill="#2B241D" stroke="none"/>
        <circle cx="263" cy="196" r="4" fill="#2B241D" stroke="none"/>
        <path d="M214 232 Q240 254 266 232" fill="none"/>
        <path d="M545 265 C510 265 495 225 530 200 C535 150 600 135 645 165 C685 130 765 145 785 195 C830 200 845 255 800 275 H565 Z"/>
        <path d="M1115 275 C1080 275 1065 235 1100 210 C1105 160 1170 145 1215 175 C1255 140 1335 155 1355 205 C1400 210 1415 265 1370 285 H1135 Z"/>
        <path d="M110 705 Q430 570 770 670 Q1140 770 1490 615 V900 H110 Z"/>
        <rect x="135" y="685" width="490" height="28"/>
        <rect x="135" y="765" width="490" height="28"/>
        <rect x="975" y="685" width="490" height="28"/>
        <rect x="975" y="765" width="490" height="28"/>
        <path d="M180 865 V645 L212 600 L244 645 V865 Z"/>
        <path d="M300 865 V645 L332 600 L364 645 V865 Z"/>
        <path d="M420 865 V645 L452 600 L484 645 V865 Z"/>
        <path d="M540 865 V645 L572 600 L604 645 V865 Z"/>
        <path d="M996 865 V645 L1028 600 L1060 645 V865 Z"/>
        <path d="M1116 865 V645 L1148 600 L1180 645 V865 Z"/>
        <path d="M1236 865 V645 L1268 600 L1300 645 V865 Z"/>
        <path d="M1356 865 V645 L1388 600 L1420 645 V865 Z"/>
        <path d="M645 865 V635 Q800 555 955 635 V865 Z"/>
        <path d="M715 605 V865 M770 592 V865 M830 592 V865 M885 605 V865" fill="none"/>
        <rect x="645" y="675" width="310" height="26"/>
        <rect x="645" y="765" width="310" height="26"/>
        <circle cx="920" cy="735" r="14"/>
        <path d="M110 855 Q510 765 800 830 Q1140 895 1490 805 V1090 H110 Z"/>
        <path d="M275 885 V1035" fill="none"/>
        <path d="M275 985 C215 945 190 975 230 1015 Z"/>
        <circle cx="275" cy="805" r="32"/>
        <circle cx="228" cy="835" r="30"/>
        <circle cx="322" cy="835" r="30"/>
        <circle cx="244" cy="882" r="30"/>
        <circle cx="306" cy="882" r="30"/>
        <circle cx="275" cy="848" r="24"/>
        <path d="M465 925 V1055" fill="none"/>
        <path d="M405 835 C395 925 535 925 525 835 L495 865 L465 825 L435 865 Z"/>
        <path d="M1135 920 V1055" fill="none"/>
        <path d="M1075 830 C1065 920 1205 920 1195 830 L1165 860 L1135 820 L1105 860 Z"/>
        <path d="M1330 875 V1035" fill="none"/>
        <path d="M1330 975 C1390 935 1415 965 1375 1005 Z"/>
        <circle cx="1330" cy="795" r="32"/>
        <circle cx="1283" cy="825" r="30"/>
        <circle cx="1377" cy="825" r="30"/>
        <circle cx="1299" cy="872" r="30"/>
        <circle cx="1361" cy="872" r="30"/>
        <circle cx="1330" cy="838" r="24"/>
        <path d="M842 435 Q826 402 808 408 M858 435 Q874 402 892 408" fill="none"/>
        <path d="M845 450 C780 390 725 435 765 485 C740 520 795 545 835 500 Z"/>
        <path d="M855 450 C920 390 975 435 935 485 C960 520 905 545 865 500 Z"/>
        <ellipse cx="850" cy="475" rx="16" ry="42"/>
      </g>`,
  },
];
