import type { ColoringPageDef } from '../../core/types';

export const FANTASY_COLORING_PAGES: readonly ColoringPageDef[] = [
  {
    id: 'fantasy-unicorn',
    theme: 'fantasy',
    title: 'Unicorn & Rainbow',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <path d="M220 930 A580 580 0 0 1 1380 930 Z"/>
        <path d="M295 930 A505 505 0 0 1 1305 930 Z"/>
        <path d="M370 930 A430 430 0 0 1 1230 930 Z"/>
        <path d="M445 930 A355 355 0 0 1 1155 930 Z"/>
        <path d="M520 930 A280 280 0 0 1 1080 930 Z"/>
        <path d="M180 995 C140 995 125 945 160 915 C155 860 215 820 270 845 C305 805 385 815 410 865 C465 865 495 925 460 970 C460 995 435 1010 395 1005 H205 Z"/>
        <path d="M1140 995 C1100 995 1085 945 1120 915 C1115 860 1175 820 1230 845 C1265 805 1345 815 1370 865 C1425 865 1455 925 1420 970 C1420 995 1395 1010 1355 1005 H1165 Z"/>
        <path d="M240 205 L260 255 L310 275 L260 295 L240 345 L220 295 L170 275 L220 255 Z"/>
        <path d="M1355 205 L1375 255 L1425 275 L1375 295 L1355 345 L1335 295 L1285 275 L1335 255 Z"/>
        <path d="M1405 510 L1420 548 L1458 562 L1420 576 L1405 614 L1390 576 L1352 562 L1390 548 Z"/>
        <path d="M625 440 C535 450 495 540 535 615 C495 675 520 765 595 795 C565 860 605 935 675 930 Z"/>
        <path d="M645 645 C625 785 615 945 615 1065 H985 C985 945 975 785 955 645 Z"/>
        <path d="M635 355 L565 205 L710 295 Z"/>
        <path d="M642 332 L595 238 L688 295 Z"/>
        <path d="M965 355 L1035 205 L890 295 Z"/>
        <path d="M958 332 L1005 238 L912 295 Z"/>
        <path d="M756 295 L800 100 L844 295 Z"/>
        <path d="M770 245 L834 218 M780 190 L822 170 M790 142 L810 132" fill="none"/>
        <path d="M605 465 C605 330 690 275 800 275 C910 275 995 330 995 465 C995 570 925 655 800 655 C675 655 605 570 605 465 Z"/>
        <path d="M745 280 C720 330 755 375 815 360 C855 385 900 350 885 295 C855 270 785 268 745 280 Z"/>
        <circle cx="705" cy="445" r="32"/>
        <circle cx="895" cy="445" r="32"/>
        <circle cx="711" cy="448" r="10" fill="#2B241D" stroke="none"/>
        <circle cx="889" cy="448" r="10" fill="#2B241D" stroke="none"/>
        <path d="M675 420 L648 402 M885 395 L865 380 M925 420 L952 402 M715 395 L735 380" fill="none"/>
        <ellipse cx="800" cy="592" rx="145" ry="88"/>
        <circle cx="745" cy="568" r="10" fill="#2B241D" stroke="none"/>
        <circle cx="855" cy="568" r="10" fill="#2B241D" stroke="none"/>
        <path d="M745 615 Q800 655 855 615" fill="none"/>
      </g>`,
  },
  {
    id: 'fantasy-castle',
    theme: 'fantasy',
    title: 'Fairy Castle',
    complexity: 1,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <path d="M165 255 C135 255 120 220 150 198 C155 155 210 135 250 160 C285 130 350 145 365 190 C405 195 420 245 380 265 H185 Z"/>
        <path d="M1200 275 C1170 275 1155 240 1185 218 C1190 175 1245 155 1285 180 C1320 150 1385 165 1400 210 C1440 215 1455 265 1415 285 H1220 Z"/>
        <path d="M235 340 L250 375 L285 390 L250 405 L235 440 L220 405 L185 390 L220 375 Z"/>
        <path d="M1365 360 L1380 395 L1415 410 L1380 425 L1365 460 L1350 425 L1315 410 L1350 395 Z"/>
        <path d="M110 970 Q800 905 1490 970 V1090 H110 Z"/>
        <path d="M430 245 V165 L525 198 L430 225" fill="none"/>
        <path d="M430 165 L525 198 L430 225 Z"/>
        <path d="M1170 245 V165 L1265 198 L1170 225" fill="none"/>
        <path d="M1170 165 L1265 198 L1170 225 Z"/>
        <path d="M800 160 V90 L905 125 L800 155 Z"/>
        <rect x="685" y="315" width="230" height="255"/>
        <path d="M655 315 L800 145 L945 315 Z"/>
        <circle cx="800" cy="435" r="52"/>
        <path d="M800 383 V487 M748 435 H852" fill="none"/>
        <rect x="330" y="475" width="200" height="510"/>
        <rect x="1070" y="475" width="200" height="510"/>
        <path d="M300 475 L430 240 L560 475 Z"/>
        <path d="M1040 475 L1170 240 L1300 475 Z"/>
        <path d="M530 555 H585 V520 H655 V555 H725 V520 H795 V555 H865 V520 H935 V555 H1005 V520 H1070 V985 H530 Z"/>
        <path d="M390 715 V635 A40 40 0 0 1 470 635 V715 Z"/>
        <path d="M1130 715 V635 A40 40 0 0 1 1210 635 V715 Z"/>
        <path d="M590 675 H660 M625 675 V715 M930 735 H1010 M380 835 H465 M1140 845 H1220" fill="none"/>
        <path d="M680 985 V770 A120 120 0 0 1 920 770 V985 Z"/>
        <path d="M740 675 V925 M800 650 V925 M860 675 V925" fill="none"/>
        <path d="M680 925 L625 1075 H975 L920 925 Z"/>
        <path d="M665 965 H935 M650 1005 H950 M638 1042 H962" fill="none"/>
        <path d="M655 775 L675 945 M945 775 L925 945" fill="none"/>
      </g>`,
  },
  {
    id: 'fantasy-dragon',
    theme: 'fantasy',
    title: 'Friendly Baby Dragon',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <ellipse cx="780" cy="1010" rx="465" ry="62"/>
        <path d="M575 545 C425 415 290 465 305 635 C345 615 385 655 410 705 C455 685 495 715 535 745 Z"/>
        <path d="M555 595 Q415 535 335 610 M550 645 Q445 630 410 700" fill="none"/>
        <path d="M985 545 C1135 415 1270 465 1255 635 C1215 615 1175 655 1150 705 C1105 685 1065 715 1025 745 Z"/>
        <path d="M1005 595 Q1145 535 1225 610 M1010 645 Q1115 630 1150 700" fill="none"/>
        <path d="M975 845 C1175 915 1335 815 1295 690 C1340 660 1315 595 1265 625 C1245 585 1190 615 1210 675 C1175 745 1095 765 985 740 Z"/>
        <path d="M645 250 L590 120 L715 210 Z"/>
        <path d="M915 250 L970 120 L845 210 Z"/>
        <ellipse cx="595" cy="315" rx="48" ry="30" transform="rotate(-25 595 315)"/>
        <ellipse cx="965" cy="315" rx="48" ry="30" transform="rotate(25 965 315)"/>
        <ellipse cx="780" cy="740" rx="235" ry="245"/>
        <ellipse cx="620" cy="955" rx="88" ry="52"/>
        <ellipse cx="940" cy="955" rx="88" ry="52"/>
        <path d="M575 995 V972 M620 1002 V976 M665 995 V972 M895 995 V972 M940 1002 V976 M985 995 V972" fill="none"/>
        <ellipse cx="780" cy="775" rx="135" ry="165"/>
        <path d="M665 705 Q780 735 895 705 M650 775 Q780 805 910 775 M665 845 Q780 875 895 845" fill="none"/>
        <ellipse cx="620" cy="685" rx="68" ry="38" transform="rotate(24 620 685)"/>
        <ellipse cx="940" cy="685" rx="68" ry="38" transform="rotate(-24 940 685)"/>
        <circle cx="780" cy="400" r="180"/>
        <circle cx="712" cy="355" r="30"/>
        <circle cx="848" cy="355" r="30"/>
        <circle cx="718" cy="358" r="10" fill="#2B241D" stroke="none"/>
        <circle cx="842" cy="358" r="10" fill="#2B241D" stroke="none"/>
        <ellipse cx="780" cy="468" rx="145" ry="86"/>
        <circle cx="732" cy="442" r="14"/>
        <circle cx="828" cy="442" r="14"/>
        <path d="M720 495 Q780 532 840 495" fill="none"/>
        <path d="M815 508 L828 530 L842 500" fill="none"/>
        <path d="M565 445 C475 375 355 405 345 480 C390 470 420 515 475 510 C520 505 545 475 565 445 Z"/>
        <path d="M525 450 C475 415 425 435 420 475 C455 475 495 480 525 450 Z"/>
      </g>`,
  },
  {
    id: 'fantasy-mermaid',
    theme: 'fantasy',
    title: 'Mermaid & Seashell',
    complexity: 2,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <path d="M110 950 Q450 895 800 950 Q1150 1005 1490 940 V1090 H110 Z"/>
        <circle cx="245" cy="300" r="34"/>
        <circle cx="295" cy="215" r="22"/>
        <circle cx="1290" cy="295" r="42"/>
        <circle cx="1360" cy="215" r="24"/>
        <circle cx="1245" cy="415" r="22"/>
        <path d="M165 955 C135 845 195 755 160 645 C140 585 185 545 215 615 C245 695 205 835 235 955 Z"/>
        <path d="M1370 950 C1345 835 1415 735 1380 615 C1360 545 1415 520 1440 595 C1465 685 1420 830 1445 945 Z"/>
        <path d="M645 255 C595 315 585 455 645 555 C685 605 745 585 755 535 H845 C855 585 915 605 955 555 C1015 455 1005 315 955 255 C915 165 685 165 645 255 Z"/>
        <path d="M720 485 L615 555 Q585 575 605 605 Q625 630 655 605 L730 545 Z"/>
        <path d="M880 485 L985 555 Q1015 575 995 605 Q975 630 945 605 L870 545 Z"/>
        <rect x="720" y="450" width="160" height="205" rx="60"/>
        <circle cx="752" cy="542" r="38"/>
        <circle cx="848" cy="542" r="38"/>
        <path d="M960 965 C1070 895 1175 945 1135 1055 C1050 1045 995 1015 960 965 Z"/>
        <path d="M960 965 C1015 1055 965 1110 875 1070 C895 1015 925 990 960 965 Z"/>
        <path d="M715 645 C685 855 765 985 965 975 C935 885 880 825 880 645 Z"/>
        <path d="M722 725 Q765 755 805 725 Q845 755 885 725 M735 805 Q785 835 835 805 Q880 835 915 805 M765 885 Q825 915 885 885" fill="none"/>
        <path d="M705 645 Q750 675 800 650 Q850 675 895 645" fill="none"/>
        <circle cx="800" cy="320" r="128"/>
        <path d="M675 290 Q745 235 815 270 Q875 230 925 290" fill="none"/>
        <circle cx="752" cy="315" r="22"/>
        <circle cx="848" cy="315" r="22"/>
        <circle cx="756" cy="316" r="8" fill="#2B241D" stroke="none"/>
        <circle cx="844" cy="316" r="8" fill="#2B241D" stroke="none"/>
        <path d="M765 375 Q800 405 835 375" fill="none"/>
        <path d="M905 200 L922 232 L958 238 L932 262 L938 298 L905 280 L872 298 L878 262 L852 238 L888 232 Z"/>
        <path d="M250 880 C215 780 290 715 365 720 C445 715 515 780 480 880 Z"/>
        <path d="M365 720 V880 M315 735 L345 880 M415 735 L385 880" fill="none"/>
        <ellipse cx="365" cy="905" rx="130" ry="42"/>
        <circle cx="332" cy="795" r="8" fill="#2B241D" stroke="none"/>
        <circle cx="398" cy="795" r="8" fill="#2B241D" stroke="none"/>
        <path d="M342 825 Q365 845 388 825" fill="none"/>
        <path d="M1230 815 L1262 885 L1338 895 L1282 945 L1296 1020 L1230 982 L1164 1020 L1178 945 L1122 895 L1198 885 Z"/>
        <circle cx="1210" cy="915" r="7" fill="#2B241D" stroke="none"/>
        <circle cx="1250" cy="915" r="7" fill="#2B241D" stroke="none"/>
        <path d="M1212 942 Q1230 958 1248 942" fill="none"/>
      </g>`,
  },
  {
    id: 'fantasy-mushroom',
    theme: 'fantasy',
    title: 'Fairy Mushroom House',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <path d="M1010 345 L1020 205 H1110 L1095 365 Z"/>
        <rect x="1005" y="185" width="115" height="32" rx="12"/>
        <circle cx="1105" cy="145" r="32"/>
        <circle cx="1185" cy="120" r="42"/>
        <circle cx="1285" cy="135" r="36"/>
        <path d="M110 990 Q800 925 1490 990 V1090 H110 Z"/>
        <path d="M535 550 C515 730 500 885 495 995 H1105 C1100 885 1085 730 1065 550 Z"/>
        <path d="M315 575 C315 215 1285 215 1285 575 Q1110 535 960 570 Q800 535 640 570 Q490 535 315 575 Z"/>
        <circle cx="525" cy="405" r="65"/>
        <circle cx="770" cy="315" r="82"/>
        <circle cx="1045" cy="410" r="68"/>
        <circle cx="670" cy="475" r="42"/>
        <circle cx="910" cy="465" r="48"/>
        <circle cx="395" cy="485" r="35"/>
        <path d="M695 995 V755 A105 105 0 0 1 905 755 V995 Z"/>
        <path d="M750 670 V995 M800 650 V995 M850 670 V995" fill="none"/>
        <circle cx="865" cy="845" r="14"/>
        <circle cx="595" cy="705" r="56"/>
        <path d="M595 649 V761 M539 705 H651" fill="none"/>
        <circle cx="1005" cy="705" r="56"/>
        <path d="M1005 649 V761 M949 705 H1061" fill="none"/>
        <ellipse cx="755" cy="1025" rx="48" ry="24"/>
        <ellipse cx="845" cy="1025" rx="48" ry="24"/>
        <path d="M275 995 C235 905 215 805 275 765 C305 745 335 785 310 815" fill="none"/>
        <path d="M265 925 L210 895 M255 865 L205 840 M265 815 L220 790" fill="none"/>
        <path d="M405 995 V860" fill="none"/>
        <circle cx="405" cy="795" r="34"/>
        <circle cx="365" cy="825" r="30"/>
        <circle cx="445" cy="825" r="30"/>
        <circle cx="380" cy="865" r="30"/>
        <circle cx="430" cy="865" r="30"/>
        <circle cx="405" cy="832" r="24"/>
        <path d="M1325 995 C1365 905 1385 805 1325 765 C1295 745 1265 785 1290 815" fill="none"/>
        <path d="M1335 925 L1390 895 M1345 865 L1395 840 M1335 815 L1380 790" fill="none"/>
        <path d="M1200 995 V860" fill="none"/>
        <circle cx="1200" cy="795" r="34"/>
        <circle cx="1160" cy="825" r="30"/>
        <circle cx="1240" cy="825" r="30"/>
        <circle cx="1175" cy="865" r="30"/>
        <circle cx="1225" cy="865" r="30"/>
        <circle cx="1200" cy="832" r="24"/>
      </g>`,
  },
  {
    id: 'fantasy-pegasus',
    theme: 'fantasy',
    title: 'Starry Pegasus',
    complexity: 3,
    svgBody: `
      <g stroke="#2B241D" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="#FCF9F2">
        <path d="M250 140 A105 105 0 1 0 325 310 A80 80 0 1 1 250 140 Z"/>
        <path d="M1265 180 L1295 250 L1370 260 L1315 310 L1328 385 L1265 350 L1202 385 L1215 310 L1160 260 L1235 250 Z"/>
        <path d="M510 155 L525 195 L565 210 L525 225 L510 265 L495 225 L455 210 L495 195 Z"/>
        <path d="M1405 340 L1418 372 L1450 385 L1418 398 L1405 430 L1392 398 L1360 385 L1392 372 Z"/>
        <path d="M685 455 C725 250 935 190 995 305 C925 385 815 445 685 455 Z"/>
        <path d="M1020 675 C1195 635 1300 725 1245 845 C1195 805 1135 830 1090 885 C1035 835 1015 745 1020 675 Z"/>
        <path d="M1055 725 Q1165 715 1205 785 M1060 775 Q1135 785 1155 835" fill="none"/>
        <path d="M625 785 L520 885 L435 860 L460 915 L555 935 L680 825 Z"/>
        <path d="M905 785 L975 945 H1035 L975 785 Z"/>
        <ellipse cx="785" cy="705" rx="245" ry="150" transform="rotate(-6 785 705)"/>
        <path d="M590 660 C555 545 535 435 555 345 L665 365 C685 455 705 555 735 635 Z"/>
        <path d="M635 375 C705 395 735 465 695 515 C735 555 720 615 675 635" fill="none"/>
        <path d="M565 320 L545 215 L615 280 Z"/>
        <path d="M625 325 L645 225 L675 305 Z"/>
        <path d="M525 290 C445 290 365 345 345 405 C330 445 365 480 415 465 C465 450 515 445 565 430 C635 415 660 355 620 315 C595 290 560 288 525 290 Z"/>
        <circle cx="515" cy="355" r="24"/>
        <circle cx="510" cy="356" r="8" fill="#2B241D" stroke="none"/>
        <circle cx="385" cy="408" r="9" fill="#2B241D" stroke="none"/>
        <path d="M365 440 Q395 452 425 435" fill="none"/>
        <path d="M715 585 C725 285 1045 205 1140 345 C1180 405 1120 495 1035 515 C1060 555 995 615 920 595 C860 645 765 635 715 585 Z"/>
        <path d="M775 515 C855 435 975 385 1085 375 M775 560 C860 515 955 485 1035 515 M775 595 C835 585 885 575 920 595" fill="none"/>
        <path d="M235 1035 C185 1035 165 975 210 945 C205 885 275 845 335 875 C385 830 475 845 500 905 C565 900 605 970 555 1020 C555 1045 520 1055 475 1045 H260 Z"/>
        <path d="M965 1025 C915 1025 895 965 940 935 C935 875 1005 835 1065 865 C1115 820 1205 835 1230 895 C1295 890 1335 960 1285 1010 C1285 1035 1250 1045 1205 1035 H990 Z"/>
        <path d="M625 785 L540 935 L425 910 L445 965 L565 985 L685 835 Z"/>
        <path d="M895 795 L1035 975 H1095 L965 785 Z"/>
        <path d="M445 965 L465 918 M1018 945 H1078" fill="none"/>
      </g>`,
  },
];
